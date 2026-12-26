import { invoke } from "@tauri-apps/api/core";
import { parseTtsPreferences, DEFAULT_TTS_PREFERENCES } from "../core/tts/preferences";
import type {
  SaveTtsOnlineConfigInput,
  TtsNativeQueueStartInput,
  TtsNativeQueueState,
  TtsNativeStatus,
  TtsOnlineConfig,
  TtsPreferences,
  TtsVoice,
} from "../core/tts/types";
import { safeLocalStorage } from "./safeLocalStorage";

function isTauriRuntime(): boolean {
  return typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
}

const PREFS_KEY = "selis:tts-preferences-v1";

export function readTtsPreferences(): TtsPreferences {
  try {
    return parseTtsPreferences(safeLocalStorage.getItem(PREFS_KEY));
  } catch {
    return DEFAULT_TTS_PREFERENCES;
  }
}

export function writeTtsPreferences(prefs: TtsPreferences): void {
  try {
    safeLocalStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {
    // Storage unavailable; keep preference in memory for this session.
  }
}

function getWebSpeechSynthesis(): SpeechSynthesis | null {
  if (typeof window === "undefined" || !("speechSynthesis" in window)) return null;
  return window.speechSynthesis ?? null;
}

function mapWebVoices(synth: SpeechSynthesis): TtsVoice[] {
  return synth.getVoices().map((voice) => ({
    id: voice.voiceURI || voice.name,
    name: voice.name,
    lang: voice.lang,
    localOnly: voice.localService,
  }));
}

async function probeWebSpeechStatus(): Promise<TtsNativeStatus> {
  const synth = getWebSpeechSynthesis();
  if (!synth) {
    return {
      available: false,
      mode: "speak",
      engineName: null,
      reason: "no-engine",
      voices: [],
    };
  }
  let voices = mapWebVoices(synth);
  if (voices.length === 0) {
    await new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        synth.removeEventListener?.("voiceschanged", done);
        resolve();
      };
      synth.addEventListener?.("voiceschanged", done);
      window.setTimeout(done, 350);
    });
    voices = mapWebVoices(synth);
  }
  return {
    available: voices.length > 0,
    mode: "speak",
    engineName: voices.length > 0 ? "Web Speech" : null,
    reason: voices.length > 0 ? null : "no-engine",
    voices,
  };
}

let activeWebUtteranceCancel: (() => void) | null = null;

async function speakWebSpeech(
  text: string,
  voiceId: string | undefined,
  rate: number,
): Promise<"done" | "stopped"> {
  const synth = getWebSpeechSynthesis();
  if (!synth || typeof SpeechSynthesisUtterance === "undefined") {
    throw new Error("no-engine");
  }
  stopWebSpeech();
  return new Promise<"done" | "stopped">((resolve, reject) => {
    const utterance = new SpeechSynthesisUtterance(text);
    utterance.rate = rate;
    if (voiceId) {
      const found = synth.getVoices().find((v) => (v.voiceURI || v.name) === voiceId);
      if (found) utterance.voice = found;
    }
    let finished = false;
    const finish = (outcome: "done" | "stopped") => {
      if (finished) return;
      finished = true;
      if (activeWebUtteranceCancel === cancel) activeWebUtteranceCancel = null;
      resolve(outcome);
    };
    const cancel = () => {
      synth.cancel();
      finish("stopped");
    };
    activeWebUtteranceCancel = cancel;
    utterance.onend = () => finish("done");
    utterance.onerror = (event) => {
      if (event.error === "canceled" || event.error === "interrupted") {
        finish("stopped");
        return;
      }
      if (finished) return;
      finished = true;
      if (activeWebUtteranceCancel === cancel) activeWebUtteranceCancel = null;
      reject(new Error(event.error || "native-tts-failed"));
    };
    synth.speak(utterance);
  });
}

function stopWebSpeech(): void {
  activeWebUtteranceCancel?.();
  activeWebUtteranceCancel = null;
  getWebSpeechSynthesis()?.cancel();
}

export async function probeNativeTtsStatus(): Promise<TtsNativeStatus> {
  if (!isTauriRuntime()) return probeWebSpeechStatus();
  const raw = await invoke<{
    available: boolean;
    mode: string;
    engineName?: string | null;
    reason?: string | null;
    voices: TtsVoice[];
  }>("tts_native_status");
  return {
    available: Boolean(raw.available),
    mode: raw.mode === "synthesize" ? "synthesize" : raw.mode === "queue" ? "queue" : "speak",
    engineName: raw.engineName ?? null,
    reason: raw.reason ?? null,
    voices: Array.isArray(raw.voices) ? raw.voices : [],
  };
}

export async function startNativeTtsQueue(
  input: TtsNativeQueueStartInput,
): Promise<TtsNativeQueueState> {
  if (!isTauriRuntime()) throw new Error("unsupported");
  return invoke<TtsNativeQueueState>("tts_native_queue_start", { input });
}

export async function controlNativeTtsQueue(
  action: "pause" | "resume" | "prev" | "next" | "seek" | "stop",
  options?: { index?: number; rate?: number; voiceId?: string | null },
): Promise<TtsNativeQueueState> {
  if (!isTauriRuntime()) throw new Error("unsupported");
  return invoke<TtsNativeQueueState>("tts_native_queue_control", {
    action,
    index: options?.index ?? null,
    rate: options?.rate ?? null,
    voiceId: options?.voiceId ?? null,
  });
}

export async function waitNativeTtsQueueState(
  sinceSeq: number,
  timeoutMs = 15000,
): Promise<TtsNativeQueueState> {
  if (!isTauriRuntime()) throw new Error("unsupported");
  return invoke<TtsNativeQueueState>("tts_native_queue_wait", { sinceSeq, timeoutMs });
}

export async function synthesizeNativeTtsWav(
  text: string,
  voiceId: string | undefined,
  rate: number,
): Promise<ArrayBuffer> {
  if (!isTauriRuntime()) throw new Error("unsupported");
  return invoke<ArrayBuffer>("tts_native_synthesize", {
    text,
    voiceId: voiceId || null,
    rate,
  });
}

export async function speakNativeTtsUtterance(
  utteranceId: string,
  text: string,
  voiceId: string | undefined,
  rate: number,
): Promise<"done" | "stopped"> {
  if (!isTauriRuntime()) return speakWebSpeech(text, voiceId, rate);
  const result = await invoke<{ status: string }>("tts_native_speak", {
    utteranceId,
    text,
    voiceId: voiceId || null,
    rate,
  });
  return result.status === "done" ? "done" : "stopped";
}

export async function stopNativeTts(): Promise<void> {
  if (!isTauriRuntime()) {
    stopWebSpeech();
    return;
  }
  await invoke("tts_native_stop");
}

export const EMPTY_ONLINE_TTS_CONFIG: TtsOnlineConfig = {
  baseUrl: "",
  model: "tts-1",
  voice: "alloy",
  responseFormat: "mp3",
  hasApiKey: false,
  keyHint: null,
};

export async function getOnlineTtsConfig(): Promise<TtsOnlineConfig> {
  if (!isTauriRuntime()) return EMPTY_ONLINE_TTS_CONFIG;
  return invoke<TtsOnlineConfig>("tts_online_get_config");
}

export async function saveOnlineTtsConfig(
  input: SaveTtsOnlineConfigInput,
): Promise<TtsOnlineConfig> {
  if (!isTauriRuntime()) throw new Error("unsupported");
  return invoke<TtsOnlineConfig>("tts_online_save_config", { input });
}

export async function clearOnlineTtsApiKey(): Promise<TtsOnlineConfig> {
  if (!isTauriRuntime()) throw new Error("unsupported");
  return invoke<TtsOnlineConfig>("tts_online_clear_api_key");
}

export async function synthesizeOnlineTtsAudio(
  requestId: string,
  text: string,
  options?: { voice?: string; speed?: number },
): Promise<ArrayBuffer> {
  if (!isTauriRuntime()) throw new Error("unsupported");
  return invoke<ArrayBuffer>("tts_online_synthesize", {
    requestId,
    text,
    voice: options?.voice || null,
    speed: options?.speed ?? null,
  });
}

export async function cancelOnlineTtsRequest(requestId: string): Promise<void> {
  if (!isTauriRuntime()) return;
  try {
    await invoke("tts_online_cancel", { requestId });
  } catch {
    // Best-effort cancellation.
  }
}
