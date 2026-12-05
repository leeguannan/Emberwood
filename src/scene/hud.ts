/**
 * Emberwood（燃薪）· 劈柴场景 HUD（加载遮罩 + 操作提示）
 *
 * 无 DOM 环境（微信小游戏 / node:test）下自动返回 null，不影响渲染层。
 * 视觉参照参考站：暗色渐隐遮罩 + 进度条 + 底部左右箭头提示。
 */

export interface HudOptions {
  /** 挂载容器；缺省用 document.body。 */
  readonly container?: HTMLElement | null;
  /** 首次交互回调（用于隐藏提示）。 */
  readonly onFirstInteraction?: () => void;
}

export interface Hud {
  /** 更新加载进度（0~1）。 */
  setLoading(progress: number, label: string): void;
  /** 隐藏加载遮罩。 */
  hideLoading(): void;
  /** 更新底部提示文案。 */
  setHint(text: string): void;
  /** 标记已发生首次交互（隐藏提示）。 */
  markInteraction(): void;
  dispose(): void;
}

const STYLE_ID = 'emberwood-chopping-hud';

function ensureStyle(): void {
  if (document.getElementById(STYLE_ID)) return;
  const style = document.createElement('style');
  style.id = STYLE_ID;
  style.textContent = `
.emberwood-hud { position:absolute; inset:0; pointer-events:none; z-index:10;
  font-family: "PingFang SC","Hiragino Sans GB","Microsoft YaHei",system-ui,sans-serif; }
.emberwood-hud__loading { position:absolute; inset:0; display:flex; flex-direction:column;
  align-items:center; justify-content:center; gap:14px; color:#e8e2d6;
  background:radial-gradient(circle at 50% 45%, rgba(24,28,26,.72), rgba(10,12,11,.94));
  transition:opacity .45s ease; }
.emberwood-hud__loading.is-hidden { opacity:0; visibility:hidden; }
.emberwood-hud__title { font-size:20px; letter-spacing:.42em; text-indent:.42em; opacity:.86; }
.emberwood-hud__label { font-size:12px; opacity:.62; letter-spacing:.08em; }
.emberwood-hud__bar { width:min(320px,62vw); height:3px; border-radius:2px;
  background:rgba(232,226,214,.16); overflow:hidden; }
.emberwood-hud__fill { height:100%; width:0%; border-radius:2px;
  background:linear-gradient(90deg,#c98a3c,#f0c078); transition:width .25s ease; }
.emberwood-hud__hint { position:absolute; left:0; right:0; bottom:22px; display:flex;
  justify-content:center; gap:26px; color:rgba(240,236,226,.58); font-size:12px;
  letter-spacing:.16em; text-shadow:0 1px 6px rgba(0,0,0,.75); transition:opacity .5s ease; }
.emberwood-hud__hint.is-hidden { opacity:0; }
`.trim();
  document.head.appendChild(style);
}

/** 创建 HUD；无 DOM 时返回 null。 */
export function createHud(options: HudOptions = {}): Hud | null {
  if (typeof document === 'undefined' || !document.body) return null;
  ensureStyle();

  const root = document.createElement('div');
  root.className = 'emberwood-hud';

  const loading = document.createElement('div');
  loading.className = 'emberwood-hud__loading';
  const title = document.createElement('div');
  title.className = 'emberwood-hud__title';
  title.textContent = '燃薪';
  const label = document.createElement('div');
  label.className = 'emberwood-hud__label';
  label.textContent = 'Loading assets…';
  const bar = document.createElement('div');
  bar.className = 'emberwood-hud__bar';
  const fill = document.createElement('div');
  fill.className = 'emberwood-hud__fill';
  bar.appendChild(fill);
  loading.append(title, label, bar);

  const hint = document.createElement('div');
  hint.className = 'emberwood-hud__hint';
  const hintLeft = document.createElement('span');
  hintLeft.textContent = '← 拖拽旋转 →';
  const hintRight = document.createElement('span');
  hintRight.textContent = '点击劈砍';
  hint.append(hintLeft, hintRight);

  root.append(loading, hint);
  const host = options.container ?? document.body;
  host.appendChild(root);

  let interacted = false;
  const markInteraction = (): void => {
    if (interacted) return;
    interacted = true;
    hint.classList.add('is-hidden');
    options.onFirstInteraction?.();
  };

  return {
    setLoading(progress: number, text: string): void {
      const clamped = Math.max(0, Math.min(1, progress));
      fill.style.width = `${(clamped * 100).toFixed(1)}%`;
      label.textContent = text;
    },
    hideLoading(): void {
      loading.classList.add('is-hidden');
    },
    setHint(text: string): void {
      hintRight.textContent = text;
    },
    markInteraction,
    dispose(): void {
      root.remove();
    },
  };
}
