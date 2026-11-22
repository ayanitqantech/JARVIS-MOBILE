import {
  ArrowUp,
  AudioLines,
  Check,
  Copy,
  Download,
  FileText,
  ImagePlus,
  Loader2,
  Menu,
  MessageSquarePlus,
  Paperclip,
  RefreshCw,
  RotateCcw,
  Square,
  Volume2,
  VolumeX,
  X,
} from "lucide-react";
import { useEffect, useRef, useState } from "react";
import {
  APP_NAME,
  APP_SUBTITLE,
  PROMPT_SUGGESTIONS,
} from "../constants/jarvisDefaults";
import { processAttachmentFile } from "../services/fileProcessor";
import { unlockAudioPlayback } from "../services/voiceService";
import type {
  AssistantSettings,
  ChatAttachment,
  ChatMessage,
  PublicProviderView,
} from "../types/jarvis";
import { JarvisOrb } from "./JarvisOrb";
import { MarkdownMessage } from "./MarkdownMessage";

interface ChatWorkspaceProps {
  messages: ChatMessage[];
  settings: AssistantSettings;
  activeProviderInfo?: PublicProviderView;
  isGenerating: boolean;
  isSpeaking: boolean;
  voiceError?: string | null;
  onOpenMenu: () => void;
  onOpenAiProvider: () => void;
  onNewChat: () => void;
  onSendMessage: (
    text: string,
    options?: { attachments?: ChatAttachment[]; explicitImageGen?: boolean }
  ) => void;
  onStopGeneration: () => void;
  onRegenerateMessage: (assistantMsgId: string) => void;
  onRetryFailedMessage: (failedMsgId: string) => void;
  onEnterVoiceMode: () => void;
  onSpeakMessage: (text: string) => void;
  onStopSpeaking: () => void;
}

export function ChatWorkspace({
  messages,
  settings,
  activeProviderInfo,
  isGenerating,
  isSpeaking,
  voiceError,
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
  const [attachError, setAttachError] = useState<string | null>(null);
  const [processingFile, setProcessingFile] = useState(false);

  const bottomRef = useRef<HTMLDivElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const fileInputRef = useRef<HTMLInputElement | null>(null);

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
        ? "Analyze the attached image."
        : "Summarize and analyze the attached document.");
    const currentAttachments = [...attachments];
    const currentImageGenMode = imageGenMode;

    setInput("");
    setAttachments([]);
    setAttachError(null);
    setImageGenMode(false);
    if (textareaRef.current) {
      textareaRef.current.style.height = "auto";
    }
    onSendMessage(promptText, {
      attachments: currentAttachments,
      explicitImageGen: currentImageGenMode,
    });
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

  const handleDownloadGeneratedImage = (
    dataUrl: string,
    mimeType: string,
    id: string
  ) => {
    const ext = mimeType.includes("jpeg")
      ? "jpg"
      : mimeType.includes("webp")
        ? "webp"
        : "png";
    const a = document.createElement("a");
    a.href = dataUrl;
    a.download = `jarvis-${id}.${ext}`;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
  };

  const bgClass =
    settings.appearanceTheme === "obsidian"
      ? "bg-[#05060A]"
      : "bg-[radial-gradient(ellipse_at_top,rgba(14,165,233,0.12)_0%,rgba(3,9,20,1)_55%)]";

  const missingActiveKey =
    activeProviderInfo && !activeProviderInfo.hasApiKey;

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
              {activeProviderInfo.name} API key is not configured yet.
            </span>
            <button
              type="button"
              onClick={onOpenAiProvider}
              className="shrink-0 rounded-lg bg-amber-400 px-2.5 py-1.5 font-semibold text-slate-950 hover:bg-amber-300"
            >
              AI Chat APIs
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
                      onSendMessage(item.prompt);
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
                            <img
                              key={att.id}
                              src={att.previewDataUrl}
                              alt={att.name}
                              className="h-24 w-24 rounded-xl object-cover border border-white/15"
                            />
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
                        {msg.generatedImage && (
                          <div className="overflow-hidden rounded-2xl border border-sky-400/25 bg-[#081326] p-2.5 space-y-2">
                            <img
                              src={msg.generatedImage.dataUrl}
                              alt={msg.generatedImage.promptSummary}
                              className="w-full max-h-80 rounded-xl object-contain bg-black/30"
                            />
                            <div className="flex items-center justify-between gap-2 text-[11px] text-slate-400">
                              <span className="truncate">
                                Temporary image · {msg.generatedImage.slotUsed}
                              </span>
                              <button
                                type="button"
                                onClick={() =>
                                  handleDownloadGeneratedImage(
                                    msg.generatedImage!.dataUrl,
                                    msg.generatedImage!.mimeType,
                                    msg.generatedImage!.id
                                  )
                                }
                                className="inline-flex min-h-[34px] shrink-0 items-center gap-1.5 rounded-lg bg-sky-500 px-3 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                              >
                                <Download className="h-3.5 w-3.5" />
                                <span>Save Image</span>
                              </button>
                            </div>
                          </div>
                        )}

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

            {isGenerating && (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-sky-400/15 bg-[#09152B] px-3.5 py-2.5 text-xs text-sky-200">
                <div className="flex items-center gap-2">
                  <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  <span>{APP_NAME} is processing...</span>
                </div>
                <button
                  type="button"
                  onClick={onStopGeneration}
                  className="inline-flex min-h-[32px] items-center gap-1 rounded-lg bg-white/10 px-2.5 py-1 font-medium text-white hover:bg-white/15 transition-colors"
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
          <div className="flex flex-wrap items-center gap-1.5 px-1">
            {imageGenMode && (
              <div className="inline-flex items-center gap-1.5 rounded-xl border border-sky-400/35 bg-sky-500/15 px-2.5 py-1 text-[11px] font-medium text-sky-200">
                <ImagePlus className="h-3.5 w-3.5" />
                <span>Image Gen Mode</span>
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
        )}

        <input
          ref={fileInputRef}
          type="file"
          multiple
          accept="image/*,.pdf,.txt,.md,.json,.csv,.ts,.tsx,.js,.jsx,.py,.kt,.java,.xml,.yaml,.yml,.html,.css,.log"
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
            title="Generate Image (3-Slot Gemini Manager)"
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
                ? "Describe the image to generate..."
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
    </div>
  );
}
