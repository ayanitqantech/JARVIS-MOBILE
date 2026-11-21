import { getApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth, type DecodedIdToken } from "firebase-admin/auth";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

function loadProjectId(): string {
  const configPath = path.resolve(__dirname, "../../firebase-applet-config.json");
  const raw = fs.readFileSync(configPath, "utf8");
  const parsed = JSON.parse(raw) as { projectId?: string };
  if (!parsed.projectId || parsed.projectId === "remixed-project-id") {
    throw new Error("Firebase projectId is not provisioned in firebase-applet-config.json.");
  }
  return parsed.projectId;
}

function getFirebaseAdminAuth() {
  const projectId = loadProjectId();
  const app = getApps().length ? getApp() : initializeApp({ projectId });
  return getAuth(app);
}

export class AuthVerificationError extends Error {
  readonly code: string;

  constructor(message: string, code: string) {
    super(message);
    this.name = "AuthVerificationError";
    this.code = code;
  }
}

export async function verifyBearerIdToken(
  authorizationHeader: string | undefined
): Promise<DecodedIdToken> {
  if (!authorizationHeader || !authorizationHeader.startsWith("Bearer ")) {
    throw new AuthVerificationError(
      "Missing or invalid Authorization Bearer token.",
      "MISSING_BEARER_TOKEN"
    );
  }
  const token = authorizationHeader.slice("Bearer ".length).trim();
  if (!token) {
    throw new AuthVerificationError(
      "Empty Firebase ID token.",
      "EMPTY_ID_TOKEN"
    );
  }

  try {
    const adminAuth = getFirebaseAdminAuth();
    const decoded = await adminAuth.verifyIdToken(token);
    const isAnonymous = decoded.firebase?.sign_in_provider === "anonymous";
    if (!isAnonymous && !decoded.email_verified) {
      throw new AuthVerificationError(
        "Email verification is required before accessing JARVIS.",
        "EMAIL_NOT_VERIFIED"
      );
    }
    return decoded;
  } catch (err) {
    if (err instanceof AuthVerificationError) {
      throw err;
    }
    const firebaseCode =
      typeof err === "object" && err !== null && "code" in err
        ? String((err as { code?: unknown }).code)
        : "INVALID_ID_TOKEN";
    const message =
      firebaseCode === "auth/id-token-expired"
        ? "Your session token expired. Please refresh or sign in again."
        : err instanceof Error
          ? err.message
          : "Authentication required to access JARVIS.";
    throw new AuthVerificationError(message, firebaseCode);
  }
}
