/**
 * Emberwood（燃薪）· 好友守夜榜的主域弹窗
 *
 * 主域在这里只做四件事，且**不做第五件**：
 * 1. 把视口尺寸与自己的 dpr 下发给子域（子域据此定 sharedCanvas 像素尺寸）；
 * 2. 把子域的 sharedCanvas 当作纹理贴到屏上；
 * 3. 把点击换算成「上一页 / 下一页 / 关闭」，转成消息发给子域；
 * 4. 关闭时通知子域停止绘制（省电、省帧）。
 *
 * 第五件事是「自己取好友数据」——做不到，也不该做。好友 KV 只有子域能读。
 *
 * 这个弹窗**永远由玩家点击触发**，而且不与劈柴节奏争抢：
 * 打开期间主域只保留渲染与命中，不再向游戏逻辑派发劈柴输入。
 */

import {
  RANK_MESSAGE_CLOSE,
  RANK_MESSAGE_LAYOUT,
  RANK_MESSAGE_NAV,
  RANK_MESSAGE_OPEN,
  RANK_MESSAGE_SELF,
  RANK_MAX_RENDER_SCALE,
  TAP_MOVE_TOLERANCE,
} from './constants.ts';
import {
  computePanelRect,
  hitRegionsFor,
  isAnimationActive,
  panelAnimation,
} from './rankLayout.ts';
import type { RankHitRegion } from './rankLayout.ts';
import type { PlatformClock, WxApi, WxOpenDataContext } from './platform.ts';
import { tryCall } from './platform.ts';

/* -------------------------------------------------------------------------- */
/* 类型                                                                        */
/* -------------------------------------------------------------------------- */

/** 贴图用的 2D 上下文（主域的**屏幕画布**，不是 WebGL）。 */
export interface PanelCanvas2D {
  globalAlpha: number;
  globalCompositeOperation: string;
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
}

/** 主域弹窗选项。 */
export interface RankPanelOptions {
  readonly api: WxApi | null;
  readonly clock: PlatformClock;
  /** 屏幕画布（主域 canvas，通常是上层的 2D 叠层）。 */
  readonly canvas: { width: number; height: number; getContext(contextId: '2d'): PanelCanvas2D | null } | null;
  /** 视口逻辑尺寸（px）。 */
  readonly viewport: { readonly width: number; readonly height: number };
  /** 设备像素比。 */
  readonly pixelRatio?: number;
  /** 关闭回调（面板自己关的，比如点了 ×）。 */
  readonly onClose?: () => void;
  readonly onLog?: (message: string, detail?: unknown) => void;
}

/** 弹窗状态。 */
export type RankPanelState = 'closed' | 'opening' | 'open' | 'closing';

/** 弹窗句柄。 */
export interface RankPanel {
  /** 打开（幂等；已打开时返回 false）。 */
  open(): boolean;
  /** 关闭（幂等）。 */
  close(): boolean;
  /** 当前是否应当继续驱逐游戏输入（opening / open / closing 都为 true）。 */
  isBlocking(): boolean;
  /** 每帧调用：若在场则贴图并推进动效。返回是否消耗了本帧。 */
  render(): boolean;
  /**
   * 触控入口。
   *
   * 返回 `true` 表示事件已被面板消费（主域不应再派发劈柴输入）。
   * 需要先 `onTouchStart` 再 `onTouchEnd`，用位移区分点击与滑动。
   */
  onTouchStart(x: number, y: number): void;
  onTouchEnd(x: number, y: number): boolean;
  /** 视口变化（旋屏 / 分屏）。 */
  resize(viewport: { readonly width: number; readonly height: number }, pixelRatio?: number): void;
  /** 下发自己的 openid（子域用于高亮本行）。 */
  setSelfOpenid(openid: string): void;
  dispose(): void;
}

/* -------------------------------------------------------------------------- */
/* 实现                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 创建弹窗。
 *
 * 注意：本模块不持有 WebGL 渲染器，也不参与场景图。它只往「2D 叠层」上贴图，
 * 因此可以独立于 CampfireScene / ChoppingScene 的挂载关系工作——
 * 两套场景都能复用同一个弹窗实例。
 */
export function createRankPanel(options: RankPanelOptions): RankPanel {
  const { api, clock } = options;
  const log = options.onLog ?? ((): void => undefined);
  const context = resolveContext(options.canvas);

  let state: RankPanelState = 'closed';
  let animationStartedAt = 0;
  let pressedAt: { readonly x: number; readonly y: number } | null = null;
  let viewport = { ...options.viewport };
  let pixelRatio = normalizeRatio(options.pixelRatio);
  let selfOpenid = '';

  const openDataContext = resolveOpenDataContext(api);

  const post = (message: unknown): void => {
    if (openDataContext === null) {
      return;
    }
    tryCall(() => {
      openDataContext.postMessage(message);
      return true;
    });
  };

  /** 下发尺寸与倍率。子域每收到一次就会重设 sharedCanvas 并重绘。 */
  const postLayout = (): void => {
    post({
      type: RANK_MESSAGE_OPEN,
      width: viewport.width,
      height: viewport.height,
      scale: pixelRatio,
    });
  };

  const open = (): boolean => {
    if (state !== 'closed' || context === null || openDataContext === null) {
      return false;
    }
    state = 'opening';
    animationStartedAt = clock.now();
    // open 消息本身就携带尺寸，子域收到后会重设画布并重绘，
    // 所以不需要再补一条 layout；自己那行的 openid 变化时才单独下发。
    postLayout();
    if (selfOpenid.length > 0) {
      post({ type: RANK_MESSAGE_SELF, openid: selfOpenid });
    }
    log('rank panel open');
    return true;
  };

  const close = (): boolean => {
    if (state === 'closed' || state === 'closing') {
      return false;
    }
    state = 'closing';
    animationStartedAt = clock.now();
    post({ type: RANK_MESSAGE_CLOSE });
    return true;
  };

  const finishClose = (): void => {
    state = 'closed';
    clearOverlay();
    options.onClose?.();
  };

  const clearOverlay = (): void => {
    if (context === null || options.canvas === null) {
      return;
    }
    tryCall(() => {
      context.clearRect(0, 0, options.canvas!.width, options.canvas!.height);
      return true;
    });
  };

  const render = (): boolean => {
    if (state === 'closed' || context === null || options.canvas === null) {
      return false;
    }
    const elapsed = clock.now() - animationStartedAt;
    const closing = state === 'closing';
    const animation = panelAnimation(elapsed, closing);

    const sharedCanvas = tryCall(() => openDataContext?.canvas ?? null) ?? null;
    if (sharedCanvas !== null) {
      drawSharedCanvas(context, options.canvas, sharedCanvas, animation.opacity);
    }

    if (!isAnimationActive(elapsed)) {
      if (state === 'opening') {
        state = 'open';
      } else if (closing) {
        finishClose();
      }
    }
    return true;
  };

  const onTouchEnd = (x: number, y: number): boolean => {
    if (state === 'closed') {
      return false;
    }
    const press = pressedAt;
    pressedAt = null;
    if (press === null) {
      // 没有按下起点（事件不配对）：整个事件交给面板吃掉，避免误劈一刀。
      return true;
    }
    // 位移过大视为滑动／拖动视角，不当作点击。
    if (Math.abs(x - press.x) > TAP_MOVE_TOLERANCE || Math.abs(y - press.y) > TAP_MOVE_TOLERANCE) {
      return true;
    }
    const action = hitTestAction(viewport, x, y);
    if (action === null) {
      // 点在面板外：收起弹窗（比逼玩家找 × 更顺手），点在面板内空白处：无动作。
      if (!insidePanel(viewport, x, y)) {
        close();
      }
      return true;
    }
    switch (action) {
      case 'prev':
        post({ type: RANK_MESSAGE_NAV, delta: -1 });
        break;
      case 'next':
        post({ type: RANK_MESSAGE_NAV, delta: 1 });
        break;
      case 'close':
        close();
        break;
      default:
        break;
    }
    return true;
  };

  return {
    open,
    close,
    isBlocking: () => state !== 'closed',
    render,
    onTouchStart(x, y) {
      if (state === 'closed') {
        return;
      }
      pressedAt = { x, y };
    },
    onTouchEnd,
    resize(nextViewport, nextPixelRatio) {
      const width = Math.max(1, nextViewport.width);
      const height = Math.max(1, nextViewport.height);
      const changed = width !== viewport.width || height !== viewport.height;
      viewport = { width, height };
      if (nextPixelRatio !== undefined) {
        pixelRatio = normalizeRatio(nextPixelRatio);
      }
      if (!changed) {
        return;
      }
      if (state !== 'closed') {
        // 只发 layout：子域自持页码与数据，不需要重新拉取。
        post({ type: RANK_MESSAGE_LAYOUT, width, height, scale: pixelRatio });
      }
    },
    setSelfOpenid(openid) {
      const next = typeof openid === 'string' ? openid : '';
      if (next === selfOpenid) {
        return;
      }
      selfOpenid = next;
      if (state !== 'closed') {
        post({ type: RANK_MESSAGE_SELF, openid: next });
      }
    },
    dispose() {
      state = 'closed';
      pressedAt = null;
      clearOverlay();
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 贴图                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 把 sharedCanvas 贴到屏幕。
 *
 * 子域按 `viewport × pixelRatio` 出图，主域原样铺满整屏（不做缩放）：
 * 缩放会让画布边缘露出缝隙，而 sharedCanvas 自带的那层半透明遮罩
 * 本身已经是「贴住全屏」的坐标系，任何偏移都会露底。
 *
 * 入场动效因此只做透明度——也是在「看一眼就走」的界面里最不抢戏的做法。
 */
function drawSharedCanvas(
  ctx: PanelCanvas2D,
  screenCanvas: { readonly width: number; readonly height: number },
  sharedCanvas: unknown,
  opacity: number,
): void {
  tryCall(() => {
    ctx.globalCompositeOperation = 'source-over';
    // 整屏重铺：sharedCanvas 自带遮罩，主域不需要另画半透明底。
    ctx.clearRect(0, 0, screenCanvas.width, screenCanvas.height);
    ctx.globalAlpha = Math.max(0, Math.min(1, opacity));
    ctx.drawImage(sharedCanvas, 0, 0, screenCanvas.width, screenCanvas.height);
    ctx.globalAlpha = 1;
    return true;
  });
}

/* -------------------------------------------------------------------------- */
/* 几何                                                                        */
/* -------------------------------------------------------------------------- */

/** 命中：按钮 → 动作。 */
function hitTestAction(
  viewport: { readonly width: number; readonly height: number },
  x: number,
  y: number,
): RankHitRegion['action'] | null {
  // 复用子域同一套几何：rankLayout.hitTest 需要一个 layout，而主域没有榜单数据，
  // 所以这里走 hitRegionsFor + 本地优先级判定，保证两边坐标完全一致。
  const regions = hitRegionsFor(viewport.width, viewport.height);
  const ordered = [...regions].sort((a, b) => priority(a.action) - priority(b.action));
  for (const region of ordered) {
    if (inside(region.rect, x, y)) {
      return region.action;
    }
  }
  return null;
}

/** 点是否面板内（用于「点外面关闭」）。 */
function insidePanel(
  viewport: { readonly width: number; readonly height: number },
  x: number,
  y: number,
): boolean {
  const rect = panelRectFor(viewport.width, viewport.height);
  return inside(rect, x, y);
}

function priority(action: RankHitRegion['action']): number {
  return action === 'close' ? 0 : action === 'prev' ? 1 : 2;
}

function inside(rect: { readonly x: number; readonly y: number; readonly width: number; readonly height: number }, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

/** 由 viewport 求面板矩形（转发给 rankLayout，避免几何二写）。 */
function panelRectFor(
  width: number,
  height: number,
): { readonly x: number; readonly y: number; readonly width: number; readonly height: number } {
  return computePanelRect(width, height);
}

/* -------------------------------------------------------------------------- */
/* 环境                                                                        */
/* -------------------------------------------------------------------------- */

function resolveContext(
  canvas: RankPanelOptions['canvas'],
): PanelCanvas2D | null {
  if (canvas === null) {
    return null;
  }
  return tryCall(() => (canvas.getContext('2d') as unknown as PanelCanvas2D | null) ?? null);
}

function resolveOpenDataContext(api: WxApi | null): WxOpenDataContext | null {
  if (api === null) {
    return null;
  }
  const getOpenDataContext = api.getOpenDataContext;
  if (getOpenDataContext === undefined) {
    return null;
  }
  return tryCall(() => getOpenDataContext.call(api) ?? null);
}

function normalizeRatio(value: number | undefined): number {
  if (value === undefined || !Number.isFinite(value) || value <= 0) {
    return 1;
  }
  return Math.min(Math.max(value, 1), RANK_MAX_RENDER_SCALE);
}
