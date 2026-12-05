/**
 * Emberwood（燃薪）· 木片局部坐标系（纯 TS，无 DOM / 无 three 依赖）
 */

export interface Vec3Like {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** 顶点数组的算术中心（木片落点与局部化基准）。 */
export function computeCentroid(positions: ArrayLike<number>): Vec3Like {
  let x = 0;
  let y = 0;
  let z = 0;
  const count = Math.floor(positions.length / 3);
  if (count === 0) return { x: 0, y: 0, z: 0 };
  for (let i = 0; i < positions.length; i += 3) {
    x += positions[i] ?? 0;
    y += positions[i + 1] ?? 0;
    z += positions[i + 2] ?? 0;
  }
  return { x: x / count, y: y / count, z: z / count };
}

/**
 * 木片局部朝向：把本地 -X（薄轴）对齐到刀面法线的水平投影。
 * 绕 Y 轴旋转 yaw 后 R(yaw)·(-1,0,0) = (-cos yaw, 0, sin yaw)，
 * 因此 cos yaw = -nx、sin yaw = nz。
 */
export function computePieceYaw(normalX: number, normalZ: number): number {
  return Math.atan2(normalZ, -normalX);
}
