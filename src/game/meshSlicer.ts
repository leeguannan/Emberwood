/**
 * Emberwood（燃薪）· 木材实时切割与码垛核心
 *
 * 纯 TypeScript 实现，零 DOM / 零渲染引擎依赖，可被微信小游戏运行时与
 * `node:test` 单元测试直接复用。所有长度单位为米（m）；角度默认使用弧度，
 * 名称带 `Deg` 后缀的参数使用角度。
 *
 * 材质分组（与 three.js BufferGeometry.groups 语义一致，start/count 均以顶点计）：
 *   - Group 0 = 外层树皮（bark）
 *   - Group 1 = 上下年轮端面（end grain）
 *   - Group 2 = 纵向新鲜心材内剖面（heartwood，含每次切割新生成的封盖切面）
 *
 * 切割生命周期：
 *   1. 玩家持刀对准木桩正面下刀（planeNormal 指向刀面外侧）；
 *   2. sliceLogMeshByPlane 把网格切成两块：体积较小者为「本刀切下块」（piece），
 *      另一侧留在木桩上（remainder）；两侧切面都以「交线质心 C + 扇形封盖」写入 Group 2；
 *   3. 只有同时满足「体积占比 ≤ pileVolumeThresholdRatio」「最大水平弦长 ≤ 0.47m」
 *      「最小水平跨度 ≤ 0.31m」的紧凑柴根（根）才返回 readyForPile = true；
 *      宽薄木片（片，maxHorizontalSpan > 0.47m）必须返回 false 留在木桩上继续劈；
 *   4. 「要把片劈成根，才转动 90°」：只有 isPieceTooThinAlongNormal 返回 true（切下块
 *      沿刀面法线太薄、水平又太宽，正对薄侧无从下刀）时，镜头层才绕木桩平滑旋转 ±90°
 *      对准宽面；切忌每刀都旋转。
 *
 * 输入约定：
 *   - positions / normals 为每顶点 3 分量、uvs 为每顶点 2 分量的展平数组；
 *   - 三角形按顶点顺序描述，绕序需保证面法线朝外（体积为正）；
 *   - groups 必须从顶点 0 开始连续覆盖全部顶点，且只允许材质组 0/1/2；
 *   - 本模块不修改输入网格，返回全新的网格数据。
 */

export interface Vec2 {
  readonly x: number;
  readonly y: number;
}

export interface Vec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** 三个材质组的固定索引。 */
export const MATERIAL_GROUP = {
  BARK: 0,
  END_GRAIN: 1,
  HEARTWOOD: 2,
} as const;

export type MaterialGroupIndex = (typeof MATERIAL_GROUP)[keyof typeof MATERIAL_GROUP];

export interface MeshGroupRange {
  /** 起始顶点索引（以顶点计，不是字节/浮点偏移）。 */
  readonly start: number;
  /** 顶点数量（3 的倍数）。 */
  readonly count: number;
  readonly materialIndex: MaterialGroupIndex;
}

export interface MeshData {
  readonly positions: ArrayLike<number>;
  readonly normals: ArrayLike<number>;
  readonly uvs: ArrayLike<number>;
  readonly groups: readonly MeshGroupRange[];
}

/** 成根判定上限：水平最大弦长（米）。 */
export const PILE_MAX_HORIZONTAL_SPAN = 0.47;
/** 成根判定上限：水平最小跨度（米）。 */
export const PILE_MAX_MIN_HORIZONTAL_SPAN = 0.31;
/** 「薄片」判定：沿刀面法线厚度下限（米）。 */
export const MIN_CUT_THICKNESS = 0.29;
/** 「薄片」判定：水平弦长 / 厚度 的宽厚比下限。 */
export const THIN_PIECE_ASPECT_RATIO = 1.32;
/** 命中顺纹弱点时省下的体力占比（0.55 = 55%）。 */
export const WEAK_SPOT_STAMINA_SAVED_RATIO = 0.55;
/** 命中顺纹弱点时掉落的松脂火绒数量。 */
export const WEAK_SPOT_RESIN_TINDER_DROPS = 1;
/** 木柴横放交错堆叠时，每层相对柴径的高度（等边三角形嵌槽，√3/2）。 */
export const STACK_LAYER_HEIGHT = Math.sqrt(3) / 2;

const PLANE_EPS = 1e-6;
const AREA_EPS = 1e-12;
const MERGE_EPS = 1e-9;
const LOOP_KEY_QUANTUM = 1e-5;

/* -------------------------------------------------------------------------- */
/* 基础向量工具                                                                */
/* -------------------------------------------------------------------------- */

function v3(x: number, y: number, z: number): Vec3 {
  return { x, y, z };
}

function add(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x + b.x, y: a.y + b.y, z: a.z + b.z };
}

function sub(a: Vec3, b: Vec3): Vec3 {
  return { x: a.x - b.x, y: a.y - b.y, z: a.z - b.z };
}

function scale(a: Vec3, s: number): Vec3 {
  return { x: a.x * s, y: a.y * s, z: a.z * s };
}

function dot(a: Vec3, b: Vec3): number {
  return a.x * b.x + a.y * b.y + a.z * b.z;
}

function cross(a: Vec3, b: Vec3): Vec3 {
  return {
    x: a.y * b.z - a.z * b.y,
    y: a.z * b.x - a.x * b.z,
    z: a.x * b.y - a.y * b.x,
  };
}

function length(a: Vec3): number {
  return Math.hypot(a.x, a.y, a.z);
}

/** 单位化；零向量返回零向量，避免 NaN 污染几何数据。 */
function normalize(a: Vec3): Vec3 {
  const len = length(a);
  if (len < MERGE_EPS) return v3(0, 0, 0);
  return v3(a.x / len, a.y / len, a.z / len);
}

function normalizeOrThrow(a: Vec3, label: string): Vec3 {
  const len = length(a);
  if (!Number.isFinite(len) || len < MERGE_EPS) {
    throw new Error(`${label} 不能为零向量或包含非法数值`);
  }
  return v3(a.x / len, a.y / len, a.z / len);
}

function lerpV3(a: Vec3, b: Vec3, t: number): Vec3 {
  return {
    x: a.x + (b.x - a.x) * t,
    y: a.y + (b.y - a.y) * t,
    z: a.z + (b.z - a.z) * t,
  };
}

function distance(a: Vec3, b: Vec3): number {
  return Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);
}

function triangleArea(a: Vec3, b: Vec3, c: Vec3): number {
  return length(cross(sub(b, a), sub(c, a))) * 0.5;
}

/* -------------------------------------------------------------------------- */
/* 网格读取与校验                                                              */
/* -------------------------------------------------------------------------- */

interface SplitVertex {
  readonly p: Vec3;
  readonly n: Vec3;
  readonly uv: Vec2;
}

interface TriangleData {
  readonly material: MaterialGroupIndex;
  readonly a: SplitVertex;
  readonly b: SplitVertex;
  readonly c: SplitVertex;
}

function assertValidMesh(mesh: MeshData): void {
  const vertexCount = mesh.positions.length / 3;
  if (!Number.isInteger(vertexCount) || vertexCount === 0) {
    throw new Error('MeshData.positions 必须包含至少一个完整三角形');
  }
  if (vertexCount % 3 !== 0) {
    throw new Error('MeshData.positions 必须由完整三角形（顶点数 3 的倍数）组成');
  }
  if (mesh.normals.length !== mesh.positions.length) {
    throw new Error('MeshData.normals 长度必须与 positions 一致');
  }
  if (mesh.uvs.length !== vertexCount * 2) {
    throw new Error('MeshData.uvs 长度必须为顶点数 × 2');
  }
  if (!mesh.groups || mesh.groups.length === 0) {
    throw new Error('MeshData.groups 不能为空，且必须覆盖材质组 0/1/2');
  }

  let cursor = 0;
  for (const group of mesh.groups) {
    if (!Number.isInteger(group.start) || !Number.isInteger(group.count)) {
      throw new Error('MeshData.groups.start/count 必须为整数');
    }
    if (group.start !== cursor) {
      throw new Error(
        `MeshData.groups 必须从 0 开始连续覆盖全部顶点（期望起点 ${cursor}，实际 ${group.start}）`,
      );
    }
    if (group.start % 3 !== 0 || group.count % 3 !== 0) {
      throw new Error('MeshData.groups.start/count 必须以顶点计且为 3 的倍数');
    }
    if (group.materialIndex !== 0 && group.materialIndex !== 1 && group.materialIndex !== 2) {
      throw new Error(`MeshData.groups.materialIndex 只能是 0/1/2，实际为 ${group.materialIndex}`);
    }
    cursor += group.count;
  }
  if (cursor !== vertexCount) {
    throw new Error('MeshData.groups 未覆盖全部顶点（存在未分组三角形）');
  }
}

function readMeshTriangles(mesh: MeshData): TriangleData[] {
  assertValidMesh(mesh);

  const positions = mesh.positions;
  const normals = mesh.normals;
  const uvs = mesh.uvs;

  const vertexAt = (index: number): SplitVertex => {
    const i3 = index * 3;
    const i2 = index * 2;
    return {
      p: v3(positions[i3], positions[i3 + 1], positions[i3 + 2]),
      n: v3(normals[i3], normals[i3 + 1], normals[i3 + 2]),
      uv: { x: uvs[i2], y: uvs[i2 + 1] },
    };
  };

  const triangles: TriangleData[] = [];
  for (const group of mesh.groups) {
    const triangleCount = group.count / 3;
    for (let t = 0; t < triangleCount; t += 1) {
      const base = group.start + t * 3;
      triangles.push({
        material: group.materialIndex,
        a: vertexAt(base),
        b: vertexAt(base + 1),
        c: vertexAt(base + 2),
      });
    }
  }
  return triangles;
}

function collectVertices(mesh: MeshData): Vec3[] {
  const vertices: Vec3[] = [];
  const positions = mesh.positions;
  for (let i = 0; i + 2 < positions.length; i += 3) {
    vertices.push(v3(positions[i], positions[i + 1], positions[i + 2]));
  }
  return vertices;
}

/* -------------------------------------------------------------------------- */
/* 切面正交基：U 水平、V 沿世界 Y（木材纤维方向）                              */
/* -------------------------------------------------------------------------- */

interface CutPlaneBasis {
  readonly u: Vec3;
  readonly v: Vec3;
}

/**
 * 构造切面正交基。
 * u 取世界 Y 与刀面法线的叉积（落在水平面内）；v = n × u，正常情况下与世界 Y 重合，
 * 即木纹纤维方向。刀面接近水平（横切端面）时 v 退化为切面内水平方向——此时纤维
 * 垂直于切面，无法在切面内保留纤维方向，属几何必然。
 */
function cutPlaneBasis(n: Vec3): CutPlaneBasis {
  const worldY = v3(0, 1, 0);
  let u = cross(worldY, n);
  if (length(u) < 1e-6) {
    u = cross(v3(1, 0, 0), n);
    if (length(u) < 1e-6) u = v3(0, 0, 1);
  }
  const normalizedU = normalize(u);
  const v = normalize(cross(n, normalizedU));
  return { u: normalizedU, v };
}

/* -------------------------------------------------------------------------- */
/* 三角形切分                                                                  */
/* -------------------------------------------------------------------------- */

function signedDistance(p: Vec3, n: Vec3, planePoint: Vec3): number {
  return dot(n, sub(p, planePoint));
}

function lerpVertex(a: SplitVertex, b: SplitVertex, t: number): SplitVertex {
  return {
    p: lerpV3(a.p, b.p, t),
    n: normalize(lerpV3(a.n, b.n, t)),
    uv: {
      x: a.uv.x + (b.uv.x - a.uv.x) * t,
      y: a.uv.y + (b.uv.y - a.uv.y) * t,
    },
  };
}

/** 收集三角形落在某一侧（sign = +1 正面 / -1 反面）的多边形顶点，边界顶点保留在两侧。 */
function collectSideVertices(
  vertices: readonly SplitVertex[],
  distances: readonly number[],
  sign: 1 | -1,
): SplitVertex[] {
  const out: SplitVertex[] = [];
  const inside = (d: number): boolean => (sign > 0 ? d >= -PLANE_EPS : d <= PLANE_EPS);

  for (let i = 0; i < 3; i += 1) {
    const j = (i + 1) % 3;
    const di = distances[i];
    const dj = distances[j];

    if (inside(di)) out.push(vertices[i]);

    const crossesForward = di > PLANE_EPS && dj < -PLANE_EPS;
    const crossesBackward = di < -PLANE_EPS && dj > PLANE_EPS;
    if (crossesForward || crossesBackward) {
      out.push(lerpVertex(vertices[i], vertices[j], di / (di - dj)));
    }
  }
  return dedupeLoopVertices(out);
}

function dedupeLoopVertices(vertices: SplitVertex[]): SplitVertex[] {
  const out: SplitVertex[] = [];
  for (const vertex of vertices) {
    if (out.length === 0 || distance(out[out.length - 1].p, vertex.p) > MERGE_EPS) {
      out.push(vertex);
    }
  }
  while (out.length > 1 && distance(out[0].p, out[out.length - 1].p) <= MERGE_EPS) {
    out.pop();
  }
  return out;
}

/* -------------------------------------------------------------------------- */
/* 交线段与闭环                                                                */
/* -------------------------------------------------------------------------- */

interface CutSegment {
  readonly p: Vec3;
  readonly q: Vec3;
}

/**
 * 求三角形与切面的交线段。
 * 优先使用「跨界边」上的插值交点；只有当交点不足两个（三角形顶点恰好落在切面上）时，
 * 才把平面上的顶点作为补充端点。
 */
function collectCutSegment(
  vertices: readonly SplitVertex[],
  distances: readonly number[],
  planePoint: Vec3,
  n: Vec3,
): CutSegment | null {
  const candidates: Vec3[] = [];

  for (let i = 0; i < 3; i += 1) {
    const j = (i + 1) % 3;
    const di = distances[i];
    const dj = distances[j];
    const crossesForward = di > PLANE_EPS && dj < -PLANE_EPS;
    const crossesBackward = di < -PLANE_EPS && dj > PLANE_EPS;
    if (crossesForward || crossesBackward) {
      candidates.push(lerpV3(vertices[i].p, vertices[j].p, di / (di - dj)));
    }
  }

  if (candidates.length < 2) {
    for (let i = 0; i < 3; i += 1) {
      if (Math.abs(distances[i]) <= PLANE_EPS) candidates.push(vertices[i].p);
    }
  }

  const unique: Vec3[] = [];
  for (const p of candidates) {
    if (!unique.some((q) => distance(p, q) <= MERGE_EPS)) unique.push(p);
  }
  if (unique.length < 2) return null;

  let best: CutSegment | null = null;
  let bestDistance = -1;
  for (let i = 0; i < unique.length; i += 1) {
    for (let j = i + 1; j < unique.length; j += 1) {
      const d = distance(unique[i], unique[j]);
      if (d > bestDistance) {
        bestDistance = d;
        // 统一方向：从较小距离值的端点指向较大距离值端点，便于闭环一致性。
        best =
          signedDistance(unique[i], n, planePoint) <= signedDistance(unique[j], n, planePoint)
            ? { p: unique[i], q: unique[j] }
            : { p: unique[j], q: unique[i] };
      }
    }
  }
  return best;
}

function pointKey(p: Vec3): string {
  const q = LOOP_KEY_QUANTUM;
  return `${Math.round(p.x / q)}:${Math.round(p.y / q)}:${Math.round(p.z / q)}`;
}

/**
 * 在非流形分叉点（顶点连接 4 条以上交线）挑选下一条边：
 * 优先选与「进入方向」夹角最小、即最接近直线前进的候选，避免在分叉处拐错弯导致
 * 自交环或把相邻环缝在一起。
 */
function chooseNextSegment(
  candidates: readonly number[],
  segments: readonly CutSegment[],
  points: ReadonlyMap<string, Vec3>,
  currentKey: string,
  incoming: Vec3 | null,
): number {
  const fallback = candidates[0]!;
  if (candidates.length === 1 || incoming === null) return fallback;

  const currentPoint = points.get(currentKey);
  if (!currentPoint) return fallback;

  let bestIndex = fallback;
  let bestScore = -Infinity;
  for (const index of candidates) {
    const segment = segments[index]!;
    const fromKey = pointKey(segment.p);
    const toKey = pointKey(segment.q);
    const otherKey = fromKey === currentKey ? toKey : fromKey;
    const otherPoint = points.get(otherKey);
    if (!otherPoint) continue;

    const direction = normalize(sub(otherPoint, currentPoint));
    if (length(direction) < MERGE_EPS) continue;

    const score = dot(direction, incoming);
    if (score > bestScore) {
      bestScore = score;
      bestIndex = index;
    }
  }

  return bestIndex;
}

/**
 * 把交线段连接成闭合环。
 * 网格为闭合流形时，切面与网格的交一定是一组闭环；开放链（非流形 / 输入破面）
 * 会被安全丢弃，不影响其余环。
 */
function buildCutLoops(segments: readonly CutSegment[]): Vec3[][] {
  if (segments.length === 0) return [];

  const points = new Map<string, Vec3>();
  const adjacency = new Map<string, number[]>();

  const register = (p: Vec3): string => {
    const key = pointKey(p);
    if (!points.has(key)) {
      points.set(key, p);
      adjacency.set(key, []);
    }
    return key;
  };

  segments.forEach((segment, index) => {
    const a = register(segment.p);
    const b = register(segment.q);
    if (a === b) return;
    adjacency.get(a)!.push(index);
    adjacency.get(b)!.push(index);
  });

  const used = new Uint8Array(segments.length);
  const loops: Vec3[][] = [];

  for (let seed = 0; seed < segments.length; seed += 1) {
    if (used[seed] === 1) continue;
    used[seed] = 1;

    const startKey = register(segments[seed].p);
    const seedEndKey = pointKey(segments[seed].q);
    let currentKey = seedEndKey;
    const ring: Vec3[] = [points.get(startKey)!, points.get(seedEndKey)!];
    let guard = 0;
    let closed = currentKey === startKey;
    // 进入当前顶点的方向，用于在非流形分叉处优先沿最直的边继续。
    let incoming: Vec3 | null = normalize(sub(points.get(seedEndKey)!, points.get(startKey)!));

    while (!closed && guard <= segments.length) {
      guard += 1;
      const candidates = (adjacency.get(currentKey) ?? []).filter((index) => used[index] === 0);
      if (candidates.length === 0) break;

      const nextIndex = chooseNextSegment(candidates, segments, points, currentKey, incoming);
      used[nextIndex] = 1;
      const segment = segments[nextIndex];
      const fromKey = pointKey(segment.p);
      const toKey = pointKey(segment.q);
      const nextKey = fromKey === currentKey ? toKey : fromKey;

      if (nextKey === startKey) {
        closed = true;
        break;
      }
      const currentPoint = points.get(currentKey)!;
      const nextPoint = points.get(nextKey)!;
      ring.push(nextPoint);
      incoming = normalize(sub(nextPoint, currentPoint));
      currentKey = nextKey;
    }

    if (closed && ring.length >= 3) loops.push(ring);
  }

  return loops;
}

/* -------------------------------------------------------------------------- */
/* 封盖质心与扇形封盖                                                          */
/* -------------------------------------------------------------------------- */

interface LoopInfo {
  readonly ring: Vec3[];
  readonly centroid: Vec3;
  /** 环在切面上的面积（米²）。 */
  readonly area: number;
}

function analyzeLoop(ring: Vec3[], n: Vec3): LoopInfo {
  const basis = cutPlaneBasis(n);
  const origin = ring[0];
  const points2D = ring.map((p) => {
    const d = sub(p, origin);
    return { x: dot(d, basis.u), y: dot(d, basis.v) };
  });

  let sumCross = 0;
  let cx = 0;
  let cy = 0;
  for (let i = 1; i < points2D.length - 1; i += 1) {
    const p0 = points2D[0];
    const p1 = points2D[i];
    const p2 = points2D[i + 1];
    const triCross =
      (p1.x - p0.x) * (p2.y - p0.y) - (p1.y - p0.y) * (p2.x - p0.x);
    sumCross += triCross;
    cx += triCross * (p0.x + p1.x + p2.x);
    cy += triCross * (p0.y + p1.y + p2.y);
  }

  if (Math.abs(sumCross) < AREA_EPS) {
    // 退化环（面积近似为零）：退回顶点平均，仍可用于封盖导向。
    let mean = v3(0, 0, 0);
    for (const p of ring) mean = add(mean, p);
    return { ring, centroid: scale(mean, 1 / ring.length), area: 0 };
  }

  const centroid2D = { x: cx / (3 * sumCross), y: cy / (3 * sumCross) };
  const centroid = add(origin, add(scale(basis.u, centroid2D.x), scale(basis.v, centroid2D.y)));
  return { ring, centroid, area: Math.abs(sumCross) / 2 };
}

function combineLoopCentroids(loops: readonly LoopInfo[], fallback: Vec3): Vec3 {
  const valid = loops.filter((loop) => loop.area > AREA_EPS);
  if (valid.length === 0) {
    if (loops.length === 0) return fallback;
    let mean = v3(0, 0, 0);
    let count = 0;
    for (const loop of loops) {
      for (const p of loop.ring) {
        mean = add(mean, p);
        count += 1;
      }
    }
    return count > 0 ? scale(mean, 1 / count) : fallback;
  }

  let weighted = v3(0, 0, 0);
  let totalArea = 0;
  for (const loop of valid) {
    weighted = add(weighted, scale(loop.centroid, loop.area));
    totalArea += loop.area;
  }
  return scale(weighted, 1 / totalArea);
}

/* -------------------------------------------------------------------------- */
/* 网格构建器                                                                  */
/* -------------------------------------------------------------------------- */

class MeshBuilder {
  private readonly buckets: Map<MaterialGroupIndex, SplitVertex[][]> = new Map([
    [MATERIAL_GROUP.BARK, []],
    [MATERIAL_GROUP.END_GRAIN, []],
    [MATERIAL_GROUP.HEARTWOOD, []],
  ]);

  addTriangle(material: MaterialGroupIndex, a: SplitVertex, b: SplitVertex, c: SplitVertex): void {
    if (triangleArea(a.p, b.p, c.p) < AREA_EPS) return;
    this.buckets.get(material)!.push([a, b, c]);
  }

  /** 以首顶点为扇形中心，三角化凸多边形（保持顶点绕序）。 */
  addPolygon(material: MaterialGroupIndex, polygon: readonly SplitVertex[]): void {
    if (polygon.length < 3) return;
    for (let i = 1; i < polygon.length - 1; i += 1) {
      this.addTriangle(material, polygon[0], polygon[i], polygon[i + 1]);
    }
  }

  build(): MeshData {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const groups: MeshGroupRange[] = [];

    const materials: MaterialGroupIndex[] = [
      MATERIAL_GROUP.BARK,
      MATERIAL_GROUP.END_GRAIN,
      MATERIAL_GROUP.HEARTWOOD,
    ];

    for (const material of materials) {
      const start = positions.length / 3;
      const triangles = this.buckets.get(material)!;
      for (const triangle of triangles) {
        for (const vertex of triangle) {
          positions.push(vertex.p.x, vertex.p.y, vertex.p.z);
          normals.push(vertex.n.x, vertex.n.y, vertex.n.z);
          uvs.push(vertex.uv.x, vertex.uv.y);
        }
      }
      groups.push({ start, count: positions.length / 3 - start, materialIndex: material });
    }

    return { positions, normals, uvs, groups };
  }
}

/** 切面内的二维环点。 */
interface LoopPoint2D {
  readonly x: number;
  readonly y: number;
}

function polygonSignedArea2D(points: readonly LoopPoint2D[]): number {
  let area = 0;
  for (let i = 0; i < points.length; i += 1) {
    const a = points[i]!;
    const b = points[(i + 1) % points.length]!;
    area += a.x * b.y - b.x * a.y;
  }
  return area * 0.5;
}

/** 严格内部判断（点在边界上不算包含，避免耳切把共线点误吞）。 */
function pointInTriangle2D(
  p: LoopPoint2D,
  a: LoopPoint2D,
  b: LoopPoint2D,
  c: LoopPoint2D,
): boolean {
  const d1 = (b.x - a.x) * (p.y - a.y) - (b.y - a.y) * (p.x - a.x);
  const d2 = (c.x - b.x) * (p.y - b.y) - (c.y - b.y) * (p.x - b.x);
  const d3 = (a.x - c.x) * (p.y - c.y) - (a.y - c.y) * (p.x - c.x);
  const hasNegative = d1 < -AREA_EPS || d2 < -AREA_EPS || d3 < -AREA_EPS;
  const hasPositive = d1 > AREA_EPS || d2 > AREA_EPS || d3 > AREA_EPS;
  return !(hasNegative && hasPositive);
}

/**
 * 用耳切（Ear Clipping）三角化切面环，兼容凸环、凹环与弯月形残片。
 *
 * 返回的三角形索引对应传入点数组；统一按逆时针（相对 2D 基 u×v = planeNormal）
 * 方向输出。遇到退化环、自交环或耳切卡死时返回 null，由调用方回退到质心扇形。
 */
function earClipPolygon2D(points: readonly LoopPoint2D[]): Array<[number, number, number]> | null {
  const count = points.length;
  if (count < 3) return null;

  const signedArea = polygonSignedArea2D(points);
  if (Math.abs(signedArea) < AREA_EPS) return null;

  // 统一成逆时针。
  const order: number[] = [];
  for (let i = 0; i < count; i += 1) order.push(signedArea > 0 ? i : count - 1 - i);

  const triangles: Array<[number, number, number]> = [];
  let guard = count * count + 16;

  while (order.length > 3 && guard > 0) {
    guard -= 1;
    let clipped = false;

    for (let i = 0; i < order.length; i += 1) {
      const i0 = order[(i + order.length - 1) % order.length]!;
      const i1 = order[i]!;
      const i2 = order[(i + 1) % order.length]!;
      const a = points[i0]!;
      const b = points[i1]!;
      const c = points[i2]!;

      const crossValue = (b.x - a.x) * (c.y - a.y) - (b.y - a.y) * (c.x - a.x);
      if (crossValue <= AREA_EPS) continue; // 凹角或共线，不是耳

      let containsOther = false;
      for (const index of order) {
        if (index === i0 || index === i1 || index === i2) continue;
        if (pointInTriangle2D(points[index]!, a, b, c)) {
          containsOther = true;
          break;
        }
      }
      if (containsOther) continue;

      triangles.push([i0, i1, i2]);
      order.splice(i, 1);
      clipped = true;
      break;
    }

    if (!clipped) return null; // 卡死：回退扇形
  }

  if (order.length !== 3) return null;
  triangles.push([order[0]!, order[1]!, order[2]!]);

  return triangles.length === count - 2 ? triangles : null;
}

/** 按 outwardNormal 校正绕序后写入封盖三角形。 */
function addOrientedCapTriangle(
  builder: MeshBuilder,
  p: Vec3,
  q: Vec3,
  r: Vec3,
  makeVertex: (point: Vec3) => SplitVertex,
  outwardNormal: Vec3,
): void {
  const faceNormal = cross(sub(q, p), sub(r, p));
  if (dot(faceNormal, outwardNormal) < 0) {
    builder.addTriangle(MATERIAL_GROUP.HEARTWOOD, makeVertex(p), makeVertex(r), makeVertex(q));
  } else {
    builder.addTriangle(MATERIAL_GROUP.HEARTWOOD, makeVertex(p), makeVertex(q), makeVertex(r));
  }
}

/**
 * 用「交线质心 C + 扇形边」封盖切面，写入 Group 2。
 * UV 以 C 为 (0.5, 0.5)：u 轴水平、v 轴沿世界 Y（木材纤维方向）。
 *
 * 三角化优先走耳切，保证弯月形 / L 形 / 带树皮凹陷的非凸残片不会出现扇形翻转；
 * 耳切无法完成时（退化或自交环）回退到质心扇形。
 */
function addFanCap(
  builder: MeshBuilder,
  loop: LoopInfo,
  planeNormal: Vec3,
  outwardNormal: Vec3,
): void {
  if (loop.ring.length < 3) return;

  const basis = cutPlaneBasis(planeNormal);
  const center = loop.centroid;

  const makeVertex = (p: Vec3): SplitVertex => {
    const d = sub(p, center);
    return {
      p,
      n: outwardNormal,
      uv: { x: 0.5 + dot(d, basis.u), y: 0.5 + dot(d, basis.v) },
    };
  };

  const projected = loop.ring.map((p) => {
    const d = sub(p, center);
    return { x: dot(d, basis.u), y: dot(d, basis.v) } satisfies LoopPoint2D;
  });

  const clipped = earClipPolygon2D(projected);
  if (clipped) {
    for (const [i0, i1, i2] of clipped) {
      addOrientedCapTriangle(builder, loop.ring[i0]!, loop.ring[i1]!, loop.ring[i2]!, makeVertex, outwardNormal);
    }
    return;
  }

  // 回退：质心扇形（环近似凸时足够用）。
  const centerVertex = makeVertex(center);
  for (let i = 0; i < loop.ring.length; i += 1) {
    const p = loop.ring[i]!;
    const q = loop.ring[(i + 1) % loop.ring.length]!;
    const a = makeVertex(p);
    const b = makeVertex(q);

    const faceNormal = cross(sub(p, center), sub(q, center));
    if (dot(faceNormal, outwardNormal) < 0) {
      builder.addTriangle(MATERIAL_GROUP.HEARTWOOD, centerVertex, b, a);
    } else {
      builder.addTriangle(MATERIAL_GROUP.HEARTWOOD, centerVertex, a, b);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 体积、尺寸指标                                                              */
/* -------------------------------------------------------------------------- */

function signedVolume(mesh: MeshData): number {
  const p = mesh.positions;
  let volume = 0;
  for (let i = 0; i + 8 < p.length; i += 9) {
    const ax = p[i];
    const ay = p[i + 1];
    const az = p[i + 2];
    const bx = p[i + 3];
    const by = p[i + 4];
    const bz = p[i + 5];
    const cx = p[i + 6];
    const cy = p[i + 7];
    const cz = p[i + 8];
    volume +=
      (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) /
      6;
  }
  return volume;
}

/**
 * 闭合网格的体积质心（世界坐标）。
 * 用原点四面体分解：每个三角形贡献体积 v 与质心 (a+b+c)/4。
 * 网格退化或体积近似为零时返回 fallback。
 */
function meshCentroid(mesh: MeshData, fallback: Vec3): Vec3 {
  const p = mesh.positions;
  let volume = 0;
  let mx = 0;
  let my = 0;
  let mz = 0;

  for (let i = 0; i + 8 < p.length; i += 9) {
    const ax = p[i];
    const ay = p[i + 1];
    const az = p[i + 2];
    const bx = p[i + 3];
    const by = p[i + 4];
    const bz = p[i + 5];
    const cx = p[i + 6];
    const cy = p[i + 7];
    const cz = p[i + 8];

    const tetraVolume =
      (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
    volume += tetraVolume;
    mx += (tetraVolume * (ax + bx + cx)) / 4;
    my += (tetraVolume * (ay + by + cy)) / 4;
    mz += (tetraVolume * (az + bz + cz)) / 4;
  }

  if (Math.abs(volume) < AREA_EPS) return fallback;
  return v3(mx / volume, my / volume, mz / volume);
}

interface HorizontalSpans {
  readonly maxHorizontalSpan: number;
  readonly minHorizontalSpan: number;
}

/**
 * 水平投影凸包的两个特征尺寸：
 *   - maxHorizontalSpan = 凸包直径（任意两顶点水平距离最大值，即“最大水平弦长”）；
 *   - minHorizontalSpan = 凸包最小宽度（各支撑方向投影宽度的最小值，即“最小水平跨度”）。
 * 顶点规模（单根柴几十到几百）下 O(h²) 足够；如后续需要可替换为旋转卡壳。
 */
function horizontalSpans(vertices: readonly Vec3[]): HorizontalSpans {
  if (vertices.length === 0) return { maxHorizontalSpan: 0, minHorizontalSpan: 0 };

  const points = vertices.map((p) => ({ x: p.x, y: p.z }));
  const hull = convexHull2D(points);
  if (hull.length < 2) return { maxHorizontalSpan: 0, minHorizontalSpan: 0 };
  if (hull.length === 2) {
    return {
      maxHorizontalSpan: Math.hypot(hull[0].x - hull[1].x, hull[0].y - hull[1].y),
      minHorizontalSpan: 0,
    };
  }

  let maxSpan = 0;
  for (let i = 0; i < hull.length; i += 1) {
    for (let j = i + 1; j < hull.length; j += 1) {
      maxSpan = Math.max(maxSpan, Math.hypot(hull[i].x - hull[j].x, hull[i].y - hull[j].y));
    }
  }

  let minSpan = Number.POSITIVE_INFINITY;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const ex = b.x - a.x;
    const ey = b.y - a.y;
    const edgeLength = Math.hypot(ex, ey);
    if (edgeLength < MERGE_EPS) continue;
    let furthest = 0;
    for (const point of hull) {
      const d = Math.abs((point.x - a.x) * ey - (point.y - a.y) * ex) / edgeLength;
      if (d > furthest) furthest = d;
    }
    if (furthest < minSpan) minSpan = furthest;
  }

  return {
    maxHorizontalSpan: maxSpan,
    minHorizontalSpan: Number.isFinite(minSpan) ? minSpan : 0,
  };
}

interface Vec2Like {
  x: number;
  y: number;
}

/** Andrew 单调链凸包（去共线点）。 */
function convexHull2D(input: readonly Vec2Like[]): Vec2Like[] {
  const points = input.slice().sort((a, b) => (a.x === b.x ? a.y - b.y : a.x - b.x));
  if (points.length <= 2) return points;

  const cross2D = (o: Vec2Like, a: Vec2Like, b: Vec2Like): number =>
    (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);

  const lower: Vec2Like[] = [];
  for (const point of points) {
    while (
      lower.length >= 2 &&
      cross2D(lower[lower.length - 2], lower[lower.length - 1], point) <= 1e-12
    ) {
      lower.pop();
    }
    lower.push(point);
  }

  const upper: Vec2Like[] = [];
  for (let i = points.length - 1; i >= 0; i -= 1) {
    const point = points[i];
    while (
      upper.length >= 2 &&
      cross2D(upper[upper.length - 2], upper[upper.length - 1], point) <= 1e-12
    ) {
      upper.pop();
    }
    upper.push(point);
  }

  lower.pop();
  upper.pop();
  return lower.concat(upper);
}

function thicknessAlongNormals(vertices: readonly Vec3[], n: Vec3): number {
  if (vertices.length === 0) return 0;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  for (const p of vertices) {
    const projection = dot(n, p);
    if (projection < min) min = projection;
    if (projection > max) max = projection;
  }
  return max - min;
}

/* -------------------------------------------------------------------------- */
/* 平面切割主入口                                                              */
/* -------------------------------------------------------------------------- */

export interface SliceMetrics {
  /** 切下块（piece）体积（米³）。 */
  readonly pieceVolume: number;
  /** 留在木桩上的剩余体积（米³）。 */
  readonly remainderVolume: number;
  /** 两侧体积之和（封盖正确时等于原体积，米³）。 */
  readonly totalVolume: number;
  /** 切下块体积占原体积的比例。 */
  readonly volumeRatio: number;
  /** 切下块水平投影凸包的最大弦长（米）。 */
  readonly maxHorizontalSpan: number;
  /** 切下块水平投影凸包的最小宽度（米）。 */
  readonly minHorizontalSpan: number;
  /** 切下块沿刀面法线的厚度（米）。 */
  readonly thicknessAlongNormal: number;
  /** 是否为宽薄「片」（maxHorizontalSpan > 0.47m）。 */
  readonly isSlab: boolean;
}

export interface SliceResult {
  /** 切下块（体积较小的一侧）；为空网格表示本刀没有切下任何实体。 */
  readonly piece: MeshData;
  /** 留在木桩上的一侧。 */
  readonly remainder: MeshData;
  /** piece 位于切面哪一侧：+1 = 沿 planeNormal 正向，-1 = 反向。 */
  readonly pieceSide: 1 | -1;
  /** 归一化后的刀面法线。 */
  readonly planeNormal: Vec3;
  /** 刀面上的参考点。 */
  readonly planePoint: Vec3;
  /** 交线多边形的面积加权质心 C（无交线时退化为 planePoint）。 */
  readonly cutLoopCentroid: Vec3;
  /** 切面交线闭环（世界坐标，每环按顺序排列）。 */
  readonly cutLoops: ReadonlyArray<ReadonlyArray<Vec3>>;
  /** 与切面共面、被原样保留的已有内剖面三角形数量（Case 2 preserved）。 */
  readonly case2PreservedTriangles: number;
  /** 切下块（piece）的体积质心（世界坐标）；piece 为空时退化为 planePoint。 */
  readonly pieceCentroid: Vec3;
  /** 留在木桩一侧的体积质心（世界坐标），供码垛区摆放与镜头追踪使用。 */
  readonly remainderCentroid: Vec3;
  readonly metrics: SliceMetrics;
  /** 「根」才为 true：体积占比受限、紧凑、可脱离木桩进入码垛区。 */
  readonly readyForPile: boolean;
}

/**
 * 切面没有真正穿过实体时的结果：整块原样留在 remainder，piece 为空。
 * 例如刀面贴着木桩端面掠过、或完全落在实体之外——这一刀不产生碎块，
 * 也不应生成封盖（否则会与已有表面重叠闪烁）。
 */
function buildUncutResult(triangles: readonly TriangleData[], n: Vec3, point: Vec3): SliceResult {
  const remainderBuilder = new MeshBuilder();
  let case2PreservedTriangles = 0;

  for (const triangle of triangles) {
    remainderBuilder.addTriangle(triangle.material, triangle.a, triangle.b, triangle.c);
    const da = signedDistance(triangle.a.p, n, point);
    const db = signedDistance(triangle.b.p, n, point);
    const dc = signedDistance(triangle.c.p, n, point);
    if (
      Math.abs(da) <= PLANE_EPS &&
      Math.abs(db) <= PLANE_EPS &&
      Math.abs(dc) <= PLANE_EPS
    ) {
      case2PreservedTriangles += 1;
    }
  }

  const remainder = remainderBuilder.build();
  const piece = new MeshBuilder().build();
  const remaining = Math.abs(signedVolume(remainder));

  return {
    piece,
    remainder,
    pieceSide: 1,
    planeNormal: n,
    planePoint: point,
    cutLoopCentroid: point,
    cutLoops: [],
    case2PreservedTriangles,
    pieceCentroid: point,
    remainderCentroid: meshCentroid(remainder, point),
    metrics: {
      pieceVolume: 0,
      remainderVolume: remaining,
      totalVolume: remaining,
      volumeRatio: 0,
      maxHorizontalSpan: 0,
      minHorizontalSpan: 0,
      thicknessAlongNormal: 0,
      isSlab: false,
    },
    readyForPile: false,
  };
}

/**
 * 用平面切割木桩网格。
 *
 * @param meshData 待切割的闭合网格（含树皮 / 年轮端面 / 心材三组）。
 * @param planeNormal 刀面法线（指向刀面外侧），内部会单位化。
 * @param planePoint 刀面上的任意参考点。
 * @param pileVolumeThresholdRatio 成根允许的最大体积占比，取值 (0, 1]。
 * @throws 网格分组/属性非法、法线为零向量、阈值越界时抛错。
 */
export function sliceLogMeshByPlane(
  meshData: MeshData,
  planeNormal: Vec3,
  planePoint: Vec3,
  pileVolumeThresholdRatio: number,
): SliceResult {
  if (
    !Number.isFinite(pileVolumeThresholdRatio) ||
    pileVolumeThresholdRatio <= 0 ||
    pileVolumeThresholdRatio > 1
  ) {
    throw new RangeError('pileVolumeThresholdRatio 必须位于 (0, 1] 区间内');
  }

  const n = normalizeOrThrow(planeNormal, 'planeNormal');
  const point: Vec3 = v3(planePoint.x, planePoint.y, planePoint.z);
  const triangles = readMeshTriangles(meshData);

  // 先判断切面是否真的穿过实体：若没有任何三角形跨过切面，说明这一刀只是贴着
  // 外表面或完全落在实体之外，不应切下任何东西，也不应生成封盖。
  // 这条短路同时避免了「共面三角形只归一侧」造成的单侧缺面。
  const hasCrossing = triangles.some((triangle) => {
    const da = signedDistance(triangle.a.p, n, point);
    const db = signedDistance(triangle.b.p, n, point);
    const dc = signedDistance(triangle.c.p, n, point);
    const hasPositive = da > PLANE_EPS || db > PLANE_EPS || dc > PLANE_EPS;
    const hasNegative = da < -PLANE_EPS || db < -PLANE_EPS || dc < -PLANE_EPS;
    return hasPositive && hasNegative;
  });

  if (!hasCrossing) {
    return buildUncutResult(triangles, n, point);
  }

  const front = new MeshBuilder();
  const back = new MeshBuilder();
  const segments: CutSegment[] = [];
  let case2PreservedTriangles = 0;

  for (const triangle of triangles) {
    const vertices = [triangle.a, triangle.b, triangle.c];
    const distances = vertices.map((vertex) => signedDistance(vertex.p, n, point));

    const allFront = distances[0] >= -PLANE_EPS && distances[1] >= -PLANE_EPS && distances[2] >= -PLANE_EPS;
    const allBack = distances[0] <= PLANE_EPS && distances[1] <= PLANE_EPS && distances[2] <= PLANE_EPS;

    // Case 2：三角形整体落在切面上——已有内剖面（Group 2）或退化共面片。
    // 顶点都在切面上时，非退化三角形的面法线必然平行于 n（±n），因此按朝向归属：
    // 法线朝 -n 说明实体位于 +n 侧（front），朝 +n 说明实体位于 -n 侧（back）。
    // 这样贴边切割时共面内剖面不会只塞进单侧、造成另一侧缺面。
    if (allFront && allBack) {
      const faceNormal = cross(sub(triangle.b.p, triangle.a.p), sub(triangle.c.p, triangle.a.p));
      if (dot(faceNormal, n) < 0) {
        front.addTriangle(triangle.material, triangle.a, triangle.b, triangle.c);
      } else {
        back.addTriangle(triangle.material, triangle.a, triangle.b, triangle.c);
      }
      case2PreservedTriangles += 1;
      continue;
    }

    if (allFront) {
      front.addTriangle(triangle.material, triangle.a, triangle.b, triangle.c);
      continue;
    }
    if (allBack) {
      back.addTriangle(triangle.material, triangle.a, triangle.b, triangle.c);
      continue;
    }

    // 跨界三角形：两侧分别插值切分，材质沿用原组（已有 Group 2 内剖面保持 Group 2）。
    front.addPolygon(triangle.material, collectSideVertices(vertices, distances, 1));
    back.addPolygon(triangle.material, collectSideVertices(vertices, distances, -1));

    const segment = collectCutSegment(vertices, distances, point, n);
    if (segment) segments.push(segment);
  }

  const loops = buildCutLoops(segments);
  const loopInfos = loops.map((ring) => analyzeLoop(ring, n));
  const cutLoopCentroid = combineLoopCentroids(loopInfos, point);

  for (const loop of loopInfos) {
    // 正面实体的切面朝 -n；反面实体朝 +n。
    addFanCap(front, loop, n, scale(n, -1));
    addFanCap(back, loop, n, n);
  }

  const frontMesh = front.build();
  const backMesh = back.build();

  const frontVolume = Math.abs(signedVolume(frontMesh));
  const backVolume = Math.abs(signedVolume(backMesh));
  const totalVolume = frontVolume + backVolume;
  const pieceIsFront = frontVolume <= backVolume;

  const piece = pieceIsFront ? frontMesh : backMesh;
  const remainder = pieceIsFront ? backMesh : frontMesh;
  const pieceVolume = pieceIsFront ? frontVolume : backVolume;
  const remainderVolume = pieceIsFront ? backVolume : frontVolume;
  const volumeRatio = totalVolume > AREA_EPS ? pieceVolume / totalVolume : 1;

  const pieceVertices = collectVertices(piece);
  const spans = horizontalSpans(pieceVertices);
  const thicknessAlongNormal = thicknessAlongNormals(pieceVertices, n);

  const isSlab = spans.maxHorizontalSpan > PILE_MAX_HORIZONTAL_SPAN + MERGE_EPS;

  const readyForPile =
    pieceVolume > AREA_EPS &&
    volumeRatio <= pileVolumeThresholdRatio + MERGE_EPS &&
    spans.maxHorizontalSpan <= PILE_MAX_HORIZONTAL_SPAN + MERGE_EPS &&
    spans.minHorizontalSpan <= PILE_MAX_MIN_HORIZONTAL_SPAN + MERGE_EPS;

  return {
    piece,
    remainder,
    pieceSide: pieceIsFront ? 1 : -1,
    planeNormal: n,
    planePoint: point,
    cutLoopCentroid,
    cutLoops: loops,
    case2PreservedTriangles,
    pieceCentroid: pieceVolume > AREA_EPS ? meshCentroid(piece, point) : point,
    remainderCentroid: meshCentroid(remainder, point),
    metrics: {
      pieceVolume,
      remainderVolume,
      totalVolume,
      volumeRatio,
      maxHorizontalSpan: spans.maxHorizontalSpan,
      minHorizontalSpan: spans.minHorizontalSpan,
      thicknessAlongNormal,
      isSlab,
    },
    readyForPile,
  };
}

/* -------------------------------------------------------------------------- */
/* 薄片 / 截面尺寸判定                                                          */
/* -------------------------------------------------------------------------- */

/**
 * 判断切下块是否「正对薄侧、无从下刀」的薄片。
 *
 * 只有当沿刀面法线的厚度 < minCutThickness（默认 0.29m），且水平最大弦长
 * > 1.32 倍厚度时返回 true。此时镜头层应绕木桩平滑旋转 ±90° 对准宽面，
 * 把「片」继续劈成「根」——切忌每刀都旋转。
 */
export function isPieceTooThinAlongNormal(
  meshData: MeshData,
  planeNormal: Vec3,
  minCutThickness: number = MIN_CUT_THICKNESS,
): boolean {
  const n = normalizeOrThrow(planeNormal, 'planeNormal');
  const vertices = collectVertices(meshData);
  const thickness = thicknessAlongNormals(vertices, n);
  if (thickness < MERGE_EPS) return false;
  const spans = horizontalSpans(vertices);
  return thickness < minCutThickness && spans.maxHorizontalSpan > THIN_PIECE_ASPECT_RATIO * thickness;
}

export interface CrossSectionFootprint {
  /** 水平面较宽方向的尺寸（米）。 */
  readonly width: number;
  /** 水平面较窄方向的尺寸（米）。 */
  readonly thickness: number;
  /** 竖直方向（木材纤维方向）长度（米）。 */
  readonly height: number;
  /** 水平 X 方向是否比 Z 方向更薄（卧平码垛时绕竖轴旋转 90° 的依据）。 */
  readonly isXThinner: boolean;
}

/** 轴对齐包围盒给出的截面足迹，供成根木柴卧平、整齐码垛。 */
export function computeCrossSectionFootprint(meshData: MeshData): CrossSectionFootprint {
  const positions = meshData.positions;
  if (positions.length < 3) {
    return { width: 0, thickness: 0, height: 0, isXThinner: false };
  }

  let minX = Number.POSITIVE_INFINITY;
  let minY = Number.POSITIVE_INFINITY;
  let minZ = Number.POSITIVE_INFINITY;
  let maxX = Number.NEGATIVE_INFINITY;
  let maxY = Number.NEGATIVE_INFINITY;
  let maxZ = Number.NEGATIVE_INFINITY;

  for (let i = 0; i + 2 < positions.length; i += 3) {
    const x = positions[i];
    const y = positions[i + 1];
    const z = positions[i + 2];
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
    if (z < minZ) minZ = z;
    if (z > maxZ) maxZ = z;
  }

  const xSize = maxX - minX;
  const ySize = maxY - minY;
  const zSize = maxZ - minZ;

  return {
    width: Math.max(xSize, zSize),
    thickness: Math.min(xSize, zSize),
    height: ySize,
    isXThinner: xSize < zSize,
  };
}

/* -------------------------------------------------------------------------- */
/* 金字塔码垛                                                                  */
/* -------------------------------------------------------------------------- */

export interface PyramidSlot {
  /** 槽位序号（跨垛累计，从 0 开始连续递增）。 */
  readonly index: number;
  /** 所在堆垛序号：每垛满 5→4→3→2→1 个槽位后自动进位。 */
  readonly pileIndex: number;
  /** 垛内槽位序号（0 起，用于本垛的层/列计算）。 */
  readonly slotInPile: number;
  /** 层号，0 为最底层。 */
  readonly layer: number;
  /** 层内列号（从 0 开始）。 */
  readonly column: number;
  /** 本地 x 坐标，以柴根宽度为 1，层层交错（0 层在整数位，1 层在 .5 位）。 */
  readonly xLocal: number;
  /** 本地 y 坐标，按 STACK_LAYER_HEIGHT 递增。 */
  readonly yLocal: number;
  /** 本地 z 坐标，单排码放恒为 0；世界位置由场景层用 pileIndex 加垛间距偏移。 */
  readonly zLocal: number;
}

/**
 * 计算整齐金字塔码垛槽位：底层 baseWidth 根，逐层减一，直到 1 根。
 *
 * 以柴根宽度为本地单位 1：
 *   - 每层居中铺排，层间自然形成 0.5 根宽的交错嵌套；
 *   - yLocal 按 STACK_LAYER_HEIGHT（√3/2）递增，模拟圆木嵌槽式堆叠；
 *   - 单排码放，zLocal 恒为 0。
 *
 * `index` 是跨垛累计的连续槽位序号：一垛（默认 15 个槽位）码满后自动进位到
 * 下一垛，返回值中的 `pileIndex` 表示第几垛，场景层据此叠加垛间距。
 * 因此长局连劈 2–3 段原木后直接传累计计数即可，不会拿到 null。
 *
 * @param index 槽位序号（跨垛累计，0 起）。非整数或负数返回 null。
 * @param baseWidth 底层根数，默认 5（5→4→3→2→1 共 15 个槽位/垛）。
 */
export function computeStackPyramidSlot(index: number, baseWidth: number = 5): PyramidSlot | null {
  if (!Number.isInteger(index) || index < 0) return null;
  if (!Number.isFinite(baseWidth)) return null;

  const width = Math.floor(baseWidth);
  if (width < 1) return null;

  const slotsPerPile = (width * (width + 1)) / 2;
  if (slotsPerPile < 1) return null;

  const pileIndex = Math.floor(index / slotsPerPile);
  const slotInPile = index % slotsPerPile;

  let layer = 0;
  let offset = slotInPile;
  while (layer < width && offset >= width - layer) {
    offset -= width - layer;
    layer += 1;
  }

  const count = width - layer;
  const column = offset;
  const xLocal = column - (count - 1) / 2;

  return {
    index,
    pileIndex,
    slotInPile,
    layer,
    column,
    xLocal,
    yLocal: layer * STACK_LAYER_HEIGHT,
    zLocal: 0,
  };
}

/* -------------------------------------------------------------------------- */
/* 顺纹弱点对齐                                                                */
/* -------------------------------------------------------------------------- */

export interface WeakSpotAlignmentResult {
  /** 是否命中顺纹弱点。 */
  readonly hit: boolean;
  /** 瞄准方向与弱点方向的水平夹角绝对误差（度）。 */
  readonly angleErrorDeg: number;
  /** 本次判定使用的容差（度）。 */
  readonly toleranceDeg: number;
  /** 体力消耗倍率：命中 0.45，未命中 1。 */
  readonly staminaCostMultiplier: number;
  /** 体力节省比例：命中 0.55，未命中 0。 */
  readonly staminaSavedRatio: number;
  /** 是否掉落松脂火绒。 */
  readonly resinTinderDrop: boolean;
  /** 掉落数量。 */
  readonly resinTinderAmount: number;
}

export const WEAK_SPOT_TOLERANCE_DEG = 16;

/**
 * 评估本次瞄准是否命中顺纹弱点。
 *
 * 水平方位角约定：angle = atan2(x, z)，即绕 +Y 轴、从 +Z 朝 +X 增加。
 * `weakSpotAngle` 使用弧度；瞄准方向若几乎竖直（无水平分量），视为无法对准。
 *
 * 命中时：体力消耗 × 0.45（节省 55%），并掉落松脂火绒。
 */
export function evaluateWeakSpotAlignment(
  aimNormal: Vec3,
  weakSpotAngle: number,
  toleranceDeg: number = WEAK_SPOT_TOLERANCE_DEG,
): WeakSpotAlignmentResult {
  if (!Number.isFinite(weakSpotAngle)) {
    throw new RangeError('weakSpotAngle 必须为有限数值（弧度）');
  }
  const tolerance = Number.isFinite(toleranceDeg) ? Math.max(0, toleranceDeg) : WEAK_SPOT_TOLERANCE_DEG;

  const direction = normalize(aimNormal);
  const horizontalLength = Math.hypot(direction.x, direction.z);

  if (horizontalLength < 1e-6) {
    return {
      hit: false,
      angleErrorDeg: 180,
      toleranceDeg: tolerance,
      staminaCostMultiplier: 1,
      staminaSavedRatio: 0,
      resinTinderDrop: false,
      resinTinderAmount: 0,
    };
  }

  const aimAngle = Math.atan2(direction.x, direction.z);
  const delta = Math.atan2(Math.sin(aimAngle - weakSpotAngle), Math.cos(aimAngle - weakSpotAngle));
  const angleErrorDeg = Math.abs(delta) * (180 / Math.PI);
  const hit = angleErrorDeg <= tolerance + 1e-9;

  return {
    hit,
    angleErrorDeg,
    toleranceDeg: tolerance,
    staminaCostMultiplier: hit ? 1 - WEAK_SPOT_STAMINA_SAVED_RATIO : 1,
    staminaSavedRatio: hit ? WEAK_SPOT_STAMINA_SAVED_RATIO : 0,
    resinTinderDrop: hit,
    resinTinderAmount: hit ? WEAK_SPOT_RESIN_TINDER_DROPS : 0,
  };
}
