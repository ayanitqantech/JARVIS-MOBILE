import type { NextFunction, Request, Response } from "express";
import fs from "fs";
import path from "path";
import { getApp, getApps, initializeApp } from "firebase-admin/app";
import { getAuth } from "firebase-admin/auth";

export interface VerifiedFirebaseCaller {
  uid: string;
  email: string;
  isAnonymous: boolean;
  emailVerified: boolean;
}

export interface AuthenticatedRequest extends Request {
  authUser?: VerifiedFirebaseCaller;
}

function loadFirebaseProjectId(): string {
  const fromEnv = (
    process.env.FIREBASE_PROJECT_ID ||
    process.env.GOOGLE_CLOUD_PROJECT ||
    ""
  ).trim();
  if (fromEnv) return fromEnv;

  const configPath = path.resolve(process.cwd(), "firebase-applet-config.json");
  if (fs.existsSync(configPath)) {
    const raw = JSON.parse(fs.readFileSync(configPath, "utf8")) as {
      projectId?: string;
    };
    if (raw.projectId) {
      return raw.projectId.trim();
    }
  }
  throw new Error(
    "Missing Firebase projectId for server-side token verification."
  );
}

function getFirebaseAdminAuth() {
  const projectId = loadFirebaseProjectId();
  const app = getApps().length
    ? getApp()
    : initializeApp({ projectId });
  return getAuth(app);
}

export async function requireAuthorizedFirebaseUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const idToken = match?.[1]?.trim();

  if (!idToken) {
    res.status(401).json({
      error: "Authentication required. Please sign in to use JARVIS.",
      errorType: "auth",
    });
    return;
  }

  try {
    const decoded = await getFirebaseAdminAuth().verifyIdToken(idToken);
    const signInProvider = decoded.firebase?.sign_in_provider || "";
    const isAnonymous = signInProvider === "anonymous";
    const emailVerified = decoded.email_verified === true;

    if (!isAnonymous && !emailVerified) {
      res.status(403).json({
        error: "Please verify your email address before making AI requests.",
        errorType: "auth",
      });
      return;
    }

    req.authUser = {
      uid: decoded.uid,
      email: decoded.email || "",
      isAnonymous,
      emailVerified,
    };
    next();
  } catch (err) {
    const message =
      err instanceof Error && err.message.toLowerCase().includes("expired")
        ? "Your sign-in session expired. Please refresh or sign in again."
        : "Invalid authentication token. Please sign in again.";
    res.status(401).json({
      error: message,
      errorType: "auth",
    });
  }
}
