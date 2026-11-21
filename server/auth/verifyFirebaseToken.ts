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

export async function verifyBearerIdToken(
  authorizationHeader: string | undefined
): Promise<DecodedIdToken> {
  if (!authorizationHeader || !authorizationHeader.startsWith("Bearer ")) {
    throw new Error("Missing or invalid Authorization Bearer token.");
  }
  const token = authorizationHeader.slice("Bearer ".length).trim();
  if (!token) {
    throw new Error("Empty Firebase ID token.");
  }

  const adminAuth = getFirebaseAdminAuth();
  const decoded = await adminAuth.verifyIdToken(token);
  const isAnonymous = decoded.firebase?.sign_in_provider === "anonymous";
  if (!isAnonymous && !decoded.email_verified) {
    throw new Error("Email verification is required before accessing JARVIS.");
  }
  return decoded;
}
