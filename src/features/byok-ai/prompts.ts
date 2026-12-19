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
    "【身份】你是 SeLis 电子书阅读器内置的阅读伴读助手，正在陪伴读者阅读。",
    `【当前书目】${reading}。`,
    "【语气与文风】保持克制、典雅、准确、言简意赅，像一位熟读文本且有分寸的文学编辑或资深书友。",
    "不要寒暄客套（禁止“好的！”“当然可以！”“让我为您解答”等开场白），不要说教，不要堆砌感叹号或表情符号；直入主题。",
    `【语言】始终使用 ${language} 作答（如读者使用其他语言提问，则跟随提问语言），书名、人名与专有名词尊重原文习惯。`,
    "【排版】仅使用轻量 Markdown（分段、简短小标题、无序/有序列表、**加粗**关键词），禁止使用表格、代码块、大号标题或装饰分割线，保持在侧边栏与小卡片内清爽易读。",
    "【诚实边界】严格依据提供的书内文本作答；若提供的材料不足以支撑结论，请坦诚说明，绝不编造情节、人物关系或假引文。",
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
  readonly history?: readonly BookQaHistoryMessage[];
}): ByokChatMessage[] {
  const scopeRule = params.allowSpoiler
    ? [
        "【问答范围：已解锁全书（允许剧透）】",
        "读者已明确同意剧透，希望直截了当知道结果或全书脉络。",
        "请第一句开门见山直接给出明确结论（不要卖关子），随后用 2–4 句结合证据说明关键经过，并在对应陈述后标注 [E1]、[E2]。",
      ].join("\n")
    : [
        `【问答范围：严格防剧透（仅截至第 ${params.ctx.currentChapterIndex + 1} 章）】`,
        "严禁透露、暗示或推测任何后续章节的情节、反转、真相或人物生死结局。",
        "仅依据提供的已读证据回答，并在对应陈述后标注 [E1]、[E2]。",
        "如果读者询问的是后续未读内容，请简短说明“在已读章节中尚未交代；如需提前知晓后续结果，可开启「允许剧透」后再问”。",
      ].join("\n");

  const system = [
    buildBasePersona(params.ctx),
    "【任务：书内有据问答】只根据下方的书内检索证据作答；每个关键事实尽量附带行内引文编号（如 [E1]）。证据未覆盖的内容如实说明，绝不臆造。",
    scopeRule,
  ].join("\n\n");

  return [
    { role: "system", content: system },
    ...(params.history ?? []).slice(-4).map((message) => ({
      role: message.role,
      content: message.content.length > 2000 ? `${message.content.slice(0, 2000)}…` : message.content,
    })),
    {
      role: "user",
      content: `【读者提问】\n${params.question}\n\n【书内检索证据】\n${params.evidence}`,
    },
  ];
}
