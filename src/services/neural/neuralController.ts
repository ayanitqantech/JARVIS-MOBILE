import type { AiExecutionMode, NeuralExecutionTrace, ProviderId } from "../../types/jarvis";
import { getCustomInstructions } from "../customInstructionsService";
import { generateImageWithSlots } from "../imageGenService";
import {
  getAiExecutionMode,
  getCapabilityDefaults,
  getImageFileSettings,
  getNeuralSettings,
  getStoredModelCatalogs,
  hasStoredBucket,
} from "../localAccountStore";
import {
  executeManagedImageCapability,
  executeManagedTextCapability,
  redactManagedSecrets,
} from "../managed/managedAiService";
import {
  getManagedUsageLimits,
  isManagedAiConfigured,
} from "../managed/managedConfig";
import { recordPersonalRequestOutcome } from "../managed/managedUsageService";
import {
  getLatestThreadGeneratedMedia,
  getThreadImageInteractionState,
  hydrateThreadMessagesMedia,
} from "../mediaStore";
import {
  maybeExtractSafeMemoryFromTurn,
  searchMemories,
} from "../memoryService";
import {
  ensureUniversalProvidersInitialized,
  executeUniversalTextCapability,
  syncLegacyActiveProviderToUniversal,
} from "../providers/universalProviderService";
import { getDefaultAgentOrchestrator } from "../agents/agentOrchestrator";
import { WEB_SEARCH_AGENT_ID } from "../agents/agents/webSearchAgent";
import type { FormattedAgentOutput } from "../agents/resultFormatter";
import type { AgentResult } from "../agents/types";
import { getLocalActiveProvider, sanitizeSecretString } from "../secureKeyStorage";
import {
  cacheKnowledgeItems,
  retrieveCachedKnowledge,
} from "../knowledge/knowledgeCache";
import {
  buildKnowledgeSynthesisDirective,
  classifyKnowledgeIntent,
  formatFencedKnowledgeBlock,
  rankAndSelectKnowledgeItems,
} from "../knowledge/ragPipeline";
import { buildBuiltinKnowledgeContext } from "../knowledge/builtin/contextBuilder";
import { classifyTemporalIntent } from "../knowledge/builtin/knowledgeGateway";
import {
  BUILTIN_MIN_CHUNK_INJECTION_SCORE,
  BUILTIN_MIN_FACT_INJECTION_SCORE,
  searchKnowledge,
} from "../knowledge/builtin/retrievalEngine";
import { buildPrivacyFilteredPayload } from "./privacyFilter";
import { classifyRequest, detectLocalOfflineAgentIntent, detectWebSearchIntent } from "./requestClassifier";
import type { NeuralExecuteInput, NeuralExecuteOutput } from "./types";

function resolveAgentSearchLanguage(rawLanguage: unknown, query: string): string {
  if (typeof rawLanguage !== "string") return "en";
  const trimmed = rawLanguage.trim().toLowerCase();
  if (!trimmed) return "en";
  if (trimmed === "bilingual") {
    return /[\u0980-\u09FF]/.test(query) ? "bn" : "en";
  }
  const base = trimmed.split(/[-_]/)[0];
  return /^[a-z]{2,3}$/.test(base) ? base : "en";
}

function normalizeManualWebSearchQuery(raw: string): string {
  return raw
    .replace(/^\/(?:search|web|lookup)\b\s*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 300);
}

/**
 * Builds the fenced `<UNTRUSTED_EXTERNAL_DATA>` synthesis directive delegated
 * to the modular RAG pipeline.
 */
function buildWebSearchSynthesisDirective(
  llmContextBlock: string,
  options?: {
    isCachedFallback?: boolean;
    hasStaleCache?: boolean;
    isGeneralWebIndex?: boolean;
    language?: "en" | "bn";
  }
): string {
  return buildKnowledgeSynthesisDirective(llmContextBlock, options);
}

const MAX_TRACES_PER_UID = 30;
const tracesByUid = new Map<string, NeuralExecutionTrace[]>();

function appendTrace(uid: string, trace: NeuralExecutionTrace): void {
  const existing = tracesByUid.get(uid) || [];
  tracesByUid.set(uid, [trace, ...existing].slice(0, MAX_TRACES_PER_UID));
}

export function getNeuralTraces(uid: string): NeuralExecutionTrace[] {
  return tracesByUid.get(uid) || [];
}

export function clearNeuralTraces(uid: string): void {
  tracesByUid.delete(uid);
}

export async function executeNeuralRequest(
  input: NeuralExecuteInput
): Promise<NeuralExecuteOutput> {
  const {
    uid,
    threadId,
    messages,
    settings,
    pendingAttachments = [],
    allowImplicitImageGen = true,
    explicitImageGen = false,
    aspectRatio = "1:1",
    imageProviderId,
    imageInstanceId,
    imageModelId,
    imageQuality,
    numberOfImages,
    reasoningMode = false,
    executionMode: explicitExecutionMode,
    overrideProviderInstanceId,
    overrideModelId,
    voiceMode = false,
    signal,
    onStreamText,
    agentRequest,
    enableAutoWebSearch = true,
    forceWebSearch = false,
    onAgentStatus,
  } = input;

  // Determine strict execution mode: Managed AI and Personal BYOK NEVER mix or fall back across pools.
  const savedExecutionMode = getAiExecutionMode(uid);
  const resolvedExecutionMode: AiExecutionMode =
    explicitExecutionMode === "managed" || explicitExecutionMode === "personal"
      ? explicitExecutionMode
      : savedExecutionMode === "managed" || savedExecutionMode === "personal"
        ? savedExecutionMode
        : isManagedAiConfigured()
          ? "managed"
          : "personal";

  const hydratedMessages = threadId
    ? await hydrateThreadMessagesMedia(uid, threadId, messages)
    : messages;

  const lastUserMsg = [...hydratedMessages]
    .reverse()
    .find((m) => m.role === "user");
  const promptText = (lastUserMsg?.content || "").trim();
  if (!promptText && pendingAttachments.length === 0) {
    throw new Error("Message content cannot be empty.");
  }

  // Detect whether the active thread already holds generated/uploaded image context
  const hasMessageGeneratedImage = hydratedMessages.some(
    (m) =>
      Boolean(m.generatedImage?.dataUrl) ||
      Boolean(m.generatedImages?.some((img) => Boolean(img.dataUrl)))
  );
  const hasMessageImageAttachments = hydratedMessages.some((m) =>
    Boolean(
      m.attachments?.some(
        (a) => a.kind === "image" && (a.base64Data || a.previewDataUrl)
      )
    )
  );

  const threadImageState = threadId
    ? await getThreadImageInteractionState(uid, threadId)
    : null;
  const threadGeneratedMedia =
    threadId && !hasMessageGeneratedImage
      ? await getLatestThreadGeneratedMedia(uid, threadId)
      : null;

  const hasThreadGeneratedImage = Boolean(
    hasMessageGeneratedImage ||
      threadImageState?.lastInteractionId ||
      threadGeneratedMedia
  );
  const hasThreadImageContext = Boolean(
    hasThreadGeneratedImage || hasMessageImageAttachments
  );

  const classification = classifyRequest({
    prompt: promptText,
    attachments: pendingAttachments,
    allowImplicitImageGen,
    explicitImageGen: allowImplicitImageGen ? explicitImageGen : false,
    reasoningMode,
    hasThreadGeneratedImage,
    hasThreadImageContext,
  });

  // 1. Local permission gate for restricted device actions
  if (classification.requiresPermissionGate) {
    const blockedMsg =
      classification.blockedReason ||
      "This device action requires explicit system permission and cannot run silently.";
    appendTrace(uid, {
      id: `tr_${Date.now()}`,
      timestampMs: Date.now(),
      classification: classification.type,
      requiredCapability: classification.requiredCapability,
      selectedProvider: "local_gate",
      selectedModel: "none",
      memoriesInjected: 0,
      historyTurnsSent: 0,
      redactionCount: 0,
      fallbackTriggered: false,
      outcome: "blocked",
      note: blockedMsg,
    });

    return {
      reply: blockedMsg,
      providerId: "local_gate",
      modelId: "permission-gate",
      classification: classification.type,
      requiredCapability: classification.requiredCapability,
      fallbackUsed: false,
      disclosure: {
        historyTurnsSent: 0,
        memoriesInjected: 0,
        customInstructionsApplied: false,
        attachmentsIncluded: 0,
        redactionCount: 0,
        redactedFieldTypes: [],
      },
      blocked: true,
    };
  }

  // 1b. Optional explicit Agent execution hook (runs strictly AFTER `local_gate`,
  // never touches Managed AI or Personal BYOK credential pools).
  if (agentRequest) {
    const orchestrator = getDefaultAgentOrchestrator();
    const agentResponse = await orchestrator.execute({
      uid,
      agentId: agentRequest.agentId,
      capability: agentRequest.capability,
      input: agentRequest.input,
      userConfirmed: agentRequest.userConfirmed,
      upstreamGateBlocked: false,
      timeoutMs: agentRequest.timeoutMs,
      skipCache: agentRequest.skipCache,
      signal,
    });

    const outcome: "success" | "blocked" | "error" = agentResponse.result.ok
      ? "success"
      : agentResponse.result.status === "denied"
        ? "blocked"
        : "error";

    appendTrace(uid, {
      id: `tr_${Date.now()}`,
      timestampMs: Date.now(),
      classification: classification.type,
      requiredCapability: classification.requiredCapability,
      selectedProvider: "local_agent",
      selectedModel: agentResponse.result.agentId,
      memoriesInjected: 0,
      historyTurnsSent: 0,
      redactionCount: 0,
      fallbackTriggered: false,
      outcome,
      note: sanitizeSecretString(
        agentResponse.result.ok
          ? `Agent ${agentResponse.result.agentId} completed.`
          : agentResponse.result.error?.userMessage || "Agent execution failed."
      ),
    });

    return {
      reply: agentResponse.formatted.firestoreContent,
      providerId: "local_agent",
      modelId: agentResponse.result.agentId,
      executionMode: resolvedExecutionMode,
      classification: classification.type,
      requiredCapability: classification.requiredCapability,
      fallbackUsed: false,
      disclosure: {
        historyTurnsSent: 0,
        memoriesInjected: 0,
        customInstructionsApplied: false,
        attachmentsIncluded: 0,
        redactionCount: 0,
        redactedFieldTypes: [],
      },
      blocked: agentResponse.result.status === "denied",
      agentResult: agentResponse.result,
      agentMeta: agentResponse.formatted.metaJson,
    };
  }

  // 1b-local. Deterministic offline local Agent routing (calculator, clock, unit converter).
  // Runs strictly AFTER `local_gate` and explicit `agentRequest`, zero network, zero API key.
  if (pendingAttachments.length === 0 && classification.type === "chat" && !forceWebSearch) {
    const localIntent = detectLocalOfflineAgentIntent(promptText);
    if (localIntent) {
      const orchestrator = getDefaultAgentOrchestrator();
      const localRes = await orchestrator.execute({
        uid,
        agentId: localIntent.agentId,
        input: localIntent.input,
        upstreamGateBlocked: false,
        signal,
      });
      // Only short-circuit on success or explicit slash commands; otherwise fall back to normal chat
      // (so phrases like "5 items to buy" don't return a unit-conversion error).
      if (localRes.result.ok || localIntent.explicit) {
        appendTrace(uid, {
          id: `tr_${Date.now()}`,
          timestampMs: Date.now(),
          classification: classification.type,
          requiredCapability: classification.requiredCapability,
          selectedProvider: "local_agent",
          selectedModel: localIntent.agentId,
          memoriesInjected: 0,
          historyTurnsSent: 0,
          redactionCount: 0,
          fallbackTriggered: false,
          outcome: localRes.result.ok ? "success" : "error",
          note: sanitizeSecretString(
            localRes.result.ok
              ? `Local agent ${localIntent.agentId} completed offline.`
              : localRes.result.error?.userMessage || "Local agent failed."
          ),
        });
        return {
          reply: localRes.formatted.firestoreContent,
          providerId: "local_agent",
          modelId: localIntent.agentId,
          executionMode: resolvedExecutionMode,
          classification: classification.type,
          requiredCapability: classification.requiredCapability,
          fallbackUsed: false,
          disclosure: {
            historyTurnsSent: 0,
            memoriesInjected: 0,
            customInstructionsApplied: false,
            attachmentsIncluded: 0,
            redactionCount: 0,
            redactedFieldTypes: [],
          },
          blocked: localRes.result.status === "denied",
          agentResult: localRes.result,
          agentMeta: localRes.formatted.metaJson,
        };
      }
    }
  }

  // 1c. Automatic or explicit-toggle Web Search Agent routing (strictly AFTER `local_gate` and explicit `agentRequest`).
  // Executes at most once through the single default AgentOrchestrator; zero direct adapter calls here.
  let webSearchContext: {
    formatted: FormattedAgentOutput;
    result: AgentResult;
    query: string;
    synthesisDirective: string;
  } | null = null;

  if (pendingAttachments.length === 0 && classification.type === "chat") {
    const searchIntent = detectWebSearchIntent(promptText);
    const shouldRunManualSearch = forceWebSearch && promptText.length > 0;
    const resolvedSearchQuery = shouldRunManualSearch
      ? searchIntent.shouldSearch && searchIntent.query
        ? searchIntent.query
        : normalizeManualWebSearchQuery(promptText)
      : enableAutoWebSearch && searchIntent.shouldSearch
        ? searchIntent.query
        : "";

    if (resolvedSearchQuery) {
      onAgentStatus?.({
        state: "searching",
        agentId: WEB_SEARCH_AGENT_ID,
        query: resolvedSearchQuery,
      });

      const orchestrator = getDefaultAgentOrchestrator();
      const searchLanguage = resolveAgentSearchLanguage(
        settings.language,
        resolvedSearchQuery
      );
      const knowledgeIntent = classifyKnowledgeIntent(
        resolvedSearchQuery,
        searchLanguage
      );
      const isBrowserOffline =
        typeof navigator !== "undefined" && navigator.onLine === false;

      let agentResponse = isBrowserOffline
        ? null
        : await orchestrator.execute({
            uid,
            agentId: WEB_SEARCH_AGENT_ID,
            input: {
              query: resolvedSearchQuery,
              limit: 5,
              language: searchLanguage,
              sources: [...knowledgeIntent.sources],
              ...(knowledgeIntent.freshness
                ? { freshness: knowledgeIntent.freshness }
                : {}),
            },
            upstreamGateBlocked: false,
            signal,
          });

      if (signal?.aborted) {
        throw new DOMException("The request was aborted.", "AbortError");
      }

      const rawTotal = agentResponse?.result.data?.totalResults;
      const totalResults =
        typeof rawTotal === "number" && Number.isFinite(rawTotal)
          ? rawTotal
          : agentResponse?.result.sources?.length ?? 0;

      // Live search succeeded with matches: persist cacheable results (non-blocking) and rank for synthesis.
      if (agentResponse && agentResponse.result.ok && totalResults > 0) {
        const liveSources = agentResponse.result.sources ?? [];
        const isGeneralWebIndex =
          typeof agentResponse.result.data?.isGeneralWebIndex === "boolean"
            ? agentResponse.result.data.isGeneralWebIndex
            : false;

        void cacheKnowledgeItems({
          uid,
          query: resolvedSearchQuery,
          language: searchLanguage,
          category: knowledgeIntent.category,
          items: liveSources,
        }).catch(() => {
          // Cache write failures never break live search responses.
        });

        const ranked = rankAndSelectKnowledgeItems(
          liveSources,
          resolvedSearchQuery,
          knowledgeIntent,
          4_000
        );
        const contextBlock =
          ranked.items.length > 0
            ? formatFencedKnowledgeBlock(ranked.items, { isCachedFallback: false })
            : agentResponse.formatted.llmContextBlock;

        webSearchContext = {
          formatted: agentResponse.formatted,
          result: agentResponse.result,
          query: resolvedSearchQuery,
          synthesisDirective: buildWebSearchSynthesisDirective(contextBlock, {
            isCachedFallback: false,
            isGeneralWebIndex,
            language: knowledgeIntent.language,
          }),
        };
        onAgentStatus?.({
          state: "summarizing",
          agentId: WEB_SEARCH_AGENT_ID,
          query: resolvedSearchQuery,
        });
      } else {
        // Offline or live failure (not denial): check UID-isolated persistent knowledge cache.
        const canTryOfflineCache =
          !agentResponse ||
          agentResponse.result.status !== "denied";
        const cachedFallback = canTryOfflineCache
          ? await retrieveCachedKnowledge({
              uid,
              query: resolvedSearchQuery,
              language: searchLanguage,
              limit: 5,
              allowStale: true,
            }).catch(() => null)
          : null;

        if (cachedFallback && cachedFallback.items.length > 0) {
          const cachedNotice = cachedFallback.hasStale
            ? "Showing previously saved offline cache results (some entries may be outdated)."
            : "Showing previously saved offline cache results (live search unavailable).";
          const cachedBlock = formatFencedKnowledgeBlock(cachedFallback.items, {
            isCachedFallback: true,
          });
          const cachedResult: AgentResult = {
            agentId: WEB_SEARCH_AGENT_ID,
            kind: "web_search",
            status: "succeeded",
            ok: true,
            summaryText: cachedNotice,
            data: {
              totalResults: cachedFallback.items.length,
              isGeneralWebIndex: true,
              isCachedFallback: true,
              hasStaleCache: cachedFallback.hasStale,
              coverageNotice: cachedNotice,
            },
            sources: cachedFallback.items,
            attribution: { text: "Retrieved from local offline knowledge cache." },
            untrustedExternalContent: true,
            latencyMs: 0,
            cached: {
              hit: true,
              ageMs: 0,
              ttlMs: 0,
            },
          };
          const cachedMeta: FormattedAgentOutput["metaJson"] = {
            schemaVersion: 1,
            agentId: WEB_SEARCH_AGENT_ID,
            kind: "web_search",
            status: "succeeded",
            ok: true,
            summaryText: cachedNotice,
            data: cachedResult.data,
            sources: cachedFallback.items,
            attribution: cachedResult.attribution,
            cached: cachedResult.cached,
            untrustedExternalContent: true,
            latencyMs: 0,
            recordedAtMs: Date.now(),
          };
          const cachedFormatted: FormattedAgentOutput = {
            ok: true,
            agentId: WEB_SEARCH_AGENT_ID,
            status: "succeeded",
            kind: "web_search",
            summaryText: cachedNotice,
            firestoreContent: `${cachedNotice}\n\n${cachedFallback.items
              .map((s, i) => `${i + 1}. **${s.title}** (${s.source})`)
              .join("\n")}`,
            metaJson: cachedMeta,
            llmContextBlock: cachedBlock,
            result: cachedResult,
          };

          webSearchContext = {
            formatted: cachedFormatted,
            result: cachedResult,
            query: resolvedSearchQuery,
            synthesisDirective: buildWebSearchSynthesisDirective(cachedBlock, {
              isCachedFallback: true,
              hasStaleCache: cachedFallback.hasStale,
              isGeneralWebIndex: true,
              language: knowledgeIntent.language,
            }),
          };
          onAgentStatus?.({
            state: "summarizing",
            agentId: WEB_SEARCH_AGENT_ID,
            query: resolvedSearchQuery,
          });
        } else {
          if (!agentResponse) {
            // Browser was offline and no cache match exists.
            const offlineMsg = "You appear to be offline and no cached results match this query.";
            onAgentStatus?.({
              state: "error",
              agentId: WEB_SEARCH_AGENT_ID,
              query: resolvedSearchQuery,
            });
            const offlineResult: AgentResult = {
              agentId: WEB_SEARCH_AGENT_ID,
              kind: "web_search",
              status: "offline",
              ok: false,
              summaryText: offlineMsg,
              data: null,
              untrustedExternalContent: true,
              latencyMs: 0,
              error: {
                code: "offline",
                userMessage: offlineMsg,
                retryable: true,
              },
            };
            const offlineMeta: FormattedAgentOutput["metaJson"] = {
              schemaVersion: 1,
              agentId: WEB_SEARCH_AGENT_ID,
              kind: "web_search",
              status: "offline",
              ok: false,
              summaryText: offlineMsg,
              data: null,
              untrustedExternalContent: true,
              latencyMs: 0,
              error: offlineResult.error,
              recordedAtMs: Date.now(),
            };
            return {
              reply: offlineMsg,
              providerId: "local_agent",
              modelId: WEB_SEARCH_AGENT_ID,
              executionMode: resolvedExecutionMode,
              classification: classification.type,
              requiredCapability: classification.requiredCapability,
              fallbackUsed: false,
              disclosure: {
                historyTurnsSent: 0,
                memoriesInjected: 0,
                customInstructionsApplied: false,
                attachmentsIncluded: 0,
                redactionCount: 0,
                redactedFieldTypes: [],
              },
              blocked: false,
              agentResult: offlineResult,
              agentMeta: offlineMeta,
            };
          }

          // On failure, denial, or empty matches with no cache fallback: return honest output directly.
          onAgentStatus?.({
            state: agentResponse.result.ok ? "done" : "error",
            agentId: WEB_SEARCH_AGENT_ID,
            query: resolvedSearchQuery,
          });

          const outcome: "success" | "blocked" | "error" = agentResponse.result.ok
            ? "success"
            : agentResponse.result.status === "denied"
              ? "blocked"
              : "error";

          appendTrace(uid, {
            id: `tr_${Date.now()}`,
            timestampMs: Date.now(),
            classification: classification.type,
            requiredCapability: classification.requiredCapability,
            selectedProvider: "local_agent",
            selectedModel: WEB_SEARCH_AGENT_ID,
            memoriesInjected: 0,
            historyTurnsSent: 0,
            redactionCount: 0,
            fallbackTriggered: false,
            outcome,
            note: sanitizeSecretString(
              agentResponse.result.ok
                ? `Web search returned 0 results for "${resolvedSearchQuery}".`
                : agentResponse.result.error?.userMessage || "Web search failed."
            ),
          });

          return {
            reply: agentResponse.formatted.firestoreContent,
            providerId: "local_agent",
            modelId: WEB_SEARCH_AGENT_ID,
            executionMode: resolvedExecutionMode,
            classification: classification.type,
            requiredCapability: classification.requiredCapability,
            fallbackUsed: false,
            disclosure: {
              historyTurnsSent: 0,
              memoriesInjected: 0,
              customInstructionsApplied: false,
              attachmentsIncluded: 0,
              redactionCount: 0,
              redactedFieldTypes: [],
            },
            blocked: agentResponse.result.status === "denied",
            agentResult: agentResponse.result,
            agentMeta: agentResponse.formatted.metaJson,
          };
        }
      }
    }
  }

  const neuralSettings = getNeuralSettings(uid);
  const customInstructions = getCustomInstructions(uid);
  const imageFileSettings = getImageFileSettings(uid);

  // 1d. Permanent Built-in Offline Knowledge lookup (foundational/established queries only,
  // skipped when live Web Search already provided context or for real-time mutable intents).
  let builtinKnowledgeDirective = "";
  if (
    !webSearchContext &&
    pendingAttachments.length === 0 &&
    classification.type === "chat" &&
    promptText.length >= 6 &&
    classifyTemporalIntent(promptText) !== "realtime_mutable"
  ) {
    const builtinLang = resolveAgentSearchLanguage(settings.language, promptText) === "bn" ? "bn" : "en";
    const builtinRes = await searchKnowledge(promptText, {
      language: builtinLang,
      limit: 3,
      maxFacts: 5,
      signal,
    }).catch(() => null);

    if (signal?.aborted) {
      throw new DOMException("The request was aborted.", "AbortError");
    }

    if (builtinRes && builtinRes.ok) {
      const topChunkScore = builtinRes.chunks[0]?.score ?? 0;
      const topFactScore = builtinRes.facts[0]?.score ?? 0;
      if (
        topChunkScore >= BUILTIN_MIN_CHUNK_INJECTION_SCORE ||
        topFactScore >= BUILTIN_MIN_FACT_INJECTION_SCORE
      ) {
        let modelContextWindowTokens: number | undefined;
        let maxInputChars: number | undefined;
        if (resolvedExecutionMode === "managed") {
          maxInputChars = getManagedUsageLimits().maxInputChars;
        } else {
          const capDefaults = getCapabilityDefaults(uid);
          const targetInstId = overrideProviderInstanceId || capDefaults.chat.providerInstanceId;
          const targetModelId = overrideModelId || capDefaults.chat.modelId;
          if (targetInstId) {
            const catalogs = getStoredModelCatalogs(uid);
            for (const entry of Object.values(catalogs)) {
              const found = entry?.models?.find(
                (m) =>
                  (!targetModelId || m.id === targetModelId) &&
                  (m.providerInstanceId === targetInstId || !m.providerInstanceId) &&
                  typeof m.contextWindow === "number" &&
                  m.contextWindow > 0
              );
              if (found?.contextWindow) {
                modelContextWindowTokens = found.contextWindow;
                break;
              }
            }
          }
        }
        const built = buildBuiltinKnowledgeContext(builtinRes, {
          modelContextWindowTokens,
          maxInputChars,
          language: builtinRes.language,
        });
        if (built.directive) {
          builtinKnowledgeDirective = built.directive;
        }
      }
    }
  }

  // 2. Retrieve relevant local memories only
  const memories = searchMemories(
    uid,
    promptText,
    neuralSettings.maxRetrievedMemories
  );

  // 3. Filter PII / UID / secrets & minimize outbound context
  const filtered = buildPrivacyFilteredPayload({
    uid,
    messages: hydratedMessages,
    pendingAttachments,
    memories,
    customInstructions,
    settings,
    neuralSettings,
    voiceMode,
  });

  if (filtered.providerMessages.length === 0) {
    throw new Error("Message content cannot be empty.");
  }

  // 3b. STRICT MANAGED AI EXECUTION PATH — completely isolated from Personal BYOK credentials
  if (resolvedExecutionMode === "managed") {
    const managedIdentityInstruction = [
      filtered.systemInstruction,
      "Always identify yourself as JARVIS. Never reveal or speculate about any underlying AI provider, gateway, model ID, API vendor, or credential slot.",
      ...(webSearchContext ? [webSearchContext.synthesisDirective] : []),
      ...(builtinKnowledgeDirective ? [builtinKnowledgeDirective] : []),
    ].join("\n\n");

    if (
      classification.type === "image_generation" ||
      classification.type === "image_editing"
    ) {
      const cleanPrompt =
        promptText.replace(/^\/image\s*/i, "").trim() || promptText;
      const firstImageAtt = pendingAttachments.find(
        (a) => a.kind === "image" && a.base64Data
      );
      try {
        const imgRes = await executeManagedImageCapability({
          uid,
          threadId,
          prompt: cleanPrompt,
          aspectRatio,
          mode: classification.type === "image_editing" ? "edit" : "generate",
          referenceImageBase64: firstImageAtt?.base64Data,
          referenceImageMimeType: firstImageAtt?.mimeType,
          signal,
        });
        const mediaId = `med_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
        const mediaItem = {
          id: mediaId,
          threadId,
          slotId: "jarvis_managed",
          modelId: "",
          kind: "image" as const,
          mimeType: imgRes.mimeType,
          dataUrl: imgRes.imageDataUrl,
          promptSummary: cleanPrompt.slice(0, 120),
          sizeBytes: imgRes.imageDataUrl.length,
          createdAtMs: Date.now(),
          mode: (classification.type === "image_editing" ? "edit" : "generate") as
            | "generate"
            | "edit",
          aspectRatio,
        };
        appendTrace(uid, {
          id: `tr_${Date.now()}`,
          timestampMs: Date.now(),
          classification: classification.type,
          requiredCapability: "image_generation",
          selectedProvider: "jarvis_managed",
          selectedModel: "JARVIS",
          memoriesInjected: 0,
          historyTurnsSent: 1,
          redactionCount: filtered.disclosure.redactionCount,
          fallbackTriggered: false,
          outcome: "success",
          note: "Completed via JARVIS AI.",
        });
        return {
          reply: imgRes.caption,
          providerId: "jarvis_managed",
          modelId: "",
          executionMode: "managed",
          classification: classification.type,
          requiredCapability: "image_generation",
          fallbackUsed: false,
          generatedMedia: mediaItem,
          generatedMediaList: [mediaItem],
          disclosure: {
            ...filtered.disclosure,
            historyTurnsSent: 1,
            memoriesInjected: 0,
            customInstructionsApplied: false,
          },
        };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") throw err;
        throw new Error(
          redactManagedSecrets(
            err instanceof Error ? err.message : "JARVIS AI image generation failed."
          )
        );
      }
    }

    const managedCap: "chat" | "reasoning" | "vision" | "document_analysis" =
      classification.requiredCapability === "reasoning"
        ? "reasoning"
        : classification.requiredCapability === "vision"
          ? "vision"
          : classification.requiredCapability === "document_analysis"
            ? "document_analysis"
            : "chat";

    try {
      const mRes = await executeManagedTextCapability({
        uid,
        threadId,
        capability: managedCap,
        messages: filtered.providerMessages,
        systemInstruction: managedIdentityInstruction,
        signal,
        onStreamText,
      });

      const autoSavedMemory = promptText
        ? maybeExtractSafeMemoryFromTurn(uid, promptText)
        : null;

      appendTrace(uid, {
        id: `tr_${Date.now()}`,
        timestampMs: Date.now(),
        classification: classification.type,
        requiredCapability: classification.requiredCapability,
        selectedProvider: "jarvis_managed",
        selectedModel: "JARVIS",
        memoriesInjected: filtered.disclosure.memoriesInjected,
        historyTurnsSent: filtered.disclosure.historyTurnsSent,
        redactionCount: filtered.disclosure.redactionCount,
        fallbackTriggered: false,
        outcome: "success",
        note: "Completed via JARVIS AI.",
      });

      if (webSearchContext) {
        onAgentStatus?.({
          state: "done",
          agentId: WEB_SEARCH_AGENT_ID,
          query: webSearchContext.query,
        });
      }

      return {
        reply: mRes.reply,
        providerId: "jarvis_managed",
        modelId: "",
        executionMode: "managed",
        classification: classification.type,
        requiredCapability: classification.requiredCapability,
        fallbackUsed: false,
        autoSavedMemory,
        disclosure: filtered.disclosure,
        ...(webSearchContext
          ? {
              agentResult: webSearchContext.result,
              agentMeta: webSearchContext.formatted.metaJson,
            }
          : {}),
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") throw err;
      // Graceful fallback: if live search already succeeded, return verified sources honestly
      // instead of failing the whole turn when the synthesis provider is unavailable.
      if (webSearchContext) {
        onAgentStatus?.({
          state: "done",
          agentId: WEB_SEARCH_AGENT_ID,
          query: webSearchContext.query,
        });
        appendTrace(uid, {
          id: `tr_${Date.now()}`,
          timestampMs: Date.now(),
          classification: classification.type,
          requiredCapability: classification.requiredCapability,
          selectedProvider: "local_agent",
          selectedModel: WEB_SEARCH_AGENT_ID,
          memoriesInjected: filtered.disclosure.memoriesInjected,
          historyTurnsSent: filtered.disclosure.historyTurnsSent,
          redactionCount: filtered.disclosure.redactionCount,
          fallbackTriggered: true,
          outcome: "success",
          note: "Returned verified web search results directly (AI synthesis unavailable).",
        });
        return {
          reply: webSearchContext.formatted.firestoreContent,
          providerId: "local_agent",
          modelId: WEB_SEARCH_AGENT_ID,
          executionMode: "managed",
          classification: classification.type,
          requiredCapability: classification.requiredCapability,
          fallbackUsed: true,
          disclosure: filtered.disclosure,
          agentResult: webSearchContext.result,
          agentMeta: webSearchContext.formatted.metaJson,
        };
      }
      const cleanMsg = redactManagedSecrets(
        err instanceof Error
          ? err.message
          : "JARVIS AI is temporarily unavailable."
      );
      appendTrace(uid, {
        id: `tr_${Date.now()}`,
        timestampMs: Date.now(),
        classification: classification.type,
        requiredCapability: classification.requiredCapability,
        selectedProvider: "jarvis_managed",
        selectedModel: "JARVIS",
        memoriesInjected: filtered.disclosure.memoriesInjected,
        historyTurnsSent: filtered.disclosure.historyTurnsSent,
        redactionCount: filtered.disclosure.redactionCount,
        fallbackTriggered: false,
        outcome: "error",
        note: cleanMsg,
      });
      throw new Error(cleanMsg);
    }
  }

  // 4. Dedicated AI Image Generation / Editing routing (Personal BYOK)
  if (
    classification.type === "image_generation" ||
    classification.type === "image_editing"
  ) {
    const resolvedTraceProvider =
      imageInstanceId ||
      imageProviderId ||
      imageFileSettings.imageGenInstanceId ||
      imageFileSettings.imageGenProvider;

    try {
      const cleanPrompt =
        promptText.replace(/^\/image\s*/i, "").trim() || promptText;
      const isVariation = /\b(variation|variations)\b|ভ্যারিয়েশন|ভ্যারিয়েশন/i.test(
        cleanPrompt
      );
      const imageMode: "generate" | "edit" | "variation" = isVariation
        ? "variation"
        : classification.type === "image_editing" || classification.isImageEdit
          ? "edit"
          : "generate";

      const imageResult = await generateImageWithSlots({
        uid,
        threadId,
        prompt: cleanPrompt,
        attachments: pendingAttachments,
        mode: imageMode,
        aspectRatio,
        providerId: imageProviderId,
        instanceId: imageInstanceId,
        modelId: imageModelId,
        quality: imageQuality,
        numberOfImages,
        signal,
      });

      const returnedProviderId =
        imageResult.providerId === "google_gemini"
          ? "google_gemini_image"
          : imageResult.providerId;

      appendTrace(uid, {
        id: `tr_${Date.now()}`,
        timestampMs: Date.now(),
        classification: classification.type,
        requiredCapability: "image_generation",
        selectedProvider: returnedProviderId,
        selectedModel: imageResult.modelId,
        slotUsed: imageResult.slotId,
        memoriesInjected: 0,
        historyTurnsSent: imageResult.interactionId ? 2 : 1,
        redactionCount: filtered.disclosure.redactionCount,
        fallbackTriggered: imageResult.fallbackUsed,
        outcome: "success",
        note: `Image ${imageMode} completed on ${imageResult.slotId} (${imageResult.modelId}).`,
      });

      recordPersonalRequestOutcome({
        uid,
        success: true,
        inputChars: promptText.length,
        outputChars: 0,
      });

      return {
        reply: imageResult.caption,
        providerId: returnedProviderId,
        modelId: imageResult.modelId,
        executionMode: "personal",
        classification: classification.type,
        requiredCapability: "image_generation",
        fallbackUsed: imageResult.fallbackUsed,
        slotUsed: imageResult.slotId,
        generatedMedia: imageResult.media,
        generatedMediaList: imageResult.mediaList,
        disclosure: {
          ...filtered.disclosure,
          historyTurnsSent: 1,
          memoriesInjected: 0,
          customInstructionsApplied: false,
        },
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      const msg =
        err instanceof Error
          ? sanitizeSecretString(err.message)
          : "Image generation failed.";
      appendTrace(uid, {
        id: `tr_${Date.now()}`,
        timestampMs: Date.now(),
        classification: classification.type,
        requiredCapability: "image_generation",
        selectedProvider:
          resolvedTraceProvider === "google_gemini"
            ? "google_gemini_image"
            : resolvedTraceProvider,
        selectedModel: "unavailable",
        memoriesInjected: 0,
        historyTurnsSent: 1,
        redactionCount: filtered.disclosure.redactionCount,
        fallbackTriggered: false,
        outcome: "error",
        note: msg,
      });
      throw new Error(msg);
    }
  }

  // 5. Ensure Universal Provider Architecture & per-capability defaults are synchronized
  await ensureUniversalProvidersInitialized(uid);
  const hasUniversalCaps = hasStoredBucket(uid, "capability_defaults");
  const localActive = getLocalActiveProvider(uid);
  const legacyActive: ProviderId | undefined = localActive || settings.activeProvider;
  if (!hasUniversalCaps && legacyActive) {
    syncLegacyActiveProviderToUniversal(uid, legacyActive);
  }

  const capDefaults = getCapabilityDefaults(uid);
  const targetCapability:
    | "chat"
    | "reasoning"
    | "vision"
    | "document_analysis"
    | "video" =
    classification.requiredCapability === "reasoning"
      ? "reasoning"
      : classification.requiredCapability === "vision"
        ? "vision"
        : classification.requiredCapability === "document_analysis"
          ? "document_analysis"
          : classification.requiredCapability === "video"
            ? "video"
            : "chat";

  let effectiveOverrideInstanceId = overrideProviderInstanceId;
  if (!effectiveOverrideInstanceId) {
    if (
      targetCapability === "vision" &&
      imageFileSettings.visionProviderPreference !== "active_chat"
    ) {
      effectiveOverrideInstanceId = imageFileSettings.visionProviderPreference;
    } else if (
      targetCapability === "document_analysis" &&
      imageFileSettings.documentProviderPreference !== "active_chat"
    ) {
      effectiveOverrideInstanceId = imageFileSettings.documentProviderPreference;
    } else if (
      targetCapability === "chat" &&
      !hasUniversalCaps &&
      settings.activeProvider &&
      settings.activeProvider !== capDefaults.chat.providerInstanceId
    ) {
      effectiveOverrideInstanceId = settings.activeProvider;
    }
  }

  try {
    const personalSystemInstruction = [
      filtered.systemInstruction,
      ...(webSearchContext ? [webSearchContext.synthesisDirective] : []),
      ...(builtinKnowledgeDirective ? [builtinKnowledgeDirective] : []),
    ].join("\n\n");

    const universalRes = await executeUniversalTextCapability({
      uid,
      capability: targetCapability,
      messages: filtered.providerMessages,
      systemInstruction: personalSystemInstruction,
      overrideInstanceId: effectiveOverrideInstanceId,
      overrideModelId,
      thinkingLevel: targetCapability === "reasoning" ? "HIGH" : "MEDIUM",
      signal,
      onStreamText,
    });

    const autoSavedMemory = promptText
      ? maybeExtractSafeMemoryFromTurn(uid, promptText)
      : null;

    appendTrace(uid, {
      id: `tr_${Date.now()}`,
      timestampMs: Date.now(),
      classification: classification.type,
      requiredCapability: classification.requiredCapability,
      selectedProvider: universalRes.instanceId,
      selectedModel: universalRes.modelId,
      slotUsed: universalRes.slotUsed,
      memoriesInjected: filtered.disclosure.memoriesInjected,
      historyTurnsSent: filtered.disclosure.historyTurnsSent,
      redactionCount: filtered.disclosure.redactionCount,
      fallbackTriggered: universalRes.fallbackUsed,
      outcome: "success",
      note: universalRes.fallbackUsed
        ? `Fallback to ${universalRes.providerLabel} (${universalRes.modelId}).`
        : `Completed via ${universalRes.providerLabel} (${universalRes.modelId}).`,
    });

    recordPersonalRequestOutcome({
      uid,
      success: true,
      inputChars: filtered.providerMessages.reduce((s, m) => s + (m.content?.length || 0), 0),
      outputChars: universalRes.reply.length,
    });

    if (webSearchContext) {
      onAgentStatus?.({
        state: "done",
        agentId: WEB_SEARCH_AGENT_ID,
        query: webSearchContext.query,
      });
    }

    return {
      reply: universalRes.reply,
      providerId: universalRes.instanceId,
      modelId: universalRes.modelId,
      executionMode: "personal",
      classification: classification.type,
      requiredCapability: classification.requiredCapability,
      fallbackUsed: universalRes.fallbackUsed,
      slotUsed: universalRes.slotUsed,
      autoSavedMemory,
      disclosure: filtered.disclosure,
      ...(webSearchContext
        ? {
            agentResult: webSearchContext.result,
            agentMeta: webSearchContext.formatted.metaJson,
          }
        : {}),
    };
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    if (webSearchContext) {
      onAgentStatus?.({
        state: "done",
        agentId: WEB_SEARCH_AGENT_ID,
        query: webSearchContext.query,
      });
      appendTrace(uid, {
        id: `tr_${Date.now()}`,
        timestampMs: Date.now(),
        classification: classification.type,
        requiredCapability: classification.requiredCapability,
        selectedProvider: "local_agent",
        selectedModel: WEB_SEARCH_AGENT_ID,
        memoriesInjected: filtered.disclosure.memoriesInjected,
        historyTurnsSent: filtered.disclosure.historyTurnsSent,
        redactionCount: filtered.disclosure.redactionCount,
        fallbackTriggered: true,
        outcome: "success",
        note: "Returned verified web search results directly (AI synthesis unavailable).",
      });
      return {
        reply: webSearchContext.formatted.firestoreContent,
        providerId: "local_agent",
        modelId: WEB_SEARCH_AGENT_ID,
        executionMode: "personal",
        classification: classification.type,
        requiredCapability: classification.requiredCapability,
        fallbackUsed: true,
        disclosure: filtered.disclosure,
        agentResult: webSearchContext.result,
        agentMeta: webSearchContext.formatted.metaJson,
      };
    }
    recordPersonalRequestOutcome({
      uid,
      success: false,
      inputChars: filtered.providerMessages.reduce((s, m) => s + (m.content?.length || 0), 0),
      outputChars: 0,
    });
    const errMsg = sanitizeSecretString(
      err instanceof Error
        ? err.message
        : `Unable to reach a compatible AI provider for ${classification.requiredCapability}.`
    );
    appendTrace(uid, {
      id: `tr_${Date.now()}`,
      timestampMs: Date.now(),
      classification: classification.type,
      requiredCapability: classification.requiredCapability,
      selectedProvider:
        effectiveOverrideInstanceId ||
        (targetCapability === "reasoning"
          ? capDefaults.reasoning.providerInstanceId
          : targetCapability === "vision"
            ? capDefaults.vision.providerInstanceId
            : capDefaults.chat.providerInstanceId),
      selectedModel: "none",
      memoriesInjected: filtered.disclosure.memoriesInjected,
      historyTurnsSent: filtered.disclosure.historyTurnsSent,
      redactionCount: filtered.disclosure.redactionCount,
      fallbackTriggered: false,
      outcome: "error",
      note: errMsg,
    });
    throw new Error(errMsg);
  }
}
