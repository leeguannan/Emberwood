/**
 * Emberwood（燃薪）· 战绩分享卡片
 *
 * 分享卡**不是截屏**，而是自绘：
 * 小游戏一旦启用开放数据域，`canvas.toTempFilePath` 产出的临时文件只能用于
 * 分享 / 保存相册等少数接口；WebGL 主画布默认 `preserveDrawingBuffer: false`，
 * 直接读像素经常得到空白图。与其赌机型，不如自己画一张 5:4 的卡片。
 *
 * 但玩家想分享的确实是「自己此刻的画面」，所以卡片支持一张可选背景：
 * 主域在 `renderer.render()` 之后可以把 WebGL 画布本身当背景传进来
 * （同帧内 `drawImage` 是有效的），本模块只负责压暗它、叠加战绩信息。
 *
 * 文案只取一个来源：`RankEntry` 里那套守夜时长格式，保证榜单与分享口径一致。
 */

import {
  SHARE_CAPTION_BAND_RATIO,
  SHARE_CARD_HEIGHT,
  SHARE_CARD_WIDTH,
  SHARE_TITLE_MAX_CHARS,
} from './constants.ts';
import { formatNightWatch, truncateByCodePoint } from './rankModel.ts';
import { sanitizeSeconds, sanitizeSplits } from './cloudStorage.ts';
import type { WxApi, WxCanvas, WxImage } from './platform.ts';
import { tryCall } from './platform.ts';

/* -------------------------------------------------------------------------- */
/* 类型                                                                        */
/* -------------------------------------------------------------------------- */

/** 卡片用的 2D 上下文子集（与平台层保持字符串色值，便于跨实现复用）。 */
export interface ShareCanvas2D {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  globalAlpha: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  clearRect(x: number, y: number, width: number, height: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, radius: number, startAngle: number, endAngle: number, ccw?: boolean): void;
  fill(): void;
  stroke(): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  scale(x: number, y: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): { readonly width: number };
  drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void;
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): { addColorStop(offset: number, color: string): void };
}

/** 分享卡绘制数据。 */
export interface ShareCardModel {
  /** 守夜最高时长（秒）。 */
  readonly bestSec: number;
  /** 累计劈柴数（根）。 */
  readonly splits: number;
  /** 取材场景：篝火（守夜）或柴垛（劈柴）。 */
  readonly stage: ShareStage;
  /** 可选背景（WebGL 画布 / 2D 画布 / 图片），会被压暗后铺满。 */
  readonly background?: unknown;
  /**
   * 可选副标题：玩家营地的主视觉文案。
   *
   * 阶段 3「暖光北欧小木屋」解锁后由总控带上这行字 —— 好友看到卡片就知道
   * 对方把营地经营成了什么样，而不只是「守了多久」。
   */
  readonly subtitle?: string;
}

/** 分享卡取材场景。 */
export type ShareStage = 'campfire' | 'chopping';

/** 分享结果。 */
export interface ShareResult {
  readonly ok: boolean;
  /** 失败原因（只用于日志）。 */
  readonly reason?: 'no-api' | 'no-canvas' | 'temp-file-failed' | 'share-threw';
  /** 实际使用的图片（临时文件路径）；无图分享时为空串。 */
  readonly imageUrl: string;
}

/** 分享服务。 */
export interface ShareService {
  /** 以当前战绩发起分享。`model.background` 可省略。 */
  share(model: ShareCardModel): Promise<ShareResult>;
  /** 生成卡片图片（不分享），返回临时文件路径；失败返回空串。 */
  renderCard(model: ShareCardModel): Promise<string>;
  /** 预置分享菜单（右上角转发也能带上战绩文案）。 */
  enableShareMenu(model: ShareCardModel): void;
  /** 卸载。 */
  dispose(): void;
}

/** 服务选项。 */
export interface ShareServiceOptions {
  /** 微信 API；null 表示非微信环境（整层降级为「什么都不做」）。 */
  readonly api: WxApi | null;
  /** 分享标题前缀（渠道 / 版本标记），默认空。 */
  readonly titlePrefix?: string;
  readonly onLog?: (message: string, detail?: unknown) => void;
}

/* -------------------------------------------------------------------------- */
/* 文案                                                                        */
/* -------------------------------------------------------------------------- */

/** 场景对应的动词文案。 */
const STAGE_COPY: Readonly<Record<ShareStage, { readonly verb: string; readonly accent: string }>> = {
  campfire: { verb: '守住了这一夜的火', accent: '#f6c96b' },
  chopping: { verb: '劈空了这一垛柴', accent: '#ffb953' },
};

/** 分享标题的固定尾巴（引导词）。 */
const SHARE_CALL_TO_ACTION = '来燃薪替我守一会儿';

/**
 * 生成分享标题。
 *
 * 两条约束同时成立才有转化：
 * 1. 引导语「来燃薪替我守一会儿」必须**完整出现在末尾**——它被截成
 *    「来燃薪替我守一会」就只剩半句话，玩家不会点。
 * 2. 正文（守夜时长 / 劈柴数）要在剩下的额度里尽量完整。
 *
 * 所以这里给引导语**预留固定额度**，只对正文做截断，而不是把整串一起截。
 */
export function buildShareTitle(
  bestSec: number,
  splits: number,
  stage: ShareStage = 'campfire',
  prefix = '',
  subtitle = '',
): string {
  const watch = sanitizeSeconds(bestSec);
  const count = sanitizeSplits(splits);
  const head = prefix.length > 0 ? `${prefix} ` : '';

  // 正文可用的码点额度 = 总上限 - 分隔逗号 - 引导语。
  const reserve = Array.from(SHARE_CALL_TO_ACTION).length + 1;
  const budget = Math.max(4, SHARE_TITLE_MAX_CHARS - reserve);

  let core: string;
  if (watch > 0) {
    core = `${head}我守夜 ${formatNightWatch(watch)}，劈柴 ${count} 根`;
  } else if (count > 0) {
    // 还没守出时长（0 秒）：只报柴垛战绩，别写「守夜 0 秒」。
    core = `${head}我劈了 ${count} 根柴`;
  } else {
    core = `${head}${STAGE_COPY[stage].verb}`;
  }

  // 正文放不下时退到「降级但仍完整」的短句，保证引导语一定完整。
  if (Array.from(core).length > budget) {
    const short = watch > 0 ? `我守夜 ${formatNightWatch(watch)}` : `${head}${STAGE_COPY[stage].verb}`;
    core = Array.from(short).length > budget ? STAGE_COPY[stage].verb : short;
  }

  // 副标题（营地主视觉）优先级最低：塞得下才带，塞不下先砍它。
  const tag = sanitizeSubtitle(subtitle);
  if (tag.length > 0) {
    const tagged = `${tag}｜${core}`;
    if (Array.from(tagged).length <= budget) {
      core = tagged;
    }
  }

  return `${truncateByCodePoint(core, budget)}，${SHARE_CALL_TO_ACTION}`;
}

/** 副标题清洗：去控制字符、去空白、限长 18 个码点。 */
function sanitizeSubtitle(value: string): string {
  if (typeof value !== 'string') {
    return '';
  }
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, '').trim();
  return truncateByCodePoint(cleaned, 18);
}

/** 卡片上那行大字（守夜时长 / 劈柴数）。 */
export function buildCardHeadline(bestSec: number, splits: number): string {
  const watch = sanitizeSeconds(bestSec);
  if (watch > 0) {
    return formatNightWatch(watch);
  }
  return `${sanitizeSplits(splits)} 根柴`;
}

/** 卡片上那行小字。 */
export function buildCardCaption(bestSec: number, splits: number, stage: ShareStage): string {
  const watch = sanitizeSeconds(bestSec);
  const count = sanitizeSplits(splits);
  if (watch > 0) {
    return `${STAGE_COPY[stage].verb} · 劈柴 ${count} 根`;
  }
  return STAGE_COPY[stage].verb;
}

/* -------------------------------------------------------------------------- */
/* 绘制                                                                        */
/* -------------------------------------------------------------------------- */

/** 卡片配色。 */
export const SHARE_COLORS = {
  base: '#171110',
  vignette: 'rgba(8, 6, 5, 0.86)',
  band: 'rgba(12, 9, 8, 0.72)',
  headline: '#fff5e6',
  caption: 'rgba(242, 231, 217, 0.72)',
  brand: '#f6c96b',
  frame: 'rgba(246, 201, 107, 0.5)',
} as const;

/**
 * 在 500×400 的逻辑坐标里画完整卡片。
 *
 * 调用方负责把 ctx 的缩放设成「逻辑尺寸 → 实际画布像素」，
 * 本函数只按逻辑坐标作画，因此单测可以传 1:1 的假上下文直接断言调用。
 */
export function paintShareCard(ctx: ShareCanvas2D, model: ShareCardModel): void {
  const w = SHARE_CARD_WIDTH;
  const h = SHARE_CARD_HEIGHT;
  const stage = STAGE_COPY[model.stage];

  // 1. 底色（有背景时先铺背景，再压暗；无背景就是纯炭色）
  ctx.fillStyle = SHARE_COLORS.base;
  ctx.fillRect(0, 0, w, h);
  if (model.background !== undefined && model.background !== null) {
    ctx.drawImage(model.background, 0, 0, w, h);
    // 压暗：背景是玩家的画面，可读性优先于还原度。
    const shade = ctx.createLinearGradient(0, 0, 0, h);
    shade.addColorStop(0, 'rgba(10, 7, 6, 0.35)');
    shade.addColorStop(1, SHARE_COLORS.vignette);
    ctx.fillStyle = shade as unknown as string;
    ctx.fillRect(0, 0, w, h);
  }

  // 2. 暖色描边（与游戏内面板同一语言）
  ctx.strokeStyle = SHARE_COLORS.frame;
  ctx.lineWidth = 3;
  ctx.beginPath();
  ctx.moveTo(14, 14);
  ctx.lineTo(w - 14, 14);
  ctx.lineTo(w - 14, h - 14);
  ctx.lineTo(14, h - 14);
  ctx.closePath();
  ctx.stroke();

  // 3. 底部压条
  const bandHeight = h * SHARE_CAPTION_BAND_RATIO;
  const band = ctx.createLinearGradient(0, h - bandHeight, 0, h);
  band.addColorStop(0, 'rgba(12, 9, 8, 0)');
  band.addColorStop(0.45, SHARE_COLORS.band);
  band.addColorStop(1, 'rgba(12, 9, 8, 0.95)');
  ctx.fillStyle = band as unknown as string;
  ctx.fillRect(0, h - bandHeight, w, bandHeight);

  // 4. 品牌
  ctx.textAlign = 'left';
  ctx.textBaseline = 'alphabetic';
  ctx.fillStyle = SHARE_COLORS.brand;
  ctx.font = '600 20px "PingFang SC", "Helvetica Neue", sans-serif';
  ctx.fillText('燃薪 · Emberwood', 34, 62);

  // 4.5 营地主视觉副标题（阶段 3 木屋解锁后出现）
  const subtitle = sanitizeSubtitle(model.subtitle ?? '');
  if (subtitle.length > 0) {
    ctx.fillStyle = stage.accent;
    ctx.font = '600 18px "PingFang SC", "Helvetica Neue", sans-serif';
    ctx.fillText(subtitle, 34, 94, w - 68);
  }

  // 5. 主数据
  const headline = buildCardHeadline(model.bestSec, model.splits);
  ctx.fillStyle = SHARE_COLORS.headline;
  fitText(ctx, headline, 34, h - 96, w - 68, 46, 26, 700);

  // 6. 副文案
  ctx.fillStyle = SHARE_COLORS.caption;
  ctx.font = '22px "PingFang SC", "Helvetica Neue", sans-serif';
  ctx.fillText(buildCardCaption(model.bestSec, model.splits, model.stage), 34, h - 48, w - 68);

  // 7. 场景小标（右上角，弱化）
  ctx.textAlign = 'right';
  ctx.fillStyle = stage.accent;
  ctx.globalAlpha = 0.85;
  ctx.font = '600 18px "PingFang SC", "Helvetica Neue", sans-serif';
  ctx.fillText(model.stage === 'campfire' ? '篝火 · 一次守夜' : '柴垛 · 一垛战果', w - 34, 58);
  ctx.globalAlpha = 1;
  ctx.textAlign = 'left';
}

/**
 * 自适应字号：在 `maxWidth` 内塞下文本，字号从 `startSize` 逐档降到 `minSize`。
 *
 * 不用「文本溢出就省略号」：分享卡的标题被截成「我守夜 3 小时…」很难看，
 * 降两档字号通常就能完整显示。
 */
export function fitText(
  ctx: ShareCanvas2D,
  text: string,
  x: number,
  y: number,
  maxWidth: number,
  startSize: number,
  minSize: number,
  weight = 600,
): void {
  let size = startSize;
  while (size > minSize) {
    ctx.font = `${weight} ${size}px "PingFang SC", "Helvetica Neue", sans-serif`;
    const width = ctx.measureText(text).width;
    if (width <= maxWidth) {
      break;
    }
    size -= 2;
  }
  ctx.font = `${weight} ${size}px "PingFang SC", "Helvetica Neue", sans-serif`;
  ctx.fillText(text, x, y, maxWidth);
}

/* -------------------------------------------------------------------------- */
/* 服务                                                                        */
/* -------------------------------------------------------------------------- */

/** 卡片画布的逻辑像素（高分屏按 2 倍导出，消息卡片本身会被微信再压缩）。 */
const CARD_EXPORT_SCALE = 2;

/**
 * 创建分享服务。
 *
 * 卡片画布是懒创建的：不开分享就不该占一张 1000×800 的离屏画布。
 */
export function createShareService(options: ShareServiceOptions): ShareService {
  const { api } = options;
  const log = options.onLog ?? ((): void => undefined);
  let disposed = false;
  let cardCanvas: WxCanvas | null = null;
  let cardContext: ShareCanvas2D | null = null;

  const ensureCard = (): { canvas: WxCanvas; ctx: ShareCanvas2D } | null => {
    if (cardCanvas !== null && cardContext !== null) {
      return { canvas: cardCanvas, ctx: cardContext };
    }
    if (api === null) {
      return null;
    }
    const canvas = createCardCanvas(api);
    if (canvas === null) {
      return null;
    }
    const ctx = tryCall(() => canvas.getContext('2d'));
    if (ctx === null || ctx === undefined) {
      return null;
    }
    const shareCtx = ctx as unknown as ShareCanvas2D;
    cardCanvas = canvas;
    cardContext = shareCtx;
    return { canvas, ctx: shareCtx };
  };

  const drawCard = (model: ShareCardModel): ShareCanvas2D | null => {
    const prepared = ensureCard();
    if (prepared === null) {
      return null;
    }
    const { canvas, ctx } = prepared;
    canvas.width = SHARE_CARD_WIDTH * CARD_EXPORT_SCALE;
    canvas.height = SHARE_CARD_HEIGHT * CARD_EXPORT_SCALE;
    ctx.clearRect(0, 0, SHARE_CARD_WIDTH * CARD_EXPORT_SCALE, SHARE_CARD_HEIGHT * CARD_EXPORT_SCALE);
    ctx.save();
    ctx.scale(CARD_EXPORT_SCALE, CARD_EXPORT_SCALE);
    paintShareCard(ctx, model);
    ctx.restore();
    return ctx;
  };

  const renderCard = async (model: ShareCardModel): Promise<string> => {
    if (disposed) {
      return '';
    }
    const drawn = drawCard(model);
    if (drawn === null) {
      return '';
    }
    const path = await exportTempFile(cardCanvas);
    if (path === '') {
      log('share card temp file failed');
    }
    return path;
  };

  const share = async (model: ShareCardModel): Promise<ShareResult> => {
    if (disposed) {
      return { ok: false, reason: 'no-api', imageUrl: '' };
    }
    const shareAppMessage = api?.shareAppMessage;
    if (api === null || shareAppMessage === undefined) {
      return { ok: false, reason: 'no-api', imageUrl: '' };
    }
    let imageUrl = '';
    try {
      imageUrl = await renderCard(model);
    } catch (error) {
      log('share card render threw', error);
    }
    const payload: { title: string; query: string; imageUrl?: string } = {
      title: buildShareTitle(
        model.bestSec,
        model.splits,
        model.stage,
        options.titlePrefix ?? '',
        model.subtitle ?? '',
      ),
      query: buildShareQuery(model),
    };
    if (imageUrl.length > 0) {
      payload.imageUrl = imageUrl;
    }
    const ok = tryCall(() => {
      shareAppMessage.call(api, payload);
      return true;
    });
    if (ok !== true) {
      log('shareAppMessage threw');
      return { ok: false, reason: 'share-threw', imageUrl };
    }
    return { ok: true, imageUrl };
  };

  return {
    share,
    renderCard,
    enableShareMenu(model) {
      if (disposed || api === null) {
        return;
      }
      const onShareAppMessage = api.onShareAppMessage;
      if (onShareAppMessage === undefined) {
        return;
      }
      tryCall(() =>
        onShareAppMessage.call(api, () => ({
          title: buildShareTitle(
            model.bestSec,
            model.splits,
            model.stage,
            options.titlePrefix ?? '',
            model.subtitle ?? '',
          ),
          query: buildShareQuery(model),
        })),
      );
      tryCall(() => api.showShareMenu?.({ withShareTicket: true, menus: ['shareAppMessage', 'shareTimeline'] }));
    },
    dispose() {
      disposed = true;
      cardCanvas = null;
      cardContext = null;
    },
  };
}

/** 分享带上的 query（回归落点 + 战绩，便于落地页做「同榜挑战」）。 */
export function buildShareQuery(model: ShareCardModel): string {
  const watch = sanitizeSeconds(model.bestSec);
  const count = sanitizeSplits(model.splits);
  return `from=wechat&stage=${model.stage}&best=${watch}&splits=${count}`;
}

/* -------------------------------------------------------------------------- */
/* 导出                                                                        */
/* -------------------------------------------------------------------------- */

/** 创建卡片画布：2D 离屏优先，其次普通 canvas。 */
function createCardCanvas(api: WxApi): WxCanvas | null {
  const offscreen = api.createOffscreenCanvas;
  if (offscreen !== undefined) {
    const canvas = tryCall(() => offscreen.call(api, { type: '2d', width: SHARE_CARD_WIDTH, height: SHARE_CARD_HEIGHT }));
    if (canvas !== null && canvas !== undefined) {
      return canvas;
    }
  }
  const createCanvas = api.createCanvas;
  if (createCanvas !== undefined) {
    const canvas = tryCall(() => createCanvas.call(api));
    if (canvas !== null && canvas !== undefined) {
      return canvas;
    }
  }
  return null;
}

/**
 * 导出临时图片。
 *
 * 同步版本优先（少一次异步等待、少一个失败分支），没有就退回异步版本。
 */
async function exportTempFile(canvas: WxCanvas | null): Promise<string> {
  if (canvas === null) {
    return '';
  }
  const syncExport = canvas.toTempFilePathSync;
  if (syncExport !== undefined) {
    const path = tryCall(() => syncExport.call(canvas, { fileType: 'jpg', quality: 0.92 }));
    if (typeof path === 'string' && path.length > 0) {
      return path;
    }
  }
  const asyncExport = canvas.toTempFilePath;
  if (asyncExport === undefined) {
    return '';
  }
  return new Promise<string>((resolve) => {
    let settled = false;
    const done = (value: string): void => {
      if (settled) {
        return;
      }
      settled = true;
      resolve(value);
    };
    try {
      asyncExport.call(canvas, {
        fileType: 'jpg',
        quality: 0.92,
        success: (result) => {
          done(typeof result.tempFilePath === 'string' ? result.tempFilePath : '');
        },
        fail: () => {
          done('');
        },
      });
    } catch {
      done('');
    }
  });
}

/** 把一个已存在的图片对象的 src 换算成可绘制源（工具函数，供主域使用）。 */
export function isDrawableImage(value: unknown): value is WxImage {
  if (value === null || typeof value !== 'object') {
    return false;
  }
  const image = value as Partial<WxImage>;
  return (
    typeof image.src === 'string' &&
    typeof image.width === 'number' &&
    image.width > 0 &&
    typeof image.height === 'number' &&
    image.height > 0
  );
}
