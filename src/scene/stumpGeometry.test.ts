import test from 'node:test';
import assert from 'node:assert/strict';

import {
  BufferAttribute,
  BufferGeometry,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Raycaster,
  Vector3,
} from 'three';

import { MATERIAL_GROUP, type MeshData } from '../game/meshSlicer.ts';

import { STUMP } from './config.ts';
import { createStumpMeshData } from './stumpGeometry.ts';

/* -------------------------------------------------------------------------- */
/* 测试辅助                                                                     */
/* -------------------------------------------------------------------------- */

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

function positionOf(mesh: MeshData, vertexIndex: number): Vector3 {
  const p = mesh.positions;
  return new Vector3(p[vertexIndex * 3] ?? 0, p[vertexIndex * 3 + 1] ?? 0, p[vertexIndex * 3 + 2] ?? 0);
}

function radiusOf(mesh: MeshData, vertexIndex: number): number {
  const p = mesh.positions;
  return Math.hypot(p[vertexIndex * 3] ?? 0, p[vertexIndex * 3 + 2] ?? 0);
}

function angleOf(mesh: MeshData, vertexIndex: number): number {
  const p = mesh.positions;
  return Math.atan2(p[vertexIndex * 3 + 2] ?? 0, p[vertexIndex * 3] ?? 0);
}

/**
 * 按位置去重（MeshBuilder 输出的是非索引三角形汤，同一个几何顶点会重复出现）。
 * 返回的索引按方位角升序，方便顶环与顶面外圈逐角度配对。
 */
function uniqueRing(mesh: MeshData, indices: number[]): number[] {
  const seen = new Map<string, number>();
  for (const index of indices) {
    const key = keyOf(mesh, index);
    if (!seen.has(key)) seen.set(key, index);
  }
  return [...seen.values()].sort((a, b) => angleOf(mesh, a) - angleOf(mesh, b));
}

/** 把 MeshData（非索引三角形汤）包成可直接 raycast 的 three 几何体。 */
function buildGeometry(mesh: MeshData): BufferGeometry {
  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(Float32Array.from(mesh.positions), 3));
  geometry.setAttribute('normal', new BufferAttribute(Float32Array.from(mesh.normals), 3));
  geometry.setAttribute('uv', new BufferAttribute(Float32Array.from(mesh.uvs), 2));
  return geometry;
}

/** 侧壁最顶环（BARK 组中 y 等于桩顶高度的顶点）。 */
function topWallRing(mesh: MeshData): number[] {
  const bark = verticesInGroup(mesh, MATERIAL_GROUP.BARK);
  return uniqueRing(
    mesh,
    bark.filter((index) => Math.abs(positionOf(mesh, index).y - STUMP.height) <= 1e-9),
  );
}

/** 顶面年轮圆盘的最外圈（END_GRAIN 组中严格落在桩顶高度、且非圆心的顶点）。 */
function topCapRim(mesh: MeshData): number[] {
  const endGrain = verticesInGroup(mesh, MATERIAL_GROUP.END_GRAIN);
  return uniqueRing(
    mesh,
    endGrain.filter(
      (index) =>
        Math.abs(positionOf(mesh, index).y - STUMP.height) <= 1e-9 && radiusOf(mesh, index) > 1e-6,
    ),
  );
}

/* -------------------------------------------------------------------------- */
/* 1. 顶面与侧壁必须水密闭合                                                   */
/* -------------------------------------------------------------------------- */

test('createStumpMeshData：顶面最外圈与侧壁最顶环顶点逐位重合（木桩顶无缝）', () => {
  const mesh = createStumpMeshData();
  const wallRing = topWallRing(mesh);
  const capRim = topCapRim(mesh);

  assert.ok(wallRing.length > 0, '侧壁应存在最顶环');
  assert.ok(capRim.length > 0, '顶面应存在最外圈');
  assert.equal(
    capRim.length,
    wallRing.length,
    '顶面最外圈与侧壁最顶环的顶点数必须一致（否则中间漏出环形缝）',
  );

  const wallKeys = new Set(wallRing.map((index) => keyOf(mesh, index)));
  for (const index of capRim) {
    const key = keyOf(mesh, index);
    assert.ok(wallKeys.has(key), `顶面最外圈顶点必须与侧壁最顶环顶点重合（缺失 ${key}）`);
  }
});

test('createStumpMeshData：顶环与顶面外环逐角度半径误差 < 1e-4', () => {
  const mesh = createStumpMeshData();
  const wallRing = topWallRing(mesh);
  const capRim = topCapRim(mesh);

  assert.equal(wallRing.length, capRim.length);
  for (let i = 0; i < wallRing.length; i += 1) {
    const wall = wallRing[i]!;
    const cap = capRim[i]!;
    const error = Math.abs(radiusOf(mesh, wall) - radiusOf(mesh, cap));
    assert.ok(
      error < 1e-4,
      `方位角 ${angleOf(mesh, wall).toFixed(4)} 处顶环与顶面外环半径误差 ${error} 必须 < 1e-4（侧壁 ${radiusOf(
        mesh,
        wall,
      )} / 顶面 ${radiusOf(mesh, cap)}）`,
    );
  }
});

/* -------------------------------------------------------------------------- */
/* 2. 树皮瘤不得越过桩顶、不得撑大顶环                                          */
/* -------------------------------------------------------------------------- */

test('createStumpMeshData：树皮瘤全部收在桩身内，顶环轮廓只由桩身剖面决定', () => {
  const mesh = createStumpMeshData();
  const wallRing = topWallRing(mesh);

  // 桩顶轮廓的允许范围 = 桩顶基准半径 × (1 ± 树皮起伏)。
  // 树皮瘤一旦在桩顶附近还有贡献，顶环半径就会超出这个范围，
  // 与写死半径的顶面年轮圆盘裂开环形大缝。
  const maxAllowed = STUMP.topRadius * (1 + STUMP.barkRelief) + 1e-9;
  const minAllowed = STUMP.topRadius * (1 - STUMP.barkRelief) - 1e-9;
  for (const index of wallRing) {
    const radius = radiusOf(mesh, index);
    assert.ok(
      radius <= maxAllowed,
      `顶环半径 ${radius} 超出上限 ${maxAllowed}：树皮瘤仍撑大了桩顶轮廓`,
    );
    assert.ok(
      radius >= minAllowed,
      `顶环半径 ${radius} 低于下限 ${minAllowed}：桩顶轮廓异常`,
    );
  }

  // 顶面最外圈必须严格落在桩顶高度上（与侧壁最顶环共面才能闭合）。
  for (const index of topCapRim(mesh)) {
    const y = positionOf(mesh, index).y;
    assert.ok(
      Math.abs(y - STUMP.height) <= 1e-9,
      `顶面最外圈顶点高度 ${y} 必须等于桩顶高度 ${STUMP.height}`,
    );
  }
});

test('createStumpMeshData：木桩几何闭合（外法线一致，有向体积为正）', () => {
  const mesh = createStumpMeshData();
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
  assert.ok(volume > 0, `有向体积必须为正（闭合且外法线一致），实际 ${volume}`);

  // 参考体积：桩身（顶半径 0.62，高 0.56 含埋入段）≈ π·r²·h。
  const reference = Math.PI * STUMP.topRadius * STUMP.topRadius * (STUMP.height + STUMP.sinkDepth);
  const ratio = volume / reference;
  assert.ok(
    ratio > 0.85 && ratio < 1.35,
    `有向体积应与桩身圆柱体接近（比例 ${ratio.toFixed(3)}），偏离说明桩体不完整`,
  );
});

/* -------------------------------------------------------------------------- */
/* 3. 高俯角相机射线不得穿透木桩                                                */
/* -------------------------------------------------------------------------- */

test('createStumpMeshData：高俯角相机向木桩正面打射线 100% 命中且无穿透', () => {
  const mesh = createStumpMeshData();
  const geometry = buildGeometry(mesh);
  const wood = new Mesh(geometry, new MeshStandardMaterial());
  wood.updateMatrixWorld(true);

  // 高俯角相机（俯角约 55°），正对木桩正面 —— 就是能看穿桩顶缝隙的那个角度。
  const camera = new PerspectiveCamera(50, 1, 0.05, 50);
  camera.position.set(0.62, 2.05, 0.98);
  camera.lookAt(0, 0.44, 0);
  camera.updateMatrixWorld(true);
  camera.updateProjectionMatrix();

  const wallRing = topWallRing(mesh);
  assert.ok(wallRing.length > 0, '侧壁应存在最顶环');

  // 逐个方位瞄准桩顶轮廓线上的点。
  // 木桩是凸体，射线第一次接触几何的位置必然就在轮廓附近，
  // 所以「命中点半径 ≈ 目标半径」就等价于「射线被桩体正面挡住」。
  // 若顶面年轮圆盘与侧壁之间裂开环形缝，这束射线会直接穿过去（未命中），
  // 或者打在更靠内的顶面边缘上（命中点半径明显小于目标半径）。
  const raycaster = new Raycaster();
  const cameraPosition = new Vector3().copy(camera.position);
  let total = 0;
  let hits = 0;
  let frontHits = 0;
  let radiusMatched = 0;

  for (const index of wallRing) {
    const rim = positionOf(mesh, index);
    const target = new Vector3(rim.x * 0.995, STUMP.height, rim.z * 0.995);
    const targetRadius = Math.hypot(target.x, target.z);
    const direction = target.clone().sub(cameraPosition).normalize();

    total += 1;
    raycaster.set(cameraPosition, direction);
    const intersections = raycaster.intersectObject(wood, false);
    if (intersections.length === 0) continue;
    hits += 1;

    const hit = intersections[0]!;
    const hitRadius = Math.hypot(hit.point.x, hit.point.z);
    if (Math.abs(hitRadius - targetRadius) < 0.03) radiusMatched += 1;

    const normal = hit.face?.normal;
    if (normal && normal.dot(direction) < 0) frontHits += 1;
  }

  assert.equal(
    hits,
    total,
    `高俯角射线必须 100% 命中木桩（${hits}/${total}），有射线穿透了桩顶缝隙`,
  );
  assert.equal(
    frontHits,
    total,
    `高俯角射线必须全部正面命中木桩（${frontHits}/${total}），有射线从背面穿出`,
  );
  assert.equal(
    radiusMatched,
    total,
    `高俯角射线命中点必须落在桩顶轮廓上（${radiusMatched}/${total}），说明射线擦过了顶面与侧壁之间的缝隙`,
  );
});
