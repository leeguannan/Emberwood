import {
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  Quaternion,
  Vector3,
} from 'three';

import { computeStackPyramidSlot } from '../../game/meshSlicer.ts';
import { CAMPFIRE } from '../config.ts';
import type { PbrTextureSet } from '../types.ts';
import { randomUnit } from './random.ts';

/** 木柴卧放四元数：圆柱长轴（+Y）转到 +Z。 */
const FLAT_QUATERNION = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);

/**
 * 营地备柴垛：5→4→3→2→1 交错金字塔。
 *
 * 槽位计算复用核心层 `computeStackPyramidSlot`（与劈柴场景的码垛同一套规则）：
 * 每垛 15 个槽位，按「层优先」顺序填满 5 根 → 4 根 → 3 根 → 2 根 → 1 根，
 * 每层相对下层居中错开半根，因此天然形成交错金字塔。
 *
 * 存柴数量变化时：
 * - 增加：新木柴从上方落入（缩放 + 位移动画）；
 * - 减少：多余木柴缩小消失。
 * 柴垛始终是「完整或接近完整」的金字塔，不会出现半层悬空的杂乱堆。
 */

/** 备柴垛实例。 */
export interface CampPile {
  /** 柴垛根节点。 */
  readonly group: Group;
  /** 当前存柴数量。 */
  readonly storedCount: number;
  /** 当前柴垛数量。 */
  readonly pileCount: number;
  /**
   * 设置存柴数量（自动增减柴垛）。
   *
   * `options.immediate` 为 true 时跳过落入动画：木柴直接以最终姿态落地。
   * 场景初始化载入已有存柴必须走这条路径，否则整垛木柴会从上方掉下来、
   * 在落地前悬空成一排。
   */
  setStoredCount(count: number, options?: { readonly immediate?: boolean }): void;
  /** 更新动画（传入累计秒数）。 */
  update(elapsedSeconds: number): void;
  /** 释放几何体与材质。 */
  dispose(): void;
}

/** 单根木柴的状态。 */
interface PileLogState {
  /** 对应的全局槽位序号。 */
  readonly slotIndex: number;
  /** 木柴网格。 */
  readonly mesh: Mesh;
  /** 入场动画进度（0~1）。 */
  enterProgress: number;
  /** 是否正在退场。 */
  leaving: boolean;
  /** 退场动画进度（0~1）。 */
  leaveProgress: number;
}

/** 柴垛落位信息。 */
interface PileSlotPlacement {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly yaw: number;
}

/** 创建备柴垛。 */
export function createCampPile(options: {
  /** 树皮 PBR 贴图（可选）。 */
  readonly barkMaps?: PbrTextureSet;
}): CampPile {
  const group = new Group();
  group.name = 'campfire-pile';

  const material = new MeshStandardMaterial({
    color: 0xb08a63,
    roughness: 0.92,
    metalness: 0,
  });
  if (options.barkMaps) {
    material.map = options.barkMaps.albedo;
    material.normalMap = options.barkMaps.normalMap;
    material.roughnessMap = options.barkMaps.roughnessMap;
    material.normalScale.set(1.1, 1.1);
  }

  const geometry = new CylinderGeometry(
    CAMPFIRE.pileLogDiameter * 0.5,
    CAMPFIRE.pileLogDiameter * 0.44,
    CAMPFIRE.pileLogLength,
    12,
    1,
  );

  const logs: PileLogState[] = [];
  const slotsPerPile = Math.floor(
    (CAMPFIRE.pileBaseWidth * (CAMPFIRE.pileBaseWidth + 1)) / 2,
  );
  const maxCount = CAMPFIRE.maxPiles * slotsPerPile;
  let storedCount = 0;
  let lastElapsed = -1;

  /** 计算槽位在世界空间中的落位。 */
  function resolvePlacement(slotIndex: number): PileSlotPlacement | null {
    const slot = computeStackPyramidSlot(slotIndex, CAMPFIRE.pileBaseWidth);
    if (!slot) return null;
    const anchor = CAMPFIRE.pileAnchor;
    return {
      x: anchor.x + slot.pileIndex * CAMPFIRE.pileSpacing + slot.xLocal * CAMPFIRE.pileLogDiameter,
      // 层高必须用 slot.yLocal（= layer * √3/2），也就是交错贴合间距：
      // 上下层的圆木是嵌在彼此的凹槽里，不是「一根直径」地摞上去。
      // 用整数 layer * 直径会在每层之间留出 (1 - √3/2) ≈ 0.134 倍直径的悬空缝隙。
      y: CAMPFIRE.pileLogDiameter * 0.5 + slot.yLocal * CAMPFIRE.pileLogDiameter,
      z: anchor.z + (randomUnit(slotIndex * 7.7 + 1.3) - 0.5) * CAMPFIRE.pileLogDiameter * 0.18,
      yaw: (randomUnit(slotIndex * 13.1 + 2.7) - 0.5) * 0.05,
    };
  }

  /** 创建一个木柴网格。 */
  function createLogMesh(slotIndex: number): Mesh | null {
    const placement = resolvePlacement(slotIndex);
    if (!placement) return null;
    const mesh = new Mesh(geometry, material);
    mesh.name = `campfire-pile-log-${slotIndex}`;
    mesh.position.set(placement.x, placement.y, placement.z);
    // 木柴卧放（圆柱长轴沿 Z），与劈柴场景的码垛朝向一致。
    mesh.quaternion.copy(FLAT_QUATERNION);
    mesh.rotateY(placement.yaw);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    return mesh;
  }

  function setStoredCount(count: number, options?: { readonly immediate?: boolean }): void {
    const target = Math.min(Math.max(Math.floor(count), 0), maxCount);
    const immediate = options?.immediate === true;
    if (target === storedCount) return;

    // 减少：超出目标的木柴进入退场流程。
    if (target < storedCount) {
      for (const log of logs) {
        if (log.slotIndex >= target && !log.leaving) {
          log.leaving = true;
          log.leaveProgress = 0;
        }
      }
    }

    // 增加：补齐缺失的槽位（按序号升序，视觉上从最下一层往上长）。
    if (target > storedCount) {
      const existing = new Set(logs.map((log) => log.slotIndex));
      for (let slotIndex = 0; slotIndex < target; slotIndex += 1) {
        if (existing.has(slotIndex)) continue;
        const mesh = createLogMesh(slotIndex);
        if (!mesh) continue;
        if (immediate) {
          // 初始化载入已有存柴：直接以最终姿态落地，不播落入动画。
          // 否则整垛木柴会先悬在半空再逐根落下。
          mesh.scale.setScalar(1);
          mesh.position.y = resolvePlacement(slotIndex)?.y ?? mesh.position.y;
        } else {
          mesh.scale.setScalar(0.001);
          mesh.position.y += CAMPFIRE.pileLogDiameter * 2.4;
        }
        group.add(mesh);
        logs.push({
          slotIndex,
          mesh,
          enterProgress: immediate ? 1 : 0,
          leaving: false,
          leaveProgress: 0,
        });
      }
    }

    storedCount = target;
  }

  return {
    group,
    get storedCount(): number {
      return storedCount;
    },
    get pileCount(): number {
      return slotsPerPile > 0 ? Math.ceil(storedCount / slotsPerPile) : 0;
    },
    setStoredCount,
    update(elapsedSeconds: number): void {
      const delta = lastElapsed < 0 ? 1 / 60 : Math.min(0.1, Math.max(0, elapsedSeconds - lastElapsed));
      lastElapsed = elapsedSeconds;
      const enterStep = delta / CAMPFIRE.pileDropDuration;
      const leaveStep = delta / 0.3;
      for (let index = logs.length - 1; index >= 0; index -= 1) {
        const log = logs[index];
        if (!log) continue;
        if (log.leaving) {
          log.leaveProgress = Math.min(1, log.leaveProgress + leaveStep);
          const scale = Math.max(0.001, 1 - log.leaveProgress);
          log.mesh.scale.setScalar(scale);
          log.mesh.position.y += log.leaveProgress * 0.006;
          if (log.leaveProgress >= 1) {
            group.remove(log.mesh);
            logs.splice(index, 1);
          }
          continue;
        }
        if (log.enterProgress < 1) {
          log.enterProgress = Math.min(1, log.enterProgress + enterStep);
          const t = log.enterProgress;
          // 落入：先快后慢，末端轻微回弹。
          const eased = 1 - (1 - t) * (1 - t);
          const bounce = t > 0.82 ? Math.sin(((t - 0.82) / 0.18) * Math.PI) * 0.06 : 0;
          log.mesh.scale.setScalar(Math.max(0.001, eased + bounce));
          const placement = resolvePlacement(log.slotIndex);
          if (placement) {
            log.mesh.position.y = placement.y + (1 - eased) * CAMPFIRE.pileLogDiameter * 2.4;
          }
        }
      }
    },
    dispose(): void {
      for (const log of logs) {
        group.remove(log.mesh);
      }
      logs.length = 0;
      geometry.dispose();
      material.dispose();
      group.clear();
    },
  };
}
