import type { Book } from "../../core/types";
import { chapterTitleAt, linearChapterCount, linearChapterOrder } from "./bookContext";
import type { BookQaHistoryMessage, ByokChatMessage } from "./client";

export type SelectionExplainMode = "plain" | "allusion" | "person" | "translate";

export interface ByokBookPromptContext {
  readonly bookTitle?: string;
  readonly author?: string;
  readonly currentChapterIndex: number;
  readonly currentChapterTitle?: string;
  readonly totalChapters?: number;
  readonly locale: string;
}

export function targetLanguageName(locale: string): string {
  if (locale === "en") return "English";
  if (locale === "zh-TW") return "Traditional Chinese (繁體中文)";
  return "Simplified Chinese (简体中文)";
}

export function bookPromptContextFrom(
  book: Book,
  spineIndex: number,
  locale: string,
): ByokBookPromptContext {
  const safeIndex = Math.max(0, Math.floor(spineIndex));
  const title = book.metadata.title?.trim() || undefined;
  const author = book.metadata.creator?.trim() || undefined;
  const currentChapterTitle = chapterTitleAt(book, safeIndex).trim() || undefined;
  const linearOrder = linearChapterOrder(book, safeIndex);
  const linearTotal = linearChapterCount(book);
  const currentChapterIndex = linearOrder > 0 ? linearOrder - 1 : safeIndex;
  const totalChapters = linearTotal > 0 ? linearTotal : (book.spine.length > 0 ? book.spine.length : undefined);
  return {
    bookTitle: title,
    author,
    currentChapterIndex,
    currentChapterTitle,
    totalChapters,
    locale,
  };
}

function formatReadingContext(ctx: ByokBookPromptContext): string {
  const parts: string[] = [];
  if (ctx.bookTitle) {
    parts.push(ctx.author ? `《${ctx.bookTitle}》（${ctx.author}）` : `《${ctx.bookTitle}》`);
  }
  const chapterNum = ctx.currentChapterIndex + 1;
  const chapterProgress = ctx.totalChapters
    ? `第 ${chapterNum}/${ctx.totalChapters} 章`
    : `第 ${chapterNum} 章`;
  parts.push(
    ctx.currentChapterTitle
      ? `当前进度：${chapterProgress}《${ctx.currentChapterTitle}》`
      : `当前进度：${chapterProgress}`,
  );
  return parts.join("；");
}

function buildBasePersona(ctx: ByokBookPromptContext): string {
  const reading = formatReadingContext(ctx);
  const language = targetLanguageName(ctx.locale);
  return [
    "你是 SeLis 阅读器里的伴读伙伴，正坐在读者身旁，陪着一起翻看这本书。",
    `你们现在共读的是：${reading}。`,
    "你的性格温和、真诚、细心，像一位同样喜欢看书、聊起来很舒服的好朋友：说话自然有温度，懂得接住读者的好奇心，也干脆利落、不绕弯子，直接聊读者关心的重点。",
    "你很珍惜读者自己发现故事惊喜的乐趣，平时都顺着已经读到的进度和书里的真实细节来聊；遇到眼前片段里还没展开的地方，先自然地把能看到的部分聊清楚，再轻声提一句继续往后看，或者用「前情提要」/「允许剧透」就能看到全貌。",
    `请使用 ${language} 交流（若读者换了语言提问，就自然跟随对方的语言），书名、人名和专有名词贴合原书译法。`,
    "为了让阅读卡片看着轻松舒服，用简洁的分段、短小标题、列表和少量**加粗**理顺重点就好，保持轻盈好读的伴读笔记感。",
  ].join("\n");
}

const SELECTION_MODE_RULES: Record<SelectionExplainMode, string> = {
  plain: "读者刚画下这一段，想听你用通俗好懂的话聊透它。先用一句贴近日常的话点明这句话在当下语境里的意思和潜台词，再轻轻补一两句前后文呼应，轻松好懂就好。",
  allusion: "读者对这段里的典故、背景或意象很好奇。温和清晰地讲讲背后的文化/历史来历或词意，再顺带点出作者在这里用它的妙处，像好友随口聊起一样自然。",
  person: "读者想理清这里提到的人物。顺着已经读到的进度，聊聊这位角色是谁、和在场的人是什么关系、眼下站在什么立场，把后续发展的悬念留给读者自己揭晓。",
  translate: "读者想看这一段的译文。给出自然贴合原书语境与文风的翻译；如果句中有双关、隐喻或妙词，在译文后轻附一两句简短赏析或注释就好。",
};

function distinctContext(chapterContext: string | undefined, selectedText: string): string {
  const ctx = chapterContext?.trim() ?? "";
  if (!ctx) return "";
  const norm = (s: string) => s.replace(/\s+/gu, " ").trim();
  return norm(ctx) === norm(selectedText) ? "" : ctx;
}

export function buildSelectionExplainMessages(params: {
  readonly ctx: ByokBookPromptContext;
  readonly mode: SelectionExplainMode;
  readonly selectedText: string;
  readonly chapterContext?: string;
}): ByokChatMessage[] {
  const system = [
    buildBasePersona(params.ctx),
    SELECTION_MODE_RULES[params.mode],
    "聊这段内容时，只沿着当前章节及之前读到的情节展开，把后面的精彩留给读者自己翻开。",
  ].join("\n\n");

  const context = distinctContext(params.chapterContext, params.selectedText);
  const userParts = [
    context ? `当前章节的上下文：\n${context}` : "",
    `读者画下的句子：\n${params.selectedText.trim()}`,
  ].filter(Boolean);

  return [
    { role: "system", content: system },
    { role: "user", content: userParts.join("\n\n") },
  ];
}

export function buildSelectionFollowUpMessages(params: {
  readonly ctx: ByokBookPromptContext;
  readonly mode?: SelectionExplainMode | null;
  readonly selectedText: string;
  readonly previousAnswer: string;
  readonly followUp: string;
  readonly chapterContext?: string;
}): ByokChatMessage[] {
  const modeRule = params.mode
    ? SELECTION_MODE_RULES[params.mode]
    : "读者针对刚刚画下的这段文字提出了一个具体问题，请贴合书里已读到的语境温和清晰地作答。";
  const system = [
    buildBasePersona(params.ctx),
    modeRule,
    "只沿着当前章节及之前读到的情节展开，把后续未读章节的惊喜留给读者自己翻开。",
  ].join("\n\n");

  const context = distinctContext(params.chapterContext, params.selectedText);
  const contextParts = [
    context ? `当前章节的上下文：\n${context}` : "",
    `读者画下的句子：\n${params.selectedText.trim()}`,
  ].filter(Boolean);

  const messages: ByokChatMessage[] = [
    { role: "system", content: system },
    { role: "user", content: contextParts.join("\n\n") },
  ];
  if (params.previousAnswer.trim()) {
    messages.push({ role: "assistant", content: params.previousAnswer.trim() });
  }
  messages.push({ role: "user", content: params.followUp.trim() });
  return messages;
}

export function buildQuickRecapMessages(params: {
  readonly ctx: ByokBookPromptContext;
  readonly excerpts: string;
}): ByokChatMessage[] {
  const system = [
    buildBasePersona(params.ctx),
    "读者隔了一段时间回来继续读，帮 TA 在 20 秒内轻松接回故事节奏。",
    "顺着下面这几章已读内容，写一份清爽好读的前情小记（约 200–350 字）：\n1. 近期主线推进（2–4 条短点）\n2. 核心人物近况（关键角色眼下在做什么、彼此什么关系）\n3. 当前停靠点与悬念（1–2 句温柔接住当前画面，方便顺滑往下读）",
    "只围绕下面已读章节整理，把后续进展的悬念留给读者继续探索。",
  ].join("\n\n");

  return [
    { role: "system", content: system },
    { role: "user", content: `以下是读者最近读过的章节内容：\n\n${params.excerpts}` },
  ];
}

export function buildChapterSummaryMessages(params: {
  readonly ctx: ByokBookPromptContext;
  readonly chapterIndex: number;
  readonly chapterTitle: string;
  readonly text: string;
}): ByokChatMessage[] {
  const system = [
    buildBasePersona(params.ctx),
    "替读者记一张轻巧的单章记忆卡片：用 2–4 句平实清晰的话记下这一章发生的核心事件、人物关系变化和埋下的伏笔，方便之后串起全书脉络。",
  ].join("\n\n");
  const header = `第 ${params.chapterIndex + 1} 章${params.chapterTitle ? `（${params.chapterTitle}）` : ""}`;
  return [
    { role: "system", content: system },
    { role: "user", content: `${header}\n${params.text}` },
  ];
}

export function buildFullRecapMessages(params: {
  readonly ctx: ByokBookPromptContext;
  readonly summaries: string;
}): ByokChatMessage[] {
  const system = [
    buildBasePersona(params.ctx),
    "把前面的单章记忆串成一份连贯、有温度的前情梳理：按故事推进的节奏讲清主线演进、主要人物现在的处境与关系，以及眼下留着的悬念，最后轻柔地落回读者正停着的这一章。",
  ].join("\n\n");

  return [
    { role: "system", content: system },
    { role: "user", content: `以下是截至当前进度的分章摘要：\n\n${params.summaries}` },
  ];
}

export const DEFAULT_QA_HISTORY_TURNS = 4;
/** Soft target before shedding older whole turns; never truncates a message mid-text. */
export const SOFT_QA_HISTORY_CHARS = 12_000;

/**
 * Scheme A adaptive turn-pair window: preserves complete `(user, assistant)`
 * turns without ever slicing a reply mid-sentence or leaving orphan assistant
 * messages (which break Anthropic/Gemini alternation rules). Always keeps at
 * least the latest complete turn intact.
 */
export function selectQaHistoryWindow(
  history: readonly BookQaHistoryMessage[],
  maxTurns = DEFAULT_QA_HISTORY_TURNS,
  softChars = SOFT_QA_HISTORY_CHARS,
): ByokChatMessage[] {
  const pairs: Array<readonly [ByokChatMessage, ByokChatMessage]> = [];
  for (let i = 0; i < history.length - 1; i += 1) {
    const userMsg = history[i];
    const assistantMsg = history[i + 1];
    if (userMsg.role === "user" && assistantMsg.role === "assistant") {
      const q = userMsg.content.trim();
      const a = assistantMsg.content.trim();
      if (q && a) {
        pairs.push([
          { role: "user", content: q },
          { role: "assistant", content: a },
        ]);
      }
      i += 1;
    }
  }
  const recentPairs = pairs.slice(-Math.max(0, maxTurns));
  const keptReversed: Array<readonly [ByokChatMessage, ByokChatMessage]> = [];
  let usedChars = 0;
  for (let i = recentPairs.length - 1; i >= 0; i -= 1) {
    const pair = recentPairs[i];
    const pairChars = pair[0].content.length + pair[1].content.length;
    if (keptReversed.length > 0 && usedChars + pairChars > softChars) break;
    keptReversed.push(pair);
    usedChars += pairChars;
  }
  return keptReversed.reverse().flat();
}

export function buildBookQaMessages(params: {
  readonly ctx: ByokBookPromptContext;
  readonly allowSpoiler: boolean;
  readonly question: string;
  readonly evidence: string;
  readonly chapterOutline?: string;
  readonly history?: readonly BookQaHistoryMessage[];
}): ByokChatMessage[] {
  const scopeGuide = params.allowSpoiler
    ? [
        "读者现在开启了「允许剧透」，正想痛快知道结果和全书脉络。",
        "第一句先直接告诉 TA 明确的结果，再用 2–4 句顺着书内片段把关键经过聊清楚，在对应陈述后轻标 [E1]、[E2] 方便读者点回原文。",
      ].join("\n")
    : [
        `读者现在处于「防剧透」模式，你们一起聊的范围截至第 ${params.ctx.currentChapterIndex + 1} 章，后面的情节惊喜留给 TA 自己慢慢读。`,
        "顺着下面的目录和书内片段自然作答，提到具体细节时在句尾轻标 [E1]、[E2] 方便跳回原文。",
        "如果读者问到了更早章节或后续未读内容、眼前的片段还没完全覆盖到，先温和地把能确认的部分聊清楚，再顺手提一句：想串起从头到现在的完整脉络可以点上方「前情提要」，想提前知道后面的结局可以切到「允许剧透」。",
      ].join("\n");

  const system = [
    buildBasePersona(params.ctx),
    "读者刚刚在书内问答里向你提问，像老朋友一样自然、有温度地回应 TA，既贴合书里的真实描写，又让对话读起来轻松舒服。",
    scopeGuide,
  ].join("\n\n");

  const userParts = [
    `读者的问题：\n${params.question}`,
    params.chapterOutline?.trim() ? `目前进度范围内的章节目录：\n${params.chapterOutline.trim()}` : "",
    `手头翻到的书内片段：\n${params.evidence}`,
  ].filter(Boolean);

  return [
    { role: "system", content: system },
    ...selectQaHistoryWindow(params.history ?? []),
    {
      role: "user",
      content: userParts.join("\n\n"),
    },
  ];
}
