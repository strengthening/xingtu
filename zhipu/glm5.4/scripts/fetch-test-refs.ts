// 从 JPL Horizons（太阳系动力学组，DE 星历）拉取若干时刻的地心星历，作为单元测试的独立参考值。
//
//   pnpm data:refs
//
// 输出：tests/fixtures/horizons/<body>-<date>.txt（体积极小，随源码提交，测试离线可跑）。
// 每个文件是 Horizons API 的原始文本（OBSERVER 表），包含：
//   量 1：天测量 RA/DEC（ICRF，含光行时，不含光行差与岁差章动）
//   量 2：视位置 RA/DEC（相对真赤道与春分点，含光行差与岁差章动）
//   量 20：地心距离 delta（AU）与视向速度 deldot（AU/天）。
import { mkdirSync, writeFileSync } from 'node:fs';
import { path } from './lib/paths.ts';
import { sleep } from './lib/download.ts';

const BODIES: Record<string, { id: string; name: string }> = {
  sun: { id: '10', name: 'Sun' },
  moon: { id: '301', name: 'Moon' },
  mercury: { id: '199', name: 'Mercury' },
  venus: { id: '299', name: 'Venus' },
  mars: { id: '499', name: 'Mars' },
  jupiter: { id: '599', name: 'Jupiter' },
  saturn: { id: '699', name: 'Saturn' },
  uranus: { id: '799', name: 'Uranus' },
  neptune: { id: '899', name: 'Neptune' },
};

/** 取样时刻（UTC）。跨三个世纪，覆盖 VSOP87 / ELP82B 常用的有效区间。 */
const DATES = [
  '1900-01-01 00:00',
  '1992-04-12 00:00',
  '2000-01-01 00:00',
  '2026-01-01 00:00',
  '2100-01-01 00:00',
];

const outDir = path('tests', 'fixtures', 'horizons');
mkdirSync(outDir, { recursive: true });

const dateSlug = (d: string): string => d.slice(0, 10);

let failures = 0;
for (const [key, body] of Object.entries(BODIES)) {
  for (const date of DATES) {
    const file = `${outDir}/${key}-${dateSlug(date)}.txt`;
    const params = new URLSearchParams({
      format: 'text',
      COMMAND: `'${body.id}'`,
      EPHEM_TYPE: "'OBSERVER'",
      CENTER: "'500@399'",
      START_TIME: `'${date}'`,
      STOP_TIME: `'${date.slice(0, 11)}00:01'`, // 起止不能相同；取 1 分钟后的第二行只是为了拿到第一行
      STEP_SIZE: "'1 m'",
      QUANTITIES: "'1,2,20'",
      ANG_FORMAT: "'DEG'",
      CAL_FORMAT: "'CAL'",
      TIME_DIGITS: "'SECONDS'",
      CSV_FORMAT: "'NO'",
    });
    const url = `https://ssd.jpl.nasa.gov/api/horizons.api?${params}`;
    let text = '';
    for (let attempt = 1; attempt <= 5; attempt++) {
      const res = await fetch(url, { signal: AbortSignal.timeout(120_000) });
      text = await res.text();
      if (res.ok && text.includes('$$SOE') && text.includes('$$EOE')) break;
      console.warn(`  ! ${body.name} ${date}: 第 ${attempt} 次失败（HTTP ${res.status}）`);
      await sleep(3000 * attempt);
    }
    if (!text.includes('$$SOE')) {
      failures++;
      console.error(`  ✗ ${body.name} ${date}`);
      continue;
    }
    writeFileSync(file, text);
    console.log(`  ✓ ${key.padEnd(8)} ${date}`);
    await sleep(400); // 对公共服务保持礼貌
  }
}
console.log(failures === 0 ? '\n完成' : `\n${failures} 个请求失败，重新运行即可补齐`);
if (failures > 0) process.exit(1);
