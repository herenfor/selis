import { describe, expect, it } from "vitest";
import {
  createSseDeltaParser,
  createThinkTagSplitter,
  extractBookQaTerms,
  isBroadOverviewQuestion,
  parseSseDeltaLines,
  selectReferencedCitations,
  selectSampledChapterPositions,
} from "./client";

const line = (content: string) =>
  `data: ${JSON.stringify({ choices: [{ delta: { content } }] })}\n\n`;

describe("OpenAI-compatible SSE parser", () => {
  it("parses data deltas, ignores comments and malformed lines, and stops at [DONE]", () => {
    const result = parseSseDeltaLines(
      "\uFEFF: keep-alive\n"
      + "event: message\n"
      + line("你")
      + "data: {not json}\n"
      + "data:   \r\n"
      + line("好")
      + "data: [DONE]\n"
      + line("after-done"),
    );
    expect(result.deltas).toEqual(["你", "好"]);
    expect(result.done).toBe(true);
    expect(result.carry).toBe("");
  });

  it("carries a split line across chunk boundaries without corrupting text", () => {
    const payload = line("split across chunks");
    const cut = payload.indexOf("cross");
    const first = parseSseDeltaLines(payload.slice(0, cut));
    expect(first.deltas).toEqual([]);
    expect(first.carry).toBe(payload.slice(0, cut));
    const second = parseSseDeltaLines(payload.slice(cut), first.carry);
    expect(second.deltas).toEqual(["split across chunks"]);
    expect(second.carry).toBe("");
  });

  it("supports CRLF endings and non-streaming message content fallback", () => {
    const chunk = `data: ${JSON.stringify({ choices: [{ message: { content: "hello" } }] })}\r\n\r\n`;
    const parser = createSseDeltaParser();
    expect(parser.push(chunk).deltas).toEqual(["hello"]);
    expect(parser.push("data: [DONE]\r\n\r\n").done).toBe(true);
    expect(parser.flush().deltas).toEqual([]);
  });

  it("flushes a final line that never received a newline", () => {
    const parser = createSseDeltaParser();
    const payload = `data: ${JSON.stringify({ choices: [{ delta: { content: "tail" } }] })}`;
    expect(parser.push(payload).deltas).toEqual([]);
    expect(parser.flush().deltas).toEqual(["tail"]);
  });

  it("parses OpenAI Responses API SSE deltas without duplicating output_text.done", () => {
    const parser = createSseDeltaParser();
    const stream = [
      "event: response.output_text.delta",
      `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "一花" })}`,
      "",
      "event: response.output_text.delta",
      `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "天井" })}`,
      "",
      "event: response.output_text.done",
      `data: ${JSON.stringify({ type: "response.output_text.done", text: "一花天井" })}`,
      "",
      "event: response.completed",
      `data: ${JSON.stringify({ type: "response.completed", response: { output_text: "一花天井" } })}`,
      "",
    ].join("\n");
    const out = parser.push(stream);
    expect(out.deltas).toEqual(["一花", "天井"]);
    expect(out.done).toBe(true);
  });

  it("parses Anthropic Messages SSE and Gemini SSE (ignoring thought parts)", () => {
    const anth = createSseDeltaParser();
    const anthOut = anth.push([
      `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "克制" } })}`,
      `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "典雅" } })}`,
      `data: ${JSON.stringify({ type: "message_stop" })}`,
      "",
    ].join("\n"));
    expect(anthOut.deltas).toEqual(["克制", "典雅"]);
    expect(anthOut.done).toBe(true);

    const gem = createSseDeltaParser();
    const gemOut = gem.push([
      `data: ${JSON.stringify({ candidates: [{ content: { parts: [{ text: "internal", thought: true }, { text: "正文回答" }] } }] })}`,
      "",
    ].join("\n"));
    expect(gemOut.deltas).toEqual(["正文回答"]);
  });

  it("extracts useful search terms from natural Chinese questions and detects overview questions", () => {
    const terms = extractBookQaTerms("请问抚子和一花天井到底是什么关系吗？");
    expect(terms).toContain("抚子");
    expect(terms).toContain("一花天井");
    expect(isBroadOverviewQuestion("到目前为止都讲了什么呢?")).toBe(true);
    expect(isBroadOverviewQuestion("这本书到目前出现了几个角色呢")).toBe(true);
    expect(isBroadOverviewQuestion("无花果天娜是谁？")).toBe(false);
    expect(extractBookQaTerms("到目前为止都讲了什么呢?")).toEqual([]);
  });

  it("handles plain JSON HTTP-200 fallbacks, array content parts, and embedded stream errors", () => {
    const plain = createSseDeltaParser();
    plain.push(JSON.stringify({ choices: [{ message: { content: [{ type: "text", text: "普通JSON回答" }] } }] }));
    expect(plain.flush().deltas).toEqual(["普通JSON回答"]);
    expect(plain.error).toBeUndefined();

    const errParser = createSseDeltaParser();
    errParser.push(JSON.stringify({ error: { message: "channel failed" } }));
    expect(errParser.flush().deltas).toEqual([]);
    expect(errParser.error).toBe("upstream-error");

    const sseErr = createSseDeltaParser();
    sseErr.push(`data: ${JSON.stringify({ type: "error", error: { message: "overloaded" } })}\n\n`);
    expect(sseErr.error).toBe("upstream-error");
  });

  it("separates reasoning_content, Anthropic thinking_delta, Gemini thought, and chunked <think> tags cleanly", () => {
    const qwenField = createSseDeltaParser();
    const qOut = qwenField.push([
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: "先分析人物" } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning: "再核对章节" } }] })}`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: "最终结论" } }] })}`,
      "data: [DONE]",
      "",
    ].join("\n"));
    expect(qOut.reasoningDeltas).toEqual(["先分析人物", "再核对章节"]);
    expect(qOut.deltas).toEqual(["最终结论"]);

    // Inline <think>...</think> split across chunk boundaries (common in local Ollama/Qwen3).
    const splitter = createThinkTagSplitter();
    const a = splitter.push("<thi");
    const b = splitter.push("nk>思考中");
    const c = splitter.push("</th");
    const d = splitter.push("ink>\n\n正文答案");
    const e = splitter.flush();
    expect([...a.reasoningDeltas, ...b.reasoningDeltas, ...c.reasoningDeltas, ...d.reasoningDeltas, ...e.reasoningDeltas].join("")).toBe("思考中");
    expect([...a.deltas, ...b.deltas, ...c.deltas, ...d.deltas, ...e.deltas].join("")).toBe("正文答案");

    // Anthropic thinking_delta & Gemini thought parts emit into reasoningDeltas instead of breaking.
    const anth = createSseDeltaParser();
    const aOut = anth.push([
      `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "thinking_delta", thinking: "推演步骤" } })}`,
      `data: ${JSON.stringify({ type: "content_block_delta", delta: { type: "text_delta", text: "答复" } })}`,
      "",
    ].join("\n"));
    expect(aOut.reasoningDeltas).toEqual(["推演步骤"]);
    expect(aOut.deltas).toEqual(["答复"]);
  });

  it("samples full-book chapters evenly instead of pinning to the end and filters citations to referenced [En]", () => {
    // 10-chapter book: anti-spoiler focuses on recent chapters; spoiler-on distributes across the whole book.
    expect(selectSampledChapterPositions(10, 4, false)).toEqual([6, 7, 8, 9]);
    expect(selectSampledChapterPositions(10, 4, true)).toEqual([0, 3, 6, 9]);

    const cits = [
      { id: "E1", spineIndex: 1, chapterTitle: "第一章", snippet: "s1", charOffset: 0, text: "t1" },
      { id: "E2", spineIndex: 4, chapterTitle: "第四章", snippet: "s2", charOffset: 0, text: "t2" },
      { id: "E3", spineIndex: 9, chapterTitle: "第十章", snippet: "s3", charOffset: 0, text: "t3" },
    ];
    // When AI cites [E2] or full-width 【E2】/grouped citations, jump pills expose only cited sources.
    expect(selectReferencedCitations("答案见第四章 [E2]。", cits, new Set(["E1"])).map((c) => c.id)).toEqual(["E2"]);
    expect(selectReferencedCitations("综合【E1、E2】可知。", cits, new Set()).map((c) => c.id)).toEqual(["E1", "E2"]);
    // When AI omits [En], prefer actual search hits over fallback samples.
    expect(selectReferencedCitations("答案没有标注方括号。", cits, new Set(["E1"])).map((c) => c.id)).toEqual(["E1"]);
    // With fallback samples only and no [En], expose only chapters explicitly named in the answer (never unrelated samples).
    expect(selectReferencedCitations("第四章提到了这件事。", cits, new Set()).map((c) => c.id)).toEqual(["E2"]);
    expect(selectReferencedCitations("检索范围内未找到相关线索。", cits, new Set()).map((c) => c.id)).toEqual([]);
  });
});
