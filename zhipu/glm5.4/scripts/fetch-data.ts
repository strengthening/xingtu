// 下载全部原始数据到 data/raw/（不入 git）。可重复运行：已存在的文件直接跳过。
//
//   pnpm data:fetch            # 全部
//   pnpm data:fetch tycho2     # 只下载某一组（路径前缀）
import { stat } from 'node:fs/promises';
import { buildFetchList, DATA_SOURCES } from './lib/sources.ts';
import { describeResult, downloadFile, runPool } from './lib/download.ts';
import { formatBytes, formatDuration, RAW_DIR } from './lib/paths.ts';

const filter = process.argv[2];
const items = buildFetchList().filter((it) => !filter || it.rel.startsWith(filter));

if (items.length === 0) {
  console.error(`没有匹配 “${filter ?? ''}” 的下载项。`);
  process.exit(1);
}

console.log(`数据来源与许可证（共 ${DATA_SOURCES.length} 项，完整清单见 README）：`);
for (const s of DATA_SOURCES) console.log(`  • ${s.title} —— ${s.license}`);
console.log(`\n开始下载 ${items.length} 个文件到 ${RAW_DIR} …\n`);

const started = Date.now();
let downloaded = 0;
let cached = 0;

const failures: Array<{ rel: string; error: string }> = [];
const results = await runPool(
  items.map((it) => async () => {
    try {
      const r = await downloadFile(it.urls, `${RAW_DIR}/${it.rel}`, {
        expectedBytes: it.expectedBytes,
      });
      if (r.status === 'downloaded') downloaded++;
      else cached++;
      console.log(`[${describeResult(r)}]  ${it.rel}`);
      return it;
    } catch (err) {
      failures.push({ rel: it.rel, error: String(err) });
      console.error(`[失败]  ${it.rel}：${String(err)}`);
      return it;
    }
  }),
  3,
);

const total = Date.now() - started;
let onDisk = 0;
for (const it of results)
  onDisk += (await stat(`${RAW_DIR}/${it.rel}`).catch(() => ({ size: 0 }))).size;
console.log(
  `\n完成：${results.length} 个文件，新下载 ${downloaded}、已缓存 ${cached}` +
    (failures.length ? `、失败 ${failures.length}` : '') +
    `；磁盘占用 ${formatBytes(onDisk)}，耗时 ${formatDuration(total)}。`,
);
if (failures.length) {
  console.error('\n以下文件下载失败，重新运行本脚本即可续传：');
  for (const f of failures) console.error(`  - ${f.rel}`);
  process.exit(1);
}
