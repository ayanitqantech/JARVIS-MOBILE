import type { FirestoreClientLike, PlatformRepositories } from "./repositories";
import {
  getConfiguredStorageBackendMode,
  getConfiguredUploadBinaryBackendMode,
  getFirebaseAdminFirestore,
} from "./firebaseAdmin";
import {
  FirestoreConfigRepository,
  FirestoreNotificationRepository,
  FirestoreQuotaRepository,
  FirestoreRewardRepository,
  FirestoreUploadRepository,
} from "./firestoreRepositories";
import { FirebaseStorageBinaryStore, LocalSandboxBinaryStore } from "./binaryStores";

/**
 * Builds durable Firestore-backed repositories from a Firestore Admin client.
 * Binary uploads default to `local_sandbox` unless `UPLOAD_STORAGE_BACKEND=firebase_storage`
 * is explicitly configured (because Cloud Storage requires a Blaze-enabled bucket).
 */
export function createFirestorePlatformRepositories(
  db: FirestoreClientLike,
  options?: { binaryBackend?: "local_sandbox" | "firebase_storage" }
): PlatformRepositories {
  const binaryMode = options?.binaryBackend || getConfiguredUploadBinaryBackendMode();
  return {
    mode: "firestore",
    config: new FirestoreConfigRepository(db),
    quota: new FirestoreQuotaRepository(db),
    rewards: new FirestoreRewardRepository(db),
    uploads: new FirestoreUploadRepository(db),
    binaryStore:
      binaryMode === "firebase_storage"
        ? new FirebaseStorageBinaryStore()
        : new LocalSandboxBinaryStore(),
    notifications: new FirestoreNotificationRepository(db),
  };
}

let cachedRepositories: PlatformRepositories | null = null;

/**
 * Returns configured platform repositories when `STORAGE_BACKEND=firestore`,
 * or `null` when running in Spark/local `STORAGE_BACKEND=memory` mode.
 */
export function getConfiguredPlatformRepositories(): PlatformRepositories | null {
  if (cachedRepositories) return cachedRepositories;
  if (getConfiguredStorageBackendMode() !== "firestore") {
    return null;
  }
  const db = getFirebaseAdminFirestore() as unknown as FirestoreClientLike;
  cachedRepositories = createFirestorePlatformRepositories(db);
  return cachedRepositories;
}
