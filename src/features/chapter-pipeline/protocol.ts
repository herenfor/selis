import type { TextProjectionPreferences } from "../../render/textProjection/types";
import type {
  ChapterAnalysisData,
  SanitizeChapterDataInput,
  SanitizeChapterDataOutput,
} from "./chapterAstEngine";
import type { PrecomputedChapterProjection } from "./projectionPayload";

export const CHAPTER_PIPELINE_PROTOCOL = 1;

export interface CountChapterItem {
  readonly index: number;
  readonly path?: string;
  readonly html?: string;
}

export interface CountChapterResultItem {
  readonly index: number;
  readonly value?: number;
  readonly error?: string;
}

export type ChapterPipelineRequest =
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "analyze";
      readonly requestId: number;
      readonly bookSessionId?: string;
      readonly path: string;
      readonly html: string;
      readonly strictXml: boolean;
    }
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "sanitize";
      readonly requestId: number;
      readonly bookSessionId?: string;
      readonly path: string;
      readonly html: string;
      readonly input: SanitizeChapterDataInput;
    }
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "count-batch";
      readonly requestId: number;
      readonly bookSessionId?: string;
      readonly items: readonly CountChapterItem[];
    }
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "project-texts";
      readonly requestId: number;
      readonly preferences: TextProjectionPreferences;
      readonly texts: readonly string[];
    }
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "warm-projection";
      readonly requestId: number;
      readonly preferences: TextProjectionPreferences;
    }
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "evict-book";
      readonly bookSessionId: string;
    }
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "cancel";
      readonly requestId: number;
    };

export type ChapterPipelineResponse =
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "analyze:ok";
      readonly requestId: number;
      readonly result: ChapterAnalysisData;
    }
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "sanitize:ok";
      readonly requestId: number;
      readonly result: SanitizeChapterDataOutput;
    }
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "count-batch:ok";
      readonly requestId: number;
      readonly results: CountChapterResultItem[];
      readonly cancelled?: boolean;
    }
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "project-texts:ok";
      readonly requestId: number;
      readonly result: PrecomputedChapterProjection;
    }
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "warm-projection:ok";
      readonly requestId: number;
      readonly version: string;
    }
  | {
      readonly protocol: typeof CHAPTER_PIPELINE_PROTOCOL;
      readonly type: "error";
      readonly requestId: number;
      readonly error: string;
    };

export interface ChapterPipelineWorkerLike {
  postMessage(message: ChapterPipelineRequest): void;
  addEventListener(type: "message", listener: (event: { data: ChapterPipelineResponse }) => void): void;
  addEventListener(type: "error", listener: (event: { message?: string; error?: unknown }) => void): void;
  removeEventListener?(type: "message", listener: (event: { data: ChapterPipelineResponse }) => void): void;
  removeEventListener?(type: "error", listener: (event: { message?: string; error?: unknown }) => void): void;
  terminate(): void;
}

export type ChapterPipelineWorkerFactory = () => ChapterPipelineWorkerLike;
