import test from 'node:test';
import assert from 'node:assert/strict';

import { computeCentroid, computePieceYaw, type Vec3Like } from './pieceFrame.ts';

/* -------------------------------------------------------------------------- */
/* 测试辅助                                                                     */
/* -------------------------------------------------------------------------- */

function approx(actual: number, expected: number, tolerance = 1e-9, message = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message} 期望 ${expected}，实际 ${actual}`,
  );
}

function nearVec(actual: Vec3Like, expected: Vec3Like, tolerance = 1e-9): void {
  approx(actual.x, expected.x, tolerance, 'x');
  approx(actual.y, expected.y, tolerance, 'y');
  approx(actual.z, expected.z, tolerance, 'z');
}

/** 绕 Y 轴旋转 yaw 后，本地 -X 轴（薄轴）在 XZ 平面的方向。 */
function thinAxisXZ(yaw: number): { x: number; z: number } {
  return { x: -Math.cos(yaw), z: Math.sin(yaw) };
}

/* -------------------------------------------------------------------------- */
/* 1. 顶点质心 computeCentroid                                                  */
/* -------------------------------------------------------------------------- */

test('computeCentroid：空数组回落到原点', () => {
  nearVec(computeCentroid([]), { x: 0, y: 0, z: 0 });
});

test('computeCentroid：单个顶点就是它自己', () => {
  nearVec(computeCentroid([0.25, -0.5, 0.75]), { x: 0.25, y: -0.5, z: 0.75 });
});

test('computeCentroid：多个顶点取算术平均', () => {
  const positions = [
    0, 0, 0,
    1, 2, 3,
    -1, 4, 1,
  ];
  nearVec(computeCentroid(positions), { x: 0, y: 2, z: 4 / 3 });
});

test('computeCentroid：正方体八个顶点的质心在体心', () => {
  const positions: number[] = [];
  for (const x of [-1, 1]) {
    for (const y of [-1, 1]) {
      for (const z of [-1, 1]) {
        positions.push(x, y, z);
      }
    }
  }
  nearVec(computeCentroid(positions), { x: 0, y: 0, z: 0 }, 1e-12);
});

test('computeCentroid：不修改输入数组', () => {
  const positions = [1, 2, 3, 4, 5, 6];
  const before = positions.slice();
  computeCentroid(positions);
  assert.deepEqual(positions, before);
});

test('computeCentroid：接受 ArrayLike（Float32Array）', () => {
  const positions = new Float32Array([0, 0, 0, 2, 4, 6]);
  nearVec(computeCentroid(positions), { x: 1, y: 2, z: 3 }, 1e-6);
});

/* -------------------------------------------------------------------------- */
/* 2. 木片朝向 computePieceYaw                                                  */
/* -------------------------------------------------------------------------- */

test('computePieceYaw：四个正交法线对应四个基准角', () => {
  approx(computePieceYaw(1, 0), Math.PI, 1e-12, '法线 +X');
  approx(computePieceYaw(-1, 0), 0, 1e-12, '法线 -X');
  approx(computePieceYaw(0, 1), Math.PI / 2, 1e-12, '法线 +Z');
  approx(computePieceYaw(0, -1), -Math.PI / 2, 1e-12, '法线 -Z');
});

test('computePieceYaw：绕 Y 旋转后本地 -X 轴对齐法线的水平投影', () => {
  const normals: [number, number][] = [
    [1, 0],
    [-1, 0],
    [0, 1],
    [0, -1],
    [0.3, -0.4],
    [-0.6, 0.8],
    [1, 1],
    [-2, 0.5],
  ];
  for (const [normalX, normalZ] of normals) {
    const yaw = computePieceYaw(normalX, normalZ);
    const thin = thinAxisXZ(yaw);
    const length = Math.hypot(normalX, normalZ);
    approx(thin.x, normalX / length, 1e-12, `法线 (${normalX}, ${normalZ}) 的 x 分量`);
    approx(thin.z, normalZ / length, 1e-12, `法线 (${normalX}, ${normalZ}) 的 z 分量`);
  }
});

test('computePieceYaw：法线长度不影响朝向，只看方向', () => {
  const short = computePieceYaw(0.3, -0.4);
  const long = computePieceYaw(3, -4);
  approx(long, short, 1e-12, '同方向不同长度');
});

test('computePieceYaw：零法线不产生 NaN', () => {
  const yaw = computePieceYaw(0, 0);
  assert.ok(Number.isFinite(yaw), `yaw 应为有限数，实际 ${yaw}`);
  assert.ok(yaw >= -Math.PI && yaw <= Math.PI, `yaw 应在 [-π, π]，实际 ${yaw}`);
});

test('computePieceYaw：绕 Y 旋转 yaw 后 R(yaw)·(-1,0,0) 与法线同向', () => {
  // 法线 (-1, 0)：yaw = 0，本地 -X 轴旋转后仍是 (-1, 0, 0)，与法线同向。
  const yaw = computePieceYaw(-1, 0);
  approx(-Math.cos(yaw), -1, 1e-12, 'R(yaw)·(-1,0,0) 的 x');
  approx(Math.sin(yaw), 0, 1e-12, 'R(yaw)·(-1,0,0) 的 z');

  // 法线 (0, 1)：yaw = π/2，本地 -X 轴旋转后指向 +Z。
  const yawZ = computePieceYaw(0, 1);
  approx(-Math.cos(yawZ), 0, 1e-12, 'R(yaw)·(-1,0,0) 的 x');
  approx(Math.sin(yawZ), 1, 1e-12, 'R(yaw)·(-1,0,0) 的 z');
});
