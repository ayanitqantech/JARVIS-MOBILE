import type { RequestCapability } from "../../types/jarvis";
import { apiFetch, parseApiErrorResponse } from "../apiClient";
import { getCachedModels, setCachedModels } from "./modelCache";
import {
  combineAbortSignals,
  selectBestCompatibleModel,
} from "./systemPromptBuilder";
import {
  ProviderRequestError,
  type AIProvider,
  type AIResponse,
  type ConnectionTestResult,
  type DiscoveredModel,
  type GenerateResponseOptions,
  type KeyValidationResult,
  type ProviderChatMessage,
  type ProviderConfiguration,
} from "./types";

function parseSseDataLine(line: string): Record<string, unknown> | null {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  const payload = trimmed.slice(5).trim();
  if (!payload || payload === "[DONE]") return null;
  try {
    return JSON.parse(payload) as Record<string, unknown>;
  } catch {
    return null;
  }
}

export class GeminiProvider implements AIProvider {
  readonly id = "gemini" as const;
  readonly name = "Google Gemini";

  async discoverModels(
    configuration: ProviderConfiguration,
    options?: { forceRefresh?: boolean; signal?: AbortSignal }
  ): Promise<DiscoveredModel[]> {
    if (!options?.forceRefresh) {
      const cached = getCachedModels({
        cacheScope: configuration.cacheScope,
        providerId: this.id,
      });
      if (cached) {
        return cached;
      }
    }

    const timeoutController = new AbortController();
    const timeoutId = window.setTimeout(() => timeoutController.abort(), 20000);
    const combinedSignal = combineAbortSignals(
      options?.signal,
      timeoutController.signal
    );

    try {
      const endpoint = options?.forceRefresh
        ? "/api/gemini/models?refresh=1"
        : "/api/gemini/models";
      const res = await apiFetch(endpoint, {
        method: "GET",
        signal: combinedSignal,
      });

      if (!res.ok) {
        const parsedErr = await parseApiErrorResponse(
          res,
          "Failed to discover available Google Gemini models."
        );
        throw new ProviderRequestError(parsedErr.message, {
          errorType: parsedErr.errorType,
          statusCode: parsedErr.statusCode,
        });
      }

      const data = (await res.json()) as { models?: DiscoveredModel[] };
      const discovered = Array.isArray(data.models) ? data.models : [];

      if (discovered.length > 0) {
        setCachedModels({
          cacheScope: configuration.cacheScope,
          providerId: this.id,
          models: discovered,
        });
      }

      return discovered;
    } catch (err) {
      if (options?.signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (err instanceof ProviderRequestError) {
        throw err;
      }
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new ProviderRequestError(
          "Request timed out while contacting Google Gemini on server. Please retry.",
          { errorType: "network", statusCode: 408 }
        );
      }
      throw new ProviderRequestError(
        err instanceof Error
          ? err.message
          : "Failed to reach server for Google Gemini models.",
        { errorType: "network" }
      );
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  selectCompatibleModel(
    models: DiscoveredModel[],
    excludedModelIds?: ReadonlySet<string>,
    requiredCapability?: RequestCapability
  ): DiscoveredModel | null {
    const filtered = models.filter((m) => {
      if (!m.compatible) return false;
      if (requiredCapability === "vision") return m.supportsVision !== false;
      if (requiredCapability === "document_analysis") {
        return m.supportsDocuments !== false;
      }
      return true;
    });
    return selectBestCompatibleModel(filtered, excludedModelIds);
  }

  async validateApiKey(
    configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<KeyValidationResult> {
    const start = Date.now();
    try {
      const models = await this.discoverModels(configuration, {
        forceRefresh: true,
        signal,
      });
      const compatible = models.filter((m) => m.compatible);
      if (compatible.length === 0) {
        return {
          ok: false,
          status: "error",
          latencyMs: Date.now() - start,
          message:
            "Server Gemini connection succeeded, but no compatible text-generation Gemini models are available.",
          models,
        };
      }
      return {
        ok: true,
        status: "connected",
        latencyMs: Date.now() - start,
        message: "Google Gemini (Server-Managed) verified.",
        models,
      };
    } catch (err) {
      return {
        ok: false,
        status:
          err instanceof ProviderRequestError && err.statusCode === 503
            ? "missing_key"
            : "error",
        latencyMs: Date.now() - start,
        message:
          err instanceof Error
            ? err.message
            : "Google Gemini server verification failed.",
        models: [],
      };
    }
  }

  async generateResponse(
    messages: ProviderChatMessage[],
    systemInstruction: string,
    configuration: ProviderConfiguration,
    signal?: AbortSignal,
    options?: GenerateResponseOptions
  ): Promise<AIResponse> {
    const timeoutController = new AbortController();
    const timeoutId = window.setTimeout(() => timeoutController.abort(), 65000);
    const combinedSignal = combineAbortSignals(
      signal,
      timeoutController.signal
    );

    try {
      const res = await apiFetch("/api/gemini/chat/stream", {
        method: "POST",
        signal: combinedSignal,
        body: JSON.stringify({
          messages,
          systemInstruction,
          thinkingLevel: configuration.thinkingLevel || "MEDIUM",
          requiredCapability: options?.requiredCapability,
          ...(options?.preferredModelId
            ? { preferredModelId: options.preferredModelId }
            : {}),
        }),
      });

      if (!res.ok) {
        const parsedErr = await parseApiErrorResponse(
          res,
          "Failed to generate response from Google Gemini."
        );
        throw new ProviderRequestError(parsedErr.message, {
          errorType: parsedErr.errorType,
          statusCode: parsedErr.statusCode,
        });
      }

      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      if (contentType.includes("application/json") || !res.body) {
        const data = (await res.json()) as {
          reply?: string;
          modelId?: string;
        };
        const reply = (data.reply || "").trim();
        if (!reply) {
          throw new ProviderRequestError(
            "Google Gemini returned an empty response. Please retry.",
            { errorType: "other" }
          );
        }
        options?.onStreamText?.(reply, reply);
        return {
          reply,
          providerId: "gemini",
          modelId: data.modelId,
        };
      }

      const reader = res.body.getReader();
      const decoder = new TextDecoder("utf-8");
      let buffer = "";
      let accumulated = "";
      let resolvedModelId: string | undefined;
      let finalDoneReply: string | undefined;

      const processLine = (line: string) => {
        const evt = parseSseDataLine(line);
        if (!evt) return;

        if (evt.type === "meta" && typeof evt.modelId === "string") {
          resolvedModelId = evt.modelId;
        } else if (evt.type === "chunk" && typeof evt.text === "string") {
          accumulated += evt.text;
          options?.onStreamText?.(accumulated, evt.text);
        } else if (evt.type === "done") {
          if (typeof evt.modelId === "string") {
            resolvedModelId = evt.modelId;
          }
          if (typeof evt.reply === "string") {
            finalDoneReply = evt.reply;
          }
        } else if (evt.type === "error") {
          const errorType =
            evt.errorType === "auth" ||
            evt.errorType === "quota" ||
            evt.errorType === "model" ||
            evt.errorType === "network" ||
            evt.errorType === "unsupported"
              ? evt.errorType
              : "other";
          throw new ProviderRequestError(
            typeof evt.error === "string" && evt.error.trim()
              ? evt.error
              : "Google Gemini streaming failed.",
            {
              errorType,
              statusCode:
                typeof evt.statusCode === "number" ? evt.statusCode : undefined,
            }
          );
        }
      };

      while (true) {
        if (combinedSignal.aborted) {
          await reader.cancel().catch(() => {});
          throw new DOMException("Aborted", "AbortError");
        }
        const { value, done } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });

        let newlineIdx = buffer.indexOf("\n");
        while (newlineIdx !== -1) {
          const line = buffer.slice(0, newlineIdx);
          buffer = buffer.slice(newlineIdx + 1);
          processLine(line);
          newlineIdx = buffer.indexOf("\n");
        }
      }

      const trailing = decoder.decode();
      if (trailing) buffer += trailing;
      if (buffer.trim()) {
        for (const line of buffer.split("\n")) {
          processLine(line);
        }
      }

      const finalReply = (finalDoneReply || accumulated).trim();
      if (!finalReply) {
        throw new ProviderRequestError(
          "Google Gemini returned an empty response. Please retry.",
          { errorType: "other" }
        );
      }

      return {
        reply: finalReply,
        providerId: "gemini",
        modelId: resolvedModelId,
      };
    } catch (err) {
      if (signal?.aborted) {
        throw new DOMException("Aborted", "AbortError");
      }
      if (err instanceof ProviderRequestError) {
        throw err;
      }
      if (err instanceof DOMException && err.name === "AbortError") {
        throw new ProviderRequestError(
          "Request timed out while waiting for Google Gemini. Please retry.",
          { errorType: "network", statusCode: 408 }
        );
      }
      throw new ProviderRequestError(
        err instanceof Error
          ? err.message
          : "Network error reaching server Gemini endpoint.",
        { errorType: "network" }
      );
    } finally {
      window.clearTimeout(timeoutId);
    }
  }

  async testConnection(
    _configuration: ProviderConfiguration,
    signal?: AbortSignal
  ): Promise<ConnectionTestResult> {
    const start = Date.now();
    try {
      const res = await apiFetch("/api/gemini/test", {
        method: "POST",
        signal,
      });

      if (!res.ok) {
        const parsedErr = await parseApiErrorResponse(
          res,
          "Google Gemini server connection test failed."
        );
        return {
          ok: false,
          status: parsedErr.statusCode === 503 ? "missing_key" : "error",
          latencyMs: Date.now() - start,
          message: parsedErr.message,
        };
      }

      const data = (await res.json()) as Partial<ConnectionTestResult>;
      return {
        ok: Boolean(data.ok),
        status:
          data.status === "connected" ||
          data.status === "missing_key" ||
          data.status === "error"
            ? data.status
            : data.ok
              ? "connected"
              : "error",
        latencyMs:
          typeof data.latencyMs === "number"
            ? data.latencyMs
            : Date.now() - start,
        message:
          data.message ||
          (data.ok
            ? "Connected to Google Gemini on server successfully."
            : "Google Gemini server connection test failed."),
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
