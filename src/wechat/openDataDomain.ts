/**
 * Emberwood（燃薪）· 开放数据域（子域）运行时
 *
 * 微信小游戏的开放数据域是一个**独立 JS 环境**：它不能碰主域变量、不能访问 DOM，
 * 只能通过 `wx.onMessage` 收主域消息，并且只有它能调
 * `wx.getFriendCloudStorage` 读到好友的托管数据。
 *
 * 所以好友榜的画法被固定成这条链路：
 *
 *   主域（rankPanel）--postMessage--> 开放域（本文件）
 *                                    读取好友 KV → 排名 → 画到 sharedCanvas
 *   主域  <--drawImage(sharedCanvas)  把同一张画布贴成 Three.js 纹理
 *
 * 本文件因此**不返回任何数据给主域**（开放域没有回传通道）。主域只负责
 * 转发点击与贴图，翻页越界、空榜、异常都在子域内部消化。
 */

import {
  RANK_PAGE_SIZE,
  RANK_MESSAGE_CLOSE,
  RANK_MESSAGE_LAYOUT,
  RANK_MESSAGE_NAV,
  RANK_MESSAGE_OPEN,
  RANK_MESSAGE_SELF,
  RANK_MAX_RENDER_SCALE,
} from './constants.ts';
import {
  clampPageIndex,
  pageCountOf,
  parseRankEntries,
  rankEntries,
  sliceRankPage,
} from './rankModel.ts';
import type { RankPage, RankEntry, RankedEntry } from './rankModel.ts';
import { computeRankLayout } from './rankLayout.ts';
import { paintRankPanel } from './rankPainter.ts';
import type { RankCanvas2D, AvatarLookup } from './rankPainter.ts';
import type { WxApi, WxCanvas, WxImage, WxUserGameData } from './platform.ts';

/* -------------------------------------------------------------------------- */
/* 消息协议                                                                    */
/* -------------------------------------------------------------------------- */

/** 主域下发的榜单消息（字段全部可选，防止老版本主域漏字段把子域打崩）。 */
export interface RankOpenMessage {
  readonly type: typeof RANK_MESSAGE_OPEN;
  /** 视口宽（逻辑 px）。 */
  readonly width?: number;
  /** 视口高（逻辑 px）。 */
  readonly height?: number;
  /** 渲染倍率（主域按自身 dpr 下发，子域不自行推断）。 */
  readonly scale?: number;
}

/** 翻页消息。 */
export interface RankNavMessage {
  readonly type: typeof RANK_MESSAGE_NAV;
  /** +1 下一页 / -1 上一页。 */
  readonly delta?: number;
}

/** 排版更新（旋屏 / 窗口尺寸变化）。 */
export interface RankLayoutMessage {
  readonly type: typeof RANK_MESSAGE_LAYOUT;
  readonly width?: number;
  readonly height?: number;
  readonly scale?: number;
}

/** 自身 openid（主域若从后端拿到则下发；拿不到就不高亮）。 */
export interface RankSelfMessage {
  readonly type: typeof RANK_MESSAGE_SELF;
  readonly openid?: string;
}

/** 关闭消息。 */
export interface RankCloseMessage {
  readonly type: typeof RANK_MESSAGE_CLOSE;
}

/** 子域能收到的消息集合。 */
export type RankDomainMessage =
  | RankOpenMessage
  | RankNavMessage
  | RankLayoutMessage
  | RankSelfMessage
  | RankCloseMessage;

/* -------------------------------------------------------------------------- */
/* 选项                                                                        */
/* -------------------------------------------------------------------------- */

/** 子域运行时选项。 */
export interface OpenDataDomainOptions {
  /** 微信 API（必须含 onMessage / getFriendCloudStorage / getSharedCanvas）。 */
  readonly api: WxApi;
  /** 日志（默认静默，避免刷屏）。 */
  readonly onLog?: (message: string, detail?: unknown) => void;
}

/** 子域运行时句柄。 */
export interface OpenDataDomain {
  /** 当前是否处于打开态（主域可据此决定要不要贴图）。 */
  isOpen(): boolean;
  /** 主动请求一次重绘（头像异步到达后使用）。 */
  redraw(): void;
  /** 卸载：移除消息监听，不再绘制。 */
  dispose(): void;
}

/* -------------------------------------------------------------------------- */
/* 默认值                                                                      */
/* -------------------------------------------------------------------------- */

const DEFAULT_VIEWPORT_WIDTH = 375;
const DEFAULT_VIEWPORT_HEIGHT = 667;

/* -------------------------------------------------------------------------- */
/* 实现                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 创建开放数据域运行时。
 *
 * 必须在子域入口（`openDataContext/index.js` 的顶层）调用——
 * `wx.onMessage` 只有一次注册机会，晚了就收不到主域第一条 open 消息。
 */
export function createOpenDataDomain(options: OpenDataDomainOptions): OpenDataDomain {
  const { api } = options;
  const log = options.onLog ?? ((): void => undefined);

  const canvas = resolveSharedCanvas(api);
  const ctx = canvas === null ? null : resolveContext(canvas);

  let open = false;
  let viewportWidth = DEFAULT_VIEWPORT_WIDTH;
  let viewportHeight = DEFAULT_VIEWPORT_HEIGHT;
  let renderScale = 1;
  let pageIndex = 0;
  let entries: readonly RankEntry[] = [];
  let ranked: readonly RankedEntry[] = [];
  let loading = false;
  let ready = false;
  let errorText: string | undefined;
  let selfOpenid = '';
  let disposed = false;

  const avatars = new Map<string, WxImage>();
  const avatarFailed = new Set<string>();
  let redrawScheduled = false;

  const redraw = (): void => {
    if (disposed || !open || ctx === null || canvas === null) {
      return;
    }
    // 同一帧内多次请求只画一次。
    if (redrawScheduled) {
      return;
    }
    redrawScheduled = true;
    Promise.resolve().then(() => {
      redrawScheduled = false;
      draw();
    });
  };

  const draw = (): void => {
    if (disposed || !open || ctx === null || canvas === null) {
      return;
    }
    const page = currentPage();
    const layout = computeRankLayout(viewportWidth, viewportHeight, page);
    // 画布像素尺寸是「逻辑尺寸 × 倍率」，所以每次作画都要在缩放坐标系里，
    // 并用 save/restore 收口，避免倍率在多次重绘间累积。
    ctx.save();
    ctx.scale(renderScale, renderScale);
    ctx.clearRect(0, 0, viewportWidth, viewportHeight);
    paintRankPanel(ctx, {
      layout,
      page,
      selfOpenid,
      ready,
      ...(errorText === undefined ? {} : { errorText }),
      avatarOf: avatarLookup,
    });
    ctx.restore();
  };

  /** 总页数（空榜也有一页）。数据侧的真值由 rankModel 决定，这里只取页数。 */
  const pageCountOfRanked = (): number => pageCountOf(ranked.length, RANK_PAGE_SIZE);

  const currentPage = (): RankPage =>
    sliceRankPage(ranked, clampPageIndex(pageIndex, pageCountOfRanked()), RANK_PAGE_SIZE);

  const avatarLookup: AvatarLookup = (entry) => {
    const url = entry.avatarUrl;
    if (url.length === 0 || avatarFailed.has(url)) {
      return null;
    }
    const cached = avatars.get(url);
    if (cached !== undefined) {
      return cached;
    }
    requestAvatar(url);
    return null;
  };

  const requestAvatar = (url: string): void => {
    const createImage = api.createImage;
    if (createImage === undefined) {
      avatarFailed.add(url);
      return;
    }
    // 先占位，防止同一头像在一帧内被重复请求。
    const placeholder = createImage();
    avatars.set(url, placeholder);
    let settled = false;
    const settle = (ok: boolean): void => {
      if (settled) {
        return;
      }
      settled = true;
      if (!ok) {
        avatars.delete(url);
        avatarFailed.add(url);
      }
      redraw();
    };
    placeholder.onload = () => {
      settle(true);
    };
    placeholder.onerror = () => {
      settle(false);
    };
    // 只依赖 onload / onerror：开放域里没有可靠的定时器保证，
    // 也不值得为一个头像去轮询占用帧预算。图迟迟不来就一直是占位圆。
    placeholder.src = url;
  };

  const applyExtent = (width: unknown, height: unknown, scale: unknown): void => {
    const nextWidth = toFinitePositive(width, viewportWidth);
    const nextHeight = toFinitePositive(height, viewportHeight);
    const nextScale = clampScale(scale, renderScale);
    const changed =
      nextWidth !== viewportWidth || nextHeight !== viewportHeight || nextScale !== renderScale;
    viewportWidth = nextWidth;
    viewportHeight = nextHeight;
    renderScale = nextScale;
    resizeCanvas(nextWidth, nextHeight, nextScale);
    if (changed) {
      redraw();
    }
  };

  /**
   * 改 sharedCanvas 尺寸会**清空内容**，所以必须紧跟一次重绘。
   * 尺寸按整数像素分配，避免半像素导致的高清屏糊边。
   */
  const resizeCanvas = (width: number, height: number, scale: number): void => {
    if (canvas === null) {
      return;
    }
    const pixelWidth = Math.max(1, Math.round(width * scale));
    const pixelHeight = Math.max(1, Math.round(height * scale));
    if (canvas.width !== pixelWidth) {
      canvas.width = pixelWidth;
    }
    if (canvas.height !== pixelHeight) {
      canvas.height = pixelHeight;
    }
  };

  /** 拉取好友托管数据。 */
  const loadFriends = (): void => {
    if (loading) {
      return;
    }
    const getFriendCloudStorage = api.getFriendCloudStorage;
    if (getFriendCloudStorage === undefined) {
      ready = false;
      errorText = '当前微信版本不支持好友榜';
      redraw();
      return;
    }
    loading = true;
    ready = false;
    errorText = undefined;
    redraw();
    getFriendCloudStorage({
      keyList: ['ranxin_best_sec', 'ranxin_splits'],
      success: (result) => {
        loading = false;
        entries = parseRankEntries((result.data ?? []) as readonly WxUserGameData[]);
        ranked = rankEntries(entries);
        pageIndex = 0;
        ready = true;
        errorText = undefined;
        log('friend rank loaded', { count: ranked.length });
        // 头像在首次绘制时批量发起。
        redraw();
      },
      fail: (error) => {
        loading = false;
        ready = false;
        errorText = '好友榜加载失败，稍后再试';
        log('friend rank failed', error);
        redraw();
      },
    });
  };

  const handleMessage = (raw: unknown): void => {
    if (disposed || raw === null || typeof raw !== 'object') {
      return;
    }
    const message = raw as Partial<RankDomainMessage>;
    switch (message.type) {
      case RANK_MESSAGE_OPEN: {
        const openMessage = message as RankOpenMessage;
        open = true;
        applyExtent(openMessage.width, openMessage.height, openMessage.scale);
        if (entries.length === 0) {
          loadFriends();
        } else {
          redraw();
        }
        return;
      }
      case RANK_MESSAGE_LAYOUT: {
        const layoutMessage = message as RankLayoutMessage;
        applyExtent(layoutMessage.width, layoutMessage.height, layoutMessage.scale);
        return;
      }
      case RANK_MESSAGE_NAV: {
        const navMessage = message as RankNavMessage;
        if (!open) {
          return;
        }
        const delta = typeof navMessage.delta === 'number' && Number.isFinite(navMessage.delta) ? Math.trunc(navMessage.delta) : 0;
        if (delta === 0) {
          return;
        }
        const nextIndex = clampPageIndex(pageIndex + delta, pageCountOfRanked());
        if (nextIndex === pageIndex) {
          return;
        }
        pageIndex = nextIndex;
        redraw();
        return;
      }
      case RANK_MESSAGE_SELF: {
        const selfMessage = message as RankSelfMessage;
        const nextOpenid = typeof selfMessage.openid === 'string' ? selfMessage.openid : '';
        if (nextOpenid === selfOpenid) {
          return;
        }
        selfOpenid = nextOpenid;
        redraw();
        return;
      }
      case RANK_MESSAGE_CLOSE: {
        open = false;
        return;
      }
      default:
        return;
    }
  };

  api.onMessage?.(handleMessage);

  return {
    isOpen: () => open,
    redraw,
    dispose: () => {
      disposed = true;
      open = false;
      avatars.clear();
      avatarFailed.clear();
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 环境探测                                                                    */
/* -------------------------------------------------------------------------- */

/** 取 sharedCanvas；环境不支持时返回 null（主域会画降级提示）。 */
function resolveSharedCanvas(api: WxApi): WxCanvas | null {
  const getSharedCanvas = api.getSharedCanvas;
  if (getSharedCanvas === undefined) {
    return null;
  }
  try {
    return getSharedCanvas() ?? null;
  } catch {
    return null;
  }
}

/** 取 2D 上下文；开放域只支持 2d。 */
function resolveContext(canvas: WxCanvas): RankCanvas2D | null {
  try {
    return (canvas.getContext('2d') as unknown as RankCanvas2D | null) ?? null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* 数值工具                                                                    */
/* -------------------------------------------------------------------------- */

function toFinitePositive(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.min(Math.round(value), 4_096);
}

function clampScale(value: unknown, fallback: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return fallback;
  }
  return Math.min(Math.max(value, 1), RANK_MAX_RENDER_SCALE);
}
