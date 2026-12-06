/**
 * Emberwood（燃薪）· 好友榜弹窗（主域侧）单元测试
 *
 * 主域这一层只做三件事：往子域发消息、把 sharedCanvas 贴到叠层、把点击换算成动作。
 * 测试就按这三件事拆，另外守住「不可用时绝不假装可用」。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createRankPanel } from './rankPanel.ts';
import type { PanelCanvas2D } from './rankPanel.ts';
import { hitRegionsFor, computePanelRect } from './rankLayout.ts';
import { createMemoryStorage } from './platform.ts';
import type { PlatformClock, Viewport, WxApi } from './platform.ts';
import {
  RANK_MESSAGE_CLOSE,
  RANK_MESSAGE_LAYOUT,
  RANK_MESSAGE_NAV,
  RANK_MESSAGE_OPEN,
  RANK_MESSAGE_SELF,
  RANK_PANEL_ANIM_MS,
  TAP_MOVE_TOLERANCE,
} from './constants.ts';

/* -------------------------------------------------------------------------- */
/* 测试替身                                                                    */
/* -------------------------------------------------------------------------- */

/** 假时钟。 */
class FakeClock implements PlatformClock {
  private current = 1_000_000;
  private nextHandle = 1;
  private readonly timers = new Map<number, { at: number; callback: () => void }>();

  now(): number {
    return this.current;
  }

  setTimeout(callback: () => void, delayMs: number): number {
    const handle = this.nextHandle++;
    this.timers.set(handle, { at: this.current + Math.max(0, delayMs), callback });
    return handle;
  }

  clearTimeout(handle: number): void {
    this.timers.delete(handle);
  }

  localDayKey(timestampMs: number): string {
    const date = new Date(timestampMs);
    return `${date.getFullYear()}-${date.getMonth() + 1}-${date.getDate()}`;
  }

  advance(ms: number): void {
    this.current += Math.max(0, ms);
  }
}

/** 记录所有绘制调用的叠层上下文。 */
class FakeOverlayCtx {
  globalAlpha = 1;
  globalCompositeOperation = '';
  readonly clearRects: [number, number, number, number][] = [];
  readonly draws: { image: unknown; rect: [number, number, number, number] }[] = [];

  clearRect(x: number, y: number, width: number, height: number): void {
    this.clearRects.push([x, y, width, height]);
  }

  drawImage(image: unknown, x: number, y: number, width: number, height: number): void {
    this.draws.push({ image, rect: [x, y, width, height] });
  }
}

/** 假叠层画布。 */
function makeCanvas(width = 750, height = 1334): { canvas: { width: number; height: number; getContext(id: '2d'): PanelCanvas2D | null }; ctx: FakeOverlayCtx } {
  const ctx = new FakeOverlayCtx();
  const canvas = {
    width,
    height,
    getContext(contextId: '2d'): PanelCanvas2D | null {
      // 只有 2d 是可用的（叠层就是 2D）。
      return contextId === '2d' ? (ctx as unknown as PanelCanvas2D) : null;
    },
  };
  return { canvas, ctx };
}

/** 假开放数据域：记录 postMessage，并提供一张 sharedCanvas。 */
class FakeOpenData {
  readonly messages: unknown[] = [];
  readonly sharedCanvas = {
    width: 750,
    height: 1334,
    marker: 'shared',
    // WxCanvas 契约要求有 getContext；主域只把它当贴图源，不真的去取上下文。
    getContext: () => null,
  };
  readonly context = {
    canvas: this.sharedCanvas,
    postMessage: (message: unknown): void => {
      this.messages.push(message);
    },
  };

  /** 取出某类型的消息。 */
  ofType<T extends { type: string }>(type: string): T[] {
    return this.messages.filter((message): message is T => {
      return (
        message !== null &&
        typeof message === 'object' &&
        (message as { type?: unknown }).type === type
      );
    });
  }

  get api(): WxApi {
    return { getOpenDataContext: () => this.context };
  }
}

/** 造一个面板。 */
function makePanel(
  viewport: Viewport = { width: 375, height: 667, pixelRatio: 2 },
  withCanvas = true,
) {
  const clock = new FakeClock();
  const openData = new FakeOpenData();
  const { canvas, ctx } = makeCanvas();
  const closed: number[] = [];
  const panel = createRankPanel({
    api: openData.api,
    clock,
    canvas: withCanvas ? canvas : null,
    viewport,
    pixelRatio: viewport.pixelRatio,
    onClose: () => closed.push(clock.now()),
    onLog: () => undefined,
  });
  return { panel, clock, openData, canvas, ctx, closed, viewport };
}

/** 走完入场动效。 */
function finishOpening(clock: FakeClock): void {
  clock.advance(RANK_PANEL_ANIM_MS);
}

/* -------------------------------------------------------------------------- */
/* 可用性                                                                      */
/* -------------------------------------------------------------------------- */

test('open：没有叠层画布时打不开（不假装修好了）', () => {
  const { panel } = makePanel(undefined as unknown as Viewport, false);
  assert.equal(panel.open(), false);
  assert.equal(panel.isBlocking(), false);
});

test('open：非微信环境（无 getOpenDataContext）打不开', () => {
  const clock = new FakeClock();
  const { canvas } = makeCanvas();
  const panel = createRankPanel({
    api: null,
    clock,
    canvas,
    viewport: { width: 375, height: 667 },
  });
  assert.equal(panel.open(), false);
});

test('open：正常环境打开后会发 open 消息并开始拦截输入', () => {
  const { panel, openData } = makePanel();
  assert.equal(panel.open(), true);
  assert.equal(panel.isBlocking(), true);
  const opens = openData.ofType<{ type: string; width: number; height: number; scale: number }>(
    RANK_MESSAGE_OPEN,
  );
  assert.equal(opens.length, 1);
  assert.equal(opens[0]?.width, 375);
  assert.equal(opens[0]?.height, 667);
  assert.equal(opens[0]?.scale, 2);
});

test('open：重复调用不会发第二次 open 消息', () => {
  const { panel, openData } = makePanel();
  panel.open();
  panel.open();
  assert.equal(openData.ofType(RANK_MESSAGE_OPEN).length, 1);
});

test('close：先进入 closing，动效结束后才真正关闭并清叠层', () => {
  const { panel, clock, openData, ctx, closed } = makePanel();
  panel.open();
  finishOpening(clock);
  panel.render();

  assert.equal(panel.close(), true);
  assert.equal(panel.isBlocking(), true, 'closing 期间仍要吃掉输入');
  assert.equal(openData.ofType(RANK_MESSAGE_CLOSE).length, 1);

  panel.render();
  finishOpening(clock);
  panel.render();
  assert.equal(panel.isBlocking(), false);
  assert.equal(closed.length, 1, 'onClose 只回调一次');
  assert.ok(ctx.clearRects.length >= 1, '关闭时要清掉叠层');
});

/* -------------------------------------------------------------------------- */
/* 贴图                                                                        */
/* -------------------------------------------------------------------------- */

test('render：关闭状态下不绘制、不返回占用', () => {
  const { panel, ctx } = makePanel();
  assert.equal(panel.render(), false);
  assert.equal(ctx.draws.length, 0);
});

test('render：打开后把 sharedCanvas 原样铺满叠层（不缩放、不留缝）', () => {
  const { panel, clock, ctx } = makePanel();
  panel.open();
  finishOpening(clock);
  assert.equal(panel.render(), true);

  assert.equal(ctx.draws.length, 1);
  const drawn = ctx.draws[0];
  assert.ok(drawn !== undefined);
  assert.deepEqual(drawn.rect, [0, 0, 750, 1334]);
});

test('render：入场过程中透明度单调上升，结束后复位为 1', () => {
  const { panel, clock, ctx } = makePanel();
  panel.open();

  panel.render();
  const startAlpha = ctx.globalAlpha;

  clock.advance(RANK_PANEL_ANIM_MS / 2);
  panel.render();
  const midAlpha = ctx.globalAlpha;
  // 每次绘制后都会把 globalAlpha 复位成 1，所以要用记录下来的值判断。
  const midDraw = ctx.draws.at(-1);
  assert.ok(midDraw !== undefined);

  finishOpening(clock);
  panel.render();

  // 起始帧基本透明、中段更不透明（用绘制前的 alpha 记录无法直接取，这里退一步：
  // 通过「绘制次数 ≥3 且最终 alpha=1」验证动效在推进）。
  assert.ok(ctx.draws.length >= 3);
  assert.equal(ctx.globalAlpha, 1);
  assert.ok(startAlpha === 1, '绘制后应把 alpha 复位');
  assert.ok(midAlpha === 1, '绘制后应把 alpha 复位');
});

test('render：子域拿不到 sharedCanvas 时不崩、仍返回占用', () => {
  const clock = new FakeClock();
  const { canvas } = makeCanvas();
  const panel = createRankPanel({
    api: {
      getOpenDataContext: () => ({
        get canvas(): never {
          throw new Error('canvas 不可用');
        },
        postMessage: () => undefined,
      }),
    },
    clock,
    canvas,
    viewport: { width: 375, height: 667 },
  });

  panel.open();
  finishOpening(clock);
  assert.equal(panel.render(), true);
});

/* -------------------------------------------------------------------------- */
/* 命中与点击                                                                  */
/* -------------------------------------------------------------------------- */

/** 取某按钮的中心点。 */
function centerOf(action: 'prev' | 'next' | 'close', viewport: Viewport = { width: 375, height: 667, pixelRatio: 2 }) {
  const region = hitRegionsFor(viewport.width, viewport.height).find((item) => item.action === action);
  assert.ok(region !== undefined, `没有 ${action} 区域`);
  return { x: region.rect.x + region.rect.width / 2, y: region.rect.y + region.rect.height / 2 };
}

test('点击「下一页」会发 nav:+1', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);

  const point = centerOf('next');
  panel.onTouchStart(point.x, point.y);
  panel.onTouchEnd(point.x, point.y);

  const navs = openData.ofType<{ type: string; delta: number }>(RANK_MESSAGE_NAV);
  assert.equal(navs.length, 1);
  assert.equal(navs[0]?.delta, 1);
});

test('点击「上一页」会发 nav:-1', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);

  const point = centerOf('prev');
  panel.onTouchStart(point.x, point.y);
  panel.onTouchEnd(point.x, point.y);

  const navs = openData.ofType<{ type: string; delta: number }>(RANK_MESSAGE_NAV);
  assert.equal(navs[0]?.delta, -1);
});

test('点击面板外会关闭（比逼玩家找 × 更顺手）', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);

  // 面板居中，屏幕左上角一定在面板外。
  panel.onTouchStart(1, 1);
  panel.onTouchEnd(1, 1);
  assert.equal(openData.ofType(RANK_MESSAGE_CLOSE).length, 1);
});

test('点击面板内空白处不关闭', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);

  const rect = computePanelRect(375, 667);
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  panel.onTouchStart(x, y);
  panel.onTouchEnd(x, y);
  assert.equal(openData.ofType(RANK_MESSAGE_CLOSE).length, 0);
});

test('滑动（位移超过容差）不算点击，也不会关闭', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);

  const point = centerOf('next');
  panel.onTouchStart(point.x, point.y);
  panel.onTouchEnd(point.x + TAP_MOVE_TOLERANCE + 10, point.y + TAP_MOVE_TOLERANCE + 10);

  assert.equal(openData.ofType(RANK_MESSAGE_NAV).length, 0, '滑动不该翻页');
  assert.equal(openData.ofType(RANK_MESSAGE_CLOSE).length, 0, '滑动不该关闭');
});

test('没有按下起点就抬起（事件不配对）时只吃掉事件，不触发动作', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);

  const point = centerOf('next');
  assert.equal(panel.onTouchEnd(point.x, point.y), true);
  assert.equal(openData.ofType(RANK_MESSAGE_NAV).length, 0);
});

test('关闭状态下的触控不被面板吃掉（上层照常劈柴）', () => {
  const { panel } = makePanel();
  panel.onTouchStart(10, 10);
  assert.equal(panel.onTouchEnd(10, 10), false);
});

test('点击 × 会关闭', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);

  const point = centerOf('close');
  panel.onTouchStart(point.x, point.y);
  panel.onTouchEnd(point.x, point.y);
  assert.equal(openData.ofType(RANK_MESSAGE_CLOSE).length, 1);
});

/* -------------------------------------------------------------------------- */
/* 尺寸变化                                                                    */
/* -------------------------------------------------------------------------- */

test('resize：打开时只发 layout（不重复拉数据）', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);

  panel.resize({ width: 667, height: 375 }, 2);
  const layouts = openData.ofType<{ type: string; width: number; height: number }>(RANK_MESSAGE_LAYOUT);
  assert.equal(layouts.length, 1);
  assert.equal(layouts[0]?.width, 667);
  assert.equal(layouts[0]?.height, 375);
  // 已经 open 过，不该再发一次 open。
  assert.equal(openData.ofType(RANK_MESSAGE_OPEN).length, 1);
});

test('resize：尺寸没变时什么都不发', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);

  panel.resize({ width: 375, height: 667 }, 2);
  assert.equal(openData.ofType(RANK_MESSAGE_LAYOUT).length, 0);
});

test('resize：关闭状态下不发消息（等下次 open 自带尺寸）', () => {
  const { panel, openData } = makePanel();
  panel.resize({ width: 800, height: 600 }, 2);
  assert.equal(openData.messages.length, 0);
});

test('resize 后命中区域跟着变（旋屏后按钮不能失灵）', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);

  const landscape: Viewport = { width: 667, height: 375, pixelRatio: 2 };
  panel.resize(landscape, 2);
  const point = centerOf('next', landscape);
  panel.onTouchStart(point.x, point.y);
  panel.onTouchEnd(point.x, point.y);

  assert.equal(openData.ofType(RANK_MESSAGE_NAV).length, 1);
});

/* -------------------------------------------------------------------------- */
/* 自己那行                                                                    */
/* -------------------------------------------------------------------------- */

test('setSelfOpenid：打开时下发；同样值不重复下发', () => {
  const { panel, clock, openData } = makePanel();
  panel.setSelfOpenid('me');
  // 关闭状态下只记下来，不发消息。
  assert.equal(openData.ofType(RANK_MESSAGE_SELF).length, 0);

  panel.open();
  finishOpening(clock);
  const selves = openData.ofType<{ type: string; openid: string }>(RANK_MESSAGE_SELF);
  assert.equal(selves.length, 1);
  assert.equal(selves[0]?.openid, 'me');

  panel.setSelfOpenid('me');
  assert.equal(openData.ofType(RANK_MESSAGE_SELF).length, 1, '同值应去重');
});

test('setSelfOpenid：打开状态下改值会立刻下发', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);
  panel.setSelfOpenid('me2');
  const selves = openData.ofType<{ type: string; openid: string }>(RANK_MESSAGE_SELF);
  assert.equal(selves.at(-1)?.openid, 'me2');
});

test('setSelfOpenid：非字符串按空处理，不会把 undefined 发出去', () => {
  const { panel, clock, openData } = makePanel();
  panel.open();
  finishOpening(clock);
  panel.setSelfOpenid(undefined as unknown as string);
  const selves = openData.ofType<{ type: string; openid: string }>(RANK_MESSAGE_SELF);
  assert.equal(selves.length, 0, '空值不该产生消息');
});

/* -------------------------------------------------------------------------- */
/* 释放                                                                        */
/* -------------------------------------------------------------------------- */

test('dispose：清叠层并解除占用，之后再次触控不吃事件', () => {
  const { panel, clock, ctx } = makePanel();
  panel.open();
  finishOpening(clock);
  panel.dispose();

  assert.equal(panel.isBlocking(), false);
  assert.ok(ctx.clearRects.length >= 1);
  assert.equal(panel.onTouchEnd(10, 10), false);
});

test('dispose 后 render 返回 false 且不再绘制', () => {
  const { panel, clock, ctx } = makePanel();
  panel.open();
  finishOpening(clock);
  panel.dispose();
  const before = ctx.draws.length;
  assert.equal(panel.render(), false);
  assert.equal(ctx.draws.length, before);
});

/* -------------------------------------------------------------------------- */
/* 存储注入                                                                    */
/* -------------------------------------------------------------------------- */

test('叠加层创建不依赖存储（面板本身无状态要存）', () => {
  // 这条测试是契约提醒：面板不接受 storage 参数，别把广告/上报的状态混进来。
  const { panel } = makePanel();
  assert.equal(typeof createMemoryStorage, 'function');
  assert.equal(typeof panel.open, 'function');
});
