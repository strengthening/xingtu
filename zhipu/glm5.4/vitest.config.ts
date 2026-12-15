import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// 生成的数据不在仓库里：测试用的路径全部相对项目根解析。
const root = fileURLToPath(new URL('.', import.meta.url));

export default defineConfig({
  resolve: {
    alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) },
  },
  test: {
    include: ['src/**/*.test.ts', 'tests/**/*.test.ts'],
    environment: 'node',
    testTimeout: 30_000,
    // 天文核心在调用时从注册表取历表系数表（见 src/astro/tables.ts）：
    // setupFiles 把生成的 data/build/web/tables 注入，所以测试前要先 pnpm data:tables。
    setupFiles: [`${root}tests/setup.ts`],
  },
});
