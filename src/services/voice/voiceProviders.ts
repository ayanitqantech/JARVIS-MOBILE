import { VOICE_PROVIDER_CATALOG } from "../../constants/jarvisDefaults";
import type {
  PublicVoiceProviderView,
  VoiceProviderId,
} from "../../types/jarvis";
import { apiFetch, parseApiErrorResponse } from "../apiClient";
import { getCapabilityDefaults } from "../localAccountStore";
import { synthesizeWithUniversalTts } from "../providers/universalProviderService";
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
  removeScopedApiKey,
  sanitizeSecretString,
  setScopedApiKey,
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

export async function listVoiceProviders(
  uid: string
): Promise<PublicVoiceProviderView[]> {
  const storageMode = getStorageMode();
  const ids: VoiceProviderId[] = ["device", "gemini", "elevenlabs", "openai"];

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
            "Built-in Android / Browser Speech Recognition & Synthesis.",
          availableVoices: meta.defaultVoices,
        };
      }

      if (providerId === "gemini") {
        const quota = getQuotaSlotState(uid, "voice_gemini", { hasApiKey: true });
        return {
          providerId,
          name: meta.name,
          requiresApiKey: false,
          hasApiKey: true,
          maskedKey: "Server-Managed",
          storageMode: "server_managed",
          capabilities: meta.capabilities,
          connectionStatus:
            quota.availability === "auth_required"
              ? "error"
              : quota.lastSuccessAtMs
                ? "connected"
                : "ready",
          lastStatusMessage:
            quota.availability === "auth_required" && quota.lastErrorMessage
              ? quota.lastErrorMessage
              : "Handled on server via Google Gemini Speech (TTS).",
          availableVoices: meta.defaultVoices,
        };
      }

      const slotId = toQuotaSlotId(providerId) as
        | "voice_elevenlabs"
        | "voice_openai";
      const apiKey = (await getScopedApiKey(uid, slotId)).trim();
      const hasApiKey = Boolean(apiKey);
      const quota = getQuotaSlotState(uid, slotId, { hasApiKey });

      let connectionStatus: PublicVoiceProviderView["connectionStatus"] =
        "missing_key";
      let lastStatusMessage = `Add your own ${meta.name} API key to enable voice output.`;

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
        } else if (quota.lastSuccessAtMs) {
          connectionStatus = "connected";
          lastStatusMessage =
            storageMode === "android_keystore"
              ? "Verified · Encrypted in Android Keystore."
              : "Verified · Held in session memory.";
        } else {
          connectionStatus = "configured";
          lastStatusMessage = "API key saved locally.";
        }
      }

      const cachedEleven =
        providerId === "elevenlabs" ? elevenLabsVoicesCache.get(uid) : undefined;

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
          cachedEleven && cachedEleven.length > 0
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

  await setScopedApiKey(uid, slotId, trimmed);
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
  const key = (await getScopedApiKey(uid, slotId)).trim();
  if (!key) {
    return {
      ok: false,
      message: `${VOICE_PROVIDER_CATALOG[providerId].name} API key is not configured.`,
    };
  }

  const res = await verifyVoiceApiKey(uid, providerId, key);
  if (res.ok) {
    resetSlotAttention(uid, slotId);
    recordSlotSuccess(uid, slotId);
  } else {
    recordSlotFailure(uid, slotId, {
      errorType: res.message.includes("429") ? "quota" : "auth",
      message: res.message,
    });
  }
  return res;
}

export async function removeVoiceProviderKey(
  uid: string,
  providerId: Exclude<VoiceProviderId, "device" | "gemini">
): Promise<void> {
  const slotId = toQuotaSlotId(providerId) as
    | "voice_elevenlabs"
    | "voice_openai";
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

    let apiKey = (await getScopedApiKey(uid, slotId)).trim();
    if (!apiKey && providerId === "openai") {
      apiKey = (await getLocalApiKey(uid, "openai")).trim();
    }
    if (!apiKey) {
      throw new Error(
        `${VOICE_PROVIDER_CATALOG[providerId].name} API key is missing.`
      );
    }

    if (providerId === "elevenlabs") {
      const chosenVoice = voiceOptionId || "EXAVITQu4vr4xnSDxMaL";
      const res = await fetch(
        `https://api.elevenlabs.io/v1/text-to-speech/${encodeURIComponent(chosenVoice)}`,
        {
          method: "POST",
          headers: {
            "xi-api-key": apiKey,
            "Content-Type": "application/json",
            Accept: "audio/mpeg",
          },
          signal,
          body: JSON.stringify({
            text: text.slice(0, 1500),
            model_id: "eleven_multilingual_v2",
            voice_settings: {
              stability: 0.48,
              similarity_boost: 0.72,
              speed: Math.min(Math.max(speechRate, 0.7), 1.2),
            },
          }),
        }
      );

      if (!res.ok) {
        const msg = `ElevenLabs TTS failed (HTTP ${res.status}).`;
        recordSlotFailure(uid, slotId, {
          errorType:
            res.status === 429 ? "quota" : res.status === 401 ? "auth" : "other",
          retryAfterHeader: res.headers.get("retry-after"),
          message: msg,
        });
        throw new Error(msg);
      }

      const blob = await res.blob();
      const base64 = await blobToBase64(blob);
      recordSlotSuccess(uid, slotId);
      return {
        audioDataUrl: `data:audio/mpeg;base64,${base64}`,
        mimeType: "audio/mpeg",
      };
    }

    // OpenAI Speech
    const voice = [
      "alloy",
      "echo",
      "fable",
      "onyx",
      "nova",
      "shimmer",
    ].includes(voiceOptionId)
      ? voiceOptionId
      : "alloy";
    const requestSpeech = async (model: string) =>
      fetch("https://api.openai.com/v1/audio/speech", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey}`,
          "Content-Type": "application/json",
        },
        signal,
        body: JSON.stringify({
          model,
          voice,
          input: text.slice(0, 1500),
          speed: Math.min(Math.max(speechRate, 0.7), 1.5),
          response_format: "mp3",
        }),
      });

    let res = await requestSpeech("gpt-4o-mini-tts");
    if (res.status === 404) {
      res = await requestSpeech("tts-1");
    }

    if (!res.ok) {
      const msg = `OpenAI Speech failed (HTTP ${res.status}).`;
      recordSlotFailure(uid, slotId, {
        errorType:
          res.status === 429 ? "quota" : res.status === 401 ? "auth" : "other",
        retryAfterHeader: res.headers.get("retry-after"),
        message: msg,
      });
      throw new Error(msg);
    }

    const blob = await res.blob();
    const base64 = await blobToBase64(blob);
    recordSlotSuccess(uid, slotId);
    return {
      audioDataUrl: `data:audio/mpeg;base64,${base64}`,
      mimeType: "audio/mpeg",
    };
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

  if (boundInstance === "gemini" || boundInstance === "openai") {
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
