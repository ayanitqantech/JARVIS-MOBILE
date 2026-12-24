import fs from "node:fs";
import path from "node:path";
import { getApp, getApps, initializeApp, type App } from "firebase-admin/app";
import { getFirestore, type Firestore } from "firebase-admin/firestore";
import { getStorage } from "firebase-admin/storage";

export interface ResolvedFirebaseAdminConfig {
  projectId: string;
  firestoreDatabaseId: string;
  storageBucket: string;
}

/**
 * Loads non-secret Firebase identifiers from environment variables or
 * `firebase-applet-config.json`. Never embeds service account private keys;
 * relies strictly on Application Default Credentials (ADC).
 */
export function resolveFirebaseAdminConfig(): ResolvedFirebaseAdminConfig {
  let fileConfig: {
    projectId?: string;
    firestoreDatabaseId?: string;
    storageBucket?: string;
  } = {};

  const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
  if (fs.existsSync(configPath)) {
    try {
      fileConfig = JSON.parse(fs.readFileSync(configPath, "utf8")) as typeof fileConfig;
    } catch {
      fileConfig = {};
    }
  }

  const projectId = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    fileConfig.projectId ||
    ""
  ).trim();

  const firestoreDatabaseId = (
    process.env.FIRESTORE_DATABASE_ID ||
    fileConfig.firestoreDatabaseId ||
    ""
  ).trim();

  const storageBucket = (
    process.env.FIREBASE_STORAGE_BUCKET ||
    fileConfig.storageBucket ||
    ""
  ).trim();

  if (!projectId || projectId === "remixed-project-id") {
    throw new Error(
      "Firebase projectId is missing or unconfigured. Provide FIREBASE_PROJECT_ID or firebase-applet-config.json."
    );
  }

  return {
    projectId,
    firestoreDatabaseId:
      firestoreDatabaseId === "remixed-firestore-database-id" ? "" : firestoreDatabaseId,
    storageBucket,
  };
}

let cachedApp: App | null = null;
let cachedDb: Firestore | null = null;

export function getFirebaseAdminApp(): App {
  if (cachedApp) return cachedApp;
  const cfg = resolveFirebaseAdminConfig();
  cachedApp = getApps().length
    ? getApp()
    : initializeApp({
        projectId: cfg.projectId,
        ...(cfg.storageBucket ? { storageBucket: cfg.storageBucket } : {}),
      });
  return cachedApp;
}

/**
 * Returns the Firestore Admin instance targeting the configured named database ID.
 * Always passes `firestoreDatabaseId` explicitly when non-empty and not `(default)`.
 */
export function getFirebaseAdminFirestore(): Firestore {
  if (cachedDb) return cachedDb;
  const cfg = resolveFirebaseAdminConfig();
  const app = getFirebaseAdminApp();
  cachedDb =
    cfg.firestoreDatabaseId && cfg.firestoreDatabaseId !== "(default)"
      ? getFirestore(app, cfg.firestoreDatabaseId)
      : getFirestore(app);
  return cachedDb;
}

/**
 * Returns a Firebase Cloud Storage bucket handle.
 * Cost note: Cloud Storage for Firebase requires the Blaze (pay-as-you-go) plan
 * even to stay within the no-cost usage quota in us-central1 / us-west1 / us-east1.
 */
export function getFirebaseAdminStorageBucket() {
  const cfg = resolveFirebaseAdminConfig();
  if (!cfg.storageBucket) {
    throw new Error(
      "FIREBASE_STORAGE_BUCKET is not configured. Cloud Storage requires a Blaze-enabled bucket."
    );
  }
  const app = getFirebaseAdminApp();
  return getStorage(app).bucket(cfg.storageBucket);
}

export function getConfiguredStorageBackendMode(): "memory" | "firestore" {
  const raw = (process.env.STORAGE_BACKEND || "").trim().toLowerCase();
  const isProd = (process.env.NODE_ENV || "").trim().toLowerCase() === "production";
  const allowInMemory =
    (process.env.ALLOW_IN_MEMORY_STORAGE || "").trim().toLowerCase() === "true";

  if (raw === "firestore") {
    return "firestore";
  }
  if (!raw) {
    if (isProd && !allowInMemory) {
      throw new Error(
        "Production startup refused: STORAGE_BACKEND must be set to 'firestore' (or set ALLOW_IN_MEMORY_STORAGE=true explicitly for ephemeral single-node deployments)."
      );
    }
    return "memory";
  }
  if (raw === "memory") {
    if (isProd && !allowInMemory) {
      throw new Error(
        "Production startup refused: STORAGE_BACKEND=memory is disallowed without explicit ALLOW_IN_MEMORY_STORAGE=true."
      );
    }
    return "memory";
  }
  throw new Error(
    `Invalid STORAGE_BACKEND value "${raw}". Expected "firestore" or "memory".`
  );
}

export function getConfiguredUploadBinaryBackendMode(): "local_sandbox" | "firebase_storage" {
  const raw = (process.env.UPLOAD_STORAGE_BACKEND || "").trim().toLowerCase();
  const isProd = (process.env.NODE_ENV || "").trim().toLowerCase() === "production";
  const allowLocalSandbox =
    (process.env.ALLOW_LOCAL_SANDBOX_UPLOADS || "").trim().toLowerCase() === "true";

  if (raw === "firebase_storage") {
    return "firebase_storage";
  }
  if (!raw || raw === "local_sandbox") {
    if (isProd && !allowLocalSandbox) {
      throw new Error(
        "Production startup refused: UPLOAD_STORAGE_BACKEND must be set to 'firebase_storage' for durable binary persistence (or set ALLOW_LOCAL_SANDBOX_UPLOADS=true explicitly for ephemeral single-node deployments)."
      );
    }
    return "local_sandbox";
  }
  throw new Error(
    `Invalid UPLOAD_STORAGE_BACKEND value "${raw}". Expected "local_sandbox" or "firebase_storage".`
  );
}
