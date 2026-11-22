import type { NeuralExecutionTrace, ProviderId } from "../../types/jarvis";
import { getCustomInstructions } from "../customInstructionsService";
import { generateImageWithSlots } from "../imageGenService";
import {
  getImageFileSettings,
  getNeuralSettings,
} from "../localAccountStore";
import {
  maybeExtractSafeMemoryFromTurn,
  searchMemories,
} from "../memoryService";
import {
  getProviderImplementation,
  PROVIDER_CATALOG,
} from "../providers/providerRegistry";
import { ProviderRequestError } from "../providers/types";
import {
  getQuotaSlotState,
  recordSlotFailure,
  recordSlotSuccess,
} from "../quotaManager";
import {
  getLocalActiveProvider,
  getLocalApiKey,
  getLocalProviderPrefs,
  sanitizeSecretString,
} from "../secureKeyStorage";
import {
  getCompatibleFallbackProviders,
  isProviderCapable,
} from "./capabilityMatrix";
import { buildPrivacyFilteredPayload } from "./privacyFilter";
import { classifyRequest } from "./requestClassifier";
import type { NeuralExecuteInput, NeuralExecuteOutput } from "./types";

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
    messages,
    settings,
    pendingAttachments = [],
    explicitImageGen = false,
    voiceMode = false,
    signal,
  } = input;

  const lastUserMsg = [...messages].reverse().find((m) => m.role === "user");
  const promptText = (lastUserMsg?.content || "").trim();
  if (!promptText && pendingAttachments.length === 0) {
    throw new Error("Message content cannot be empty.");
  }

  const classification = classifyRequest({
    prompt: promptText,
    attachments: pendingAttachments,
    explicitImageGen,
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

  const neuralSettings = getNeuralSettings(uid);
  const customInstructions = getCustomInstructions(uid);
  const imageFileSettings = getImageFileSettings(uid);

  // 2. Retrieve relevant local memories only
  const memories = searchMemories(
    uid,
    promptText,
    neuralSettings.maxRetrievedMemories
  );

  // 3. Filter PII / UID / secrets & minimize outbound context
  const filtered = buildPrivacyFilteredPayload({
    uid,
    messages,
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

  // 4. Dedicated 3-Slot Gemini Image Generation routing
  if (classification.type === "image_generation") {
    try {
      const cleanPrompt = promptText.replace(/^\/image\s*/i, "").trim() || promptText;
      const imageResult = await generateImageWithSlots({
        uid,
        prompt: cleanPrompt,
        attachments: pendingAttachments,
        signal,
      });

      appendTrace(uid, {
        id: `tr_${Date.now()}`,
        timestampMs: Date.now(),
        classification: "image_generation",
        requiredCapability: "image_generation",
        selectedProvider: "google_gemini_image",
        selectedModel: imageResult.modelId,
        slotUsed: imageResult.slotId,
        memoriesInjected: 0,
        historyTurnsSent: 1,
        redactionCount: filtered.disclosure.redactionCount,
        fallbackTriggered: imageResult.fallbackUsed,
        outcome: "success",
        note: `Image generated on ${imageResult.slotId}.`,
      });

      return {
        reply: imageResult.caption,
        providerId: "google_gemini_image",
        modelId: imageResult.modelId,
        classification: "image_generation",
        requiredCapability: "image_generation",
        fallbackUsed: imageResult.fallbackUsed,
        slotUsed: imageResult.slotId,
        generatedMedia: imageResult.media,
        disclosure: {
          ...filtered.disclosure,
          historyTurnsSent: 1,
          memoriesInjected: 0,
          customInstructionsApplied: false,
        },
      };
    } catch (err) {
      const msg =
        err instanceof Error
          ? sanitizeSecretString(err.message)
          : "Image generation failed.";
      appendTrace(uid, {
        id: `tr_${Date.now()}`,
        timestampMs: Date.now(),
        classification: "image_generation",
        requiredCapability: "image_generation",
        selectedProvider: "google_gemini_image",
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

  // 5. Determine primary provider (honoring user's active provider as single source of truth)
  const localActive = getLocalActiveProvider(uid);
  const activeChatProvider: ProviderId =
    localActive || settings.activeProvider;

  let primaryProviderId: ProviderId = activeChatProvider;
  if (
    classification.requiredCapability === "vision" &&
    imageFileSettings.visionProviderPreference !== "active_chat"
  ) {
    primaryProviderId = imageFileSettings.visionProviderPreference;
  } else if (
    classification.requiredCapability === "document_analysis" &&
    imageFileSettings.documentProviderPreference !== "active_chat"
  ) {
    primaryProviderId = imageFileSettings.documentProviderPreference;
  }

  const attemptProvider = async (
    pid: ProviderId
  ): Promise<{ reply: string; modelId: string }> => {
    const meta = PROVIDER_CATALOG[pid];
    const provider = getProviderImplementation(pid);
    const apiKey = (await getLocalApiKey(uid, pid)).trim();
    if (!apiKey) {
      throw new ProviderRequestError(
        `${meta.name} API key is missing. Add your own key in Settings > AI Chat APIs.`,
        { errorType: "auth", statusCode: 401 }
      );
    }

    const slotQuota = getQuotaSlotState(uid, pid, { hasApiKey: true });
    if (slotQuota.availability === "cooldown" && slotQuota.cooldownUntilMs) {
      const waitSecs = Math.max(
        1,
        Math.ceil((slotQuota.cooldownUntilMs - Date.now()) / 1000)
      );
      throw new ProviderRequestError(
        `${meta.name} is cooling down after rate limit (~${waitSecs}s remaining).`,
        { errorType: "quota", statusCode: 429 }
      );
    }

    const prefs = getLocalProviderPrefs(uid, pid);
    try {
      const response = await provider.generateResponse(
        filtered.providerMessages,
        filtered.systemInstruction,
        {
          providerId: pid,
          apiKey,
          customEndpoint: meta.supportsCustomEndpoint
            ? prefs.customEndpoint || undefined
            : undefined,
          thinkingLevel: "MEDIUM",
          cacheScope: uid,
        },
        signal,
        { requiredCapability: classification.requiredCapability }
      );

      const cleanReply = response.reply.trim();
      if (!cleanReply) {
        throw new ProviderRequestError(
          `${meta.name} returned an empty response. Please retry.`,
          { errorType: "other", rateLimitHeaders: response.rateLimitHeaders }
        );
      }

      recordSlotSuccess(uid, pid, response.rateLimitHeaders);
      return {
        reply: cleanReply,
        modelId: response.modelId || "dynamic",
      };
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      if (err instanceof ProviderRequestError) {
        if (err.errorType !== "unsupported") {
          recordSlotFailure(uid, pid, {
            errorType: err.errorType,
            message: err.message,
            retryAfterHeader: err.retryAfterHeader,
            rateLimitHeaders: err.rateLimitHeaders,
          });
        }
        throw err;
      }
      const msg = err instanceof Error ? err.message : "Provider request failed.";
      recordSlotFailure(uid, pid, { errorType: "other", message: msg });
      throw new ProviderRequestError(sanitizeSecretString(msg), {
        errorType: "other",
      });
    }
  };

  // Check if primary provider even has its key configured first:
  // If user selected Groq cleanly and Groq has NO key configured, we fail loudly with the missing-key error (NO silent Gemini override).
  const primaryApiKey = (await getLocalApiKey(uid, primaryProviderId)).trim();
  const primaryCapable = isProviderCapable(primaryProviderId, classification);

  let usedProviderId: ProviderId = primaryProviderId;
  let resultData: { reply: string; modelId: string } | null = null;
  let fallbackUsed = false;
  let primaryError: ProviderRequestError | null = null;

  if (!primaryApiKey) {
    throw new Error(
      `${PROVIDER_CATALOG[primaryProviderId].name} API key is missing. Add your own key in Settings > AI Chat APIs.`
    );
  }

  if (primaryCapable) {
    try {
      resultData = await attemptProvider(primaryProviderId);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        throw err;
      }
      primaryError =
        err instanceof ProviderRequestError
          ? err
          : new ProviderRequestError(
              err instanceof Error ? err.message : "Primary provider failed.",
              { errorType: "other" }
            );
    }
  } else {
    primaryError = new ProviderRequestError(
      `${PROVIDER_CATALOG[primaryProviderId].name} does not natively support ${
        classification.hasBinaryPdf ? "binary PDF analysis" : classification.requiredCapability
      }.`,
      { errorType: "unsupported" }
    );
  }

  // Compatible-capability-only fallback when enabled and failure is quota / rate-limit / capability unsupported
  const allowFallbackOnPrimaryError =
    primaryError !== null &&
    neuralSettings.enableProviderFallback &&
    (primaryError.errorType === "quota" ||
      primaryError.errorType === "unsupported");

  if (!resultData && allowFallbackOnPrimaryError) {
    const candidates = getCompatibleFallbackProviders(
      primaryProviderId,
      classification
    );
    for (const candidateId of candidates) {
      const candidateKey = (await getLocalApiKey(uid, candidateId)).trim();
      if (!candidateKey) continue;
      const quota = getQuotaSlotState(uid, candidateId, { hasApiKey: true });
      if (quota.availability === "cooldown" || quota.availability === "auth_required") {
        continue;
      }
      try {
        resultData = await attemptProvider(candidateId);
        usedProviderId = candidateId;
        fallbackUsed = true;
        break;
      } catch (fallbackErr) {
        if (fallbackErr instanceof DOMException && fallbackErr.name === "AbortError") {
          throw fallbackErr;
        }
        // Keep trying next compatible candidate
      }
    }
  }

  if (!resultData) {
    const errMsg = sanitizeSecretString(
      primaryError?.message ||
        `Unable to reach a compatible AI provider for ${classification.requiredCapability}.`
    );
    appendTrace(uid, {
      id: `tr_${Date.now()}`,
      timestampMs: Date.now(),
      classification: classification.type,
      requiredCapability: classification.requiredCapability,
      selectedProvider: primaryProviderId,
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

  // Extract explicit safe memory cue only on successful user turns
  const autoSavedMemory = promptText
    ? maybeExtractSafeMemoryFromTurn(uid, promptText)
    : null;

  appendTrace(uid, {
    id: `tr_${Date.now()}`,
    timestampMs: Date.now(),
    classification: classification.type,
    requiredCapability: classification.requiredCapability,
    selectedProvider: usedProviderId,
    selectedModel: resultData.modelId,
    memoriesInjected: filtered.disclosure.memoriesInjected,
    historyTurnsSent: filtered.disclosure.historyTurnsSent,
    redactionCount: filtered.disclosure.redactionCount,
    fallbackTriggered: fallbackUsed,
    outcome: "success",
    note: fallbackUsed
      ? `Fallback from ${primaryProviderId} to ${usedProviderId} (${resultData.modelId}).`
      : `Completed via ${usedProviderId} (${resultData.modelId}).`,
  });

  return {
    reply: resultData.reply,
    providerId: usedProviderId,
    modelId: resultData.modelId,
    classification: classification.type,
    requiredCapability: classification.requiredCapability,
    fallbackUsed,
    autoSavedMemory,
    disclosure: filtered.disclosure,
  };
}
