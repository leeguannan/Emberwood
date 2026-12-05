/**
 * Emberwood（燃薪）· XZ 排斥（纯 TS，无 DOM / 无 three 依赖）
 *
 * 「多木留桩」的核心：一次劈裂后留在木桩上的所有木片互相弹开，
 * 互不穿插，同时不滑离木桩。
 *
 * 算法：
 *   1. 对每对凸多边形做 SAT（分离轴定理），求出最小平移向量 MTV。
 *   2. 迭代若干轮，每轮把重叠量（+ 间隙）沿 MTV 方向各推开一半，
 *      并施加 relaxation 阻尼，避免震荡。
 *   3. keepOut：木片与木桩中轴保持最小距离（让树心留在台面上不被盖住），
 *      但位移量会被 maxRadius 夹紧，保证木片不会滑出木桩。
 */

export interface SeparationPoint {
  readonly x: number;
  readonly z: number;
}

export interface SeparationBody {
  readonly id: number;
  /** 水平投影凸包（顶点逆时针）。 */
  readonly polygon: readonly SeparationPoint[];
}

export interface SeparationOptions {
  readonly iterations: number;
  /** 两块木片之间的最小间隙（米）。 */
  readonly margin: number;
  /** 木片与木桩中轴的最小距离（米）。 */
  readonly keepOutRadius: number;
  /** 每次推开的阻尼系数（0~1）。 */
  readonly relaxation: number;
  /** 每次迭代的最小推开量（米），保证肉眼可见的弹开。 */
  readonly spread: number;
  /** 木片中心允许的最大半径（米），超出即滑离木桩。 */
  readonly maxRadius?: number;
}

export interface SeparationPlacement {
  readonly id: number;
  readonly dx: number;
  readonly dz: number;
}

export interface SeparationResult {
  readonly placements: readonly SeparationPlacement[];
}

const MAX_STEP = 0.09;

function translate(
  polygon: readonly SeparationPoint[],
  offsetX: number,
  offsetZ: number,
): SeparationPoint[] {
  const out: SeparationPoint[] = new Array(polygon.length);
  for (let i = 0; i < polygon.length; i++) {
    out[i] = { x: polygon[i]!.x + offsetX, z: polygon[i]!.z + offsetZ };
  }
  return out;
}

/** Andrew 单调链：求 XZ 平面上的凸包（逆时针）。 */
export function convexHullXZ(points: readonly SeparationPoint[]): SeparationPoint[] {
  if (points.length === 0) return [];
  const sorted = [...points].sort((a, b) => (a.x === b.x ? a.z - b.z : a.x - b.x));

  const cross = (o: SeparationPoint, a: SeparationPoint, b: SeparationPoint): number =>
    (a.x - o.x) * (b.z - o.z) - (a.z - o.z) * (b.x - o.x);

  const lower: SeparationPoint[] = [];
  for (const point of sorted) {
    while (
      lower.length >= 2 &&
      cross(lower[lower.length - 2]!, lower[lower.length - 1]!, point) <= 0
    ) {
      lower.pop();
    }
    lower.push(point);
  }

  const upper: SeparationPoint[] = [];
  for (let i = sorted.length - 1; i >= 0; i--) {
    const point = sorted[i]!;
    while (
      upper.length >= 2 &&
      cross(upper[upper.length - 2]!, upper[upper.length - 1]!, point) <= 0
    ) {
      upper.pop();
    }
    upper.push(point);
  }

  lower.pop();
  upper.pop();
  const hull = lower.concat(upper);
  return hull.length >= 3 ? hull : sorted.slice(0, 3);
}

/** 两凸多边形的最小平移向量（把 A 推离 B）；已分离返回 null。 */
function separatingAxis(
  polyA: readonly SeparationPoint[],
  polyB: readonly SeparationPoint[],
): { x: number; z: number } | null {
  let bestDepth = Infinity;
  let bestX = 0;
  let bestZ = 0;
  let found = false;

  for (const polygon of [polyA, polyB]) {
    for (let i = 0; i < polygon.length; i++) {
      const p0 = polygon[i]!;
      const p1 = polygon[(i + 1) % polygon.length]!;
      let nx = p1.z - p0.z;
      let nz = -(p1.x - p0.x);
      const length = Math.hypot(nx, nz);
      if (length < 1e-9) continue;
      nx /= length;
      nz /= length;

      let aMin = Infinity;
      let aMax = -Infinity;
      let bMin = Infinity;
      let bMax = -Infinity;
      for (const point of polyA) {
        const d = point.x * nx + point.z * nz;
        if (d < aMin) aMin = d;
        if (d > aMax) aMax = d;
      }
      for (const point of polyB) {
        const d = point.x * nx + point.z * nz;
        if (d < bMin) bMin = d;
        if (d > bMax) bMax = d;
      }

      if (aMax <= bMin || bMax <= aMin) return null;

      const pushPositive = aMax - bMin;
      const pushNegative = bMax - aMin;
      const depth = Math.min(pushPositive, pushNegative);
      if (depth < bestDepth) {
        bestDepth = depth;
        found = true;
        // pushPositive：沿 -n 方向推开 A 所需的距离（aMax 降到 bMin）。
        // pushNegative：沿 +n 方向推开 A 所需的距离（aMin 升到 bMax）。
        // 取代价更小的一侧，且方向必须把 A 推离 B。
        if (pushPositive <= pushNegative) {
          bestX = -nx;
          bestZ = -nz;
        } else {
          bestX = nx;
          bestZ = nz;
        }
      }
    }
  }

  if (!found) return null;
  return { x: bestX * bestDepth, z: bestZ * bestDepth };
}

/** 原点到多边形的最短距离（点在内部时为 0）。 */
function distanceToOrigin(polygon: readonly SeparationPoint[]): number {
  let min = Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const p0 = polygon[i]!;
    const p1 = polygon[(i + 1) % polygon.length]!;
    const ex = p1.x - p0.x;
    const ez = p1.z - p0.z;
    const lengthSq = ex * ex + ez * ez;
    let t = 0;
    if (lengthSq > 1e-12) {
      t = (-p0.x * ex - p0.z * ez) / lengthSq;
      t = Math.min(1, Math.max(0, t));
    }
    const dx = p0.x + ex * t;
    const dz = p0.z + ez * t;
    min = Math.min(min, Math.hypot(dx, dz));
  }
  return Number.isFinite(min) ? min : 0;
}

function centroidDirection(polygon: readonly SeparationPoint[]): { x: number; z: number } {
  let x = 0;
  let z = 0;
  for (const point of polygon) {
    x += point.x;
    z += point.z;
  }
  const count = Math.max(1, polygon.length);
  x /= count;
  z /= count;
  const length = Math.hypot(x, z);
  if (length < 1e-6) return { x: 1, z: 0 };
  return { x: x / length, z: z / length };
}

/** XZ 排斥：返回每块木片需要施加的平移量。 */
export function computeSeparation(
  bodies: readonly SeparationBody[],
  options: SeparationOptions,
): SeparationResult {
  const ids: number[] = [];
  const polygons = new Map<number, SeparationPoint[]>();
  const offsets = new Map<number, { x: number; z: number }>();

  for (const body of bodies) {
    if (polygons.has(body.id)) continue;
    ids.push(body.id);
    polygons.set(
      body.id,
      body.polygon.map((point) => ({ x: point.x, z: point.z })),
    );
    offsets.set(body.id, { x: 0, z: 0 });
  }

  for (let iteration = 0; iteration < Math.max(0, options.iterations); iteration++) {
    for (let i = 0; i < ids.length; i++) {
      for (let j = i + 1; j < ids.length; j++) {
        const idA = ids[i]!;
        const idB = ids[j]!;
        const offA = offsets.get(idA)!;
        const offB = offsets.get(idB)!;
        const polyA = translate(polygons.get(idA)!, offA.x, offA.z);
        const polyB = translate(polygons.get(idB)!, offB.x, offB.z);

        const mtv = separatingAxis(polyA, polyB);
        if (!mtv) continue;

        const depth = Math.hypot(mtv.x, mtv.z);
        if (depth < 1e-9) continue;
        const dirX = mtv.x / depth;
        const dirZ = mtv.z / depth;

        const required = depth + options.margin;
        const push = Math.min(required, MAX_STEP) * 0.5 * options.relaxation;
        const magnitude = Math.max(push, options.spread * 0.5);

        offA.x += dirX * magnitude;
        offA.z += dirZ * magnitude;
        offB.x -= dirX * magnitude;
        offB.z -= dirZ * magnitude;
      }
    }

    // keep-out：木片不盖住木桩中轴。
    for (const id of ids) {
      const off = offsets.get(id)!;
      const poly = translate(polygons.get(id)!, off.x, off.z);
      const distance = distanceToOrigin(poly);
      if (distance >= options.keepOutRadius) continue;
      const dir = centroidDirection(poly);
      const push = (options.keepOutRadius - distance) * 0.5;
      off.x += dir.x * push;
      off.z += dir.z * push;
    }
  }

  // 夹紧：木片不得滑出木桩。
  if (options.maxRadius !== undefined) {
    for (const id of ids) {
      const off = offsets.get(id)!;
      const poly = translate(polygons.get(id)!, off.x, off.z);
      let maxRadius = 0;
      for (const point of poly) {
        maxRadius = Math.max(maxRadius, Math.hypot(point.x, point.z));
      }
      const overflow = maxRadius - options.maxRadius;
      if (overflow <= 0) continue;
      const dir = centroidDirection(poly);
      const correction = Math.min(overflow, Math.hypot(off.x, off.z) + overflow);
      off.x -= dir.x * correction;
      off.z -= dir.z * correction;
    }
  }

  return {
    placements: ids.map((id) => {
      const off = offsets.get(id)!;
      return { id, dx: off.x, dz: off.z };
    }),
  };
}
