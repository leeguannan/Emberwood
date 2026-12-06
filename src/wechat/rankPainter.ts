/**
 * Emberwood（燃薪）· 好友守夜榜的开放数据域绘制
 *
 * 这一层只认一个**最小 2D 上下文接口**（`RankCanvas2D`），不认 `wx`：
 * - 开放数据域里传 `sharedCanvas.getContext('2d')` 进来即可；
 * - 单测里传一个记录调用的假上下文，就能验证「空榜画了提示语」「前三名有奖牌色」
 *   这类分支，而不需要在 Node 里造 Canvas。
 *
 * 绘制风格与游戏内 HUD 一致：深炭底 + 暖火描边 + 米白字，不用任何图片素材
 * （开放数据域只能加载微信 CDN / 代码包资源，纯矢量绘制最稳）。
 */

import { NICKNAME_FALLBACK, formatNightWatch, rankBadgeText } from './rankModel.ts';
import type { RankPage, RankedEntry } from './rankModel.ts';
import type { RankLayout, RankRowLayout, Rect } from './rankLayout.ts';
import { RANK_MEDAL_COLORS } from './constants.ts';

/* -------------------------------------------------------------------------- */
/* 上下文接口                                                                  */
/* -------------------------------------------------------------------------- */

/** 绘制用到的 2D 上下文子集（开放域老基础库也有这些方法）。 */
export interface RankCanvas2D {
  fillStyle: string | CanvasGradientLike | CanvasPatternLike;
  strokeStyle: string | CanvasGradientLike | CanvasPatternLike;
  lineWidth: number;
  globalAlpha: number;
  font: string;
  textAlign: 'left' | 'center' | 'right';
  textBaseline: 'top' | 'middle' | 'bottom' | 'alphabetic';
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, start: number, end: number, ccw?: boolean): void;
  fill(): void;
  stroke(): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): { readonly width: number };
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): CanvasGradientLike;
}

/** 渐变（只为类型宽松，避免依赖 DOM 的 CanvasGradient）。 */
export interface CanvasGradientLike {
  addColorStop(offset: number, color: string): void;
}

/** 图案占位（不使用，仅为联合类型完整性）。 */
export interface CanvasPatternLike {
  readonly __pattern?: never;
}

/* -------------------------------------------------------------------------- */
/* 调色                                                                       */
/* -------------------------------------------------------------------------- */

/** 面板配色（与篝火 HUD 同一套暖色）。 */
export const RANK_COLORS = {
  /** 遮罩：半透明深炭，让背后的篝火仍可见。 */
  scrim: 'rgba(10, 8, 7, 0.62)',
  panelTop: 'rgba(38, 28, 24, 0.97)',
  panelBottom: 'rgba(22, 16, 14, 0.98)',
  panelStroke: 'rgba(246, 201, 107, 0.42)',
  title: '#f6c96b',
  subtitle: 'rgba(232, 219, 203, 0.62)',
  nickname: '#f2e7d9',
  value: '#ffb953',
  splits: 'rgba(232, 219, 203, 0.66)',
  rowEven: 'rgba(255, 255, 255, 0.03)',
  rowSelf: 'rgba(246, 201, 107, 0.13)',
  selfStroke: 'rgba(246, 201, 107, 0.55)',
  badgeText: '#1a1411',
  empty: 'rgba(232, 219, 203, 0.55)',
  avatarBg: 'rgba(255, 255, 255, 0.07)',
} as const;

/** 面板圆角半径（按面板宽度派生）。 */
export function panelRadius(panelWidth: number): number {
  return Math.max(8, Math.round(panelWidth * 0.028));
}

/* -------------------------------------------------------------------------- */
/* 头像                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 头像来源：开放域只能用本地图或微信 CDN 图，且**下载是异步的**。
 * 绘制时同步取缓存，取不到就先画占位——一帧没头像是可接受的，
 * 为了等头像把整榜卡住才是不可接受的。
 */
export type AvatarLookup = (entry: RankedEntry) => unknown | null;

/* -------------------------------------------------------------------------- */
/* 主绘制                                                                      */
/* -------------------------------------------------------------------------- */

/** 绘制一次榜单所需的数据。 */
export interface RankPaintModel {
  readonly layout: RankLayout;
  readonly page: RankPage;
  /** 自己的 openid：用于高亮自己那行（找不到就都不高亮）。 */
  readonly selfOpenid: string;
  /** 头像缓存查询。 */
  readonly avatarOf?: AvatarLookup;
  /** 是否已结束加载：false 时画「正在连接篝火…」。 */
  readonly ready?: boolean;
  /** 加载失败文案（非空时优先于空榜文案）。 */
  readonly errorText?: string;
  /** 面板整体透明度（入场动效用）。 */
  readonly opacity?: number;
}

/**
 * 画一屏榜单。
 *
 * 调用方负责在 `layout.viewport` 的坐标系里建立缩放（`ctx.scale(dpr, dpr)`），
 * 本函数只按 CSS px 作画。
 */
export function paintRankPanel(ctx: RankCanvas2D, model: RankPaintModel): void {
  const { layout, page } = model;
  const { viewport } = layout;
  const opacity = clamp01(model.opacity ?? 1);

  ctx.save();
  ctx.globalAlpha = opacity;

  // 1. 遮罩
  ctx.fillStyle = RANK_COLORS.scrim;
  ctx.fillRect(0, 0, viewport.width, viewport.height);

  // 2. 面板
  paintPanelBody(ctx, layout.panel);

  // 3. 标题与副标题
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = RANK_COLORS.title;
  ctx.font = `600 ${layout.font.title}px "PingFang SC", "Helvetica Neue", sans-serif`;
  ctx.fillText('好友守夜榜', layout.title.x, layout.title.y, layout.panel.width - 24);

  ctx.fillStyle = RANK_COLORS.subtitle;
  ctx.font = `${layout.font.subtitle}px "PingFang SC", "Helvetica Neue", sans-serif`;
  ctx.fillText(paintSubtitle(model), layout.subtitle.x, layout.subtitle.y, layout.panel.width - 24);

  // 4. 列表
  if (page.entries.length === 0) {
    paintEmpty(ctx, model);
  } else {
    page.entries.forEach((entry, index) => {
      const row = layout.rows[index];
      if (row !== undefined) {
        paintRow(ctx, layout, row, entry, model.selfOpenid, index, model.avatarOf);
      }
    });
  }

  // 5. 底栏（页码 + 两侧箭头）
  paintFooter(ctx, model);

  ctx.restore();
}

/** 副标题：正常显示名次范围，异常时显示原因。 */
function paintSubtitle(model: RankPaintModel): string {
  if (model.errorText !== undefined && model.errorText.length > 0) {
    return model.errorText;
  }
  if (model.ready === false) {
    return '正在连接篝火…';
  }
  const { page } = model;
  if (page.total === 0) {
    return '还没有人留下守夜记录';
  }
  return `第 ${page.fromRank}-${page.toRank} 名 · 共 ${page.total} 位守夜人`;
}

/** 面板底：竖向渐变 + 暖色描边 + 内描边高光。 */
function paintPanelBody(ctx: RankCanvas2D, panel: Rect): void {
  const radius = panelRadius(panel.width);
  const gradient = ctx.createLinearGradient(panel.x, panel.y, panel.x, panel.y + panel.height);
  gradient.addColorStop(0, RANK_COLORS.panelTop);
  gradient.addColorStop(1, RANK_COLORS.panelBottom);

  traceRoundedRect(ctx, panel, radius);
  ctx.fillStyle = gradient;
  ctx.fill();

  ctx.lineWidth = 1.5;
  ctx.strokeStyle = RANK_COLORS.panelStroke;
  traceRoundedRect(ctx, { x: panel.x + 0.75, y: panel.y + 0.75, width: panel.width - 1.5, height: panel.height - 1.5 }, radius);
  ctx.stroke();
}

/** 空态文案（失败态优先）。 */
function paintEmpty(ctx: RankCanvas2D, model: RankPaintModel): void {
  const { layout } = model;
  const text = model.errorText !== undefined && model.errorText.length > 0 ? model.errorText : '暂无好友记录，先去劈一垛柴吧';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = RANK_COLORS.empty;
  const size = Math.round(layout.font.nickname);
  ctx.font = `${size}px "PingFang SC", "Helvetica Neue", sans-serif`;
  ctx.fillText(text, layout.list.x + layout.list.width / 2, layout.list.y + layout.list.height / 2, layout.list.width - 16);
}

/** 画一行。 */
function paintRow(
  ctx: RankCanvas2D,
  layout: RankLayout,
  row: RankRowLayout,
  entry: RankedEntry,
  selfOpenid: string,
  index: number,
  avatarOf: AvatarLookup | undefined,
): void {
  const isSelf = selfOpenid.length > 0 && entry.openid === selfOpenid;

  // 行底
  const rowRadius = Math.max(6, Math.round(row.rect.height * 0.22));
  if (isSelf) {
    traceRoundedRect(ctx, row.rect, rowRadius);
    ctx.fillStyle = RANK_COLORS.rowSelf;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = RANK_COLORS.selfStroke;
    ctx.stroke();
  } else if (index % 2 === 1) {
    traceRoundedRect(ctx, row.rect, rowRadius);
    ctx.fillStyle = RANK_COLORS.rowEven;
    ctx.fill();
  }

  // 名次：前三名是实心奖牌，其余是描边圆
  const medal = entry.rank <= RANK_MEDAL_COLORS.length ? RANK_MEDAL_COLORS[entry.rank - 1] : undefined;
  const badgeRadius = Math.round(row.rect.height * 0.19);
  ctx.beginPath();
  ctx.arc(row.badge.x, row.badge.y, badgeRadius, 0, Math.PI * 2, false);
  if (medal !== undefined) {
    ctx.fillStyle = medal;
    ctx.fill();
  } else {
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(232, 219, 203, 0.35)';
    ctx.stroke();
  }
  ctx.fillStyle = medal !== undefined ? RANK_COLORS.badgeText : RANK_COLORS.subtitle;
  ctx.font = `600 ${layout.font.badge}px "PingFang SC", "Helvetica Neue", sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(rankBadgeText(entry.rank), row.badge.x, row.badge.y);

  // 头像（同步取缓存；没有就先画圆底占位）
  const image = avatarOf?.(entry) ?? null;
  if (image !== null && image !== undefined) {
    ctx.save();
    beginCircleClip(ctx, row.avatar);
    ctx.drawImage(image, row.avatar.x, row.avatar.y, row.avatar.width, row.avatar.height);
    ctx.restore();
  } else {
    ctx.beginPath();
    ctx.arc(
      row.avatar.x + row.avatar.width / 2,
      row.avatar.y + row.avatar.height / 2,
      row.avatar.width / 2,
      0,
      Math.PI * 2,
      false,
    );
    ctx.fillStyle = RANK_COLORS.avatarBg;
    ctx.fill();
  }

  // 昵称（右界让给右侧数值区，避免长昵称压住时长）
  const valueLeft = row.watch.x - layout.font.value * 7.2;
  const nicknameMaxWidth = Math.max(24, valueLeft - row.nickname.x - 8);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = RANK_COLORS.nickname;
  ctx.font = `${layout.font.nickname}px "PingFang SC", "Helvetica Neue", sans-serif`;
  ctx.fillText(entry.nickname.length > 0 ? entry.nickname : NICKNAME_FALLBACK, row.nickname.x, row.nickname.y, nicknameMaxWidth);

  // 右侧数值
  ctx.textAlign = 'right';
  ctx.fillStyle = RANK_COLORS.value;
  ctx.font = `600 ${layout.font.value}px "PingFang SC", "Helvetica Neue", sans-serif`;
  ctx.fillText(formatNightWatch(entry.bestSec), row.watch.x, row.watch.y);

  ctx.fillStyle = RANK_COLORS.splits;
  ctx.font = `${layout.font.subtitle}px "PingFang SC", "Helvetica Neue", sans-serif`;
  ctx.fillText(`${entry.splits} 根`, row.splits.x, row.splits.y);
}

/** 底栏：页码点 + 两侧箭头。 */
function paintFooter(ctx: RankCanvas2D, model: RankPaintModel): void {
  const { layout, page } = model;
  const y = layout.footnote.y;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = page.pageIndex > 0 ? RANK_COLORS.value : 'rgba(232, 219, 203, 0.22)';
  ctx.font = `${layout.font.value}px "PingFang SC", "Helvetica Neue", sans-serif`;
  const prevX = layout.list.x + 14;
  ctx.fillText('‹', prevX, y);

  const nextX = layout.list.x + layout.list.width - 14;
  ctx.fillStyle = page.pageIndex < page.pageCount - 1 ? RANK_COLORS.value : 'rgba(232, 219, 203, 0.22)';
  ctx.fillText('›', nextX, y);

  ctx.fillStyle = RANK_COLORS.subtitle;
  ctx.font = `${layout.font.subtitle}px "PingFang SC", "Helvetica Neue", sans-serif`;
  const dots = page.pageCount <= 1 ? '每日刷新' : `${page.pageIndex + 1} / ${page.pageCount}`;
  ctx.fillText(dots, layout.footnote.x, y);
}

/* -------------------------------------------------------------------------- */
/* 路径工具                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 描一个圆角矩形路径。
 *
 * 不调用 `ctx.roundRect`：那是较新基础库才有的方法，小游戏老机型不一定支持；
 * 用 arcTo 的等价写法（这里用 arc 拼）更稳。
 */
export function traceRoundedRect(ctx: RankCanvas2D, rect: Rect, radius: number): void {
  const r = Math.max(0, Math.min(radius, rect.width / 2, rect.height / 2));
  if (r <= 0) {
    ctx.beginPath();
    ctx.moveTo(rect.x, rect.y);
    ctx.lineTo(rect.x + rect.width, rect.y);
    ctx.lineTo(rect.x + rect.width, rect.y + rect.height);
    ctx.lineTo(rect.x, rect.y + rect.height);
    ctx.closePath();
    return;
  }
  const { x, y, width, height } = rect;
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + width - r, y);
  ctx.arc(x + width - r, y + r, r, -Math.PI / 2, 0, false);
  ctx.lineTo(x + width, y + height - r);
  ctx.arc(x + width - r, y + height - r, r, 0, Math.PI / 2, false);
  ctx.lineTo(x + r, y + height);
  ctx.arc(x + r, y + height - r, r, Math.PI / 2, Math.PI, false);
  ctx.lineTo(x, y + r);
  ctx.arc(x + r, y + r, r, Math.PI, (Math.PI * 3) / 2, false);
  ctx.closePath();
}

/** 圆形裁剪路径（头像用）。 */
function beginCircleClip(ctx: RankCanvas2D, rect: Rect): void {
  ctx.beginPath();
  ctx.arc(rect.x + rect.width / 2, rect.y + rect.height / 2, rect.width / 2, 0, Math.PI * 2, false);
  ctx.closePath();
}

function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}
