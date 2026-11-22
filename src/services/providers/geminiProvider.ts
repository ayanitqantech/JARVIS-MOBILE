import {
  GoogleGenAI,
  ThinkingLevel,
  type GenerateContentResponse,
} from "@google/genai";
import {
  combineAbortSignals,
  extractCleanErrorMessage,
} from "./systemPromptBuilder";
import type {
  AIProvider,
  AIResponse,
  ConnectionTestResult,
  ProviderChatMessage,
  ProviderConfiguration,
  ThinkingDepth,
} from "./types";

export const GEMINI_MODELS = new Set([
  "gemini-4-hydrogen",
  "gemini-3.1-flash-lite",
]);

function mapThinkingLevel(level?: ThinkingDepth): ThinkingLevel {
  if (level === "LOW") return ThinkingLevel.LOW;
  if (level === "HIGH") return ThinkingLevel.HIGH;
  return ThinkingLevel.MEDIUM;
}

export class GeminiProvider implements AIProvider {
  readonly id = "gemini" as const;
  readonly name = "Google Gemini";

  private async callModel(
    ai: GoogleGenAI,
    model: string,
    messages: ProviderChatMessage[],
    systemInstruction: string,
    thinkingLevel: ThinkingDepth | undefined,
    externalSignal?: AbortSignal
  ): Promise<GenerateContentResponse> {
    const contents = messages.map((msg) => ({
      role: msg.role === "assistant" ? ("model" as const) : ("user" as const),
      parts: [{ text: msg.content.slice(0, 8000) }],
    }));

    const timeoutController = new AbortController();
    const timeoutId = window.setTimeout(() => timeoutController.abort(), 25000);
    const combinedSignal = combineAbortSignals(
      externalSignal,
      timeoutController.signal
    );

    const config: Record<string, unknown> = {
      systemInstruction,
      abortSignal: combinedSignal,
    };

    if (model === "gemini-4-hydrogen") {
      config.thinkingConfig = {
        thinkingLevel: mapThinkingLevel(thinkingLevel),
      };
    }

    try {
      return await ai.models.generateContent({
        model,
        contents,
        config,
      });
    } finally {
      window.clearTimeout(timeoutId);
    }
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
        "Google Gemini API key is missing. Add your API key in Settings > AI Provider."
      );
    }

    const ai = new GoogleGenAI({ apiKey });

    const requestedModel = GEMINI_MODELS.has(configuration.model)
      ? configuration.model
      : "gemini-3.1-flash-lite";

    let activeModel = requestedModel;
    let fallbackUsed = false;

    try {
      let response: GenerateContentResponse;
      try {
        response = await this.callModel(
          ai,
          activeModel,
          messages,
          systemInstruction,
          configuration.thinkingLevel,
          signal
        );
      } catch (primaryErr) {
        if (signal?.aborted) {
          throw new DOMException("Aborted", "AbortError");
        }
        const shouldFallback =
          Boolean(configuration.fallbackEnabled) &&
          activeModel !== "gemini-3.1-flash-lite";
        if (!shouldFallback) {
          throw primaryErr;
        }
        activeModel = "gemini-3.1-flash-lite";
        fallbackUsed = true;
        response = await this.callModel(
          ai,
          activeModel,
          messages,
          systemInstruction,
          configuration.thinkingLevel,
          signal
        );
      }

      const reply = (response.text || "").trim();
      if (!reply) {
        throw new Error(
          "Google Gemini returned an empty response. Please retry."
        );
      }

      return {
        reply,
        providerId: "gemini",
        modelUsed: activeModel,
        fallbackUsed,
      };
    } catch (err) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      const { message } = extractCleanErrorMessage(
        err,
        "Failed to generate response from Google Gemini."
      );
      throw new Error(message);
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
        message: "Google Gemini API key is missing.",
      };
    }

    const start = Date.now();
    try {
      await this.generateResponse(
        [{ role: "user", content: "Reply with OK." }],
        "Respond with OK only.",
        { ...configuration, fallbackEnabled: false },
        signal
      );
      return {
        ok: true,
        status: "connected",
        latencyMs: Date.now() - start,
        message: "Connected to Google Gemini successfully.",
      };
    } catch (err) {
      return {
        ok: false,
        status: "error",
        latencyMs: Date.now() - start,
        message:
          err instanceof Error
            ? err.message
            : "Google Gemini connection test failed.",
      };
    }
  }
}
