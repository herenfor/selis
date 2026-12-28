import { Fragment, type ReactNode } from "react";
import "./markdownText.css";

export interface MarkdownTextProps {
  readonly content: string;
  readonly className?: string;
}

type TableAlign = "left" | "center" | "right" | null;

type Block =
  | { readonly kind: "heading"; readonly text: string }
  | { readonly kind: "ul"; readonly items: readonly string[] }
  | { readonly kind: "ol"; readonly items: readonly string[] }
  | { readonly kind: "quote"; readonly lines: readonly string[] }
  | { readonly kind: "code"; readonly text: string }
  | {
    readonly kind: "table";
    readonly headers: readonly string[];
    readonly alignments: readonly TableAlign[];
    readonly rows: readonly (readonly string[])[];
  }
  | { readonly kind: "hr" }
  | { readonly kind: "p"; readonly lines: readonly string[] };

const HEADING_RE = /^#{1,4}\s+(.+?)\s*#*$/;
const STANDALONE_BOLD_RE = /^\*\*([^*]+?)\*\*[：:]?\s*$/;
const UL_ITEM_RE = /^\s*(?:[-*•])\s+(.+)$/;
const OL_ITEM_RE = /^\s*\d+[.)、]\s+(.+)$/;
const QUOTE_RE = /^\s*>\s?(.*)$/;
const HR_RE = /^\s*(?:---+|___+|\*\*\*+)\s*$/;
const FENCE_RE = /^\s*```/;
const TABLE_DELIM_CELL_RE = /^:?-{2,}:?$/;

function splitTableCells(line: string): string[] | null {
  if (!line.includes("|")) return null;
  let body = line.trim();
  if (body.startsWith("|")) body = body.slice(1);
  if (body.endsWith("|") && !body.endsWith("\\|")) body = body.slice(0, -1);
  const cells: string[] = [];
  let current = "";
  for (let idx = 0; idx < body.length; idx += 1) {
    if (body[idx] === "\\" && body[idx + 1] === "|") {
      current += "|";
      idx += 1;
    } else if (body[idx] === "|") {
      cells.push(current.trim());
      current = "";
    } else {
      current += body[idx];
    }
  }
  cells.push(current.trim());
  return cells.length >= 2 || (line.trim().startsWith("|") && line.trim().endsWith("|") && cells.length >= 1)
    ? cells
    : null;
}

function parseTableSeparator(line: string): TableAlign[] | null {
  const cells = splitTableCells(line);
  if (!cells || cells.length === 0) return null;
  const alignments: TableAlign[] = [];
  for (const cell of cells) {
    const clean = cell.replace(/\s+/g, "");
    if (!TABLE_DELIM_CELL_RE.test(clean)) return null;
    const left = clean.startsWith(":");
    const right = clean.endsWith(":");
    if (left && right) alignments.push("center");
    else if (right) alignments.push("right");
    else if (left) alignments.push("left");
    else alignments.push(null);
  }
  return alignments;
}

function isTableStart(lines: readonly string[], index: number): boolean {
  if (index + 1 >= lines.length) return false;
  const headers = splitTableCells(lines[index]);
  if (!headers) return false;
  const sep = parseTableSeparator(lines[index + 1]);
  return Boolean(sep && sep.length === headers.length);
}

function normalizeTableRow(cells: readonly string[], width: number): string[] {
  const row: string[] = [];
  for (let col = 0; col < width; col += 1) {
    row.push(cells[col] ?? "");
  }
  return row;
}

function parseBlocks(source: string): Block[] {
  const lines = source.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let i = 0;

  while (i < lines.length) {
    const raw = lines[i];
    const trimmed = raw.trim();

    if (!trimmed) {
      i += 1;
      continue;
    }

    if (FENCE_RE.test(raw)) {
      const codeLines: string[] = [];
      i += 1;
      while (i < lines.length && !FENCE_RE.test(lines[i])) {
        codeLines.push(lines[i]);
        i += 1;
      }
      if (i < lines.length) i += 1;
      blocks.push({ kind: "code", text: codeLines.join("\n") });
      continue;
    }

    if (HR_RE.test(raw)) {
      blocks.push({ kind: "hr" });
      i += 1;
      continue;
    }

    const headingMatch = trimmed.match(HEADING_RE);
    if (headingMatch) {
      blocks.push({ kind: "heading", text: headingMatch[1].trim() });
      i += 1;
      continue;
    }

    // Standalone `**小标题**` line (common LLM section header) -> editorial subheading.
    const boldHeadingMatch = trimmed.match(STANDALONE_BOLD_RE);
    if (boldHeadingMatch && boldHeadingMatch[1].trim().length <= 40) {
      blocks.push({ kind: "heading", text: boldHeadingMatch[1].trim() });
      i += 1;
      continue;
    }

    if (QUOTE_RE.test(raw)) {
      const quoteLines: string[] = [];
      while (i < lines.length) {
        const match = lines[i].match(QUOTE_RE);
        if (!match) break;
        quoteLines.push(match[1]);
        i += 1;
      }
      blocks.push({ kind: "quote", lines: quoteLines });
      continue;
    }

    if (UL_ITEM_RE.test(raw)) {
      const items: string[] = [];
      while (i < lines.length) {
        const match = lines[i].match(UL_ITEM_RE);
        if (!match) break;
        items.push(match[1].trim());
        i += 1;
      }
      blocks.push({ kind: "ul", items });
      continue;
    }

    if (OL_ITEM_RE.test(raw)) {
      const items: string[] = [];
      while (i < lines.length) {
        const match = lines[i].match(OL_ITEM_RE);
        if (!match) break;
        items.push(match[1].trim());
        i += 1;
      }
      blocks.push({ kind: "ol", items });
      continue;
    }

    if (isTableStart(lines, i)) {
      const headers = splitTableCells(lines[i])!;
      const alignments = parseTableSeparator(lines[i + 1])!;
      i += 2;
      const rows: string[][] = [];
      while (i < lines.length) {
        const cur = lines[i];
        const curTrim = cur.trim();
        if (
          !curTrim
          || FENCE_RE.test(cur)
          || HR_RE.test(cur)
          || HEADING_RE.test(curTrim)
          || QUOTE_RE.test(cur)
          || UL_ITEM_RE.test(cur)
          || OL_ITEM_RE.test(cur)
        ) {
          break;
        }
        const cells = splitTableCells(cur);
        if (!cells) break;
        rows.push(normalizeTableRow(cells, headers.length));
        i += 1;
      }
      blocks.push({ kind: "table", headers, alignments, rows });
      continue;
    }

    const paraLines: string[] = [];
    while (i < lines.length) {
      const cur = lines[i];
      const curTrim = cur.trim();
      if (
        !curTrim
        || FENCE_RE.test(cur)
        || HR_RE.test(cur)
        || HEADING_RE.test(curTrim)
        || (STANDALONE_BOLD_RE.test(curTrim) && curTrim.length <= 46)
        || QUOTE_RE.test(cur)
        || UL_ITEM_RE.test(cur)
        || OL_ITEM_RE.test(cur)
        || isTableStart(lines, i)
      ) {
        break;
      }
      paraLines.push(cur);
      i += 1;
    }
    if (paraLines.length > 0) blocks.push({ kind: "p", lines: paraLines });
  }

  return blocks;
}

/**
 * Linear inline scanner (XSS-safe, streaming-safe). Unclosed markers mid-stream
 * degrade cleanly to literal text until closed.
 */
function renderInline(text: string, keyPrefix: string): ReactNode[] {
  const out: ReactNode[] = [];
  let cursor = 0;
  let tokenIndex = 0;
  let plainStart = 0;

  const flushPlain = (end: number) => {
    if (end > plainStart) out.push(text.slice(plainStart, end));
  };

  while (cursor < text.length) {
    // Inline code: `...`
    if (text[cursor] === "`") {
      const close = text.indexOf("`", cursor + 1);
      if (close > cursor + 1) {
        flushPlain(cursor);
        out.push(
          <code key={`${keyPrefix}-c-${tokenIndex++}`} className="ui-md-code">
            {text.slice(cursor + 1, close)}
          </code>,
        );
        cursor = close + 1;
        plainStart = cursor;
        continue;
      }
    }

    // Explicit HTML line break: <br>, <br/>, <br /> (common in AI Markdown tables & paragraphs)
    if (text[cursor] === "<") {
      const brMatch = text.slice(cursor).match(/^<br\s*\/?>/i);
      if (brMatch) {
        flushPlain(cursor);
        out.push(<br key={`${keyPrefix}-br-${tokenIndex++}`} />);
        cursor += brMatch[0].length;
        plainStart = cursor;
        continue;
      }
    }

    // Bold: **...**
    if (text[cursor] === "*" && text[cursor + 1] === "*") {
      const close = text.indexOf("**", cursor + 2);
      if (close > cursor + 2) {
        flushPlain(cursor);
        const inner = text.slice(cursor + 2, close);
        out.push(
          <strong key={`${keyPrefix}-b-${tokenIndex++}`}>
            {renderInline(inner, `${keyPrefix}-b${tokenIndex}`)}
          </strong>,
        );
        cursor = close + 2;
        plainStart = cursor;
        continue;
      }
    }

    // Strikethrough: ~~...~~
    if (text[cursor] === "~" && text[cursor + 1] === "~") {
      const close = text.indexOf("~~", cursor + 2);
      if (close > cursor + 2) {
        flushPlain(cursor);
        const inner = text.slice(cursor + 2, close);
        out.push(
          <del key={`${keyPrefix}-d-${tokenIndex++}`}>
            {renderInline(inner, `${keyPrefix}-d${tokenIndex}`)}
          </del>,
        );
        cursor = close + 2;
        plainStart = cursor;
        continue;
      }
    }

    // Italic: *...* (not adjacent to spaces so `2 * 3` stays plain)
    if (text[cursor] === "*" && text[cursor + 1] !== "*" && text[cursor + 1] && !/\s/.test(text[cursor + 1])) {
      const close = text.indexOf("*", cursor + 1);
      if (close > cursor + 1 && !/\s/.test(text[close - 1])) {
        flushPlain(cursor);
        const inner = text.slice(cursor + 1, close);
        out.push(
          <em key={`${keyPrefix}-i-${tokenIndex++}`}>
            {renderInline(inner, `${keyPrefix}-i${tokenIndex}`)}
          </em>,
        );
        cursor = close + 1;
        plainStart = cursor;
        continue;
      }
    }

    // Markdown link [label](url): render label text only (never create untrusted external links).
    if (text[cursor] === "[") {
      // Evidence citation tag `[E1]`, `[E2]`, ...
      const citeMatch = text.slice(cursor).match(/^\[(E\d+)\]/);
      if (citeMatch) {
        flushPlain(cursor);
        out.push(
          <span key={`${keyPrefix}-e-${tokenIndex++}`} className="ui-md-cite">
            {citeMatch[0]}
          </span>,
        );
        cursor += citeMatch[0].length;
        plainStart = cursor;
        continue;
      }
      const closeBracket = text.indexOf("]", cursor + 1);
      if (closeBracket > cursor + 1 && text[closeBracket + 1] === "(") {
        const closeParen = text.indexOf(")", closeBracket + 2);
        if (closeParen > closeBracket + 2) {
          flushPlain(cursor);
          const label = text.slice(cursor + 1, closeBracket);
          out.push(
            <Fragment key={`${keyPrefix}-l-${tokenIndex++}`}>
              {renderInline(label, `${keyPrefix}-l${tokenIndex}`)}
            </Fragment>,
          );
          cursor = closeParen + 1;
          plainStart = cursor;
          continue;
        }
      }
    }

    cursor += 1;
  }

  flushPlain(text.length);
  return out;
}

function renderLines(lines: readonly string[], keyPrefix: string): ReactNode[] {
  return lines.map((line, index) => (
    <Fragment key={`${keyPrefix}-ln-${index}`}>
      {index > 0 && <br />}
      {renderInline(line, `${keyPrefix}-ln-${index}`)}
    </Fragment>
  ));
}

/**
 * Lightweight, XSS-safe, streaming-friendly editorial Markdown renderer
 * (`src/ui/controls/MarkdownText`). Renders pure React nodes using SeLis
 * typography tokens — no `dangerouslySetInnerHTML`, no external parser bloat.
 */
export function MarkdownText({ content, className = "" }: MarkdownTextProps) {
  const blocks = parseBlocks(content);
  return (
    <div className={`ui-md ${className}`.trim()}>
      {blocks.map((block, index) => {
        const key = `b-${index}`;
        switch (block.kind) {
          case "heading":
            return (
              <h4 key={key} className="ui-md-heading">
                {renderInline(block.text, key)}
              </h4>
            );
          case "ul":
            return (
              <ul key={key} className="ui-md-list">
                {block.items.map((item, itemIndex) => (
                  <li key={`${key}-${itemIndex}`}>
                    {renderInline(item, `${key}-${itemIndex}`)}
                  </li>
                ))}
              </ul>
            );
          case "ol":
            return (
              <ol key={key} className="ui-md-list is-ordered">
                {block.items.map((item, itemIndex) => (
                  <li key={`${key}-${itemIndex}`}>
                    {renderInline(item, `${key}-${itemIndex}`)}
                  </li>
                ))}
              </ol>
            );
          case "quote":
            return (
              <blockquote key={key} className="ui-md-quote">
                {renderLines(block.lines, key)}
              </blockquote>
            );
          case "code":
            return (
              <pre key={key} className="ui-md-codeblock">
                <code>{block.text}</code>
              </pre>
            );
          case "table":
            return (
              <div key={key} className="ui-md-table-wrap">
                <table className="ui-md-table">
                  <thead>
                    <tr>
                      {block.headers.map((cell, colIndex) => (
                        <th
                          key={`${key}-h-${colIndex}`}
                          style={block.alignments[colIndex] ? { textAlign: block.alignments[colIndex]! } : undefined}
                        >
                          {renderInline(cell, `${key}-h-${colIndex}`)}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  {block.rows.length > 0 && (
                    <tbody>
                      {block.rows.map((row, rowIndex) => (
                        <tr key={`${key}-r-${rowIndex}`}>
                          {row.map((cell, colIndex) => (
                            <td
                              key={`${key}-r-${rowIndex}-c-${colIndex}`}
                              style={block.alignments[colIndex] ? { textAlign: block.alignments[colIndex]! } : undefined}
                            >
                              {renderInline(cell, `${key}-r-${rowIndex}-c-${colIndex}`)}
                            </td>
                          ))}
                        </tr>
                      ))}
                    </tbody>
                  )}
                </table>
              </div>
            );
          case "hr":
            return <hr key={key} className="ui-md-hr" />;
          case "p":
            return (
              <p key={key} className="ui-md-p">
                {renderLines(block.lines, key)}
              </p>
            );
        }
      })}
    </div>
  );
}
