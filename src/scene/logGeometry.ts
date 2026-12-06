/**
 * Emberwood（燃薪）· 待劈圆木程序化几何
 *
 * 用途：在根瘤大木桩上摆一块可劈的圆木。圆木是「可切割实体」，
 * 因此这里直接产出 `src/game/meshSlicer.ts` 的 `MeshData`（纯 TS，零 DOM），
 * 由劈砍模块用 `sliceLogMeshByPlane` 真正劈开，保留劈裂后的真实几何体。
 *
 * 材质分组严格遵循 `MATERIAL_GROUP`：
 *   Group 0 = BARK       （树皮侧壁）
 *   Group 1 = END_GRAIN  （上下端面年轮）
 *   Group 2 = HEARTWOOD  （劈开后由 meshSlicer 写入的丝状心材切面）
 *
 * 局部坐标：圆木底面位于 y = 0，中心在 x = z = 0；半径取 `LOG.radius`。
 */

import type { MeshData } from '../game/meshSlicer.ts';
import { MATERIAL_GROUP } from '../game/meshSlicer.ts';

import { LOG } from './config.ts';
import { MeshBuilder } from './meshBuilder.ts';

/* -------------------------------------------------------------------------- */
/* 确定性噪声（树皮起伏）                                                       */
/* -------------------------------------------------------------------------- */

function hash2(x: number, y: number): number {
  const s = Math.sin(x * 127.1 + y * 311.7) * 43758.5453123;
  return s - Math.floor(s);
}

function smoothstep(t: number): number {
  return t * t * (3 - 2 * t);
}

function valueNoise(x: number, y: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = smoothstep(x - xi);
  const yf = smoothstep(y - yi);
  const n00 = hash2(xi, yi);
  const n10 = hash2(xi + 1, yi);
  const n01 = hash2(xi, yi + 1);
  const n11 = hash2(xi + 1, yi + 1);
  const a = n00 + (n10 - n00) * xf;
  const b = n01 + (n11 - n01) * xf;
  return a + (b - a) * yf;
}

function fbm(x: number, y: number): number {
  let sum = 0;
  let amplitude = 0.5;
  let frequency = 1;
  for (let octave = 0; octave < 4; octave += 1) {
    sum += valueNoise(x * frequency, y * frequency) * amplitude;
    frequency *= 2.03;
    amplitude *= 0.5;
  }
  return sum;
}

/* -------------------------------------------------------------------------- */
/* 圆木                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 生成待劈圆木的 MeshData。
 *
 * 侧壁带树皮起伏（`LOG.barkRelief`），上下端面为年轮（END_GRAIN），
 * 几何闭合以保证 `sliceLogMeshByPlane` 能正确封盖。
 */
export function createLogMeshData(
  radius: number = LOG.radius,
  height: number = LOG.height,
): MeshData {
  const radial = LOG.radialSegments;
  const vertical = LOG.heightSegments;
  const builder = new MeshBuilder();

  /* --- 侧壁：BARK --- */
  builder.beginGroup(MATERIAL_GROUP.BARK);
  const wallGrid: number[][] = [];
  for (let j = 0; j <= vertical; j += 1) {
    const row: number[] = [];
    const v = j / vertical;
    const y = v * height;
    for (let i = 0; i <= radial; i += 1) {
      const u = i / radial;
      const theta = u * Math.PI * 2;
      const cx = Math.cos(theta);
      const cz = Math.sin(theta);
      const bump = fbm(cx * 5.5 + 11.3, cz * 5.5 + y * 9.1) - 0.5;
      // 上下两端环不做树皮起伏：它们必须与端面外环严格重合，圆木才是水密的。
      // 水密是 sliceLogMeshByPlane 能把切面闭合成环、正确封盖心材切面的前提；
      // 一旦两端环与端面外环错位，切面环就永远闭不上，劈出来的半片会「透」，
      // 只剩悬空薄饼与一条黑色竖条。
      const taper = Math.sin(Math.PI * v);
      const r = radius + bump * LOG.barkRelief * taper;
      row.push(builder.addVertex(r * cx, y, r * cz, cx, 0, cz, u, v));
    }
    wallGrid.push(row);
  }
  for (let j = 0; j < vertical; j += 1) {
    const lower = wallGrid[j];
    const upper = wallGrid[j + 1];
    if (!lower || !upper) continue;
    for (let i = 0; i < radial; i += 1) {
      const a = lower[i];
      const b = lower[i + 1];
      const c = upper[i + 1];
      const d = upper[i];
      if (a === undefined || b === undefined || c === undefined || d === undefined) continue;
      builder.addTriangle(a, d, c);
      builder.addTriangle(a, c, b);
    }
  }
  builder.endGroup();

  /* --- 端面：END_GRAIN（顶面朝上，底面朝下） --- */
  builder.beginGroup(MATERIAL_GROUP.END_GRAIN);
  addEndGrainCap(builder, radius, height, 1);
  addEndGrainCap(builder, radius, 0, -1);
  builder.endGroup();

  /* --- 丝状心材组：初始为空，切面由 meshSlicer 写入 --- */
  builder.beginGroup(MATERIAL_GROUP.HEARTWOOD);
  builder.endGroup();

  return builder.build();
}

/**
 * 年轮端面：以中心扇形 + 同心环展开，UV 映射到 [0,1] 方格正中央，
 * 让 endGrain 贴图的年轮同心结构正对圆心。
 */
function addEndGrainCap(
  builder: MeshBuilder,
  radius: number,
  y: number,
  facing: 1 | -1,
): void {
  const radial = LOG.radialSegments;
  const rings = LOG.endGrainRings;
  const center = builder.addVertex(0, y, 0, 0, facing, 0, 0.5, 0.5);
  const grid: number[][] = [];
  for (let r = 1; r <= rings; r += 1) {
    const row: number[] = [];
    const t = r / rings;
    const ringRadius = t * radius;
    for (let i = 0; i <= radial; i += 1) {
      const theta = (i / radial) * Math.PI * 2;
      const cx = Math.cos(theta);
      const cz = Math.sin(theta);
      // 端面略有起伏，避免完全平整的镜面；起伏在最外圈收敛到 0，
      // 因此最外圈半径恰为 radius，与侧壁端部环完全重合（保证圆木水密）。
      const bump = (fbm(cx * 3.1 + 5.7, cz * 3.1 + y * 4.3) - 0.5) * radius * 0.06 * (1 - t);
      const x = (ringRadius + bump) * cx;
      const z = (ringRadius + bump) * cz;
      row.push(
        builder.addVertex(
          x,
          y,
          z,
          0,
          facing,
          0,
          0.5 + x / (2 * radius),
          0.5 + z / (2 * radius),
        ),
      );
    }
    grid.push(row);
  }

  for (let i = 0; i < radial; i += 1) {
    const b = grid[0]?.[i];
    const c = grid[0]?.[i + 1];
    if (b === undefined || c === undefined) continue;
    // 端面绕序：+Y 俯视时 (cos θ, sin θ) 随 θ 增大为顺时针，
    // 故朝 +Y 的扇形必须按 θ 递减取序 (center, c, b)，朝 -Y 则取 (center, b, c)。
    if (facing > 0) builder.addTriangle(center, c, b);
    else builder.addTriangle(center, b, c);
  }

  for (let r = 0; r < grid.length - 1; r += 1) {
    const inner = grid[r];
    const outer = grid[r + 1];
    if (!inner || !outer) continue;
    for (let i = 0; i < radial; i += 1) {
      const a = inner[i];
      const b = inner[i + 1];
      const c = outer[i + 1];
      const d = outer[i];
      if (a === undefined || b === undefined || c === undefined || d === undefined) continue;
      if (facing > 0) {
        builder.addTriangle(a, b, c);
        builder.addTriangle(a, c, d);
      } else {
        builder.addTriangle(a, c, b);
        builder.addTriangle(a, d, c);
      }
    }
  }
}
