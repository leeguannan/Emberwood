/**
 * Emberwood（燃薪）· 游戏总装
 *
 * 这是整个仓库唯一的「装配层」：把渲染器、营地状态、音频、社交层和两个场景
 * 拼成一个可运行的游戏。浏览器入口（`src/main.ts`）和微信小游戏入口
 * （`minigame/game.js` → `src/app/wechatBoot.ts`）都只调这一个类。
 *
 * 唯一性约束（微信小游戏只有一块主屏 Canvas）：
 * - 只有一个 `THREE.WebGLRenderer`，两个场景共用；
 * - 只有一份 `CampState`，劈柴页与营地点数共享；
 * - 只有一个 `AudioManager`；
 * - 只有一个 `SocialLayer`。
 */

import * as THREE from 'three';

import { AudioManager } from '../audio/AudioManager.ts';
import { AUDIO_MANIFEST } from '../audio/manifest.ts';
import type { AudioContextFactory, AudioScheduler } from '../audio/types.ts';
import { createCampState } from '../game/camp/campState.ts';
import type { CampState } from '../game/camp/types.ts';
import type { CampHudCanvas } from '../scene/types.ts';
import { createSocialLayer } from '../wechat/index.ts';
import type { OverlayCanvas, SocialLayer } from '../wechat/index.ts';
import type { WxApi } from '../wechat/platform.ts';
import { SceneManager } from './SceneManager.ts';

/* -------------------------------------------------------------------------- */
/* 类型                                                                        */
/* -------------------------------------------------------------------------- */

/** 音频后端（浏览器 / 微信各自的绑定层都满足这个形状）。 */
export interface GameAppAudioBackend {
  /** 音频上下文工厂。 */
  readonly createContext: AudioContextFactory;
  /** 逐帧调度器。 */
  readonly scheduler: AudioScheduler;
}

/** 视口尺寸。 */
export interface GameAppViewport {
  readonly width: number;
  readonly height: number;
  readonly pixelRatio?: number;
}

/** 总装入参。 */
export interface GameAppOptions {
  /** 主屏画布（浏览器是 <canvas>，微信是 wx.createCanvas()）。 */
  readonly canvas: HTMLCanvasElement | OffscreenCanvas;
  /** HUD 2D 画布。 */
  readonly hudCanvas?: CampHudCanvas | null;
  /** 社交浮层 2D 画布（好友守夜榜）。 */
  readonly socialCanvas?: OverlayCanvas | null;
  /** HUD 挂载容器（浏览器用；微信端传 null）。 */
  readonly container?: HTMLElement | null;
  /** 视口尺寸。 */
  readonly viewport?: GameAppViewport | null;
  /** 顶部安全区高度（微信胶囊区）。 */
  readonly safeTop?: number;
  /** 微信 API（浏览器传 null）。 */
  readonly api?: WxApi | null;
  /** 激励广告位 id。 */
  readonly adUnitId?: string;
  /** 初始营地状态覆盖项。 */
  readonly state?: Partial<CampState>;
  /** 音频后端；缺省 = 静音运行（不创建音频上下文）。 */
  readonly audioBackend?: GameAppAudioBackend | null;
  /**
   * 是否保留 WebGL 后备缓冲。
   *
   * 默认关闭：真机上保留后备缓冲会拖慢呈现，微信端完全不需要。
   * 只有在需要从画布里读回像素（截图、录像、自动化取证）时才打开 ——
   * 否则 `canvas.toDataURL()` 拿到的是一张空图。
   */
  readonly preserveDrawingBuffer?: boolean;
  /** 日志回调。 */
  readonly onLog?: (message: string, detail?: unknown) => void;
}

/* -------------------------------------------------------------------------- */
/* 总装                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 燃薪 · Emberwood 的游戏总装。
 *
 * 用法：`new GameApp({ canvas, hudCanvas, socialCanvas, viewport })` → `start()`。
 * `dispose()` 会释放场景、社交层与音频，但**不销毁 renderer**（renderer 由
 * 宿主决定，因为它是共享资源）。
 */
export class GameApp {
  /** 共享的唯一营地状态。 */
  public readonly state: CampState;

  /** 共享的唯一社交层。 */
  public readonly social: SocialLayer;

  /** 共享的唯一音频管理器（无后端时为 null）。 */
  public readonly audio: AudioManager | null;

  /** 共享的唯一渲染器。 */
  public readonly renderer: THREE.WebGLRenderer;

  /** 双场景总控。 */
  public readonly sceneManager: SceneManager;

  /** 主屏画布。 */
  private readonly canvas: HTMLCanvasElement | OffscreenCanvas;

  /** 视口尺寸。 */
  private viewport: GameAppViewport | null;

  /** 帧回调句柄。 */
  private frameHandle: number | null = null;

  /** 上一帧时间戳。 */
  private lastFrameAt = 0;

  /** 是否已停止。 */
  private stopped = true;

  /** 是否已释放。 */
  private disposed = false;

  /** 日志回调。 */
  private readonly onLog: (message: string, detail?: unknown) => void;

  constructor(options: GameAppOptions) {
    this.canvas = options.canvas;
    this.viewport = options.viewport ?? null;
    this.onLog =
      options.onLog ??
      ((message: string): void => {
        void message;
      });

    this.state = createCampState(options.state ?? {});

    // 音频：没有后端就不创建管理器（Node 单测 / 无声环境）。
    this.audio =
      options.audioBackend === undefined || options.audioBackend === null
        ? null
        : new AudioManager({
            manifest: AUDIO_MANIFEST,
            createContext: options.audioBackend.createContext,
            scheduler: options.audioBackend.scheduler,
            onError: (scope, key, message): void => {
              this.onLog('音频异常：' + scope + '/' + key, message);
            },
          });

    // 渲染器：全局唯一。
    this.renderer = new THREE.WebGLRenderer({
      canvas: options.canvas as HTMLCanvasElement,
      antialias: true,
      alpha: false,
      powerPreference: 'high-performance',
      preserveDrawingBuffer: options.preserveDrawingBuffer ?? false,
    });
    this.renderer.setPixelRatio(this.viewport?.pixelRatio ?? 1);

    // 社交层：全局唯一；奖励到账后交给总控补火 / 回体力。
    this.social = createSocialLayer({
      api: options.api ?? null,
      ...(this.viewport === null
        ? {}
        : {
            viewport: {
              width: this.viewport.width,
              height: this.viewport.height,
              pixelRatio: this.viewport.pixelRatio ?? 1,
            },
          }),
      adUnitId: options.adUnitId ?? '',
      overlayCanvas: options.socialCanvas ?? null,
      onReward: (kind): void => {
        this.sceneManager.handleAdReward(kind);
      },
      onLog: (message, detail): void => {
        this.onLog(message, detail);
      },
    });

    this.sceneManager = new SceneManager({
      renderer: this.renderer,
      canvas: this.canvas as unknown as HTMLCanvasElement,
      container: options.container ?? null,
      hudCanvas: options.hudCanvas ?? null,
      state: this.state,
      social: this.social,
      audio: this.audio,
      safeTop: options.safeTop ?? 0,
      viewport: this.viewport,
      onLog: (message, detail): void => {
        this.onLog(message, detail);
      },
    });
  }

  /* ---------------------------------------------------------------------- */
  /* 生命周期                                                                */
  /* ---------------------------------------------------------------------- */

  /** 开跑：建营地场景 + 起帧循环。 */
  public start(): void {
    if (this.disposed) return;
    if (!this.stopped) return;
    this.stopped = false;
    this.lastFrameAt = this.now();
    this.sceneManager.start();
    this.scheduleFrame();
  }

  /** 停跑（保留资源）。 */
  public stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    this.cancelFrame();
  }

  /** 视口变化。 */
  public resize(width: number, height: number, pixelRatio?: number): void {
    if (this.disposed) return;
    this.viewport = {
      width,
      height,
      ...(pixelRatio === undefined ? {} : { pixelRatio }),
    };
    this.renderer.setPixelRatio(pixelRatio ?? 1);
    this.renderer.setSize(width, height, false);
    this.sceneManager.resize(width, height, pixelRatio);
  }

  /** 前台隐藏：停帧 + 暂停音频。 */
  public handleAppHide(): void {
    if (this.disposed) return;
    this.stop();
    this.sceneManager.handleAppHide();
  }

  /** 前台恢复：恢复音频 + 重新起帧。 */
  public handleAppShow(): void {
    if (this.disposed) return;
    this.sceneManager.handleAppShow();
    this.start();
  }

  /** 释放全部资源（renderer 也一并释放）。 */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stop();
    this.sceneManager.dispose();
    this.social.dispose();
    this.audio?.dispose();
    this.renderer.dispose();
  }

  /* ---------------------------------------------------------------------- */
  /* 帧循环                                                                  */
  /* ---------------------------------------------------------------------- */

  /** 推进一帧（帧循环与单测都走这里）。 */
  public tick(deltaSeconds: number): void {
    if (this.disposed) return;
    this.sceneManager.update(deltaSeconds);
  }

  /** 安排下一帧。 */
  private scheduleFrame(): void {
    if (this.stopped || this.disposed) return;
    const scope = globalThis as {
      requestAnimationFrame?: (callback: (timestamp: number) => void) => number;
    };
    if (typeof scope.requestAnimationFrame === 'function') {
      this.frameHandle = scope.requestAnimationFrame(this.onFrame);
      return;
    }
    this.frameHandle = setTimeout(() => {
      this.onFrame();
    }, 16) as unknown as number;
  }

  /** 取消下一帧。 */
  private cancelFrame(): void {
    if (this.frameHandle === null) return;
    const scope = globalThis as {
      cancelAnimationFrame?: (handle: number) => void;
    };
    if (typeof scope.cancelAnimationFrame === 'function') {
      scope.cancelAnimationFrame(this.frameHandle);
    } else {
      clearTimeout(this.frameHandle as unknown as ReturnType<typeof setTimeout>);
    }
    this.frameHandle = null;
  }

  /** 帧回调。 */
  private readonly onFrame = (): void => {
    if (this.stopped || this.disposed) return;
    const now = this.now();
    const delta = Math.min(0.1, Math.max(0, (now - this.lastFrameAt) / 1000));
    this.lastFrameAt = now;
    this.tick(delta);
    this.scheduleFrame();
  };

  /** 当前时间戳（毫秒）。 */
  private now(): number {
    const scope = globalThis as { performance?: { now(): number } };
    if (scope.performance !== undefined && typeof scope.performance.now === 'function') {
      return scope.performance.now();
    }
    return Date.now();
  }
}
