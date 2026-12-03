import {
  classifyServerGeminiError,
  getServerGeminiTtsClient,
  isServerGeminiConfigured,
  ServerGeminiError,
} from "./geminiClient";

const VALID_GEMINI_VOICES = new Set([
  "Puck",
  "Charon",
  "Kore",
  "Fenrir",
  "Zephyr",
]);

export async function testServerGeminiVoice(): Promise<{
  ok: boolean;
  message: string;
}> {
  if (!isServerGeminiConfigured()) {
    return {
      ok: false,
      message:
        "Server GEMINI_API_KEY is not configured yet. Add it in Settings > Secrets.",
    };
  }

  try {
    const ai = getServerGeminiTtsClient();
    const pager = await ai.models.list({
      config: { pageSize: 20, queryBase: true },
    });
    for await (const _m of pager) {
      break;
    }
    return {
      ok: true,
      message: "Google Gemini Speech (Server-Managed) is ready.",
    };
  } catch (err) {
    const clean = classifyServerGeminiError(
      err,
      "Google Gemini Speech check failed.",
      "Google Gemini Speech"
    );
    return {
      ok: false,
      message: clean.message,
    };
  }
}

export async function synthesizeServerGeminiTts(params: {
  text: string;
  voiceOptionId: string;
  signal?: AbortSignal;
}): Promise<{ audioDataUrl: string; mimeType: string }> {
  const ai = getServerGeminiTtsClient();
  const validVoice = VALID_GEMINI_VOICES.has(params.voiceOptionId)
    ? params.voiceOptionId
    : "Kore";

  const text = (params.text || "").trim().slice(0, 1500);
  if (!text) {
    throw new ServerGeminiError("Speech text cannot be empty.", {
      errorType: "unsupported",
      statusCode: 400,
    });
  }

  try {
    const response = await ai.models.generateContent({
      model: "gemini-3.8-flash-lite-tts",
      contents: [
        {
          role: "user",
          parts: [{ text }],
        },
      ],
      config: {
        responseModalities: ["AUDIO"],
        speechConfig: {
          voiceConfig: {
            prebuiltVoiceConfig: { voiceName: validVoice },
          },
        },
        abortSignal: params.signal,
      },
    });

    const inline = response.candidates?.[0]?.content?.parts?.[0]?.inlineData;
    if (!inline?.data) {
      throw new ServerGeminiError(
        "Gemini Speech returned empty audio data.",
        { errorType: "other", statusCode: 502 }
      );
    }

    const mimeType = inline.mimeType || "audio/wav";
    return {
      audioDataUrl: `data:${mimeType};base64,${inline.data}`,
      mimeType,
    };
  } catch (err) {
    if (params.signal?.aborted) {
      throw new DOMException("Aborted", "AbortError");
    }
    const clean = classifyServerGeminiError(
      err,
      "Gemini Speech synthesis failed.",
      "Google Gemini Speech"
    );
    throw new ServerGeminiError(clean.message, {
      errorType: clean.errorType,
      statusCode: clean.statusCode,
    });
  }
}
