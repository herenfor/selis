import { strFromU8 } from "fflate";
import { EpubFormatError } from "./epubValidation";
import { BudgetedZip, type ZipLimits } from "./zipBudget";

export interface ZipFile {
  /** 包内原始路径（未解码）。 */
  name: string;
  data: Uint8Array;
}

/**
 * 解压 EPUB（ZIP）并返回文件列表。
 *
 * 这里只处理「ZIP 无效或超过解压预算」和「没有 container.xml」这两个无法继续的
 * 情况；mimetype 缺失/内容错误不再拒绝加载，由 `epubValidation` 作为
 * major 警告交给阅读界面提示（很多真实书缺 mimetype 但仍能正常阅读）。
 */
export function unzipEpub(bytes: Uint8Array, limits?: ZipLimits): Map<string, ZipFile> {
  let files: Map<string, Uint8Array>;
  try {
    const zip = new BudgetedZip(bytes, limits);
    files = zip.extract([...zip.directory.keys()]);
  } catch (e) {
    throw new EpubFormatError("epub.not-zip", `无法解压 ZIP：${(e as Error).message}`);
  }

  const map = new Map<string, ZipFile>();
  for (const [name, data] of files) {
    map.set(name, { name, data });
  }

  if (!map.has("META-INF/container.xml")) {
    throw new EpubFormatError("epub.missing-container", "META-INF/container.xml");
  }
  return map;
}

export function bytesToText(data: Uint8Array): string {
  return strFromU8(data);
}
