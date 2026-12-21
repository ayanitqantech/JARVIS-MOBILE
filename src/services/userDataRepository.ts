import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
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
  ConversationThread,
  ProviderId,
} from "../types/jarvis";
import { db, handleFirestoreError, OperationType } from "./firebaseClient";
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
