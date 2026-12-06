/**
 * Emberwood（燃薪）· 托管数据上报（主域）
 *
 * 只解决一件事：把「守夜最高时长」与「累计劈柴数」安全地写进
 * `wx.setUserCloudStorage`，让好友榜（开放数据域）读到可信数值。
 *
 * 设计要点（每一条都是踩坑后的硬约束）：
 *
 * 1. **只升不降**：托管数据是云端唯一真相，一局打崩了不能把历史最高分改小。
 *    本地存一份快照（`STORAGE_KEY_CLOUD_SNAPSHOT`），跨启动也保持单调。
 * 2. **先写本地、后上云**：`wx.setUserCloudStorage` 是异步且会失败（无网、
 *    未登录、频控），本地快照保证失败不影响玩家当下的游戏体验；
 *    下次上报时带着更旧的值一起补发。
 * 3. **节流合并**：一局里可能几十次劈柴，每次上报只会浪费配额。
 *    窗口内的多次 `report` 合并成一次，值取窗口内最大值。
 * 4. **脏值消毒**：托管数据在好友榜里是「别人看到的数据」，必须挡住
 *    NaN / Infinity / 负数 / 超上限（`sanitizeSeconds` / `sanitizeSplits`）。
 * 5. **key 与长度合规**：`key + value` 不得超过 1K 字节（官方限制），
 *    超长直接截断到短数字串；key 本身是常量，长度永远合规。
 *
 * 主域能调用 `wx.setUserCloudStorage`；`getFriendCloudStorage` 只能在开放域调，
 * 因此本文件**不提供**读取好友数据的能力。
 */

import {
  CLOUD_KEY_BEST_SEC,
  CLOUD_KEY_MAX_BYTES,
  CLOUD_KEY_SPLITS,
  CLOUD_KV_MAX_BYTES,
  CLOUD_KV_MAX_PAIRS,
  CLOUD_MAX_SECONDS,
  CLOUD_MAX_SPLITS,
  CLOUD_UPLOAD_MAX_RETRY,
  CLOUD_UPLOAD_RETRY_BASE_MS,
  CLOUD_UPLOAD_THROTTLE_MS,
  STORAGE_KEY_CLOUD_SNAPSHOT,
} from './constants.ts';
import type { PlatformClock, PlatformStorage, WxApi, WxKvData } from './platform.ts';

/* -------------------------------------------------------------------------- */
/* 纯函数：消毒与编码                                                           */
/* -------------------------------------------------------------------------- */

/**
 * 把任意输入消毒成合法的守夜时长（秒）。
 *
 * 负数 / NaN / ±Infinity / 非数字一律归零；小数向下取整；超上限截断。
 */
export function sanitizeSeconds(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.min(Math.floor(num), CLOUD_MAX_SECONDS);
}

/** 把任意输入消毒成合法的累计劈柴数（根）。 */
export function sanitizeSplits(value: unknown): number {
  const num = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.min(Math.floor(num), CLOUD_MAX_SPLITS);
}

/** 两个守夜时长里取较大者（都先消毒）。 */
export function maxSeconds(a: unknown, b: unknown): number {
  return Math.max(sanitizeSeconds(a), sanitizeSeconds(b));
}

/** 两个劈柴数里取较大者（都先消毒）。 */
export function maxSplits(a: unknown, b: unknown): number {
  return Math.max(sanitizeSplits(a), sanitizeSplits(b));
}

/** 单条 KV 的字节长度（微信按 UTF-8 计；本项目全是数字串，等价于字符数）。 */
export function kvByteLength(key: string, value: string): number {
  return utf8ByteLength(key) + utf8ByteLength(value);
}

/** `key + value` 是否满足托管数据的 1K 限制。 */
export function isKvWithinLimit(key: string, value: string): boolean {
  return utf8ByteLength(key) <= CLOUD_KEY_MAX_BYTES && kvByteLength(key, value) <= CLOUD_KV_MAX_BYTES;
}

/** UTF-8 字节数（不依赖 TextEncoder，微信老基础库也能跑）。 */
export function utf8ByteLength(text: string): number {
  let bytes = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code < 0x80) {
      bytes += 1;
    } else if (code < 0x800) {
      bytes += 2;
    } else if (code >= 0xd800 && code <= 0xdbff) {
      // 代理对：两个 UTF-16 单元合成一个 4 字节码点。
      bytes += 4;
      index += 1;
    } else {
      bytes += 3;
    }
  }
  return bytes;
}

/**
 * 编码成 `wx.setUserCloudStorage` 的 `KVDataList`。
 *
 * value 一律用十进制字符串：微信文档要求的 value 是字符串，
 * 且数字串在开放域解析时不需要任何额外约定。
 */
export function encodeCloudKv(seconds: unknown, splits: unknown): readonly WxKvData[] {
  const list: WxKvData[] = [
    { key: CLOUD_KEY_BEST_SEC, value: String(sanitizeSeconds(seconds)) },
    { key: CLOUD_KEY_SPLITS, value: String(sanitizeSplits(splits)) },
  ];
  return list.slice(0, CLOUD_KV_MAX_PAIRS);
}

/** 从云端 / 本地的 KV 列表里读一个数值；缺失或非法返回 0。 */
export function readKvNumber(
  list: readonly WxKvData[] | undefined,
  key: string,
): number {
  if (list === undefined) {
    return 0;
  }
  for (const item of list) {
    if (item !== null && typeof item === 'object' && item.key === key) {
      const parsed = Number(item.value);
      return Number.isFinite(parsed) ? parsed : 0;
    }
  }
  return 0;
}

/* -------------------------------------------------------------------------- */
/* 本地快照                                                                    */
/* -------------------------------------------------------------------------- */

/** 本地快照：托管数据的镜像（用于单调递增与失败补发）。 */
export interface CloudSnapshot {
  /** 已确认的守夜最高时长（秒）。 */
  readonly bestSec: number;
  /** 已确认的累计劈柴数（根）。 */
  readonly splits: number;
  /** 上次成功上报的时间戳（ms）。 */
  readonly uploadedAt: number;
  /** 是否有尚未成功上云的值。 */
  readonly dirty: boolean;
}

/** 空快照。 */
export const EMPTY_CLOUD_SNAPSHOT: CloudSnapshot = {
  bestSec: 0,
  splits: 0,
  uploadedAt: 0,
  dirty: false,
};

/** 把任意输入消毒成快照结构（存档损坏时的兜底）。 */
export function normalizeSnapshot(raw: unknown): CloudSnapshot {
  if (raw === null || typeof raw !== 'object') {
    return EMPTY_CLOUD_SNAPSHOT;
  }
  const record = raw as Partial<CloudSnapshot>;
  const uploadedAt =
    typeof record.uploadedAt === 'number' && Number.isFinite(record.uploadedAt) && record.uploadedAt > 0
      ? record.uploadedAt
      : 0;
  return {
    bestSec: sanitizeSeconds(record.bestSec),
    splits: sanitizeSplits(record.splits),
    uploadedAt,
    dirty: record.dirty === true,
  };
}

/**
 * 合并「新成绩」与「旧快照」，得到只升不降的新快照。
 *
 * `dirty` 表示与上次成功上云的值相比是否发生了变化；
 * 值没变大时不会把已同步的快照重新标脏。
 */
export function mergeSnapshot(
  previous: CloudSnapshot,
  next: { readonly bestSec?: unknown; readonly splits?: unknown },
): CloudSnapshot {
  const bestSec = maxSeconds(previous.bestSec, next.bestSec);
  const splits = maxSplits(previous.splits, next.splits);
  const changed = bestSec !== previous.bestSec || splits !== previous.splits;
  return {
    bestSec,
    splits,
    uploadedAt: previous.uploadedAt,
    dirty: previous.dirty || changed,
  };
}

/* -------------------------------------------------------------------------- */
/* 上报器                                                                      */
/* -------------------------------------------------------------------------- */

/** 上报失败原因（只用于日志与上层提示，不暴露给玩家）。 */
export type CloudUploadFailure = 'unsupported' | 'rejected' | 'disposed';

/** 上报结果。 */
export type CloudUploadResult =
  | {
      readonly ok: true;
      readonly kv: readonly WxKvData[];
      /** true 表示本地已是最新、本次没有真正发起网络请求。 */
      readonly deduped: boolean;
    }
  | { readonly ok: false; readonly reason: CloudUploadFailure; readonly errMsg: string };

/** `createCloudStorageReporter` 的入参。 */
export interface CloudStorageReporterOptions {
  readonly api: WxApi | null;
  readonly clock: PlatformClock;
  readonly storage: PlatformStorage;
  /** 上报节流窗口（ms），缺省 `CLOUD_UPLOAD_THROTTLE_MS`。 */
  readonly throttleMs?: number;
  /** 失败重试次数（不含首次），缺省 `CLOUD_UPLOAD_MAX_RETRY`。 */
  readonly maxRetry?: number;
  /** 错误回调（scope 固定 'cloud'）。 */
  readonly onError?: (scope: string, message: string) => void;
  /** 每次成功上报后的回调（可用于提示「好友榜已更新」）。 */
  readonly onUploaded?: (kv: readonly WxKvData[]) => void;
}

/**
 * 上报器。
 *
 * 节流语义：窗口内的多次 `report` 只发一次网络请求，取值取窗口内最大；
 * 每个调用方拿到的都是**那一次真实请求**的结果（不是「已节流」的占位结果），
 * 这样调用方可以安心 `await` 而不必再自己判断要不要 `flush`。
 */
export interface CloudStorageReporter {
  /** 当前本地快照。 */
  readonly snapshot: CloudSnapshot;
  /** 上报一局的成绩；窗口结束时统一发送，Promise 在真正拿到结果时 resolve。 */
  report(seconds: unknown, splits: unknown): Promise<CloudUploadResult>;
  /** 立即把未同步的值补发一次（例如回到前台、玩家主动打开榜单）。 */
  flush(): Promise<CloudUploadResult>;
  /** 当前是否还有未上云的值。 */
  isDirty(): boolean;
  /** 释放定时器；释放后未决的 Promise 立即以 disposed 收尾。 */
  dispose(): void;
}

/** 创建托管数据上报器。 */
export function createCloudStorageReporter(
  options: CloudStorageReporterOptions,
): CloudStorageReporter {
  const throttleMs = options.throttleMs ?? CLOUD_UPLOAD_THROTTLE_MS;
  const maxRetry = options.maxRetry ?? CLOUD_UPLOAD_MAX_RETRY;
  const clock = options.clock;
  const storage = options.storage;

  let snapshot = normalizeSnapshot(storage.get(STORAGE_KEY_CLOUD_SNAPSHOT));
  let disposed = false;
  /** 节流窗口内累积的待上报值。 */
  let pendingBest = 0;
  let pendingSplits = 0;
  /** 节流定时器句柄；null 表示窗口未开。 */
  let throttleHandle: number | null = null;
  /** 正在飞行的上报 Promise（避免并发写云端导致旧值覆盖新值）。 */
  let inFlight: Promise<CloudUploadResult> | null = null;

  const persist = (): void => {
    storage.set(STORAGE_KEY_CLOUD_SNAPSHOT, snapshot);
  };

  const fail = (reason: CloudUploadFailure, errMsg: string): CloudUploadResult => {
    options.onError?.('cloud', `${reason}: ${errMsg}`);
    return { ok: false, reason, errMsg };
  };

  const writeCloud = (kv: readonly WxKvData[]): Promise<CloudUploadResult> => {
    const api = options.api;
    if (api === null || typeof api.setUserCloudStorage !== 'function') {
      return Promise.resolve(fail('unsupported', '当前环境没有 wx.setUserCloudStorage'));
    }
    // 记录本次真正发出去的数值：成功时按它打快照，而不是按可能已变的 pending。
    const sentBest = sanitizeSeconds(Number(kv[0]?.value));
    const sentSplits = sanitizeSplits(Number(kv[1]?.value));
    return new Promise<CloudUploadResult>((resolve) => {
      let settled = false;
      const settle = (result: CloudUploadResult): void => {
        if (settled) {
          return;
        }
        settled = true;
        resolve(result);
      };
      try {
        api.setUserCloudStorage!({
          KVDataList: kv,
          success: () => {
            snapshot = {
              // 只升不降：飞行期间可能有更大的值进来，取 max 后仍然单调。
              bestSec: Math.max(snapshot.bestSec, sentBest),
              splits: Math.max(snapshot.splits, sentSplits),
              uploadedAt: clock.now(),
              // 判据只看「当前最高值 vs 本次真正发出的值」：
              // 相等说明云端已是最新，清干净；更大说明飞行期间又刷新了记录，下一轮补发。
              // 不能掺 `snapshot.dirty` —— 它在 report() 里必然为真，会让快照永远脏。
              dirty: snapshot.bestSec > sentBest || snapshot.splits > sentSplits,
            };
            persist();
            options.onUploaded?.(kv);
            settle({ ok: true, kv, deduped: false });
          },
          fail: (error) => {
            const errMsg =
              error !== null && typeof error === 'object' && typeof error.errMsg === 'string'
                ? error.errMsg
                : 'wx.setUserCloudStorage 失败（无 errMsg）';
            settle(fail('rejected', errMsg));
          },
        });
      } catch (error) {
        settle(fail('rejected', describeError(error)));
      }
    });
  };

  const withRetry = async (kv: readonly WxKvData[]): Promise<CloudUploadResult> => {
    let attempt = 0;
    let result = await writeCloud(kv);
    while (!result.ok && result.reason === 'rejected' && attempt < maxRetry && !disposed) {
      attempt += 1;
      const delay = CLOUD_UPLOAD_RETRY_BASE_MS * 2 ** (attempt - 1);
      await sleep(clock, delay);
      if (disposed) {
        break;
      }
      result = await writeCloud(kv);
    }
    return result;
  };

  const send = (): Promise<CloudUploadResult> => {
    // 值没变、且上次是干净状态：没有必要浪费一次网络请求。
    if (!snapshot.dirty && snapshot.uploadedAt > 0) {
      return Promise.resolve({
        ok: true,
        kv: encodeCloudKv(snapshot.bestSec, snapshot.splits),
        deduped: true,
      });
    }
    if (inFlight !== null) {
      // 已有请求在飞：等它落地后再补一轮（飞行期间进来的更大值不能丢）。
      return inFlight.then(() => send());
    }
    const kv = encodeCloudKv(snapshot.bestSec, snapshot.splits);
    const task = withRetry(kv).finally(() => {
      inFlight = null;
    });
    inFlight = task;
    return task;
  };

  const armThrottle = (): void => {
    if (throttleHandle !== null) {
      return;
    }
    throttleHandle = clock.setTimeout(() => {
      throttleHandle = null;
      if (disposed) {
        return;
      }
      // 窗口到期：真正发一次请求，并把结果兑现给窗口里所有等待中的调用方。
      void send().then((result) => {
        settleWindow(result);
      });
    }, throttleMs);
  };

  /** 节流窗口内所有调用方共享同一个「窗口结束时发送」的 Promise。 */
  let windowTask: Promise<CloudUploadResult> | null = null;
  let windowResolve: ((result: CloudUploadResult) => void) | null = null;

  const settleWindow = (result: CloudUploadResult): void => {
    const resolve = windowResolve;
    windowResolve = null;
    windowTask = null;
    if (resolve !== null) {
      resolve(result);
    }
  };

  const armWindow = (): Promise<CloudUploadResult> => {
    if (windowTask !== null) {
      return windowTask;
    }
    const task = new Promise<CloudUploadResult>((resolve) => {
      windowResolve = resolve;
    });
    windowTask = task;
    armThrottle();
    return task;
  };

  const reporter: CloudStorageReporter = {
    get snapshot(): CloudSnapshot {
      return snapshot;
    },
    report(seconds, splits): Promise<CloudUploadResult> {
      if (disposed) {
        return Promise.resolve(fail('disposed', '上报器已释放'));
      }
      pendingBest = maxSeconds(pendingBest, sanitizeSeconds(seconds));
      pendingSplits = maxSplits(pendingSplits, sanitizeSplits(splits));
      // 只升不降：新值先与旧快照相合并，再落盘。
      snapshot = mergeSnapshot(snapshot, { bestSec: pendingBest, splits: pendingSplits });
      persist();
      return armWindow();
    },
    async flush(): Promise<CloudUploadResult> {
      if (disposed) {
        return fail('disposed', '上报器已释放');
      }
      if (throttleHandle !== null) {
        clock.clearTimeout(throttleHandle);
        throttleHandle = null;
      }
      const result = await send();
      // 让窗口里等待的调用方拿到同一批结果。
      settleWindow(result);
      return result;
    },
    isDirty(): boolean {
      return snapshot.dirty;
    },
    dispose(): void {
      disposed = true;
      if (throttleHandle !== null) {
        clock.clearTimeout(throttleHandle);
        throttleHandle = null;
      }
      settleWindow(fail('disposed', '上报器已释放'));
    },
  };

  // 启动即补发：上次进程退出时可能有没来得及上云的值。
  if (snapshot.dirty) {
    void armWindow();
  }

  return reporter;
}

/* -------------------------------------------------------------------------- */
/* 工具                                                                        */
/* -------------------------------------------------------------------------- */

/** 可被假时钟驱动的 sleep。 */
function sleep(clock: PlatformClock, delayMs: number): Promise<void> {
  return new Promise((resolve) => {
    clock.setTimeout(resolve, delayMs);
  });
}

/** 把未知异常描述成一行文本。 */
export function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  if (typeof error === 'string') {
    return error;
  }
  return '未知错误';
}
