/**
 * Emberwood（燃薪）· 托管数据上报单元测试
 *
 * 用「假时钟 + 内存存储 + 假 wx」驱动，验证四条硬约束：
 * 只升不降、先写本地后上云、节流合并、脏值消毒。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  EMPTY_CLOUD_SNAPSHOT,
  encodeCloudKv,
  isKvWithinLimit,
  kvByteLength,
  maxSeconds,
  maxSplits,
  mergeSnapshot,
  normalizeSnapshot,
  readKvNumber,
  sanitizeSeconds,
  sanitizeSplits,
  utf8ByteLength,
  createCloudStorageReporter,
} from './cloudStorage.ts';
import { createMemoryStorage } from './platform.ts';
import type { PlatformClock, WxApi, WxKvData } from './platform.ts';
import { STORAGE_KEY_CLOUD_SNAPSHOT, CLOUD_MAX_SECONDS, CLOUD_MAX_SPLITS } from './constants.ts';

/* -------------------------------------------------------------------------- */
/* 测试替身                                                                    */
/* -------------------------------------------------------------------------- */

/** 假时钟：时间只在 advance() 时前进，定时器按到期顺序手动触发。 */
class FakeClock implements PlatformClock {
  private current = Date.UTC(2026, 11, 6, 2, 0, 0);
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

  /** 前进时间并触发到期的定时器。 */
  advance(ms: number): void {
    this.current += Math.max(0, ms);
    for (const [handle, timer] of [...this.timers.entries()]) {
      if (timer.at <= this.current) {
        this.timers.delete(handle);
        timer.callback();
      }
    }
  }

  /** 立刻排空所有定时器（不管是否到期）。 */
  flushTimers(): void {
    for (const [handle, timer] of [...this.timers.entries()]) {
      this.timers.delete(handle);
      timer.callback();
    }
  }
}

/** 假 wx：记录每次 setUserCloudStorage 的 KV，并可配置失败次数。 */
class FakeWx {
  readonly uploads: (readonly WxKvData[])[] = [];
  /** 前 N 次调用 fail（模拟无网 / 未登录）。 */
  failRemaining = 0;
  /** 调用即抛错（模拟老基础库缺能力）。 */
  throwOnCall = false;
  /** 被调用的 key 列表。 */
  readonly keys: string[] = [];

  readonly api: WxApi = {
    setUserCloudStorage: (options) => {
      if (this.throwOnCall) {
        throw new Error('boom');
      }
      const kv = options.KVDataList ?? [];
      this.keys.push(...kv.map((item) => item.key));
      if (this.failRemaining > 0) {
        this.failRemaining -= 1;
        options.fail?.({ errMsg: 'network down' });
        return;
      }
      this.uploads.push(kv);
      options.success?.({ errMsg: 'ok' });
    },
  };
}

/** 造一个带内存存储 + 假时钟 + 假 wx 的上报器。 */
function makeReporter(wx: FakeWx, clock: FakeClock, throttleMs?: number) {
  const storage = createMemoryStorage();
  const reporter = createCloudStorageReporter({
    api: wx.api,
    clock,
    storage,
    ...(throttleMs === undefined ? {} : { throttleMs }),
  });
  return { reporter, storage };
}

/**
 * 排空上报器内部的异步链条。
 *
 * 每轮先让微任务跑完（`await writeCloud` 之后才会 arm 重试定时器），
 * 再触发到期定时器（节流窗口、退避重试），需要多轮才能把
 * 「节流 → 发送 → 失败 → 退避 → 重试」整条链走完。
 */
async function drain(clock: FakeClock, rounds = 8): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
    clock.flushTimers();
  }
}

/* -------------------------------------------------------------------------- */
/* 消毒                                                                        */
/* -------------------------------------------------------------------------- */

test('sanitizeSeconds：负数 / NaN / Infinity / 非数字一律归零', () => {
  assert.equal(sanitizeSeconds(-1), 0);
  assert.equal(sanitizeSeconds(Number.NaN), 0);
  assert.equal(sanitizeSeconds(Number.POSITIVE_INFINITY), 0);
  assert.equal(sanitizeSeconds(Number.NEGATIVE_INFINITY), 0);
  assert.equal(sanitizeSeconds('abc'), 0);
  assert.equal(sanitizeSeconds(null), 0);
  assert.equal(sanitizeSeconds(undefined), 0);
});

test('sanitizeSeconds：小数向下取整、超上限截断', () => {
  assert.equal(sanitizeSeconds(12.9), 12);
  assert.equal(sanitizeSeconds(0.4), 0);
  assert.equal(sanitizeSeconds(CLOUD_MAX_SECONDS + 1), CLOUD_MAX_SECONDS);
});

test('sanitizeSeconds：字符串数字被接受（存档可能是 JSON 字符串）', () => {
  assert.equal(sanitizeSeconds('3600'), 3600);
});

test('sanitizeSplits：同样消毒并截断到劈柴上限', () => {
  assert.equal(sanitizeSplits(37), 37);
  assert.equal(sanitizeSplits(-5), 0);
  assert.equal(sanitizeSplits(Number.NaN), 0);
  assert.equal(sanitizeSplits(CLOUD_MAX_SPLITS + 100), CLOUD_MAX_SPLITS);
});

test('maxSeconds / maxSplits：先消毒再取大', () => {
  assert.equal(maxSeconds(10, 3), 10);
  assert.equal(maxSeconds(Number.NaN, 3), 3);
  assert.equal(maxSplits(2, 9), 9);
  assert.equal(maxSplits(-1, -2), 0);
});

/* -------------------------------------------------------------------------- */
/* 编码与长度                                                                  */
/* -------------------------------------------------------------------------- */

test('encodeCloudKv：两个 key 各一条，value 是十进制串', () => {
  const kv = encodeCloudKv(3600, 42);
  assert.equal(kv.length, 2);
  assert.deepEqual(kv[0], { key: 'ranxin_best_sec', value: '3600' });
  assert.deepEqual(kv[1], { key: 'ranxin_splits', value: '42' });
});

test('encodeCloudKv：脏值编成 0 而不是 NaN', () => {
  const kv = encodeCloudKv(Number.NaN, -3);
  assert.equal(kv[0]?.value, '0');
  assert.equal(kv[1]?.value, '0');
});

test('kvByteLength / isKvWithinLimit：合规与越界', () => {
  assert.ok(isKvWithinLimit('ranxin_best_sec', '3600'));
  // 1020 个 ASCII 字符 + key 已超 1K。
  assert.equal(isKvWithinLimit('ranxin_best_sec', '1'.repeat(1020)), false);
  assert.ok(kvByteLength('k', 'v') === 2);
});

test('utf8ByteLength：中文 3 字节、emoji 4 字节（不劈代理对）', () => {
  assert.equal(utf8ByteLength('abc'), 3);
  assert.equal(utf8ByteLength('燃薪'), 6);
  assert.equal(utf8ByteLength('🔥'), 4);
  assert.equal(utf8ByteLength('a🔥b'), 6);
});

test('readKvNumber：命中返回数值，缺失 / 非法返回 0', () => {
  const list: WxKvData[] = [
    { key: 'ranxin_best_sec', value: '3600' },
    { key: 'ranxin_splits', value: 'oops' },
  ];
  assert.equal(readKvNumber(list, 'ranxin_best_sec'), 3600);
  assert.equal(readKvNumber(list, 'ranxin_splits'), 0);
  assert.equal(readKvNumber(list, 'missing'), 0);
  assert.equal(readKvNumber(undefined, 'ranxin_best_sec'), 0);
});

/* -------------------------------------------------------------------------- */
/* 快照                                                                        */
/* -------------------------------------------------------------------------- */

test('normalizeSnapshot：损坏存档退回空快照', () => {
  assert.deepEqual(normalizeSnapshot(null), EMPTY_CLOUD_SNAPSHOT);
  assert.deepEqual(normalizeSnapshot('junk'), EMPTY_CLOUD_SNAPSHOT);
  assert.deepEqual(normalizeSnapshot({ bestSec: -1, splits: Number.NaN, uploadedAt: -5 }), {
    bestSec: 0,
    splits: 0,
    uploadedAt: 0,
    dirty: false,
  });
});

test('normalizeSnapshot：合法存档被保留', () => {
  const snapshot = normalizeSnapshot({ bestSec: 7200, splits: 88, uploadedAt: 1_000, dirty: true });
  assert.equal(snapshot.bestSec, 7200);
  assert.equal(snapshot.splits, 88);
  assert.equal(snapshot.uploadedAt, 1_000);
  assert.equal(snapshot.dirty, true);
});

test('mergeSnapshot：只升不降，变小不标脏', () => {
  const base = { bestSec: 3600, splits: 40, uploadedAt: 500, dirty: false };
  const smaller = mergeSnapshot(base, { bestSec: 100, splits: 1 });
  assert.equal(smaller.bestSec, 3600);
  assert.equal(smaller.splits, 40);
  assert.equal(smaller.dirty, false);
  assert.equal(smaller.uploadedAt, 500);

  const larger = mergeSnapshot(base, { bestSec: 7200, splits: 40 });
  assert.equal(larger.bestSec, 7200);
  assert.equal(larger.dirty, true);
});

test('mergeSnapshot：已脏的快照保持脏（不能因为新值没变大就洗白）', () => {
  const dirty = { bestSec: 100, splits: 1, uploadedAt: 0, dirty: true };
  assert.equal(mergeSnapshot(dirty, { bestSec: 50, splits: 0 }).dirty, true);
});

/* -------------------------------------------------------------------------- */
/* 上报器                                                                      */
/* -------------------------------------------------------------------------- */

test('report：首次上报写入本地快照并发出网络请求', async () => {
  const clock = new FakeClock();
  const wx = new FakeWx();
  const { reporter, storage } = makeReporter(wx, clock);

  const pending = reporter.report(3600, 42);
  await drain(clock);
  const result = await pending;

  assert.equal(result.ok, true);
  assert.equal(wx.uploads.length, 1);
  assert.deepEqual(wx.uploads[0], [
    { key: 'ranxin_best_sec', value: '3600' },
    { key: 'ranxin_splits', value: '42' },
  ]);
  assert.equal(reporter.isDirty(), false);

  const saved = storage.get(STORAGE_KEY_CLOUD_SNAPSHOT) as { bestSec: number; splits: number };
  assert.equal(saved.bestSec, 3600);
  assert.equal(saved.splits, 42);
  reporter.dispose();
});

test('report：节流窗口内多次上报只发一次请求，取值取最大', async () => {
  const clock = new FakeClock();
  const wx = new FakeWx();
  const { reporter } = makeReporter(wx, clock);

  const first = reporter.report(600, 5);
  const second = reporter.report(900, 12);
  const third = reporter.report(300, 3);
  await drain(clock);

  const results = await Promise.all([first, second, third]);
  assert.equal(wx.uploads.length, 1);
  // 三个调用方拿到同一个真实结果。
  assert.deepEqual(results.map((item) => item.ok), [true, true, true]);
  assert.deepEqual(wx.uploads[0], [
    { key: 'ranxin_best_sec', value: '900' },
    { key: 'ranxin_splits', value: '12' },
  ]);
  reporter.dispose();
});

test('report：值没变且上次干净时不重复发请求', async () => {
  const clock = new FakeClock();
  const wx = new FakeWx();
  const { reporter } = makeReporter(wx, clock);

  const first = reporter.report(3600, 42);
  await drain(clock);
  await first;
  assert.equal(wx.uploads.length, 1);

  const again = reporter.report(3600, 42);
  await drain(clock);
  const result = await again;
  assert.equal(result.ok, true);
  // 去重生效：没有第二次网络请求。
  assert.equal(wx.uploads.length, 1);
  assert.equal(result.ok && result.deduped, true);
  reporter.dispose();
});

test('report：失败后重试，第二次成功则落盘干净', async () => {
  const clock = new FakeClock();
  const wx = new FakeWx();
  wx.failRemaining = 1;
  const { reporter } = makeReporter(wx, clock);

  const pending = reporter.report(3600, 42);
  await drain(clock);
  const result = await pending;

  assert.equal(result.ok, true);
  assert.equal(wx.uploads.length, 1);
  assert.equal(reporter.isDirty(), false);
  reporter.dispose();
});

test('report：重试次数用尽后保持脏，等下次上报补发', async () => {
  const clock = new FakeClock();
  const wx = new FakeWx();
  wx.failRemaining = 99;
  const { reporter, storage } = makeReporter(wx, clock);

  const pending = reporter.report(3600, 42);
  // 排空所有退避定时器（3 次尝试 = 2 轮退避，多给几轮）。
  await drain(clock, 12);
  const result = await pending;

  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, 'rejected');
  assert.equal(reporter.isDirty(), true);

  const saved = storage.get(STORAGE_KEY_CLOUD_SNAPSHOT) as { bestSec: number; dirty: boolean };
  assert.equal(saved.bestSec, 3600);
  assert.equal(saved.dirty, true);
  reporter.dispose();
});

test('report：非微信环境（api 为 null）返回 unsupported，但本地快照仍更新', async () => {
  const clock = new FakeClock();
  const storage = createMemoryStorage();
  const reporter = createCloudStorageReporter({ api: null, clock, storage });

  const pending = reporter.report(3600, 42);
  await drain(clock);
  const result = await pending;

  assert.equal(result.ok, false);
  assert.equal(result.ok === false && result.reason, 'unsupported');
  const saved = storage.get(STORAGE_KEY_CLOUD_SNAPSHOT) as { bestSec: number };
  assert.equal(saved.bestSec, 3600);
  reporter.dispose();
});

test('跨启动：上次脏快照会自动补发', async () => {
  const clock = new FakeClock();
  const wx = new FakeWx();
  const storage = createMemoryStorage({
    [STORAGE_KEY_CLOUD_SNAPSHOT]: { bestSec: 5400, splits: 61, uploadedAt: 0, dirty: true },
  });

  const reporter = createCloudStorageReporter({ api: wx.api, clock, storage });
  await drain(clock);

  assert.equal(wx.uploads.length, 1);
  assert.deepEqual(wx.uploads[0], [
    { key: 'ranxin_best_sec', value: '5400' },
    { key: 'ranxin_splits', value: '61' },
  ]);
  reporter.dispose();
});

test('上报器：setUserCloudStorage 抛错时降级为 unsupported 而不崩', async () => {
  const clock = new FakeClock();
  const wx = new FakeWx();
  wx.throwOnCall = true;
  const { reporter } = makeReporter(wx, clock);

  const pending = reporter.report(3600, 42);
  await drain(clock, 12);
  const result = await pending;
  assert.equal(result.ok, false);
  reporter.dispose();
});

test('上报器：dispose 之后 report / flush 都返回 disposed', async () => {
  const clock = new FakeClock();
  const wx = new FakeWx();
  const { reporter } = makeReporter(wx, clock);
  reporter.dispose();

  const reportResult = await reporter.report(1, 1);
  const flushResult = await reporter.flush();
  assert.equal(reportResult.ok === false && reportResult.reason, 'disposed');
  assert.equal(flushResult.ok === false && flushResult.reason, 'disposed');
  assert.equal(wx.uploads.length, 0);
});

test('flush：跳过节流窗口立即发送', async () => {
  const clock = new FakeClock();
  const wx = new FakeWx();
  const { reporter } = makeReporter(wx, clock, 10_000);

  void reporter.report(3600, 42);
  const result = await reporter.flush();
  assert.equal(result.ok, true);
  assert.equal(wx.uploads.length, 1);
  reporter.dispose();
});
