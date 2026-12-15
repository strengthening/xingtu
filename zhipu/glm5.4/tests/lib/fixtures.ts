// 把 tests/fixtures 下由脚本生成的参考数据读成对象。
import { readdirSync, readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

export const FIXTURES_DIR = fileURLToPath(new URL('../fixtures/', import.meta.url));

export function readFixture(rel: string): string {
  return readFileSync(`${FIXTURES_DIR}${rel}`, 'utf8');
}

export function listFixtures(rel: string): string[] {
  return readdirSync(`${FIXTURES_DIR}${rel}`).sort();
}

export function readJson<T>(rel: string): T {
  return JSON.parse(readFixture(rel)) as T;
}
