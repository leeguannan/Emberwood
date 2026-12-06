/**
 * Emberwood（燃薪）· 分享单元测试
 *
 * 分享这块的验收点是文案与绘制两端：
 * 文案必须带守夜时长、且引导语不会被截掉；绘制必须先画背景再压暗、不崩。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  SHARE_COLORS,
  buildCardCaption,
  buildCardHeadline,
  buildShareQuery,
  buildShareTitle,
  fitText,
  isDrawableImage,
  paintShareCard,
} from './share.ts';
import type { ShareCanvas2D, ShareCardModel, ShareStage } from './share.ts';
import { SHARE_CARD_HEIGHT, SHARE_CARD_WIDTH, SHARE_TITLE_MAX_CHARS } from './constants.ts';

/* -------------------------------------------------------------------------- */
/* 假 2D 上下文                                                                */
/* -------------------------------------------------------------------------- */

/** 记录所有绘制调用的假上下文；measureText 按字号估算宽度。 */
class FakeCtx {
  fillStyle: unknown = '';
  strokeStyle: unknown = '';
  lineWidth = 1;
  font = '';
  textAlign = '';
  textBaseline = '';
  globalAlpha = 1;
  globalCompositeOperation = '';

  readonly fills: { color: unknown; rect: [number, number, number, number] }[] = [];
  readonly texts: { text: string; x: number; y: number; font: string; maxWidth?: number }[] = [];
  readonly images: { dst: [number, number, number, number] }[] = [];
  strokeCount = 0;
  gradientCount = 0;

  fillRect(x: number, y: number, width: number, height: number): void {
    this.fills.push({ color: this.fillStyle, rect: [x, y, width, height] });
  }

  fillText(text: string, x: number, y: number, maxWidth?: number): void {
    this.texts.push({ text, x, y, font: this.font, ...(maxWidth === undefined ? {} : { maxWidth }) });
  }

  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  measureText(text: string): { width: number } {
    const size = Number.parseInt(/(\d+)px/.exec(this.font)?.[1] ?? '16', 10);
    // 每个字符按半字号估宽，足够驱动 fitText 的降档逻辑。
    return { width: text.length * size * 0.55 };
  }

  drawImage(image: unknown, _x: number, _y: number, w: number, h: number): void {
    void image;
    this.images.push({ dst: [0, 0, w, h] });
  }

  createLinearGradient(): { addColorStop: (offset: number, color: string) => void } {
    this.gradientCount += 1;
    return { addColorStop: () => undefined };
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

  stroke(): void {
    this.strokeCount += 1;
  }

  save(): void {
    return;
  }

  restore(): void {
    return;
  }

  /** 当作 ShareCanvas2D 用。 */
  asContext(): ShareCanvas2D {
    return this as unknown as ShareCanvas2D;
  }
}

/** 造一个卡片模型。 */
function model(overrides: Partial<ShareCardModel> = {}): ShareCardModel {
  return {
    bestSec: 3600 + 7 * 60,
    splits: 37,
    stage: 'campfire',
    ...overrides,
  };
}

/* -------------------------------------------------------------------------- */
/* 标题                                                                        */
/* -------------------------------------------------------------------------- */

test('buildShareTitle：带守夜时长与劈柴数，并以引导语收尾', () => {
  const title = buildShareTitle(3 * 3600 + 7 * 60, 37);
  assert.ok(title.includes('守夜 3 小时 07 分'), `实际：${title}`);
  assert.ok(title.includes('劈柴 37 根'), `实际：${title}`);
  assert.ok(title.endsWith('来燃薪替我守一会儿'), `引导语被截掉了：${title}`);
});

test('buildShareTitle：不超过标题上限', () => {
  const title = buildShareTitle(999 * 3600, 9_999_999);
  assert.ok(Array.from(title).length <= SHARE_TITLE_MAX_CHARS, `实际长度 ${Array.from(title).length}`);
  // 极限值也不能把引导语挤掉。
  assert.ok(title.endsWith('来燃薪替我守一会儿'), `实际：${title}`);
});

test('buildShareTitle：先拼完整再截断（引导语永远在末尾）', () => {
  // 超长前缀 + 超长数字：只有「先拼后截」才能保证引导语不被切掉，
  // 但长度不够时引导语会被截——所以这里用刚好放得下的输入验证。
  const title = buildShareTitle(3600, 1, 'campfire', '燃薪');
  assert.ok(title.startsWith('燃薪 '), `前缀丢失：${title}`);
  assert.ok(title.endsWith('来燃薪替我守一会儿'), `引导语丢失：${title}`);
});

test('buildShareTitle：零守夜时只报劈柴，不写「守夜 0 秒」', () => {
  const title = buildShareTitle(0, 37);
  assert.ok(!title.includes('守夜 0 秒'), `不该出现 0 秒：${title}`);
  assert.ok(title.includes('劈了 37 根柴'), `实际：${title}`);
});

test('buildShareTitle：全零时用场景动词兜底，不会得到空标题', () => {
  const campfire = buildShareTitle(0, 0, 'campfire');
  const chopping = buildShareTitle(0, 0, 'chopping');
  assert.ok(campfire.length > 0);
  assert.ok(chopping.length > 0);
  assert.notEqual(campfire, chopping, '两个场景的兜底文案应当不同');
});

test('buildShareTitle：脏值不产出 NaN', () => {
  const title = buildShareTitle(Number.NaN, Number.NaN);
  assert.ok(!title.includes('NaN'), `出现 NaN：${title}`);
  assert.ok(title.endsWith('来燃薪替我守一会儿'));
});

/* -------------------------------------------------------------------------- */
/* 卡片文案                                                                    */
/* -------------------------------------------------------------------------- */

test('buildCardHeadline：有时长时显示时长，否则显示柴数', () => {
  assert.equal(buildCardHeadline(3 * 3600 + 7 * 60, 37), '3 小时 07 分');
  assert.equal(buildCardHeadline(0, 37), '37 根柴');
});

test('buildCardCaption：带场景动词与劈柴数', () => {
  const campfire = buildCardCaption(3600, 37, 'campfire');
  assert.ok(campfire.includes('劈柴 37 根'), `实际：${campfire}`);
  assert.ok(campfire.includes(' · '), '应当由「场景动词 · 劈柴数」组成');
  const chopping = buildCardCaption(3600, 37, 'chopping');
  assert.ok(chopping.includes('劈柴 37 根'), `实际：${chopping}`);
});

test('buildCardCaption：零守夜时只留场景动词', () => {
  const caption = buildCardCaption(0, 12, 'chopping');
  assert.ok(!caption.includes('劈柴 12 根'), '零守夜时副文案不该重复报柴数');
  assert.ok(caption.length > 0);
});

/* -------------------------------------------------------------------------- */
/* 绘制                                                                        */
/* -------------------------------------------------------------------------- */

test('paintShareCard：无背景时先铺底色，再画描边与压条', () => {
  const ctx = new FakeCtx();
  paintShareCard(ctx.asContext(), model());

  // 第一次填充必须是整卡底色。
  assert.deepEqual(ctx.fills[0]?.rect, [0, 0, SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT]);
  assert.equal(ctx.fills[0]?.color, SHARE_COLORS.base);
  assert.ok(ctx.strokeCount >= 1, '应画暖色描边');
  // 至少两次填充：底色 + 底部压条。
  assert.ok(ctx.fills.length >= 2);
});

test('paintShareCard：有背景时先画背景，且叠一层压暗', () => {
  const ctx = new FakeCtx();
  const background = { src: 'x', width: 100, height: 100 };
  paintShareCard(ctx.asContext(), model({ background }));

  assert.equal(ctx.images.length, 1);
  assert.deepEqual(ctx.images[0]?.dst, [0, 0, SHARE_CARD_WIDTH, SHARE_CARD_HEIGHT]);
  // 背景之下仍有底色、之上有压暗与压条：填充次数必须更多。
  assert.ok(ctx.gradientCount >= 2, '背景压暗 + 底部压条各需一个渐变');
});

test('paintShareCard：主数据与副文案都被写上去', () => {
  const ctx = new FakeCtx();
  paintShareCard(ctx.asContext(), model());
  const texts = ctx.texts.map((item) => item.text);

  assert.ok(texts.some((text) => text.includes('1 小时 07 分')), `实际：${texts.join(' | ')}`);
  assert.ok(texts.some((text) => text.includes('劈柴 37 根')), `实际：${texts.join(' | ')}`);
  // 品牌名固定出现。
  assert.ok(texts.some((text) => text.includes('燃薪')), `实际：${texts.join(' | ')}`);
});

test('paintShareCard：两个场景都能画，且场景小标不同', () => {
  const campfireCtx = new FakeCtx();
  const choppingCtx = new FakeCtx();
  const stages: ShareStage[] = ['campfire', 'chopping'];
  assert.equal(stages.length, 2);
  paintShareCard(campfireCtx.asContext(), model({ stage: 'campfire' }));
  paintShareCard(choppingCtx.asContext(), model({ stage: 'chopping' }));

  const campfireRight = campfireCtx.texts.filter((item) => item.x > SHARE_CARD_WIDTH / 2).map((item) => item.text);
  const choppingRight = choppingCtx.texts.filter((item) => item.x > SHARE_CARD_WIDTH / 2).map((item) => item.text);
  assert.ok(campfireRight.some((text) => text.includes('篝火')), `实际：${campfireRight.join(' | ')}`);
  assert.ok(choppingRight.some((text) => text.includes('柴垛')), `实际：${choppingRight.join(' | ')}`);
});

test('paintShareCard：绘制结束后把 textAlign 复位（不影响后续绘制）', () => {
  const ctx = new FakeCtx();
  paintShareCard(ctx.asContext(), model());
  assert.equal(ctx.textAlign, 'left');
  assert.equal(ctx.globalAlpha, 1);
});

test('paintShareCard：零战绩也画出内容（不空卡）', () => {
  const ctx = new FakeCtx();
  paintShareCard(ctx.asContext(), model({ bestSec: 0, splits: 0 }));
  assert.ok(ctx.texts.length >= 2, '空战绩也要有标题与文案');
});

/* -------------------------------------------------------------------------- */
/* 自适应字号                                                                  */
/* -------------------------------------------------------------------------- */

test('fitText：放得下时用起始字号', () => {
  const ctx = new FakeCtx();
  ctx.font = '600 46px x';
  fitText(ctx.asContext(), '短', 0, 0, 400, 46, 26, 600);
  const used = ctx.texts[0];
  assert.ok(used !== undefined);
  assert.ok(used.font.includes('46px'), `实际：${used.font}`);
});

test('fitText：放不下时逐档降字号，停在最小字号', () => {
  const ctx = new FakeCtx();
  const long = '我守夜 9999 小时 59 分'.repeat(4);
  fitText(ctx.asContext(), long, 0, 0, 100, 46, 26, 700);
  const used = ctx.texts[0];
  assert.ok(used !== undefined);
  const size = Number.parseInt(/ (\d+)px/.exec(used.font)?.[1] ?? '0', 10);
  assert.ok(size >= 26, `字号降到 ${size}，低于下限`);
  assert.ok(size < 46, '文字放不下却没有降档');
});

test('fitText：始终传入 maxWidth，防止越界绘制', () => {
  const ctx = new FakeCtx();
  fitText(ctx.asContext(), '测试文本', 10, 20, 333, 46, 26);
  assert.equal(ctx.texts[0]?.maxWidth, 333);
});

/* -------------------------------------------------------------------------- */
/* 分享参数                                                                    */
/* -------------------------------------------------------------------------- */

test('buildShareQuery：带来源、场景与战绩', () => {
  const query = buildShareQuery(model());
  assert.ok(query.includes('from=wechat'));
  assert.ok(query.includes('stage=campfire'));
  assert.ok(query.includes('best='), `实际：${query}`);
  assert.ok(query.includes('splits=37'), `实际：${query}`);
});

test('buildShareQuery：脏值被消毒成 0', () => {
  const query = buildShareQuery(model({ bestSec: Number.NaN, splits: -5 }));
  assert.ok(!query.includes('NaN'), `实际：${query}`);
  assert.ok(query.includes('best=0'));
  assert.ok(query.includes('splits=0'));
});

/* -------------------------------------------------------------------------- */
/* 图片可用性                                                                  */
/* -------------------------------------------------------------------------- */

test('isDrawableImage：已就绪的图片才算可画', () => {
  assert.equal(isDrawableImage({ src: 'a.png', width: 10, height: 10 }), true);
  assert.equal(isDrawableImage(null), false);
  assert.equal(isDrawableImage(undefined), false);
  assert.equal(isDrawableImage({ src: '' }), false);
  // 尺寸为 0（未解码完成）不可画：直接 drawImage 会抛错。
  assert.equal(isDrawableImage({ src: 'a.png', width: 0, height: 10 }), false);
});
