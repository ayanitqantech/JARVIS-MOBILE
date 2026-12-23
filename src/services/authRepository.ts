import {
  EmailAuthProvider,
  GoogleAuthProvider,
  createUserWithEmailAndPassword,
  deleteUser,
  linkWithCredential,
  onAuthStateChanged,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInAnonymously,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from "firebase/auth";
import type { AuthenticatedUser } from "../types/jarvis";
import { auth } from "./firebaseClient";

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
    case "auth/invalid-credential":
      return "Incorrect email or password.";
    case "auth/email-already-in-use":
    case "auth/credential-already-in-use":
      return context === "upgrade"
        ? "This email is already linked to another account. Use a different email to save this guest session, or log out to sign in."
        : "An account with this email already exists.";
    case "auth/account-exists-with-different-credential":
      return "An account already exists with this email using a different sign-in method. Log in with that method first.";
    case "auth/popup-closed-by-user":
    case "auth/cancelled-popup-request":
      return "Google sign-in was cancelled before completing.";
    case "auth/popup-blocked":
      return "Sign-in popup was blocked by the browser. Please allow popups and try again.";
    case "auth/unauthorized-domain":
      return "This app domain is not yet authorized for Google Sign-In in Firebase Console (Authentication > Settings > Authorized domains).";
    case "auth/provider-already-linked":
      return "This guest account is already linked to an email address.";
    case "auth/requires-recent-login":
      return "For security, please sign out and sign in again before completing this action.";
    case "auth/weak-password":
      return "Password must be at least 6 characters long.";
    case "auth/too-many-requests":
      return "Too many attempts. Please wait a moment before trying again.";
    case "auth/network-request-failed":
      return "Network unavailable. Check your internet connection.";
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
 * Signs in using Google OAuth via Firebase Authentication popup.
 * Uses the permanent Firebase UID as the internal account identifier (never email).
 */
export async function signInWithGoogle(): Promise<AuthenticatedUser> {
  const provider = new GoogleAuthProvider();
  provider.setCustomParameters({ prompt: "select_account" });
  const credential = await signInWithPopup(auth, provider);
  return toAuthenticatedUser(credential.user)!;
}

export async function registerWithEmail(
  fullName: string,
  email: string,
  password: string
): Promise<AuthenticatedUser> {
  const trimmedName = fullName.trim().slice(0, 80);
  const credential = await createUserWithEmailAndPassword(
    auth,
    email.trim(),
    password
  );
  if (trimmedName) {
    await updateProfile(credential.user, { displayName: trimmedName });
  }
  await sendEmailVerification(credential.user);
  return {
    uid: credential.user.uid,
    email: credential.user.email || email.trim(),
    displayName: trimmedName || email.trim().split("@")[0] || "User",
    emailVerified: credential.user.emailVerified,
    isAnonymous: credential.user.isAnonymous,
  };
}

export async function upgradeGuestWithEmail(
  fullName: string,
  email: string,
  password: string
): Promise<AuthenticatedUser> {
  const currentUser = auth.currentUser;
  if (!currentUser || !currentUser.isAnonymous) {
    throw new Error("No active guest session found to upgrade.");
  }

  const trimmedName = fullName.trim().slice(0, 80);
  const credential = EmailAuthProvider.credential(email.trim(), password);
  const linked = await linkWithCredential(currentUser, credential);
  if (trimmedName) {
    await updateProfile(linked.user, { displayName: trimmedName });
  }
  await sendEmailVerification(linked.user);

  return {
    uid: linked.user.uid,
    email: linked.user.email || email.trim(),
    displayName: trimmedName || email.trim().split("@")[0] || "User",
    emailVerified: linked.user.emailVerified,
    isAnonymous: linked.user.isAnonymous,
  };
}

export async function loginWithEmail(
  email: string,
  password: string
): Promise<AuthenticatedUser> {
  const credential = await signInWithEmailAndPassword(
    auth,
    email.trim(),
    password
  );
  return toAuthenticatedUser(credential.user)!;
}

export async function sendPasswordReset(email: string): Promise<void> {
  await sendPasswordResetEmail(auth, email.trim());
}

export async function resendVerificationEmail(): Promise<void> {
  if (!auth.currentUser) {
    throw new Error("No active account session.");
  }
  await sendEmailVerification(auth.currentUser);
}

export async function refreshCurrentUser(): Promise<AuthenticatedUser | null> {
  if (!auth.currentUser) return null;
  await auth.currentUser.reload();
  if (auth.currentUser.emailVerified) {
    await auth.currentUser.getIdToken(true);
  }
  return toAuthenticatedUser(auth.currentUser);
}

export type AuthorizedSessionStatus =
  | "authorized"
  | "offline_cached"
  | "reauth_required"
  | "unverified";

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
  if (!currentUser.isAnonymous && !currentUser.emailVerified) {
    return {
      status: "unverified",
      reason: "Verify your email address to access your JARVIS account.",
    };
  }

  try {
    const tokenResult = await currentUser.getIdTokenResult();
    if (!currentUser.isAnonymous && tokenResult.claims.email_verified !== true) {
      const refreshed = await currentUser.getIdTokenResult(true);
      if (refreshed.claims.email_verified !== true) {
        return {
          status: "unverified",
          reason: "Email verification claim is not active yet.",
        };
      }
    }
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
