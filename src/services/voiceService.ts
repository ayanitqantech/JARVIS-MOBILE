import type { VoiceProfile } from "../types/jarvis";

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

export function stopSpeaking(): void {
  if (!isSpeechSynthesisSupported()) return;
  window.speechSynthesis.cancel();
}

export function speakText(
  text: string,
  profile: VoiceProfile,
  onStart?: () => void,
  onEnd?: () => void
): void {
  if (!isSpeechSynthesisSupported() || !text.trim()) {
    onEnd?.();
    return;
  }

  window.speechSynthesis.cancel();
  const cleanText = text.replace(/[*_`#]/g, "").slice(0, 1200);
  const utterance = new SpeechSynthesisUtterance(cleanText);
  utterance.pitch = profile.pitch;
  utterance.rate = profile.rate;

  const voices = window.speechSynthesis.getVoices();
  if (voices.length > 0) {
    const preferred =
      voices.find(
        (v) =>
          v.lang.toLowerCase().startsWith(profile.langHint.toLowerCase()) &&
          (profile.id === "alice" || profile.id === "lily"
            ? v.name.toLowerCase().includes("female") ||
              v.name.toLowerCase().includes("samantha") ||
              v.name.toLowerCase().includes("victoria") ||
              v.name.toLowerCase().includes("google")
            : true)
      ) || voices.find((v) => v.lang.startsWith("en")) || voices[0];

    if (preferred) {
      utterance.voice = preferred;
    }
  }

  utterance.onstart = () => onStart?.();
  utterance.onend = () => onEnd?.();
  utterance.onerror = () => onEnd?.();

  window.speechSynthesis.speak(utterance);
}
