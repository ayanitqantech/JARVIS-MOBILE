import type { UniversalModelRecord } from "../../../types/jarvis";
import { extractDocumentedRateLimitHeaders } from "../../quotaManager";
import {
  ProviderRequestError,
  type GenerateResponseOptions,
  type ProviderChatMessage,
} from "../types";
import {
  buildProviderError,
  consumeSseStream,
  smartProviderFetch,
  withTimeoutSignal,
} from "../universalHttp";

const ANTHROPIC_BASE_DEFAULT = "https://api.anthropic.com/v1";
const ANTHROPIC_API_VERSION = "2023-06-01";

function buildAnthropicHeaders(
  apiKey: string,
  extra?: Record<string, string>
): Record<string, string> {
  return {
    "x-api-key": apiKey.trim(),
    "anthropic-version": ANTHROPIC_API_VERSION,
    "anthropic-dangerous-direct-browser-access": "true",
    "Content-Type": "application/json",
    ...(extra || {}),
  };
}

function formatAnthropicMessages(
  messages: ProviderChatMessage[]
): Array<{ role: "user" | "assistant"; content: string | Array<Record<string, unknown>> }> {
  const formatted: Array<{
    role: "user" | "assistant";
    content: string | Array<Record<string, unknown>>;
  }> = [];

  for (const m of messages) {
    const attachments = Array.isArray(m.attachments) ? m.attachments : [];
    let content: string | Array<Record<string, unknown>> = m.content;
    if (attachments.length > 0) {
      const blocks: Array<Record<string, unknown>> = [];
      let textAccum = m.content;
      for (const att of attachments) {
        if (att.extractedText) {
          textAccum = `${textAccum}\n\n[Attached File: ${att.name}]\n${att.extractedText.slice(0, 14000)}`.trim();
        } else if (att.kind === "image" && att.base64Data) {
          blocks.push({
            type: "image",
            source: {
              type: "base64",
              media_type: att.mimeType || "image/png",
              data: att.base64Data,
            },
          });
        } else if (att.mimeType === "application/pdf" && att.base64Data) {
          blocks.push({
            type: "document",
            source: {
              type: "base64",
              media_type: "application/pdf",
              data: att.base64Data,
            },
          });
        }
      }
      if (blocks.length > 0) {
        blocks.push({
          type: "text",
          text: textAccum || "Analyze the attached file.",
        });
        content = blocks;
      } else {
        content = textAccum;
      }
    }

    // Anthropic requires alternating user/assistant turns; merge consecutive identical roles cleanly
    const prev = formatted[formatted.length - 1];
    if (prev && prev.role === m.role) {
      const prevBlocks = Array.isArray(prev.content)
        ? prev.content
        : [{ type: "text", text: prev.content }];
      const currBlocks = Array.isArray(content)
        ? content
        : [{ type: "text", text: content }];
      prev.content = [...prevBlocks, ...currBlocks];
    } else {
      formatted.push({ role: m.role, content });
    }
  }

  return formatted;
}

export async function discoverAnthropicModels(params: {
  baseUrl?: string;
  apiKey: string;
  providerInstanceId?: string;
  useProxy?: boolean;
  signal?: AbortSignal;
}): Promise<UniversalModelRecord[]> {
  const base = (params.baseUrl || ANTHROPIC_BASE_DEFAULT).replace(/\/+$/, "");
  const { signal, cleanup } = withTimeoutSignal(params.signal, 15_000);
  try {
    const res = await smartProviderFetch({
      url: `${base}/models`,
      method: "GET",
      headers: buildAnthropicHeaders(params.apiKey),
      useProxy: params.useProxy,
      signal,
    });
    const payload = (await res.json().catch(() => ({}))) as {
      data?: Array<{ id?: string; display_name?: string }>;
    };
    if (!res.ok) {
      throw buildProviderError(
        res.status,
        payload,
        "Failed to discover Anthropic models.",
        "Anthropic",
        res.headers
      );
    }
    return (payload.data || [])
      .filter((m) => m && typeof m.id === "string" && m.id.trim().length > 0)
      .map((m) => {
        const id = m.id!.trim();
        const lower = id.toLowerCase();
        const supportsReasoning =
          lower.includes("claude-3-7") ||
          lower.includes("claude-sonnet-4") ||
          lower.includes("claude-opus-4") ||
          lower.includes("claude-haiku-4");
        return {
          id,
          displayName: m.display_name || id,
          providerType: "anthropic",
          providerInstanceId: params.providerInstanceId,
          contextWindow: 200_000,
          capabilities: {
            chat: true,
            reasoning: supportsReasoning,
            image_generation: false,
            vision: true,
            stt: false,
            tts: false,
            video: false,
            embeddings: false,
            document_analysis: true,
            streaming: true,
          },
          pricingTier: "paid",
          pricingSummary: "Anthropic Messages API · paid credits",
          inputModalities: ["text", "image", "pdf"],
          outputModalities: ["text"],
          discovered: true,
        } satisfies UniversalModelRecord;
      });
  } finally {
    cleanup();
  }
}

export async function executeAnthropicMessages(params: {
  baseUrl?: string;
  apiKey: string;
  modelId: string;
  messages: ProviderChatMessage[];
  systemInstruction: string;
  useProxy?: boolean;
  signal?: AbortSignal;
  options?: GenerateResponseOptions;
}): Promise<{
  reply: string;
  modelId: string;
  rateLimitHeaders: Record<string, string> | null;
}> {
  const base = (params.baseUrl || ANTHROPIC_BASE_DEFAULT).replace(/\/+$/, "");
  const streamRequested = Boolean(params.options?.onStreamText);
  const modelId = (params.modelId || "").trim();
  if (!modelId) {
    throw new ProviderRequestError(
      "No compatible Anthropic model was selected or discovered yet. Refresh models in Settings.",
      { errorType: "model", statusCode: 400 }
    );
  }
  const { signal, cleanup } = withTimeoutSignal(params.signal, 60_000);

  try {
    const res = await smartProviderFetch({
      url: `${base}/messages`,
      method: "POST",
      headers: buildAnthropicHeaders(params.apiKey),
      body: {
        model: modelId,
        max_tokens: 4096,
        system: params.systemInstruction,
        messages: formatAnthropicMessages(params.messages),
        ...(streamRequested ? { stream: true } : {}),
      },
      stream: streamRequested,
      responseMode: streamRequested ? "stream" : "json",
      useProxy: params.useProxy,
      signal,
    });

    const rateLimitHeaders = extractDocumentedRateLimitHeaders(res.headers);
    if (!res.ok) {
      const errBody = await res.json().catch(async () => await res.text().catch(() => ""));
      throw buildProviderError(
        res.status,
        errBody,
        "Anthropic Messages request failed.",
        "Anthropic",
        res.headers
      );
    }

    const contentType = (res.headers.get("content-type") || "").toLowerCase();
    if (contentType.includes("text/event-stream") && res.body) {
      let accumulated = "";
      let resolvedModel = params.modelId;
      await consumeSseStream(res.body, signal, (evt) => {
        if (!evt.data || evt.data === "[DONE]") return;
        try {
          const parsed = JSON.parse(evt.data) as {
            type?: string;
            message?: { model?: string };
            delta?: { type?: string; text?: string };
          };
          if (parsed.type === "message_start" && parsed.message?.model) {
            resolvedModel = parsed.message.model;
          } else if (
            parsed.type === "content_block_delta" &&
            parsed.delta?.type === "text_delta" &&
            typeof parsed.delta.text === "string"
          ) {
            accumulated += parsed.delta.text;
            params.options?.onStreamText?.(accumulated, parsed.delta.text);
          }
        } catch {
          // Ignore ping / non-JSON SSE lines
        }
      });
      const finalReply = accumulated.trim();
      if (!finalReply) {
        throw new ProviderRequestError(
          "Anthropic stream completed without text output.",
          { errorType: "other", rateLimitHeaders }
        );
      }
      return { reply: finalReply, modelId: resolvedModel, rateLimitHeaders };
    }

    const payload = (await res.json().catch(() => ({}))) as {
      model?: string;
      content?: Array<{ type?: string; text?: string }>;
    };
    const reply = (payload.content || [])
      .filter((c) => c.type === "text" && typeof c.text === "string")
      .map((c) => c.text!)
      .join("")
      .trim();

    if (!reply) {
      throw new ProviderRequestError("Anthropic returned an empty response.", {
        errorType: "other",
        rateLimitHeaders,
      });
    }
    params.options?.onStreamText?.(reply, reply);
    return {
      reply,
      modelId: payload.model || params.modelId,
      rateLimitHeaders,
    };
  } finally {
    cleanup();
  }
}
