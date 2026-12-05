/**
 * Emberwood（燃薪）· 劈成根的木柴几何
 *
 * 根 = 圆木被纵向劈成四分之一后的木条：
 *   · 两面是原来的树皮（沿宽度方向的两片弧面被劈平后仍是外皮）
 *   · 两面是新劈出的丝状心材切面
 *   · 上下是年轮端面
 *
 * 局部坐标约定与全场景一致：
 *   本地 +Y = 木纤维长轴（竖直）、本地 -X = 薄轴、本地 +Z = 宽轴、质心在原点。
 * 因此「沿长轴卧平」= `setFromAxisAngle(X 轴, -PI/2)`（见 `pile.ts` 的 FLAT_QUATERNION）。
 */

import type { MeshData } from '../game/meshSlicer.ts';
import { MATERIAL_GROUP } from '../game/meshSlicer.ts';

import { MeshBuilder } from './meshBuilder.ts';

interface SectionPoint {
  readonly x: number;
  readonly z: number;
}

/** 断面八边形：两片树皮面 + 两片心材切面 + 四个倒角。 */
function buildCrossSection(width: number, thickness: number): SectionPoint[] {
  const halfW = width / 2;
  const halfT = thickness / 2;
  const chamfer = Math.min(width, thickness) * 0.18;
  return [
    { x: -halfT + chamfer, z: -halfW },
    { x: halfT - chamfer, z: -halfW },
    { x: halfT, z: -halfW + chamfer },
    { x: halfT, z: halfW - chamfer },
    { x: halfT - chamfer, z: halfW },
    { x: -halfT + chamfer, z: halfW },
    { x: -halfT, z: halfW - chamfer },
    { x: -halfT, z: -halfW + chamfer },
  ];
}

/**
 * 生成一根劈成根的木柴。
 *
 * @param width 宽轴尺寸（m，沿本地 Z）
 * @param thickness 薄轴尺寸（m，沿本地 X）
 * @param height 纤维长度（m，沿本地 Y）
 * @param taper 顶部收分比例（0..1），让根部略呈锥形
 */
export function createRootMeshData(
  width: number,
  thickness: number,
  height: number,
  taper = 0.12,
): MeshData {
  const builder = new MeshBuilder();
  const section = buildCrossSection(width, thickness);
  const halfHeight = height / 2;
  const uvScale = Math.max(width, thickness);

  /* --- 侧面：树皮面（边 0 / 边 4） --- */
  builder.beginGroup(MATERIAL_GROUP.BARK);
  for (const edge of [0, 4]) {
    addSideBand(builder, section, edge, halfHeight, taper, uvScale);
  }
  builder.endGroup();

  /* --- 侧面：心材切面与倒角（边 1/2/3/5/6/7） --- */
  builder.beginGroup(MATERIAL_GROUP.HEARTWOOD);
  for (const edge of [1, 2, 3, 5, 6, 7]) {
    addSideBand(builder, section, edge, halfHeight, taper, uvScale);
  }
  builder.endGroup();

  /* --- 上下端面：年轮 --- */
  builder.beginGroup(MATERIAL_GROUP.END_GRAIN);
  for (const level of [0, 1]) {
    const y = level === 0 ? -halfHeight : halfHeight;
    const facing: 1 | -1 = level === 0 ? -1 : 1;
    const shrink = level === 0 ? 1 : 1 - taper;
    const center = builder.addVertex(0, y, 0, 0, facing, 0, 0.5, 0.5);
    const ring: number[] = [];
    for (const point of section) {
      const px = point.x * shrink;
      const pz = point.z * shrink;
      ring.push(
        builder.addVertex(
          px,
          y,
          pz,
          0,
          facing,
          0,
          0.5 + px / (2 * uvScale),
          0.5 + pz / (2 * uvScale),
        ),
      );
    }
    for (let i = 0; i < section.length; i += 1) {
      const b = ring[i];
      const c = ring[(i + 1) % section.length];
      if (b === undefined || c === undefined) continue;
      // 端面法线朝外（+Y 顶面 / -Y 底面），缠绕方向与法线保持一致。
      if (facing > 0) builder.addTriangle(center, c, b);
      else builder.addTriangle(center, b, c);
    }
  }
  builder.endGroup();

  return builder.build();
}

/**
 * 追加一条侧带（一个断面边对应的立面）。
 *
 * 每条边独占四个顶点（不与邻边共用），避免倒角处的法线/UV 被相邻面覆盖。
 */
function addSideBand(
  builder: MeshBuilder,
  section: readonly SectionPoint[],
  edge: number,
  halfHeight: number,
  taper: number,
  uvScale: number,
): void {
  const start = section[edge];
  const end = section[(edge + 1) % section.length];
  if (!start || !end) return;

  const ex = end.x - start.x;
  const ez = end.z - start.z;
  const length = Math.hypot(ex, ez) || 1;
  // 断面按逆时针排列，外法线 = (ez, -ex)
  const nx = ez / length;
  const nz = -ex / length;

  const uSpan = length / uvScale;
  const vSpan = (halfHeight * 2) / uvScale;

  const bottomStart = builder.addVertex(
    start.x,
    -halfHeight,
    start.z,
    nx,
    0,
    nz,
    0,
    0,
  );
  const bottomEnd = builder.addVertex(
    end.x,
    -halfHeight,
    end.z,
    nx,
    0,
    nz,
    uSpan,
    0,
  );
  const topStart = builder.addVertex(
    start.x * (1 - taper),
    halfHeight,
    start.z * (1 - taper),
    nx,
    0,
    nz,
    0,
    vSpan,
  );
  const topEnd = builder.addVertex(
    end.x * (1 - taper),
    halfHeight,
    end.z * (1 - taper),
    nx,
    0,
    nz,
    uSpan,
    vSpan,
  );

  // 逆时针缠绕：法线朝外（有符号体积为正），否则背面剔除会让整垛木柴消失。
  builder.addQuad(bottomStart, topStart, topEnd, bottomEnd);
}
