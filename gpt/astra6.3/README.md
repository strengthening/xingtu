# 星图 · Xingtu

浏览器里的交互天象仪。默认在上海（31.23° N，121.47° E）以系统当前时间打开，初始方位从当时地平线上方的银河天区中选取。支持 0.02° 到 155° 的垂直视场、两套星空文化、日月行星、地平与赤道网格、2MASS 近红外巡天和视角分享。

## 启动

使用支持 WebGL 2 的现代浏览器。开发环境需要 Node.js 22.13+、pnpm 11、Python 3.9+、curl 和 POSIX shell。预处理只用 Python 标准库。在本目录执行以下命令。

```sh
pnpm install --frozen-lockfile
pnpm dev
```

打开终端给出的地址，通常为 [localhost:5173](http://localhost:5173/)。本工作区已生成数据，可直接运行 `pnpm dev`。新克隆首次启动时，脚本会下载约 230 MiB 原始文件，再离线生成约 138 MiB 资源。完成前 Vite 不会开始监听。遇到网络中断可重试，下载器会复用已验证的文件，支持大文件断点续传。前端使用站点根路径 `/sky/`。

## 操作

- 拖动转向，滚轮、双指或右侧 ± 缩放。方向键微调，定位图标重置视角。
- 点选星点或名称查看信息，选择“居中并跟踪”锁定目标，拖动解除跟踪。按 `/` 可搜索中文名、拉丁名、星座、星官和 HIP 编号。搜索地平线下的目标时自动关闭地景。
- 点击左上地点切换 15 个预设站点或输入经纬度。经度东正西负，纬度北正南负。观测高度为海平面。
- 底部日期可编辑，所有地点的时钟均为北京时间 UTC+8，方便对比同一时刻。空格暂停或恢复，双箭头逐级调速，倍率菜单支持倒放，点“实时”返回系统当前时间。
- 左侧快捷按钮控制连线、名称、两套网格、地景和大气。最下方的滑杆图标可切换西方星座和中国星官，调节大气、银河亮度、日月和行星。右下“数据来源”列出许可。按 Esc 关闭面板。
- 右上链接按钮复制位置、时间、视角和图层参数，接收方打开后停在同一时刻。发送给其他设备时，地址需指向双方可访问的同一部署。
- [示例：上海 2024-01-01 22:00 的天狼星](http://localhost:5173/?ms=1704117600000&az=145.34297056&alt=34.34910793&fov=18)。可继续放大，或将 `fov` 改成 `0.02`。

## 数据与复现

```sh
pnpm data:fetch    # 在线下载到 data/raw/，固定版本的星表和星文化有 SHA-256 校验
pnpm data:build    # 只读本地原料，生成 public/sky/，输出分层数量、体积和未匹配端点
pnpm data:check    # 全量读取，核对记录数、方向、星等排序、HIP 地址和星文化
```

也可按 [scripts/fetch.py](scripts/fetch.py) 的 `sources` 把文件放入 `data/raw/` 后直接运行 `python3 scripts/prepare.py`。AT-HYG 第二个 gzip 是 CSV 续篇，没有表头。下载器固定星表与星文化的提交号。USNO 地球定向表与 CDS 瓦片会更新，复现相同结果需保留同一份原始目录。需要刷新地球定向预测时，将旧 `finals2000A.all` 移出原始目录，重新执行上述三步。原始目录、生成目录和 `dist/` 均被 Git 忽略。

预处理按 HIP 号用 HYG 4.1 的 J2000 弧度坐标校准可匹配的恒星，避免直接将部分较早历元的 AT-HYG 位置作为 J2000 输入。例如天狼星的两份原始坐标相差约 12″。其余位置沿用 AT-HYG。排除太阳、无效坐标和异常光度、速度记录。缺失自行按零处理，距离不可靠时跳过视差，缺失色指数时显示中性白并标为未知。

| 视星等      |  本次星数 | 赤经 × 赤纬分区 |
| ----------- | --------: | --------------: |
| ≤ 6.5       |     8,892 |           1 × 1 |
| (6.5, 8.5]  |    66,192 |          12 × 6 |
| (8.5, 10.5] |   462,198 |         24 × 12 |
| (10.5, 20]  | 2,014,881 |         48 × 24 |

共 2,552,163 颗、1,513 块。11 等及更暗的有 1,683,464 颗，最暗记录为 19.74 等。极限星等不代表该深度的全天完备性。此次共排除 2 条记录。含索引、名称、地球定向表与基础瓦片的产物为 145,141,824 字节。

- `index.json` 记录天区包围球冠、层级和记录数。每块按星等升序，每条为 14 个小端 float32，共 56 字节。依次存方向高低位各三分量、三维年变化量、弧度视差、星等、B−V、HIP、AT-HYG 编号。径向速度进入三维年变化量。B−V 缺失标志为 99。
- `named.bin` 与 `names.json` 单独保留 9,142 个亮星、名称及连线锚点，`hip.bin` 提供检索地址，`cultures.json` 保存名称和折线。星表及连线衍生物沿用 CC BY-SA 4.0。`eop.bin` 是每日 MJD、UT1−UTC 秒数与两轴极移角秒。
- 本地 `Npix0.jpg` 至 `Npix11.jpg` 按原样保留全天第 0 层。放大时浏览器向 CDS 请求当前视场更高阶的 HiPS，最高 9 阶。网络不可用时仍能使用本地星表、连线、星历和第 0 层图像，极窄视场中底图细节有限。

## 架构与精度

- [src/astro](src/astro) 为纯计算层。以北、东、天顶为局部基，方位角从北向东计。立体投影使用 `s = H / (2 tan(FOV / 4))`，屏幕偏移为 `s (x, −y) / (1 + z)`。反投影用于取景、拖动、光标锚定与巡天采样。立体投影保角，宽视场边缘仍有尺度变化。
- [src/data](src/data) 管理分块、并发、取消、缓存和 HEALPix NEST 编号。只对与视场相交的层级发起请求。星等前缀用二分查找，常驻缓存按最近使用时间回收。深空天体可新增独立目录和空间索引，在渲染层复用投影、标注和选中对象接口。
- [src/render](src/render) 使用 WebGL 2 静态顶点缓冲，GPU 在可见块上做位置修正，先将方向高低位与相机中心分别相减，避免极窄视场下用两个接近 1 的单精度方向直接求微小偏移。标签、连线和网格在独立 Canvas 上绘制。CPU 每帧只处理天区元数据、太阳系及少量标注锚点，点选时才检查候选星。巡天背景逐像素反投影，修正视动后匹配赤道坐标的 HEALPix 瓦片。
- 恒星计算含切向自行、径向透视、周年视差、太阳引力偏折、周年与周日光行差、岁差章动、恒星时、UT1 和极移。使用 Astronomy Engine 的地球状态、旋转矩阵和站心太阳系星历。地球本身为观测平台，搜索“地球”查看日心方向和距离，天空中显示太阳、月球及其余七颗行星。
- 本次地球定向数据从 1973-01-02 到 2027-12-17，末段含预测。范围外以 UT1 近似 UTC、极移取零。2017 年起采用 TT−UTC 69.184 秒，未来新增闰秒需更新。年份输入限制为 1800–2200。星表误差、双星轨道、缺测与远历元外推均会影响结果。
- 高度角为几何高度角，不含大气折射。大气按近地平路径长度模拟消光，月光按月相、月高和角距离增亮天光。为了白天也能读图，日光做了压缩。B−V 通过近似色温和黑体色映射，光晕、地景与小角直径天体的最小显示尺寸均为视觉处理。近红外巡天照片保留原始观测历元及亮星饱和痕迹，不能跟随每颗星的自行移动。

## 测试与构建

```sh
pnpm test          # Vitest，无需下载星表
pnpm lint          # ESLint 与 Prettier
pnpm format        # 格式化
pnpm build         # TypeScript strict 检查 + Vite 生产构建
pnpm preview       # 检查 dist/ 版本
```

[天狼星回归测试](tests/sky.test.ts)采用上海海平面、2024-01-01 14:00:00 UTC、无折射，输入为 HIP 32349 的同一组 J2000 位置、自行、距离与径向速度。

| 独立参考                                         |          方位角 |         高度角 | 本次计算与参考角距 |
| ------------------------------------------------ | --------------: | -------------: | -----------------: |
| Stellarium Web Engine，UT1 = UTC，零极移         | 145.3429582453° | 34.3490303201° |          约 0.018″ |
| ERFA，UT1−UTC = 0.008645 s，极移 0.136″ / 0.202″ | 145.3429664211° | 34.3491043363° |          约 0.018″ |

第一个基准取自独立编译的 [Stellarium Web Engine 的 observer.c](https://github.com/Stellarium/stellarium-web-engine/blob/e7ed3c82f3deefc22fc9ad830c0b03f18cfb7c10/src/observer.c) 及 [frames.c](https://github.com/Stellarium/stellarium-web-engine/blob/e7ed3c82f3deefc22fc9ad830c0b03f18cfb7c10/src/frames.c)。调用 `observer_update_full`，用 `eraPmpx` 推算天狼星，再用 `convert_frame_forward` 从 `FRAME_ASTROM` 转至 `FRAME_OBSERVED_GEOM`。第二个参考用同一上游的 [ERFA C 代码](https://github.com/Stellarium/stellarium-web-engine/blob/e7ed3c82f3deefc22fc9ad830c0b03f18cfb7c10/ext_src/erfa/erfa.c) 调用 `eraAtco13`。仓库只保留回归输入和结果。测试分别要求两个地平角误差各小于 0.1°、球面角距小于 1″。这些结果仅验证该输入和时刻的数学模型，不能推及所有星体、日期或实际观测误差。

## 署名与授权

代码使用 [MIT](LICENSE)。下列数据的许可各自独立。再发布时请保留署名、变更说明和对应授权。

- David Nash / Astronexus 的 [AT-HYG 3.2](https://github.com/astronexus/ATHYG-Database/tree/e7ee3a737a17d84530e0012b77492f412e0e02c0) 与 [HYG 4.1](https://github.com/astronexus/HYG-Database/tree/c7f7f883fe678cc7680169a50ccd7dcc49b060ce/hyg/CURRENT) 均按 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/) 使用。包含源自 Tycho-2、Hipparcos、Gaia DR3 等的编目数据。本项目做了交叉匹配、筛选、字段换算与二进制重排。
- Stellarium 团队的 [现代星座](https://github.com/Stellarium/stellarium/blob/8608a7b52c18b802c0c35de47a057f1d6b50ccdf/skycultures/modern/description.md) 和 Karrie Berglund、Sun Shuwei 等整理的 [中国星官](https://github.com/Stellarium/stellarium/blob/8608a7b52c18b802c0c35de47a057f1d6b50ccdf/skycultures/chinese/description.md) 的数据均为 [CC BY-SA 4.0](https://creativecommons.org/licenses/by-sa/4.0/)。本项目提取名称和折线，补充中文译名，未使用插画。88 个西方星座的 HIP 端点齐全。中国星官源文件有 312 条，含三垣左右垣和二十八宿。三台、西咸、羽林军各缺一个 HIP 端点（55203、78727、115125）。另有一处 Gaia 字符串编号和三个深空对象未绑定。程序跳过这些端点，不跨缺口补线。
- [2MASS J/H/K 彩色 HiPS 的属性和许可](https://alasky.cds.unistra.fr/2MASS/Color/properties)标明制作方为 CDS 的 A. Oberto、T. Boch，数据库 © CNRS/Unistra，按 [ODbL 1.0](https://opendatacommons.org/licenses/odbl/1-0/) 使用，DOI [10.26093/cds/aladin/bzc8-nw](https://doi.org/10.26093/cds/aladin/bzc8-nw)。本项目在显示时调整亮度和颜色。[2MASS 致谢](https://irsa.ipac.caltech.edu/data/2MASS/docs/releases/allsky/doc/sec1_7.html)归于美国马萨诸塞大学与加州理工学院 IPAC 的联合项目，NASA 和 NSF 提供资助。
- [USNO / IERS 快速服务与预测中心](https://maia.usno.navy.mil/)的 [finals2000A.all](https://maia.usno.navy.mil/ser7/finals2000A.all) 遵循 Distribution Statement A，允许公开和不限量分发。本项目提取每日 UT1−UTC 和两轴极移。
- [Astronomy Engine](https://github.com/cosinekitty/astronomy) 由 Don Cross 开发，采用 [MIT](public/ASTRONOMY-LICENSE.txt)。[Lucide](https://lucide.dev/) 图标采用 [ISC，含 Feather 的 MIT 部分](public/LUCIDE-LICENSE.txt)。
