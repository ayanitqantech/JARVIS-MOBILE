import {
  ArrowUp,
  AudioLines,
  Brain,
  Check,
  Copy,
  Download,
  FileText,
  ImagePlus,
  Loader2,
  Maximize2,
  Menu,
  MessageSquarePlus,
  Paperclip,
  Pencil,
  RefreshCw,
  RotateCcw,
  Share2,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import {
  APP_NAME,
  APP_SUBTITLE,
  DEFAULT_IMAGE_FILE_SETTINGS,
  PROMPT_SUGGESTIONS,
} from "../constants/jarvisDefaults";
import {
  findImageModelSpec,
  getDefaultImageModelForProvider,
  getImageModelsForProvider,
  getImageProviderDisplayName,
  supportsMultiImageOutput,
} from "../services/image/imageModelRegistry";
import {
  attachmentFromDataUrl,
  processAttachmentFile,
} from "../services/fileProcessor";
import {
  saveImageToDevice,
  saveImageToGalleryOrShare,
  shareGeneratedImage,
} from "../services/mediaStore";
import {
  filterModelsByCapability,
  getMergedModelsForInstance,
  isFreeOpenRouterTextOnlyModel,
} from "../services/providers/universalModelRegistry";
import { unlockAudioPlayback } from "../services/voiceService";
import type {
  AssistantSettings,
  BuiltInProviderId,
  CapabilityDefaultsMap,
  ChatAttachment,
  ChatMessage,
  ImageAspectRatio,
  ImageFileSettings,
  ImageProviderId,
  ImageQualityTier,
  PublicProviderView,
  UniversalProviderInstance,
} from "../types/jarvis";
import { JarvisOrb } from "./JarvisOrb";
import { MarkdownMessage } from "./MarkdownMessage";

const ASPECT_RATIO_OPTIONS: ImageAspectRatio[] = [
  "1:1",
  "4:3",
  "3:4",
  "16:9",
  "9:16",
];

const QUALITY_OPTIONS: Array<{ id: ImageQualityTier; label: string }> = [
  { id: "fast", label: "Fast" },
  { id: "balanced", label: "Balanced" },
  { id: "high", label: "High" },
];

function mapUniversalToImageProviderId(
  providerType: BuiltInProviderId
): ImageProviderId {
  switch (providerType) {
    case "gemini":
      return "google_gemini";
    case "cloudflare":
      return "cloudflare";
    case "openrouter":
      return "openrouter";
    case "openai":
      return "openai";
    case "together":
      return "together";
    case "fireworks":
      return "fireworks";
    case "huggingface":
      return "huggingface";
    case "pollinations":
      return "pollinations";
    default:
      return "custom_http";
  }
}

interface ChatWorkspaceProps {
  uid?: string | null;
  messages: ChatMessage[];
  settings: AssistantSettings;
  imageSettings?: ImageFileSettings;
  activeProviderInfo?: PublicProviderView;
  universalProviders?: UniversalProviderInstance[];
  capabilityDefaults?: CapabilityDefaultsMap;
  isGenerating: boolean;
  isGeneratingImage?: boolean;
  isSpeaking: boolean;
  voiceError?: string | null;
  selectedOverrideInstanceId?: string;
  selectedOverrideModelId?: string;
  reasoningMode?: boolean;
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
      explicitImageGen?: boolean;
      aspectRatio?: ImageAspectRatio;
      imageProviderId?: ImageProviderId;
      imageInstanceId?: string;
      imageModelId?: string;
      imageQuality?: ImageQualityTier;
      numberOfImages?: number;
      reasoningMode?: boolean;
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
  mimeType: string;
  title: string;
  canEdit?: boolean;
}

export function ChatWorkspace({
  uid,
  messages,
  settings,
  imageSettings,
  activeProviderInfo,
  universalProviders = [],
  capabilityDefaults,
  isGenerating,
  isGeneratingImage = false,
  isSpeaking,
  voiceError,
  selectedOverrideInstanceId,
  selectedOverrideModelId,
  reasoningMode: controlledReasoningMode,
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
  const [attachments, setAttachments] = useState<ChatAttachment[]>([]);
  const [imageGenMode, setImageGenMode] = useState(false);
  const [localReasoningMode, setLocalReasoningMode] = useState(false);
  const [localOverrideInstanceId, setLocalOverrideInstanceId] = useState("");
  const [localOverrideModelId, setLocalOverrideModelId] = useState("");
  const reasoningMode = controlledReasoningMode ?? localReasoningMode;
  const overrideInstanceId = selectedOverrideInstanceId ?? localOverrideInstanceId;
  const overrideModelId = selectedOverrideModelId ?? localOverrideModelId;
  const [aspectRatio, setAspectRatio] = useState<ImageAspectRatio>(
    () => imageSettings?.defaultAspectRatio || DEFAULT_IMAGE_FILE_SETTINGS.defaultAspectRatio
  );
  const [imageProviderId, setImageProviderId] = useState<ImageProviderId>(
    () => imageSettings?.imageGenProvider || DEFAULT_IMAGE_FILE_SETTINGS.imageGenProvider
  );
  const [imageInstanceId, setImageInstanceId] = useState<string>(
    () =>
      imageSettings?.imageGenInstanceId ||
      capabilityDefaults?.image_generation.providerInstanceId ||
      DEFAULT_IMAGE_FILE_SETTINGS.imageGenInstanceId ||
      "cloudflare"
  );
  const [imageModelId, setImageModelId] = useState<string>(
    () =>
      imageSettings?.imageGenModelId ||
      DEFAULT_IMAGE_FILE_SETTINGS.imageGenModelId
  );
  const [imageQuality, setImageQuality] = useState<ImageQualityTier>(
    () => imageSettings?.imageGenQuality || DEFAULT_IMAGE_FILE_SETTINGS.imageGenQuality
  );
  const [imageCount, setImageCount] = useState<number>(1);
  const [attachError, setAttachError] = useState<string | null>(null);
  const [processingFile, setProcessingFile] = useState(false);
  const [saveFeedback, setSaveFeedback] = useState<{
    id: string;
    text: string;
  } | null>(null);
  const [previewTarget, setPreviewTarget] = useState<PreviewTarget | null>(
    null
  );

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (!imageSettings) return;
    setImageProviderId(imageSettings.imageGenProvider);
    setImageInstanceId(
      imageSettings.imageGenInstanceId ||
        capabilityDefaults?.image_generation.providerInstanceId ||
        (imageSettings.imageGenProvider === "google_gemini"
          ? "gemini"
          : imageSettings.imageGenProvider)
    );
    setImageModelId(imageSettings.imageGenModelId);
    setImageQuality(imageSettings.imageGenQuality);
    setAspectRatio(imageSettings.defaultAspectRatio);
  }, [imageSettings, capabilityDefaults]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth" });
  }, [messages.length, isGenerating]);

  const handleInputChange = (value: string) => {
    setInput(value);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
      textareaRef.current.style.height = `${Math.min(
        textareaRef.current.scrollHeight,
        120
      )}px`;
    }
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
    } catch (err) {
      setAttachError(
        err instanceof Error ? err.message : "Unable to process attached file."
      );
    } finally {
      setProcessingFile(false);
    }
  };

  const handleSubmit = (e?: React.FormEvent) => {
    e?.preventDefault();
    const text = input.trim();
    if ((!text && attachments.length === 0) || isGenerating || processingFile) {
      return;
    }
    unlockAudioPlayback();
    const promptText =
      text ||
      (attachments.some((a) => a.kind === "image")
        ? imageGenMode
          ? "Create a variation of the attached image."
          : "Analyze the attached image."
        : "Summarize and analyze the attached document.");
    const currentAttachments = [...attachments];
    const currentImageGenMode = imageGenMode;
    const currentAspectRatio = aspectRatio;
    const currentProvider = imageProviderId;
    const currentImageInstance = imageInstanceId;
    const currentModel = imageModelId;
    const currentQuality = imageQuality;
    const currentCount = imageCount;
    const currentReasoning = reasoningMode;
    const currentOverrideInstance = overrideInstanceId || undefined;
    const currentOverrideModel = overrideModelId || undefined;

    setInput("");
    setAttachments([]);
    setAttachError(null);
    setImageGenMode(false);
    setImageCount(1);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    onSendMessage(promptText, {
      attachments: currentAttachments,
      explicitImageGen: currentImageGenMode,
      aspectRatio: currentAspectRatio,
      reasoningMode: currentReasoning,
      overrideProviderInstanceId: currentOverrideInstance,
      overrideModelId: currentOverrideModel,
      ...(currentImageGenMode
        ? {
            imageProviderId: currentProvider,
            imageInstanceId: currentImageInstance,
            imageModelId: currentModel,
            imageQuality: currentQuality,
            numberOfImages: currentCount,
          }
        : {}),
    });
  };

  const handleEditImageAgain = (params: {
    id: string;
    dataUrl: string;
    name: string;
  }) => {
    try {
      const att = attachmentFromDataUrl({
        id: `edit_${params.id}_${Date.now().toString(36)}`,
        name: params.name,
        dataUrl: params.dataUrl,
      });
      setAttachments((prev) => [att, ...prev.filter((p) => p.id !== att.id)].slice(0, 3));
      setImageGenMode(true);
      setAttachError(null);
      setPreviewTarget(null);
      window.setTimeout(() => {
        textareaRef.current?.focus();
      }, 60);
    } catch (err) {
      setAttachError(
        err instanceof Error ? err.message : "Unable to load image for editing."
      );
    }
  };

  const handleCopy = async (id: string, text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      window.setTimeout(() => setCopiedId(null), 1600);
    } catch {
      // ignore clipboard error
    }
  };

  const showSaveNote = (id: string, text: string) => {
    setSaveFeedback({ id, text });
    window.setTimeout(() => {
      setSaveFeedback((prev) => (prev?.id === id ? null : prev));
    }, 3200);
  };

  const handleSaveToDevice = (
    dataUrl: string,
    mimeType: string,
    id: string
  ) => {
    try {
      const res = saveImageToDevice({ id, dataUrl, mimeType });
      if (res.ok) {
        showSaveNote(id, `Saved ${res.fileName}`);
      }
    } catch {
      showSaveNote(id, "Unable to save image file.");
    }
  };

  const handleSaveToGallery = async (
    dataUrl: string,
    mimeType: string,
    id: string,
    promptSummary?: string
  ) => {
    try {
      const res = await saveImageToGalleryOrShare({
        id,
        dataUrl,
        mimeType,
        promptSummary,
      });
      showSaveNote(id, res.message);
    } catch (err) {
      showSaveNote(
        id,
        err instanceof Error ? err.message : "Unable to save image to gallery."
      );
    }
  };

  const handleShareImage = async (
    dataUrl: string,
    mimeType: string,
    id: string,
    promptSummary?: string
  ) => {
    try {
      const res = await shareGeneratedImage({
        id,
        dataUrl,
        mimeType,
        promptSummary,
      });
      if (res.ok) {
        showSaveNote(id, res.message);
      }
    } catch (err) {
      showSaveNote(
        id,
        err instanceof Error ? err.message : "Unable to share image."
      );
    }
  };

  const bgClass =
    settings.appearanceTheme === "obsidian"
      ? "bg-[#05060A]"
      : "bg-[radial-gradient(ellipse_at_top,rgba(14,165,233,0.12)_0%,rgba(3,9,20,1)_55%)]";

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
          (reasoningMode ? p.capabilities.reasoning || p.capabilities.chat : p.capabilities.chat)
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

  const overrideModels = useMemo(() => {
    if (!selectedOverrideInstance || !uid) return [];
    const merged = getMergedModelsForInstance(uid, selectedOverrideInstance);
    const filtered = filterModelsByCapability(
      merged,
      reasoningMode ? "reasoning" : "chat"
    );
    if (filtered.length > 0) return filtered;
    return reasoningMode ? filterModelsByCapability(merged, "chat") : [];
  }, [selectedOverrideInstance, uid, reasoningMode]);

  const enabledImageInstances = useMemo(
    () =>
      dedupedUniversalProviders.filter(
        (p) =>
          p.enabled &&
          p.providerType !== "elevenlabs" &&
          p.capabilities.image_generation
      ),
    [dedupedUniversalProviders]
  );

  const selectedImageInstance = useMemo(
    () =>
      enabledImageInstances.find((p) => p.instanceId === imageInstanceId) ||
      enabledImageInstances.find(
        (p) => mapUniversalToImageProviderId(p.providerType) === imageProviderId
      ),
    [enabledImageInstances, imageInstanceId, imageProviderId]
  );

  const availableImageModels = useMemo(() => {
    const merged =
      selectedImageInstance && uid
        ? getMergedModelsForInstance(uid, selectedImageInstance)
        : selectedImageInstance?.discoveredModels;
    const raw = getImageModelsForProvider(imageProviderId, merged);
    if (imageProviderId === "openrouter") {
      return raw.filter((m) => !isFreeOpenRouterTextOnlyModel(m.id));
    }
    return raw;
  }, [imageProviderId, selectedImageInstance, uid]);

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

  const missingProviderDisplayName =
    effectiveUniversalInstance?.displayName ||
    activeProviderInfo?.name ||
    "AI Provider";

  const activeDefaultChatInstance = dedupedUniversalProviders.find(
    (p) => p.instanceId === capabilityDefaults?.[activeCapabilityKey]?.providerInstanceId
  );
  const activeDefaultLabel =
    activeDefaultChatInstance?.displayName ||
    activeProviderInfo?.name ||
    "Auto";

  return (
    <div className={`flex h-full w-full flex-col overflow-hidden ${bgClass}`}>
      {/* Mobile Top Bar */}
      <header className="flex shrink-0 items-center justify-between border-b border-white/8 bg-[#030914]/90 backdrop-blur-md px-2 pt-[var(--jarvis-safe-top)] min-h-[calc(3.5rem+var(--jarvis-safe-top))]">
        <button
          type="button"
          onClick={onOpenMenu}
          aria-label="Open menu"
          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-slate-200 hover:bg-white/5 transition-colors"
        >
          <Menu className="h-5 w-5" />
        </button>

        <div className="flex flex-col items-center min-w-0 px-1">
          <span className="font-display text-base font-semibold leading-tight tracking-tight text-white">
            {APP_NAME}
          </span>
          <span className="text-[11px] leading-tight text-slate-400 truncate max-w-full">
            {APP_SUBTITLE}
          </span>
        </div>

        <button
          type="button"
          onClick={onNewChat}
          aria-label="New chat"
          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-slate-200 hover:bg-white/5 transition-colors"
        >
          <MessageSquarePlus className="h-5 w-5" />
        </button>
      </header>

      {/* Scrollable Conversation Area */}
      <div className="flex-1 min-h-0 overflow-y-auto overscroll-contain px-4 py-3 sm:py-4">
        {missingActiveKey && (
          <div className="mb-3 flex items-center justify-between gap-3 rounded-2xl border border-amber-400/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
            <span className="min-w-0">
              {hasDisabledKeyedSlots
                ? `All ${missingProviderDisplayName} API key slots are currently disabled.`
                : `${missingProviderDisplayName} API key is not configured yet.`}
            </span>
            <button
              type="button"
              onClick={onOpenAiProvider}
              className="shrink-0 whitespace-nowrap rounded-lg bg-amber-400 px-2.5 py-1.5 font-semibold text-slate-950 hover:bg-amber-300"
            >
              Configure
            </button>
          </div>
        )}

        {voiceError && (
          <div className="mb-3 rounded-2xl border border-amber-400/30 bg-amber-500/10 px-3.5 py-2.5 text-xs text-amber-200">
            Voice output notice: {voiceError}
          </div>
        )}

        {messages.length === 0 ? (
          <div className="flex min-h-full flex-col py-2 text-center">
            <div className="my-auto flex w-full flex-col items-center">
              <JarvisOrb
                mode={isGenerating ? "thinking" : "idle"}
                size="sm"
                useRingEmblem={settings.useRingEmblem}
              />

              <p className="mt-3.5 text-sm text-slate-400">
                Hello, {settings.userName || "there"}
              </p>
              <h1 className="mt-1 font-display text-xl sm:text-2xl font-semibold tracking-tight text-white text-balance max-w-xs">
                How can I help you today?
              </h1>

              <div className="mt-4 grid w-full grid-cols-1 gap-2">
                {PROMPT_SUGGESTIONS.map((item) => (
                  <button
                    key={item.title}
                    type="button"
                    onClick={() => {
                      unlockAudioPlayback();
                      onSendMessage(item.prompt, {
                        reasoningMode,
                        overrideProviderInstanceId:
                          overrideInstanceId || undefined,
                        overrideModelId: overrideModelId || undefined,
                      });
                    }}
                    disabled={isGenerating}
                    className="min-h-[44px] w-full rounded-2xl border border-white/10 bg-[#0A152B]/80 px-3.5 py-2.5 text-left hover:border-sky-400/35 hover:bg-[#0E1D38] transition-colors"
                  >
                    <span className="block text-sm font-medium text-white">
                      {item.title}
                    </span>
                    <span className="mt-0.5 block text-xs leading-relaxed text-slate-400 whitespace-normal break-words">
                      {item.prompt}
                    </span>
                  </button>
                ))}
              </div>
            </div>
          </div>
        ) : (
          <div className="space-y-5 pb-2">
            {messages.map((msg) => (
              <div
                key={msg.id}
                className={`flex flex-col ${
                  msg.role === "user" ? "items-end" : "items-start"
                }`}
              >
                {msg.role === "user" ? (
                  <div className="max-w-[85%] space-y-2 rounded-2xl rounded-br-md border border-sky-400/20 bg-[#102347] px-4 py-2.5 text-[15px] leading-relaxed text-white break-words whitespace-pre-wrap">
                    {msg.attachments && msg.attachments.length > 0 && (
                      <div className="flex flex-wrap gap-2">
                        {msg.attachments.map((att) =>
                          att.kind === "image" && att.previewDataUrl ? (
                            <div key={att.id} className="relative group">
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewTarget({
                                    id: att.id,
                                    dataUrl: att.previewDataUrl!,
                                    mimeType: att.mimeType,
                                    title: att.name,
                                    canEdit: true,
                                  })
                                }
                                aria-label={`Preview ${att.name}`}
                                className="block overflow-hidden rounded-xl border border-white/15"
                              >
                                <img
                                  src={att.previewDataUrl}
                                  alt={att.name}
                                  className="h-24 w-24 object-cover"
                                />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  handleEditImageAgain({
                                    id: att.id,
                                    dataUrl: att.previewDataUrl!,
                                    name: att.name,
                                  })
                                }
                                title="Edit this image"
                                aria-label={`Edit ${att.name}`}
                                className="mt-1 inline-flex items-center gap-1 rounded-lg border border-white/15 bg-black/35 px-2 py-0.5 text-[10px] text-sky-200 hover:bg-black/55"
                              >
                                <Pencil className="h-2.5 w-2.5" />
                                <span>Edit</span>
                              </button>
                            </div>
                          ) : (
                            <div
                              key={att.id}
                              className="inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-black/25 px-2.5 py-1 text-xs text-slate-200"
                            >
                              <FileText className="h-3.5 w-3.5 text-sky-300" />
                              <span className="max-w-[140px] truncate">
                                {att.name}
                              </span>
                            </div>
                          )
                        )}
                      </div>
                    )}
                    <p>{msg.content}</p>
                  </div>
                ) : (
                  <div className="w-full max-w-full">
                    {msg.error ? (
                      <div className="rounded-2xl border border-rose-400/30 bg-rose-950/35 px-4 py-3 text-sm text-rose-200">
                        <p>{msg.content}</p>
                        <div className="mt-2.5 flex flex-wrap gap-2">
                          <button
                            type="button"
                            onClick={() => onRetryFailedMessage(msg.id)}
                            disabled={isGenerating}
                            className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-rose-500/20 px-3 py-1.5 text-xs font-medium text-rose-100 hover:bg-rose-500/30 transition-colors"
                          >
                            <RotateCcw className="h-3.5 w-3.5" />
                            <span>Retry</span>
                          </button>
                          <button
                            type="button"
                            onClick={onOpenAiProvider}
                            className="inline-flex min-h-[36px] items-center rounded-xl border border-white/15 bg-white/5 px-3 py-1.5 text-xs font-medium text-slate-200 hover:bg-white/10 transition-colors"
                          >
                            AI Chat APIs
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="px-0.5 space-y-2.5">
                        {msg.generatedImages && msg.generatedImages.length > 1 ? (
                          <div className="overflow-hidden rounded-2xl border border-sky-400/25 bg-[#081326] p-2.5 space-y-2.5">
                            <div className="grid grid-cols-2 gap-2">
                              {msg.generatedImages.map((imgItem, idx) => (
                                <div
                                  key={imgItem.id}
                                  className="rounded-xl border border-white/10 bg-[#040B18] p-1.5 space-y-1.5"
                                >
                                  <div className="relative">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setPreviewTarget({
                                          id: imgItem.id,
                                          dataUrl: imgItem.dataUrl,
                                          mimeType: imgItem.mimeType,
                                          title: `${imgItem.promptSummary} (#${idx + 1})`,
                                          canEdit: true,
                                        })
                                      }
                                      aria-label={`Preview generated image ${idx + 1}`}
                                      className="block w-full overflow-hidden rounded-lg bg-black/30"
                                    >
                                      <img
                                        src={imgItem.dataUrl}
                                        alt={`${imgItem.promptSummary} (${idx + 1})`}
                                        className="w-full h-36 rounded-lg object-cover"
                                      />
                                    </button>
                                  </div>
                                  <div className="grid grid-cols-3 gap-1">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleEditImageAgain({
                                          id: imgItem.id,
                                          dataUrl: imgItem.dataUrl,
                                          name: `jarvis-${imgItem.id}`,
                                        })
                                      }
                                      className="inline-flex min-h-[32px] items-center justify-center rounded-lg border border-white/10 bg-white/5 text-[10px] text-slate-200 hover:bg-white/10"
                                    >
                                      Edit
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleSaveToGallery(
                                          imgItem.dataUrl,
                                          imgItem.mimeType,
                                          imgItem.id,
                                          imgItem.promptSummary
                                        )
                                      }
                                      className="inline-flex min-h-[32px] items-center justify-center rounded-lg bg-sky-500 text-[10px] font-semibold text-slate-950 hover:bg-sky-400"
                                    >
                                      Save
                                    </button>
                                    <button
                                      type="button"
                                      onClick={() =>
                                        void handleShareImage(
                                          imgItem.dataUrl,
                                          imgItem.mimeType,
                                          imgItem.id,
                                          imgItem.promptSummary
                                        )
                                      }
                                      className="inline-flex min-h-[32px] items-center justify-center rounded-lg border border-white/10 bg-white/5 text-[10px] text-slate-200 hover:bg-white/10"
                                    >
                                      Share
                                    </button>
                                  </div>
                                  {saveFeedback?.id === imgItem.id && (
                                    <p className="text-[10px] text-emerald-300 truncate">
                                      {saveFeedback.text}
                                    </p>
                                  )}
                                </div>
                              ))}
                            </div>
                            <p className="text-[11px] text-slate-400 truncate">
                              Generated {msg.generatedImages.length} images · Saved locally ·{" "}
                              {msg.generatedImages[0]?.slotUsed || "provider"}
                            </p>
                          </div>
                        ) : msg.generatedImage ? (
                          <div className="overflow-hidden rounded-2xl border border-sky-400/25 bg-[#081326] p-2.5 space-y-2.5">
                            <div className="relative group">
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewTarget({
                                    id: msg.generatedImage!.id,
                                    dataUrl: msg.generatedImage!.dataUrl,
                                    mimeType: msg.generatedImage!.mimeType,
                                    title: msg.generatedImage!.promptSummary,
                                    canEdit: true,
                                  })
                                }
                                aria-label="Preview generated image"
                                className="block w-full overflow-hidden rounded-xl bg-black/30"
                              >
                                <img
                                  src={msg.generatedImage.dataUrl}
                                  alt={msg.generatedImage.promptSummary}
                                  className="w-full max-h-80 rounded-xl object-contain"
                                />
                              </button>
                              <button
                                type="button"
                                onClick={() =>
                                  setPreviewTarget({
                                    id: msg.generatedImage!.id,
                                    dataUrl: msg.generatedImage!.dataUrl,
                                    mimeType: msg.generatedImage!.mimeType,
                                    title: msg.generatedImage!.promptSummary,
                                    canEdit: true,
                                  })
                                }
                                aria-label="Expand preview"
                                className="absolute right-2 top-2 flex h-8 w-8 items-center justify-center rounded-lg bg-black/60 text-white backdrop-blur-sm hover:bg-black/80"
                              >
                                <Maximize2 className="h-3.5 w-3.5" />
                              </button>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-400">
                              <span className="truncate">
                                {msg.generatedImage.mode === "edit"
                                  ? "Edited"
                                  : msg.generatedImage.mode === "variation"
                                    ? "Variation"
                                    : "Generated"}{" "}
                                · Saved locally · {msg.generatedImage.slotUsed}
                              </span>
                            </div>

                            {saveFeedback?.id === msg.generatedImage.id && (
                              <p className="text-[11px] text-emerald-300">
                                {saveFeedback.text}
                              </p>
                            )}

                            <div className="grid grid-cols-3 gap-1.5">
                              <button
                                type="button"
                                onClick={() =>
                                  handleEditImageAgain({
                                    id: msg.generatedImage!.id,
                                    dataUrl: msg.generatedImage!.dataUrl,
                                    name: `jarvis-${msg.generatedImage!.id}`,
                                  })
                                }
                                className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-xl border border-white/12 bg-white/5 px-2 text-xs font-medium text-slate-100 hover:bg-white/10"
                              >
                                <Pencil className="h-3.5 w-3.5 text-sky-300" />
                                <span>Edit</span>
                              </button>

                              <button
                                type="button"
                                onClick={() =>
                                  void handleSaveToGallery(
                                    msg.generatedImage!.dataUrl,
                                    msg.generatedImage!.mimeType,
                                    msg.generatedImage!.id,
                                    msg.generatedImage!.promptSummary
                                  )
                                }
                                className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-xl bg-sky-500 px-2 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                              >
                                <Download className="h-3.5 w-3.5" />
                                <span>Gallery</span>
                              </button>

                              <button
                                type="button"
                                onClick={() =>
                                  void handleShareImage(
                                    msg.generatedImage!.dataUrl,
                                    msg.generatedImage!.mimeType,
                                    msg.generatedImage!.id,
                                    msg.generatedImage!.promptSummary
                                  )
                                }
                                className="inline-flex min-h-[36px] items-center justify-center gap-1 rounded-xl border border-white/12 bg-white/5 px-2 text-xs font-medium text-slate-100 hover:bg-white/10"
                              >
                                <Share2 className="h-3.5 w-3.5 text-sky-300" />
                                <span>Share</span>
                              </button>
                            </div>
                          </div>
                        ) : null}

                        <MarkdownMessage content={msg.content} />

                        {msg.neuralMeta && (
                          <p className="text-[11px] text-slate-500">
                            {msg.neuralMeta.providerLabel}
                            {msg.neuralMeta.memoriesUsed > 0
                              ? ` · ${msg.neuralMeta.memoriesUsed} memory item(s)`
                              : ""}
                            {msg.neuralMeta.fallbackUsed ? " · fallback" : ""}
                          </p>
                        )}

                        <div className="mt-1 flex flex-wrap items-center gap-1 text-xs text-slate-400">
                          <button
                            type="button"
                            onClick={() => handleCopy(msg.id, msg.content)}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/5 hover:text-slate-200 transition-colors"
                          >
                            {copiedId === msg.id ? (
                              <>
                                <Check className="h-3.5 w-3.5 text-emerald-300" />
                                <span className="text-emerald-300">Copied</span>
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
                            onClick={() => onRegenerateMessage(msg.id)}
                            disabled={isGenerating}
                            className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/5 hover:text-slate-200 disabled:opacity-40 transition-colors"
                          >
                            <RefreshCw className="h-3.5 w-3.5" />
                            <span>Regenerate</span>
                          </button>

                          {isSpeaking ? (
                            <button
                              type="button"
                              onClick={onStopSpeaking}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2 py-1 text-sky-300 hover:bg-white/5 transition-colors"
                            >
                              <VolumeX className="h-3.5 w-3.5" />
                              <span>Stop</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => {
                                unlockAudioPlayback();
                                onSpeakMessage(msg.content);
                              }}
                              className="inline-flex min-h-[36px] items-center gap-1 rounded-lg px-2 py-1 hover:bg-white/5 hover:text-slate-200 transition-colors"
                            >
                              <Volume2 className="h-3.5 w-3.5" />
                              <span>Read</span>
                            </button>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </div>
            ))}

            {!isGenerating &&
              messages.length > 0 &&
              messages[messages.length - 1]?.role === "user" &&
              onRetryLastUserPrompt && (
                <div className="flex items-center justify-between gap-3 rounded-2xl border border-sky-400/20 bg-[#09152B] px-3.5 py-2 text-xs text-slate-200">
                  <span className="truncate">
                    Ready to send via{" "}
                    <strong className="text-sky-200">
                      {effectiveUniversalInstance?.displayName || activeDefaultLabel}
                    </strong>
                  </span>
                  <button
                    type="button"
                    onClick={onRetryLastUserPrompt}
                    className="inline-flex min-h-[32px] shrink-0 items-center gap-1.5 rounded-lg bg-sky-500 px-2.5 py-1 font-semibold text-slate-950 hover:bg-sky-400 transition-colors"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    <span>Retry</span>
                  </button>
                </div>
              )}

            {isGenerating && (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-sky-400/15 bg-[#09152B] px-3.5 py-2.5 text-xs text-sky-200">
                <div className="flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>
                    {isGeneratingImage
                      ? `${APP_NAME} is generating image...`
                      : `${APP_NAME} is processing...`}
                  </span>
                </div>
                <button
                  type="button"
                  onClick={onStopGeneration}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 font-medium text-white hover:bg-white/15 transition-colors"
                >
                  <Square className="h-3 w-3 fill-current" />
                  <span>Cancel</span>
                </button>
              </div>
            )}

            <div ref={bottomRef} />
          </div>
        )}
      </div>

      {/* Anchored Bottom Message Composer */}
      <div className="shrink-0 border-t border-white/8 bg-[#030914]/95 px-3 pt-2 pb-[max(0.625rem,var(--jarvis-safe-bottom))] space-y-2">
        {attachError && (
          <div className="flex items-center justify-between gap-2 rounded-xl border border-rose-400/30 bg-rose-500/10 px-3 py-1.5 text-xs text-rose-200">
            <span className="truncate">{attachError}</span>
            <button
              type="button"
              onClick={() => setAttachError(null)}
              aria-label="Dismiss attachment error"
              className="text-rose-200"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
        )}

        {(attachments.length > 0 || imageGenMode) && (
          <div className="space-y-1.5 px-1">
            <div className="flex flex-wrap items-center gap-1.5">
              {imageGenMode && (
                <div className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/35 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200">
                  <ImagePlus className="h-3.5 w-3.5" />
                  <span>
                    {attachments.some((a) => a.kind === "image")
                      ? "Image Edit Mode"
                      : "Image Gen Mode"}
                  </span>
                  <button
                    type="button"
                    onClick={() => setImageGenMode(false)}
                    aria-label="Exit image generation mode"
                  >
                    <X className="h-3 w-3" />
                  </button>
                </div>
              )}
              {attachments.map((att) => (
                <div
                  key={att.id}
                  className="inline-flex items-center gap-1.5 rounded-xl border border-white/15 bg-[#0A162C] px-2.5 py-1 text-[11px] text-slate-200"
                >
                  {att.kind === "image" && att.previewDataUrl ? (
                    <img
                      src={att.previewDataUrl}
                      alt={att.name}
                      className="h-5 w-5 rounded object-cover"
                    />
                  ) : (
                    <FileText className="h-3.5 w-3.5 text-sky-300" />
                  )}
                  <span className="max-w-[120px] truncate">{att.name}</span>
                  <button
                    type="button"
                    onClick={() =>
                      setAttachments((prev) => prev.filter((p) => p.id !== att.id))
                    }
                    aria-label={`Remove ${att.name}`}
                  >
                    <X className="h-3 w-3 text-slate-400 hover:text-white" />
                  </button>
                </div>
              ))}
            </div>

            {imageGenMode && (
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  <select
                    aria-label="Image provider"
                    value={selectedImageInstance?.instanceId || imageInstanceId}
                    onChange={(e) => {
                      const nextId = e.target.value;
                      const inst = enabledImageInstances.find(
                        (p) => p.instanceId === nextId
                      );
                      const mappedProv: ImageProviderId = inst
                        ? mapUniversalToImageProviderId(inst.providerType)
                        : (nextId as ImageProviderId);
                      setImageInstanceId(nextId);
                      setImageProviderId(mappedProv);
                      setImageCount(1);
                      const spec = findImageModelSpec(imageModelId);
                      if (!spec || spec.providerId !== mappedProv) {
                        const candidates = getImageModelsForProvider(
                          mappedProv,
                          inst?.discoveredModels
                        ).filter((m) =>
                          mappedProv === "openrouter"
                            ? !isFreeOpenRouterTextOnlyModel(m.id)
                            : true
                        );
                        setImageModelId(
                          candidates[0]?.id ||
                            getDefaultImageModelForProvider(mappedProv)
                        );
                      }
                    }}
                    className="h-8 rounded-lg border border-white/12 bg-[#0A162C] px-2 text-[11px] font-medium text-slate-200 focus:border-sky-400 focus:outline-none"
                  >
                    {enabledImageInstances.length > 0 ? (
                      enabledImageInstances.map((inst) => (
                        <option key={inst.instanceId} value={inst.instanceId}>
                          {inst.displayName}
                        </option>
                      ))
                    ) : (
                      <>
                        <option value="cloudflare">Cloudflare</option>
                        <option value="google_gemini">Gemini</option>
                      </>
                    )}
                  </select>

                  <select
                    aria-label="Image model"
                    value={imageModelId}
                    onChange={(e) => setImageModelId(e.target.value)}
                    className="h-8 min-w-0 max-w-[165px] flex-1 rounded-lg border border-white/12 bg-[#0A162C] px-2 text-[11px] text-slate-200 focus:border-sky-400 focus:outline-none"
                  >
                    {availableImageModels.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.displayName}
                      </option>
                    ))}
                  </select>

                  <select
                    aria-label="Image quality"
                    value={imageQuality}
                    onChange={(e) =>
                      setImageQuality(e.target.value as ImageQualityTier)
                    }
                    className="h-8 rounded-lg border border-white/12 bg-[#0A162C] px-2 text-[11px] text-slate-200 focus:border-sky-400 focus:outline-none"
                  >
                    {QUALITY_OPTIONS.map((q) => (
                      <option key={q.id} value={q.id}>
                        {q.label}
                      </option>
                    ))}
                  </select>

                  {supportsMultiImageOutput(imageProviderId, imageModelId) && (
                    <select
                      aria-label="Number of images"
                      value={imageCount}
                      onChange={(e) => setImageCount(Number(e.target.value))}
                      className="h-8 rounded-lg border border-white/12 bg-[#0A162C] px-2 text-[11px] text-slate-200 focus:border-sky-400 focus:outline-none"
                    >
                      <option value={1}>1x</option>
                      <option value={2}>2x</option>
                      <option value={4}>4x</option>
                    </select>
                  )}
                </div>

                <div className="flex items-center gap-1.5 overflow-x-auto text-[11px]">
                  <span className="text-slate-400 shrink-0">Aspect:</span>
                  {ASPECT_RATIO_OPTIONS.map((ratio) => (
                    <button
                      key={ratio}
                      type="button"
                      onClick={() => setAspectRatio(ratio)}
                      className={`whitespace-nowrap rounded-lg px-2 py-0.5 font-mono transition-colors ${
                        aspectRatio === ratio
                          ? "bg-sky-500 text-slate-950 font-semibold"
                          : "border border-white/10 bg-[#0A162C] text-slate-300 hover:bg-white/10"
                      }`}
                    >
                      {ratio}
                    </button>
                  ))}
                </div>

                <p className="text-[10px] text-slate-400 px-0.5 truncate">
                  {imageProviderId === "cloudflare"
                    ? "Verified free default · Cloudflare Workers AI · 10,000 Neurons/day · no silent paid fallback"
                    : `${getImageProviderDisplayName(imageProviderId)} · ${imageModelId}`}
                </p>
              </div>
            )}
          </div>
        )}

        {!imageGenMode && (
          <div className="flex items-center gap-1.5 overflow-x-auto px-1 text-[11px]">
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
              className={`inline-flex min-h-[32px] shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border px-2.5 py-1 font-medium transition-colors ${
                reasoningMode
                  ? "border-sky-400 bg-sky-500/20 text-sky-200"
                  : "border-white/12 bg-[#0A162C] text-slate-300 hover:bg-white/5"
              }`}
            >
              <Brain className="h-3.5 w-3.5" />
              <span>Reasoning</span>
            </button>

            {enabledTextInstances.length > 0 && (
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
                className="h-8 shrink-0 rounded-lg border border-white/12 bg-[#0A162C] px-2 text-[11px] text-slate-200 focus:border-sky-400 focus:outline-none"
              >
                <option value="">Default ({activeDefaultLabel})</option>
                {enabledTextInstances.map((inst) => (
                  <option key={inst.instanceId} value={inst.instanceId}>
                    {inst.displayName}
                  </option>
                ))}
              </select>
            )}

            {overrideInstanceId && overrideModels.length > 0 && (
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
                className="h-8 min-w-0 max-w-[175px] shrink-0 rounded-lg border border-white/12 bg-[#0A162C] px-2 text-[11px] text-slate-200 focus:border-sky-400 focus:outline-none"
              >
                <option value="">Auto model</option>
                {overrideModels.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.displayName}
                    {m.pricingTier === "free" ? " (Free)" : ""}
                  </option>
                ))}
              </select>
            )}
          </div>
        )}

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
          className="flex items-end gap-1.5 rounded-3xl border border-sky-400/20 bg-[#0A162C] px-2.5 py-1.5"
        >
          <button
            type="button"
            disabled={isGenerating || processingFile}
            onClick={() => fileInputRef.current?.click()}
            aria-label="Attach image or document"
            title="Attach Image or Document"
            className="flex h-10 w-9 shrink-0 items-center justify-center rounded-full text-slate-300 hover:bg-white/5 hover:text-white transition-colors disabled:opacity-40"
          >
            {processingFile ? (
              <Loader2 className="h-4 w-4 animate-spin text-sky-400" />
            ) : (
              <Paperclip className="h-4 w-4" />
            )}
          </button>

          <button
            type="button"
            disabled={isGenerating}
            onClick={() => setImageGenMode((v) => !v)}
            aria-label="Toggle image generation mode"
            title="Image Generation & Editing Mode"
            className={`flex h-10 w-9 shrink-0 items-center justify-center rounded-full transition-colors ${
              imageGenMode
                ? "bg-sky-500/20 text-sky-300"
                : "text-slate-300 hover:bg-white/5 hover:text-white"
            }`}
          >
            <ImagePlus className="h-4 w-4" />
          </button>

          <textarea
            ref={textareaRef}
            rows={1}
            value={input}
            onChange={(e) => handleInputChange(e.target.value)}
            onFocus={() => {
              window.setTimeout(() => {
                bottomRef.current?.scrollIntoView({ block: "end" });
              }, 180);
            }}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey) {
                e.preventDefault();
                handleSubmit();
              }
            }}
            placeholder={
              imageGenMode
                ? attachments.some((a) => a.kind === "image")
                  ? "Describe edits for attached image..."
                  : "Describe the image to create..."
                : `Message ${APP_NAME}...`
            }
            disabled={isGenerating}
            className="max-h-[120px] min-h-[40px] flex-1 resize-none bg-transparent py-2 px-1 text-[15px] text-white placeholder:text-slate-400 focus:outline-none"
          />

          <button
            type="button"
            onClick={() => {
              unlockAudioPlayback();
              onEnterVoiceMode();
            }}
            aria-label="Voice mode"
            title="Voice Only Mode"
            className="flex h-10 w-9 shrink-0 items-center justify-center rounded-full text-sky-300 hover:bg-sky-500/15 transition-colors"
          >
            <AudioLines className="h-5 w-5" />
          </button>

          {isGenerating ? (
            <button
              type="button"
              onClick={onStopGeneration}
              aria-label="Stop generation"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-white text-slate-950 hover:bg-slate-200 transition-colors"
            >
              <Square className="h-4 w-4 fill-current" />
            </button>
          ) : (
            <button
              type="submit"
              disabled={!input.trim() && attachments.length === 0}
              aria-label="Send message"
              className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full bg-sky-500 text-slate-950 hover:bg-sky-400 disabled:opacity-35 disabled:pointer-events-none transition-colors"
            >
              <ArrowUp className="h-5 w-5" />
            </button>
          )}
        </form>
      </div>

      {/* Image Fullscreen Preview Modal */}
      {previewTarget && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex flex-col bg-black/95 pt-[var(--jarvis-safe-top)] pb-[max(1rem,var(--jarvis-safe-bottom))]"
        >
          <div className="flex items-center justify-between gap-3 px-4 py-3 border-b border-white/10">
            <p className="text-xs font-medium text-slate-200 truncate">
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

          <div className="flex items-center justify-center gap-2 px-4 pt-2">
            {previewTarget.canEdit && (
              <button
                type="button"
                onClick={() =>
                  handleEditImageAgain({
                    id: previewTarget.id,
                    dataUrl: previewTarget.dataUrl,
                    name: previewTarget.title || "jarvis-image",
                  })
                }
                className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-4 text-xs font-medium text-white"
              >
                <Pencil className="h-3.5 w-3.5 text-sky-300" />
                <span>Edit Again</span>
              </button>
            )}
            <button
              type="button"
              onClick={() =>
                handleSaveToDevice(
                  previewTarget.dataUrl,
                  previewTarget.mimeType,
                  previewTarget.id
                )
              }
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl border border-white/15 bg-white/10 px-4 text-xs font-medium text-white"
            >
              <Download className="h-3.5 w-3.5 text-sky-300" />
              <span>Save to Device</span>
            </button>
            <button
              type="button"
              onClick={() =>
                void handleSaveToGallery(
                  previewTarget.dataUrl,
                  previewTarget.mimeType,
                  previewTarget.id,
                  previewTarget.title
                )
              }
              className="inline-flex min-h-[42px] items-center gap-1.5 rounded-xl bg-sky-500 px-4 text-xs font-semibold text-slate-950"
            >
              <Share2 className="h-3.5 w-3.5" />
              <span>Gallery</span>
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
