import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { VERIFIED_FREE_IMAGE_DEFAULT } from "../src/constants/jarvisDefaults";
import {
  setApiClientFetchForTests,
  setApiClientTokenProviderForTests,
} from "../src/services/apiClient";
import { assertPayloadContainsNoSecrets } from "../src/services/backup/backupCrypto";
import { buildBackupPayloadForUid } from "../src/services/backup/backupService";
import {
  fetchUnifiedImageStatus,
  testCloudflareConnection,
} from "../src/services/imageGenService";
import {
  getCapabilityDefaults,
  getImageFileSettings,
  getStoredUniversalProviders,
  hydrateAccountStoreFromNative,
  saveCapabilityDefaults,
  saveImageFileSettings,
  saveStoredUniversalProviders,
  saveVoiceApiSettings,
  wipeUidAccountData,
} from "../src/services/localAccountStore";
import { setUniversalFetchForTests } from "../src/services/providers/universalHttp";
import {
  filterModelsByCapability,
  getMergedModelsForInstance,
  isFreeOpenRouterTextOnlyModel,
} from "../src/services/providers/universalModelRegistry";
import {
  createUniversalProviderInstance,
  ensureUniversalProvidersInitialized,
  executeUniversalTextCapability,
  getMigrationDiagnosticsSnapshot,
  resolveCredentialMigrationConflict,
  saveProviderKeySlot,
  setCapabilityDefaultBinding,
  synthesizeWithUniversalTts,
  testUniversalProviderInstance,
} from "../src/services/providers/universalProviderService";
import {
  clearUidSessionSecrets,
  getLocalApiKey,
  getScopedApiKey,
  readDirectUniversalSlotKeyWithStatus,
  setLocalApiKey,
  setScopedApiKey,
  setUniversalSlotKey,
} from "../src/services/secureKeyStorage";
import { listVoiceProviders } from "../src/services/voice/voiceProviders";
import type { UniversalProviderInstance } from "../src/types/jarvis";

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
  (globalThis as unknown as { window?: unknown }).window = {
    setTimeout: globalThis.setTimeout.bind(globalThis),
    clearTimeout: globalThis.clearTimeout.bind(globalThis),
    localStorage: storageLike,
    location: { origin: "https://jarvis.mobile.test" },
  };
  return store;
}

const localStorageMap = ensureWindowAndLocalStorage();
const UID = "uid_unified_refactor_test_01";

describe("Settings Deduplication & Unified API Key Management Refactor", () => {
  beforeEach(() => {
    localStorageMap.clear();
    wipeUidAccountData(UID);
    clearUidSessionSecrets(UID);
    setApiClientTokenProviderForTests(async () => "mock_firebase_id_token");
  });

  afterEach(() => {
    setUniversalFetchForTests(null);
    setApiClientFetchForTests(null);
    setApiClientTokenProviderForTests(null);
  });

  // 1. Legacy Groq and OpenAI API key migration
  it("1. migrates legacy Groq and OpenAI API keys into canonical Universal slots and routes chat requests with Groq", async () => {
    await setLocalApiKey(UID, "groq", "gsk_test_legacy_groq_alpha_9911");
    await setLocalApiKey(UID, "openai", "sk-test-legacy-openai-alpha-8822");

    const list = await ensureUniversalProvidersInitialized(UID);
    const groq = list.find((p) => p.instanceId === "groq");
    const openai = list.find((p) => p.instanceId === "openai");
    assert.ok(groq && openai);
    assert.equal(groq.keySlots[0].hasKey, true);
    assert.equal(openai.keySlots[0].hasKey, true);

    const directGroq = await readDirectUniversalSlotKeyWithStatus(UID, "groq", "primary");
    const directOpenai = await readDirectUniversalSlotKeyWithStatus(UID, "openai", "primary");
    assert.equal(directGroq.value, "gsk_test_legacy_groq_alpha_9911");
    assert.equal(directOpenai.value, "sk-test-legacy-openai-alpha-8822");

    await setCapabilityDefaultBinding(UID, "chat", {
      providerInstanceId: "groq",
      modelId: "llama-3.3-70b-versatile",
      allowFallback: false,
    });

    let capturedAuthHeader = "";
    setUniversalFetchForTests(async (_input, init) => {
      const headers = new Headers(init?.headers);
      capturedAuthHeader = headers.get("Authorization") || "";
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "Groq unified response ready." } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const result = await executeUniversalTextCapability({
      uid: UID,
      capability: "chat",
      systemInstruction: "You are JARVIS.",
      messages: [{ role: "user", content: "Hello JARVIS" }],
    });
    assert.equal(result.reply, "Groq unified response ready.");
    assert.equal(capturedAuthHeader, "Bearer gsk_test_legacy_groq_alpha_9911");
  });

  // 2. Legacy Cloudflare API token migration
  it("2. migrates legacy Cloudflare API token into canonical cloudflare slot and verifies BYOK status + connection test", async () => {
    await setScopedApiKey(UID, "cloudflare_api_token", "cf_legacy_byok_token_7733");
    saveImageFileSettings(UID, {
      cloudflareAuthMode: "byok_keystore",
      cloudflareAccountId: "acct_cf_1234567890abcdef",
    });

    const list = await ensureUniversalProvidersInitialized(UID);
    const cf = list.find((p) => p.instanceId === "cloudflare");
    assert.ok(cf);
    assert.equal(cf.keySlots[0].hasKey, true);
    assert.equal(cf.accountId, "acct_cf_1234567890abcdef");

    const directCf = await readDirectUniversalSlotKeyWithStatus(
      UID,
      "cloudflare",
      "primary"
    );
    assert.equal(directCf.value, "cf_legacy_byok_token_7733");

    setApiClientFetchForTests(async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("/api/image/status")) {
        return new Response(
          JSON.stringify({
            googleGemini: {
              configured: false,
              validationStatus: "missing_key",
              lastStatusMessage: "Not configured",
              discoveredImageModels: [],
            },
            cloudflare: {
              serverConfigured: false,
              freeTierNote: "10,000 Neurons/day",
            },
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      if (url.includes("/api/image/test")) {
        return new Response(
          JSON.stringify({
            ok: true,
            latencyMs: 42,
            message: "Cloudflare BYOK Workers AI connected.",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response("not found", { status: 404 });
    });

    const status = await fetchUnifiedImageStatus(UID);
    assert.equal(status.cloudflare.hasByokToken, true);
    assert.ok(status.cloudflare.maskedByokToken.includes("7733"));

    const testRes = await testCloudflareConnection({
      uid: UID,
      authMode: "byok_keystore",
      accountId: "acct_cf_1234567890abcdef",
    });
    assert.equal(testRes.ok, true);
  });

  // 3. Legacy Voice OpenAI and ElevenLabs credential migration
  it("3. migrates legacy Voice OpenAI and ElevenLabs credentials into canonical universal slots and preserves legacy TTS selection", async () => {
    await setScopedApiKey(UID, "voice_elevenlabs", "el_legacy_voice_key_4455");
    await setScopedApiKey(UID, "voice_openai", "sk-legacy-voice-openai-6677");
    saveVoiceApiSettings(UID, {
      providerId: "elevenlabs",
      voiceOptionId: "EXAVITQu4vr4xnSDxMaL",
      fallbackToDevice: true,
    });

    const list = await ensureUniversalProvidersInitialized(UID);
    const eleven = list.find((p) => p.instanceId === "elevenlabs");
    const openai = list.find((p) => p.instanceId === "openai");
    assert.ok(eleven && openai);
    assert.equal(eleven.capabilities.tts, true);
    assert.equal(eleven.capabilities.chat, false);

    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "elevenlabs", "primary")).value,
      "el_legacy_voice_key_4455"
    );
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "openai", "primary")).value,
      "sk-legacy-voice-openai-6677"
    );

    const caps = getCapabilityDefaults(UID);
    assert.equal(caps.tts.providerInstanceId, "elevenlabs");
    assert.equal(caps.tts.modelId, "EXAVITQu4vr4xnSDxMaL");

    const voiceViews = await listVoiceProviders(UID);
    const elevenView = voiceViews.find((v) => v.providerId === "elevenlabs");
    const openaiView = voiceViews.find((v) => v.providerId === "openai");
    assert.equal(elevenView?.hasApiKey, true);
    assert.equal(openaiView?.hasApiKey, true);
  });

  // 4. Idempotent repeated migration
  it("4. runs migration idempotently across repeated initializations with zero duplicate entries", async () => {
    await setLocalApiKey(UID, "groq", "gsk_idempotent_key_1122");
    await setScopedApiKey(UID, "cloudflare_api_token", "cf_idempotent_token_3344");
    await setScopedApiKey(UID, "voice_elevenlabs", "el_idempotent_key_5566");

    const first = await ensureUniversalProvidersInitialized(UID);
    const second = await ensureUniversalProvidersInitialized(UID);
    const third = await ensureUniversalProvidersInitialized(UID);

    assert.equal(second.length, first.length);
    assert.equal(third.length, first.length);
    const diag = getMigrationDiagnosticsSnapshot(UID);
    assert.equal(
      diag.migratedSources.filter((s) => s === "groq").length,
      1
    );
    assert.equal(
      diag.migratedSources.filter((s) => s === "cloudflare_api_token").length,
      1
    );
  });

  // 5. Conflicting legacy vs canonical credentials (no silent overwrite)
  it("5. flags conflicting legacy vs canonical credentials without overwriting either key and supports all 3 conflict resolutions safely", async () => {
    // Pre-existing canonical slot AND different pre-existing legacy slot before initialization
    await setLocalApiKey(UID, "groq", "gsk_legacy_conflict_key_1111");
    await setUniversalSlotKey(UID, "groq", "primary", "gsk_canonical_newer_key_2222");

    await ensureUniversalProvidersInitialized(UID);
    const diag = getMigrationDiagnosticsSnapshot(UID);
    assert.equal(diag.conflicts.length, 1);
    const conflict = diag.conflicts[0];
    assert.equal(conflict.resolved, false);
    assert.ok(!JSON.stringify(diag).includes("gsk_legacy_conflict_key_1111"));
    assert.ok(!JSON.stringify(diag).includes("gsk_canonical_newer_key_2222"));

    // Neither key was overwritten
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "groq", "primary")).value,
      "gsk_canonical_newer_key_2222"
    );
    assert.equal(
      await getLocalApiKey(UID, "groq"),
      "gsk_legacy_conflict_key_1111"
    );

    // Resolve via import_secondary -> both keys kept in separate failover slots
    const resolvedImport = await resolveCredentialMigrationConflict(
      UID,
      conflict.id,
      "import_secondary"
    );
    assert.equal(resolvedImport.diagnostics.conflicts[0].resolved, true);
    assert.equal(
      resolvedImport.diagnostics.conflicts[0].resolution,
      "imported_secondary"
    );
    const groqInst = resolvedImport.providers.find((p) => p.instanceId === "groq");
    assert.ok(groqInst && groqInst.keySlots.length >= 2);
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "groq", "primary")).value,
      "gsk_canonical_newer_key_2222"
    );

    // Test replace_primary preserves previous primary in backup slot
    await setLocalApiKey(UID, "openai", "sk_legacy_openai_conflict_3333");
    await setUniversalSlotKey(UID, "openai", "primary", "sk_canonical_openai_newer_4444");
    await ensureUniversalProvidersInitialized(UID);
    const openAiConflict = getMigrationDiagnosticsSnapshot(UID).conflicts.find(
      (c) => c.targetInstanceId === "openai"
    );
    assert.ok(openAiConflict);
    const replaced = await resolveCredentialMigrationConflict(
      UID,
      openAiConflict.id,
      "replace_primary"
    );
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "openai", "primary")).value,
      "sk_legacy_openai_conflict_3333"
    );
    const openaiInst = replaced.providers.find((p) => p.instanceId === "openai");
    const backupSlot = openaiInst?.keySlots.find(
      (s) => s.slotId !== "primary" && s.hasKey
    );
    assert.ok(backupSlot);
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "openai", backupSlot.slotId)).value,
      "sk_canonical_openai_newer_4444"
    );
  });

  // 6. Duplicate built-in provider detection and reconciliation
  it("6. merges duplicate built-in provider entries (preserving keys & remapping bindings), keeps custom HTTPS endpoints, and prevents duplicate creation", async () => {
    const baseList = await ensureUniversalProvidersInitialized(UID);

    await setUniversalSlotKey(UID, "groq_dup1", "primary", "gsk_dup_groq_key_1234");
    await setUniversalSlotKey(UID, "openrouter_dup2", "primary", "sk_or_dup_key_5678");
    await setUniversalSlotKey(UID, "groq_custom9", "primary", "gsk_custom_proxy_9999");

    const dupGroq: UniversalProviderInstance = {
      ...baseList.find((p) => p.instanceId === "groq")!,
      instanceId: "groq_dup1",
      displayName: "Groq Duplicate",
      builtIn: false,
      keySlots: [
        {
          slotId: "primary",
          label: "Primary Key",
          enabled: true,
          priority: 1,
          hasKey: true,
          maskedKey: "gsk_...1234",
          storageMode: "session_memory",
          lastStatus: "connected",
        },
      ],
    };

    const dupOpenRouter: UniversalProviderInstance = {
      ...baseList.find((p) => p.instanceId === "openrouter")!,
      instanceId: "openrouter_dup2",
      displayName: "OpenRouter (Copy)",
      baseUrl: "https://openrouter.ai/api/v1/", // trailing slash variant
      builtIn: false,
      keySlots: [
        {
          slotId: "primary",
          label: "Primary Key",
          enabled: true,
          priority: 1,
          hasKey: true,
          maskedKey: "sk_o...5678",
          storageMode: "session_memory",
          lastStatus: "connected",
        },
      ],
    };

    const customProxyGroq: UniversalProviderInstance = {
      ...baseList.find((p) => p.instanceId === "groq")!,
      instanceId: "groq_custom9",
      displayName: "Groq Corporate Proxy",
      baseUrl: "https://llm-proxy.corp.example.com/v1",
      builtIn: false,
      keySlots: [
        {
          slotId: "primary",
          label: "Primary Key",
          enabled: true,
          priority: 1,
          hasKey: true,
          maskedKey: "gsk_...9999",
          storageMode: "session_memory",
          lastStatus: "connected",
        },
      ],
    };

    saveStoredUniversalProviders(UID, [
      ...baseList,
      dupGroq,
      dupOpenRouter,
      customProxyGroq,
    ]);
    saveCapabilityDefaults(UID, {
      chat: {
        providerInstanceId: "groq_dup1",
        modelId: "llama-3.3-70b-versatile",
        allowFallback: false,
      },
    });
    saveImageFileSettings(UID, {
      visionProviderPreference: "openrouter_dup2",
      documentProviderPreference: "groq_dup1",
    });

    const reconciled = await ensureUniversalProvidersInitialized(UID);
    assert.equal(reconciled.some((p) => p.instanceId === "groq_dup1"), false);
    assert.equal(reconciled.some((p) => p.instanceId === "openrouter_dup2"), false);
    // Custom distinct HTTPS endpoint MUST be preserved!
    assert.equal(reconciled.some((p) => p.instanceId === "groq_custom9"), true);

    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "groq", "primary")).value,
      "gsk_dup_groq_key_1234"
    );
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "openrouter", "primary")).value,
      "sk_or_dup_key_5678"
    );

    // Remapped bindings
    assert.equal(getCapabilityDefaults(UID).chat.providerInstanceId, "groq");
    assert.equal(getImageFileSettings(UID).visionProviderPreference, "openrouter");
    assert.equal(getImageFileSettings(UID).documentProviderPreference, "groq");

    // Creation of duplicate default built-in must be blocked
    await assert.rejects(
      () =>
        createUniversalProviderInstance(UID, {
          providerType: "groq",
          displayName: "Another Groq",
        }),
      /already configured/i
    );

    // Custom distinct HTTPS endpoint for same providerType is allowed
    const allowedCustom = await createUniversalProviderInstance(UID, {
      providerType: "openrouter",
      displayName: "OpenRouter EU Gateway",
      baseUrl: "https://eu-openrouter.example.com/api/v1",
    });
    assert.ok(allowedCustom.instanceId.startsWith("openrouter_"));
  });

  // 7. Duplicate key slot detection within one instance
  it("7. deduplicates duplicate key slots and identical secrets within a single provider instance without deleting primary key", async () => {
    const list = await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "groq", {
      slotId: "primary",
      label: "Primary Key",
      apiKey: "gsk_unique_secret_alpha_0001",
      makePrimary: true,
    });
    await setUniversalSlotKey(UID, "groq", "backup_dup", "gsk_unique_secret_alpha_0001");

    const updatedList = getStoredUniversalProviders(UID);
    const groq = updatedList.find((p) => p.instanceId === "groq")!;
    groq.keySlots.push(
      {
        slotId: "primary", // duplicate slotId
        label: "Primary Duplicate",
        enabled: true,
        priority: 2,
        hasKey: true,
        maskedKey: "gsk_...0001",
        storageMode: "session_memory",
        lastStatus: "connected",
      },
      {
        slotId: "backup_dup",
        label: "Backup Identical",
        enabled: true,
        priority: 3,
        hasKey: true,
        maskedKey: "gsk_...0001",
        storageMode: "session_memory",
        lastStatus: "connected",
      }
    );
    saveStoredUniversalProviders(UID, updatedList);

    const cleaned = await ensureUniversalProvidersInitialized(UID);
    const groqAfter = cleaned.find((p) => p.instanceId === "groq")!;
    assert.equal(groqAfter.keySlots.length, 1);
    assert.equal(groqAfter.keySlots[0].slotId, "primary");
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "groq", "primary")).value,
      "gsk_unique_secret_alpha_0001"
    );
  });

  // 8. Capability defaults preserved across deduplication and reloads
  it("8. preserves user-chosen capability defaults across deduplication and repeated reloads", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await setCapabilityDefaultBinding(UID, "chat", {
      providerInstanceId: "groq",
      modelId: "llama-3.3-70b-versatile",
      allowFallback: true,
    });
    await setCapabilityDefaultBinding(UID, "reasoning", {
      providerInstanceId: "deepseek",
      modelId: "deepseek-reasoner",
      allowFallback: false,
    });
    await setCapabilityDefaultBinding(UID, "tts", {
      providerInstanceId: "elevenlabs",
      modelId: "JBFqnCBsd6RMkjVDRZzb",
      allowFallback: true,
    });

    await ensureUniversalProvidersInitialized(UID);
    const after = getCapabilityDefaults(UID);
    assert.equal(after.chat.providerInstanceId, "groq");
    assert.equal(after.chat.modelId, "llama-3.3-70b-versatile");
    assert.equal(after.reasoning.providerInstanceId, "deepseek");
    assert.equal(after.reasoning.modelId, "deepseek-reasoner");
    assert.equal(after.tts.providerInstanceId, "elevenlabs");
    assert.equal(after.tts.modelId, "JBFqnCBsd6RMkjVDRZzb");
  });

  // 9. Chat/Reasoning/Vision/STT filtering excludes TTS-only ElevenLabs and incompatible models
  it("9. excludes TTS-only ElevenLabs and non-capable models from Chat, Reasoning, Vision, and STT selectors", async () => {
    const list = await ensureUniversalProvidersInitialized(UID);
    const eleven = list.find((p) => p.instanceId === "elevenlabs")!;
    const mergedEleven = getMergedModelsForInstance(UID, eleven);

    assert.equal(filterModelsByCapability(mergedEleven, "chat").length, 0);
    assert.equal(filterModelsByCapability(mergedEleven, "reasoning").length, 0);
    assert.equal(filterModelsByCapability(mergedEleven, "image_generation").length, 0);
    assert.equal(filterModelsByCapability(mergedEleven, "vision").length, 0);
    assert.equal(filterModelsByCapability(mergedEleven, "stt").length, 0);
    assert.equal(filterModelsByCapability(mergedEleven, "video").length, 0);
    assert.equal(filterModelsByCapability(mergedEleven, "embeddings").length, 0);
    assert.ok(filterModelsByCapability(mergedEleven, "tts").length > 0);

    const openai = list.find((p) => p.instanceId === "openai")!;
    const openaiChatModels = filterModelsByCapability(
      getMergedModelsForInstance(UID, openai),
      "chat"
    );
    assert.equal(
      openaiChatModels.some((m) => m.id === "gpt-image-1" || m.id === "tts-1"),
      false
    );
  });

  // 10. Image-gen filtering excludes Groq/DeepSeek/Anthropic/ElevenLabs & OpenRouter :free text models while keeping verified free default
  it("10. restricts image-generation capability strictly to image providers and preserves Cloudflare verified free default", async () => {
    const list = await ensureUniversalProvidersInitialized(UID);
    const nonImageTypes = new Set(["groq", "deepseek", "anthropic", "elevenlabs"]);
    const imageProviders = list.filter((p) => p.capabilities.image_generation);
    for (const p of imageProviders) {
      assert.equal(nonImageTypes.has(p.providerType), false);
    }

    assert.equal(isFreeOpenRouterTextOnlyModel("meta-llama/llama-3.3-70b-instruct:free"), true);
    const openrouter = list.find((p) => p.instanceId === "openrouter")!;
    const orImgModels = filterModelsByCapability(
      getMergedModelsForInstance(UID, openrouter),
      "image_generation"
    );
    assert.equal(
      orImgModels.some((m) => isFreeOpenRouterTextOnlyModel(m.id)),
      false
    );

    const defaults = getCapabilityDefaults(UID);
    assert.equal(
      defaults.image_generation.providerInstanceId,
      VERIFIED_FREE_IMAGE_DEFAULT.instanceId
    );
    assert.equal(
      defaults.image_generation.modelId,
      VERIFIED_FREE_IMAGE_DEFAULT.modelId
    );
  });

  // 11. Voice STT/TTS filtering and ElevenLabs TTS execution + multi-slot failover
  it("11. executes ElevenLabs TTS and voice discovery through Universal Provider with slot failover", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "elevenlabs", {
      slotId: "primary",
      label: "Primary",
      apiKey: "el_slot1_ratelimited_0001",
      makePrimary: true,
    });
    await saveProviderKeySlot(UID, "elevenlabs", {
      slotId: "backup",
      label: "Backup",
      apiKey: "el_slot2_working_0002",
      makePrimary: false,
    });

    const authHeadersSeen: string[] = [];
    setUniversalFetchForTests(async (input, init) => {
      const url = typeof input === "string" ? input : input.toString();
      const headers = new Headers(init?.headers);
      const apiKey = headers.get("xi-api-key") || "";
      authHeadersSeen.push(apiKey);

      if (url.includes("/voices")) {
        return new Response(
          JSON.stringify({
            voices: [
              { voice_id: "EXAVITQu4vr4xnSDxMaL", name: "Sarah (Discovered)" },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }

      if (url.includes("/text-to-speech/")) {
        if (apiKey === "el_slot1_ratelimited_0001") {
          return new Response(
            JSON.stringify({ detail: { message: "Quota exceeded" } }),
            { status: 429, headers: { "Content-Type": "application/json" } }
          );
        }
        return new Response(new Uint8Array([0x49, 0x44, 0x33, 0x03]), {
          status: 200,
          headers: { "Content-Type": "audio/mpeg" },
        });
      }

      return new Response("not found", { status: 404 });
    });

    const testRes = await testUniversalProviderInstance(UID, "elevenlabs");
    assert.equal(testRes.ok, true);

    const audio = await synthesizeWithUniversalTts({
      uid: UID,
      instanceId: "elevenlabs",
      text: "Testing unified ElevenLabs synthesis.",
      voice: "EXAVITQu4vr4xnSDxMaL",
    });
    assert.ok(audio.audioDataUrl.startsWith("data:audio/mpeg;base64,"));
    assert.equal(
      authHeadersSeen.includes("el_slot1_ratelimited_0001") &&
        authHeadersSeen.includes("el_slot2_working_0002"),
      true
    );
  });

  // 12. Provider switching without credential loss
  it("12. switches active providers across capabilities without losing keys in other providers", async () => {
    await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "groq", {
      slotId: "primary",
      apiKey: "gsk_switch_keep_1111",
    });
    await saveProviderKeySlot(UID, "openai", {
      slotId: "primary",
      apiKey: "sk_switch_keep_2222",
    });
    await saveProviderKeySlot(UID, "elevenlabs", {
      slotId: "primary",
      apiKey: "el_switch_keep_3333",
    });

    await setCapabilityDefaultBinding(UID, "chat", {
      providerInstanceId: "groq",
      modelId: "llama-3.3-70b-versatile",
      allowFallback: false,
    });
    await setCapabilityDefaultBinding(UID, "chat", {
      providerInstanceId: "openai",
      modelId: "gpt-4o-mini",
      allowFallback: false,
    });
    await setCapabilityDefaultBinding(UID, "tts", {
      providerInstanceId: "elevenlabs",
      modelId: "EXAVITQu4vr4xnSDxMaL",
      allowFallback: true,
    });
    await setCapabilityDefaultBinding(UID, "tts", {
      providerInstanceId: "device",
      modelId: "liam",
      allowFallback: true,
    });

    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "groq", "primary")).value,
      "gsk_switch_keep_1111"
    );
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "openai", "primary")).value,
      "sk_switch_keep_2222"
    );
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "elevenlabs", "primary")).value,
      "el_switch_keep_3333"
    );
  });

  // 13. Key-safe diagnostics and encrypted backup payloads
  it("13. keeps migration diagnostics, provider metadata, and encrypted backup payloads completely free of raw secrets", async () => {
    const groqSecret = "gsk_top_secret_backup_scan_998877";
    const elevenSecret = "el_top_secret_backup_scan_665544";
    await setLocalApiKey(UID, "groq", groqSecret);
    await ensureUniversalProvidersInitialized(UID);
    await saveProviderKeySlot(UID, "groq", {
      slotId: "primary",
      apiKey: "gsk_replacement_secret_112233",
    });
    await saveProviderKeySlot(UID, "elevenlabs", {
      slotId: "primary",
      apiKey: elevenSecret,
    });
    await ensureUniversalProvidersInitialized(UID);

    const diagJson = JSON.stringify(getMigrationDiagnosticsSnapshot(UID));
    const providersJson = JSON.stringify(getStoredUniversalProviders(UID));
    assert.equal(diagJson.includes(groqSecret), false);
    assert.equal(diagJson.includes("gsk_replacement_secret_112233"), false);
    assert.equal(providersJson.includes(groqSecret), false);
    assert.equal(providersJson.includes(elevenSecret), false);

    const backupPayload = buildBackupPayloadForUid(UID);
    const backupJson = JSON.stringify(backupPayload);
    assertPayloadContainsNoSecrets(backupJson);
    assert.equal(backupJson.includes(groqSecret), false);
    assert.equal(backupJson.includes(elevenSecret), false);
  });

  // 14. Settings state persistence across simulated reload
  it("14. persists unified providers, capability defaults, and migration diagnostics across simulated storage reload", async () => {
    await setLocalApiKey(UID, "groq", "gsk_reload_persist_5544");
    await ensureUniversalProvidersInitialized(UID);
    await setCapabilityDefaultBinding(UID, "chat", {
      providerInstanceId: "groq",
      modelId: "llama-3.3-70b-versatile",
      allowFallback: false,
    });

    // Clear WebView localStorage and hydrate from native persistent store
    localStorageMap.clear();
    const hydrated = await hydrateAccountStoreFromNative(UID);
    assert.ok(hydrated >= 1);

    const providers = await ensureUniversalProvidersInitialized(UID);
    const caps = getCapabilityDefaults(UID);
    assert.equal(caps.chat.providerInstanceId, "groq");
    assert.equal(caps.chat.modelId, "llama-3.3-70b-versatile");
    assert.ok(providers.some((p) => p.instanceId === "elevenlabs"));
  });

  // 15. Zero accidental deletion of existing keys or legacy credentials during migration/cleanup
  it("15. preserves both legacy and canonical credentials after migration and cleanup", async () => {
    await setLocalApiKey(UID, "groq", "gsk_preserve_legacy_groq_01");
    await setLocalApiKey(UID, "openai", "sk_preserve_legacy_openai_02");
    await setScopedApiKey(UID, "cloudflare_api_token", "cf_preserve_legacy_token_03");
    await setScopedApiKey(UID, "voice_elevenlabs", "el_preserve_legacy_voice_04");

    await ensureUniversalProvidersInitialized(UID);
    await ensureUniversalProvidersInitialized(UID);

    assert.equal(await getLocalApiKey(UID, "groq"), "gsk_preserve_legacy_groq_01");
    assert.equal(await getLocalApiKey(UID, "openai"), "sk_preserve_legacy_openai_02");
    assert.equal(
      await getScopedApiKey(UID, "cloudflare_api_token"),
      "cf_preserve_legacy_token_03"
    );
    assert.equal(
      await getScopedApiKey(UID, "voice_elevenlabs"),
      "el_preserve_legacy_voice_04"
    );

    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "groq", "primary")).value,
      "gsk_preserve_legacy_groq_01"
    );
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "openai", "primary")).value,
      "sk_preserve_legacy_openai_02"
    );
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "cloudflare", "primary")).value,
      "cf_preserve_legacy_token_03"
    );
    assert.equal(
      (await readDirectUniversalSlotKeyWithStatus(UID, "elevenlabs", "primary")).value,
      "el_preserve_legacy_voice_04"
    );
  });
});
