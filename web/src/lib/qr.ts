// QR 解碼：zxing-wasm，wasm 檔自己提供（不從 CDN 載入，CSP 只允許同源）
import { prepareZXingModule, readBarcodes } from "zxing-wasm/reader";
import wasmUrl from "zxing-wasm/reader/zxing_reader.wasm?url";

let prepared = false;
function prepare() {
  if (prepared) return;
  prepareZXingModule({
    overrides: { locateFile: (path: string, prefix: string) => (path.endsWith(".wasm") ? wasmUrl : prefix + path) },
  });
  prepared = true;
}

const OPTS = { formats: ["QRCode" as const], tryHarder: true, maxNumberOfSymbols: 4 };

export async function decodeImage(source: Blob | ImageData): Promise<string[]> {
  prepare();
  const results = await readBarcodes(source, OPTS);
  return results.filter((r) => r.isValid && r.text).map((r) => r.text);
}

/** 只留下看起來像 2FA 的 QR 內容 */
export function otpTexts(texts: string[]): string[] {
  return texts.filter((t) => /^otpauth(-migration)?:\/\//i.test(t.trim()));
}
