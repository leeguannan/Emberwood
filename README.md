# 燃薪 Emberwood

微信小游戏《燃薪》的核心玩法库。当前已落地 `src/game/meshSlicer.ts`：**木桩平面切割、柴根判定与金字塔码垛**的纯 TypeScript 实现，零 DOM 依赖，可直接在微信小游戏运行时与 Node 单测环境复用。

## 快速开始

```bash
pnpm install          # 只装开发工具链（typescript + @types/node）
pnpm test             # node:test 单元测试（Node 22.6+ 原生类型剥离）
pnpm run typecheck    # tsc --noEmit
```

仓库根的 `package.json` / `tsconfig.json` 只承载开发工具链，不参与微信小游戏的运行时分包。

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

## Step 2 衔接约定（待实现）

初始圆木生成器尚未实现，进入 Step 2 时按以下契约补充，避免与现有切割模块不兼容：

1. 输出同一个 `MeshData`：三个材质组按 `BARK → END_GRAIN → HEARTWOOD` 顺序连续覆盖全部顶点。
2. 树干为闭合圆柱/圆台网格，侧面起伏归 `BARK`、上下端面归 `END_GRAIN`、树心纵向切片归 `HEARTWOOD`。
3. 每根原木携带 `weakSpotAngle`（顺纹弱点方位角，弧度）与松脂/心材标记，供 `evaluateWeakSpotAlignment` 使用。
4. 切后摆放直接用 `SliceResult.pieceCentroid` / `remainderCentroid` 定位，无需重新遍历顶点。
