/**
 * 营地 HUD 桥的单元测试。
 *
 * 这里锁的是「玩法状态 → 玩家看到的文案与可用态」这条翻译链：
 * 倒计时的格式、危急阈值、添柴标注、烹煮提示、按钮可用态。
 *
 * 纯函数，不 import three、不碰 DOM。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CAMP_LIFE } from '../../game/camp/config.ts';
import {
  createCampState,
  setZenMode,
  startBrew,
  toCampStateBridge,
} from '../../game/camp/campState.ts';
import type { CampState } from '../../game/camp/types.ts';
import { estimateFireRemainingSec } from '../../game/camp/fireLife.ts';
import {
  buildCampHudButtons,
  buildCampHudModel,
  buildChoppingHudModel,
  formatDivertLabel,
  buildChoppingHudModelFromBridge,
  formatBrewHint,
  formatCampCountdown,
  formatCountdownFromSeconds,
  formatFuelExtension,
  isCampCountdownUrgent,
  isCountdownUrgentFromSeconds,
} from './campHudBridge.ts';

/** 造一个火势足够、柴垛有货的状态。 */
function makeState(overrides: Partial<CampState> = {}): CampState {
  return createCampState({ fireRatio: 0.8, woodStack: 3, ...overrides });
}

describe('倒计时文案', () => {
  it('普通模式显示 MM:SS', () => {
    const state = makeState({ fireRatio: 0.5 });
    const text = formatCampCountdown(state);
    assert.match(text, /^\d{2}:\d{2}$/, `倒计时格式不对：${text}`);
  });

  it('禅意模式显示「常燃」而不是数字', () => {
    const state = makeState();
    setZenMode(state, true);
    assert.equal(formatCampCountdown(state), '常燃');
  });

  it('无限秒数一律折成「常燃」', () => {
    assert.equal(formatCountdownFromSeconds(Number.POSITIVE_INFINITY), '常燃');
  });

  it('危急阈值是 40 秒', () => {
    assert.equal(isCountdownUrgentFromSeconds(40), true);
    assert.equal(isCountdownUrgentFromSeconds(41), false);
    assert.equal(isCountdownUrgentFromSeconds(Number.POSITIVE_INFINITY), false);
  });

  it('营地状态的危急判定走同一套阈值', () => {
    const state = makeState({ fireRatio: 0.5 });
    assert.equal(
      isCampCountdownUrgent(state),
      isCountdownUrgentFromSeconds(estimateFireRemainingSec(state)),
    );
  });

  it('火越小倒计时越短（倒计时确实在跟着火势走）', () => {
    const high = makeState({ fireRatio: 0.95 });
    const low = makeState({ fireRatio: 0.1 });
    assert.ok(
      formatCampCountdown(low) < formatCampCountdown(high),
      '火越弱，倒计时应越短',
    );
  });
});

describe('添柴标注', () => {
  it('标注用名义延寿秒数', () => {
    assert.equal(formatFuelExtension(makeState()), `+${CAMP_LIFE.fuelExtensionSec}s`);
    assert.equal(formatFuelExtension(makeState()), '+32s');
  });

  it('桥上的 fuelExtensionSec 与标注一致', () => {
    const bridge = toCampStateBridge(makeState());
    assert.equal(`+${bridge.fuelExtensionSec}s`, formatFuelExtension(makeState()));
  });
});

describe('烹煮提示', () => {
  it('火够时提示可以煮', () => {
    assert.equal(formatBrewHint(makeState({ fireRatio: 0.8 })), '火正好，能煮东西了');
  });

  it('火不够时不提示', () => {
    assert.equal(formatBrewHint(makeState({ fireRatio: 0.2 })), '');
  });

  it('煮的过程中报剩余秒数', () => {
    const state = makeState({ fireRatio: 0.8 });
    assert.equal(startBrew(state, 'tea'), true);
    state.brew!.elapsedSec = 10;
    assert.equal(formatBrewHint(state), '还在煮 · 还差 35s');
  });

  it('煮好后提示可以喝', () => {
    const state = makeState({ fireRatio: 0.8 });
    startBrew(state, 'tea');
    state.brew!.ready = true;
    assert.equal(formatBrewHint(state), '煮好了，端起来喝一口');
  });
});

describe('按钮可用态', () => {
  const actionOf = (state: CampState, action: string): { enabled: boolean; label: string } => {
    const button = buildCampHudButtons(state).find((entry) => entry.action === action);
    assert.ok(button, `按钮缺失：${action}`);
    return { enabled: button.enabled, label: button.label };
  };

  it('没柴时添柴与存入建材都不可用', () => {
    const state = makeState({ woodStack: 0 });
    assert.equal(actionOf(state, 'addFuel').enabled, false);
    assert.equal(actionOf(state, 'storeTimber').enabled, false);
  });

  it('有柴且火没满时添柴可用', () => {
    const state = makeState({ woodStack: 2, fireRatio: 0.5 });
    assert.equal(actionOf(state, 'addFuel').enabled, true);
  });

  it('火已满时添柴不可用', () => {
    const state = makeState({ woodStack: 2, fireRatio: 1 });
    assert.equal(actionOf(state, 'addFuel').enabled, false);
  });

  it('添柴按钮文案带单根延寿秒数', () => {
    assert.equal(actionOf(makeState(), 'addFuel').label, '添柴 +32s');
  });

  it('建材不足时不能建造', () => {
    const state = makeState({ timber: 0 });
    assert.equal(actionOf(state, 'buildCabin').enabled, false);
  });

  it('建材够时能建造，文案带下一阶造价', () => {
    const state = makeState({ timber: 12 });
    const button = actionOf(state, 'buildCabin');
    assert.equal(button.enabled, true);
    assert.equal(button.label, '建造 12');
  });

  it('全部建完时建造按钮不可用', () => {
    const state = makeState({ timber: 999, cabinStage: 3 });
    const button = actionOf(state, 'buildCabin');
    assert.equal(button.enabled, false);
    assert.equal(button.label, '已建成');
  });

  it('火不够 45% 不能煮', () => {
    const state = makeState({ fireRatio: 0.4 });
    assert.equal(actionOf(state, 'brewTea').enabled, false);
    assert.equal(actionOf(state, 'brewPotato').enabled, false);
  });

  it('正在煮时不能重复开煮', () => {
    const state = makeState({ fireRatio: 0.8 });
    startBrew(state, 'tea');
    assert.equal(actionOf(state, 'brewTea').enabled, false);
  });

  it('禅意开关始终可用', () => {
    assert.equal(actionOf(makeState(), 'toggleZen').enabled, true);
  });

  it('「去劈柴」永远可点：它是营地的产出入口', () => {
    const empty = makeState({ woodStack: 0, fireRatio: 0.05, timber: 0 });
    const button = actionOf(empty, 'goChopping');
    assert.equal(button.enabled, true, '没柴、火弱、没建材时也必须能去劈柴');
    assert.equal(button.label, '去劈柴');
  });
});

describe('HUD 模型', () => {
  it('营地模型带出倒计时、火势、建材与体力', () => {
    const state = makeState({ fireRatio: 0.7, timber: 5, stamina: 80 });
    const model = buildCampHudModel(state);
    assert.equal(model.fireRatio, 0.7);
    assert.equal(model.timber, 5);
    assert.equal(model.stamina, 80);
    assert.match(model.countdownText, /^\d{2}:\d{2}$/);
    assert.equal(model.ember, false);
  });

  it('余烬态在模型里被标记出来', () => {
    const state = makeState({ fireRatio: 0.2 });
    assert.equal(buildCampHudModel(state).ember, true);
  });

  it('劈柴页模型带回营按钮与成根数量', () => {
    const state = makeState({ woodStack: 2, fireRatio: 0.6 });
    const model = buildChoppingHudModel(state, 3);
    assert.equal(model.returnLabel, '带着木柴回篝火（+3 根）');
    assert.equal(model.returnEnabled, true);
  });

  it('劈柴页模型不再带添柴与分流开关', () => {
    const state = makeState({ woodStack: 0 });
    const model = buildChoppingHudModel(state) as unknown as {
      addFuelEnabled?: unknown;
      fuelExtensionText?: unknown;
      divertLabel?: unknown;
    };
    assert.equal(model.addFuelEnabled, undefined, '劈柴页不该再有添柴按钮');
    assert.equal(model.fuelExtensionText, undefined, '劈柴页不该再有添柴时长');
    assert.equal(model.divertLabel, undefined, '劈柴页不该再有木材分流开关');
  });

  it('劈柴页没有成根木柴时按钮写 +0 根', () => {
    const state = makeState({ woodStack: 0 });
    assert.equal(buildChoppingHudModel(state, 0).returnLabel, '带着木柴回篝火（+0 根）');
  });

  it('营地页木料分流开关跟着状态翻转', () => {
    const toStack = makeState({ divertToTimber: false });
    assert.equal(formatDivertLabel(toStack.divertToTimber), '→柴垛');

    const toTimber = makeState({ divertToTimber: true });
    assert.equal(formatDivertLabel(toTimber.divertToTimber), '→建材');
  });

  it('桥模型与完整状态模型口径一致', () => {
    const state = makeState({ woodStack: 2, fireRatio: 0.6 });
    const bridge = toCampStateBridge(state);
    const fromBridge = buildChoppingHudModelFromBridge(bridge, 2);
    const fromState = buildChoppingHudModel(state, 2);
    assert.equal(fromBridge.countdownText, fromState.countdownText);
    assert.equal(fromBridge.returnLabel, fromState.returnLabel);
    assert.equal(fromBridge.returnEnabled, fromState.returnEnabled);
  });
});

describe('营地桥', () => {
  it('桥透出的木柴数与余烬态跟状态一致', () => {
    const state = makeState({ woodStack: 4, fireRatio: 0.2 });
    const bridge = toCampStateBridge(state);
    assert.equal(bridge.woodStack, 4);
    assert.equal(bridge.ember, true);
  });

  it('桥的倒计时是活的（状态变了读数就变）', () => {
    const state = makeState({ fireRatio: 0.9 });
    const bridge = toCampStateBridge(state);
    const before = bridge.fireRemainingSec;
    state.fireRatio = 0.2;
    assert.ok(bridge.fireRemainingSec < before, '桥的倒计时应随火势变化');
  });
});
