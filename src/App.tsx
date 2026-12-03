import { Capacitor } from "@capacitor/core";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { AboutScreen } from "./components/AboutScreen";
import { AccountProfileScreen } from "./components/AccountProfileScreen";
import { AuthFlowScreens } from "./components/AuthFlowScreens";
import { ChatWorkspace } from "./components/ChatWorkspace";
import { JarvisOrb } from "./components/JarvisOrb";
import { MobileDrawer } from "./components/MobileDrawer";
import { SettingsView } from "./components/SettingsView";
import { VoiceOnlyScreen } from "./components/VoiceOnlyScreen";
import {
  APP_NAME,
  APP_SUBTITLE,
  COMPANY_ATTRIBUTION,
  DEFAULT_IMAGE_FILE_SETTINGS,
  DEFAULT_SETTINGS,
  DEFAULT_VOICE_API_SETTINGS,
  VOICE_PROFILES,
} from "./constants/jarvisDefaults";
import { useMobileNavigation } from "./hooks/useMobileNavigation";
import {
  checkAuthorizedSessionState,
  logoutUser,
  subscribeToAuthState,
  updateUserDisplayName,
} from "./services/authRepository";
import {
  bindGoogleDriveSessionToUid,
  clearGoogleDriveToken,
} from "./services/backup/googleDriveAuth";
import {
  configureProvider,
  deleteProviderKey,
  fetchProvidersState,
  requestChatCompletion,
  resolveActiveProvider,
  sanitizeDiagnosticMessage,
  selectActiveProvider,
  testProvider,
} from "./services/chatRepository";
import {
  getCapabilityDefaults,
  getImageFileSettings,
  getSignOutRetentionPolicy,
  getVoiceApiSettings,
  hydrateAccountStoreFromNative,
  wipeUidAccountData,
} from "./services/localAccountStore";
import { clearNeuralTraces } from "./services/neural/neuralController";
import { PROVIDER_CATALOG } from "./services/providers/providerRegistry";
import {
  ensureUniversalProvidersInitialized,
  syncLegacyActiveProviderToUniversal,
} from "./services/providers/universalProviderService";
import {
  getLocalActiveProvider,
  setLocalActiveProvider,
  wipeUidKeystoreSecrets,
} from "./services/secureKeyStorage";
import {
  clearTempMediaItems,
  addTempMediaItem,
} from "./services/storageBudgetService";
import {
  deleteThreadMedia,
  hydrateThreadMessagesMedia,
  saveChatAttachmentsForMessage,
} from "./services/mediaStore";
import {
  addMessageToThread,
  clearAllUserThreads,
  createUserThread,
  deleteMessageDoc,
  deleteUserThread,
  ensureUserProfile,
  subscribeToThreadMessages,
  subscribeToUserThreads,
  updateThreadTitle,
  updateUserProfileSettings,
} from "./services/userDataRepository";
import {
  speakText,
  startUniversalVoiceDictation,
  stopSpeaking,
  unlockAudioPlayback,
} from "./services/voiceService";
import type {
  AssistantSettings,
  AuthenticatedUser,
  AuthScreen,
  CapabilityDefaultsMap,
  ChatAttachment,
  ChatMessage,
  ConversationThread,
  ImageAspectRatio,
  ImageFileSettings,
  ImageProviderId,
  ImageQualityTier,
  ProviderId,
  PublicProviderView,
  UniversalProviderInstance,
  VoiceApiSettings,
  VoiceProfile,
} from "./types/jarvis";

function createDraftId(): string {
  return `thr_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
}

function nowTimeLabel(): string {
  return new Date().toLocaleTimeString([], {
    hour: "2-digit",
    minute: "2-digit",
  });
}

export default function App() {
  const [authLoading, setAuthLoading] = useState(true);
  const [authUser, setAuthUser] = useState<AuthenticatedUser | null>(null);
  const [authScreen, setAuthScreen] = useState<AuthScreen>("welcome");

  const [settings, setSettings] = useState<AssistantSettings>(DEFAULT_SETTINGS);
  const [threads, setThreads] = useState<ConversationThread[]>([]);
  const [activeThreadId, setActiveThreadId] = useState<string>(() =>
    createDraftId()
  );
  const [persistedMessages, setPersistedMessages] = useState<ChatMessage[]>([]);
  const [ephemeralByThread, setEphemeralByThread] = useState<
    Record<string, ChatMessage[]>
  >({});
  const [providers, setProviders] = useState<PublicProviderView[]>([]);
  const [providersLoading, setProvidersLoading] = useState(false);
  const [providersError, setProvidersError] = useState<string | null>(null);
  const [providersLoaded, setProvidersLoaded] = useState(false);

  const [drawerOpen, setDrawerOpen] = useState(false);

  const [isGenerating, setIsGenerating] = useState(false);
  const [isGeneratingImage, setIsGeneratingImage] = useState(false);
  const [isListening, setIsListening] = useState(false);
  const [isSpeaking, setIsSpeaking] = useState(false);
  const [voiceCaption, setVoiceCaption] = useState("");
  const [voiceError, setVoiceError] = useState<string | null>(null);
  const [voiceApiSettings, setVoiceApiSettings] = useState<VoiceApiSettings>(
    DEFAULT_VOICE_API_SETTINGS
  );
  const [imageFileSettings, setImageFileSettings] = useState<ImageFileSettings>(
    DEFAULT_IMAGE_FILE_SETTINGS
  );
  const [universalProviders, setUniversalProviders] = useState<
    UniversalProviderInstance[]
  >([]);
  const [capabilityDefaults, setCapabilityDefaults] = useState<
    CapabilityDefaultsMap | undefined
  >(undefined);
  const [chatProviderOverride, setChatProviderOverride] = useState("");
  const [chatModelOverride, setChatModelOverride] = useState("");
  const [chatReasoningMode, setChatReasoningMode] = useState(false);

  const abortControllerRef = useRef<AbortController | null>(null);
  const providerFetchSeqRef = useRef(0);
  const providerSelectionSeqRef = useRef(0);
  const activeProviderRef = useRef<ProviderId>(settings.activeProvider);
  activeProviderRef.current = settings.activeProvider;
  const stopDictationRef = useRef<(() => void) | null>(null);
  const settingsCloseModalRef = useRef<(() => boolean) | null>(null);
  const authUserRef = useRef<AuthenticatedUser | null>(null);
  authUserRef.current = authUser;
  const turnOptionsByUserMsgIdRef = useRef<
    Map<
      string,
      {
        voiceOnly?: boolean;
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
    >
  >(new Map());

  const cleanupVoiceSession = useCallback(() => {
    stopDictationRef.current?.();
    stopDictationRef.current = null;
    setIsListening(false);
    stopSpeaking();
    setIsSpeaking(false);
  }, []);

  const closeTopOverlay = useCallback((): boolean => {
    if (settingsCloseModalRef.current?.()) {
      return true;
    }
    if (drawerOpen) {
      setDrawerOpen(false);
      return true;
    }
    return false;
  }, [drawerOpen]);

  const handleAuthBack = useCallback((): boolean => {
    if (authUserRef.current) {
      return false;
    }
    if (authScreen === "forgot_password") {
      setAuthScreen("login");
      return true;
    }
    if (authScreen === "login" || authScreen === "signup") {
      setAuthScreen("welcome");
      return true;
    }
    return false;
  }, [authScreen]);

  const isAuthenticatedShell = Boolean(
    !authLoading && authUser && (authUser.isAnonymous || authUser.emailVerified)
  );

  const {
    screen,
    settingsSection,
    exitToastVisible,
    navigateTo,
    goBack,
    resetToHome,
  } = useMobileNavigation({
    isAuthenticatedShell,
    onBeforeLeaveVoice: cleanupVoiceSession,
    closeTopOverlay,
    handleAuthBack,
  });

  // Subscribe to Firebase Authentication state
  useEffect(() => {
    const unsubscribe = subscribeToAuthState((user) => {
      setAuthUser(user);
      setAuthLoading(false);
      if (user && !user.isAnonymous && !user.emailVerified) {
        setAuthScreen("verify_email");
      }
    });
    return () => unsubscribe();
  }, []);

  const isAuthorizedSession = Boolean(
    authUser &&
      (authUser.isAnonymous || authUser.emailVerified) &&
      screen !== "upgrade"
  );
  const activeUid = isAuthorizedSession ? authUser!.uid : null;
  const [tokenReadyUid, setTokenReadyUid] = useState<string | null>(null);
  const [authSessionNotice, setAuthSessionNotice] = useState<string | null>(null);

  // Hydrate native persistent filesDir state & verify Firebase session (preserving offline cached sessions, signing out only on explicit revocation/expiration)
  useEffect(() => {
    if (!activeUid) {
      setTokenReadyUid(null);
      return;
    }

    let cancelled = false;
    setTokenReadyUid(null);

    Promise.all([
      hydrateAccountStoreFromNative(activeUid).catch(() => 0),
      checkAuthorizedSessionState(activeUid),
    ])
      .then(([, sessionCheck]) => {
        if (cancelled) return;
        if (sessionCheck.status === "reauth_required") {
          setTokenReadyUid(null);
          setAuthSessionNotice(
            sessionCheck.reason ||
              "Your login session expired or was revoked. Please sign in again."
          );
          void logoutUser();
          return;
        }
        if (sessionCheck.status === "unverified") {
          setTokenReadyUid(null);
          return;
        }
        setAuthSessionNotice(null);
        setVoiceApiSettings(getVoiceApiSettings(activeUid));
        setImageFileSettings(getImageFileSettings(activeUid));
        setTokenReadyUid(activeUid);
      })
      .catch(() => {
        if (!cancelled) {
          // Allow offline/local vault access rather than locking out a signed-in device
          setTokenReadyUid(activeUid);
        }
      });

    return () => {
      cancelled = true;
    };
  }, [activeUid, authUser?.isAnonymous, authUser?.emailVerified]);

  const syncedUid =
    activeUid && tokenReadyUid === activeUid ? activeUid : null;

  const isAiProviderScreen =
    screen === "settings" && settingsSection === "ai_provider";
  const isAiProviderScreenRef = useRef(isAiProviderScreen);
  isAiProviderScreenRef.current = isAiProviderScreen;

  const refreshUniversalState = useCallback(async (uid: string) => {
    try {
      const list = await ensureUniversalProvidersInitialized(uid);
      setUniversalProviders(list);
      setCapabilityDefaults(getCapabilityDefaults(uid));
      setImageFileSettings(getImageFileSettings(uid));
    } catch {
      // Non-fatal fallback to snapshot
    }
  }, []);

  useEffect(() => {
    if (!chatProviderOverride || universalProviders.length === 0) return;
    const match = universalProviders.find(
      (p) => p.instanceId === chatProviderOverride
    );
    if (!match || !match.enabled) {
      setChatProviderOverride("");
      setChatModelOverride("");
    }
  }, [chatProviderOverride, universalProviders]);

  const refreshProviders = useCallback(async () => {
    if (!syncedUid) return;

    const seq = ++providerFetchSeqRef.current;
    setProvidersLoading(true);
    setProvidersError(null);

    try {
      const payload = await fetchProvidersState(
        syncedUid,
        activeProviderRef.current
      );
      if (seq !== providerFetchSeqRef.current) {
        return;
      }
      setProviders(payload.providers);
      setProvidersLoaded(true);
      setProvidersError(null);
      if (getLocalActiveProvider(syncedUid)) {
        setSettings((prev) =>
          prev.activeProvider === payload.activeProvider
            ? prev
            : { ...prev, activeProvider: payload.activeProvider }
        );
      }
    } catch (err) {
      if (seq !== providerFetchSeqRef.current) {
        return;
      }
      const message =
        err instanceof Error
          ? sanitizeDiagnosticMessage(err.message)
          : "Unable to load local AI provider configuration.";
      setProvidersError(message);
    } finally {
      if (seq === providerFetchSeqRef.current) {
        setProvidersLoading(false);
      }
    }
  }, [syncedUid]);

  // Sync per-UID local voice, image & Google Drive session state immediately when activeUid changes
  useEffect(() => {
    bindGoogleDriveSessionToUid(activeUid);
    if (activeUid) {
      setVoiceApiSettings(getVoiceApiSettings(activeUid));
      setImageFileSettings(getImageFileSettings(activeUid));
      setCapabilityDefaults(getCapabilityDefaults(activeUid));
    } else {
      setVoiceApiSettings(DEFAULT_VOICE_API_SETTINGS);
      setImageFileSettings(DEFAULT_IMAGE_FILE_SETTINGS);
      setUniversalProviders([]);
      setCapabilityDefaults(undefined);
      setChatProviderOverride("");
      setChatModelOverride("");
      setChatReasoningMode(false);
    }
  }, [activeUid]);

  // Hydrate per-user Firestore profile, thread list, and provider vault once token claims are fresh
  useEffect(() => {
    const currentAuthUser = authUserRef.current;
    if (!syncedUid || !currentAuthUser) {
      if (!activeUid) {
        providerFetchSeqRef.current += 1;
        setThreads([]);
        setPersistedMessages([]);
        setEphemeralByThread({});
        setProviders([]);
        setProvidersLoading(false);
        setProvidersError(null);
        setProvidersLoaded(false);
        setSettings(DEFAULT_SETTINGS);
        setUniversalProviders([]);
        setCapabilityDefaults(undefined);
      }
      return;
    }

    let cancelled = false;
    const startSelectionSeq = providerSelectionSeqRef.current;

    ensureUserProfile({
      uid: syncedUid,
      email: currentAuthUser.email,
      displayName: currentAuthUser.displayName,
      isAnonymous: currentAuthUser.isAnonymous,
    })
      .then((loadedSettings) => {
        if (!cancelled) {
          const localSelection = getLocalActiveProvider(syncedUid);
          setSettings((prev) => {
            if (providerSelectionSeqRef.current !== startSelectionSeq) {
              return {
                ...loadedSettings,
                activeProvider: localSelection ?? prev.activeProvider,
              };
            }
            return localSelection
              ? { ...loadedSettings, activeProvider: localSelection }
              : loadedSettings;
          });
        }
      })
      .catch((err) => {
        console.error("Failed to load user profile:", err);
      });

    void refreshUniversalState(syncedUid);
    if (!isAiProviderScreenRef.current) {
      void refreshProviders();
    }

    const unsubThreads = subscribeToUserThreads(syncedUid, (nextThreads) => {
      setThreads(nextThreads);
      setActiveThreadId((current) => {
        if (nextThreads.some((t) => t.id === current)) {
          return current;
        }
        return current || nextThreads[0]?.id || createDraftId();
      });
    });

    return () => {
      cancelled = true;
      unsubThreads();
    };
  }, [
    syncedUid,
    activeUid,
    authUser?.isAnonymous,
    authUser?.email,
    refreshProviders,
  ]);

  // Refresh provider state whenever the user enters or reopens Settings -> AI Provider
  useEffect(() => {
    if (syncedUid && isAiProviderScreen) {
      void refreshProviders();
    }
  }, [syncedUid, isAiProviderScreen, refreshProviders]);

  const isActiveThreadPersisted = useMemo(
    () => threads.some((t) => t.id === activeThreadId),
    [threads, activeThreadId]
  );

  // Subscribe to messages for the active persisted thread and rehydrate local mediaStore payloads
  useEffect(() => {
    if (!syncedUid || !activeThreadId || !isActiveThreadPersisted) {
      setPersistedMessages([]);
      return;
    }

    let cancelled = false;
    const unsubMessages = subscribeToThreadMessages(
      syncedUid,
      activeThreadId,
      (msgs) => {
        void hydrateThreadMessagesMedia(syncedUid, activeThreadId, msgs).then(
          (hydrated) => {
            if (!cancelled) {
              setPersistedMessages(hydrated);
            }
          }
        );
      }
    );

    return () => {
      cancelled = true;
      unsubMessages();
    };
  }, [syncedUid, activeThreadId, isActiveThreadPersisted]);

  // Combine persisted Firestore messages with ephemeral bubbles (optimistic + errors + unsaved mode)
  const activeMessages = useMemo(() => {
    const persistedIds = new Set(persistedMessages.map((m) => m.id));
    const extras = (ephemeralByThread[activeThreadId] || []).filter(
      (m) => !persistedIds.has(m.id)
    );
    return [...persistedMessages, ...extras];
  }, [persistedMessages, ephemeralByThread, activeThreadId]);

  const activeProviderInfo = providers.find(
    (p) => p.providerId === settings.activeProvider
  );

  const activeVoiceProfile: VoiceProfile =
    VOICE_PROFILES.find((v) => v.id === settings.voiceId) || VOICE_PROFILES[2];

  const handleSpeak = useCallback(
    (text: string, utteranceKey?: string) => {
      setVoiceError(null);
      speakText(
        text,
        activeVoiceProfile,
        () => setIsSpeaking(true),
        () => setIsSpeaking(false),
        {
          uid: activeUid,
          voiceApiSettings,
          utteranceKey,
          onError: (msg) => setVoiceError(msg),
        }
      );
    },
    [activeVoiceProfile, activeUid, voiceApiSettings]
  );

  const handleStopSpeaking = useCallback(() => {
    stopSpeaking();
    setIsSpeaking(false);
  }, []);

  const appendEphemeral = useCallback(
    (threadId: string, msg: ChatMessage) => {
      setEphemeralByThread((prev) => ({
        ...prev,
        [threadId]: [...(prev[threadId] || []), msg],
      }));
    },
    []
  );

  const removeEphemeral = useCallback((threadId: string, msgId: string) => {
    setEphemeralByThread((prev) => ({
      ...prev,
      [threadId]: (prev[threadId] || []).filter((m) => m.id !== msgId),
    }));
  }, []);

  const clearTrailingThreadErrors = useCallback((threadId: string) => {
    setVoiceError(null);
    if (!threadId) return;
    setEphemeralByThread((prev) => {
      const list = prev[threadId];
      if (!list || list.length === 0) return prev;
      let end = list.length;
      while (end > 0 && list[end - 1]?.error) {
        end -= 1;
      }
      if (end === list.length) return prev;
      return {
        ...prev,
        [threadId]: list.slice(0, end),
      };
    });
  }, []);

  const handleSelectChatProviderOverride = useCallback(
    (nextInstanceId: string) => {
      setChatProviderOverride(nextInstanceId);
      setChatModelOverride("");
      clearTrailingThreadErrors(activeThreadId);
    },
    [activeThreadId, clearTrailingThreadErrors]
  );

  const handleSelectChatModelOverride = useCallback(
    (nextModelId: string) => {
      setChatModelOverride(nextModelId);
      clearTrailingThreadErrors(activeThreadId);
    },
    [activeThreadId, clearTrailingThreadErrors]
  );

  const handleToggleChatReasoningMode = useCallback(() => {
    setChatReasoningMode((prev) => !prev);
    clearTrailingThreadErrors(activeThreadId);
  }, [activeThreadId, clearTrailingThreadErrors]);

  const handleUpdateSettings = useCallback(
    (patch: Partial<AssistantSettings>) => {
      if (patch.activeProvider && activeUid) {
        providerSelectionSeqRef.current += 1;
        setLocalActiveProvider(activeUid, patch.activeProvider);
        syncLegacyActiveProviderToUniversal(activeUid, patch.activeProvider);
        setCapabilityDefaults(getCapabilityDefaults(activeUid));
      }
      setSettings((prev) => ({ ...prev, ...patch }));
      if (activeUid) {
        updateUserProfileSettings(activeUid, patch).catch((err) => {
          console.error("Failed to save settings:", err);
        });
      }
    },
    [activeUid]
  );

  const requestAssistantReply = useCallback(
    async (
      threadId: string,
      conversationHistory: ChatMessage[],
      options?: {
        voiceOnly?: boolean;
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
    ) => {
      if (!activeUid) return;

      abortControllerRef.current?.abort();
      const controller = new AbortController();
      abortControllerRef.current = controller;

      setIsGenerating(true);
      setIsGeneratingImage(Boolean(options?.explicitImageGen));
      const streamMsgId = `msg_${Date.now()}_stream`;
      let hasStreamedBubble = false;

      try {
        const resolvedProvider = resolveActiveProvider(
          activeUid,
          settings.activeProvider
        );
        const effectiveSettings = resolvedProvider
          ? { ...settings, activeProvider: resolvedProvider }
          : settings;

        const result = await requestChatCompletion({
          uid: activeUid,
          threadId,
          messages: conversationHistory,
          settings: effectiveSettings,
          pendingAttachments: options?.attachments,
          explicitImageGen: options?.explicitImageGen,
          aspectRatio: options?.aspectRatio,
          imageProviderId: options?.imageProviderId,
          imageInstanceId: options?.imageInstanceId,
          imageModelId: options?.imageModelId,
          imageQuality: options?.imageQuality,
          numberOfImages: options?.numberOfImages,
          reasoningMode: options?.reasoningMode,
          overrideProviderInstanceId: options?.overrideProviderInstanceId,
          overrideModelId: options?.overrideModelId,
          voiceMode: Boolean(options?.voiceOnly),
          signal: controller.signal,
          onStreamText: (accumulatedText) => {
            if (controller.signal.aborted || !accumulatedText) return;
            hasStreamedBubble = true;
            const streamMsg: ChatMessage = {
              id: streamMsgId,
              role: "assistant",
              content: accumulatedText,
              timestamp: nowTimeLabel(),
            };
            setEphemeralByThread((prev) => {
              const list = prev[threadId] || [];
              const existingIdx = list.findIndex((m) => m.id === streamMsgId);
              if (existingIdx !== -1) {
                const updated = [...list];
                updated[existingIdx] = streamMsg;
                return { ...prev, [threadId]: updated };
              }
              return { ...prev, [threadId]: [...list, streamMsg] };
            });
          },
        });

        const assistantId = `msg_${Date.now()}_a`;
        const tsLabel = nowTimeLabel();
        const universalMatch = universalProviders.find(
          (p) =>
            p.instanceId === result.providerId ||
            p.providerType === result.providerId
        );
        const providerDisplayName =
          universalMatch?.displayName ||
          (result.providerId === "cloudflare"
            ? "Cloudflare Workers AI"
            : result.providerId === "google_gemini_image"
              ? "Google Gemini Image"
              : result.providerId === "local_gate"
                ? "JARVIS Neural Gate"
                : PROVIDER_CATALOG[result.providerId as ProviderId]?.name ||
                  result.providerId);

        const mediaItems =
          result.generatedMediaList && result.generatedMediaList.length > 0
            ? result.generatedMediaList
            : result.generatedMedia
              ? [result.generatedMedia]
              : [];

        for (const item of mediaItems) {
          await addTempMediaItem(activeUid, {
            ...item,
            threadId,
            messageId: assistantId,
          });
        }

        const assistantMessage: ChatMessage = {
          id: assistantId,
          role: "assistant",
          content: result.reply,
          timestamp: tsLabel,
          generatedImage: result.generatedMedia
            ? {
                id: result.generatedMedia.id,
                mimeType: result.generatedMedia.mimeType,
                dataUrl: result.generatedMedia.dataUrl,
                promptSummary: result.generatedMedia.promptSummary,
                slotUsed: result.slotUsed || result.generatedMedia.slotId,
                modelId: result.generatedMedia.modelId,
                interactionId: result.generatedMedia.interactionId,
                mode: result.generatedMedia.mode,
                aspectRatio: result.generatedMedia.aspectRatio,
              }
            : undefined,
          generatedImages:
            mediaItems.length > 1
              ? mediaItems.map((m) => ({
                  id: m.id,
                  mimeType: m.mimeType,
                  dataUrl: m.dataUrl,
                  promptSummary: m.promptSummary,
                  slotUsed: result.slotUsed || m.slotId,
                  modelId: m.modelId,
                  interactionId: m.interactionId,
                  mode: m.mode,
                  aspectRatio: m.aspectRatio,
                }))
              : undefined,
          neuralMeta: result.capability
            ? {
                providerLabel: `${providerDisplayName}${
                  result.modelId ? ` (${result.modelId})` : ""
                }`,
                modelId: result.modelId,
                capability: result.capability,
                memoriesUsed: result.memoriesUsed || 0,
                fallbackUsed: result.fallbackUsed,
              }
            : undefined,
        };

        setEphemeralByThread((prev) => {
          const filteredList = (prev[threadId] || []).filter(
            (m) => m.id !== streamMsgId
          );
          return {
            ...prev,
            [threadId]: [...filteredList, assistantMessage],
          };
        });
        hasStreamedBubble = false;

        // Save lightweight text/caption metadata to Firestore (never storing large base64 payloads in Firestore)
        if (settings.saveChatHistory) {
          await addMessageToThread({
            uid: activeUid,
            threadId,
            messageId: assistantId,
            role: "assistant",
            content: result.reply,
            timestampLabel: tsLabel,
          });
        }

        if (options?.voiceOnly) {
          setVoiceCaption(result.reply);
          handleSpeak(result.reply, assistantId);
        } else if (settings.autoSpeakInChat) {
          handleSpeak(result.reply, assistantId);
        }
      } catch (err: unknown) {
        if (hasStreamedBubble) {
          removeEphemeral(threadId, streamMsgId);
        }
        if (err instanceof DOMException && err.name === "AbortError") {
          return;
        }
        const message =
          err instanceof Error
            ? err.message
            : "Unable to reach the AI provider.";
        const errMessage: ChatMessage = {
          id: `msg_${Date.now()}_err`,
          role: "assistant",
          content: message,
          timestamp: nowTimeLabel(),
          error: true,
        };
        appendEphemeral(threadId, errMessage);
        if (options?.voiceOnly) {
          setVoiceError(message);
        }
      } finally {
        if (hasStreamedBubble) {
          removeEphemeral(threadId, streamMsgId);
        }
        setIsGenerating(false);
        setIsGeneratingImage(false);
        if (abortControllerRef.current === controller) {
          abortControllerRef.current = null;
        }
      }
    },
    [activeUid, settings, universalProviders, appendEphemeral, removeEphemeral, handleSpeak]
  );

  const handleSendMessage = useCallback(
    async (
      rawText: string,
      options?: {
        voiceOnly?: boolean;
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
    ) => {
      const text = rawText.trim();
      const hasAttachments = Boolean(
        options?.attachments && options.attachments.length > 0
      );
      if ((!text && !hasAttachments) || isGenerating || !activeUid) return;

      // Unlock WebView/Chrome audio playback inside the initiating user interaction
      unlockAudioPlayback();

      const threadId = activeThreadId || createDraftId();
      if (!activeThreadId) {
        setActiveThreadId(threadId);
      }

      clearTrailingThreadErrors(threadId);

      const resolvedSendOptions = {
        ...options,
        reasoningMode: options?.reasoningMode ?? chatReasoningMode,
        overrideProviderInstanceId:
          options?.overrideProviderInstanceId !== undefined
            ? options.overrideProviderInstanceId
            : chatProviderOverride || undefined,
        overrideModelId:
          options?.overrideModelId !== undefined
            ? options.overrideModelId
            : chatModelOverride || undefined,
      };

      const userMsgId = `msg_${Date.now()}_u`;
      const tsLabel = nowTimeLabel();
      turnOptionsByUserMsgIdRef.current.set(userMsgId, resolvedSendOptions);

      if (options?.attachments && options.attachments.length > 0) {
        await saveChatAttachmentsForMessage({
          uid: activeUid,
          threadId,
          messageId: userMsgId,
          attachments: options.attachments,
        });
      }

      const userMessage: ChatMessage = {
        id: userMsgId,
        role: "user",
        content: text,
        timestamp: tsLabel,
        attachments: options?.attachments?.map((a) => ({
          id: a.id,
          kind: a.kind,
          name: a.name,
          mimeType: a.mimeType,
          sizeBytes: a.sizeBytes,
          previewDataUrl: a.previewDataUrl,
          base64Data: a.base64Data,
          storageId: a.storageId || a.id,
        })),
      };

      const isFirst = activeMessages.length === 0;
      const derivedTitle = isFirst
        ? (text || options?.attachments?.[0]?.name || "New Chat").slice(0, 40) +
          (text.length > 40 ? "..." : "")
        : "New Chat";

      appendEphemeral(threadId, userMessage);

      if (settings.saveChatHistory) {
        if (!threads.some((t) => t.id === threadId)) {
          await createUserThread(activeUid, threadId, derivedTitle);
        } else if (isFirst) {
          await updateThreadTitle(activeUid, threadId, derivedTitle);
        }
        await addMessageToThread({
          uid: activeUid,
          threadId,
          messageId: userMsgId,
          role: "user",
          content: text || "[Attachment]",
          timestampLabel: tsLabel,
        });
      }

      const nextHistory = [...activeMessages.filter((m) => !m.error), userMessage];
      await requestAssistantReply(threadId, nextHistory, resolvedSendOptions);
    },
    [
      isGenerating,
      activeUid,
      activeThreadId,
      activeMessages,
      appendEphemeral,
      clearTrailingThreadErrors,
      chatReasoningMode,
      chatProviderOverride,
      chatModelOverride,
      settings.saveChatHistory,
      threads,
      requestAssistantReply,
    ]
  );

  const handleStopGeneration = useCallback(() => {
    abortControllerRef.current?.abort();
    abortControllerRef.current = null;
    setIsGenerating(false);
    setIsGeneratingImage(false);
  }, []);

  const resolveTurnOptionsForHistory = useCallback(
    (truncated: ChatMessage[]) => {
      const lastUser = [...truncated].reverse().find((m) => m.role === "user");
      if (!lastUser) {
        return {
          reasoningMode: chatReasoningMode,
          overrideProviderInstanceId: chatProviderOverride || undefined,
          overrideModelId: chatModelOverride || undefined,
        };
      }
      const recorded = turnOptionsByUserMsgIdRef.current.get(lastUser.id);
      if (recorded) {
        return {
          ...recorded,
          reasoningMode: chatReasoningMode,
          overrideProviderInstanceId: chatProviderOverride || undefined,
          overrideModelId: chatModelOverride || undefined,
        };
      }
      const rebuiltAttachments: ChatAttachment[] | undefined =
        lastUser.attachments
          ?.filter((a) => a.kind === "image" && (a.base64Data || a.previewDataUrl))
          .map((a) => ({
            id: a.id,
            kind: a.kind,
            name: a.name,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            base64Data:
              a.base64Data ||
              (a.previewDataUrl && a.previewDataUrl.includes(",")
                ? a.previewDataUrl.split(",")[1]
                : undefined),
            previewDataUrl: a.previewDataUrl,
            storageId: a.storageId || a.id,
          }));
      return {
        ...(rebuiltAttachments && rebuiltAttachments.length > 0
          ? { attachments: rebuiltAttachments }
          : {}),
        reasoningMode: chatReasoningMode,
        overrideProviderInstanceId: chatProviderOverride || undefined,
        overrideModelId: chatModelOverride || undefined,
      };
    },
    [chatReasoningMode, chatProviderOverride, chatModelOverride]
  );

  const handleRegenerateMessage = useCallback(
    async (assistantMsgId: string) => {
      if (isGenerating || !activeUid) return;
      const idx = activeMessages.findIndex((m) => m.id === assistantMsgId);
      if (idx <= 0) return;

      const truncated = activeMessages.slice(0, idx);
      removeEphemeral(activeThreadId, assistantMsgId);

      if (
        settings.saveChatHistory &&
        persistedMessages.some((m) => m.id === assistantMsgId)
      ) {
        await deleteMessageDoc(activeUid, activeThreadId, assistantMsgId);
      }

      const opts = resolveTurnOptionsForHistory(truncated);
      await requestAssistantReply(activeThreadId, truncated, opts);
    },
    [
      isGenerating,
      activeUid,
      activeMessages,
      activeThreadId,
      removeEphemeral,
      settings.saveChatHistory,
      persistedMessages,
      resolveTurnOptionsForHistory,
      requestAssistantReply,
    ]
  );

  const handleRetryFailedMessage = useCallback(
    async (failedMsgId: string) => {
      if (isGenerating) return;
      const idx = activeMessages.findIndex((m) => m.id === failedMsgId);
      if (idx <= 0) return;

      const truncated = activeMessages.slice(0, idx);
      removeEphemeral(activeThreadId, failedMsgId);
      const opts = resolveTurnOptionsForHistory(truncated);
      await requestAssistantReply(activeThreadId, truncated, opts);
    },
    [
      isGenerating,
      activeMessages,
      activeThreadId,
      removeEphemeral,
      resolveTurnOptionsForHistory,
      requestAssistantReply,
    ]
  );

  const handleRetryLastUserPrompt = useCallback(async () => {
    if (isGenerating || activeMessages.length === 0) return;
    if (activeMessages[activeMessages.length - 1]?.role !== "user") return;
    clearTrailingThreadErrors(activeThreadId);
    const opts = resolveTurnOptionsForHistory(activeMessages);
    await requestAssistantReply(activeThreadId, activeMessages, opts);
  }, [
    isGenerating,
    activeMessages,
    activeThreadId,
    clearTrailingThreadErrors,
    resolveTurnOptionsForHistory,
    requestAssistantReply,
  ]);

  const startVoiceCapture = useCallback(() => {
    if (isSpeaking) {
      handleStopSpeaking();
    }
    setVoiceError(null);
    setIsListening(true);

    stopDictationRef.current = startUniversalVoiceDictation({
      uid: activeUid,
      lang: settings.language === "bn" ? "bn-BD" : "en-US",
      onTranscript: (text, isFinal) => {
        setVoiceCaption(text);
        if (isFinal && text.trim()) {
          setIsListening(false);
          stopDictationRef.current?.();
          stopDictationRef.current = null;
          handleSendMessage(text.trim(), {
            voiceOnly: true,
            reasoningMode: chatReasoningMode,
            overrideProviderInstanceId: chatProviderOverride || undefined,
            overrideModelId: chatModelOverride || undefined,
          });
        }
      },
      onError: (msg) => {
        setVoiceError(msg);
      },
      onEnd: () => {
        setIsListening(false);
      },
    });
  }, [
    activeUid,
    chatModelOverride,
    chatProviderOverride,
    chatReasoningMode,
    handleSendMessage,
    handleStopSpeaking,
    isSpeaking,
    settings.language,
  ]);

  const handleToggleVoiceMic = useCallback(() => {
    if (isListening) {
      stopDictationRef.current?.();
      stopDictationRef.current = null;
      setIsListening(false);
      return;
    }
    startVoiceCapture();
  }, [isListening, startVoiceCapture]);

  const handleEnterVoiceMode = useCallback(() => {
    setVoiceCaption("");
    setVoiceError(null);
    navigateTo("voice");
    startVoiceCapture();
  }, [navigateTo, startVoiceCapture]);

  const handleEndVoiceSession = useCallback(() => {
    cleanupVoiceSession();
    goBack();
  }, [cleanupVoiceSession, goBack]);

  const handleNewChat = useCallback(() => {
    handleStopGeneration();
    const freshId = createDraftId();
    setActiveThreadId(freshId);
    resetToHome();
  }, [handleStopGeneration, resetToHome]);

  const handleDeleteThread = useCallback(
    async (id: string) => {
      if (!activeUid) return;
      setEphemeralByThread((prev) => {
        const next = { ...prev };
        delete next[id];
        return next;
      });
      await deleteThreadMedia(activeUid, id);
      await deleteUserThread(activeUid, id);
      if (activeThreadId === id) {
        const remaining = threads.filter((t) => t.id !== id);
        setActiveThreadId(remaining[0]?.id || createDraftId());
      }
    },
    [activeUid, activeThreadId, threads]
  );

  const handleClearAllHistory = useCallback(async () => {
    if (!activeUid) return;
    await clearTempMediaItems(activeUid);
    await clearAllUserThreads(activeUid);
    setEphemeralByThread({});
    setActiveThreadId(createDraftId());
  }, [activeUid]);

  const handleSelectProvider = useCallback(
    async (providerId: ProviderId) => {
      if (!activeUid) return;
      providerSelectionSeqRef.current += 1;
      setLocalActiveProvider(activeUid, providerId);
      setSettings((prev) =>
        prev.activeProvider === providerId
          ? prev
          : { ...prev, activeProvider: providerId }
      );
      const data = await selectActiveProvider(activeUid, providerId);
      setProviders(data.providers);
      setProvidersLoaded(true);
      setProvidersError(null);
      setSettings((prev) =>
        prev.activeProvider === data.activeProvider
          ? prev
          : { ...prev, activeProvider: data.activeProvider }
      );
    },
    [activeUid]
  );

  const handleConfigureProvider = useCallback(
    async (params: {
      providerId: ProviderId;
      apiKey?: string;
      customEndpoint?: string;
      setActive?: boolean;
    }) => {
      if (!activeUid) {
        throw new Error("Please sign in before configuring an AI provider.");
      }
      const currentActive =
        resolveActiveProvider(activeUid, activeProviderRef.current) ??
        activeProviderRef.current;
      const result = await configureProvider({
        ...params,
        uid: activeUid,
        activeProvider: currentActive,
      });
      setProviders(result.providers);
      setProvidersLoaded(true);
      setProvidersError(null);
      if (result.activeProvider !== activeProviderRef.current) {
        providerSelectionSeqRef.current += 1;
        setLocalActiveProvider(activeUid, result.activeProvider);
        setSettings((prev) => ({
          ...prev,
          activeProvider: result.activeProvider,
        }));
      }
      return { ok: result.ok, message: result.message };
    },
    [activeUid]
  );

  const handleTestProvider = useCallback(
    async (providerId: ProviderId) => {
      if (!activeUid) {
        throw new Error("Please sign in before testing an AI provider.");
      }
      const currentActive =
        resolveActiveProvider(activeUid, activeProviderRef.current) ??
        activeProviderRef.current;
      const result = await testProvider(activeUid, providerId, currentActive);
      setProviders(result.providers);
      setProvidersLoaded(true);
      setProvidersError(null);
      return {
        ok: result.ok,
        latencyMs: result.latencyMs,
        message: result.message,
      };
    },
    [activeUid]
  );

  const handleRemoveProviderKey = useCallback(
    async (providerId: ProviderId) => {
      if (!activeUid) return;
      const currentActive =
        resolveActiveProvider(activeUid, activeProviderRef.current) ??
        activeProviderRef.current;
      const data = await deleteProviderKey(
        activeUid,
        providerId,
        currentActive
      );
      setProviders(data.providers);
      setProvidersLoaded(true);
      setProvidersError(null);
    },
    [activeUid]
  );

  const handleUpdateDisplayName = useCallback(
    async (nextName: string) => {
      if (!activeUid) return;
      await updateUserDisplayName(nextName);
      await updateUserProfileSettings(activeUid, { userName: nextName });
      setSettings((prev) => ({ ...prev, userName: nextName }));
      setAuthUser((prev) =>
        prev ? { ...prev, displayName: nextName } : null
      );
    },
    [activeUid]
  );

  const handleLogout = useCallback(async () => {
    const uidToSignOut = authUserRef.current?.uid || null;
    handleStopGeneration();
    cleanupVoiceSession();
    clearGoogleDriveToken();

    if (uidToSignOut) {
      clearNeuralTraces(uidToSignOut);
      if (getSignOutRetentionPolicy(uidToSignOut) === "wipe_local_on_signout") {
        await clearTempMediaItems(uidToSignOut);
        wipeUidAccountData(uidToSignOut);
        await wipeUidKeystoreSecrets(uidToSignOut);
      }
    }

    await logoutUser();
    setDrawerOpen(false);
    resetToHome();
    setAuthScreen("welcome");
    setActiveThreadId(createDraftId());
  }, [cleanupVoiceSession, handleStopGeneration, resetToHome]);

  const voiceModeState: "idle" | "listening" | "thinking" | "speaking" =
    isListening
      ? "listening"
      : isGenerating
        ? "thinking"
        : isSpeaking
          ? "speaking"
          : "idle";

  const isNativeMobile = Capacitor.isNativePlatform();

  return (
    <div className="min-h-dvh w-full bg-[#02060F] flex justify-center overflow-x-hidden">
      <div
        className={`relative flex h-dvh w-full flex-col overflow-hidden bg-[#030914] ${
          isNativeMobile
            ? ""
            : "max-w-[430px] sm:border-x sm:border-white/10 shadow-2xl"
        }`}
      >
        {authLoading ? (
          <div className="flex h-full flex-col items-center justify-center gap-4 px-6 pt-[var(--jarvis-safe-top)] pb-[var(--jarvis-safe-bottom)] text-center">
            <JarvisOrb mode="idle" size="sm" />
            <div>
              <h1 className="font-display text-2xl font-bold text-white">
                {APP_NAME}
              </h1>
              <p className="mt-1 text-xs text-slate-400">{APP_SUBTITLE}</p>
            </div>
            <p className="text-xs text-slate-500 mt-4">{COMPANY_ATTRIBUTION}</p>
          </div>
        ) : !authUser ? (
          <AuthFlowScreens
            screen={authScreen}
            pendingUser={null}
            sessionNotice={authSessionNotice}
            onNavigate={(next) => {
              setAuthSessionNotice(null);
              setAuthScreen(next);
            }}
            onAuthenticated={(user) => {
              setAuthSessionNotice(null);
              setAuthUser(user);
              if (user.isAnonymous || user.emailVerified) {
                resetToHome();
              } else {
                setAuthScreen("verify_email");
              }
            }}
            onLogout={handleLogout}
          />
        ) : !authUser.isAnonymous && !authUser.emailVerified ? (
          <AuthFlowScreens
            screen="verify_email"
            pendingUser={authUser}
            onNavigate={setAuthScreen}
            onAuthenticated={(user) => {
              setAuthUser(user);
              if (user.emailVerified) {
                resetToHome();
              }
            }}
            onLogout={handleLogout}
          />
        ) : screen === "upgrade" ? (
          <AuthFlowScreens
            screen="upgrade"
            pendingUser={authUser}
            onNavigate={setAuthScreen}
            onCancelUpgrade={() => goBack()}
            onAuthenticated={(upgradedUser) => {
              setAuthUser(upgradedUser);
              if (upgradedUser.emailVerified) {
                resetToHome();
              } else {
                setAuthScreen("verify_email");
              }
            }}
            onLogout={handleLogout}
          />
        ) : (
          <>
            {screen === "chat" && (
              <ChatWorkspace
                uid={activeUid}
                messages={activeMessages}
                settings={settings}
                imageSettings={imageFileSettings}
                activeProviderInfo={activeProviderInfo}
                universalProviders={universalProviders}
                capabilityDefaults={capabilityDefaults}
                isGenerating={isGenerating}
                isGeneratingImage={isGeneratingImage}
                isSpeaking={isSpeaking}
                voiceError={voiceError}
                selectedOverrideInstanceId={chatProviderOverride}
                selectedOverrideModelId={chatModelOverride}
                reasoningMode={chatReasoningMode}
                onOverrideProviderChange={handleSelectChatProviderOverride}
                onOverrideModelChange={handleSelectChatModelOverride}
                onToggleReasoningMode={handleToggleChatReasoningMode}
                onRetryLastUserPrompt={() => void handleRetryLastUserPrompt()}
                onOpenMenu={() => setDrawerOpen(true)}
                onOpenAiProvider={() =>
                  navigateTo("settings", { settingsSection: "ai_provider" })
                }
                onNewChat={handleNewChat}
                onSendMessage={(text, opts) => handleSendMessage(text, opts)}
                onStopGeneration={handleStopGeneration}
                onRegenerateMessage={handleRegenerateMessage}
                onRetryFailedMessage={handleRetryFailedMessage}
                onEnterVoiceMode={handleEnterVoiceMode}
                onSpeakMessage={(text) => handleSpeak(text)}
                onStopSpeaking={handleStopSpeaking}
              />
            )}

            {screen === "voice" && (
              <VoiceOnlyScreen
                mode={voiceModeState}
                useRingEmblem={settings.useRingEmblem}
                liveCaption={voiceCaption}
                voiceError={voiceError}
                onToggleMic={handleToggleVoiceMic}
                onStopSpeaking={handleStopSpeaking}
                onEndSession={handleEndVoiceSession}
              />
            )}

            {screen === "settings" && (
              <SettingsView
                user={authUser}
                settings={settings}
                providers={providers}
                providersLoading={providersLoading}
                providersError={providersError}
                providersLoaded={providersLoaded}
                capabilityDefaults={capabilityDefaults}
                section={settingsSection}
                threadCount={threads.length}
                isSpeaking={isSpeaking}
                voiceError={voiceError}
                closeModalRef={settingsCloseModalRef}
                onSelectSection={(sec) =>
                  navigateTo("settings", { settingsSection: sec })
                }
                onBack={() => goBack()}
                onOpenProfile={() => navigateTo("profile")}
                onStartUpgrade={() => navigateTo("upgrade")}
                onOpenAbout={() => navigateTo("about")}
                onUpdateSettings={handleUpdateSettings}
                onRetryProviders={refreshProviders}
                onSelectProvider={handleSelectProvider}
                onConfigureProvider={handleConfigureProvider}
                onTestProvider={handleTestProvider}
                onRemoveProviderKey={handleRemoveProviderKey}
                onPreviewVoice={(profile, overrideVoiceSettings) => {
                  setVoiceError(null);
                  speakText(
                    `Hello ${settings.userName || authUser.displayName || "there"}, this is JARVIS, your personal AI assistant.`,
                    profile,
                    () => setIsSpeaking(true),
                    () => setIsSpeaking(false),
                    {
                      uid: activeUid,
                      voiceApiSettings: overrideVoiceSettings || voiceApiSettings,
                      onError: (msg) => setVoiceError(msg),
                    }
                  );
                }}
                onStopSpeaking={handleStopSpeaking}
                onVoiceSettingsChanged={(next) => setVoiceApiSettings(next)}
                onImageFileSettingsChanged={(next) => {
                  setImageFileSettings(next);
                  if (activeUid) {
                    void refreshUniversalState(activeUid);
                  }
                }}
                onUniversalStateChanged={() => {
                  if (activeUid) {
                    void refreshUniversalState(activeUid);
                    void refreshProviders();
                    clearTrailingThreadErrors(activeThreadId);
                  }
                }}
                onRestoreComplete={() => {
                  if (activeUid) {
                    setVoiceApiSettings(getVoiceApiSettings(activeUid));
                    setImageFileSettings(getImageFileSettings(activeUid));
                    void refreshUniversalState(activeUid);
                    void refreshProviders();
                  }
                }}
                onClearAllHistory={handleClearAllHistory}
                onLogout={handleLogout}
              />
            )}

            {screen === "profile" && (
              <AccountProfileScreen
                user={authUser}
                displayName={settings.userName || authUser.displayName}
                onUpdateDisplayName={handleUpdateDisplayName}
                onStartUpgrade={() => navigateTo("upgrade")}
                onLogout={handleLogout}
                onBack={() => goBack()}
              />
            )}

            {screen === "about" && (
              <AboutScreen
                useRingEmblem={settings.useRingEmblem}
                onBack={() => goBack()}
                onOpenUpdates={() =>
                  navigateTo("settings", { settingsSection: "updates" })
                }
              />
            )}

            <MobileDrawer
              open={drawerOpen}
              onClose={() => setDrawerOpen(false)}
              user={authUser}
              displayName={settings.userName || authUser.displayName}
              threads={threads}
              activeThreadId={activeThreadId}
              onSelectThread={(id) => {
                setActiveThreadId(id);
                resetToHome();
              }}
              onDeleteThread={handleDeleteThread}
              onNewChat={handleNewChat}
              onOpenProfile={() => navigateTo("profile")}
              onStartUpgrade={() => navigateTo("upgrade")}
              onOpenSettings={() =>
                navigateTo("settings", { settingsSection: "main" })
              }
              onOpenAbout={() => navigateTo("about")}
              onLogout={handleLogout}
            />
          </>
        )}

        {exitToastVisible && (
          <div
            role="status"
            aria-live="polite"
            className="pointer-events-none fixed inset-x-0 bottom-[calc(4.75rem+var(--jarvis-safe-bottom))] z-50 flex justify-center px-4"
          >
            <div className="rounded-2xl border border-sky-400/25 bg-[#0A162C]/95 px-4 py-2.5 text-xs font-medium text-slate-100 shadow-xl backdrop-blur-md">
              Press back again to exit JARVIS
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
