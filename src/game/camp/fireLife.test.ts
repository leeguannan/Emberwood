import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CAMP_LIFE } from './config.ts';
import {
  computeBlizzardIntensity,
  computeBurnRatePerSec,
  computeWetSnowIntensity,
  estimateFireRemainingSec,
  estimateFuelExtensionSec,
  formatRemainingClock,
  isEmberSlowBurn,
} from './fireLife.ts';
import { createCampState } from './campState.ts';
import type { CampState } from './types.ts';

/** 造一份可控的营地状态（默认停在平静天气、无 Buff 的起点）。 */
function makeState(overrides: Partial<CampState> = {}): CampState {
  return createCampState({ elapsedSec: 0, ...overrides });
}

describe('CAMP_LIFE 数值契约：文案与算式必须是同一件事', () => {
  it('「添柴 +32s」是算出来的：fuelRatioPerLog / burnRatePerSec === 32', () => {
    const derived = CAMP_LIFE.fuelRatioPerLog / CAMP_LIFE.burnRatePerSec;
    assert.ok(
      Math.abs(derived - CAMP_LIFE.fuelExtensionSec) < 1e-9,
      `推导值 ${derived} 与文案值 ${CAMP_LIFE.fuelExtensionSec} 不一致`,
    );
  });

  it('基础燃烧 0.55%/s，满火约 3 分钟', () => {
    assert.equal(CAMP_LIFE.burnRatePerSec, 0.0055);
    const fullBurnSec = 1 / CAMP_LIFE.burnRatePerSec;
    assert.ok(fullBurnSec > 175 && fullBurnSec < 190, `满火燃烧 ${fullBurnSec}s 不在 3 分钟附近`);
  });

  it('余烬阈值 25%，衰减倍率 0.65', () => {
    assert.equal(CAMP_LIFE.emberThreshold, 0.25);
    assert.equal(CAMP_LIFE.emberDecayMultiplier, 0.65);
  });
});

describe('天气强度：240s 周期内的确定性窗口', () => {
  it('暴风雪在周期 30%~62% 之间，其余时段平静', () => {
    const cycle = CAMP_LIFE.stormCycleSec;
    assert.equal(computeBlizzardIntensity(cycle * 0.1), 0);
    assert.equal(computeBlizzardIntensity(cycle * 0.9), 0);
    assert.ok(computeBlizzardIntensity(cycle * 0.48) > 0.99);
    assert.ok(computeBlizzardIntensity(cycle * 0.36) > 0.3);
    assert.ok(computeBlizzardIntensity(cycle * 0.36) < 0.7);
  });

  it('潮雪紧跟暴风雪之后（62%~82%），且不与暴风雪重叠', () => {
    const cycle = CAMP_LIFE.stormCycleSec;
    assert.equal(computeWetSnowIntensity(cycle * 0.3), 0);
    assert.ok(computeWetSnowIntensity(cycle * 0.73) > 0.99);
    assert.equal(computeWetSnowIntensity(cycle * 0.48), 0);
  });

  it('同一时刻永远得到同一个强度（确定性）', () => {
    const cycle = CAMP_LIFE.stormCycleSec;
    assert.equal(computeBlizzardIntensity(cycle * 0.41), computeBlizzardIntensity(cycle * 0.41));
  });
});

describe('computeBurnRatePerSec：分段与阶段效果', () => {
  it('余烬态的衰减是普通态的 0.65 倍', () => {
    const state = makeState();
    const normal = computeBurnRatePerSec(state, 0.8, 0);
    const ember = computeBurnRatePerSec(state, 0.1, 0);
    assert.ok(Math.abs(ember / normal - CAMP_LIFE.emberDecayMultiplier) < 1e-12);
  });

  it('暖身慢燃 Buff 让火慢 40%', () => {
    const state = makeState({ warmBuffRemainingSec: 60 });
    const plain = computeBurnRatePerSec(state, 0.8, 0, 0);
    const buffed = computeBurnRatePerSec(state, 0.8, 0, 60);
    assert.ok(Math.abs(buffed / plain - CAMP_LIFE.warmBuffBurnMultiplier) < 1e-12);
  });

  it('木屋阶段 1 把暴风雪风蚀砍掉 30%', () => {
    const cycle = CAMP_LIFE.stormCycleSec;
    const stormTime = cycle * 0.48;
    const bare = makeState({ cabinStage: 0 });
    const walled = makeState({ cabinStage: 1 });
    const bareRate = computeBurnRatePerSec(bare, 0.8, stormTime) - CAMP_LIFE.burnRatePerSec;
    const walledRate = computeBurnRatePerSec(walled, 0.8, stormTime) - CAMP_LIFE.burnRatePerSec;
    assert.ok(Math.abs(walledRate / bareRate - (1 - CAMP_LIFE.stage1WindReduction)) < 1e-12);
  });

  it('木屋阶段 2 免疫潮雪衰减', () => {
    const cycle = CAMP_LIFE.stormCycleSec;
    const wetTime = cycle * 0.73;
    const before = makeState({ cabinStage: 1, elapsedSec: wetTime });
    const after = makeState({ cabinStage: 2, elapsedSec: wetTime });
    const beforeExtra = computeBurnRatePerSec(before, 0.8, wetTime) - CAMP_LIFE.burnRatePerSec;
    const afterExtra = computeBurnRatePerSec(after, 0.8, wetTime) - CAMP_LIFE.burnRatePerSec;
    assert.ok(beforeExtra > 0);
    assert.equal(afterExtra, 0);
  });
});

describe('estimateFireRemainingSec：熄灭倒计时', () => {
  it('满火在平静天气下还能烧约 3 分钟', () => {
    const state = makeState({ fireRatio: 1 });
    const remaining = estimateFireRemainingSec(state);
    assert.ok(remaining > 170 && remaining < 195, `剩余 ${remaining}s 不在 3 分钟附近`);
  });

  it('火势越低剩余越短', () => {
    const high = estimateFireRemainingSec(makeState({ fireRatio: 1 }));
    const low = estimateFireRemainingSec(makeState({ fireRatio: 0.4 }));
    assert.ok(low < high);
  });

  it('余烬态给出 40 秒以上的从容补救窗', () => {
    const state = makeState({ fireRatio: CAMP_LIFE.emberThreshold });
    const remaining = estimateFireRemainingSec(state);
    assert.ok(remaining >= 40, `余烬补救窗只有 ${remaining}s，不足 40s`);
  });

  it('暴风雪期间的瞬时消耗速率高于平静期', () => {
    const cycle = CAMP_LIFE.stormCycleSec;
    const state = makeState();
    const calmRate = computeBurnRatePerSec(state, 0.8, 0);
    const stormRate = computeBurnRatePerSec(state, 0.8, cycle * 0.48);
    assert.ok(stormRate > calmRate);
  });

  it('同样的余烬火势下，暴风雪里的倒计时更短', () => {
    const cycle = CAMP_LIFE.stormCycleSec;
    // 两边都取 0.2（已在余烬态），排除「余烬阈值落在哪个天气窗口」的干扰。
    const calm = estimateFireRemainingSec(makeState({ fireRatio: 0.2, elapsedSec: 0 }));
    const storm = estimateFireRemainingSec(
      makeState({ fireRatio: 0.2, elapsedSec: cycle * 0.48 }),
    );
    assert.ok(storm < calm, `暴风雪 ${storm}s 未能短于平静期 ${calm}s`);
  });

  it('木屋阶段 1 让倒计时更长（风被挡住）', () => {
    const cycle = CAMP_LIFE.stormCycleSec;
    const bare = estimateFireRemainingSec(
      makeState({ fireRatio: 0.8, elapsedSec: cycle * 0.48, cabinStage: 0 }),
    );
    const walled = estimateFireRemainingSec(
      makeState({ fireRatio: 0.8, elapsedSec: cycle * 0.48, cabinStage: 1 }),
    );
    assert.ok(walled > bare);
  });

  it('禅意无压模式下火永不熄灭：剩余时间为无穷', () => {
    const state = makeState({ fireRatio: 0.05, zenMode: true });
    assert.equal(estimateFireRemainingSec(state), Number.POSITIVE_INFINITY);
  });
});

describe('estimateFuelExtensionSec：添柴到底值多少时间', () => {
  it('火没满时，一根柴约值 32 秒', () => {
    const state = makeState({ fireRatio: 0.5 });
    const extension = estimateFuelExtensionSec(state);
    assert.ok(Math.abs(extension - 32) < 0.5, `实际延寿 ${extension}s 与 32s 偏差过大`);
  });

  it('火已满时延寿为 0', () => {
    assert.equal(estimateFuelExtensionSec(makeState({ fireRatio: 1 })), 0);
  });

  it('余烬态里一根柴更值钱（烧得慢）', () => {
    const normal = estimateFuelExtensionSec(makeState({ fireRatio: 0.9 }));
    const ember = estimateFuelExtensionSec(makeState({ fireRatio: 0.2 }));
    assert.ok(ember > normal);
  });
});

describe('formatRemainingClock：MM:SS 与常燃', () => {
  it('秒数进位成 MM:SS', () => {
    assert.equal(formatRemainingClock(181.8), '03:02');
    assert.equal(formatRemainingClock(59.2), '01:00');
    assert.equal(formatRemainingClock(0), '00:00');
  });

  it('无限表示常燃', () => {
    assert.equal(formatRemainingClock(Number.POSITIVE_INFINITY), '常燃');
  });

  it('负数归零', () => {
    assert.equal(formatRemainingClock(-12), '00:00');
  });
});

describe('isEmberSlowBurn：余烬态判定', () => {
  it('低于 25% 进入余烬态，25% 本身不算', () => {
    assert.equal(isEmberSlowBurn(0.25), false);
    assert.equal(isEmberSlowBurn(0.2499), true);
    assert.equal(isEmberSlowBurn(1), false);
  });
});
