// 所有离线脚本共用的路径约定。
//
//   data/raw/     原始数据（下载即用，永不提交）
//   data/tmp/     中间产物
//   data/build/   生成的数据；其中 data/build/web 作为站点静态目录
//                 （stars/ 星表分块、sky/ 星空文化、tables/ 历表系数表）
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = fileURLToPath(new URL('../..', import.meta.url));

/** 把路径拼成绝对路径（相对项目根）。 */
export const path = (...parts: string[]): string => {
  const posix = String.fromCharCode(47);
  return [PROJECT_ROOT.replace(/\/$/, ''), ...parts].join(posix);
};

export const RAW_DIR = path('data', 'raw');
export const TMP_DIR = path('data', 'tmp');
export const BUILD_DIR = path('data', 'build');
export const WEB_DATA_DIR = path('data', 'build', 'web');
export const TABLES_DIR = path('data', 'build', 'web', 'tables');

export function formatBytes(n: number): string {
  if (!Number.isFinite(n)) return '—';
  if (n < 1024) return `${n} B`;
  const units = ['KB', 'MB', 'GB', 'TB'];
  let v = n / 1024;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) {
    v /= 1024;
    i++;
  }
  return `${v.toFixed(v < 10 ? 2 : v < 100 ? 1 : 0)} ${units[i]}`;
}

export function formatDuration(ms: number): string {
  if (ms < 1000) return `${ms.toFixed(0)} ms`;
  const s = ms / 1000;
  if (s < 60) return `${s.toFixed(1)} s`;
  return `${Math.floor(s / 60)} min ${(s % 60).toFixed(0)} s`;
}

export function formatInt(n: number): string {
  return n.toLocaleString('en-US');
}
