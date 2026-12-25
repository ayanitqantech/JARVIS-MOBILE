import { Capacitor } from "@capacitor/core";
import { initializeApp } from "firebase/app";
import {
  browserLocalPersistence,
  getAuth,
  indexedDBLocalPersistence,
  initializeAuth,
  type Auth,
} from "firebase/auth";
import { doc, getDocFromServer, getFirestore } from "firebase/firestore";
import firebaseConfig from "../../firebase-applet-config.json";

if (!firebaseConfig.projectId || !firebaseConfig.firestoreDatabaseId) {
  throw new Error(
    "Missing required projectId or firestoreDatabaseId in firebase-applet-config.json."
  );
}

export const app = initializeApp(firebaseConfig);
export const db = getFirestore(app, firebaseConfig.firestoreDatabaseId);

function createFirebaseAuth(): Auth {
  try {
    if (Capacitor.isNativePlatform()) {
      return initializeAuth(app, {
        persistence: [indexedDBLocalPersistence, browserLocalPersistence],
      });
    }
  } catch {
    // Fall back to existing Auth instance (e.g., HMR reload)
  }
  return getAuth(app);
}

export const auth = createFirebaseAuth();

export enum OperationType {
  CREATE = "create",
  UPDATE = "update",
  DELETE = "delete",
  LIST = "list",
  GET = "get",
  WRITE = "write",
}

export interface FirestoreErrorInfo {
  error: string;
  operationType: OperationType;
  path: string | null;
  authInfo: {
    emailVerified?: boolean | null;
    isAnonymous?: boolean | null;
  };
}

export function handleFirestoreError(
  error: unknown,
  operationType: OperationType,
  path: string | null
): never {
  const errorRecord =
    error && typeof error === "object" ? (error as { name?: unknown; code?: unknown }) : {};
  const code =
    typeof errorRecord.code === "string" && /^[a-z0-9._-]{1,64}$/i.test(errorRecord.code)
      ? errorRecord.code
      : undefined;
  const errorName =
    typeof errorRecord.name === "string" && /^[A-Za-z][A-Za-z0-9]{0,40}$/.test(errorRecord.name)
      ? errorRecord.name
      : "FirestoreError";
  const safePath = path
    ? path
        .split("/")
        .filter((segment) => segment.length > 0)
        .map((segment, index) => (index % 2 === 1 ? "[redacted]" : segment.replace(/[^A-Za-z0-9_-]/g, "_")))
        .join("/")
    : null;
  const errInfo: FirestoreErrorInfo = {
    // Firebase messages can contain document paths, email addresses, tokens,
    // and raw backend response details. Keep the stable code/name for support.
    error: code || errorName,
    authInfo: {
      emailVerified: auth.currentUser?.emailVerified,
      isAnonymous: auth.currentUser?.isAnonymous,
    },
    operationType,
    path: safePath,
  };
  console.error("Firestore Error: ", JSON.stringify(errInfo));
  throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
  try {
    await getDocFromServer(doc(db, "test", "connection"));
  } catch (error) {
    if (
      error instanceof Error &&
      error.message.includes("the client is offline")
    ) {
      console.error("Please check your Firebase configuration.");
    }
  }
}

void testConnection();
