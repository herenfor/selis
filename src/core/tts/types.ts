/** Pure domain types for the standalone TTS read-aloud module. */

export type TtsBackendKind = "native" | "online";

export type TtsPlaybackStatus = "idle" | "loading" | "playing" | "paused" | "error";

export interface TtsVoice {
  readonly id: string;
  readonly name: string;
  readonly lang: string;
  readonly localOnly: boolean;
}

export interface TtsNativeStatus {
  readonly available: boolean;
  /**
   * "synthesize": backend returns WAV bytes to play via `<audio>` (supports prefetch & pause).
   * "speak": backend speaks directly on the OS/Web Speech synthesizer.
   */
  readonly mode: "synthesize" | "speak";
  readonly engineName: string | null;
  readonly reason: string | null;
  readonly voices: readonly TtsVoice[];
}

export type TtsOnlineAudioFormat = "mp3" | "wav" | "opus" | "aac" | "flac";

export interface TtsOnlineConfig {
  readonly baseUrl: string;
  readonly model: string;
  readonly voice: string;
  readonly responseFormat: TtsOnlineAudioFormat;
  readonly hasApiKey: boolean;
  readonly keyHint: string | null;
}

export interface SaveTtsOnlineConfigInput {
  readonly baseUrl: string;
  readonly model: string;
  readonly voice: string;
  readonly responseFormat: TtsOnlineAudioFormat;
  readonly apiKey?: string;
}

export type TtsSleepTimerChoice = 0 | 15 | 30 | 45 | 60 | -1;

export interface TtsPreferences {
  readonly backend: TtsBackendKind;
  readonly nativeVoiceId: string;
  readonly rate: number;
  readonly autoAdvanceChapter: boolean;
  readonly followHighlight: boolean;
}

export interface TtsSentence {
  readonly index: number;
  readonly text: string;
  /** UTF-16 start offset inside the chapter's concatenated display text. */
  readonly startOffset: number;
  /** UTF-16 exclusive end offset inside the chapter's concatenated display text. */
  readonly endOffset: number;
}

export interface TtsChapterText {
  readonly chapterPath: string;
  readonly spineIndex: number;
  readonly lang: string;
  /** Concatenated display text across visible text nodes (paragraphs separated by `\n`). */
  readonly text: string;
  /** UTF-16 offset of the first text currently visible on screen. */
  readonly visibleStartOffset: number;
}
