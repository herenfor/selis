import { afterEach, describe, expect, it, vi } from "vitest";
import { loadBook } from "../../core/book";
import { buildEpub } from "../../test/fixtures";
import {
  createSseDeltaParser,
  createThinkTagSplitter,
  extractBookQaTerms,
  isBroadOverviewQuestion,
  parseSseDeltaLines,
  runBookQaAgent,
  runByokChatStream,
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

  it("#49: extracts requested chapter text even for '第X章讲了什么' questions and strips glued Chinese particles", async () => {
    expect(extractBookQaTerms("抚子在宇治桥遇见了谁？")).toEqual(["抚子", "宇治桥"]);
    expect(extractBookQaTerms("第一章里抚子为什么逃跑？")).toEqual(["抚子", "逃跑"]);

    const chapterHtml = (title: string, body: string) =>
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p></body></html>`;
    const bytes = await buildEpub({
      version: 3,
      title: "测试小说",
      chapters: [
        { id: "cov", href: "cover.xhtml", content: chapterHtml("封面", "") },
        { id: "c1", href: "ch1.xhtml", content: chapterHtml("第一章 启程", "阿明在清晨告别村庄，踏上了寻找古剑的旅途。") },
        { id: "c2", href: "ch2.xhtml", content: chapterHtml("第二章 迷雾林", "阿明在迷雾林遇到一只会说话的白狐，白狐指引他前往北塔。") },
        { id: "c3", href: "ch3.xhtml", content: chapterHtml("第三章 北塔", "在北塔顶层，阿明找到了沉睡百年的青铜古剑。") },
      ],
      toc: [
        { label: "封面", href: "cover.xhtml" },
        { label: "第一章 启程", href: "ch1.xhtml" },
        { label: "第二章 迷雾林", href: "ch2.xhtml" },
        { label: "第三章 北塔", href: "ch3.xhtml" },
      ],
    });
    const book = await loadBook(bytes);

    let capturedBody = "";
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content: "第二章里阿明遇到了会说话的白狐 [E1]。" } }] })}\n\ndata: [DONE]\n\n`,
          ));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const result = await runBookQaAgent({
        book,
        currentSpineIndex: 1,
        allowSpoiler: true,
        question: "第二章讲了什么？",
        config: {
          enabled: true,
          protocol: "openai-chat",
          baseUrl: "http://127.0.0.1:3425/v1",
          model: "test-model",
          hasApiKey: false,
          keyHint: null,
        },
      });
      // Must actually extract Chapter 2 text (NOT random sampled chapters!) and attach a canonical jump target for spine 2.
      expect(capturedBody).toContain("会说话的白狐");
      expect(result.citations).toHaveLength(1);
      expect(result.citations[0]?.spineIndex).toBe(2);
      expect(result.citations[0]?.searchResult?.spineIndex).toBe(2);
      expect(result.citations[0]?.searchResult?.textHits?.length).toBeGreaterThan(0);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("#57: resolves runByokChatStream immediately on abort even if native invoke is slow to settle", async () => {
    const cancelCalls: Array<{ cmd: string; args: unknown }> = [];
    const tauriInternals = {
      invoke: (cmd: string, args: unknown) => {
        if (cmd === "byok_ai_cancel_chat") {
          cancelCalls.push({ cmd, args });
          return Promise.resolve();
        }
        // Simulate a hung upstream stream that never resolves on its own.
        return new Promise<void>(() => undefined);
      },
      transformCallback: () => 1,
    };
    vi.stubGlobal("window", { __TAURI_INTERNALS__: tauriInternals });
    const controller = new AbortController();
    try {
      const promise = runByokChatStream({
        requestId: "req-abort-fast",
        messages: [{ role: "user", content: "hello" }],
        signal: controller.signal,
        onDelta: () => undefined,
      });
      controller.abort();
      const result = await promise;
      expect(result.cancelled).toBe(true);
      expect(cancelCalls).toEqual([{ cmd: "byok_ai_cancel_chat", args: { requestId: "req-abort-fast" } }]);
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("grounds general Q&A with current-chapter context and samples tail of long current chapters even after an early keyword hit", async () => {
    const chapterHtml = (title: string, body: string) =>
      `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>${title}</title></head><body><h1>${title}</h1><p>${body}</p></body></html>`;
    const filler = "普通叙述段落内容。".repeat(650); // ~5850 chars
    const longCurrent = `<html xmlns="http://www.w3.org/1999/xhtml"><head><title>第二章 钟楼</title></head><body><h1>第二章 钟楼</h1><p>阿明刚走进大厅，四周静悄悄的。</p><p>${filler}</p><p>临别时阿明在暗格里拿到了一枚温润的翠绿玉佩。</p></body></html>`;
    const bytes = await buildEpub({
      version: 3,
      title: "当前章测试",
      chapters: [
        { id: "c1", href: "c1.xhtml", content: chapterHtml("第一章 村口", "阿明告别师父，出发前往京城。") },
        { id: "c2", href: "c2.xhtml", content: longCurrent },
        { id: "c3", href: "c3.xhtml", content: chapterHtml("第三章 尾声", "多年之后一切尘埃落定。") },
      ],
      toc: [
        { label: "第一章 村口", href: "c1.xhtml" },
        { label: "第二章 钟楼", href: "c2.xhtml" },
        { label: "第三章 尾声", href: "c3.xhtml" },
      ],
    });
    const book = await loadBook(bytes);

    const capturedBodies: string[] = [];
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      capturedBodies.push(String(init?.body ?? ""));
      const encoder = new TextEncoder();
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(
            `data: ${JSON.stringify({ choices: [{ delta: { content: "回答来自第一章 [E1]。" } }] })}\n\ndata: [DONE]\n\n`,
          ));
          controller.close();
        },
      });
      return new Response(body, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    try {
      const cfg = {
        enabled: true,
        protocol: "openai-chat" as const,
        baseUrl: "http://127.0.0.1:3425/v1",
        model: "test-model",
        hasApiKey: false,
        keyHint: null,
      };
      // 1. General question hitting Chapter 1 still receives current chapter (spine 1) in prompt context,
      //    while unreferenced current-chapter context does NOT pollute final jump pills.
      const resGeneral = await runBookQaAgent({
        book,
        currentSpineIndex: 1,
        allowSpoiler: true,
        question: "师父在哪？",
        config: cfg,
      });
      expect(capturedBodies[0]).toContain("阿明刚走进大厅");
      expect(resGeneral.citations.map((c) => c.spineIndex)).toEqual([0]);

      // 2. Explicit current-chapter question on a long chapter with an early keyword hit still samples tail text.
      await runBookQaAgent({
        book,
        currentSpineIndex: 1,
        allowSpoiler: false,
        question: "这一章里阿明拿到了什么宝物？",
        config: cfg,
      });
      expect(capturedBodies[1]).toContain("温润的翠绿玉佩");

      // 3. #68: explicit short-chapter question matching a keyword must NOT duplicate identical chapter text.
      await runBookQaAgent({
        book,
        currentSpineIndex: 0,
        allowSpoiler: false,
        question: "第一章里阿明告别师父去了哪里？",
        config: cfg,
      });
      const promptJson = JSON.parse(capturedBodies[2] ?? "{}") as { messages?: Array<{ content: string }> };
      const userPrompt = promptJson.messages?.at(-1)?.content ?? "";
      const occurrences = userPrompt.split("阿明告别师父，出发前往京城。").length - 1;
      expect(occurrences).toBe(1);
    } finally {
      vi.unstubAllGlobals();
    }
  });
});

afterEach(() => {
  vi.unstubAllGlobals();
});
