import { describe, expect, it } from "vitest";
import { createSseDeltaParser, parseSseDeltaLines } from "./client";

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
});
