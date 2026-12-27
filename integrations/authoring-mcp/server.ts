#!/usr/bin/env node
/**
 * SeLis Authoring & QA MCP Server (v1, stdio JSON-RPC 2.0).
 *
 * Zero external MCP SDK dependencies; supports both newline-delimited JSON-RPC
 * (standard MCP stdio) and Content-Length framed messages cleanly.
 * stdout is strictly reserved for JSON-RPC responses; logs go only to stderr.
 */
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import {
  extractChapterStructure,
  getReaderCapabilities,
  inspectEpub,
  validateEpub,
} from "./epubAnalyzer";
import {
  SeLisLayoutSession,
  type ReaderModePreset,
  type ReaderThemePreset,
  type ViewportPreset,
} from "./layoutAuditor";

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = resolve(HERE, "../..");
const SERVER_INFO = { name: "selis-authoring-mcp", version: "1.0.0" };
const SUPPORTED_PROTOCOL = "2024-11-05";

const TOOLS = [
  {
    name: "health_check",
    description:
      "Verify that SeLis's built frontend (dist/core) and headless Playwright Chromium runtime are ready before running layout audits or visual previews.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "inspect_epub",
    description:
      "Inspect an EPUB file using SeLis's real parsing kernel: metadata, cover status, spine chapters, TOC tree, writing mode, embedded fonts, and resource inventory.",
    inputSchema: {
      type: "object",
      required: ["epubPath"],
      properties: {
        epubPath: { type: "string", description: "Absolute or workspace-relative path to the .epub file." },
      },
    },
  },
  {
    name: "validate_epub",
    description:
      "Validate an EPUB for structural errors and upstream authoring/typesetting traps (broken TOC/image/font/footnote links including cross-chapter endnotes, hard-coded dark-mode colors in CSS/inline styles, fixed-px block & table-cell overflow widths, oversized chapters), returning machine-readable diagnostics with fix hints.",
    inputSchema: {
      type: "object",
      required: ["epubPath"],
      properties: {
        epubPath: { type: "string", description: "Path to the .epub file to validate." },
        strict: {
          type: "boolean",
          default: false,
          description: "When true, warnings (such as dark-mode contrast traps or fixed-px overflows) also mark ok=false.",
        },
      },
    },
  },
  {
    name: "extract_chapter_structure",
    description:
      "Extract structured paragraphs, headings, ruby annotations, footnotes, images, and linked stylesheets from a chapter for structure-preserving translation or targeted EPUB repair.",
    inputSchema: {
      type: "object",
      required: ["epubPath", "chapter"],
      properties: {
        epubPath: { type: "string", description: "Path to the .epub file." },
        chapter: {
          oneOf: [{ type: "integer", minimum: 0 }, { type: "string" }],
          description: "Zero-based spine index or chapter relative path inside the EPUB.",
        },
        maxBlocks: { type: "integer", minimum: 1, maximum: 2000, default: 200 },
      },
    },
  },
  {
    name: "get_reader_capabilities",
    description:
      "Return SeLis's supported EPUB 2/3 features, viewport presets, themes, and authoring best practices so upstream generators produce optimal SeLis-compatible EPUBs.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "audit_layout",
    description:
      "Render an EPUB chapter inside SeLis's real Chromium paginator and run automated layout QA: horizontal overflow, broken images, blank pages, WCAG dark-mode/theme text contrast, and loaded fonts.",
    inputSchema: {
      type: "object",
      required: ["epubPath"],
      properties: {
        epubPath: { type: "string", description: "Path to the .epub file." },
        chapter: { type: "integer", minimum: 0, default: 0, description: "Zero-based TOC/chapter index." },
        page: { type: "integer", minimum: 1, default: 1, description: "1-based page number inside the chapter." },
        viewport: { type: "string", enum: ["phone", "tablet-spread", "desktop-spread"], default: "desktop-spread" },
        theme: { type: "string", enum: ["light", "sepia", "gray", "night"], default: "light" },
        mode: { type: "string", enum: ["single", "spread"] },
      },
    },
  },
  {
    name: "render_page_preview",
    description:
      "Render a specific EPUB chapter and page inside SeLis's real Chromium reader and return a PNG screenshot (as both an MCP image content block and saved file path) for visual inspection.",
    inputSchema: {
      type: "object",
      required: ["epubPath"],
      properties: {
        epubPath: { type: "string", description: "Path to the .epub file." },
        chapter: { type: "integer", minimum: 0, default: 0 },
        page: { type: "integer", minimum: 1, default: 1 },
        viewport: { type: "string", enum: ["phone", "tablet-spread", "desktop-spread"], default: "desktop-spread" },
        theme: { type: "string", enum: ["light", "sepia", "gray", "night"], default: "sepia" },
        mode: { type: "string", enum: ["single", "spread"] },
        outputPath: { type: "string", description: "Optional absolute path to save the rendered PNG." },
      },
    },
  },
] as const;

const layoutSession = new SeLisLayoutSession(REPO_ROOT);

function sendResponse(msg: Record<string, unknown>): void {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}

function sendResult(id: unknown, result: unknown): void {
  sendResponse({ jsonrpc: "2.0", id, result });
}

function sendError(id: unknown, code: number, message: string): void {
  sendResponse({ jsonrpc: "2.0", id, error: { code, message } });
}

async function handleToolCall(name: string, args: Record<string, unknown>) {
  switch (name) {
    case "health_check": {
      const report = layoutSession.healthCheck();
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
        structuredContent: report,
      };
    }
    case "inspect_epub": {
      const report = await inspectEpub(String(args.epubPath ?? ""));
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
        structuredContent: report,
      };
    }
    case "validate_epub": {
      const report = await validateEpub(String(args.epubPath ?? ""), {
        strict: Boolean(args.strict),
      });
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
        structuredContent: report,
      };
    }
    case "extract_chapter_structure": {
      const chapterArg = typeof args.chapter === "number" ? args.chapter : String(args.chapter ?? "0");
      const maxBlocks = typeof args.maxBlocks === "number" ? args.maxBlocks : 200;
      const report = await extractChapterStructure(String(args.epubPath ?? ""), chapterArg, maxBlocks);
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
        structuredContent: report,
      };
    }
    case "get_reader_capabilities": {
      const caps = getReaderCapabilities();
      return {
        content: [{ type: "text", text: JSON.stringify(caps, null, 2) }],
        structuredContent: caps,
      };
    }
    case "audit_layout": {
      const report = await layoutSession.auditLayout({
        epubPath: String(args.epubPath ?? ""),
        chapter: typeof args.chapter === "number" ? args.chapter : 0,
        page: typeof args.page === "number" ? args.page : 1,
        viewport: args.viewport as ViewportPreset | undefined,
        theme: args.theme as ReaderThemePreset | undefined,
        mode: args.mode as ReaderModePreset | undefined,
      });
      return {
        content: [{ type: "text", text: JSON.stringify(report, null, 2) }],
        structuredContent: report,
      };
    }
    case "render_page_preview": {
      const preview = await layoutSession.renderPagePreview({
        epubPath: String(args.epubPath ?? ""),
        chapter: typeof args.chapter === "number" ? args.chapter : 0,
        page: typeof args.page === "number" ? args.page : 1,
        viewport: args.viewport as ViewportPreset | undefined,
        theme: args.theme as ReaderThemePreset | undefined,
        mode: args.mode as ReaderModePreset | undefined,
        outputPath: typeof args.outputPath === "string" ? args.outputPath : undefined,
      });
      const meta = {
        epubPath: preview.epubPath,
        savedPath: preview.savedPath,
        width: preview.width,
        height: preview.height,
        viewport: preview.viewport,
        theme: preview.theme,
        mode: preview.mode,
        chapterIndex: preview.chapterIndex,
        pageNumber: preview.pageNumber,
        pageCount: preview.pageCount,
        footerLabel: preview.footerLabel,
      };
      return {
        content: [
          { type: "text", text: JSON.stringify(meta, null, 2) },
          { type: "image", data: preview.pngBase64, mimeType: "image/png" },
        ],
        structuredContent: meta,
      };
    }
    default:
      throw new Error(`Unknown tool: ${name}`);
  }
}

async function handleRequest(msg: Record<string, unknown>): Promise<void> {
  const id = msg.id;
  const method = typeof msg.method === "string" ? msg.method : "";
  const params = (msg.params && typeof msg.params === "object" ? msg.params : {}) as Record<string, unknown>;

  // Notifications carry no id and expect no reply.
  if (id === undefined || id === null) return;

  try {
    switch (method) {
      case "initialize": {
        const clientProto = typeof params.protocolVersion === "string" ? params.protocolVersion : SUPPORTED_PROTOCOL;
        sendResult(id, {
          protocolVersion: clientProto,
          capabilities: { tools: {} },
          serverInfo: SERVER_INFO,
        });
        break;
      }
      case "ping": {
        sendResult(id, {});
        break;
      }
      case "tools/list": {
        sendResult(id, { tools: TOOLS });
        break;
      }
      case "tools/call": {
        const toolName = typeof params.name === "string" ? params.name : "";
        const toolArgs = (params.arguments && typeof params.arguments === "object" ? params.arguments : {}) as Record<string, unknown>;
        try {
          const result = await handleToolCall(toolName, toolArgs);
          sendResult(id, result);
        } catch (toolErr) {
          sendResult(id, {
            isError: true,
            content: [{ type: "text", text: toolErr instanceof Error ? toolErr.message : String(toolErr) }],
          });
        }
        break;
      }
      default:
        sendError(id, -32601, `Method not found: ${method}`);
    }
  } catch (err) {
    sendError(id, -32603, err instanceof Error ? err.message : String(err));
  }
}

// Serialized stdin JSON-RPC framing (supports both NDJSON and Content-Length headers)
let buffer = "";
let queue: Promise<void> = Promise.resolve();

function enqueueJson(raw: string): void {
  const trimmed = raw.trim();
  if (!trimmed) return;
  queue = queue.then(async () => {
    try {
      const parsed = JSON.parse(trimmed) as Record<string, unknown>;
      await handleRequest(parsed);
    } catch (err) {
      process.stderr.write(`[selis-authoring-mcp] parse error: ${String(err)}\n`);
    }
  });
}

function drainBuffer(): void {
  while (buffer.length > 0) {
    if (buffer.startsWith("Content-Length:")) {
      const sepIdx = buffer.indexOf("\r\n\r\n");
      if (sepIdx < 0) return;
      const header = buffer.slice(0, sepIdx);
      const lenMatch = /Content-Length:\s*(\d+)/i.exec(header);
      if (!lenMatch) {
        buffer = buffer.slice(sepIdx + 4);
        continue;
      }
      const byteLen = Number(lenMatch[1]);
      const rest = buffer.slice(sepIdx + 4);
      const restBuf = Buffer.from(rest, "utf8");
      if (restBuf.byteLength < byteLen) return;
      const payload = restBuf.subarray(0, byteLen).toString("utf8");
      buffer = restBuf.subarray(byteLen).toString("utf8");
      enqueueJson(payload);
    } else {
      const nl = buffer.indexOf("\n");
      if (nl < 0) return;
      const line = buffer.slice(0, nl);
      buffer = buffer.slice(nl + 1);
      enqueueJson(line);
    }
  }
}

process.stdin.setEncoding("utf8");
process.stdin.on("data", (chunk: string) => {
  buffer += chunk;
  drainBuffer();
});

const shutdown = async () => {
  await queue;
  await layoutSession.dispose();
  process.exit(0);
};

process.stdin.on("end", () => void shutdown());
process.on("SIGINT", () => void shutdown());
process.on("SIGTERM", () => void shutdown());
