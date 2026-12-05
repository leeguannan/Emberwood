/**
 * Emberwood（燃薪）· 平台音频绑定层
 *
 * 把平台 API 适配成 `AudioContextFactory` + `AudioScheduler`：
 * - `createWechatAudioBindings()`：微信小游戏（`wx.createInnerAudioContext` + rAF）；
 * - `createBrowserAudioBindings()`：桌面浏览器调试（`new Audio()`）。
 *
 * 所有全局访问都做了 SSR / Node 安全的判断（`typeof globalThis.wx === 'object'`），
 * 在 Node 里 import 本模块不会炸。
 */

import { DEFAULT_FRAME_INTERVAL_MS } from './constants.ts';
import { createFrameScheduler, createIntervalScheduler } from './scheduler.ts';
import type { AudioManager } from './AudioManager.ts';
import type { AudioContextFactory, AudioContextLike, AudioScheduler } from './types.ts';

/* -------------------------------------------------------------------------- */
/* 微信小游戏类型（本地声明，不依赖任何第三方类型包）                            */
/* -------------------------------------------------------------------------- */

/** `wx.createInnerAudioContext()` 返回值的最小结构。 */
interface WxInnerAudioContext {
  src: string;
  loop: boolean;
  volume: number;
  currentTime: number;
  play(): void;
  pause(): void;
  stop(): void;
  destroy(): void;
  onPlay(listener: () => void): void;
  onPause(listener: () => void): void;
  onStop(listener: () => void): void;
  onEnded(listener: () => void): void;
  onCanplay(listener: () => void): void;
  onError(listener: (error: { readonly errMsg: string }) => void): void;
}

/** `wx.setInnerAudioOption()` 的入参。 */
interface WxInnerAudioOption {
  obeyMuteSwitch?: boolean;
  mixWithOther?: boolean;
}

/** 本模块用到的微信全局能力子集。 */
interface WxAudioApi {
  createInnerAudioContext(): WxInnerAudioContext;
  setInnerAudioOption?(option: WxInnerAudioOption): void;
  onHide(listener: () => void): void;
  offHide?(listener: () => void): void;
  onShow(listener: () => void): void;
  offShow?(listener: () => void): void;
}

/* -------------------------------------------------------------------------- */
/* 全局探测                                                                    */
/* -------------------------------------------------------------------------- */

/** 探测微信全局对象；不可用时返回 null。 */
export function detectWechatApi(): WxAudioApi | null {
  const scope = globalThis as { wx?: unknown };
  const candidate = scope.wx;
  if (typeof candidate !== 'object' || candidate === null) {
    return null;
  }
  const api = candidate as Partial<WxAudioApi>;
  if (typeof api.createInnerAudioContext !== 'function') {
    return null;
  }
  return api as WxAudioApi;
}

/** 探测全局 `requestAnimationFrame`；不可用时返回 null。 */
function detectRequestFrame(): {
  readonly request: (callback: (timestamp: number) => void) => number;
  readonly cancel: (handle: number) => void;
} | null {
  const scope = globalThis as {
    requestAnimationFrame?: unknown;
    cancelAnimationFrame?: unknown;
  };
  if (typeof scope.requestAnimationFrame !== 'function') {
    return null;
  }
  const request = scope.requestAnimationFrame as (callback: (timestamp: number) => void) => number;
  const cancel = scope.cancelAnimationFrame;
  return {
    request: (callback) => request(callback),
    cancel: (handle) => {
      if (typeof cancel === 'function') {
        (cancel as (id: number) => void)(handle);
      }
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 微信绑定                                                                    */
/* -------------------------------------------------------------------------- */

/** `createWechatAudioBindings` 的入参。 */
export interface WechatAudioBindingsOptions {
  /** 若提供，管理器会立刻绑定前后台监听（解绑函数见 `unbindLifecycle`）。 */
  readonly manager?: AudioManager;
}

/** 微信音频绑定结果。 */
export interface WechatAudioBindings {
  /** 当前环境是否为微信小游戏。 */
  readonly available: boolean;
  /** 音频上下文工厂。 */
  readonly createContext: AudioContextFactory;
  /** 逐帧调度器（微信用 rAF，无 rAF 时退回 setInterval）。 */
  readonly scheduler: AudioScheduler;
  /** 绑定前后台监听，返回解绑函数。 */
  bindLifecycle(manager: AudioManager): () => void;
  /** 解绑前后台监听（可重复调用）。 */
  unbindLifecycle(): void;
  /** 释放绑定。 */
  dispose(): void;
}

/** 把微信的 InnerAudioContext 包装成 `AudioContextLike`。 */
export function createWechatAudioContext(api: WxAudioApi): AudioContextLike {
  const inner = api.createInnerAudioContext();
  return {
    get src(): string {
      return inner.src;
    },
    set src(value: string) {
      inner.src = value;
    },
    get loop(): boolean {
      return inner.loop;
    },
    set loop(value: boolean) {
      inner.loop = value;
    },
    get volume(): number {
      return inner.volume;
    },
    set volume(value: number) {
      inner.volume = value;
    },
    get currentTime(): number {
      return inner.currentTime;
    },
    set currentTime(value: number) {
      inner.currentTime = value;
    },
    play(): void {
      inner.play();
    },
    pause(): void {
      inner.pause();
    },
    stop(): void {
      inner.stop();
    },
    destroy(): void {
      inner.destroy();
    },
    onPlay(listener: () => void): void {
      inner.onPlay(listener);
    },
    onPause(listener: () => void): void {
      inner.onPause(listener);
    },
    onStop(listener: () => void): void {
      inner.onStop(listener);
    },
    onEnded(listener: () => void): void {
      inner.onEnded(listener);
    },
    onCanplay(listener: () => void): void {
      inner.onCanplay(listener);
    },
    onError(listener: (error: { readonly errMsg: string }) => void): void {
      inner.onError((res) => {
        // 微信的 onError 回参是 { errMsg }，不能当成普通 Error 处理。
        const errMsg = res === null || res === undefined ? '未知音频错误' : res.errMsg;
        listener({ errMsg: typeof errMsg === 'string' ? errMsg : String(errMsg) });
      });
    },
  };
}

/**
 * 创建微信小游戏音频绑定。
 *
 * 会做两件平台相关的事：
 * 1. 调用 `wx.setInnerAudioOption({ obeyMuteSwitch: false, mixWithOther: true })`，
 *    让游戏在静音键下也能出声、且与其它 App 的音频混音（API 缺失时静默跳过）；
 * 2. 把 `wx.onHide` / `wx.onShow` 接到管理器的 `handleAppHide` / `handleAppShow`。
 */
export function createWechatAudioBindings(
  options: WechatAudioBindingsOptions = {},
): WechatAudioBindings {
  const api = detectWechatApi();
  if (api !== null && typeof api.setInnerAudioOption === 'function') {
    try {
      api.setInnerAudioOption({ obeyMuteSwitch: false, mixWithOther: true });
    } catch {
      // 老基础库没有该能力时忽略。
    }
  }

  const frame = detectRequestFrame();
  const scheduler: AudioScheduler =
    frame === null
      ? createIntervalScheduler(DEFAULT_FRAME_INTERVAL_MS)
      : createFrameScheduler({
          now: () => Date.now(),
          requestFrame: frame.request,
          cancelFrame: frame.cancel,
        });

  const createContext: AudioContextFactory = () => {
    const current = detectWechatApi();
    if (current === null) {
      throw new Error('当前环境没有 wx.createInnerAudioContext，无法创建音频上下文');
    }
    return createWechatAudioContext(current);
  };

  let unbind: (() => void) | null = null;

  const bindLifecycle = (manager: AudioManager): (() => void) => {
    const current = detectWechatApi();
    if (current === null) {
      return () => {
        // 无微信环境：什么都不绑定。
      };
    }
    const onHide = (): void => {
      manager.handleAppHide();
    };
    const onShow = (): void => {
      manager.handleAppShow();
    };
    current.onHide(onHide);
    current.onShow(onShow);
    return () => {
      if (typeof current.offHide === 'function') {
        current.offHide(onHide);
      }
      if (typeof current.offShow === 'function') {
        current.offShow(onShow);
      }
    };
  };

  const bindings: WechatAudioBindings = {
    available: api !== null,
    createContext,
    scheduler,
    bindLifecycle,
    unbindLifecycle(): void {
      if (unbind !== null) {
        unbind();
        unbind = null;
      }
    },
    dispose(): void {
      bindings.unbindLifecycle();
    },
  };

  if (options.manager !== undefined) {
    unbind = bindings.bindLifecycle(options.manager);
  }

  return bindings;
}

/* -------------------------------------------------------------------------- */
/* 浏览器绑定（仅用于桌面调试）                                                 */
/* -------------------------------------------------------------------------- */

/** 浏览器音频绑定结果。 */
export interface BrowserAudioBindings {
  readonly available: boolean;
  readonly createContext: AudioContextFactory;
  readonly scheduler: AudioScheduler;
}

/**
 * HTMLAudioElement 的最小结构声明。
 *
 * 项目 tsconfig 的 `lib` 只有 ES2022（不含 DOM），因此这里自带最小类型，
 * 避免为了一个调试用的适配器把 DOM lib 拉进编译环境。
 */
interface BrowserAudioElement {
  src: string;
  loop: boolean;
  volume: number;
  currentTime: number;
  preload: string;
  readonly error: { readonly message: string } | null;
  play(): unknown;
  pause(): void;
  load(): void;
  removeAttribute(name: string): void;
  addEventListener(type: string, listener: () => void): void;
}

/** 把 HTMLAudioElement 包装成 `AudioContextLike`（事件名与微信不同，需逐一映射）。 */
export function createBrowserAudioContext(): AudioContextLike {
  const scope = globalThis as { Audio?: new () => BrowserAudioElement };
  if (typeof scope.Audio !== 'function') {
    throw new Error('当前环境没有 HTMLAudioElement，无法创建浏览器音频上下文');
  }
  const element = new scope.Audio();
  element.preload = 'auto';
  let stopListener: (() => void) | null = null;

  const on = (
    type: string,
    listener: () => void,
  ): void => {
    element.addEventListener(type, listener);
  };

  return {
    get src(): string {
      return element.src;
    },
    set src(value: string) {
      element.src = value;
    },
    get loop(): boolean {
      return element.loop;
    },
    set loop(value: boolean) {
      element.loop = value;
    },
    get volume(): number {
      return element.volume;
    },
    set volume(value: number) {
      element.volume = value;
    },
    get currentTime(): number {
      return element.currentTime;
    },
    set currentTime(value: number) {
      element.currentTime = value;
    },
    play(): void {
      const result = element.play();
      // 浏览器 autoplay 策略可能拒绝，吞掉 rejection 避免未处理异常。
      if (result instanceof Promise) {
        result.catch(() => {
          // 忽略自动播放限制。
        });
      }
    },
    pause(): void {
      element.pause();
    },
    stop(): void {
      element.pause();
      element.currentTime = 0;
      if (stopListener !== null) {
        stopListener();
      }
    },
    destroy(): void {
      element.pause();
      element.removeAttribute('src');
      element.load();
    },
    onPlay(listener: () => void): void {
      on('play', listener);
    },
    onPause(listener: () => void): void {
      on('pause', listener);
    },
    onStop(listener: () => void): void {
      stopListener = listener;
    },
    onEnded(listener: () => void): void {
      on('ended', listener);
    },
    onCanplay(listener: () => void): void {
      on('canplay', listener);
    },
    onError(listener: (error: { readonly errMsg: string }) => void): void {
      element.addEventListener('error', () => {
        const detail = element.error;
        const message =
          detail === null || detail === undefined
            ? '浏览器音频加载失败'
            : `浏览器音频加载失败：${detail.message}`;
        listener({ errMsg: message });
      });
    },
  };
}

/**
 * 创建浏览器（桌面调试用）音频绑定。
 *
 * 微信小游戏里不会调用；此处仅让开发者在浏览器里预览 BGM / SFX 音量与节奏。
 */
export function createBrowserAudioBindings(): BrowserAudioBindings {
  const frame = detectRequestFrame();
  const scheduler: AudioScheduler =
    frame === null
      ? createIntervalScheduler(DEFAULT_FRAME_INTERVAL_MS)
      : createFrameScheduler({
          now: () => Date.now(),
          requestFrame: frame.request,
          cancelFrame: frame.cancel,
        });
  return {
    available: typeof (globalThis as { Audio?: unknown }).Audio === 'function',
    createContext: () => createBrowserAudioContext(),
    scheduler,
  };
}
