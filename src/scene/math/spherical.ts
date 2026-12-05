/**
 * Emberwood（燃薪）· 球面相机与缓动（纯 TS，无 DOM / 无 three 依赖）
 *
 * 方位角约定与 three.js 的 Spherical 一致：
 *   x = r·sinφ·sinθ、y = r·cosφ、z = r·sinφ·cosθ
 *   θ = atan2(x, z)，φ = acos(y / r)
 */

export interface SphericalLike {
  readonly radius: number;
  readonly phi: number;
  readonly theta: number;
}

export interface XzVector {
  readonly x: number;
  readonly z: number;
}

/** 笛卡尔坐标 → 球面坐标。 */
export function cartesianToSpherical(x: number, y: number, z: number): SphericalLike {
  const radius = Math.hypot(x, y, z);
  if (radius < 1e-9) return { radius: 0, phi: 0, theta: 0 };
  return {
    radius,
    phi: Math.acos(Math.min(1, Math.max(-1, y / radius))),
    theta: Math.atan2(x, z),
  };
}

/** 水平归一化（长度为 0 时回落到 (0,-1)）。 */
export function normalizeXZ(x: number, z: number): XzVector {
  const length = Math.hypot(x, z);
  if (length < 1e-9) return { x: 0, z: -1 };
  return { x: x / length, z: z / length };
}

/** 线性插值。 */
export function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** 三次缓入缓出（相机旋转 / 飞入码垛）。 */
export function easeInOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return clamped < 0.5
    ? 4 * clamped * clamped * clamped
    : 1 - Math.pow(-2 * clamped + 2, 3) / 2;
}

/** 缓出（落斧下劈）。 */
export function easeOutCubic(t: number): number {
  const clamped = Math.min(1, Math.max(0, t));
  return 1 - Math.pow(1 - clamped, 3);
}

/** 最短角差（-PI, PI]。 */
export function shortestAngleDelta(from: number, to: number): number {
  let delta = (to - from) % (Math.PI * 2);
  if (delta > Math.PI) delta -= Math.PI * 2;
  if (delta < -Math.PI) delta += Math.PI * 2;
  return delta;
}
