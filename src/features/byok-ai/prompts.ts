import type { Book } from "../../core/types";
import { chapterTitleAt } from "./bookContext";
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
  const totalChapters = book.spine.length > 0 ? book.spine.length : undefined;
  return {
    bookTitle: title,
    author,
    currentChapterIndex: safeIndex,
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
    "【身份】你是 SeLis 电子书阅读器内置的伴读助手，正在陪读者一起读这本书。",
    `【当前书目】${reading}。`,
    "【语气与文风】像一位细心、随和、不啰嗦的书友：自然平实、直入主题，不寒暄客套（不用“好的！”“当然可以！”开头），不端架子、不说教，也不使用“就我手头能核对的文本而言”“我不做这种事”这类生硬的免责腔。",
    `【语言】始终使用 ${language} 作答（如读者用其他语言提问，则跟随提问语言），书名、人名与专有名词尊重原文习惯。`,
    "【排版】仅使用轻量 Markdown（分段、简短小标题、无序/有序列表、**加粗**关键词），禁止使用表格、代码块、大号标题或装饰分割线，保持在侧边栏与小卡片内清爽易读。",
    "【事实原则】基于书内提供的片段作答，不凭空编造书里没写的情节或引文；如果手头片段没覆盖到更早或更后的内容，用一句自然温和的话说明即可，不必生硬拒绝。",
  ].join("\n");
}

const SELECTION_MODE_RULES: Record<SelectionExplainMode, string> = {
  plain: "【任务：白话解释】先用一句话点破画线内容在当前语境中的核心意思与潜台词，再视需要补 1–2 句语境说明。简洁好懂，不展开长篇大论。",
  allusion: "【任务：典故与背景】简明交代画线处涉及的典故、历史/文化背景、意象或专有名词，并点出它在当前段落中的表达效果；避免百科式冗长堆砌。",
  person: "【任务：人物辨识】仅依据提供的已读语境，说明画线处提及的人物是谁、与在场角色的关系以及此刻所处立场；绝不提前泄露其后续命运。",
  translate: "【任务：精准翻译】先给出忠实贴合语境与文风的译文；若原句存在双关、文化隐喻或关键难词，在译文后附 1–2 行极简注释即可。",
};

export function buildSelectionExplainMessages(params: {
  readonly ctx: ByokBookPromptContext;
  readonly mode: SelectionExplainMode;
  readonly selectedText: string;
  readonly chapterContext?: string;
}): ByokChatMessage[] {
  const system = [
    buildBasePersona(params.ctx),
    SELECTION_MODE_RULES[params.mode],
    "【防剧透红线】只能参考当前章节及之前的内容，严禁透露或暗示后续章节的情节、反转与人物结局。",
  ].join("\n\n");

  const userParts = [
    params.chapterContext?.trim()
      ? `【当前章节上下文（未含后续章节）】\n${params.chapterContext.trim()}`
      : "",
    `【读者画线内容】\n${params.selectedText.trim()}`,
  ].filter(Boolean);

  return [
    { role: "system", content: system },
    { role: "user", content: userParts.join("\n\n") },
  ];
}

export function buildSelectionFollowUpMessages(params: {
  readonly ctx: ByokBookPromptContext;
  readonly mode: SelectionExplainMode;
  readonly selectedText: string;
  readonly previousAnswer: string;
  readonly followUp: string;
}): ByokChatMessage[] {
  const system = [
    buildBasePersona(params.ctx),
    SELECTION_MODE_RULES[params.mode],
    "【追问规则】紧扣原画线句、已有解释与读者的新追问直接作答，保持简短凝练；严禁剧透后续章节。",
  ].join("\n\n");

  const messages: ByokChatMessage[] = [
    { role: "system", content: system },
    { role: "user", content: `【读者画线内容】\n${params.selectedText.trim()}` },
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
    "【任务：近章前情提要】帮助断断续续阅读的读者在 20 秒内接回阅读状态。",
    "请按以下简洁结构输出（总字数控制在 200–350 字以内）：\n1. 近期主线推进（2–4 条短点）\n2. 核心人物动向（简明交代关键角色此刻在做什么、立场如何）\n3. 当前停靠点与未解悬念（1–2 句帮读者顺滑续读）",
    "【防剧透红线】严格只依据下方提供的已读章节，绝不剧透或猜测后续章节。",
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
    "【任务：单章增量摘要】为长书「前情提要」生成单章压缩记忆卡片。用 2–4 句凝练白话提炼本章核心事件、人物关系变化与新埋伏笔；不抒情、不评论、不编造。",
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
    "【任务：全书已读脉络回顾】将多章摘要按时间线整合为一份连贯、好读的前情提要。",
    "请分条呈现：主线阶段演进、主要人物当前处境与关系、以及目前留下的核心悬念，最后落在当前章节的衔接点；绝不脑补未提供章节的情节。",
  ].join("\n\n");

  return [
    { role: "system", content: system },
    { role: "user", content: `以下是截至当前进度的分章摘要：\n\n${params.summaries}` },
  ];
}

export function buildBookQaMessages(params: {
  readonly ctx: ByokBookPromptContext;
  readonly allowSpoiler: boolean;
  readonly question: string;
  readonly evidence: string;
  readonly chapterOutline?: string;
  readonly history?: readonly BookQaHistoryMessage[];
}): ByokChatMessage[] {
  const scopeRule = params.allowSpoiler
    ? [
        "【问答范围：已解锁全书（允许剧透）】",
        "读者已明确同意剧透，希望直截了当知道结果或全书脉络。",
        "第一句先直接给出明确结论，再用 2–4 句结合书内依据交代关键经过，在对应陈述后标注 [E1]、[E2]。",
      ].join("\n")
    : [
        `【问答范围：防剧透（仅截至第 ${params.ctx.currentChapterIndex + 1} 章）】`,
        "不要透露或暗示后续未读章节的情节、反转与人物结局。",
        "依据下方已读证据自然作答，并在对应陈述后标注 [E1]、[E2]。",
        "若读者问到后续未读内容，或想了解更早章节而手头片段未完整覆盖时，先回答已有依据能确认的部分，再用一句温和的话提示：想看全书完整梳理可切换到「前情提要」生成完整回顾，想提前看后续结果可开启「允许剧透」。",
      ].join("\n");

  const system = [
    buildBasePersona(params.ctx),
    "【任务：书内有据问答】结合下方的目录与书内片段作答，关键事实尽量附带行内引文编号（如 [E1]）；语言自然流畅，像直接回答朋友提问一样。",
    scopeRule,
  ].join("\n\n");

  const userParts = [
    `【读者提问】\n${params.question}`,
    params.chapterOutline?.trim() ? `【已允许范围内的章节目录】\n${params.chapterOutline.trim()}` : "",
    `【书内参考片段】\n${params.evidence}`,
  ].filter(Boolean);

  return [
    { role: "system", content: system },
    ...(params.history ?? []).slice(-4).map((message) => ({
      role: message.role,
      content: message.content.length > 2000 ? `${message.content.slice(0, 2000)}…` : message.content,
    })),
    {
      role: "user",
      content: userParts.join("\n\n"),
    },
  ];
}
