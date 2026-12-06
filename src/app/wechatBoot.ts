/**
 * Emberwood（燃薪）· 微信小游戏启动器
 *
 * `minigame/game.js` 只做一件事：`require('./dist/app/wechatBoot.js')` 然后调
 * `bootWechatApp()`。这里负责把微信运行时拼成游戏能吃的形状：
 *
 * - `wx.createCanvas()` 造三块画布：**主屏 WebGL 画布**、**HUD 2D 画布**、
 *   **社交浮层画布**（好友守夜榜）。微信小游戏没有 DOM，HUD 与浮层都是真画布。
 * - HUD 画布按「物理像素」创建，但对外暴露「逻辑像素」尺寸并预置缩放，
 *   这样场景层那份 HUD 绘制代码在微信端和浏览器端是同一套逻辑坐标。
 * - `wx.onTouchStart` 把触摸喂给总控（好友榜开着时点击归面板）。
 * - `wx.onHide` / `wx.onShow` 负责停音频、停帧、恢复。
 */

import { createWechatAudioBindings } from '../audio/wechat.ts';
import type { CampHudCanvas, CampHudCanvas2D } from '../scene/types.ts';
import { detectWxApi, readViewport, tryCall } from '../wechat/platform.ts';
import type { WxApi, WxCanvas } from '../wechat/platform.ts';
import type { OverlayCanvas } from '../wechat/index.ts';
import { GameApp } from './GameApp.ts';

/* -------------------------------------------------------------------------- */
/* 类型                                                                        */
/* -------------------------------------------------------------------------- */

/** 微信触摸事件。 */
interface WxTouch {
  readonly clientX: number;
  readonly clientY: number;
}

/** 微信触摸事件回调。 */
interface WxTouchEvent {
  readonly touches?: readonly WxTouch[];
  readonly changedTouches?: readonly WxTouch[];
}

/** 启动结果。 */
export interface WechatBootResult {
  /** 总装实例；启动失败时为 null。 */
  readonly app: GameApp | null;
  /** 启动失败的原因。 */
  readonly error?: string;
}

/** 启动器可选项。 */
export interface WechatBootOptions {
  /** 注入的微信 API（单测 / 调试用）。 */
  readonly api?: WxApi | null;
  /** 激励广告位 id。 */
  readonly adUnitId?: string;
  /** 日志回调。 */
  readonly onLog?: (message: string, detail?: unknown) => void;
}

/* -------------------------------------------------------------------------- */
/* 画布适配                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 把微信 2D 画布包装成 HUD 画布。
 *
 * 关键差异：微信画布的 `width` / `height` 是**物理像素**，而 HUD 绘制代码
 * 用的是**逻辑像素**（与手机上的 CSS px 同尺度）。所以这里：
 * - 对外报逻辑尺寸（布局按它算）；
 * - 上下文先整体放大 `ratio` 倍（绘制坐标仍是逻辑坐标）；
 * - `clearRect(0, 0, 逻辑宽, 逻辑高)` 在放大后正好清掉整块物理画布。
 */
export function createWechatHudCanvas(
  canvas: WxCanvas,
  logicalWidth: number,
  logicalHeight: number,
  ratio: number,
): CampHudCanvas {
  let scaled = false;
  return {
    get width(): number {
      return logicalWidth;
    },
    get height(): number {
      return logicalHeight;
    },
    getContext(contextId: '2d'): CampHudCanvas2D | null {
      if (contextId !== '2d') return null;
      const ctx = tryCall(() => canvas.getContext('2d'));
      if (ctx === null || ctx === undefined) return null;
      if (!scaled && ratio > 0 && ratio !== 1) {
        scaled = true;
        const scaleable = ctx as unknown as { scale?: (x: number, y: number) => void };
        if (typeof scaleable.scale === 'function') {
          tryCall(() => {
            scaleable.scale!(ratio, ratio);
            return true;
          });
        }
      }
      return ctx as unknown as CampHudCanvas2D;
    },
  };
}

/** 把微信 2D 画布包装成社交浮层画布（好友榜按物理像素贴图，不预置缩放）。 */
export function createWechatOverlayCanvas(canvas: WxCanvas): OverlayCanvas {
  return {
    get width(): number {
      return canvas.width;
    },
    get height(): number {
      return canvas.height;
    },
    getContext(contextId: '2d') {
      if (contextId !== '2d') return null;
      const ctx = tryCall(() => canvas.getContext('2d'));
      if (ctx === null || ctx === undefined) return null;
      return ctx as unknown as ReturnType<OverlayCanvas['getContext']>;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 启动                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 启动游戏（微信小游戏主域）。
 *
 * 失败时不抛异常：返回 `{ app: null, error }`，让宿主决定是提示还是重试。
 */
export function bootWechatApp(options: WechatBootOptions = {}): WechatBootResult {
  const api = options.api ?? detectWxApi();
  const log =
    options.onLog ??
    ((message: string): void => {
      void message;
    });

  if (api === null) {
    return { app: null, error: '当前环境没有 wx 运行时' };
  }
  const createCanvas = api.createCanvas;
  if (typeof createCanvas !== 'function') {
    return { app: null, error: '当前基础库缺少 wx.createCanvas' };
  }

  const viewport = readViewport(api);
  const ratio = viewport.pixelRatio;

  // 1. 主屏画布（WebGL）：必须是**第一个**创建的画布。
  const screenCanvas = tryCall(() => createCanvas.call(api));
  if (screenCanvas === null || screenCanvas === undefined) {
    return { app: null, error: 'wx.createCanvas() 失败' };
  }
  screenCanvas.width = Math.max(1, Math.round(viewport.width * ratio));
  screenCanvas.height = Math.max(1, Math.round(viewport.height * ratio));

  // 2. HUD 画布（2D）：逻辑坐标绘制，预置缩放。
  const hudRaw = tryCall(() => createCanvas.call(api));
  const hudCanvas =
    hudRaw === null || hudRaw === undefined
      ? null
      : createWechatHudCanvas(
          hudRaw,
          viewport.width,
          viewport.height,
          ratio,
        );
  if (hudRaw !== null && hudRaw !== undefined) {
    hudRaw.width = Math.max(1, Math.round(viewport.width * ratio));
    hudRaw.height = Math.max(1, Math.round(viewport.height * ratio));
  }

  // 3. 社交浮层画布（好友守夜榜）：按物理像素出图。
  const socialRaw = tryCall(() => createCanvas.call(api));
  const socialCanvas =
    socialRaw === null || socialRaw === undefined ? null : createWechatOverlayCanvas(socialRaw);
  if (socialRaw !== null && socialRaw !== undefined) {
    socialRaw.width = Math.max(1, Math.round(viewport.width * ratio));
    socialRaw.height = Math.max(1, Math.round(viewport.height * ratio));
  }

  // 4. 音频：微信后端 + 前后台绑定。
  const bindings = createWechatAudioBindings();

  // 5. 总装。
  let app: GameApp;
  try {
    app = new GameApp({
      canvas: screenCanvas as unknown as HTMLCanvasElement,
      hudCanvas,
      socialCanvas,
      container: null,
      viewport: { width: viewport.width, height: viewport.height, pixelRatio: ratio },
      api,
      adUnitId: options.adUnitId ?? '',
      audioBackend: {
        createContext: bindings.createContext,
        scheduler: bindings.scheduler,
      },
      onLog: log,
    });
  } catch (error) {
    return { app: null, error: '游戏初始化失败：' + describeError(error) };
  }

  // 6. 触摸 → 总控（好友榜开着时由总控截给面板）。
  const onTouch = (event: WxTouchEvent): void => {
    const touch = event.touches?.[0] ?? event.changedTouches?.[0];
    if (touch === undefined) return;
    app.sceneManager.handlePointerDown(touch.clientX, touch.clientY);
  };
  const touchApi = api as WxApi & {
    onTouchStart?(listener: (event: WxTouchEvent) => void): void;
    onTouchEnd?(listener: (event: WxTouchEvent) => void): void;
    onWindowResize?(listener: (result: { readonly windowWidth: number; readonly windowHeight: number }) => void): void;
  };
  touchApi.onTouchStart?.(onTouch);
  touchApi.onTouchEnd?.(onTouch);

  // 7. 前后台：停音频 / 停帧，回来再恢复。
  api.onHide?.(() => {
    app.handleAppHide();
  });
  api.onShow?.(() => {
    app.handleAppShow();
  });

  // 8. 旋屏 / 分屏。
  touchApi.onWindowResize?.((result) => {
    const width = result.windowWidth > 0 ? result.windowWidth : viewport.width;
    const height = result.windowHeight > 0 ? result.windowHeight : viewport.height;
    app.resize(width, height, ratio);
  });

  app.start();
  log('微信小游戏启动完成');
  return { app };
}

/** 把异常转成一句人话。 */
function describeError(error: unknown): string {
  if (error instanceof Error) {
    return error.message;
  }
  return String(error);
}
