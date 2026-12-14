# 星图 xingtu

浏览器端星空 / 天象仪：立体投影、243 万颗恒星、亚角秒级天体测量。
纯 TypeScript + 原生 WebGL2，无 UI 框架依赖；天文计算与渲染、UI、数据加载完全解耦。

- 打开即见**当前时刻、上海（31.23°N, 121.47°E）**的星空
- 恒星视位置与 IAU 2006/2000A 参考实现（astropy / ERFA）比对，偏差 **0.005″–0.009″**
- 0.02° 极限视场下，GPU float32 投影误差 **0.0007 像素**（朴素单位向量做法为 3.8×10⁶ 像素）

## 功能

| #   | 功能       | 实现                                                                                                                        |
| --- | ---------- | --------------------------------------------------------------------------------------------------------------------------- |
| 1   | 天球视角   | 相机在球心；拖拽时“抓住天空”（光标下的点保持在光标下），滚轮绕光标缩放，视场 0.02°–180°                                     |
| 2   | 投影       | 立体投影（Stereographic）。星点、连线、网格、巡天图像、标签、拾取共用同一套双精度投影函数                                   |
| 3   | 星点渲染   | 亮度/尺寸按视星等映射并带光学光晕；B−V → 色温 → 黑体色；按视场与极限星等分 4 个星等层、4044 个 HEALPix 瓦片按需加载         |
| 4   | 位置精度   | 自行（含视向速度）→ 周年视差 → 周年 + 周日光行差 → 参考架偏置/岁差/章动 → 地平坐标                                          |
| 5   | 观测者     | 经纬度、高程、当地时间；时间流速 暂停 / 1× / 10× / 1分每秒 … 1天每秒；14 个全球预设点（南北半球、赤道到极区）               |
| 6   | 地平坐标系 | 地平线、地面遮挡、东南西北与四隅方位标记                                                                                    |
| 7   | 太阳系     | 太阳、月亮与八大行星（astronomy-engine），带月相                                                                            |
| 8   | 名称标签   | 宽视场只标 mag < 2，随视场收窄逐步放开到 mag 8；贪心矩形避让，永不重叠                                                      |
| 9   | 网格       | 赤道网格、地平网格，可分别开关                                                                                              |
| 10  | 星座连线   | 西方 88 星座；中国传统星官 312 组（含三垣、二十八宿）                                                                       |
| 11  | 银河背景   | DSS2 colour HiPS（order 0–4，4092 张瓦片），按当前投影与天球坐标对齐                                                        |
| 12  | 大气与天光 | 大气消光（Kasten–Young 大气质量）、月光天光、晨昏蒙影、光污染；两个滑块直接调节（蒙气差已在计算层实现并测试，渲染层未启用） |
| 13  | 交互查询   | 点选恒星 / 日月行星显示详情卡（星等、B−V、光谱型、RA/Dec、地平坐标、距离、自行、HIP/HD 编号）                               |
| 14  | 状态分享   | 整个视图状态写入 URL，“分享当前视图”一键复制                                                                                |
| 15  | 界面       | 左侧可折叠控制面板（观测者 / 视图 / 显示 / 大气）、详情卡、底部状态行、许可证对话框                                         |

## 快速开始

```bash
pnpm install
pnpm dev          # http://localhost:5173
```

`public/sky/` 与 `public/hips/` 是**生成产物，不在 git 中**（见 `.gitignore`）。全新克隆必须先跑一遍数据流水线，否则页面会提示缺少数据。

### 1. 获取原始数据

```bash
python3 -m pip install -r requirements.txt   # numpy, astropy, astropy-healpix
python3 scripts/fetch.py                    # 星表、星名、星官、EOP、ERFA 源文件 → data/raw/（约 215 MB）
python3 scripts/fetch.py --hips 4           # 另镜像 HiPS order 0..4 → public/hips/（约 208 MB）
```

已存在的文件会被跳过，重复运行成本很低。原始数据只落在 `data/raw/`，同样不进 git。

### 2. 离线预处理

```bash
python3 scripts/prepare.py                  # 全部阶段
python3 scripts/prepare.py --only stars     # 只跑一个阶段
```

阶段：`stars`（Hipparcos + Tycho-2 → 星等分层的 HEALPix 瓦片）、`geometry`（瓦片中心与外接圆半径）、
`names`（IAU-CSN + Yale BSC5 → 标签集）、`skycultures`（Stellarium 星官 → ICRS 连线顶点）、
`eop`（IERS finals2000A → 紧凑地球定向表）、`hips`（HiPS 瓦片四角）。

脚本会打印过滤统计、每个阶段的星数与文件体积，例如：

```
  hipparcos: 118,217 kept, rejected {'no_position': 0, 'no_photometry': 1, 'bad_motion': 0}
  tycho2: 2,311,831 kept, rejected {'no_mean_position': 109445, 'no_photometry': 94, 'duplicate_hip': 118543, 'malformed': 0}
stars: 2,430,048 total (118,217 Hipparcos + 2,311,831 Tycho-2)
  tier 0 (V<6.5, order 0): 8,813 stars in 12 tiles, 378.7 KiB
  tier 1 (V<9.0, order 2): 121,222 stars in 192 tiles, 5.09 MiB
  tier 2 (V<11.0, order 3): 799,222 stars in 768 tiles, 33.5 MiB
  tier 3 (V<99.0, order 4): 1,500,791 stars in 3,072 tiles, 63.0 MiB
```

（拒绝原因：无位置、无测光、自行异常、与 Hipparcos 重复的 Tycho-2 条目、格式异常；`no_mean_position` 是 Tycho-2 中没有平均 J2000 位置的条目，无法可靠放置。Hipparcos 位置由星表历元 J1991.25 严格空间运动外推到 J2000。）

### 3. 其他命令

```bash
pnpm test          # Vitest 单元测试（3 个文件 / 32 个用例）
pnpm lint          # ESLint 9 flat config
pnpm format:check  # Prettier
pnpm build         # tsc --noEmit + Vite 生产构建
pnpm typecheck
```

可选：`python3 scripts/gen_nutation.py`（由 ERFA 的 `nut80.c` 重新生成 `src/astro/nutation80.ts`）、
`python3 scripts/reference_positions.py --out tests/fixtures/reference.json`（重新生成测试参考值）。

## 架构

```
src/astro/    纯计算，零依赖 DOM / WebGL / fetch，可独立单元测试
              constants · time · mat3 · projection · frames · astrometry
              atmosphere · solarsystem · nutation80（生成表）
src/data/     数据加载：manifest · starCatalog（瓦片调度）· binary · names · skycultures · eop · hips
src/render/   WebGL2：skyRenderer（编排）· starLayer · lineLayer · hipsLayer · solarSystemLayer · skyColor · gl
src/ui/       controls（面板/详情卡/许可证对话框）· labels（2D canvas 标签层）
src/state.ts  应用状态与其 URL 形式
scripts/      离线数据流水线（Python）
tests/        Vitest：astrometry · geometry · state
```

### 性能与数值精度

- **CPU 每帧只旋转瓦片中心**。恒星数据以“相对瓦片中心的偏移”存储；瓦片到达时（以及历元漂移超过 0.004 年时）用双精度跑一遍完整天体测量链，得到每颗星相对**视位置**瓦片中心的偏移。之后每帧 CPU 只做一次瓦片中心旋转，百万星点的坐标不在 CPU 上重算。
- **float32 安全投影**。着色器计算 `d = uTileOffset + uIcrsToView * aOffset`，其中瓦片中心偏移与逐星偏移都是小量，全程不构造 `1 + z` 这样的“两个接近 1 的数相加”。测试验证：0.02° 视场下误差 0.0007 px，而直接上传单位向量的朴素做法误差为 3,782,446 px。
- **按需加载**。视场决定极限星等（目标是屏幕上星点密度恒定），极限星等决定需要哪几层；每层按 HEALPix 瓦片与视锥求交，只请求可见瓦片，最多 6 个并发，常驻上限 1400 片并按最近使用淘汰。天光亮度不改变加载范围，而是通过对比度系数压低星点与巡天背景的增益。
- **巡天背景**。HiPS 瓦片同样按视锥裁剪，只绘制“已完整到达的最细一层”，粗层先画保证永不黑屏，纹理 LRU 淘汰。巡天亮度先减去底片本底再乘增益，亮部用软肩压缩（0.5 以上渐近到 0.85）而不是硬裁切，深度放大到亮星云时不会把背景刷成一片死白而盖住星点。

### 天体测量链

自行（含视向速度）→ 周年视差 → 周年光行差 + 周日光行差 → 参考架偏置 / IAU 2006 岁差 / IAU 2000A 章动 →
真赤道与真春分点 → 地方时角与地平坐标（地球定向用 IERS EOP 的 UT1−UTC 与极移）→ 相机。

大气消光按每颗星的大气质量在着色器里计算，只影响亮度，不改变位置。蒙气差（Saemundsson 拟合）在
`src/astro/atmosphere.ts` 中实现并有单元测试与参考值比对，但**渲染层目前绘制的是无折射的视位置**：
要在星点、连线、网格、巡天背景、标签与拾取六处一致地加入蒙气差，属于下一阶段的工作（见“已知限制”）。

## 测试与精度验证

`pnpm test` 覆盖：

- **天狼星地平坐标**（`tests/astrometry.test.ts`）：2026-01-15T18:00:00Z、上海，天狼星 az 228.64260°、alt 25.38012°，与参考值相差 **0.007″**（要求 < 0.1°）。同一时刻的船底座 α（0.008″）、大角星（0.005″）一并验证；参考值包含三颗星的视向速度。
- **空间运动**：视向速度按 `v_r · π / 4.74047`（π 取弧度）缩放距离，天狼星 26 年只改变距离 5.6×10⁻⁵；并验证视向速度不改变方向。
- **太阳系**：太阳 1.13″、月亮 2.06″、水星 1.35″、金星 1.87″、火星 1.62″、木星 14.69″、土星 7.47″、天王星 7.21″、海王星 12.40″。
- **投影**：像素 ↔ 方向往返、立体投影的 `tan(a/2)` 性质、偏移形式与闭式解一致、float32 稳定性。
- **坐标系**：相机无滚转、参考架矩阵的正交性与行列式、旋转矩阵。
- **大气**：大气质量、蒙气差（含天顶附近的数值稳定）、天光亮度（暗夜 21.6、满月、城市、白天）。
- **状态**：默认上海、预设点覆盖南北半球、URL 往返、恶意链接钳制。

**关于参考值的来源（如实说明）**：本机没有 Stellarium 可执行文件，参考位置由 `scripts/reference_positions.py` 用 astropy（内部即 ERFA 的 IAU 2006 岁差 / IAU 2000A 章动）独立计算，与 TypeScript 实现完全分离。Stellarium 用同一套 IAU 模型归算恒星位置，因此与 ERFA 一致即意味着与 Stellarium 的差异远小于 0.1° 的要求；实测恒星偏差 < 0.01″。参考文件 `tests/fixtures/reference.json` 已提交，测试不联网、不读取生成的天空数据。

## 操作

| 操作    | 效果                 |
| ------- | -------------------- |
| 拖拽    | 转动视角（抓住天空） |
| 滚轮    | 绕光标缩放视场       |
| 单击    | 查询天体详情         |
| 空格    | 暂停 / 恢复时间      |
| ← → ↑ ↓ | 转动视角 5°          |
| + / −   | 缩放视场             |

## URL 参数

状态完整序列化在 URL 中，默认值不写入链接。

| 参数                                               | 含义                                  | 参数         | 含义                        |
| -------------------------------------------------- | ------------------------------------- | ------------ | --------------------------- |
| `site`                                             | 预设地点 id（`shanghai`、`paranal`…） | `az` / `alt` | 视角方位 / 高度（度）       |
| `lat` / `lon` / `h`                                | 纬度 / 经度 / 高程（米）              | `fov`        | 垂直视场（度）              |
| `date`                                             | ISO 时刻                              | `rate`       | 时间流速（秒/秒，0 为暂停） |
| `culture`                                          | `western` / `chinese` / 空            | `atm` / `lp` | 大气 / 光污染（0–1）        |
| `stars` `mw` `planets` `labels` `ground` `eq` `hz` | 各图层开关（1/0）                     |              |                             |

## 数据来源与许可证

**代码许可证：MIT**（见 `LICENSE`）。数据各自保留其许可证，下表与网页内“数据来源与许可证”对话框内容一致（对话框由 `public/sky/manifest.json` 的 `sources` 字段驱动）。

| 数据                                            | 用途                                                | 许可证                                                    |
| ----------------------------------------------- | --------------------------------------------------- | --------------------------------------------------------- |
| Hipparcos (ESA SP-1200)，NASA HEASARC 分发      | 亮星至 V≈7.3，含视差与自行                          | 公有领域（ESA）                                           |
| Tycho-2 (Høg et al. 2000)，NASA HEASARC 分发    | 暗星至 V≈14，约 254 万条                            | 公有领域（CDS）                                           |
| IAU Catalog of Star Names (IAU-CSN)             | 恒星专名与拜耳命名                                  | CC BY 4.0                                                 |
| Yale Bright Star Catalogue, 5th ed.             | 拜耳 / 佛兰斯蒂德编号                               | 公有领域                                                  |
| IERS Earth Orientation Parameters (finals2000A) | UT1−UTC 与极移                                      | 公有领域（IERS）                                          |
| Stellarium sky cultures                         | 西方星座与中国传统星官连线                          | **AGPL-3.0**                                              |
| DSS2 colour HiPS（CDS）                         | 银河背景                                            | **ODbL 1.0**；图像 © STScI/NASA，由 CDS 着色与 HEALPix 化 |
| ERFA / SOFA nutation series                     | IAU 1980 章动系数（生成 `src/astro/nutation80.ts`） | BSD-3-Clause                                              |
| astronomy-engine                                | 太阳、月亮与行星位置                                | MIT                                                       |

注意事项：

- **星官连线数据为 AGPL-3.0**。本项目代码为 MIT，但若分发包含 `public/sky/skycultures.json` 的构建产物，该数据文件仍受 AGPL-3.0 约束。
- **HiPS 背景为 ODbL 1.0**，需保留署名：Digitized Sky Survey – STScI/NASA, Colored & Healpixed by CDS。
- 星名数据需署名 IAU（CC BY 4.0）。

## 已知限制

- **渲染未加入蒙气差**。`src/astro/atmosphere.ts` 的 `refraction()` 已实现并通过参考值测试，但星点、连线、网格、巡天背景、标签与拾取目前都使用无折射的视位置，因此地平线附近的天体比真实所见低最多约 34′。要在六处一致地加入折射，需要在着色器与 CPU 拾取路径中实现同一个位移函数，是下一阶段的工作。
- HiPS 只镜像到 order 4（瓦片 512 px，约 26″/像素）。更深层可用 `fetch.py --hips N` + `prepare.py` 的 `hips` 阶段补齐，客户端会自动使用 `hips_geometry.json` 中列出的全部层级。在远窄于 26″/像素的视场（例如 0.05°）下，巡天图像被放大到超出其原生分辨率，背景只呈现为平滑的亮度渐变，星点本身不受影响。
- DSS2 底片拼接处在银河背景中可见接缝，这是原始巡天数据本身的特性。
- 行星位置来自 astronomy-engine，精度 1″–15″；恒星为亚角秒级。极窄视场（< 0.05°）下行星位置误差可能达到数十像素。
- 标签只覆盖 IAU-CSN 与 BSC5 中的 3088 颗恒星；更暗的恒星只有星表编号（可在详情卡中查看）。

## 目录结构

```
data/raw/        原始下载数据（gitignore）
public/sky/      预处理产物：manifest.json、stars/、geometry/、names.json、skycultures.json、eop.bin（gitignore）
public/hips/     镜像的 HiPS 瓦片（gitignore）
scripts/         fetch.py · prepare.py · gen_nutation.py · reference_positions.py
src/             astro / data / render / ui / state.ts / main.ts
tests/           astrometry.test.ts · geometry.test.ts · state.test.ts · fixtures/reference.json
```
