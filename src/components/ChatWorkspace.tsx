import {
  ArrowDown,
  ArrowUp,
  AudioLines,
  Brain,
  Check,
  Copy,
  FileText,
  Globe,
  Loader2,
  Mic,
  MicOff,
  PanelLeft,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Share2,
  Square,
  SquarePen,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import {
  memo,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  APP_NAME,
  PROMPT_SUGGESTIONS,
  UNIVERSAL_PROVIDER_TEMPLATES,
} from "../constants/jarvisDefaults";
import { processAttachmentFile } from "../services/fileProcessor";
import { isGatewayProviderType } from "../services/providers/officialKeyLinks";
import {
  filterModelsByCapability,
  getMergedModelsForInstance,
} from "../services/providers/universalModelRegistry";
import {
  getLastRuntimeSelection,
  isAutoModelSelection,
  subscribeRuntimeModelSelection,
  type RuntimeModelSelection,
} from "../services/routing/dynamicModelRouter";
import {
  startUniversalVoiceDictation,
  unlockAudioPlayback,
} from "../services/voiceService";
import type {
  AiExecutionMode,
  AssistantSettings,
  CapabilityDefaultsMap,
  ChatAttachment,
  ChatMessage,
  PublicProviderView,
  UniversalProviderInstance,
} from "../types/jarvis";
import type { NeuralAgentStatusUpdate } from "../services/neural/types";
import { WebSearchSourcesCard } from "./agents/WebSearchSourcesCard";
import { MarkdownMessage } from "./MarkdownMessage";

interface ChatWorkspaceProps {
  uid?: string | null;
  messages: ChatMessage[];
  activeThreadId?: string;
  activeThreadTitle?: string;
  settings: AssistantSettings;
  executionMode?: AiExecutionMode;
  managedConfigured?: boolean;
  activeProviderInfo?: PublicProviderView;
  universalProviders?: UniversalProviderInstance[];
  capabilityDefaults?: CapabilityDefaultsMap;
  isGenerating: boolean;
  agentStatus?: NeuralAgentStatusUpdate | null;
  isSpeaking: boolean;
  voiceError?: string | null;
  selectedOverrideInstanceId?: string;
  selectedOverrideModelId?: string;
  reasoningMode?: boolean;
  sidebarOpen?: boolean;
  onOverrideProviderChange?: (instanceId: string) => void;
  onOverrideModelChange?: (modelId: string) => void;
  onToggleReasoningMode?: () => void;
  onRetryLastUserPrompt?: () => void;
  onOpenMenu: () => void;
  onOpenAiProvider: () => void;
  onNewChat: () => void;
  onSendMessage: (
    text: string,
    options?: {
      attachments?: ChatAttachment[];
      reasoningMode?: boolean;
      forceWebSearch?: boolean;
      overrideProviderInstanceId?: string;
      overrideModelId?: string;
    }
  ) => void;
  onStopGeneration: () => void;
  onRegenerateMessage: (assistantMsgId: string) => void;
  onRetryFailedMessage: (failedMsgId: string) => void;
  onEnterVoiceMode: () => void;
  onSpeakMessage: (text: string) => void;
  onStopSpeaking: () => void;
}

interface PreviewTarget {
  id: string;
  dataUrl: string;
  title: string;
}

interface MessageRowProps {
  msg: ChatMessage;
  isManagedMode: boolean;
  isStreaming: boolean;
  isGenerating: boolean;
  isSpeakingThis: boolean;
  isCopied: boolean;
  isShared: boolean;
  onPreviewImage: (target: PreviewTarget) => void;
  onCopy: (id: string, text: string) => void;
  onShare: (id: string, text: string) => void;
  onRegenerate: (id: string) => void;
  onRetryFailed: (id: string) => void;
  onOpenAiProvider: () => void;
  onSpeak: (id: string, text: string) => void;
  onStopSpeaking: () => void;
  onStopGeneration: () => void;
}

const MessageRow = memo(function MessageRow({
  msg,
  isManagedMode,
  isStreaming,
  isGenerating,
  isSpeakingThis,
  isCopied,
  isShared,
  onPreviewImage,
  onCopy,
  onShare,
  onRegenerate,
  onRetryFailed,
  onOpenAiProvider,
  onSpeak,
  onStopSpeaking,
  onStopGeneration,
}: MessageRowProps) {
  if (msg.role === "user") {
    return (
      <div className="flex flex-col items-end">
        <div className="max-w-[85%] sm:max-w-[75%] space-y-2 rounded-3xl rounded-br-lg bg-zinc-100 px-4 py-2.5 text-[15px] leading-[1.6] text-zinc-900 break-words whitespace-pre-wrap dark:bg-[#232734] dark:text-zinc-100">
          {msg.attachments && msg.attachments.length > 0 && (
            <div className="flex flex-wrap gap-2">
              {msg.attachments.map((att) =>
                att.kind === "image" && att.previewDataUrl ? (
                  <button
                    key={att.id}
                    type="button"
                    onClick={() =>
                      onPreviewImage({
                        id: att.id,
                        dataUrl: att.previewDataUrl!,
                        title: att.name,
                      })
                    }
                    aria-label={`Preview ${att.name}`}
                    className="block overflow-hidden rounded-xl border border-zinc-200 dark:border-zinc-700"
                  >
                    <img
                      src={att.previewDataUrl}
                      alt={att.name}
                      className="h-24 w-24 object-cover"
                    />
                  </button>
                ) : (
                  <div
                    key={att.id}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2.5 py-1 text-xs text-zinc-700 dark:border-zinc-700 dark:bg-zinc-900/70 dark:text-zinc-200"
                  >
                    <FileText className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400" />
                    <span className="max-w-[140px] truncate">{att.name}</span>
                  </div>
                )
              )}
            </div>
          )}
          {msg.content && <p>{msg.content}</p>}
        </div>
      </div>
    );
  }

  return (
    <div className="w-full max-w-full">
      {msg.error ? (
        <div className="rounded-2xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-800 dark:border-rose-500/25 dark:bg-rose-950/30 dark:text-rose-200">
          <p className="leading-relaxed">{msg.content}</p>
          <div className="mt-2.5 flex flex-wrap gap-2">
            <button
              type="button"
              onClick={() => onRetryFailed(msg.id)}
              disabled={isGenerating}
              className="inline-flex min-h-[38px] items-center gap-1.5 rounded-lg bg-rose-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-rose-700 disabled:opacity-50 dark:bg-rose-500/25 dark:text-rose-100 dark:hover:bg-rose-500/35 transition-colors"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              <span>Retry</span>
            </button>
            <button
              type="button"
              onClick={onOpenAiProvider}
              className="inline-flex min-h-[38px] items-center rounded-lg border border-rose-200 bg-white px-3 py-1.5 text-xs font-medium text-rose-900 hover:bg-rose-100/60 dark:border-white/15 dark:bg-white/5 dark:text-zinc-200 dark:hover:bg-white/10 transition-colors"
            >
              AI Providers
            </button>
          </div>
        </div>
      ) : (
        <div className="space-y-2">
          <MarkdownMessage content={msg.content} isStreaming={isStreaming} />

          {!isStreaming &&
            msg.agentMeta &&
            (msg.agentMeta.kind === "web_search" ||
              msg.agentMeta.agentId === "net.web_search") && (
              <WebSearchSourcesCard agentMeta={msg.agentMeta} />
            )}

          {isStreaming ? (
            <div className="flex items-center gap-2 pt-1">
              <Loader2 className="h-3.5 w-3.5 animate-spin text-zinc-400" />
              <span className="text-xs text-zinc-500 dark:text-zinc-400">
                Responding...
              </span>
              <button
                type="button"
                onClick={onStopGeneration}
                className="ml-auto inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 text-xs font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 transition-colors"
              >
                <Square className="h-3 w-3 fill-current" />
                <span>Stop</span>
              </button>
            </div>
          ) : (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
              <div className="flex flex-wrap items-center gap-0.5 text-xs text-zinc-500 dark:text-zinc-400">
                <button
                  type="button"
                  onClick={() => onCopy(msg.id, msg.content)}
                  aria-label="Copy response"
                  className="inline-flex min-h-[36px] min-w-[36px] items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-white/5 dark:hover:text-zinc-100 transition-colors"
                >
                  {isCopied ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span className="text-emerald-600 dark:text-emerald-400">
                        Copied
                      </span>
                    </>
                  ) : (
                    <>
                      <Copy className="h-3.5 w-3.5" />
                      <span>Copy</span>
                    </>
                  )}
                </button>

                <button
                  type="button"
                  onClick={() => onRegenerate(msg.id)}
                  disabled={isGenerating}
                  aria-label="Regenerate response"
                  className="inline-flex min-h-[36px] min-w-[36px] items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-zinc-100 hover:text-zinc-900 disabled:opacity-40 dark:hover:bg-white/5 dark:hover:text-zinc-100 transition-colors"
                >
                  <RefreshCw className="h-3.5 w-3.5" />
                  <span>Regenerate</span>
                </button>

                {isSpeakingThis ? (
                  <button
                    type="button"
                    onClick={onStopSpeaking}
                    aria-label="Stop reading aloud"
                    className="inline-flex min-h-[36px] min-w-[36px] items-center gap-1.5 rounded-lg px-2 py-1 text-zinc-900 bg-zinc-100 dark:bg-white/10 dark:text-zinc-100 transition-colors"
                  >
                    <VolumeX className="h-3.5 w-3.5" />
                    <span>Stop</span>
                  </button>
                ) : (
                  <button
                    type="button"
                    onClick={() => {
                      unlockAudioPlayback();
                      onSpeak(msg.id, msg.content);
                    }}
                    aria-label="Read aloud"
                    className="inline-flex min-h-[36px] min-w-[36px] items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-white/5 dark:hover:text-zinc-100 transition-colors"
                  >
                    <Volume2 className="h-3.5 w-3.5" />
                    <span>Read</span>
                  </button>
                )}

                <button
                  type="button"
                  onClick={() => onShare(msg.id, msg.content)}
                  aria-label="Share response"
                  className="inline-flex min-h-[36px] min-w-[36px] items-center gap-1.5 rounded-lg px-2 py-1 hover:bg-zinc-100 hover:text-zinc-900 dark:hover:bg-white/5 dark:hover:text-zinc-100 transition-colors"
                >
                  {isShared ? (
                    <>
                      <Check className="h-3.5 w-3.5 text-emerald-600 dark:text-emerald-400" />
                      <span className="text-emerald-600 dark:text-emerald-400">
                        Shared
                      </span>
                    </>
                  ) : (
                    <>
                      <Share2 className="h-3.5 w-3.5" />
                      <span>Share</span>
                    </>
                  )}
                </button>
              </div>

              {msg.neuralMeta && (
                <span className="text-[11px] text-zinc-400 dark:text-zinc-500 truncate max-w-full">
                  {isManagedMode || msg.neuralMeta.providerLabel === "JARVIS"
                    ? "JARVIS"
                    : `${msg.neuralMeta.providerLabel}${
                        msg.neuralMeta.fallbackUsed ? " · fallback" : ""
                      }`}
                </span>
              )}
            </div>
          )}
        </div>
      )}
    </div>
  );
});

export function ChatWorkspace({
  uid,
  messages,
  activeThreadId,
  activeThreadTitle,
  settings,
  executionMode = "personal",
  managedConfigured = false,
  activeProviderInfo,
  universalProviders = [],
  capabilityDefaults,
  isGenerating,
  agentStatus,
  isSpeaking,
  voiceError,
  selectedOverrideInstanceId,
  selectedOverrideModelId,
  reasoningMode: controlledReasoningMode,
  sidebarOpen = false,
  onOverrideProviderChange,
  onOverrideModelChange,
  onToggleReasoningMode,
  onRetryLastUserPrompt,
  onOpenMenu,
  onOpenAiProvider,
  onNewChat,
  onSendMessage,
  onStopGeneration,
  onRegenerateMessage,
  onRetryFailedMessage,
  onEnterVoiceMode,
  onSpeakMessage,
  onStopSpeaking,
}: ChatWorkspaceProps) {
  const [input, setInput] = useState("");
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [sharedId, setSharedId] = useState<string | null>(null);
  const [speakingMsgId, setSpeakingMsgId] = useState<string | null>(null);
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [localReasoningMode, setLocalReasoningMode] = useState(false);
  const [webSearchMode, setWebSearchMode] = useState(false);
  const firstMessageId = messages[0]?.id ?? "";

  useEffect(() => {
    setWebSearchMode(false);
  }, [activeThreadId, firstMessageId]);

  const [localOverrideInstanceId, setLocalOverrideInstanceId] = useState("");
  const [localOverrideModelId, setLocalOverrideModelId] = useState("");
  const isManagedMode = executionMode === "managed";
  const reasoningMode = controlledReasoningMode ?? localReasoningMode;
  const overrideInstanceId = isManagedMode
    ? ""
    : selectedOverrideInstanceId ?? localOverrideInstanceId;
  const overrideModelId = isManagedMode
    ? ""
    : selectedOverrideModelId ?? localOverrideModelId;

  const [attachError, setAttachError] = useState<string | null>(null);
  const [processingFile, setProcessingFile] = useState(false);
  const [isDictating, setIsDictating] = useState(false);
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(
    null
  );
  const [showScrollToBottom, setShowScrollToBottom] = useState(false);
  const [runtimeSelection, setRuntimeSelection] =
    useState<RuntimeModelSelection | null>(() =>
      uid ? getLastRuntimeSelection(uid) : null
    );

  useEffect(() => {
    if (!uid) {
      setRuntimeSelection(null);
      return;
    }
    setRuntimeSelection(getLastRuntimeSelection(uid));
    return subscribeRuntimeModelSelection((selUid, selection) => {
      if (selUid === uid) {
        setRuntimeSelection(selection);
      }
    });
  }, [uid]);

  const scrollContainerRef = useRef<HTMLDivElement | null>(null);
  const bottomRef = useRef<HTMLDivElement | null>(null);
  const isNearBottomRef = useRef(true);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const stopDictationRef = useRef<(() => void) | null>(null);
  const dictationBaseInputRef = useRef("");

  useEffect(() => {
    if (!isSpeaking) {
      setSpeakingMsgId(null);
    }
  }, [isSpeaking]);

  useEffect(() => {
    return () => {
      stopDictationRef.current?.();
      stopDictationRef.current = null;
    };
  }, []);

  const scrollToBottom = useCallback((behavior: ScrollBehavior = "smooth") => {
    const el = scrollContainerRef.current;
    if (!el) return;
    isNearBottomRef.current = true;
    setShowScrollToBottom(false);
    if (typeof el.scrollTo === "function") {
      el.scrollTo({ top: el.scrollHeight, behavior });
    } else {
      bottomRef.current?.scrollIntoView({ behavior });
    }
  }, []);

  const handleContainerScroll = useCallback(() => {
    const el = scrollContainerRef.current;
    if (!el) return;
    const distanceFromBottom =
      el.scrollHeight - el.scrollTop - el.clientHeight;
    const nearBottom = distanceFromBottom < 84;
    isNearBottomRef.current = nearBottom;
    setShowScrollToBottom(!nearBottom && messages.length > 0);
  }, [messages.length]);

  const lastMessageContent =
    messages.length > 0 ? messages[messages.length - 1]?.content : "";

  useEffect(() => {
    if (messages.length === 0) {
      isNearBottomRef.current = true;
      setShowScrollToBottom(false);
      return;
    }
    if (isNearBottomRef.current) {
      scrollToBottom(isGenerating ? "auto" : "smooth");
    }
  }, [messages.length, lastMessageContent, isGenerating, scrollToBottom]);

  const resizeTextarea = useCallback(() => {
    const el = textareaRef.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 140)}px`;
  }, []);

  const handleInputChange = (value: string) => {
    setInput(value);
    resizeTextarea();
  };

  const handleFilesSelected = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const files = Array.from(e.target.files || []);
    e.target.value = "";
    if (files.length === 0) return;

    setAttachError(null);
    setProcessingFile(true);
    try {
      const processed: ChatAttachment[] = [];
      for (const file of files.slice(0, 3)) {
        const item = await processAttachmentFile(file);
        processed.push(item);
      }
      setAttachments((prev) => [...prev, ...processed].slice(0, 3));
      setWebSearchMode(false);
    } catch (err) {
      setAttachError(
        err instanceof Error ? err.message : "Unable to process attached file."
      );
    } finally {
      setProcessingFile(false);
    }
  };

  const stopComposerDictation = useCallback(() => {
    stopDictationRef.current?.();
    stopDictationRef.current = null;
    setIsDictating(false);
  }, []);

  const handleToggleComposerDictation = () => {
    if (isDictating) {
      stopComposerDictation();
      return;
    }
    unlockAudioPlayback();
    setAttachError(null);
    dictationBaseInputRef.current = input.trim();
    setIsDictating(true);

    stopDictationRef.current = startUniversalVoiceDictation({
      uid,
      lang: settings.language === "bn" ? "bn-BD" : "en-US",
      onTranscript: (transcript, isFinal) => {
        const prefix = dictationBaseInputRef.current;
        const cleanTranscript = transcript.trim();
        const combined = prefix
          ? cleanTranscript
            ? `${prefix} ${cleanTranscript}`
            : prefix
          : cleanTranscript;
        setInput(combined);
        window.requestAnimationFrame(resizeTextarea);
        if (isFinal) {
          dictationBaseInputRef.current = combined;
          setIsDictating(false);
          stopDictationRef.current = null;
        }
      },
      onError: (message) => {
        setAttachError(message);
        setIsDictating(false);
        stopDictationRef.current = null;
      },
      onEnd: () => {
        setIsDictating(false);
        stopDictationRef.current = null;
      },
    });
  };

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = input.trim();
    if ((!text && attachments.length === 0) || isGenerating || processingFile) {
      return;
    }
    if (isDictating) {
      stopComposerDictation();
    }
    unlockAudioPlayback();
    const promptText =
      text ||
      (attachments.some((a) => a.kind === "image")
        ? "Analyze the attached image."
        : "Summarize and analyze the attached document.");
    const currentAttachments = [...attachments];
    const currentReasoning = reasoningMode;
    const currentForceWebSearch =
      webSearchMode && currentAttachments.length === 0;
    const currentOverrideInstance = overrideInstanceId || undefined;
    const currentOverrideModel =
      selectedOverrideInstance &&
      isGatewayProviderType(selectedOverrideInstance.providerType)
        ? overrideModelId || undefined
        : undefined;

    setInput("");
    setAttachments([]);
    setAttachError(null);
    setWebSearchMode(false);
    isNearBottomRef.current = true;
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    onSendMessage(promptText, {
      attachments: currentAttachments,
      reasoningMode: currentReasoning,
      forceWebSearch: currentForceWebSearch,
      overrideProviderInstanceId: isManagedMode
        ? undefined
        : currentOverrideInstance,
      overrideModelId: isManagedMode ? undefined : currentOverrideModel,
    });
  };

  const handleCopy = useCallback(async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => {
        setCopiedId((curr) => (curr === id ? null : curr));
      }, 1600);
    } catch {
      // Ignore clipboard failures
    }
  }, []);

  const handleShare = useCallback(async (id: string, text: string) => {
    try {
      if (typeof navigator !== "undefined" && typeof navigator.share === "function") {
        await navigator.share({
          title: `${APP_NAME} Response`,
          text,
        });
      } else if (typeof navigator !== "undefined" && navigator.clipboard) {
        await navigator.clipboard.writeText(text);
      }
      setSharedId(id);
      window.setTimeout(() => {
        setSharedId((curr) => (curr === id ? null : curr));
      }, 1800);
    } catch (err) {
      if (err instanceof DOMException && err.name === "AbortError") {
        return;
      }
      try {
        await navigator.clipboard.writeText(text);
        setSharedId(id);
        window.setTimeout(() => {
          setSharedId((curr) => (curr === id ? null : curr));
        }, 1800);
      } catch {
        // Ignore share/clipboard failures
      }
    }
  }, []);

  const handleSpeak = useCallback(
    (id: string, text: string) => {
      setSpeakingMsgId(id);
      onSpeakMessage(text);
    },
    [onSpeakMessage]
  );

  const dedupedUniversalProviders = useMemo(
    () =>
      Array.from(
        new Map(universalProviders.map((p) => [p.instanceId, p])).values()
      ),
    [universalProviders]
  );

  const enabledTextInstances = useMemo(
    () =>
      dedupedUniversalProviders.filter(
        (p) =>
          p.enabled &&
          p.providerType !== "elevenlabs" &&
          (reasoningMode
            ? p.capabilities.reasoning || p.capabilities.chat
            : p.capabilities.chat)
      ),
    [dedupedUniversalProviders, reasoningMode]
  );

  const selectedOverrideInstance = useMemo(
    () =>
      dedupedUniversalProviders.find(
        (p) => p.instanceId === overrideInstanceId
      ),
    [dedupedUniversalProviders, overrideInstanceId]
  );

  const isOverrideGateway = Boolean(
    selectedOverrideInstance &&
      isGatewayProviderType(selectedOverrideInstance.providerType)
  );

  const overrideModels = useMemo(() => {
    if (!selectedOverrideInstance || !isOverrideGateway || !uid) return [];
    const merged = getMergedModelsForInstance(uid, selectedOverrideInstance);
    const filtered = filterModelsByCapability(
      merged,
      reasoningMode ? "reasoning" : "chat"
    ).filter((m) => m.capabilities.chat || m.capabilities.reasoning);
    if (filtered.length > 0) return filtered;
    return reasoningMode
      ? filterModelsByCapability(merged, "chat").filter(
          (m) => m.capabilities.chat || m.capabilities.reasoning
        )
      : [];
  }, [selectedOverrideInstance, isOverrideGateway, uid, reasoningMode]);

  const activeCapabilityKey = reasoningMode ? "reasoning" : "chat";
  const effectiveChatInstanceId =
    overrideInstanceId ||
    capabilityDefaults?.[activeCapabilityKey]?.providerInstanceId ||
    settings.activeProvider;
  const effectiveUniversalInstance = dedupedUniversalProviders.find(
    (p) => p.instanceId === effectiveChatInstanceId
  );

  const hasEnabledUniversalKey = effectiveUniversalInstance
    ? !effectiveUniversalInstance.requiresApiKey ||
      effectiveUniversalInstance.keySlots.some((s) => s.enabled && s.hasKey)
    : false;
  const hasDisabledKeyedSlots = Boolean(
    effectiveUniversalInstance &&
      effectiveUniversalInstance.requiresApiKey &&
      !hasEnabledUniversalKey &&
      effectiveUniversalInstance.keySlots.some((s) => s.hasKey)
  );
  const missingActiveKey = effectiveUniversalInstance
    ? effectiveUniversalInstance.requiresApiKey && !hasEnabledUniversalKey
    : Boolean(activeProviderInfo && !activeProviderInfo.hasApiKey);

  // The default binding can be unconfigured while the routing service is able
  // to recover through another configured Personal BYOK provider. Do not keep
  // showing the stale Gemini key banner in that recoverable state.
  const hasConfiguredCompatibleAlternative =
    !overrideInstanceId &&
    !hasDisabledKeyedSlots &&
    Boolean(effectiveUniversalInstance?.keySlots.some((slot) => slot.enabled)) &&
    enabledTextInstances.some((provider) => {
      if (
        provider.instanceId === effectiveUniversalInstance?.instanceId ||
        !provider.capabilities[activeCapabilityKey]
      ) {
        return false;
      }
      const template = UNIVERSAL_PROVIDER_TEMPLATES[provider.providerType];
      if (template?.requiresAccountId && !provider.accountId) {
        return false;
      }
      return (
        !provider.requiresApiKey ||
        provider.keySlots.some((slot) => slot.enabled && slot.hasKey)
      );
    });

  const missingProviderDisplayName =
    effectiveUniversalInstance?.displayName ||
    activeProviderInfo?.name ||
    "AI Provider";

  const activeDefaultChatInstance = dedupedUniversalProviders.find(
    (p) =>
      p.instanceId ===
      capabilityDefaults?.[activeCapabilityKey]?.providerInstanceId
  );
  const activeDefaultLabel =
    activeDefaultChatInstance?.displayName ||
    activeProviderInfo?.name ||
    "Auto";

  const isEffectiveGateway = Boolean(
    effectiveUniversalInstance &&
      isGatewayProviderType(effectiveUniversalInstance.providerType)
  );

  const configuredModelId = isEffectiveGateway
    ? overrideModelId ||
      (!overrideInstanceId
        ? capabilityDefaults?.[activeCapabilityKey]?.modelId
        : "") ||
      effectiveUniversalInstance?.selectedModelId ||
      ""
    : "";
  const isAutoSelected = isAutoModelSelection(configuredModelId);

  const latestPersonalMeta = [...messages]
    .reverse()
    .find(
      (m) =>
        m.role === "assistant" &&
        m.neuralMeta?.modelId &&
        m.neuralMeta.providerLabel !== "JARVIS"
    )?.neuralMeta;

  const activeRuntimeModel =
    (runtimeSelection && runtimeSelection.providerLabel !== "JARVIS"
      ? runtimeSelection.modelId
      : "") || latestPersonalMeta?.modelId || "";
  const activeRuntimeProvider =
    (runtimeSelection && runtimeSelection.providerLabel !== "JARVIS"
      ? runtimeSelection.providerLabel
      : "") || latestPersonalMeta?.providerLabel || "";

  const headerSubtitle = isManagedMode
    ? "JARVIS"
    : isAutoSelected
      ? activeRuntimeModel
        ? `JARVIS (${activeRuntimeModel})`
        : activeRuntimeProvider
          ? `Auto · ${activeRuntimeProvider}`
          : "Auto (Recommended)"
      : `JARVIS (${configuredModelId})`;

  const lastMessage = messages[messages.length - 1];
  const isStreamingActive = Boolean(
    isGenerating &&
      lastMessage?.role === "assistant" &&
      lastMessage.id.endsWith("_stream")
  );
  const showPendingThinking = isGenerating && !isStreamingActive;

  const displayHeaderTitle =
    messages.length > 0 && activeThreadTitle?.trim()
      ? activeThreadTitle.trim()
      : APP_NAME;

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-white text-slate-900 dark:bg-[#0F1115] dark:text-slate-100">
      {/* Clean Minimal ChatGPT-Style Top Bar */}
      <header className="flex shrink-0 items-center justify-between gap-2 border-b border-zinc-200/70 bg-white/95 backdrop-blur-md px-2 sm:px-3 pt-[var(--jarvis-safe-top)] min-h-[calc(3.5rem+var(--jarvis-safe-top))] dark:border-white/8 dark:bg-[#0F1115]/95">
        <div className="flex items-center gap-1 min-w-0">
          <button
            type="button"
            onClick={onOpenMenu}
            aria-label={sidebarOpen ? "Collapse sidebar" : "Open sidebar"}
            title={sidebarOpen ? "Collapse sidebar" : "Open sidebar"}
            className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-300 dark:hover:bg-white/8 dark:hover:text-white transition-colors"
          >
            <PanelLeft className="h-5 w-5" />
          </button>

          <div className="flex flex-col min-w-0 px-1">
            <span className="font-display text-[15px] font-semibold tracking-tight text-zinc-950 dark:text-white truncate max-w-[48vw] sm:max-w-[360px]">
              {displayHeaderTitle}
            </span>
            <span className="text-[11px] leading-tight text-zinc-500 dark:text-zinc-400 truncate max-w-[48vw] sm:max-w-[360px]">
              {headerSubtitle}
            </span>
          </div>
        </div>

        <div className="flex items-center gap-0.5 shrink-0">
          <button
            type="button"
            onClick={() => {
              unlockAudioPlayback();
              onEnterVoiceMode();
            }}
            aria-label="Voice mode"
            title="Voice conversation"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-300 dark:hover:bg-white/8 dark:hover:text-white transition-colors"
          >
            <AudioLines className="h-5 w-5" />
          </button>

          <button
            type="button"
            onClick={() => {
              setWebSearchMode(false);
              onNewChat();
            }}
            aria-label="New chat"
            title="New chat"
            className="flex min-h-[44px] min-w-[44px] items-center justify-center rounded-xl text-zinc-600 hover:bg-zinc-100 hover:text-zinc-950 dark:text-zinc-300 dark:hover:bg-white/8 dark:hover:text-white transition-colors"
          >
            <SquarePen className="h-5 w-5" />
          </button>
        </div>
      </header>

      {/* Scrollable Conversation Area */}
      <div
        ref={scrollContainerRef}
        onScroll={handleContainerScroll}
        className="relative flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 sm:px-6 py-4 sm:py-6"
      >
        <div className="mx-auto w-full max-w-3xl">
          {isManagedMode && !managedConfigured && (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-400/25 dark:bg-amber-500/10 dark:text-amber-200">
              <span className="min-w-0 leading-relaxed">
                JARVIS AI is not configured in this build. Switch to Personal AI (BYOK) in Settings to use your own API key.
              </span>
              <button
                type="button"
                onClick={onOpenAiProvider}
                className="shrink-0 whitespace-nowrap rounded-xl bg-amber-500 px-3 py-1.5 font-semibold text-white hover:bg-amber-600 dark:bg-amber-400 dark:text-zinc-950 dark:hover:bg-amber-300 transition-colors"
              >
                Settings
              </button>
            </div>
          )}

          {!isManagedMode && missingActiveKey && !hasConfiguredCompatibleAlternative && (
            <div className="mb-4 flex items-center justify-between gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-400/25 dark:bg-amber-500/10 dark:text-amber-200">
              <span className="min-w-0 leading-relaxed">
                {hasDisabledKeyedSlots
                  ? `All ${missingProviderDisplayName} API key slots are currently disabled.`
                  : `${missingProviderDisplayName} API key is not configured yet.`}
              </span>
              <button
                type="button"
                onClick={onOpenAiProvider}
                className="shrink-0 whitespace-nowrap rounded-xl bg-amber-500 px-3 py-1.5 font-semibold text-white hover:bg-amber-600 dark:bg-amber-400 dark:text-zinc-950 dark:hover:bg-amber-300 transition-colors"
              >
                Configure
              </button>
            </div>
          )}

          {voiceError && (
            <div className="mb-4 rounded-2xl border border-amber-200 bg-amber-50 px-3.5 py-2.5 text-xs text-amber-900 dark:border-amber-400/25 dark:bg-amber-500/10 dark:text-amber-200">
              Voice output notice: {voiceError}
            </div>
          )}
        </div>

        {messages.length === 0 ? (
          <div className="flex min-h-[calc(100%-2rem)] flex-col justify-center py-6 sm:py-10">
            <div className="mx-auto flex w-full max-w-2xl flex-col items-center text-center">
              <div className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--jarvis-accent)] font-display text-lg font-bold text-white shadow-xs">
                J
              </div>

              <p className="mt-4 text-xs font-medium text-zinc-500 dark:text-zinc-400">
                Hello, {settings.userName || "there"}
              </p>
              <h1 className="mt-1 font-display text-2xl sm:text-3xl font-semibold tracking-tight text-zinc-950 dark:text-white text-balance">
                How can I help you today?
              </h1>
              <p className="mt-2 text-xs sm:text-sm leading-relaxed text-zinc-500 dark:text-zinc-400 max-w-md">
                Ask questions, analyze images or documents, write code, or talk by voice.
              </p>

              <div className="mt-7 grid w-full grid-cols-1 sm:grid-cols-2 gap-2.5">
                {PROMPT_SUGGESTIONS.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => {
                      unlockAudioPlayback();
                      onSendMessage(item.prompt, {
                        reasoningMode,
                        overrideProviderInstanceId: isManagedMode
                          ? undefined
                          : overrideInstanceId || undefined,
                        overrideModelId:
                          !isManagedMode && isOverrideGateway
                            ? overrideModelId || undefined
                            : undefined,
                      });
                    }}
                    disabled={isGenerating}
                    className="min-h-[56px] w-full rounded-2xl border border-zinc-200 bg-zinc-50/70 px-4 py-3 text-left hover:border-zinc-300 hover:bg-zinc-100/80 disabled:opacity-50 dark:border-white/10 dark:bg-[#171a22] dark:hover:border-white/20 dark:hover:bg-[#1e222d] transition-colors"
                  >
                    <span className="block text-[13.5px] font-medium text-zinc-900 dark:text-zinc-100">
                      {item.title}
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-zinc-500 dark:text-zinc-400 whitespace-normal break-words">
                      {item.prompt}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="mx-auto w-full max-w-3xl space-y-6 pb-4">
            {messages.map((msg) => (
              <MessageRow
                key={msg.id}
                msg={msg}
                isManagedMode={isManagedMode}
                isStreaming={Boolean(isGenerating && msg.id.endsWith("_stream"))}
                isGenerating={isGenerating}
                isSpeakingThis={isSpeaking && speakingMsgId === msg.id}
                isCopied={copiedId === msg.id}
                isShared={sharedId === msg.id}
                onPreviewImage={setPreviewTarget}
                onCopy={handleCopy}
                onShare={handleShare}
                onRegenerate={onRegenerateMessage}
                onRetryFailed={onRetryFailedMessage}
                onOpenAiProvider={onOpenAiProvider}
                onSpeak={handleSpeak}
                onStopSpeaking={onStopSpeaking}
                onStopGeneration={onStopGeneration}
              />
            ))}

            {!isGenerating &&
              messages.length > 0 &&
              messages[messages.length - 1]?.role === "user" &&
              onRetryLastUserPrompt && (
                <div className="flex items-center justify-between gap-3 rounded-xl border border-zinc-200 bg-zinc-50 px-3.5 py-2.5 text-xs text-zinc-700 dark:border-white/10 dark:bg-[#191b20] dark:text-zinc-300">
                  <span className="truncate">
                    Ready to send via{" "}
                    <strong className="font-semibold text-zinc-950 dark:text-white">
                      {isManagedMode
                        ? "JARVIS"
                        : effectiveUniversalInstance?.displayName ||
                          activeDefaultLabel}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={onRetryLastUserPrompt}
                    className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg bg-zinc-900 px-3 py-1 font-medium text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white transition-colors"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Retry</span>
                  </button>
                </div>
              )}

            {showPendingThinking && (
              <div className="flex items-center justify-between gap-3 py-1 text-xs text-zinc-500 dark:text-zinc-400">
                <div className="flex items-center gap-2">
                  <Loader2 className="h-4 w-4 animate-spin text-zinc-500 dark:text-zinc-400" />
                  <span>
                    {agentStatus?.state === "searching"
                      ? "Searching sources..."
                      : agentStatus?.state === "summarizing"
                        ? "Summarizing search results..."
                        : "Thinking..."}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onStopGeneration}
                  className="inline-flex min-h-[32px] items-center gap-1.5 rounded-lg border border-zinc-200 bg-zinc-50 px-2.5 py-1 font-medium text-zinc-700 hover:bg-zinc-100 dark:border-zinc-700 dark:bg-zinc-800 dark:text-zinc-200 dark:hover:bg-zinc-700 transition-colors"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>Stop</span>
                </button>
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Scroll to Bottom Floating Control */}
      {showScrollToBottom && (
        <div className="pointer-events-none relative z-20 flex justify-center">
          <button
            type="button"
            onClick={() => scrollToBottom("smooth")}
            aria-label="Scroll to latest message"
            className="pointer-events-auto -mt-11 mb-2 flex h-9 w-9 items-center justify-center rounded-full border border-zinc-200 bg-white text-zinc-700 shadow-md hover:bg-zinc-50 dark:border-zinc-700 dark:bg-[#1e2026] dark:text-zinc-200 dark:hover:bg-[#272a31] transition-colors"
          >
            <ArrowDown className="h-4 w-4" />
          </button>
        </div>
      )}

      {/* Anchored Bottom Message Composer */}
      <div className="shrink-0 bg-white px-3 sm:px-6 pt-2 pb-[max(0.75rem,var(--jarvis-safe-bottom))] dark:bg-[#0F1115]">
        <div className="mx-auto w-full max-w-3xl space-y-2">
        {attachError && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-200 bg-rose-50 px-3 py-1.5 text-xs text-rose-800 dark:border-rose-500/30 dark:bg-rose-500/10 dark:text-rose-200">
            <span className="truncate">{attachError}</span>
            <button
              type="button"
              onClick={() => setAttachError(null)}
              aria-label="Dismiss attachment error"
              className="text-rose-700 dark:text-rose-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {/* Compact Model, Provider & Reasoning Bar */}
        <div className="flex items-center gap-1.5 overflow-x-auto px-0.5 text-[11px]">
          <button
            type="button"
            disabled={isGenerating}
            onClick={() => {
              setAttachError(null);
              if (onToggleReasoningMode) {
                onToggleReasoningMode();
              } else {
                setLocalReasoningMode((v) => !v);
              }
            }}
            aria-pressed={reasoningMode}
            className={`inline-flex min-h-[48px] min-w-[48px] sm:min-h-[40px] sm:min-w-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 font-medium transition-colors ${
              reasoningMode
                ? "border-[var(--jarvis-accent)] bg-[var(--jarvis-accent)] text-white"
                : "border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-[#191c24] dark:text-zinc-300 dark:hover:bg-white/8"
            }`}
          >
            <Brain className="h-3.5 w-3.5" />
            <span>Reasoning</span>
          </button>

          <button
            type="button"
            disabled={isGenerating || attachments.length > 0}
            onClick={() => {
              setAttachError(null);
              setWebSearchMode((v) => !v);
            }}
            aria-pressed={webSearchMode}
            aria-label={
              webSearchMode
                ? "Disable web search for next message"
                : "Enable web search for next message"
            }
            title={
              attachments.length > 0
                ? "Remove attachments to use web search"
                : webSearchMode
                  ? "Web search enabled for next message"
                  : "Search the web for next message"
            }
            className={`inline-flex min-h-[48px] min-w-[48px] sm:min-h-[40px] sm:min-w-[40px] shrink-0 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border px-3 py-1.5 font-medium transition-colors disabled:opacity-40 ${
              webSearchMode
                ? "border-[var(--jarvis-accent)] bg-[var(--jarvis-accent)] text-white"
                : "border-zinc-200 bg-zinc-50 text-zinc-700 hover:bg-zinc-100 dark:border-white/10 dark:bg-[#191c24] dark:text-zinc-300 dark:hover:bg-white/8"
            }`}
          >
            <Globe className="h-3.5 w-3.5" aria-hidden="true" />
            <span>Search</span>
          </button>

          {!isManagedMode && enabledTextInstances.length > 0 && (
            <select
              aria-label="Override chat provider"
              disabled={isGenerating}
              value={overrideInstanceId}
              onChange={(e) => {
                const nextId = e.target.value;
                setAttachError(null);
                if (onOverrideProviderChange) {
                  onOverrideProviderChange(nextId);
                } else {
                  setLocalOverrideInstanceId(nextId);
                  setLocalOverrideModelId("");
                }
              }}
              className="h-8 shrink-0 rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-[11px] text-zinc-700 focus:border-zinc-400 focus:outline-none dark:border-white/10 dark:bg-[#191c24] dark:text-zinc-200 dark:focus:border-zinc-500"
            >
              <option value="">Auto (Recommended)</option>
              {enabledTextInstances.map((inst) => (
                <option key={inst.instanceId} value={inst.instanceId}>
                  {inst.displayName}
                </option>
              ))}
            </select>
          )}

          {!isManagedMode && overrideInstanceId && isOverrideGateway && overrideModels.length > 0 && (
            <select
              aria-label="Override chat model"
              disabled={isGenerating}
              value={overrideModelId}
              onChange={(e) => {
                const nextModel = e.target.value;
                setAttachError(null);
                if (onOverrideModelChange) {
                  onOverrideModelChange(nextModel);
                } else {
                  setLocalOverrideModelId(nextModel);
                }
              }}
              className="h-8 min-w-0 max-w-[175px] shrink-0 rounded-lg border border-zinc-200 bg-zinc-50 px-2 text-[11px] text-zinc-700 focus:border-zinc-400 focus:outline-none dark:border-white/10 dark:bg-[#191c24] dark:text-zinc-200 dark:focus:border-zinc-500"
            >
              <option value="">Auto (Recommended)</option>
              {overrideModels.map((m) => {
                const unavailable = m.isAvailable === false;
                return (
                  <option key={m.id} value={m.id} disabled={unavailable}>
                    {m.displayName}
                    {unavailable
                      ? " (Unavailable)"
                      : m.pricingTier === "free"
                        ? " (Free)"
                        : ""}
                  </option>
                );
              })}
            </select>
          )}
        </div>

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/png,image/jpeg,image/webp,image/*,.pdf,.txt,.md,.json,.csv,.ts,.tsx,.js,.jsx,.py,.kt,.java,.xml,.yaml,.yml,.html,.css,.log"
          className="hidden"
          onChange={handleFilesSelected}
        />

        <form
          onSubmit={handleSubmit}
          className="rounded-3xl border border-zinc-200 bg-zinc-50/90 px-2.5 py-1.5 shadow-xs transition-colors focus-within:border-zinc-300 focus-within:bg-white dark:border-white/12 dark:bg-[#181b23] dark:focus-within:border-white/25 dark:focus-within:bg-[#1c202a]"
        >
          {attachments.length > 0 && (
            <div className="flex flex-wrap items-center gap-1.5 px-1.5 pb-1.5 pt-1">
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-zinc-200 bg-white px-2 py-1 text-[11px] text-zinc-700 dark:border-white/12 dark:bg-zinc-900/80 dark:text-zinc-200"
                >
                  {att.kind === "image" && att.previewDataUrl ? (
                    <img
                      src={att.previewDataUrl}
                      alt={att.name}
                      className="h-5 w-5 rounded object-cover"
                    />
                  ) : (
                    <FileText className="h-3.5 w-3.5 text-zinc-500 dark:text-zinc-400" />
                  )}
                  <span className="max-w-[120px] truncate">{att.name}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setAttachments((prev) =>
                        prev.filter((p) => p.id !== att.id)
                      )
                    }
                    aria-label={`Remove ${att.name}`}
                    className="text-zinc-400 hover:text-zinc-700 dark:hover:text-white"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              ))}
            </div>
          )}

          <div className="flex items-end gap-1">
            <button
              type="button"
              disabled={isGenerating || processingFile}
              onClick={() => fileInputRef.current?.click()}
              aria-label="Attach image or document"
              title="Attach image or document"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 disabled:opacity-40 dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-white transition-colors"
            >
              {processingFile ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <Paperclip className="h-4 w-4" />
              )}
            </button>

            <textarea
              ref={textareaRef}
              rows={1}
              value={input}
              onChange={(e) => handleInputChange(e.target.value)}
              onFocus={() => {
                window.setTimeout(() => {
                  if (isNearBottomRef.current) {
                    scrollToBottom("auto");
                  }
                }, 180);
              }}
              onKeyDown={(e) => {
                if (e.key === "Enter" && !e.shiftKey) {
                  e.preventDefault();
                  handleSubmit();
                }
              }}
              placeholder={
                isDictating
                  ? "Listening..."
                  : webSearchMode
                    ? "Search the web..."
                    : `Message ${APP_NAME}`
              }
              disabled={isGenerating}
              className="max-h-[140px] min-h-[40px] flex-1 resize-none bg-transparent py-2 px-1 text-[15px] leading-snug text-zinc-900 placeholder:text-zinc-400 focus:outline-none dark:text-zinc-100 dark:placeholder:text-zinc-500"
            />

            <button
              type="button"
              disabled={isGenerating}
              onClick={handleToggleComposerDictation}
              aria-label={isDictating ? "Stop voice input" : "Voice input"}
              title={isDictating ? "Stop listening" : "Dictate with voice"}
              aria-pressed={isDictating}
              className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-full transition-colors disabled:opacity-40 ${
                isDictating
                  ? "bg-rose-500/15 text-rose-600 dark:bg-rose-500/20 dark:text-rose-400"
                  : "text-zinc-600 hover:bg-zinc-200/70 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-white/10 dark:hover:text-white"
              }`}
            >
              {isDictating ? (
                <MicOff className="h-4 w-4" />
              ) : (
                <Mic className="h-4 w-4" />
              )}
            </button>

            {isGenerating ? (
              <button
                type="button"
                onClick={onStopGeneration}
                aria-label="Stop generation"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--jarvis-accent)] text-white hover:bg-[var(--jarvis-accent-hover)] transition-colors"
              >
                <Square className="h-4 w-4 fill-current" />
              </button>
            ) : (
              <button
                type="submit"
                disabled={
                  (!input.trim() && attachments.length === 0) || processingFile
                }
                aria-label="Send message"
                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-[var(--jarvis-accent)] text-white hover:bg-[var(--jarvis-accent-hover)] disabled:opacity-30 disabled:pointer-events-none transition-colors"
              >
                <ArrowUp className="h-5 w-5" />
              </button>
            )}
          </div>
        </form>
        </div>
      </div>

      {/* Uploaded Image Preview Modal */}
      {previewTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Image preview"
          className="fixed inset-0 z-50 flex flex-col bg-black/95 pt-[var(--jarvis-safe-top)] pb-[max(1rem,var(--jarvis-safe-bottom))]"
        >
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-white/10">
            <p className="text-xs font-medium text-zinc-200 truncate">
              {previewTarget.title || "Image Preview"}
            </p>
            <button
              type="button"
              onClick={() => setPreviewTarget(null)}
              aria-label="Close image preview"
              className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 text-white hover:bg-white/20"
            >
              <X className="h-4 w-4" />
            </button>
          </div>

          <div className="flex-1 min-h-0 flex items-center justify-center p-4">
            <img
              src={previewTarget.dataUrl}
              alt={previewTarget.title}
              className="max-h-full max-w-full rounded-2xl object-contain"
            />
          </div>
        </div>
      )}
    </div>
  );
}
