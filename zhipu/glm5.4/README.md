# 星图 xingtu

> 浏览器端星空 / 天象仪（类 Stellarium Web）：254 万颗恒星、日月行星、星座与星官、巡天图像，全部在浏览器里实时计算与渲染。
> TypeScript strict · Vite · WebGL2 · Preact · Vitest。

打开页面就是**上海此刻的天空**：拖拽转动视角，滚轮缩放（视场角 0.02°–180°），点击天体看详情；侧栏可换地点（含南半球）、改时间、调大气与图层，一键把当前状态编成分享链接。

## 功能

| #   | 功能                                                                         | 说明                                                                                                                                        |
| --- | ---------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | 相机在球心，拖拽旋转、滚轮缩放视场角，平滑过渡                               | 惯性、围绕不动点缩放、双指捏合；见 `src/render/camera.ts`                                                                                   |
| 2   | 恒星、连线、网格、巡天图像、点选共用同一个立体投影                           | `src/render/projection.ts`；所有图层只做这一个投影，没有第二套近似                                                                          |
| 3   | 恒星按星等渲染、自然光晕、B−V → 真实色温、按视场动态加载                     | 254 万颗按 HEALPix 分块，只加载视锥内、屏幕上分辨得出的块；星等上限随视场从 8 等到 13.5 等                                                  |
| 4   | 亚角秒精度的视位置                                                           | 自行、视差、周年光行差、太阳引力偏转、章动、极移、大气折射                                                                                  |
| 5   | 观测地与时间：默认上海 31.23°N 121.47°E、当前时刻；时间流速 / 暂停；全球预设 | 13 个预设含南北半球（上海、北京、乌鲁木齐、拉萨、东京、新加坡、伦敦、纽约、莫纳克亚、悉尼、开普敦、布宜诺斯艾利斯、帕瑞纳），也可手填经纬度 |
| 6   | 地平线、地面遮挡、东南西北方位标                                             | 8 个方位标；地面遮挡地平以下的天体与图像                                                                                                    |
| 7   | 太阳、月亮（含月相）与八大行星                                               | VSOP87 + ELP-82B + 行星摄动项；月面按太阳方向朗伯照明，太阳临边昏暗                                                                         |
| 8   | 亮星名称：默认 2 等，放大后逐级增加，防重叠                                  | 中文名 / IAU 专名 / 拜耳名；空间哈希 + 优先级布局                                                                                           |
| 9   | 可开关的赤道网格与地平网格                                                   | 步长随视场自动选；地平网格含折射                                                                                                            |
| 10  | 星座连线：西方 88 星座 + 中国星官（三垣二十八宿）                            | 西方 148 条线、星官 420 条线，可分别开关                                                                                                    |
| 11  | HiPS 巡天图像背景，与星表对齐                                                | 默认 CDS DSS colored（在线），可切换 Pan-STARRS DR1；逐顶点做与恒星相同的光行差、折射与消光                                                 |
| 12  | 大气消光 + 月光天光，大气参数可调                                            | 消光系数、天光倍率、气压、气温都有滑块；曝光随视线中心的天光自适应                                                                          |
| 13  | 点击天体 → 详情卡                                                            | 恒星：星等、B−V、赤经赤纬、方位高度、自行、视差；行星：星等、角直径、照亮比例、距离                                                         |
| 14  | 通过 URL 分享当前状态                                                        | 观测地、时刻、视线、视场、时间流速、大气、图层、巡天拉伸全部编进查询参数                                                                    |
| 15  | 专业界面                                                                     | 侧栏控制面板、状态栏、信息卡、数据来源与许可证面板；深色玻璃风格，窄屏自动收起面板                                                          |

## 快速开始

```bash
pnpm install
pnpm data:fetch      # 下载原始数据到 data/raw/（约 190 MB，全部来自 CDS / IERS / Stellarium 的公开地址）
pnpm data:tables     # 生成天文系数表（VSOP87、ELP-82B、ERFA、IERS）→ data/build/web/tables/
pnpm data:stars      # 星表分块 → data/build/web/stars/
pnpm data:sky        # 星名、星座连线、星官 → data/build/web/sky/
pnpm data:verify     # 校验生成结果（星数、块数、文件大小、系数表与 32 项 ERFA 测试向量、1629 万项检查）
pnpm dev             # http://localhost:5173
```

`data/build/web` 由 Vite 直接当作静态目录挂载，页面启动时从那里加载历表系数表、星表与天空文化数据；没有它 `pnpm dev` 会起来但页面报“历表系数表加载失败”或“星表加载失败”。`pnpm test` 同样先要 `pnpm data:tables`（`tests/setup.ts` 把生成的系数表注入；与 Stellarium / Horizons / astropy 对照的参考值在 `tests/fixtures/`，已随仓库提交）。巡天图像在运行时从 CDS 在线加载，需要联网（离线时其余功能照常）。

```bash
pnpm check           # prettier + eslint + tsc + vitest
pnpm test            # 286 项测试（含与 Stellarium / JPL Horizons / astropy 的对照）
pnpm build           # 类型检查 + 生产构建 → dist/
```

## 数据与许可证

**原始数据放在 `data/raw/`，生成结果放在 `data/build/`，两者都不进 git（见 `.gitignore`），也不进前端源码目录**；全部由 `scripts/` 下的脚本离线、可重复地生成。

历表系数表（VSOP87 / ELP-82B / ERFA / IERS 的截断项）也不例外，它们同样是生成的数据文件：`pnpm data:tables` 把它们写到 `data/build/web/tables/`（`tables.json` 82 KB + `tables.bin` 1.32 MB），不打包进 JS，也不提交。清单里不含生成时刻，同一份原始数据重复生成的文件逐字节相同（脚本末尾打印 SHA-256）。页面在 `Planetarium.init()` 里先加载它们并注入同步注册表（`src/astro/tables.ts`），之后天文核心照常是同步的纯函数；单元测试由 `tests/setup.ts` 从同一目录注入。

### 数据来源与许可（详见 `src/data/sources.ts`，页面「数据来源」面板也由它生成）

| 数据                     | 来源                                                    | 许可                                                                   |
| ------------------------ | ------------------------------------------------------- | ---------------------------------------------------------------------- |
| Tycho-2 星表（254 万颗） | ESA Hipparcos / CDS VizieR I/259                        | 公开数据，使用须注明出处（Høg et al. 2000）                            |
| Hipparcos-2 新归算       | van Leeuwen 2007 / CDS I/311                            | 公开数据，使用须注明出处                                               |
| 亮星表 BSC-5             | Hoffleit & Jaschek / CDS V/50                           | 公开数据，使用须注明出处                                               |
| 星名与西方星座连线       | Stellarium Sky Culture “Modern (IAU)”                   | CC BY-SA 4.0                                                           |
| 中国星官（三垣二十八宿） | Stellarium Sky Culture “Chinese”（K. Berglund / S. Xu） | CC BY-SA 4.0                                                           |
| VSOP87 行星理论          | P. Bretagnon / CDS                                      | 公开数据，使用须注明出处                                               |
| ELP-82B 月球理论         | M. Chapront-Touzé & J. Chapront / CDS                   | 公开数据，使用须注明出处                                               |
| ERFA 历表例程            | liberfa（liberfa/erfa），源自 IAU SOFA                  | BSD-3-Clause                                                           |
| IERS 地球定向参数        | IERS                                                    | 可自由使用，须注明 IERS                                                |
| HEALPix 算法             | Górski et al. 2005；参考实现 Astrometry.net             | 算法为公开文献；参考实现 BSD-3-Clause（本项目为独立 TS 实现）          |
| 巡天图像 DSS colored     | CDS Strasbourg；原图 STScI/NASA                         | HiPS: ODbL-1.0；原图 © STScI/AURA 等，限非商业研究与教育使用并注明出处 |
| 巡天图像 Pan-STARRS DR1  | CDS；PS1 Science Consortium                             | HiPS: ODbL-1.0；图像 © PS1 Science Consortium                          |

### 生成数据的规模（`pnpm data:verify` 与 `pnpm data:tables` 的输出）

```
原始数据        190 MB（Tycho-2 166 MB，Hipparcos 9 MB，VSOP87 5.9 MB，IERS 4.0 MB，其余 < 3 MB）
星表            2,541,026 颗星
  亮星（≤ 8 等）   45,559 颗    1.22 MB（整表常驻 GPU）
  HEALPix order 2   192 块 / 172,807 颗 / 4.62 MB（粗层）
  HEALPix order 5 12,288 块 / 2,495,467 颗 / 67.2 MB（细层，每块 22–1289 颗，按需加载）
  合计              73.1 MB
星空文化数据    680 KB：命名恒星 3,583 颗，西方 88 星座 / 148 条线，星官 312 个 / 420 条线，二十八宿
历表系数表      1.40 MB（pnpm data:tables 的输出）：tables.json 82 KB + tables.bin 1.32 MB
                  VSOP87 25,315 项、ELP2000-82B 2,246 项、IAU 2000A 章动 678 + 687 项、UT1−UTC 3,339 条
前端代码        dist 的 JS + CSS 约 165 KB（gzip 62 KB），不含任何数据文件
```

## 架构

```
scripts/            离线数据管线（tsx）：fetch-data → build-tables → build-stars / build-sky → verify-data
src/astro/          天文计算核心，纯 TS，不依赖 DOM / WebGL；系数表在调用时经 requireTables() 取用
  time.ts           时间标度（UTC / TAI / TT / TDB / UT1、闰秒、儒略日）
  earthorientation  IAU 2006 岁差、IAU 2000A 章动、格林尼治恒星时（与 ERFA 逐式对应）
  vsop87 / moon     行星（VSOP87）与月球（ELP2000-82B）位置
  tables.ts         历表系数表的接口：编码 / 解码、同步注册表、加载器（运行时从 data/build/web/tables/ 加载）
  observer.ts       观测者参考系：GCRS → 地平系、地方恒星时、极移
  stars.ts          恒星视位置（与 GPU 路径 starVertexGpu 的公式一一对应）
  solarsystem.ts    太阳、月亮、行星的位置、月相、星等
  atmosphere.ts     大气折射（Bennett 1982）、大气质量（Kasten & Young）、天光亮度模型
  healpix.ts        HEALPix 嵌套方案（独立实现，编号与官方一致）
src/data/           星表分块读取、星空文化数据、HiPS 客户端、数据来源清单
src/render/         WebGL2 渲染：投影、相机、着色器、网格与连线、标签布局、拾取
src/app/            Planetarium 控制器（把 astro / data / render 接起来）、标签 DOM 层、预设、URL 状态
src/main.tsx        Preact 界面
tests/              与外部参考的对照：Stellarium Web（天狼星）、JPL Horizons（行星）、astropy（恒星）
```

### 渲染管线（HDR）

清屏 → 巡天图像（不透明，粗阶祖先先画、细阶覆盖）→ 天光（相加）→ 恒星（相加）→ 日月行星（预乘 alpha）→ 色调映射（按视线中心天光自适应曝光 + 抖动）→ 显示空间：网格与连线 → 地面 → 地平线 → DOM 标签。

恒星亮度以“自然夜天亮度”（21.7 等/平方角秒）为单位进入 HDR 缓冲，日月行星用表面亮度（cd/m²），所以满月不会把整个画面冲白，月亮也不会被天光淹没。

### 恒星的加载与绘制

- 星表按 HEALPix（嵌套方案）分块：order 5 细块 + order 2 粗块 + 亮星整表。每帧按视锥查询可见块（含光行差与折射的余量），只上传可见块，LRU 驻留 GPU。
- 绘制阶段 CPU 不逐星循环：GPU 路径在顶点着色器里从星表记录逐星算出视位置，按星等上限裁剪。视场角 < 1° 时切到 CPU 双精度“精确路径”，避免 float32 在小视场下的抖动。
- 恒星外观：高斯核心 + 光晕，强度 ∝ 通量^0.45，B−V 经黑体色温查表着色，消光按真高度角的大气质量计算。

### 巡天图像（HiPS）

读取服务的 `properties`，按“图像像素不小于屏幕像素”选阶数，按视锥查询瓦片（离视心近的先加载，粗阶祖先作替补），带并发限制与 LRU 的瓦片缓存。瓦片按 8×8 细分的网格绘制，顶点方向是精确的 HEALPix 坐标，并逐顶点做与恒星相同的光行差、大气折射与消光。瓦片图像的行列与 HEALPix 面内坐标的对应（列 ↔ y、行 ↔ x）用 CDS DSS colored 的真实瓦片核对过，见 `src/astro/healpix.test.ts`。

## 精度与验证

- **天狼星 vs Stellarium Web**（任务要求 < 0.1°）：2026-01-01T18:00:00Z，上海 31.22222°N 121.45806°E。Stellarium 方位 216.5491°、视高度 33.4222°；本实现方位 216.5488°、视高度 33.4227°，**角距约 2″**（含大气折射）。
- **恒星 vs astropy**：49 组不同时刻、不同地点、不同自行 / 视差 / 视向速度的恒星，地平坐标误差 < 0.02″（`tests/stars-altaz.test.ts`）。
- **行星 / 月亮 / 太阳 vs JPL Horizons**：46 组赤经赤纬对照（`tests/horizons.test.ts`）。
- **历表系数表**：`pnpm data:tables` 写出后读回磁盘上的文件逐位校验，再用 ERFA 官方测试向量核对运行时实现，32 项全部通过（最差项为官方容差的 60%）；`src/astro/tables.test.ts` 另有 11 项，覆盖编解码往返、损坏文件被拒绝，以及表内容（章动表 678 + 687 项、VSOP87、ELP、IERS）。
- **巡天图像对齐**：天狼星、参宿七、参宿二、参宿三、参宿五、五车二在 DSS 瓦片内的像素位置与映射结果的偏差 0.02°–0.11°（目视读图精度）；浏览器里 0.4° 视场下星表的星点落在巡天图像的星像上。
- 数据管线：`pnpm data:verify` 做 1629 万项检查（星数、每块星等排序、位置与星等回读、连线端点可解析等），0 失败。

## 已知限制

- 恒星只有 Tycho-2 的测光（BT/VT → B−V 近似），没有光谱型；Tycho-2 未收录的星（如 α¹ Cen）不在表中；108,248 颗只标注“Hipparcos 未解双星”的星没有自行。
- 月面没有环形山细节，土星没有光环，行星盘面是均匀朗伯球。
- 巡天图像只有两个服务（DSS colored 全天，Pan-STARRS DR1 仅 δ > −30°）；没有深空天体表，所以没有星系 / 星云的标签与详情。
- HiPS 瓦片网格用 float32，视场角 < 0.05° 时图像可能有不到 1 像素的抖动（恒星此时走双精度路径）。
- 大气与天光是面向显示的简化模型（见 `src/astro/atmosphere.ts` 文件头），不是 Krisciunas & Schaefer 的完整模型。
- IERS 数据截至生成系数表时的 finals2000A（末尾为预报值）；更晚的时刻 UT1−UTC 按最后 400 天的平均斜率外推，重新运行 `pnpm data:fetch && pnpm data:tables` 即可更新。

## 下一阶段建议

1. 深空天体表（NGC/IC、Messier；OpenNGC 为 CC BY-SA 4.0）→ 标签、详情卡与按类型筛选。
2. 行星与月球的高精度历表（JPL DE 系列的切比雪夫多项式片段或 HORIZONS 缓存）、月面纹理与环形山、土星环、大行星卫星。
3. 恒星表升级到 Gaia DR3 亮星子集（< 13 等约 1 亿颗，需另做分级与流式加载），并把视向速度并入星表记录。
4. 巡天图像：瓦片级背景扣除（去掉底片天光的拼块痕迹）、多巡天混合、按视场自动选巡天（PS1 高分辨率、DSS 全天）、用 MOC 覆盖范围避免无效请求。
5. 大气：Krisciunas & Schaefer 天光模型、光污染模型、大气消光按波长分色。
6. 交互：搜索框（星名 / 行星 / 地点）、键盘快捷键、“今晚可见”天体列表、日食月食与凌日提示、导出当前视图。
7. 工程：HiPS 瓦片的 IndexedDB 缓存、Web Worker 解码、小视场下巡天网格的相对坐标精度。

## 许可证

代码以 [MIT](./LICENSE) 许可发布。天文数据、星座文化与巡天图像各自适用自己的许可条款（见上表与 `src/data/sources.ts`）；其中星座连线与星官数据为 CC BY-SA 4.0，巡天图像的 HiPS 为 ODbL-1.0，再分发时请遵守相应条款并注明出处。
