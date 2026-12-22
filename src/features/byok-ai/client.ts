/**
 * Public facade for BYOK AI streaming transport, SSE parsing, and grounded book Q&A.
 */
export {
  createSseDeltaParser,
  createThinkTagSplitter,
  parseSseDeltaLines,
  type SseDeltaParser,
  type SseDeltaResult,
} from "./sseParser";
export {
  runByokChatStream,
  type ByokChatMessage,
  type ByokChatStreamOptions,
  type ByokChatStreamResult,
} from "./chatTransport";
export {
  extractBookQaTerms,
  isBroadOverviewQuestion,
  runBookQaAgent,
  selectReferencedCitations,
  selectSampledChapterPositions,
  type BookQaAgentOptions,
  type BookQaAgentResult,
  type BookQaCitation,
  type BookQaHistoryMessage,
  type BookQaToolTrace,
} from "./qaAgent";
