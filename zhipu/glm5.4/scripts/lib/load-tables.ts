// 读取生成好的历表系数表（data/build/web/tables），供数据脚本自检与 vitest setupFiles 共用。
import { readFileSync } from 'node:fs';
import { decodeTables, type Tables } from '../../src/astro/tables.ts';
import { TABLES_DIR } from './paths.ts';

/** 读出 tables.json 与 tables.bin 并解码；文件不存在时提示先生成。 */
export function readGeneratedTables(dir: string = TABLES_DIR): Tables {
  let json: string;
  let bin: Buffer;
  try {
    json = readFileSync(`${dir}/tables.json`, 'utf8');
    bin = readFileSync(`${dir}/tables.bin`);
  } catch {
    throw new Error(`找不到生成的历表系数表 ${dir}：请先运行 pnpm data:fetch && pnpm data:tables`);
  }
  // Buffer 可能只是共享池里的一段视图；decodeTables 要按 8 字节对齐切 Float64Array，先拷成独立的 ArrayBuffer
  const bytes = new Uint8Array(bin.byteLength);
  bytes.set(bin);
  return decodeTables(JSON.parse(json), bytes.buffer);
}
