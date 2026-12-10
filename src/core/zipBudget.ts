import { Inflate, strFromU8 } from "fflate";

export interface ZipLimits {
  entries: number;
  entryBytes: number;
  totalBytes: number;
}

const DEFAULT_LIMITS: ZipLimits = {
  entries: 10_000,
  entryBytes: 128 * 1024 * 1024,
  totalBytes: 512 * 1024 * 1024,
};

export interface ArchiveEntry {
  name: string; // Original ZIP path, not a decoded reference.
  compressedBytes: number;
  expandedBytes: number; // Untrusted scheduling hint, not an extraction limit.
}

interface ZipEntry {
  info: ArchiveEntry;
  offset: number;
  end: number;
  method: number;
}

function zipDirectory(bytes: Uint8Array, maxEntries: number): Map<string, ZipEntry> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u16 = (i: number) => view.getUint16(i, true);
  const u32 = (i: number) => view.getUint32(i, true);
  const u64 = (i: number) => Number(view.getBigUint64(i, true));
  const invalid = () => new Error("ZIP 目录无效");
  let end = bytes.length - 22;
  const first = Math.max(0, end - 0xffff);
  while (end >= first && (u32(end) !== 0x06054b50 || end + 22 + u16(end + 20) !== bytes.length)) end--;
  if (end < first || u16(end + 4) || u16(end + 6)) throw invalid();

  let count = u16(end + 10);
  let size = u32(end + 12);
  let pos = u32(end + 16);
  const locator = end - 20;
  // If the classic directory reaches its footer, any locator signature is directory data.
  if (pos + size !== end && locator >= 0 && u32(locator) === 0x07064b50) {
    const record = u64(locator + 8);
    if (record + 56 <= locator && u32(record) === 0x06064b50 && record + 12 + u64(record + 4) === locator) {
      count = u64(record + 32);
      size = u64(record + 40);
      pos = u64(record + 48);
      end = record;
    }
  }
  if (count > maxEntries) throw new Error("ZIP 条目数量超过限制");

  // Use the central directory for offsets and compressed sizes, including entries
  // with data descriptors. Never allocate from its declared uncompressed sizes.
  const start = pos;
  const directoryEnd = start + size;
  if (directoryEnd > end) throw invalid();
  const entries = new Map<string, ZipEntry>();
  for (let i = 0; i < count; i++) {
    if (pos + 46 > directoryEnd || u32(pos) !== 0x02014b50) throw invalid();
    const nameStart = pos + 46;
    const extraStart = nameStart + u16(pos + 28);
    const extraEnd = extraStart + u16(pos + 30);
    const next = extraEnd + u16(pos + 32);
    if (next > directoryEnd) throw invalid();
    const name = strFromU8(bytes.subarray(nameStart, extraStart), !(u16(pos + 8) & 0x800));
    const method = u16(pos + 10);
    let compressedBytes = u32(pos + 20);
    let expandedBytes = u32(pos + 24);
    let local = u32(pos + 42);
    pos = next;
    if (name.endsWith("/")) continue;

    const sentinel = 0xffffffff;
    if ([expandedBytes, compressedBytes, local].includes(sentinel)) {
      let field = extraStart;
      while (field + 4 <= extraEnd && u16(field) !== 1) field += 4 + u16(field + 2);
      if (field + 4 > extraEnd) throw invalid();
      const fieldEnd = field + 4 + u16(field + 2);
      field += 4;
      const size = (value: number) => {
        if (value !== sentinel) return value;
        if (field + 8 > fieldEnd || fieldEnd > extraEnd) throw invalid();
        field += 8;
        return u64(field - 8);
      };
      expandedBytes = size(expandedBytes);
      compressedBytes = size(compressedBytes);
      local = size(local);
    }
    if (local + 30 > start || u32(local) !== 0x04034b50) throw invalid();
    const offset = local + 30 + u16(local + 26) + u16(local + 28);
    const dataEnd = offset + compressedBytes;
    if (dataEnd > start) throw invalid();
    entries.set(name, { info: { name, compressedBytes, expandedBytes }, offset, end: dataEnd, method });
  }
  // No uncounted entries may remain before the footer, only an optional digital signature.
  if (pos !== directoryEnd && directoryEnd !== end) throw invalid();
  if (pos !== end && (pos + 6 > end || u32(pos) !== 0x05054b50 || pos + 6 + u16(pos + 4) !== end)) {
    throw invalid();
  }
  return entries;
}

function expand(input: Uint8Array, method: number, maxEntry: number, remaining: number): Uint8Array {
  const check = (length: number) => {
    if (length > maxEntry) throw new Error("ZIP 单个条目解压后超过大小限制");
    if (length > remaining) throw new Error("ZIP 解压后总大小超过限制");
  };
  if (method === 0) {
    check(input.length);
    return new Uint8Array(input);
  }
  if (method !== 8) throw new Error(`ZIP 不支持压缩方式 ${method}`);

  let length = 0;
  const chunks: Uint8Array[] = [];
  const inflate = new Inflate((chunk) => {
    check(length += chunk.length);
    if (chunk.length) chunks.push(chunk);
  });
  // Small compressed input chunks bound the output produced before each check.
  const step = 4096;
  for (let offset = 0; offset < input.length; offset += step) {
    inflate.push(input.subarray(offset, offset + step), offset + step >= input.length);
  }
  if (chunks.length === 1) return chunks[0];
  const data = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    data.set(chunk, offset);
    offset += chunk.length;
  }
  return data;
}

export class BudgetedZip {
  readonly directory = new Map<string, ArchiveEntry>();
  private readonly entries: Map<string, ZipEntry>;
  private readonly extracted = new Set<string>();
  private total = 0;

  constructor(private bytes: Uint8Array, private readonly limits = DEFAULT_LIMITS) {
    this.entries = zipDirectory(bytes, limits.entries);
    for (const [name, { info }] of this.entries) this.directory.set(name, info);
  }

  extract(paths: readonly string[]): Map<string, Uint8Array> {
    const files = new Map<string, Uint8Array>();
    let total = this.total;
    for (const path of new Set(paths)) {
      const entry = this.entries.get(path);
      if (!entry) throw new Error(`EPUB 资源不存在：${path}`);
      const { offset, end, method } = entry;
      // Count new entries across batches, without charging again for rereads.
      const seen = this.extracted.has(path);
      const remaining = this.limits.totalBytes - (seen ? 0 : total);
      const data = expand(this.bytes.subarray(offset, end), method, this.limits.entryBytes, remaining);
      files.set(path, data);
      if (!seen) total += data.length;
    }
    this.total = total;
    for (const path of files.keys()) this.extracted.add(path);
    return files;
  }

  close(): void {
    this.bytes = new Uint8Array(0);
    this.entries.clear();
    this.directory.clear();
    this.extracted.clear();
  }
}
