/**
 * Emberwood（燃薪）· 火势生命曲线（纯函数，不 import three）
 *
 * 这一层回答一个问题：**这堆火还能烧多久？**
 *
 * 关键设计：
 * 1. 燃烧速率随火势分段：满火 0.55%/s（约 3 分钟），跌到 25% 以下自动切
 *    「余烬缓燃」（×0.65），把最焦虑的那段拉成 40s 以上的从容补救窗。
 * 2. 天气（暴风雪 / 潮雪）按 240s 周期确定性轮转，是**时间函数**而不是
 *    随机数——玩家能感到「风大的时候要多添柴」，但不会因为运气不好而猝死。
 * 3. `estimateFireRemainingSec` 用前向模拟而不是闭式解：闭式解在
 *    「阈值分段 + 天气随时间变化」下根本不存在。模拟步长 1s，
 *    满火约 180 步，每帧调用也只有几百次浮点运算。
 */

import { CAMP_LIFE } from './config.ts';
import type { CampState } from './types.ts';

/** 倒计时模拟的最大步数（1s 一步 → 2 小时上限）。 */
const MAX_SIM_STEPS = 7200;

/** 倒计时的模拟步长（s）。 */
const SIM_STEP_SEC = 1;

/**
 * 暴风雪强度（0..1）。
 *
 * 周期内的时间窗（t = elapsedSec / stormCycleSec）：
 * - `0.30 → 0.42` 爬升，`0.42 → 0.54` 满强度，`0.54 → 0.62` 回落；
 * - 其余时段平静。
 */
export function computeBlizzardIntensity(elapsedSec: number): number {
  const t = cyclePosition(elapsedSec, CAMP_LIFE.stormCycleSec);
  return windowRamp(t, 0.3, 0.42, 0.54, 0.62);
}

/**
 * 潮雪强度（0..1）。
 *
 * 紧跟在暴风雪之后的窗口：`0.62 → 0.70` 爬升，`0.70 → 0.76` 满强度，
 * `0.76 → 0.82` 回落。潮雪不是风，是化雪渗进柴堆里的湿气。
 */
export function computeWetSnowIntensity(elapsedSec: number): number {
  const t = cyclePosition(elapsedSec, CAMP_LIFE.stormCycleSec);
  return windowRamp(t, 0.62, 0.7, 0.76, 0.82);
}

/** 火势是否已进入余烬缓燃态。 */
export function isEmberSlowBurn(fireRatio: number): boolean {
  return fireRatio < CAMP_LIFE.emberThreshold;
}

/**
 * 当前时刻的火势消耗速率（比例/秒）。
 *
 * 组成：基础燃烧 ×（余烬倍率 × Buff 倍率）+ 暴风雪风蚀 + 潮雪衰减。
 * 木屋阶段 1 削掉 30% 风蚀，阶段 2 直接免疫潮雪。
 */
export function computeBurnRatePerSec(
  state: CampState,
  fireRatio: number,
  elapsedSec: number,
  warmBuffRemainingSec: number = state.warmBuffRemainingSec,
): number {
  let base = CAMP_LIFE.burnRatePerSec;
  if (isEmberSlowBurn(fireRatio)) {
    base *= CAMP_LIFE.emberDecayMultiplier;
  }
  if (warmBuffRemainingSec > 0) {
    base *= CAMP_LIFE.warmBuffBurnMultiplier;
  }

  let erosion = computeBlizzardIntensity(elapsedSec) * CAMP_LIFE.blizzardErosionPerSec;
  if (state.cabinStage >= 1) {
    erosion *= 1 - CAMP_LIFE.stage1WindReduction;
  }

  let wet = computeWetSnowIntensity(elapsedSec) * CAMP_LIFE.wetSnowDecayPerSec;
  if (state.cabinStage >= 2) {
    wet = 0;
  }

  return base + erosion + wet;
}

/**
 * 距离熄灭还有多少秒。
 *
 * 禅意无压模式下火永不熄灭，返回 `Infinity`。
 * 普通模式下用 1s 步长前向模拟，直到火势归零。
 */
export function estimateFireRemainingSec(state: CampState): number {
  if (state.zenMode) {
    return Number.POSITIVE_INFINITY;
  }

  let fire = state.fireRatio;
  let elapsed = state.elapsedSec;
  let buff = state.warmBuffRemainingSec;
  let remaining = 0;

  for (let step = 0; step < MAX_SIM_STEPS; step += 1) {
    const rate = computeBurnRatePerSec(state, fire, elapsed, buff);
    if (rate <= 0) {
      return Number.POSITIVE_INFINITY;
    }
    const drop = rate * SIM_STEP_SEC;
    if (drop >= fire) {
      remaining += fire / rate;
      return remaining;
    }
    fire -= drop;
    remaining += SIM_STEP_SEC;
    elapsed += SIM_STEP_SEC;
    buff = Math.max(0, buff - SIM_STEP_SEC);
  }

  return remaining;
}

/**
 * 现在添一根柴，实际能把火势再撑多久（秒）。
 *
 * 火已满时为 0。按钮上标的是**名义**延寿秒数（`CAMP_LIFE.fuelExtensionSec`，
 * 恒为 32s），这里算的是**实际**增量，两者都保留：名义值稳定地告诉玩家
 * 「一根柴值 32 秒」，实际值告诉玩家「现在这根只值 9 秒，因为火已经很旺」。
 */
export function estimateFuelExtensionSec(state: CampState): number {
  if (state.fireRatio >= CAMP_LIFE.fireRatioMax) {
    return 0;
  }
  const delta = Math.min(CAMP_LIFE.fuelRatioPerLog, CAMP_LIFE.fireRatioMax - state.fireRatio);
  const rate = computeBurnRatePerSec(state, state.fireRatio, state.elapsedSec);
  if (rate <= 0) {
    return Number.POSITIVE_INFINITY;
  }
  return delta / rate;
}

/** 把秒数格式化成 `MM:SS`；无限表示「常燃」。 */
export function formatRemainingClock(seconds: number): string {
  if (!Number.isFinite(seconds)) {
    return '常燃';
  }
  const total = Math.max(0, Math.ceil(seconds));
  const capped = Math.min(total, 99 * 60 + 59);
  const minutes = Math.floor(capped / 60);
  const rest = capped % 60;
  return `${minutes.toString().padStart(2, '0')}:${rest.toString().padStart(2, '0')}`;
}

/** 周期内的归一化位置（0..1）。 */
function cyclePosition(elapsedSec: number, cycleSec: number): number {
  if (cycleSec <= 0) {
    return 0;
  }
  const wrapped = ((elapsedSec % cycleSec) + cycleSec) % cycleSec;
  return wrapped / cycleSec;
}

/**
 * 梯形窗口：爬升 → 平台 → 回落，窗口外一律 0。
 */
function windowRamp(
  t: number,
  start: number,
  rampEnd: number,
  holdEnd: number,
  end: number,
): number {
  if (t < start || t >= end) {
    return 0;
  }
  if (t < rampEnd) {
    return rampEnd === start ? 1 : (t - start) / (rampEnd - start);
  }
  if (t < holdEnd) {
    return 1;
  }
  return end === holdEnd ? 0 : (end - t) / (end - holdEnd);
}
