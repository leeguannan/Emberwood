import test from 'node:test';
import assert from 'node:assert/strict';

import {
  MATERIAL_GROUP,
  MIN_CUT_THICKNESS,
  PILE_MAX_HORIZONTAL_SPAN,
  PILE_MAX_MIN_HORIZONTAL_SPAN,
  STACK_LAYER_HEIGHT,
  WEAK_SPOT_STAMINA_SAVED_RATIO,
  computeCrossSectionFootprint,
  computeStackPyramidSlot,
  evaluateWeakSpotAlignment,
  isPieceTooThinAlongNormal,
  sliceLogMeshByPlane,
  type MaterialGroupIndex,
  type MeshData,
  type MeshGroupRange,
  type Vec3,
} from './meshSlicer.ts';

/* -------------------------------------------------------------------------- */
/* 测试辅助：构造闭合盒状木桩网格                                               */
/* -------------------------------------------------------------------------- */

interface TVertex {
  p: Vec3;
  n: Vec3;
  uv: { x: number; y: number };
}

type FaceName = 'px' | 'nx' | 'py' | 'ny' | 'pz' | 'nz';

const DEFAULT_FACE_MATERIAL: Record<FaceName, MaterialGroupIndex> = {
  px: MATERIAL_GROUP.BARK,
  nx: MATERIAL_GROUP.BARK,
  pz: MATERIAL_GROUP.BARK,
  nz: MATERIAL_GROUP.BARK,
  py: MATERIAL_GROUP.END_GRAIN,
  ny: MATERIAL_GROUP.END_GRAIN,
};

const FACE_CORNERS: Record<FaceName, Vec3[]> = {
  // 顶点顺序保证面法线朝外。
  px: [
    { x: 1, y: -1, z: -1 },
    { x: 1, y: 1, z: -1 },
    { x: 1, y: 1, z: 1 },
    { x: 1, y: -1, z: 1 },
  ],
  nx: [
    { x: -1, y: -1, z: -1 },
    { x: -1, y: -1, z: 1 },
    { x: -1, y: 1, z: 1 },
    { x: -1, y: 1, z: -1 },
  ],
  py: [
    { x: -1, y: 1, z: -1 },
    { x: -1, y: 1, z: 1 },
    { x: 1, y: 1, z: 1 },
    { x: 1, y: 1, z: -1 },
  ],
  ny: [
    { x: -1, y: -1, z: -1 },
    { x: 1, y: -1, z: -1 },
    { x: 1, y: -1, z: 1 },
    { x: -1, y: -1, z: 1 },
  ],
  pz: [
    { x: -1, y: -1, z: 1 },
    { x: 1, y: -1, z: 1 },
    { x: 1, y: 1, z: 1 },
    { x: -1, y: 1, z: 1 },
  ],
  nz: [
    { x: -1, y: -1, z: -1 },
    { x: -1, y: 1, z: -1 },
    { x: 1, y: 1, z: -1 },
    { x: 1, y: -1, z: -1 },
  ],
};

function makeBoxTriangles(
  size: Vec3,
  materialOf: (face: FaceName) => MaterialGroupIndex = (face) => DEFAULT_FACE_MATERIAL[face],
): { material: MaterialGroupIndex; vertices: TVertex[] }[] {
  const sx = size.x / 2;
  const sy = size.y / 2;
  const sz = size.z / 2;
  const triangles: { material: MaterialGroupIndex; vertices: TVertex[] }[] = [];

  for (const face of Object.keys(FACE_CORNERS) as FaceName[]) {
    const normal = faceNormal(face);
    const corners = FACE_CORNERS[face].map((c) => ({ x: c.x * sx, y: c.y * sy, z: c.z * sz }));
    const uvs = [
      { x: 0, y: 0 },
      { x: 1, y: 0 },
      { x: 1, y: 1 },
      { x: 0, y: 1 },
    ];
    const material = materialOf(face);
    for (const [i0, i1, i2] of [
      [0, 1, 2],
      [0, 2, 3],
    ]) {
      triangles.push({
        material,
        vertices: [i0, i1, i2].map((index) => ({
          p: corners[index],
          n: normal,
          uv: uvs[index],
        })),
      });
    }
  }
  return triangles;
}

function faceNormal(face: FaceName): Vec3 {
  switch (face) {
    case 'px':
      return { x: 1, y: 0, z: 0 };
    case 'nx':
      return { x: -1, y: 0, z: 0 };
    case 'py':
      return { x: 0, y: 1, z: 0 };
    case 'ny':
      return { x: 0, y: -1, z: 0 };
    case 'pz':
      return { x: 0, y: 0, z: 1 };
    default:
      return { x: 0, y: 0, z: -1 };
  }
}

function buildMesh(
  triangles: { material: MaterialGroupIndex; vertices: TVertex[] }[],
): MeshData {
  const byMaterial = new Map<MaterialGroupIndex, TVertex[][]>([
    [MATERIAL_GROUP.BARK, []],
    [MATERIAL_GROUP.END_GRAIN, []],
    [MATERIAL_GROUP.HEARTWOOD, []],
  ]);

  for (const triangle of triangles) {
    byMaterial.get(triangle.material)!.push(triangle.vertices);
  }

  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const groups: MeshGroupRange[] = [];

  for (const material of [
    MATERIAL_GROUP.BARK,
    MATERIAL_GROUP.END_GRAIN,
    MATERIAL_GROUP.HEARTWOOD,
  ] as const) {
    const start = positions.length / 3;
    for (const vertices of byMaterial.get(material)!) {
      for (const vertex of vertices) {
        positions.push(vertex.p.x, vertex.p.y, vertex.p.z);
        normals.push(vertex.n.x, vertex.n.y, vertex.n.z);
        uvs.push(vertex.uv.x, vertex.uv.y);
      }
    }
    groups.push({ start, count: positions.length / 3 - start, materialIndex: material });
  }

  return { positions, normals, uvs, groups };
}

function makeBoxMesh(
  size: Vec3,
  materialOf?: (face: FaceName) => MaterialGroupIndex,
): MeshData {
  return buildMesh(makeBoxTriangles(size, materialOf));
}

/* -------------------------------------------------------------------------- */
/* 测试辅助：读取几何指标                                                       */
/* -------------------------------------------------------------------------- */

function pointAt(positions: ArrayLike<number>, vertexIndex: number): Vec3 {
  const i = vertexIndex * 3;
  return { x: positions[i], y: positions[i + 1], z: positions[i + 2] };
}

function triangleArea(a: Vec3, b: Vec3, c: Vec3): number {
  const ux = b.x - a.x;
  const uy = b.y - a.y;
  const uz = b.z - a.z;
  const vx = c.x - a.x;
  const vy = c.y - a.y;
  const vz = c.z - a.z;
  const cx = uy * vz - uz * vy;
  const cy = uz * vx - ux * vz;
  const cz = ux * vy - uy * vx;
  return Math.hypot(cx, cy, cz) * 0.5;
}

function areaByMaterial(mesh: MeshData): [number, number, number] {
  const areas: [number, number, number] = [0, 0, 0];
  for (const group of mesh.groups) {
    for (let i = group.start; i < group.start + group.count; i += 3) {
      const a = pointAt(mesh.positions, i);
      const b = pointAt(mesh.positions, i + 1);
      const c = pointAt(mesh.positions, i + 2);
      areas[group.materialIndex] += triangleArea(a, b, c);
    }
  }
  return areas;
}

function signedDistance(p: Vec3, n: Vec3, point: Vec3): number {
  return (p.x - point.x) * n.x + (p.y - point.y) * n.y + (p.z - point.z) * n.z;
}

/** 统计落在切面上的某材质三角形总面积。 */
function onPlaneArea(
  mesh: MeshData,
  n: Vec3,
  point: Vec3,
  material: MaterialGroupIndex,
  tolerance = 1e-6,
): number {
  let area = 0;
  for (const group of mesh.groups) {
    if (group.materialIndex !== material) continue;
    for (let i = group.start; i < group.start + group.count; i += 3) {
      const a = pointAt(mesh.positions, i);
      const b = pointAt(mesh.positions, i + 1);
      const c = pointAt(mesh.positions, i + 2);
      if (
        Math.abs(signedDistance(a, n, point)) <= tolerance &&
        Math.abs(signedDistance(b, n, point)) <= tolerance &&
        Math.abs(signedDistance(c, n, point)) <= tolerance
      ) {
        area += triangleArea(a, b, c);
      }
    }
  }
  return area;
}

/** 收集切面上的封盖三角形面法线（单位化后）。 */
function capFaceNormals(mesh: MeshData, n: Vec3, point: Vec3, tolerance = 1e-6): Vec3[] {
  const normals: Vec3[] = [];
  for (const group of mesh.groups) {
    if (group.materialIndex !== MATERIAL_GROUP.HEARTWOOD) continue;
    for (let i = group.start; i < group.start + group.count; i += 3) {
      const a = pointAt(mesh.positions, i);
      const b = pointAt(mesh.positions, i + 1);
      const c = pointAt(mesh.positions, i + 2);
      if (
        Math.abs(signedDistance(a, n, point)) <= tolerance &&
        Math.abs(signedDistance(b, n, point)) <= tolerance &&
        Math.abs(signedDistance(c, n, point)) <= tolerance
      ) {
        const ux = b.x - a.x;
        const uy = b.y - a.y;
        const uz = b.z - a.z;
        const vx = c.x - a.x;
        const vy = c.y - a.y;
        const vz = c.z - a.z;
        const cx = uy * vz - uz * vy;
        const cy = uz * vx - ux * vz;
        const cz = ux * vy - uy * vx;
        const len = Math.hypot(cx, cy, cz);
        if (len > 1e-12) normals.push({ x: cx / len, y: cy / len, z: cz / len });
      }
    }
  }
  return normals;
}

function approx(actual: number, expected: number, tolerance = 1e-9, message = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message} 期望 ${expected}，实际 ${actual}`,
  );
}

function nearVec(actual: Vec3, expected: Vec3, tolerance = 1e-9): void {
  approx(actual.x, expected.x, tolerance, 'x');
  approx(actual.y, expected.y, tolerance, 'y');
  approx(actual.z, expected.z, tolerance, 'z');
}

const Z_AXIS: Vec3 = { x: 0, y: 0, z: 1 };
const ZERO: Vec3 = { x: 0, y: 0, z: 0 };

/* -------------------------------------------------------------------------- */
/* 1. 平面切割：体积、分组与封盖                                                */
/* -------------------------------------------------------------------------- */

test('切割 0.3×0.4×0.3 木桩：体积守恒、比例 0.5、piece 在正面', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.6);

  approx(result.metrics.totalVolume, 0.036, 1e-12, '总体积');
  approx(result.metrics.pieceVolume, 0.018, 1e-12, 'piece 体积');
  approx(result.metrics.remainderVolume, 0.018, 1e-12, 'remainder 体积');
  approx(result.metrics.volumeRatio, 0.5, 1e-12, '体积占比');
  assert.equal(result.pieceSide, 1);
});

test('两侧切面都以 Group 2 扇形封盖补齐，法线朝外', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.6);

  // 切面面积 = 0.3 × 0.4 = 0.12，两侧各一份。
  approx(onPlaneArea(result.piece, Z_AXIS, ZERO, MATERIAL_GROUP.HEARTWOOD), 0.12, 1e-9, 'piece 封盖');
  approx(
    onPlaneArea(result.remainder, Z_AXIS, ZERO, MATERIAL_GROUP.HEARTWOOD),
    0.12,
    1e-9,
    'remainder 封盖',
  );

  // piece 位于 +Z 侧，封盖外法线朝 -Z。
  for (const normal of capFaceNormals(result.piece, Z_AXIS, ZERO)) {
    assert.ok(normal.z < -0.999, `piece 封盖法线应朝 -Z，实际 ${normal.z}`);
  }
  // remainder 位于 -Z 侧，封盖外法线朝 +Z。
  for (const normal of capFaceNormals(result.remainder, Z_AXIS, ZERO)) {
    assert.ok(normal.z > 0.999, `remainder 封盖法线应朝 +Z，实际 ${normal.z}`);
  }
});

test('切面质心为交线多边形的面积质心', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const shifted = sliceLogMeshByPlane(mesh, Z_AXIS, { x: 0, y: 0, z: 0.05 }, 0.99);
  approx(shifted.cutLoopCentroid.x, 0, 1e-9, '质心 x');
  approx(shifted.cutLoopCentroid.y, 0, 1e-9, '质心 y');
  approx(shifted.cutLoopCentroid.z, 0.05, 1e-9, '质心 z');
  assert.equal(shifted.cutLoops.length, 1, '单刀应形成 1 个交线闭环');
});

test('封盖 UV 的 V 轴沿世界 Y（木材纤维方向）', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.6);

  let checked = 0;
  for (const group of result.piece.groups) {
    if (group.materialIndex !== MATERIAL_GROUP.HEARTWOOD) continue;
    for (let i = group.start; i < group.start + group.count; i += 3) {
      const a = pointAt(result.piece.positions, i);
      const b = pointAt(result.piece.positions, i + 1);
      const c = pointAt(result.piece.positions, i + 2);
      const allOnPlane =
        Math.abs(signedDistance(a, Z_AXIS, ZERO)) <= 1e-6 &&
        Math.abs(signedDistance(b, Z_AXIS, ZERO)) <= 1e-6 &&
        Math.abs(signedDistance(c, Z_AXIS, ZERO)) <= 1e-6;
      if (!allOnPlane) continue;
      for (const vertexIndex of [i, i + 1, i + 2]) {
        const uvIndex = vertexIndex * 2;
        const p = pointAt(result.piece.positions, vertexIndex);
        approx(result.piece.uvs[uvIndex + 1], 0.5 + p.y, 1e-9, '封盖 UV.v');
        checked += 1;
      }
    }
  }
  assert.ok(checked > 0, '应至少校验一个封盖顶点');
});

test('切割后仍保留三个材质组，且树皮/端面面积各占一半', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.6);

  assert.equal(result.piece.groups.length, 3);
  assert.deepEqual(
    result.piece.groups.map((group) => group.materialIndex),
    [0, 1, 2],
  );

  const pieceAreas = areaByMaterial(result.piece);
  // 原树皮 0.48、端面 0.18，各切走一半。
  approx(pieceAreas[MATERIAL_GROUP.BARK], 0.24, 1e-9, 'piece 树皮面积');
  approx(pieceAreas[MATERIAL_GROUP.END_GRAIN], 0.09, 1e-9, 'piece 端面面积');
  approx(pieceAreas[MATERIAL_GROUP.HEARTWOOD], 0.12, 1e-9, 'piece 心材面积');
});

test('切割不修改输入网格', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const before = Array.from(mesh.positions);
  sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.6);
  assert.deepEqual(Array.from(mesh.positions), before);
});

test('切面完全在网格外侧：无封盖、piece 为空、不可入垛', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, { x: 0, y: 0, z: 5 }, 0.6);

  assert.equal(result.cutLoops.length, 0);
  assert.equal(result.piece.positions.length, 0);
  approx(result.metrics.totalVolume, 0.036, 1e-9, '总体积');
  approx(result.metrics.pieceVolume, 0, 1e-9, 'piece 体积');
  assert.equal(result.readyForPile, false);
  nearVec(result.cutLoopCentroid, { x: 0, y: 0, z: 5 });
});

test('刀面贴着端面掠过：不切割、不生成封盖、整块原样留在木桩', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const inputAreas = areaByMaterial(mesh);

  // 切面恰好与 +Z 端面共面：没有任何三角形真正跨过切面。
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, { x: 0, y: 0, z: 0.15 }, 0.6);

  assert.equal(result.piece.positions.length, 0);
  assert.equal(result.cutLoops.length, 0);
  assert.equal(result.readyForPile, false);
  assert.equal(result.metrics.isSlab, false);
  assert.equal(result.case2PreservedTriangles, 2);

  approx(result.metrics.totalVolume, 0.036, 1e-9, '总体积');
  approx(result.metrics.remainderVolume, 0.036, 1e-9, 'remainder 体积');
  approx(result.metrics.pieceVolume, 0, 1e-9, 'piece 体积');

  // 材质面积与输入一致：贴合面上没有叠加封盖，避免 z-fighting。
  const outputAreas = areaByMaterial(result.remainder);
  approx(outputAreas[MATERIAL_GROUP.BARK], inputAreas[MATERIAL_GROUP.BARK], 1e-9, '树皮面积');
  approx(
    outputAreas[MATERIAL_GROUP.END_GRAIN],
    inputAreas[MATERIAL_GROUP.END_GRAIN],
    1e-9,
    '端面面积',
  );
  assert.equal(outputAreas[MATERIAL_GROUP.HEARTWOOD], 0);
});

/* -------------------------------------------------------------------------- */
/* 2. 「片」与「根」：readyForPile 三重判定                                     */
/* -------------------------------------------------------------------------- */

test('紧凑柴根：体积占比、最大弦长、最小跨度全部达标 → readyForPile = true', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.6);

  assert.equal(result.readyForPile, true);
  assert.equal(result.metrics.isSlab, false);
  approx(result.metrics.volumeRatio, 0.5, 1e-12);
  approx(result.metrics.maxHorizontalSpan, Math.hypot(0.3, 0.15), 1e-9, '最大水平弦长');
  approx(result.metrics.minHorizontalSpan, 0.15, 1e-9, '最小水平跨度');
  assert.ok(result.metrics.maxHorizontalSpan <= PILE_MAX_HORIZONTAL_SPAN);
  assert.ok(result.metrics.minHorizontalSpan <= PILE_MAX_MIN_HORIZONTAL_SPAN);
});

test('宽薄木片（maxHorizontalSpan > 0.47m）必须留在木桩上', () => {
  const mesh = makeBoxMesh({ x: 0.6, y: 0.6, z: 0.6 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.9);

  assert.ok(result.metrics.maxHorizontalSpan > PILE_MAX_HORIZONTAL_SPAN);
  assert.equal(result.metrics.isSlab, true);
  assert.equal(result.readyForPile, false);
});

test('体积占比超过阈值时不算根', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.4);

  approx(result.metrics.volumeRatio, 0.5, 1e-12);
  assert.equal(result.readyForPile, false);
});

test('最小水平跨度 > 0.31m 时不算根（虽非片，但仍需继续劈）', () => {
  // 沿 Z 切下 0.32m 厚、水平 0.33×0.32 的方块：直径 0.46 ≤ 0.47，但最小跨度 0.32 > 0.31。
  const mesh = makeBoxMesh({ x: 0.33, y: 0.33, z: 1.0 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, { x: 0, y: 0, z: 0.18 }, 0.5);

  approx(result.metrics.volumeRatio, 0.32, 1e-9);
  assert.ok(result.metrics.maxHorizontalSpan <= PILE_MAX_HORIZONTAL_SPAN);
  assert.ok(result.metrics.minHorizontalSpan > PILE_MAX_MIN_HORIZONTAL_SPAN);
  assert.equal(result.metrics.isSlab, false);
  assert.equal(result.readyForPile, false);
});

test('水平对角线接近上限的方块瓦片仍因最小跨度超标而不可入垛', () => {
  // 水平 0.32×0.34 的矩形：直径≈0.4668 < 0.47，最小跨度 0.32 > 0.31 → 不达标；
  // 改用 0.32×0.3：直径≈0.4386，最小跨度 0.30 ≤ 0.31，且体积占比 0.32。
  const mesh = makeBoxMesh({ x: 0.32, y: 0.32, z: 1.0 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, { x: 0, y: 0, z: 0.18 }, 0.5);

  approx(result.metrics.minHorizontalSpan, 0.32, 1e-9);
  assert.equal(result.readyForPile, false);
});

/* -------------------------------------------------------------------------- */
/* 3. 已有 Group 2 内剖面保留（Case 2 preserved）                               */
/* -------------------------------------------------------------------------- */

test('输入已有 Group 2 内剖面：切片后材质与面积完整保留', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 }, (face) =>
    face === 'px' ? MATERIAL_GROUP.HEARTWOOD : DEFAULT_FACE_MATERIAL[face],
  );
  const inputAreas = areaByMaterial(mesh);
  approx(inputAreas[MATERIAL_GROUP.HEARTWOOD], 0.12, 1e-9, '输入心材面积');

  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.6);
  const pieceAreas = areaByMaterial(result.piece);
  const remainderAreas = areaByMaterial(result.remainder);

  // 两侧合计 = 原 +X 面（被切成两半仍为 0.12）+ 两侧封盖（各 0.12）。
  approx(
    pieceAreas[MATERIAL_GROUP.HEARTWOOD] + remainderAreas[MATERIAL_GROUP.HEARTWOOD],
    0.12 + 0.12 * 2,
    1e-9,
    '输出心材总面积',
  );
  // 非封盖的心材面积（原内剖面）没有丢失。
  const preserved =
    pieceAreas[MATERIAL_GROUP.HEARTWOOD] +
    remainderAreas[MATERIAL_GROUP.HEARTWOOD] -
    onPlaneArea(result.piece, Z_AXIS, ZERO, MATERIAL_GROUP.HEARTWOOD) -
    onPlaneArea(result.remainder, Z_AXIS, ZERO, MATERIAL_GROUP.HEARTWOOD);
  approx(preserved, 0.12, 1e-9, '保留的原内剖面面积');
});

test('与切面共面的已有内剖面三角形按 Case 2 原样保留并计数', () => {
  const triangles = makeBoxTriangles({ x: 0.3, y: 0.4, z: 0.3 });
  // 在 z = 0 切面上追加一个共面三角形（模拟已有内剖面）。
  triangles.push({
    material: MATERIAL_GROUP.HEARTWOOD,
    vertices: [
      { p: { x: -0.1, y: -0.1, z: 0 }, n: { x: 0, y: 0, z: 1 }, uv: { x: 0, y: 0 } },
      { p: { x: 0.1, y: -0.1, z: 0 }, n: { x: 0, y: 0, z: 1 }, uv: { x: 1, y: 0 } },
      { p: { x: 0.0, y: 0.15, z: 0 }, n: { x: 0, y: 0, z: 1 }, uv: { x: 0.5, y: 1 } },
    ],
  });
  const mesh = buildMesh(triangles);

  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.6);
  assert.equal(result.case2PreservedTriangles, 1);
});

test('共面内剖面按面法线方向归属：朝 +n 的面留在 -n 侧实体上', () => {
  const triangles = makeBoxTriangles({ x: 0.3, y: 0.4, z: 0.3 });
  // 切面内的已有内剖面三角形，面法线朝 +Z（即实体位于 -Z 侧）。
  triangles.push({
    material: MATERIAL_GROUP.HEARTWOOD,
    vertices: [
      { p: { x: -0.1, y: -0.1, z: 0 }, n: { x: 0, y: 0, z: 1 }, uv: { x: 0, y: 0 } },
      { p: { x: 0.1, y: -0.1, z: 0 }, n: { x: 0, y: 0, z: 1 }, uv: { x: 1, y: 0 } },
      { p: { x: 0.0, y: 0.15, z: 0 }, n: { x: 0, y: 0, z: 1 }, uv: { x: 0.5, y: 1 } },
    ],
  });
  const mesh = buildMesh(triangles);

  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.6);
  const preservedArea = 0.025;
  const capArea = 0.12;

  // piece = +Z 一侧（front），只剩本刀封盖；-Z 一侧（back）保留旧内剖面 + 新封盖。
  approx(onPlaneArea(result.piece, Z_AXIS, ZERO, MATERIAL_GROUP.HEARTWOOD), capArea, 1e-9, 'front 封盖面积');
  approx(
    onPlaneArea(result.remainder, Z_AXIS, ZERO, MATERIAL_GROUP.HEARTWOOD),
    capArea + preservedArea,
    1e-9,
    'back 封盖 + 保留内剖面面积',
  );
});

test('一刀切两个分离木桩：两个闭环各自封盖、体积守恒', () => {
  const left = makeBoxTriangles({ x: 0.4, y: 0.3, z: 0.3 }).map((triangle) => ({
    material: triangle.material,
    vertices: triangle.vertices.map((vertex) => ({
      ...vertex,
      p: { x: vertex.p.x - 0.4, y: vertex.p.y, z: vertex.p.z },
    })),
  }));
  const right = makeBoxTriangles({ x: 0.4, y: 0.3, z: 0.3 }).map((triangle) => ({
    material: triangle.material,
    vertices: triangle.vertices.map((vertex) => ({
      ...vertex,
      p: { x: vertex.p.x + 0.4, y: vertex.p.y, z: vertex.p.z },
    })),
  }));

  const result = sliceLogMeshByPlane(buildMesh([...left, ...right]), Z_AXIS, ZERO, 0.6);

  assert.equal(result.cutLoops.length, 2);
  approx(result.metrics.totalVolume, 0.072, 1e-9, '总体积');
  approx(result.metrics.pieceVolume, 0.036, 1e-9, 'piece 体积');
  // 两个分离半块合在一起的凸包直径远超 0.47m，不可入垛。
  assert.ok(result.metrics.maxHorizontalSpan > PILE_MAX_HORIZONTAL_SPAN);
  assert.equal(result.readyForPile, false);
});

test('切片返回两侧体积质心，供码垛摆放与镜头追踪', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.6);

  nearVec(result.pieceCentroid, { x: 0, y: 0, z: 0.075 });
  nearVec(result.remainderCentroid, { x: 0, y: 0, z: -0.075 });

  const far = sliceLogMeshByPlane(mesh, Z_AXIS, { x: 0, y: 0, z: 5 }, 0.6);
  nearVec(far.pieceCentroid, { x: 0, y: 0, z: 5 });
  nearVec(far.remainderCentroid, { x: 0, y: 0, z: 0 });
});

/* -------------------------------------------------------------------------- */
/* 4. 薄片判定：isPieceTooThinAlongNormal                                      */
/* -------------------------------------------------------------------------- */

test('正对薄侧无从下刀：薄而宽 → true', () => {
  const thin = makeBoxMesh({ x: 1.2, y: 1.2, z: 0.05 });
  assert.equal(isPieceTooThinAlongNormal(thin, Z_AXIS), true);
});

test('厚度达到 0.29m 不再视为薄片', () => {
  const thick = makeBoxMesh({ x: 1.2, y: 1.2, z: 0.4 });
  assert.equal(isPieceTooThinAlongNormal(thick, Z_AXIS), false);
});

test('紧凑柴根（厚度 0.3m）不是薄片', () => {
  const piece = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  assert.equal(isPieceTooThinAlongNormal(piece, Z_AXIS), false);
  assert.equal(MIN_CUT_THICKNESS, 0.29);
});

test('薄但不够宽（宽厚比 ≤ 1.32）不触发旋转', () => {
  // 厚度 0.2 < 0.29，但水平弦长 √(0.15² + 0.2²) ≈ 0.25 ≤ 1.32 × 0.2 = 0.264：仍有下刀空间，无需转动。
  const block = makeBoxMesh({ x: 0.15, y: 0.1, z: 0.2 });
  assert.equal(isPieceTooThinAlongNormal(block, Z_AXIS), false);
});

test('切下块可直接用于旋转判定', () => {
  // 宽薄片切下后水平跨度很大、沿法线很薄 → 需要转 90° 对准宽面。
  const mesh = makeBoxMesh({ x: 1.2, y: 1.2, z: 1.2 });
  const result = sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0.9);
  assert.equal(isPieceTooThinAlongNormal(result.piece, Z_AXIS), false); // 0.6 厚，不需转
  const thinSlab = makeBoxMesh({ x: 1.2, y: 1.2, z: 0.05 });
  assert.equal(isPieceTooThinAlongNormal(thinSlab, Z_AXIS), true);
});

/* -------------------------------------------------------------------------- */
/* 5. 截面足迹：computeCrossSectionFootprint                                   */
/* -------------------------------------------------------------------------- */

test('截面足迹返回 width/thickness/height/isXThinner', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 1.2, z: 0.5 });
  const footprint = computeCrossSectionFootprint(mesh);

  approx(footprint.width, 0.5, 1e-12, 'width');
  approx(footprint.thickness, 0.3, 1e-12, 'thickness');
  approx(footprint.height, 1.2, 1e-12, 'height');
  assert.equal(footprint.isXThinner, true);
});

test('isXThinner 在 X 比 Z 厚时为 false，相等时也为 false', () => {
  const thickX = makeBoxMesh({ x: 0.5, y: 1.2, z: 0.3 });
  assert.equal(computeCrossSectionFootprint(thickX).isXThinner, false);

  const square = makeBoxMesh({ x: 0.3, y: 1.2, z: 0.3 });
  assert.equal(computeCrossSectionFootprint(square).isXThinner, false);
});

test('空网格截面足迹全为 0', () => {
  const empty: MeshData = { positions: [], normals: [], uvs: [], groups: [] };
  const footprint = computeCrossSectionFootprint(empty);
  assert.deepEqual(footprint, { width: 0, thickness: 0, height: 0, isXThinner: false });
});

/* -------------------------------------------------------------------------- */
/* 6. 金字塔码垛：computeStackPyramidSlot                                      */
/* -------------------------------------------------------------------------- */

test('5→4→3→2→1 共 15 个槽位，层内居中且呈金字塔', () => {
  const slots = Array.from({ length: 15 }, (_, index) => computeStackPyramidSlot(index));
  assert.ok(slots.every((slot) => slot !== null));

  const layers = slots.map((slot) => slot!.layer);
  assert.deepEqual(layers, [
    0, 0, 0, 0, 0,
    1, 1, 1, 1,
    2, 2, 2,
    3, 3,
    4,
  ]);

  const layer0X = slots.slice(0, 5).map((slot) => slot!.xLocal);
  assert.deepEqual(layer0X, [-2, -1, 0, 1, 2]);

  const layer1X = slots.slice(5, 9).map((slot) => slot!.xLocal);
  assert.deepEqual(layer1X, [-1.5, -0.5, 0.5, 1.5]);

  const layer2X = slots.slice(9, 12).map((slot) => slot!.xLocal);
  assert.deepEqual(layer2X, [-1, 0, 1]);
});

test('层间交错嵌套：相邻层 x 偏移 0.5 根宽，y 按 √3/2 递增', () => {
  const bottom = computeStackPyramidSlot(0);
  const second = computeStackPyramidSlot(5);
  assert.ok(bottom && second);
  approx(bottom.xLocal, -2);
  approx(second.xLocal, -1.5);
  approx(second.yLocal, STACK_LAYER_HEIGHT);
  approx(STACK_LAYER_HEIGHT, Math.sqrt(3) / 2);
});

test('zLocal 恒为 0（单排码放）', () => {
  for (let index = 0; index < 15; index += 1) {
    assert.equal(computeStackPyramidSlot(index)!.zLocal, 0);
  }
});

test('码垛槽位支持自定义底层宽度', () => {
  assert.equal(computeStackPyramidSlot(5, 3)!.layer, 2);
  const overflow = computeStackPyramidSlot(6, 3);
  assert.ok(overflow);
  assert.equal(overflow.pileIndex, 1);
  assert.equal(overflow.slotInPile, 0);
  assert.equal(overflow.layer, 0);
  assert.deepEqual(
    [0, 1, 2, 3, 4, 5].map((index) => computeStackPyramidSlot(index, 3)!),
    [
      { index: 0, pileIndex: 0, slotInPile: 0, layer: 0, column: 0, xLocal: -1, yLocal: 0, zLocal: 0 },
      { index: 1, pileIndex: 0, slotInPile: 1, layer: 0, column: 1, xLocal: 0, yLocal: 0, zLocal: 0 },
      { index: 2, pileIndex: 0, slotInPile: 2, layer: 0, column: 2, xLocal: 1, yLocal: 0, zLocal: 0 },
      {
        index: 3,
        pileIndex: 0,
        slotInPile: 3,
        layer: 1,
        column: 0,
        xLocal: -0.5,
        yLocal: STACK_LAYER_HEIGHT,
        zLocal: 0,
      },
      {
        index: 4,
        pileIndex: 0,
        slotInPile: 4,
        layer: 1,
        column: 1,
        xLocal: 0.5,
        yLocal: STACK_LAYER_HEIGHT,
        zLocal: 0,
      },
      {
        index: 5,
        pileIndex: 0,
        slotInPile: 5,
        layer: 2,
        column: 0,
        xLocal: 0,
        yLocal: 2 * STACK_LAYER_HEIGHT,
        zLocal: 0,
      },
    ],
  );
});

test('跨垛累计：第 16 个槽位自动进入第二垛，不会返回 null', () => {
  const slot = computeStackPyramidSlot(15);
  assert.ok(slot);
  assert.equal(slot.index, 15);
  assert.equal(slot.pileIndex, 1);
  assert.equal(slot.slotInPile, 0);
  assert.equal(slot.layer, 0);
  assert.equal(slot.column, 0);
  approx(slot.xLocal, -2);
  approx(slot.yLocal, 0);

  const deep = computeStackPyramidSlot(42);
  assert.ok(deep);
  assert.equal(deep.pileIndex, 2);
  assert.equal(deep.slotInPile, 12);
});

test('非法槽位参数返回 null', () => {
  assert.equal(computeStackPyramidSlot(-1), null);
  assert.equal(computeStackPyramidSlot(1.5), null);
  assert.equal(computeStackPyramidSlot(0, 0), null);
  assert.equal(computeStackPyramidSlot(0, Number.NaN), null);
});

/* -------------------------------------------------------------------------- */
/* 7. 顺纹弱点：evaluateWeakSpotAlignment                                      */
/* -------------------------------------------------------------------------- */

test('完全对准顺纹：省 55% 体力并掉落松脂火绒', () => {
  const angle = 0.5;
  const aim = { x: Math.sin(angle), y: 0, z: Math.cos(angle) };
  const result = evaluateWeakSpotAlignment(aim, angle);

  assert.equal(result.hit, true);
  approx(result.angleErrorDeg, 0, 1e-9);
  approx(result.staminaCostMultiplier, 0.45, 1e-12);
  approx(result.staminaSavedRatio, WEAK_SPOT_STAMINA_SAVED_RATIO, 1e-12);
  assert.equal(result.resinTinderDrop, true);
  assert.equal(result.resinTinderAmount, 1);
});

test('容差 16°：误差 10° 命中，20° 不命中', () => {
  const tolerance = 16;
  const weakSpot = 0;
  const aligned = (errorDeg: number) => {
    const radians = (errorDeg * Math.PI) / 180;
    return evaluateWeakSpotAlignment({ x: Math.sin(radians), y: 0, z: Math.cos(radians) }, weakSpot, tolerance);
  };

  const hit = aligned(10);
  assert.equal(hit.hit, true);
  approx(hit.angleErrorDeg, 10, 1e-9);

  const miss = aligned(20);
  assert.equal(miss.hit, false);
  assert.equal(miss.staminaCostMultiplier, 1);
  assert.equal(miss.staminaSavedRatio, 0);
  assert.equal(miss.resinTinderDrop, false);
  assert.equal(miss.resinTinderAmount, 0);
});

test('角度环绕：179° 与 -179° 相差 2° → 命中', () => {
  const oneDegree = Math.PI / 180;
  const weakSpot = Math.PI - oneDegree;
  const aimAngle = -Math.PI + oneDegree;
  const aim = { x: Math.sin(aimAngle), y: 0, z: Math.cos(aimAngle) };
  const result = evaluateWeakSpotAlignment(aim, weakSpot);

  assert.equal(result.hit, true);
  approx(result.angleErrorDeg, 2, 1e-9);
});

test('竖直向下劈没有水平分量，无法对准顺纹', () => {
  const result = evaluateWeakSpotAlignment({ x: 0, y: -1, z: 0 }, 0);
  assert.equal(result.hit, false);
  approx(result.angleErrorDeg, 180, 1e-9);
});

test('自定义容差可放宽/收紧命中窗口', () => {
  const aim = { x: Math.sin((20 * Math.PI) / 180), y: 0, z: Math.cos((20 * Math.PI) / 180) };
  assert.equal(evaluateWeakSpotAlignment(aim, 0, 16).hit, false);
  assert.equal(evaluateWeakSpotAlignment(aim, 0, 30).hit, true);
  assert.equal(evaluateWeakSpotAlignment(aim, 0, 0).hit, false);
});

test('弱点角度非法时抛错', () => {
  assert.throws(() => evaluateWeakSpotAlignment(Z_AXIS, Number.NaN), /weakSpotAngle/);
});

/* -------------------------------------------------------------------------- */
/* 8. 输入校验                                                                 */
/* -------------------------------------------------------------------------- */

test('零向量刀面法线抛错', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  assert.throws(() => sliceLogMeshByPlane(mesh, ZERO, ZERO, 0.5), /planeNormal/);
});

test('体积阈值越界抛错', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  assert.throws(() => sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 0), /pileVolumeThresholdRatio/);
  assert.throws(() => sliceLogMeshByPlane(mesh, Z_AXIS, ZERO, 1.2), /pileVolumeThresholdRatio/);
});

test('材质组未连续覆盖全部顶点时抛错', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const broken: MeshData = {
    positions: mesh.positions,
    normals: mesh.normals,
    uvs: mesh.uvs,
    groups: [{ start: 3, count: mesh.positions.length - 3, materialIndex: 0 }],
  };
  assert.throws(() => sliceLogMeshByPlane(broken, Z_AXIS, ZERO, 0.5), /groups/);
});

test('UV 长度不匹配时抛错', () => {
  const mesh = makeBoxMesh({ x: 0.3, y: 0.4, z: 0.3 });
  const broken: MeshData = {
    positions: mesh.positions,
    normals: mesh.normals,
    uvs: Array.from(mesh.uvs).slice(0, 10),
    groups: mesh.groups,
  };
  assert.throws(() => sliceLogMeshByPlane(broken, Z_AXIS, ZERO, 0.5), /uvs/);
});
