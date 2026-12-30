export {
  analyzeChapterMarkup,
  collectChapterProjectionTexts,
  countStructuralAst,
  countStructuralMarkup,
  extractChapterDependenciesFromAst,
  precomputeTextEntries,
  sanitizeChapterAst,
  sanitizeChapterFromData,
  type ChapterAnalysisData,
  type RewrittenStylesheetOutput,
  type SanitizeAstCallbackOptions,
  type SanitizeAstResult,
  type SanitizeChapterDataInput,
  type SanitizeChapterDataOutput,
  type SerializableChapterDependencyRef,
  type SerializableChapterTokens,
  type SerializableReaderSettings,
} from "./chapterAstEngine";
export {
  ChapterPipelineClient,
  getChapterPipelineClient,
  resetChapterPipelineClientForTests,
  type ChapterPipelineClientOptions,
  type ChapterPipelinePriority,
} from "./chapterPipelineClient";
export { ChapterPipelineRuntime } from "./chapterPipeline.worker";
export {
  buildFontFallbackCss,
  buildOverrideCss,
  buildUserCss,
  DEFAULT_FONT_FAMILY,
  escapeCssString,
  fontFallbackCssChanged,
  FULLPAGE_IMAGE_CSS,
  isSafeColor,
  LINKED_IMAGE_PAGES_CSS,
  overrideStylesheetChanged,
  SCROLL_MODE_CSS,
  VIEWER_ID,
  VIEWER_TAG,
} from "./chapterStyles";
export {
  cloneP5Document,
  isStrictXmlWellFormed,
  parseChapterAst,
  serializeP5Document,
  type P5Document,
  type P5Element,
} from "./parse5Adapter";
export {
  mergePrecomputedEntries,
  type PrecomputedChapterProjection,
  type PrecomputedTextEntry,
} from "./projectionPayload";
export {
  CHAPTER_PIPELINE_PROTOCOL,
  type ChapterPipelineRequest,
  type ChapterPipelineResponse,
  type ChapterPipelineWorkerFactory,
  type ChapterPipelineWorkerLike,
  type CountChapterItem,
  type CountChapterResultItem,
} from "./protocol";
