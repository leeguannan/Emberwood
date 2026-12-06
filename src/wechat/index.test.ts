/**
 * Emberwood（燃薪）· 适配层门面单元测试
 *
 * 门面的价值只有一个：**让上层不写环境判断**。所以测试的重点不是各子系统
 * 的内部细节（那些在各自的测试里），而是「非微信环境里每一条路都安全降级」
 * 与「四个子系统被正确串起来」。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  createSocialLayer,
  entryFor,
  rewardCopyOf,
  shouldOfferReward,
} from './index.ts';
import type { OverlayCanvas } from './index.ts';
import { createMemoryStorage } from './platform.ts';
import type { PlatformClock, Viewport } from './platform.ts';
import { AD_DAILY_LIMIT } from './constants.ts';
import { AD_REWARD_COPY } from './rewardedAd.ts';
import type { AdEntryInput } from './rewardedAd.ts';

/* -------------------------------------------------------------------------- */
/* 测试替身                                                                    */
/* -------------------------------------------------------------------------- */

/** 假时钟（门面测试只需要能推进冷却）。 */
class FakeClock implements PlatformClock {
  private current = 1_000_000;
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
    for (const [handle, timer] of [...this.timers]) {
      if (timer.at <= this.current) {
        this.timers.delete(handle);
        timer.callback();
      }
    }
  }
}

/** 假叠层上下文。 */
class FakeOverlayCtx {
  globalAlpha = 1;
  globalCompositeOperation = '';
  readonly draws: number[] = [];

  clearRect(): void {
    return;
  }

  drawImage(): void {
    this.draws.push(this.draws.length + 1);
  }
}

/** 造一张叠层画布。 */
function makeOverlay(): { canvas: OverlayCanvas; ctx: FakeOverlayCtx } {
  const ctx = new FakeOverlayCtx();
  const canvas: OverlayCanvas = {
    width: 750,
    height: 1334,
    getContext: (contextId) => (contextId === '2d' ? (ctx as never) : null),
  };
  return { canvas, ctx };
}

const VIEWPORT: Viewport = { width: 375, height: 667, pixelRatio: 2 };

/** 建一个非微信环境的门面（Web 端 / 单测就是这个形态）。 */
function makeWebLayer(overrides: Record<string, unknown> = {}) {
  const clock = new FakeClock();
  const storage = createMemoryStorage();
  const rewards: unknown[] = [];
  const layer = createSocialLayer({
    api: null,
    viewport: VIEWPORT,
    clock,
    storage,
    onReward: (kind) => rewards.push(kind),
    ...overrides,
  });
  return { layer, clock, storage, rewards };
}

/* -------------------------------------------------------------------------- */
/* 降级：非微信环境                                                             */
/* -------------------------------------------------------------------------- */

test('非微信环境：创建不崩，四个子系统都在', () => {
  const { layer } = makeWebLayer();
  assert.equal(typeof layer.cloud.report, 'function');
  assert.equal(typeof layer.panel.open, 'function');
  assert.equal(typeof layer.ad.evaluate, 'function');
  assert.equal(typeof layer.share.share, 'function');
  layer.dispose();
});

test('非微信环境：好友榜标记为不可用（上层据此置灰按钮）', () => {
  const { layer } = makeWebLayer();
  assert.equal(layer.isPanelAvailable, false);
  layer.dispose();
});

test('非微信环境：打开好友榜返回 false，不假装成功', () => {
  const { layer } = makeWebLayer();
  assert.equal(layer.panel.open(), false);
  layer.dispose();
});

test('非微信环境：上报落到本地存储、不抛错（Web 端也能留档）', async () => {
  const { layer, storage } = makeWebLayer();
  // report 会走 3 秒节流窗口，直接 await 会被窗口挂住；
  // 快照在 report 内部就已同步落盘，所以先断言落盘、再用 flush 收掉窗口。
  const pending = layer.cloud.report(3600, 12);
  // 快照必须留下，否则下次进游戏就丢了最高纪录。
  const snapshot = storage.get('ranxin.cloud.snapshot');
  assert.ok(snapshot !== null && snapshot !== undefined, '快照没落盘');

  const result = await layer.flush().then(() => pending);
  assert.equal(result.ok, false);
  layer.dispose();
});

test('非微信环境：分享返回失败而不抛错', async () => {
  const { layer } = makeWebLayer();
  const result = await layer.share.share({ bestSec: 3600, splits: 12, stage: 'campfire' });
  assert.equal(result.ok, false);
  layer.dispose();
});

test('非微信环境：广告入口永远不可见（不诱导玩家点无效按钮）', () => {
  const { layer } = makeWebLayer();
  const decision = layer.ad.evaluate({ fireRatio: 0.1, stamina: 5, woodStack: 0 });
  assert.equal(decision.visible, false);
  layer.dispose();
});

test('非微信环境：触控与渲染都不吃事件（劈柴照常）', () => {
  const { layer } = makeWebLayer();
  assert.equal(layer.render(), false);
  assert.equal(layer.touchStart(10, 10), false);
  assert.equal(layer.touchEnd(10, 10), false);
  layer.dispose();
});

test('report 在非微信环境也不抛错（顺序执行不阻塞上层）', async () => {
  const { layer } = makeWebLayer();
  // 门面的 report 自己会等节流窗口，这里显式推进时钟，验证它最终会落地。
  const pending = layer.report(3600, 12);
  await layer.flush();
  await pending;
  layer.dispose();
});

/* -------------------------------------------------------------------------- */
/* 装配：叠层 + 开放域                                                          */
/* -------------------------------------------------------------------------- */

test('有叠层画布与开放域时，好友榜标记为可用', () => {
  const { canvas } = makeOverlay();
  const clock = new FakeClock();
  const layer = createSocialLayer({
    api: {
      getOpenDataContext: () => ({
        canvas: { width: 750, height: 1334, getContext: () => null },
        postMessage: () => undefined,
      }),
    },
    viewport: VIEWPORT,
    clock,
    storage: createMemoryStorage(),
    overlayCanvas: canvas,
    onReward: () => undefined,
  });

  assert.equal(layer.isPanelAvailable, true);
  layer.dispose();
});

test('只有叠层但没有开放域时仍不可用（缺一不可）', () => {
  const { canvas } = makeOverlay();
  const layer = createSocialLayer({
    api: {},
    viewport: VIEWPORT,
    clock: new FakeClock(),
    storage: createMemoryStorage(),
    overlayCanvas: canvas,
    onReward: () => undefined,
  });
  assert.equal(layer.isPanelAvailable, false);
  layer.dispose();
});

test('打开好友榜后触控被面板吃掉，关闭后归还给劈柴', async () => {
  const { canvas, ctx } = makeOverlay();
  const clock = new FakeClock();
  const layer = createSocialLayer({
    api: {
      getOpenDataContext: () => ({
        canvas: { width: 750, height: 1334, getContext: () => null },
        postMessage: () => undefined,
      }),
    },
    viewport: VIEWPORT,
    clock,
    storage: createMemoryStorage(),
    overlayCanvas: canvas,
    onReward: () => undefined,
  });

  assert.equal(layer.panel.open(), true);
  assert.equal(layer.render(), true);
  assert.ok(ctx.draws.length >= 1, '应当把 sharedCanvas 贴到叠层');
  assert.equal(layer.touchStart(100, 100), true);
  assert.equal(layer.touchEnd(100, 100), true);

  // 点面板外关闭。
  layer.panel.close();
  clock.advance(1_000);
  layer.render();
  assert.equal(layer.touchStart(100, 100), false, '关闭后不该再吃事件');
  layer.dispose();
});

test('resize 会透传给面板（旋屏后命中不失灵）', () => {
  const { canvas } = makeOverlay();
  const posted: unknown[] = [];
  const layer = createSocialLayer({
    api: {
      getOpenDataContext: () => ({
        canvas: { width: 750, height: 1334, getContext: () => null },
        postMessage: (message: unknown) => posted.push(message),
      }),
    },
    viewport: VIEWPORT,
    clock: new FakeClock(),
    storage: createMemoryStorage(),
    overlayCanvas: canvas,
    onReward: () => undefined,
  });

  layer.panel.open();
  layer.resize({ width: 667, height: 375, pixelRatio: 2 });
  assert.ok(
    posted.some((message) => (message as { type?: string }).type === 'ranxin:rank:layout'),
    '应当发出 layout 消息',
  );
  layer.dispose();
});

/* -------------------------------------------------------------------------- */
/* 激励广告门面                                                                 */
/* -------------------------------------------------------------------------- */

test('没有 adUnitId 时广告位不创建实例，入口恒不可见', () => {
  const { layer } = makeWebLayer();
  const decision = layer.ad.evaluate({ fireRatio: 0.05, stamina: 1, woodStack: 0 });
  assert.equal(decision.visible, false);
  assert.equal(decision.reason, 'unsupported');
  layer.dispose();
});

/** 造一个带广告位的假环境。 */
function makeAdLayer(options: { adUnitId?: string } = {}) {
  const clock = new FakeClock();
  const storage = createMemoryStorage();
  const rewards: unknown[] = [];
  const closers: ((result?: { isEnded?: boolean }) => void)[] = [];
  let showResult = true;

  const layer = createSocialLayer({
    api: {
      createRewardedVideoAd: () => ({
        load: () => Promise.resolve(),
        show: () =>
          showResult ? Promise.resolve() : Promise.reject(new Error('no fill')),
        onLoad: () => undefined,
        onError: () => undefined,
        onClose: (listener: (result?: { isEnded?: boolean }) => void) => closers.push(listener),
        offClose: () => undefined,
        destroy: () => undefined,
      }),
    } as never,
    viewport: VIEWPORT,
    clock,
    storage,
    adUnitId: options.adUnitId ?? 'adunit-test',
    onReward: (kind) => rewards.push(kind),
  });

  return {
    layer,
    clock,
    storage,
    rewards,
    /** 让下一次 show 失败。 */
    failShow: () => {
      showResult = false;
    },
    /** 让 show 恢复正常。 */
    passShow: () => {
      showResult = true;
    },
    /** 触发一次关闭回调。 */
    close: (result?: { isEnded?: boolean }) => {
      for (const listener of closers) {
        listener(result);
      }
    },
    closers,
  };
}

/** 排空微任务。 */
async function settle(rounds = 12): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

test('有广告位时，火势低会显示复燃入口', () => {
  const env = makeAdLayer();
  const decision = env.layer.ad.evaluate({ fireRatio: 0.1, stamina: 100, woodStack: 9 });
  assert.equal(decision.visible, true);
  assert.equal(decision.kind, 'relight');
  env.layer.dispose();
});

test('有广告位时，体力见底且没柴会显示体力补给入口', () => {
  const env = makeAdLayer();
  const decision = env.layer.ad.evaluate({ fireRatio: 0.9, stamina: 10, woodStack: 0 });
  assert.equal(decision.visible, true);
  assert.equal(decision.kind, 'stamina');
  env.layer.dispose();
});

test('条件不满足时入口不可见', () => {
  const env = makeAdLayer();
  const decision = env.layer.ad.evaluate({ fireRatio: 0.9, stamina: 100, woodStack: 9 });
  assert.equal(decision.visible, false);
  env.layer.dispose();
});

test('完整看完广告才发奖，且发奖经门面转交上层', async () => {
  const env = makeAdLayer();
  const watching = env.layer.ad.watch('relight');
  await settle();

  assert.equal(env.rewards.length, 0, '播完之前不能发奖');

  env.close({ isEnded: true });
  await settle();
  await watching;

  assert.deepEqual(env.rewards, ['relight']);
  env.layer.dispose();
});

test('中途关闭不发奖（isEnded=false）', async () => {
  const env = makeAdLayer();
  const watching = env.layer.ad.watch('stamina');
  await settle();

  env.close({ isEnded: false });
  await settle();
  await watching;

  assert.equal(env.rewards.length, 0);
  env.layer.dispose();
});

test('关闭回调没带 res 时按未看完处理', async () => {
  const env = makeAdLayer();
  const watching = env.layer.ad.watch('relight');
  await settle();

  env.close();
  await settle();
  await watching;

  assert.equal(env.rewards.length, 0);
  env.layer.dispose();
});

test('看完一次后进入 35 秒冷却', async () => {
  const env = makeAdLayer();
  const first = env.layer.ad.watch('relight');
  await settle();
  env.close({ isEnded: true });
  await settle();
  await first;

  const blocked = env.layer.ad.view({ fireRatio: 0.1, stamina: 100, woodStack: 9 });
  assert.equal(blocked.state.reason, 'cooldown');
  assert.ok(blocked.state.cooldownRemainingMs > 0);

  env.clock.advance(35_000);
  const ready = env.layer.ad.view({ fireRatio: 0.1, stamina: 100, woodStack: 9 });
  assert.equal(ready.state.reason, 'ok');
  env.layer.dispose();
});

test('每日上限经门面同样生效', async () => {
  const env = makeAdLayer();
  for (let index = 0; index < AD_DAILY_LIMIT; index += 1) {
    const watching = env.layer.ad.watch('relight');
    await settle();
    env.close({ isEnded: true });
    await settle();
    await watching;
    env.clock.advance(35_000);
  }

  const blocked = env.layer.ad.view({ fireRatio: 0.1, stamina: 100, woodStack: 9 });
  assert.equal(blocked.state.reason, 'daily-limit');
  assert.equal(blocked.state.remaining, 0);
  env.layer.dispose();
});

/* -------------------------------------------------------------------------- */
/* 便捷函数                                                                    */
/* -------------------------------------------------------------------------- */

test('shouldOfferReward 只对「可见且有类型」放行', () => {
  assert.equal(shouldOfferReward({ visible: true, kind: 'relight', reason: 'visible' }), true);
  assert.equal(shouldOfferReward({ visible: false, kind: 'relight', reason: 'cooldown' }), false);
  assert.equal(shouldOfferReward({ visible: true, kind: null, reason: 'fire-ok' }), false);
});

test('rewardCopyOf 取到三档文案', () => {
  for (const kind of ['relight', 'stamina'] as const) {
    const copy = rewardCopyOf(kind);
    assert.ok(copy.label.length > 0);
    assert.ok(copy.detail.length > 0);
    assert.ok(copy.reward.length > 0);
  }
});

test('rewardCopyOf 与 AD_REWARD_COPY 同源（不会各写一份文案）', () => {
  assert.equal(rewardCopyOf('relight'), AD_REWARD_COPY.relight);
  assert.equal(rewardCopyOf('stamina'), AD_REWARD_COPY.stamina);
});

test('entryFor 与 controller.evaluate 结果一致', () => {
  const env = makeAdLayer();
  const input: AdEntryInput = { fireRatio: 0.1, stamina: 100, woodStack: 9 };
  assert.deepEqual(entryFor(env.layer.ad, input), env.layer.ad.evaluate(input));
  env.layer.dispose();
});

/* -------------------------------------------------------------------------- */
/* 释放                                                                        */
/* -------------------------------------------------------------------------- */

test('dispose 之后各子系统都停手', () => {
  const { layer, storage } = makeWebLayer();
  layer.dispose();
  assert.equal(layer.panel.open(), false);
  assert.equal(layer.render(), false);
  assert.equal(layer.touchStart(10, 10), false);
  assert.equal(storage.get('ranxin.ad.rewarded') ?? null, null);
});

test('dispose 可重复调用', () => {
  const { layer } = makeWebLayer();
  layer.dispose();
  assert.doesNotThrow(() => layer.dispose());
});

/* -------------------------------------------------------------------------- */
/* 注入                                                                        */
/* ------------------------------------------------------------------------- */

test('上报与广告状态共用一个存储（都走注入的那份）', async () => {
  const env = makeAdLayer();
  const watching = env.layer.ad.watch('relight');
  await settle();
  env.close({ isEnded: true });
  await settle();
  await watching;

  // 广告计数落盘。
  const adState = env.storage.get('ranxin.ad.rewarded');
  assert.ok(adState !== null && adState !== undefined, '广告状态未落盘');

  const reporting = env.layer.report(3600, 12);
  await env.layer.flush();
  await reporting;
  const cloudState = env.storage.get('ranxin.cloud.snapshot');
  assert.ok(cloudState !== null && cloudState !== undefined, '战绩快照未落盘');

  // 两把钥匙互不覆盖。
  assert.notEqual(JSON.stringify(adState), JSON.stringify(cloudState));
  env.layer.dispose();
});
