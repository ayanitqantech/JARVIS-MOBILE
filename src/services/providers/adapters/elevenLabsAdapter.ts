import type { UniversalModelRecord } from "../../../types/jarvis";
import { normalizeBaseUrl } from "./openaiCompatibleAdapter";
import { ProviderRequestError } from "../types";
import {
  buildProviderError,
  smartProviderFetch,
  uint8ArrayToBase64,
  withTimeoutSignal,
} from "../universalHttp";

export async function discoverElevenLabsVoices(params: {
  baseUrl?: string;
  apiKey: string;
  providerInstanceId?: string;
  signal?: AbortSignal;
}): Promise<UniversalModelRecord[]> {
  const base = normalizeBaseUrl(params.baseUrl || "https://api.elevenlabs.io/v1");
  const url = base.endsWith("/voices") ? base : `${base}/voices`;
  const { signal, cleanup } = withTimeoutSignal(params.signal, 18_000);
  try {
    const res = await smartProviderFetch({
      url,
      method: "GET",
      headers: {
        "xi-api-key": params.apiKey.trim(),
      },
      useProxy: false,
      signal,
    });
    const payload = (await res.json().catch(() => ({}))) as {
      voices?: Array<{
        voice_id?: string;
        name?: string;
        category?: string;
        description?: string;
      }>;
    };
    if (!res.ok) {
      throw buildProviderError(
        res.status,
        payload,
        "Failed to verify ElevenLabs API key and voices.",
        "ElevenLabs Speech",
        res.headers
      );
    }
    const voices = Array.isArray(payload.voices) ? payload.voices : [];
    return voices
      .filter((v) => v && typeof v.voice_id === "string" && v.voice_id.trim())
      .slice(0, 40)
      .map((v) => ({
        id: v.voice_id!.trim(),
        displayName: v.name
          ? `${v.name.trim()}${v.category ? ` (${v.category})` : ""}`
          : v.voice_id!.trim(),
        providerType: "elevenlabs" as const,
        providerInstanceId: params.providerInstanceId || "elevenlabs",
        description: v.description?.slice(0, 140),
        capabilities: {
          chat: false,
          reasoning: false,
          image_generation: false,
          vision: false,
          stt: false,
          tts: true,
          video: false,
          embeddings: false,
          document_analysis: false,
          streaming: false,
        },
        pricingTier: "paid" as const,
        pricingSummary: "ElevenLabs Multilingual v2 voice",
        inputModalities: ["text"],
        outputModalities: ["audio"],
        discovered: true,
      }));
  } finally {
    cleanup();
  }
}

export async function synthesizeElevenLabsTts(params: {
  baseUrl?: string;
  apiKey: string;
  voiceId?: string;
  text: string;
  speed?: number;
  signal?: AbortSignal;
}): Promise<{ audioDataUrl: string; mimeType: string }> {
  const base = normalizeBaseUrl(params.baseUrl || "https://api.elevenlabs.io/v1");
  const chosenVoice = (params.voiceId || "").trim();
  if (!chosenVoice) {
    throw new ProviderRequestError(
      "No ElevenLabs voice was selected or discovered yet. Refresh voices in Settings.",
      { errorType: "model", statusCode: 400 }
    );
  }
  const url = `${base}/text-to-speech/${encodeURIComponent(chosenVoice)}`;
  const { signal, cleanup } = withTimeoutSignal(params.signal, 35_000);
  try {
    const res = await smartProviderFetch({
      url,
      method: "POST",
      headers: {
        "xi-api-key": params.apiKey.trim(),
        "Content-Type": "application/json",
        Accept: "audio/mpeg",
      },
      body: {
        text: params.text.slice(0, 1500),
        model_id: "eleven_multilingual_v2",
        voice_settings: {
          stability: 0.48,
          similarity_boost: 0.72,
          speed: Math.min(Math.max(params.speed || 1.0, 0.7), 1.2),
        },
      },
      responseMode: "binary_base64",
      useProxy: false,
      signal,
    });

    if (!res.ok) {
      const errBody = await res.json().catch(() => ({}));
      throw buildProviderError(
        res.status,
        errBody,
        "ElevenLabs Speech synthesis failed.",
        "ElevenLabs Speech",
        res.headers
      );
    }

    const ct = (res.headers.get("content-type") || "").toLowerCase();
    if (ct.includes("application/json")) {
      const proxyData = (await res.json()) as {
        dataUrl?: string;
        mimeType?: string;
      };
      if (proxyData.dataUrl) {
        return {
          audioDataUrl: proxyData.dataUrl,
          mimeType: proxyData.mimeType || "audio/mpeg",
        };
      }
    }

    const bytes = new Uint8Array(await res.arrayBuffer());
    return {
      audioDataUrl: `data:audio/mpeg;base64,${uint8ArrayToBase64(bytes)}`,
      mimeType: "audio/mpeg",
    };
  } finally {
    cleanup();
  }
}
