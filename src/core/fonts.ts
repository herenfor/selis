export const IDPF_OBFUSCATION = "http://www.idpf.org/2008/embedding";
export const ADOBE_OBFUSCATION = "http://ns.adobe.com/pdf/enc#RC";
export type FontObfuscation = typeof IDPF_OBFUSCATION | typeof ADOBE_OBFUSCATION;

export async function sha1Bytes(input: Uint8Array): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-1", input as unknown as ArrayBuffer);
  return new Uint8Array(digest);
}

export async function deobfuscateFont(
  data: Uint8Array,
  uniqueIdentifier: string,
  algorithm: FontObfuscation = IDPF_OBFUSCATION,
): Promise<Uint8Array> {
  const id = uniqueIdentifier.replace(/[ \t\r\n]/g, "");
  const adobe = algorithm === ADOBE_OBFUSCATION;
  const key = adobe ? adobeKey(id) : await sha1Bytes(new TextEncoder().encode(id));
  const out = new Uint8Array(data);
  for (let i = 0, n = Math.min(adobe ? 1024 : 1040, out.length); i < n; i++) {
    out[i] ^= key[i % key.length];
  }
  return out;
}

function adobeKey(id: string): Uint8Array {
  const hex = id.replace(/^urn:uuid:/i, "").replace(/-/g, "");
  if (!/^[0-9a-f]{32}$/i.test(hex)) throw new Error("Adobe 字体混淆需要 UUID 标识符");
  return Uint8Array.from({ length: 16 }, (_, i) => parseInt(hex.slice(i * 2, i * 2 + 2), 16));
}

/** 仅对前 1040 字节混淆（用于测试构造混淆字体）。 */
export async function obfuscateFont(
  data: Uint8Array,
  uniqueIdentifier: string
): Promise<Uint8Array> {
  return deobfuscateFont(data, uniqueIdentifier);
}
