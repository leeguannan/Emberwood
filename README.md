# 燃薪 Emberwood

微信小游戏《燃薪》的核心玩法库。当前已落地 `src/game/meshSlicer.ts`：**木桩平面切割、柴根判定与金字塔码垛**的纯 TypeScript 实现，零 DOM 依赖，可直接在微信小游戏运行时与 Node 单测环境复用。

## 快速开始

```bash
pnpm install             # 装开发工具链 + 渲染层依赖（typescript / @types/node / three / @types/three）
pnpm test                # node:test 单元测试（Node 22.6+ 原生类型剥离）
pnpm run typecheck       # 核心层 tsc --noEmit
pnpm run typecheck:scene # 渲染层 tsc（独立 tsconfig，带 DOM lib）
pnpm run typecheck:all   # 七层一起跑（核心 / app / app:test / scene / scene:test / wechat / wechat:test）

pnpm run dev             # 起本地静态服务器（仓库根），浏览器打开 http://127.0.0.1:<port>/ 就能玩完整双场景
pnpm run build           # 构建 Web 产物到 dist-web/（tsc + importmap + three 随包）
pnpm run verify:app      # 无头浏览器实测双场景切换（篝火 ⇄ 劈柴全流程）
pnpm run build:wechat    # 构建微信小游戏工程到 minigame/（主包 + 开放数据域子包）

node scripts/verify-camp.mjs   # 无头浏览器跑营地玩法闭环（20 条断言，退出码即结论）
node scripts/render-camp.mjs --scene camp --stage 3 --out docs/campfire-scene-stage3.png
```

后两条脚本把 `src/scene` 与 `src/game` 的 TypeScript 现场转译成浏览器可加载的 ES Module，再用本机 Chrome 的无头 SwiftShader 打开：`verify-camp.mjs` 在真实场景里点 HUD 与 3D 陈设、读回状态变化；`render-camp.mjs` 截图取景。二者共用 `scripts/lib/headless.mjs`（转译规则只有一处）。

`pnpm run dev` / `build` / `verify:app` 走的是 `src/app/` 总装壳：浏览器里点「去劈柴」进林间劈柴页，劈完点「带着木柴回篝火」把木柴带回营地的备柴垛（落垛动画 + 音效），全程共用同一个 WebGL 渲染器。

`verify:app` 会把两个场景各读回一帧画面，落到 `docs/campfire-app-boot.jpg` 与 `docs/campfire-app-chopping.jpg` 作为实测证据。它不依赖 Chrome 的 `--screenshot`：那个开关在「虚拟时间 + rAF + 软渲染」组合下会挂死，而停掉 rAF 只会截到纯黑图（WebGL 后备缓冲在合成后即被清空）。取而代之，入口页识别 URL 上的 `?capture=1` 打开 `preserveDrawingBuffer`，探测脚本再把主画布缩一半读回成 JPEG。手动试玩时如果想从画布取像素，同样加 `?capture=1` 即可。

仓库根的 `package.json` / `tsconfig.json` 只承载开发工具链，不参与微信小游戏的运行时分包。渲染层 `src/scene/` 需要 DOM 类型，因此单独使用 `src/scene/tsconfig.json`（`lib: DOM`，`types: []`），核心层 `src/game/` 继续保持零 DOM 依赖。

## 材质组约定

`MeshData.groups` 必须按 `MATERIAL_GROUP` 的固定顺序连续覆盖全部顶点（`assertValidMesh` 强校验）：

| 组 | 名称 | 语义 |
| --- | --- | --- |
| 0 | `BARK` | 外层树皮 |
| 1 | `END_GRAIN` | 上下年轮端面 |
| 2 | `HEARTWOOD` | 纵向新鲜心材内剖面 |

所有切割输入、初始原木生成器、切后块变体都必须遵守这个组序，否则 `assertValidMesh` 直接抛错。

## 核心接口

### 平面切割

```ts
const result = sliceLogMeshByPlane(mesh, planeNormal, planePoint, pileVolumeThresholdRatio);
```

- `planeNormal` 为刀面外法线（内部单位化），`planePoint` 为刀面参考点；`pileVolumeThresholdRatio ∈ (0, 1]`。
- 返回值包含 `piece`（切下块，体积较小侧）、`remainder`（留在木桩的一侧）、`cutLoops`、`case2PreservedTriangles`、`pieceCentroid`、`remainderCentroid` 与 `metrics`。
- 只有同时满足「体积占比 ≤ 阈值」「最大水平弦长 ≤ 0.47m」「最小水平跨度 ≤ 0.31m」的紧凑柴根才 `readyForPile = true`；`metrics.isSlab = maxHorizontalSpan > 0.47m` 的宽薄木片必须留在木桩上继续劈。
- 切面没有真正穿过实体时（贴着端面掠过、或完全在实体之外），直接短路为「未切割」：`piece` 为空、不生成封盖、整块原样留在 `remainder`。
- 与切面共面的已有内剖面三角形按面法线归属（朝 `-planeNormal` 的归正面实体，朝 `+planeNormal` 的归反面实体），并计入 `case2PreservedTriangles`。

### 薄片判定与截面足迹

```ts
isPieceTooThinAlongNormal(mesh, planeNormal, minCutThickness = 0.29);
computeCrossSectionFootprint(mesh); // { width, thickness, height, isXThinner }
```

只有「沿刀面法线厚度 < 0.29m 且最大水平弦长 > 1.32 倍厚度」时才需要镜头绕木桩平滑旋转 ±90°——切忌每刀都旋转。

### 金字塔码垛

```ts
computeStackPyramidSlot(index, baseWidth = 5);
// { index, pileIndex, slotInPile, layer, column, xLocal, yLocal, zLocal }
```

`index` 是**跨垛累计**的连续槽位序号：每垛 5→4→3→2→1 共 15 个槽位，码满自动进位到下一垛 (`pileIndex`)，场景层据此叠加垛间距。长局连劈多段原木时直接传累计计数即可。

### 顺纹弱点

```ts
evaluateWeakSpotAlignment(aimNormal, weakSpotAngle, toleranceDeg = 16);
```

`weakSpotAngle` 为弧度，方位角约定 `atan2(x, z)`。命中时体力消耗 × 0.45（节省 55%）并掉落松脂火绒。

## Three.js 劈柴场景（`src/scene/`）

商业交付级的「劈柴专注视角」场景：`ChoppingScene` 复刻 [screen.toys/firewood](https://screen.toys/firewood/) 的**圆木 → 木片 → 转 90° → 柴根 → 整齐码垛**闭环，并按本项目口径做了加固。

![ChoppingScene 初始构图](docs/chopping-scene-initial.png)

*初始构图（约 38° 高俯角近景特写）：画面中心是根瘤大木桩与待劈原木，两侧是预劈好的两片半圆木；右后方是 5→4→3→2→1 交错金字塔柴垛；背景是压进暗林雾里的针叶林带，地面为带苔藓渐变与树冠斑驳光影的林地草坪。*

同一套取景在 9:16 竖屏下自动拉远、抬高焦点并放宽视场，保证木桩居中偏下、柴垛完整入画：

![劈柴页竖屏构图](docs/chopping-scene-portrait.png)

### 模块地图

| 文件 | 职责 |
| --- | --- |
| `src/scene/ChoppingScene.ts` | 门面：renderer / camera / OrbitControls / 场景装配 / HUD / 纯净自检 / 销毁 |
| `src/scene/chopping.ts` | 核心闭环：射线拾取、导引线、落斧动画、薄片转镜头、多木留桩、成根落草、入垛 |
| `src/scene/config.ts` | 全场景唯一数值来源（无 import 的纯数据），改数值只动这里 |
| `src/scene/types.ts` | 层间接口契约（`PbrTextureSet` / `MaterialLibrary` / `EnvironmentResult` / `PileStacker` / `StumpPiece` / `ChoppingScene`） |
| `src/scene/textures.ts` | KTX2 加载管线 + 纯 TS 程序化贴图兜底（树皮 / 年轮 / 丝状心材 / 土壤 / 树冠 cookie） |
| `src/scene/materials.ts` | 三套木料 PBR 材质（树皮 / 年轮 / 丝状心材）+ 地面 / 木屑 / 落叶 / 树冠 |
| `src/scene/environment.ts` | 林间空地、多层针叶松/云杉林带、苔藓渐变草坪、树冠 cookie 树影、贴桩木屑薄层与散落木片、地面散落柴根、三灯（sun / hemi / canopy spot）+ RoomEnvironment PMREM |
| `src/scene/cameraFraming.ts` | 劈柴页取景求解：横竖屏混合（`resolvePortraitBlend`）、相机位置/注视点/视场（`resolveChoppingCameraFraming`）、关键锚点是否入画（`isWithinFraming`） |
| `src/scene/logGeometry.ts` | 程序化圆木 `MeshData`（侧壁树皮 + 上下年轮端面） |
| `src/scene/rootGeometry.ts` | 劈成柴根后的几何体（八边形断面：2 片树皮 + 2 片心材切面 + 4 倒角） |
| `src/scene/stumpGeometry.ts` | 根瘤大木桩 `MeshData`（树皮侧壁 + 顶面年轮 + 侧瘤 / 顶瘤） |
| `src/scene/prebuiltPile.ts` | 右侧预置的 5→4→3→2→1 交错金字塔（15 根，卧平） |
| `src/scene/pile.ts` | 玩家动态码垛：跨垛连续槽位、分批飞入、抛物线弧线、卧平姿态 |
| `src/scene/meshBuilder.ts` / `meshDataAdapter.ts` | 网格装配器与 `MeshData ↔ BufferGeometry` 转换（含绕 Y 旋转、整体平移） |
| `src/scene/math/` | 纯函数模块（不 import three，可直接单测）：球面插值、截面足迹、XZ 排斥、凸包跨度、有符号体积 |
| `src/scene/purity.ts` | 场景纯净扫描（节点名 / 材质名命中 `FORBIDDEN_SCENE_KEYWORDS` 即报错） |

### 闭环规则（硬指标）

1. **多木留桩**：圆木劈半或劈成宽木片后**全部留在木桩上**，靠 XZ 排斥算法（`math/separation.ts`，SAT 分离向量 + 6 轮迭代 + 木桩避让圈）弹开散开；**绝不在每刀劈完强制转 90°**。
2. **只有「把片劈成根」才转 90°**：点击木片时先跑 `isPieceTooThinAlongNormal`（沿刀面法线厚度 < 0.29m 且水平最大弦长 > 1.32 倍厚度）。返回 `true` 时**不落斧**，改由 `THREE.Spherical` 驱动相机绕木桩平滑旋转 ±90°，并逐帧同步 `aimNormalLocal`（相机前向的水平投影），使下一刀正对宽面，一刀把片劈成根；玩家手动拖拽 OrbitControls 时 `controls` 的 `start` 事件**立即打断**旋转。
3. **唯有成根才落草**：只有 `readyForPile === true` 的紧凑柴根才飞落到桩旁地面（落点按相机方位角螺旋排布，避免互相穿插），落姿沿长轴卧平。
4. **整段劈完才码垛**：待木桩上的木片全部成根、或调用 `requestReturnToCamp()` 后，**保留真实劈裂后的 Mesh 几何体**沿长轴卧平，分批（5 根 / 批）飞入 5→4→3→2→1 交错金字塔柴垛。

### 切面几何（为什么刀落在质心）

`sliceLogMeshByPlane` 的内建体积指标在斜切时会失真（缺失切面盖的通量项不为 0，圆木会被算成 0.34/0.66），因此场景层自建 `math/volume.ts`：

- `signedVolumeAbout(data, ref)`：以**切面上一点**为参考点的散度公式，缺失盖的通量恰为 0 → 体积精确；
- `measureSplitVolumes(piece, remainder, ref)`：给出两侧真实体积比与平衡度 `min(pieceRatio, remainderRatio)`；
- `findBalancedOffset()`：在质心投影附近做 ±14% 采样，取平衡度最大者落刀（避开圆木 UV 缝合边造成的「切不出块」退化位置）。

切面**法线**取相机前向的水平投影（斧头横向挥落、画面与刀面平行），保证 `isPieceTooThinAlongNormal` 量到的就是顺视线的真实厚度。

### PBR 与灯光管线

- 四套贴图 × 四张图：树皮 / 年轮 / 丝状心材 / 土壤，每套 `Albedo + NormalMap + RoughnessMap + AO`（albedo / normal / ao 为 1024²，roughness 为 512²）。
- **KTX2 烘焙资产命名表**（放在 `assets/ktx2/`，`MATERIALS.ktx2BaseUrl` 可改）：`<baseUrl>/<set>_<map>_<size>.ktx2`，`set ∈ {bark, endgrain, heartwood, ground}`、`map ∈ {albedo, normal, roughness, ao}`、尺寸 `1024` 或 `512`（如 `bark_albedo_1024.ktx2`）。
- 加载策略：每套内部并发四张，**四张全成功才算该套烘焙成功**（否则整套释放并回落到程序化贴图）；`TextureLibrary.usingBakedKtx2` 为 true 表示四套全部来自烘焙资产。KTX2 需要在 `renderer.init()` 之后加载转码器（`three/examples/jsm/libs/basis/`）。
- 程序化兜底为**纯 TS（零 DOM）** `Uint8Array` / `DataTexture`：树皮纵向纤维沟槽、年轮偏心同心环、丝状心材条纹、斑驳土壤；法线用 Sobel 差分，AO 用大半径模糊差值。
- 灯光：太阳平行光（2048² 阴影 + PCFSoft）、半球光、以及带 **`SpotLight.map` 树冠斑驳光影（Canopy Light Cookie）** 的顶光；`RoomEnvironment` 经 `PMREMGenerator` 生成 `scene.environment`，木料材质 `envMapIntensity = 0.72`。
- **高俯角取景（约 38°）与暗林雾**：高俯角下画面上缘只够看到离地约 1m 的林下层，远树永远看不到，所以林线必须压到 3~4m 并用「暗林雾」（`Fog(0x23291c, 4.2, 13.5)`）把远处针叶林压成柔和剪影——否则背景会退化成一堵平铺的亮绿色板。

### 场景纯净红线

`ChoppingScene` **不出现篝火**：`FORBIDDEN_SCENE_KEYWORDS`（含 `campfire` / `bonfire` / `flame` / `篝火` …）由 `checkPurity()` 递归扫描整棵场景图的节点名与材质名，任何命中都会回调 `onPurityViolation`；`src/scene/purity.test.ts` 覆盖命中、大小写、递归深度、循环引用等场景。

### 已知边界（如实说明）

- **摄影测量烘焙资产不在仓库内**：本仓实现的是「KTX2 加载管线 + 程序化兜底 + 完整 PBR 通道」，Blender 高模烘焙的二进制资产需按上表命名放入 `assets/ktx2/` 才会被采用（`usingBakedKtx2` 变为 true）。当前画面为程序化贴图 + 低模森林，**尚未达到摄影测量级观感**。
- 林带为低模针叶几何（多层锥体 + 平直着色）+ 逐顶点色偏，轮廓仍是程式化；`materials.ts` 的树冠与森林色板仍是占位色。
- `meshSlicer` 自带的 `metrics.volumeRatio` 是多面体近似（实测误差约 1%），场景层的就绪判定改用 `math/volume.ts` 的精确有符号体积。

### 验收命令

```bash
pnpm test                # 428 例：核心层 42 + math/purity 105 + 篝火场景 44 + 音频 14 + 微信适配层 223
pnpm run typecheck:all   # 四层 tsc 零错误（root / scene / scene:test / wechat / wechat:test）
```

### Step 2 衔接约定（已实现）

初始圆木生成器已落地为 `src/scene/logGeometry.ts`：

1. 输出同一个 `MeshData`：三个材质组按 `BARK → END_GRAIN → HEARTWOOD` 顺序连续覆盖全部顶点。
2. 树干为闭合圆柱网格，侧面起伏归 `BARK`、上下端面归 `END_GRAIN`、树心纵向切片归 `HEARTWOOD`。
3. 每根原木携带 `weakSpotAngle`（顺纹弱点方位角，弧度）与松脂/心材标记，供 `evaluateWeakSpotAlignment` 使用。
4. 切后摆放直接用 `SliceResult.pieceCentroid` / `remainderCentroid` 定位，无需重新遍历顶点。

## 篝火营地场景（`src/scene/campfire/` + `src/scene/CampfireScene.ts`）

主场景 `CampfireScene`：暴风雪夜里的一处营地。核心资产是**五层嵌套 `LatheGeometry` + 自定义 GLSL 火焰**（不是锥体色块），外加龟裂红热炭床、覆雪花岗岩围石、交叉焦裂木柴、38 粒火星、雪原丘陵与随存柴数量增减的备柴垛。

### 模块地图

| 文件 | 职责 |
| --- | --- |
| `src/scene/CampfireScene.ts` | 门面：renderer / camera / OrbitControls / 月光+半球光 / 场景装配 / 音频接线 / 完整性自检 / 销毁 |
| `src/scene/campfire/flame.ts` | 5 层嵌套 Lathe 火焰（`SplineCurve` 轮廓、层高/层半径系数、卧倒着色器 uniform 装配） |
| `src/scene/campfire/flameShader.ts` | 顶点/片元 GLSL：FBM 湍流卷动、暴风雪风偏与阵风、加法柔光边缘渐变 |
| `src/scene/campfire/firePit.ts` | 火塘：炭床（emissiveMap 脉动）、炭块颗粒、12 块覆雪花岗岩、6 根交叉木柴、3 层暖光晕 Sprite、火焰 PointLight |
| `src/scene/campfire/textures.ts` | 纯 TS 程序化贴图：龟裂炭床 albedo/emissive、焦裂 emissive、光晕、粒子精灵 |
| `src/scene/campfire/embers.ts` | 38 粒火星（Points + 自定义着色器，生命期循环 + 横向摆动 + 风偏） |
| `src/scene/campfire/snowfield.ts` | 雪原地面、7 个雪堆丘陵、远景针叶林剪影、320 粒飘雪 |
| `src/scene/campfire/campPile.ts` | 营地备柴垛：5→4→3→2→1 交错金字塔，随存柴数动态增减 |
| `src/scene/campfire/audit.ts` | 纯函数自检：期望值推算 + 逐项比对（不 import three，可单测） |
| `src/scene/campfire/random.ts` | 确定性伪随机（`randomUnit` / `randomUnit2`），保证每次进场画面一致 |

> 营地的**玩法层**（熄灭倒计时、木屋三阶建造、围炉生活与雪狐）见下文「营地玩法层与围炉养成」。

### 火焰着色器（视觉核心）

- **顶点**：4 倍频 FBM 湍流沿 `-Y` 卷动，叠加径向鼓胀与切向自转；`uWindDirection` + `uWindGust`（阵风 `pow(h, 1.55)`）把火焰顶部按暴风雪方向吹歪，越外层偏得越少。
- **火舌撕裂**：上半截按次级噪声 `tongueMask = smoothstep(0.42, 0.78, noise) * smoothstep(0.24, 0.86, h)` 决定哪一块被削掉（横向内收 + 纵向压低），并把上半截的轮廓拆成彼此分离的火舌——只做整体缩放只会得到"光滑锥体"。
- **片元**：底部炽白 → 中段橙 → 顶部赤红；用视线与法线夹角 `0.4 + 0.6 * pow(abs(dot(vViewNormal, vViewDirection)), 0.75)` 做 **Additive 柔光边缘渐变**（保留 0.4 基线，否则旋转体侧壁会把火焰压成一根亮柱）；叠加高度衰减、撕裂遮罩、湍流半透明调制与颗粒噪声。
- **5 层嵌套**：高度系数 `[0.60, 0.72, 0.83, 0.93, 1.00]`，半径系数 `[1.00, 0.82, 0.64, 0.47, 0.32]`；内层颜色更亮更白（`0xfff6e2`），外层赤橙（`0xff2e05`）。材质 `AdditiveBlending` + `depthWrite: false` + `toneMapped: false`，层序由 `renderOrder` 固定。

### 画面基线（无头渲染取证）

![CampfireScene 篝火营地](docs/campfire-scene.png)

上图由本机 Chrome 无头模式（SwiftShader 软件渲染）加载 `createCampfireScene()` 后直接取帧，**用于回归对照与自检**，不等于真机 GPU 的最终观感；真机仍需按目标机型复核帧率与色彩。

现在这张图可以自己复现：`node scripts/render-camp.mjs --scene camp --stage 3 --out docs/campfire-scene-stage3.png`（脚本会把 `src/scene` 与 `src/game` 现场转译成浏览器 ES Module，见「快速开始」）。

渲染链路上踩过、且写进代码注释的三个坑：

1. **点精灵必须按视口换算像素**：`gl_PointSize` 用固定系数（`240.0 / -viewPosition.z`）时，38 粒火星会算出上千像素的直径，加法混合直接糊成白屏。现在改为 `uSize`（世界尺寸 m）× `uPixelScale`（= 视口高 / `2·tan(fov/2)`），并随 `resize()` 重算。
2. **非索引几何的顶点扰动必须按位置哈希**：石头用 `IcosahedronGeometry`（非索引），若按顶点序号抖动，相邻三角会被撕开，渲染成满屏黑色裂缝。现在抖动与顶点色都取自原始位置的哈希。
3. **旋转体的 Additive 衰减要有基线**：纯 `pow(facing, n)` 会让侧壁完全透明，火焰只剩正对相机的一根光柱。

### 商业级要素与自检

| 要素 | 实现 | 自检项 |
| --- | --- | --- |
| 火焰 | 5 层 Lathe + GLSL | `flameLayers === 5`，层高递增、半径递减，内焰亮度高于外焰 |
| 炭床 | 双层 Voronoi 龟裂 albedo + emissiveMap，脉动 | 炭床节点带 `map` 与 `emissiveMap`，推进动画后 `emissiveIntensity` 变化 |
| 炭块 | 54 个 `InstancedMesh` 实例，30% 染成余烬红 | `count === 54` |
| 围石 | 12 块花岗岩 + 顶部雪帽 | 雪帽节点数 = 围石数 |
| 木柴 | 6 根交叉焦裂木柴（树皮 PBR + 焦裂 emissive 脉动） | `logCount === 6` |
| 补光 | 火焰主光 PointLight + 炭床余烬补光（从下往上照亮木柴腹面） | 主光强度与距离取自 `CAMPFIRE` 配置 |
| 暖光晕 | 3 层加法 Sprite | Sprite 数 = 3 且为加法混合 |
| 火星 | 38 粒 Points | `emberCount === 38`，`aEmberParams` 为 vec4 × 38 |
| 雪地 | 雪原 + 7 雪堆丘陵 + 16 棵针叶林 + 320 粒飘雪 | 丘陵数、飘雪顶点数 |
| 备柴垛 | 5→4→3→2→1 交错金字塔（每垛 15 根，最多 6 垛） | 存柴 0→0 垛、1→1 垛、15→1 垛、16→2 垛、90→6 垛 |

`CampfireScene.audit()` 返回 `CampfireAuditReport`（`ok` / 各要素计数 / `issues[]`），**场景装配少任何一项都会自报**，可在真机启动时直接打印。

柴垛槽位复用核心层 `computeStackPyramidSlot(index, baseWidth = 5)`：每垛 15 个槽位按 5→4→3→2→1 分层，上层相对下层**错开半根直径**，形成交错金字塔；新增木柴从上方落入（0.55s 缓动 + 回弹），减少时缩小消失。

### 已知边界（如实说明）

- **BGM 不是完整编曲**：7 条 SFX 与 2 首 BGM 全部已是 ElevenLabs 真实产物；但 **Music API 需要付费套餐**（当前 key 为免费档，接口返回 HTTP 402 `paid_plan_required`），BGM 已自动降级为 Sound Effects API 的 `loop: true` 原生无缝循环**音乐音床**（素材真实，但不是编曲版配乐）。升级订阅后重跑 `--only=bgm` 即自动回到 Music API。
- 篝火场景与劈柴场景的场景纯净语义相反：`ChoppingScene` 禁止出现 `campfire` / `flame` 等关键词（`src/scene/purity.ts`），而 `CampfireScene` 以篝火为主体，两棵场景图不可混用。
- 火焰与飘雪为实时着色器，未做低配机型的降级开关；真机需按目标机型复核帧率。
- **真机回归不在本仓库内完成**：微信小游戏工程壳已就位（`minigame/game.js` + `game.json` + `project.config.json` + `openDataContext/`），TS→JS 打包链路是 `pnpm run build:wechat`（`scripts/build-wechat.mjs`，零新增依赖，用 `tsc` + 自写 ESM→CJS 转译把 three 打成 `miniprogram_npm/three/index.js`）。但**真机/模拟器回归仍需在微信开发者工具里补 AppID**（`project.config.json` 当前是 `touristappid` 占位）。仓库内现有证据是 `docs/campfire-scene.png` 与 `docs/campfire-app-*.png`（无头 Chrome + SwiftShader 软件渲染近似）。

## 营地玩法层与围炉养成（`src/game/camp/` + `src/scene/campfire/{cabin,hearth,fox,campHud}.ts`）

一句话：**把「火会不会灭」变成一件有明确时间反馈、且永远不会惩罚玩家的事；把劈出来的柴变成看得见的营地。**

### 模块地图

| 文件 | 职责 |
| --- | --- |
| `src/game/camp/config.ts` | 玩法层唯一数值来源：燃烧速度、余烬阈值、天气周期、体力、木屋造价、烹煮与雪狐参数 |
| `src/game/camp/types.ts` | `CampState` / `CampStateBridge` / `BrewState` / `FoxState` 契约 |
| `src/game/camp/fireLife.ts` | 纯函数：火势衰减速率、暴风雪与潮雪强度、**熄灭倒计时** `estimateFireRemainingSec`、时间格式化 |
| `src/game/camp/campState.ts` | 状态机：推进火势/体力/烹煮/雪狐、添柴、存入建材、建造、煮茶、轻抚、禅意开关 |
| `src/scene/campfire/cabin.ts` | 三阶营地建筑：原木挡风墙 → 暖檐避雪木棚 → 暖光北欧小木屋 |
| `src/scene/campfire/hearth.ts` | 围炉铁架、吊壶煮茶、烤红薯（茶汤变色、蒸汽、薯皮烤焦） |
| `src/scene/campfire/fox.ts` | 雪夜小雪狐访客：蹲坐、耳朵抖动、呼吸、尾巴慢摆、轻抚反馈 |
| `src/scene/campfire/campHud.ts` | 纯 2D HUD 的绘制与命中：篝火页右上火势面板 + 底部按钮行，劈柴页顶部倒计时条 |
| `src/scene/campfire/campHudBridge.ts` | `CampState` → HUD 模型：倒计时文案、按钮可用态、按钮文案 |
| `src/scene/campfire/campHudCanvas.ts` | DOM 2D 上下文适配器；微信 `wx.createCanvas()` 可直接喂 `CampHudCanvas` |

分层口径：**玩法数值只在 `src/game/camp/config.ts`**，**渲染几何数值只在 `src/scene/config.ts`**，两处不互相抄，避免双真值源。

### 一、熄灭倒计时与低焦虑解压曲线

- **实时倒计时**：篝火页右上角火势条上方显示「距离熄灭 MM:SS」，劈柴页顶部同款。数值来自 `estimateFireRemainingSec(state)` 的**前向模拟**（1 秒步长）：阈值分段 + 天气时变之下不存在闭式解，模拟比推导更诚实。**禅意模式返回 `Infinity`，HUD 改显「常燃」。**
- **添柴按钮标秒数**：「添柴 +32s」。标的是**名义值** `CAMP_LIFE.fuelExtensionSec = 32`，不是这次实际多烧的秒数——名义值恒定，玩家才敢形成稳定预期；实际增量另有 `estimateFuelExtensionSec()` 供逻辑使用。
- **基础燃烧 0.55%/s**：平静天气下满火约 **181.8 秒**（≈3 分钟）见底。
- **余烬缓燃**：火势低于 25% 自动进入「余烬缓燃（0.65× 衰减）」，把最慌的那段路程拉长，留出 40 秒以上的补救窗。
- **观火回体力**：营地静止时体力恢复 **1.5×**；木屋阶段 2 再翻一倍（2×）。
- **禅意无压模式**：关闭熄灭判定，火势自回到底线 0.35；劈柴时木材 **100% 转入建材库**（不再堆柴垛），玩家只管听木裂声与堆垛。

### 二、以火养营：木屋三阶建造线

| 阶段 | 名称 | 造价（建材） | 立现效果 | 长期收益 |
| --- | --- | --- | --- | --- |
| 1 | 原木挡风墙 | 12 | 火塘背风面半圈去皮原木栅栏（3 层交错 + 立柱） | 永久降低暴风雪风蚀 **30%** |
| 2 | 暖檐避雪木棚 | 28 | 火塘侧上方斜顶杉木棚（檐口覆雪、外露椽头） | **免疫潮雪衰减**；营地回体力翻倍 |
| 3 | 暖光北欧小木屋 | 60 | 交错原木墙板 + 木门 + 暖黄透光小窗 + 檐下暖灯 | 微信分享名片的**永久主视觉背景** |

- 造价按**本阶独立消耗**（12 / 28 / 60，共 100 建材）。
- 建材来源：柴垛里的富余柴捆或规整方木片 →「存入建材」一键转入建材库。
- **木料分流开关**：劈柴页顶栏有「木材→柴垛 / 木材→建材」开关——默认劈出来的柴进柴垛（能继续烧），切到「木材→建材」则这根柴直接进建材库（去盖房子）。两种玩法随时切换，不锁死。
- 每阶在 `CampfireScene` 里**当场立起**：升起 + 缩放回弹的入场动画由 `update(dt)` 推进（注意：三阶模块的 `update` 必须被场景逐帧调用，否则建筑会永远埋在地下）。

### 三、围炉生活与治愈彩蛋

- **吊壶煮茶 / 烤红薯**：火势 > 45% 时可点铁架上的吊壶或红薯开煮（茶 45 秒、红薯 60 秒）；煮好后饮用获得 **120 秒「暖身慢燃」**（燃烧速率 ×0.6）。
- **雪夜小雪狐**：木屋达到阶段 1 后按固定周期概率出现，蹲在火边打盹（呼吸、耳朵抖动、尾巴慢摆）；轻抚可获得**稀有松脂**（+12% 火势）或**寒橡木段**（+3 建材）。
- 烹煮只在「火彻底灭了」时暂停进度，不会回退；否则 45 秒的茶在火自然衰减下永远煮不好。

### 数值口径（`src/game/camp/config.ts`）

| 常量 | 值 | 含义 |
| --- | --- | --- |
| `burnRatePerSec` | 0.0055 | 基础燃烧速度（满火 ≈ 3 分钟） |
| `fuelRatioPerLog` / `fuelExtensionSec` | 0.176 / 32 | 单根柴的火势增量与名义延寿秒数（两者互为等式，有单测守着） |
| `emberThreshold` / `emberDecayMultiplier` | 0.25 / 0.65 | 余烬阈值与余烬衰减倍率 |
| `stormCycleSec` | 240 | 天气周期（暴风雪与潮雪错峰，都是确定性时间函数） |
| `blizzardErosionPerSec` / `wetSnowDecayPerSec` | 0.0008 / 0.0006 | 暴风雪风蚀 / 潮雪衰减速率 |
| `stage1WindReduction` | 0.3 | 挡风墙永久削掉的风蚀比例 |
| `restRecoveryMultiplier` / `cabinStage2RecoveryMultiplier` | 1.5 / 2 | 观火回体力倍率 / 木棚阶段再翻倍 |
| `warmBuffDurationSec` / `warmBuffBurnMultiplier` | 120 / 0.6 | 暖身慢燃 Buff 的时长与燃烧倍率 |
| `brewFireThreshold` | 0.45 | 煮茶 / 烤红薯的最低火势 |
| `foxSpawnChance` / `foxStaySec` | 0.35 / 45 | 雪狐出现概率与停留时长 |

### 验收命令

```bash
pnpm test                    # 609 例（game/camp + scene/campfire + scene 几何 + 既有模块）
pnpm run typecheck:all       # 五层 tsc：root / scene / scene:test / wechat / wechat:test
node scripts/verify-camp.mjs # 21 条无头闭环断言：添柴/分流/建造/禅意/煮茶/轻抚/劈柴页回营/营地页分流
```

`verify-camp.mjs` 在无头浏览器里加载**真实的** `CampfireScene` / `ChoppingScene`，用真实指针坐标点 HUD 与 3D 陈设，再把状态变化读回来逐条判定——截图只能证明画面长什么样，证明不了点了真会发生事。

### 画面取证

| 截图 | 内容 |
| --- | --- |
| ![木屋阶段 1 原木挡风墙](docs/campfire-scene-stage1.png) | 阶段 1：半圈原木栅栏；右上倒计时与火势条，底部按钮行 |
| ![木屋阶段 2 暖檐避雪木棚](docs/campfire-scene-stage2.png) | 阶段 2：斜顶杉木棚（檐口覆雪、外露椽头） |
| ![木屋阶段 3 暖光北欧小木屋](docs/campfire-scene-stage3.png) | 阶段 3：原木墙 + 木门 + 暖黄小窗 + 檐灯 |
| ![雪狐访客](docs/campfire-scene-fox.png) | 雪狐蹲在火边打盹（状态行提示「雪狐在访」） |
| ![劈柴页倒计时条](docs/chopping-scene-hud.png) | 劈柴页顶部只留「距熄灭 MM:SS」进度条 +「带着木柴回篝火（+N 根）」按钮（添柴与木材分流只在篝火营地页） |
| ![劈柴页竖屏构图](docs/chopping-scene-portrait.png) | 9:16 竖屏（390×844）：木桩居中偏下，柴垛在右后方完整可见 |

均由 `node scripts/render-camp.mjs`（本机 Chrome 无头 SwiftShader）取帧，**用于回归对照与自检**，不等于真机 GPU 的最终观感。

### 已知边界（如实说明）

- **营地状态目前只在内存里**：仓库有运行壳（`src/app/`）但**没有存档层**，`src/game/camp/` 不碰 `wx.setStorageSync`；宿主需要自己把 `CampState` 序列化落盘。
- **倒计时是 1 秒步长的前向模拟**，窗口切换点会有 ≤1 秒误差；这是为了拿到「阈值分段 + 天气时变」下的正确答案而付出的代价。
- **天气是 240 秒周期的确定性函数**（不是随机数）：玩家能感到「风大要多添柴」，但不会因运气猝死——解压优先于随机性。
- **微信小游戏没有 DOM**：HUD 走纯 2D 上下文（`CampHudCanvas`），宿主传 `wx.createCanvas()` 的离屏画布即可；浏览器预览会自动叠一层 `pointer-events: none` 的画布。两个场景都提供 `handlePointerDown(x, y)`（画布内 CSS 像素），供无 DOM 宿主转发触摸。
- **存档层仍缺**：总装壳只管「跑起来 + 切场景 + 社交上报」，断点续玩（关闭游戏后恢复火势与木屋阶段）需要宿主补 `wx.setStorageSync` 落盘。

## 音频子系统（`src/audio/`）

BGM 与 SFX **双轨管线**：场景层只认 key，路径由 `AUDIO_MANIFEST` 统一映射。

| 文件 | 职责 |
| --- | --- |
| `src/audio/types.ts` | 层间契约：`AudioContextLike` / `AudioContextFactory` / `AudioScheduler` / `AudioManifest` |
| `src/audio/AudioManager.ts` | BGM 双轨交叉淡变、SFX 并发池、暂停/恢复快照、错误自愈、释放 |
| `src/audio/manifest.ts` | 资源清单：2 首 BGM + 7 条 SFX |
| `src/audio/wechat.ts` | 微信小游戏绑定（`wx.createInnerAudioContext` / `wx.onHide` / `wx.onShow`）+ 浏览器调试绑定 |
| `src/audio/scheduler.ts` | 逐帧 / 定时两种调度器 |
| `src/audio/constants.ts` | `DEFAULT_MAX_SFX_CONCURRENCY = 6`、`HARD_MAX_SFX_CONCURRENCY = 6`、`DEFAULT_BGM_FADE_MS = 400` |
| `scripts/generate-audio.mjs` | 资产生成脚本（ElevenLabs 通道 A / 本地程序化通道 B），零第三方依赖 |

### 硬指标

1. **SFX 并发 ≤ 6**：固定 6 个槽位，池满时抢占 `startedAt` 最小（最老）的实例并**原地复用同一个 `InnerAudioContext`**，绝不新建第 7 个；每次播放递增 `playId` 丢弃过期事件。
2. **BGM 400ms 交叉淡变**：新旧双轨等功率互补淡变，总时长严格等于 `fadeMs`（默认 400ms），淡变结束立即 `stop` 旧轨；`computeCrossfadeGains(progress)` 是可单测的纯函数。
3. **前后台生命周期**：`wx.onHide` → `handleAppHide()` 暂停全部并打快照；`wx.onShow` → `handleAppShow()` **只恢复快照中原本在播的条目**。这是微信审核的硬要求（避免后台继续发声被驳回）。
4. **静音与混音**：启动时调用 `wx.setInnerAudioOption({ obeyMuteSwitch: false, mixWithOther: true })`（老基础库缺失时静默跳过）。

### 微信小游戏接入示例

```ts
import { AudioManager } from '../src/audio/AudioManager.ts';
import { AUDIO_MANIFEST } from '../src/audio/manifest.ts';
import { createWechatAudioBindings } from '../src/audio/wechat.ts';
import { createCampfireScene } from '../src/scene/CampfireScene.ts';

// 1) 平台绑定：微信环境用 InnerAudioContext，桌面调试自动退回 HTMLAudioElement。
const bindings = createWechatAudioBindings();

// 2) 音频管理器：并发上限 6、BGM 淡变 400ms。
const audio = new AudioManager({
  manifest: AUDIO_MANIFEST,
  createContext: bindings.createContext,
  scheduler: bindings.scheduler,
  maxSfxConcurrency: 6,
  bgmFadeMs: 400,
  onError: (scope, key, message) => console.warn(`[audio:${scope}] ${key} → ${message}`),
});

// 3) 前后台：进入后台暂停、回到前台恢复。
bindings.bindLifecycle(audio);

// 4) 场景：入场即播篝火 BGM，切场景走 400ms 交叉淡变。
const scene = createCampfireScene({
  audio,
  initialStoredWood: 23,
  onError: (scope, message) => console.warn(`[campfire:${scope}] ${message}`),
});

scene.switchBgm('bgm_snow_chop'); // 400ms 平滑交叉淡变
scene.playSfx('fire_crackle');     // 并发池内的短音效

// 5) 主循环：微信小游戏用 requestAnimationFrame 驱动。
function frame(): void {
  scene.update(1 / 60);
  requestAnimationFrame(frame);
}
frame();
```

> 仓库**没有 vite/rollup 依赖**（工具链零新增依赖是硬约束），但打包链路已经建好：`pnpm run build:wechat` 用 `tsc` 出 CommonJS，再把 three 的 ESM 定式转译成 `miniprogram_npm/three/index.js`（上游 `three.cjs` 是 631 字节的废弃垫片，真机会抛 `SyntaxError`，不能直接用）。上面这段示例就是 `src/app/wechatBoot.ts` 的实际做法。

### 音频资产：ElevenLabs 双通道

`scripts/generate-audio.mjs` 提供两个通道：

```bash
# 通道 A：调用 ElevenLabs 生成（需要 API key；Music 另需付费套餐）
export ELEVENLABS_API_KEY=...        # 或写入 ~/.dsh/secrets/elevenlabs.key
node scripts/generate-audio.mjs --channel=elevenlabs
node scripts/generate-audio.mjs --channel=elevenlabs --only=bgm   # 只重做 BGM，省额度

# 通道 B：本地程序化合成（无 key 也能跑通整条管线）
node scripts/generate-audio.mjs --channel=placeholder

# 只对磁盘上已有文件重新做响度归一化，不调用 API、不消耗额度
node scripts/generate-audio.mjs --normalize-only
```

- 通道 A 按官方文档调用 `POST https://api.elevenlabs.io/v1/music`（`model_id: music_v2_5`、`music_length_ms`、`force_instrumental`）与 `POST https://api.elevenlabs.io/v1/sound-generation`（`model_id: eleven_text_to_sound_v3`、`prompt_influence`）；key 只从 `ELEVENLABS_API_KEY` 或 `~/.dsh/secrets/elevenlabs.key` 读取，**不写入仓库**。
- **无缝循环两条路径**：Music API 没有 `loop` 参数，脚本自行做尾部/头部 2s 交叉淡化拼回；Sound Effects API 支持 `loop: true`（仅 PCM/WAV），返回素材本身就是首尾匹配的循环，此时**不再交叉淡化**——实测交叉淡化会把本已匹配的接缝弄出断点（接缝比 0.20 → 1.76）。两条路径都用 `measureLoopContinuity` 校验接缝跳变 / 曲内最大相邻跳变之比（<1 即无缝）。
- **响度归一化**：ElevenLabs 不做归一化，原始输出峰值跨度可达 45dB（本次 `chop_hit` 峰值 0.005 vs `log_drop` 0.863）。脚本对每个产物跑两遍归一化（`loudnorm=I=-18:TP=-1.5` + 按实测峰值的增益 + `alimiter`），使峰值统一在 -1dBFS 附近；RMS 差异保留，由 `src/audio/manifest.ts` 的逐条 `volume` 补偿（实测值记录在 `assets/audio/manifest.json` 的 `stats` 字段）。
- 通道 B 用纯 Node + 系统 `ffmpeg` 合成**首尾严格对齐的无缝循环**（camp 为暖 pad、chop 为拨弦），供无 key 时跑通管线。
- 产物清单见 `assets/audio/manifest.json`（key / 路径 / 时长 / 来源 / 字节数 / sha256 / 归一化增益 / 实测电平）；脚本结束时会核对清单与磁盘文件是否一一对应，磁盘有而清单没有的文件会自动补录并告警，不会静默不一致。

> **当前状态（如实说明）**：9 个文件全部为 ElevenLabs 真实产物——7 条 SFX（`eleven_text_to_sound_v3`）+ 2 首 BGM（Sound Effects `loop: true` 原生无缝循环音床，因 Music API 付费墙自动降级），均已做响度归一化，实测接缝比 0.48 / 0.189（<1 即无缝）。升级 ElevenLabs 订阅后执行 `--channel=elevenlabs --only=bgm` 即可换成 Music API 的完整编曲。

### 微信包体与 CDN 建议

主包上限 4MB。当前音频合计约 680KB（7 条真实 SFX 约 80KB + 2 首真实 BGM 约 600KB；若换成 Music API 完整编曲预计每首 1~3MB），建议：

- BGM 走 CDN + `wx.downloadFile` 缓存到 `wx.env.USER_DATA_PATH`，`InnerAudioContext.src` 指向本地缓存路径；
- SFX 短促、体积小，随主包发布；
- 换路径只需改 `src/audio/manifest.ts` 的 `src` 字段，调用方无需改动。

## 微信社交与商业化（`src/wechat/`）

主域侧的微信能力**全部收口在这一层**：场景层只 import `src/wechat/index.ts`，不直接摸 `wx.*`。
这样 Web 预览、单测、微信真机共用同一份装配代码，上层不需要写任何 `if (isWechat)`。

| 文件 | 职责 |
| --- | --- |
| `src/wechat/platform.ts` | 微信能力子集声明（全部字段可选）+ 时钟/存储/视口抽象，Node 与真机可互换 |
| `src/wechat/cloudStorage.ts` | `wx.setUserCloudStorage` 上报：只升不降、3s 节流窗口、失败指数退避重试 |
| `src/wechat/rankModel.ts` | 好友数据消毒与排序（竞赛排名 1,1,3）、分页、时长文案 |
| `src/wechat/rankLayout.ts` | 排行榜排版与**命中区域**纯函数（渲染与点击共用同一套几何） |
| `src/wechat/rankPainter.ts` | 排行榜绘制（自绘圆角路径，不用 `ctx.roundRect`） |
| `src/wechat/openDataDomain.ts` | **开放数据域**运行时：收消息、拉好友、作画到 `sharedCanvas` |
| `src/wechat/rankPanel.ts` | 主域弹窗：把 `sharedCanvas` 贴到叠层 Canvas、把点击换算成翻页/关闭 |
| `src/wechat/rewardedAd.ts` | 激励视频广告：入口判定、每日次数、冷却、`onClose` 发奖 |
| `src/wechat/share.ts` | 分享卡自绘 + `wx.shareAppMessage` |
| `src/wechat/index.ts` | 门面 `createSocialLayer()`，四个子系统各自降级 |

### 社交排行与分享

1. **主域上报**：`social.report(bestSec, splits)` 写两个 key——`ranxin_best_sec`（守夜秒数）与 `ranxin_splits`（劈柴总数）。值一律存十进制字符串，**只升不降**；3 秒窗口内的多次调用合并成一次请求，失败按 1.5s/3s 指数退避重试两次，重试耗尽保持脏快照、下次上报自动补发。切后台 / 退前台调 `social.flush()` 强制冲掉。
2. **好友守夜榜在子域画**：`getFriendCloudStorage` 只能在开放数据域调用，所以榜单是一个独立子域包（`game.json` 里用 `openDataContext` 指向它），入口**顶层**调用 `createOpenDataDomain({ api: wx })`——`wx.onMessage` 只有一次注册机会，晚了就收不到主域第一条消息。子域把每页画到 `wx.getSharedCanvas()`，主域 `social.render()` 把这张画布原样铺到叠层 Canvas 上（**不缩放**，缩放会露底缝）。
3. **弹窗交互**：点面板外自动关闭（比逼玩家找 × 更顺手），滑动与点击用 12px 容差区分；旋屏后主域只发 `ranxin:rank:layout`，子域自持页码与数据、不重新拉取。
4. **分享**：`social.share.share({ bestSec, splits, stage })` **自绘** 500×400 的 2D 卡片（篝火 / 柴垛两套场景文案），导出临时图当 `imageUrl`。不走截屏的原因有两条：启用开放域后 `canvas.toTempFilePath` 的产物只能用于分享/相册类接口；WebGL 默认 `preserveDrawingBuffer: false`，截屏常得到空白图。标题里的引导语「来燃薪替我守一会儿」由 `buildShareTitle` **预留额度**，不会因正文过长被切掉半句。

> **容量上限**：`setUserCloudStorage` 每用户每游戏最多 128 个 key-value、每项 key+value ≤ 1KB。当前只占 2 个 key，远未触顶。

### 克制型激励广告

**不做插屏，不做弹窗。** 广告只在两种「玩家已经走投无路」的时刻，以轻提示入口出现：

| 触发条件 | 奖励 | 文案 |
| --- | --- | --- |
| 火势 ≤ 22%（`FIRE_LOW_RATIO`） | 松脂引燃复燃 | 松脂引燃 / 最后一簇火苗… |
| 体力 < 24 **且** 柴垛存量 ≤ 1 | 体力回满 + 护火松脂 | 体力补给 / 柴垛见底了… |

两种条件**互斥**（复燃优先），所以界面上最多只有一个广告入口；条件不满足时 `evaluate()` 返回 `visible: false`，UI 上不该出现任何广告痕迹。

硬约束：

1. **每日 5 次上限**（`AD_DAILY_LIMIT`）+ **35 秒冷却**（`AD_COOLDOWN_MS`），跨日按本地时区换日重置（用 `getFullYear/getMonth/getDate` 而非 `toISOString`，否则东八区要到早八点才跨日）。
2. **`onClose(res)` 是唯一发奖入口**，且必须 `res.isEnded === true`。基础库 < 2.1.0 拿不到 res（回调无参数）、或拿了但 `isEnded` 是 truthy 非布尔（如 `1`），**一律按未看完处理**。
3. **中途关闭不计数，但落冷却**——不奖励，也不让玩家靠反复关闭刷入口。
4. 发奖**先持久化再回调**：`onGrant` 抛错也不会丢奖励（`pending` 事务已落 `wx.setStorageSync`）。
5. `show()` 失败不落冷却（避免网络抖一下就锁 35 秒）：先 `load()` 重试，再延迟 3s 最后试一次。
6. 广告实例是小游戏**全局单例**，`dispose()` 只解引用、不调 `destroy()`；`onClose/onLoad/onError` 只在创建时注册一次（重复注册会多次回调）。

### 门面用法

```ts
import { createSocialLayer, shouldOfferReward } from './src/wechat/index.ts';

const social = createSocialLayer({
  overlayCanvas,            // 主域 2D 叠层（贴好友榜）
  adUnitId: 'adunit-xxxx',  // 省略则广告入口恒不可见
  onReward: (kind) => game.grant(kind),   // kind: 'relight' | 'stamina'
  onPanelClose: () => game.resume(),
});

// 每帧
social.render();                      // true 表示这一帧被好友榜占用
social.touchStart(x, y);              // true 表示被吃掉，别再传给劈柴

// 战绩变化时（内部节流 + 只升不降）
void social.report(bestSec, splits);

// 火势 / 体力变化时
const entry = social.ad.evaluate({ fireRatio, stamina, woodStack });
if (shouldOfferReward(entry)) {
  void social.ad.watch(entry.kind);
}

// 玩家点分享
void social.share.share({ bestSec, splits, stage: 'campfire' });
```

### 已知边界（如实说明）

- **子域包已随仓库提供**：本层提供 `createOpenDataDomain()`，子域入口 `minigame/openDataContext/index.js`、`openDataContext` 目录与 `project.config.json` 都已就位（见「双场景总装壳与运行壳」一节）。**AppID 仍是 `touristappid` 占位**，真机接入要换成自己的 AppID。
- **真机未回归**：所有验证都是 Node 侧单测、tsc 与无头 Chrome（SwiftShader）近似。SharedCanvas 贴图、头像加载、广告拉起必须在微信开发者工具与真机上验证；头像在开放域里只依赖 `onload/onerror`（子域没有可靠定时器），图迟迟不来就一直显示占位圆。
- **分享卡的上限**：卡片是自绘的，不含玩家头像（开放域图片无法直接用于主域 2D 画布之外的地方），如需带头像要在主域另行下载绘制。

### 验收命令

```bash
npm run typecheck:wechat        # 源码 tsc（lib 只有 ES2022，无 DOM —— 证明不碰宿主 API）
npm run typecheck:wechat:test   # 含单测的 tsc
node --test src/wechat/*.test.ts  # 223 例
```

## 双场景总装壳与运行壳（`src/app/` + `minigame/`）

一句话：**把五个各自独立、只能被验收脚本驱动的模块库，装成一个能真玩、能双场景来回切、能上报分享、能发到微信小游戏的完整闭环。**

### 模块地图

| 文件 | 职责 |
| --- | --- |
| `src/app/SceneManager.ts` | 双场景总控：唯一共享 `WebGLRenderer`、唯一 `CampState`、场景切换（淡出→清理→淡入）、回营带柴、社交 HUD 注入、广告奖励发放 |
| `src/app/GameApp.ts` | 应用外壳：持有 `AudioManager` / `SocialLayer` / `SceneManager`，跑帧循环，响应 `resize` / `onHide` / `onShow` |
| `src/app/wechatBoot.ts` | 微信小游戏启动：主屏 `wx.createCanvas()`（WebGL）+ HUD 画布 + 社交浮层画布，触摸转发，`wx.onHide/onShow` 绑音频 |
| `src/app/SceneManager.test.ts` | 端到端单测：篝火 ⇄ 劈柴全链路 + 来回切 5 次无泄漏 |
| `src/main.ts` + `index.html` | 浏览器试玩入口（三层画布：3D / HUD / 社交浮层） |
| `minigame/game.js` `game.json` `project.config.json` | 微信主域启动入口、竖屏与 `openDataContext` 声明、AppID 占位 |
| `minigame/openDataContext/index.js` | 开放数据域入口，复用 `src/wechat/openDataDomain.ts` 驱动好友守夜榜 |

### 为什么两个场景不能挂同一棵场景图

`src/scene/purity.ts` 的 `FORBIDDEN_SCENE_KEYWORDS` 含 `campfire` / `flame` / `ember` / `篝火` 等；`ChoppingScene` 的任何节点或材质名命中即算污染。所以两个场景各自持有一棵 `THREE.Scene`，**只共享同一个 `WebGLRenderer`**（微信小游戏只有一个主屏 Canvas）。切换 = 销毁旧场景（保留 renderer）+ 新建另一棵场景。

### 切换与转场

- 转场是**纯 WebGL 的黑幕淡变**：独立 `Scene` + `OrthographicCamera` + 半透明 `MeshBasicMaterial`，`renderer.autoClear = false` 叠加渲染，**不依赖 DOM**，微信端同样可用。
- 「去劈柴」→ 淡出（0.45s）→ 销毁营地场景 → 建劈柴场景 → `checkPurity()` 纯净校验 → `crossfadeBgm('bgm_snow_chop')` → 淡入。
- 「带着木柴回篝火（+N 根）」→ 淡出 → 销毁劈柴场景 → **先把木柴垛数量回退到进劈柴前的基线再建营地场景**（柴垛立即就位）→ 建完再把 N 根补回 → 场景检测到柴垛变多 → **逐根落垛动画 + `log_drop` 音效**。

### 社交层接入点

营地 HUD 的**左上角**独立一行（不改现有 8 颗底部按钮与右上角火势面板）：

| 入口 | 行为 |
| --- | --- |
| 好友守夜榜 | 打开 `SocialLayer` 的开放数据域面板（独立于 HUD 的浮层画布，因为场景每帧 `clearRect` HUD 画布） |
| 分享名片 | 拉起分享；**阶段 3 木屋解锁后自动携带「暖光北欧小木屋」主视觉文案**（`ShareCardModel.subtitle`） |
| 看视频领松脂 | 火势低位（`fireRatio <= 0.22`）时才出现；看完（`isEnded === true`）发放松脂并顺带补火 |

### 验收命令

```bash
pnpm run typecheck:app        # 总装壳 tsc（lib 带 DOM，因为要建 WebGLRenderer）
pnpm run typecheck:app:test   # 含端到端单测的 tsc
node --test "src/app/*.test.ts"   # 4 例：全链路 / 广告入口显隐 / 切 5 次无泄漏 / 纯净度违规
pnpm run dev                  # 浏览器试玩：http://127.0.0.1:<port>/
pnpm run build                # Web 产物到 dist-web/
pnpm run verify:app           # 无头 Chrome 实测双场景切换
pnpm run build:wechat        # 微信工程产物到 minigame/
```
