import type { MeshData } from '../../game/meshSlicer.ts';
import { convexHullXZ } from './separation.ts';

/**
 * 水平（XZ 平面）跨度，与 meshSlicer 内部 `horizontalSpans` 同口径：
 *
 * - `max`：XZ 凸包顶点之间的最大点距（决定「是否为宽片」）
 * - `min`：凸包各边到最远顶点的距离的最小值（决定「是否为紧凑木柴根」）
 */
export interface HorizontalSpans {
  readonly max: number;
  readonly min: number;
}

const MERGE_EPS = 1e-6;

/**
 * 计算一块木料的水平跨度。
 *
 * 切片器的 metrics 只给出「切下块」的跨度，剩余块需要单独计算，
 * 因此场景层提供与核心模块同口径的实现（凸包最大点距 + 最小宽度）。
 */
export function horizontalSpansOf(data: MeshData): HorizontalSpans {
  const positions = data.positions;
  if (positions.length < 6) return { max: 0, min: 0 };

  const points: { x: number; z: number }[] = [];
  for (let i = 0; i + 2 < positions.length; i += 3) {
    points.push({ x: positions[i] ?? 0, z: positions[i + 2] ?? 0 });
  }
  const hull = convexHullXZ(points);
  if (hull.length < 2) return { max: 0, min: 0 };
  if (hull.length === 2) {
    return { max: Math.hypot(hull[0]!.x - hull[1]!.x, hull[0]!.z - hull[1]!.z), min: 0 };
  }

  let maxSpan = 0;
  for (let i = 0; i < hull.length; i += 1) {
    for (let j = i + 1; j < hull.length; j += 1) {
      maxSpan = Math.max(maxSpan, Math.hypot(hull[i]!.x - hull[j]!.x, hull[i]!.z - hull[j]!.z));
    }
  }

  let minSpan = Number.POSITIVE_INFINITY;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i]!;
    const b = hull[(i + 1) % hull.length]!;
    const ex = b.x - a.x;
    const ez = b.z - a.z;
    const edgeLength = Math.hypot(ex, ez);
    if (edgeLength < MERGE_EPS) continue;
    let furthest = 0;
    for (const point of hull) {
      const distance = Math.abs((point.x - a.x) * ez - (point.z - a.z) * ex) / edgeLength;
      if (distance > furthest) furthest = distance;
    }
    if (furthest < minSpan) minSpan = furthest;
  }
  if (!Number.isFinite(minSpan)) minSpan = 0;

  return { max: maxSpan, min: minSpan };
}
