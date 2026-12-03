import type { VoiceApiSettings, VoiceProfile } from "../types/jarvis";
import { getCapabilityDefaults } from "./localAccountStore";
import { transcribeWithUniversalStt } from "./providers/universalProviderService";
import { synthesizeTtsForCapabilityOrSettings } from "./voice/voiceProviders";

interface SpeechRecognitionAlternativeLike {
  transcript: string;
}

interface SpeechRecognitionResultLike {
  isFinal: boolean;
  0: SpeechRecognitionAlternativeLike;
}

interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechRecognitionResultLike>;
}

interface SpeechRecognitionErrorEventLike {
  error: string;
}

interface SpeechRecognitionInstance {
  continuous: boolean;
  interimResults: boolean;
  lang: string;
  onresult: ((event: SpeechRecognitionEventLike) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike) => void) | null;
  onend: (() => void) | null;
  start: () => void;
  stop: () => void;
}

type SpeechRecognitionConstructor = new () => SpeechRecognitionInstance;

export interface SpeakTextRequest {
  text: string;
  profile: VoiceProfile;
  uid?: string | null;
  voiceApiSettings?: VoiceApiSettings;
  utteranceKey?: string;
  onStart?: () => void;
  onEnd?: () => void;
  onError?: (message: string) => void;
}

function getSpeechRecognitionConstructor(): SpeechRecognitionConstructor | null {
  if (typeof window === "undefined") return null;
  const win = window as unknown as {
    SpeechRecognition?: SpeechRecognitionConstructor;
    webkitSpeechRecognition?: SpeechRecognitionConstructor;
  };
  return win.SpeechRecognition || win.webkitSpeechRecognition || null;
}

export function isVoiceRecognitionSupported(): boolean {
  return getSpeechRecognitionConstructor() !== null;
}

export function isSpeechSynthesisSupported(): boolean {
  return typeof window !== "undefined" && "speechSynthesis" in window;
}

export function cleanTextForSpeech(raw: string): string {
  return raw
    .replace(/```[\s\S]*?```/g, " Code snippet included. ")
    .replace(/`([^`]+)`/g, "$1")
    .replace(/[*_#>|~]+/g, " ")
    .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 1800);
}

/**
 * Splits long replies into <=180 char sentence-aware chunks because Android WebView
 * SpeechSynthesis silently drops or truncates single utterances above ~250-400 chars.
 */
export function chunkSpeechText(rawText: string, maxChunkChars = 180): string[] {
  const cleaned = cleanTextForSpeech(rawText);
  if (!cleaned) return [];

  const sentences = cleaned.split(/(?<=[.!?।])\s+/);
  const chunks: string[] = [];
  let buffer = "";

  for (const sentence of sentences) {
    const part = sentence.trim();
    if (!part) continue;

    if (part.length <= maxChunkChars) {
      if (buffer && buffer.length + 1 + part.length > maxChunkChars) {
        chunks.push(buffer);
        buffer = part;
      } else {
        buffer = buffer ? `${buffer} ${part}` : part;
      }
      continue;
    }

    // Hard wrap oversized sentence at word boundaries
    if (buffer) {
      chunks.push(buffer);
      buffer = "";
    }
    const words = part.split(/\s+/);
    let current = "";
    for (const word of words) {
      if (current && current.length + 1 + word.length > maxChunkChars) {
        chunks.push(current);
        current = word;
      } else {
        current = current ? `${current} ${word}` : word;
      }
    }
    if (current) {
      chunks.push(current);
    }
  }

  if (buffer) {
    chunks.push(buffer);
  }
  return chunks;
}

// Shared Web Audio unlock helper so user taps (Mic/Send/Orb) authorize later async playback
let sharedAudioContext: AudioContext | null = null;
let lastSpokenKey = "";
let lastSpokenTimestampMs = 0;

export function unlockAudioPlayback(): void {
  if (typeof window === "undefined") return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext?: typeof AudioContext })
        .webkitAudioContext;
    if (AudioCtx) {
      if (!sharedAudioContext) {
        sharedAudioContext = new AudioCtx();
      }
      if (sharedAudioContext.state === "suspended") {
        void sharedAudioContext.resume().catch(() => {});
      }
    }
  } catch {
    // Ignore AudioContext restriction in non-browser test envs
  }
  try {
    if (isSpeechSynthesisSupported()) {
      window.speechSynthesis.getVoices();
    }
  } catch {
    // Ignore
  }
}

export function resetSpeechDeduplication(): void {
  lastSpokenKey = "";
  lastSpokenTimestampMs = 0;
}

// Active playback controller for atomic cancellation & stall watchdog cleanup
let activeSessionToken = 0;
let activeAudioElement: HTMLAudioElement | null = null;
let activeFetchAbort: AbortController | null = null;
let activeKeepAliveTimer: number | null = null;
let activeWatchdogTimer: number | null = null;
let activeOnEndCallback: (() => void) | null = null;

function clearTimers(): void {
  if (typeof window === "undefined") return;
  if (activeKeepAliveTimer !== null) {
    window.clearInterval(activeKeepAliveTimer);
    activeKeepAliveTimer = null;
  }
  if (activeWatchdogTimer !== null) {
    window.clearTimeout(activeWatchdogTimer);
    activeWatchdogTimer = null;
  }
}

export function stopSpeaking(): void {
  activeSessionToken += 1;
  clearTimers();

  if (activeFetchAbort) {
    activeFetchAbort.abort();
    activeFetchAbort = null;
  }

  if (activeAudioElement) {
    try {
      activeAudioElement.pause();
      activeAudioElement.src = "";
      activeAudioElement.onended = null;
      activeAudioElement.onerror = null;
    } catch {
      // ignore
    }
    activeAudioElement = null;
  }

  if (isSpeechSynthesisSupported()) {
    try {
      window.speechSynthesis.cancel();
    } catch {
      // ignore
    }
  }

  const endCb = activeOnEndCallback;
  activeOnEndCallback = null;
  endCb?.();
}

async function resolveVoicesAsync(): Promise<SpeechSynthesisVoice[]> {
  if (!isSpeechSynthesisSupported()) return [];
  const immediate = window.speechSynthesis.getVoices();
  if (immediate.length > 0) return immediate;

  return await new Promise((resolve) => {
    let settled = false;
    const finish = () => {
      if (settled) return;
      settled = true;
      resolve(window.speechSynthesis.getVoices());
    };
    const timer = window.setTimeout(finish, 250);
    if ("onvoiceschanged" in window.speechSynthesis) {
      window.speechSynthesis.onvoiceschanged = () => {
        window.clearTimeout(timer);
        finish();
      };
    }
  });
}

function selectDeviceVoice(
  voices: SpeechSynthesisVoice[],
  profile: VoiceProfile
): SpeechSynthesisVoice | undefined {
  if (voices.length === 0) return undefined;
  return (
    voices.find(
      (v) =>
        v.lang.toLowerCase().startsWith(profile.langHint.toLowerCase()) &&
        (profile.id === "alice" || profile.id === "lily"
          ? v.name.toLowerCase().includes("female") ||
            v.name.toLowerCase().includes("samantha") ||
            v.name.toLowerCase().includes("victoria") ||
            v.name.toLowerCase().includes("google")
          : true)
    ) ||
    voices.find((v) => v.lang.toLowerCase().startsWith("en")) ||
    voices[0]
  );
}

async function speakChunksWithDeviceSynthesis(params: {
  chunks: string[];
  profile: VoiceProfile;
  speechRate: number;
  sessionToken: number;
  onStart?: () => void;
  onComplete: () => void;
  onFailure: (message: string) => void;
}): Promise<void> {
  const {
    chunks,
    profile,
    speechRate,
    sessionToken,
    onStart,
    onComplete,
    onFailure,
  } = params;

  if (!isSpeechSynthesisSupported() || chunks.length === 0) {
    onComplete();
    return;
  }

  // Wait ~60ms after cancel() to avoid Chromium/Android WebView race dropping the next utterance
  try {
    window.speechSynthesis.cancel();
  } catch {
    // ignore
  }
  await new Promise((r) => window.setTimeout(r, 65));
  if (sessionToken !== activeSessionToken) return;

  const voices = await resolveVoicesAsync();
  if (sessionToken !== activeSessionToken) return;

  const preferredVoice = selectDeviceVoice(voices, profile);
  let started = false;

  // Keep speechSynthesis alive on Android Chromium so it doesn't silently stall mid-utterance
  activeKeepAliveTimer = window.setInterval(() => {
    if (sessionToken !== activeSessionToken) {
      clearTimers();
      return;
    }
    try {
      if (window.speechSynthesis.speaking && !window.speechSynthesis.paused) {
        window.speechSynthesis.pause();
        window.speechSynthesis.resume();
      }
    } catch {
      // ignore
    }
  }, 4000);

  for (let i = 0; i < chunks.length; i += 1) {
    if (sessionToken !== activeSessionToken) return;
    const chunk = chunks[i];

    await new Promise<void>((resolve, reject) => {
      if (sessionToken !== activeSessionToken) {
        resolve();
        return;
      }

      const utterance = new SpeechSynthesisUtterance(chunk);
      utterance.pitch = profile.pitch;
      utterance.rate = Math.min(Math.max(speechRate * profile.rate, 0.7), 1.6);
      utterance.lang = preferredVoice?.lang || profile.langHint || "en-US";
      if (preferredVoice) {
        utterance.voice = preferredVoice;
      }

      let chunkFinished = false;
      const done = () => {
        if (chunkFinished) return;
        chunkFinished = true;
        if (activeWatchdogTimer !== null) {
          window.clearTimeout(activeWatchdogTimer);
          activeWatchdogTimer = null;
        }
        resolve();
      };

      utterance.onstart = () => {
        if (sessionToken !== activeSessionToken) return;
        if (!started) {
          started = true;
          onStart?.();
        }
      };

      utterance.onend = () => done();

      utterance.onerror = (ev) => {
        if (chunkFinished) return;
        chunkFinished = true;
        if (activeWatchdogTimer !== null) {
          window.clearTimeout(activeWatchdogTimer);
          activeWatchdogTimer = null;
        }
        const errCode = (ev as SpeechSynthesisErrorEvent).error || "unknown";
        if (errCode === "canceled" || errCode === "interrupted") {
          resolve();
        } else {
          reject(new Error(`Device speech output error (${errCode}).`));
        }
      };

      // Stall watchdog per chunk (generous 18s ceiling)
      activeWatchdogTimer = window.setTimeout(() => {
        if (!chunkFinished) {
          chunkFinished = true;
          resolve();
        }
      }, 18000);

      try {
        window.speechSynthesis.speak(utterance);
        if (!started) {
          // Ensure UI enters speaking state even if WebView skips onstart event
          started = true;
          onStart?.();
        }
      } catch (speakErr) {
        if (activeWatchdogTimer !== null) {
          window.clearTimeout(activeWatchdogTimer);
          activeWatchdogTimer = null;
        }
        reject(
          speakErr instanceof Error
            ? speakErr
            : new Error("Failed to invoke device speech engine.")
        );
      }
    }).catch((err: unknown) => {
      if (sessionToken === activeSessionToken) {
        onFailure(err instanceof Error ? err.message : "Voice playback failed.");
      }
      return "failed";
    });
  }

  if (sessionToken === activeSessionToken) {
    onComplete();
  }
}

async function playAudioDataUrl(
  audioDataUrl: string,
  sessionToken: number,
  onStart?: () => void
): Promise<void> {
  if (typeof Audio === "undefined") {
    throw new Error("HTML5 Audio playback is unavailable in this environment.");
  }
  await new Promise<void>((resolve, reject) => {
    if (sessionToken !== activeSessionToken) {
      resolve();
      return;
    }
    const audio = new Audio(audioDataUrl);
    activeAudioElement = audio;

    audio.onplay = () => {
      if (sessionToken === activeSessionToken) {
        onStart?.();
      }
    };
    audio.onended = () => {
      if (activeAudioElement === audio) {
        activeAudioElement = null;
      }
      resolve();
    };
    audio.onerror = () => {
      if (activeAudioElement === audio) {
        activeAudioElement = null;
      }
      reject(new Error("Audio playback failed or was blocked by device audio focus."));
    };

    audio.play().catch((err) => {
      if (activeAudioElement === audio) {
        activeAudioElement = null;
      }
      reject(
        err instanceof Error
          ? err
          : new Error("Audio autoplay was blocked. Tap Read or Speak again.")
      );
    });
  });
}

export async function speakQueueRequest(req: SpeakTextRequest): Promise<void> {
  const cleaned = cleanTextForSpeech(req.text);
  if (!cleaned) {
    req.onEnd?.();
    return;
  }

  // Deduplicate identical triggers inside 1.2s window
  const dedupKey = req.utteranceKey || cleaned.slice(0, 120);
  const now = Date.now();
  if (dedupKey === lastSpokenKey && now - lastSpokenTimestampMs < 1200) {
    return;
  }
  lastSpokenKey = dedupKey;
  lastSpokenTimestampMs = now;

  // Cancel any in-flight utterance cleanly before launching the new request
  stopSpeaking();

  const myToken = ++activeSessionToken;
  activeOnEndCallback = req.onEnd || null;

  const finishNormally = () => {
    if (myToken !== activeSessionToken) return;
    clearTimers();
    activeFetchAbort = null;
    const cb = activeOnEndCallback;
    activeOnEndCallback = null;
    cb?.();
  };

  const failWithError = (message: string) => {
    if (myToken !== activeSessionToken) return;
    req.onError?.(message);
    finishNormally();
  };

  const voiceSettings = req.voiceApiSettings;
  const boundTts = req.uid ? getCapabilityDefaults(req.uid).tts : undefined;
  const shouldUseExternal = Boolean(
    req.uid &&
      ((voiceSettings && voiceSettings.providerId !== "device") ||
        (boundTts?.providerInstanceId && boundTts.providerInstanceId !== "device"))
  );

  if (shouldUseExternal && req.uid) {
    const abortCtrl = new AbortController();
    activeFetchAbort = abortCtrl;
    try {
      const synthesized = await synthesizeTtsForCapabilityOrSettings({
        uid: req.uid,
        voiceApiProviderId: voiceSettings?.providerId || "device",
        text: cleaned,
        voiceOptionId:
          voiceSettings?.voiceOptionId || boundTts?.modelId || "alloy",
        speechRate: voiceSettings?.speechRate ?? 1.0,
        signal: abortCtrl.signal,
      });
      if (synthesized) {
        if (myToken !== activeSessionToken) return;
        await playAudioDataUrl(synthesized.audioDataUrl, myToken, req.onStart);
        finishNormally();
        return;
      }
    } catch (err) {
      if (myToken !== activeSessionToken) return;
      if (err instanceof DOMException && err.name === "AbortError") {
        finishNormally();
        return;
      }
      const errMsg =
        err instanceof Error ? err.message : "External Voice API playback failed.";
      if (!voiceSettings?.fallbackToDevice || !isSpeechSynthesisSupported()) {
        failWithError(errMsg);
        return;
      }
      // Graceful fallback to Device TTS when enabled
      req.onError?.(`${errMsg} Falling back to Device Speech.`);
    }
  }

  const chunks = chunkSpeechText(cleaned);
  await speakChunksWithDeviceSynthesis({
    chunks,
    profile: req.profile,
    speechRate: voiceSettings?.speechRate ?? 1.0,
    sessionToken: myToken,
    onStart: req.onStart,
    onComplete: finishNormally,
    onFailure: failWithError,
  });
}

/**
 * Backward-compatible entrypoint enhanced with WebView queue + chunking + external Voice API routing.
 */
export function speakText(
  text: string,
  profile: VoiceProfile,
  onStart?: () => void,
  onEnd?: () => void,
  options?: {
    uid?: string | null;
    voiceApiSettings?: VoiceApiSettings;
    utteranceKey?: string;
    onError?: (message: string) => void;
  }
): void {
  void speakQueueRequest({
    text,
    profile,
    uid: options?.uid,
    voiceApiSettings: options?.voiceApiSettings,
    utteranceKey: options?.utteranceKey,
    onStart,
    onEnd,
    onError: options?.onError,
  });
}

export function startVoiceDictation(options: {
  lang?: string;
  onTranscript: (text: string, isFinal: boolean) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}): () => void {
  const Ctor = getSpeechRecognitionConstructor();
  if (!Ctor) {
    options.onError(
      "Voice dictation is not supported in this browser. Use Chrome or Edge on Android/Desktop, or type your command below."
    );
    options.onEnd();
    return () => {};
  }

  const recognition = new Ctor();
  recognition.continuous = false;
  recognition.interimResults = true;
  recognition.lang = options.lang || "en-US";

  recognition.onresult = (event: SpeechRecognitionEventLike) => {
    let combined = "";
    let isFinal = false;
    for (let i = 0; i < event.results.length; i += 1) {
      const result = event.results[i];
      combined += result[0]?.transcript || "";
      if (result.isFinal) isFinal = true;
    }
    options.onTranscript(combined.trim(), isFinal);
  };

  recognition.onerror = (event: SpeechRecognitionErrorEventLike) => {
    if (event.error === "not-allowed") {
      options.onError(
        "Microphone permission was denied. Enable microphone access in browser settings."
      );
    } else if (event.error !== "aborted" && event.error !== "no-speech") {
      options.onError(`Voice input error: ${event.error}`);
    }
  };

  recognition.onend = () => {
    options.onEnd();
  };

  try {
    recognition.start();
  } catch {
    options.onError("Unable to start microphone capture.");
    options.onEnd();
  }

  return () => {
    try {
      recognition.stop();
    } catch {
      // ignore already stopped
    }
  };
}

export function startUniversalVoiceDictation(options: {
  uid?: string | null;
  lang?: string;
  onTranscript: (text: string, isFinal: boolean) => void;
  onError: (message: string) => void;
  onEnd: () => void;
}): () => void {
  const sttBinding = options.uid
    ? getCapabilityDefaults(options.uid).stt
    : undefined;
  const wantsCloudStt = Boolean(
    options.uid &&
      sttBinding?.providerInstanceId &&
      sttBinding.providerInstanceId !== "device"
  );

  if (
    !wantsCloudStt ||
    typeof navigator === "undefined" ||
    !navigator.mediaDevices?.getUserMedia ||
    typeof MediaRecorder === "undefined"
  ) {
    return startVoiceDictation({
      lang: options.lang,
      onTranscript: options.onTranscript,
      onError: options.onError,
      onEnd: options.onEnd,
    });
  }

  let stopped = false;
  let mediaStream: MediaStream | null = null;
  let recorder: MediaRecorder | null = null;
  const chunks: BlobPart[] = [];
  const uid = options.uid!;

  navigator.mediaDevices
    .getUserMedia({ audio: true })
    .then((stream) => {
      if (stopped) {
        stream.getTracks().forEach((t) => t.stop());
        options.onEnd();
        return;
      }
      mediaStream = stream;
      recorder = new MediaRecorder(stream);
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
      };
      recorder.onerror = () => {
        stream.getTracks().forEach((t) => t.stop());
        options.onError("Audio capture failed.");
        options.onEnd();
      };
      recorder.onstop = async () => {
        stream.getTracks().forEach((t) => t.stop());
        if (chunks.length === 0) {
          options.onEnd();
          return;
        }
        try {
          const blob = new Blob(chunks, {
            type: recorder?.mimeType || "audio/webm",
          });
          const res = await transcribeWithUniversalStt({
            uid,
            audioBlob: blob,
            language: options.lang?.split("-")[0],
          });
          if (res.text) {
            options.onTranscript(res.text, true);
          }
        } catch (err) {
          options.onError(
            err instanceof Error
              ? err.message
              : "Cloud speech transcription failed."
          );
        } finally {
          options.onEnd();
        }
      };
      recorder.start();
    })
    .catch(() => {
      options.onError(
        "Microphone permission was denied or unavailable. Falling back or type below."
      );
      options.onEnd();
    });

  return () => {
    stopped = true;
    try {
      if (recorder && recorder.state !== "inactive") {
        recorder.stop();
        return;
      }
    } catch {
      // ignore
    }
    if (mediaStream) {
      mediaStream.getTracks().forEach((t) => t.stop());
    }
  };
}
