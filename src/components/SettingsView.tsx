import {
  AlertTriangle,
  ArrowLeft,
  Brain,
  ChevronRight,
  CloudUpload,
  Database,
  History,
  Image as ImageIcon,
  Info,
  KeyRound,
  LogOut,
  Palette,
  RefreshCw,
  Shield,
  Sliders,
  Trash2,
  UserCircle2,
  UserPlus,
  Volume2,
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
  type UiColorMode,
} from "../services/localAccountStore";
import {
  clearCorruptedKeySlot,
  getKeystoreDiagnostics,
} from "../services/secureKeyStorage";
import {
  formatBytesCompact,
  getStorageUsageReport,
} from "../services/storageBudgetService";
import {
  getDurableStorageStats,
  type DurableStorageStats,
} from "../services/storage/sqliteStore";
import {
  getLastCloudSyncMs,
  isCloudSyncEnabled,
  runIncrementalCloudSync,
  setCloudSyncEnabled,
} from "../services/sync/cloudSyncService";
import type {
  AccentColorPreset,
  AiExecutionMode,
  AssistantSettings,
  AuthenticatedUser,
  CapabilityDefaultsMap,
  ImageFileSettings,
  KeystoreDiagnosticsReport,
  ProviderId,
  PublicProviderView,
  SettingsSection,
  SignOutRetentionPolicy,
  VoiceApiSettings,
  VoiceProfile,
} from "../types/jarvis";
import { ApiManagementHub } from "./settings/ApiManagementHub";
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
  colorMode?: UiColorMode;
  accentColor?: AccentColorPreset;
  onChangeColorMode?: (mode: UiColorMode) => void;
  onChangeAccentColor?: (accent: AccentColorPreset) => void;
  providers: PublicProviderView[];
  providersLoading: boolean;
  providersError: string | null;
  providersLoaded: boolean;
  capabilityDefaults?: CapabilityDefaultsMap;
  executionMode?: AiExecutionMode;
  onChangeExecutionMode?: (mode: AiExecutionMode) => void;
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
  onSelectProvider?: (providerId: ProviderId) => Promise<void>;
  onConfigureProvider?: (params: {
    providerId: ProviderId;
    apiKey?: string;
    customEndpoint?: string;
    setActive?: boolean;
  }) => Promise<{ ok: boolean; message: string }>;
  onTestProvider?: (
    providerId: ProviderId
  ) => Promise<{ ok: boolean; latencyMs: number; message: string }>;
  onRemoveProviderKey?: (providerId: ProviderId) => Promise<void>;
  onPreviewVoice: (
    profile: VoiceProfile,
    voiceApiSettings?: VoiceApiSettings
  ) => void;
  onStopSpeaking: () => void;
  onVoiceSettingsChanged: (next: VoiceApiSettings) => void;
  onImageFileSettingsChanged?: (next: ImageFileSettings) => void;
  onUniversalStateChanged?: () => void;
  onRestoreComplete?: () => void;
  onClearAllHistory: () => Promise<void>;
  onLogout: () => Promise<void>;
}

export function SettingsView({
  user,
  settings,
  colorMode = "light",
  accentColor = "indigo",
  onChangeColorMode,
  onChangeAccentColor,
  providers,
  capabilityDefaults,
  executionMode,
  onChangeExecutionMode,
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
  onPreviewVoice,
  onStopSpeaking,
  onVoiceSettingsChanged,
  onImageFileSettingsChanged,
  onUniversalStateChanged,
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
  const [durableStats, setDurableStats] = useState<DurableStorageStats | null>(null);
  const [cloudSyncOn, setCloudSyncOn] = useState<boolean>(() =>
    isCloudSyncEnabled(user.uid)
  );
  const [syncingNow, setSyncingNow] = useState(false);
  const [syncStatusMsg, setSyncStatusMsg] = useState<string | null>(null);
  const universalModalCloseRef = useRef<(() => boolean) | null>(null);

  const refreshKeystoreDiagnostics = useCallback(() => {
    void getKeystoreDiagnostics(user.uid).then(setKeystoreDiagnostics).catch(() => {
      // Non-fatal
    });
  }, [user.uid]);

  useEffect(() => {
    setRetentionPolicy(getNeuralSettings(user.uid).signOutRetentionPolicy);
    setCloudSyncOn(isCloudSyncEnabled(user.uid));
    if (section === "ai_provider" || section === "privacy") {
      refreshKeystoreDiagnostics();
    }
    if (section === "privacy" || section === "history") {
      void getDurableStorageStats(user.uid)
        .then(setDurableStats)
        .catch(() => {});
    }
  }, [section, user.uid, refreshKeystoreDiagnostics]);

  useEffect(() => {
    if (!closeModalRef) return;
    closeModalRef.current = () => {
      if (universalModalCloseRef.current?.()) {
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
  }, [closeModalRef, confirmClearOpen]);

  const activeProviderView = providers.find(
    (p) => p.providerId === settings.activeProvider
  );

  const sectionTitle: Record<SettingsSection, string> = {
    main: "Settings",
    ai_provider: "AI Providers & Models",
    image_file_apis: "Image & File Settings",
    voice: "Voice Settings",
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
    onBack();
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
      label: "AI Providers & Models",
      subtitle:
        executionMode === "managed"
          ? "JARVIS AI (Managed) · Automatic routing"
          : capabilityDefaults
            ? `Personal AI (BYOK) · Chat: ${capabilityDefaults.chat.providerInstanceId}`
            : activeProviderView
              ? `Personal AI (BYOK) · ${activeProviderView.name}`
              : "JARVIS AI & Personal BYOK providers, gateways and limits",
      icon: KeyRound,
    },
    {
      id: "image_file_apis",
      label: "Image & File Settings",
      subtitle: "Default image engine, quality, Cloudflare & multimodal routing",
      icon: ImageIcon,
    },
    {
      id: "voice",
      label: "Voice Settings",
      subtitle: `Speech input, output & playback (${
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
      subtitle: "Releases check, build info & update delivery",
      icon: RefreshCw,
    },
    {
      id: "privacy",
      label: "Privacy & Storage",
      subtitle: "UID isolation, secure key storage & sign-out policy",
      icon: Shield,
    },
    {
      id: "appearance",
      label: "Appearance",
      subtitle: `${
        colorMode === "system"
          ? "System"
          : colorMode === "dark"
            ? "Dark"
            : "Light"
      } mode · ${accentColor.charAt(0).toUpperCase() + accentColor.slice(1)} accent`,
      icon: Palette,
    },
    {
      id: "history",
      label: "Chat History",
      subtitle: `${threadCount} saved conversations`,
      icon: History,
    },
    {
      id: "about",
      label: `About ${APP_NAME}`,
      subtitle: COMPANY_ATTRIBUTION,
      icon: Info,
    },
  ];

  const isLightShellSection =
    section === "main" ||
    section === "appearance" ||
    section === "ai_provider" ||
    section === "history" ||
    section === "privacy";

  return (
    <div
      className={`flex h-full w-full flex-col overflow-hidden ${
        isLightShellSection
          ? "bg-[#F6F8FC] text-[#111827] dark:bg-[#0B1120] dark:text-[#F1F5F9]"
          : "bg-[#0F172A] text-slate-100"
      }`}
    >
      {/* Mobile Settings Top Bar */}
      <header
        className={`flex shrink-0 items-center justify-between border-b px-2 pt-[var(--jarvis-safe-top)] min-h-[calc(3.5rem+var(--jarvis-safe-top))] ${
          isLightShellSection
            ? "border-zinc-200 bg-white dark:border-white/8 dark:bg-[#111215]"
            : "border-white/8 bg-[#030914]"
        }`}
      >
        <button
          type="button"
          onClick={handleBack}
          aria-label="Go back"
          className={`flex min-h-[44px] min-w-[44px] shrink-0 items-center justify-center rounded-xl transition-colors ${
            isLightShellSection
              ? "text-zinc-700 hover:bg-zinc-100 dark:text-zinc-200 dark:hover:bg-white/5"
              : "text-slate-200 hover:bg-white/5"
          }`}
        >
          <ArrowLeft className="h-5 w-5" />
        </button>

        <h1
          className={`font-display text-base font-semibold truncate px-2 ${
            isLightShellSection
              ? "text-zinc-950 dark:text-white"
              : "text-white"
          }`}
        >
          {sectionTitle[section]}
        </h1>

        <div className="w-11 shrink-0" aria-hidden="true" />
      </header>

      {/* Scrollable Settings Content */}
      <div className="flex-1 min-h-0 overflow-y-auto px-4 sm:px-6 py-4 pb-[max(1.5rem,calc(0.75rem+var(--jarvis-safe-bottom)))]">
        <div className="mx-auto w-full max-w-3xl">
        {section === "main" && (
          <div className="space-y-4">
            {user.isAnonymous && (
              <div className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/10 dark:bg-[#191b20]">
                <div className="min-w-0">
                  <p className="text-sm font-semibold text-zinc-950 dark:text-white">
                    Guest Session Active
                  </p>
                  <p className="text-xs text-zinc-500 dark:text-zinc-400">
                    Sign up to link this session and keep your chats.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={onStartUpgrade}
                  className="inline-flex min-h-[40px] shrink-0 items-center gap-1.5 rounded-xl bg-zinc-900 px-3 text-xs font-semibold text-white hover:bg-zinc-800 dark:bg-zinc-100 dark:text-zinc-950 dark:hover:bg-white"
                >
                  <UserPlus className="h-3.5 w-3.5" />
                  <span>Sign Up</span>
                </button>
              </div>
            )}

            <div className="divide-y divide-zinc-200 rounded-2xl border border-zinc-200 bg-white dark:divide-white/8 dark:border-white/10 dark:bg-[#17191e]">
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
                    className="flex min-h-[60px] w-full items-center justify-between gap-3 px-4 py-3 text-left hover:bg-zinc-50 dark:hover:bg-white/[0.03] transition-colors"
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-zinc-100 text-zinc-700 dark:bg-white/8 dark:text-zinc-200">
                        <Icon className="h-4 w-4" />
                      </div>
                      <div className="min-w-0">
                        <p className="text-sm font-medium text-zinc-950 dark:text-white truncate">
                          {row.label}
                        </p>
                        <p className="text-xs text-zinc-500 dark:text-zinc-400 truncate">
                          {row.subtitle}
                        </p>
                      </div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-zinc-400 dark:text-zinc-500" />
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={onLogout}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-rose-200 bg-rose-50 px-4 text-sm font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-400/25 dark:bg-rose-500/10 dark:text-rose-200 dark:hover:bg-rose-500/20 transition-colors"
            >
              <LogOut className="h-4 w-4" />
              <span>Log Out</span>
            </button>
          </div>
        )}

        {section === "ai_provider" && (
          <div className="space-y-4">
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

            <ApiManagementHub
              uid={user.uid}
              executionMode={executionMode}
              closeModalRef={universalModalCloseRef}
              onModeChanged={onChangeExecutionMode}
              onStateChanged={() => {
                void onRetryProviders();
                onUniversalStateChanged?.();
              }}
            />
          </div>
        )}

        {section === "image_file_apis" && (
          <ImageFileSettingsPanel
            uid={user.uid}
            onSettingsChanged={onImageFileSettingsChanged}
            onOpenAiProviders={() => onSelectSection("ai_provider")}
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
            onOpenAiProviders={() => onSelectSection("ai_provider")}
            onUniversalStateChanged={onUniversalStateChanged}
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
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3 dark:border-white/10 dark:bg-[#1E293B]">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                Theme Mode
              </p>
              <div className="grid grid-cols-3 gap-2">
                {(
                  [
                    { mode: "light", label: "Light" },
                    { mode: "dark", label: "Dark" },
                    { mode: "system", label: "System" },
                  ] as const
                ).map(({ mode, label }) => (
                  <button
                    key={mode}
                    type="button"
                    onClick={() => {
                      onChangeColorMode?.(mode);
                      onUpdateSettings({ appearanceTheme: mode });
                    }}
                    className={`min-h-[44px] rounded-xl border px-3 py-2 text-xs font-semibold transition-colors ${
                      colorMode === mode
                        ? "border-[var(--jarvis-accent)] bg-[var(--jarvis-accent)] text-white"
                        : "border-[#E5E7EB] bg-[#F8FAFC] text-slate-700 hover:bg-slate-100 dark:border-white/10 dark:bg-[#0F172A] dark:text-slate-300"
                    }`}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </div>

            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3 dark:border-white/10 dark:bg-[#1E293B]">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                Accent Color
              </p>
              <div className="grid grid-cols-5 gap-2">
                {(
                  [
                    { id: "indigo", label: "Indigo", hex: "#4F46E5" },
                    { id: "blue", label: "Blue", hex: "#2563EB" },
                    { id: "teal", label: "Teal", hex: "#0D9488" },
                    { id: "emerald", label: "Green", hex: "#059669" },
                    { id: "violet", label: "Violet", hex: "#7C3AED" },
                  ] as const
                ).map((preset) => (
                  <button
                    key={preset.id}
                    type="button"
                    onClick={() => {
                      onChangeAccentColor?.(preset.id);
                      onUpdateSettings({ accentColor: preset.id });
                    }}
                    className={`flex flex-col items-center gap-1.5 rounded-xl border p-2 text-[11px] font-medium transition-colors ${
                      accentColor === preset.id
                        ? "border-[var(--jarvis-accent)] bg-indigo-50/70 text-slate-900 dark:bg-indigo-500/15 dark:text-white"
                        : "border-[#E5E7EB] bg-[#F8FAFC] text-slate-600 dark:border-white/10 dark:bg-[#0F172A] dark:text-slate-400"
                    }`}
                  >
                    <span
                      className="h-5 w-5 rounded-full shadow-xs"
                      style={{ backgroundColor: preset.hex }}
                    />
                    <span>{preset.label}</span>
                  </button>
                ))}
              </div>
            </div>

            <div className="flex items-center justify-between gap-3 rounded-2xl border border-zinc-200 bg-zinc-50 p-4 dark:border-white/10 dark:bg-[#17191e]">
              <div>
                <p className="text-sm font-medium text-zinc-950 dark:text-white">
                  Classic Voice Ring Emblem
                </p>
                <p className="text-xs text-zinc-500 dark:text-zinc-400">
                  Use the concentric ring artwork inside Voice Mode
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
            <div className="flex items-center justify-between gap-3 rounded-2xl border border-[#E5E7EB] bg-white p-4 dark:border-white/10 dark:bg-[#1E293B]">
              <div>
                <p className="text-sm font-medium text-slate-900 dark:text-white">
                  Save Chat History
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Store conversations locally (and sync if Cloud Sync is enabled)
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

            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3 dark:border-white/10 dark:bg-[#1E293B]">
              <div className="flex items-center justify-between text-xs">
                <span className="font-medium text-slate-700 dark:text-slate-300">
                  Context Window Length
                </span>
                <span className="font-mono font-semibold text-[var(--jarvis-accent)]">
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
                className="w-full accent-[var(--jarvis-accent)]"
              />
            </div>

            <button
              type="button"
              onClick={() => setConfirmClearOpen(true)}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-rose-300 bg-rose-50 px-4 py-3 text-sm font-medium text-rose-700 hover:bg-rose-100 dark:border-rose-400/30 dark:bg-rose-500/10 dark:text-rose-200 dark:hover:bg-rose-500/20 transition-colors"
            >
              <Trash2 className="h-4 w-4" />
              <span>Clear All Chat History</span>
            </button>
          </div>
        )}

        {section === "privacy" && (
          <div className="space-y-4">
            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3 text-xs text-slate-600 leading-relaxed dark:border-white/10 dark:bg-[#1E293B] dark:text-slate-300">
              <div className="flex items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    Optional Cloud Sync (Firestore)
                  </p>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Off by default. Chats always save locally in{" "}
                    {durableStats?.backend === "capacitor_sqlite"
                      ? "SQLite"
                      : "local browser storage"}
                    .
                  </p>
                </div>
                <SwitchButton
                  checked={cloudSyncOn}
                  label="Toggle optional cloud sync"
                  onClick={() => {
                    const next = !cloudSyncOn;
                    setCloudSyncEnabled(user.uid, next);
                    setCloudSyncOn(next);
                    setSyncStatusMsg(
                      next ? "Cloud sync enabled." : "Local-only storage active."
                    );
                  }}
                />
              </div>
              {cloudSyncOn && (
                <div className="flex items-center justify-between gap-2 border-t border-[#E5E7EB] pt-2.5 dark:border-white/10">
                  <span className="text-[11px] text-slate-500 dark:text-slate-400">
                    {getLastCloudSyncMs(user.uid)
                      ? `Last synced ${new Date(getLastCloudSyncMs(user.uid)!).toLocaleTimeString([], {
                          hour: "2-digit",
                          minute: "2-digit",
                        })}`
                      : "Not synced yet"}
                  </span>
                  <button
                    type="button"
                    disabled={syncingNow}
                    onClick={() => {
                      setSyncingNow(true);
                      void runIncrementalCloudSync(user.uid)
                        .then((r) => {
                          setSyncStatusMsg(
                            r.error
                              ? `Sync error: ${r.error}`
                              : `Synced (${r.pushed} pushed, ${r.pulled} pulled).`
                          );
                        })
                        .finally(() => setSyncingNow(false));
                    }}
                    className="rounded-xl bg-[var(--jarvis-accent)] px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                  >
                    {syncingNow ? "Syncing…" : "Sync Now"}
                  </button>
                </div>
              )}
              {syncStatusMsg && (
                <p className="text-[11px] font-medium text-[var(--jarvis-accent)]">
                  {syncStatusMsg}
                </p>
              )}
            </div>

            {durableStats && (
              <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-1.5 text-xs dark:border-white/10 dark:bg-[#1E293B]">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    Local Database ({durableStats.backend === "capacitor_sqlite" ? "SQLite" : "IndexedDB"})
                  </p>
                  <span className="font-mono text-[11px] text-[var(--jarvis-accent)]">
                    {formatBytesCompact(durableStats.estimatedBytes)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-500 dark:text-slate-400">
                  <span>Saved Conversations</span>
                  <span className="font-mono tabular-nums">{durableStats.threadsCount}</span>
                </div>
                <div className="flex justify-between text-slate-500 dark:text-slate-400">
                  <span>Saved Messages</span>
                  <span className="font-mono tabular-nums">{durableStats.messagesCount}</span>
                </div>
                <div className="flex justify-between text-slate-500 dark:text-slate-400">
                  <span>Pending Sync Queue</span>
                  <span className="font-mono tabular-nums">{durableStats.pendingSyncCount}</span>
                </div>
              </div>
            )}

            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-2 text-xs text-slate-600 leading-relaxed dark:border-white/10 dark:bg-[#1E293B] dark:text-slate-300">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                Account Isolation &amp; Credential Protection
              </p>
              <p>
                API keys are stored exclusively on-device using hardware-backed secure storage (Apple Keychain on iOS, Android Keystore on Android, or session memory in web preview). They are never written to SQLite, Firestore, or backups.
              </p>
            </div>

            <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-3 text-xs dark:border-white/10 dark:bg-[#1E293B]">
              <p className="text-sm font-semibold text-slate-900 dark:text-white">
                Sign-Out Data Retention Policy
              </p>
              <p className="text-slate-500 dark:text-slate-400">
                Choose how local UID-scoped data (memories, custom instructions, and stored keys) is handled when signing out.
              </p>
              <select
                value={retentionPolicy}
                onChange={(e) => {
                  const val = e.target.value as SignOutRetentionPolicy;
                  setRetentionPolicy(val);
                  saveNeuralSettings(user.uid, { signOutRetentionPolicy: val });
                }}
                className="min-h-[44px] w-full rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] px-3 text-xs text-slate-900 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/15 dark:bg-[#0F172A] dark:text-white"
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
              <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-2 text-xs dark:border-white/10 dark:bg-[#1E293B]">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    Keystore &amp; Native Persistence Health
                  </p>
                  <span
                    className={`font-mono text-[11px] font-medium ${
                      keystoreDiagnostics.keystoreReady
                        ? "text-emerald-600 dark:text-emerald-300"
                        : "text-amber-600 dark:text-amber-300"
                    }`}
                  >
                    {keystoreDiagnostics.storageMode === "ios_keychain"
                      ? keystoreDiagnostics.keystoreReady
                        ? "Apple Keychain Active"
                        : "Keychain Warning"
                      : keystoreDiagnostics.storageMode === "android_keystore"
                        ? keystoreDiagnostics.keystoreReady
                          ? "Android Keystore Active"
                          : "Keystore Warning"
                        : "Session Memory (Web)"}
                  </span>
                </div>
                <div className="space-y-1 text-slate-500 dark:text-slate-400">
                  <div className="flex justify-between">
                    <span>Encrypted Key Entries</span>
                    <span className="font-mono text-slate-700 dark:text-slate-200">
                      {keystoreDiagnostics.healthyCount} /{" "}
                      {keystoreDiagnostics.totalEntries}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>App Persistent Vault ({keystoreDiagnostics.storageLocation})</span>
                    <span className="font-mono text-slate-700 dark:text-slate-200">
                      {formatBytesCompact(keystoreDiagnostics.persistentStateBytes)}
                    </span>
                  </div>
                  {(keystoreDiagnostics.corruptedKeys.length > 0 ||
                    keystoreDiagnostics.keyInvalidatedKeys.length > 0 ||
                    keystoreDiagnostics.corruptedSlotsDetected.length > 0) && (
                    <p className="pt-1 text-amber-700 dark:text-amber-300">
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
              <div className="rounded-2xl border border-[#E5E7EB] bg-white p-4 space-y-2 text-xs dark:border-white/10 dark:bg-[#1E293B]">
                <div className="flex items-center justify-between">
                  <p className="text-sm font-semibold text-slate-900 dark:text-white">
                    Local Device Storage Usage
                  </p>
                  <span className="font-mono font-medium text-[var(--jarvis-accent)]">
                    {formatBytesCompact(storageUsage.totalBytes)}
                  </span>
                </div>
                <div className="space-y-1 text-slate-500 dark:text-slate-400">
                  <div className="flex justify-between">
                    <span>Memories ({storageUsage.memoriesCount})</span>
                    <span className="font-mono text-slate-700 dark:text-slate-200">
                      {formatBytesCompact(storageUsage.memoriesBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Custom Instructions</span>
                    <span className="font-mono text-slate-700 dark:text-slate-200">
                      {formatBytesCompact(storageUsage.instructionsBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Preferences &amp; Quota Stats</span>
                    <span className="font-mono text-slate-700 dark:text-slate-200">
                      {formatBytesCompact(storageUsage.preferencesAndQuotaBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>Discovered Model Cache</span>
                    <span className="font-mono text-slate-700 dark:text-slate-200">
                      {formatBytesCompact(storageUsage.modelCacheBytes)}
                    </span>
                  </div>
                  <div className="flex justify-between">
                    <span>
                      Temporary Generated Media ({storageUsage.tempMediaCount})
                    </span>
                    <span className="font-mono text-slate-700 dark:text-slate-200">
                      {formatBytesCompact(storageUsage.tempMediaBytes)}
                    </span>
                  </div>
                </div>
              </div>
            )}
          </div>
        )}
        </div>
      </div>

      {/* Clear Chat History Confirmation Dialog */}
      {confirmClearOpen && (
        <div
          role="dialog"
          aria-modal="true"
          className="fixed inset-0 z-50 flex items-end justify-center bg-black/50 dark:bg-black/70 backdrop-blur-sm p-4 pb-[max(1rem,var(--jarvis-safe-bottom))]"
        >
          <div className="w-full max-w-[400px] max-h-[85vh] max-h-[85dvh] overflow-y-auto rounded-3xl border border-[#E5E7EB] bg-white p-5 space-y-4 shadow-xl dark:border-white/15 dark:bg-[#1E293B]">
            <h2 className="font-display text-lg font-semibold text-slate-900 dark:text-white">
              Clear All Chat History?
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300">
              This permanently removes all saved conversations from this device{cloudSyncOn ? " and synced cloud storage" : ""}. This cannot be undone.
            </p>
            <div className="flex gap-3">
              <button
                type="button"
                disabled={clearingHistory}
                onClick={() => setConfirmClearOpen(false)}
                className="min-h-[44px] flex-1 rounded-xl border border-[#E5E7EB] bg-[#F8FAFC] text-sm font-medium text-slate-700 hover:bg-slate-100 dark:border-white/15 dark:bg-white/5 dark:text-slate-200"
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
                className="min-h-[44px] flex-1 rounded-xl bg-rose-600 text-sm font-semibold text-white hover:bg-rose-700 disabled:opacity-60"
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
          ? "border-[var(--jarvis-accent)] bg-[var(--jarvis-accent)]"
          : "border-slate-300 bg-slate-200 dark:border-white/15 dark:bg-zinc-700"
      }`}
    >
      <span
        className={`inline-block h-6 w-6 transform rounded-full bg-white shadow-xs transition-transform ${
          checked ? "translate-x-7" : "translate-x-1"
        }`}
      />
    </button>
  );
}
