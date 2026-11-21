import {
  extractCleanErrorMessage,
  validateCustomEndpoint,
} from "./systemPromptBuilder.ts";
import type {
  AIProvider,
  AIResponse,
  ConnectionTestResult,
  ProviderChatMessage,
  ProviderConfiguration,
} from "./types.ts";

const OFFICIAL_GROQ_ENDPOINT =
  "https://api.groq.com/openai/v1/chat/completions";

export const GROQ_MODELS = new Set([
  "llama-3.3-70b-versatile",
  "llama-3.1-8b-instant",
]);

interface OpenAICompatibleResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  error?: {
    message?: string;
    type?: string;
    code?: string | number;
  };
}

export class GroqProvider implements AIProvider {
  readonly id = "groq" as const;
  readonly name = "Groq";

  private resolveEndpoint(customEndpoint?: string): string {
    const validated = validateCustomEndpoint(customEndpoint);
    return validated || OFFICIAL_GROQ_ENDPOINT;
  }

  async generateResponse(
    messages: ProviderChatMessage[],
    systemInstruction: string,
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<AIResponse> {
    const apiKey = configuration.apiKey.trim();
    if (!apiKey) {
      throw new Error("Groq API key is missing. Add your Groq key in API Management.");
    }

    const endpoint = this.resolveEndpoint(configuration.customEndpoint);
    const model = GROQ_MODELS.has(configuration.model)
      ? configuration.model
      : "llama-3.3-70b-versatile";

    const timeoutController = new AbortController();
    const timeoutId = setTimeout(() => timeoutController.abort(), 25000);
    const combinedSignal = signal
      ? AbortSignal.any([signal, timeoutController.signal])
      : timeoutController.signal;

    try {
      const res = await fetch(endpoint, {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${apiKey}`,
        },
        signal: combinedSignal,
        body: JSON.stringify({
          model,
          messages: [
            { role: "system", content: systemInstruction },
            ...messages.map((m) => ({
              role: m.role,
              content: m.content,
            })),
          ],
          temperature: 0.7,
        }),
      });

      const payload = (await res
        .json()
        .catch(() => ({}))) as OpenAICompatibleResponse;

      if (!res.ok) {
        const apiMessage =
          payload?.error?.message || `Groq API returned HTTP ${res.status}`;
        const err = new Error(
          JSON.stringify({ error: { code: res.status, message: apiMessage } })
        );
        throw err;
      }

      const reply = payload?.choices?.[0]?.message?.content?.trim() || "";
      if (!reply) {
        throw new Error("Groq returned an empty response. Please retry.");
      }

      return {
        reply,
        providerId: "groq",
        modelUsed: model,
        fallbackUsed: false,
      };
    } catch (err) {
      const { message } = extractCleanErrorMessage(
        err,
        "Failed to generate response from Groq."
      );
      throw new Error(message);
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async testConnection(
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<ConnectionTestResult> {
    const apiKey = configuration.apiKey.trim();
    if (!apiKey) {
      return {
        ok: false,
        status: "missing_key",
        latencyMs: 0,
        message: "Groq API key is missing.",
      };
    }

    const start = Date.now();
    try {
      await this.generateResponse(
        [{ role: "user", content: "Reply with OK." }],
        "Respond with OK only.",
        configuration,
        signal
      );
      return {
        ok: true,
        status: "connected",
        latencyMs: Date.now() - start,
        message: "Connected to Groq successfully.",
      };
    } catch (err) {
      return {
        ok: false,
        status: "error",
        latencyMs: Date.now() - start,
        message:
          err instanceof Error ? err.message : "Groq connection test failed.",
      };
    }
  }
}
