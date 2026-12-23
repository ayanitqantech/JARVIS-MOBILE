import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  onSnapshot,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
  type Timestamp,
} from "firebase/firestore";
import { DEFAULT_SETTINGS } from "../constants/jarvisDefaults";
import type {
  AssistantSettings,
  ChatMessage,
  CloudDocumentMetadataRecord,
  ConversationThread,
  CustomInstructionsProfile,
  LocalMemoryItem,
  ProviderId,
  UserAutomationRecord,
  VoiceApiSettings,
} from "../types/jarvis";
import { db, handleFirestoreError, OperationType } from "./firebaseClient";
import { containsSensitiveSecretOrPii } from "./memoryService";
import {
  getLocalActiveProvider,
  setLocalActiveProvider,
} from "./secureKeyStorage";

const VALID_PROVIDER_IDS: ReadonlySet<ProviderId> = new Set([
  "groq",
  "openai",
  "gemini",
]);

function isValidProviderId(val: unknown): val is ProviderId {
  return typeof val === "string" && VALID_PROVIDER_IDS.has(val as ProviderId);
}

function toMillis(val: unknown): number {
  if (val && typeof val === "object" && "toMillis" in val) {
    return (val as Timestamp).toMillis();
  }
  return Date.now();
}

export async function ensureUserProfile(params: {
  uid: string;
  email: string;
  displayName: string;
  isAnonymous: boolean;
}): Promise<AssistantSettings> {
  const path = `users/${params.uid}`;
  const ref = doc(db, "users", params.uid);
  const localActiveProvider = getLocalActiveProvider(params.uid);

  try {
    const snap = await getDoc(ref);
    if (snap.exists()) {
      const data = snap.data();
      const normalizedEmail = params.isAnonymous
        ? ""
        : params.email.trim().slice(0, 254);

      const firestoreProvider = isValidProviderId(data.activeProvider)
        ? data.activeProvider
        : null;
      const resolvedProvider: ProviderId =
        localActiveProvider ?? firestoreProvider ?? DEFAULT_SETTINGS.activeProvider;

      if (!localActiveProvider) {
        setLocalActiveProvider(params.uid, resolvedProvider);
      }

      const patchToSync: Record<string, unknown> = {};
      if (!data.email && normalizedEmail) {
        patchToSync.email = normalizedEmail;
        patchToSync.displayName =
          (params.displayName || String(data.displayName || "User"))
            .trim()
            .slice(0, 80) || "User";
      }
      if (localActiveProvider && firestoreProvider !== localActiveProvider) {
        patchToSync.activeProvider = localActiveProvider;
      }

      if (Object.keys(patchToSync).length > 0) {
        patchToSync.updatedAt = serverTimestamp();
        await updateDoc(ref, patchToSync);
      }

      return {
        userName: String(
          params.displayName && params.displayName !== "Guest" && !data.email
            ? params.displayName
            : data.displayName || params.displayName || "Guest"
        ).slice(0, 80),
        activeProvider: resolvedProvider,
        maxMemoryFragments: DEFAULT_SETTINGS.maxMemoryFragments,
        personalization: String(
          data.personalization ?? DEFAULT_SETTINGS.personalization
        ).slice(0, 2000),
        language: (["en", "bn", "bilingual"].includes(data.language)
          ? data.language
          : DEFAULT_SETTINGS.language) as AssistantSettings["language"],
        voiceId: ["george", "alice", "liam", "lily"].includes(data.voiceId)
          ? data.voiceId
          : DEFAULT_SETTINGS.voiceId,
        autoSpeakInChat: Boolean(data.autoSpeakInChat),
        saveChatHistory:
          typeof data.saveChatHistory === "boolean"
            ? data.saveChatHistory
            : true,
        appearanceTheme:
          data.appearanceTheme === "light" ||
          data.appearanceTheme === "dark" ||
          data.appearanceTheme === "system"
            ? data.appearanceTheme
            : data.appearanceTheme === "obsidian" ||
                data.appearanceTheme === "midnight"
              ? "dark"
              : "light",
        accentColor:
          typeof data.accentColor === "string" &&
          ["indigo", "blue", "teal", "emerald", "violet"].includes(
            data.accentColor
          )
            ? (data.accentColor as AssistantSettings["accentColor"])
            : "indigo",
        useRingEmblem: Boolean(data.useRingEmblem),
      };
    }

    const initialProvider =
      localActiveProvider ?? DEFAULT_SETTINGS.activeProvider;
    setLocalActiveProvider(params.uid, initialProvider);

    const initialName =
      (params.displayName || (params.isAnonymous ? "Guest" : "User"))
        .trim()
        .slice(0, 80) || "Guest";
    await setDoc(ref, {
      uid: params.uid,
      email: params.isAnonymous ? "" : params.email.trim().slice(0, 254),
      displayName: initialName,
      activeProvider: initialProvider,
      language: DEFAULT_SETTINGS.language,
      personalization: DEFAULT_SETTINGS.personalization,
      voiceId: DEFAULT_SETTINGS.voiceId,
      autoSpeakInChat: DEFAULT_SETTINGS.autoSpeakInChat,
      saveChatHistory: DEFAULT_SETTINGS.saveChatHistory,
      appearanceTheme: DEFAULT_SETTINGS.appearanceTheme,
      accentColor: DEFAULT_SETTINGS.accentColor || "indigo",
      useRingEmblem: DEFAULT_SETTINGS.useRingEmblem,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });

    return {
      ...DEFAULT_SETTINGS,
      userName: initialName,
      activeProvider: initialProvider,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function updateUserProfileSettings(
  uid: string,
  patch: Partial<AssistantSettings>
): Promise<void> {
  const path = `users/${uid}`;
  const ref = doc(db, "users", uid);
  const payload: Record<string, unknown> = {
    updatedAt: serverTimestamp(),
  };

  if (typeof patch.userName === "string" && patch.userName.trim()) {
    payload.displayName = patch.userName.trim().slice(0, 80);
  }
  if (patch.activeProvider) {
    payload.activeProvider = patch.activeProvider;
  }
  if (patch.language) {
    payload.language = patch.language;
  }
  if (typeof patch.personalization === "string") {
    payload.personalization = patch.personalization.slice(0, 2000);
  }
  if (patch.voiceId) {
    payload.voiceId = patch.voiceId;
  }
  if (typeof patch.autoSpeakInChat === "boolean") {
    payload.autoSpeakInChat = patch.autoSpeakInChat;
  }
  if (typeof patch.saveChatHistory === "boolean") {
    payload.saveChatHistory = patch.saveChatHistory;
  }
  if (patch.appearanceTheme) {
    payload.appearanceTheme = patch.appearanceTheme;
  }
  if (patch.accentColor) {
    payload.accentColor = patch.accentColor;
  }
  if (typeof patch.useRingEmblem === "boolean") {
    payload.useRingEmblem = patch.useRingEmblem;
  }

  try {
    await updateDoc(ref, payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export function subscribeToUserThreads(
  uid: string,
  onUpdate: (threads: ConversationThread[]) => void
): () => void {
  const path = `users/${uid}/threads`;
  const q = query(collection(db, "users", uid, "threads"), where("ownerId", "==", uid));

  return onSnapshot(
    q,
    (snapshot) => {
      const items: ConversationThread[] = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          title: String(data.title || "New Chat"),
          updatedAtMs: toMillis(data.updatedAt),
        };
      });
      items.sort((a, b) => b.updatedAtMs - a.updatedAtMs);
      onUpdate(items);
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export function subscribeToThreadMessages(
  uid: string,
  threadId: string,
  onUpdate: (messages: ChatMessage[]) => void
): () => void {
  const path = `users/${uid}/threads/${threadId}/messages`;
  const q = query(
    collection(db, "users", uid, "threads", threadId, "messages"),
    where("ownerId", "==", uid)
  );

  return onSnapshot(
    q,
    (snapshot) => {
      const items = snapshot.docs.map((d) => {
        const data = d.data();
        return {
          id: d.id,
          role: (data.role === "assistant" ? "assistant" : "user") as
            | "user"
            | "assistant",
          content: String(data.content || ""),
          timestamp: String(data.timestampLabel || ""),
          createdAtMs: toMillis(data.createdAt),
        };
      });
      items.sort((a, b) => a.createdAtMs - b.createdAtMs);
      onUpdate(
        items.map(({ id, role, content, timestamp }) => ({
          id,
          role,
          content,
          timestamp,
        }))
      );
    },
    (error) => {
      handleFirestoreError(error, OperationType.LIST, path);
    }
  );
}

export async function createUserThread(
  uid: string,
  threadId: string,
  title: string
): Promise<void> {
  const path = `users/${uid}/threads/${threadId}`;
  const cleanTitle = title.trim().slice(0, 120) || "New Chat";
  try {
    await setDoc(doc(db, "users", uid, "threads", threadId), {
      id: threadId,
      ownerId: uid,
      title: cleanTitle,
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, path);
  }
}

export async function updateThreadTitle(
  uid: string,
  threadId: string,
  title: string
): Promise<void> {
  const path = `users/${uid}/threads/${threadId}`;
  const cleanTitle = title.trim().slice(0, 120) || "New Chat";
  try {
    await updateDoc(doc(db, "users", uid, "threads", threadId), {
      title: cleanTitle,
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, path);
  }
}

export async function addMessageToThread(params: {
  uid: string;
  threadId: string;
  messageId: string;
  role: "user" | "assistant";
  content: string;
  timestampLabel: string;
}): Promise<void> {
  const path = `users/${params.uid}/threads/${params.threadId}/messages/${params.messageId}`;
  const cleanContent = params.content.trim().slice(0, 16000);
  if (!cleanContent) return;

  try {
    const batch = writeBatch(db);
    const msgRef = doc(
      db,
      "users",
      params.uid,
      "threads",
      params.threadId,
      "messages",
      params.messageId
    );
    const threadRef = doc(db, "users", params.uid, "threads", params.threadId);

    batch.set(msgRef, {
      id: params.messageId,
      ownerId: params.uid,
      threadId: params.threadId,
      role: params.role,
      content: cleanContent,
      timestampLabel: params.timestampLabel.slice(0, 32),
      createdAt: serverTimestamp(),
    });
    batch.update(threadRef, {
      updatedAt: serverTimestamp(),
    });

    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function deleteUserThread(
  uid: string,
  threadId: string
): Promise<void> {
  const path = `users/${uid}/threads/${threadId}`;
  try {
    const msgsQuery = query(
      collection(db, "users", uid, "threads", threadId, "messages"),
      where("ownerId", "==", uid)
    );
    const msgsSnap = await getDocs(msgsQuery);
    const batch = writeBatch(db);
    msgsSnap.docs.forEach((d) => batch.delete(d.ref));
    batch.delete(doc(db, "users", uid, "threads", threadId));
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function clearAllUserThreads(uid: string): Promise<void> {
  const path = `users/${uid}/threads`;
  try {
    const threadsQuery = query(
      collection(db, "users", uid, "threads"),
      where("ownerId", "==", uid)
    );
    const snap = await getDocs(threadsQuery);
    for (const threadDoc of snap.docs) {
      await deleteUserThread(uid, threadDoc.id);
    }
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function deleteMessageDoc(
  uid: string,
  threadId: string,
  messageId: string
): Promise<void> {
  const path = `users/${uid}/threads/${threadId}/messages/${messageId}`;
  try {
    await deleteDoc(
      doc(db, "users", uid, "threads", threadId, "messages", messageId)
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

// ── Personal Cloud Storage Subcollections (Spark-bounded, zero secrets) ─────

const CLOUD_LIST_PAGE_LIMIT = 50;

export interface CloudPreferenceRecord {
  id: string;
  ownerId: string;
  category: string;
  valueJson: string;
  updatedAtMs: number;
  version: number;
}

export interface CloudMemoryRecord {
  id: string;
  ownerId: string;
  category: LocalMemoryItem["category"];
  content: string;
  pinned: boolean;
  source: LocalMemoryItem["source"];
  updatedAtMs: number;
  version: number;
}

export interface CloudInstructionRecord {
  id: string;
  ownerId: string;
  personaTone: string;
  responseStyle: string;
  alwaysFollowRules: string;
  avoidRules: string;
  includeInChat: boolean;
  includeInVoice: boolean;
  updatedAtMs: number;
  version: number;
}

export interface CloudVoiceSettingRecord {
  id: string;
  ownerId: string;
  providerId: string;
  voiceOptionId: string;
  speechRate: number;
  fallbackToDevice: boolean;
  preferNativeVoiceModeAudio: boolean;
  updatedAtMs: number;
  version: number;
}

export async function listUserThreadsOnce(
  uid: string,
  maxItems = CLOUD_LIST_PAGE_LIMIT
): Promise<ConversationThread[]> {
  const path = `users/${uid}/threads`;
  try {
    const q = query(
      collection(db, "users", uid, "threads"),
      where("ownerId", "==", uid),
      limit(Math.min(Math.max(maxItems, 1), 100))
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          title: String(data.title || "New Chat"),
          updatedAtMs: toMillis(data.updatedAt),
        };
      })
      .sort((a, b) => b.updatedAtMs - a.updatedAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function listThreadMessagesOnce(
  uid: string,
  threadId: string,
  maxItems = 100
): Promise<Array<ChatMessage & { createdAtMs: number }>> {
  const path = `users/${uid}/threads/${threadId}/messages`;
  try {
    const q = query(
      collection(db, "users", uid, "threads", threadId, "messages"),
      where("ownerId", "==", uid),
      limit(Math.min(Math.max(maxItems, 1), 200))
    );
    const snap = await getDocs(q);
    return snap.docs
      .map((d) => {
        const data = d.data();
        return {
          id: d.id,
          role: (data.role === "assistant" ? "assistant" : "user") as
            | "user"
            | "assistant",
          content: String(data.content || ""),
          timestamp: String(data.timestampLabel || ""),
          createdAtMs: toMillis(data.createdAt),
        };
      })
      .sort((a, b) => a.createdAtMs - b.createdAtMs);
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function upsertUserMemoryDoc(
  uid: string,
  item: LocalMemoryItem,
  version = 1
): Promise<void> {
  const cleanContent = item.content.trim().slice(0, 500);
  if (!cleanContent || containsSensitiveSecretOrPii(cleanContent)) {
    throw new Error("Sensitive credentials or empty entries cannot be synced to cloud memory.");
  }
  const path = `users/${uid}/memory/${item.id}`;
  try {
    await setDoc(doc(db, "users", uid, "memory", item.id), {
      id: item.id,
      ownerId: uid,
      category: item.category,
      content: cleanContent,
      pinned: Boolean(item.pinned),
      source: item.source === "auto_suggested" ? "auto_suggested" : "explicit",
      updatedAtMs: Number(item.updatedAtMs) || Date.now(),
      version: Math.max(1, Math.floor(version)),
      createdAt: serverTimestamp(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listUserMemoriesFromCloud(
  uid: string,
  maxItems = CLOUD_LIST_PAGE_LIMIT
): Promise<CloudMemoryRecord[]> {
  const path = `users/${uid}/memory`;
  try {
    const q = query(
      collection(db, "users", uid, "memory"),
      where("ownerId", "==", uid),
      limit(Math.min(Math.max(maxItems, 1), 100))
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        category: (data.category || "note") as LocalMemoryItem["category"],
        content: String(data.content || "").slice(0, 500),
        pinned: Boolean(data.pinned),
        source: data.source === "auto_suggested" ? "auto_suggested" : "explicit",
        updatedAtMs: Number(data.updatedAtMs) || toMillis(data.updatedAt),
        version: Number(data.version) || 1,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function deleteUserMemoryDoc(
  uid: string,
  memoryId: string
): Promise<void> {
  const path = `users/${uid}/memory/${memoryId}`;
  try {
    await deleteDoc(doc(db, "users", uid, "memory", memoryId));
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, path);
  }
}

export async function upsertUserPreferenceDoc(
  uid: string,
  pref: CloudPreferenceRecord
): Promise<void> {
  if (containsSensitiveSecretOrPii(pref.valueJson)) {
    throw new Error("Sensitive secrets cannot be synced in user preferences.");
  }
  const path = `users/${uid}/preferences/${pref.id}`;
  try {
    await setDoc(doc(db, "users", uid, "preferences", pref.id), {
      id: pref.id,
      ownerId: uid,
      category: pref.category.slice(0, 64),
      valueJson: pref.valueJson.slice(0, 4000),
      updatedAtMs: Number(pref.updatedAtMs) || Date.now(),
      version: Math.max(1, Math.floor(pref.version || 1)),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listUserPreferencesFromCloud(
  uid: string,
  maxItems = CLOUD_LIST_PAGE_LIMIT
): Promise<CloudPreferenceRecord[]> {
  const path = `users/${uid}/preferences`;
  try {
    const q = query(
      collection(db, "users", uid, "preferences"),
      where("ownerId", "==", uid),
      limit(Math.min(Math.max(maxItems, 1), 100))
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        category: String(data.category || "general"),
        valueJson: String(data.valueJson || "{}"),
        updatedAtMs: Number(data.updatedAtMs) || toMillis(data.updatedAt),
        version: Number(data.version) || 1,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function upsertUserInstructionsDoc(
  uid: string,
  profile: CustomInstructionsProfile,
  version = 1
): Promise<void> {
  const fields = [
    profile.personaTone,
    profile.responseStyle,
    profile.alwaysFollowRules,
    profile.avoidRules,
  ];
  if (fields.some((f) => containsSensitiveSecretOrPii(String(f || "")))) {
    throw new Error("Sensitive secrets cannot be synced in custom instructions.");
  }
  const id = "default";
  const path = `users/${uid}/instructions/${id}`;
  try {
    await setDoc(doc(db, "users", uid, "instructions", id), {
      id,
      ownerId: uid,
      personaTone: String(profile.personaTone || "").slice(0, 240),
      responseStyle: String(profile.responseStyle || "").slice(0, 800),
      alwaysFollowRules: String(profile.alwaysFollowRules || "").slice(0, 1500),
      avoidRules: String(profile.avoidRules || "").slice(0, 800),
      includeInChat: Boolean(profile.includeInChat),
      includeInVoice: Boolean(profile.includeInVoice),
      updatedAtMs: Number(profile.updatedAtMs) || Date.now(),
      version: Math.max(1, Math.floor(version)),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function getUserInstructionsFromCloud(
  uid: string
): Promise<CloudInstructionRecord | null> {
  const path = `users/${uid}/instructions/default`;
  try {
    const snap = await getDoc(doc(db, "users", uid, "instructions", "default"));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      id: snap.id,
      ownerId: String(data.ownerId || uid),
      personaTone: String(data.personaTone || ""),
      responseStyle: String(data.responseStyle || ""),
      alwaysFollowRules: String(data.alwaysFollowRules || ""),
      avoidRules: String(data.avoidRules || ""),
      includeInChat: Boolean(data.includeInChat),
      includeInVoice: Boolean(data.includeInVoice),
      updatedAtMs: Number(data.updatedAtMs) || toMillis(data.updatedAt),
      version: Number(data.version) || 1,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function upsertUserVoiceSettingDoc(
  uid: string,
  voice: VoiceApiSettings,
  version = 1
): Promise<void> {
  const id = "default";
  const path = `users/${uid}/voice_settings/${id}`;
  try {
    await setDoc(doc(db, "users", uid, "voice_settings", id), {
      id,
      ownerId: uid,
      providerId: String(voice.providerId || "device").slice(0, 64),
      voiceOptionId: String(voice.voiceOptionId || "default").slice(0, 128),
      speechRate: Math.min(Math.max(Number(voice.speechRate) || 1.0, 0.5), 2.0),
      fallbackToDevice: Boolean(voice.fallbackToDevice),
      preferNativeVoiceModeAudio: Boolean(voice.preferNativeVoiceModeAudio),
      updatedAtMs: Date.now(),
      version: Math.max(1, Math.floor(version)),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function getUserVoiceSettingFromCloud(
  uid: string
): Promise<CloudVoiceSettingRecord | null> {
  const path = `users/${uid}/voice_settings/default`;
  try {
    const snap = await getDoc(doc(db, "users", uid, "voice_settings", "default"));
    if (!snap.exists()) return null;
    const data = snap.data();
    return {
      id: snap.id,
      ownerId: String(data.ownerId || uid),
      providerId: String(data.providerId || "device"),
      voiceOptionId: String(data.voiceOptionId || "default"),
      speechRate: Number(data.speechRate) || 1.0,
      fallbackToDevice: Boolean(data.fallbackToDevice),
      preferNativeVoiceModeAudio: Boolean(data.preferNativeVoiceModeAudio),
      updatedAtMs: Number(data.updatedAtMs) || toMillis(data.updatedAt),
      version: Number(data.version) || 1,
    };
  } catch (error) {
    handleFirestoreError(error, OperationType.GET, path);
  }
}

export async function upsertUserAutomationDoc(
  uid: string,
  automation: UserAutomationRecord
): Promise<void> {
  const path = `users/${uid}/automations/${automation.id}`;
  try {
    await setDoc(doc(db, "users", uid, "automations", automation.id), {
      id: automation.id,
      ownerId: uid,
      name: automation.name.trim().slice(0, 120),
      trigger: automation.trigger.trim().slice(0, 240),
      actionSummary: automation.actionSummary.trim().slice(0, 500),
      enabled: Boolean(automation.enabled),
      createdAtMs: Number(automation.createdAtMs) || Date.now(),
      updatedAtMs: Number(automation.updatedAtMs) || Date.now(),
      version: Math.max(1, Math.floor(automation.version || 1)),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listUserAutomationsFromCloud(
  uid: string,
  maxItems = CLOUD_LIST_PAGE_LIMIT
): Promise<UserAutomationRecord[]> {
  const path = `users/${uid}/automations`;
  try {
    const q = query(
      collection(db, "users", uid, "automations"),
      where("ownerId", "==", uid),
      limit(Math.min(Math.max(maxItems, 1), 100))
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        name: String(data.name || ""),
        trigger: String(data.trigger || ""),
        actionSummary: String(data.actionSummary || ""),
        enabled: Boolean(data.enabled),
        createdAtMs: Number(data.createdAtMs) || toMillis(data.updatedAt),
        updatedAtMs: Number(data.updatedAtMs) || toMillis(data.updatedAt),
        version: Number(data.version) || 1,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

export async function upsertUserDocumentMetadata(
  uid: string,
  record: CloudDocumentMetadataRecord
): Promise<void> {
  const path = `users/${uid}/documents/${record.id}`;
  try {
    const payload: Record<string, unknown> = {
      id: record.id,
      ownerId: uid,
      name: record.name.trim().slice(0, 180),
      mimeType: record.mimeType.trim().slice(0, 120),
      sizeBytes: Math.max(0, Math.floor(record.sizeBytes)),
      kind: record.kind,
      storageBackend: "local_only",
      retentionDays: Math.min(Math.max(Math.floor(record.retentionDays), 30), 90),
      createdAtMs: Number(record.createdAtMs) || Date.now(),
      expiresAtMs: Number(record.expiresAtMs),
      updatedAtMs: Number(record.updatedAtMs) || Date.now(),
      version: Math.max(1, Math.floor(record.version || 1)),
      cleanupStatus: record.cleanupStatus,
      updatedAt: serverTimestamp(),
    };
    if (record.sha256) {
      payload.sha256 = record.sha256.slice(0, 64);
    }
    await setDoc(doc(db, "users", uid, "documents", record.id), payload);
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, path);
  }
}

export async function listUserDocumentsFromCloud(
  uid: string,
  maxItems = CLOUD_LIST_PAGE_LIMIT
): Promise<CloudDocumentMetadataRecord[]> {
  const path = `users/${uid}/documents`;
  try {
    const q = query(
      collection(db, "users", uid, "documents"),
      where("ownerId", "==", uid),
      limit(Math.min(Math.max(maxItems, 1), 100))
    );
    const snap = await getDocs(q);
    return snap.docs.map((d) => {
      const data = d.data();
      return {
        id: d.id,
        ownerId: String(data.ownerId || uid),
        name: String(data.name || ""),
        mimeType: String(data.mimeType || "application/octet-stream"),
        sizeBytes: Number(data.sizeBytes) || 0,
        kind: (data.kind || "document") as CloudDocumentMetadataRecord["kind"],
        storageBackend: "local_only",
        retentionDays: Number(data.retentionDays) || 60,
        createdAtMs: Number(data.createdAtMs) || toMillis(data.updatedAt),
        expiresAtMs: Number(data.expiresAtMs) || 0,
        updatedAtMs: Number(data.updatedAtMs) || toMillis(data.updatedAt),
        version: Number(data.version) || 1,
        cleanupStatus: (data.cleanupStatus || "active") as CloudDocumentMetadataRecord["cleanupStatus"],
        sha256: typeof data.sha256 === "string" ? data.sha256 : undefined,
      };
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.LIST, path);
  }
}

