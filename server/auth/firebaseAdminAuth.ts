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

export function getFirebaseAdminAuth() {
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

export const OFFICIAL_OWNER_UID = "sm5n8s1P24Q33sosr2tLVR0fEVv2";
export const OFFICIAL_OWNER_EMAIL = "ajmainadil2000@gmail.com";

function parseConfiguredAdminUids(): Set<string> {
  const out = new Set<string>();
  for (const raw of (process.env.ADMIN_UIDS || "").split(",")) {
    const trimmed = raw.trim();
    if (trimmed) out.add(trimmed);
  }
  return out;
}

/**
 * Checks whether a cryptographically verified Firebase caller holds admin privileges.
 * Admin access ALWAYS requires non-anonymous auth and email_verified === true.
 * Email alone never grants privileges; Owner must match both UID and lowercase email.
 */
export function isAdminFirebaseCaller(
  caller: VerifiedFirebaseCaller | null | undefined
): boolean {
  if (!caller || !caller.uid || caller.isAnonymous || caller.emailVerified !== true) {
    return false;
  }
  if (
    caller.uid === OFFICIAL_OWNER_UID &&
    caller.email.trim().toLowerCase() === OFFICIAL_OWNER_EMAIL
  ) {
    return true;
  }
  const configuredAdminUids = parseConfiguredAdminUids();
  if (configuredAdminUids.has(caller.uid)) {
    return true;
  }
  return false;
}

export async function requireAdminFirebaseUser(
  req: AuthenticatedRequest,
  res: Response,
  next: NextFunction
): Promise<void> {
  await requireAuthorizedFirebaseUser(req, res, () => {
    if (!isAdminFirebaseCaller(req.authUser)) {
      res.status(403).json({
        error: "Administrator privileges with a verified email account are required.",
        errorType: "auth",
      });
      return;
    }
    next();
  });
}

/**
 * Optional auth helper for public endpoints (such as config reads) that want to
 * tailor non-secret admin metadata when a valid Bearer token is presented.
 */
export async function attachOptionalFirebaseUser(
  req: AuthenticatedRequest,
  _res: Response,
  next: NextFunction
): Promise<void> {
  const authHeader = req.headers.authorization || "";
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const idToken = match?.[1]?.trim();
  if (!idToken) {
    next();
    return;
  }
  try {
    const decoded = await getFirebaseAdminAuth().verifyIdToken(idToken);
    const signInProvider = decoded.firebase?.sign_in_provider || "";
    req.authUser = {
      uid: decoded.uid,
      email: decoded.email || "",
      isAnonymous: signInProvider === "anonymous",
      emailVerified: decoded.email_verified === true,
    };
  } catch {
    // Public endpoint remains accessible without exposing token validation internals.
  }
  next();
}


