import test from 'node:test';
import assert from 'node:assert/strict';

import { MATERIAL_GROUP, sliceLogMeshByPlane, type MeshData } from '../game/meshSlicer.ts';

import { LOG } from './config.ts';
import { createLogMeshData } from './logGeometry.ts';

/* -------------------------------------------------------------------------- */
/* 测试辅助                                                                     */
/* -------------------------------------------------------------------------- */

interface Tri {
  readonly a: readonly [number, number, number];
  readonly b: readonly [number, number, number];
  readonly c: readonly [number, number, number];
  readonly na: readonly [number, number, number];
  readonly nb: readonly [number, number, number];
  readonly nc: readonly [number, number, number];
}

function readTriangles(mesh: MeshData): Tri[] {
  const p = mesh.positions;
  const n = mesh.normals;
  const out: Tri[] = [];
  for (let i = 0; i + 8 < p.length; i += 9) {
    out.push({
      a: [p[i] ?? 0, p[i + 1] ?? 0, p[i + 2] ?? 0],
      b: [p[i + 3] ?? 0, p[i + 4] ?? 0, p[i + 5] ?? 0],
      c: [p[i + 6] ?? 0, p[i + 7] ?? 0, p[i + 8] ?? 0],
      na: [n[i] ?? 0, n[i + 1] ?? 0, n[i + 2] ?? 0],
      nb: [n[i + 3] ?? 0, n[i + 4] ?? 0, n[i + 5] ?? 0],
      nc: [n[i + 6] ?? 0, n[i + 7] ?? 0, n[i + 8] ?? 0],
    });
  }
  return out;
}

function sub(a: readonly number[], b: readonly number[]): [number, number, number] {
  return [a[0] - b[0], a[1] - b[1], a[2] - b[2]];
}

function cross(u: readonly number[], v: readonly number[]): [number, number, number] {
  return [
    u[1] * v[2] - u[2] * v[1],
    u[2] * v[0] - u[0] * v[2],
    u[0] * v[1] - u[1] * v[0],
  ];
}

function dot(u: readonly number[], v: readonly number[]): number {
  return u[0] * v[0] + u[1] * v[1] + u[2] * v[2];
}

function length(u: readonly number[]): number {
  return Math.hypot(u[0], u[1], u[2]);
}

function centroid(tri: Tri): [number, number, number] {
  return [
    (tri.a[0] + tri.b[0] + tri.c[0]) / 3,
    (tri.a[1] + tri.b[1] + tri.c[1]) / 3,
    (tri.a[2] + tri.b[2] + tri.c[2]) / 3,
  ];
}

function geometricNormal(tri: Tri): [number, number, number] {
  return cross(sub(tri.b, tri.a), sub(tri.c, tri.a));
}

/** 有向体积（Σ a·(b×c)/6）：外法线一致且闭合时为正。 */
function signedVolume(mesh: MeshData): number {
  const p = mesh.positions;
  let volume = 0;
  for (let i = 0; i + 8 < p.length; i += 9) {
    const ax = p[i] ?? 0;
    const ay = p[i + 1] ?? 0;
    const az = p[i + 2] ?? 0;
    const bx = p[i + 3] ?? 0;
    const by = p[i + 4] ?? 0;
    const bz = p[i + 5] ?? 0;
    const cx = p[i + 6] ?? 0;
    const cy = p[i + 7] ?? 0;
    const cz = p[i + 8] ?? 0;
    volume +=
      (ax * (by * cz - bz * cy) - ay * (bx * cz - bz * cx) + az * (bx * cy - by * cx)) / 6;
  }
  return volume;
}

function groupOf(mesh: MeshData, vertexIndex: number): number {
  for (const group of mesh.groups) {
    if (vertexIndex >= group.start && vertexIndex < group.start + group.count) {
      return group.materialIndex;
    }
  }
  return -1;
}

function verticesInGroup(mesh: MeshData, materialIndex: number): number[] {
  const out: number[] = [];
  for (let i = 0; i < mesh.positions.length / 3; i += 1) {
    if (groupOf(mesh, i) === materialIndex) out.push(i);
  }
  return out;
}

function keyOf(mesh: MeshData, vertexIndex: number): string {
  const p = mesh.positions;
  return `${(p[vertexIndex * 3] ?? 0).toFixed(9)}:${(p[vertexIndex * 3 + 1] ?? 0).toFixed(9)}:${(
    p[vertexIndex * 3 + 2] ?? 0
  ).toFixed(9)}`;
}

/* -------------------------------------------------------------------------- */
/* 1. 端面绕序：Three.js 右手 Y-up 坐标下，(cos θ, sin θ) 从 +Y 俯视为顺时针   */
/* -------------------------------------------------------------------------- */

test('createLogMeshData：端面三角形按外法线一致绕序（顶面朝 +Y、底面朝 -Y）', () => {
  const log = createLogMeshData();
  const triangles = readTriangles(log);

  let topChecked = 0;
  let bottomChecked = 0;
  for (let t = 0; t < triangles.length; t += 1) {
    const tri = triangles[t];
    if (!tri) continue;
    if (groupOf(log, t * 3) !== MATERIAL_GROUP.END_GRAIN) continue; // 端面
    const m = centroid(tri);
    const normal = geometricNormal(tri);
    if (m[1] > LOG.height * 0.5) {
      assert.ok(
        normal[1] > 0,
        `顶面三角形法线必须朝 +Y，实际 ${normal[1].toFixed(8)}（质心 y=${m[1].toFixed(4)}）`,
      );
      topChecked += 1;
    } else {
      assert.ok(
        normal[1] < 0,
        `底面三角形法线必须朝 -Y，实际 ${normal[1].toFixed(8)}（质心 y=${m[1].toFixed(4)}）`,
      );
      bottomChecked += 1;
    }
  }

  assert.ok(topChecked > 0, '应当存在顶面三角形');
  assert.ok(bottomChecked > 0, '应当存在底面三角形');
});

test('createLogMeshData：侧壁三角形法线朝径向外侧，且与显式顶点法线同向', () => {
  const log = createLogMeshData();
  const triangles = readTriangles(log);

  let sideChecked = 0;
  for (let t = 0; t < triangles.length; t += 1) {
    const tri = triangles[t];
    if (!tri) continue;
    if (groupOf(log, t * 3) !== MATERIAL_GROUP.BARK) continue; // 侧壁
    const m = centroid(tri);
    const normal = geometricNormal(tri);
    const radial: [number, number, number] = [m[0], 0, m[2]];
    const radialLength = length(radial);
    assert.ok(radialLength > 1e-6, '侧壁三角形质心必须离开轴线');
    assert.ok(
      dot(normal, radial) > 0,
      `侧壁三角形法线必须朝径向外侧，实际点积 ${dot(normal, radial).toFixed(8)}`,
    );
    // 显式顶点法线（用于着色的法线贴图）必须与几何绕序一致。
    for (const n of [tri.na, tri.nb, tri.nc]) {
      assert.ok(
        dot(normal, n) > 0,
        `显式顶点法线与几何绕序相反：几何 ${JSON.stringify(normal)} 顶点 ${JSON.stringify(n)}`,
      );
    }
    sideChecked += 1;
  }

  assert.ok(sideChecked > 0, '应当存在侧壁三角形');
});

test('createLogMeshData：整根圆木有向体积为正（整体外法线一致、几何闭合）', () => {
  const log = createLogMeshData();
  assert.ok(
    signedVolume(log) > 0,
    `圆木有向体积应为正，实际 ${signedVolume(log).toFixed(8)}`,
  );
});

/* -------------------------------------------------------------------------- */
/* 2. 水密性：端面外环必须与侧壁端部环严格重合                                 */
/* -------------------------------------------------------------------------- */

test('createLogMeshData：端面外环与侧壁上下端环顶点完全重合（圆木水密）', () => {
  const log = createLogMeshData();
  const barkVertices = verticesInGroup(log, MATERIAL_GROUP.BARK);
  const endGrainVertices = verticesInGroup(log, MATERIAL_GROUP.END_GRAIN);

  const positionsAt = (y: number): Map<string, number> => {
    const map = new Map<string, number>();
    for (const index of barkVertices) {
      const p = log.positions;
      if (Math.abs((p[index * 3 + 1] ?? 0) - y) > 1e-9) continue;
      map.set(keyOf(log, index), index);
    }
    return map;
  };

  const topWall = positionsAt(LOG.height);
  const bottomWall = positionsAt(0);
  assert.ok(topWall.size > 0, '侧壁应存在顶端环');
  assert.ok(bottomWall.size > 0, '侧壁应存在底端环');

  // 端面外环 = 端面组中半径最大的一圈顶点。
  const ringRadii = new Map<number, number>();
  for (const index of endGrainVertices) {
    const p = log.positions;
    const y = p[index * 3 + 1] ?? 0;
    const r = Math.hypot(p[index * 3] ?? 0, p[index * 3 + 2] ?? 0);
    const previous = ringRadii.get(y);
    if (previous === undefined || r > previous) ringRadii.set(y, r);
  }

  for (const y of [0, LOG.height]) {
    const outerRadius = ringRadii.get(y);
    assert.ok(outerRadius !== undefined, `端面 y=${y} 应存在外环`);
    assert.ok(
      Math.abs((outerRadius ?? 0) - LOG.radius) < 1e-9,
      `端面 y=${y} 的外环半径必须恰为 ${LOG.radius}，实际 ${outerRadius}`,
    );

    const wallRing = y === 0 ? bottomWall : topWall;
    const capOuter = new Set<string>();
    for (const index of endGrainVertices) {
      const p = log.positions;
      if (Math.abs((p[index * 3 + 1] ?? 0) - y) > 1e-9) continue;
      const r = Math.hypot(p[index * 3] ?? 0, p[index * 3 + 2] ?? 0);
      if (Math.abs(r - (outerRadius ?? 0)) > 1e-9) continue;
      capOuter.add(keyOf(log, index));
    }

    assert.equal(
      capOuter.size,
      wallRing.size,
      `端面外环与侧壁端部环的顶点数必须一致（y=${y}）`,
    );
    for (const key of capOuter) {
      assert.ok(
        wallRing.has(key),
        `端面外环顶点必须与侧壁端部环顶点重合（y=${y}，缺失 ${key}）`,
      );
    }
  }
});

/* -------------------------------------------------------------------------- */
/* 3. 预劈半圆木：切面闭环、封盖法线、体积守恒                                   */
/* -------------------------------------------------------------------------- */

test('sliceLogMeshByPlane：预劈半圆木切面闭合成环并写出心材封盖组', () => {
  const log = createLogMeshData();
  const cut = sliceLogMeshByPlane(
    log,
    { x: 1, y: 0, z: 0 },
    { x: 0.002, y: 0, z: 0 },
    0.6,
  );

  assert.ok(cut.cutLoops.length >= 1, '切面必须至少闭合成一个环，否则无法封盖');
  for (const loop of cut.cutLoops) {
    assert.ok(loop.length >= 3, '切面环至少需要 3 个点');
  }

  for (const half of [cut.piece, cut.remainder]) {
    const heartwood = half.groups.find((group) => group.materialIndex === MATERIAL_GROUP.HEARTWOOD);
    assert.ok(heartwood, '半片必须写入 HEARTWOOD 封盖组');
    assert.ok(
      (heartwood?.count ?? 0) > 0,
      '半片的 HEARTWOOD 封盖组不能为空，否则会「透」成悬空薄饼',
    );
  }
});

test('sliceLogMeshByPlane：预劈两片体积守恒，且各自有向体积为正（外法线一致）', () => {
  const log = createLogMeshData();
  const cut = sliceLogMeshByPlane(
    log,
    { x: 1, y: 0, z: 0 },
    { x: 0.002, y: 0, z: 0 },
    0.6,
  );

  const total = signedVolume(log);
  const pieceVolume = signedVolume(cut.piece);
  const remainderVolume = signedVolume(cut.remainder);

  assert.ok(total > 0, '原木有向体积应为正');
  assert.ok(pieceVolume > 0, `切下片有向体积应为正，实际 ${pieceVolume.toFixed(8)}`);
  assert.ok(
    remainderVolume > 0,
    `余料有向体积应为正，实际 ${remainderVolume.toFixed(8)}`,
  );
  assert.ok(
    Math.abs(pieceVolume + remainderVolume - total) < 1e-9,
    `两片体积之和必须等于原木体积：${pieceVolume.toFixed(8)} + ${remainderVolume.toFixed(8)} ≠ ${total.toFixed(8)}`,
  );

  // 预劈沿中面下刀，两片体积应当大致相等（允许端面起伏带来的偏差）。
  const ratio = pieceVolume / total;
  assert.ok(
    ratio > 0.4 && ratio < 0.6,
    `沿中面预劈，两片体积应当大致相等，实际占比 ${ratio.toFixed(4)}`,
  );
});

test('sliceLogMeshByPlane：半片封盖法线朝外，无退化长条三角形', () => {
  const log = createLogMeshData();
  const cut = sliceLogMeshByPlane(
    log,
    { x: 1, y: 0, z: 0 },
    { x: 0.002, y: 0, z: 0 },
    0.6,
  );

  for (const half of [cut.piece, cut.remainder]) {
    const heartwood = half.groups.find((group) => group.materialIndex === MATERIAL_GROUP.HEARTWOOD);
    assert.ok(heartwood);
    const start = heartwood?.start ?? 0;
    const count = heartwood?.count ?? 0;
    const triangles = readTriangles(half);

    // 半片自身质心：封盖在外侧，法线必须背离质心。
    const p = half.positions;
    let cx = 0;
    let cy = 0;
    let cz = 0;
    const vertexCount = p.length / 3;
    for (let i = 0; i < vertexCount; i += 1) {
      cx += p[i * 3] ?? 0;
      cy += p[i * 3 + 1] ?? 0;
      cz += p[i * 3 + 2] ?? 0;
    }
    const center: [number, number, number] = [cx / vertexCount, cy / vertexCount, cz / vertexCount];

    for (let t = 0; t < count / 3; t += 1) {
      const tri = triangles[start / 3 + t];
      if (!tri) continue;
      const normal = geometricNormal(tri);
      assert.ok(
        length(normal) > 1e-9,
        '封盖三角形不能退化（零面积长条）',
      );
      const outward = sub(centroid(tri), center);
      assert.ok(
        dot(normal, outward) > 0,
        `封盖三角形法线必须朝半片外侧，实际点积 ${dot(normal, outward).toFixed(8)}`,
      );
    }
  }
});
