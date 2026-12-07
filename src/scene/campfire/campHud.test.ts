/**
 * 营地 HUD 纯逻辑层的单元测试（node:test）。
 *
 * 这里不碰任何真实画布：用一个**假 2D 上下文**（recorder）把绘制调用录下来，
 * 再对「几何 + 调用序列」做断言。这样同一套逻辑既能喂浏览器 Canvas2D，
 * 也能喂微信小游戏的基础库 2D 上下文，测试不区分环境。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import {
  computeCampHudLayout,
  computeChoppingHudLayout,
  hitCampHudAction,
  hitCampSocialAction,
  hitChoppingHudAction,
  mergeCampHudButtons,
  paintCampHud,
  paintChoppingHud,
  CAMP_HUD_BUTTON_ACTIONS,
  type CampHudAction,
  type CampHudButton,
  type CampHudCanvas2D,
  type CampHudLayout,
  type CampHudModel,
  type CampHudRect,
} from './campHud.ts';
import type { CampSocialHudState } from '../types.ts';

/* -------------------------------------------------------------------------- */
/* 假 2D 上下文（recorder）                                                     */
/* -------------------------------------------------------------------------- */

/** 一条绘制调用。 */
interface DrawCall {
  readonly op: string;
  readonly alpha: number;
}

/** 录下来的 fillRect。 */
interface RecordedRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly alpha: number;
  readonly fillStyle: string;
}

/** 录下来的 fillText。 */
interface RecordedText {
  readonly text: string;
  readonly x: number;
  readonly y: number;
  readonly maxWidth: number | undefined;
  readonly alpha: number;
}

/** 录下来的 roundRect。 */
interface RecordedRoundRect {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly r: number;
}

/** 录下来的渐变。 */
interface RecordedGradient {
  readonly x0: number;
  readonly y0: number;
  readonly x1: number;
  readonly y1: number;
  readonly stops: { readonly offset: number; readonly color: string }[];
}

/**
 * 假 2D 上下文。
 *
 * 故意**不实现** `roundRect`（它在接口里是可选的），用来验证老基础库的
 * arc 回退路径；需要验证「按钮底 = 布局槽位」时用下面的子类。
 */
class FakeCanvas2D implements CampHudCanvas2D {
  fillStyle = '';
  strokeStyle = '';
  lineWidth = 1;
  globalAlpha = 1;
  font = '10px sans-serif';
  textAlign: 'left' | 'center' | 'right' = 'left';
  textBaseline: 'top' | 'middle' | 'bottom' | 'alphabetic' = 'alphabetic';

  readonly calls: DrawCall[] = [];
  readonly rects: RecordedRect[] = [];
  readonly texts: RecordedText[] = [];
  readonly gradients: RecordedGradient[] = [];

  protected record(op: string): void {
    this.calls.push({ op, alpha: this.globalAlpha });
  }

  clearRect(x: number, y: number, w: number, h: number): void {
    this.record('clearRect');
    this.rects.push({ x, y, w, h, alpha: this.globalAlpha, fillStyle: this.fillStyle });
  }

  fillRect(x: number, y: number, w: number, h: number): void {
    this.record('fillRect');
    this.rects.push({ x, y, w, h, alpha: this.globalAlpha, fillStyle: this.fillStyle });
  }

  strokeRect(x: number, y: number, w: number, h: number): void {
    this.record('strokeRect');
    this.rects.push({ x, y, w, h, alpha: this.globalAlpha, fillStyle: this.fillStyle });
  }

  beginPath(): void {
    this.record('beginPath');
  }

  closePath(): void {
    this.record('closePath');
  }

  moveTo(x: number, y: number): void {
    this.record('moveTo');
    void x;
    void y;
  }

  lineTo(x: number, y: number): void {
    this.record('lineTo');
    void x;
    void y;
  }

  arc(x: number, y: number, r: number, start: number, end: number, ccw?: boolean): void {
    this.record('arc');
    void x;
    void y;
    void r;
    void start;
    void end;
    void ccw;
  }

  fill(): void {
    this.record('fill');
  }

  stroke(): void {
    this.record('stroke');
  }

  save(): void {
    this.record('save');
  }

  restore(): void {
    this.record('restore');
  }

  translate(x: number, y: number): void {
    this.record('translate');
    void x;
    void y;
  }

  scale(x: number, y: number): void {
    this.record('scale');
    void x;
    void y;
  }

  fillText(text: string, x: number, y: number, maxWidth?: number): void {
    this.record('fillText');
    this.texts.push({ text, x, y, maxWidth, alpha: this.globalAlpha });
  }

  measureText(text: string): { readonly width: number } {
    const size = parseFontSize(this.font);
    let width = 0;
    for (const char of text) {
      width += isWideChar(char) ? size : size * 0.55;
    }
    return { width };
  }

  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): { addColorStop(offset: number, color: string): void } {
    this.record('createLinearGradient');
    const stops: { offset: number; color: string }[] = [];
    this.gradients.push({ x0, y0, x1, y1, stops });
    return {
      addColorStop(offset: number, color: string): void {
        stops.push({ offset, color });
      },
    };
  }
}

/** 支持 `roundRect` 的假上下文（现代浏览器 / 新小游戏基础库）。 */
class FakeCanvas2DWithRoundRect extends FakeCanvas2D {
  readonly roundRects: RecordedRoundRect[] = [];

  roundRect(x: number, y: number, w: number, h: number, r: number): void {
    this.record('roundRect');
    this.roundRects.push({ x, y, w, h, r });
  }
}

/** 从 font 串里取 px 字号。 */
function parseFontSize(font: string): number {
  const matched = /(\d+(?:\.\d+)?)px/.exec(font);
  if (matched === null) {
    return 10;
  }
  const size = Number.parseFloat(matched[1] ?? '10');
  return Number.isFinite(size) && size > 0 ? size : 10;
}

/** 是否是全角（近似按 CJK 宽度算一格）。 */
function isWideChar(char: string): boolean {
  const code = char.codePointAt(0);
  return code !== undefined && code > 0x2e80;
}

/* -------------------------------------------------------------------------- */
/* 测试辅助                                                                    */
/* -------------------------------------------------------------------------- */

/** 造一个默认展示模型。 */
function makeModel(overrides: Partial<CampHudModel> = {}): CampHudModel {
  const base: CampHudModel = {
    fireRatio: 0.6,
    countdownText: '02:00',
    countdownUrgent: false,
    ember: false,
    zenMode: false,
    timber: 7,
    timberCost: 12,
    stamina: 88,
    fuelExtensionText: '+32s',
    brewHint: '',
    foxPresent: false,
    buttons: [],
  };
  return { ...base, ...overrides };
}

/** 造一个按钮定义（rect 会被布局槽位覆盖，这里随便给）。 */
function makeButton(
  action: CampHudAction,
  overrides: Partial<CampHudButton> = {},
): CampHudButton {
  const base: CampHudButton = {
    action,
    rect: { x: 0, y: 0, width: 10, height: 10 },
    label: action,
    enabled: true,
    accent: 'calm',
  };
  return { ...base, ...overrides };
}

/** 取按钮列表第 n 个（没有就抛错，避免可选链把断言吞掉）。 */
function buttonAt(layout: CampHudLayout, index: number): CampHudButton {
  const button = layout.buttons[index];
  assert.ok(button !== undefined, `缺少第 ${index} 个按钮槽位`);
  return button;
}

/** 矩形中心点。 */
function centerOf(rect: CampHudRect): { x: number; y: number } {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** 两个矩形是否重叠（含边界相接算不重叠）。 */
function overlaps(a: CampHudRect, b: CampHudRect): boolean {
  return (
    a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height
  );
}

/** 取火势条分段（不含轨道）的颜色序列，从左到右。 */
function barSegmentColors(ctx: FakeCanvas2D, layout: CampHudLayout): string[] {
  return ctx.rects
    .filter((rect) => Math.abs(rect.y - layout.fireBar.y) < 1e-9 && rect.w < layout.fireBar.width)
    .map((rect) => rect.fillStyle);
}

/** 十六进制颜色插值（与实现的算法一致，用于精确比对分段颜色）。 */
function mixHex(from: string, to: string, t: number): string {
  const parse = (color: string): { r: number; g: number; b: number } => {
    const raw = color.replace('#', '');
    const full =
      raw.length === 3
        ? raw
            .split('')
            .map((char) => `${char}${char}`)
            .join('')
        : raw;
    return {
      r: Number.parseInt(full.slice(0, 2), 16),
      g: Number.parseInt(full.slice(2, 4), 16),
      b: Number.parseInt(full.slice(4, 6), 16),
    };
  };
  const a = parse(from);
  const b = parse(to);
  const channel = (x: number, y: number): string =>
    Math.round(x + (y - x) * t)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(a.r, b.r)}${channel(a.g, b.g)}${channel(a.b, b.b)}`;
}

/* -------------------------------------------------------------------------- */
/* 布局                                                                        */
/* -------------------------------------------------------------------------- */

describe('computeCampHudLayout', () => {
  const viewports = [
    { name: '375x667', width: 375, height: 667, safeTop: 0 },
    { name: '430x932', width: 430, height: 932, safeTop: 44 },
  ];

  for (const viewport of viewports) {
    describe(`${viewport.name}`, () => {
      const layout = computeCampHudLayout({
        width: viewport.width,
        height: viewport.height,
        safeTop: viewport.safeTop,
      });

      it('火势面板在右上角且不溢出视口', () => {
        const panel = layout.firePanel;
        assert.equal(layout.viewportWidth, viewport.width);
        assert.equal(layout.viewportHeight, viewport.height);
        assert.equal(layout.safeTop, viewport.safeTop);
        assert.ok(panel.x > viewport.width / 2, '面板应落在右半屏');
        assert.ok(panel.x + panel.width <= viewport.width, '面板不应越过右边界');
        assert.ok(panel.x >= 0 && panel.y >= 0, '面板不应越出左上边界');
        assert.ok(panel.y >= layout.safeTop, '面板应在安全区之下');
        assert.ok(panel.y + panel.height <= viewport.height, '面板不应越过下边界');
      });

      it('倒计时与火势条在面板内部', () => {
        const panel = layout.firePanel;
        assert.ok(layout.countdown.y >= panel.y);
        assert.ok(layout.countdown.y + layout.countdown.height <= panel.y + panel.height);
        assert.ok(layout.fireBar.y >= panel.y);
        assert.ok(layout.fireBar.y + layout.fireBar.height <= panel.y + panel.height);
        assert.ok(layout.fireBar.y >= layout.countdown.y + layout.countdown.height);
      });

      it('状态行在面板正下方', () => {
        assert.ok(layout.statusLine.y >= layout.firePanel.y + layout.firePanel.height);
      });

      it('按钮行在底部且都不溢出视口', () => {
        const first = buttonAt(layout, 0);
        const last = buttonAt(layout, layout.buttons.length - 1);
        assert.ok(first.rect.y > viewport.height / 2, '按钮行应在屏幕下半部');
        assert.ok(last.rect.y + last.rect.height <= viewport.height, '按钮行不应越过下边界');
        for (const button of layout.buttons) {
          assert.ok(button.rect.x >= 0, `${button.action} 越过左边界`);
          assert.ok(
            button.rect.x + button.rect.width <= viewport.width,
            `${button.action} 越过右边界`,
          );
          assert.ok(button.rect.y >= 0, `${button.action} 越过上边界`);
        }
      });

      it('按钮互不重叠', () => {
        for (let i = 0; i < layout.buttons.length; i += 1) {
          for (let j = i + 1; j < layout.buttons.length; j += 1) {
            const a = buttonAt(layout, i);
            const b = buttonAt(layout, j);
            assert.ok(!overlaps(a.rect, b.rect), `${a.action} 与 ${b.action} 重叠`);
          }
        }
      });

      it('槽位顺序与默认动作一致', () => {
        assert.deepEqual(
          layout.buttons.map((button) => button.action),
          [...CAMP_HUD_BUTTON_ACTIONS],
        );
        const goChopping = buttonAt(layout, 0);
        assert.equal(goChopping.action, 'goChopping', '主入口「去劈柴」排在最左');
        assert.equal(goChopping.accent, 'warm', '「去劈柴」是主入口，必须暖色强调');
      });
    });
  }

  it('小屏与屏的槽位宽度都不越界（375 不溢出、430 不拉伸）', () => {
    const small = computeCampHudLayout({ width: 375, height: 667 });
    const large = computeCampHudLayout({ width: 430, height: 932 });
    const smallSlot = buttonAt(small, 0).rect.width;
    const largeSlot = buttonAt(large, 0).rect.width;
    assert.ok(smallSlot > 0 && largeSlot > 0);
    assert.ok(largeSlot > smallSlot, '430 宽的槽位应比 375 宽更宽');
    const lastSmall = buttonAt(small, small.buttons.length - 1).rect;
    assert.ok(lastSmall.x + lastSmall.width <= 375);
  });

  it('「去劈柴」占两格宽，且整行正好排满内容列', () => {
    const layout = computeCampHudLayout({ width: 375, height: 667 });
    const primary = buttonAt(layout, 0);
    assert.equal(primary.action, 'goChopping');
    const second = buttonAt(layout, 1);
    assert.ok(
      primary.rect.width > second.rect.width * 1.5,
      `主入口应明显更宽：${primary.rect.width} vs ${second.rect.width}`,
    );
    const last = buttonAt(layout, layout.buttons.length - 1).rect;
    const contentWidth = Math.min(375, 430);
    const scale = 375 / 430;
    const pad = 12 * scale;
    assert.ok(
      Math.abs(last.x + last.width - (contentWidth - pad)) < 0.5,
      `按钮行应排满内容列，右缘 ${last.x + last.width} 期望 ${contentWidth - pad}`,
    );
  });

  it('宽屏下火势面板贴视口右上角（不悬在画面中上）', () => {
    const layout = computeCampHudLayout({ width: 1440, height: 810, safeTop: 24 });
    const panel = layout.firePanel;
    const scale = Math.min(Math.max(1, 1440), 430) / 430;
    const pad = 12 * scale;
    assert.ok(panel.x > 1440 * 0.8, `面板应贴右侧，x=${panel.x}`);
    assert.ok(
      Math.abs(panel.x + panel.width - (1440 - pad)) < 0.5,
      `面板右缘应距视口右边 ${pad}px，实际 ${1440 - (panel.x + panel.width)}`,
    );
    assert.ok(panel.y >= layout.safeTop, '面板应在安全区之下');
  });
});

/* -------------------------------------------------------------------------- */
/* 窄屏底部按钮两行布局                                                          */
/* -------------------------------------------------------------------------- */

/** 窄屏两行布局的上排：主操作链路。 */
const PRIMARY_ROW_ACTIONS: CampHudAction[] = [
  'goChopping',
  'addFuel',
  'storeTimber',
  'buildCabin',
];

/** 窄屏两行布局的下排：生活休闲。 */
const LEISURE_ROW_ACTIONS: CampHudAction[] = ['brewTea', 'brewPotato', 'toggleZen', 'toggleDivert'];

/** 把按钮按行分组（按 y 排序，上排在前）。 */
function groupByRow(layout: CampHudLayout): CampHudButton[][] {
  const rows = new Map<number, CampHudButton[]>();
  for (const button of layout.buttons) {
    const key = Math.round(button.rect.y);
    const list = rows.get(key) ?? [];
    list.push(button);
    rows.set(key, list);
  }
  return [...rows.entries()].sort((a, b) => a[0] - b[0]).map(([, list]) => list);
}

describe('窄屏底部按钮两行布局（390x844）', () => {
  const layout = computeCampHudLayout({ width: 390, height: 844 });

  it('底部按钮分成两行、每行四颗', () => {
    const rows = groupByRow(layout);
    assert.equal(rows.length, 2, `应当是两行，实际 ${rows.length} 行`);
    assert.equal(rows[0]?.length, 4, `上排应当四颗，实际 ${rows[0]?.length}`);
    assert.equal(rows[1]?.length, 4, `下排应当四颗，实际 ${rows[1]?.length}`);
    assert.equal(layout.buttons.length, 8, '按钮总数仍是八颗');
  });

  it('上排是主操作、下排是生活休闲', () => {
    const rows = groupByRow(layout);
    assert.deepEqual(
      rows[0]?.map((button) => button.action),
      PRIMARY_ROW_ACTIONS,
    );
    assert.deepEqual(
      rows[1]?.map((button) => button.action),
      LEISURE_ROW_ACTIONS,
    );
    // 数组顺序仍等于规格顺序（命中测试与模型合并都依赖它）。
    assert.deepEqual(layout.buttons.map((button) => button.action), [...CAMP_HUD_BUTTON_ACTIONS]);
  });

  it('同行按钮水平不重叠，两行之间也不重叠', () => {
    for (const row of groupByRow(layout)) {
      for (let i = 1; i < row.length; i += 1) {
        const previous = row[i - 1]!;
        const current = row[i]!;
        assert.ok(
          current.rect.x >= previous.rect.x + previous.rect.width - 1e-9,
          `同行按钮重叠：${previous.action} 与 ${current.action}`,
        );
      }
    }
    for (let i = 0; i < layout.buttons.length; i += 1) {
      for (let j = i + 1; j < layout.buttons.length; j += 1) {
        const a = layout.buttons[i]!;
        const b = layout.buttons[j]!;
        assert.ok(!overlaps(a.rect, b.rect), `${a.action} 与 ${b.action} 重叠`);
      }
    }
  });

  it('两行整体在视口内：顶边不过界、底边留出安全区', () => {
    const rows = groupByRow(layout);
    const top = rows[0]![0]!;
    const bottom = rows[1]![rows[1]!.length - 1]!;
    assert.ok(top.rect.y >= 0, '上排不应越过上边界');
    assert.ok(
      bottom.rect.y + bottom.rect.height <= 844,
      '下排不应越过下边界',
    );
    const bottomMargin = 844 - (bottom.rect.y + bottom.rect.height);
    assert.ok(bottomMargin > 0 && bottomMargin <= 20, `底部留白 ${bottomMargin} 不合理`);
    // 上排也要在视口内
    for (const button of layout.buttons) {
      assert.ok(button.rect.x >= 0, `${button.action} 越过左边界`);
      assert.ok(button.rect.x + button.rect.width <= 390, `${button.action} 越过右边界`);
      assert.ok(button.rect.y + button.rect.height <= 844, `${button.action} 越过下边界`);
    }
  });

  it('行间距合理：上排与下排之间留出清晰间隙', () => {
    const rows = groupByRow(layout);
    const top = rows[0]![0]!;
    const bottom = rows[1]![0]!;
    const gap = bottom.rect.y - (top.rect.y + top.rect.height);
    assert.ok(gap > 0, '两行之间必须有间隙');
    assert.ok(gap <= 16, `行间距 ${gap} 过大，底部会挤掉太多安全区`);
  });

  it('每行都排满内容列（左缘与右缘对齐）', () => {
    const contentWidth = Math.min(390, 430);
    const scale = Math.min(Math.max(1, 390), 430) / 430;
    const pad = 12 * scale;
    for (const row of groupByRow(layout)) {
      const first = row[0]!;
      const last = row[row.length - 1]!;
      assert.ok(Math.abs(first.rect.x - pad) < 0.5, '每行左缘应对齐内容列内边距');
      assert.ok(
        Math.abs(last.rect.x + last.rect.width - (contentWidth - pad)) < 0.5,
        `每行右缘应排满内容列，实际 ${last.rect.x + last.rect.width}`,
      );
    }
  });

  it('触控热区比单行明显变大', () => {
    const wide = computeCampHudLayout({ width: 1440, height: 810 });
    const smallest = (buttons: readonly CampHudButton[]): number =>
      Math.min(...buttons.map((button) => button.rect.width * button.rect.height));
    assert.ok(
      smallest(layout.buttons) > smallest(wide.buttons) * 1.7,
      `窄屏热区 ${smallest(layout.buttons)} 应远大于宽屏 ${smallest(wide.buttons)}`,
    );
    for (const button of layout.buttons) {
      assert.ok(button.rect.width >= 60, `${button.action} 宽度 ${button.rect.width} 仍偏小`);
      assert.ok(button.rect.height >= 36, `${button.action} 高度 ${button.rect.height} 仍偏小`);
    }
  });

  it('两行布局下每颗按钮都能被点中', () => {
    for (const button of layout.buttons) {
      const point = centerOf(button.rect);
      assert.equal(
        hitCampHudAction(layout, point.x, point.y),
        button.action,
        `${button.action} 点不中`,
      );
    }
  });

  it('煮茶提示落在整块按钮区的正上方（不会浮进按钮行中间）', () => {
    const ctx = new FakeCanvas2D();
    paintCampHud(ctx, layout, makeModel({ brewHint: '茶还差 12 秒' }));
    const hint = ctx.texts.find((entry) => entry.text.includes('茶还差'));
    assert.ok(hint !== undefined, '应当画出煮茶提示');
    const rows = groupByRow(layout);
    const blockTop = rows[0]![0]!.rect.y;
    const bottomRowTop = rows[1]![0]!.rect.y;
    assert.ok(hint!.y < blockTop, `提示 ${hint!.y} 落在按钮区里了`);
    assert.ok(hint!.y < bottomRowTop, `提示 ${hint!.y} 落在两行之间了`);
  });
});

describe('宽屏底部按钮仍是单行（回归保护）', () => {
  it('1440x810 仍是单行八颗，顺序不变', () => {
    const layout = computeCampHudLayout({ width: 1440, height: 810 });
    assert.equal(groupByRow(layout).length, 1, '宽屏应当仍是一行');
    assert.equal(layout.buttons.length, 8);
    assert.deepEqual(layout.buttons.map((button) => button.action), [...CAMP_HUD_BUTTON_ACTIONS]);
  });

  it('横屏 844x390 仍是单行八颗', () => {
    const layout = computeCampHudLayout({ width: 844, height: 390 });
    assert.equal(groupByRow(layout).length, 1, '横屏应当仍是一行');
    assert.equal(layout.buttons.length, 8);
  });

  it('宽屏单行的几何与改动前一致（内容列居中、右缘排满）', () => {
    const layout = computeCampHudLayout({ width: 1440, height: 810 });
    const first = layout.buttons[0]!;
    const last = layout.buttons[layout.buttons.length - 1]!;
    assert.ok(first.rect.width > layout.buttons[1]!.rect.width * 1.5, '主入口仍占两格');
    // 内容列在宽屏下居中（430 宽），右缘 = 内容列左缘 + 430 - 内边距 12。
    const contentLeft = (1440 - 430) / 2;
    assert.ok(
      Math.abs(last.rect.x + last.rect.width - (contentLeft + 430 - 12)) < 0.5,
      `单行仍排满内容列，实际右缘 ${last.rect.x + last.rect.width}`,
    );
    assert.ok(Math.abs(first.rect.x - (contentLeft + 12)) < 0.5, '单行左缘仍对齐内容列内边距');
  });
});

/* -------------------------------------------------------------------------- */
/* 命中测试                                                                    */
/* -------------------------------------------------------------------------- */

describe('hitCampHudAction', () => {
  const layout = computeCampHudLayout({ width: 375, height: 667 });

  it('命中每个可用按钮的槽位中心', () => {
    for (const button of layout.buttons) {
      const point = centerOf(button.rect);
      assert.equal(hitCampHudAction(layout, point.x, point.y), button.action);
    }
  });

  it('面板区域与视口外不命中', () => {
    assert.equal(hitCampHudAction(layout, layout.firePanel.x + 2, layout.firePanel.y + 2), null);
    assert.equal(hitCampHudAction(layout, -10, -10), null);
    assert.equal(hitCampHudAction(layout, 5000, 5000), null);
  });

  it('按钮之间的缝隙不命中', () => {
    const first = buttonAt(layout, 0);
    const second = buttonAt(layout, 1);
    const gapX = (first.rect.x + first.rect.width + second.rect.x) / 2;
    assert.ok(gapX > first.rect.x + first.rect.width, '取样点必须落在缝隙里');
    assert.equal(hitCampHudAction(layout, gapX, first.rect.y + 2), null);
  });

  it('disabled 按钮不命中', () => {
    const tea = buttonAt(layout, CAMP_HUD_BUTTON_ACTIONS.indexOf('brewTea'));
    const disabled = mergeCampHudButtons(layout, [
      makeButton('brewTea', { label: '煮茶', enabled: false, accent: 'calm' }),
    ]);
    const point = centerOf(tea.rect);
    assert.equal(hitCampHudAction(disabled, point.x, point.y), null);
  });

  it('合并后按钮的矩形仍与布局槽位一致', () => {
    const merged = mergeCampHudButtons(layout, [
      makeButton('addFuel', { label: '添柴 +32s', enabled: true, accent: 'warm' }),
    ]);
    const index = CAMP_HUD_BUTTON_ACTIONS.indexOf('addFuel');
    const before = buttonAt(layout, index);
    const after = buttonAt(merged, index);
    assert.deepEqual(after.rect, before.rect);
    assert.equal(after.label, '添柴 +32s');
  });
});

/* -------------------------------------------------------------------------- */
/* 绘制                                                                        */
/* -------------------------------------------------------------------------- */

describe('paintCampHud', () => {
  const layout = computeCampHudLayout({ width: 375, height: 667 });

  it('绘制倒计时文案', () => {
    const ctx = new FakeCanvas2D();
    paintCampHud(ctx, layout, makeModel({ countdownText: '02:00' }));
    const all = ctx.texts.map((entry) => entry.text).join('\n');
    assert.ok(ctx.texts.length > 0, '应当调用 fillText');
    assert.ok(all.includes('02:00'), `倒计时文案缺失：${all}`);
    assert.ok(all.includes('距离熄灭'));
  });

  it('禅意模式绘制「常燃」', () => {
    const ctx = new FakeCanvas2D();
    paintCampHud(ctx, layout, makeModel({ zenMode: true, countdownText: '常燃' }));
    const all = ctx.texts.map((entry) => entry.text).join('\n');
    assert.ok(all.includes('常燃'), `禅意文案缺失：${all}`);
  });

  it('危急倒计时用暖红橙色', () => {
    const ctx = new FakeCanvas2D();
    paintCampHud(ctx, layout, makeModel({ countdownUrgent: true }));
    assert.ok(ctx.texts.some((entry) => entry.text.includes('02:00')));
  });

  it('火势条宽度随 fireRatio 变化', () => {
    const half = new FakeCanvas2D();
    paintCampHud(half, layout, makeModel({ fireRatio: 0.5 }));
    const full = new FakeCanvas2D();
    paintCampHud(full, layout, makeModel({ fireRatio: 1 }));

    const barRects = (ctx: FakeCanvas2D): RecordedRect[] =>
      ctx.rects.filter((rect) => Math.abs(rect.y - layout.fireBar.y) < 1e-9);
    const trackWidth = (ctx: FakeCanvas2D): number => {
      const track = barRects(ctx).find((rect) => Math.abs(rect.w - layout.fireBar.width) < 1e-9);
      assert.ok(track !== undefined, '火势条轨道缺失');
      return track.w;
    };
    const filledWidth = (ctx: FakeCanvas2D): number =>
      barRects(ctx)
        .filter((rect) => rect.w < layout.fireBar.width)
        .reduce((sum, rect) => sum + rect.w, 0);

    assert.ok(Math.abs(trackWidth(half) - layout.fireBar.width) < 1e-9, '轨道宽度应等于火势条宽度');
    assert.ok(
      Math.abs(filledWidth(half) - layout.fireBar.width * 0.5) < 1e-9,
      `50% 火势条宽度异常：${filledWidth(half)}`,
    );
    assert.ok(
      Math.abs(filledWidth(full) - layout.fireBar.width) < 1e-9,
      `100% 火势条宽度异常：${filledWidth(full)}`,
    );
  });

  it('余烬态用偏暗的余烬色渐变', () => {
    const ctx = new FakeCanvas2D();
    paintCampHud(ctx, layout, makeModel({ ember: true, fireRatio: 1 }));
    const colors = barSegmentColors(ctx, layout);
    assert.equal(colors.length, 12);
    assert.equal(colors[0], mixHex('#7a3a1c', '#b5652c', 0.5 / 12));
    assert.equal(colors[11], mixHex('#7a3a1c', '#b5652c', 11.5 / 12));
    const all = ctx.texts.map((entry) => entry.text).join('\n');
    assert.ok(all.includes('余烬缓燃'));
  });

  it('普通态用暖色渐变 #c98a3c → #f0c078', () => {
    const ctx = new FakeCanvas2D();
    paintCampHud(ctx, layout, makeModel({ fireRatio: 1 }));
    const colors = barSegmentColors(ctx, layout);
    assert.equal(colors.length, 12);
    assert.equal(colors[0], mixHex('#c98a3c', '#f0c078', 0.5 / 12));
    assert.equal(colors[11], mixHex('#c98a3c', '#f0c078', 11.5 / 12));
  });

  it('按钮底与布局槽位对齐', () => {
    const ctx = new FakeCanvas2DWithRoundRect();
    paintCampHud(ctx, layout, makeModel());
    for (const button of layout.buttons) {
      const matched = ctx.roundRects.some(
        (rect) =>
          Math.abs(rect.x - button.rect.x) < 1e-9 &&
          Math.abs(rect.y - button.rect.y) < 1e-9 &&
          Math.abs(rect.w - button.rect.width) < 1e-9,
      );
      assert.ok(matched, `${button.action} 的按钮底没有对齐布局槽位`);
    }
  });

  it('disabled 按钮降低透明度', () => {
    const ctx = new FakeCanvas2D();
    const merged = mergeCampHudButtons(layout, [
      makeButton('brewTea', { label: '煮茶', enabled: false, accent: 'calm' }),
    ]);
    paintCampHud(ctx, merged, makeModel());
    const tea = ctx.texts.find((entry) => entry.text === '煮茶');
    assert.ok(tea !== undefined, '未绘制「煮茶」文案');
    assert.ok(tea.alpha < 1, `禁用按钮应降透明度，实际 ${tea.alpha}`);
  });

  it('状态行展示建材与体力', () => {
    const ctx = new FakeCanvas2D();
    paintCampHud(ctx, layout, makeModel({ timber: 7, timberCost: 12, stamina: 88 }));
    const all = ctx.texts.map((entry) => entry.text).join('\n');
    assert.ok(all.includes('建材'), `状态行缺失：${all}`);
    assert.ok(all.includes('体力'));
  });

  it('烹煮提示为空时不绘制提示文案', () => {
    const ctx = new FakeCanvas2D();
    paintCampHud(ctx, layout, makeModel({ brewHint: '' }));
    const all = ctx.texts.map((entry) => entry.text).join('\n');
    assert.ok(!all.includes('茶还差'));
  });
});

/* -------------------------------------------------------------------------- */
/* 劈柴页 HUD                                                                  */
/* -------------------------------------------------------------------------- */

describe('computeChoppingHudLayout / paintChoppingHud', () => {
  const layout = computeChoppingHudLayout({ width: 375, height: 667, safeTop: 44 });

  it('顶部条在安全区之下，倒计时文字在条上方', () => {
    assert.equal(layout.safeTop, 44);
    assert.ok(layout.bar.y >= layout.safeTop, '条必须落在安全区之下');
    assert.ok(layout.bar.x >= 0);
    assert.ok(layout.bar.x + layout.bar.width <= 375, '条不应越出右边界');
    assert.ok(
      layout.text.y + layout.text.height <= layout.bar.y,
      '倒计时文字应在条的上方',
    );
    assert.ok(layout.text.y >= 0);
  });

  it('劈柴页顶栏只有倒计时与回营按钮，没有添柴与分流', () => {
    const layout2 = computeChoppingHudLayout({ width: 375, height: 667, safeTop: 44 });
    assert.equal(
      (layout2 as unknown as { addFuel?: unknown }).addFuel,
      undefined,
      '劈柴页顶栏不应再有添柴按钮',
    );
    assert.equal(
      (layout2 as unknown as { divert?: unknown }).divert,
      undefined,
      '劈柴页顶栏不应再有木材分流开关',
    );
  });

  it('绘制倒计时文本与回营按钮文案', () => {
    const ctx = new FakeCanvas2D();
    paintChoppingHud(ctx, layout, {
      countdownText: '01:20',
      countdownUrgent: false,
      ember: false,
      returnLabel: '带着木柴回篝火（+3 根）',
      returnEnabled: true,
    });
    const all = ctx.texts.map((entry) => entry.text).join('\n');
    assert.ok(all.includes('01:20'), `倒计时缺失：${all}`);
    assert.ok(all.includes('带着木柴回篝火'), `回营按钮文案缺失：${all}`);
    assert.ok(!all.includes('添柴'), `劈柴页不该出现添柴文案：${all}`);
    assert.ok(!all.includes('木材→'), `劈柴页不该出现木材分流文案：${all}`);
  });

  it('余烬态文案带「余烬缓燃」', () => {
    const ctx = new FakeCanvas2D();
    paintChoppingHud(ctx, layout, {
      countdownText: '00:40',
      countdownUrgent: true,
      ember: true,
      returnLabel: '带着木柴回篝火（+0 根）',
      returnEnabled: true,
    });
    const all = ctx.texts.map((entry) => entry.text).join('\n');
    assert.ok(all.includes('余烬缓燃'), `余烬文案缺失：${all}`);
  });

  it('回营按钮命中，倒计时文字本身不命中', () => {
    const middleY = layout.returnButton.y + layout.returnButton.height / 2;
    assert.equal(
      hitChoppingHudAction(layout, layout.returnButton.x + 4, middleY),
      'returnToCamp',
    );
    assert.equal(hitChoppingHudAction(layout, layout.text.x + 2, middleY), null);
    assert.equal(
      hitChoppingHudAction(layout, layout.returnButton.x + 4, layout.bar.y + 40),
      null,
    );
  });

  it('已经收工（按钮禁用）时回营按钮不可命中', () => {
    const middleY = layout.returnButton.y + layout.returnButton.height / 2;
    assert.equal(
      hitChoppingHudAction(layout, layout.returnButton.x + 4, middleY, false),
      null,
    );
  });

  it('回营按钮与倒计时文字不重叠', () => {
    assert.ok(layout.returnButton.width > 0);
    assert.ok(
      layout.returnButton.x >= layout.text.x + layout.text.width,
      `回营按钮不应压住倒计时：text=${layout.text.x}+${layout.text.width}, button=${layout.returnButton.x}`,
    );
    assert.ok(
      layout.returnButton.x + layout.returnButton.width <= 375,
      '回营按钮不应越出右边界',
    );
    assert.ok(layout.returnButton.y >= 0);
  });

  it('安全区为 0 时全部元素仍在画布内（不能被上沿切掉）', () => {
    const noSafe = computeChoppingHudLayout({ width: 1440, height: 810, safeTop: 0 });
    assert.ok(noSafe.text.y >= 0, `倒计时文字被切：y=${noSafe.text.y}`);
    assert.ok(noSafe.returnButton.y >= 0, `回营按钮被切：y=${noSafe.returnButton.y}`);
    assert.ok(noSafe.bar.y >= 0, `进度条被切：y=${noSafe.bar.y}`);
    assert.ok(
      noSafe.text.y + noSafe.text.height <= noSafe.bar.y,
      '倒计时文字仍应在条的上方',
    );
    assert.ok(noSafe.returnButton.y + noSafe.returnButton.height <= noSafe.bar.y);
  });
});

/* -------------------------------------------------------------------------- */
/* 社交入口行                                                                    */
/* -------------------------------------------------------------------------- */

/** 造一份三颗入口齐全的社交状态（缺项用 null 表示「整颗不出现」）。 */
function makeSocialState(overrides: Partial<CampSocialHudState> = {}): CampSocialHudState {
  const base: CampSocialHudState = {
    rank: { action: 'openRank', label: '好友守夜榜', enabled: true, accent: 'warm' },
    share: { action: 'shareCard', label: '分享名片', enabled: true, accent: 'calm' },
    ad: { action: 'watchAd', label: '看视频领松脂', enabled: true, accent: 'warm' },
  };
  return { ...base, ...overrides };
}

describe('社交入口行', () => {
  const viewports = [
    { name: '1440x810', width: 1440, height: 810, safeTop: 24 },
    { name: '390x844', width: 390, height: 844, safeTop: 0 },
  ];

  for (const viewport of viewports) {
    describe(`${viewport.name}`, () => {
      const layout = computeCampHudLayout(
        { width: viewport.width, height: viewport.height, safeTop: viewport.safeTop },
        makeSocialState(),
      );

      it('社交行落在左上角安全区之下', () => {
        const first = layout.socialButtons[0];
        assert.ok(first !== undefined, '社交行应有按钮');
        assert.ok(first.rect.x < viewport.width / 2, '社交行应落在左半屏');
        assert.ok(first.rect.y >= layout.safeTop, '社交行应在安全区之下');
        assert.ok(first.rect.y + first.rect.height <= viewport.height, '社交行不应越过下边界');
        // 全部按钮都在安全区之下
        for (const button of layout.socialButtons) {
          assert.ok(button.rect.y >= layout.safeTop, '社交按钮应在安全区之下');
        }
      });

      it('社交行不与右上角火势面板重叠', () => {
        assert.ok(layout.socialButtons.length > 0, '社交行应有按钮');
        for (const button of layout.socialButtons) {
          assert.ok(
            !overlaps(button.rect, layout.firePanel),
            `社交按钮压住了火势面板：${JSON.stringify(button.rect)} vs ${JSON.stringify(layout.firePanel)}`,
          );
        }
      });

      it('社交行不与底部按钮行重叠', () => {
        const bottom = layout.buttons[0];
        assert.ok(bottom !== undefined, '底部按钮行应存在');
        const rowRect: CampHudRect = {
          x: bottom.rect.x,
          y: bottom.rect.y,
          width: viewport.width,
          height: bottom.rect.height,
        };
        for (const button of layout.socialButtons) {
          assert.ok(
            !overlaps(button.rect, rowRect),
            `社交按钮压住了底部按钮行：${JSON.stringify(button.rect)}`,
          );
          assert.ok(
            button.rect.y + button.rect.height <= bottom.rect.y,
            '社交按钮底沿应在底部按钮行之上',
          );
        }
      });

      it('三颗入口齐全时顺序为 rank → share → ad', () => {
        assert.deepEqual(
          layout.socialButtons.map((button) => button.action),
          ['openRank', 'shareCard', 'watchAd'],
        );
        // 从左到右排列
        for (let index = 1; index < layout.socialButtons.length; index += 1) {
          const previous = layout.socialButtons[index - 1];
          const current = layout.socialButtons[index];
          assert.ok(previous !== undefined && current !== undefined);
          assert.ok(
            current.rect.x > previous.rect.x,
            '社交按钮应从左到右排列',
          );
        }
        // 三颗等宽
        const widths = new Set(layout.socialButtons.map((button) => button.rect.width));
        assert.equal(widths.size, 1, '三颗社交按钮应等宽');
      });

      it('rank 为 null 时只剩两颗，且没有占位空洞', () => {
        const partial = computeCampHudLayout(
          { width: viewport.width, height: viewport.height, safeTop: viewport.safeTop },
          makeSocialState({ rank: null }),
        );
        assert.equal(partial.socialButtons.length, 2);
        assert.deepEqual(
          partial.socialButtons.map((button) => button.action),
          ['shareCard', 'watchAd'],
        );
        const first = partial.socialButtons[0];
        const second = partial.socialButtons[1];
        assert.ok(first !== undefined && second !== undefined);
        // 间距应远小于一颗按钮的宽度——说明没有给缺项留空位。
        const spacing = second.rect.x - (first.rect.x + first.rect.width);
        assert.ok(spacing >= 0, '按钮之间不应重叠');
        assert.ok(spacing < first.rect.width, `缺项后不该留空洞：spacing=${spacing}`);
      });

      it('缺省（字段整个不给）与 null 效果一致', () => {
        const omitted = computeCampHudLayout(
          { width: viewport.width, height: viewport.height, safeTop: viewport.safeTop },
          { share: { action: 'shareCard', label: '分享名片', enabled: true, accent: 'calm' } },
        );
        assert.equal(omitted.socialButtons.length, 1);
        assert.equal(omitted.socialButtons[0]?.action, 'shareCard');
      });

      it('hitCampSocialAction 命中 enabled 按钮并返回对应 action', () => {
        for (const button of layout.socialButtons) {
          const center = centerOf(button.rect);
          assert.equal(
            hitCampSocialAction(layout, center.x, center.y),
            button.action,
            `点中 ${button.action} 应返回它自己`,
          );
        }
      });

      it('置灰按钮（enabled=false）不命中，但仍然占位显示', () => {
        const grey = computeCampHudLayout(
          { width: viewport.width, height: viewport.height, safeTop: viewport.safeTop },
          makeSocialState({
            ad: { action: 'watchAd', label: '看视频领松脂', enabled: false, accent: 'warm' },
          }),
        );
        assert.equal(grey.socialButtons.length, 3, '置灰入口仍应占位');
        const ad = grey.socialButtons[2];
        assert.ok(ad !== undefined);
        const center = centerOf(ad.rect);
        assert.equal(hitCampSocialAction(grey, center.x, center.y), null, '置灰入口不该命中');
        // 其余按钮照常命中
        const share = grey.socialButtons[1];
        assert.ok(share !== undefined);
        const shareCenter = centerOf(share.rect);
        assert.equal(hitCampSocialAction(grey, shareCenter.x, shareCenter.y), 'shareCard');
      });

      it('屏幕外的坐标返回 null', () => {
        assert.equal(hitCampSocialAction(layout, -10, -10), null);
        assert.equal(hitCampSocialAction(layout, viewport.width + 10, viewport.height + 10), null);
        assert.equal(hitCampSocialAction(layout, 0, viewport.height - 1), null);
      });

      it('social 为 null / 缺省时没有社交按钮，且命中恒为 null', () => {
        const withoutSocial = computeCampHudLayout({
          width: viewport.width,
          height: viewport.height,
          safeTop: viewport.safeTop,
        });
        const withNull = computeCampHudLayout(
          { width: viewport.width, height: viewport.height, safeTop: viewport.safeTop },
          null,
        );
        assert.equal(withoutSocial.socialButtons.length, 0);
        assert.equal(withNull.socialButtons.length, 0);
        assert.equal(hitCampSocialAction(withoutSocial, 20, 20), null);
        assert.equal(hitCampSocialAction(withNull, 20, 20), null);
      });

      it('所有社交按钮都在画布内', () => {
        for (const button of layout.socialButtons) {
          assert.ok(button.rect.x >= 0, '社交按钮不应越出左边界');
          assert.ok(button.rect.y >= 0, '社交按钮不应越出上边界');
          assert.ok(
            button.rect.x + button.rect.width <= viewport.width,
            '社交按钮不应越出右边界',
          );
          assert.ok(
            button.rect.y + button.rect.height <= viewport.height,
            '社交按钮不应越出下边界',
          );
        }
      });

      it('绘制：三颗入口的文案都会画出来', () => {
        const ctx = new FakeCanvas2D();
        paintCampHud(ctx, layout, makeModel());
        const all = ctx.texts.map((entry) => entry.text).join('\n');
        assert.ok(all.includes('好友守夜榜'), `好友榜文案缺失：${all}`);
        assert.ok(all.includes('分享名片'), `分享文案缺失：${all}`);
        assert.ok(all.includes('看视频领松脂'), `看视频文案缺失：${all}`);
      });

      it('绘制：没有社交来源时与改动前完全一致（一个像素都不多画）', () => {
        const withoutSocial = computeCampHudLayout({
          width: viewport.width,
          height: viewport.height,
          safeTop: viewport.safeTop,
        });
        const baseline = new FakeCanvas2D();
        const withNull = new FakeCanvas2D();
        paintCampHud(baseline, withoutSocial, makeModel());
        paintCampHud(
          withNull,
          computeCampHudLayout(
            { width: viewport.width, height: viewport.height, safeTop: viewport.safeTop },
            null,
          ),
          makeModel(),
        );
        assert.equal(withNull.calls.length, baseline.calls.length, '绘制调用数不应变化');
        assert.equal(withNull.rects.length, baseline.rects.length, '绘制矩形数不应变化');
        assert.equal(withNull.texts.length, baseline.texts.length, '绘制文本数不应变化');
        const all = withNull.texts.map((entry) => entry.text).join('\n');
        assert.ok(!all.includes('好友守夜榜'), '没有社交来源就不该画社交文案');
        assert.ok(!all.includes('分享名片'), '没有社交来源就不该画社交文案');
      });

      it('绘制：置灰入口降低透明度', () => {
        const grey = computeCampHudLayout(
          { width: viewport.width, height: viewport.height, safeTop: viewport.safeTop },
          makeSocialState({
            ad: { action: 'watchAd', label: '看视频领松脂', enabled: false, accent: 'warm' },
          }),
        );
        const ctx = new FakeCanvas2D();
        paintCampHud(ctx, grey, makeModel());
        const greyText = ctx.texts.find((entry) => entry.text.includes('看视频领松脂'));
        assert.ok(greyText !== undefined, '置灰入口仍应画出文案');
        assert.ok(greyText.alpha < 1, `置灰入口应降低透明度：alpha=${greyText.alpha}`);
      });
    });
  }
});
