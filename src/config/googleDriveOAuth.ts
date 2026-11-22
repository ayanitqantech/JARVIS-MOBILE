/**
 * Standalone Google Drive OAuth configuration.
 * Decoupled from firebase-applet-config.json so Google Drive OAuth setup
 * never overwrites Firebase project or Firestore database settings.
 */
export const GOOGLE_DRIVE_OAUTH_SCOPE =
  "https://www.googleapis.com/auth/drive.file";

const envClientId =
  typeof import.meta !== "undefined" &&
  import.meta.env &&
  typeof import.meta.env.VITE_GOOGLE_DRIVE_OAUTH_CLIENT_ID === "string"
    ? import.meta.env.VITE_GOOGLE_DRIVE_OAUTH_CLIENT_ID.trim()
    : "";

export const GOOGLE_DRIVE_OAUTH_CLIENT_ID: string =
  envClientId ||
  "373643710388-t31hab3rtsgt1f56atho980a7oh6t333.apps.googleusercontent.com";
