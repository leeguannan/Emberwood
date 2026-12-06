/**
 * Emberwood（燃薪）· 好友守夜榜的排版几何
 *
 * 排版之所以独立成模块，是因为它有**两个消费者**：
 * 1. 开放数据域把榜单画到 SharedCanvas 上；
 * 2. 主域把 SharedCanvas 贴到弹窗里，并把玩家的点击换算成「上一页 / 下一页 / 关闭」。
 *
 * 两者必须对同一套坐标有完全一致的理解，否则会出现「看得见点不着」。
 * 所以这里只做纯几何：输入视口尺寸，输出矩形与锚点，不碰 wx、不碰 Canvas API。
 */

import {
  RANK_AVATAR_RATIO,
  RANK_PAGE_SIZE,
  RANK_PANEL_ANIM_MS,
  RANK_PANEL_GUTTER,
  RANK_PANEL_MAX_HEIGHT_RATIO,
  RANK_PANEL_MAX_WIDTH,
  RANK_ROW_HEIGHT,
} from './constants.ts';
import { pageCountOf } from './rankModel.ts';
import type { RankPage, RankedEntry } from './rankModel.ts';

/* -------------------------------------------------------------------------- */
/* 类型                                                                        */
/* -------------------------------------------------------------------------- */

/** 矩形（左上角 + 宽高，单位 CSS px）。 */
export interface Rect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** 点击区域：名字 + 矩形，主域据此把触点换算成动作。 */
export interface RankHitRegion {
  readonly action: 'prev' | 'next' | 'close';
  readonly rect: Rect;
}

/** 一行榜单的排版结果。 */
export interface RankRowLayout {
  /** 名次徽章中心点。 */
  readonly badge: { readonly x: number; readonly y: number };
  /** 头像矩形。 */
  readonly avatar: Rect;
  /** 昵称基线锚点（左对齐、垂直居中）。 */
  readonly nickname: { readonly x: number; readonly y: number };
  /** 守夜时长锚点（右对齐、垂直居中）。 */
  readonly watch: { readonly x: number; readonly y: number };
  /** 劈柴数锚点（右对齐，时长下方）。 */
  readonly splits: { readonly x: number; readonly y: number };
  /** 整行矩形（用于交替底色与点击高亮）。 */
  readonly rect: Rect;
}

/** 整个面板的排版结果。 */
export interface RankLayout {
  /** 视口尺寸（CSS px）。 */
  readonly viewport: { readonly width: number; readonly height: number };
  /** 面板矩形。 */
  readonly panel: Rect;
  /** 标题基线锚点（居中）。 */
  readonly title: { readonly x: number; readonly y: number };
  /** 副标题 / 分页文案锚点（居中）。 */
  readonly subtitle: { readonly x: number; readonly y: number };
  /** 列表区矩形。 */
  readonly list: Rect;
  /** 每行结果（长度 = 本页实际行数）。 */
  readonly rows: readonly RankRowLayout[];
  /** 点击区域。 */
  readonly hits: readonly RankHitRegion[];
  /** 事件栏（「每天 22:00 后榜单刷新」之类）锚点。 */
  readonly footnote: { readonly x: number; readonly y: number };
  /** 字号。 */
  readonly font: {
    readonly title: number;
    readonly subtitle: number;
    readonly nickname: number;
    readonly value: number;
    readonly badge: number;
  };
}

/* -------------------------------------------------------------------------- */
/* 基本量                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 面板尺寸：宽度不超过 `RANK_PANEL_MAX_WIDTH` 与「视口宽减两侧留白」，
 * 高度不超过视口的 `RANK_PANEL_MAX_HEIGHT_RATIO`（小屏才能露出背后的篝火）。
 */
export function computePanelRect(viewportWidth: number, viewportHeight: number): Rect {
  const safeWidth = Math.max(1, viewportWidth);
  const safeHeight = Math.max(1, viewportHeight);
  const maxWidth = Math.min(RANK_PANEL_MAX_WIDTH, safeWidth - RANK_PANEL_GUTTER * 2);
  const width = Math.max(200, maxWidth);
  const rowCount = RANK_PAGE_SIZE;
  // 标题区 + 列表区 + 底栏，都由行高派生，保证改字号不会把面板撑破。
  const headerHeight = RANK_ROW_HEIGHT * 1.1;
  const footerHeight = RANK_ROW_HEIGHT * 0.78;
  const desiredHeight = headerHeight + RANK_ROW_HEIGHT * rowCount + footerHeight;
  const maxHeight = Math.min(desiredHeight, safeHeight * RANK_PANEL_MAX_HEIGHT_RATIO);
  return {
    x: (safeWidth - width) / 2,
    y: (safeHeight - maxHeight) / 2,
    width,
    height: maxHeight,
  };
}

/** 头像边长：由行高派生，保证不越出行的上下沿。 */
export function avatarSizeFor(rowHeight: number): number {
  return Math.max(16, Math.floor(Math.min(rowHeight * RANK_AVATAR_RATIO, rowHeight - 12)));
}

/** 字号缩放：以 375pt 宽为基准，宽屏放大但封顶 1.35。 */
export function fontScaleFor(panelWidth: number): number {
  const base = 375;
  const raw = panelWidth / base;
  return Math.min(1.35, Math.max(0.8, raw));
}

/**
 * 总页数：至少 1 页（空榜也要有「暂无记录」的一页）。
 * 这里只为排版服务，数据侧的真值来自 `rankModel.pageCountOf`。
 */
export function layoutPageCount(totalEntries: number): number {
  return pageCountOf(totalEntries, RANK_PAGE_SIZE);
}

/* -------------------------------------------------------------------------- */
/* 点击区域                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 只算按钮几何（不依赖榜单数据）。
 *
 * 主域并不知道子域的翻页状态，但它必须能命中「上一页 / 下一页 / 关闭」，
 * 所以按钮矩形必须能独立于 `page` 求出。子域排版与主域命中共用这一个函数，
 * 是不会出现「看得见点不着」的根本保证。
 */
export function computeHitRegions(panel: Rect): readonly RankHitRegion[] {
  const paddingX = RANK_PANEL_GUTTER;
  const footerHeight = RANK_ROW_HEIGHT * 0.78;
  const footnoteY = panel.y + panel.height - footerHeight / 2;
  const buttonSize = Math.max(28, Math.round(RANK_ROW_HEIGHT * 0.6));
  const closeSize = Math.max(28, Math.round(RANK_ROW_HEIGHT * 0.52));
  const listLeft = panel.x + paddingX;
  const listWidth = Math.max(0, panel.width - paddingX * 2);
  return [
    {
      action: 'prev',
      rect: {
        x: listLeft,
        y: footnoteY - buttonSize / 2,
        width: buttonSize * 2,
        height: buttonSize,
      },
    },
    {
      action: 'next',
      rect: {
        x: listLeft + listWidth - buttonSize * 2,
        y: footnoteY - buttonSize / 2,
        width: buttonSize * 2,
        height: buttonSize,
      },
    },
    {
      action: 'close',
      rect: {
        x: panel.x + panel.width - closeSize - paddingX * 0.5,
        y: panel.y + paddingX * 0.35,
        width: closeSize,
        height: closeSize,
      },
    },
  ];
}

/** 只要视口尺寸就能算出的点击区域（主域命中用）。 */
export function hitRegionsFor(viewportWidth: number, viewportHeight: number): readonly RankHitRegion[] {
  return computeHitRegions(computePanelRect(viewportWidth, viewportHeight));
}

/* -------------------------------------------------------------------------- */
/* 主排版                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 计算整面板排版。
 *
 * 行数按「本页实际条目数」而不是固定 8 行来排：空榜时不该白留 8 根行。
 * 但如果条目数少于页容量，列表区仍然保持满高，底栏位置才稳定（翻页时不会跳）。
 */
export function computeRankLayout(
  viewportWidth: number,
  viewportHeight: number,
  page: RankPage,
): RankLayout {
  const panel = computePanelRect(viewportWidth, viewportHeight);
  const scale = fontScaleFor(panel.width);
  const font = {
    title: Math.round(20 * scale),
    subtitle: Math.round(12 * scale),
    nickname: Math.round(15 * scale),
    value: Math.round(13 * scale),
    badge: Math.round(14 * scale),
  };
  const paddingX = RANK_PANEL_GUTTER;
  const headerHeight = RANK_ROW_HEIGHT * 1.1;
  const footerHeight = RANK_ROW_HEIGHT * 0.78;
  const listTop = panel.y + headerHeight;
  const listHeight = Math.max(0, panel.height - headerHeight - footerHeight);
  const list: Rect = {
    x: panel.x + paddingX,
    y: listTop,
    width: Math.max(0, panel.width - paddingX * 2),
    height: listHeight,
  };
  const rows = layoutRows(page.entries, list, scale);
  const centerX = panel.x + panel.width / 2;
  const footnoteY = panel.y + panel.height - footerHeight / 2;
  return {
    viewport: { width: viewportWidth, height: viewportHeight },
    panel,
    title: { x: centerX, y: panel.y + headerHeight * 0.42 },
    subtitle: { x: centerX, y: panel.y + headerHeight * 0.82 },
    list,
    rows,
    hits: computeHitRegions(panel),
    footnote: { x: centerX, y: footnoteY },
    font,
  };
}

/** 排一页的行。 */
function layoutRows(entries: readonly RankedEntry[], list: Rect, scale: number): readonly RankRowLayout[] {
  // 行高按「列表可用高 / 页容量」收缩，但不超过标准行高，并取整到整数像素。
  //
  // 必须取整：行高是 list.height / 8 这种除不尽的数，逐行累加会让相邻行
  // 出现 ±0.01 的重叠或缝隙。视觉上看不出来，但「渲染与命中共用同一套几何」
  // 的前提是边界唯一，所以这里把它收口成整数像素。
  const capacity = Math.max(1, RANK_PAGE_SIZE);
  const rawRowHeight =
    list.height > 0 ? Math.min(RANK_ROW_HEIGHT, list.height / capacity) : RANK_ROW_HEIGHT;
  const rowHeight = Math.max(1, Math.floor(rawRowHeight));
  const avatar = avatarSizeFor(rowHeight);
  const valueWidth = Math.round(92 * scale);
  const badgeOffset = Math.round(30 * scale);
  const gap = Math.round(10 * scale);
  const listTop = Math.round(list.y);
  return entries.map((_entry, index) => {
    const top = listTop + rowHeight * index;
    const centerY = top + rowHeight / 2;
    const avatarX = list.x + badgeOffset;
    const textX = avatarX + avatar + gap;
    const valueRight = list.x + list.width;
    return {
      badge: { x: list.x + badgeOffset / 2, y: centerY },
      avatar: { x: avatarX, y: centerY - avatar / 2, width: avatar, height: avatar },
      nickname: { x: textX, y: centerY - Math.round(4 * scale) },
      watch: { x: valueRight, y: centerY - Math.round(6 * scale) },
      splits: { x: valueRight, y: centerY + Math.round(12 * scale) },
      rect: {
        x: list.x,
        y: top,
        width: Math.min(list.width, textX + valueWidth + 4 - list.x),
        height: rowHeight,
      },
    };
  });
}

/* -------------------------------------------------------------------------- */
/* 命中测试                                                                    */
/* -------------------------------------------------------------------------- */

/** 点是否落在矩形内。 */
export function rectContains(rect: Rect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

/**
 * 把视口坐标换算成动作。
 *
 * 注意：主域拿到的是**主 Canvas 坐标**，与子域 SharedCanvas 使用同一套
 * CSS px 坐标系（主域按 `canvas.width / layout.viewport.width` 缩放绘制即可），
 * 因此这里直接用视口坐标做命中，不需要额外变换。
 */
export function hitTest(layout: RankLayout, x: number, y: number): RankHitRegion['action'] | null {
  // 关闭按钮优先级最高：它压在面板右上角，先判它避免被列表区吃掉。
  const ordered = [...layout.hits].sort((a, b) => hitPriority(a.action) - hitPriority(b.action));
  for (const hit of ordered) {
    if (rectContains(hit.rect, x, y)) {
      return hit.action;
    }
  }
  return null;
}

function hitPriority(action: RankHitRegion['action']): number {
  if (action === 'close') {
    return 0;
  }
  if (action === 'prev') {
    return 1;
  }
  return 2;
}

/* -------------------------------------------------------------------------- */
/* 动效                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 面板入场/退场的透明度与缩放。
 *
 * 只做 `RANK_PANEL_ANIM_MS` 的短促淡入——弹窗是「看一眼就走」的界面，
 * 长动效会让玩家以为游戏卡了（也违背克制的产品基调）。
 */
export function panelAnimation(elapsedMs: number, closing = false): { opacity: number; scale: number } {
  const duration = Math.max(1, RANK_PANEL_ANIM_MS);
  // NaN 会让下面的夹取失效（Math.max(0, NaN) 仍是 NaN），必须显式收口。
  const progress = Number.isFinite(elapsedMs) ? elapsedMs / duration : 0;
  const raw = Math.min(1, Math.max(0, progress));
  const t = closing ? 1 - raw : raw;
  const eased = t * t * (3 - 2 * t);
  return { opacity: eased, scale: 0.94 + eased * 0.06 };
}

/** 该帧是否还需要继续请求下一帧。 */
export function isAnimationActive(elapsedMs: number): boolean {
  return elapsedMs < RANK_PANEL_ANIM_MS;
}
