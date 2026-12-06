/**
 * HUD 画布适配层。
 *
 * 目标：让同一份 HUD 绘制代码在两端都能跑——
 * - 微信小游戏：宿主传入 `wx.createCanvas()`，其上下文天然满足 `CampHudCanvas2D`；
 * - 浏览器预览：这里把 DOM 的 `CanvasRenderingContext2D` 适配成 `CampHudCanvas2D`。
 *
 * 需要适配的唯一原因是类型：DOM 的 `fillStyle` / `strokeStyle` 是
 * `string | CanvasGradient | CanvasPattern`，而 HUD 只会写字符串色值。
 * 用属性描述符把读写转发回 DOM 上下文即可，HUD 侧仍然只看到最小子集。
 */

import type { CampHudCanvas, CampHudCanvas2D } from '../types.ts';

/** 定义一个带读写转发器的属性。 */
function forward<T>(
  target: Record<string, unknown>,
  name: string,
  read: () => T,
  write: (value: T) => void,
): void {
  Object.defineProperty(target, name, {
    enumerable: true,
    get: () => read(),
    set: (value: T) => write(value),
  });
}

/**
 * 把 DOM 的 2D 上下文适配成 HUD 需要的最小子集。
 *
 * 除了 `fillStyle` / `strokeStyle` 需要收窄成字符串，
 * 其余成员 DOM 与微信上下文的方法签名一致，直接转发即可。
 */
export function adaptDomCanvas2D(ctx: CanvasRenderingContext2D): CampHudCanvas2D {
  const adapter: Record<string, unknown> = {};

  forward(
    adapter,
    'fillStyle',
    () => (typeof ctx.fillStyle === 'string' ? ctx.fillStyle : '#000000'),
    (value: string) => {
      ctx.fillStyle = value;
    },
  );
  forward(
    adapter,
    'strokeStyle',
    () => (typeof ctx.strokeStyle === 'string' ? ctx.strokeStyle : '#000000'),
    (value: string) => {
      ctx.strokeStyle = value;
    },
  );
  forward(
    adapter,
    'lineWidth',
    () => ctx.lineWidth,
    (value: number) => {
      ctx.lineWidth = value;
    },
  );
  forward(
    adapter,
    'globalAlpha',
    () => ctx.globalAlpha,
    (value: number) => {
      ctx.globalAlpha = value;
    },
  );
  forward(
    adapter,
    'font',
    () => ctx.font,
    (value: string) => {
      ctx.font = value;
    },
  );
  forward(
    adapter,
    'textAlign',
    () => ctx.textAlign,
    (value: string) => {
      ctx.textAlign = value as CanvasTextAlign;
    },
  );
  forward(
    adapter,
    'textBaseline',
    () => ctx.textBaseline,
    (value: string) => {
      ctx.textBaseline = value as CanvasTextBaseline;
    },
  );

  adapter['clearRect'] = (x: number, y: number, w: number, h: number): void => {
    ctx.clearRect(x, y, w, h);
  };
  adapter['fillRect'] = (x: number, y: number, w: number, h: number): void => {
    ctx.fillRect(x, y, w, h);
  };
  adapter['strokeRect'] = (x: number, y: number, w: number, h: number): void => {
    ctx.strokeRect(x, y, w, h);
  };
  adapter['beginPath'] = (): void => {
    ctx.beginPath();
  };
  adapter['closePath'] = (): void => {
    ctx.closePath();
  };
  adapter['moveTo'] = (x: number, y: number): void => {
    ctx.moveTo(x, y);
  };
  adapter['lineTo'] = (x: number, y: number): void => {
    ctx.lineTo(x, y);
  };
  adapter['arc'] = (
    x: number,
    y: number,
    r: number,
    start: number,
    end: number,
    ccw?: boolean,
  ): void => {
    ctx.arc(x, y, r, start, end, ccw);
  };
  adapter['fill'] = (): void => {
    ctx.fill();
  };
  adapter['stroke'] = (): void => {
    ctx.stroke();
  };
  adapter['save'] = (): void => {
    ctx.save();
  };
  adapter['restore'] = (): void => {
    ctx.restore();
  };
  adapter['translate'] = (x: number, y: number): void => {
    ctx.translate(x, y);
  };
  adapter['scale'] = (x: number, y: number): void => {
    ctx.scale(x, y);
  };
  adapter['fillText'] = (text: string, x: number, y: number, maxWidth?: number): void => {
    if (maxWidth === undefined) {
      ctx.fillText(text, x, y);
    } else {
      ctx.fillText(text, x, y, maxWidth);
    }
  };
  adapter['measureText'] = (text: string): { readonly width: number } => {
    return { width: ctx.measureText(text).width };
  };
  adapter['createLinearGradient'] = (
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): { addColorStop(offset: number, color: string): void } => {
    return ctx.createLinearGradient(x0, y0, x1, y1);
  };

  return adapter as unknown as CampHudCanvas2D;
}

/**
 * 把 DOM 画布包装成 `CampHudCanvas`。
 *
 * 尺寸变化由调用方写 `canvas.width/height`，这里只做透传。
 */
export function createDomHudCanvas(canvas: HTMLCanvasElement): CampHudCanvas {
  return {
    get width(): number {
      return canvas.width;
    },
    get height(): number {
      return canvas.height;
    },
    getContext(contextId: '2d'): CampHudCanvas2D | null {
      if (contextId !== '2d') return null;
      const ctx = canvas.getContext('2d');
      return ctx === null ? null : adaptDomCanvas2D(ctx);
    },
  };
}
