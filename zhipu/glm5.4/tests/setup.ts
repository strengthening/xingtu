// vitest setupFiles：把生成的历表系数表注入同步注册表，天文核心的测试才能取表。
// 系数表是生成的数据文件（data/build/web/tables，不进 git），所以跑测试前要先 pnpm data:tables。
import { setTables } from '../src/astro/tables.ts';
import { readGeneratedTables } from '../scripts/lib/load-tables.ts';

setTables(readGeneratedTables());
