/**
 * 燃薪 Emberwood · 浏览器试玩入口
 *
 * 用途：给「还没有微信小游戏运行环境」的场合一个能直接打开的入口——
 * 浏览器里跑真实场景（three.js + WebGL），方便本地试玩与无头验收。
 *
 * 装配方式：
 *   - 主画布 `#gl` 交给 `GameApp`（它内部建 three 的 renderer）；
 *   - `#hud` 是营地 HUD 的 2D 画布，交给 `createDomHudCanvas` 适配；
 *   - `#social` 是社交浮层的 2D 画布（好友榜面板贴这里），
 *     **必须独立于 HUD 画布**：场景每帧都会 clearRect HUD 画布，
 *     社交浮层若共用一张画布，每帧都会被抹掉。
 *
 * 环境差异（浏览器 vs 微信小游戏）：
 *   - `api: null`   浏览器不是微信环境，社交层会自己降级（榜单不可用、广告不可见）；
 *   - `safeTop: 0`  桌面浏览器没有胶囊/刘海；
 *   - `adUnitId: ''` 没有广告位 id。
 *
 * 无头验收：实例挂在 `globalThis.__EMBERWOOD__` 上，
 * 验收脚本可以直接读 `__EMBERWOOD__.sceneManager.current` 等状态。
 */

import { GameApp } from './app/GameApp.ts';
import { createDomHudCanvas } from './scene/campfire/campHudCanvas.ts';
import type { OverlayCanvas, PanelCanvas2D } from './wechat/index.ts';

/* -------------------------------------------------------------------------- */
/* DOM 辅助                                                                     */
/* -------------------------------------------------------------------------- */

/** 取一张必需的画布；缺了就直接报错（说明 index.html 与入口没配套）。 */
function requireCanvas(id: string): HTMLCanvasElement {
  const element = document.getElementById(id);
  if (!(element instanceof HTMLCanvasElement)) {
    throw new Error(`找不到画布 #${id}：index.html 与本入口必须配套使用。`);
  }
  return element;
}

/**
 * 把 HUD / 社交浮层画布的**像素尺寸**对齐到 CSS 像素尺寸。
 *
 * 为什么不乘 devicePixelRatio：
 * 场景在「宿主传入 hudCanvas」这条路径上，直接把 `canvas.width/height`
 * 当成 HUD 的布局视口（见 `CampfireScene.resize`），而命中测试用的坐标
 * 是画布内的 CSS 像素。两者必须同口径，否则按钮画在一个位置、
 * 点击却按另一个位置算，表现为「点了没反应」。
 */
function syncOverlaySize(): void {
  const width = Math.max(1, Math.round(window.innerWidth));
  const height = Math.max(1, Math.round(window.innerHeight));
  for (const id of ['hud', 'social']) {
    const canvas = document.getElementById(id);
    if (!(canvas instanceof HTMLCanvasElement)) continue;
    if (canvas.width !== width) canvas.width = width;
    if (canvas.height !== height) canvas.height = height;
  }
}

/**
 * 把 DOM 画布适配成社交层要的 `OverlayCanvas`。
 *
 * 与 `createDomHudCanvas` 的差别：HUD 侧的最小上下文里没有
 * `globalCompositeOperation` 与 `drawImage`，而好友榜面板（`PanelCanvas2D`）
 * 正好要用这两个成员，所以这里在 HUD 适配器之上补齐。
 */
function createDomOverlayCanvas(canvas: HTMLCanvasElement): OverlayCanvas {
  const hud = createDomHudCanvas(canvas);
  return {
    get width(): number {
      return hud.width;
    },
    get height(): number {
      return hud.height;
    },
    getContext(contextId: '2d'): PanelCanvas2D | null {
      if (contextId !== '2d') return null;
      const base = hud.getContext(contextId);
      const dom = canvas.getContext('2d');
      if (base === null || dom === null) return null;
      const overlay: PanelCanvas2D = {
        get globalAlpha(): number {
          return dom.globalAlpha;
        },
        set globalAlpha(value: number) {
          dom.globalAlpha = value;
        },
        get globalCompositeOperation(): string {
          return dom.globalCompositeOperation;
        },
        set globalCompositeOperation(value: string) {
          dom.globalCompositeOperation = value as GlobalCompositeOperation;
        },
        drawImage(image: unknown, dx: number, dy: number, dw: number, dh: number): void {
          dom.drawImage(image as CanvasImageSource, dx, dy, dw, dh);
        },
        clearRect(x: number, y: number, width: number, height: number): void {
          base.clearRect(x, y, width, height);
        },
      };
      return overlay;
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 错误可见化                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * 把启动期的错误写到页面上（而不是只留在控制台）。
 *
 * 无头验收与人工排查都靠这个：页面标题会带上失败原因，
 * `#boot-error` 里是完整堆栈。
 */
function reportFatal(error: unknown): void {
  const reason = error instanceof Error ? error.message : String(error);
  const detail = error instanceof Error && error.stack !== undefined ? error.stack : reason;
  console.error('[Emberwood] 启动失败：', reason + '\n' + detail);
  const box = document.getElementById('boot-error');
  if (box !== null) {
    box.hidden = false;
    box.textContent = `启动失败：${reason}\n\n${detail}`;
  }
  document.title = `启动失败：${reason}`;
}

/* -------------------------------------------------------------------------- */
/* 启动                                                                         */
/* -------------------------------------------------------------------------- */

/** 装配并启动游戏，返回实例。 */
function boot(): GameApp {
  const gl = requireCanvas('gl');
  const hud = requireCanvas('hud');
  const social = requireCanvas('social');

  syncOverlaySize();

  /*
   * 需要从画布读回像素时（自动化取证、截图）才保留后备缓冲。
   * 平时不保留：真机上保留后备缓冲会拖慢呈现。
   */
  const captureMode = new URLSearchParams(window.location.search).has('capture');

  const app = new GameApp({
    canvas: gl,
    hudCanvas: createDomHudCanvas(hud),
    socialCanvas: createDomOverlayCanvas(social),
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      pixelRatio: window.devicePixelRatio || 1,
    },
    safeTop: 0,
    api: null,
    adUnitId: '',
    preserveDrawingBuffer: captureMode,
    onLog: (message, detail) => {
      console.log('[Emberwood]', message, detail ?? '');
    },
  });

  app.start();

  window.addEventListener('resize', () => {
    syncOverlaySize();
    app.resize(window.innerWidth, window.innerHeight, window.devicePixelRatio || 1);
  });

  // 挂到全局：无头验收脚本要读真实实例，不能靠猜。
  (globalThis as unknown as { __EMBERWOOD__?: GameApp }).__EMBERWOOD__ = app;
  return app;
}

try {
  boot();
} catch (error) {
  reportFatal(error);
}

// 运行期异常同样落到页面上：浏览器试玩时「白屏 + 控制台报错」很难排查。
window.addEventListener('error', (event) => {
  reportFatal(event.error ?? event.message);
});
window.addEventListener('unhandledrejection', (event) => {
  reportFatal(event.reason);
});
