/**
 * Emberwood（燃薪）· 激励视频广告单元测试
 *
 * 这一层的验收点只有一条最重要：**没看完不能发奖**。
 * 其余是克制型设计：每日 5 次、35 秒冷却、两个入口互斥。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  AD_REWARD_COPY,
  EMPTY_AD_STATE,
  createRewardedAdController,
  decideAdEntry,
  inspectQuota,
  rollAdDay,
  sanitizeAdState,
} from './rewardedAd.ts';
import type { AdRewardKind, RewardedAdController } from './rewardedAd.ts';
import { createMemoryStorage } from './platform.ts';
import type { PlatformClock, WxApi, WxRewardedVideoAd } from './platform.ts';
import {
  AD_COOLDOWN_MS,
  AD_DAILY_LIMIT,
  AD_RETRY_DELAY_MS,
  STORAGE_KEY_AD_STATE,
  FIRE_LOW_RATIO,
  STAMINA_LOW_THRESHOLD,
  WOOD_STACK_LOW_THRESHOLD,
} from './constants.ts';

/* -------------------------------------------------------------------------- */
/* 测试替身                                                                    */
/* -------------------------------------------------------------------------- */

/** 假时钟：时间与定时器都由测试推进。 */
class FakeClock implements PlatformClock {
  private current = new Date(2026, 11, 6, 20, 0, 0).getTime();
  private nextHandle = 1;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  now(): number {
    return this.current;
  }

  setTimeout(callback: () => void, delayMs: number): number {
    const handle = this.nextHandle++;
    this.timers.set(handle, { at: this.current + Math.max(0, delayMs), callback });
    return handle;
  }

  clearTimeout(handle: number): void {
    this.timers.delete(handle);
  }

  localDayKey(timestampMs: number): string {
    const date = new Date(timestampMs);
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  }

  advance(ms: number): void {
    this.current += Math.max(0, ms);
    for (const [handle, timer] of [...this.timers.entries()]) {
      if (timer.at <= this.current) {
        this.timers.delete(handle);
        timer.callback();
      }
    }
  }

  /** 前进一天（跨日）。 */
  advanceDay(): void {
    this.advance(24 * 3600 * 1000);
  }
}

/** 假激励视频：可配置每次 show 的结果与 onClose 的 isEnded。 */
class FakeAd {
  /** 每次 show() 是否成功（false 表示走 reject 分支）。 */
  showResults: boolean[] = [true];
  /** 默认回给 onClose 的 isEnded；undefined 模拟 res 缺失。 */
  defaultEnded: boolean | undefined = true;
  /** 是否已经 load 过。 */
  loaded = false;
  showCount = 0;
  loadCount = 0;
  private closeHandler: ((result?: { isEnded: boolean } | undefined) => void) | null = null;

  readonly instance: WxRewardedVideoAd = {
    load: () => {
      this.loadCount += 1;
      this.loaded = true;
      return Promise.resolve();
    },
    show: () => {
      this.showCount += 1;
      const index = this.showCount - 1;
      const ok = this.showResults[Math.min(index, this.showResults.length - 1)] ?? true;
      if (!ok) {
        this.loaded = false;
        return Promise.reject(new Error('no fill'));
      }
      return Promise.resolve();
    },
    onClose: (handler) => {
      this.closeHandler = handler;
    },
    onError: () => undefined,
    onLoad: () => undefined,
    offClose: () => undefined,
  };

  /**
   * 模拟玩家点了关闭。
   *
   * 注意不能用默认参数表达「res 缺失」—— JS 的默认参数会把 undefined 也替换掉，
   * 因此「基础库 < 2.1.0 不给 res」必须另走 `emitCloseWithoutResult`。
   */
  emitClose(isEnded: boolean): void {
    const handler = this.closeHandler;
    if (handler === null) {
      return;
    }
    handler({ isEnded });
  }

  /** 模拟基础库 < 2.1.0：onClose 完全收不到 res 参数。 */
  emitCloseWithoutResult(): void {
    const handler = this.closeHandler;
    if (handler === null) {
      return;
    }
    handler(undefined);
  }
}

/** 造一个带假时钟 / 假 ad / 内存存储的控制器，并记录发奖。 */
function makeController(
  ad: FakeAd,
  clock: FakeClock,
  storageSeed?: Record<string, unknown>,
): { controller: RewardedAdController; storage: ReturnType<typeof createMemoryStorage>; grants: AdRewardKind[] } {
  const storage = createMemoryStorage(storageSeed ?? {});
  const grants: AdRewardKind[] = [];
  const api: WxApi = {
    createRewardedVideoAd: () => ad.instance,
  };
  const controller = createRewardedAdController({
    api,
    clock,
    storage,
    adUnitId: 'adunit-test',
    onGrant: (kind) => {
      grants.push(kind);
    },
  });
  return { controller, storage, grants };
}

/** 让微任务跑完（show 的 Promise 链）。 */
async function settle(rounds = 12): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

/**
 * 一路推进 `requestShow` 的 Promise 链直到它落地。
 *
 * 链里有 `await show()` → `catch` → `await load()` → `await show()` → `delay(3s)`，
 * 每层都是一次微任务，加上退避定时器必须由假时钟触发，所以要用
 * 「多轮微任务 + 推进时钟」交替进行，不能只 settle 一次。
 */
async function runShow(pending: Promise<boolean>, clock: FakeClock): Promise<boolean> {
  for (let index = 0; index < 6; index += 1) {
    await settle(16);
    clock.advance(AD_RETRY_DELAY_MS);
  }
  return pending;
}

/* -------------------------------------------------------------------------- */
/* 入口判定                                                                    */
/* -------------------------------------------------------------------------- */

test('decideAdEntry：火势偏高且体力充足时不给入口', () => {
  assert.equal(decideAdEntry({ fireRatio: 0.8, stamina: 100, woodStack: 10 }), null);
});

test('decideAdEntry：火势恰好 22% 就算低（边界含等号）', () => {
  const decision = decideAdEntry({ fireRatio: FIRE_LOW_RATIO, stamina: 100, woodStack: 10 });
  assert.ok(decision !== null);
  assert.equal(decision.kind, 'relight');
});

test('decideAdEntry：火势 23% 不算低', () => {
  assert.equal(decideAdEntry({ fireRatio: 0.23, stamina: 100, woodStack: 10 }), null);
});

test('decideAdEntry：体力 24 不算低（阈值是严格小于）', () => {
  assert.equal(
    decideAdEntry({ fireRatio: 0.9, stamina: STAMINA_LOW_THRESHOLD, woodStack: WOOD_STACK_LOW_THRESHOLD }),
    null,
  );
});

test('decideAdEntry：体力 23 但柴垛 2 根时不给入口（必须两者同时成立）', () => {
  assert.equal(
    decideAdEntry({ fireRatio: 0.9, stamina: STAMINA_LOW_THRESHOLD - 1, woodStack: 2 }),
    null,
  );
});

test('decideAdEntry：体力 23 且柴垛 1 根时给体力补给入口', () => {
  const decision = decideAdEntry({
    fireRatio: 0.9,
    stamina: STAMINA_LOW_THRESHOLD - 1,
    woodStack: WOOD_STACK_LOW_THRESHOLD,
  });
  assert.ok(decision !== null);
  assert.equal(decision.kind, 'stamina');
});

test('decideAdEntry：两个条件同时满足时优先复燃（界面只留一个入口）', () => {
  const decision = decideAdEntry({ fireRatio: 0.05, stamina: 0, woodStack: 0 });
  assert.ok(decision !== null);
  assert.equal(decision.kind, 'relight');
});

test('decideAdEntry：脏输入（NaN / 负）不触发入口', () => {
  assert.equal(decideAdEntry({ fireRatio: Number.NaN, stamina: 100, woodStack: 10 }), null);
  assert.equal(decideAdEntry({ fireRatio: 0.9, stamina: Number.NaN, woodStack: 1 }), null);
});

test('AD_REWARD_COPY：两种奖励都有可展示的文案', () => {
  for (const kind of ['relight', 'stamina'] as const) {
    const copy = AD_REWARD_COPY[kind];
    assert.ok(copy.label.length > 0, `${kind} 缺少标题`);
    assert.ok(copy.detail.length > 0, `${kind} 缺少触发说明`);
    assert.ok(copy.reward.length > 0, `${kind} 缺少奖励说明`);
  }
  // 需求原文：体力那条是「体力回满 + 护火松脂」。
  assert.equal(AD_REWARD_COPY.stamina.reward, '体力回满 + 护火松脂');
});

/* -------------------------------------------------------------------------- */
/* 存档消毒                                                                    */
/* -------------------------------------------------------------------------- */

test('sanitizeAdState：损坏存档退回空状态', () => {
  assert.deepEqual(sanitizeAdState(null), EMPTY_AD_STATE);
  assert.deepEqual(sanitizeAdState('junk'), EMPTY_AD_STATE);
  assert.equal(sanitizeAdState({ used: -3, lastCloseAt: Number.NaN }).used, 0);
});

test('sanitizeAdState：used 超过每日上限时被截断', () => {
  assert.equal(sanitizeAdState({ used: 99, dayKey: 'x', lastCloseAt: 0 }).used, AD_DAILY_LIMIT);
});

test('rollAdDay：跨日重置当日次数', () => {
  const old = { dayKey: '1999-1-1', used: 5, lastCloseAt: 1_000, pending: null };
  const rolled = rollAdDay(old, '2026-12-6');
  assert.equal(rolled.used, 0);
  assert.equal(rolled.dayKey, '2026-12-6');
  // lastCloseAt 原样保留：35 秒冷却早已过去，跨日时它不产生任何限制，
  // 保留下来的好处是不用额外判断「跨日是否要清冷却」。
  assert.equal(rolled.lastCloseAt, 1_000);
  assert.ok(rolled.lastCloseAt + AD_COOLDOWN_MS < Date.now());
});

test('rollAdDay：同一天原样返回', () => {
  const state = { dayKey: '2026-12-6', used: 2, lastCloseAt: 1_000, pending: null };
  assert.deepEqual(rollAdDay(state, '2026-12-6'), state);
});

/* -------------------------------------------------------------------------- */
/* 配额                                                                        */
/* -------------------------------------------------------------------------- */

test('inspectQuota：满额时为 daily-limit', () => {
  const quota = inspectQuota(
    { dayKey: 'd', used: AD_DAILY_LIMIT, lastCloseAt: 0, pending: null },
    1_000,
    false,
  );
  assert.equal(quota.allowed, false);
  assert.equal(quota.reason, 'daily-limit');
  assert.equal(quota.remaining, 0);
});

test('inspectQuota：冷却未过时给剩余毫秒', () => {
  const quota = inspectQuota({ dayKey: 'd', used: 1, lastCloseAt: 10_000, pending: null }, 20_000, false);
  assert.equal(quota.allowed, false);
  assert.equal(quota.reason, 'cooldown');
  // 10s 已过，还差 25s。
  assert.equal(quota.cooldownRemainingMs, AD_COOLDOWN_MS - 10_000);
});

test('inspectQuota：冷却刚好结束时放行', () => {
  const quota = inspectQuota(
    { dayKey: 'd', used: 1, lastCloseAt: 10_000, pending: null },
    10_000 + AD_COOLDOWN_MS,
    false,
  );
  assert.equal(quota.allowed, true);
  assert.equal(quota.reason, 'ok');
});

test('inspectQuota：正在播放时为 busy', () => {
  assert.equal(inspectQuota(EMPTY_AD_STATE, 1_000, true).reason, 'busy');
});

/* -------------------------------------------------------------------------- */
/* 控制器：核心是「没看完不发奖」                                              */
/* -------------------------------------------------------------------------- */

test('watch：完整看完（isEnded=true）才发奖', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller, grants } = makeController(ad, clock);

  const started = await controller.watch('relight');
  assert.equal(started, true);
  assert.deepEqual(grants, [], '播放开始时绝不能先发奖');

  ad.emitClose(true);
  await settle();
  assert.deepEqual(grants, ['relight']);
});

test('watch：中途关闭（isEnded=false）不发奖，但计入冷却', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller, storage, grants } = makeController(ad, clock);

  await controller.watch('relight');
  ad.emitClose(false);
  await settle();
  assert.deepEqual(grants, []);

  // 没看完不给次数，但冷却要记 —— 否则可以靠「秒关」反复刷入口。
  const saved = storage.get(STORAGE_KEY_AD_STATE) as { used: number; lastCloseAt: number };
  assert.equal(saved.used, 0);
  assert.ok(saved.lastCloseAt > 0);

  // 立刻再点：冷却拦住。
  const again = await controller.watch('relight');
  assert.equal(again, false);
  const decision = controller.evaluate({ fireRatio: 0.1, stamina: 100, woodStack: 10 });
  assert.equal(decision.reason, 'cooldown');
});

test('watch：res 为 undefined（基础库 < 2.1.0）按「没看完」处理', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller, grants } = makeController(ad, clock);

  await controller.watch('stamina');
  ad.emitCloseWithoutResult();
  await settle();
  // 从严：宁可玩家找客服，也不能白送奖励。
  assert.deepEqual(grants, []);
});

test('watch：res.isEnded 为 truthy 非布尔值也不算看完', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller, grants } = makeController(ad, clock);
  // 某些渠道魔改环境会回 1 / 'true'；实现只认严格 === true。
  const trickyEnded = 1 as unknown as boolean;

  await controller.watch('relight');
  ad.emitClose(trickyEnded);
  await settle();
  assert.deepEqual(grants, []);
});

test('watch：发奖前已持久化（杀进程不丢奖励）', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller, storage } = makeController(ad, clock);

  await controller.watch('stamina');
  ad.emitClose(true);
  await settle();

  const saved = storage.get(STORAGE_KEY_AD_STATE) as { used: number; pending: unknown; lastCloseAt: number };
  assert.equal(saved.used, 1);
  assert.equal(saved.pending, null);
});

test('watch：每日第 5 次之后拒绝', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller, grants } = makeController(ad, clock);

  for (let index = 0; index < AD_DAILY_LIMIT; index += 1) {
    const started = await controller.watch('relight');
    assert.equal(started, true, `第 ${index + 1} 次应放行`);
    ad.emitClose(true);
    await settle();
    clock.advance(AD_COOLDOWN_MS + 1);
  }
  assert.equal(grants.length, AD_DAILY_LIMIT);

  const blocked = await controller.watch('relight');
  assert.equal(blocked, false);
  assert.equal(
    controller.evaluate({ fireRatio: 0.05, stamina: 100, woodStack: 10 }).reason,
    'daily-limit',
  );
  assert.equal(grants.length, AD_DAILY_LIMIT, '超限后不能再发一次奖');
});

test('watch：35 秒冷却内拒绝，冷却后放行', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller } = makeController(ad, clock);

  await controller.watch('relight');
  ad.emitClose(true);
  await settle();

  // 第 34 秒仍被拦。
  clock.advance(AD_COOLDOWN_MS - 1_000);
  assert.equal(await controller.watch('relight'), false);

  // 满 35 秒放行。
  clock.advance(1_000);
  assert.equal(await controller.watch('relight'), true);
});

test('watch：跨日重置每日次数', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const storage = createMemoryStorage({
    [STORAGE_KEY_AD_STATE]: {
      dayKey: '1999-1-1',
      used: AD_DAILY_LIMIT,
      lastCloseAt: 0,
      pending: null,
    },
  });
  const grants: AdRewardKind[] = [];
  const controller = createRewardedAdController({
    api: { createRewardedVideoAd: () => ad.instance },
    clock,
    storage,
    adUnitId: 'adunit-test',
    onGrant: (kind) => grants.push(kind),
  });

  assert.equal(await controller.watch('relight'), true);
  ad.emitClose(true);
  await settle();
  assert.deepEqual(grants, ['relight']);
});

test('watch：播放中重复调用返回 false（不叠播）', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller } = makeController(ad, clock);

  await controller.watch('relight');
  assert.equal(await controller.watch('relight'), false);
  assert.equal(
    controller.evaluate({ fireRatio: 0.05, stamina: 100, woodStack: 10 }).reason,
    'busy',
  );
  assert.equal(ad.showCount, 1, '不能真的再 show 一次');
});

test('watch：show 一直失败时返回 false，且不计数、不发奖', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  ad.showResults = [false, false, false, false];
  const { controller, grants, storage } = makeController(ad, clock);

  const started = await runShow(controller.watch('relight'), clock);
  assert.equal(started, false);
  assert.deepEqual(grants, []);
  const saved = storage.get(STORAGE_KEY_AD_STATE) as { used: number; pending: unknown; lastCloseAt: number };
  assert.equal(saved.used, 0);
  assert.equal(saved.pending, null, '失败后必须撤销未兑现事务');
  // 失败不落冷却，玩家可以马上再点（避免「网络抖一下就锁 35 秒」）。
  assert.equal(saved.lastCloseAt, 0);
});

test('watch：首次 show 失败会先 load 再重试成功', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  ad.showResults = [false, true];
  const { controller } = makeController(ad, clock);

  assert.equal(await controller.watch('relight'), true);
  assert.ok(ad.loadCount >= 1, '失败后应先 load');
  assert.equal(ad.showCount, 2);
});

test('evaluate：火势 ≤22% 时可见，文案指向复燃', () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller } = makeController(ad, clock);

  const decision = controller.evaluate({ fireRatio: 0.1, stamina: 100, woodStack: 10 });
  assert.equal(decision.visible, true);
  assert.equal(decision.kind, 'relight');
  assert.equal(decision.reason, 'visible');
});

test('evaluate：火势正常且体力柴垛都够时不可见', () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller } = makeController(ad, clock);

  const decision = controller.evaluate({ fireRatio: 0.9, stamina: 100, woodStack: 10 });
  assert.equal(decision.visible, false);
  assert.equal(decision.kind, null);
  assert.equal(decision.reason, 'fire-ok');
});

test('evaluate：非微信环境（无 createRewardedVideoAd）恒不可见', () => {
  const clock = new FakeClock();
  const controller = createRewardedAdController({
    api: null,
    clock,
    storage: createMemoryStorage(),
    adUnitId: 'adunit-test',
    onGrant: () => undefined,
  });

  const decision = controller.evaluate({ fireRatio: 0.01, stamina: 0, woodStack: 0 });
  assert.equal(decision.visible, false);
  assert.equal(decision.reason, 'unsupported');
  assert.equal(controller.view({ fireRatio: 0.01, stamina: 0, woodStack: 0 }).state.usable, false);
});

test('广告位 id 为空时整层降级，不会拿空 id 去创建实例', () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  let created = 0;
  const controller = createRewardedAdController({
    api: {
      createRewardedVideoAd: () => {
        created += 1;
        return ad.instance;
      },
    },
    clock,
    storage: createMemoryStorage(),
    adUnitId: '',
    onGrant: () => undefined,
  });

  const decision = controller.evaluate({ fireRatio: 0.01, stamina: 0, woodStack: 0 });
  assert.equal(decision.visible, false);
  assert.equal(decision.reason, 'unsupported');
  assert.equal(created, 0, '空广告位 id 不该创建实例');
});

test('view：一次取回入口判定与配额视图', () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller } = makeController(ad, clock);

  const snapshot = controller.view({ fireRatio: 0.1, stamina: 100, woodStack: 10 });
  assert.equal(snapshot.entry.visible, true);
  assert.equal(snapshot.state.usable, true);
  assert.equal(snapshot.state.remaining, AD_DAILY_LIMIT);
  assert.equal(snapshot.state.reason, 'ok');
});

test('dispose：之后不再接受 watch', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const { controller } = makeController(ad, clock);

  controller.dispose();
  assert.equal(await controller.watch('relight'), false);
  assert.equal(controller.evaluate({ fireRatio: 0.01, stamina: 0, woodStack: 0 }).visible, false);
});

test('onStateChange：看完后回调一次配额视图', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const seen: number[] = [];
  const controller = createRewardedAdController({
    api: { createRewardedVideoAd: () => ad.instance },
    clock,
    storage: createMemoryStorage(),
    adUnitId: 'adunit-test',
    onGrant: () => undefined,
    onStateChange: (_kind, state) => seen.push(state.remaining),
  });

  await controller.watch('relight');
  ad.emitClose(true);
  await settle();
  assert.deepEqual(seen, [AD_DAILY_LIMIT - 1]);
});

test('onGrant 抛错不影响状态持久化（存档优先）', async () => {
  const clock = new FakeClock();
  const ad = new FakeAd();
  const storage = createMemoryStorage();
  const controller = createRewardedAdController({
    api: { createRewardedVideoAd: () => ad.instance },
    clock,
    storage,
    adUnitId: 'adunit-test',
    onGrant: () => {
      throw new Error('游戏状态写不进去');
    },
  });

  await controller.watch('relight');
  ad.emitClose(true);
  await settle();
  const saved = storage.get(STORAGE_KEY_AD_STATE) as { used: number };
  assert.equal(saved.used, 1);
  assert.equal(controller.view({ fireRatio: 0.1, stamina: 100, woodStack: 10 }).state.remaining, AD_DAILY_LIMIT - 1);
});
