import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

// 生成的数据（星表分块、星座连线、星历系数）一律不进前端源码目录：
// data/build/web 由 scripts/ 生成，在这里直接作为静态目录挂载到站点根。
// 该目录不存在时（尚未运行数据脚本）Vite 会安静地跳过。
const webDataDir = fileURLToPath(new URL('./data/build/web', import.meta.url));
const srcDir = fileURLToPath(new URL('./src', import.meta.url));

export default defineConfig({
  plugins: [preact()],
  publicDir: webDataDir,
  base: './',
  resolve: {
    alias: { '@': srcDir },
  },
  server: {
    port: 5173,
    strictPort: false,
  },
  build: {
    target: 'es2022',
    sourcemap: true,
    chunkSizeWarningLimit: 900,
  },
});
