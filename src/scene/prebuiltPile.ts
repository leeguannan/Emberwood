/**
 * Emberwood（燃薪）· 预置交错金字塔柴垛
 *
 * 画面右侧「整齐交错金字塔柴垛」的静态底座：5 → 4 → 3 → 2 → 1 共 15 根，
 * 槽位数学直接复用 `src/game/meshSlicer.ts` 的 `computeStackPyramidSlot`，
 * 与玩家新劈出来的根共用同一套坐标系，玩家码垛时从垛 1 继续往后排。
 *
 * 每根木柴都**卧平**（纤维长轴指向世界 -Z），端面年轮朝向观众，
 * 与动态码垛的 `FLAT_QUATERNION` 完全一致。
 */

import * as THREE from 'three';

import { computeStackPyramidSlot } from '../game/meshSlicer.ts';

import { PILE } from './config.ts';
import { createLocalGeometry } from './meshDataAdapter.ts';
import { createRootMeshData } from './rootGeometry.ts';
import type { MaterialLibrary } from './types.ts';

export interface PrebuiltPileOptions {
  /** 材质库（提供三套木材质）。 */
  materials: MaterialLibrary;
  /** 垛锚点（世界坐标）。 */
  anchor?: { readonly x: number; readonly y: number; readonly z: number };
  /** 金字塔底层根数。 */
  baseWidth?: number;
  /** 柴径（m）。 */
  logDiameter?: number;
  /** 木柴纤维长度（m）。 */
  length?: number;
  /** 垛序号（沿 +X 排列，0 = 第一垛）。 */
  pileIndex?: number;
}

export interface PrebuiltPileResult {
  /** 挂到场景里的节点。 */
  readonly group: THREE.Group;
  /** 实际生成的木柴根数。 */
  readonly logCount: number;
  /** 释放几何体（材质由材质库统一管理）。 */
  dispose(): void;
}

/**
 * 生成一垛预置金字塔。
 *
 * 每根木柴带一点长度与转角抖动，避免完全机械的重复感；但槽位严格按
 * `computeStackPyramidSlot` 排列，保证 5→4→3→2→1 的交错轮廓干净利落。
 */
export function createPrebuiltPile(options: PrebuiltPileOptions): PrebuiltPileResult {
  const materials = options.materials;
  const anchor = options.anchor ?? PILE.anchor;
  const baseWidth = options.baseWidth ?? PILE.baseWidth;
  const logDiameter = options.logDiameter ?? PILE.logDiameter;
  const length = options.length ?? 0.46;
  const pileIndex = options.pileIndex ?? 0;

  const group = new THREE.Group();
  group.name = 'prebuilt-log-pile';

  const geometries: THREE.BufferGeometry[] = [];
  let logCount = 0;

  for (let index = 0; index < PILE.slotsPerPile; index += 1) {
    const slot = computeStackPyramidSlot(index, baseWidth);
    if (!slot) continue;

    const jitter = pseudoRandom(index * 7 + pileIndex * 131);
    const height = length * (0.94 + jitter * 0.12);
    const data = createRootMeshData(logDiameter, logDiameter, height, 0.1 + jitter * 0.08);
    const geometry = createLocalGeometry(data, (jitter - 0.5) * 0.06, { x: 0, y: 0, z: 0 });
    geometries.push(geometry);

    const mesh = new THREE.Mesh(geometry, [...materials.wood]);
    mesh.name = `prebuilt-log-${index}`;
    mesh.castShadow = true;
    mesh.receiveShadow = true;

    // 与 `pile.ts` 的目标位公式保持一致：本地 +Z（宽轴）朝上卧平。
    mesh.quaternion.setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
    mesh.position.set(
      anchor.x + slot.xLocal * logDiameter + pileIndex * PILE.pileSpacing,
      anchor.y + slot.yLocal * logDiameter + logDiameter / 2,
      anchor.z,
    );

    group.add(mesh);
    logCount += 1;
  }

  return {
    group,
    logCount,
    dispose(): void {
      for (const geometry of geometries) geometry.dispose();
      group.clear();
    },
  };
}

/** 稳定伪随机（0..1），保证每次加载柴垛外观一致。 */
function pseudoRandom(seed: number): number {
  const s = Math.sin(seed * 12.9898) * 43758.5453123;
  return s - Math.floor(s);
}
