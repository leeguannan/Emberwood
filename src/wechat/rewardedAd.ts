/**
 * Emberwood（燃薪）· 克制型激励视频广告
 *
 * 产品基调决定了这个模块的形状：**广告是救急的松脂，不是打断节奏的插屏**。
 *
 * 三条硬规则（写在代码里，而不是写在文档里）：
 * 1. 绝不主动弹广告。本模块只回答「该不该显示那个小入口」，弹窗永远由玩家点击触发；
 *    连插屏（`createInterstitialAd`）都不在本模块的可达范围内。
 * 2. 只有在火势或柴垛真的快要熄灭时才开口：火势 ≤ 22%，或体力 < 24 且柴垛 ≤ 1 根。
 *    还能正常玩的时候，界面上不该出现任何广告字样。
 * 3. 奖励只在 `onClose(res)` 且 `res.isEnded === true` 时发放（基础库 ≥ 2.1.0 的
 *    硬性要求）；中途关闭、拉取失败、被打断，一律不发奖。
 *
 * 状态（每日次数、冷却、未兑现事务）持久化在 `wx.setStorageSync`，
 * 所以杀进程重进也刷不出第 6 次。
 */

import {
  AD_COOLDOWN_MS,
  AD_DAILY_LIMIT,
  AD_RETRY_DELAY_MS,
  FIRE_LOW_RATIO,
  STAMINA_LOW_THRESHOLD,
  STORAGE_KEY_AD_STATE,
  WOOD_STACK_LOW_THRESHOLD,
} from './constants.ts';
import type { PlatformClock, PlatformStorage, WxApi, WxRewardedVideoAd } from './platform.ts';
import { tryCall } from './platform.ts';

/* -------------------------------------------------------------------------- */
/* 奖励                                                                        */
/* -------------------------------------------------------------------------- */

/** 奖励类型：两种救急场景各一种。 */
export type AdRewardKind = 'relight' | 'stamina';

/** 入口文案与奖励说明（UI 直接取用，避免各处硬编码）。 */
export const AD_REWARD_COPY: Readonly<
  Record<AdRewardKind, { readonly label: string; readonly detail: string; readonly reward: string }>
> = {
  relight: {
    label: '松脂引燃',
    detail: '火势快要灭了',
    reward: '看完广告立刻复燃',
  },
  stamina: {
    label: '体力补给',
    detail: '体力见底，柴垛也空了',
    reward: '体力回满 + 护火松脂',
  },
};

/* -------------------------------------------------------------------------- */
/* 入口判定                                                                    */
/* -------------------------------------------------------------------------- */

/** 判定入口所需的游戏状态快照。 */
export interface AdEntryInput {
  /** 火势比例（0..1）。 */
  readonly fireRatio: number;
  /** 当前体力。 */
  readonly stamina: number;
  /** 柴垛存量（根）。 */
  readonly woodStack: number;
}

/** 入口判定结果。 */
export interface AdEntryDecision {
  /** 是否允许显示入口（false 时 UI 不该出现任何广告痕迹）。 */
  readonly visible: boolean;
  /** 应当触发哪一种奖励。 */
  readonly kind: AdRewardKind | null;
  /** 不可见 / 不可用的原因（只用于日志，不展示给玩家）。 */
  readonly reason:
    | 'fire-ok'
    | 'stamina-ok'
    | 'visible'
    | 'daily-limit'
    | 'cooldown'
    | 'unsupported'
    | 'busy';
}

/**
 * 判定「要不要显示那个小入口」。
 *
 * 两种场景互斥且**复燃优先**：火都要灭了还在补体力是本末倒置。
 * 同时满足时只给「松脂引燃」一个入口，界面上永远最多一个广告按钮。
 */
export function decideAdEntry(input: AdEntryInput): { readonly kind: AdRewardKind } | null {
  const fireRatio = Number.isFinite(input.fireRatio) ? input.fireRatio : 1;
  const stamina = Number.isFinite(input.stamina) ? input.stamina : STAMINA_LOW_THRESHOLD;
  const woodStack = Number.isFinite(input.woodStack) ? input.woodStack : WOOD_STACK_LOW_THRESHOLD + 1;
  if (fireRatio <= FIRE_LOW_RATIO) {
    return { kind: 'relight' };
  }
  if (stamina < STAMINA_LOW_THRESHOLD && woodStack <= WOOD_STACK_LOW_THRESHOLD) {
    return { kind: 'stamina' };
  }
  return null;
}

/* -------------------------------------------------------------------------- */
/* 持久化状态                                                                  */
/* -------------------------------------------------------------------------- */

/** 落盘的广告状态。 */
export interface RewardedAdState {
  /** 计数所属的自然日（设备本地时区 `YYYY-MM-DD`）。 */
  readonly dayKey: string;
  /** 当日已成功领奖次数。 */
  readonly used: number;
  /** 上一次广告关闭的时间（用于冷却；0 表示从未看过）。 */
  readonly lastCloseAt: number;
  /** 未兑现的事务：已弹出广告但还没拿到 onClose。 */
  readonly pending: PendingReward | null;
}

/** 未兑现事务：进程在广告播放中被杀，重进时据此决定补发还是作废。 */
export interface PendingReward {
  /** 奖励类型。 */
  readonly kind: AdRewardKind;
  /** 发起时间（用于超时作废）。 */
  readonly startedAt: number;
  /** 事务所属自然日。 */
  readonly dayKey: string;
}

/** 空状态。 */
export const EMPTY_AD_STATE: RewardedAdState = {
  dayKey: '',
  used: 0,
  lastCloseAt: 0,
  pending: null,
};

/**
 * 未兑现事务的作废时限。
 *
 * 玩家在广告播放中被杀进程时，`onClose` 永远不会来。我们不能让这个事务
 * 永久挂起（会把入口永久锁死），也不能无条件补发（等于送奖励）。
 * 取「冷却时长的 6 倍」，远超正常广告时长，正常流程不可能触发。
 */
export const PENDING_TTL_MS = AD_COOLDOWN_MS * 6;

/**
 * 归一化落盘状态：脏数据（手改存档、旧版本格式）一律降级成安全值。
 *
 * 这是**唯一**读取存档的入口，所有分支都必须走 `sanitizeAdState`。
 */
export function sanitizeAdState(raw: unknown): RewardedAdState {
  if (raw === null || typeof raw !== 'object') {
    return EMPTY_AD_STATE;
  }
  const record = raw as Record<string, unknown>;
  const used = toCount(record.used, AD_DAILY_LIMIT);
  const lastCloseAt = toTimestamp(record.lastCloseAt);
  const dayKey = typeof record.dayKey === 'string' ? record.dayKey : '';
  const pending = sanitizePending(record.pending);
  return { dayKey, used, lastCloseAt, pending };
}

function sanitizePending(raw: unknown): PendingReward | null {
  if (raw === null || typeof raw !== 'object') {
    return null;
  }
  const record = raw as Record<string, unknown>;
  const kind = record.kind === 'relight' || record.kind === 'stamina' ? record.kind : null;
  if (kind === null) {
    return null;
  }
  const startedAt = toTimestamp(record.startedAt);
  if (startedAt <= 0) {
    return null;
  }
  const dayKey = typeof record.dayKey === 'string' ? record.dayKey : '';
  return { kind, startedAt, dayKey };
}

function toCount(value: unknown, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(Math.floor(value), max);
}

function toTimestamp(value: unknown): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return 0;
  }
  return Math.min(Math.floor(value), Number.MAX_SAFE_INTEGER);
}

/**
 * 跨日重置：今天和存档里的日子不同就把计数归零。
 *
 * 注意只在**读取**时归一，不在启动时写盘——只是打开游戏不该产生写入。
 */
export function rollAdDay(state: RewardedAdState, dayKey: string): RewardedAdState {
  if (state.dayKey === dayKey) {
    return state;
  }
  return { ...state, dayKey, used: 0 };
}

/* -------------------------------------------------------------------------- */
/* 配额判定                                                                    */
/* -------------------------------------------------------------------------- */

/** 配额判定结果。 */
export interface AdQuota {
  /** 是否可以发起观看。 */
  readonly allowed: boolean;
  /** 当日剩余次数。 */
  readonly remaining: number;
  /** 距离冷却结束还剩多少毫秒（0 表示已冷却完）。 */
  readonly cooldownRemainingMs: number;
  /** 不允许的原因。 */
  readonly reason: 'ok' | 'daily-limit' | 'cooldown' | 'busy';
}

/**
 * 计算当前配额。
 *
 * `busy` 指的是「已经有一次观看在进行中」，独立于次数与冷却——
 * 玩家点得快时靠它挡住重入，而不是靠 UI 的禁用态。
 */
export function inspectQuota(
  state: RewardedAdState,
  now: number,
  busy: boolean,
): AdQuota {
  const remaining = Math.max(0, AD_DAILY_LIMIT - state.used);
  const cooldownRemainingMs =
    state.lastCloseAt > 0 ? Math.max(0, state.lastCloseAt + AD_COOLDOWN_MS - now) : 0;
  if (busy) {
    return { allowed: false, remaining, cooldownRemainingMs, reason: 'busy' };
  }
  if (remaining <= 0) {
    return { allowed: false, remaining: 0, cooldownRemainingMs, reason: 'daily-limit' };
  }
  if (cooldownRemainingMs > 0) {
    return { allowed: false, remaining, cooldownRemainingMs, reason: 'cooldown' };
  }
  return { allowed: true, remaining, cooldownRemainingMs: 0, reason: 'ok' };
}

/* -------------------------------------------------------------------------- */
/* 控制器                                                                      */
/* -------------------------------------------------------------------------- */

/** 奖励发放回调（主域把奖励真正写进游戏状态）。 */
export type AdRewardGrant = (kind: AdRewardKind) => void;

/** 控制器选项。 */
export interface RewardedAdControllerOptions {
  /** 微信 API；非微信环境传 `detectWxApi()` 的结果（null 就整层降级）。 */
  readonly api: WxApi | null;
  readonly clock: PlatformClock;
  readonly storage: PlatformStorage;
  /** 广告位 id。 */
  readonly adUnitId: string;
  /** 发奖。只有通过 `isEnded` 校验才会被调用，且每次观看至多一次。 */
  readonly onGrant: AdRewardGrant;
  /** 状态变化通知（UI 刷新入口的可用态）。 */
  readonly onStateChange?: (kind: AdRewardKind, state: AdStateView) => void;
  /** 日志。 */
  readonly onLog?: (message: string, detail?: unknown) => void;
}

/** 对外暴露的状态视图（UI 只读这个）。 */
export interface AdStateView {
  readonly usable: boolean;
  readonly remaining: number;
  readonly cooldownRemainingMs: number;
  readonly busy: boolean;
  readonly reason: AdQuota['reason'] | 'unsupported';
}

/** 控制器。 */
export interface RewardedAdController {
  /**
   * 刷新并取回「现在该不该显示入口」。
   *
   * 每次游戏状态变化（火势、体力、柴垛）都可以调，纯查询、无副作用。
   */
  evaluate(input: AdEntryInput): AdEntryDecision;
  /**
   * 玩家点了入口。
   *
   * 返回 `true` 表示广告已经开始播放（此时不要立刻发奖，等 `onClose`）。
   * 返回 `false` 表示没播起来（配额不足 / 拉取失败 / 环境不支持）。
   */
  watch(kind: AdRewardKind): Promise<boolean>;
  /** 当前配额视图。 */
  view(input: AdEntryInput): { readonly entry: AdEntryDecision; readonly state: AdStateView };
  /** 卸载：注销监听、不销毁共享实例（小游戏广告实例是全局单例）。 */
  dispose(): void;
}

/**
 * 创建控制器。
 *
 * 广告实例是**全局单例**，所以控制器本身应当全局只建一个；
 * 但即便被重复创建，`dispose` 也只解绑自己的监听，不会互相破坏。
 */
export function createRewardedAdController(options: RewardedAdControllerOptions): RewardedAdController {
  const { api, clock, storage } = options;
  const log = options.onLog ?? ((): void => undefined);

  let state = rollAdDay(sanitizeAdState(safeRead(storage)), clock.localDayKey(clock.now()));
  let busy = false;
  let disposed = false;
  // 本次观看的兑现状态：只有 onClose(isEnded) 会把它置为已兑现。
  let activeKind: AdRewardKind | null = null;

  const ad = createAdInstance(api, options.adUnitId, log);

  const view = (): AdStateView => {
    if (ad === null) {
      return {
        usable: false,
        remaining: 0,
        cooldownRemainingMs: 0,
        busy: false,
        reason: 'unsupported',
      };
    }
    const quota = inspectQuota(state, clock.now(), busy);
    return {
      usable: quota.allowed,
      remaining: quota.remaining,
      cooldownRemainingMs: quota.cooldownRemainingMs,
      busy,
      reason: quota.reason,
    };
  };

  const evaluate = (input: AdEntryInput): AdEntryDecision => {
    if (disposed) {
      return { visible: false, kind: null, reason: 'unsupported' };
    }
    const need = decideAdEntry(input);
    if (need === null) {
      // 不需要救急：此时无论配额如何都不该出现入口。
      // （decideAdEntry 已保证：走到这里说明火势正常，体力/柴垛也够用。）
      return { visible: false, kind: null, reason: 'fire-ok' };
    }
    if (ad === null) {
      return { visible: false, kind: null, reason: 'unsupported' };
    }
    const quota = inspectQuota(state, clock.now(), busy);
    if (!quota.allowed) {
      return {
        visible: false,
        kind: null,
        reason: quota.reason === 'ok' ? 'busy' : quota.reason,
      };
    }
    return { visible: true, kind: need.kind, reason: 'visible' };
  };

  const notify = (kind: AdRewardKind): void => {
    options.onStateChange?.(kind, view());
  };

  /** 把状态写盘。写盘失败不影响内存态（玩家还能继续玩，只是跨进程会丢）。 */
  const persist = (next: RewardedAdState): void => {
    state = next;
    const ok = tryCall(() => storage.set(STORAGE_KEY_AD_STATE, next));
    if (ok === false) {
      log('ad state persist failed', next);
    }
  };

  /**
   * 结算一次观看。
   *
   * `ended === true` 才发奖并计数；否则**不计数**（玩家不该为一次失败观看付出次数），
   * 但**照样记冷却**——否则「点开→立刻关闭」可以无限重试刷屏。
   */
  const settle = (kind: AdRewardKind, ended: boolean): void => {
    const now = clock.now();
    const today = clock.localDayKey(now);
    const base = rollAdDay(state, today);

    if (!ended) {
      // 中途关闭：不计数、不发奖，但落一次冷却，逼玩家回到劈柴节奏里。
      persist({ ...base, lastCloseAt: now, pending: null });
      log('ad closed before end', { kind });
      return;
    }

    const used = Math.min(AD_DAILY_LIMIT, base.used + 1);
    // 先持久化再发奖：宁可「存档记了但回调抛错」，也不接受「奖励发了但存档没记」。
    persist({ ...base, used, lastCloseAt: now, pending: null });
    try {
      options.onGrant(kind);
    } catch (error) {
      log('ad grant threw', error);
    }
  };

  const watch = async (kind: AdRewardKind): Promise<boolean> => {
    if (disposed || ad === null) {
      return false;
    }
    const now = clock.now();
    state = rollAdDay(state, clock.localDayKey(now));
    const quota = inspectQuota(state, now, busy);
    if (!quota.allowed) {
      log('ad watch rejected', quota.reason);
      return false;
    }
    busy = true;
    activeKind = kind;
    // 先落未兑现事务：进程若死在广告里，重进时能识别出「有过一次未结观看」。
    persist({
      ...state,
      pending: { kind, startedAt: now, dayKey: clock.localDayKey(now) },
    });

    const started = await requestShow(ad, clock, log);
    if (!started) {
      busy = false;
      activeKind = null;
      // 没播起来就撤销事务，别让玩家白丢一次配额之外的等待。
      persist({ ...state, pending: null });
    }
    return started;
  };

  // onClose 是唯一的发奖入口。
  ad?.onClose((result) => {
    if (disposed) {
      return;
    }
    const kind = activeKind;
    busy = false;
    activeKind = null;
    if (kind === null) {
      // 没有在途事务（例如幽灵回调 / 重复注册）：不发奖，只清状态。
      log('ad close without active watch');
      return;
    }
    // 基础库 < 2.1.0 的 res 可能为 undefined，此时**视为未看完**（从严）。
    const ended = result !== undefined && result.isEnded === true;
    settle(kind, ended);
    notify(kind);
  });

  ad?.onError((error) => {
    if (disposed) {
      return;
    }
    // 拉取/播放失败：不发奖、不计数，但释放 busy 才能让玩家再点一次。
    busy = false;
    const kind = activeKind;
    activeKind = null;
    if (kind !== null) {
      persist({ ...state, pending: null });
    }
    log('ad error', error);
  });

  return {
    evaluate,
    watch,
    view(input) {
      return { entry: evaluate(input), state: view() };
    },
    dispose() {
      disposed = true;
      busy = false;
      activeKind = null;
      // 小游戏广告实例是全局单例，销毁会让后续 createRewardedVideoAd 拿到空壳，
      // 所以只解除自己的引用，不调 destroy()。
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 广告实例                                                                    */
/* -------------------------------------------------------------------------- */

/** 创建广告实例；能力缺失或创建抛错时返回 null（整层降级，不崩游戏）。 */
function createAdInstance(
  api: WxApi | null,
  adUnitId: string,
  log: (message: string, detail?: unknown) => void,
): WxRewardedVideoAd | null {
  if (api === null || adUnitId.length === 0) {
    return null;
  }
  const create = api.createRewardedVideoAd;
  if (create === undefined) {
    return null;
  }
  const ad = tryCall(() => create.call(api, { adUnitId, disableFallbackSharePage: true }));
  if (ad === null) {
    log('createRewardedVideoAd failed', { adUnitId });
  }
  return ad;
}

/**
 * 让广告真正出现在屏幕上。
 *
 * 微信的 `show()` 在广告尚未拉取完成时会 reject，官方推荐此时先 `load()` 再重试一次。
 * 这里把「先 show、失败再 load+show、仍失败就等一个退避再试」封成一条路径，
 * 避免上层各自写重试逻辑。**全程不主动调用**，只有玩家点入口才会走到这里。
 */
async function requestShow(
  ad: WxRewardedVideoAd,
  clock: PlatformClock,
  log: (message: string, detail?: unknown) => void,
): Promise<boolean> {
  const first = await tryShow(ad);
  if (first) {
    return true;
  }
  const loaded = await tryLoad(ad);
  if (!loaded) {
    log('ad load failed');
    return false;
  }
  if (await tryShow(ad)) {
    return true;
  }
  // 最后一次机会：等一个退避再 show。仍然是失败就放弃，不发奖。
  await delay(clock, AD_RETRY_DELAY_MS);
  const last = await tryShow(ad);
  if (!last) {
    log('ad show failed after retry');
  }
  return last;
}

async function tryShow(ad: WxRewardedVideoAd): Promise<boolean> {
  try {
    await ad.show();
    return true;
  } catch {
    return false;
  }
}

async function tryLoad(ad: WxRewardedVideoAd): Promise<boolean> {
  try {
    await ad.load();
    return true;
  } catch {
    return false;
  }
}

/** 经注入时钟等待，避免业务层直接摸全局定时器（测试里可立即推进）。 */
function delay(clock: PlatformClock, ms: number): Promise<void> {
  return new Promise((resolve) => {
    clock.setTimeout(() => {
      resolve();
    }, Math.max(0, ms));
  });
}

/* -------------------------------------------------------------------------- */
/* 存储读取                                                                    */
/* -------------------------------------------------------------------------- */

function safeRead(storage: PlatformStorage): unknown {
  return tryCall(() => storage.get(STORAGE_KEY_AD_STATE)) ?? null;
}
