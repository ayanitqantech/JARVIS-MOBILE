import {
  ArrowLeft,
  CheckCircle2,
  Eye,
  EyeOff,
  Loader2,
  UserRound,
} from "lucide-react";
import { useState } from "react";
import {
  APP_NAME,
  APP_SUBTITLE,
  COMPANY_ATTRIBUTION,
} from "../constants/jarvisDefaults";
import {
  MIN_REGISTRATION_PASSWORD_LENGTH,
  formatAuthError,
  isValidEmailAddress,
  loginWithEmail,
  registerWithEmail,
  sendPasswordReset,
  signInAsGuest,
  signInWithGoogle,
  upgradeGuestWithEmail,
  upgradeGuestWithGoogle,
  validateRegistrationPassword,
} from "../services/authRepository";
import type { AuthenticatedUser, AuthScreen } from "../types/jarvis";
import { JarvisOrb } from "./JarvisOrb";

interface AuthFlowScreensProps {
  screen: AuthScreen | "upgrade";
  pendingUser: AuthenticatedUser | null;
  sessionNotice?: string | null;
  onNavigate: (next: AuthScreen) => void;
  onAuthenticated: (user: AuthenticatedUser) => void;
  onLogout: () => Promise<void>;
  onCancelUpgrade?: () => void;
  onOpenPrivacy?: () => void;
  onOpenTerms?: () => void;
}

export function AuthFlowScreens({
  screen,
  sessionNotice,
  onNavigate,
  onAuthenticated,
  onCancelUpgrade,
  onOpenPrivacy,
  onOpenTerms,
}: AuthFlowScreensProps) {
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [showConfirmPassword, setShowConfirmPassword] = useState(false);

  const [busy, setBusy] = useState(false);
  const [guestBusy, setGuestBusy] = useState(false);
  const [googleBusy, setGoogleBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const resetMessages = () => {
    setError(null);
    setNotice(null);
  };

  const handleContinueAsGuest = async () => {
    resetMessages();
    setGuestBusy(true);
    try {
      const guestUser = await signInAsGuest();
      onAuthenticated(guestUser);
    } catch (err) {
      setError(formatAuthError(err, "anonymous"));
    } finally {
      setGuestBusy(false);
    }
  };

  const handleContinueWithGoogle = async () => {
    resetMessages();
    setGoogleBusy(true);
    try {
      const googleUser =
        screen === "upgrade"
          ? await upgradeGuestWithGoogle()
          : await signInWithGoogle();
      onAuthenticated(googleUser);
    } catch (err) {
      setError(
        formatAuthError(err, screen === "upgrade" ? "upgrade" : "google")
      );
    } finally {
      setGoogleBusy(false);
    }
  };

  const handleSignUpOrUpgrade = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    if (!fullName.trim()) {
      setError("Please enter your name.");
      return;
    }
    if (!isValidEmailAddress(email)) {
      setError("Please enter a valid email address.");
      return;
    }
    const passwordErr = validateRegistrationPassword(password, confirmPassword);
    if (passwordErr) {
      setError(passwordErr);
      return;
    }

    setBusy(true);
    try {
      const user =
        screen === "upgrade"
          ? await upgradeGuestWithEmail(fullName, email, password)
          : await registerWithEmail(fullName, email, password);
      onAuthenticated(user);
    } catch (err) {
      setError(
        formatAuthError(err, screen === "upgrade" ? "upgrade" : "email")
      );
    } finally {
      setBusy(false);
    }
  };

  const handleLogin = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    if (!isValidEmailAddress(email)) {
      setError("Please enter a valid email address.");
      return;
    }
    if (!password) {
      setError("Please enter your password.");
      return;
    }
    setBusy(true);
    try {
      const user = await loginWithEmail(email, password);
      onAuthenticated(user);
    } catch (err) {
      setError(formatAuthError(err, "email"));
    } finally {
      setBusy(false);
    }
  };

  const handleForgotPassword = async (e: React.FormEvent) => {
    e.preventDefault();
    resetMessages();
    if (!isValidEmailAddress(email)) {
      setError("Please enter a valid email address.");
      return;
    }
    setBusy(true);
    try {
      await sendPasswordReset(email);
      setNotice(
        "If an account exists for that email address, a password reset link has been sent."
      );
    } catch (err) {
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: string }).code)
          : "";
      // Prevent email enumeration on password reset
      if (code === "auth/user-not-found") {
        setNotice(
          "If an account exists for that email address, a password reset link has been sent."
        );
      } else {
        setError(formatAuthError(err, "email"));
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full w-full overflow-y-auto overscroll-contain bg-[#F9FAFB] dark:bg-[#0F1115] px-5 sm:px-6 pt-[max(1.25rem,calc(0.5rem+var(--jarvis-safe-top)))] pb-[max(1.5rem,calc(0.75rem+var(--jarvis-safe-bottom)))] transition-colors">
      <div className="mx-auto flex min-h-full w-full max-w-[420px] flex-col justify-between gap-4">
      {screen === "welcome" && (
        <>
          <div className="pt-4 text-center">
            <h1 className="font-display text-4xl font-bold tracking-tight text-zinc-900 dark:text-white">
              {APP_NAME}
            </h1>
            <p className="mt-1.5 text-sm text-zinc-500 dark:text-zinc-400">
              {APP_SUBTITLE}
            </p>
          </div>

          <div className="my-6 flex flex-col items-center justify-center">
            <JarvisOrb mode="idle" size="lg" />
            <p className="mt-7 max-w-xs text-center text-sm leading-relaxed text-zinc-600 dark:text-zinc-300">
              Private conversations, personalized voice interaction, and secure multi-provider intelligence synced to your account.
            </p>
          </div>

          <div className="space-y-2.5">
            {(error || sessionNotice) && (
              <div className="rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/10 dark:text-rose-200">
                {error || sessionNotice}
              </div>
            )}

            <button
              type="button"
              disabled={guestBusy || googleBusy}
              onClick={handleContinueWithGoogle}
              className="flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-2xl border border-zinc-200 bg-white text-sm font-semibold text-zinc-900 hover:bg-zinc-50 disabled:opacity-60 dark:border-white/15 dark:bg-[#171a22] dark:text-white dark:hover:bg-[#1e222d] transition-colors"
            >
              {googleBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <GoogleMark />
              )}
              <span>
                {googleBusy ? "Connecting Google..." : "Continue with Google"}
              </span>
            </button>

            <button
              type="button"
              disabled={guestBusy || googleBusy}
              onClick={() => {
                resetMessages();
                onNavigate("signup");
              }}
              className="min-h-[48px] w-full rounded-2xl bg-[var(--jarvis-accent)] text-sm font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] disabled:opacity-60 transition-colors"
            >
              Create Account with Email
            </button>

            <button
              type="button"
              disabled={guestBusy || googleBusy}
              onClick={() => {
                resetMessages();
                onNavigate("login");
              }}
              className="min-h-[48px] w-full rounded-2xl border border-zinc-200 bg-white text-sm font-medium text-zinc-900 hover:bg-zinc-100 disabled:opacity-60 dark:border-white/15 dark:bg-white/6 dark:text-white dark:hover:bg-white/12 transition-colors"
            >
              Log In
            </button>

            <button
              type="button"
              disabled={guestBusy || googleBusy}
              onClick={handleContinueAsGuest}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl border border-[var(--jarvis-accent)]/25 bg-[var(--jarvis-accent-soft)] text-sm font-medium text-[var(--jarvis-accent-text)] hover:opacity-90 disabled:opacity-60 transition-opacity"
            >
              {guestBusy ? (
                <Loader2 className="h-4 w-4 animate-spin" />
              ) : (
                <UserRound className="h-4 w-4" />
              )}
              <span>
                {guestBusy ? "Starting Guest Session..." : "Continue as Guest"}
              </span>
            </button>

            {(onOpenPrivacy || onOpenTerms) && (
              <div className="flex items-center justify-center gap-3 pt-1 text-[11px] text-zinc-500 dark:text-zinc-400">
                {onOpenPrivacy && (
                  <button
                    type="button"
                    onClick={onOpenPrivacy}
                    className="hover:underline"
                  >
                    Privacy Policy
                  </button>
                )}
                {onOpenPrivacy && onOpenTerms && <span aria-hidden="true">·</span>}
                {onOpenTerms && (
                  <button
                    type="button"
                    onClick={onOpenTerms}
                    className="hover:underline"
                  >
                    Terms &amp; Conditions
                  </button>
                )}
              </div>
            )}

            <p className="pt-1 text-center text-xs text-zinc-500">
              {COMPANY_ATTRIBUTION}
            </p>
          </div>
        </>
      )}

      {(screen === "signup" ||
        screen === "upgrade" ||
        screen === "login" ||
        screen === "forgot_password") && (
        <>
          <div>
            <button
              type="button"
              onClick={() => {
                resetMessages();
                if (screen === "upgrade") {
                  onCancelUpgrade?.();
                } else {
                  onNavigate(
                    screen === "forgot_password" ? "login" : "welcome"
                  );
                }
              }}
              aria-label="Back"
              className="flex min-h-[44px] min-w-[44px] items-center justify-center -ml-2 rounded-xl text-zinc-600 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-300 dark:hover:bg-white/8 dark:hover:text-white transition-colors"
            >
              <ArrowLeft className="h-5 w-5" />
            </button>

            <div className="mt-3">
              <h1 className="font-display text-3xl font-bold tracking-tight text-zinc-900 dark:text-white">
                {APP_NAME}
              </h1>
              <p className="mt-1 text-xs text-zinc-500 dark:text-zinc-400">
                {APP_SUBTITLE}
              </p>
            </div>

            <h2 className="mt-7 font-display text-xl font-semibold text-zinc-900 dark:text-white">
              {screen === "upgrade"
                ? "Save your guest account"
                : screen === "signup"
                  ? "Create your account"
                  : screen === "login"
                    ? "Welcome back"
                    : "Reset your password"}
            </h2>
            <p className="mt-1 text-sm text-zinc-500 dark:text-zinc-400">
              {screen === "upgrade"
                ? "Link an email and password to keep all your guest chat history, personalization, and preferences."
                : screen === "signup"
                  ? "Sign up with your email to isolate and sync your personal chat history."
                  : screen === "login"
                    ? "Log in to access your private JARVIS workspace."
                    : "Enter your account email and we will send you a reset link."}
            </p>
          </div>

          <form
            onSubmit={
              screen === "signup" || screen === "upgrade"
                ? handleSignUpOrUpgrade
                : screen === "login"
                  ? handleLogin
                  : handleForgotPassword
            }
            className="my-6 space-y-3.5"
          >
            {screen === "upgrade" && (
              <div className="rounded-2xl border border-[var(--jarvis-accent)]/25 bg-[var(--jarvis-accent-soft)] px-3.5 py-2.5 text-xs text-[var(--jarvis-accent-text)]">
                Your existing guest conversations, personalization, and preferences will remain intact under your account.
              </div>
            )}

            {error && (
              <div className="rounded-2xl border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800 dark:border-rose-400/30 dark:bg-rose-500/10 dark:text-rose-200">
                {error}
              </div>
            )}

            {notice && (
              <div className="flex items-start gap-2 rounded-2xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 text-xs text-emerald-800 dark:border-emerald-400/30 dark:bg-emerald-500/10 dark:text-emerald-200">
                <CheckCircle2 className="h-4 w-4 shrink-0 mt-0.5" />
                <span>{notice}</span>
              </div>
            )}

            {(screen === "signup" || screen === "upgrade") && (
              <div>
                <label
                  htmlFor="auth-name"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  Full Name
                </label>
                <input
                  id="auth-name"
                  type="text"
                  required
                  value={fullName}
                  onChange={(e) => setFullName(e.target.value)}
                  placeholder="Your name"
                  className="min-h-[46px] w-full rounded-2xl border border-zinc-200 bg-white px-3.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#171a22] dark:text-white dark:placeholder:text-zinc-500"
                />
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
              >
                Email Address
              </label>
              <input
                id="auth-email"
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="you@example.com"
                className="min-h-[46px] w-full rounded-2xl border border-zinc-200 bg-white px-3.5 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#171a22] dark:text-white dark:placeholder:text-zinc-500"
              />
            </div>

            {screen !== "forgot_password" && (
              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  Password
                </label>
                <div className="relative">
                  <input
                    id="auth-password"
                    type={showPassword ? "text" : "password"}
                    required
                    minLength={
                      screen === "signup" || screen === "upgrade"
                        ? MIN_REGISTRATION_PASSWORD_LENGTH
                        : undefined
                    }
                    autoComplete={
                      screen === "login" ? "current-password" : "new-password"
                    }
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder={
                      screen === "login"
                        ? "Enter your password"
                        : `Minimum ${MIN_REGISTRATION_PASSWORD_LENGTH} characters`
                    }
                    className="min-h-[46px] w-full rounded-2xl border border-zinc-200 bg-white pl-3.5 pr-11 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#171a22] dark:text-white dark:placeholder:text-zinc-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowPassword((prev) => !prev)}
                    aria-label={showPassword ? "Hide password" : "Show password"}
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-9 w-9 items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100"
                  >
                    {showPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
            )}

            {(screen === "signup" || screen === "upgrade") && (
              <div>
                <label
                  htmlFor="auth-confirm-password"
                  className="block text-xs font-medium text-zinc-700 dark:text-zinc-300 mb-1.5"
                >
                  Confirm Password
                </label>
                <div className="relative">
                  <input
                    id="auth-confirm-password"
                    type={showConfirmPassword ? "text" : "password"}
                    required
                    minLength={MIN_REGISTRATION_PASSWORD_LENGTH}
                    autoComplete="new-password"
                    value={confirmPassword}
                    onChange={(e) => setConfirmPassword(e.target.value)}
                    placeholder="Re-enter password"
                    className="min-h-[46px] w-full rounded-2xl border border-zinc-200 bg-white pl-3.5 pr-11 text-sm text-zinc-900 placeholder:text-zinc-400 focus:border-[var(--jarvis-accent)] focus:outline-none dark:border-white/12 dark:bg-[#171a22] dark:text-white dark:placeholder:text-zinc-500"
                  />
                  <button
                    type="button"
                    onClick={() => setShowConfirmPassword((prev) => !prev)}
                    aria-label={
                      showConfirmPassword
                        ? "Hide confirm password"
                        : "Show confirm password"
                    }
                    className="absolute right-1.5 top-1/2 -translate-y-1/2 flex h-9 w-9 items-center justify-center rounded-xl text-zinc-500 hover:bg-zinc-100 hover:text-zinc-800 dark:text-zinc-400 dark:hover:bg-white/10 dark:hover:text-zinc-100"
                  >
                    {showConfirmPassword ? (
                      <EyeOff className="h-4 w-4" />
                    ) : (
                      <Eye className="h-4 w-4" />
                    )}
                  </button>
                </div>
              </div>
            )}

            {screen === "login" && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => {
                    resetMessages();
                    onNavigate("forgot_password");
                  }}
                  className="text-xs font-medium text-[var(--jarvis-accent-text)] hover:opacity-80"
                >
                  Forgot Password?
                </button>
              </div>
            )}

            <button
              type="submit"
              disabled={busy || googleBusy}
              className="flex min-h-[48px] w-full items-center justify-center gap-2 rounded-2xl bg-[var(--jarvis-accent)] text-sm font-semibold text-white hover:bg-[var(--jarvis-accent-hover)] disabled:opacity-60 transition-colors"
            >
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              <span>
                {screen === "upgrade"
                  ? "Link & Create Account"
                  : screen === "signup"
                    ? "Create Account"
                    : screen === "login"
                      ? "Log In"
                      : "Send Reset Link"}
              </span>
            </button>

            {(screen === "login" || screen === "upgrade") && (
              <button
                type="button"
                disabled={busy || googleBusy}
                onClick={handleContinueWithGoogle}
                className="flex min-h-[48px] w-full items-center justify-center gap-2.5 rounded-2xl border border-zinc-200 bg-white text-sm font-semibold text-zinc-900 hover:bg-zinc-50 disabled:opacity-60 dark:border-white/15 dark:bg-[#171a22] dark:text-white dark:hover:bg-[#1e222d] transition-colors"
              >
                {googleBusy ? (
                  <Loader2 className="h-4 w-4 animate-spin" />
                ) : (
                  <GoogleMark />
                )}
                <span>
                  {googleBusy
                    ? "Connecting Google..."
                    : screen === "upgrade"
                      ? "Link Guest Account with Google"
                      : "Continue with Google"}
                </span>
              </button>
            )}
          </form>

          <div className="space-y-3 text-center">
            {screen === "login" && (
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                New to {APP_NAME}?{" "}
                <button
                  type="button"
                  onClick={() => {
                    resetMessages();
                    onNavigate("signup");
                  }}
                  className="font-semibold text-[var(--jarvis-accent-text)] hover:opacity-80"
                >
                  Create Account
                </button>
              </p>
            )}

            {screen === "signup" && (
              <p className="text-xs text-zinc-500 dark:text-zinc-400">
                Already have an account?{" "}
                <button
                  type="button"
                  onClick={() => {
                    resetMessages();
                    onNavigate("login");
                  }}
                  className="font-semibold text-[var(--jarvis-accent-text)] hover:opacity-80"
                >
                  Log In
                </button>
              </p>
            )}

            <p className="text-xs text-zinc-500">{COMPANY_ATTRIBUTION}</p>
          </div>
        </>
      )}

      </div>
    </div>
  );
}

function GoogleMark() {
  return (
    <svg
      className="h-4 w-4 shrink-0"
      viewBox="0 0 24 24"
      aria-hidden="true"
    >
      <path
        fill="#4285F4"
        d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z"
      />
      <path
        fill="#34A853"
        d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
      />
      <path
        fill="#FBBC05"
        d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l3.66-2.84z"
      />
      <path
        fill="#EA4335"
        d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
      />
    </svg>
  );
}
