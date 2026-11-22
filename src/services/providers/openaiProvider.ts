import {
  combineAbortSignals,
  extractCleanErrorMessage,
  validateCustomEndpoint,
} from "./systemPromptBuilder";
import type {
  AIProvider,
  AIResponse,
  ConnectionTestResult,
  ProviderChatMessage,
  ProviderConfiguration,
} from "./types";

const OFFICIAL_OPENAI_ENDPOINT = "https://api.openai.com/v1/chat/completions";

export const OPENAI_MODELS = new Set(["gpt-4o-mini", "gpt-4o"]);

interface OpenAIChatResponse {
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

export class OpenAIProvider implements AIProvider {
  readonly id = "openai" as const;
  readonly name = "OpenAI";

  private resolveEndpoint(customEndpoint?: string): string {
    const validated = validateCustomEndpoint(customEndpoint);
    return validated || OFFICIAL_OPENAI_ENDPOINT;
  }

  async generateResponse(
    messages: ProviderChatMessage[],
    systemInstruction: string,
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<AIResponse> {
    const apiKey = configuration.apiKey.trim();
    if (!apiKey) {
      throw new Error(
        "OpenAI API key is missing. Add your OpenAI key in Settings > AI Provider."
      );
    }

    const endpoint = this.resolveEndpoint(configuration.customEndpoint);
    const model = OPENAI_MODELS.has(configuration.model)
      ? configuration.model
      : "gpt-4o-mini";

    const timeoutController = new AbortController();
    const timeoutId = window.setTimeout(() => timeoutController.abort(), 25000);
    const combinedSignal = combineAbortSignals(signal, timeoutController.signal);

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

      const payload = (await res.json().catch(() => ({}))) as OpenAIChatResponse;

      if (!res.ok) {
        const apiMessage =
          payload?.error?.message || `OpenAI API returned HTTP ${res.status}`;
        throw new Error(
          JSON.stringify({ error: { code: res.status, message: apiMessage } })
        );
      }

      const reply = payload?.choices?.[0]?.message?.content?.trim() || "";
      if (!reply) {
        throw new Error("OpenAI returned an empty response. Please retry.");
      }

      return {
        reply,
        providerId: "openai",
        modelUsed: model,
        fallbackUsed: false,
      };
    } catch (err) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const { message } = extractCleanErrorMessage(
        err,
        "Failed to generate response from OpenAI."
      );
      throw new Error(message);
    } finally {
      window.clearTimeout(timeoutId);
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
        message: "OpenAI API key is missing.",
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
        message: "Connected to OpenAI successfully.",
      };
    } catch (err) {
      return {
        ok: false,
        status: "error",
        latencyMs: Date.now() - start,
        message:
          err instanceof Error ? err.message : "OpenAI connection test failed.",
      };
    }
  }
}
