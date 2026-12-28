import assert from "node:assert/strict";
import crypto from "node:crypto";
import { beforeEach, describe, it } from "node:test";
import {
  executeServerImageGeneration,
  selectImageModelOrder as selectServerImageModelOrder,
  setServerImageClientFactory,
} from "../server/gemini/imageEngine";
import {
  assertSafeHttpsEndpoint,
  buildCloudflareRequest,
  executeCloudflareImageGeneration,
  parseCloudflareImageResponse,
  resolveCloudflareExecutionConfig,
  setCloudflareFetchForTests,
  validateCloudflareModelId,
} from "../server/image/cloudflareImageEngine";
import {
  setApiClientFetchForTests,
  setApiClientTokenProviderForTests,
} from "../src/services/apiClient";
import {
  assertManifestSignatureVerified,
  assertValidHttpsUpdateUrl,
  canonicalManifestSignPayload,
  checkForAppUpdate,
  compareSemver,
  isRemoteUpdateNewer,
  parseGithubReleaseToManifest,
  parseUpdateManifestJson,
  verifyManifestEcdsaSignature,
} from "../src/services/appUpdateService";
import { assertPayloadContainsNoSecrets } from "../src/services/backup/backupCrypto";
import {
  buildBackupPayloadForUid,
  createEncryptedBackupEnvelope,
  restoreFromEncryptedEnvelope,
} from "../src/services/backup/backupService";
import {
  CLOUDFLARE_IMAGE_MODELS,
  findImageModelSpec,
  resolveDimensionsForQualityAndRatio,
} from "../src/services/image/imageModelRegistry";
import { generateImageWithSlots } from "../src/services/imageGenService";
import {
  getImageFileSettings,
  getNeuralSettings,
  hydrateAccountStoreFromNative,
  saveImageFileSettings,
  saveNeuralSettings,
  wipeUidAccountData,
} from "../src/services/localAccountStore";
import { createMemory, listMemories } from "../src/services/memoryService";
import {
  clearUidSessionSecrets,
  getLocalActiveProvider,
  getScopedApiKey,
  resolveNamespaceForSlot,
  setLocalActiveProvider,
  setScopedApiKey,
} from "../src/services/secureKeyStorage";

const VALID_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";

function ensureWindowAndLocalStorage(): Map<string, string> {
  const store = new Map<string, string>();
  const storageLike = {
    get length() {
      return store.size;
    },
    clear() {
      store.clear();
    },
    getItem(k: string) {
      return store.has(k) ? (store.get(k) as string) : null;
    },
    key(index: number) {
      return Array.from(store.keys())[index] ?? null;
    },
    removeItem(k: string) {
      store.delete(k);
    },
    setItem(k: string, v: string) {
      store.set(k, String(v));
    },
  };

  if (typeof globalThis.window === "undefined") {
    (globalThis as unknown as { window: Record<string, unknown> }).window = {
      setTimeout: globalThis.setTimeout.bind(globalThis),
      clearTimeout: globalThis.clearTimeout.bind(globalThis),
      localStorage: storageLike,
    };
  } else {
    (
      globalThis.window as unknown as { localStorage: typeof storageLike }
    ).localStorage = storageLike;
  }

  return store;
}

const localStorageMap = ensureWindowAndLocalStorage();

const UID_A = "persist_uid_alpha_01";
const UID_B = "persist_uid_beta_02";

describe("Persistent Keystore Namespaces, Native Hydration & Backup Hardening", () => {
  beforeEach(() => {
    localStorageMap.clear();
    wipeUidAccountData(UID_A);
    wipeUidAccountData(UID_B);
    clearUidSessionSecrets(UID_A);
    clearUidSessionSecrets(UID_B);
  });

  it("maps credential slots cleanly into isolated Keystore namespaces", () => {
    assert.equal(resolveNamespaceForSlot("groq"), "chat");
    assert.equal(resolveNamespaceForSlot("openai"), "chat");
    assert.equal(resolveNamespaceForSlot("gemini"), "chat");
    assert.equal(resolveNamespaceForSlot("gemini_image_primary"), "image");
    assert.equal(resolveNamespaceForSlot("gemini_image_fallback_1"), "image");
    assert.equal(resolveNamespaceForSlot("voice_elevenlabs"), "voice");
    assert.equal(resolveNamespaceForSlot("voice_openai"), "voice");
    assert.equal(resolveNamespaceForSlot("cloudflare_api_token"), "cloudflare");
    assert.equal(resolveNamespaceForSlot("unknown_meta"), "app_meta");
  });

  it("isolates per-UID scoped secrets across accounts", async () => {
    await setScopedApiKey(UID_A, "cloudflare_api_token", "cf_token_alpha_secret_12345");
    await setScopedApiKey(UID_B, "cloudflare_api_token", "cf_token_beta_secret_67890");

    assert.equal(
      await getScopedApiKey(UID_A, "cloudflare_api_token"),
      "cf_token_alpha_secret_12345"
    );
    assert.equal(
      await getScopedApiKey(UID_B, "cloudflare_api_token"),
      "cf_token_beta_secret_67890"
    );

    clearUidSessionSecrets(UID_A);
    assert.equal(await getScopedApiKey(UID_A, "cloudflare_api_token"), "");
    assert.equal(
      await getScopedApiKey(UID_B, "cloudflare_api_token"),
      "cf_token_beta_secret_67890"
    );
  });

  it("rehydrates cleared WebView localStorage preferences and memories from persistent native mirror", async () => {
    saveNeuralSettings(UID_A, { maxContextTurns: 14 });
    saveImageFileSettings(UID_A, {
      imageGenProvider: "cloudflare",
      imageGenModelId: "@cf/black-forest-labs/flux-2-dev",
      cloudflareAccountId: "acct_persistent_99",
    });
    setLocalActiveProvider(UID_A, "openai");
    createMemory(UID_A, {
      category: "preference",
      content: "User prefers concise architectural summaries.",
    });

    // Simulate WebView cache/localStorage clear during update or reboot
    localStorageMap.clear();
    assert.equal(localStorageMap.size, 0);

    const restoredCount = await hydrateAccountStoreFromNative(UID_A);
    assert.ok(restoredCount >= 3);

    const neural = getNeuralSettings(UID_A);
    const img = getImageFileSettings(UID_A);
    const memories = listMemories(UID_A);
    assert.equal(neural.maxContextTurns, 14);
    assert.equal(img.imageGenProvider, "cloudflare");
    assert.equal(img.imageGenModelId, "@cf/black-forest-labs/flux-2-dev");
    assert.equal(img.cloudflareAccountId, "acct_persistent_99");
    assert.equal(getLocalActiveProvider(UID_A), "openai");
    assert.equal(memories.length, 1);
  });

  it("blocks API keys, Cloudflare tokens, and Keystore ciphertext in backup payloads", () => {
    assert.throws(
      () =>
        assertPayloadContainsNoSecrets(
          JSON.stringify({ apiKey: "AIzaSyFakeKeyValue1234567890" })
        ),
      /Backup blocked/i
    );
    assert.throws(
      () =>
        assertPayloadContainsNoSecrets(
          JSON.stringify({ cloudflareApiToken: "cf_secret_token_abcdef12345" })
        ),
      /Backup blocked/i
    );
    assert.throws(
      () =>
        assertPayloadContainsNoSecrets(
          JSON.stringify({ keystoreCiphertext: "v1:deadbeef" })
        ),
      /Backup blocked/i
    );
    assert.throws(
      () =>
        assertPayloadContainsNoSecrets(
          JSON.stringify({ note: "Bearer my_secret_bearer_token_value" })
        ),
      /Backup blocked/i
    );
  });

  it("encrypts and restores non-secret Image/Cloudflare preferences and warns about missing BYOK tokens", async () => {
    await setScopedApiKey(UID_A, "cloudflare_api_token", "cf_live_token_123456789");
    saveImageFileSettings(UID_A, {
      imageGenProvider: "cloudflare",
      imageGenModelId: "@cf/black-forest-labs/flux-2-dev",
      imageGenQuality: "high",
      defaultAspectRatio: "16:9",
      cloudflareAuthMode: "byok_keystore",
      cloudflareAccountId: "acct_backup_test",
    });
    createMemory(UID_A, {
      category: "project",
      content: "JARVIS Mobile uses Keystore AES-GCM.",
    });

    const payload = await buildBackupPayloadForUid(UID_A);
    // Ensure secret token is NOT present anywhere in plaintext payload
    assert.equal(
      JSON.stringify(payload).includes("cf_live_token_123456789"),
      false
    );

    const { envelope } = await createEncryptedBackupEnvelope(
      UID_A,
      "CorrectHorse99!",
      "local_file",
      { allowDuplicate: true }
    );

    // Clear state & Keystore token as on a fresh device
    wipeUidAccountData(UID_A);
    clearUidSessionSecrets(UID_A);

    const outcome = await restoreFromEncryptedEnvelope({
      uid: UID_A,
      envelope,
      passphrase: "CorrectHorse99!",
    });

    assert.equal(outcome.restoredMemories, 1);
    assert.ok(
      outcome.missingCredentialsFor.includes("Cloudflare Workers AI BYOK API Token")
    );
    const restoredImg = getImageFileSettings(UID_A);
    assert.equal(restoredImg.imageGenProvider, "cloudflare");
    assert.equal(restoredImg.imageGenModelId, "@cf/black-forest-labs/flux-2-dev");
    assert.equal(restoredImg.imageGenQuality, "high");
    assert.equal(restoredImg.defaultAspectRatio, "16:9");
    assert.equal(restoredImg.cloudflareAccountId, "acct_backup_test");
  });

  it("rolls back pre-restore state cleanly if passphrase or UID validation fails", async () => {
    saveImageFileSettings(UID_A, {
      imageGenProvider: "google_gemini",
      imageGenQuality: "fast",
    });
    createMemory(UID_A, {
      category: "fact",
      content: "Existing memory stays intact",
    });

    const { envelope } = await createEncryptedBackupEnvelope(
      UID_A,
      "PassphraseOne!",
      "local_file",
      { allowDuplicate: true }
    );

    await assert.rejects(
      () =>
        restoreFromEncryptedEnvelope({
          uid: UID_A,
          envelope,
          passphrase: "WrongPassphrase!",
        }),
      /Decryption failed/i
    );

    assert.equal(listMemories(UID_A).length, 1);
    assert.equal(getImageFileSettings(UID_A).imageGenQuality, "fast");
  });
});

describe("Third-Party APK Update Manifest, Semver, HTTPS & ECDSA Verification", () => {
  beforeEach(() => {
    localStorageMap.clear();
  });

  it("compares semver and versionCode monotonically", () => {
    assert.equal(compareSemver("1.2.0", "1.1.9"), 1);
    assert.equal(compareSemver("v1.1.0", "1.1.0"), 0);
    assert.equal(compareSemver("1.0.9", "1.1.0"), -1);

    assert.equal(
      isRemoteUpdateNewer(
        { versionCode: 2, versionName: "1.1.0" },
        { versionCode: 3, versionName: "1.2.0" }
      ),
      true
    );
    assert.equal(
      isRemoteUpdateNewer(
        { versionCode: 5, versionName: "2.0.0" },
        { versionCode: 4, versionName: "2.1.0" }
      ),
      false
    );
  });

  it("rejects HTTP, localhost, and private-network update URLs", () => {
    assert.throws(() => assertValidHttpsUpdateUrl("http://example.com/app.apk"), /HTTPS/i);
    assert.throws(() => assertValidHttpsUpdateUrl("https://localhost/app.apk"), /private/i);
    assert.throws(() => assertValidHttpsUpdateUrl("https://192.168.1.10/app.apk"), /private/i);
    assert.throws(
      () => assertValidHttpsUpdateUrl("https://169.254.169.254/latest"),
      /private/i
    );
    assert.equal(
      assertValidHttpsUpdateUrl("https://github.com/ayanitqantech/JARVIS-MOBILE/releases").protocol,
      "https:"
    );
  });

  it("parses valid GitHub Release + update-manifest.json and .sha256 fallback manifests", async () => {
    const validSha = "a".repeat(64);
    const manifestJson = {
      packageName: "com.ayanitqantech.jarvis",
      versionCode: 4,
      versionName: "1.4.0",
      apkFileName: "jarvis-v1.4.0-debug.apk",
      apkDownloadUrl: "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/download/v1.4.0/jarvis.apk",
      sha256: validSha,
      releaseNotes: "Added persistent storage",
    };

    const parsedDirect = parseUpdateManifestJson(manifestJson);
    assert.equal(parsedDirect.versionCode, 4);
    assert.equal(parsedDirect.sha256, validSha);

    const mockFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("update-manifest.json")) {
        return new Response(JSON.stringify(manifestJson), { status: 200 });
      }
      if (url.endsWith(".sha256")) {
        return new Response(`${"b".repeat(64)}  jarvis-v1.5.0.apk\n`, { status: 200 });
      }
      return new Response(
        JSON.stringify({
          tag_name: "v1.5.0",
          body: "versionCode: 5",
          assets: [
            {
              name: "jarvis-v1.5.0.apk",
              browser_download_url:
                "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/download/v1.5.0/jarvis-v1.5.0.apk",
              size: 12345678,
            },
            {
              name: "jarvis-v1.5.0.apk.sha256",
              browser_download_url:
                "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/download/v1.5.0/jarvis-v1.5.0.apk.sha256",
            },
          ],
        }),
        { status: 200 }
      );
    };

    const checkResult = await checkForAppUpdate(UID_A, { fetchImpl: mockFetch });
    assert.equal(checkResult.updateAvailable, true);
    assert.equal(checkResult.latest?.versionCode, 5);
    assert.equal(checkResult.latest?.sha256, "b".repeat(64));

    const fromManifestAsset = await parseGithubReleaseToManifest(
      {
        assets: [
          {
            name: "update-manifest.json",
            browser_download_url:
              "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/download/v1.4.0/update-manifest.json",
          },
        ],
      },
      mockFetch
    );
    assert.equal(fromManifestAsset.versionCode, 4);
  });

  it("verifies ECDSA P-256 SHA-256 DER manifest signatures and rejects tampering", async () => {
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
      namedCurve: "P-256",
    });
    const spkiBase64 = publicKey
      .export({ type: "spki", format: "der" })
      .toString("base64");

    const manifestPayload = canonicalManifestSignPayload({
      packageName: "com.ayanitqantech.jarvis",
      versionCode: 6,
      versionName: "1.6.0",
      apkDownloadUrl: "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/download/v1.6.0/app.apk",
      sha256: "c".repeat(64),
    });

    const signer = crypto.createSign("SHA256");
    signer.update(manifestPayload);
    signer.end();
    const signatureBase64 = signer.sign(privateKey).toString("base64");

    assert.equal(
      await verifyManifestEcdsaSignature(
        manifestPayload,
        signatureBase64,
        spkiBase64
      ),
      true
    );

    const tamperedPayload = manifestPayload.replace("1.6.0", "1.6.1");
    assert.equal(
      await verifyManifestEcdsaSignature(
        tamperedPayload,
        signatureBase64,
        spkiBase64
      ),
      false
    );

    // Reject raw 64-byte IEEE P1363 signature (must match Java SHA256withECDSA ASN.1 DER encoding)
    const rawP1363Sig = crypto
      .sign("sha256", Buffer.from(manifestPayload, "utf8"), {
        key: privateKey,
        dsaEncoding: "ieee-p1363",
      })
      .toString("base64");
    assert.equal(rawP1363Sig.length > 0 && Buffer.from(rawP1363Sig, "base64").length === 64, true);
    assert.equal(
      await verifyManifestEcdsaSignature(manifestPayload, rawP1363Sig, spkiBase64),
      false
    );

    // Valid signature passes checkForAppUpdate with pinned key & mandatory verification
    const signedManifest = {
      packageName: "com.ayanitqantech.jarvis",
      versionCode: 6,
      versionName: "1.6.0",
      apkFileName: "jarvis-v1.6.0.apk",
      apkDownloadUrl: "https://github.com/ayanitqantech/JARVIS-MOBILE/releases/download/v1.6.0/app.apk",
      sha256: "c".repeat(64),
      signatureAlgorithm: "SHA256withECDSA",
      signatureBase64,
    };
    const signedCheck = await checkForAppUpdate(UID_A, {
      pinnedPublicKeyBase64: spkiBase64,
      requireSignature: true,
      fetchImpl: async () => new Response(JSON.stringify(signedManifest), { status: 200 }),
    });
    assert.equal(signedCheck.updateAvailable, true);
    assert.equal(signedCheck.latest?.versionCode, 6);

    // Invalid signature rejected by checkForAppUpdate
    await assert.rejects(
      () =>
        checkForAppUpdate(UID_A, {
          pinnedPublicKeyBase64: spkiBase64,
          requireSignature: true,
          fetchImpl: async () =>
            new Response(
              JSON.stringify({ ...signedManifest, versionName: "1.6.9" }),
              { status: 200 }
            ),
        }),
      /signature verification failed/i
    );

    // Unsigned manifest rejected when signature is required
    await assert.rejects(
      () =>
        assertManifestSignatureVerified(
          { ...signedManifest, signatureBase64: undefined },
          { pinnedPublicKeyBase64: spkiBase64, requireSignature: true }
        ),
      /unsigned/i
    );

    // Unsupported signature algorithm rejected
    await assert.rejects(
      () =>
        assertManifestSignatureVerified(
          { ...signedManifest, signatureAlgorithm: "RS256" },
          { pinnedPublicKeyBase64: spkiBase64, requireSignature: true }
        ),
      /Unsupported update manifest signature algorithm/i
    );

    // Missing public verification key fails closed before hitting network when mandatory
    let fetchCalledOnMissingKey = false;
    await assert.rejects(
      () =>
        checkForAppUpdate(UID_A, {
          pinnedPublicKeyBase64: "",
          requireSignature: true,
          fetchImpl: async () => {
            fetchCalledOnMissingKey = true;
            return new Response(JSON.stringify(signedManifest), { status: 200 });
          },
        }),
      /public verification key is missing/i
    );
    assert.equal(fetchCalledOnMissingKey, false);
  });
});

describe("Cloudflare Workers AI & Gemini Nano Banana Image Engine", () => {
  beforeEach(() => {
    localStorageMap.clear();
    wipeUidAccountData(UID_A);
    clearUidSessionSecrets(UID_A);
    setCloudflareFetchForTests(null);
    setServerImageClientFactory(null);
    setApiClientFetchForTests(null);
    setApiClientTokenProviderForTests(async () => "firebase-test-token");
  });

  it("resolves model registry dimensions, steps, and SSRF protection accurately", () => {
    const flux = findImageModelSpec("@cf/black-forest-labs/flux-2-dev");
    assert.equal(flux?.capabilities.imageToImage, true);
    assert.equal(CLOUDFLARE_IMAGE_MODELS.length >= 4, true);

    const fastFlux1 = resolveDimensionsForQualityAndRatio(
      "1:1",
      "fast",
      "@cf/black-forest-labs/flux-1-schnell"
    );
    assert.equal(fastFlux1.width, 512);
    assert.equal(fastFlux1.steps, 4);

    const highPro = resolveDimensionsForQualityAndRatio(
      "16:9",
      "high",
      "gemini-nano-banana-2.1"
    );
    assert.equal(highPro.geminiImageSize, "2K");
    assert.equal(highPro.width, 1024);
    assert.equal(highPro.height, 576);

    assert.throws(() => assertSafeHttpsEndpoint("http://worker.example.com"), /HTTPS/i);
    assert.throws(() => assertSafeHttpsEndpoint("https://127.0.0.1/run"), /private/i);
    assert.throws(() => validateCloudflareModelId("@cf/meta/llama-3-8b"), /Unsupported Cloudflare/i);
  });

  it("builds JSON requests for flux-1-schnell and multipart FormData for flux-2-dev", () => {
    const schnellReq = buildCloudflareRequest({
      modelId: "@cf/black-forest-labs/flux-1-schnell",
      prompt: "Futuristic skyline",
      aspectRatio: "1:1",
      quality: "balanced",
    });
    assert.equal(schnellReq.contentTypeHeader, "application/json");
    assert.equal(typeof schnellReq.body, "string");

    const flux2Req = buildCloudflareRequest({
      modelId: "@cf/black-forest-labs/flux-2-dev",
      prompt: "Add aurora sky",
      aspectRatio: "16:9",
      quality: "high",
      referenceImage: {
        mimeType: "image/png",
        base64Data: VALID_PNG_BASE64,
      },
    });
    assert.equal(flux2Req.contentTypeHeader, undefined);
    assert.ok(flux2Req.body instanceof FormData);
    assert.equal(flux2Req.body.get("prompt"), "Add aurora sky");
    assert.equal(flux2Req.body.get("width"), "1024");
    assert.equal(flux2Req.body.get("height"), "576");
    assert.ok(flux2Req.body.get("input_image_0"));
  });

  it("parses JSON base64 responses (FLUX) and binary PNG responses (SDXL) and sanitizes errors", async () => {
    const jsonResp = new Response(
      JSON.stringify({
        success: true,
        result: { image: VALID_PNG_BASE64 },
      }),
      {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }
    );
    const parsedJson = await parseCloudflareImageResponse(jsonResp);
    assert.equal(parsedJson.mimeType, "image/png");
    assert.equal(parsedJson.base64Data, VALID_PNG_BASE64);

    const binaryBytes = Buffer.from(VALID_PNG_BASE64, "base64");
    const binaryResp = new Response(binaryBytes, {
      status: 200,
      headers: { "Content-Type": "image/png" },
    });
    const parsedBinary = await parseCloudflareImageResponse(binaryResp);
    assert.equal(parsedBinary.mimeType, "image/png");
    assert.equal(parsedBinary.base64Data, VALID_PNG_BASE64);

    const rateLimitResp = new Response(
      JSON.stringify({
        errors: [{ message: "Daily free Neuron limit exceeded" }],
      }),
      { status: 429, headers: { "Content-Type": "application/json" } }
    );
    await assert.rejects(
      () => parseCloudflareImageResponse(rateLimitResp),
      /10,000 Neurons\/day/i
    );
  });

  it("executes Cloudflare Workers AI BYOK generation and refuses silent fallback to paid Gemini on 429/401", async () => {
    let seenAuthHeader = "";
    let seenUrl = "";
    setCloudflareFetchForTests(async (input, init) => {
      seenUrl = String(input);
      const headers = (init?.headers || {}) as Record<string, string>;
      seenAuthHeader = headers.Authorization || "";
      return new Response(
        JSON.stringify({ success: true, result: { image: VALID_PNG_BASE64 } }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const out = await executeCloudflareImageGeneration({
      prompt: "Cybernetic owl",
      modelId: "@cf/black-forest-labs/flux-1-schnell",
      quality: "fast",
      aspectRatio: "1:1",
      authMode: "byok_keystore",
      byokAccountId: "acct_cf_12345678",
      byokApiToken: "cf_byok_secret_token_999",
    });

    assert.equal(
      seenUrl,
      "https://api.cloudflare.com/client/v4/accounts/acct_cf_12345678/ai/run/@cf/black-forest-labs/flux-1-schnell"
    );
    assert.equal(seenAuthHeader, "Bearer cf_byok_secret_token_999");
    assert.equal(out.providerId, "cloudflare");
    assert.ok(out.dataUrl.startsWith("data:image/png;base64,"));

    // Verify resolveCloudflareExecutionConfig never leaks secret into invalid config error
    assert.throws(
      () =>
        resolveCloudflareExecutionConfig({
          modelId: "@cf/black-forest-labs/flux-1-schnell",
          authMode: "byok_keystore",
          byokAccountId: "bad",
          byokApiToken: "cf_secret_should_not_echo",
        }),
      (err: Error) => !err.message.includes("cf_secret_should_not_echo")
    );

    // Verify client generateImageWithSlots DOES NOT silently fall back to Google Gemini on Cloudflare 429
    saveImageFileSettings(UID_A, {
      imageGenProvider: "cloudflare",
      imageGenModelId: "@cf/black-forest-labs/flux-1-schnell",
      cloudflareAuthMode: "byok_keystore",
      cloudflareAccountId: "acct_cf_12345678",
      allowExplicitImageFallback: true,
    });
    await setScopedApiKey(UID_A, "cloudflare_api_token", "cf_byok_secret_token_999");

    const hitEndpoints: string[] = [];
    setApiClientFetchForTests(async (input) => {
      hitEndpoints.push(String(input));
      return new Response(
        JSON.stringify({
          error: "Cloudflare daily free-tier allowance (10,000 Neurons/day) reached.",
          errorType: "quota",
          statusCode: 429,
        }),
        { status: 429, headers: { "Content-Type": "application/json" } }
      );
    });

    await assert.rejects(
      () =>
        generateImageWithSlots({
          uid: UID_A,
          prompt: "Neon dusk",
          providerId: "cloudflare",
        }),
      /10,000 Neurons\/day/i
    );
    assert.deepEqual(
      hitEndpoints.map((u) => new URL(u, "http://localhost").pathname),
      ["/api/image/generate"]
    );
  });

  it("honors Gemini Nano Banana preferredModelId and high-quality 2K size", async () => {
    const ordered = selectServerImageModelOrder({
      discoveredModels: [
        { id: "gemini-3.1-flash-lite-image", tier: "lightweight" },
        { id: "gemini-nano-banana-2.1", tier: "capable" },
        { id: "gemini-3-pro-image", tier: "capable" },
      ],
      mode: "generate",
      referenceCount: 0,
      preferredModelId: "gemini-nano-banana-2.1",
    });
    assert.equal(ordered[0], "gemini-nano-banana-2.1");

    let capturedReq: Record<string, unknown> = {};
    setServerImageClientFactory(() => ({
      models: {
        list: async () => [
          {
            name: "models/gemini-nano-banana-2.1",
            supportedActions: ["createInteraction"],
          },
        ],
      },
      interactions: {
        create: async (params) => {
          capturedReq = params;
          return {
            id: "inter_nano_2k",
            output_image: {
              data: VALID_PNG_BASE64,
              mime_type: "image/png",
            },
          };
        },
      },
    }));

    const res = await executeServerImageGeneration({
      prompt: "Studio product photograph of titanium smartwatch",
      preferredModelId: "gemini-nano-banana-2.1",
      quality: "high",
      aspectRatio: "4:3",
    });

    assert.equal(res.modelId, "gemini-nano-banana-2.1");
    assert.equal(capturedReq.model, "gemini-nano-banana-2.1");
    const genCfg = capturedReq.generation_config as {
      image_config?: { aspect_ratio?: string; image_size?: string };
    };
    assert.equal(genCfg.image_config?.aspect_ratio, "4:3");
    assert.equal(genCfg.image_config?.image_size, "2K");
  });
});
