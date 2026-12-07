/**
 * Emberwood（燃薪）· 程序化根瘤大木桩 MeshData
 *
 * 输出的 MeshData 严格符合 meshSlicer / meshBuilder 的契约：
 *   · 三个连续 group，材质下标固定为 MATERIAL_GROUP.BARK(0) / END_GRAIN(1) / HEARTWOOD(2)
 *   · 顶点是非索引化展开（每个三角形三个独立顶点），group 的 start/count 为顶点口径，
 *     count 必须是 3 的倍数
 *   · 所有三角形的绕序一致朝外（顶面 +Y、底面 -Y、侧壁径向朝外）
 *   · HEARTWOOD 组初始为空（真正的劈裂剖面由 meshSlicer 的 addFanCap 写入）
 */

import {
  MATERIAL_GROUP,
  type MaterialGroupIndex,
  type MeshData,
} from '../game/meshSlicer.ts';

import { STUMP } from './config.ts';
import { MeshBuilder } from './meshBuilder.ts';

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

/** 桩身顶点：位置 + UV + 累加法线（法线在最后统一归一化）。 */
interface StumpVertex {
  x: number;
  y: number;
  z: number;
  u: number;
  v: number;
  nx: number;
  ny: number;
  nz: number;
}

/**
 * 树皮瘤在桩顶附近的振幅收敛起点（相对桩顶高度的比例）。
 *
 * 树皮瘤会把侧壁顶环的轮廓向外撑大，而顶面年轮圆盘的最外环是**另一个来源**：
 * 两者一旦对不上，桩顶就会裂开一道环形大缝，高俯角下从缝里直接看穿草地。
 * 所以所有树皮瘤的贡献必须在桩顶前平滑收敛到 0，让顶环轮廓只由桩身剖面决定。
 */
const BURL_TOP_FADE_START = 0.72;

/** 桩顶附近树皮瘤振幅的平滑衰减：y 越接近桩顶，贡献越小，到桩顶时严格为 0。 */
function burlTopFade(y: number): number {
  const start = STUMP.height * BURL_TOP_FADE_START;
  if (y <= start) return 1;
  if (y >= STUMP.height) return 0;
  const t = (STUMP.height - y) / (STUMP.height - start);
  return t * t * (3 - 2 * t);
}

/** 把 0..1 的比例映射成 smoothstep（两端一阶导为 0，过渡不打折）。 */
function smoothstep01(value: number): number {
  const t = Math.min(1, Math.max(0, value));
  return t * t * (3 - 2 * t);
}

/** 木桩侧壁基准半径（含顶部倒角与根部外扩）。 */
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
  // 根部外扩：靠近地面时桩身略微张开，像被树根撑开的老树桩。
  const flare = Math.max(0, 1 - (y - bottom) / 0.16);
  radius += flare * flare * STUMP.radius * 0.16;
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
    // burlBand 是**归一化**区间（0.08~0.62），必须乘 STUMP.height 换算成米。
    // 直接当米用会让树皮瘤长到 y=0.62m —— 高出 0.5m 的桩顶，
    // 既撑歪侧壁顶环，也让桩顶轮廓与顶面年轮圆盘对不上。
    const band = STUMP.burlBand.min + random() * (STUMP.burlBand.max - STUMP.burlBand.min);
    const y = band * STUMP.height;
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

  /* --- 顶点池 ------------------------------------------------------- */
  const vertices: StumpVertex[] = [];
  const pushVertex = (x: number, y: number, z: number, u: number, v: number): number => {
    vertices.push({ x, y, z, u, v, nx: 0, ny: 0, nz: 0 });
    return vertices.length - 1;
  };

  /* --- 侧壁（BARK 组） ---------------------------------------------- */
  const ringY: number[] = [];
  for (let j = 0; j <= rings; j++) {
    const t = j / rings;
    ringY.push(-STUMP.sinkDepth + (STUMP.height + STUMP.sinkDepth) * t);
  }

  // 树皮贴图的平铺密度与待劈圆木保持一致，避免大桩身上纹理被拉成条纹。
  // 树皮贴图重复次数：木桩周长比圆木大得多，重复太少会把树皮的节疤
  // 放大成大块黑斑（看着像奶牛），这里按周长加密。
  const barkURepeat = 4.6;
  const barkVRepeat = 2.1;

  const sideIndex: number[][] = [];
  for (let j = 0; j <= rings; j++) {
    const y = ringY[j]!;
    const row: number[] = [];
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      const base = profileRadius(y);
      let radius = base * (1 + STUMP.barkRelief * barkNoise(angle, y));
      // 接近桩顶时平滑衰减树皮瘤的贡献，让顶环轮廓回到纯桩身剖面。
      const fade = burlTopFade(y);
      for (const burl of sideBurls) {
        let delta = angle - burl.angle;
        while (delta > Math.PI) delta -= Math.PI * 2;
        while (delta < -Math.PI) delta += Math.PI * 2;
        const arc = delta * base;
        const dy = y - burl.y;
        const sigma = burl.radius * 0.72;
        const falloff = Math.exp(-(arc * arc + dy * dy) / (2 * sigma * sigma));
        radius += burl.amplitude * falloff * fade;
      }
      const x = Math.cos(angle) * Math.max(0.05, radius);
      const z = Math.sin(angle) * Math.max(0.05, radius);
      row.push(pushVertex(x, y, z, (i / segments) * barkURepeat, (j / rings) * barkVRepeat));
    }
    sideIndex.push(row);
  }

  /* --- 埋入地面的底面（BARK 组，法线朝下） ---------------------------- */
  const bottomY = -STUMP.sinkDepth;
  const bottomCenter = pushVertex(0, bottomY, 0, 0.5, 0.5);
  const bottomRing: number[] = [];
  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    const source = vertices[sideIndex[0]![i]!]!;
    bottomRing.push(
      pushVertex(source.x, bottomY, source.z, 0.5 + Math.cos(angle) * 0.5, 0.5 + Math.sin(angle) * 0.5),
    );
  }

  /* --- 顶面（END_GRAIN 组，法线朝上） -------------------------------- */
  const topRings = 14;
  const topCenter = pushVertex(0, STUMP.height, 0, 0.5, 0.5);
  const topIndex: number[][] = [];
  // 顶面最外圈必须与侧壁最顶环**共用同一条轮廓**，否则桩顶会裂开一道环形大缝
  // （高俯角下从缝里直接看穿草地）。做法：取侧壁最顶环每个角度的顶点，
  // 顶面按同一角度做径向插值，最外圈 t=1 时逐位落回源顶点坐标。
  const rimVertices = sideIndex[rings]!.map((index) => vertices[index]!);
  // 边缘起伏在靠近外圈时平滑收敛到 0：最外圈必须严格落在 STUMP.height，
  // 才能与侧壁最顶环共面闭合。
  const topEdgeBand = 0.35;
  for (let j = 1; j <= topRings; j++) {
    const t = j / topRings;
    const row: number[] = [];
    for (let i = 0; i < segments; i++) {
      const angle = (i / segments) * Math.PI * 2;
      const rim = rimVertices[i]!;
      // 径向插值：t=1 时 x/z 与侧壁顶环顶点逐位相同。
      const x = rim.x * t;
      const z = rim.z * t;
      const radius = Math.hypot(x, z);
      // 中心区域（要放圆木与两片预劈半片）保持平整，边缘才允许起伏，
      // 否则木桩顶面会顶穿待劈原木，出现穿模。
      const flatten = Math.min(1, radius / (topRadiusBase * 0.55));
      const edgeFade = smoothstep01((1 - t) / topEdgeBand);
      let y = STUMP.height;
      if (edgeFade > 0) {
        y += STUMP.barkRelief * 0.6 * topNoise(angle, radius) * flatten * edgeFade;
        for (const burl of topBurls) {
          const dx = x - burl.x;
          const dz = z - burl.z;
          const distance = Math.hypot(dx, dz);
          const falloff = Math.exp(-(distance * distance) / (2 * burl.radius * burl.radius * 0.55));
          y += burl.amplitude * falloff * flatten * edgeFade;
        }
      }
      // 顶面 UV 与圆木端面同一套映射（把整张年轮贴图铺满圆盘），
      // 否则木桩顶面只会取到贴图中心的一小块，年轮被拉成宽波浪带。
      row.push(
        pushVertex(x, y, z, 0.5 + x / (2 * topRadiusBase), 0.5 + z / (2 * topRadiusBase)),
      );
    }
    topIndex.push(row);
  }

  /* --- 三角形表（绕序全部朝外） -------------------------------------- */
  const barkTriangles: number[][] = [];
  for (let j = 0; j < rings; j++) {
    const lower = sideIndex[j];
    const upper = sideIndex[j + 1];
    if (!lower || !upper) continue;
    for (let i = 0; i < segments; i++) {
      const next = (i + 1) % segments;
      // 侧壁：下(i) → 上(i) → 下(i+1)，外法线径向朝外。
      barkTriangles.push([lower[i]!, upper[i]!, lower[next]!]);
      barkTriangles.push([lower[next]!, upper[i]!, upper[next]!]);
    }
  }
  for (let i = 0; i < segments; i++) {
    const next = (i + 1) % segments;
    // 底面：法线朝下（埋入土里）。
    barkTriangles.push([bottomCenter, bottomRing[i]!, bottomRing[next]!]);
  }

  const endGrainTriangles: number[][] = [];
  for (let i = 0; i < segments; i++) {
    const next = (i + 1) % segments;
    // 顶面绕序：从 +Y 俯视时 (cos θ, sin θ) 随 θ 增大为顺时针，
    // 故朝 +Y 的扇形必须按 θ 递减取序。
    endGrainTriangles.push([topCenter, topIndex[0]![next]!, topIndex[0]![i]!]);
  }
  for (let j = 0; j < topRings - 1; j++) {
    const inner = topIndex[j];
    const outer = topIndex[j + 1];
    if (!inner || !outer) continue;
    for (let i = 0; i < segments; i++) {
      const next = (i + 1) % segments;
      endGrainTriangles.push([inner[i]!, inner[next]!, outer[i]!]);
      endGrainTriangles.push([inner[next]!, outer[next]!, outer[i]!]);
    }
  }

  /* --- 累加外法线（与三角形绕序一致） -------------------------------- */
  for (const triangle of [...barkTriangles, ...endGrainTriangles]) {
    const p0 = vertices[triangle[0]!]!;
    const p1 = vertices[triangle[1]!]!;
    const p2 = vertices[triangle[2]!]!;
    const ux = p1.x - p0.x;
    const uy = p1.y - p0.y;
    const uz = p1.z - p0.z;
    const vx = p2.x - p0.x;
    const vy = p2.y - p0.y;
    const vz = p2.z - p0.z;
    const nx = uy * vz - uz * vy;
    const ny = uz * vx - ux * vz;
    const nz = ux * vy - uy * vx;
    for (const index of triangle) {
      const vertex = vertices[index]!;
      vertex.nx += nx;
      vertex.ny += ny;
      vertex.nz += nz;
    }
  }
  for (const vertex of vertices) {
    const length = Math.hypot(vertex.nx, vertex.ny, vertex.nz);
    if (length < 1e-9) {
      vertex.nx = 0;
      vertex.ny = 1;
      vertex.nz = 0;
    } else {
      vertex.nx /= length;
      vertex.ny /= length;
      vertex.nz /= length;
    }
  }

  /* --- 输出：BARK → END_GRAIN → HEARTWOOD 三个连续 group -------------- */
  const builder = new MeshBuilder();
  const emitGroup = (
    materialIndex: MaterialGroupIndex,
    list: readonly (readonly number[])[],
  ): void => {
    builder.beginGroup(materialIndex);
    for (const triangle of list) {
      const pool: number[] = [];
      for (const index of triangle) {
        const vertex = vertices[index]!;
        pool.push(
          builder.addVertex(
            vertex.x,
            vertex.y,
            vertex.z,
            vertex.nx,
            vertex.ny,
            vertex.nz,
            vertex.u,
            vertex.v,
          ),
        );
      }
      builder.addTriangle(pool[0]!, pool[1]!, pool[2]!);
    }
    builder.endGroup();
  };

  emitGroup(MATERIAL_GROUP.BARK, barkTriangles);
  emitGroup(MATERIAL_GROUP.END_GRAIN, endGrainTriangles);
  emitGroup(MATERIAL_GROUP.HEARTWOOD, []);

  return builder.build();
}
