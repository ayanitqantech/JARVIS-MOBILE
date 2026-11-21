import {
  GoogleGenAI,
  ThinkingLevel,
  type GenerateContentResponse,
} from "@google/genai";
import { extractCleanErrorMessage } from "./systemPromptBuilder.ts";
import type {
  AIProvider,
  AIResponse,
  ConnectionTestResult,
  ProviderChatMessage,
  ProviderConfiguration,
  ThinkingDepth,
} from "./types.ts";

export const GEMINI_MODELS = new Set([
  "gemini-3.1-flash-lite",
  "gemini-4-hydrogen",
]);

function mapThinkingLevel(level?: ThinkingDepth): ThinkingLevel {
  if (level === "LOW") return ThinkingLevel.LOW;
  if (level === "HIGH") return ThinkingLevel.HIGH;
  return ThinkingLevel.MEDIUM;
}

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error("Request timed out while waiting for Google Gemini."));
    }, ms);
    promise.then(
      (val) => {
        clearTimeout(timer);
        resolve(val);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      }
    );
  });
}

export class GeminiProvider implements AIProvider {
  readonly id = "gemini" as const;
  readonly name = "Google Gemini";

  private async callModel(
    ai: GoogleGenAI,
    model: string,
    messages: ProviderChatMessage[],
    systemInstruction: string,
    thinkingLevel?: ThinkingDepth
  ): Promise<GenerateContentResponse> {
    const contents = messages.map((msg) => ({
      role: msg.role === "assistant" ? ("model" as const) : ("user" as const),
      parts: [{ text: msg.content.slice(0, 8000) }],
    }));

    const config: Record<string, unknown> = {
      systemInstruction,
    };

    if (model === "gemini-4-hydrogen") {
      config.thinkingConfig = {
        thinkingLevel: mapThinkingLevel(thinkingLevel),
      };
    }

    return await withTimeout(
      ai.models.generateContent({
        model,
        contents,
        config,
      }),
      25000
    );
  }

  async generateResponse(
    messages: ProviderChatMessage[],
    systemInstruction: string,
    configuration: ProviderConfiguration
  ): Promise<AIResponse> {
    const apiKey = configuration.apiKey.trim();
    if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
      throw new Error(
        "Google Gemini API key is missing. Set GEMINI_API_KEY in Settings > Secrets or API Management."
      );
    }

    const ai = new GoogleGenAI({
      apiKey,
      httpOptions: {
        headers: {
          "User-Agent": "aistudio-build",
        },
      },
    });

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
          configuration.thinkingLevel
        );
      } catch (primaryErr) {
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
          configuration.thinkingLevel
        );
      }

      const reply = (response.text || "").trim();
      if (!reply) {
        throw new Error("Google Gemini returned an empty response. Please retry.");
      }

      return {
        reply,
        providerId: "gemini",
        modelUsed: activeModel,
        fallbackUsed,
      };
    } catch (err) {
      const { message } = extractCleanErrorMessage(
        err,
        "Failed to generate response from Google Gemini."
      );
      throw new Error(message);
    }
  }

  async testConnection(
    configuration: ProviderConfiguration
  ): Promise<ConnectionTestResult> {
    const apiKey = configuration.apiKey.trim();
    if (!apiKey || apiKey === "MY_GEMINI_API_KEY") {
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
        { ...configuration, fallbackEnabled: false }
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
