import type { TtsOnlineAudioFormat, TtsPreferences } from "./types";

export const TTS_MIN_RATE = 0.5;
export const TTS_MAX_RATE = 2.5;
export const TTS_RATE_PRESETS: readonly number[] = [0.75, 1.0, 1.25, 1.5, 1.75, 2.0];
export const TTS_ONLINE_FORMATS: readonly TtsOnlineAudioFormat[] = ["mp3", "wav", "opus", "aac", "flac"];

export const DEFAULT_TTS_PREFERENCES: TtsPreferences = {
  backend: "native",
  nativeVoiceId: "",
  rate: 1.0,
  autoAdvanceChapter: true,
  followHighlight: true,
  skipFootnotes: true,
  rubyMode: "auto",
};

export function clampTtsRate(rate: number): number {
  if (!Number.isFinite(rate)) return DEFAULT_TTS_PREFERENCES.rate;
  return Math.round(Math.min(TTS_MAX_RATE, Math.max(TTS_MIN_RATE, rate)) * 20) / 20;
}

export function parseTtsPreferences(raw: string | null): TtsPreferences {
  let obj: Record<string, unknown> = {};
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : null;
    if (parsed && typeof parsed === "object") obj = parsed as Record<string, unknown>;
  } catch {
    return DEFAULT_TTS_PREFERENCES;
  }
  return {
    backend: obj.backend === "online" ? "online" : "native",
    nativeVoiceId: typeof obj.nativeVoiceId === "string" ? obj.nativeVoiceId : "",
    rate: typeof obj.rate === "number" ? clampTtsRate(obj.rate) : DEFAULT_TTS_PREFERENCES.rate,
    autoAdvanceChapter:
      typeof obj.autoAdvanceChapter === "boolean"
        ? obj.autoAdvanceChapter
        : DEFAULT_TTS_PREFERENCES.autoAdvanceChapter,
    followHighlight:
      typeof obj.followHighlight === "boolean"
        ? obj.followHighlight
        : DEFAULT_TTS_PREFERENCES.followHighlight,
    skipFootnotes:
      typeof obj.skipFootnotes === "boolean"
        ? obj.skipFootnotes
        : DEFAULT_TTS_PREFERENCES.skipFootnotes,
    rubyMode:
      obj.rubyMode === "base" || obj.rubyMode === "ruby" || obj.rubyMode === "auto"
        ? obj.rubyMode
        : DEFAULT_TTS_PREFERENCES.rubyMode,
  };
}

export function nextTtsRatePreset(current: number): number {
  for (const preset of TTS_RATE_PRESETS) {
    if (preset > current + 0.01) return preset;
  }
  return TTS_RATE_PRESETS[0];
}

export function mimeForAudioFormat(format: TtsOnlineAudioFormat): string {
  switch (format) {
    case "wav":
      return "audio/wav";
    case "opus":
      return "audio/ogg";
    case "aac":
      return "audio/aac";
    case "flac":
      return "audio/flac";
    case "mp3":
    default:
      return "audio/mpeg";
  }
}
