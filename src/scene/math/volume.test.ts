import test from 'node:test';
import assert from 'node:assert/strict';

import { measureSplitVolumes, signedVolumeAbout, type VolumeReference } from './volume.ts';
import type { MeshData } from '../../game/meshSlicer.ts';

/* -------------------------------------------------------------------------- */
/* 测试辅助：浮点比较与网格构造                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 相对误差比较：浮点断言一律走相对误差，避免量级变化时绝对误差失效。
 * 容差含义：|actual - expected| <= tolerance * max(1, |expected|)。
 */
function approx(actual: number, expected: number, tolerance = 1e-9, message = ''): void {
  const scale = Math.max(1, Math.abs(expected));
  assert.ok(
    Math.abs(actual - expected) <= tolerance * scale,
    `${message} 期望 ${expected}（相对误差 ≤ ${tolerance}），实际 ${actual}`,
  );
}

interface BoxSpec {
  readonly x0: number;
  readonly x1: number;
  readonly y0: number;
  readonly y1: number;
  readonly z0: number;
  readonly z1: number;
  /** 去掉 x = x0 面的两个三角形（模拟切片后缺失的切面盖）。 */
  readonly omitMinusX: boolean;
  /** 去掉 x = x1 面的两个三角形。 */
  readonly omitPlusX: boolean;
}

const UNIT_BOX: BoxSpec = {
  x0: 0,
  x1: 1,
  y0: 0,
  y1: 1,
  z0: 0,
  z1: 1,
  omitMinusX: false,
  omitPlusX: false,
};

/**
 * 构造轴对齐长方体的 MeshData（纯 TS 手工构造，不依赖 three）。
 *
 * 8 个顶点、12 个三角面；三角形绕序全部朝外法线，因此
 * `signedVolumeAbout` 用散度公式可以直接得到真实体积。
 */
function boxMesh(spec: BoxSpec): MeshData {
  const vertices: readonly (readonly [number, number, number])[] = [
    [spec.x0, spec.y0, spec.z0], // 0
    [spec.x0, spec.y0, spec.z1], // 1
    [spec.x0, spec.y1, spec.z0], // 2
    [spec.x0, spec.y1, spec.z1], // 3
    [spec.x1, spec.y0, spec.z0], // 4
    [spec.x1, spec.y0, spec.z1], // 5
    [spec.x1, spec.y1, spec.z0], // 6
    [spec.x1, spec.y1, spec.z1], // 7
  ];
  const faces: readonly (readonly [number, number, number])[] = [
    [0, 4, 5], [0, 5, 1], // -Y
    [2, 3, 7], [2, 7, 6], // +Y
    [0, 2, 4], [2, 6, 4], // -Z
    [1, 5, 7], [1, 7, 3], // +Z
    [4, 6, 7], [4, 7, 5], // +X
    [0, 1, 3], [1, 3, 2], // -X
  ];
  const positions: number[] = [];
  for (const face of faces) {
    const [a, b, c] = face;
    // -X 面的两个三角形顶点索引全部 < 4，+X 面全部 >= 4，其余面索引混合。
    const isMinusX = a < 4 && b < 4 && c < 4;
    const isPlusX = a >= 4 && b >= 4 && c >= 4;
    if (spec.omitMinusX && isMinusX) continue;
    if (spec.omitPlusX && isPlusX) continue;
    positions.push(...vertices[a]!, ...vertices[b]!, ...vertices[c]!);
  }
  return { positions, normals: [], uvs: [], groups: [] };
}

/** 把每个三角形的顶点顺序反转（b ↔ c），使绕序由朝外变成朝内。 */
function flipWinding(data: MeshData): MeshData {
  const positions = data.positions;
  const flipped: number[] = [];
  for (let i = 0; i + 8 < positions.length; i += 9) {
    flipped.push(positions[i]!, positions[i + 1]!, positions[i + 2]!);
    flipped.push(positions[i + 6]!, positions[i + 7]!, positions[i + 8]!);
    flipped.push(positions[i + 3]!, positions[i + 4]!, positions[i + 5]!);
  }
  return { positions: flipped, normals: data.normals, uvs: data.uvs, groups: data.groups };
}

/** 单位四面体（顶点 O/X/Y/Z），绕序全部朝外法线，真实体积 = 1/6。 */
function tetrahedronMesh(): MeshData {
  const vertices: readonly (readonly [number, number, number])[] = [
    [0, 0, 0], // O
    [1, 0, 0], // X
    [0, 1, 0], // Y
    [0, 0, 1], // Z
  ];
  const faces: readonly (readonly [number, number, number])[] = [
    [0, 3, 2], // -X
    [0, 1, 3], // -Y
    [0, 2, 1], // -Z
    [1, 2, 3], // 斜面
  ];
  const positions: number[] = [];
  for (const face of faces) {
    positions.push(...vertices[face[0]]!, ...vertices[face[1]]!, ...vertices[face[2]]!);
  }
  return { positions, normals: [], uvs: [], groups: [] };
}

const CENTER: VolumeReference = { x: 0.5, y: 0.5, z: 0.5 };

/* -------------------------------------------------------------------------- */
/* 1. signedVolumeAbout：闭合实体的体积                                        */
/* -------------------------------------------------------------------------- */

test('signedVolumeAbout：单位立方体绕自身中心的有符号体积为 1', () => {
  const cube = boxMesh(UNIT_BOX);
  const volume = signedVolumeAbout(cube, CENTER);

  // 容差取 1e-2 量级：立方体是闭合多面体，散度公式给出的是精确体积，
  // 误差只来自浮点求和；这里保留 1e-2 的宽裕上限以覆盖不同平台 / 多面体近似的差异。
  approx(volume, 1, 1e-2, '单位立方体体积');

  // 实际上误差远小于上面的容差（闭合体 + 外向绕序，散度定理精确成立）。
  approx(volume, 1, 1e-9, '单位立方体体积（高精度）');
});

test('signedVolumeAbout：长方体的体积等于三边长之积', () => {
  const box = boxMesh({
    x0: -2,
    x1: 3,
    y0: 0,
    y1: 4,
    z0: 1,
    z1: 2,
    omitMinusX: false,
    omitPlusX: false,
  });
  approx(signedVolumeAbout(box, { x: 0, y: 0, z: 0 }), 5 * 4 * 1, 1e-9, '长方体体积');
});

test('signedVolumeAbout：单位四面体的体积为 1/6', () => {
  const tetrahedron = tetrahedronMesh();
  approx(signedVolumeAbout(tetrahedron, { x: 0, y: 0, z: 0 }), 1 / 6, 1e-9, '四面体体积');
});

test('signedVolumeAbout：参考点平移不改变闭合网格的体积', () => {
  const cube = boxMesh(UNIT_BOX);
  const atCenter = signedVolumeAbout(cube, CENTER);
  const farAway = signedVolumeAbout(cube, { x: 123.5, y: -87.25, z: 44 });
  const nearCorner = signedVolumeAbout(cube, { x: 0, y: 0, z: 0 });

  // 闭合体上散度公式的通量项与参考点无关（参考点相关部分在面求和中相互抵消），
  // 因此换参考点只改变浮点舍入，不改变体积。
  approx(farAway, atCenter, 1e-9, '平移到远处后的体积');
  approx(nearCorner, atCenter, 1e-9, '移到角点后的体积');
});

/* -------------------------------------------------------------------------- */
/* 2. signedVolumeAbout：缺盖网格与参考点口径                                  */
/* -------------------------------------------------------------------------- */

test('signedVolumeAbout：缺盖半立方体在切面参考点下给出真实体积', () => {
  // 左半块 x ∈ [0, 0.5]，缺失 x = 0.5 的切面盖。
  const leftHalf = boxMesh({
    x0: 0,
    x1: 0.5,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: false,
    omitPlusX: true,
  });
  // 参考点落在切面 x = 0.5 上：缺失盖上所有点与参考点的连线都在切面内，
  // 与盖的法线正交，通量贡献恰好为 0，于是得到实体真实体积 0.5。
  approx(signedVolumeAbout(leftHalf, { x: 0.5, y: 0.5, z: 0.5 }), 0.5, 1e-9, '左半块体积');
});

test('signedVolumeAbout：参考点离开切面后缺盖块的体积被系统性低估', () => {
  const leftHalf = boxMesh({
    x0: 0,
    x1: 0.5,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: false,
    omitPlusX: true,
  });
  // 参考点取原点时，缺失盖（x = 0.5，外法线 +X）的通量项不为 0：
  // ∮_cap (r - ref)·n dA = 0.5 × 面积 1 = 0.5，
  // 故 V = (3 × 0.5 - 0.5) / 3 = 1/3 < 0.5。
  approx(signedVolumeAbout(leftHalf, { x: 0, y: 0, z: 0 }), 1 / 3, 1e-9, '偏离切面后的体积');
  assert.ok(
    signedVolumeAbout(leftHalf, { x: 0, y: 0, z: 0 }) < 0.5,
    '参考点离开切面后体积应小于真实体积',
  );
});

/* -------------------------------------------------------------------------- */
/* 3. signedVolumeAbout：符号与退化输入                                        */
/* -------------------------------------------------------------------------- */

test('signedVolumeAbout：反向缠绕使有符号体积变号', () => {
  const cube = boxMesh(UNIT_BOX);
  const inverted = flipWinding(cube);
  approx(signedVolumeAbout(cube, CENTER), 1, 1e-9, '正向绕序体积');
  approx(signedVolumeAbout(inverted, CENTER), -1, 1e-9, '反向绕序体积');
});

test('signedVolumeAbout：空网格返回 0', () => {
  const empty: MeshData = { positions: [], normals: [], uvs: [], groups: [] };
  approx(signedVolumeAbout(empty, CENTER), 0, 1e-9, '空网格体积');
});

test('signedVolumeAbout：不足一个三角形的残余数据被忽略', () => {
  // 8 个浮点不足以凑出一个三角形（需要 9 个），循环不会执行。
  const partial: MeshData = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1],
    normals: [],
    uvs: [],
    groups: [],
  };
  approx(signedVolumeAbout(partial, CENTER), 0, 1e-9, '残余数据体积');
});

test('signedVolumeAbout：三角形之后的残余浮点不参与计算', () => {
  // 一个三角形（9 个浮点）+ 3 个残余浮点：只累加第一个三角形。
  const withTrailing: MeshData = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0, 9, 9, 9],
    normals: [],
    uvs: [],
    groups: [],
  };
  const single: MeshData = {
    positions: [0, 0, 0, 1, 0, 0, 0, 1, 0],
    normals: [],
    uvs: [],
    groups: [],
  };
  approx(
    signedVolumeAbout(withTrailing, { x: 0, y: 0, z: 0 }),
    signedVolumeAbout(single, { x: 0, y: 0, z: 0 }),
    1e-12,
    '带残余浮点的体积',
  );
});

/* -------------------------------------------------------------------------- */
/* 4. measureSplitVolumes：占比与均衡度                                        */
/* -------------------------------------------------------------------------- */

test('measureSplitVolumes：互补的两个半立方体各占一半', () => {
  const leftHalf = boxMesh({
    x0: 0,
    x1: 0.5,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: false,
    omitPlusX: true,
  });
  const rightHalf = boxMesh({
    x0: 0.5,
    x1: 1,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: true,
    omitPlusX: false,
  });
  const metrics = measureSplitVolumes(leftHalf, rightHalf, { x: 0.5, y: 0.5, z: 0.5 });

  approx(metrics.pieceVolume, 0.5, 1e-9, 'piece 体积');
  approx(metrics.remainderVolume, 0.5, 1e-9, 'remainder 体积');
  approx(metrics.totalVolume, 1, 1e-9, '总体积');
  approx(metrics.pieceRatio, 0.5, 1e-9, 'piece 占比');
  approx(metrics.remainderRatio, 0.5, 1e-9, 'remainder 占比');
  approx(metrics.balance, 0.5, 1e-9, '均衡度');
});

test('measureSplitVolumes：不等分切分给出对应占比与均衡度', () => {
  // 切面在 x = 0.25：左块体积 0.25，右块体积 0.75。
  const piece = boxMesh({
    x0: 0,
    x1: 0.25,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: false,
    omitPlusX: true,
  });
  const remainder = boxMesh({
    x0: 0.25,
    x1: 1,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: true,
    omitPlusX: false,
  });
  const metrics = measureSplitVolumes(piece, remainder, { x: 0.25, y: 0.5, z: 0.5 });

  approx(metrics.pieceVolume, 0.25, 1e-9, 'piece 体积');
  approx(metrics.remainderVolume, 0.75, 1e-9, 'remainder 体积');
  approx(metrics.totalVolume, 1, 1e-9, '总体积');
  approx(metrics.pieceRatio, 0.25, 1e-9, 'piece 占比');
  approx(metrics.remainderRatio, 0.75, 1e-9, 'remainder 占比');
  // balance = min(pieceRatio, remainderRatio) = 0.25。
  approx(metrics.balance, 0.25, 1e-9, '均衡度');
});

test('measureSplitVolumes：交换两块后占比互换、均衡度不变', () => {
  const piece = boxMesh({
    x0: 0,
    x1: 0.25,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: false,
    omitPlusX: true,
  });
  const remainder = boxMesh({
    x0: 0.25,
    x1: 1,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: true,
    omitPlusX: false,
  });
  const ref: VolumeReference = { x: 0.25, y: 0.5, z: 0.5 };
  const forward = measureSplitVolumes(piece, remainder, ref);
  const swapped = measureSplitVolumes(remainder, piece, ref);

  approx(swapped.pieceRatio, forward.remainderRatio, 1e-9, '交换后 piece 占比');
  approx(swapped.remainderRatio, forward.pieceRatio, 1e-9, '交换后 remainder 占比');
  approx(swapped.balance, forward.balance, 1e-9, '交换后均衡度');
  approx(swapped.totalVolume, forward.totalVolume, 1e-9, '交换后总体积');
});

test('measureSplitVolumes：总体积等于两侧体积之和', () => {
  const piece = boxMesh({
    x0: 0,
    x1: 0.25,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: false,
    omitPlusX: true,
  });
  const remainder = boxMesh({
    x0: 0.25,
    x1: 1,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: true,
    omitPlusX: false,
  });
  const metrics = measureSplitVolumes(piece, remainder, { x: 0.25, y: 0.5, z: 0.5 });
  approx(
    metrics.totalVolume,
    metrics.pieceVolume + metrics.remainderVolume,
    1e-9,
    '总体积恒等式',
  );
  approx(metrics.pieceRatio + metrics.remainderRatio, 1, 1e-9, '占比之和');
});

test('measureSplitVolumes：两侧体积取绝对值，反向绕序不改变占比', () => {
  const piece = boxMesh({
    x0: 0,
    x1: 0.25,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: false,
    omitPlusX: true,
  });
  const remainder = boxMesh({
    x0: 0.25,
    x1: 1,
    y0: 0,
    y1: 1,
    z0: 0,
    z1: 1,
    omitMinusX: true,
    omitPlusX: false,
  });
  const ref: VolumeReference = { x: 0.25, y: 0.5, z: 0.5 };
  const upright = measureSplitVolumes(piece, remainder, ref);
  const inverted = measureSplitVolumes(flipWinding(piece), remainder, ref);

  approx(inverted.pieceVolume, upright.pieceVolume, 1e-9, '反向绕序后的 piece 体积');
  approx(inverted.pieceRatio, upright.pieceRatio, 1e-9, '反向绕序后的 piece 占比');
  approx(inverted.balance, upright.balance, 1e-9, '反向绕序后的均衡度');
});

test('measureSplitVolumes：空网格不产生 NaN', () => {
  const empty: MeshData = { positions: [], normals: [], uvs: [], groups: [] };
  const metrics = measureSplitVolumes(empty, empty, CENTER);

  // 源码在 totalVolume <= 1e-9 时直接回落到「对半」的 0.5 / 0.5 / 0.5，
  // 而不是让 0/0 变成 NaN；体积字段同时归零。
  approx(metrics.pieceVolume, 0, 1e-9, 'piece 体积');
  approx(metrics.remainderVolume, 0, 1e-9, 'remainder 体积');
  approx(metrics.totalVolume, 0, 1e-9, '总体积');
  approx(metrics.pieceRatio, 0.5, 1e-9, 'piece 占比');
  approx(metrics.remainderRatio, 0.5, 1e-9, 'remainder 占比');
  approx(metrics.balance, 0.5, 1e-9, '均衡度');
  assert.ok(!Number.isNaN(metrics.pieceRatio), 'piece 占比不应为 NaN');
  assert.ok(!Number.isNaN(metrics.remainderRatio), 'remainder 占比不应为 NaN');
});

test('measureSplitVolumes：总体积低于 1e-9 阈值时同样走回落分支', () => {
  // 边长 1e-4 的立方体体积为 1e-12 < 1e-9，命中源码的回落阈值。
  const tiny = boxMesh({
    x0: 0,
    x1: 1e-4,
    y0: 0,
    y1: 1e-4,
    z0: 0,
    z1: 1e-4,
    omitMinusX: false,
    omitPlusX: false,
  });
  const metrics = measureSplitVolumes(tiny, tiny, CENTER);
  approx(metrics.totalVolume, 0, 1e-9, '回落后的总体积');
  approx(metrics.pieceRatio, 0.5, 1e-9, '回落后的 piece 占比');
  approx(metrics.remainderRatio, 0.5, 1e-9, '回落后的 remainder 占比');
  approx(metrics.balance, 0.5, 1e-9, '回落后的均衡度');
});
