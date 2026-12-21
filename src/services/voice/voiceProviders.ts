import { VOICE_PROVIDER_CATALOG } from "../../constants/jarvisDefaults";
import type {
  PublicVoiceProviderView,
  VoiceProviderId,
} from "../../types/jarvis";
import { apiFetch, parseApiErrorResponse } from "../apiClient";
import { getCapabilityDefaults } from "../localAccountStore";
import {
  ensureUniversalProvidersInitialized,
  removeProviderKeySlot,
  saveProviderKeySlot,
  synthesizeWithUniversalTts,
  testUniversalProviderInstance,
} from "../providers/universalProviderService";
import {
  getQuotaSlotState,
  recordSlotFailure,
  recordSlotSuccess,
  resetSlotAttention,
} from "../quotaManager";
import {
  getLocalApiKey,
  getScopedApiKey,
  getStorageMode,
  maskApiKey,
  readUniversalSlotKeyWithStatus,
  removeScopedApiKey,
  sanitizeSecretString,
} from "../secureKeyStorage";

const elevenLabsVoicesCache = new Map<
  string,
  Array<{ id: string; label: string; description?: string }>
>();

function toQuotaSlotId(providerId: VoiceProviderId) {
  switch (providerId) {
    case "gemini":
      return "voice_gemini" as const;
    case "elevenlabs":
      return "voice_elevenlabs" as const;
    case "openai":
      return "voice_openai" as const;
    case "device":
    default:
      return "voice_device" as const;
  }
}

async function resolveCanonicalVoiceKey(
  uid: string,
  providerId: Exclude<VoiceProviderId, "device" | "gemini">
): Promise<string> {
  try {
    const providers = await ensureUniversalProvidersInitialized(uid);
    const inst = providers.find((p) => p.instanceId === providerId);
    if (inst) {
      const enabledSlots = [...(inst.keySlots || [])]
        .filter((s) => s.enabled)
        .sort((a, b) => {
          if (a.slotId === inst.activeSlotId && b.slotId !== inst.activeSlotId) return -1;
          if (b.slotId === inst.activeSlotId && a.slotId !== inst.activeSlotId) return 1;
          return (a.priority || 99) - (b.priority || 99);
        });
      for (const slot of enabledSlots) {
        const res = await readUniversalSlotKeyWithStatus(uid, providerId, slot.slotId);
        if (res.value.trim()) return res.value.trim();
      }
    }
  } catch {
    // Fallback below
  }
  const slotId = toQuotaSlotId(providerId) as "voice_elevenlabs" | "voice_openai";
  const scoped = (await getScopedApiKey(uid, slotId)).trim();
  if (scoped) return scoped;
  if (providerId === "openai") {
    return (await getLocalApiKey(uid, "openai")).trim();
  }
  return "";
}

export async function listVoiceProviders(
  uid: string
): Promise<PublicVoiceProviderView[]> {
  const storageMode = getStorageMode();
  const ids: VoiceProviderId[] = ["device", "gemini", "elevenlabs", "openai"];
  const universalProviders = await ensureUniversalProvidersInitialized(uid).catch(
    () => []
  );

  return await Promise.all(
    ids.map(async (providerId) => {
      const meta = VOICE_PROVIDER_CATALOG[providerId];
      if (providerId === "device") {
        return {
          providerId,
          name: meta.name,
          requiresApiKey: false,
          hasApiKey: true,
          maskedKey: "",
          storageMode,
          capabilities: meta.capabilities,
          connectionStatus: "ready",
          lastStatusMessage:
            "Built-in iOS / Android / Browser Speech Recognition & Synthesis.",
          availableVoices: meta.defaultVoices,
        };
      }

      if (providerId === "gemini") {
        const keyResult = await readUniversalSlotKeyWithStatus(
          uid,
          "gemini",
          "primary"
        );
        const rawKey = keyResult.value || "";
        const hasKey = Boolean(rawKey);
        const quota = getQuotaSlotState(uid, "voice_gemini", { hasApiKey: hasKey });
        return {
          providerId,
          name: meta.name,
          requiresApiKey: true,
          hasApiKey: hasKey,
          maskedKey: hasKey ? maskApiKey(rawKey) : "",
          storageMode,
          capabilities: meta.capabilities,
          connectionStatus: !hasKey
            ? "missing_key"
            : quota.availability === "auth_required"
              ? "error"
              : quota.lastSuccessAtMs
                ? "connected"
                : "ready",
          lastStatusMessage: !hasKey
            ? "Add your Google AI Studio Gemini API key in Settings > API Configuration."
            : quota.availability === "auth_required" && quota.lastErrorMessage
              ? quota.lastErrorMessage
              : "Using your direct Google Gemini API key (on-device).",
          availableVoices: meta.defaultVoices,
        };
      }

      const slotId = toQuotaSlotId(providerId) as
        | "voice_elevenlabs"
        | "voice_openai";
      const apiKey = await resolveCanonicalVoiceKey(uid, providerId);
      const hasApiKey = Boolean(apiKey);
      const quota = getQuotaSlotState(uid, slotId, { hasApiKey });
      const uInst = universalProviders.find((p) => p.instanceId === providerId);

      let connectionStatus: PublicVoiceProviderView["connectionStatus"] =
        "missing_key";
      let lastStatusMessage = `Configure your ${meta.name} API key in Settings > AI Providers & Models.`;

      if (hasApiKey) {
        if (quota.availability === "auth_required") {
          connectionStatus = "error";
          lastStatusMessage =
            quota.lastErrorMessage || "Voice API key requires re-authentication.";
        } else if (quota.availability === "cooldown" && quota.cooldownUntilMs) {
          connectionStatus = "error";
          const secs = Math.max(
            1,
            Math.ceil((quota.cooldownUntilMs - Date.now()) / 1000)
          );
          lastStatusMessage = `Rate limit cooldown (~${secs}s remaining).`;
        } else if (quota.lastSuccessAtMs || uInst?.connectionStatus === "connected") {
          connectionStatus = "connected";
          lastStatusMessage =
            storageMode === "ios_keychain"
              ? "Verified · Encrypted in Apple Keychain."
              : storageMode === "android_keystore"
                ? "Verified · Encrypted in Android Keystore."
                : "Verified · Held in session memory.";
        } else {
          connectionStatus = "configured";
          lastStatusMessage = "Managed via AI Providers & Models.";
        }
      }

      const cachedEleven =
        providerId === "elevenlabs" ? elevenLabsVoicesCache.get(uid) : undefined;
      const discoveredEleven =
        providerId === "elevenlabs" &&
        uInst?.discoveredModels &&
        uInst.discoveredModels.length > 0
          ? uInst.discoveredModels.map((m) => ({
              id: m.id,
              label: m.displayName,
              description: m.description,
            }))
          : undefined;

      return {
        providerId,
        name: meta.name,
        requiresApiKey: true,
        hasApiKey,
        maskedKey: maskApiKey(apiKey),
        storageMode,
        capabilities: meta.capabilities,
        connectionStatus,
        lastStatusMessage,
        availableVoices:
          discoveredEleven && discoveredEleven.length > 0
            ? discoveredEleven
            : cachedEleven && cachedEleven.length > 0
              ? cachedEleven
              : meta.defaultVoices,
      };
    })
  );
}

export async function configureVoiceProviderKey(params: {
  uid: string;
  providerId: Exclude<VoiceProviderId, "device" | "gemini">;
  apiKey: string;
}): Promise<{ ok: boolean; message: string }> {
  const { uid, providerId, apiKey } = params;
  const trimmed = apiKey.trim();
  if (!trimmed) {
    throw new Error("Voice API key cannot be empty.");
  }

  const slotId = toQuotaSlotId(providerId) as
    | "voice_elevenlabs"
    | "voice_openai";

  const validation = await verifyVoiceApiKey(uid, providerId, trimmed);
  if (!validation.ok) {
    throw new Error(validation.message);
  }

  await saveProviderKeySlot(uid, providerId, {
    slotId: "primary",
    label: "Primary Key",
    apiKey: trimmed,
    makePrimary: true,
  });
  resetSlotAttention(uid, slotId);
  recordSlotSuccess(uid, slotId);
  return validation;
}

export async function testVoiceProviderConnection(
  uid: string,
  providerId: VoiceProviderId
): Promise<{ ok: boolean; message: string }> {
  if (providerId === "device") {
    return {
      ok: true,
      message: "Device Speech engine ready.",
    };
  }

  if (providerId === "gemini") {
    try {
      const res = await apiFetch("/api/gemini/voice/test", { method: "POST" });
      if (!res.ok) {
        const parsedErr = await parseApiErrorResponse(
          res,
          "Google Gemini Speech check failed."
        );
        recordSlotFailure(uid, "voice_gemini", {
          errorType: parsedErr.errorType === "quota" ? "quota" : "auth",
          message: parsedErr.message,
        });
        return { ok: false, message: parsedErr.message };
      }
      const data = (await res.json()) as { ok: boolean; message: string };
      if (data.ok) {
        resetSlotAttention(uid, "voice_gemini");
        recordSlotSuccess(uid, "voice_gemini");
      } else {
        recordSlotFailure(uid, "voice_gemini", {
          errorType: data.message.includes("429") ? "quota" : "auth",
          message: data.message,
        });
      }
      return data;
    } catch (err) {
      const msg = sanitizeSecretString(
        err instanceof Error
          ? err.message
          : "Google Gemini Speech check failed."
      );
      return { ok: false, message: msg };
    }
  }

  const slotId = toQuotaSlotId(providerId) as
    | "voice_elevenlabs"
    | "voice_openai";
  const key = await resolveCanonicalVoiceKey(uid, providerId);
  if (!key) {
    return {
      ok: false,
      message: `${VOICE_PROVIDER_CATALOG[providerId].name} API key is not configured.`,
    };
  }

  const res = await testUniversalProviderInstance(uid, providerId);
  if (res.ok) {
    resetSlotAttention(uid, slotId);
    recordSlotSuccess(uid, slotId);
  } else {
    recordSlotFailure(uid, slotId, {
      errorType: res.message.includes("429") ? "quota" : "auth",
      message: res.message,
    });
  }
  return { ok: res.ok, message: res.message };
}

export async function removeVoiceProviderKey(
  uid: string,
  providerId: Exclude<VoiceProviderId, "device" | "gemini">
): Promise<void> {
  const slotId = toQuotaSlotId(providerId) as
    | "voice_elevenlabs"
    | "voice_openai";
  await removeProviderKeySlot(uid, providerId, "primary").catch(() => undefined);
  await removeScopedApiKey(uid, slotId);
  resetSlotAttention(uid, slotId);
  if (providerId === "elevenlabs") {
    elevenLabsVoicesCache.delete(uid);
  }
}

async function verifyVoiceApiKey(
  uid: string,
  providerId: Exclude<VoiceProviderId, "device" | "gemini">,
  apiKey: string
): Promise<{ ok: boolean; message: string }> {
  try {
    if (providerId === "elevenlabs") {
      const res = await fetch("https://api.elevenlabs.io/v1/voices", {
        method: "GET",
        headers: {
          "xi-api-key": apiKey,
        },
      });
      if (!res.ok) {
        return {
          ok: false,
          message: `ElevenLabs authentication failed (HTTP ${res.status}).`,
        };
      }
      const data = (await res.json().catch(() => ({}))) as {
        voices?: Array<{ voice_id?: string; name?: string; category?: string }>;
      };
      if (Array.isArray(data.voices) && data.voices.length > 0) {
        elevenLabsVoicesCache.set(
          uid,
          data.voices
            .filter((v) => v.voice_id && v.name)
            .slice(0, 20)
            .map((v) => ({
              id: v.voice_id!,
              label: `${v.name}${v.category ? ` (${v.category})` : ""}`,
            }))
        );
      }
      return {
        ok: true,
        message: "ElevenLabs API key verified and voices loaded.",
      };
    }

    // OpenAI Speech check via models list
    const res = await fetch("https://api.openai.com/v1/models", {
      method: "GET",
      headers: {
        Authorization: `Bearer ${apiKey}`,
      },
    });
    if (!res.ok) {
      return {
        ok: false,
        message: `OpenAI authentication failed (HTTP ${res.status}).`,
      };
    }
    return {
      ok: true,
      message: "OpenAI Speech API key verified.",
    };
  } catch (err) {
    return {
      ok: false,
      message: sanitizeSecretString(
        err instanceof Error ? err.message : "Voice API verification failed."
      ),
    };
  }
}

export async function synthesizeExternalTtsAudio(params: {
  uid: string;
  providerId: Exclude<VoiceProviderId, "device">;
  text: string;
  voiceOptionId: string;
  speechRate: number;
  signal?: AbortSignal;
}): Promise<{ audioDataUrl: string; mimeType: string }> {
  const { uid, providerId, text, voiceOptionId, speechRate, signal } = params;
  const slotId = toQuotaSlotId(providerId) as
    | "voice_gemini"
    | "voice_elevenlabs"
    | "voice_openai";

  try {
    if (providerId === "gemini") {
      const validVoice = [
        "Puck",
        "Charon",
        "Kore",
        "Fenrir",
        "Zephyr",
      ].includes(voiceOptionId)
        ? voiceOptionId
        : "Kore";

      const res = await apiFetch("/api/gemini/tts", {
        method: "POST",
        signal,
        body: JSON.stringify({
          text: text.slice(0, 1500),
          voiceOptionId: validVoice,
        }),
      });

      if (!res.ok) {
        const parsedErr = await parseApiErrorResponse(
          res,
          "Gemini Speech synthesis failed."
        );
        recordSlotFailure(uid, slotId, {
          errorType:
            parsedErr.errorType === "quota"
              ? "quota"
              : parsedErr.errorType === "auth"
                ? "auth"
                : "other",
          message: parsedErr.message,
        });
        throw new Error(parsedErr.message);
      }

      const data = (await res.json()) as {
        audioDataUrl?: string;
        mimeType?: string;
      };
      if (!data.audioDataUrl) {
        throw new Error("Gemini Speech returned empty audio data.");
      }

      recordSlotSuccess(uid, slotId);
      return {
        audioDataUrl: data.audioDataUrl,
        mimeType: data.mimeType || "audio/wav",
      };
    }

    const out = await synthesizeWithUniversalTts({
      uid,
      instanceId: providerId,
      modelId: providerId === "openai" ? undefined : voiceOptionId || undefined,
      voice:
        providerId === "openai"
          ? ["alloy", "echo", "fable", "onyx", "nova", "shimmer"].includes(
              voiceOptionId
            )
            ? voiceOptionId
            : "alloy"
          : voiceOptionId || undefined,
      text,
      speed: speechRate,
      signal,
    });
    recordSlotSuccess(uid, slotId);
    return out;
  } catch (err) {
    if (err instanceof DOMException && err.name === "AbortError") {
      throw err;
    }
    const cleanMsg = sanitizeSecretString(
      err instanceof Error ? err.message : "Voice synthesis error."
    );
    if (providerId === "gemini") {
      recordSlotFailure(uid, slotId, {
        errorType: cleanMsg.includes("429")
          ? "quota"
          : cleanMsg.includes("401") || cleanMsg.toLowerCase().includes("key")
            ? "auth"
            : "other",
        message: cleanMsg,
      });
    }
    throw new Error(cleanMsg);
  }
}

export async function synthesizeTtsForCapabilityOrSettings(params: {
  uid: string;
  voiceApiProviderId: VoiceProviderId;
  text: string;
  voiceOptionId: string;
  speechRate: number;
  signal?: AbortSignal;
}): Promise<{ audioDataUrl: string; mimeType: string } | null> {
  const ttsBinding = getCapabilityDefaults(params.uid).tts;
  const boundInstance = ttsBinding?.providerInstanceId;

  if (
    boundInstance &&
    boundInstance !== "device" &&
    boundInstance !== "gemini" &&
    boundInstance !== "elevenlabs" &&
    boundInstance !== "openai"
  ) {
    return synthesizeWithUniversalTts({
      uid: params.uid,
      instanceId: boundInstance,
      modelId: ttsBinding.modelId || undefined,
      voice: params.voiceOptionId,
      text: params.text,
      speed: params.speechRate,
      signal: params.signal,
    });
  }

  if (params.voiceApiProviderId !== "device") {
    return synthesizeExternalTtsAudio({
      uid: params.uid,
      providerId: params.voiceApiProviderId,
      text: params.text,
      voiceOptionId: params.voiceOptionId,
      speechRate: params.speechRate,
      signal: params.signal,
    });
  }

  if (
    boundInstance === "gemini" ||
    boundInstance === "openai" ||
    boundInstance === "elevenlabs"
  ) {
    return synthesizeExternalTtsAudio({
      uid: params.uid,
      providerId: boundInstance,
      text: params.text,
      voiceOptionId: params.voiceOptionId,
      speechRate: params.speechRate,
      signal: params.signal,
    });
  }

  return null;
}

function blobToBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const url = String(reader.result || "");
      const idx = url.indexOf(",");
      resolve(idx !== -1 ? url.slice(idx + 1) : url);
    };
    reader.onerror = () => reject(new Error("Failed to read synthesized audio."));
    reader.readAsDataURL(blob);
  });
}
