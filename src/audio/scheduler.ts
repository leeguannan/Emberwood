/**
 * Emberwood（燃薪）· 音频调度器实现
 *
 * `AudioScheduler` 的两个具体实现：
 * - `createIntervalScheduler()`：基于 `setInterval` + `Date.now()` 的通用兜底实现；
 * - `createFrameScheduler()`：基于 `requestAnimationFrame` 的逐帧实现（微信小游戏用）。
 *
 * 两者都保证 `tick` 注册的回调收到的是「自注册时刻起经过的毫秒数」，
 * 且 `cancel` 之后回调不再触发。
 */

import { DEFAULT_FRAME_INTERVAL_MS } from './constants.ts';
import type { AudioScheduler } from './types.ts';

/** 内部统一的计时器句柄类型。 */
type TimerHandle = ReturnType<typeof setTimeout>;

/** `setInterval` 句柄在 Node 上是 `Timeout`（带 unref），在浏览器上是 number。 */
interface MaybeUnrefable {
  unref?: () => void;
}

/**
 * 基于 `setInterval` 的调度器：适合 Node / 浏览器 / 微信小游戏兜底。
 *
 * 微信小游戏虽以 `requestAnimationFrame` 为主，但同样提供 `setInterval`；
 * 本实现主要服务于「没有 rAF 的环境」与「测试环境不需要真实时钟」的场合。
 */
export function createIntervalScheduler(intervalMs: number = DEFAULT_FRAME_INTERVAL_MS): AudioScheduler {
  const step = Math.max(1, Math.floor(intervalMs));
  const timers = new Map<number, TimerHandle>();
  let nextHandle = 1;

  return {
    now(): number {
      return Date.now();
    },
    tick(callback: (elapsedMs: number) => void): number {
      const handle = nextHandle;
      nextHandle += 1;
      const start = Date.now();
      const timer = setInterval(() => {
        callback(Date.now() - start);
      }, step);
      // Node 下 unref，避免调度器把进程吊住（浏览器/微信没有该方法，忽略即可）。
      const unrefable = timer as unknown as MaybeUnrefable;
      if (typeof unrefable.unref === 'function') {
        unrefable.unref();
      }
      timers.set(handle, timer);
      return handle;
    },
    cancel(handle: number): void {
      const timer = timers.get(handle);
      if (timer === undefined) {
        return;
      }
      clearInterval(timer);
      timers.delete(handle);
    },
  };
}

/** `createFrameScheduler` 的外部依赖，便于注入假实现。 */
export interface FrameSchedulerOptions {
  /** 取当前时刻（ms，单调递增）。 */
  readonly now: () => number;
  /** 注册一帧回调，返回平台句柄。 */
  readonly requestFrame: (callback: (timestamp: number) => void) => number;
  /** 取消一帧回调。 */
  readonly cancelFrame: (handle: number) => void;
}

/**
 * 基于逐帧回调的调度器。
 *
 * 微信小游戏的主循环本身就是 rAF 驱动，用它来跑淡变曲线比 `setInterval` 更贴合
 * 渲染节奏（画面与音量同步刷新），也不会在后台空转。
 */
export function createFrameScheduler(options: FrameSchedulerOptions): AudioScheduler {
  const frames = new Map<number, { readonly start: number; readonly callback: (elapsedMs: number) => void }>();
  let nextHandle = 1;
  let pending: number | null = null;

  const pump = (): void => {
    pending = null;
    const now = options.now();
    for (const entry of frames.values()) {
      entry.callback(now - entry.start);
    }
    if (frames.size > 0) {
      pending = options.requestFrame(pump);
    }
  };

  return {
    now(): number {
      return options.now();
    },
    tick(callback: (elapsedMs: number) => void): number {
      const handle = nextHandle;
      nextHandle += 1;
      frames.set(handle, { start: options.now(), callback });
      if (pending === null) {
        pending = options.requestFrame(pump);
      }
      return handle;
    },
    cancel(handle: number): void {
      frames.delete(handle);
      if (frames.size === 0 && pending !== null) {
        options.cancelFrame(pending);
        pending = null;
      }
    },
  };
}
