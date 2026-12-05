/**
 * 篝火营地完整性自检（纯函数）。
 *
 * 这里的逻辑刻意不 import three：数值契约可以在 Node 里直接单测，
 * 而场景门面只负责把实测值喂进来。
 */

import { CAMPFIRE } from '../config.ts';

/** 场景实测值。 */
export interface CampfireObservations {
  readonly flameLayers: number;
  readonly stoneCount: number;
  readonly logCount: number;
  readonly coalChunkCount: number;
  readonly emberCount: number;
  readonly snowfallCount: number;
  readonly driftCount: number;
  readonly storedWood: number;
  readonly pileCount: number;
}

/** 配置期望值。 */
export interface CampfireExpectations {
  readonly flameLayers: number;
  readonly stoneCount: number;
  readonly logCount: number;
  readonly coalChunkCount: number;
  readonly emberCount: number;
  readonly snowfallCount: number;
  readonly driftCount: number;
  readonly pileCount: number;
}

/**
 * 按当前存柴数量推导期望值。
 *
 * 柴垛期望数 = ceil(存柴数 / 每垛槽位数)，每垛 15 槽（5→4→3→2→1）。
 */
export function computeCampfireExpectations(storedWood: number): CampfireExpectations {
  const wood = Math.max(0, Math.floor(storedWood));
  const pileCount =
    CAMPFIRE.pileSlotsPerPile > 0 ? Math.ceil(wood / CAMPFIRE.pileSlotsPerPile) : 0;
  return {
    flameLayers: CAMPFIRE.flameLayers,
    stoneCount: CAMPFIRE.stoneCount,
    logCount: CAMPFIRE.logCount,
    coalChunkCount: CAMPFIRE.coalChunkCount,
    emberCount: CAMPFIRE.emberCount,
    snowfallCount: CAMPFIRE.snowfallCount,
    driftCount: CAMPFIRE.snowDriftCount,
    pileCount,
  };
}

/** 逐项比对，返回未达标说明（空数组 = 全部达标）。 */
export function auditCampfire(
  observed: CampfireObservations,
  expected: CampfireExpectations,
): readonly string[] {
  const issues: string[] = [];

  const compare = (label: string, actual: number, want: number): void => {
    if (actual !== want) {
      issues.push(`${label} ${actual} ≠ 期望 ${want}`);
    }
  };

  compare('火焰层数', observed.flameLayers, expected.flameLayers);
  compare('围石数', observed.stoneCount, expected.stoneCount);
  compare('交叉木柴数', observed.logCount, expected.logCount);
  compare('炭块数', observed.coalChunkCount, expected.coalChunkCount);
  compare('火星数', observed.emberCount, expected.emberCount);
  compare('飘雪数', observed.snowfallCount, expected.snowfallCount);
  compare('雪堆数', observed.driftCount, expected.driftCount);
  compare('柴垛数', observed.pileCount, expected.pileCount);

  return issues;
}
