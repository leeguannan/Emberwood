/**
 * 营地 HUD 的「状态 → 展示」桥。
 *
 * 职责边界：
 * - `src/game/camp/**` 是玩法的唯一真值源（火势、建材、体力、烹煮、雪狐）；
 * - `src/scene/campfire/campHud.ts` 是纯矢量绘制，不认识任何玩法概念；
 * - 本文件夹在两者之间，把 `CampState` 翻译成 `CampHudModel`。
 *
 * 好处：玩法层改动不会波及绘制层，绘制层也不必 import 状态机。
 * 本文件是纯函数（不 import three、不碰 DOM），可用 node:test 直测。
 */

import { CAMP_LIFE } from '../../game/camp/config.ts';
import type { CampState, CampStateBridge } from '../../game/camp/types.ts';
import {
  canBuildNextStage,
  inEmberState,
  nextCabinStage,
} from '../../game/camp/campState.ts';
import { estimateFireRemainingSec, formatRemainingClock } from '../../game/camp/fireLife.ts';
import type { CampHudButton, CampHudModel } from './campHud.ts';

/** 剩余时间低于该值时倒计时转成暖红橙（提醒色，不制造恐慌）。 */
const URGENT_THRESHOLD_SEC = 40;

/**
 * 计算倒计时文案。
 *
 * 禅意无压模式下火不会灭，返回 `Infinity`，此时不显示倒计时，
 * 改显示「常燃」——因为这个模式的卖点就是「不必盯表」。
 */
export function formatCampCountdown(state: CampState): string {
  const remaining = estimateFireRemainingSec(state);
  if (!Number.isFinite(remaining)) {
    return '常燃';
  }
  return formatRemainingClock(remaining);
}

/** 倒计时是否进入提醒色。 */
export function isCampCountdownUrgent(state: CampState): boolean {
  return isCountdownUrgentFromSeconds(estimateFireRemainingSec(state));
}

/** 剩余秒数 → 倒计时文案（无限表示禅意模式的「常燃」）。 */
export function formatCountdownFromSeconds(remaining: number): string {
  if (!Number.isFinite(remaining)) {
    return '常燃';
  }
  return formatRemainingClock(remaining);
}

/** 剩余秒数 → 是否进入提醒色。 */
export function isCountdownUrgentFromSeconds(remaining: number): boolean {
  return Number.isFinite(remaining) && remaining <= URGENT_THRESHOLD_SEC;
}

/**
 * 添柴按钮上的延寿标注。
 *
 * 用**名义值**（`CAMP_LIFE.fuelExtensionSec`）而不是实际增量：
 * 名义值恒定，玩家能形成稳定预期；实际增量会随风雪强度浮动，
 * 写进按钮反而会让文案每次都不一样、失去「+32s」那种笃定感。
 */
export function formatFuelExtension(state: CampState): string {
  return `+${CAMP_LIFE.fuelExtensionSec}s`;
}

/**
 * 烹煮提示文案。
 *
 * - 空闲时提示当前能不能煮（火势够不够）；
 * - 煮好后提示「可以喝了」；
 * - 煮的过程中报剩余秒数，让人知道还差多久。
 */
export function formatBrewHint(state: CampState): string {
  const brew = state.brew;
  if (brew === null) {
    return state.fireRatio >= CAMP_LIFE.brewFireThreshold ? '火正好，能煮东西了' : '';
  }
  if (brew.ready) {
    return '煮好了，端起来喝一口';
  }
  const left = Math.max(0, Math.ceil(brew.totalSec - brew.elapsedSec));
  return `还在煮 · 还差 ${left}s`;
}

/** 雪狐是否在场上。 */
export function isFoxPresent(state: CampState): boolean {
  return state.fox !== null && state.fox.present;
}

/**
 * 生成 HUD 按钮的可用态与文案。
 *
 * 「添柴」要求柴垛里有柴；「存入建材库」同理（建材库只收柴垛里的柴）；
 * 「建造」要求建材数够下一阶；「煮茶 / 烤红薯」要求火势过 45% 且没在煮。
 *
 * 「去劈柴」永远可点：它是营地的产出入口，任何时候都不该被锁死。
 */
export function buildCampHudButtons(state: CampState): CampHudButton[] {
  const stage = nextCabinStage(state);
  const cost = stage === null ? null : stage.cost;
  const brewIdle = state.brew === null;
  const brewReady = state.fireRatio >= CAMP_LIFE.brewFireThreshold;

  const labels: Record<string, string> = {
    goChopping: '去劈柴',
    addFuel: `添柴 ${formatFuelExtension(state)}`,
    storeTimber: '存入建材',
    buildCabin: cost === null ? '已建成' : `建造 ${cost}`,
    brewTea: '煮茶',
    brewPotato: '烤红薯',
    toggleZen: state.zenMode ? '禅意·开' : '禅意',
    toggleDivert: formatDivertLabel(state.divertToTimber),
  };

  const enabled: Record<string, boolean> = {
    goChopping: true,
    addFuel: state.woodStack > 0 && state.fireRatio < 1,
    storeTimber: state.woodStack > 0,
    buildCabin: stage !== null && canBuildNextStage(state),
    brewTea: brewIdle && brewReady,
    brewPotato: brewIdle && brewReady,
    toggleZen: true,
    toggleDivert: true,
  };

  return [
    { action: 'goChopping', rect: { x: 0, y: 0, width: 0, height: 0 }, label: labels['goChopping'] ?? '去劈柴', enabled: enabled['goChopping'] ?? false, accent: 'warm' },
    { action: 'addFuel', rect: { x: 0, y: 0, width: 0, height: 0 }, label: labels['addFuel'] ?? '添柴', enabled: enabled['addFuel'] ?? false, accent: 'warm' },
    { action: 'storeTimber', rect: { x: 0, y: 0, width: 0, height: 0 }, label: labels['storeTimber'] ?? '存入建材', enabled: enabled['storeTimber'] ?? false, accent: 'calm' },
    { action: 'buildCabin', rect: { x: 0, y: 0, width: 0, height: 0 }, label: labels['buildCabin'] ?? '建造', enabled: enabled['buildCabin'] ?? false, accent: 'calm' },
    { action: 'brewTea', rect: { x: 0, y: 0, width: 0, height: 0 }, label: labels['brewTea'] ?? '煮茶', enabled: enabled['brewTea'] ?? false, accent: 'calm' },
    { action: 'brewPotato', rect: { x: 0, y: 0, width: 0, height: 0 }, label: labels['brewPotato'] ?? '烤红薯', enabled: enabled['brewPotato'] ?? false, accent: 'calm' },
    { action: 'toggleZen', rect: { x: 0, y: 0, width: 0, height: 0 }, label: labels['toggleZen'] ?? '禅意', enabled: enabled['toggleZen'] ?? false, accent: 'calm' },
    { action: 'toggleDivert', rect: { x: 0, y: 0, width: 0, height: 0 }, label: labels['toggleDivert'] ?? '→柴垛', enabled: enabled['toggleDivert'] ?? false, accent: state.divertToTimber ? 'calm' : 'warm' },
  ];
}

/**
 * 由营地状态生成完整的 HUD 展示模型。
 *
 * `buttons` 的矩形是空的——真正的位置由 `computeCampHudLayout` 给，
 * 上层用 `mergeCampHudButtons` 把矩形合进来。
 */
export function buildCampHudModel(state: CampState): CampHudModel {
  return {
    fireRatio: state.fireRatio,
    countdownText: formatCampCountdown(state),
    countdownUrgent: isCampCountdownUrgent(state),
    ember: inEmberState(state),
    zenMode: state.zenMode,
    timber: state.timber,
    timberCost: nextCabinStage(state)?.cost ?? null,
    stamina: state.stamina,
    fuelExtensionText: formatFuelExtension(state),
    brewHint: formatBrewHint(state),
    foxPresent: isFoxPresent(state),
    buttons: buildCampHudButtons(state),
  };
}

/**
 * 劈柴页顶部倒计时条用的模型（比营地页少得多）。
 *
 * 劈柴页只关心两件事：**火还剩多久**、**劈好的柴什么时候带走**。
 * 添柴与木材分流属于篝火营地页的日常操作，不放进这里。
 */
export interface ChoppingHudModel {
  readonly countdownText: string;
  readonly countdownUrgent: boolean;
  readonly ember: boolean;
  /** 回营按钮文案（带成根数量，例如「带着木柴回篝火（+3 根）」）。 */
  readonly returnLabel: string;
  /** 回营按钮是否可点（已经在码垛 / 已收工时为 false）。 */
  readonly returnEnabled: boolean;
}

/**
 * 回营按钮的文案：把成根数量写进括号，玩家一眼知道这一趟能带走几根。
 */
export function formatReturnLabel(rootsReady: number): string {
  return `带着木柴回篝火（+${Math.max(0, Math.floor(rootsReady))} 根）`;
}

/** 木料分流开关的文案：柴进柴垛，还是直接进建材库。 */
export function formatDivertLabel(divertToTimber: boolean): string {
  return divertToTimber ? '→建材' : '→柴垛';
}

/** 劈柴页模型的数据来源：完整状态或只读桥都满足。 */
export interface ChoppingHudSource {
  readonly fireRemainingSec: number;
  readonly fireRatio: number;
  readonly woodStack: number;
  readonly ember: boolean;
  readonly fuelExtensionSec: number;
}

/** 由完整营地状态生成劈柴页 HUD 模型。 */
export function buildChoppingHudModel(state: CampState, rootsReady = 0): ChoppingHudModel {
  return {
    countdownText: formatCountdownFromSeconds(estimateFireRemainingSec(state)),
    countdownUrgent: isCountdownUrgentFromSeconds(estimateFireRemainingSec(state)),
    ember: inEmberState(state),
    returnLabel: formatReturnLabel(rootsReady),
    returnEnabled: true,
  };
}

/** 由只读桥生成劈柴页 HUD 模型（劈柴场景只持有桥时用）。 */
export function buildChoppingHudModelFromBridge(
  bridge: CampStateBridge,
  rootsReady = 0,
): ChoppingHudModel {
  return {
    countdownText: formatCountdownFromSeconds(bridge.fireRemainingSec),
    countdownUrgent: isCountdownUrgentFromSeconds(bridge.fireRemainingSec),
    ember: bridge.ember,
    returnLabel: formatReturnLabel(rootsReady),
    returnEnabled: true,
  };
}
