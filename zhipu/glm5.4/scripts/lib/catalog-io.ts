// 读取 gzip 压缩的定宽文本星表（CDS 分布格式）：逐行流式读取，避免把上百 MB 文本放进内存。
import { createGunzip } from 'node:zlib';
import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';

async function* linesOf(stream: NodeJS.ReadableStream): AsyncGenerator<string> {
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

/** 逐行读取 gzip 压缩的文本文件。 */
export function readLines(file: string): AsyncGenerator<string> {
  return linesOf(createReadStream(file).pipe(createGunzip()));
}

/** 逐行读取普通文本文件。 */
export function readTextLines(file: string): AsyncGenerator<string> {
  return linesOf(createReadStream(file));
}

/** 定宽字段的数值：空白视为缺失。 */
export const field = (s: string | undefined): number | null => {
  const t = (s ?? '').trim();
  if (t.length === 0) return null;
  const v = Number(t);
  return Number.isFinite(v) ? v : null;
};

/** 逐行解析成键值表；parseLine 返回 null 表示跳过该行。 */
export async function readCatalog<K, V>(
  file: string,
  parseLine: (line: string) => { key: K; value: V } | null,
): Promise<Map<K, V>> {
  const map = new Map<K, V>();
  for await (const line of readLines(file)) {
    const r = parseLine(line);
    if (r) map.set(r.key, r.value);
  }
  return map;
}
