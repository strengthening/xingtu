# 星图 xingtu

> 浏览器端星空 / 天象仪（类 Stellarium Web）。TypeScript strict + Vite + WebGL2 + Vitest。

（README 会随各阶段持续补全；完整说明见最终版本。）

## 当前状态

- [x] 工程脚手架：Vite 8、TypeScript 5.9（strict）、ESLint 10、Prettier、Vitest 5、pnpm
- [x] `src/astro/healpix.ts`：HEALPix 官方嵌套编号的纯 TS 实现 + 单元测试
- [ ] 数据管线、天文计算核心、渲染器、UI

## 快速开始

```bash
pnpm install
pnpm dev        # 开发服务器
pnpm test       # 单元测试
pnpm check      # 格式 + lint + 类型 + 测试
```

## 许可证

代码以 MIT 许可发布，见 [LICENSE](./LICENSE)。天文数据各自适用自己的许可条款。
