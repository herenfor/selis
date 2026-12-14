import { describe, expect, it } from "vitest";
import cases from "../test/opfRichMeta.json";
import { parseOpf } from "./opf";
import { parseXmlText } from "./parseXml";

async function parse(fields: string) {
  const doc = await parseXmlText(`<package xmlns:dc="urn:dc" xmlns:opf="urn:opf">
    <dc:creator>outside</dc:creator><metadata>${fields}</metadata>
    <dc:subject>outside</dc:subject><meta name="calibre:series" content="outside"/>
  </package>`);
  return parseOpf(doc).metadata;
}

describe("OPF rich metadata", () => {
  it.each(cases)("$case", async ({ metadata, creator, richMeta }) => {
    const book = await parse(metadata.join(""));
    expect(book.creator).toBe(creator);
    expect(book.richMeta).toStrictEqual(richMeta);
  });

  it("limits descriptions by Unicode characters", async () => {
    const book = await parse(`<dc:description>${"𠮷".repeat(1001)}</dc:description>`);
    expect(book.richMeta?.description).toBe("𠮷".repeat(1000));
  });

  it.each(["-1", "1e2", ".5", "2.", "9".repeat(400)])("rejects non-decimal or infinite positions %s", async (raw) => {
    const book = await parse(`<meta name="calibre:series" content="S"/><meta name="calibre:series_index" content="${raw}"/>`);
    expect(book.richMeta?.series).toStrictEqual({ name: "S", source: "calibre", positionRaw: raw });
  });
});
