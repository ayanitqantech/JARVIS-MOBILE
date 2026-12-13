import { registerPlugin } from "@capacitor/core";
import {
  getActiveGoogleDriveOAuthClientId,
  GOOGLE_DRIVE_IOS_OAUTH_CLIENT_ID,
  GOOGLE_DRIVE_OAUTH_CLIENT_ID,
  GOOGLE_DRIVE_OAUTH_SCOPE,
} from "../../config/googleDriveOAuth";
import { isNativeIos } from "../platform/devicePlatform";

interface NativeGoogleDriveOAuthPlugin {
  authorizeGoogleDrive(options: {
    clientId: string;
    scope?: string;
  }): Promise<{
    accessToken: string;
    expiresIn?: number;
    tokenType?: string;
    scope?: string;
  }>;
}

const NativeGoogleDriveOAuth =
  registerPlugin<NativeGoogleDriveOAuthPlugin>("GoogleDriveOAuth");

const DRIVE_FILE_SCOPE = GOOGLE_DRIVE_OAUTH_SCOPE;
const GSI_SCRIPT_SRC = "https://accounts.google.com/gsi/client";

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GoogleTokenClient {
  requestAccessToken: (overrideConfig?: { prompt?: string }) => void;
}

interface GoogleAccountsOAuth2 {
  initTokenClient: (config: {
    client_id: string;
    scope: string;
    callback: (response: GoogleTokenResponse) => void;
    error_callback?: (error: { type?: string; message?: string }) => void;
  }) => GoogleTokenClient;
  revoke: (token: string, done?: () => void) => void;
}

// Strictly in-memory OAuth access token (never written to localStorage or Firestore)
let inMemoryToken: string | null = null;
let inMemoryExpiresAtMs = 0;
let boundFirebaseUid: string | null = null;
let gsiLoadPromise: Promise<void> | null = null;

function getGoogleOAuth2Api(): GoogleAccountsOAuth2 | null {
  if (typeof window === "undefined") return null;
  const g = (
    window as unknown as {
      google?: { accounts?: { oauth2?: GoogleAccountsOAuth2 } };
    }
  ).google;
  return g?.accounts?.oauth2 || null;
}

async function ensureGsiLoaded(): Promise<GoogleAccountsOAuth2> {
  const existing = getGoogleOAuth2Api();
  if (existing) return existing;

  if (typeof document === "undefined") {
    throw new Error(
      "Google Drive authorization UI requires an interactive browser or Android WebView session."
    );
  }

  if (!gsiLoadPromise) {
    gsiLoadPromise = new Promise<void>((resolve, reject) => {
      const script = document.createElement("script");
      script.src = GSI_SCRIPT_SRC;
      script.async = true;
      script.defer = true;
      script.onload = () => resolve();
      script.onerror = () =>
        reject(
          new Error(
            "Unable to load Google Identity Services. Check network connectivity or use Personal PC / Local Encrypted Backup."
          )
        );
      document.head.appendChild(script);
    });
  }

  await gsiLoadPromise;
  const loaded = getGoogleOAuth2Api();
  if (!loaded) {
    throw new Error("Google Identity Services OAuth client did not initialize.");
  }
  return loaded;
}

export function bindGoogleDriveSessionToUid(uid: string | null): void {
  if (boundFirebaseUid !== uid) {
    clearGoogleDriveToken();
    boundFirebaseUid = uid;
  }
}

export function clearGoogleDriveToken(): void {
  const tokenToRevoke = inMemoryToken;
  inMemoryToken = null;
  inMemoryExpiresAtMs = 0;

  if (tokenToRevoke) {
    const oauth2 = getGoogleOAuth2Api();
    try {
      oauth2?.revoke(tokenToRevoke);
    } catch {
      // ignore revocation cleanup error
    }
  }
}

export function getGoogleDriveConnectionState(uid: string): {
  connected: boolean;
  hasClientId: boolean;
  expiresAtMs: number | null;
} {
  if (boundFirebaseUid !== uid) {
    clearGoogleDriveToken();
    boundFirebaseUid = uid;
  }
  const valid =
    Boolean(inMemoryToken) && Date.now() < inMemoryExpiresAtMs - 15_000;
  if (!valid && inMemoryToken) {
    inMemoryToken = null;
    inMemoryExpiresAtMs = 0;
  }
  return {
    connected: valid,
    hasClientId: Boolean(getActiveGoogleDriveOAuthClientId()),
    expiresAtMs: valid ? inMemoryExpiresAtMs : null,
  };
}

export function getValidGoogleDriveToken(uid: string): string | null {
  if (boundFirebaseUid !== uid) return null;
  if (!inMemoryToken || Date.now() >= inMemoryExpiresAtMs - 15_000) {
    return null;
  }
  return inMemoryToken;
}

/**
 * Separate explicit Google Drive authorization flow (drive.file scope only).
 * Never alters Firebase Authentication user identity.
 */
export async function connectGoogleDriveExplicit(uid: string): Promise<string> {
  bindGoogleDriveSessionToUid(uid);

  const existing = getValidGoogleDriveToken(uid);
  if (existing) return existing;

  if (isNativeIos()) {
    if (!GOOGLE_DRIVE_IOS_OAUTH_CLIENT_ID) {
      throw new Error(
        "iOS Google Drive OAuth Client ID is not configured. Set VITE_GOOGLE_DRIVE_IOS_OAUTH_CLIENT_ID to an iOS OAuth client ID (and add its reversed scheme) or use Encrypted Local Backup (Save to Files / Personal PC)."
      );
    }
    const nativeRes = await NativeGoogleDriveOAuth.authorizeGoogleDrive({
      clientId: GOOGLE_DRIVE_IOS_OAUTH_CLIENT_ID,
      scope: DRIVE_FILE_SCOPE,
    });
    if (!nativeRes?.accessToken) {
      throw new Error("Google Drive iOS authorization did not return a token.");
    }
    const expiresSec = Math.max(Number(nativeRes.expiresIn) || 3500, 60);
    inMemoryToken = nativeRes.accessToken;
    inMemoryExpiresAtMs = Date.now() + expiresSec * 1000;
    boundFirebaseUid = uid;
    return nativeRes.accessToken;
  }

  if (!GOOGLE_DRIVE_OAUTH_CLIENT_ID) {
    throw new Error(
      "Google Drive OAuth Client ID is not configured in src/config/googleDriveOAuth.ts or VITE_GOOGLE_DRIVE_OAUTH_CLIENT_ID."
    );
  }

  const oauth2 = await ensureGsiLoaded();

  return await new Promise<string>((resolve, reject) => {
    const client = oauth2.initTokenClient({
      client_id: GOOGLE_DRIVE_OAUTH_CLIENT_ID,
      scope: DRIVE_FILE_SCOPE,
      callback: (response) => {
        if (response.error || !response.access_token) {
          reject(
            new Error(
              response.error_description ||
                response.error ||
                "Google Drive authorization was declined."
            )
          );
          return;
        }
        const expiresSec = Math.max(Number(response.expires_in) || 3600, 60);
        inMemoryToken = response.access_token;
        inMemoryExpiresAtMs = Date.now() + expiresSec * 1000;
        boundFirebaseUid = uid;
        resolve(response.access_token);
      },
      error_callback: (err) => {
        reject(
          new Error(
            err.message ||
              "Google Drive authorization popup was closed or blocked."
          )
        );
      },
    });

    client.requestAccessToken({ prompt: "consent" });
  });
}
