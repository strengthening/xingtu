// 带重试、镜像回退、断点续传与“已存在即跳过”的文件下载工具。
import { createWriteStream } from 'node:fs';
import { mkdir, rename, stat, unlink } from 'node:fs/promises';
import { dirname } from 'node:path';
import { formatBytes } from './paths.ts';

export interface DownloadOptions {
  /** 已知字节数（用于校验完整性）。 */
  expectedBytes?: number;
  /** 单个 URL 的尝试次数。 */
  retries?: number;
  /** 连接超时与“无数据停滞”超时（毫秒）。总时长不设上限。 */
  timeoutMs?: number;
  quiet?: boolean;
}

export interface DownloadResult {
  status: 'cached' | 'downloaded';
  bytes: number;
  url?: string;
  ms: number;
}

async function fileExists(file: string, expectedBytes?: number): Promise<boolean> {
  try {
    const s = await stat(file);
    if (!s.isFile() || s.size === 0) return false;
    return expectedBytes === undefined || s.size === expectedBytes;
  } catch {
    return false;
  }
}

/** 把响应体追加/写入文件；超过 stallMs 没有收到任何字节则中止。 */
async function pump(
  body: ReadableStream<Uint8Array>,
  part: string,
  append: boolean,
  stallMs: number,
): Promise<void> {
  const out = createWriteStream(part, { flags: append ? 'a' : 'w' });
  const reader = body.getReader();
  try {
    for (;;) {
      const guard = setTimeout(() => void reader.cancel().catch(() => undefined), stallMs);
      const { done, value } = await reader.read();
      clearTimeout(guard);
      if (done) break;
      if (!out.write(Buffer.from(value))) {
        await new Promise<void>((resolve) => out.once('drain', resolve));
      }
    }
    await new Promise<void>((resolve, reject) =>
      out.end((err?: Error | null) => (err ? reject(err) : resolve())),
    );
  } catch (err) {
    out.destroy();
    throw err;
  }
}

/**
 * 依次尝试 urls，把第一个成功的响应写入 dest（先写 .part 再原子改名）。
 * 若已有 .part 则用 Range 从断点续传。
 * dest 已存在且大小符合预期时直接返回 cached。
 */
export async function downloadFile(
  urls: readonly string[],
  dest: string,
  opts: DownloadOptions = {},
): Promise<DownloadResult> {
  const retries = opts.retries ?? 10;
  const timeoutMs = opts.timeoutMs ?? 90_000;
  const started = Date.now();

  if (await fileExists(dest, opts.expectedBytes)) {
    const s = await stat(dest);
    return { status: 'cached', bytes: s.size, ms: 0 };
  }

  await mkdir(dirname(dest), { recursive: true });
  const part = `${dest}.part`;
  let lastError: unknown;

  for (const url of urls) {
    for (let attempt = 0; attempt <= retries; attempt++) {
      try {
        let resumeFrom = 0;
        try {
          resumeFrom = (await stat(part)).size;
        } catch {
          resumeFrom = 0;
        }
        // 连接阶段单独限时：拿到响应头之后就不再用这个 signal。
        const connectAbort = new AbortController();
        const connectTimer = setTimeout(() => connectAbort.abort(), timeoutMs);
        let res: Response;
        try {
          res = await fetch(url, {
            headers: resumeFrom > 0 ? { Range: `bytes=${resumeFrom}-` } : {},
            signal: connectAbort.signal,
          });
        } finally {
          clearTimeout(connectTimer);
        }
        if (res.status === 416) {
          // 残留的 .part 已经不比目标文件短：丢弃后从头再来。
          await unlink(part).catch(() => undefined);
          lastError = new Error(`HTTP 416 for ${url}（已丢弃残留的断点文件）`);
          await sleep(200);
          continue;
        }
        if (!res.ok || !res.body) {
          lastError = new Error(`HTTP ${res.status} for ${url}`);
          if (res.status >= 500 || res.status === 429) {
            // 瞬态错误（镜像过载）：同一镜像退避重试。
            await sleep(1500 * (attempt + 1));
            continue;
          }
          break; // 该 URL 确实不可用，换下一个镜像
        }
        const partial = res.status === 206;
        if (!partial) resumeFrom = 0;
        const declared = Number(res.headers.get('content-length')) || undefined;
        const totalExpected =
          declared !== undefined ? (partial ? resumeFrom + declared : declared) : undefined;

        await pump(res.body as ReadableStream<Uint8Array>, part, partial, timeoutMs);
        const s = await stat(part);
        if (totalExpected !== undefined && s.size !== totalExpected) {
          throw new Error(`incomplete download of ${url}: ${s.size}/${totalExpected} bytes`);
        }
        if (opts.expectedBytes !== undefined && s.size !== opts.expectedBytes) {
          throw new Error(
            `unexpected size for ${dest}: ${s.size} (expected ${opts.expectedBytes})`,
          );
        }
        await rename(part, dest);
        return { status: 'downloaded', bytes: s.size, url, ms: Date.now() - started };
      } catch (err) {
        lastError = err;
        // 连接层面的错误会留下 0 字节的 .part，直接删掉；传输中断则保留以便续传。
        try {
          if ((await stat(part)).size === 0) await unlink(part);
        } catch {
          // 没有 .part
        }
        if (attempt < retries) await sleep(1000 * (attempt + 1));
      }
    }
    if (!opts.quiet) console.warn(`  ! 换源重试（上一个镜像失败：${String(lastError)}）`);
  }
  throw new Error(`无法下载 ${dest}：${String(lastError)}`);
}

/** 读取文本（优先本地缓存）。 */
export async function fetchText(url: string, timeoutMs = 60_000): Promise<string> {
  const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs) });
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`);
  return res.text();
}

/** 并发上限受控地跑任务。 */
export async function runPool<T>(
  tasks: ReadonlyArray<() => Promise<T>>,
  concurrency: number,
): Promise<T[]> {
  const results: T[] = new Array(tasks.length);
  let next = 0;
  async function worker(): Promise<void> {
    for (;;) {
      const i = next++;
      if (i >= tasks.length) return;
      results[i] = await tasks[i]!();
    }
  }
  await Promise.all(Array.from({ length: Math.min(concurrency, tasks.length) }, worker));
  return results;
}

export function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

export function describeResult(r: DownloadResult): string {
  const how = r.status === 'cached' ? '已缓存' : `下载 ${formatDuration(r.ms)}`;
  return `${formatBytes(r.bytes).padStart(10)}  ${how}`;
}

function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms.toFixed(0)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)} min ${(s % 60).toFixed(0)} s`;
}
