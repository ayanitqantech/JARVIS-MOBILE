import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { formatAuthError } from "../src/services/authRepository";
import {
  isNativeGoogleAuthPluginAvailable,
  requestNativeGoogleIdToken,
} from "../src/services/nativeGoogleAuth";

test("JarvisGoogleAuthPlugin uses AndroidX Credential Manager, distinct error codes, and is registered in MainActivity", () => {
  const plugin = readFileSync(
    "android/app/src/main/java/com/ayanitqantech/jarvis/JarvisGoogleAuthPlugin.java",
    "utf8"
  );
  const mainActivity = readFileSync(
    "android/app/src/main/java/com/ayanitqantech/jarvis/MainActivity.java",
    "utf8"
  );
  const gradle = readFileSync("android/app/build.gradle", "utf8");

  assert.match(plugin, /@CapacitorPlugin\(name = "JarvisGoogleAuth"\)/);
  assert.match(plugin, /CredentialManager\.create/);
  assert.match(plugin, /GetGoogleIdOption/);
  assert.match(plugin, /GoogleIdTokenCredential\.createFrom/);
  assert.match(plugin, /GetCredentialCancellationException/);
  assert.match(plugin, /NoCredentialException/);
  assert.match(plugin, /jarvis\/google-no-credential/);
  assert.match(plugin, /jarvis\/google-auth-failed/);
  assert.match(plugin, /auth\/popup-closed-by-user/);
  assert.match(plugin, /default_web_client_id/);
  assert.match(mainActivity, /registerPlugin\(JarvisGoogleAuthPlugin\.class\)/);
  assert.match(gradle, /androidx\.credentials:credentials:/);
  assert.match(gradle, /com\.google\.android\.libraries\.identity\.googleid:googleid:/);
});

test("formatAuthError classifies Google Sign-In errors distinctly from email/password errors", () => {
  const noCred = formatAuthError(
    Object.assign(new Error("No Google account found."), { code: "jarvis/google-no-credential" }),
    "google"
  );
  assert.match(noCred, /No Google account/i);
  assert.equal(noCred.includes("password"), false);

  const cancelled = formatAuthError(
    Object.assign(new Error("cancelled"), { code: "auth/popup-closed-by-user" }),
    "google"
  );
  assert.match(cancelled, /cancelled/i);

  const invalidGoogle = formatAuthError(
    Object.assign(new Error("bad token"), { code: "auth/invalid-credential" }),
    "google"
  );
  assert.match(invalidGoogle, /Google Sign-In credential/i);
  assert.equal(invalidGoogle.includes("password"), false);

  const unconfigured = formatAuthError(
    Object.assign(new Error("Missing google-services.json"), { code: "jarvis/native-google-auth-unconfigured" }),
    "upgrade"
  );
  assert.match(unconfigured, /google-services\.json/i);

  const network = formatAuthError(
    Object.assign(new Error("offline"), { code: "auth/network-request-failed" }),
    "google"
  );
  assert.match(network, /Network unavailable/i);
});

test("nativeGoogleAuth reports unconfigured cleanly outside native Android Capacitor runtime", async () => {
  assert.equal(isNativeGoogleAuthPluginAvailable(), false);
  await assert.rejects(
    () => requestNativeGoogleIdToken(),
    (err: unknown) => {
      assert.ok(err instanceof Error);
      assert.equal((err as { code?: string }).code, "jarvis/native-google-auth-unconfigured");
      return true;
    }
  );
});
