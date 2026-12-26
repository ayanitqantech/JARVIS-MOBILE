import {
  EmailAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  deleteUser,
  linkWithCredential,
  linkWithPopup,
  onAuthStateChanged,
  sendPasswordResetEmail,
  signInAnonymously,
  signInWithCredential,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from "firebase/auth";
import type { AuthenticatedUser } from "../types/jarvis";
import { auth } from "./firebaseClient";
import {
  isNativeMobilePlatform,
  requestNativeGoogleIdToken,
  signOutNativeGoogle,
} from "./nativeGoogleAuth";

export const MIN_REGISTRATION_PASSWORD_LENGTH = 8;

export function isValidEmailAddress(email: string): boolean {
  const trimmed = (email || "").trim().toLowerCase();
  if (!trimmed || trimmed.length > 254) return false;
  return /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(trimmed);
}

export function validateRegistrationPassword(
  password: string,
  confirmPassword?: string
): string | null {
  if (password.length < MIN_REGISTRATION_PASSWORD_LENGTH) {
    return `Password must be at least ${MIN_REGISTRATION_PASSWORD_LENGTH} characters long.`;
  }
  if (confirmPassword !== undefined && password !== confirmPassword) {
    return "Passwords do not match.";
  }
  return null;
}

function toAuthenticatedUser(user: User | null): AuthenticatedUser | null {
  if (!user) return null;
  return {
    uid: user.uid,
    email: user.email || "",
    displayName:
      user.displayName ||
      (user.isAnonymous ? "Guest" : user.email?.split("@")[0] || "User"),
    emailVerified: user.emailVerified,
    isAnonymous: user.isAnonymous,
  };
}

export function formatAuthError(
  error: unknown,
  context: "anonymous" | "email" | "upgrade" | "google" = "email"
): string {
  const code =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: string }).code)
      : "";

  switch (code) {
    case "auth/invalid-email":
      return "Please enter a valid email address.";
    case "auth/user-not-found":
    case "auth/wrong-password":
      return "Incorrect email or password.";
    case "auth/invalid-credential":
      return context === "google" || context === "upgrade"
        ? "Google Sign-In credential could not be verified. Please try again."
        : "Incorrect email or password.";
    case "jarvis/google-no-credential":
      return error instanceof Error
        ? error.message
        : "No Google account is available on this device. Add a Google account in device settings and try again.";
    case "jarvis/google-auth-failed":
      return error instanceof Error
        ? error.message
        : "Google Sign-In failed. Please try again.";
    case "auth/email-already-in-use":
    case "auth/credential-already-in-use":
      return context === "upgrade"
        ? "This email or Google account is already linked to another JARVIS account. Use a different account to keep this guest session, or sign out to log in."
        : "An account with this email already exists.";
    case "auth/account-exists-with-different-credential":
      return "An account already exists with this email using a different sign-in method. Sign in with that method first to keep your data safe.";
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
      return "Google sign-in was cancelled before completing.";
    case "auth/popup-blocked":
      return "Sign-in popup was blocked by the browser. Please allow popups and try again.";
    case "auth/unauthorized-domain":
      return "This app domain is not yet authorized for Google Sign-In in Firebase Console (Authentication > Settings > Authorized domains).";
    case "auth/provider-already-linked":
      return "This guest account is already linked to a sign-in method.";
    case "auth/requires-recent-login":
      return "For security, please sign out and sign in again before completing this action.";
    case "auth/weak-password":
      return `Password must be at least ${MIN_REGISTRATION_PASSWORD_LENGTH} characters long.`;
    case "auth/too-many-requests":
      return "Too many attempts. Please wait a moment before trying again.";
    case "auth/network-request-failed":
      return "Network unavailable. Check your internet connection.";
    case "jarvis/native-google-auth-unconfigured":
      return error instanceof Error
        ? error.message
        : "Native Google Sign-In is not configured in this APK build yet.";
    case "auth/operation-not-allowed":
    case "auth/admin-restricted-operation":
      return context === "anonymous"
        ? "Guest mode (Anonymous sign-in) is not enabled yet in Firebase Console (Authentication > Sign-in method > Anonymous)."
        : context === "google"
          ? "Google Sign-In is not enabled yet in Firebase Console (Authentication > Sign-in method > Google)."
          : "Email/Password sign-in is not enabled yet in Firebase Console (Authentication > Sign-in method).";
    default:
      return error instanceof Error
        ? error.message
        : "Authentication failed. Please try again.";
  }
}

export function subscribeToAuthState(
  callback: (user: AuthenticatedUser | null) => void
): () => void {
  return onAuthStateChanged(auth, (firebaseUser) => {
    callback(toAuthenticatedUser(firebaseUser));
  });
}

export async function signInAsGuest(): Promise<AuthenticatedUser> {
  const credential = await signInAnonymously(auth);
  return toAuthenticatedUser(credential.user)!;
}

/**
 * Platform-aware Google Sign-In.
 * - On Web/Browser: uses Firebase OAuth popup with account selector.
 * - On Native Android/iOS (Capacitor): requests a native Google ID token and exchanges
 *   it via Firebase `signInWithCredential`, avoiding unreliable WebView popups.
 * Preserves the permanent Firebase UID as the internal account identifier.
 */
export async function signInWithGoogle(): Promise<AuthenticatedUser> {
  if (isNativeMobilePlatform()) {
    const idToken = await requestNativeGoogleIdToken();
    const credential = GoogleAuthProvider.credential(idToken);
    const userCredential = await signInWithCredential(auth, credential);
    return toAuthenticatedUser(userCredential.user)!;
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const credential = await signInWithPopup(auth, provider);
  return toAuthenticatedUser(credential.user)!;
}

/**
 * Upgrades an active anonymous guest session to Google Sign-In while preserving
 * the exact same Firebase UID, chat history, personalization, and settings.
 */
export async function upgradeGuestWithGoogle(): Promise<AuthenticatedUser> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.isAnonymous) {
    throw new Error("No active guest session found to upgrade.");
  }

  if (isNativeMobilePlatform()) {
    const idToken = await requestNativeGoogleIdToken();
    const credential = GoogleAuthProvider.credential(idToken);
    const linked = await linkWithCredential(currentUser, credential);
    return toAuthenticatedUser(linked.user)!;
  }

  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const linked = await linkWithPopup(currentUser, provider);
  return toAuthenticatedUser(linked.user)!;
}

/**
 * Registers a new Email/Password account.
 * Enforces email format validation and an 8-character minimum password for new accounts.
 * Email verification is completed via the 6-digit OTP flow (never auto-granted).
 */
export async function registerWithEmail(
  fullName: string,
  email: string,
  password: string
): Promise<AuthenticatedUser> {
  const cleanEmail = email.trim();
  if (!isValidEmailAddress(cleanEmail)) {
    throw Object.assign(new Error("Please enter a valid email address."), {
      code: "auth/invalid-email",
    });
  }
  const passwordError = validateRegistrationPassword(password);
  if (passwordError) {
    throw Object.assign(new Error(passwordError), {
      code: "auth/weak-password",
    });
  }

  const trimmedName = fullName.trim().slice(0, 80);
  const credential = await createUserWithEmailAndPassword(
    auth,
    cleanEmail,
    password
  );
  if (trimmedName) {
    await updateProfile(credential.user, { displayName: trimmedName });
  }

  return {
    uid: credential.user.uid,
    email: credential.user.email || cleanEmail,
    displayName: trimmedName || cleanEmail.split("@")[0] || "User",
    emailVerified: credential.user.emailVerified,
    isAnonymous: credential.user.isAnonymous,
  };
}

/**
 * Links an active guest account to Email/Password while preserving the exact same UID.
 * Enforces valid email format and 8-character minimum password for newly linked credentials.
 */
export async function upgradeGuestWithEmail(
  fullName: string,
  email: string,
  password: string
): Promise<AuthenticatedUser> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.isAnonymous) {
    throw new Error("No active guest session found to upgrade.");
  }

  const cleanEmail = email.trim();
  if (!isValidEmailAddress(cleanEmail)) {
    throw Object.assign(new Error("Please enter a valid email address."), {
      code: "auth/invalid-email",
    });
  }
  const passwordError = validateRegistrationPassword(password);
  if (passwordError) {
    throw Object.assign(new Error(passwordError), {
      code: "auth/weak-password",
    });
  }

  const trimmedName = fullName.trim().slice(0, 80);
  const credential = EmailAuthProvider.credential(cleanEmail, password);
  const linked = await linkWithCredential(currentUser, credential);
  if (trimmedName) {
    await updateProfile(linked.user, { displayName: trimmedName });
  }

  return {
    uid: linked.user.uid,
    email: linked.user.email || cleanEmail,
    displayName: trimmedName || cleanEmail.split("@")[0] || "User",
    emailVerified: linked.user.emailVerified,
    isAnonymous: linked.user.isAnonymous,
  };
}

/**
 * Signs in with Email/Password.
 * Intentionally does NOT impose the 8-character minimum on login so existing users
 * with shorter passwords are never locked out.
 */
export async function loginWithEmail(
  email: string,
  password: string
): Promise<AuthenticatedUser> {
  const cleanEmail = email.trim();
  if (!isValidEmailAddress(cleanEmail)) {
    throw Object.assign(new Error("Please enter a valid email address."), {
      code: "auth/invalid-email",
    });
  }
  const credential = await signInWithEmailAndPassword(auth, cleanEmail, password);
  return toAuthenticatedUser(credential.user)!;
}

/**
 * Requests a Firebase password reset email.
 * Callers should display a generic non-enumerating confirmation message.
 */
export async function sendPasswordReset(email: string): Promise<void> {
  const cleanEmail = email.trim();
  if (!isValidEmailAddress(cleanEmail)) {
    throw Object.assign(new Error("Please enter a valid email address."), {
      code: "auth/invalid-email",
    });
  }
  await sendPasswordResetEmail(auth, cleanEmail);
}

export async function refreshCurrentUser(): Promise<AuthenticatedUser | null> {
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  await auth.currentUser.getIdToken(true);
  return toAuthenticatedUser(auth.currentUser);
}

export type AuthorizedSessionStatus =
  | "authorized"
  | "offline_cached"
  | "reauth_required";

export interface AuthorizedSessionCheck {
  status: AuthorizedSessionStatus;
  reason?: string;
}

const REAUTH_ERROR_CODES = new Set([
  "auth/id-token-revoked",
  "auth/user-token-expired",
  "auth/user-disabled",
  "auth/invalid-user-token",
  "auth/user-not-found",
]);

export async function checkAuthorizedSessionState(
  expectedUid: string
): Promise<AuthorizedSessionCheck> {
  const currentUser = auth.currentUser;
  if (!currentUser || currentUser.uid !== expectedUid) {
    return { status: "reauth_required", reason: "Session ended. Please sign in again." };
  }

  try {
    await currentUser.getIdTokenResult();
    return { status: "authorized" };
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? String((err as { code?: string }).code)
        : "";
    if (REAUTH_ERROR_CODES.has(code)) {
      return {
        status: "reauth_required",
        reason: "Your login session expired or was revoked. Please sign in again.",
      };
    }
    const isOffline =
      code === "auth/network-request-failed" ||
      (typeof navigator !== "undefined" && navigator.onLine === false);
    if (isOffline) {
      return {
        status: "offline_cached",
        reason: "Offline mode: using cached account session and local storage.",
      };
    }
    // Transient network error: keep cached UID usable for local features rather than locking the user out
    return {
      status: "offline_cached",
      reason: "Unable to verify session with server right now; local data remains available.",
    };
  }
}

export async function ensureFreshAuthorizedToken(
  expectedUid: string
): Promise<boolean> {
  const res = await checkAuthorizedSessionState(expectedUid);
  return res.status === "authorized" || res.status === "offline_cached";
}

export async function updateUserDisplayName(name: string): Promise<void> {
  if (!auth.currentUser) return;
  const trimmed = name.trim().slice(0, 80);
  if (!trimmed) return;
  await updateProfile(auth.currentUser, { displayName: trimmed });
}

export async function logoutUser(): Promise<void> {
  await signOutNativeGoogle();
  await signOut(auth);
}

/**
 * Permanently deletes the currently authenticated Firebase Auth user.
 * Handles `auth/requires-recent-login` without throwing an unhandled error so
 * the caller can report partial deletion status accurately.
 */
export async function deleteCurrentAuthAccount(): Promise<{
  deleted: boolean;
  requiresRecentLogin: boolean;
  error?: string;
}> {
  const currentUser = auth.currentUser;
  if (!currentUser) {
    return {
      deleted: false,
      requiresRecentLogin: false,
      error: "No active authentication session found.",
    };
  }
  try {
    await deleteUser(currentUser);
    return { deleted: true, requiresRecentLogin: false };
  } catch (err) {
    const code =
      typeof err === "object" && err !== null && "code" in err
        ? String((err as { code?: string }).code)
        : "";
    if (code === "auth/requires-recent-login") {
      return {
        deleted: false,
        requiresRecentLogin: true,
        error:
          "Please sign out and sign in again to verify your identity before deleting the login record.",
      };
    }
    return {
      deleted: false,
      requiresRecentLogin: false,
      error: formatAuthError(err, "email"),
    };
  }
}

export async function getFreshIdToken(forceRefresh = false): Promise<string> {
  if (!auth.currentUser) {
    throw new Error("Please log in or continue as guest to use JARVIS.");
  }
  return await auth.currentUser.getIdToken(forceRefresh);
}
