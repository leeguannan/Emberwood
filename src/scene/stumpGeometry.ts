/**
 * Emberwood（燃薪）· 程序化根瘤大木桩 MeshData
 *
 * 输出的 MeshData 严格符合 meshSlicer 的契约：
 *   · 三个连续 group，材质下标固定为 MATERIAL_GROUP.BARK(0) / END_GRAIN(1) / HEARTWOOD(2)
 *   · group 的 start/count 均为顶点索引，count 是 3 的倍数（整三角形）
 *   · HEARTWOOD 组初始为空（真正的劈裂剖面由 meshSlicer 的 addFanCap 写入）
 */

import {
  MATERIAL_GROUP,
  type MaterialGroupIndex,
  type MeshData,
  type MeshGroupRange,
} from '../game/meshSlicer.ts';

import { STUMP } from './config.ts';

/** 程序化细节的固定随机种子（保证每次生成完全一致）。 */
const STUMP_SEED = 90210;

/** 侧面树皮起伏的确定性噪声（周期为 2π，水平方向可无缝平铺）。 */
function barkNoise(angle: number, y: number): number {
  return (
    0.5 * Math.sin(angle * 3 + y * 4.1) +
    0.32 * Math.sin(angle * 7 - y * 2.7) +
    0.18 * Math.sin(angle * 13 + y * 9.3)
  );
}

/** 顶面心材起伏噪声。 */
function topNoise(angle: number, radius: number): number {
  return (
    0.5 * Math.sin(angle * 2 + radius * 5.3) +
    0.3 * Math.sin(angle * 5 - radius * 8.1) +
    0.2 * Math.sin(radius * 17.0 + angle)
  );
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

interface Burl {
  readonly angle: number;
  readonly y: number;
  readonly radius: number;
  readonly amplitude: number;
}

interface TopBurl {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly amplitude: number;
}

/** 顶点累加器：按材质分组输出连续 group。 */
class MeshAccumulator {
  readonly positions: number[] = [];
  readonly normals: number[] = [];
  readonly uvs: number[] = [];
  readonly groups: MeshGroupRange[] = [];

  private readonly normalAccumulator: number[] = [];
  private groupStart = 0;
  private groupOpen = false;
  private groupMaterial: MaterialGroupIndex = MATERIAL_GROUP.BARK;

  get vertexCount(): number {
    return this.positions.length / 3;
  }

  beginGroup(materialIndex: MaterialGroupIndex): void {
    if (this.groupOpen && this.groupMaterial === materialIndex) return;
    if (this.groupOpen) {
      this.groups.push({
        start: this.groupStart,
        count: this.vertexCount - this.groupStart,
        materialIndex: this.groupMaterial,
      });
    }
    this.groupStart = this.vertexCount;
    this.groupMaterial = materialIndex;
    this.groupOpen = true;
  }

  pushVertex(x: number, y: number, z: number, u: number, v: number): number {
    const index = this.vertexCount;
    this.positions.push(x, y, z);
    this.uvs.push(u, v);
    this.normals.push(0, 0, 0);
    this.normalAccumulator.push(0, 0, 0);
    return index;
  }

  pushTriangle(a: number, b: number, c: number): void {
    const p = this.positions;
    const ax = p[a * 3]! - p[b * 3]!;
    const ay = p[a * 3 + 1]! - p[b * 3 + 1]!;
    const az = p[a * 3 + 2]! - p[b * 3 + 2]!;
    const bx = p[c * 3]! - p[a * 3]!;
    const by = p[c * 3 + 1]! - p[a * 3 + 1]!;
    const bz = p[c * 3 + 2]! - p[a * 3 + 2]!;
    // 外向法线 = (b - a) × (c - a)
    const nx = ay * bz - az * by;
    const ny = az * bx - ax * bz;
    const nz = ax * by - ay * bx;
    for (const index of [a, b, c]) {
      this.normalAccumulator[index * 3]! += nx;
      this.normalAccumulator[index * 3 + 1]! += ny;
      this.normalAccumulator[index * 3 + 2]! += nz;
    }
  }

  /** 计算平滑法线并收尾。 */
  finish(): MeshData {
    if (this.groupOpen) {
      this.groups.push({
        start: this.groupStart,
        count: this.vertexCount - this.groupStart,
        materialIndex: this.groupMaterial,
      });
      this.groupOpen = false;
    }
    // 保证材质组顺序固定为 BARK → END_GRAIN → HEARTWOOD，且第三组始终存在（可为空）。
    const order = [
      MATERIAL_GROUP.BARK,
      MATERIAL_GROUP.END_GRAIN,
      MATERIAL_GROUP.HEARTWOOD,
    ] as const;
    const ordered: MeshGroupRange[] = [];
    for (const materialIndex of order) {
      const found = this.groups.find((group) => group.materialIndex === materialIndex);
      if (found) {
        ordered.push(found);
      } else {
        const last = ordered.length > 0 ? ordered[ordered.length - 1]! : { start: 0, count: 0 };
        ordered.push({
          start: last.start + last.count,
          count: 0,
          materialIndex,
        });
      }
    }

    for (let i = 0; i < this.normalAccumulator.length; i += 3) {
      const x = this.normalAccumulator[i]!;
      const y = this.normalAccumulator[i + 1]!;
      const z = this.normalAccumulator[i + 2]!;
      const length = Math.hypot(x, y, z);
      if (length < 1e-9) {
        this.normals[i] = 0;
        this.normals[i + 1] = 1;
        this.normals[i + 2] = 0;
      } else {
        this.normals[i] = x / length;
        this.normals[i + 1] = y / length;
        this.normals[i + 2] = z / length;
      }
    }

    return {
      positions: new Float32Array(this.positions),
      normals: new Float32Array(this.normals),
      uvs: new Float32Array(this.uvs),
      groups: ordered,
    };
  }
}

/** 木桩侧壁基准半径（含顶部倒角）。 */
function profileRadius(y: number): number {
  const bottom = -STUMP.sinkDepth;
  const span = STUMP.height + STUMP.sinkDepth;
  const t = Math.min(1, Math.max(0, (y - bottom) / span));
  let radius = STUMP.radius + (STUMP.topRadius - STUMP.radius) * t;
  const bevelStart = STUMP.height - STUMP.topBevel;
  if (y > bevelStart) {
    const k = Math.min(1, (y - bevelStart) / STUMP.topBevel);
    radius = STUMP.topRadius - STUMP.topBevel * (1 - k);
  }
  return radius;
}

/** 生成根瘤大木桩的 MeshData。 */
export function createStumpMeshData(): MeshData {
  const random = mulberry32(STUMP_SEED);
  const segments = STUMP.radialSegments;
  const rings = STUMP.heightSegments;

  /* --- 侧面树皮瘤 --------------------------------------------------- */
  const sideBurls: Burl[] = [];
  for (let i = 0; i < STUMP.burlCount; i++) {
    const angle = random() * Math.PI * 2;
    const y = STUMP.burlBand.min + random() * (STUMP.burlBand.max - STUMP.burlBand.min);
    sideBurls.push({
      angle,
      y,
      radius: STUMP.burlRadius * (0.6 + random() * 0.8),
      amplitude: STUMP.burlRadius * (0.5 + random() * 0.7),
    });
  }

  /* --- 顶面心材瘤 --------------------------------------------------- */
  const topBurls: TopBurl[] = [];
  const topRadiusBase = STUMP.topRadius;
  for (let i = 0; i < STUMP.burlCount; i++) {
    const angle = random() * Math.PI * 2;
    const radius = topRadiusBase * (0.25 + random() * 0.68);
    topBurls.push({
      x: Math.cos(angle) * radius,
      z: Math.sin(angle) * radius,
      radius: STUMP.burlRadius * (0.7 + random() * 0.9),
      amplitude: 0.035 + random() * 0.03,
    });
  }

  const accumulator = new MeshAccumulator();

  /* --- 侧壁 + 埋入地面的底面（BARK 组） -------------------------------- */
  accumulator.beginGroup(MATERIAL_GROUP.BARK);
  const sideStart = accumulator.vertexCount;

  const ringY: number[] = [];
  for (let j = 0; j <= rings; j++) {
    const t = j / rings;
    ringY.push(-STUMP.sinkDepth + (STUMP.height + STUMP.sinkDepth) * t);
  }

  const sideRadius: number[][] = [];
  for (let j = 0; j <= rings; j++) {
    const y = ringY[j]!;
    const row: number[] = [];
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      const base = profileRadius(y);
      let radius = base * (1 + STUMP.barkRelief * barkNoise(angle, y));
      for (const burl of sideBurls) {
        let delta = angle - burl.angle;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        const arc = delta * base;
        const dy = y - burl.y;
        const sigma = burl.radius * 0.72;
        const falloff = Math.exp(-(arc * arc + dy * dy) / (2 * sigma * sigma));
        radius += burl.amplitude * falloff;
      }
      row.push(Math.max(0.05, radius));
    }
    sideRadius.push(row);
  }

  const sideIndex: number[][] = [];
  for (let j = 0; j <= rings; j++) {
    const row: number[] = [];
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      const radius = sideRadius[j]![i]!;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const y = ringY[j]!;
      row.push(accumulator.pushVertex(x, y, z, i / segments, j / rings));
    }
    sideIndex.push(row);
  }

  for (let j = 0; j < rings; j++) {
    for (let i = 0; i < segments; i++) {
      const next = (i + 1) % segments;
      const a = sideIndex[j]![i]!;
      const b = sideIndex[j + 1]![i]!;
      const c = sideIndex[j]![next]!;
      const d = sideIndex[j + 1]![next]!;
      accumulator.pushTriangle(a, b, c);
      accumulator.pushTriangle(c, b, d);
    }
  }

  // 底面（埋入土下，法线朝下）
  const bottomY = -STUMP.sinkDepth;
  const bottomCenter = accumulator.pushVertex(0, bottomY, 0, 0.5, 0.5);
  const bottomRing: number[] = [];
  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    const radius = sideRadius[0]![i]!;
    bottomRing.push(
      accumulator.pushVertex(
        Math.cos(angle) * radius,
        bottomY,
        Math.sin(angle) * radius,
        0.5 + Math.cos(angle) * 0.5,
        0.5 + Math.sin(angle) * 0.5,
      ),
    );
  }
  for (let i = 0; i < segments; i++) {
    const next = (i + 1) % segments;
    accumulator.pushTriangle(bottomCenter, bottomRing[i]!, bottomRing[next]!);
  }
  void sideStart;

  /* --- 顶面（END_GRAIN 组） ------------------------------------------ */
  accumulator.beginGroup(MATERIAL_GROUP.END_GRAIN);

  const topRings = 14;
  const topCenter = accumulator.pushVertex(0, STUMP.height, 0, 0.5, 0.5);
  const topIndex: number[][] = [];
  for (let j = 1; j <= topRings; j++) {
    const t = j / topRings;
    const row: number[] = [];
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      const radius = topRadiusBase * t;
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      let y = STUMP.height + STUMP.barkRelief * 0.6 * topNoise(angle, radius);
      for (const burl of topBurls) {
        const dx = x - burl.x;
        const dz = z - burl.z;
        const distance = Math.hypot(dx, dz);
        const falloff = Math.exp(-(distance * distance) / (2 * burl.radius * burl.radius * 0.55));
        y += burl.amplitude * falloff;
      }
      row.push(
        accumulator.pushVertex(x, y, z, 0.5 + x * 0.5, 0.5 + z * 0.5),
      );
    }
    topIndex.push(row);
  }

  for (let i = 0; i < segments; i++) {
    const next = (i + 1) % segments;
    accumulator.pushTriangle(topCenter, topIndex[0]![next]!, topIndex[0]![i]!);
  }
  for (let j = 0; j < topRings - 1; j++) {
    for (let i = 0; i < segments; i++) {
      const next = (i + 1) % segments;
      const a = topIndex[j]![i]!;
      const b = topIndex[j]![next]!;
      const c = topIndex[j + 1]![i]!;
      const d = topIndex[j + 1]![next]!;
      accumulator.pushTriangle(a, b, c);
      accumulator.pushTriangle(b, d, c);
    }
  }

  return accumulator.finish();
}
