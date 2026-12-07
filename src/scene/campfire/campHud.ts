/**
 * Emberwood（燃薪）· 营地 HUD 的**纯逻辑层**（布局几何 + 2D 矢量绘制）
 *
 * 这一层只做两件事：**算几何** 与 **画矢量**。
 *
 * 硬约束（两个运行环境必须共用同一份代码）：
 * - 不 import three、不 import 任何 wechat 模块、不碰 document / window；
 * - 只认一个「最小 2D 上下文接口」`CampHudCanvas2D`，
 *   浏览器（DOM 适配层）与微信小游戏（微信适配层）各自把真实上下文喂进来。
 *
 * 为什么要把布局与绘制拆开（与 `src/wechat/rankLayout.ts` / `rankPainter.ts` 同源思路）：
 * 「看得见的」和「点得到的」必须共用同一套几何，否则会出现「看得见点不着」的按钮。
 * 所以命中测试 `hitCampHudAction` 与绘制 `paintCampHud` 读的是同一个 `CampHudLayout`，
 * 上层只负责把状态映射成 `CampHudModel`，不自己另存一份坐标。
 *
 * 视觉基调与既有 HUD 一致：深炭底 `#1a1c1a` + 暖火 `#c98a3c` / `#f0c078`
 * + 米白字 `#e8e2d6` + 静默灰 `#8c8880`，全部纯矢量（rect / arc / line / fillText），
 * 不依赖任何图片素材，也不依赖 DOM 字体（font 用系统字体栈字符串）。
 */

// 社交入口的**状态契约**放在 `src/scene/types.ts`（与上层 App 的注入契约同处）。
// 这里只 `import type`：运行时不会引入任何依赖，纯逻辑层依旧可以在 node 里直测。
import type { CampSocialAction, CampSocialHudButton, CampSocialHudState } from '../types.ts';

/* -------------------------------------------------------------------------- */
/* 上下文接口                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 绘制用到的 2D 上下文子集（不依赖 DOM 类型）。
 *
 * 这里的成员取自**两端共同拥有的最小集**：
 * 浏览器 DOM 的 `CanvasRenderingContext2D` 与微信小游戏的 `WxCanvasContext2D`
 * 都能直接满足它，因此同一份绘制代码在两端通用，不需要分叉。
 *
 * - `textAlign` / `textBaseline` 取 `string`（DOM 与微信的联合类型都比这里宽）；
 * - `strokeRect` / `translate` / `scale` 声明为可选（微信上下文没有这三个）。
 */
export interface CampHudCanvas2D {
  fillStyle: string;
  strokeStyle: string;
  lineWidth: number;
  globalAlpha: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  clearRect(x: number, y: number, w: number, h: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  strokeRect?(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(x: number, y: number, r: number, start: number, end: number, ccw?: boolean): void;
  fill(): void;
  stroke(): void;
  save(): void;
  restore(): void;
  translate?(x: number, y: number): void;
  scale?(x: number, y: number): void;
  fillText(text: string, x: number, y: number, maxWidth?: number): void;
  measureText(text: string): { readonly width: number };
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): { addColorStop(offset: number, color: string): void };
  roundRect?(x: number, y: number, w: number, h: number, r: number): void;
}

/**
 * 渐变（与最小接口里 `createLinearGradient` 的返回结构一致）。
 *
 * 仅作类型占位：HUD 内部**不**使用 CanvasGradient 对象写 `fillStyle`
 * （最小上下文把 `fillStyle` 定成了 `string`），渐变一律用分段 `fillRect` 插值。
 */
export interface CampHudGradient {
  addColorStop(offset: number, color: string): void;
}

/* -------------------------------------------------------------------------- */
/* 类型                                                                        */
/* -------------------------------------------------------------------------- */

export interface CampHudRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export type CampHudAction =
  | 'addFuel' | 'storeTimber' | 'buildCabin' | 'brewTea' | 'brewPotato' | 'toggleZen'
  | 'petFox' | 'toggleDivert' | 'goChopping' | 'returnToCamp';

export interface CampHudButton {
  readonly action: CampHudAction;
  readonly rect: CampHudRect;
  readonly label: string;
  readonly enabled: boolean;
  /** 视觉强调档：暖（可点的关键动作）/ 静（次要动作）。 */
  readonly accent: 'warm' | 'calm';
}

/**
 * 单颗社交入口按钮（几何 + 展示态）。
 *
 * 与 `CampHudButton` 平行：同样持有自己的矩形、同样有「置灰不命中」的规则，
 * 区别只在于它属于**社交行**（左上角）而不是底部按钮行。
 */
export interface CampHudSocialButton {
  readonly action: CampSocialAction;
  readonly rect: CampHudRect;
  readonly label: string;
  readonly enabled: boolean;
  /** 视觉强调档：暖（可点的关键动作）/ 静（次要动作）。 */
  readonly accent: 'warm' | 'calm';
}

export interface CampHudLayout {
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly safeTop: number;
  /** 右上角火势面板（含火势条与倒计时）。 */
  readonly firePanel: CampHudRect;
  /** 面板内的倒计时文字区。 */
  readonly countdown: CampHudRect;
  /** 面板内的火势条。 */
  readonly fireBar: CampHudRect;
  /** 面板下方的状态行（建材 / 体力 / 余烬 / 禅意）。 */
  readonly statusLine: CampHudRect;
  /** 底部按钮行。 */
  readonly buttons: readonly CampHudButton[];
  /**
   * 左上角社交入口行（好友守夜榜 / 分享名片 / 看视频领松脂）。
   *
   * 缺省来源时是空数组——社交入口整颗不出现，也不占位、不影响任何命中测试。
   */
  readonly socialButtons: readonly CampHudSocialButton[];
}

/** HUD 展示模型（由上层从 CampState 填充）。 */
export interface CampHudModel {
  readonly fireRatio: number; // 0..1
  readonly countdownText: string; // 'MM:SS'，禅意模式为 '常燃'
  readonly countdownUrgent: boolean; // 剩余不足 40s
  readonly ember: boolean; // 余烬缓燃中
  readonly zenMode: boolean;
  readonly timber: number; // 营地建材库存量
  readonly timberCost: number | null; // 下一阶木屋造价；null = 已满级
  readonly stamina: number; // 0..100
  readonly fuelExtensionText: string; // 例如 '+32s'
  readonly brewHint: string; // 烹煮提示；空串 = 无
  readonly foxPresent: boolean;
  /** 按钮定义（由上层按状态生成 enabled/label）。 */
  readonly buttons: readonly CampHudButton[];
}

export interface CampHudViewport {
  readonly width: number;
  readonly height: number;
  /** 顶部安全区（刘海/胶囊），缺省 0。 */
  readonly safeTop?: number;
}

/**
 * 劈柴页顶部的倒计时条布局（单独一套，适配劈柴场景的窄条形）。
 *
 * 劈柴页是「专注解压」页：顶栏只有**篝火余时进度条 + MM:SS 倒计时**
 * 和一个**「带着木柴回篝火」**按钮。添柴与木材分流属于篝火营地页的日常操作，
 * 放在这里会把玩家从「劈柴」这件事上拽走。
 */
export interface ChoppingHudLayout {
  readonly bar: CampHudRect;
  readonly text: CampHudRect;
  /** 「带着木柴回篝火（+N 根）」按钮（与倒计时文字同一行的右侧）。 */
  readonly returnButton: CampHudRect;
  readonly safeTop: number;
}

/* -------------------------------------------------------------------------- */
/* 配色与常量                                                                  */
/* -------------------------------------------------------------------------- */

/** 营地 HUD 配色（与游戏内 HUD、榜单面板同一套暖色）。 */
export const CAMP_HUD_COLORS = {
  /** 面板底：深炭半透明，让背后的篝火仍透出一点。 */
  panelFill: 'rgba(26, 28, 26, 0.78)',
  /** 面板描边：暖火色。 */
  panelStroke: 'rgba(201, 138, 60, 0.55)',
  /** 暖火色（主）。 */
  warm: '#c98a3c',
  /** 暖火亮色（渐变另一端 / 强调文字）。 */
  warmLight: '#f0c078',
  /** 米白字。 */
  cream: '#e8e2d6',
  /** 静默灰（次要文字 / 禁用态）。 */
  quiet: '#8c8880',
  /** 火势条轨道。 */
  track: 'rgba(232, 226, 214, 0.14)',
  /** 余烬色（偏暗）。 */
  ember: '#7a3a1c',
  /** 余烬亮色。 */
  emberLight: '#b5652c',
  /** 危急倒计时色（暖红橙）。 */
  urgent: '#e8703a',
  /** 次要按钮底。 */
  calmFill: 'rgba(26, 28, 26, 0.66)',
  /** 次要按钮描边。 */
  calmStroke: 'rgba(140, 136, 128, 0.42)',
  /** 强调按钮底。 */
  warmFill: 'rgba(201, 138, 60, 0.20)',
} as const;

/** 基准宽度（px）：所有尺寸按 `min(viewport.width, 430) / 430` 缩放。 */
const BASE_WIDTH = 430;

/** 屏幕左右留白（基准 px）。 */
const PAD = 12;

/** 火势面板宽度（基准 px）。 */
const PANEL_WIDTH = 156;

/** 火势面板内边距（基准 px）。 */
const PANEL_PADDING = 10;

/** 倒计时文字区高度（基准 px）。 */
const COUNTDOWN_HEIGHT = 28;

/** 倒计时字号（基准 px）。 */
const COUNTDOWN_FONT = 15;

/** 火势条高度（基准 px）。 */
const FIRE_BAR_HEIGHT = 8;

/** 火势条渐变的分段数：分段越多越平滑，12 段在 8px 高的条上已经看不出台阶。 */
const FIRE_BAR_SEGMENTS = 12;

/** 火势条与倒计时之间的间距（基准 px）。 */
const FIRE_BAR_GAP = 8;

/** 面板内小字（余烬缓燃 / 添柴 +32s）高度（基准 px）。 */
const PANEL_CAPTION_HEIGHT = 13;

/** 状态行与面板之间的间距（基准 px）。 */
const STATUS_GAP = 6;

/** 状态行单行高度（基准 px）。 */
const STATUS_LINE_HEIGHT = 12;

/** 状态行字号（基准 px）。 */
const STATUS_FONT = 9;

/** 按钮高度（基准 px）。 */
const BUTTON_HEIGHT = 40;

/** 按钮之间的间距（基准 px）。 */
const BUTTON_GAP = 6;

/** 按钮行与视口底边的间距（基准 px）。 */
const BUTTON_BOTTOM_MARGIN = 16;

/** 按钮字号（基准 px）。 */
const BUTTON_FONT = 11;

/** 最小按钮字号（px）：再窄就交给 fillText 的 maxWidth 挤压。 */
const MIN_BUTTON_FONT = 9;

/**
 * 触发**两行底部按钮**的视口宽度上限（CSS px）。
 *
 * 内容列的宽度上限是 430px：视口比它还窄（或与它相当）时，八颗按钮挤在一行里
 * 每颗只剩 ~36px 宽，手指根本点不准（这正是 390×844 竖屏下被复审打回的问题）。
 * 这时把底部按钮排成两行，热区面积约翻倍。
 * 视口宽于此值（横屏手机 / 平板 / 桌面）时，内容列居中显示、四周留白，
 * 单行排布本来就是既有设计，保持不变。
 */
const NARROW_BUTTON_ROW_MAX_WIDTH = 480;

/** 两行布局时单颗按钮的高度（基准 px）：比单行的 40 略高，热区更舒服。 */
const TWO_ROW_BUTTON_HEIGHT = 44;

/** 两行布局时上排与下排之间的纵向间距（基准 px）。 */
const TWO_ROW_BUTTON_ROW_GAP = 8;

/**
 * 「去劈柴」主入口占用的格数（基准）。
 *
 * 主入口独占两格：八颗按钮等分时，最宽的「存入建材」只剩 40px，
 * 四个字只能拆成两行读；主入口宽一点，进出意图才一眼可辨。
 * 单行与两行布局共用这条规则。
 */
const PRIMARY_BUTTON_UNITS = 2;

/**
 * 社交入口按钮宽度（基准 px）。
 *
 * 社交行在**视口左上角**，与右上角火势面板同一水平带，
 * 所以宽度是「理想值」：真正落位时还要按与面板之间的可用宽度收窄（见 `computeCampSocialButtons`）。
 */
const SOCIAL_BUTTON_WIDTH = 118;

/** 社交入口按钮高度（基准 px）：比底部按钮矮一档——它是次级入口，不是主操作。 */
const SOCIAL_BUTTON_HEIGHT = 34;

/** 社交入口按钮的基准字号（px）：比底部按钮小一档。 */
const SOCIAL_BUTTON_FONT = 10;

/** 社交入口按钮之间的间距（基准 px）。 */
const SOCIAL_BUTTON_GAP = 6;

/** 社交行与火势面板之间的最小水平间距（基准 px）。 */
const SOCIAL_PANEL_GAP = 8;

/** 社交入口按钮的最小宽度（基准 px）：再窄就换行排布，宁可折行也不把字挤成一条。 */
const SOCIAL_MIN_BUTTON_WIDTH = 60;

/** 社交行换行时两行之间的纵向间距（基准 px）。 */
const SOCIAL_ROW_GAP = 6;

/** 社交行与底部按钮行之间的最小纵向间距（基准 px）。 */
const SOCIAL_ROW_CLEARANCE = 8;

/** 系统字体栈（不依赖任何网络字体）。 */
const FONT_STACK = '"PingFang SC","Microsoft YaHei","Hiragino Sans GB",sans-serif';

/**
 * 底部按钮行的**默认动作顺序**。
 *
 * 这就是规格里那排按钮：添柴 → 存入建材库 → 建造 → 煮茶 → 烤红薯 → 禅意。
 * `petFox`（轻抚雪狐）**不在行内**：雪狐本人在场景里，点击由 3D 场景承接；
 * 若上层确实要在 HUD 里放一个雪狐按钮，可通过 `mergeCampHudButtons` 用模型自带的矩形接入。
 *
 * `goChopping`（去劈柴）是营地页通往劈柴页的**主入口**：
 * 劈柴页是营地的「产出动作」，没有入口就等于整条玩法闭环断在这里。
 * 它排在第一位——营地页一打开，最想做的事就是去劈柴。
 */
export const CAMP_HUD_BUTTON_ACTIONS: readonly CampHudAction[] = [
  'goChopping',
  'addFuel',
  'storeTimber',
  'buildCabin',
  'brewTea',
  'brewPotato',
  'toggleZen',
  // 木材分流（劈出来的柴进柴垛还是建材库）归篝火营地页管：
  // 劈柴页要专注在「劈」这一件事上，顶栏只留倒计时与回营。
  'toggleDivert',
];

/**
 * 各动作的默认文案（模型会用更具体的文案覆盖，例如「添柴 +32s」）。
 *
 * 这里给的是「模型没说话时的兜底」：窄屏两行布局下按钮更宽，
 * 兜底文案就写得更具体一点（添柴 +32s / 分流），
 * 上层模型仍然可以用更贴切的措辞覆盖掉（见 `mergeCampHudButtons`）。
 */
const DEFAULT_BUTTON_LABELS: Record<CampHudAction, string> = {
  goChopping: '去劈柴',
  addFuel: '添柴+32s',
  storeTimber: '存入建材',
  buildCabin: '建造',
  brewTea: '煮茶',
  brewPotato: '烤红薯',
  toggleZen: '禅意',
  petFox: '轻抚雪狐',
  toggleDivert: '分流',
  returnToCamp: '带着木柴回篝火',
};

/**
 * 窄屏两行布局的**行归属**：0 = 上排（主操作），1 = 下排（生活休闲）。
 *
 * 上排是营地的产出链路：去劈柴 → 添柴 → 存入建材 → 建造；
 * 下排是营地的生活面：煮茶 → 烤红薯 → 禅意 → 分流。
 * 没有登记在这里的新动作一律落到下排，绝不会凭空消失。
 */
const CAMP_HUD_BUTTON_ROW_INDEX: Partial<Record<CampHudAction, number>> = {
  goChopping: 0,
  addFuel: 0,
  storeTimber: 0,
  buildCabin: 0,
  brewTea: 1,
  brewPotato: 1,
  toggleZen: 1,
  toggleDivert: 1,
};

/**
 * 社交入口的默认文案。
 *
 * 上层一般会自己给文案（例如「好友守夜榜 · 第 3 名」），这里只做兜底：
 * 文案为空串时用默认词，避免画出一颗没有字的空按钮。
 */
const DEFAULT_SOCIAL_LABELS: Record<CampSocialAction, string> = {
  openRank: '好友守夜榜',
  shareCard: '分享名片',
  watchAd: '看视频领松脂',
};

/* -------------------------------------------------------------------------- */
/* 布局                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 计算营地 HUD 的整屏布局。
 *
 * 尺寸全部按 `min(viewport.width, 430)` 缩放：
 * 375 宽的小屏按 0.87 收窄（不溢出），430 宽的大屏按 1.0 绘制（不拉伸失真），
 * 更宽的设备（平板/横屏）则把内容区居中并保持 430 上限。
 *
 * 槽位分工：
 * - 右上角：火势面板（倒计时 + 火势条 + 小字），面板下方是状态行；
 * - 左上角：社交入口行（好友榜 / 分享 / 看视频），可缺省；
 * - 底部：按钮区，从左到右对应 `CAMP_HUD_BUTTON_ACTIONS`。
 *   视口够宽时是一整行等分槽位；视口窄到 `NARROW_BUTTON_ROW_MAX_WIDTH` 以下时
 *   自动排成两行（上排主操作、下排生活休闲），每行各自铺满内容列。
 *
 * `social` 是可选的第二个参数：缺省或为 null 时**不画任何社交入口**
 * （`socialButtons` 为空数组），既有单参调用方的行为完全不变。
 */
export function computeCampHudLayout(
  viewport: CampHudViewport,
  social?: CampSocialHudState | null,
): CampHudLayout {
  const viewportWidth = Math.max(1, viewport.width);
  const viewportHeight = Math.max(1, viewport.height);
  const safeTop = Math.max(0, viewport.safeTop ?? 0);
  const scale = hudScale(viewportWidth);
  const contentWidth = Math.min(viewportWidth, BASE_WIDTH);
  const contentLeft = (viewportWidth - contentWidth) / 2;
  const pad = PAD * scale;

  // --- 火势面板（右上角） ---------------------------------------------
  const panelWidth = PANEL_WIDTH * scale;
  const panelPadding = PANEL_PADDING * scale;
  const panelHeight =
    (PANEL_PADDING * 2 + COUNTDOWN_HEIGHT + FIRE_BAR_GAP + FIRE_BAR_HEIGHT + PANEL_CAPTION_HEIGHT) *
    scale;
  // 面板贴**视口**右上角，而不是内容列的右上角。
  // 内容列在宽屏下是居中的 430px 窄条：若按内容列定位，面板会浮在
  // 画面中上偏右的位置（离真正的右上角差着几百像素），读起来像 bug。
  const panelX = viewportWidth - pad - panelWidth;
  const panelY = safeTop + pad;

  const firePanel: CampHudRect = {
    x: panelX,
    y: panelY,
    width: panelWidth,
    height: panelHeight,
  };
  const countdown: CampHudRect = {
    x: panelX + panelPadding,
    y: panelY + panelPadding,
    width: Math.max(1, panelWidth - panelPadding * 2),
    height: COUNTDOWN_HEIGHT * scale,
  };
  const fireBar: CampHudRect = {
    x: countdown.x,
    y: countdown.y + countdown.height + FIRE_BAR_GAP * scale,
    width: countdown.width,
    height: FIRE_BAR_HEIGHT * scale,
  };
  const statusLine: CampHudRect = {
    x: panelX,
    y: panelY + panelHeight + STATUS_GAP * scale,
    width: panelWidth,
    height: STATUS_LINE_HEIGHT * 2 * scale,
  };

  // --- 底部按钮行 ------------------------------------------------------
  // 窄屏（视口宽度 ≤ NARROW_BUTTON_ROW_MAX_WIDTH）时排成两行：
  // 上排主操作、下排生活休闲，**每行各自铺满内容列**；
  // 宽屏/横屏保持既有的单行等分槽位（回归保护，行为一字不变）。
  const twoRows = viewportWidth <= NARROW_BUTTON_ROW_MAX_WIDTH;
  const rowHeight = (twoRows ? TWO_ROW_BUTTON_HEIGHT : BUTTON_HEIGHT) * scale;
  const gap = BUTTON_GAP * scale;
  const usable = contentWidth - pad * 2;
  const buttons: CampHudButton[] = [];

  if (twoRows) {
    // 先按行归组（顺序仍取自 CAMP_HUD_BUTTON_ACTIONS，保证数组顺序 = 规格顺序）。
    const rowActions: CampHudAction[][] = [[], []];
    for (const action of CAMP_HUD_BUTTON_ACTIONS) {
      rowActions[CAMP_HUD_BUTTON_ROW_INDEX[action] ?? 1].push(action);
    }
    // 每行各自铺满内容列：行内按「格」等分，「去劈柴」占两格。
    // 间隙数 = totalUnits - 1：格与格之间的间隙 + 主入口多出来的那一格。
    const rowUnitWidth: number[] = [];
    for (const actions of rowActions) {
      const totalUnits = actions.reduce(
        (sum, action) => sum + (action === 'goChopping' ? PRIMARY_BUTTON_UNITS : 1),
        0,
      );
      const rowGaps = Math.max(0, totalUnits - 1);
      rowUnitWidth.push(Math.max(1, (usable - gap * rowGaps) / totalUnits));
    }
    // 下排贴底，上排在它上面一行（中间留 TWO_ROW_BUTTON_ROW_GAP）。
    const bottomRowTop = viewportHeight - BUTTON_BOTTOM_MARGIN * scale - rowHeight;
    const rowTop = [
      bottomRowTop - TWO_ROW_BUTTON_ROW_GAP * scale - rowHeight,
      bottomRowTop,
    ];
    const cursorX = [contentLeft + pad, contentLeft + pad];
    for (const action of CAMP_HUD_BUTTON_ACTIONS) {
      const row = CAMP_HUD_BUTTON_ROW_INDEX[action] ?? 1;
      const units = action === 'goChopping' ? PRIMARY_BUTTON_UNITS : 1;
      const width = rowUnitWidth[row] * units + gap * (units - 1);
      buttons.push({
        action,
        rect: {
          x: cursorX[row],
          y: rowTop[row],
          width,
          height: rowHeight,
        },
        label: DEFAULT_BUTTON_LABELS[action] ?? action,
        enabled: true,
        accent: action === 'goChopping' || action === 'addFuel' ? 'warm' : 'calm',
      });
      cursorX[row] += width + gap;
    }
  } else {
    const rowTop = viewportHeight - BUTTON_BOTTOM_MARGIN * scale - rowHeight;
    const count = CAMP_HUD_BUTTON_ACTIONS.length;
    // 间隙数 = count：槽位之间 count-1 个，主入口内部的 1 个也算进来。
    const totalUnits = count + (PRIMARY_BUTTON_UNITS - 1);
    const unitWidth = Math.max(1, (usable - gap * count) / totalUnits);
    let cursorX = contentLeft + pad;
    for (const [index, action] of CAMP_HUD_BUTTON_ACTIONS.entries()) {
      const units = index === 0 ? PRIMARY_BUTTON_UNITS : 1;
      const width = unitWidth * units + gap * (units - 1);
      buttons.push({
        action,
        rect: {
          x: cursorX,
          y: rowTop,
          width,
          height: rowHeight,
        },
        label: DEFAULT_BUTTON_LABELS[action] ?? action,
        enabled: true,
        accent: action === 'goChopping' || action === 'addFuel' ? 'warm' : 'calm',
      });
      cursorX += width + gap;
    }
  }

  // 整块按钮区的上沿（两行布局时 = 上排顶边，单行时 = 那一行的顶边）。
  // 社交行的下界与煮茶提示都挂在它上面：两行布局下也不会压进按钮行中间。
  let buttonBlockTop = viewportHeight;
  for (const button of buttons) {
    buttonBlockTop = Math.min(buttonBlockTop, button.rect.y);
  }

  // --- 左上角社交入口行 --------------------------------------------------
  // 社交行与火势面板同处「安全区之下」这条水平带，所以两者只能靠**水平**分开：
  // 可用宽度 = 火势面板左缘 - 社交行左缘 - 面板间距。
  // 底部按钮行在屏幕另一头，天然不会撞上；这里仍然留一段纵向净空做兜底。
  const socialOriginX = pad;
  const socialOriginY = safeTop + pad;
  const socialAvailWidth = Math.max(0, firePanel.x - socialOriginX - SOCIAL_PANEL_GAP * scale);
  const socialButtons = computeCampSocialButtons(social, {
    scale,
    originX: socialOriginX,
    originY: socialOriginY,
    availWidth: socialAvailWidth,
    maxBottom: buttonBlockTop - SOCIAL_ROW_CLEARANCE * scale,
  });

  return {
    viewportWidth,
    viewportHeight,
    safeTop,
    firePanel,
    countdown,
    fireBar,
    statusLine,
    buttons,
    socialButtons,
  };
}

/**
 * 计算左上角社交入口行。
 *
 * 规则（与上层 App 的注入契约一一对应）：
 * - **顺序固定**：好友守夜榜 → 分享名片 → 看视频领松脂；
 * - **缺项整颗不出现**：`rank` / `share` / `ad` 为 null 或缺省时，
 *   该入口不占位，剩下的按钮顺次前移（不留空洞）；
 * - **置灰仍占位**：`enabled === false` 的按钮照常占一块矩形，只是画成低对比度。
 *
 * 宽度策略：先用基准宽度（`SOCIAL_BUTTON_WIDTH` × 缩放）排一行；
 * 放不下就按可用宽度**等分**（三颗仍然等宽）；再窄就换行，宁可折行也不把字挤扁。
 */
function computeCampSocialButtons(
  social: CampSocialHudState | null | undefined,
  options: {
    readonly scale: number;
    /** 社交行左缘（视口坐标系）。 */
    readonly originX: number;
    /** 社交行上缘（视口坐标系，通常是安全区之下）。 */
    readonly originY: number;
    /** 与右上角火势面板之间的可用宽度。 */
    readonly availWidth: number;
    /** 允许占到的最低下沿（底部按钮行之上）。 */
    readonly maxBottom: number;
  },
): CampHudSocialButton[] {
  if (social === null || social === undefined) {
    return [];
  }

  // 固定顺序收集出现过的入口（缺项直接跳过，不占位）。
  const entries: { readonly action: CampSocialAction; readonly button: CampSocialHudButton }[] = [];
  if (social.rank !== null && social.rank !== undefined) {
    entries.push({ action: 'openRank', button: social.rank });
  }
  if (social.share !== null && social.share !== undefined) {
    entries.push({ action: 'shareCard', button: social.share });
  }
  if (social.ad !== null && social.ad !== undefined) {
    entries.push({ action: 'watchAd', button: social.ad });
  }
  if (entries.length === 0) {
    return [];
  }

  const scale = options.scale;
  const gap = SOCIAL_BUTTON_GAP * scale;
  const height = SOCIAL_BUTTON_HEIGHT * scale;
  const idealWidth = SOCIAL_BUTTON_WIDTH * scale;
  const totalIdeal = entries.length * idealWidth + (entries.length - 1) * gap;

  let width: number;
  let perRow: number;
  if (totalIdeal <= options.availWidth) {
    // 宽度充裕：按基准宽度排一行。
    width = idealWidth;
    perRow = entries.length;
  } else {
    const equalWidth = (options.availWidth - (entries.length - 1) * gap) / entries.length;
    const minWidth = SOCIAL_MIN_BUTTON_WIDTH * scale;
    if (equalWidth >= minWidth) {
      // 放得下但要收窄：三颗仍等宽，按可用宽度均分。
      width = equalWidth;
      perRow = entries.length;
    } else {
      // 太窄：按最小宽度折行，宁可多占一行也不把字挤成一条线。
      width = minWidth;
      perRow = Math.max(1, Math.floor((options.availWidth + gap) / (minWidth + gap)));
    }
  }

  const rowGap = SOCIAL_ROW_GAP * scale;
  const rows = Math.ceil(entries.length / perRow);
  const totalHeight = rows * height + (rows - 1) * rowGap;
  // 兜底：极端矮视口下社交行会撞到底部按钮行，这时宁可不画（整颗不出现）。
  if (options.originY + totalHeight > options.maxBottom) {
    return [];
  }

  const buttons: CampHudSocialButton[] = [];
  for (const [index, entry] of entries.entries()) {
    const row = Math.floor(index / perRow);
    const column = index % perRow;
    buttons.push({
      action: entry.action,
      rect: {
        x: options.originX + column * (width + gap),
        y: options.originY + row * (height + rowGap),
        width,
        height,
      },
      label: entry.button.label.length > 0 ? entry.button.label : DEFAULT_SOCIAL_LABELS[entry.action],
      enabled: entry.button.enabled,
      accent: entry.button.accent,
    });
  }
  return buttons;
}

/**
 * 劈柴页顶部的倒计时条布局。
 *
 * 劈柴页是「专注视角」：屏幕大半被木桩占满，HUD 只能是一条窄窄的顶栏。
 * 这里给它一套独立的几何：安全区之下一条通栏细条 + 条上方的倒计时文字。
 */
export function computeChoppingHudLayout(viewport: CampHudViewport): ChoppingHudLayout {
  const viewportWidth = Math.max(1, viewport.width);
  const safeTop = Math.max(0, viewport.safeTop ?? 0);
  const scale = hudScale(viewportWidth);
  const contentWidth = Math.min(viewportWidth, BASE_WIDTH);
  const contentLeft = (viewportWidth - contentWidth) / 2;
  const pad = PAD * scale;

  const barHeight = 6 * scale;
  // 倒计时与回营按钮共用一条文字带（按钮要放得下「带着木柴回篝火（+N 根）」），
  // 带高按按钮高度走，倒计时文字垂直居中画在带里。
  const rowHeight = 26 * scale;
  const textHeight = rowHeight;
  // 倒计时文字在上、进度条在下：文字的高度要从安全区里先扣掉，
  // 否则安全区为 0 时文字会被画到画布上沿之外（直接看不见）。
  const textTop = safeTop + 12 * scale;
  const barY = textTop + textHeight + 8 * scale;

  // 回营按钮：与倒计时文字同一行，靠右。文案带根数（「带着木柴回篝火（+3 根）」），
  // 宽度按内容宽的四成半起步，留给文案也不挤。
  const returnWidth = Math.max(130 * scale, contentWidth * 0.46);
  const returnHeight = rowHeight;
  const returnX = contentLeft + contentWidth - pad - returnWidth;

  return {
    bar: {
      x: contentLeft + pad,
      y: barY,
      width: Math.max(1, contentWidth - pad * 2),
      height: barHeight,
    },
    text: {
      x: contentLeft + pad,
      y: textTop,
      // 给右侧按钮让位，倒计时文案不与按钮重叠。
      width: Math.max(1, returnX - (contentLeft + pad) - 8 * scale),
      height: textHeight,
    },
    returnButton: {
      x: returnX,
      y: textTop,
      width: returnWidth,
      height: returnHeight,
    },
    safeTop,
  };
}

/* -------------------------------------------------------------------------- */
/* 命中测试                                                                    */
/* -------------------------------------------------------------------------- */

/** 点是否落在矩形内。 */
function rectContains(rect: CampHudRect, x: number, y: number): boolean {
  return x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height;
}

/**
 * 命中测试：返回被点中的动作，未命中返回 null。
 *
 * **禁用的按钮不命中**（`enabled === false` 直接跳过）。
 * 因为布局里不带玩法状态，上层需要先把 `model.buttons` 合进布局再交给这里
 * （用 `mergeCampHudButtons`），否则所有槽位都按默认的可用态处理。
 */
export function hitCampHudAction(layout: CampHudLayout, x: number, y: number): CampHudAction | null {
  for (const button of layout.buttons) {
    if (!button.enabled) {
      continue;
    }
    if (rectContains(button.rect, x, y)) {
      return button.action;
    }
  }
  return null;
}

/**
 * 社交入口命中测试：返回被点中的社交动作，未命中返回 null。
 *
 * 判定口径与 `hitCampHudAction` 完全一致（`rectContains` 含边界），
 * 唯一的差别是这里**只认社交行**（左上角），不会误伤底部按钮。
 *
 * **置灰的入口不命中**（`enabled === false` 直接跳过）：
 * 它只是「占位显示」，告诉玩家这里有个还没解锁的入口，但点不动。
 */
export function hitCampSocialAction(
  layout: CampHudLayout,
  x: number,
  y: number,
): CampSocialAction | null {
  for (const button of layout.socialButtons) {
    if (!button.enabled) {
      continue;
    }
    if (rectContains(button.rect, x, y)) {
      return button.action;
    }
  }
  return null;
}

/**
 * 把模型里的按钮文案 / 可用态合进布局。
 *
 * 规则（也是「看得见」与「点得到」一致的根本保证）：
 * - **矩形一律沿用布局的槽位**，模型的 rect 被忽略；
 * - 文案、可用态、强调档取模型的；
 * - 行里没有槽位的动作（例如浮在场景里的「轻抚雪狐」）用模型自带的矩形原样接入。
 */
export function mergeCampHudButtons(
  layout: CampHudLayout,
  buttons: readonly CampHudButton[],
): CampHudLayout {
  if (buttons.length === 0) {
    return layout;
  }
  const overrides = new Map<CampHudAction, CampHudButton>();
  for (const button of buttons) {
    overrides.set(button.action, button);
  }

  const merged: CampHudButton[] = [];
  for (const slot of layout.buttons) {
    const override = overrides.get(slot.action);
    if (override === undefined) {
      merged.push(slot);
      continue;
    }
    overrides.delete(slot.action);
    merged.push({
      ...slot,
      label: override.label,
      enabled: override.enabled,
      accent: override.accent,
    });
  }
  for (const button of buttons) {
    if (overrides.has(button.action)) {
      overrides.delete(button.action);
      merged.push(button);
    }
  }
  return { ...layout, buttons: merged };
}

/* -------------------------------------------------------------------------- */
/* 绘制                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 绘制营地 HUD。
 *
 * 分层（自下而上）：
 * 1. 火势面板底（深炭半透明 + 暖火描边）；
 * 2. 倒计时大字（禅意模式画「常燃」，危急态转暖红橙）；
 * 3. 火势条（轨道 + 暖色渐变；余烬态换成偏暗余烬色）；
 * 4. 面板小字（余烬缓燃 / 添柴 +32s）；
 * 5. 状态行（建材 / 体力 + 余烬 / 禅意 / 雪狐在访）；
 * 6. 烹煮提示（按钮行上方居中）；
 * 7. 底部按钮行（暖色强调 / 次要 / 禁用降透明度）；
 * 8. 左上角社交入口行（好友榜 / 分享 / 看视频）。
 */
export function paintCampHud(ctx: CampHudCanvas2D, layout: CampHudLayout, model: CampHudModel): void {
  const scale = hudScale(layout.viewportWidth);
  const merged = mergeCampHudButtons(layout, model.buttons);

  ctx.save();
  try {
    paintFirePanel(ctx, layout.firePanel);
    paintCountdown(ctx, layout.countdown, model, scale);
    paintFireBar(ctx, layout.fireBar, model);
    paintPanelCaption(ctx, layout, model, scale);
    paintStatusLine(ctx, layout.statusLine, model, scale);
    paintBrewHint(ctx, layout, model, scale);
    paintButtons(ctx, merged.buttons, scale);
    // 社交入口行画在最上层：它是浮在场景上的可点入口。
    paintSocialButtons(ctx, layout.socialButtons, scale);
  } finally {
    ctx.restore();
  }
}

/**
 * 绘制劈柴页顶部倒计时条。
 *
 * 劈柴页没有火势比例（那是营地页的语义），所以这里的条只是**轨道**，
 * 真正的倒计时由上方的文字承载；余烬态把轨道染成余烬色。
 */
export function paintChoppingHud(
  ctx: CampHudCanvas2D,
  layout: ChoppingHudLayout,
  model: {
    readonly countdownText: string;
    readonly countdownUrgent: boolean;
    readonly ember: boolean;
    /** 回营按钮文案（带成根数量，例如「带着木柴回篝火（+3 根）」）。 */
    readonly returnLabel: string;
    /** 回营按钮是否可点（已经在码垛 / 已收工时置 false）。 */
    readonly returnEnabled?: boolean;
  },
): void {
  const scale = layout.bar.width / (BASE_WIDTH - PAD * 2);

  ctx.save();
  try {
    // 轨道
    const radius = layout.bar.height / 2;
    traceRoundedRect(ctx, layout.bar, radius);
    ctx.fillStyle = CAMP_HUD_COLORS.track;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = model.ember ? 'rgba(181, 101, 44, 0.55)' : 'rgba(140, 136, 128, 0.35)';
    ctx.stroke();

    // 倒计时文字
    const text = model.ember ? `余烬缓燃 ${model.countdownText}` : `距熄灭 ${model.countdownText}`;
    ctx.font = fontOf(Math.max(9, Math.round(11 * scale)), '600');
    ctx.textAlign = 'left';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = model.countdownUrgent ? CAMP_HUD_COLORS.urgent : CAMP_HUD_COLORS.cream;
    ctx.fillText(text, layout.text.x, layout.text.y + layout.text.height / 2, layout.text.width);

    // 回营按钮：把劈好的柴带回篝火。劈柴页只有这一个可点动作。
    paintButton(
      ctx,
      {
        action: 'returnToCamp',
        rect: layout.returnButton,
        label: model.returnLabel,
        enabled: model.returnEnabled !== false,
        accent: 'warm',
      },
      scale,
    );
  } finally {
    ctx.restore();
  }
}

/**
 * 劈柴页命中测试：点到「带着木柴回篝火」返回 `returnToCamp`，其余返回 null。
 *
 * 禁用态（已经在码垛 / 已收工）不命中——玩家点了没反应会以为卡住。
 */
export function hitChoppingHudAction(
  layout: ChoppingHudLayout,
  x: number,
  y: number,
  returnEnabled = true,
): CampHudAction | null {
  if (!returnEnabled) return null;
  return rectContains(layout.returnButton, x, y) ? 'returnToCamp' : null;
}

/* -------------------------------------------------------------------------- */
/* 分层绘制实现                                                                */
/* -------------------------------------------------------------------------- */

/** 火势面板底：深炭半透明 + 1px 暖火描边。 */
function paintFirePanel(ctx: CampHudCanvas2D, panel: CampHudRect): void {
  const radius = Math.max(4, Math.min(panel.width, panel.height) * 0.16);
  traceRoundedRect(ctx, panel, radius);
  ctx.fillStyle = CAMP_HUD_COLORS.panelFill;
  ctx.fill();
  ctx.lineWidth = 1;
  ctx.strokeStyle = CAMP_HUD_COLORS.panelStroke;
  ctx.stroke();
}

/** 倒计时大字：禅意模式画「常燃」，危急态转暖红橙。 */
function paintCountdown(
  ctx: CampHudCanvas2D,
  area: CampHudRect,
  model: CampHudModel,
  scale: number,
): void {
  const text = model.zenMode ? '常燃' : `距离熄灭 ${model.countdownText}`;
  ctx.font = fontOf(Math.max(10, Math.round(COUNTDOWN_FONT * scale)), '600');
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  if (model.zenMode) {
    ctx.fillStyle = CAMP_HUD_COLORS.warmLight;
  } else if (model.countdownUrgent) {
    ctx.fillStyle = CAMP_HUD_COLORS.urgent;
  } else {
    ctx.fillStyle = CAMP_HUD_COLORS.cream;
  }
  ctx.fillText(text, area.x, area.y + area.height / 2, area.width);
}

/**
 * 火势条：轨道 + 已烧部分。
 *
 * 已烧部分用暖色渐变 `#c98a3c → #f0c078`；余烬态换成偏暗的余烬色渐变。
 * 宽度随 `fireRatio` 线性变化（这是营地页最重要的一个可读信号）。
 *
 * **为什么是分段 `fillRect` 而不是 `CanvasGradient`**：
 * 最小上下文把 `fillStyle` 定成了 `string`，DOM 适配层（`campHudCanvas.ts`）
 * 与部分小游戏宿主都是按「HUD 只写字符串色值」实现的——把渐变对象塞进
 * `fillStyle` 要么被适配层收窄掉，要么在老基础库上悄悄失效。
 * 所以这里用 12 段 `fillRect` 手工插值出同一条渐变：
 * 视觉等价、跨端零风险，且完全落在最小接口的能力范围内。
 */
function paintFireBar(ctx: CampHudCanvas2D, bar: CampHudRect, model: CampHudModel): void {
  ctx.fillStyle = CAMP_HUD_COLORS.track;
  ctx.fillRect(bar.x, bar.y, bar.width, bar.height);

  const ratio = clamp01(model.fireRatio);
  if (ratio <= 0) {
    return;
  }
  const from = model.ember ? CAMP_HUD_COLORS.ember : CAMP_HUD_COLORS.warm;
  const to = model.ember ? CAMP_HUD_COLORS.emberLight : CAMP_HUD_COLORS.warmLight;
  const segmentWidth = bar.width / FIRE_BAR_SEGMENTS;
  const filledWidth = segmentWidth * ratio;
  for (let index = 0; index < FIRE_BAR_SEGMENTS; index += 1) {
    if (filledWidth <= 0) {
      break;
    }
    ctx.fillStyle = mixHexColor(from, to, (index + 0.5) / FIRE_BAR_SEGMENTS);
    ctx.fillRect(bar.x + index * segmentWidth, bar.y, filledWidth, bar.height);
  }
}

/** 面板内小字：余烬态显示「余烬缓燃」，否则显示添柴能续多久。 */
function paintPanelCaption(
  ctx: CampHudCanvas2D,
  layout: CampHudLayout,
  model: CampHudModel,
  scale: number,
): void {
  const text = model.ember
    ? '余烬缓燃'
    : model.fuelExtensionText.length > 0
      ? `添柴 ${model.fuelExtensionText}`
      : '';
  if (text.length === 0) {
    return;
  }
  const captionHeight = PANEL_CAPTION_HEIGHT * scale;
  const y = layout.fireBar.y + layout.fireBar.height + captionHeight / 2;
  ctx.font = fontOf(Math.max(9, Math.round(9 * scale)));
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = model.ember ? CAMP_HUD_COLORS.emberLight : CAMP_HUD_COLORS.warm;
  ctx.fillText(text, layout.countdown.x, y, layout.countdown.width);
}

/** 状态行：建材 / 体力（第一行）+ 余烬 / 禅意 / 雪狐在访（第二行）。 */
function paintStatusLine(
  ctx: CampHudCanvas2D,
  area: CampHudRect,
  model: CampHudModel,
  scale: number,
): void {
  const lineHeight = STATUS_LINE_HEIGHT * scale;
  const size = Math.max(9, Math.round(STATUS_FONT * scale));
  const costText = model.timberCost === null ? '' : `/${Math.round(model.timberCost)}`;
  const main = `建材 ${Math.round(model.timber)}${costText} · 体力 ${Math.round(model.stamina)}`;

  const flags: string[] = [];
  if (model.ember) {
    flags.push('余烬');
  }
  if (model.zenMode) {
    flags.push('禅意');
  }
  if (model.foxPresent) {
    flags.push('雪狐在访');
  }

  ctx.font = fontOf(size);
  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = CAMP_HUD_COLORS.quiet;
  ctx.fillText(main, area.x, area.y + lineHeight / 2, area.width);
  if (flags.length > 0) {
    ctx.fillText(flags.join(' · '), area.x, area.y + lineHeight * 1.5, area.width);
  }
}

/** 烹煮提示：按钮行上方居中的一句话（如「茶还差 12 秒」）。 */
function paintBrewHint(
  ctx: CampHudCanvas2D,
  layout: CampHudLayout,
  model: CampHudModel,
  scale: number,
): void {
  if (model.brewHint.length === 0) {
    return;
  }
  // 提示挂在**整块底部按钮区的上沿**：
  // 窄屏两行布局时，上沿 = 最上面一行的顶边，提示文字落在两行按钮的正上方，
  // 不会浮进按钮行中间（早先取 buttons[0].rect.y，在两行布局下只是上排第一颗）。
  let buttonBlockTop = Number.POSITIVE_INFINITY;
  for (const button of layout.buttons) {
    buttonBlockTop = Math.min(buttonBlockTop, button.rect.y);
  }
  if (!Number.isFinite(buttonBlockTop)) {
    buttonBlockTop = layout.viewportHeight - 70;
  }
  ctx.font = fontOf(Math.max(9, Math.round(10 * scale)));
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = CAMP_HUD_COLORS.quiet;
  ctx.fillText(model.brewHint, layout.viewportWidth / 2, buttonBlockTop - 12 * scale, layout.viewportWidth);
}

/** 底部按钮行。 */
function paintButtons(
  ctx: CampHudCanvas2D,
  buttons: readonly CampHudButton[],
  scale: number,
): void {
  for (const button of buttons) {
    paintButton(ctx, button, scale);
  }
}

/** 单个按钮：圆角底 + 描边 + 居中文案（最多两行）。 */
function paintButton(ctx: CampHudCanvas2D, button: CampHudButton, scale: number): void {
  paintRectButton(
    ctx,
    button.rect,
    button.label,
    button.enabled,
    button.accent,
    BUTTON_FONT * scale,
    scale,
  );
}

/**
 * 左上角社交入口行。
 *
 * 空数组时**一个像素都不画**——没有社交来源时 HUD 与改动前完全一致。
 */
function paintSocialButtons(
  ctx: CampHudCanvas2D,
  buttons: readonly CampHudSocialButton[],
  scale: number,
): void {
  for (const button of buttons) {
    paintRectButton(
      ctx,
      button.rect,
      button.label,
      button.enabled,
      button.accent,
      SOCIAL_BUTTON_FONT * scale,
      scale,
    );
  }
}

/**
 * 画一颗矩形按钮：圆角底 + 描边 + 居中文案。
 *
 * 底部按钮与社交入口共用这套视觉语言，只是字号基准不同：
 * 暖色强调用暖底 + 亮字，静默档用静默底 + 米白字，
 * 置灰（`enabled === false`）整体降透明度并换成灰字。
 */
function paintRectButton(
  ctx: CampHudCanvas2D,
  rect: CampHudRect,
  label: string,
  enabled: boolean,
  accent: 'warm' | 'calm',
  baseFontSize: number,
  scale: number,
): void {
  const radius = Math.max(4, Math.min(rect.width, rect.height) * 0.22);

  ctx.save();
  try {
    if (!enabled) {
      // 禁用态：整体降透明度。
      ctx.globalAlpha = 0.42;
    }

    traceRoundedRect(ctx, rect, radius);
    ctx.fillStyle = accent === 'warm' ? CAMP_HUD_COLORS.warmFill : CAMP_HUD_COLORS.calmFill;
    ctx.fill();
    ctx.lineWidth = 1;
    ctx.strokeStyle = accent === 'warm' ? CAMP_HUD_COLORS.warm : CAMP_HUD_COLORS.calmStroke;
    ctx.stroke();

    if (label.length === 0) {
      return;
    }

    const baseSize = Math.max(MIN_BUTTON_FONT, Math.round(baseFontSize));
    const fitted = fitLabel(ctx, label, rect.width - 8 * scale, baseSize);
    ctx.font = fontOf(fitted.size);
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    if (!enabled) {
      ctx.fillStyle = CAMP_HUD_COLORS.quiet;
    } else {
      ctx.fillStyle = accent === 'warm' ? CAMP_HUD_COLORS.warmLight : CAMP_HUD_COLORS.cream;
    }

    const lineHeight = fitted.size * 1.15;
    const total = fitted.lines.length * lineHeight;
    const first = rect.y + (rect.height - total) / 2 + lineHeight / 2;
    for (let index = 0; index < fitted.lines.length; index += 1) {
      const line = fitted.lines[index];
      if (line === undefined) {
        continue;
      }
      ctx.fillText(line, rect.x + rect.width / 2, first + index * lineHeight, rect.width - 6 * scale);
    }
  } finally {
    ctx.restore();
  }
}

/* -------------------------------------------------------------------------- */
/* 文字排布                                                                    */
/* -------------------------------------------------------------------------- */

/** 排好的文案：行数组 + 实际字号。 */
interface FittedLabel {
  readonly lines: readonly string[];
  readonly size: number;
}

/**
 * 让文案塞进给定宽度。
 *
 * 策略：单行放不下就拆两行（优先在空格或左括号处拆，否则从中点拆），
 * 还是放不下就缩字号（下限 `MIN_BUTTON_FONT`），最后交给 `fillText` 的
 * `maxWidth` 兜底挤压——宁可字挤一点，也不允许按钮文字溢出到邻居身上。
 */
function fitLabel(
  ctx: CampHudCanvas2D,
  label: string,
  maxWidth: number,
  baseSize: number,
): FittedLabel {
  const parts = splitLabel(label);
  const first = parts[0] ?? label;
  const second = parts[1];

  ctx.font = fontOf(baseSize);
  if (measureWidth(ctx, label) <= maxWidth) {
    return { lines: [label], size: baseSize };
  }
  if (
    second !== undefined &&
    measureWidth(ctx, first) <= maxWidth &&
    measureWidth(ctx, second) <= maxWidth
  ) {
    return { lines: [first, second], size: baseSize };
  }

  for (let size = baseSize - 1; size >= MIN_BUTTON_FONT; size -= 1) {
    ctx.font = fontOf(size);
    if (measureWidth(ctx, label) <= maxWidth) {
      return { lines: [label], size };
    }
    if (
      second !== undefined &&
      measureWidth(ctx, first) <= maxWidth &&
      measureWidth(ctx, second) <= maxWidth
    ) {
      return { lines: [first, second], size };
    }
  }

  ctx.font = fontOf(MIN_BUTTON_FONT);
  return { lines: second === undefined ? [label] : [first, second], size: MIN_BUTTON_FONT };
}

/**
 * 把文案拆成两行。
 *
 * 拆分点优先级：空格 → 左括号 → 中点（按码点，避免劈开代理对）。
 */
function splitLabel(label: string): string[] {
  const chars = Array.from(label);
  if (chars.length < 2) {
    return [label];
  }
  const spaceIndex = chars.indexOf(' ');
  if (spaceIndex > 0 && spaceIndex < chars.length - 1) {
    return [chars.slice(0, spaceIndex).join(''), chars.slice(spaceIndex + 1).join('')];
  }
  const bracketIndex = chars.findIndex((char) => char === '（' || char === '(');
  if (bracketIndex > 0 && bracketIndex < chars.length - 1) {
    return [chars.slice(0, bracketIndex).join(''), chars.slice(bracketIndex).join('')];
  }
  const half = Math.floor(chars.length / 2);
  return [chars.slice(0, half).join(''), chars.slice(half).join('')];
}

/* -------------------------------------------------------------------------- */
/* 路径工具                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 描一个圆角矩形路径。
 *
 * 有 `roundRect` 就用（浏览器新版本），没有就退回 arc 拼的等价写法——
 * 小游戏老机型的基础库不一定有 `roundRect`，走回退路径更稳。
 */
function traceRoundedRect(ctx: CampHudCanvas2D, rect: CampHudRect, radius: number): void {
  const r = Math.max(0, Math.min(radius, rect.width / 2, rect.height / 2));
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(rect.x, rect.y, rect.width, rect.height, r);
    return;
  }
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

/* -------------------------------------------------------------------------- */
/* 小工具                                                                      */
/* -------------------------------------------------------------------------- */

/** 缩放系数：以 430 宽为基准，小屏等比收窄，大屏封顶。 */
function hudScale(viewportWidth: number): number {
  return Math.min(Math.max(1, viewportWidth), BASE_WIDTH) / BASE_WIDTH;
}

/** 字体串（系统字体栈，不依赖任何网络字体）。 */
function fontOf(size: number, weight?: '600' | '700'): string {
  return weight === undefined ? `${size}px ${FONT_STACK}` : `${weight} ${size}px ${FONT_STACK}`;
}

/** 量一段文字的宽度。 */
function measureWidth(ctx: CampHudCanvas2D, text: string): number {
  const measured = ctx.measureText(text).width;
  return Number.isFinite(measured) ? measured : 0;
}

/**
 * 在两个十六进制颜色之间线性插值。
 *
 * 只支持 `#rgb` / `#rrggbb` 两种写法（调色板里用到的都是这两种）。
 */
function mixHexColor(from: string, to: string, t: number): string {
  const a = parseHexColor(from);
  const b = parseHexColor(to);
  const ratio = Math.min(1, Math.max(0, t));
  const channel = (x: number, y: number): string =>
    Math.round(x + (y - x) * ratio)
      .toString(16)
      .padStart(2, '0');
  return `#${channel(a.r, b.r)}${channel(a.g, b.g)}${channel(a.b, b.b)}`;
}

/** 解析十六进制颜色。 */
function parseHexColor(color: string): { readonly r: number; readonly g: number; readonly b: number } {
  const raw = color.replace('#', '').trim();
  const full =
    raw.length === 3
      ? raw
          .split('')
          .map((char) => `${char}${char}`)
          .join('')
      : raw;
  const parse = (slice: string): number => {
    const value = Number.parseInt(slice, 16);
    return Number.isFinite(value) ? value : 0;
  };
  return {
    r: parse(full.slice(0, 2)),
    g: parse(full.slice(2, 4)),
    b: parse(full.slice(4, 6)),
  };
}

/** 夹取到 0..1（NaN 归零）。 */
function clamp01(value: number): number {
  if (!Number.isFinite(value)) {
    return 0;
  }
  return Math.min(1, Math.max(0, value));
}
