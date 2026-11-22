import { GoogleGenAI } from "@google/genai";
import {
  IMAGE_GEN_SLOT_LABELS,
  IMAGE_GEN_SLOT_ORDER,
} from "../constants/jarvisDefaults";
import type {
  ChatAttachment,
  GeneratedMediaItem,
  ImageGenSlotConfig,
  ImageGenSlotId,
} from "../types/jarvis";
import {
  getImageSlotsMeta,
  saveImageSlotMeta,
} from "./localAccountStore";
import { extractCleanErrorMessage } from "./providers/systemPromptBuilder";
import {
  getQuotaSlotState,
  recordSlotFailure,
  recordSlotSuccess,
  resetSlotAttention,
} from "./quotaManager";
import {
  getScopedApiKey,
  getStorageMode,
  maskApiKey,
  removeScopedApiKey,
  sanitizeSecretString,
  setScopedApiKey,
} from "./secureKeyStorage";
import { addTempMediaItem } from "./storageBudgetService";

const DEFAULT_FALLBACK_IMAGE_MODEL = "gemini-3.1-flash-lite-image";

function selectImageModelFromList(rawModels: Array<{ name?: string; supportedActions?: string[] }>): string {
  const candidates = rawModels
    .map((m) => ({
      id: (m.name || "").replace(/^models\//, "").trim(),
      lower: (m.name || "").replace(/^models\//, "").trim().toLowerCase(),
      actions: Array.isArray(m.supportedActions) ? m.supportedActions : [],
    }))
    .filter((m) => {
      if (!m.id) return false;
      const supportsGen =
        m.actions.length === 0 || m.actions.includes("generateContent");
      const isImageCapable =
        m.lower.includes("3.1-flash-lite-image") ||
        m.lower.includes("nano-banana") ||
        m.lower.includes("-image");
      const excluded =
        m.lower.includes("embed") ||
        m.lower.includes("tts") ||
        m.lower.includes("veo") ||
        m.lower.includes("lyria");
      return supportsGen && isImageCapable && !excluded;
    });

  if (candidates.length === 0) {
    return DEFAULT_FALLBACK_IMAGE_MODEL;
  }

  candidates.sort((a, b) => {
    const score = (id: string) => {
      if (id.includes("3.1-flash-lite-image")) return 100;
      if (id.includes("flash-image")) return 85;
      if (id.includes("nano-banana")) return 80;
      if (id.includes("pro-image")) return 70;
      return 40;
    };
    return score(b.lower) - score(a.lower);
  });

  return candidates[0].id;
}

export async function listImageGenSlots(uid: string): Promise<{
  slots: ImageGenSlotConfig[];
  sharedProjectWarning: string | null;
}> {
  const storageMode = getStorageMode();
  const metaMap = getImageSlotsMeta(uid);

  const slots: ImageGenSlotConfig[] = await Promise.all(
    IMAGE_GEN_SLOT_ORDER.map(async (slotId) => {
      const apiKey = (await getScopedApiKey(uid, slotId)).trim();
      const hasApiKey = Boolean(apiKey);
      const slotMeta = metaMap[slotId] || { enabled: true, projectHint: "" };
      const quota = getQuotaSlotState(uid, slotId, {
        hasApiKey,
        enabled: slotMeta.enabled,
      });

      let connectionStatus: ImageGenSlotConfig["connectionStatus"];
      let lastStatusMessage: string;

      if (!slotMeta.enabled) {
        connectionStatus = "disabled";
        lastStatusMessage = "Slot disabled by user.";
      } else if (!hasApiKey) {
        connectionStatus = "missing_key";
        lastStatusMessage = "No Gemini Image API key saved for this slot.";
      } else if (quota.availability === "auth_required") {
        connectionStatus = "error";
        lastStatusMessage =
          quota.lastErrorMessage || "API key authentication requires attention.";
      } else if (quota.availability === "cooldown" && quota.cooldownUntilMs) {
        const secs = Math.max(
          1,
          Math.ceil((quota.cooldownUntilMs - Date.now()) / 1000)
        );
        connectionStatus = "error";
        lastStatusMessage = `Rate limit cooldown active (~${secs}s remaining).`;
      } else if (quota.lastSuccessAtMs) {
        connectionStatus = "connected";
        lastStatusMessage =
          storageMode === "android_keystore"
            ? "Ready (Encrypted in Android Keystore)."
            : "Ready (Session memory).";
      } else {
        connectionStatus = "configured";
        lastStatusMessage = "API key configured locally.";
      }

      return {
        slotId,
        label: IMAGE_GEN_SLOT_LABELS[slotId],
        enabled: slotMeta.enabled,
        projectHint: slotMeta.projectHint || "",
        hasApiKey,
        maskedKey: maskApiKey(apiKey),
        storageMode,
        connectionStatus,
        lastStatusMessage,
        lastSuccessAtMs: quota.lastSuccessAtMs,
        lastError: quota.lastErrorMessage,
        quotaStatus: quota.availability,
        cooldownUntilMs: quota.cooldownUntilMs,
      };
    })
  );

  // Detect shared GCP project hint warnings across enabled/configured slots
  const configuredWithHints = slots.filter(
    (s) => s.enabled && s.hasApiKey && s.projectHint.trim().length > 0
  );
  const seenHints = new Map<string, string[]>();
  for (const s of configuredWithHints) {
    const norm = s.projectHint.trim().toLowerCase();
    seenHints.set(norm, [...(seenHints.get(norm) || []), s.label]);
  }
  const duplicateEntry = Array.from(seenHints.entries()).find(
    ([, labels]) => labels.length > 1
  );

  let sharedProjectWarning: string | null = null;
  if (duplicateEntry) {
    sharedProjectWarning = `Warning: ${duplicateEntry[1].join(
      " and "
    )} share project label "${duplicateEntry[0]}". Multiple API keys from the same Google Cloud project share the exact same quota pool and will rate-limit together.`;
  } else if (slots.filter((s) => s.hasApiKey && s.enabled).length >= 2) {
    sharedProjectWarning =
      "Tip: Assign API keys from separate Google Cloud projects across slots. Keys created inside the same Google Cloud project share a single quota pool.";
  }

  return { slots, sharedProjectWarning };
}

export async function configureImageGenSlot(params: {
  uid: string;
  slotId: ImageGenSlotId;
  apiKey?: string;
  enabled?: boolean;
  projectHint?: string;
}): Promise<{ ok: boolean; message: string }> {
  const { uid, slotId } = params;

  if (typeof params.enabled === "boolean" || typeof params.projectHint === "string") {
    saveImageSlotMeta(uid, slotId, {
      ...(typeof params.enabled === "boolean" ? { enabled: params.enabled } : {}),
      ...(typeof params.projectHint === "string"
        ? { projectHint: params.projectHint.trim().slice(0, 64) }
        : {}),
    });
  }

  const incomingKey = typeof params.apiKey === "string" ? params.apiKey.trim() : "";
  if (incomingKey) {
    const ai = new GoogleGenAI({ apiKey: incomingKey });
    try {
      const pager = await ai.models.list({ config: { pageSize: 50, queryBase: true } });
      const items: Array<{ name?: string; supportedActions?: string[] }> = [];
      for await (const m of pager) {
        items.push({ name: m.name, supportedActions: m.supportedActions });
      }
      selectImageModelFromList(items);
      await setScopedApiKey(uid, slotId, incomingKey);
      resetSlotAttention(uid, slotId);
      recordSlotSuccess(uid, slotId);
      return {
        ok: true,
        message: `${IMAGE_GEN_SLOT_LABELS[slotId]} validated and saved locally.`,
      };
    } catch (err) {
      const clean = extractCleanErrorMessage(
        err,
        "Gemini Image API key validation failed.",
        IMAGE_GEN_SLOT_LABELS[slotId]
      );
      throw new Error(sanitizeSecretString(clean.message));
    }
  }

  return {
    ok: true,
    message: `${IMAGE_GEN_SLOT_LABELS[slotId]} settings updated.`,
  };
}

export async function testImageGenSlot(
  uid: string,
  slotId: ImageGenSlotId
): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const apiKey = (await getScopedApiKey(uid, slotId)).trim();
  if (!apiKey) {
    return {
      ok: false,
      latencyMs: 0,
      message: `${IMAGE_GEN_SLOT_LABELS[slotId]} does not have an API key configured.`,
    };
  }

  const start = Date.now();
  const ai = new GoogleGenAI({ apiKey });
  try {
    const pager = await ai.models.list({ config: { pageSize: 50, queryBase: true } });
    const items: Array<{ name?: string; supportedActions?: string[] }> = [];
    for await (const m of pager) {
      items.push({ name: m.name, supportedActions: m.supportedActions });
    }
    const chosenModel = selectImageModelFromList(items);
    resetSlotAttention(uid, slotId);
    recordSlotSuccess(uid, slotId);
    return {
      ok: true,
      latencyMs: Date.now() - start,
      message: `${IMAGE_GEN_SLOT_LABELS[slotId]} authenticated (ready with ${chosenModel}).`,
    };
  } catch (err) {
    const clean = extractCleanErrorMessage(
      err,
      "Connection check failed.",
      IMAGE_GEN_SLOT_LABELS[slotId]
    );
    recordSlotFailure(uid, slotId, {
      errorType:
        clean.isAuthError || clean.isPermissionError
          ? "auth"
          : clean.isRateLimitError
            ? "quota"
            : clean.isNetworkError
              ? "network"
              : "other",
      message: clean.message,
    });
    return {
      ok: false,
      latencyMs: Date.now() - start,
      message: sanitizeSecretString(clean.message),
    };
  }
}

export async function removeImageGenSlotKey(
  uid: string,
  slotId: ImageGenSlotId
): Promise<void> {
  await removeScopedApiKey(uid, slotId);
  resetSlotAttention(uid, slotId);
}

export interface ImageGenerationResult {
  media: GeneratedMediaItem;
  caption: string;
  slotId: ImageGenSlotId;
  modelId: string;
  fallbackUsed: boolean;
  attemptedSlots: ImageGenSlotId[];
}

export async function generateImageWithSlots(params: {
  uid: string;
  prompt: string;
  attachments?: ChatAttachment[];
  aspectRatio?: "1:1" | "3:4" | "4:3" | "9:16" | "16:9";
  signal?: AbortSignal;
}): Promise<ImageGenerationResult> {
  const { uid, prompt, attachments, aspectRatio = "1:1", signal } = params;
  const metaMap = getImageSlotsMeta(uid);

  const attemptedSlots: ImageGenSlotId[] = [];
  const skipReasons: string[] = [];
  let sawQuotaFailure = false;

  for (let i = 0; i < IMAGE_GEN_SLOT_ORDER.length; i += 1) {
    const slotId = IMAGE_GEN_SLOT_ORDER[i];
    const label = IMAGE_GEN_SLOT_LABELS[slotId];
    const slotMeta = metaMap[slotId] || { enabled: true, projectHint: "" };

    if (!slotMeta.enabled) {
      skipReasons.push(`${label}: disabled`);
      continue;
    }

    const apiKey = (await getScopedApiKey(uid, slotId)).trim();
    if (!apiKey) {
      skipReasons.push(`${label}: missing API key`);
      continue;
    }

    const quota = getQuotaSlotState(uid, slotId, {
      hasApiKey: true,
      enabled: true,
    });
    if (quota.availability === "auth_required") {
      skipReasons.push(`${label}: auth attention required`);
      continue;
    }
    if (quota.availability === "cooldown") {
      skipReasons.push(`${label}: quota cooldown`);
      sawQuotaFailure = true;
      continue;
    }

    attemptedSlots.push(slotId);
    const ai = new GoogleGenAI({ apiKey });

    let modelId = DEFAULT_FALLBACK_IMAGE_MODEL;
    try {
      const pager = await ai.models.list({
        config: { pageSize: 50, queryBase: true, abortSignal: signal },
      });
      const discovered: Array<{ name?: string; supportedActions?: string[] }> = [];
      for await (const m of pager) {
        discovered.push({ name: m.name, supportedActions: m.supportedActions });
      }
      modelId = selectImageModelFromList(discovered);
    } catch (listErr) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const cleanList = extractCleanErrorMessage(listErr, "List failed", label);
      if (cleanList.isAuthError || cleanList.isPermissionError) {
        recordSlotFailure(uid, slotId, {
          errorType: "auth",
          message: cleanList.message,
        });
        throw new Error(`${label}: ${cleanList.message}`);
      }
      // Continue with fallback model id if listing failed transiently
    }

    const parts: Array<Record<string, unknown>> = [];
    if (Array.isArray(attachments)) {
      for (const att of attachments) {
        if (att.kind === "image" && att.base64Data) {
          parts.push({
            inlineData: {
              mimeType: att.mimeType,
              data: att.base64Data,
            },
          });
        }
      }
    }
    parts.push({ text: prompt.slice(0, 2000) });

    try {
      const response = await ai.models.generateContent({
        model: modelId,
        contents: { parts },
        config: {
          imageConfig: { aspectRatio },
          abortSignal: signal,
        },
      });

      let imageBase64 = "";
      let imageMime = "image/png";
      let captionText = "";

      for (const part of response.candidates?.[0]?.content?.parts ?? []) {
        if (part.inlineData?.data && !imageBase64) {
          imageBase64 = part.inlineData.data;
          imageMime = part.inlineData.mimeType || "image/png";
        } else if (part.text) {
          captionText += `${part.text}\n`;
        }
      }

      if (!imageBase64) {
        throw new Error(
          `${label} completed without returning image bytes.${
            captionText.trim() ? ` ${captionText.trim()}` : ""
          }`
        );
      }

      recordSlotSuccess(uid, slotId);

      const dataUrl = `data:${imageMime};base64,${imageBase64}`;
      const media: GeneratedMediaItem = {
        id: `img_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        kind: "image",
        mimeType: imageMime,
        dataUrl,
        promptSummary: prompt.trim().slice(0, 140),
        createdAtMs: Date.now(),
        slotId,
      };
      addTempMediaItem(uid, media);

      return {
        media,
        caption:
          captionText.trim() ||
          `Generated with ${label} (${modelId}). Stored temporarily on device until saved.`,
        slotId,
        modelId,
        fallbackUsed: attemptedSlots.length > 1 || sawQuotaFailure,
        attemptedSlots,
      };
    } catch (genErr) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const clean = extractCleanErrorMessage(
        genErr,
        "Image generation failed.",
        label
      );

      // Failover across slots strictly on retryable 429 / quota / rate-limit errors
      if (clean.isRateLimitError) {
        sawQuotaFailure = true;
        recordSlotFailure(uid, slotId, {
          errorType: "quota",
          message: clean.message,
        });
        skipReasons.push(`${label}: 429 quota exceeded`);
        continue;
      }

      if (clean.isAuthError || clean.isPermissionError) {
        recordSlotFailure(uid, slotId, {
          errorType: "auth",
          message: clean.message,
        });
        throw new Error(`${label}: ${clean.message}`);
      }

      recordSlotFailure(uid, slotId, {
        errorType: clean.isNetworkError ? "network" : "other",
        message: clean.message,
      });
      throw new Error(sanitizeSecretString(clean.message));
    }
  }

  if (attemptedSlots.length === 0 && !sawQuotaFailure) {
    throw new Error(
      "No Gemini Image Generation API key is configured. Add at least Slot 1 (Primary Gemini Image API) in Settings > Image & File APIs."
    );
  }

  throw new Error(
    `All configured Gemini Image API slots are unavailable or quota-limited (${skipReasons.join(
      "; "
    )}). Add another key from a separate Google Cloud project or wait for cooldown.`
  );
}
