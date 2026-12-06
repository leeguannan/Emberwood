/**
 * Emberwood（燃薪）· 篝火营地玩法闭环验收脚本
 *
 * 用途：截图只能证明「画面长这样」，证明不了「点了真会发生事」。
 * 这个脚本在无头浏览器里加载真实的 `CampfireScene` / `ChoppingScene`，
 * 用真实的指针坐标去点 HUD 按钮和 3D 陈设，然后把每一步的状态变化
 * 读回来逐条判定，最后以退出码收口（有问题就非 0）。
 *
 * 覆盖的闭环：
 *   1. 添柴加火：点「添柴 +32s」→ 火势上涨，倒计时变长；
 *   2. 木料分流：点「存入建材」→ 柴垛减一、建材库加一；
 *   3. 木屋建造：建材够 → 点「建造」→ 阶段 +1 并立起；不够 → 按钮禁用、点了没反应；
 *   4. 禅意无压模式：点「禅意」→ 熄灭判定关闭，倒计时变成「常燃」；
 *   5. 围炉烹煮：射线点到吊壶 → 开始煮茶；
 *   6. 雪狐轻抚：射线点到雪狐 → 轻抚并收到松脂/寒橡木；
 *   7. 劈柴页：顶部倒计时条 + 「带着木柴回篝火（+N 根）」按钮（劈柴页不再有添柴 / 分流）；
 *   8. 劈柴页：木料分流开关（木材→柴垛 / 木材→建材）可切换且不压住文字。
 *
 * 用法：node scripts/verify-camp.mjs
 */

import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  findChrome,
  runChromeDumpDom,
  startServer,
  transpileSources,
} from './lib/headless.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, '.tmp', 'verify');
const SERVE_ROOT = OUT_DIR;

/* -------------------------------------------------------------------------- */
/* 页面脚本：在真实场景里把玩法闭环走一遍                                        */
/* -------------------------------------------------------------------------- */

const PAGE_SCRIPT = `
import { createCampfireScene } from './src/scene/CampfireScene.js';
import { createChoppingScene } from './src/scene/ChoppingScene.js';
import { createCampState } from './src/game/camp/campState.js';
import {
  computeCampHudLayout,
  computeChoppingHudLayout,
  mergeCampHudButtons,
} from './src/scene/campfire/campHud.js';
import { buildCampHudModel } from './src/scene/campfire/campHudBridge.js';

const results = [];
function check(name, ok, detail) {
  results.push({ name: String(name), ok: Boolean(ok), detail: String(detail ?? '') });
}
function near(a, b, epsilon) {
  return Math.abs(a - b) <= epsilon;
}

const container = document.getElementById('stage');
const canvas = document.createElement('canvas');
container.appendChild(canvas);

const state = createCampState({ fireRatio: 0.5, timber: 0, cabinStage: 0, woodStack: 3 });
state.fox = { present: true, remainingSec: 120, petted: false, gift: null };

const scene = createCampfireScene({ canvas, container, camp: state });

try {
  // 先跑一帧：HUD 布局、火焰、营火状态都要过一帧才算数。
  scene.update(1 / 60);

  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  const layout = computeCampHudLayout({ width, height, safeTop: 0 });

  function buttonOf(action) {
    const model = buildCampHudModel(state);
    const merged = mergeCampHudButtons(layout, model.buttons);
    return merged.buttons.find((item) => item.action === action) ?? null;
  }
  function clickButton(action) {
    const button = buttonOf(action);
    if (button === null) return null;
    const x = button.rect.x + button.rect.width / 2;
    const y = button.rect.y + button.rect.height / 2;
    scene.handlePointerDown(x, y);
    return button;
  }

  /* 1. 添柴加火 ---------------------------------------------------------- */
  const beforeFuel = state.fireRatio;
  const beforeRemaining = scene.camp.fireRemainingSec;
  clickButton('addFuel');
  check(
    '添柴加火：火势上涨',
    state.fireRatio > beforeFuel,
    '火势 ' + beforeFuel.toFixed(3) + ' → ' + state.fireRatio.toFixed(3),
  );
  check(
    '添柴加火：倒计时变长',
    scene.camp.fireRemainingSec > beforeRemaining,
    '剩余 ' + beforeRemaining.toFixed(1) + 's → ' + scene.camp.fireRemainingSec.toFixed(1) + 's',
  );
  check(
    '添柴加火：单根延寿标注为 +32s',
    buildCampHudModel(state).buttons.find((b) => b.action === 'addFuel').label.indexOf('+32s') >= 0,
    buildCampHudModel(state).buttons.find((b) => b.action === 'addFuel').label,
  );

  /* 2. 木料分流：存入建材库 ---------------------------------------------- */
  const beforeTimber = state.timber;
  const beforeStack = state.woodStack;
  clickButton('storeTimber');
  check(
    '木料分流：柴垛减一、建材库加一',
    state.woodStack === beforeStack - 1 && state.timber === beforeTimber + 1,
    '柴垛 ' + beforeStack + ' → ' + state.woodStack + '，建材 ' + beforeTimber + ' → ' + state.timber,
  );

  /* 3. 木屋三阶建造 ------------------------------------------------------ */
  state.timber = 12;
  const stageBefore = state.cabinStage;
  clickButton('buildCabin');
  check(
    '木屋建造：建材足够时阶段 +1',
    state.cabinStage === stageBefore + 1,
    '阶段 ' + stageBefore + ' → ' + state.cabinStage,
  );
  const buildButton = buttonOf('buildCabin');
  check(
    '木屋建造：建材不足时按钮禁用',
    buildButton !== null && buildButton.enabled === false,
    buildButton === null ? '按钮缺失' : 'enabled=' + buildButton.enabled + ' label=' + buildButton.label,
  );
  scene.update(1 / 60);
  check(
    '木屋建造：立起后场景阶段同步',
    scene.cabinStage === state.cabinStage,
    '场景阶段 ' + scene.cabinStage + ' / 状态阶段 ' + state.cabinStage,
  );

  /* 4. 禅意无压模式 ------------------------------------------------------ */
  clickButton('toggleZen');
  check('禅意模式：开关打开', state.zenMode === true, 'zenMode=' + state.zenMode);
  check(
    '禅意模式：熄灭判定关闭（倒计时为无穷）',
    scene.camp.fireRemainingSec === Infinity,
    'fireRemainingSec=' + scene.camp.fireRemainingSec,
  );
  clickButton('toggleZen');
  check('禅意模式：可以再关掉', state.zenMode === false, 'zenMode=' + state.zenMode);
  check(
    '禅意模式：关掉后倒计时恢复为有限值',
    Number.isFinite(scene.camp.fireRemainingSec) && scene.camp.fireRemainingSec > 0,
    'fireRemainingSec=' + scene.camp.fireRemainingSec,
  );

  /* 5. 围炉烹煮：射线点吊壶 ---------------------------------------------- */
  let teaPoint = null;
  for (let y = 40; y < height && teaPoint === null; y += 10) {
    for (let x = 40; x < width; x += 10) {
      if (scene.pickInteractiveAt(x, y) === 'brew:tea') {
        teaPoint = { x, y };
        break;
      }
    }
  }
  check('围炉烹煮：能射线命中吊壶', teaPoint !== null, teaPoint === null ? '未命中' : JSON.stringify(teaPoint));
  if (teaPoint !== null) {
    scene.handlePointerDown(teaPoint.x, teaPoint.y);
    check(
      '围炉烹煮：点中吊壶开始煮茶',
      state.brew !== null && state.brew.kind === 'tea',
      'brew=' + (state.brew === null ? 'null' : state.brew.kind),
    );
  }

  /* 6. 雪狐轻抚 ---------------------------------------------------------- */
  let foxPoint = null;
  for (let y = 40; y < height && foxPoint === null; y += 10) {
    for (let x = 40; x < width; x += 10) {
      if (scene.pickInteractiveAt(x, y) === 'fox:pet') {
        foxPoint = { x, y };
        break;
      }
    }
  }
  check('雪狐访客：能射线命中雪狐', foxPoint !== null, foxPoint === null ? '未命中' : JSON.stringify(foxPoint));
  if (foxPoint !== null) {
    scene.handlePointerDown(foxPoint.x, foxPoint.y);
    check(
      '雪狐访客：轻抚后被摸过并收到赠礼',
      state.fox.petted === true && (state.rosin > 0 || state.coldOak > 0),
      'petted=' + state.fox.petted + ' 松脂=' + state.rosin + ' 寒橡木=' + state.coldOak,
    );
  }

  /* 7. 劈柴页：顶部倒计时条 + 「带着木柴回篝火」按钮 --------------------- */
  const chopCanvas = document.createElement('canvas');
  container.appendChild(chopCanvas);
  const chopState = createCampState({ fireRatio: 0.6, woodStack: 4, timber: 0, cabinStage: 0 });
  let returnedRoots = -1;
  const chop = createChoppingScene({
    canvas: chopCanvas,
    container,
    camp: chopState,
    onReturnToCamp: (roots) => {
      returnedRoots = roots;
    },
  });
  chop.update(1 / 60);
  const chopLayout = computeChoppingHudLayout({
    width: chopCanvas.clientWidth,
    height: chopCanvas.clientHeight,
    safeTop: 0,
  });
  chop.handlePointerDown(
    chopLayout.returnButton.x + chopLayout.returnButton.width / 2,
    chopLayout.returnButton.y + chopLayout.returnButton.height / 2,
  );
  check(
    '劈柴页：「带着木柴回篝火」按钮触发回营回调',
    returnedRoots >= 0,
    '回营回调 roots=' + returnedRoots,
  );
  check(
    '劈柴页：倒计时条与回营按钮都在画面内',
    chopLayout.bar.y >= 0 &&
      chopLayout.returnButton.y >= 0 &&
      chopLayout.returnButton.x + chopLayout.returnButton.width <= chopCanvas.clientWidth + 1,
    'bar.y=' + chopLayout.bar.y + ' returnButton=' + JSON.stringify(chopLayout.returnButton),
  );
  check(
    '劈柴页：顶栏只剩倒计时与回营按钮（无添柴 / 无分流）',
    chopLayout.addFuel === undefined && chopLayout.divert === undefined,
    '顶栏字段=' + Object.keys(chopLayout).join(','),
  );
  check(
    '劈柴页：倒计时文字不被回营按钮压住',
    chopLayout.text.x + chopLayout.text.width <= chopLayout.returnButton.x + 0.5,
    'text.width=' + chopLayout.text.width + ' returnButton.x=' + chopLayout.returnButton.x,
  );

  /* 8. 营地页：木料分流开关（劈柴页专注劈柴，分流回到营地页） ----------- */
  const divertBefore = state.divertToTimber;
  const divertButton = clickButton('toggleDivert');
  check(
    '营地页：木料分流开关可切换',
    state.divertToTimber !== divertBefore,
    'divertToTimber ' + divertBefore + ' → ' + state.divertToTimber,
  );
  check(
    '营地页：分流开关独立成格且不出画布',
    divertButton !== null &&
      divertButton.rect.x >= 0 &&
      divertButton.rect.x + divertButton.rect.width <= width + 1 &&
      divertButton.rect.width > 0,
    'divertButton=' + JSON.stringify(divertButton && divertButton.rect),
  );
} catch (error) {
  check('页面脚本执行', false, error && error.stack ? error.stack : String(error));
}

document.getElementById('verify-result').textContent = JSON.stringify(results);
`;

const HTML_TEMPLATE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Emberwood · 玩法闭环验收</title>
<style>
  html, body { margin: 0; padding: 0; background: #0b0d0c; overflow: hidden; }
  #stage { position: relative; width: 100vw; height: 100vh; }
  canvas { display: block; }
  #verify-result { position: absolute; left: -10000px; }
</style>
<script type="importmap">
{
  "imports": {
    "three": "/node_modules/three/build/three.module.js",
    "three/examples/jsm/": "/node_modules/three/examples/jsm/"
  }
}
</script>
</head>
<body>
<div id="stage"></div>
<pre id="verify-result"></pre>
<script type="module">
${PAGE_SCRIPT}
</script>
</body>
</html>
`;

/* -------------------------------------------------------------------------- */
/* 主流程                                                                      */
/* -------------------------------------------------------------------------- */

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const count = await transpileSources({ root: ROOT, outDir: OUT_DIR });
  console.log(`[verify] 已转译 ${count} 个 TypeScript 模块`);

  await writeFile(path.join(OUT_DIR, 'index.html'), HTML_TEMPLATE, 'utf8');

  const nodeModulesLink = path.join(SERVE_ROOT, 'node_modules');
  if (!existsSync(nodeModulesLink)) {
    await symlink(path.join(ROOT, 'node_modules'), nodeModulesLink, 'dir');
  }

  const { server, port } = await startServer(SERVE_ROOT);
  const url = `http://127.0.0.1:${port}/index.html`;

  const chrome = findChrome();
  if (chrome === null) {
    server.close();
    throw new Error('未找到 Chrome 可执行文件，无法验收。');
  }

  let html = '';
  try {
    html = await runChromeDumpDom(chrome, url, { width: 1440, height: 810, virtualTimeMs: 20000 });
  } finally {
    server.close();
  }

  const match = html.match(/<pre id="verify-result">([\s\S]*?)<\/pre>/);
  if (match === null) {
    console.error('[verify] 失败：页面没有产出验收结果（脚本可能没跑完）。');
    console.error(html.slice(0, 2000));
    process.exitCode = 1;
    return;
  }

  const decoded = match[1]
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');

  let results = [];
  try {
    results = JSON.parse(decoded);
  } catch (error) {
    console.error('[verify] 失败：验收结果不是合法 JSON：', decoded.slice(0, 2000));
    process.exitCode = 1;
    return;
  }

  let failed = 0;
  for (const item of results) {
    const mark = item.ok ? '✔' : '✘';
    if (!item.ok) failed += 1;
    console.log(`${mark} ${item.name}${item.detail ? ' — ' + item.detail : ''}`);
  }

  console.log(`[verify] ${results.length - failed}/${results.length} 条通过`);
  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error('[verify] 失败：', error);
  process.exitCode = 1;
});
