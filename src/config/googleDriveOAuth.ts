import { isNativeIos } from "../services/platform/devicePlatform";

/**
 * Standalone Google Drive OAuth configuration.
 * Decoupled from firebase-applet-config.json so Google Drive OAuth setup
 * never overwrites Firebase project or Firestore database settings.
 */
export const GOOGLE_DRIVE_OAUTH_SCOPE =
  "https://www.googleapis.com/auth/drive.file";

const envWebClientId =
  typeof import.meta !== "undefined" &&
  import.meta.env &&
  typeof import.meta.env.VITE_GOOGLE_DRIVE_OAUTH_CLIENT_ID === "string"
    ? import.meta.env.VITE_GOOGLE_DRIVE_OAUTH_CLIENT_ID.trim()
    : "";

const envIosClientId =
  typeof import.meta !== "undefined" &&
  import.meta.env &&
  typeof import.meta.env.VITE_GOOGLE_DRIVE_IOS_OAUTH_CLIENT_ID === "string"
    ? import.meta.env.VITE_GOOGLE_DRIVE_IOS_OAUTH_CLIENT_ID.trim()
    : "";

export const GOOGLE_DRIVE_OAUTH_CLIENT_ID: string =
  envWebClientId ||
  "373643710388-t31hab3rtsgt1f56atho980a7oh6t333.apps.googleusercontent.com";

export const GOOGLE_DRIVE_IOS_OAUTH_CLIENT_ID: string = envIosClientId;

export function getActiveGoogleDriveOAuthClientId(): string {
  if (isNativeIos()) {
    return GOOGLE_DRIVE_IOS_OAUTH_CLIENT_ID;
  }
  return GOOGLE_DRIVE_OAUTH_CLIENT_ID;
}
