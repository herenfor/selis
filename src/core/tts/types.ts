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
   * "synthesize": returns WAV bytes to play via `<audio>` (Windows WinRT).
   * "queue": runs chapter queue natively in OS background service (Android ForegroundService + MediaSession).
   * "speak": speaks single utterance natively (Linux spd-say / Web Speech).
   */
  readonly mode: "synthesize" | "queue" | "speak";
  readonly engineName: string | null;
  readonly reason: string | null;
  readonly voices: readonly TtsVoice[];
}

export interface TtsNativeQueueState {
  readonly seq: number;
  readonly sessionId: string;
  readonly status: "idle" | "playing" | "paused" | "chapter-done" | "stopped" | "error";
  readonly index: number;
  readonly total: number;
  readonly error?: string | null;
}

export interface TtsNativeQueueStartInput {
  readonly sessionId: string;
  readonly bookTitle: string;
  readonly chapterTitle: string;
  readonly sentences: readonly string[];
  readonly startIndex: number;
  readonly voiceId: string | null;
  readonly rate: number;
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

/**
 * How `<ruby><rt>` annotations are spoken:
 * - `"auto"`: Japanese ruby kana replaces base kanji; Chinese books keep base text.
 * - `"base"`: always speak base text and ignore `<rt>`.
 * - `"ruby"`: always replace base text with `<rt>` when present.
 */
export type TtsRubyMode = "auto" | "base" | "ruby";

export interface TtsPreferences {
  readonly backend: TtsBackendKind;
  readonly nativeVoiceId: string;
  readonly rate: number;
  readonly autoAdvanceChapter: boolean;
  readonly followHighlight: boolean;
  readonly skipFootnotes: boolean;
  readonly rubyMode: TtsRubyMode;
}

export interface TtsReadOptions {
  readonly skipFootnotes?: boolean;
  readonly rubyMode?: TtsRubyMode;
}

export interface TtsSentence {
  readonly index: number;
  /** Original visible display text shown in UI and matched against DOM highlights. */
  readonly text: string;
  /** Cleaned text sent to the TTS synthesizer (ruby/punctuation normalized). */
  readonly spokenText: string;
  /** UTF-16 start offset inside the chapter's concatenated display text. */
  readonly startOffset: number;
  /** UTF-16 exclusive end offset inside the chapter's concatenated display text. */
  readonly endOffset: number;
}

export interface TtsSpokenReplacement {
  readonly startOffset: number;
  readonly endOffset: number;
  readonly spoken: string;
}

export interface TtsChapterText {
  readonly chapterPath: string;
  readonly spineIndex: number;
  readonly lang: string;
  /** Concatenated display text across visible text nodes (paragraphs separated by `\n`). */
  readonly text: string;
  /** Optional span-level spoken substitutions (e.g. Japanese `<ruby>` -> `<rt>` reading). */
  readonly replacements?: readonly TtsSpokenReplacement[];
  /** UTF-16 offset of the first text currently visible on screen. */
  readonly visibleStartOffset: number;
}
