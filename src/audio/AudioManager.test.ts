/**
 * Emberwood（燃薪）· 音频管理器单元测试
 *
 * 用「假音频上下文 + 手动推进的假时钟」驱动，完全不碰真实音频设备：
 * - `FakeAudioContext` 记录所有 play / pause / stop / destroy 调用，并可手动派发事件；
 * - `FakeScheduler` 的时间只在 `advance()` 时前进，因此淡变曲线可被精确断言。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { AudioManager, computeCrossfadeGains } from './AudioManager.ts';
import type {
  AudioContextLike,
  AudioManifest,
  AudioScheduler,
  SfxDefinition,
} from './types.ts';

/* -------------------------------------------------------------------------- */
/* 测试替身                                                                    */
/* -------------------------------------------------------------------------- */

/** 假音频上下文：记录调用并支持手动派发 ended / error 事件。 */
class FakeAudioContext implements AudioContextLike {
  src = '';
  loop = false;
  volume = 1;
  currentTime = 0;
  /** 按顺序记录所有生命周期调用，便于断言「谁收到了 stop」。 */
  readonly calls: string[] = [];

  private playListener: (() => void) | null = null;
  private pauseListener: (() => void) | null = null;
  private stopListener: (() => void) | null = null;
  private endedListener: (() => void) | null = null;
  private canplayListener: (() => void) | null = null;
  private errorListener: ((error: { readonly errMsg: string }) => void) | null = null;

  play(): void {
    this.calls.push('play');
    if (this.playListener !== null) {
      this.playListener();
    }
  }

  pause(): void {
    this.calls.push('pause');
    if (this.pauseListener !== null) {
      this.pauseListener();
    }
  }

  stop(): void {
    this.calls.push('stop');
    if (this.stopListener !== null) {
      this.stopListener();
    }
  }

  destroy(): void {
    this.calls.push('destroy');
  }

  onPlay(listener: () => void): void {
    this.playListener = listener;
  }

  onPause(listener: () => void): void {
    this.pauseListener = listener;
  }

  onStop(listener: () => void): void {
    this.stopListener = listener;
  }

  onEnded(listener: () => void): void {
    this.endedListener = listener;
  }

  onCanplay(listener: () => void): void {
    this.canplayListener = listener;
  }

  onError(listener: (error: { readonly errMsg: string }) => void): void {
    this.errorListener = listener;
  }

  /** 手动派发「播放结束」。 */
  emitEnded(): void {
    if (this.endedListener !== null) {
      this.endedListener();
    }
  }

  /** 手动派发「加载 / 播放错误」。 */
  emitError(errMsg: string): void {
    if (this.errorListener !== null) {
      this.errorListener({ errMsg });
    }
  }

  /** 手动派发「可以开始播放」。 */
  emitCanplay(): void {
    if (this.canplayListener !== null) {
      this.canplayListener();
    }
  }

  /** 统计某类调用的次数。 */
  countOf(call: string): number {
    let count = 0;
    for (const item of this.calls) {
      if (item === call) {
        count += 1;
      }
    }
    return count;
  }
}

/** 假上下文工厂：记录创建次数（用于验证实例总数封顶）。 */
class FakeContextFactory {
  readonly contexts: FakeAudioContext[] = [];

  create(): FakeAudioContext {
    const context = new FakeAudioContext();
    this.contexts.push(context);
    return context;
  }

  get callCount(): number {
    return this.contexts.length;
  }
}

/** 手动推进的假时钟：时间只在 `advance()` 时前进。 */
class FakeScheduler implements AudioScheduler {
  private time = 0;
  private nextHandle = 1;
  private readonly callbacks = new Map<number, { start: number; fn: (elapsedMs: number) => void }>();

  now(): number {
    return this.time;
  }

  tick(callback: (elapsedMs: number) => void): number {
    const handle = this.nextHandle;
    this.nextHandle += 1;
    this.callbacks.set(handle, { start: this.time, fn: callback });
    return handle;
  }

  cancel(handle: number): void {
    this.callbacks.delete(handle);
  }

  /** 推进时间并触发所有注册中的回调。 */
  advance(ms: number): void {
    this.time += ms;
    for (const entry of [...this.callbacks.values()]) {
      entry.fn(this.time - entry.start);
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 测试夹具                                                                    */
/* -------------------------------------------------------------------------- */

const TEST_MANIFEST: AudioManifest = {
  bgm: [
    { key: 'bgm_a', src: 'assets/audio/bgm/bgm_a.mp3', volume: 0.6, loop: true },
    { key: 'bgm_b', src: 'assets/audio/bgm/bgm_b.mp3', volume: 0.4, loop: true },
  ],
  sfx: [
    { key: 'chop_hit', src: 'assets/audio/sfx/chop_hit.mp3', volume: 0.9 },
    { key: 'log_split', src: 'assets/audio/sfx/log_split.mp3', volume: 0.8 },
    { key: 'ui_tap', src: 'assets/audio/sfx/ui_tap.mp3', volume: 0.7, minRetriggerMs: 120 },
  ],
};

/** 两个目标音量都是 1 的清单：用于验证「任意时刻两轨音量之和为 1」。 */
const UNIT_MANIFEST: AudioManifest = {
  bgm: [
    { key: 'unit_a', src: 'unit_a.mp3', volume: 1, loop: true },
    { key: 'unit_b', src: 'unit_b.mp3', volume: 1, loop: true },
  ],
  sfx: [],
};

/** 搭建一套「假上下文 + 假时钟」的管理器。 */
function createHarness(
  manifest: AudioManifest = TEST_MANIFEST,
): {
  manager: AudioManager;
  factory: FakeContextFactory;
  scheduler: FakeScheduler;
} {
  const factory = new FakeContextFactory();
  const scheduler = new FakeScheduler();
  const manager = new AudioManager({
    manifest,
    createContext: () => factory.create(),
    scheduler,
  });
  return { manager, factory, scheduler };
}

/* -------------------------------------------------------------------------- */
/* 用例                                                                        */
/* -------------------------------------------------------------------------- */

test('SFX 并发池封顶 6：连打 20 次也不会创建第 7 个上下文', () => {
  const { manager, factory } = createHarness();
  for (let i = 0; i < 20; i += 1) {
    assert.equal(manager.playSfx('chop_hit'), true);
    assert.ok(manager.activeSfxCount <= 6, `活跃数 ${manager.activeSfxCount} 超过 6`);
  }
  assert.equal(factory.callCount, 6, '上下文实例总数必须封顶在 6');
  assert.equal(manager.activeSfxCount, 6);
  manager.dispose();
});

test('池满时抢占开始播放最早的一路，被抢占者先收到 stop', () => {
  const { manager, factory, scheduler } = createHarness();
  manager.playSfx('chop_hit');
  scheduler.advance(10);
  manager.playSfx('log_split');
  scheduler.advance(10);
  manager.playSfx('chop_hit');
  scheduler.advance(10);
  manager.playSfx('log_split');
  scheduler.advance(10);
  manager.playSfx('chop_hit');
  scheduler.advance(10);
  manager.playSfx('log_split');
  assert.equal(manager.activeSfxCount, 6);

  const oldest = factory.contexts[0];
  assert.ok(oldest !== undefined);
  assert.equal(oldest.countOf('stop'), 0, '抢占前最老的一路还没有被停过');

  manager.playSfx('chop_hit');

  assert.equal(oldest.countOf('stop'), 1, '最老的一路必须先收到 stop');
  assert.equal(manager.activeSfxCount, 6, '抢占不得增加活跃数');
  assert.equal(factory.callCount, 6, '抢占不得新建上下文');
  manager.dispose();
});

test('crossfadeBgm：400ms 内两轨增益互补，结束后旧轨归零并被停止', () => {
  const { manager, factory, scheduler } = createHarness();
  manager.playBgm('bgm_a');
  const outgoing = factory.contexts[0];
  assert.ok(outgoing !== undefined);

  manager.crossfadeBgm('bgm_b');
  const incoming = factory.contexts[1];
  assert.ok(incoming !== undefined);
  assert.ok(incoming.calls.includes('play'), '淡变期间新轨必须已经在播');
  assert.equal(incoming.volume, 0, '新轨从 0 淡入');

  scheduler.advance(200);
  const oldGain = 1 - outgoing.volume / 0.6;
  const newGain = incoming.volume / 0.4;
  assert.ok(Math.abs(oldGain + newGain - 1) < 1e-9, `增益和应为 1，实际 ${oldGain + newGain}`);
  assert.ok(Math.abs(outgoing.volume - 0.3) < 1e-9, '旧轨应线性降到一半');
  assert.ok(Math.abs(incoming.volume - 0.2) < 1e-9, '新轨应线性升到一半');

  scheduler.advance(200);
  assert.equal(outgoing.volume, 0, '淡变结束旧轨音量必须为 0');
  assert.ok(outgoing.calls.includes('stop'), '淡变结束旧轨必须被停止');
  assert.equal(manager.currentBgmKey, 'bgm_b');
  assert.equal(manager.isBgmPlaying, true);
  assert.ok(Math.abs(incoming.volume - 0.4) < 1e-9, '新轨应到达目标音量');
  manager.dispose();
});

test('crossfadeBgm：两轨目标音量相同时，任意时刻两轨音量之和恒为 1', () => {
  const { manager, factory, scheduler } = createHarness(UNIT_MANIFEST);
  manager.playBgm('unit_a');
  const outgoing = factory.contexts[0];
  assert.ok(outgoing !== undefined);
  manager.crossfadeBgm('unit_b');
  const incoming = factory.contexts[1];
  assert.ok(incoming !== undefined);

  for (const step of [50, 100, 150, 200, 250]) {
    scheduler.advance(50);
    const sum = outgoing.volume + incoming.volume;
    assert.ok(Math.abs(sum - 1) < 1e-9, `进度 ${step}ms 时两轨音量之和应为 1，实际 ${sum}`);
  }
  scheduler.advance(150);
  assert.ok(Math.abs(outgoing.volume + incoming.volume - 1) < 1e-9);
  manager.dispose();
});

test('crossfadeBgm 总时长严格等于 fadeMs', () => {
  const { manager, factory, scheduler } = createHarness();
  manager.playBgm('bgm_a');
  const outgoing = factory.contexts[0];
  assert.ok(outgoing !== undefined);
  manager.crossfadeBgm('bgm_b', 400);
  scheduler.advance(399);
  assert.ok(outgoing.volume > 0, '399ms 时淡变尚未结束');
  scheduler.advance(1);
  assert.equal(outgoing.volume, 0, '400ms 时淡变必须结束');
  assert.ok(outgoing.calls.includes('stop'));
  manager.dispose();
});

test('handleAppHide 暂停全部；handleAppShow 只恢复原本在播的音效', () => {
  const { manager, factory } = createHarness();
  manager.playBgm('bgm_a');
  manager.playSfx('chop_hit');
  manager.playSfx('log_split');

  // 创建顺序：0 = BGM 轨，1 = 第一路音效（仍在播），2 = 第二路音效（已结束）。
  const bgm = factory.contexts[0];
  const playing = factory.contexts[1];
  const finished = factory.contexts[2];
  assert.ok(bgm !== undefined);
  assert.ok(playing !== undefined);
  assert.ok(finished !== undefined);
  // 第二路音效已经播放结束，不该在回前台时被放出来。
  finished.emitEnded();

  manager.handleAppHide();
  assert.equal(playing.countOf('pause'), 1, '在播音效必须被暂停');
  assert.equal(finished.countOf('pause'), 0, '已结束的音效不需要暂停');
  assert.equal(bgm.countOf('pause'), 1, 'BGM 必须被暂停');

  manager.handleAppShow();
  assert.equal(playing.countOf('play'), 2, '原本在播的音效必须被恢复');
  assert.equal(finished.countOf('play'), 1, '已结束的音效不能被恢复播放');
  assert.equal(bgm.countOf('play'), 2, 'BGM 必须被恢复');
  manager.dispose();
});

test('未知 SFX key 返回 false 且不抛错', () => {
  const { manager } = createHarness();
  assert.equal(manager.playSfx('no_such_sfx'), false);
  assert.equal(manager.activeSfxCount, 0);
  manager.dispose();
});

test('未知 BGM key 触发 onError 且不影响管理器可用性', () => {
  const { manager } = createHarness();
  const errors: string[] = [];
  const reported = new AudioManager({
    manifest: TEST_MANIFEST,
    createContext: () => new FakeAudioContext(),
    scheduler: new FakeScheduler(),
    onError: (scope, key, message) => {
      errors.push(`${scope}:${key}:${message}`);
    },
  });
  reported.playBgm('no_such_bgm');
  assert.equal(errors.length, 1);
  assert.ok(errors[0]?.startsWith('bgm:no_such_bgm'));
  // 自愈：出错的曲目不会让管理器进入不可用状态。
  reported.playBgm('bgm_a');
  assert.equal(reported.currentBgmKey, 'bgm_a');
  reported.dispose();
  manager.dispose();
});

test('dispose 之后没有任何活跃上下文，且所有上下文都被销毁', () => {
  const { manager, factory } = createHarness();
  manager.playBgm('bgm_a');
  manager.playSfx('chop_hit');
  manager.playSfx('log_split');
  assert.equal(manager.activeSfxCount, 2);

  manager.dispose();

  assert.equal(manager.activeSfxCount, 0, 'dispose 后不应再有活跃音效');
  assert.equal(manager.isBgmPlaying, false);
  for (const context of factory.contexts) {
    assert.ok(context.calls.includes('stop'), '每个上下文都必须被停止');
    assert.ok(context.calls.includes('destroy'), '每个上下文都必须被销毁');
  }
});

test('minRetriggerMs 生效：间隔过短的重复触发被拒绝', () => {
  const { manager, scheduler } = createHarness();
  assert.equal(manager.playSfx('ui_tap'), true);
  scheduler.advance(50);
  assert.equal(manager.playSfx('ui_tap'), false, '50ms 内的重复触发必须被拒绝');
  scheduler.advance(80);
  assert.equal(manager.playSfx('ui_tap'), true, '超过 120ms 后应允许再次触发');
  manager.dispose();
});

test('playBgm 对同一 key 不重启', () => {
  const { manager, factory } = createHarness();
  manager.playBgm('bgm_a');
  const context = factory.contexts[0];
  assert.ok(context !== undefined);
  assert.equal(context.countOf('play'), 1);
  manager.playBgm('bgm_a');
  assert.equal(context.countOf('play'), 1, '同一 key 不得重启播放');
  manager.dispose();
});

test('SFX 播放结束后槽位可被复用，不会新增上下文', () => {
  const { manager, factory } = createHarness();
  manager.playSfx('chop_hit');
  const context = factory.contexts[0];
  assert.ok(context !== undefined);
  context.emitEnded();
  assert.equal(manager.activeSfxCount, 0);

  manager.playSfx('log_split');
  assert.equal(factory.callCount, 1, '结束的槽位必须被复用');
  assert.equal(manager.activeSfxCount, 1);
  manager.dispose();
});

test('computeCrossfadeGains 在任意进度下两增益之和为 1', () => {
  for (const progress of [0, 0.13, 0.5, 0.87, 1]) {
    const gains = computeCrossfadeGains(progress);
    assert.ok(Math.abs(gains.oldGain + gains.newGain - 1) < 1e-12);
    assert.ok(Math.abs(gains.oldGain - (1 - progress)) < 1e-12);
    assert.ok(Math.abs(gains.newGain - progress) < 1e-12);
  }
});

test('音效定义缺少 minRetriggerMs 时按 0 处理（不做节流）', () => {
  const definition: SfxDefinition = {
    key: 'chop_hit',
    src: 'assets/audio/sfx/chop_hit.mp3',
    volume: 0.9,
  };
  const { manager } = createHarness();
  assert.equal(definition.minRetriggerMs, undefined);
  assert.equal(manager.playSfx('chop_hit'), true);
  assert.equal(manager.playSfx('chop_hit'), true);
  manager.dispose();
});
