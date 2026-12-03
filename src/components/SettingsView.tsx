import {
  AlertTriangle,
  ArrowLeft,
  Brain,
  CheckCircle2,
  ChevronRight,
  CloudUpload,
  Database,
  History,
  Image as ImageIcon,
  Info,
  KeyRound,
  Loader2,
  LogOut,
  Palette,
  RefreshCw,
  Shield,
  Sliders,
  Trash2,
  UserCircle2,
  UserPlus,
  Volume2,
  X,
  XCircle,
} from "lucide-react";
import { useCallback, useEffect, useRef, useState, type MutableRefObject } from "react";
import {
  APP_NAME,
  COMPANY_ATTRIBUTION,
  VOICE_PROFILES,
} from "../constants/jarvisDefaults";
import {
  getNeuralSettings,
  saveNeuralSettings,
} from "../services/localAccountStore";
import {
  clearCorruptedKeySlot,
  getKeystoreDiagnostics,
} from "../services/secureKeyStorage";
import {
  formatBytesCompact,
  getStorageUsageReport,
} from "../services/storageBudgetService";
import type {
  AssistantSettings,
  AuthenticatedUser,
  ImageFileSettings,
  KeystoreDiagnosticsReport,
  ProviderId,
  PublicProviderView,
  SettingsSection,
  SignOutRetentionPolicy,
  VoiceApiSettings,
  VoiceProfile,
} from "../types/jarvis";
import { AppUpdatePanel } from "./settings/AppUpdatePanel";
import { BackupRestorePanel } from "./settings/BackupRestorePanel";
import { CustomInstructionsPanel } from "./settings/CustomInstructionsPanel";
import { ImageFileSettingsPanel } from "./settings/ImageFileSettingsPanel";
import { MemorySettingsPanel } from "./settings/MemorySettingsPanel";
import { NeuralManagementPanel } from "./settings/NeuralManagementPanel";
import { VoiceApiSettingsPanel } from "./settings/VoiceApiSettingsPanel";

interface SettingsViewProps {
  user: AuthenticatedUser;
  settings: AssistantSettings;
  providers: PublicProviderView[];
  providersLoading: boolean;
  providersError: string | null;
  providersLoaded: boolean;
  section: SettingsSection;
  threadCount: number;
  isSpeaking: boolean;
  voiceError: string | null;
  closeModalRef?: MutableRefObject<(() => boolean) | null>;
  onSelectSection: (section: SettingsSection) => void;
  onBack: () => void;
  onOpenProfile: () => void;
  onStartUpgrade: () => void;
  onOpenAbout: () => void;
  onUpdateSettings: (patch: Partial<AssistantSettings>) => void;
  onRetryProviders: () => Promise<void>;
  onSelectProvider: (providerId: ProviderId) => Promise<void>;
  onConfigureProvider: (params: {
    providerId: ProviderId;
    apiKey?: string;
    customEndpoint?: string;
    setActive?: boolean;
  }) => Promise<{ ok: boolean; message: string }>;
  onTestProvider: (
    providerId: ProviderId
  ) => Promise<{ ok: boolean; latencyMs: number; message: string }>;
  onRemoveProviderKey: (providerId: ProviderId) => Promise<void>;
  onPreviewVoice: (
    profile: VoiceProfile,
    voiceApiSettings?: VoiceApiSettings
  ) => void;
  onStopSpeaking: () => void;
  onVoiceSettingsChanged: (next: VoiceApiSettings) => void;
  onImageFileSettingsChanged?: (next: ImageFileSettings) => void;
  onRestoreComplete?: () => void;
  onClearAllHistory: () => Promise<void>;
  onLogout: () => Promise<void>;
}

export function SettingsView({
  user,
  settings,
  providers,
  providersLoading,
  providersError,
  providersLoaded,
  section,
  threadCount,
  isSpeaking,
  voiceError,
  closeModalRef,
  onSelectSection,
  onBack,
  onOpenProfile,
  onStartUpgrade,
  onOpenAbout,
  onUpdateSettings,
  onRetryProviders,
  onSelectProvider,
  onConfigureProvider,
  onTestProvider,
  onRemoveProviderKey,
  onPreviewVoice,
  onStopSpeaking,
  onVoiceSettingsChanged,
  onImageFileSettingsChanged,
  onRestoreComplete,
  onClearAllHistory,
  onLogout,
}: SettingsViewProps) {
  const [confirmClearOpen, setConfirmClearOpen] = useState(false);
  const [clearingHistory, setClearingHistory] = useState(false);

  // Privacy & Keystore diagnostics state
  const [retentionPolicy, setRetentionPolicy] =
    useState<SignOutRetentionPolicy>(
      () => getNeuralSettings(user.uid).signOutRetentionPolicy
    );
  const [keystoreDiagnostics, setKeystoreDiagnostics] =
    useState<KeystoreDiagnosticsReport | null>(null);
  const [clearingSlotKey, setClearingSlotKey] = useState<string | null>(null);

  // Provider configuration modal state
  const [editingProvider, setEditingProvider] =
    useState<PublicProviderView | null>(null);
  const [draftApiKey, setDraftApiKey] = useState("");
  const [draftEndpoint, setDraftEndpoint] = useState("");
  const [providerBusyId, setProviderBusyId] = useState<ProviderId | null>(null);
  const [providerFeedback, setProviderFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [modalFeedback, setModalFeedback] = useState<{
    ok: boolean;
    text: string;
  } | null>(null);
  const [modalSaving, setModalSaving] = useState(false);
  const modalCloseTimerRef = useRef<number | null>(null);

  const clearModalTimer = () => {
    if (modalCloseTimerRef.current !== null) {
      window.clearTimeout(modalCloseTimerRef.current);
      modalCloseTimerRef.current = null;
    }
  };

  useEffect(() => {
    return () => {
      clearModalTimer();
    };
  }, []);

  const refreshKeystoreDiagnostics = useCallback(() => {
    void getKeystoreDiagnostics(user.uid).then(setKeystoreDiagnostics).catch(() => {
      // Non-fatal
    });
  }, [user.uid]);

  useEffect(() => {
    setProviderFeedback(null);
    setRetentionPolicy(getNeuralSettings(user.uid).signOutRetentionPolicy);
    if (section === "ai_provider" || section === "privacy") {
      refreshKeystoreDiagnostics();
    }
  }, [section, user.uid, refreshKeystoreDiagnostics]);

  useEffect(() => {
    if (!closeModalRef) return;
    closeModalRef.current = () => {
      if (editingProvider) {
        clearModalTimer();
        setEditingProvider(null);
        setDraftApiKey("");
        setModalFeedback(null);
        return true;
      }
      if (confirmClearOpen) {
        setConfirmClearOpen(false);
        return true;
      }
      return false;
    };
    return () => {
      closeModalRef.current = null;
    };
  }, [closeModalRef, editingProvider, confirmClearOpen]);

  const activeProviderView = providers.find(
    (p) => p.providerId === settings.activeProvider
  );

  const sectionTitle: Record<SettingsSection, string> = {
    main: "Settings",
    ai_provider: "AI Chat APIs",
    image_file_apis: "Image & File APIs",
    voice: "Voice APIs",
    memory: "Local Memory",
    personalization: "Custom Instructions",
    neural: "Neural Management",
    backup: "Backup & Restore",
    updates: "App Updates",
    appearance: "Appearance",
    history: "Chat History",
    privacy: "Privacy & Storage",
  };

  const handleBack = () => {
    setProviderFeedback(null);
    onBack();
  };

  const openConfigureModal = (provider: PublicProviderView) => {
    clearModalTimer();
    setEditingProvider(provider);
    setDraftApiKey("");
    setDraftEndpoint(provider.customEndpoint);
    setModalFeedback(null);
  };

  const closeConfigureModal = () => {
    clearModalTimer();
    setEditingProvider(null);
    setDraftApiKey("");
    setModalFeedback(null);
  };

  const handleSaveProviderConfig = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingProvider || modalSaving) return;

    clearModalTimer();
    setModalSaving(true);
    setModalFeedback(null);

    try {
      const result = await onConfigureProvider({
        providerId: editingProvider.providerId,
        apiKey: draftApiKey.trim() || undefined,
        customEndpoint: editingProvider.supportsCustomEndpoint
          ? draftEndpoint.trim()
          : undefined,
      });
      setModalFeedback({ ok: true, text: result.message });
      setDraftApiKey("");
      modalCloseTimerRef.current = window.setTimeout(() => {
        modalCloseTimerRef.current = null;
        setEditingProvider(null);
        setModalFeedback(null);
      }, 900);
    } catch (err) {
      setModalFeedback({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : "Failed to validate configuration. Existing configuration preserved.",
      });
    } finally {
      setModalSaving(false);
    }
  };

  const handleRemoveKeyFromModal = async () => {
    if (!editingProvider || modalSaving) return;
    clearModalTimer();
    setModalSaving(true);
    setModalFeedback(null);
    try {
      await onRemoveProviderKey(editingProvider.providerId);
      setProviderFeedback({
        ok: true,
        text: `Removed saved API key for ${editingProvider.name}.`,
      });
      closeConfigureModal();
    } catch (err) {
      setModalFeedback({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : "Failed to remove saved API key.",
      });
    } finally {
      setModalSaving(false);
    }
  };

  const handleTest = async (providerId: ProviderId) => {
    setProviderBusyId(providerId);
    setProviderFeedback(null);
    try {
      const res = await onTestProvider(providerId);
      setProviderFeedback({
        ok: res.ok,
        text: res.ok
          ? `${res.message} (${res.latencyMs} ms)`
          : res.message,
      });
    } catch (err) {
      setProviderFeedback({
        ok: false,
        text:
          err instanceof Error
            ? err.message
            : "Unable to test provider connection.",
      });
    } finally {
      setProviderBusyId(null);
    }
  };

  const handleSwitchProvider = async (providerId: ProviderId) => {
    setProviderBusyId(providerId);
    setProviderFeedback(null);
    try {
      await onSelectProvider(providerId);
      const name =
        providers.find((p) => p.providerId === providerId)?.name || providerId;
      setProviderFeedback({
        ok: true,
        text: `Active Chat provider switched to ${name}.`,
      });
    } catch (err) {
      setProviderFeedback({
        ok: false,
        text:
          err instanceof Error ? err.message : "Unable to switch provider.",
      });
    } finally {
      setProviderBusyId(null);
    }
  };

  const storageUsage =
    section === "privacy" ? getStorageUsageReport(user.uid) : null;

  const mainRows: Array<{
    id: SettingsSection | "profile" | "about";
    label: string;
    subtitle: string;
    icon: typeof KeyRound;
  }> = [
    {
      id: "profile",
      label: "Account Profile",
      subtitle: user.isAnonymous
        ? "Guest Mode · Save account or log out"
        : `${settings.userName || user.displayName} · ${user.email}`,
      icon: UserCircle2,
    },
    {
      id: "ai_provider",
      label: "AI Chat APIs",
      subtitle: activeProviderView
        ? `Active: ${activeProviderView.name}`
        : "Gemini, Groq, OpenAI keys & endpoints",
      icon: KeyRound,
    },
    {
      id: "image_file_apis",
      label: "Image & File APIs",
      subtitle: "Cloudflare Workers AI, Gemini Nano Banana & Vision",
      icon: ImageIcon,
    },
    {
      id: "voice",
      label: "Voice APIs",
      subtitle: `Speech output & playback (${
        VOICE_PROFILES.find((v) => v.id === settings.voiceId)?.name || "Liam"
      })`,
      icon: Volume2,
    },
    {
      id: "memory",
      label: "Local Memory",
      subtitle: "Personal UID-isolated memory vault & TTL",
      icon: Database,
    },
    {
      id: "personalization",
      label: "Custom Instructions",
      subtitle: `${settings.userName || "User"} · ${
        settings.language === "bn"
          ? "Bangla"
          : settings.language === "en"
            ? "English"
            : "Bilingual"
      }`,
      icon: Sliders,
    },
    {
      id: "neural",
      label: "Neural Management",
      subtitle: "Routing traces, redaction & quota monitor",
      icon: Brain,
    },
    {
      id: "backup",
      label: "Backup & Restore",
      subtitle: "Google Drive & encrypted local snapshots",
      icon: CloudUpload,
    },
    {
      id: "updates",
      label: "App Updates",
      subtitle: "GitHub Releases APK check & SHA-256 verification",
      icon: RefreshCw,
    },
    {
      id: "appearance",
      label: "Appearance",
      subtitle:
        settings.appearanceTheme === "obsidian"
          ? "Deep Obsidian"
          : "Midnight Sapphire",
      icon: Palette,
    },
    {
      id: "history",
      label: "Chat History",
      subtitle: `${threadCount} saved conversations`,
      icon: History,
    },
    {
      id: "privacy",
      label: "Privacy & Storage",
      subtitle: "UID isolation, Keystore & sign-out policy",
      icon: Shield,
    },
    {
      id: "about",
      label: `About ${APP_NAME}`,
      subtitle: COMPANY_ATTRIBUTION,
      icon: Info,
    },
  ];

  return (
    <div className="flex h-full w-full flex-col overflow-hidden bg-[#030914]">
      {/* Mobile Settings Top Bar */}
      <header className="flex shrink-0 items-center justify-between border-b border-white/8 bg-[#030914] px-2 pt-[var(--jarvis-safe-top)] min-h-[calc(3.5rem+var(--jarvis-safe-top))]">
        <button
          type="button"
          onClick={handleBack}
          aria-label="Go back"
          className="flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl text-slate-200 hover:bg-white/5"
        >
          <ArrowLeft className="h-5 w-5" />
        </button>

        <h1 className="font-display text-base font-semibold text-white truncate px-2">
          {sectionTitle[section]}
        </h1>

        <div className="w-11 shrink-0" aria-hidden="true" />
      </header>

      {/* Scrollable Settings Content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 py-4 pb-[max(1.5rem,calc(0.75rem+var(--jarvis-safe-bottom)))]">
        {section === "main" && (
          <div className="space-y-4">
            {user.isAnonymous && (
              <div className="rounded-2xl border border-sky-400/30 bg-sky-500/10 p-4 flex items-center justify-between gap-3">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-white">
                    Guest Session Active
                  </p>
                  <p className="text-xs text-slate-300">
                    Sign up to link this session and keep your chats.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onStartUpgrade}
                  className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl bg-sky-500 px-3 text-xs font-semibold text-slate-950 hover:bg-sky-400"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>Sign Up</span>
                </button>
              </div>
            )}

            <div className="divide-y divide-white/8 rounded-2xl border border-white/10 bg-[#081326]">
              {mainRows.map((row) => {
                const Icon = row.icon;
                return (
                  <button
                    key={row.id}
                    type="button"
                    onClick={() => {
                      if (row.id === "about") {
                        onOpenAbout();
                      } else if (row.id === "profile") {
                        onOpenProfile();
                      } else {
                        onSelectSection(row.id);
                      }
                    }}
                    className="flex min-h-[60px] w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-white/[0.03] transition-colors"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-sky-500/12 text-sky-300">
                        <Icon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-white truncate">
                          {row.label}
                        </p>
                        <p className="text-xs text-slate-400 truncate">
                          {row.subtitle}
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-slate-500" />
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onLogout}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-rose-400/25 bg-rose-500/10 px-4 text-sm font-medium text-rose-200 hover:bg-rose-500/20 transition-colors"
            >
              <LogOut className="h-4 w-4" />
              <span>Log Out</span>
            </button>
          </div>
        )}

        {section === "ai_provider" && (
          <div className="space-y-4">
            <div className="flex items-start justify-between gap-3 px-1">
              <div>
                <h2 className="font-display text-base font-semibold text-white">
                  AI Chat APIs
                </h2>
                <p className="mt-0.5 text-xs text-slate-400">
                  Google Gemini works automatically via the server. Add your own API keys for Groq or OpenAI, which stay encrypted on your device.
                </p>
              </div>
              {providersLoading && providers.length > 0 && (
                <span
                  aria-label="Refreshing AI providers"
                  className="inline-flex shrink-0 items-center gap-1.5 rounded-xl border border-sky-400/20 bg-sky-500/10 px-2.5 py-1 text-[11px] font-medium text-sky-200"
                >
                  <Loader2 className="h-3 w-3 animate-spin" />
                  <span>Syncing</span>
                </span>
              )}
            </div>

            {activeProviderView && (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-sky-400/25 bg-sky-500/10 px-3.5 py-2.5 text-xs">
                <div className="min-w-0">
                  <span className="text-slate-300">Active for Chat: </span>
                  <span className="font-semibold text-white">
                    {activeProviderView.name}
                  </span>
                </div>
                <span
                  className={`shrink-0 font-medium ${
                    activeProviderView.hasApiKey
                      ? "text-emerald-300"
                      : "text-amber-300"
                  }`}
                >
                  {activeProviderView.keySource === "server_env"
                    ? "Server Ready"
                    : activeProviderView.hasApiKey
                      ? "Key Ready"
                      : "Missing Key"}
                </span>
              </div>
            )}

            {providersError && (
              <div
                role="alert"
                className="rounded-2xl border border-rose-400/35 bg-rose-500/10 p-4 space-y-3"
              >
                <div className="flex items-start gap-2.5">
                  <AlertTriangle className="h-4 w-4 shrink-0 text-rose-300 mt-0.5" />
                  <div className="min-w-0 space-y-1">
                    <p className="text-sm font-semibold text-rose-100">
                      Unable to Load AI Providers
                    </p>
                    <p className="text-xs text-rose-200/90 leading-relaxed break-words">
                      {providersError}
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  disabled={providersLoading}
                  onClick={() => void onRetryProviders()}
                  className="flex min-h-[42px] w-full items-center justify-center gap-2 rounded-xl border border-rose-300/30 bg-rose-500/20 px-4 py-2 text-xs font-semibold text-white hover:bg-rose-500/30 disabled:opacity-60 transition-colors"
                >
                  {providersLoading ? (
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                  ) : (
                    <RefreshCw className="h-3.5 w-3.5" />
                  )}
                  <span>{providersLoading ? "Retrying..." : "Retry"}</span>
                </button>
              </div>
            )}

            {keystoreDiagnostics &&
              (keystoreDiagnostics.corruptedSlotsDetected.length > 0 ||
                keystoreDiagnostics.corruptedKeys.length > 0 ||
                keystoreDiagnostics.keyInvalidatedKeys.length > 0) && (
                <div
                  role="alert"
                  className="rounded-2xl border border-amber-400/35 bg-amber-500/10 p-3.5 space-y-2 text-xs text-amber-100"
                >
                  <div className="flex items-start gap-2">
                    <AlertTriangle className="h-4 w-4 shrink-0 text-amber-300 mt-0.5" />
                    <div className="min-w-0 space-y-1">
                      <p className="font-semibold">
                        Keystore Decryption Notice (Ciphertext Preserved)
                      </p>
                      <p className="text-amber-200/90 leading-relaxed">
                        One or more encrypted keys could not be decrypted after an Android security/Keystore change. Existing encrypted entries were preserved for safety. Re-save the key or clear an invalid slot explicitly:
                      </p>
                    </div>
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {Array.from(
                      new Set([
                        ...keystoreDiagnostics.corruptedSlotsDetected,
                        ...keystoreDiagnostics.corruptedKeys,
                        ...keystoreDiagnostics.keyInvalidatedKeys,
                      ])
                    ).map((slotKey) => (
                      <button
                        key={slotKey}
                        type="button"
                        disabled={clearingSlotKey === slotKey}
                        onClick={() => {
                          setClearingSlotKey(slotKey);
                          void clearCorruptedKeySlot(user.uid, slotKey)
                            .then(() => {
                              refreshKeystoreDiagnostics();
                              return onRetryProviders();
                            })
                            .finally(() => setClearingSlotKey(null));
                        }}
                        className="rounded-lg border border-amber-300/30 bg-amber-500/20 px-2.5 py-1 text-[11px] font-medium text-amber-100 hover:bg-amber-500/30 disabled:opacity-50"
                      >
                        Clear {slotKey}
                      </button>
                    ))}
                  </div>
                </div>
              )}

            {providerFeedback && (
              <div
                className={`flex items-start gap-2 rounded-2xl border px-3.5 py-2.5 text-xs ${
                  providerFeedback.ok
                    ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
                    : "border-rose-400/30 bg-rose-500/10 text-rose-200"
                }`}
              >
                {providerFeedback.ok ? (
                  <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                ) : (
                  <XCircle className="h-4 w-4 shrink-0 mt-0.5" />
                )}
                <span className="break-words">{providerFeedback.text}</span>
              </div>
            )}

            {providersLoading && providers.length === 0 ? (
              <div className="space-y-3" aria-live="polite">
                <div className="flex items-center gap-2.5 rounded-2xl border border-sky-400/20 bg-[#081326] px-4 py-3 text-xs text-sky-200">
                  <Loader2 className="h-4 w-4 shrink-0 animate-spin text-sky-400" />
                  <span>Loading supported AI providers...</span>
                </div>
              </div>
            ) : !providersError &&
              !providersLoading &&
              providersLoaded &&
              providers.length === 0 ? (
              <div className="rounded-2xl border border-white/10 bg-[#081326] p-5 text-center space-y-3">
                <KeyRound className="mx-auto h-6 w-6 text-slate-400" />
                <p className="text-sm font-semibold text-white">
                  No AI Providers Available
                </p>
              </div>
            ) : (
              <div className="space-y-3">
                {providers.map((provider) => {
                  const isActive =
                    settings.activeProvider === provider.providerId;
                  const isBusy = providerBusyId === provider.providerId;

                  return (
                    <div
                      key={provider.providerId}
                      className={`rounded-2xl border p-4 space-y-3 transition-colors ${
                        isActive
                          ? "border-sky-400/50 bg-[#0B1B36]"
                          : "border-white/10 bg-[#081326]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <h3 className="font-display text-base font-semibold text-white">
                              {provider.name}
                            </h3>
                            {isActive && (
                              <span className="text-xs font-medium text-sky-300">
                                · Active
                              </span>
                            )}
                          </div>
                          <p className="mt-0.5 text-xs text-slate-400">
                            Status:{" "}
                            <span
                              className={
                                provider.connectionStatus === "connected"
                                  ? "text-emerald-300"
                                  : provider.connectionStatus === "configured"
                                    ? "text-sky-300"
                                    : provider.connectionStatus === "error"
                                      ? "text-rose-300"
                                      : "text-amber-300"
                              }
                            >
                              {provider.connectionStatus === "connected"
                                ? "Connected"
                                : provider.connectionStatus === "configured"
                                  ? "Configured"
                                  : provider.connectionStatus === "error"
                                    ? "Error"
                                    : "Missing API Key"}
                            </span>
                          </p>
                          {provider.lastStatusMessage && (
                            <p className="mt-1 text-[11px] text-slate-400 leading-relaxed break-words">
                              {provider.lastStatusMessage}
                            </p>
                          )}
                        </div>

                        <button
                          type="button"
                          disabled={isActive || isBusy}
                          onClick={() =>
                            handleSwitchProvider(provider.providerId)
                          }
                          className={`min-h-[38px] shrink-0 rounded-xl px-3 py-1.5 text-xs font-semibold transition-colors ${
                            isActive
                              ? "bg-sky-500/20 text-sky-200 border border-sky-400/30"
                              : "bg-sky-500 text-slate-950 hover:bg-sky-400"
                          }`}
                        >
                          {isActive ? "Active" : "Set Active"}
                        </button>
                      </div>

                      <div className="flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-[#040B18] px-3 py-2 text-xs">
                        <span className="text-slate-400 shrink-0">
                          {provider.keySource === "server_env"
                            ? "Access"
                            : "API Key"}
                        </span>
                        <span className="font-mono text-slate-200 truncate">
                          {provider.keySource === "server_env"
                            ? "Server-Managed"
                            : provider.hasApiKey
                              ? `${provider.maskedKey}${
                                  provider.storageMode === "android_keystore"
                                    ? " (Keystore)"
                                    : " (Session)"
                                }`
                              : "Not set"}
                        </span>
                      </div>

                      {provider.customEndpoint && (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-white/8 bg-[#040B18] px-3 py-2 text-[11px]">
                          <span className="text-slate-400 shrink-0">
                            Endpoint
                          </span>
                          <span className="font-mono text-slate-300 truncate">
                            {provider.customEndpoint}
                          </span>
                        </div>
                      )}

                      <div className="flex items-center gap-2 pt-1">
                        {provider.keySource !== "server_env" && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => openConfigureModal(provider)}
                            className="min-h-[40px] flex-1 rounded-xl border border-white/12 bg-white/5 px-3 py-2 text-xs font-medium text-slate-100 hover:bg-white/10 transition-colors"
                          >
                            Configure
                          </button>
                        )}

                        <button
                          type="button"
                          disabled={isBusy}
                          onClick={() => handleTest(provider.providerId)}
                          className="flex min-h-[40px] flex-1 items-center justify-center gap-1.5 rounded-xl border border-sky-400/25 bg-sky-500/10 px-3 py-2 text-xs font-medium text-sky-200 hover:bg-sky-500/20 transition-colors"
                        >
                          {isBusy ? (
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                          ) : null}
                          <span>Test Connection</span>
                        </button>
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        )}

        {section === "image_file_apis" && (
          <ImageFileSettingsPanel
            uid={user.uid}
            onSettingsChanged={onImageFileSettingsChanged}
          />
        )}

        {section === "voice" && (
          <VoiceApiSettingsPanel
            uid={user.uid}
            settings={settings}
            isSpeaking={isSpeaking}
            voiceError={voiceError}
            onUpdateSettings={onUpdateSettings}
            onPreviewVoice={onPreviewVoice}
            onStopSpeaking={onStopSpeaking}
            onVoiceSettingsChanged={onVoiceSettingsChanged}
          />
        )}

        {section === "memory" && <MemorySettingsPanel uid={user.uid} />}

        {section === "personalization" && (
          <CustomInstructionsPanel
            uid={user.uid}
            settings={settings}
            onUpdateSettings={onUpdateSettings}
          />
        )}

        {section === "neural" && <NeuralManagementPanel uid={user.uid} />}

        {section === "backup" && (
          <BackupRestorePanel
            uid={user.uid}
            isAnonymous={user.isAnonymous}
            onRestoreComplete={onRestoreComplete}
          />
        )}

        {section === "updates" && <AppUpdatePanel uid={user.uid} />}

        {section === "appearance" && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3">
              <p className="text-sm font-medium text-white">Surface Theme</p>
              <div className="grid grid-cols-2 gap-2.5">
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ appearanceTheme: "midnight" })
                  }
                  className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                    settings.appearanceTheme === "midnight"
                      ? "border-sky-400 bg-sky-500/20 text-white"
                      : "border-white/10 bg-[#040B18] text-slate-300"
                  }`}
                >
                  Midnight Sapphire
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onUpdateSettings({ appearanceTheme: "obsidian" })
                  }
                  className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-medium transition-colors ${
                    settings.appearanceTheme === "obsidian"
                      ? "border-sky-400 bg-sky-500/20 text-white"
                      : "border-white/10 bg-[#040B18] text-slate-300"
                  }`}
                >
                  Deep Obsidian
                </button>
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#081326] p-4">
              <div>
                <p className="text-sm font-medium text-white">
                  Classic Ring Emblem
                </p>
                <p className="text-xs text-slate-400">
                  Use the concentric blue ring artwork as orb visual
                </p>
              </div>
              <SwitchButton
                checked={settings.useRingEmblem}
                label="Toggle ring emblem"
                onClick={() =>
                  onUpdateSettings({ useRingEmblem: !settings.useRingEmblem })
                }
              />
            </div>
          </div>
        )}

        {section === "history" && (
          <div className="space-y-4">
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-white/10 bg-[#081326] p-4">
              <div>
                <p className="text-sm font-medium text-white">
                  Save Chat History
                </p>
                <p className="text-xs text-slate-400">
                  Sync conversations privately to your verified account
                </p>
              </div>
              <SwitchButton
                checked={settings.saveChatHistory}
                label="Toggle save chat history"
                onClick={() =>
                  onUpdateSettings({
                    saveChatHistory: !settings.saveChatHistory,
                  })
                }
              />
            </div>

            <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-300">
                  Context Window Length
                </span>
                <span className="font-mono text-sky-300">
                  {settings.maxMemoryFragments} messages
                </span>
              </div>
              <input
                type="range"
                min={2}
                max={24}
                value={settings.maxMemoryFragments}
                onChange={(e) =>
                  onUpdateSettings({
                    maxMemoryFragments: Number(e.target.value),
                  })
                }
                className="w-full accent-sky-400"
              />
            </div>

            <button
              type="button"
              onClick={() => setConfirmClearOpen(true)}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-rose-400/30 bg-rose-500/10 px-4 py-3 text-sm font-medium text-rose-200 hover:bg-rose-500/20 transition-colors"
            >
              <Trash2 className="h-4 w-4" />
              <span>Clear All Chat History</span>
            </button>
          </div>
        )}

        {section === "privacy" && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3 text-xs text-slate-300 leading-relaxed">
              <p className="text-sm font-medium text-white">
                Account Isolation &amp; Credential Protection
              </p>
              <p>
                Your profile, memories, custom instructions, quota metrics, and backups are strictly namespaced to your Firebase Authentication UID and cannot be read by another signed-in account on the same device.
              </p>
              <p>
                API keys are stored exclusively on-device using Android Keystore (or browser tab session memory in web preview). They are never written to Firestore or included in any backup file.
              </p>
            </div>

            <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-3 text-xs">
              <p className="text-sm font-medium text-white">
                Sign-Out Data Retention Policy
              </p>
              <p className="text-slate-400">
                Choose how local UID-scoped data (memories, custom instructions, and stored keys) is handled when signing out.
              </p>
              <select
                value={retentionPolicy}
                onChange={(e) => {
                  const val = e.target.value as SignOutRetentionPolicy;
                  setRetentionPolicy(val);
                  saveNeuralSettings(user.uid, { signOutRetentionPolicy: val });
                }}
                className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white focus:border-sky-400 focus:outline-none"
              >
                <option value="preserve_uid_vault">
                  Preserve isolated vault for returning sign-in
                </option>
                <option value="wipe_local_on_signout">
                  Wipe all local UID data &amp; keys on sign out
                </option>
              </select>
            </div>

            {keystoreDiagnostics && (
              <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium text-white">
                    Keystore &amp; Native Persistence Health
                  </p>
                  <span
                    className={`font-mono text-[11px] ${
                      keystoreDiagnostics.keystoreReady
                        ? "text-emerald-300"
                        : "text-amber-300"
                    }`}
                  >
                    {keystoreDiagnostics.storageMode === "android_keystore"
                      ? keystoreDiagnostics.keystoreReady
                        ? "Android Keystore Active"
                        : "Keystore Warning"
                      : "Session Memory (Web)"}
                  </span>
                </div>
                <div className="space-y-1 text-slate-400">
                  <div className="flex justify-between">
                    <span>Encrypted Key Entries</span>
                    <span className="font-mono">
                      {keystoreDiagnostics.healthyCount} /{" "}
                      {keystoreDiagnostics.totalEntries}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>App Persistent Vault ({keystoreDiagnostics.storageLocation})</span>
                    <span className="font-mono">
                      {formatBytesCompact(keystoreDiagnostics.persistentStateBytes)}
                    </span>
                  </div>
                  {(keystoreDiagnostics.corruptedKeys.length > 0 ||
                    keystoreDiagnostics.keyInvalidatedKeys.length > 0 ||
                    keystoreDiagnostics.corruptedSlotsDetected.length > 0) && (
                    <p className="pt-1 text-amber-300">
                      Unreadable Keystore entries preserved without silent deletion:{" "}
                      {Array.from(
                        new Set([
                          ...keystoreDiagnostics.corruptedSlotsDetected,
                          ...keystoreDiagnostics.corruptedKeys,
                          ...keystoreDiagnostics.keyInvalidatedKeys,
                        ])
                      ).join(", ")}
                    </p>
                  )}
                </div>
              </div>
            )}

            {storageUsage && (
              <div className="rounded-2xl border border-white/10 bg-[#081326] p-4 space-y-2 text-xs">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-medium text-white">
                    Local Device Storage Usage
                  </p>
                  <span className="font-mono text-sky-300">
                    {formatBytesCompact(storageUsage.totalBytes)}
                  </span>
                </div>
                <div className="space-y-1 text-slate-400">
                  <div className="flex justify-between">
                    <span>Memories ({storageUsage.memoriesCount})</span>
                    <span className="font-mono">
                      {formatBytesCompact(storageUsage.memoriesBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Custom Instructions</span>
                    <span className="font-mono">
                      {formatBytesCompact(storageUsage.instructionsBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Preferences &amp; Quota Stats</span>
                    <span className="font-mono">
                      {formatBytesCompact(storageUsage.preferencesAndQuotaBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Discovered Model Cache</span>
                    <span className="font-mono">
                      {formatBytesCompact(storageUsage.modelCacheBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>
                      Temporary Generated Media ({storageUsage.tempMediaCount})
                    </span>
                    <span className="font-mono">
                      {formatBytesCompact(storageUsage.tempMediaBytes)}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Configure Chat Provider Modal */}
      {editingProvider && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/75 backdrop-blur-sm p-4 pb-[max(1rem,var(--jarvis-safe-bottom))]"
        >
          <form
            onSubmit={handleSaveProviderConfig}
            className="w-full max-w-[400px] max-h-[85dvh] overflow-y-auto rounded-3xl border border-white/15 bg-[#0A152B] p-5 space-y-4"
          >
            <div className="flex items-center justify-between">
              <div>
                <h2 className="font-display text-lg font-semibold text-white">
                  Configure {editingProvider.name}
                </h2>
                <p className="text-xs text-slate-400">
                  {editingProvider.hasApiKey
                    ? `Current key: ${editingProvider.maskedKey}`
                    : "No API key configured"}
                </p>
              </div>
              <button
                type="button"
                onClick={closeConfigureModal}
                aria-label="Close modal"
                className="flex min-h-[40px] min-w-[40px] items-center justify-center rounded-xl text-slate-400 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {modalFeedback && (
              <div
                className={`rounded-xl border px-3 py-2 text-xs break-words ${
                  modalFeedback.ok
                    ? "border-emerald-400/30 bg-emerald-500/10 text-emerald-200"
                    : "border-rose-400/30 bg-rose-500/10 text-rose-200"
                }`}
              >
                {modalFeedback.text}
              </div>
            )}

            <div>
              <label
                htmlFor="modal-api-key"
                className="block text-xs font-medium text-slate-300 mb-1.5"
              >
                {editingProvider.hasApiKey
                  ? "Replace API Key (validated before saving)"
                  : "Add API Key"}
              </label>
              <input
                id="modal-api-key"
                type="password"
                autoComplete="off"
                value={draftApiKey}
                onChange={(e) => setDraftApiKey(e.target.value)}
                placeholder={
                  editingProvider.providerId === "groq"
                    ? "gsk_..."
                    : editingProvider.providerId === "openai"
                      ? "sk-..."
                      : "AIza..."
                }
                className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 font-mono text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
              />
              <p className="mt-1.5 text-[11px] text-slate-400">
                {editingProvider.storageMode === "android_keystore"
                  ? "Encrypted locally using Android Keystore. Never sent to any intermediate server."
                  : "Held in browser session memory only during web preview. Never sent to any intermediate server."}
              </p>
            </div>

            {editingProvider.supportsCustomEndpoint ? (
              <div>
                <label
                  htmlFor="modal-endpoint"
                  className="block text-xs font-medium text-slate-300 mb-1.5"
                >
                  Optional Custom HTTPS Endpoint
                </label>
                <input
                  id="modal-endpoint"
                  type="url"
                  value={draftEndpoint}
                  onChange={(e) => setDraftEndpoint(e.target.value)}
                  placeholder="Leave blank for official endpoint"
                  className="min-h-[44px] w-full rounded-xl border border-white/15 bg-[#040B18] px-3 text-xs text-white placeholder:text-slate-500 focus:border-sky-400 focus:outline-none"
                />
              </div>
            ) : (
              <p className="text-[11px] text-slate-400">
                Google Gemini uses the official Google AI API endpoint directly from your device.
              </p>
            )}

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="submit"
                disabled={modalSaving}
                className="flex min-h-[44px] w-full items-center justify-center gap-2 rounded-xl bg-sky-500 text-sm font-semibold text-slate-950 hover:bg-sky-400 disabled:opacity-60"
              >
                {modalSaving && <Loader2 className="h-4 w-4 animate-spin" />}
                <span>
                  {modalSaving ? "Validating..." : "Save Configuration"}
                </span>
              </button>

              {editingProvider.hasApiKey && (
                <button
                  type="button"
                  disabled={modalSaving}
                  onClick={() => void handleRemoveKeyFromModal()}
                  className="min-h-[44px] w-full rounded-xl border border-rose-400/30 bg-rose-500/10 text-xs font-medium text-rose-200 hover:bg-rose-500/20 disabled:opacity-60"
                >
                  Remove Saved API Key
                </button>
              )}
            </div>
          </form>
        </div>
      )}

      {/* Clear Chat History Confirmation Dialog */}
      {confirmClearOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/70 backdrop-blur-sm p-4 pb-[max(1rem,var(--jarvis-safe-bottom))]"
        >
          <div className="w-full max-w-[400px] max-h-[85dvh] overflow-y-auto rounded-3xl border border-white/15 bg-[#0A152B] p-5 space-y-4">
            <h2 className="font-display text-lg font-semibold text-white">
              Clear All Chat History?
            </h2>
            <p className="text-sm text-slate-300">
              This permanently removes all saved conversations from your account. This cannot be undone.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                disabled={clearingHistory}
                onClick={() => setConfirmClearOpen(false)}
                className="min-h-[44px] flex-1 rounded-xl border border-white/15 bg-white/5 text-sm font-medium text-slate-200"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={clearingHistory}
                onClick={async () => {
                  setClearingHistory(true);
                  try {
                    await onClearAllHistory();
                    setConfirmClearOpen(false);
                  } finally {
                    setClearingHistory(false);
                  }
                }}
                className="min-h-[44px] flex-1 rounded-xl bg-rose-500 text-sm font-semibold text-white disabled:opacity-60"
              >
                {clearingHistory ? "Clearing..." : "Clear"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

function SwitchButton({
  checked,
  label,
  onClick,
}: {
  checked: boolean;
  label: string;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={checked}
      aria-label={label}
      onClick={onClick}
      className={`relative inline-flex h-8 w-14 shrink-0 cursor-pointer items-center rounded-full border transition-colors ${
        checked
          ? "border-sky-400/40 bg-sky-500"
          : "border-white/15 bg-[#040B18]"
      }`}
    >
      <span
        className={`inline-block h-6 w-6 transform rounded-full bg-white transition-transform ${
          checked ? "translate-x-7" : "translate-x-1"
        }`}
      />
    </button>
  );
}
