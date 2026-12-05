/**
 * Emberwood（燃薪）· MeshData ↔ THREE.BufferGeometry 适配层
 *
 * 局部坐标约定（全局统一，柴垛卧平与 XZ 排斥都依赖它）：
 *   · 几何体质心平移到原点
 *   · 本地 +Y = 木纤维长轴（世界竖直方向）
 *   · 本地 -X = 木片薄轴（= 最近一次刀面法线的水平投影）
 *   · 本地 +Z = 木片宽轴（水平，与薄轴正交）
 *   因此「沿长轴卧平」的旋转是常量四元数 setFromAxisAngle(X轴, -PI/2)。
 */

import * as THREE from 'three';

import type { MeshData } from '../game/meshSlicer.ts';

export interface Centroid {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * 把世界坐标的 MeshData 转成以质心为原点、按 yaw 旋转的 BufferGeometry。
 * 材质分组沿用 MeshData.groups（顶点索引口径，与非索引化几何体一致）。
 */
export function createLocalGeometry(
  data: MeshData,
  yaw: number,
  centroid: Centroid,
): THREE.BufferGeometry {
  const geometry = new THREE.BufferGeometry();
  const source = data.positions;
  const positions = new Float32Array(source.length);
  const normals = new Float32Array(data.normals.length);

  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);

  for (let i = 0; i < source.length; i += 3) {
    const dx = (source[i] ?? 0) - centroid.x;
    const dy = (source[i + 1] ?? 0) - centroid.y;
    const dz = (source[i + 2] ?? 0) - centroid.z;

    positions[i] = dx * cos + dz * sin;
    positions[i + 1] = dy;
    positions[i + 2] = -dx * sin + dz * cos;

    const nx = data.normals[i] ?? 0;
    const ny = data.normals[i + 1] ?? 0;
    const nz = data.normals[i + 2] ?? 0;
    normals[i] = nx * cos + nz * sin;
    normals[i + 1] = ny;
    normals[i + 2] = -nx * sin + nz * cos;
  }

  geometry.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geometry.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
  geometry.setAttribute('uv', new THREE.BufferAttribute(new Float32Array(data.uvs), 2));

  for (const group of data.groups) {
    geometry.addGroup(group.start, group.count, group.materialIndex);
  }

  geometry.computeBoundingBox();
  geometry.computeBoundingSphere();
  return geometry;
}

/** 释放几何体（幂等）。 */
export function disposeGeometry(geometry: THREE.BufferGeometry | undefined): void {
  if (!geometry) return;
  geometry.dispose();
}

/** 平移 MeshData（法线与 UV 不变，group 偏移不变）。 */
export function translateMeshData(
  data: MeshData,
  dx: number,
  dy: number,
  dz: number,
): MeshData {
  if (dx === 0 && dy === 0 && dz === 0) return data;
  const positions = new Float32Array(data.positions.length);
  for (let i = 0; i < data.positions.length; i += 3) {
    positions[i] = (data.positions[i] ?? 0) + dx;
    positions[i + 1] = (data.positions[i + 1] ?? 0) + dy;
    positions[i + 2] = (data.positions[i + 2] ?? 0) + dz;
  }
  return {
    positions,
    normals: new Float32Array(data.normals),
    uvs: new Float32Array(data.uvs),
    groups: data.groups.map((group) => ({ ...group })),
  };
}

/**
 * 绕竖直轴旋转 MeshData（绕质心旋转，法线同步旋转）。
 *
 * 与 createLocalGeometry 使用同一套旋转约定：
 *   x' = dx·cos + dz·sin
 *   z' = -dx·sin + dz·cos
 * 旋转后质心位置不变（旋转轴过质心）。
 */
export function rotateMeshDataAboutY(
  data: MeshData,
  yaw: number,
  centroid: Centroid,
): MeshData {
  if (yaw === 0) return data;
  const cos = Math.cos(yaw);
  const sin = Math.sin(yaw);
  const positions = new Float32Array(data.positions.length);
  const normals = new Float32Array(data.normals.length);

  for (let i = 0; i < data.positions.length; i += 3) {
    const dx = (data.positions[i] ?? 0) - centroid.x;
    const dy = (data.positions[i + 1] ?? 0) - centroid.y;
    const dz = (data.positions[i + 2] ?? 0) - centroid.z;

    positions[i] = dx * cos + dz * sin + centroid.x;
    positions[i + 1] = dy + centroid.y;
    positions[i + 2] = -dx * sin + dz * cos + centroid.z;

    const nx = data.normals[i] ?? 0;
    const ny = data.normals[i + 1] ?? 0;
    const nz = data.normals[i + 2] ?? 0;
    normals[i] = nx * cos + nz * sin;
    normals[i + 1] = ny;
    normals[i + 2] = -nx * sin + nz * cos;
  }

  return {
    positions,
    normals,
    uvs: new Float32Array(data.uvs),
    groups: data.groups.map((group) => ({ ...group })),
  };
}
