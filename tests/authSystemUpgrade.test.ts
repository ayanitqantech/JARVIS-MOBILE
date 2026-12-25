import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import test from "node:test";
import {
  MIN_REGISTRATION_PASSWORD_LENGTH,
  formatAuthError,
  isValidEmailAddress,
  validateRegistrationPassword,
} from "../src/services/authRepository";
import {
  isAdminCaller,
  resolveWorkerPlatformConfig,
} from "../workers/jarvis-managed-ai/src/platformConfig";

const ROOT = process.cwd();

test("registration enforces valid email and 8-char password while preserving safe auth errors", () => {
  assert.equal(MIN_REGISTRATION_PASSWORD_LENGTH, 8);
  assert.equal(isValidEmailAddress("user@ayanitqantech.com"), true);
  assert.equal(isValidEmailAddress("not@valid"), false);

  assert.match(validateRegistrationPassword("short7") || "", /8 characters/);
  assert.match(
    validateRegistrationPassword("validPass1", "different2") || "",
    /do not match/i
  );
  assert.equal(validateRegistrationPassword("validPass1", "validPass1"), null);

  assert.match(
    formatAuthError({ code: "auth/weak-password" }, "email"),
    /8 characters/
  );
  assert.match(
    formatAuthError({ code: "auth/credential-already-in-use" }, "upgrade"),
    /already linked/i
  );
  assert.match(
    formatAuthError(
      { code: "auth/account-exists-with-different-credential" },
      "google"
    ),
    /different sign-in method/i
  );
  assert.match(
    formatAuthError({ code: "auth/popup-closed-by-user" }, "google"),
    /cancelled/i
  );
});

test("mandatory email verification and OTP code are fully removed from app shell, auth flows, and backend", () => {
  const appSource = fs.readFileSync(path.join(ROOT, "src/App.tsx"), "utf8");
  const authScreensSource = fs.readFileSync(
    path.join(ROOT, "src/components/AuthFlowScreens.tsx"),
    "utf8"
  ).replace(/\r\n/g, "\n");
  const authRepoSource = fs.readFileSync(
    path.join(ROOT, "src/services/authRepository.ts"),
    "utf8"
  );
  const serverSource = fs.readFileSync(path.join(ROOT, "server.ts"), "utf8");
  const expressAuthSource = fs.readFileSync(
    path.join(ROOT, "server/auth/firebaseAdminAuth.ts"),
    "utf8"
  );
  const typesSource = fs.readFileSync(
    path.join(ROOT, "src/types/jarvis.ts"),
    "utf8"
  );
  const envExampleSource = fs.readFileSync(
    path.join(ROOT, ".env.example"),
    "utf8"
  );

  // Deleted OTP files must stay removed
  assert.equal(fs.existsSync(path.join(ROOT, "server/auth/otpService.ts")), false);
  assert.equal(fs.existsSync(path.join(ROOT, "server/auth/otpRoutes.ts")), false);
  assert.equal(
    fs.existsSync(path.join(ROOT, "src/services/otpAuthService.ts")),
    false
  );
  assert.equal(
    fs.existsSync(path.join(ROOT, "src/components/OtpCodeInput.tsx")),
    false
  );

  // No verify_email screen or OTP references remain
  assert.equal(appSource.includes("verify_email"), false);
  assert.equal(appSource.includes("emailVerified"), false);
  assert.equal(authScreensSource.includes("verify_email"), false);
  assert.equal(authScreensSource.includes("OtpCodeInput"), false);
  assert.equal(authScreensSource.includes("resendVerificationEmail"), false);
  assert.equal(typesSource.includes("verify_email"), false);

  // No automatic verification email sending or unverified lockouts remain in authRepository
  assert.equal(authRepoSource.includes("sendEmailVerification"), false);
  assert.equal(authRepoSource.includes("resendVerificationEmail"), false);
  assert.equal(authRepoSource.includes('"unverified"'), false);

  // Express backend retains mandatory Firebase ID token signature verification without email_verified blocking
  assert.ok(expressAuthSource.includes("verifyIdToken(idToken)"));
  assert.equal(expressAuthSource.includes("!caller.emailVerified"), false);
  assert.equal(serverSource.includes("createOtpAuthRouter"), false);
  assert.equal(serverSource.includes('"/api/auth"'), false);

  // Unused OTP secrets removed from .env.example
  assert.equal(envExampleSource.includes("RESEND_API_KEY"), false);
  assert.equal(envExampleSource.includes("OTP_HMAC_SECRET"), false);
  assert.equal(envExampleSource.includes("OTP_EMAIL_FROM"), false);
  assert.equal(envExampleSource.includes("FIREBASE_ADMIN_ENABLED"), false);
});

test("login form stays unrestricted on password length so existing accounts continue working", () => {
  const authScreensSource = fs.readFileSync(
    path.join(ROOT, "src/components/AuthFlowScreens.tsx"),
    "utf8"
  ).replace(/\r\n/g, "\n");
  assert.ok(
    authScreensSource.includes(
      'screen === "signup" || screen === "upgrade"\n                        ? MIN_REGISTRATION_PASSWORD_LENGTH\n                        : undefined'
    )
  );
  assert.ok(authScreensSource.includes("sendPasswordReset(email)"));
  assert.ok(authScreensSource.includes("signInAsGuest()"));
  assert.ok(authScreensSource.includes("signInWithGoogle()"));
  assert.ok(authScreensSource.includes("upgradeGuestWithGoogle()"));
  assert.ok(authScreensSource.includes("upgradeGuestWithEmail("));
});

test("Firestore rules allow authenticated unverified owners while keeping admin privileges strictly email-verified and Super Admin isolated", () => {
  const rules = fs
    .readFileSync(path.join(ROOT, "firestore.rules"), "utf8")
    .replace(/\r\n/g, "\n");
  assert.ok(
    rules.includes(
      "function isAuthorizedOwner(userId) {\n      return isSignedIn() && request.auth.uid == userId;\n    }"
    )
  );
  assert.ok(rules.includes("allow get: if configId == 'public' && isSignedIn();"));
  assert.equal(rules.includes("ajmainadilyt2@gmail.com"), false);
  assert.ok(
    rules.includes(
      "function isOwnerAccount() {\n      return isVerifiedEmailAuth() &&\n        request.auth.uid == 'sm5n8s1P24Q33sosr2tLVR0fEVv2' &&\n        request.auth.token.email is string &&\n        request.auth.token.email.lower() == 'ajmainadil2000@gmail.com';\n    }"
    )
  );
  assert.ok(
    rules.includes(
      "function isSuperAdmin() {\n      return isVerifiedEmailAuth() && ("
    )
  );
  assert.ok(
    rules.includes(
      "function isVerifiedAdmin() {\n      return isVerifiedEmailAuth() && ("
    )
  );
  assert.ok(rules.includes("!isAnonymousAuth() &&"));

  // Extract /admin_roles block and verify all mutations require isSuperAdmin(),
  // block self-modification (roleUserId != request.auth.uid), and protect Owner UID & email (case-insensitive)
  const adminRolesStart = rules.indexOf("match /admin_roles/{roleUserId}");
  const adminSettingsStart = rules.indexOf("match /admin_settings/{settingId}");
  assert.ok(adminRolesStart > 0 && adminSettingsStart > adminRolesStart);
  const adminRolesBlock = rules.slice(adminRolesStart, adminSettingsStart);

  for (const op of ["allow create:", "allow update:", "allow delete:"]) {
    const idx = adminRolesBlock.indexOf(op);
    assert.ok(idx >= 0, `Missing ${op} in /admin_roles`);
    const nextSection = adminRolesBlock.slice(idx, idx + 560);
    assert.ok(
      nextSection.includes("isSuperAdmin()"),
      `${op} must require isSuperAdmin()`
    );
    assert.ok(
      nextSection.includes("roleUserId != request.auth.uid"),
      `${op} must block self-role modification`
    );
    assert.ok(
      nextSection.includes("isOwnerAccount()"),
      `${op} must keep Owner bypass for super_admin and Owner protection`
    );
    assert.ok(
      nextSection.includes("roleUserId != 'sm5n8s1P24Q33sosr2tLVR0fEVv2'"),
      `${op} must protect the Owner UID from non-owner role mutations`
    );
    assert.ok(
      !nextSection.includes("isVerifiedAdmin()"),
      `${op} must not allow ordinary isVerifiedAdmin()`
    );
  }
  const createBlock = adminRolesBlock.slice(
    adminRolesBlock.indexOf("allow create:"),
    adminRolesBlock.indexOf("allow update:")
  );
  const updateBlock = adminRolesBlock.slice(
    adminRolesBlock.indexOf("allow update:"),
    adminRolesBlock.indexOf("allow delete:")
  );
  const deleteBlock = adminRolesBlock.slice(
    adminRolesBlock.indexOf("allow delete:")
  );
  assert.ok(createBlock.includes("incoming().email is string"));
  assert.ok(createBlock.includes("incoming().email.lower() != 'ajmainadil2000@gmail.com'"));
  assert.ok(createBlock.includes("incoming().role in ['admin', 'moderator']"));
  assert.ok(updateBlock.includes("existing().email is string"));
  assert.ok(updateBlock.includes("existing().email.lower() != 'ajmainadil2000@gmail.com'"));
  assert.ok(updateBlock.includes("existing().role in ['admin', 'moderator']"));
  assert.ok(updateBlock.includes("incoming().role in ['admin', 'moderator']"));
  assert.ok(deleteBlock.includes("existing().email is string"));
  assert.ok(deleteBlock.includes("existing().email.lower() != 'ajmainadil2000@gmail.com'"));
  assert.ok(deleteBlock.includes("existing().role in ['admin', 'moderator']"));
  assert.ok(adminRolesBlock.includes("incoming().uid == existing().uid"));
  assert.ok(adminRolesBlock.includes("incoming().email == existing().email"));
  assert.ok(adminRolesBlock.includes("incoming().grantedBy == existing().grantedBy"));
  assert.ok(adminRolesBlock.includes("incoming().createdAt == existing().createdAt"));

  // Confirm /admin_settings remains restricted to isVerifiedAdmin()
  const adminSettingsBlock = rules.slice(adminSettingsStart);
  assert.ok(adminSettingsBlock.includes("allow get: if isValidId(settingId) && isVerifiedAdmin();"));
  assert.ok(adminSettingsBlock.includes("allow list: if isVerifiedAdmin();"));
  assert.ok(adminSettingsBlock.includes("allow delete: if false;"));
});

test("Managed AI Worker grants admin privileges only for verified non-anonymous configured callers", () => {
  const uidOnlyConfig = resolveWorkerPlatformConfig({
    ADMIN_EMAILS: "",
    ADMIN_UIDS: "sm5n8s1P24Q33sosr2tLVR0fEVv2,uid-other-admin",
  });
  // Correct Owner UID + verified email -> authorized
  assert.equal(
    isAdminCaller(
      {
        uid: "sm5n8s1P24Q33sosr2tLVR0fEVv2",
        email: "ajmainadil2000@gmail.com",
        emailVerified: true,
        isAnonymous: false,
        signInProvider: "google.com",
      },
      uidOnlyConfig
    ),
    true
  );
  // Correct Owner UID + unverified email -> denied
  assert.equal(
    isAdminCaller(
      {
        uid: "sm5n8s1P24Q33sosr2tLVR0fEVv2",
        email: "ajmainadil2000@gmail.com",
        emailVerified: false,
        isAnonymous: false,
        signInProvider: "password",
      },
      uidOnlyConfig
    ),
    false
  );
  // Wrong UID + Owner email -> denied when ADMIN_EMAILS is unset
  assert.equal(
    isAdminCaller(
      {
        uid: "uid-email-only-different",
        email: "ajmainadil2000@gmail.com",
        emailVerified: true,
        isAnonymous: false,
        signInProvider: "google.com",
      },
      uidOnlyConfig
    ),
    false
  );
  // Anonymous token (even with matching UID and emailVerified true) -> denied
  assert.equal(
    isAdminCaller(
      {
        uid: "sm5n8s1P24Q33sosr2tLVR0fEVv2",
        email: "ajmainadil2000@gmail.com",
        emailVerified: true,
        isAnonymous: true,
        signInProvider: "anonymous",
      },
      uidOnlyConfig
    ),
    false
  );
  // Old Owner identity no longer receives privileges
  assert.equal(
    isAdminCaller(
      {
        uid: "uid-old-owner",
        email: "ajmainadilyt2@gmail.com",
        emailVerified: true,
        isAnonymous: false,
        signInProvider: "google.com",
      },
      uidOnlyConfig
    ),
    false
  );
  // Ordinary user -> denied
  assert.equal(
    isAdminCaller(
      {
        uid: "uid-ordinary-user",
        email: "user@example.com",
        emailVerified: true,
        isAnonymous: false,
        signInProvider: "password",
      },
      uidOnlyConfig
    ),
    false
  );
  // Other explicitly configured ADMIN_UIDS: verified -> authorized, unverified -> denied
  assert.equal(
    isAdminCaller(
      {
        uid: "uid-other-admin",
        email: "ops@example.com",
        emailVerified: true,
        isAnonymous: false,
        signInProvider: "google.com",
      },
      uidOnlyConfig
    ),
    true
  );
  assert.equal(
    isAdminCaller(
      {
        uid: "uid-other-admin",
        email: "ops@example.com",
        emailVerified: false,
        isAnonymous: false,
        signInProvider: "password",
      },
      uidOnlyConfig
    ),
    false
  );
  // Email-only ADMIN_EMAILS is ignored and must NEVER grant admin privileges
  const emailConfig = resolveWorkerPlatformConfig({
    ADMIN_EMAILS: "ops-email@example.com",
    ADMIN_UIDS: "",
  });
  assert.equal(
    isAdminCaller(
      {
        uid: "uid-ops-email",
        email: "OPS-EMAIL@example.com",
        emailVerified: true,
        isAnonymous: false,
        signInProvider: "google.com",
      },
      emailConfig
    ),
    false
  );
  assert.equal(
    isAdminCaller(
      {
        uid: "uid-unverified-spoof",
        email: "ops-email@example.com",
        emailVerified: false,
        isAnonymous: false,
        signInProvider: "password",
      },
      emailConfig
    ),
    false
  );
});
