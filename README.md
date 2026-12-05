# 燃薪 Emberwood

微信小游戏《燃薪》的核心玩法库。当前已落地 `src/game/meshSlicer.ts`：**木桩平面切割、柴根判定与金字塔码垛**的纯 TypeScript 实现，零 DOM 依赖，可直接在微信小游戏运行时与 Node 单测环境复用。

## 快速开始

```bash
pnpm install             # 装开发工具链 + 渲染层依赖（typescript / @types/node / three / @types/three）
pnpm test                # node:test 单元测试（Node 22.6+ 原生类型剥离）
pnpm run typecheck       # 核心层 tsc --noEmit
pnpm run typecheck:scene # 渲染层 tsc（独立 tsconfig，带 DOM lib）
pnpm run typecheck:all   # 两层一起跑
```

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

*初始构图：左侧根瘤大木桩（圆木 + 两块预劈木片）、木屑池、地面散落柴根，右侧 5→4→3→2→1 交错金字塔柴垛；背景为林间空地与树冠斑驳光影。*

### 模块地图

| 文件 | 职责 |
| --- | --- |
| `src/scene/ChoppingScene.ts` | 门面：renderer / camera / OrbitControls / 场景装配 / HUD / 纯净自检 / 销毁 |
| `src/scene/chopping.ts` | 核心闭环：射线拾取、导引线、落斧动画、薄片转镜头、多木留桩、成根落草、入垛 |
| `src/scene/config.ts` | 全场景唯一数值来源（无 import 的纯数据），改数值只动这里 |
| `src/scene/types.ts` | 层间接口契约（`PbrTextureSet` / `MaterialLibrary` / `EnvironmentResult` / `PileStacker` / `StumpPiece` / `ChoppingScene`） |
| `src/scene/textures.ts` | KTX2 加载管线 + 纯 TS 程序化贴图兜底（树皮 / 年轮 / 丝状心材 / 土壤 / 树冠 cookie） |
| `src/scene/materials.ts` | 三套木料 PBR 材质（树皮 / 年轮 / 丝状心材）+ 地面 / 木屑 / 落叶 / 树冠 |
| `src/scene/environment.ts` | 林间空地、森林环带、木屑池、地面散落柴根、三灯（sun / hemi / canopy spot）+ RoomEnvironment PMREM |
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

### 场景纯净红线

`ChoppingScene` **不出现篝火**：`FORBIDDEN_SCENE_KEYWORDS`（含 `campfire` / `bonfire` / `flame` / `篝火` …）由 `checkPurity()` 递归扫描整棵场景图的节点名与材质名，任何命中都会回调 `onPurityViolation`；`src/scene/purity.test.ts` 覆盖命中、大小写、递归深度、循环引用等场景。

### 已知边界（如实说明）

- **摄影测量烘焙资产不在仓库内**：本仓实现的是「KTX2 加载管线 + 程序化兜底 + 完整 PBR 通道」，Blender 高模烘焙的二进制资产需按上表命名放入 `assets/ktx2/` 才会被采用（`usingBakedKtx2` 变为 true）。当前画面为程序化贴图 + 低模森林，**尚未达到摄影测量级观感**。
- 树冠/树干为低模几何 + 平滑着色，轮廓仍是程式化；`materials.ts` 的树冠与森林色板为占位色。
- `meshSlicer` 自带的 `metrics.volumeRatio` 是多面体近似（实测误差约 1%），场景层的就绪判定改用 `math/volume.ts` 的精确有符号体积。

### 验收命令

```bash
pnpm test                # 核心层 42 例 + 渲染层 math/purity 105 例
pnpm run typecheck:all   # 两层 tsc 零错误
```

### Step 2 衔接约定（已实现）

初始圆木生成器已落地为 `src/scene/logGeometry.ts`：

1. 输出同一个 `MeshData`：三个材质组按 `BARK → END_GRAIN → HEARTWOOD` 顺序连续覆盖全部顶点。
2. 树干为闭合圆柱网格，侧面起伏归 `BARK`、上下端面归 `END_GRAIN`、树心纵向切片归 `HEARTWOOD`。
3. 每根原木携带 `weakSpotAngle`（顺纹弱点方位角，弧度）与松脂/心材标记，供 `evaluateWeakSpotAlignment` 使用。
4. 切后摆放直接用 `SliceResult.pieceCentroid` / `remainderCentroid` 定位，无需重新遍历顶点。
