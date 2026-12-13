import { registerPlugin } from "@capacitor/core";
import type {
  ChatAttachment,
  ChatMessage,
  GeneratedMediaItem,
  ImageAspectRatio,
} from "../types/jarvis";
import { extractDataUrlParts } from "./fileProcessor";
import { byteLengthUtf8, getImageFileSettings } from "./localAccountStore";
import { isNativeIos, isNativeMobile } from "./platform/devicePlatform";

interface MediaSaverPluginInterface {
  saveToGallery(options: {
    base64Data: string;
    mimeType: string;
    fileName: string;
  }): Promise<{
    saved: boolean;
    uri?: string;
    fileName?: string;
    location?: string;
    platform?: string;
  }>;
  shareImage(options: {
    base64Data: string;
    mimeType: string;
    fileName: string;
    title?: string;
  }): Promise<{
    shared: boolean;
    fileName?: string;
  }>;
  shareFile(options: {
    content?: string;
    base64Data?: string;
    mimeType?: string;
    fileName: string;
    title?: string;
  }): Promise<{
    shared: boolean;
    completed?: boolean;
  }>;
}

export const MediaSaver = registerPlugin<MediaSaverPluginInterface>("MediaSaver");

const DB_NAME = "jarvis_media_vault_v1";
const DB_VERSION = 1;
const STORE_MEDIA = "generated_media";
const STORE_ATTACHMENTS = "chat_attachments";
const STORE_THREAD_STATE = "thread_image_state";

const MAX_UID_MEDIA_BYTES = 12 * 1024 * 1024; // 12 MB cap per UID
const MAX_UID_ATTACHMENT_ITEMS = 24;
const MAX_UID_ATTACHMENT_BYTES = 10 * 1024 * 1024;

export interface PersistedGeneratedMedia extends GeneratedMediaItem {
  uid: string;
}

export interface PersistedAttachmentRecord {
  id: string;
  uid: string;
  threadId: string;
  messageId: string;
  name: string;
  mimeType: string;
  sizeBytes: number;
  base64Data: string;
  previewDataUrl: string;
  createdAtMs: number;
}

export interface ThreadImageInteractionState {
  uid: string;
  threadId: string;
  lastInteractionId?: string;
  lastMediaId?: string;
  lastModelId?: string;
  updatedAtMs: number;
}

// Fast in-memory mirrors per UID for synchronous storage reporting & fallback
const memMediaByUid = new Map<string, PersistedGeneratedMedia[]>();
const memAttachmentsByUid = new Map<string, PersistedAttachmentRecord[]>();
const memThreadStateByKey = new Map<string, ThreadImageInteractionState>();
const hydratedUids = new Set<string>();

function threadKey(uid: string, threadId: string): string {
  return `${uid}::${threadId}`;
}

function hasIndexedDb(): boolean {
  return typeof indexedDB !== "undefined" && indexedDB !== null;
}

function openMediaDb(): Promise<IDBDatabase | null> {
  if (!hasIndexedDb()) return Promise.resolve(null);
  return new Promise((resolve) => {
    try {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(STORE_MEDIA)) {
          const s = db.createObjectStore(STORE_MEDIA, { keyPath: "id" });
          s.createIndex("by_uid", "uid", { unique: false });
          s.createIndex("by_thread", ["uid", "threadId"], { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_ATTACHMENTS)) {
          const s = db.createObjectStore(STORE_ATTACHMENTS, { keyPath: "id" });
          s.createIndex("by_uid", "uid", { unique: false });
          s.createIndex("by_thread", ["uid", "threadId"], { unique: false });
        }
        if (!db.objectStoreNames.contains(STORE_THREAD_STATE)) {
          const s = db.createObjectStore(STORE_THREAD_STATE, {
            keyPath: ["uid", "threadId"],
          });
          s.createIndex("by_uid", "uid", { unique: false });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

async function idbGetAllByUid<T>(
  storeName: string,
  uid: string
): Promise<T[]> {
  const db = await openMediaDb();
  if (!db) return [];
  return await new Promise((resolve) => {
    try {
      const tx = db.transaction(storeName, "readonly");
      const store = tx.objectStore(storeName);
      const idx = store.index("by_uid");
      const req = idx.getAll(IDBKeyRange.only(uid));
      req.onsuccess = () =>
        resolve(Array.isArray(req.result) ? (req.result as T[]) : []);
      req.onerror = () => resolve([]);
      tx.oncomplete = () => db.close();
    } catch {
      db.close();
      resolve([]);
    }
  });
}

async function idbPutRecord(storeName: string, record: unknown): Promise<void> {
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).put(record);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

async function idbDeleteKey(
  storeName: string,
  key: IDBValidKey
): Promise<void> {
  const db = await openMediaDb();
  if (!db) return;
  await new Promise<void>((resolve) => {
    try {
      const tx = db.transaction(storeName, "readwrite");
      tx.objectStore(storeName).delete(key);
      tx.oncomplete = () => {
        db.close();
        resolve();
      };
      tx.onerror = () => {
        db.close();
        resolve();
      };
    } catch {
      db.close();
      resolve();
    }
  });
}

export async function ensureUidMediaHydrated(uid: string): Promise<void> {
  if (!uid || hydratedUids.has(uid)) return;
  hydratedUids.add(uid);

  const [mediaItems, attItems, threadStates] = await Promise.all([
    idbGetAllByUid<PersistedGeneratedMedia>(STORE_MEDIA, uid),
    idbGetAllByUid<PersistedAttachmentRecord>(STORE_ATTACHMENTS, uid),
    idbGetAllByUid<ThreadImageInteractionState>(STORE_THREAD_STATE, uid),
  ]);

  if (mediaItems.length > 0) {
    const existing = memMediaByUid.get(uid) || [];
    const mergedMap = new Map<string, PersistedGeneratedMedia>();
    for (const item of [...existing, ...mediaItems]) {
      mergedMap.set(item.id, item);
    }
    const merged = Array.from(mergedMap.values()).sort(
      (a, b) => b.createdAtMs - a.createdAtMs
    );
    memMediaByUid.set(uid, merged);
  }

  if (attItems.length > 0) {
    const existing = memAttachmentsByUid.get(uid) || [];
    const mergedMap = new Map<string, PersistedAttachmentRecord>();
    for (const item of [...existing, ...attItems]) {
      mergedMap.set(item.id, item);
    }
    const merged = Array.from(mergedMap.values()).sort(
      (a, b) => b.createdAtMs - a.createdAtMs
    );
    memAttachmentsByUid.set(uid, merged);
  }

  for (const state of threadStates) {
    const k = threadKey(uid, state.threadId);
    if (!memThreadStateByKey.has(k)) {
      memThreadStateByKey.set(k, state);
    }
  }
}

export async function saveGeneratedMediaRecord(
  uid: string,
  item: GeneratedMediaItem
): Promise<GeneratedMediaItem[]> {
  await ensureUidMediaHydrated(uid);
  const maxItems = getImageFileSettings(uid).maxTempMediaItems;
  const current = memMediaByUid.get(uid) || [];
  const record: PersistedGeneratedMedia = { ...item, uid };

  const next: PersistedGeneratedMedia[] = [
    record,
    ...current.filter((m) => m.id !== item.id),
  ];

  const evictedIds: string[] = [];
  while (next.length > maxItems) {
    const popped = next.pop();
    if (popped) evictedIds.push(popped.id);
  }

  let totalBytes = next.reduce((acc, m) => acc + byteLengthUtf8(m.dataUrl), 0);
  while (next.length > 1 && totalBytes > MAX_UID_MEDIA_BYTES) {
    const popped = next.pop();
    if (popped) evictedIds.push(popped.id);
    totalBytes = next.reduce((acc, m) => acc + byteLengthUtf8(m.dataUrl), 0);
  }

  memMediaByUid.set(uid, next);
  await idbPutRecord(STORE_MEDIA, record);
  for (const evId of evictedIds) {
    await idbDeleteKey(STORE_MEDIA, evId);
  }

  if (item.threadId) {
    await saveThreadImageInteractionState(uid, item.threadId, {
      lastInteractionId: item.interactionId,
      lastMediaId: item.id,
      lastModelId: item.modelId,
    });
  }

  return next;
}

export function listGeneratedMediaSync(uid: string): PersistedGeneratedMedia[] {
  return memMediaByUid.get(uid) || [];
}

export async function listGeneratedMedia(
  uid: string
): Promise<PersistedGeneratedMedia[]> {
  await ensureUidMediaHydrated(uid);
  return memMediaByUid.get(uid) || [];
}

export async function getGeneratedMediaById(
  uid: string,
  mediaId: string
): Promise<PersistedGeneratedMedia | null> {
  await ensureUidMediaHydrated(uid);
  return (memMediaByUid.get(uid) || []).find((m) => m.id === mediaId) || null;
}

export async function getLatestThreadGeneratedMedia(
  uid: string,
  threadId: string
): Promise<PersistedGeneratedMedia | null> {
  await ensureUidMediaHydrated(uid);
  const state = memThreadStateByKey.get(threadKey(uid, threadId));
  const list = memMediaByUid.get(uid) || [];
  if (state?.lastMediaId) {
    const found = list.find(
      (m) => m.id === state.lastMediaId && m.uid === uid
    );
    if (found) return found;
  }
  return list.find((m) => m.threadId === threadId && m.uid === uid) || null;
}

export async function saveThreadImageInteractionState(
  uid: string,
  threadId: string,
  patch: Partial<Omit<ThreadImageInteractionState, "uid" | "threadId">>
): Promise<ThreadImageInteractionState> {
  await ensureUidMediaHydrated(uid);
  const k = threadKey(uid, threadId);
  const prev = memThreadStateByKey.get(k) || {
    uid,
    threadId,
    updatedAtMs: Date.now(),
  };
  const next: ThreadImageInteractionState = {
    ...prev,
    ...patch,
    uid,
    threadId,
    updatedAtMs: Date.now(),
  };
  memThreadStateByKey.set(k, next);
  await idbPutRecord(STORE_THREAD_STATE, next);
  return next;
}

export async function getThreadImageInteractionState(
  uid: string,
  threadId: string
): Promise<ThreadImageInteractionState | null> {
  await ensureUidMediaHydrated(uid);
  return memThreadStateByKey.get(threadKey(uid, threadId)) || null;
}

export async function saveChatAttachmentsForMessage(params: {
  uid: string;
  threadId: string;
  messageId: string;
  attachments: ChatAttachment[];
}): Promise<void> {
  const { uid, threadId, messageId, attachments } = params;
  const images = attachments.filter(
    (a) => a.kind === "image" && a.base64Data
  );
  if (images.length === 0) return;

  await ensureUidMediaHydrated(uid);
  let list = [...(memAttachmentsByUid.get(uid) || [])];
  const now = Date.now();
  const inserted: PersistedAttachmentRecord[] = [];

  for (const att of images) {
    const preview =
      att.previewDataUrl || `data:${att.mimeType};base64,${att.base64Data}`;
    const rec: PersistedAttachmentRecord = {
      id: att.storageId || att.id,
      uid,
      threadId,
      messageId,
      name: att.name,
      mimeType: att.mimeType,
      sizeBytes: att.sizeBytes,
      base64Data: att.base64Data || "",
      previewDataUrl: preview,
      createdAtMs: now,
    };
    list = [rec, ...list.filter((r) => r.id !== rec.id)];
    inserted.push(rec);
  }

  const evictedIds: string[] = [];
  while (list.length > MAX_UID_ATTACHMENT_ITEMS) {
    const popped = list.pop();
    if (popped) evictedIds.push(popped.id);
  }

  let totalBytes = list.reduce(
    (acc, r) => acc + byteLengthUtf8(r.base64Data),
    0
  );
  while (list.length > 1 && totalBytes > MAX_UID_ATTACHMENT_BYTES) {
    const popped = list.pop();
    if (popped) evictedIds.push(popped.id);
    totalBytes = list.reduce(
      (acc, r) => acc + byteLengthUtf8(r.base64Data),
      0
    );
  }

  memAttachmentsByUid.set(uid, list);
  for (const rec of inserted) {
    await idbPutRecord(STORE_ATTACHMENTS, rec);
  }
  for (const evId of evictedIds) {
    await idbDeleteKey(STORE_ATTACHMENTS, evId);
  }
}

export async function getAttachmentRecordById(
  uid: string,
  attachmentId: string
): Promise<PersistedAttachmentRecord | null> {
  await ensureUidMediaHydrated(uid);
  return (
    (memAttachmentsByUid.get(uid) || []).find((a) => a.id === attachmentId) ||
    null
  );
}

export async function hydrateThreadMessagesMedia(
  uid: string,
  threadId: string,
  messages: ChatMessage[]
): Promise<ChatMessage[]> {
  await ensureUidMediaHydrated(uid);
  const mediaList = (memMediaByUid.get(uid) || []).filter(
    (m) => m.threadId === threadId
  );
  const attList = (memAttachmentsByUid.get(uid) || []).filter(
    (a) => a.threadId === threadId
  );

  if (mediaList.length === 0 && attList.length === 0) {
    return messages;
  }

  const mediaByMessageId = new Map<string, PersistedGeneratedMedia>();
  const mediaById = new Map<string, PersistedGeneratedMedia>();
  for (const m of mediaList) {
    mediaById.set(m.id, m);
    if (m.messageId) mediaByMessageId.set(m.messageId, m);
  }

  const attsByMessageId = new Map<string, PersistedAttachmentRecord[]>();
  for (const a of attList) {
    const arr = attsByMessageId.get(a.messageId) || [];
    arr.push(a);
    attsByMessageId.set(a.messageId, arr);
  }

  return messages.map((msg) => {
    let next = msg;

    if (msg.role === "assistant" && !msg.generatedImage) {
      const matchedMedia = mediaByMessageId.get(msg.id);
      if (matchedMedia) {
        next = {
          ...next,
          generatedImage: {
            id: matchedMedia.id,
            mimeType: matchedMedia.mimeType,
            dataUrl: matchedMedia.dataUrl,
            promptSummary: matchedMedia.promptSummary,
            slotUsed: matchedMedia.slotId,
            modelId: matchedMedia.modelId,
            interactionId: matchedMedia.interactionId,
            mode: matchedMedia.mode,
            aspectRatio: matchedMedia.aspectRatio as ImageAspectRatio | undefined,
          },
        };
      }
    }

    if (msg.role === "user" && (!msg.attachments || msg.attachments.length === 0)) {
      const matchedAtts = attsByMessageId.get(msg.id);
      if (matchedAtts && matchedAtts.length > 0) {
        next = {
          ...next,
          attachments: matchedAtts.map((a) => ({
            id: a.id,
            kind: "image" as const,
            name: a.name,
            mimeType: a.mimeType,
            sizeBytes: a.sizeBytes,
            previewDataUrl: a.previewDataUrl,
            base64Data: a.base64Data,
            storageId: a.id,
          })),
        };
      }
    } else if (msg.role === "user" && msg.attachments && msg.attachments.length > 0) {
      const hydratedAtts = msg.attachments.map((att) => {
        if (att.kind !== "image" || (att.base64Data && att.previewDataUrl)) {
          return att;
        }
        const rec = attList.find((a) => a.id === (att.storageId || att.id));
        if (!rec) return att;
        return {
          ...att,
          base64Data: att.base64Data || rec.base64Data,
          previewDataUrl: att.previewDataUrl || rec.previewDataUrl,
          storageId: rec.id,
        };
      });
      next = { ...next, attachments: hydratedAtts };
    }

    return next;
  });
}

export async function clearUidMediaStore(uid: string): Promise<void> {
  const mediaToDelete = (memMediaByUid.get(uid) || []).map((m) => m.id);
  const attsToDelete = (memAttachmentsByUid.get(uid) || []).map((a) => a.id);

  memMediaByUid.delete(uid);
  memAttachmentsByUid.delete(uid);

  const threadKeysToDelete: string[] = [];
  for (const [k, v] of memThreadStateByKey.entries()) {
    if (v.uid === uid) {
      threadKeysToDelete.push(k);
      await idbDeleteKey(STORE_THREAD_STATE, [uid, v.threadId]);
    }
  }
  threadKeysToDelete.forEach((k) => memThreadStateByKey.delete(k));

  for (const id of mediaToDelete) {
    await idbDeleteKey(STORE_MEDIA, id);
  }
  for (const id of attsToDelete) {
    await idbDeleteKey(STORE_ATTACHMENTS, id);
  }
  hydratedUids.delete(uid);
}

export async function deleteThreadMedia(
  uid: string,
  threadId: string
): Promise<void> {
  await ensureUidMediaHydrated(uid);
  const mediaList = memMediaByUid.get(uid) || [];
  const toDeleteMedia = mediaList.filter((m) => m.threadId === threadId);
  memMediaByUid.set(
    uid,
    mediaList.filter((m) => m.threadId !== threadId)
  );
  for (const m of toDeleteMedia) {
    await idbDeleteKey(STORE_MEDIA, m.id);
  }

  const attList = memAttachmentsByUid.get(uid) || [];
  const toDeleteAtts = attList.filter((a) => a.threadId === threadId);
  memAttachmentsByUid.set(
    uid,
    attList.filter((a) => a.threadId !== threadId)
  );
  for (const a of toDeleteAtts) {
    await idbDeleteKey(STORE_ATTACHMENTS, a.id);
  }

  memThreadStateByKey.delete(threadKey(uid, threadId));
  await idbDeleteKey(STORE_THREAD_STATE, [uid, threadId]);
}

export function clearAllInMemoryMediaCache(): void {
  memMediaByUid.clear();
  memAttachmentsByUid.clear();
  memThreadStateByKey.clear();
  hydratedUids.clear();
}

export function getMediaStoreUsageSync(uid: string): {
  mediaCount: number;
  mediaBytes: number;
  attachmentCount: number;
  attachmentBytes: number;
} {
  const media = memMediaByUid.get(uid) || [];
  const atts = memAttachmentsByUid.get(uid) || [];
  return {
    mediaCount: media.length,
    mediaBytes: media.reduce((s, m) => s + byteLengthUtf8(m.dataUrl), 0),
    attachmentCount: atts.length,
    attachmentBytes: atts.reduce(
      (s, a) => s + byteLengthUtf8(a.base64Data),
      0
    ),
  };
}

function dataUrlToBlob(dataUrl: string, fallbackMime: string): Blob {
  const { mimeType, base64Data } = extractDataUrlParts(dataUrl);
  const mime = mimeType || fallbackMime || "image/png";
  const binary = atob(base64Data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mime });
}

function extensionForMime(mimeType: string): string {
  if (mimeType.includes("jpeg") || mimeType.includes("jpg")) return "jpg";
  if (mimeType.includes("webp")) return "webp";
  return "png";
}

export function saveImageToDevice(params: {
  id: string;
  dataUrl: string;
  mimeType: string;
}): { ok: boolean; fileName: string } {
  const ext = extensionForMime(params.mimeType);
  const fileName = `jarvis-${params.id}.${ext}`;
  const blob = dataUrlToBlob(params.dataUrl, params.mimeType);
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement("a");
    a.href = url;
    a.download = fileName;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    return { ok: true, fileName };
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }
}

export async function saveImageToGalleryOrShare(params: {
  id: string;
  dataUrl: string;
  mimeType: string;
  promptSummary?: string;
}): Promise<{
  ok: boolean;
  method: "android_mediastore" | "ios_photos" | "web_share" | "download_fallback";
  message: string;
}> {
  const ext = extensionForMime(params.mimeType);
  const fileName = `jarvis-${params.id}.${ext}`;

  if (isNativeMobile()) {
    const onIos = isNativeIos();
    try {
      const parts = extractDataUrlParts(params.dataUrl);
      const res = await MediaSaver.saveToGallery({
        base64Data: parts.base64Data,
        mimeType: parts.mimeType || params.mimeType || "image/png",
        fileName,
      });
      return {
        ok: Boolean(res?.saved ?? true),
        method: onIos ? "ios_photos" : "android_mediastore",
        message: onIos
          ? `Saved ${res?.fileName || fileName} to your Photo Library.`
          : `Saved ${res?.fileName || fileName} to ${
              res?.location || "Pictures/JARVIS"
            }.`,
      };
    } catch (err) {
      throw new Error(
        err instanceof Error
          ? err.message
          : onIos
            ? "Unable to save image to iOS Photo Library."
            : "Unable to save image to Android Gallery."
      );
    }
  }

  const blob = dataUrlToBlob(params.dataUrl, params.mimeType);

  if (
    typeof navigator !== "undefined" &&
    typeof File !== "undefined" &&
    typeof navigator.share === "function"
  ) {
    const file = new File([blob], fileName, { type: blob.type });
    const shareData: ShareData = {
      title: "JARVIS Image",
      text: params.promptSummary || "Generated with JARVIS",
      files: [file],
    };
    const canShareFiles =
      typeof navigator.canShare === "function"
        ? navigator.canShare(shareData)
        : false;
    if (canShareFiles) {
      try {
        await navigator.share(shareData);
        return {
          ok: true,
          method: "web_share",
          message: "Opened device share sheet — select Save to Gallery/Photos.",
        };
      } catch (err) {
        if (err instanceof DOMException && err.name === "AbortError") {
          return {
            ok: false,
            method: "web_share",
            message: "Gallery share sheet cancelled.",
          };
        }
      }
    }
  }

  saveImageToDevice(params);
  return {
    ok: true,
    method: "download_fallback",
    message: `Saved ${fileName} to your device Downloads folder.`,
  };
}

export async function shareGeneratedImage(params: {
  id: string;
  dataUrl: string;
  mimeType: string;
  promptSummary?: string;
}): Promise<{ ok: boolean; message: string }> {
  const ext = extensionForMime(params.mimeType);
  const fileName = `jarvis-${params.id}.${ext}`;

  if (isNativeMobile()) {
    const onIos = isNativeIos();
    const parts = extractDataUrlParts(params.dataUrl);
    await MediaSaver.shareImage({
      base64Data: parts.base64Data,
      mimeType: parts.mimeType || params.mimeType || "image/png",
      fileName,
      title: params.promptSummary || "Share JARVIS Image",
    });
    return {
      ok: true,
      message: `Opened ${onIos ? "iOS" : "Android"} share sheet for ${fileName}.`,
    };
  }

  const res = await saveImageToGalleryOrShare(params);
  return { ok: res.ok, message: res.message };
}
