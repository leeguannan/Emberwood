/**
 * Emberwood（燃薪）· 营地状态机（纯函数 + 可变状态，场景层只读）
 *
 * 这一层是「守夜」玩法的唯一真值源：火势、体力、备柴、建材、木屋阶段、
 * 烹煮与雪狐都在这里流转。两个场景共享同一份状态。
 *
 * 写入规则：只有本文件的状态机函数能改 `CampState` 的字段；
 * 场景层拿到的是只读视图（`CampStateBridge`），避免渲染逻辑偷偷改数值。
 */

import {
  BREW_DEFS,
  CABIN_STAGES,
  CAMP_LIFE,
  FOX_GIFTS,
  type BrewKind,
  type FoxGiftKind,
} from './config.ts';
import {
  computeBurnRatePerSec,
  estimateFireRemainingSec,
  isEmberSlowBurn,
} from './fireLife.ts';
import type { BrewState, CampState, FoxState } from './types.ts';

/** 状态机选项。 */
export interface AdvanceCampOptions {
  /** 是否在营地看着火休息（决定体力恢复倍率）。 */
  readonly resting?: boolean;
}

/** 创建一份初始营地状态。 */
export function createCampState(overrides: Partial<CampState> = {}): CampState {
  const state: CampState = {
    fireRatio: 1,
    stamina: CAMP_LIFE.staminaMax,
    woodStack: 0,
    timber: 0,
    cabinStage: 0,
    zenMode: false,
    warmBuffRemainingSec: 0,
    splits: 0,
    watchSec: 0,
    elapsedSec: 0,
    brew: null,
    fox: null,
    rosin: 0,
    coldOak: 0,
    divertToTimber: false,
    nextFoxCheckSec: CAMP_LIFE.foxCheckIntervalSec,
    foxRollIndex: 0,
    ...overrides,
  };
  return state;
}

/**
 * 推进营地状态（每帧调用）。
 *
 * 顺序：计时 → 火势 → 体力 → 烹煮 → 雪狐。
 */
export function advanceCampState(
  state: CampState,
  deltaSeconds: number,
  options: AdvanceCampOptions = {},
): void {
  const dt = Math.min(1, Math.max(0, deltaSeconds));
  if (dt <= 0) {
    return;
  }

  state.elapsedSec += dt;
  state.watchSec += dt;

  if (state.warmBuffRemainingSec > 0) {
    state.warmBuffRemainingSec = Math.max(0, state.warmBuffRemainingSec - dt);
  }

  advanceFire(state, dt);
  advanceStamina(state, dt, options.resting === true);
  advanceBrew(state, dt);
  advanceFox(state, dt);
}

/** 火势推进：燃烧 / 余烬缓燃 / 禅意回升。 */
function advanceFire(state: CampState, dt: number): void {
  if (state.zenMode) {
    // 禅意无压模式：火永不熄灭，低于地板时自动回升。
    if (state.fireRatio < CAMP_LIFE.zenFireFloor) {
      state.fireRatio = Math.min(
        CAMP_LIFE.zenFireFloor,
        state.fireRatio + CAMP_LIFE.zenRegenPerSec * dt,
      );
    } else {
      // 仍然会缓慢烧掉，但不会低于地板。
      const rate = computeBurnRatePerSec(state, state.fireRatio, state.elapsedSec);
      state.fireRatio = Math.max(CAMP_LIFE.zenFireFloor, state.fireRatio - rate * dt);
    }
    return;
  }

  const rate = computeBurnRatePerSec(state, state.fireRatio, state.elapsedSec);
  state.fireRatio = Math.max(0, state.fireRatio - rate * dt);
}

/** 体力推进：营地观火休息时按倍率恢复。 */
function advanceStamina(state: CampState, dt: number, resting: boolean): void {
  if (!resting) {
    return;
  }
  let multiplier = CAMP_LIFE.restRecoveryMultiplier;
  if (state.cabinStage >= 2) {
    multiplier *= CAMP_LIFE.cabinStage2RecoveryMultiplier;
  }
  const gain = CAMP_LIFE.staminaRecoverPerSec * multiplier * dt;
  state.stamina = Math.min(CAMP_LIFE.staminaMax, state.stamina + gain);
}

/** 烹煮推进。 */
function advanceBrew(state: CampState, dt: number): void {
  const brew = state.brew;
  if (brew === null) {
    return;
  }
  if (brew.ready) {
    return;
  }
  // 火彻底灭了壶就凉了：进度暂停但绝不回退（玩家补上柴就能接着煮）。
  if (state.fireRatio <= 0) {
    return;
  }
  brew.elapsedSec = Math.min(brew.totalSec, brew.elapsedSec + dt);
  if (brew.elapsedSec >= brew.totalSec) {
    brew.ready = true;
  }
}

/** 雪狐推进：按间隔判定是否来访，到点后自行离去。 */
function advanceFox(state: CampState, dt: number): void {
  const fox = state.fox;
  if (fox !== null) {
    if (!fox.present) {
      state.fox = null;
      return;
    }
    fox.remainingSec = Math.max(0, fox.remainingSec - dt);
    if (fox.remainingSec <= 0) {
      state.fox = null;
      return;
    }
  }

  // 木屋阶段 1 之后，雪狐才愿意来这破营地。
  if (state.cabinStage < 1) {
    return;
  }
  if (state.elapsedSec < state.nextFoxCheckSec) {
    return;
  }
  state.nextFoxCheckSec = state.elapsedSec + CAMP_LIFE.foxCheckIntervalSec;

  // 场上已有雪狐就不重复召唤。
  if (state.fox !== null && state.fox.present) {
    return;
  }
  const rollIndex = state.foxRollIndex;
  state.foxRollIndex = rollIndex + 1;
  if (rollProbability(rollIndex, 1) >= CAMP_LIFE.foxSpawnChance) {
    return;
  }
  const gift: FoxGiftKind = rollProbability(rollIndex, 2) < 0.5 ? 'rosin' : 'coldOak';
  state.fox = {
    present: true,
    remainingSec: CAMP_LIFE.foxStaySec,
    petted: false,
    gift,
  } satisfies FoxState;
}

/**
 * 确定性伪随机：把「判定序号 + 盐」映射到 [0, 1)。
 *
 * 用的是 xorshift32 的变体，纯整数运算、无浮点累积误差，
 * 同样的序号永远得到同样的结果（可测、可回放）。
 */
function rollProbability(index: number, salt: number): number {
  let x = (Math.imul(index + 1, 0x9e3779b1) ^ Math.imul(salt + 7, 0x85ebca6b)) | 0;
  x ^= x << 13;
  x |= 0;
  x ^= x >>> 17;
  x ^= x << 5;
  x |= 0;
  return (x >>> 0) / 4294967296;
}

/**
 * 添柴加火：从备柴垛取一根木柴，把火势抬高一截。
 *
 * 没有备柴、或火已满时返回 false（不做无意义的消耗）。
 */
export function addFuel(state: CampState, logs = 1): boolean {
  const count = Math.max(1, Math.floor(logs));
  if (state.woodStack < count) {
    return false;
  }
  if (state.fireRatio >= CAMP_LIFE.fireRatioMax) {
    return false;
  }
  state.woodStack -= count;
  state.fireRatio = Math.min(
    CAMP_LIFE.fireRatioMax,
    state.fireRatio + CAMP_LIFE.fuelRatioPerLog * count,
  );
  return true;
}

/**
 * 一键存入建材库：把一根备柴转成建材。
 *
 * 禅意模式下劈柴产出本来就 100% 进建材库，这条路仍然可用（把备柴也折进去）。
 */
export function storeTimber(state: CampState, logs = 1): boolean {
  const count = Math.max(1, Math.floor(logs));
  if (state.woodStack < count) {
    return false;
  }
  state.woodStack -= count;
  state.timber += CAMP_LIFE.timberPerLog * count;
  return true;
}

/**
 * 劈柴产出上报。
 *
 * - 禅意模式：木材 100% 转化为木屋建材。
 * - 普通模式：默认进备柴垛；若开启了「产出转建材」开关则直接进建材库。
 */
export function reportSplit(state: CampState): void {
  state.splits += 1;
  state.stamina = Math.max(0, state.stamina - CAMP_LIFE.staminaCostPerSplit);
  if (state.zenMode || state.divertToTimber) {
    state.timber += CAMP_LIFE.timberPerLog;
    return;
  }
  state.woodStack += 1;
}

/** 当前阶段该建什么（没有可建的阶段时返回 null）。 */
export function nextCabinStage(state: CampState): (typeof CABIN_STAGES)[number] | null {
  const next = CABIN_STAGES.find((stage) => stage.stage === state.cabinStage + 1);
  return next ?? null;
}

/** 建材是否足够建下一阶。 */
export function canBuildNextStage(state: CampState): boolean {
  const next = nextCabinStage(state);
  return next !== null && state.timber >= next.cost;
}

/**
 * 建造下一阶木屋。
 *
 * 建材足够时扣料并推进阶段，返回建成的阶段定义；否则返回 null。
 */
export function buildNextCabinStage(state: CampState): (typeof CABIN_STAGES)[number] | null {
  const next = nextCabinStage(state);
  if (next === null || state.timber < next.cost) {
    return null;
  }
  state.timber -= next.cost;
  state.cabinStage = next.stage;
  return next;
}

/** 开启围炉烹煮；火势不够或已在烹煮时返回 false。 */
export function startBrew(state: CampState, kind: BrewKind): boolean {
  if (state.brew !== null) {
    return false;
  }
  if (state.fireRatio < CAMP_LIFE.brewFireThreshold) {
    return false;
  }
  const def = BREW_DEFS[kind];
  const brew: BrewState = {
    kind,
    elapsedSec: 0,
    totalSec: def.brewSec,
    ready: false,
  };
  state.brew = brew;
  return true;
}

/**
 * 喝下热茶 / 吃完烤红薯：获得 120s 暖身慢燃 Buff。
 *
 * 没煮好时返回 false。
 */
export function drinkBrew(state: CampState): boolean {
  const brew = state.brew;
  if (brew === null || !brew.ready) {
    return false;
  }
  state.brew = null;
  state.warmBuffRemainingSec = CAMP_LIFE.warmBuffDurationSec;
  return true;
}

/**
 * 使用稀有松脂：火势立刻回升一截。
 *
 * 这是雪狐赠礼之一，也是「无尽_MODE之外」的应急手段。
 */
export function useRosin(state: CampState): boolean {
  if (state.rosin <= 0) {
    return false;
  }
  state.rosin -= 1;
  state.fireRatio = Math.min(
    CAMP_LIFE.fireRatioMax,
    state.fireRatio + CAMP_LIFE.rosinFireRatio,
  );
  return true;
}

/**
 * 轻抚雪狐：领取赠礼。
 *
 * 一只雪狐只送一次礼；不在场或已抚过都返回 null。
 */
export function petFox(state: CampState): FoxGiftKind | null {
  const fox = state.fox;
  if (fox === null || !fox.present || fox.petted) {
    return null;
  }
  fox.petted = true;
  if (fox.gift === 'rosin') {
    state.rosin += 1;
  } else {
    state.coldOak += 1;
    state.timber += CAMP_LIFE.coldOakTimber;
  }
  return fox.gift;
}

/** 切换禅意无压模式。 */
export function setZenMode(state: CampState, next: boolean): void {
  state.zenMode = next;
  if (next) {
    // 开启瞬间把火托到地板以上，玩家不会看到「刚开就灭」。
    state.fireRatio = Math.max(state.fireRatio, CAMP_LIFE.zenFireFloor);
  }
}

/** 切换「劈柴产出转建材」开关。 */
export function setDivertToTimber(state: CampState, next: boolean): void {
  state.divertToTimber = next;
}

/** 把状态包装成场景层用的只读桥。 */
export function toCampStateBridge(state: CampState): import('./types.ts').CampStateBridge {
  return {
    get fireRatio(): number {
      return state.fireRatio;
    },
    get fireRemainingSec(): number {
      return estimateFireRemainingSec(state);
    },
    get zenMode(): boolean {
      return state.zenMode;
    },
    get fuelExtensionSec(): number {
      return CAMP_LIFE.fuelExtensionSec;
    },
    get woodStack(): number {
      return state.woodStack;
    },
    get ember(): boolean {
      return isEmberSlowBurn(state.fireRatio);
    },
    addFuel(): boolean {
      return addFuel(state);
    },
    storeTimber(): boolean {
      return storeTimber(state);
    },
    reportSplit(): void {
      reportSplit(state);
    },
  };
}

/** 供 HUD 展示：当前火势是否处于余烬缓燃态。 */
export function inEmberState(state: CampState): boolean {
  return isEmberSlowBurn(state.fireRatio);
}

/** 供 HUD 展示：雪狐赠礼名称。 */
export function describeFoxGift(gift: FoxGiftKind): string {
  return FOX_GIFTS[gift].name;
}
