/**
 * SeLis Extension Pack v1 public schema & runtime types.
 *
 * Designed around Chromium (WebView2 / Android WebView) as a standard rendering
 * base: high creative freedom for community themes, card templates, reader CSS,
 * and review dimension presets, while keeping core storage and native APIs isolated.
 */

export type CardTemplateKind = "review" | "excerpt";

export interface ExtensionPreviewPalette {
  readonly bg: string;
  readonly fg: string;
  readonly accent: string;
}

export interface ThemeContribution {
  readonly id: string;
  readonly name: string;
  readonly colorScheme: "light" | "dark";
  readonly entry: string;
  readonly preview: ExtensionPreviewPalette;
}

export interface CardOptionChoice {
  readonly value: string;
  readonly label: string;
}

export interface CardOptionSpec {
  readonly key: string;
  readonly label: string;
  readonly type: "text" | "boolean" | "color" | "select" | "range";
  readonly default: string | boolean | number;
  readonly choices?: readonly CardOptionChoice[];
  readonly min?: number;
  readonly max?: number;
  readonly step?: number;
}

export interface CardTemplateContribution {
  readonly id: string;
  readonly name: string;
  readonly kinds: readonly CardTemplateKind[];
  readonly entry: string;
  readonly preview: ExtensionPreviewPalette;
  readonly options: readonly CardOptionSpec[];
}

export interface ReaderStyleContribution {
  readonly id: string;
  readonly name: string;
  readonly entry: string;
}

export interface ReviewPresetContribution {
  readonly id: string;
  readonly name: string;
  readonly dimensions: readonly string[];
}

export interface ExtensionContributions {
  readonly themes: readonly ThemeContribution[];
  readonly cardTemplates: readonly CardTemplateContribution[];
  readonly readerStyles: readonly ReaderStyleContribution[];
  readonly reviewPresets: readonly ReviewPresetContribution[];
}

export interface ExtensionManifestV1 {
  readonly specVersion: 1;
  readonly id: string;
  readonly name: string;
  readonly version: string;
  readonly author?: string;
  readonly description?: string;
  readonly contributes: ExtensionContributions;
}

export interface InstalledExtensionPack {
  readonly manifest: ExtensionManifestV1;
  readonly enabled: boolean;
  readonly installedAt: number;
  readonly totalBytes: number;
  /** Normalized POSIX relative paths -> raw file bytes. */
  readonly files: Readonly<Record<string, Uint8Array>>;
}

export interface ResolvedExtensionTheme {
  readonly key: string;
  readonly packId: string;
  readonly packName: string;
  readonly contribution: ThemeContribution;
  readonly pack: InstalledExtensionPack;
}

export interface ResolvedCardTemplate {
  readonly key: string;
  readonly packId: string;
  readonly packName: string;
  readonly contribution: CardTemplateContribution;
  readonly pack: InstalledExtensionPack;
}

export interface ResolvedReaderStyle {
  readonly key: string;
  readonly packId: string;
  readonly packName: string;
  readonly contribution: ReaderStyleContribution;
  readonly cssText: string;
}

export interface ResolvedReviewPreset {
  readonly key: string;
  readonly packId: string;
  readonly packName: string;
  readonly contribution: ReviewPresetContribution;
}

export type CardOptionValue = string | boolean | number;
export type CardCustomOptionValues = Record<string, CardOptionValue>;

export interface SeLisCardPayload {
  readonly specVersion: 1;
  readonly renderId: string;
  readonly kind: CardTemplateKind;
  readonly width: 1080;
  readonly height: number | null;
  readonly ratio: "3:4" | "1:1" | "9:16" | "long";
  readonly book: {
    readonly title: string;
    readonly author?: string;
    readonly chapter?: string;
    readonly coverDataUrl?: string | null;
    readonly coverTone?: string | null;
    readonly readingTimeLabel?: string;
    readonly dateLabel?: string;
  };
  readonly customOptions: Readonly<CardCustomOptionValues>;
  readonly review?: {
    readonly rating: number;
    readonly verdictLabel?: string;
    readonly comment: string;
    readonly quote: string;
    readonly tags: readonly string[];
    readonly radarEnabled: boolean;
    readonly dimensions: readonly { readonly id: string; readonly label: string; readonly score: number }[];
    readonly toggles: {
      readonly showRadar: boolean;
      readonly showQuote: boolean;
      readonly showTags: boolean;
      readonly showCover: boolean;
      readonly showBrand: boolean;
    };
  };
  readonly excerpt?: {
    readonly quote: string;
    readonly notes: readonly string[];
    readonly accent?: string;
    readonly marks: readonly { readonly start: number; readonly end: number; readonly kind: string }[];
    readonly rubies: readonly { readonly start: number; readonly end: number; readonly reading: string }[];
    readonly toggles: {
      readonly showMarks: boolean;
      readonly showNote: boolean;
      readonly showChapter: boolean;
      readonly showCover: boolean;
      readonly showBrand: boolean;
    };
  };
}

export interface CardTemplateRenderResult {
  readonly pngDataUrl: string;
  readonly width: number;
  readonly height: number;
  readonly truncated: boolean;
}
