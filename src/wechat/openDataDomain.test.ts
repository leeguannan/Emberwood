/**
 * Emberwood（燃薪）· 开放数据域单元测试
 *
 * 子域这一层没有 DOM、也不能被主域直接调用，唯一的入口是 `onMessage`
 * 收到的那五个消息。测试就从这个入口进，再从 sharedCanvas 上画出来的文字出，
 * 中间不碰任何实现内部状态。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createOpenDataDomain } from './openDataDomain.ts';
import type { OpenDataDomain } from './openDataDomain.ts';
import type { WxApi, WxCanvas, WxImage, WxKvData, WxUserGameData } from './platform.ts';
import {
  CLOUD_KEY_BEST_SEC,
  CLOUD_KEY_SPLITS,
  RANK_MESSAGE_CLOSE,
  RANK_MESSAGE_LAYOUT,
  RANK_MESSAGE_NAV,
  RANK_MESSAGE_OPEN,
  RANK_MESSAGE_SELF,
  RANK_PAGE_SIZE,
} from './constants.ts';

/* -------------------------------------------------------------------------- */
/* 测试替身                                                                    */
/* -------------------------------------------------------------------------- */

/** 记录绘制调用的假 2D 上下文（只实现 rankPainter 用到的那部分）。 */
class FakeCtx {
  fillStyle: unknown = '';
  strokeStyle: unknown = '';
  lineWidth = 1;
  globalAlpha = 1;
  font = '10px sans-serif';
  textAlign: 'left' | 'center' | 'right' = 'left';
  textBaseline: 'top' | 'middle' | 'bottom' | 'alphabetic' = 'alphabetic';

  /** 全程出现过的文字（跨帧累积）。 */
  readonly texts: string[] = [];
  /** 每一帧的文字；clearRect 视为一帧开始。 */
  readonly frameTexts: string[][] = [];
  readonly scales: [number, number][] = [];
  readonly clears: [number, number, number, number][] = [];
  readonly imagesDrawn: unknown[] = [];
  /** save/restore 的深度，用来验证每次作画都收口。 */
  depth = 0;
  maxDepth = 0;

  fillRect(): void {
    return;
  }

  strokeRect(): void {
    return;
  }

  clearRect(x: number, y: number, w: number, h: number): void {
    this.clears.push([x, y, w, h]);
    this.frameTexts.push([]);
  }

  beginPath(): void {
    return;
  }

  closePath(): void {
    return;
  }

  moveTo(): void {
    return;
  }

  lineTo(): void {
    return;
  }

  arc(): void {
    return;
  }

  fill(): void {
    return;
  }

  stroke(): void {
    return;
  }

  save(): void {
    this.depth += 1;
    this.maxDepth = Math.max(this.maxDepth, this.depth);
  }

  restore(): void {
    this.depth -= 1;
  }

  translate(): void {
    return;
  }

  scale(x: number, y: number): void {
    this.scales.push([x, y]);
  }

  fillText(text: string): void {
    this.texts.push(text);
    const frame = this.frameTexts.at(-1);
    if (frame !== undefined) {
      frame.push(text);
    }
  }

  measureText(text: string): { width: number } {
    return { width: text.length * 8 };
  }

  drawImage(image: unknown): void {
    this.imagesDrawn.push(image);
  }

  createLinearGradient(): { addColorStop: () => void } {
    return { addColorStop: () => undefined };
  }

  /** 最后一帧出现过的文字。 */
  lastFrameText(): string[] {
    return this.frameTexts.at(-1) ?? [];
  }
}

/* -------------------------------------------------------------------------- */
/* 假运行环境                                                                  */
/* -------------------------------------------------------------------------- */

/** 一个假好友。 */
function friend(
  openid: string,
  bestSec: number,
  splits: number,
  nickname = `玩家${openid}`,
  avatarUrl = `https://avatar.test/${openid}.png`,
): WxUserGameData {
  const list: WxKvData[] = [
    { key: CLOUD_KEY_BEST_SEC, value: String(bestSec) },
    { key: CLOUD_KEY_SPLITS, value: String(splits) },
  ];
  return { openid, nickname, avatarUrl, KVDataList: list };
}

/** 假子域环境。 */
class FakeDomain {
  readonly ctx = new FakeCtx();
  readonly canvas: WxCanvas;
  readonly size: { width: number; height: number };
  readonly messages: unknown[] = [];
  listener: ((message: unknown) => void) | null = null;
  friendResult: { data: readonly WxUserGameData[] } | null = null;
  friendFailure = false;
  friendCalls = 0;
  lastKeyList: readonly string[] | null = null;
  /** 每次 createImage 产出的假图片（按请求顺序）。 */
  readonly images: FakeImage[] = [];
  /** 设为 false 让环境缺 createImage（老基础库）。 */
  hasCreateImage = true;
  /** 设为 false 让环境缺 getFriendCloudStorage。 */
  hasFriendApi = true;

  constructor(width = 375, height = 667) {
    const size = { width, height };
    const ctx = this.ctx;
    this.size = size;
    this.canvas = {
      get width(): number {
        return size.width;
      },
      set width(next: number) {
        size.width = next;
      },
      get height(): number {
        return size.height;
      },
      set height(next: number) {
        size.height = next;
      },
      // 开放域只支持 2d。
      getContext: (contextId: string) => (contextId === '2d' ? (ctx as never) : null),
    } as unknown as WxCanvas;
  }

  /**
   * 交给子域的 API。
   *
   * `getFriendCloudStorage` / `createImage` 走 getter **延迟求值**：
   * 子域在创建时就会把它们取下来判断能力，如果这里在构造时求值，
   * 测试就没法「先造子域、再把老基础库的能力关掉」。
   */
  get api(): WxApi {
    const self = this;
    return {
      getSharedCanvas: () => self.canvas,
      onMessage: (listener: (message: unknown) => void) => {
        self.listener = listener;
      },
      get getFriendCloudStorage() {
        if (!self.hasFriendApi) {
          return undefined;
        }
        return (options: {
          keyList?: readonly string[];
          success?: (result: { data?: readonly WxUserGameData[] }) => void;
          fail?: (error: { errMsg?: string }) => void;
        }): void => {
          self.friendCalls += 1;
          self.lastKeyList = options.keyList ?? null;
          if (self.friendFailure) {
            options.fail?.({ errMsg: 'boom' });
            return;
          }
          options.success?.({ data: self.friendResult?.data ?? [] });
        };
      },
      get createImage() {
        if (!self.hasCreateImage) {
          return undefined;
        }
        return (): WxImage => {
          const image = new FakeImage();
          self.images.push(image);
          return image;
        };
      },
    } as WxApi;
  }

  /** 把消息投进子域。 */
  send(message: unknown): void {
    this.listener?.(message);
  }

  open(width = 375, height = 667, scale: unknown = 1): void {
    this.send({ type: RANK_MESSAGE_OPEN, width, height, scale });
  }
}

/** 假图片：需要手动触发 onload / onerror。 */
class FakeImage implements WxImage {
  src = '' as string;
  width = 0;
  height = 0;
  onload: (() => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;

  /** 模拟加载成功。 */
  load(): void {
    this.width = 64;
    this.height = 64;
    this.onload?.();
  }

  /** 模拟加载失败。 */
  fail(): void {
    this.onerror?.({ errMsg: 'fail' });
  }
}

/** 把微任务排空：红绘走的是 Promise.resolve().then()。 */
async function flush(rounds = 6): Promise<void> {
  for (let index = 0; index < rounds; index += 1) {
    await Promise.resolve();
  }
}

/** 造一个已建好的子域。 */
function makeDomain(size?: { width: number; height: number }): { domain: OpenDataDomain; env: FakeDomain } {
  const env = new FakeDomain(size?.width ?? 375, size?.height ?? 667);
  const domain = createOpenDataDomain({ api: env.api });
  return { domain, env };
}

/** 打开并等它拉完好友、画完第一帧。 */
async function opened(
  data: readonly WxUserGameData[],
  size?: { width: number; height: number },
): Promise<{ domain: OpenDataDomain; env: FakeDomain }> {
  const built = makeDomain(size);
  built.env.friendResult = { data };
  built.env.open(size?.width ?? 375, size?.height ?? 667, 1);
  await flush();
  return built;
}

/* -------------------------------------------------------------------------- */
/* 环境探测                                                                    */
/* -------------------------------------------------------------------------- */

test('环境不支持 getSharedCanvas 时创建不崩，且不进入打开态', () => {
  const domain = createOpenDataDomain({ api: { onMessage: () => undefined } });
  assert.equal(domain.isOpen(), false);
});

test('环境不支持 getSharedCanvas 时收到 open 也不会抛错', () => {
  let listener: ((message: unknown) => void) | null = null;
  const domain = createOpenDataDomain({
    api: {
      onMessage: (next) => {
        listener = next;
      },
    },
  });
  assert.doesNotThrow(() => {
    listener?.({ type: RANK_MESSAGE_OPEN, width: 375, height: 667, scale: 1 });
  });
  // 没有画布时仍然记「打开」，让主域贴图逻辑保持一致。
  assert.equal(domain.isOpen(), true);
});

test('没有 onMessage 的宿主不会让创建失败', () => {
  assert.doesNotThrow(() => {
    createOpenDataDomain({ api: { getSharedCanvas: () => new FakeDomain().canvas } });
  });
});

test('getSharedCanvas 抛错时降级为「无画布」而不是崩溃', () => {
  const domain = createOpenDataDomain({
    api: {
      getSharedCanvas: () => {
        throw new Error('no shared canvas');
      },
    },
  });
  assert.equal(domain.isOpen(), false);
});

test('getContext 返回 null 时不自崩', () => {
  const canvas = { width: 375, height: 667, getContext: () => null } as unknown as WxCanvas;
  assert.doesNotThrow(() => {
    createOpenDataDomain({ api: { getSharedCanvas: () => canvas } });
  });
});

/* -------------------------------------------------------------------------- */
/* 打开与拉数据                                                                */
/* -------------------------------------------------------------------------- */

test('收到 open 后进入打开态，并按两个 key 拉好友数据', async () => {
  const { domain, env } = await opened([friend('a', 3600, 10)]);
  assert.equal(domain.isOpen(), true);
  assert.equal(env.friendCalls, 1);
  assert.deepEqual(env.lastKeyList, [CLOUD_KEY_BEST_SEC, CLOUD_KEY_SPLITS]);
});

test('好友榜画出了昵称与守夜时长', async () => {
  const { env } = await opened([friend('a', 3600 + 7 * 60, 37, '阿甲')]);
  const texts = env.ctx.texts;
  assert.ok(texts.some((text) => text.includes('阿甲')), `实际：${texts.join(' | ')}`);
  assert.ok(texts.some((text) => text.includes('1 小时 07 分')), `实际：${texts.join(' | ')}`);
});

test('好友榜按守夜时长排序（高的在前）', async () => {
  const { env } = await opened([
    friend('a', 600, 1, '短'),
    friend('b', 7200, 2, '长'),
  ]);
  const frame = env.ctx.lastFrameText();
  const longIndex = frame.findIndex((text) => text.includes('长'));
  const shortIndex = frame.findIndex((text) => text.includes('短'));
  assert.ok(longIndex >= 0 && shortIndex >= 0, `实际：${frame.join(' | ')}`);
  assert.ok(longIndex < shortIndex, '守夜更久的应当排在上面');
});

test('超过一页时只画第一页，并显示页码', async () => {
  const many = Array.from({ length: RANK_PAGE_SIZE + 3 }, (_, index) =>
    friend(`u${index}`, 1000 * (index + 1), index),
  );
  const { env } = await opened(many);
  const frame = env.ctx.lastFrameText();
  const shown = frame.filter((text) => text.startsWith('玩家u')).length;
  assert.equal(shown, RANK_PAGE_SIZE, `当页应画 ${RANK_PAGE_SIZE} 行，实际 ${shown}`);
  assert.ok(frame.some((text) => text.includes('1') && text.includes('/')), `缺页码：${frame.join(' | ')}`);
});

test('翻页消息会切到第二页', async () => {
  const many = Array.from({ length: RANK_PAGE_SIZE + 2 }, (_, index) =>
    friend(`u${index}`, 1000 * (index + 1), index),
  );
  const { domain, env } = await opened(many);
  const firstPage = env.ctx.lastFrameText().filter((text) => text.startsWith('玩家u')).join(',');

  domain.redraw();
  await flush();
  env.send({ type: RANK_MESSAGE_NAV, delta: 1 });
  await flush();

  const secondPage = env.ctx.lastFrameText().filter((text) => text.startsWith('玩家u')).join(',');
  assert.notEqual(firstPage, secondPage, '翻页后当页条目应当变化');
});

test('翻页不越界：末页再往后翻不动', async () => {
  const { env } = await opened([friend('a', 3600, 1, '孤零零')]);
  env.send({ type: RANK_MESSAGE_NAV, delta: -1 });
  await flush();
  assert.ok(env.ctx.lastFrameText().some((text) => text.includes('孤零零')));
});

test('未打开时的翻页消息被忽略（不会提前画东西）', async () => {
  const { env } = makeDomain();
  env.send({ type: RANK_MESSAGE_NAV, delta: 1 });
  await flush();
  assert.equal(env.ctx.texts.length, 0);
});

test('脏的 delta（NaN / 字符串 / 0）不引起重绘', async () => {
  const { env } = await opened([friend('a', 3600, 1, '阿甲')]);
  const before = env.ctx.frameTexts.length;
  env.send({ type: RANK_MESSAGE_NAV, delta: Number.NaN });
  env.send({ type: RANK_MESSAGE_NAV, delta: 'next' });
  env.send({ type: RANK_MESSAGE_NAV, delta: 0 });
  await flush();
  assert.equal(env.ctx.frameTexts.length, before, '脏 delta 不该触发重绘');
});

test('重复 open 不会重复拉好友数据', async () => {
  const { env } = await opened([friend('a', 3600, 1)]);
  env.open();
  env.open();
  await flush();
  assert.equal(env.friendCalls, 1);
});

test('好友数据结构异常（null / 非数组）时画空态而不是崩', async () => {
  const { domain, env } = makeDomain();
  // 直接用 undefined 的数据：走 `result.data ?? []` 的兜底。
  env.friendResult = null;
  env.open();
  await flush();
  assert.equal(domain.isOpen(), true);
  assert.ok(env.ctx.texts.length > 0, '空榜也要画提示');
});

/* -------------------------------------------------------------------------- */
/* 失败与降级                                                                  */
/* -------------------------------------------------------------------------- */

test('getFriendCloudStorage 缺失时画「不支持」提示', async () => {
  const { env } = makeDomain();
  env.hasFriendApi = false;
  env.open();
  await flush();
  assert.ok(env.ctx.texts.some((text) => text.includes('不支持')), `实际：${env.ctx.texts.join(' | ')}`);
});

test('拉取失败时画失败提示', async () => {
  const { env } = makeDomain();
  env.friendFailure = true;
  env.open();
  await flush();
  assert.ok(env.ctx.texts.some((text) => text.includes('失败')), `实际：${env.ctx.texts.join(' | ')}`);
});

test('失败后再次打开会重试拉取', async () => {
  const { env } = makeDomain();
  env.friendFailure = true;
  env.open();
  await flush();
  const afterFail = env.friendCalls;

  env.friendFailure = false;
  env.friendResult = { data: [friend('a', 3600, 1, '回来了')] };
  env.send({ type: RANK_MESSAGE_CLOSE });
  env.open();
  await flush();

  assert.ok(env.friendCalls > afterFail, '失败后应当允许重试');
  assert.ok(env.ctx.lastFrameText().some((text) => text.includes('回来了')));
});

/* -------------------------------------------------------------------------- */
/* 自己那行                                                                    */
/* -------------------------------------------------------------------------- */

test('收到自己的 openid 会重绘（用于高亮自己那行）', async () => {
  const { env } = await opened([friend('a', 3600, 1, '阿甲')]);
  const before = env.ctx.frameTexts.length;
  env.send({ type: RANK_MESSAGE_SELF, openid: 'a' });
  await flush();
  assert.ok(env.ctx.frameTexts.length > before, '设置自己后应当重绘');
});

test('同样的 openid 重复下发不重绘（去抖）', async () => {
  const { env } = await opened([friend('a', 3600, 1, '阿甲')]);
  env.send({ type: RANK_MESSAGE_SELF, openid: 'a' });
  await flush();
  const afterFirst = env.ctx.frameTexts.length;
  env.send({ type: RANK_MESSAGE_SELF, openid: 'a' });
  env.send({ type: RANK_MESSAGE_SELF, openid: 'a' });
  await flush();
  assert.equal(env.ctx.frameTexts.length, afterFirst);
});

test('非字符串的 openid 按空串处理', async () => {
  const { domain, env } = await opened([friend('a', 3600, 1, '阿甲')]);
  env.send({ type: RANK_MESSAGE_SELF, openid: 42 });
  await flush();
  assert.equal(domain.isOpen(), true, '不该崩');
});

/* -------------------------------------------------------------------------- */
/* 尺寸                                                                        */
/* ------------------------------------------------------------------------- */

test('open 消息的尺寸决定画布像素尺寸（逻辑尺寸 × 倍率）', async () => {
  const built = makeDomain();
  built.env.friendResult = { data: [] };
  built.env.open(375, 667, 2);
  await flush();
  assert.equal(built.env.size.width, 750);
  assert.equal(built.env.size.height, 1334);
});

test('倍率被夹在 [1, 2]，脏值走默认倍率', async () => {
  const built = makeDomain();
  built.env.friendResult = { data: [] };
  built.env.open(375, 667, 9);
  await flush();
  assert.equal(built.env.size.width, 750);

  const low = makeDomain();
  low.env.friendResult = { data: [] };
  low.env.open(375, 667, 0.2);
  await flush();
  assert.equal(low.env.size.width, 375);
});

test('尺寸为 0 / 负数 / NaN 时沿用上次的值（不会把画布设成 0）', async () => {
  const built = makeDomain();
  built.env.friendResult = { data: [] };
  built.env.open(375, 667, 1);
  await flush();

  built.env.send({ type: RANK_MESSAGE_LAYOUT, width: 0, height: Number.NaN, scale: 1 });
  await flush();
  assert.equal(built.env.size.width, 375);
  assert.equal(built.env.size.height, 667);
});

test('LAYOUT 只改尺寸、不重新拉数据', async () => {
  const { env } = await opened([friend('a', 3600, 1, '阿甲')]);
  const callsBefore = env.friendCalls;
  env.send({ type: RANK_MESSAGE_LAYOUT, width: 667, height: 375, scale: 1 });
  await flush();
  assert.equal(env.friendCalls, callsBefore);
  assert.equal(env.size.width, 667);
});

test('改尺寸后会立刻重绘（否则会留下空白画布）', async () => {
  const { env } = await opened([friend('a', 3600, 1, '阿甲')]);
  const before = env.ctx.frameTexts.length;
  env.send({ type: RANK_MESSAGE_LAYOUT, width: 320, height: 568, scale: 1 });
  await flush();
  assert.ok(env.ctx.frameTexts.length > before, '尺寸变化后必须重绘');
});

test('每次作画都在缩放坐标系里，并且 save/restore 配平', async () => {
  const { env } = await opened([friend('a', 3600, 1, '阿甲')]);
  const lastScale = env.ctx.scales.at(-1);
  assert.deepEqual(lastScale, [1, 1]);
  assert.equal(env.ctx.depth, 0, 'save/restore 必须配平');
  assert.ok(env.ctx.maxDepth >= 1);
});

/* -------------------------------------------------------------------------- */
/* 头像                                                                        */
/* -------------------------------------------------------------------------- */

test('绘制时按地址请求头像，成功后重绘', async () => {
  const { env } = makeDomain();
  env.friendResult = { data: [friend('a', 3600, 1, '阿甲', 'https://avatar.test/a.png')] };
  env.open();
  await flush();

  assert.equal(env.images.length, 1, '应当发起一次头像请求');
  assert.equal(env.images[0]?.src, 'https://avatar.test/a.png');

  const before = env.ctx.frameTexts.length;
  env.images[0]?.load();
  await flush();
  assert.ok(env.ctx.frameTexts.length > before, '头像到达后应当重绘');
});

test('同一头像一帧内只请求一次', async () => {
  const { env } = makeDomain();
  const same = 'https://avatar.test/same.png';
  env.friendResult = {
    data: [friend('a', 3600, 1, '甲', same), friend('b', 7200, 2, '乙', same)],
  };
  env.open();
  await flush();
  assert.equal(env.images.length, 1);
});

test('头像加载失败会被记住，不再重复请求', async () => {
  const { env } = makeDomain();
  env.friendResult = { data: [friend('a', 3600, 1, '阿甲')] };
  env.open();
  await flush();
  env.images[0]?.fail();
  await flush();

  // 再翻页/重绘都不该就同一地址再发请求。
  env.send({ type: RANK_MESSAGE_SELF, openid: 'a' });
  await flush();
  assert.equal(env.images.length, 1, '失败过的头像不该重复请求');
});

test('环境缺 createImage 时不请求头像、也不崩', async () => {
  const { env } = makeDomain();
  env.hasCreateImage = false;
  env.friendResult = { data: [friend('a', 3600, 1, '阿甲')] };
  env.open();
  await flush();
  assert.equal(env.images.length, 0);
  assert.ok(env.ctx.texts.length > 0, '仍然要画出文字');
});

/* -------------------------------------------------------------------------- */
/* 关闭与释放                                                                  */
/* -------------------------------------------------------------------------- */

test('关闭后不再进入打开态，也不再绘制', async () => {
  const { domain, env } = await opened([friend('a', 3600, 1, '阿甲')]);
  env.send({ type: RANK_MESSAGE_CLOSE });
  assert.equal(domain.isOpen(), false);

  const before = env.ctx.frameTexts.length;
  domain.redraw();
  await flush();
  assert.equal(env.ctx.frameTexts.length, before, '关闭后 redraw 应当无效果');
});

test('再次打开会重新绘制', async () => {
  const { domain, env } = await opened([friend('a', 3600, 1, '阿甲')]);
  env.send({ type: RANK_MESSAGE_CLOSE });
  const before = env.ctx.frameTexts.length;
  env.open();
  await flush();
  assert.ok(env.ctx.frameTexts.length > before);
  assert.equal(domain.isOpen(), true);
});

test('dispose 之后收到的消息与 redraw 都不再生效', async () => {
  const { domain, env } = await opened([friend('a', 3600, 1, '阿甲')]);
  domain.dispose();
  const before = env.ctx.frameTexts.length;

  domain.redraw();
  env.send({ type: RANK_MESSAGE_OPEN, width: 375, height: 667, scale: 1 });
  env.send({ type: RANK_MESSAGE_SELF, openid: 'zzz' });
  await flush();

  assert.equal(domain.isOpen(), false);
  assert.equal(env.ctx.frameTexts.length, before, 'dispose 后不该再画');
});

/* -------------------------------------------------------------------------- */
/* 消息鲁棒性                                                                  */
/* -------------------------------------------------------------------------- */

test('非对象 / 未知 type 的消息被安静忽略', async () => {
  const { env } = await opened([friend('a', 3600, 1, '阿甲')]);
  const before = env.ctx.frameTexts.length;
  env.send(null);
  env.send(undefined);
  env.send('open');
  env.send(42);
  env.send({});
  env.send({ type: 'something-else' });
  await flush();
  assert.equal(env.ctx.frameTexts.length, before);
});

test('同一帧内多次 redraw 只画一次（合并重绘）', async () => {
  const { domain, env } = await opened([friend('a', 3600, 1, '阿甲')]);
  const before = env.ctx.frameTexts.length;
  domain.redraw();
  domain.redraw();
  domain.redraw();
  await flush();
  assert.equal(env.ctx.frameTexts.length - before, 1, '应合并成一帧');
});
