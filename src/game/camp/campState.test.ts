import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CABIN_STAGES, CAMP_LIFE } from './config.ts';
import {
  addFuel,
  advanceCampState,
  buildNextCabinStage,
  canBuildNextStage,
  createCampState,
  drinkBrew,
  nextCabinStage,
  petFox,
  reportSplit,
  setZenMode,
  startBrew,
  storeTimber,
  toCampStateBridge,
  useRosin,
} from './campState.ts';

describe('createCampState：初始状态', () => {
  it('开局满火、满体力、零建材、零木屋', () => {
    const state = createCampState();
    assert.equal(state.fireRatio, 1);
    assert.equal(state.stamina, CAMP_LIFE.staminaMax);
    assert.equal(state.timber, 0);
    assert.equal(state.woodStack, 0);
    assert.equal(state.cabinStage, 0);
    assert.equal(state.zenMode, false);
  });
});

describe('addFuel：添柴加火', () => {
  it('消耗一根备柴，火势抬升 0.176', () => {
    const state = createCampState({ fireRatio: 0.5, woodStack: 3 });
    assert.equal(addFuel(state), true);
    assert.equal(state.woodStack, 2);
    assert.ok(Math.abs(state.fireRatio - 0.676) < 1e-12);
  });

  it('没有备柴时添柴失败，且不扣柴', () => {
    const state = createCampState({ fireRatio: 0.5, woodStack: 0 });
    assert.equal(addFuel(state), false);
    assert.equal(state.woodStack, 0);
  });

  it('火已满时添柴失败（不做无意义消耗）', () => {
    const state = createCampState({ fireRatio: 1, woodStack: 5 });
    assert.equal(addFuel(state), false);
    assert.equal(state.woodStack, 5);
  });

  it('火势不会超过上限', () => {
    const state = createCampState({ fireRatio: 0.95, woodStack: 5 });
    addFuel(state);
    assert.equal(state.fireRatio, 1);
  });
});

describe('storeTimber：一键存入建材库', () => {
  it('一根备柴换一份建材', () => {
    const state = createCampState({ woodStack: 2 });
    assert.equal(storeTimber(state), true);
    assert.equal(state.woodStack, 1);
    assert.equal(state.timber, CAMP_LIFE.timberPerLog);
  });

  it('没有备柴时无法存入', () => {
    const state = createCampState({ woodStack: 0 });
    assert.equal(storeTimber(state), false);
    assert.equal(state.timber, 0);
  });
});

describe('reportSplit：劈柴产出的分流', () => {
  it('普通模式下产出进备柴垛', () => {
    const state = createCampState();
    reportSplit(state);
    assert.equal(state.woodStack, 1);
    assert.equal(state.timber, 0);
    assert.equal(state.splits, 1);
  });

  it('开启「产出转建材」开关后产出直接进建材库', () => {
    const state = createCampState({ divertToTimber: true });
    reportSplit(state);
    assert.equal(state.woodStack, 0);
    assert.equal(state.timber, CAMP_LIFE.timberPerLog);
  });

  it('禅意模式下木材 100% 转化为木屋建材', () => {
    const state = createCampState({ zenMode: true });
    for (let i = 0; i < 5; i += 1) {
      reportSplit(state);
    }
    assert.equal(state.woodStack, 0);
    assert.equal(state.timber, CAMP_LIFE.timberPerLog * 5);
  });

  it('劈柴消耗体力', () => {
    const state = createCampState();
    reportSplit(state);
    assert.equal(state.stamina, CAMP_LIFE.staminaMax - CAMP_LIFE.staminaCostPerSplit);
  });
});

describe('木屋三阶建造线', () => {
  it('三阶段造价分别是 12 / 28 / 60 建材', () => {
    assert.deepEqual(
      CABIN_STAGES.map((stage) => stage.cost),
      [12, 28, 60],
    );
    assert.deepEqual(
      CABIN_STAGES.map((stage) => stage.name),
      ['原木挡风墙', '暖檐避雪木棚', '暖光北欧小木屋'],
    );
  });

  it('建材不足时不能建', () => {
    const state = createCampState({ timber: 11 });
    assert.equal(canBuildNextStage(state), false);
    assert.equal(buildNextCabinStage(state), null);
    assert.equal(state.cabinStage, 0);
  });

  it('建材足够时按顺序解锁三阶', () => {
    const state = createCampState({ timber: 100 });
    assert.equal(nextCabinStage(state)?.stage, 1);
    assert.equal(buildNextCabinStage(state)?.id, 'windbreak');
    assert.equal(state.cabinStage, 1);
    assert.equal(state.timber, 88);

    assert.equal(buildNextCabinStage(state)?.id, 'shelter');
    assert.equal(state.cabinStage, 2);
    assert.equal(state.timber, 60);

    assert.equal(buildNextCabinStage(state)?.id, 'cabin');
    assert.equal(state.cabinStage, 3);
    assert.equal(state.timber, 0);
  });

  it('三阶全建完后再无可建阶段', () => {
    const state = createCampState({ timber: 100 });
    buildNextCabinStage(state);
    buildNextCabinStage(state);
    buildNextCabinStage(state);
    assert.equal(nextCabinStage(state), null);
    assert.equal(canBuildNextStage(state), false);
  });
});

describe('围炉烹煮：吊壶煮茶与烤红薯', () => {
  it('火势不足 45% 时不能起锅', () => {
    const state = createCampState({ fireRatio: 0.4 });
    assert.equal(startBrew(state, 'tea'), false);
    assert.equal(state.brew, null);
  });

  it('火势达标后开始烹煮，推进到时自动完成', () => {
    const state = createCampState({ fireRatio: 0.6 });
    assert.equal(startBrew(state, 'tea'), true);
    assert.equal(state.brew?.ready, false);
    for (let i = 0; i < 100; i += 1) {
      advanceCampState(state, 1);
    }
    assert.equal(state.brew?.ready, true);
  });

  it('煮好后饮用获得 120s 暖身慢燃 Buff', () => {
    const state = createCampState({ fireRatio: 0.6 });
    startBrew(state, 'tea');
    state.brew!.elapsedSec = state.brew!.totalSec;
    advanceCampState(state, 0.1);
    assert.equal(state.brew?.ready, true);
    assert.equal(drinkBrew(state), true);
    assert.equal(state.brew, null);
    assert.equal(state.warmBuffRemainingSec, CAMP_LIFE.warmBuffDurationSec);
    assert.equal(CAMP_LIFE.warmBuffDurationSec, 120);
  });

  it('没煮好不能喝', () => {
    const state = createCampState({ fireRatio: 0.6 });
    startBrew(state, 'sweetPotato');
    assert.equal(drinkBrew(state), false);
  });

  it('火彻底灭了烹煮暂停但进度不回退', () => {
    const state = createCampState({ fireRatio: 0.6 });
    startBrew(state, 'tea');
    advanceCampState(state, 5);
    const progressed = state.brew?.elapsedSec ?? 0;
    assert.ok(progressed > 0);
    state.fireRatio = 0;
    advanceCampState(state, 5);
    assert.equal(state.brew?.elapsedSec, progressed);
  });
});

describe('雪狐访客', () => {
  it('木屋阶段 1 之前不会有雪狐', () => {
    const state = createCampState({ cabinStage: 0 });
    for (let i = 0; i < 200; i += 1) {
      advanceCampState(state, 1);
    }
    assert.equal(state.fox, null);
  });

  it('木屋阶段 1 之后按周期判定，可能出现雪狐', () => {
    const state = createCampState({ cabinStage: 1 });
    let appeared = false;
    for (let i = 0; i < 400 && !appeared; i += 1) {
      advanceCampState(state, 1);
      if (state.fox?.present === true) {
        appeared = true;
      }
    }
    assert.equal(appeared, true);
  });

  it('轻抚雪狐会拿到赠礼，且一只只送一次', () => {
    const state = createCampState({ cabinStage: 1 });
    state.fox = { present: true, remainingSec: 30, petted: false, gift: 'coldOak' };
    const gift = petFox(state);
    assert.equal(gift, 'coldOak');
    assert.equal(state.coldOak, 1);
    assert.equal(state.timber, CAMP_LIFE.coldOakTimber);
    assert.equal(petFox(state), null);
  });

  it('松脂赠礼进背包，可用掉并抬高火势', () => {
    const state = createCampState({ fireRatio: 0.5 });
    state.fox = { present: true, remainingSec: 30, petted: false, gift: 'rosin' };
    assert.equal(petFox(state), 'rosin');
    assert.equal(state.rosin, 1);
    assert.equal(useRosin(state), true);
    assert.ok(Math.abs(state.fireRatio - (0.5 + CAMP_LIFE.rosinFireRatio)) < 1e-12);
    assert.equal(state.rosin, 0);
    assert.equal(useRosin(state), false);
  });

  it('雪狐到点自行离开', () => {
    const state = createCampState({ cabinStage: 1 });
    state.fox = { present: true, remainingSec: 0.5, petted: false, gift: 'rosin' };
    advanceCampState(state, 1);
    assert.equal(state.fox, null);
  });
});

describe('advanceCampState：火势与体力', () => {
  it('火势按基础速度衰减', () => {
    const state = createCampState({ fireRatio: 1 });
    for (let i = 0; i < 10; i += 1) {
      advanceCampState(state, 1);
    }
    assert.ok(Math.abs(state.fireRatio - (1 - CAMP_LIFE.burnRatePerSec * 10)) < 1e-9);
  });

  it('观火休息时体力按 1.5x 恢复', () => {
    const base = createCampState({ stamina: 50 });
    const resting = createCampState({ stamina: 50 });
    for (let i = 0; i < 10; i += 1) {
      advanceCampState(base, 1);
      advanceCampState(resting, 1, { resting: true });
    }
    const gained = resting.stamina - base.stamina;
    const expected = CAMP_LIFE.staminaRecoverPerSec * CAMP_LIFE.restRecoveryMultiplier * 10;
    assert.ok(Math.abs(gained - expected) < 1e-9);
  });

  it('木屋阶段 2 让营地回体力翻倍', () => {
    const stage1 = createCampState({ stamina: 20, cabinStage: 1 });
    const stage2 = createCampState({ stamina: 20, cabinStage: 2 });
    for (let i = 0; i < 10; i += 1) {
      advanceCampState(stage1, 1, { resting: true });
      advanceCampState(stage2, 1, { resting: true });
    }
    const gain1 = stage1.stamina - 20;
    const gain2 = stage2.stamina - 20;
    assert.ok(Math.abs(gain2 / gain1 - CAMP_LIFE.cabinStage2RecoveryMultiplier) < 1e-9);
  });

  it('不观火时不回体力', () => {
    const state = createCampState({ stamina: 50 });
    for (let i = 0; i < 10; i += 1) {
      advanceCampState(state, 1);
    }
    assert.equal(state.stamina, 50);
  });

  it('体力不会超过上限', () => {
    const state = createCampState({ stamina: 99 });
    for (let i = 0; i < 100; i += 1) {
      advanceCampState(state, 1, { resting: true });
    }
    assert.equal(state.stamina, CAMP_LIFE.staminaMax);
  });

  it('禅意模式下火势不会掉到地板以下', () => {
    const state = createCampState({ fireRatio: 0.4, zenMode: true });
    for (let i = 0; i < 500; i += 1) {
      advanceCampState(state, 1);
    }
    assert.ok(state.fireRatio >= CAMP_LIFE.zenFireFloor - 1e-9);
  });

  it('开启禅意模式瞬间把火托到地板以上', () => {
    const state = createCampState({ fireRatio: 0.05 });
    setZenMode(state, true);
    assert.equal(state.fireRatio, CAMP_LIFE.zenFireFloor);
  });
});

describe('toCampStateBridge：场景层只读视图', () => {
  it('桥上的倒计时跟随状态变化', () => {
    const state = createCampState({ fireRatio: 1 });
    const bridge = toCampStateBridge(state);
    const before = bridge.fireRemainingSec;
    state.fireRatio = 0.5;
    assert.ok(bridge.fireRemainingSec < before);
    assert.equal(bridge.fuelExtensionSec, CAMP_LIFE.fuelExtensionSec);
  });

  it('桥上的添柴与存材会改到状态里', () => {
    const state = createCampState({ fireRatio: 0.5, woodStack: 2 });
    const bridge = toCampStateBridge(state);
    assert.equal(bridge.addFuel(), true);
    assert.equal(state.woodStack, 1);
    assert.equal(bridge.storeTimber(), true);
    assert.equal(state.timber, 1);
  });

  it('禅意模式下桥上的倒计时为无穷', () => {
    const state = createCampState({ zenMode: true });
    assert.equal(toCampStateBridge(state).fireRemainingSec, Number.POSITIVE_INFINITY);
  });
});
