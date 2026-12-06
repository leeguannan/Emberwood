/**
 * Emberwood（燃薪）· 营地生存系统 · 层间契约
 *
 * 营地状态是**玩法层**的东西（火势、体力、建材、木屋阶段、围炉生活），
 * 渲染层只读取它、把它映射成画面与 HUD，不自己另存一份。
 *
 * 两个场景共享同一份状态：篝火场景是「守夜」，劈柴场景是「干活」，
 * 火在你劈柴的时候照样在烧——这是整个循环的压力来源。
 */

import type { BrewKind, FoxGiftKind } from './config.ts';

export type { BrewKind, FoxGiftKind };

/**
 * 烹煮进行中的状态。
 *
 * `elapsedSec` / `ready` 由状态机独占写入；场景层只读。
 */
export interface BrewState {
  /** 品类。 */
  readonly kind: BrewKind;
  /** 已烹煮秒数。 */
  elapsedSec: number;
  /** 烹煮总时长（s）。 */
  readonly totalSec: number;
  /** 是否已煮好（可以喝 / 可以吃）。 */
  ready: boolean;
}

/** 雪狐访客状态。 */
export interface FoxState {
  /** 是否正在场（蹲在火边）。 */
  readonly present: boolean;
  /** 剩余停留秒数。 */
  remainingSec: number;
  /** 是否已被轻抚过（一只雪狐只送一次礼）。 */
  petted: boolean;
  /** 赠礼种类（出场时定下，轻抚时发放）。 */
  readonly gift: FoxGiftKind;
}

/**
 * 营地状态。
 *
 * 字段全部可变，由 `campState.ts` 的状态机独占写入；
 * 场景层只读。
 */
export interface CampState {
  /** 当前火势（0..1）。 */
  fireRatio: number;
  /** 当前体力（0..`CAMP_LIFE.staminaMax`）。 */
  stamina: number;
  /** 备柴垛存量（根）：可拿去添柴或存入建材库。 */
  woodStack: number;
  /** 建材库存（Timber Stock）：木屋三阶的食粮。 */
  timber: number;
  /** 木屋建造阶段（0 = 尚未动工，1..3 = 已完成的最高阶段）。 */
  cabinStage: number;
  /** 禅意无压模式开关。 */
  zenMode: boolean;
  /** 暖身慢燃 Buff 剩余秒数。 */
  warmBuffRemainingSec: number;
  /** 累计劈柴数（根）。 */
  splits: number;
  /** 守夜时长（s）。 */
  watchSec: number;
  /** 营地世界已过秒数（天气周期按它轮转）。 */
  elapsedSec: number;
  /** 当前烹煮（null = 空闲）。 */
  brew: BrewState | null;
  /** 当前雪狐访客（null = 场上没有）。 */
  fox: FoxState | null;
  /** 稀有松脂库存。 */
  rosin: number;
  /** 寒橡木段库存。 */
  coldOak: number;
  /** 劈柴产出是否默认分流到建材库（切换开关）。 */
  divertToTimber: boolean;
  /** 下次雪狐出现判定的世界时间（s）。 */
  nextFoxCheckSec: number;
  /**
   * 雪狐判定计数。
   *
   * 雪狐的出现与否用**确定性伪随机**（由计数派生），不用 `Math.random()`：
   * 玩家体感上仍是「概率」，但可测、可回放，且不会出现「同一次判定里
   * 既判出现又判赠礼」这种不可复现的分支。
   */
  foxRollIndex: number;
}

/**
 * 场景层使用的最小营地接口。
 *
 * 场景（篝火 / 劈柴）只依赖这个接口，不依赖状态机实现，
 * 因此接入层可以塞一个假实现来做真机之外的联调。
 */
export interface CampStateBridge {
  /** 当前火势（0..1）。 */
  readonly fireRatio: number;
  /** 距离熄灭的秒数（禅意模式下为 `Infinity`）。 */
  readonly fireRemainingSec: number;
  /** 禅意无压模式是否开启。 */
  readonly zenMode: boolean;
  /** 单根柴的名义延寿秒数（按钮标注用）。 */
  readonly fuelExtensionSec: number;
  /** 备柴垛剩余根数（添柴按钮的可用态用）。 */
  readonly woodStack: number;
  /** 火势是否处于余烬缓燃态（HUD 文案用）。 */
  readonly ember: boolean;
  /** 添柴加火；成功返回 true。 */
  addFuel(): boolean;
  /** 把一根备柴存入建材库；成功返回 true。 */
  storeTimber(): boolean;
  /** 劈柴产出上报：成根计 1 次劈柴。 */
  reportSplit(): void;
}
