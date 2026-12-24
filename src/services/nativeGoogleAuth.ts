import { Capacitor, registerPlugin } from "@capacitor/core";

export interface NativeGoogleAuthResult {
  idToken: string;
  email?: string;
  displayName?: string;
}

interface JarvisGoogleAuthPlugin {
  signIn(): Promise<NativeGoogleAuthResult>;
  signOut(): Promise<void>;
}

const JarvisGoogleAuth =
  registerPlugin<JarvisGoogleAuthPlugin>("JarvisGoogleAuth");

export function isNativeMobilePlatform(): boolean {
  try {
    return Capacitor.isNativePlatform();
  } catch {
    return false;
  }
}

export function isNativeGoogleAuthPluginAvailable(): boolean {
  try {
    return (
      Capacitor.isNativePlatform() &&
      Capacitor.isPluginAvailable("JarvisGoogleAuth")
    );
  } catch {
    return false;
  }
}

/**
 * Triggers native Google Sign-In (Android Credential Manager / SignInClient bridge)
 * returning a Google ID token for Firebase `signInWithCredential` / `linkWithCredential`.
 * Avoids unreliable Firebase popup windows inside Android WebView.
 */
export async function requestNativeGoogleIdToken(): Promise<string> {
  if (!isNativeGoogleAuthPluginAvailable()) {
    throw Object.assign(
      new Error(
        "Native Google Sign-In is not configured in this APK build yet. Add android/app/google-services.json, register your SHA-1/SHA-256 fingerprints in Firebase Console, and wire the native JarvisGoogleAuth plugin (Credential Manager) before building the release APK. You can sign in with Email/Password or Guest mode meanwhile."
      ),
      { code: "jarvis/native-google-auth-unconfigured" }
    );
  }

  const result = await JarvisGoogleAuth.signIn();
  if (!result?.idToken || typeof result.idToken !== "string") {
    throw Object.assign(
      new Error("Google sign-in did not return a valid identity token."),
      { code: "auth/invalid-credential" }
    );
  }
  return result.idToken;
}

export async function signOutNativeGoogle(): Promise<void> {
  if (!isNativeGoogleAuthPluginAvailable()) return;
  try {
    await JarvisGoogleAuth.signOut();
  } catch {
    // Non-fatal native sign-out cleanup
  }
}
