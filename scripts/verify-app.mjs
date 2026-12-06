/**
 * 燃薪 Emberwood · 浏览器端到端验收
 *
 * 用途：`scripts/verify-camp.mjs` 验收的是「玩法逻辑」，
 * 这个脚本验收的是「真实浏览器里跑起来的整条链路」——
 * 编译产物能不能加载、WebGL 能不能起、HUD 按钮能不能用真实指针事件点中、
 * 场景切换（营地 ⇄ 劈柴）是不是真的发生、劈出来的柴有没有带回营地柴垛。
 *
 * 流程：
 *   1. 跑一次 scripts/build-web.mjs，保证 dist-web/ 是最新的；
 *   2. 把 dist-web/index.html 复制成 dist-web/verify.html，
 *      注入结果容器 <pre id="verify-result"> 与探测模块 verify-probe.js；
 *   3. 起静态服务器服务 dist-web/，用无头 Chrome 打开 verify.html；
 *   4. 探测模块在页面里真实操作（派发 PointerEvent、等场景切换），
 *      把每条判定写进 <pre id="verify-result">；
 *   5. Node 侧把结果读回来逐条打印，有失败则退出码非 0。
 *
 * 附带证据：docs/campfire-app-boot.png（营地）与 docs/campfire-app-chopping.png（劈柴）。
 *
 * 用法：node scripts/verify-app.mjs
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { copyVendor, syncIndexHtml } from './build-web.mjs';
import {
  findChrome,
  runChromeDumpDom,
  startServer,
} from './lib/headless.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST_DIR = path.join(ROOT, 'dist-web');
const DOCS_DIR = path.join(ROOT, 'docs');

/** 视口尺寸（与验收截图一致）。 */
const VIEW_WIDTH = 1440;
const VIEW_HEIGHT = 810;

/**
 * 无头 Chrome 的虚拟时间预算（毫秒）。
 *
 * 为什么这么小：无头环境没有 GPU，SwiftShader 软渲染篝火场景每帧要几百毫秒真实时间。
 * 探测脚本会先 app.stop() 停掉 rAF、再用 app.tick() 手动推进，渲染帧数只有几十帧，
 * 6000ms 虚拟预算足够跑完，同时把「渲染太慢导致 dump 排不上队」的风险压到最低。
 */
const VIRTUAL_TIME_MS = 6000;

/* -------------------------------------------------------------------------- */
/* 页面内探测脚本                                                              */
/* -------------------------------------------------------------------------- */

/**
 * 探测脚本：跑在 dist-web/verify.html 里，是一个真正的 ES module。
 *
 * 它 import 构建产物里的 HUD 布局模块，用同一套布局算出按钮坐标，
 * 再在 #gl 主画布上派发真实的 pointerdown 事件——走的是和真人手指一样的链路
 * （事件 → canvas 监听 → 场景 handlePointerDown → HUD 命中 → 场景切换）。
 */
const PROBE_SCRIPT = `
/* 浏览器端验收探测（由 scripts/verify-app.mjs 生成到 dist-web/verify-probe.js） */

import {
  computeCampHudLayout,
  computeChoppingHudLayout,
  mergeCampHudButtons,
} from './scene/campfire/campHud.js';
import { buildCampHudModel, buildChoppingHudModel } from './scene/campfire/campHudBridge.js';

const results = [];

function check(name, ok, detail) {
  results.push({
    name: String(name),
    ok: Boolean(ok),
    detail: String(detail === undefined || detail === null ? '' : detail),
  });
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 拿全局挂着的 GameApp 实例。 */
function currentApp() {
  const scope = globalThis;
  const app = scope.__EMBERWOOD__;
  return app === undefined ? null : app;
}

/**
 * 取场景实例：SceneManager 上的字段名可能随实现调整，这里做运行时适配。
 * 优先用 xxxScene，退回 xxx。
 */
function sceneOf(manager, kind) {
  if (manager === null || manager === undefined) return null;
  const keys = kind === 'campfire' ? ['campfireScene', 'campfire'] : ['choppingScene', 'chopping'];
  for (const key of keys) {
    const value = manager[key];
    if (value !== null && value !== undefined) return value;
  }
  return null;
}

/** 在主画布上派发真实的 pointerdown（x/y 是画布内 CSS 像素）。 */
function tapCanvas(canvas, x, y) {
  const rect = canvas.getBoundingClientRect();
  const clientX = rect.left + x;
  const clientY = rect.top + y;
  canvas.dispatchEvent(
    new PointerEvent('pointerdown', {
      clientX: clientX,
      clientY: clientY,
      bubbles: true,
      cancelable: true,
      button: 0,
      buttons: 1,
      pointerId: 1,
      pointerType: 'mouse',
      isPrimary: true,
    }),
  );
  return { clientX: clientX, clientY: clientY };
}

/* -------------------------------------------------------------------------- */
/* 手动驱动                                                                    */
/* -------------------------------------------------------------------------- */
/*
 * 无头 Chrome 用的是 --virtual-time-budget：虚拟时间会一直往前跑，
 * 而 SwiftShader 软渲染篝火场景每帧要几百毫秒真实时间。
 * 如果放着 rAF 自己跑，30s 预算就是 1800 帧 = 十几分钟，dump 永远等不到，
 * Node 侧只看到「Chrome 退出码 null」。
 *
 * 所以探测一开始就把帧循环停掉（app.stop()），之后只用 app.tick(delta)
 * 手动推进：渲染帧数变成可控的几十帧，跑完只要几秒。
 */

/** 手动推进一帧的步长（秒）。淡变 0.45s，两三帧就能走完。 */
const STEP_SECONDS = 0.25;

/**
 * 截图模式下的静置预算（毫秒）。
 *
 * 截图模式**不停** rAF：WebGL 的 drawing buffer 在合成之后会被清空，
 * 停掉 rAF 的话 --screenshot 抓到的是纯黑图。虚拟时间下这个 sleep
 * 走的是「虚拟毫秒」，真正决定画面新鲜度的是这期间 rAF 跑了几帧。
 */
const SHOT_SETTLE_MS = 2500;

/** 手动推进一帧。 */
function step() {
  const app = currentApp();
  if (app === null || typeof app.tick !== 'function') return false;
  try {
    app.tick(STEP_SECONDS);
  } catch (error) {
    /* 单帧异常不致命：探测要能继续跑完。 */
  }
  return true;
}

/**
 * 轮询等待条件成立：每轮手动推进一步，最多 maxSteps 轮。
 *
 * @param {() => unknown} predicate 判定条件（读真实状态）。
 * @param {number} maxSteps 最多推进多少帧。
 * @returns {Promise<unknown>} 成立时的值，没成立返回 null。
 */
async function waitUntil(predicate, maxSteps) {
  for (let index = 0; index < maxSteps; index += 1) {
    let value = null;
    try {
      value = predicate();
    } catch (error) {
      value = null;
    }
    if (value) return value;
    step();
    await sleep(0);
  }
  return null;
}

/** 等应用挂到全局上（只等模块加载与启动，不渲染）。 */
async function waitForApp(maxTicks) {
  for (let index = 0; index < maxTicks; index += 1) {
    const app = currentApp();
    if (app !== null) return app;
    await sleep(0);
  }
  return null;
}

/** 停掉 rAF 帧循环（之后全部手动推进）。 */
function stopLoop(app) {
  if (app === null || app === undefined) return;
  if (typeof app.stop !== 'function') return;
  try {
    app.stop();
  } catch (error) {
    /* 停不下来也不影响结果。 */
  }
}

/**
 * 把主画布当前帧读回来，缩一半存成 JPEG dataURL。
 *
 * 前提：启动时开了 preserveDrawingBuffer（入口页读 URL 上的 capture 参数），
 * 否则 WebGL 的后备缓冲在合成后就被清空了，读回来是空图。
 *
 * @param {string} slot 目标 <pre> 的 id。
 * @returns {string} dataURL；失败返回空串。
 */
function captureFrame(slot) {
  const gl = document.getElementById('gl');
  const target = document.getElementById(slot);
  if (gl === null || target === null) return '';
  try {
    const scaled = document.createElement('canvas');
    scaled.width = Math.max(1, Math.round(gl.width * 0.5));
    scaled.height = Math.max(1, Math.round(gl.height * 0.5));
    const ctx = scaled.getContext('2d');
    if (ctx === null) return '';
    ctx.drawImage(gl, 0, 0, scaled.width, scaled.height);
    const url = scaled.toDataURL('image/jpeg', 0.85);
    target.textContent = url;
    return url;
  } catch (error) {
    return '';
  }
}

/** 找到「去劈柴」按钮并用真实指针事件点它。 */
function tapGoChopping(app, canvas, hud) {
  const layout = computeCampHudLayout({ width: hud.width, height: hud.height, safeTop: 0 });
  const model = buildCampHudModel(app.state);
  const merged = mergeCampHudButtons(layout, model.buttons);
  const button = merged.buttons.find((item) => item.action === 'goChopping');
  if (button === undefined) return { button: null, point: null, x: 0, y: 0 };
  const x = button.rect.x + button.rect.width / 2;
  const y = button.rect.y + button.rect.height / 2;
  const point = tapCanvas(canvas, x, y);
  return { button: button, point: point, x: x, y: y };
}

/** 点劈柴页的「带着木柴回篝火」按钮。 */
function tapReturnToCamp(app, canvas, hud) {
  const layout = computeChoppingHudLayout({ width: hud.width, height: hud.height, safeTop: 0 });
  const rect = layout.returnButton;
  const model = buildChoppingHudModel(app.state, 0);
  const x = rect.x + rect.width / 2;
  const y = rect.y + rect.height / 2;
  const point = tapCanvas(canvas, x, y);
  return { rect: rect, model: model, point: point, x: x, y: y };
}

/* -------------------------------------------------------------------------- */
/* 探测主流程                                                                  */
/* -------------------------------------------------------------------------- */

async function runProbe() {
  const canvas = document.getElementById('gl');
  const hud = document.getElementById('hud');
  const social = document.getElementById('social');

  check(
    '页面结构：#gl / #hud / #social 三个独立画布都在',
    canvas !== null && hud !== null && social !== null && canvas !== hud && hud !== social,
    'gl=' + (canvas === null ? 'null' : canvas.id) +
      ' hud=' + (hud === null ? 'null' : hud.id) +
      ' social=' + (social === null ? 'null' : social.id),
  );
  if (canvas === null || hud === null) return;

  /* --- 1. 应用启动 ------------------------------------------------------- */
  const app = await waitForApp(300);
  check('应用启动：window.__EMBERWOOD__ 就位', app !== null, app === null ? '未出现' : '已挂载');
  if (app === null) return;

  // 关键一步：停掉 rAF，后面全部手动推进（否则软渲染会把虚拟时间预算跑爆）。
  stopLoop(app);
  check('帧循环：rAF 已停用，改由探测手动推进', true, 'app.stop() 已调用');

  const manager = app.sceneManager;
  check('总装：sceneManager 就位', manager !== null && manager !== undefined, 'sceneManager=' + (manager === null ? 'null' : 'ok'));
  check('状态：app.state 就位', app.state !== null && app.state !== undefined, 'state=' + (app.state === null ? 'null' : 'ok'));
  if (manager === null || manager === undefined) return;

  check('初始场景：营地（campfire）', manager.current === 'campfire', 'current=' + manager.current);

  // 营地场景先渲一帧，再把画面读回来（截图证据）。
  step();
  const campShot = captureFrame('shot-campfire');
  check('取证：营地场景画面读回成功', campShot.length > 0, campShot.length > 0 ? 'dataURL 长度 ' + campShot.length : '读回失败');

  /* --- 2. 点「去劈柴」进入劈柴场景 --------------------------------------- */
  const goResult = tapGoChopping(app, canvas, hud);
  check(
    '营地 HUD：能定位「去劈柴」按钮',
    goResult.button !== null,
    goResult.button === null ? '按钮缺失' : JSON.stringify(goResult.button.rect),
  );
  if (goResult.button !== null) {
    check(
      '营地 HUD：「去劈柴」按钮落在主画布内',
      goResult.x >= 0 &&
        goResult.y >= 0 &&
        goResult.x <= canvas.clientWidth &&
        goResult.y <= canvas.clientHeight,
      '按钮中心 (' + goResult.x.toFixed(1) + ', ' + goResult.y.toFixed(1) + ')，画布 ' +
        canvas.clientWidth + '×' + canvas.clientHeight,
    );
    const switched = await waitUntil(
      function () {
        return manager.current === 'chopping';
      },
      12,
    );
    check(
      '场景切换：点「去劈柴」真的进入劈柴场景',
      switched !== null,
      'current=' + manager.current,
    );
    // 劈柴场景也渲一帧读回来。
    step();
    const chopShot = captureFrame('shot-chopping');
    check('取证：劈柴场景画面读回成功', chopShot.length > 0, chopShot.length > 0 ? 'dataURL 长度 ' + chopShot.length : '读回失败');
  }

  /* --- 3. 劈柴场景里点「带着木柴回篝火」回到营地 -------------------------- */
  const chopping = sceneOf(manager, 'chopping');
  check('劈柴场景：场景实例就位', chopping !== null, chopping === null ? '取不到场景对象' : 'ok');
  const backResult = tapReturnToCamp(app, canvas, hud);
  check(
    '劈柴 HUD：回营按钮落在主画布内',
    backResult.x >= 0 &&
      backResult.y >= 0 &&
      backResult.x <= canvas.clientWidth &&
      backResult.y <= canvas.clientHeight,
    '按钮中心 (' + backResult.x.toFixed(1) + ', ' + backResult.y.toFixed(1) + ')「' +
      backResult.model.returnLabel + '」',
  );
  const back = await waitUntil(
    function () {
      return manager.current === 'campfire';
    },
    12,
  );
  check(
    '场景切换：点「带着木柴回篝火」回到营地场景',
    back !== null,
    'current=' + manager.current,
  );

  /* --- 4. 劈柴产出成根 → 回营备柴 +N 的联动 ------------------------------ */
  const baseWood = app.state.woodStack;
  const baseTimber = app.state.timber;
  const baseSplits = app.state.splits;

  const goAgain = tapGoChopping(app, canvas, hud);
  const entered = await waitUntil(
    function () {
      return manager.current === 'chopping';
    },
    12,
  );
  check('联动：二次进入劈柴场景', entered !== null && goAgain.button !== null, 'current=' + manager.current);

  const chopScene = sceneOf(manager, 'chopping');
  const pieces = chopScene !== null && chopScene.pieces !== undefined ? chopScene.pieces : [];
  check('联动：劈柴场景有可结算的木柴片', pieces.length > 0, 'pieces=' + pieces.length);
  if (pieces.length > 0) {
    // 把一片木柴标成「成根且可收」：等价于玩家真的劈出了一根完整的柴。
    const piece = pieces[0];
    piece.kind = 'root';
    piece.readyForPile = true;
    const split = await waitUntil(
      function () {
        return app.state.splits > baseSplits;
      },
      24,
    );
    check(
      '联动：成根上报到备柴垛（woodStack +1）',
      split !== null && app.state.woodStack === baseWood + 1,
      'splits ' + baseSplits + ' → ' + app.state.splits +
        '，woodStack ' + baseWood + ' → ' + app.state.woodStack +
        '，timber ' + baseTimber + ' → ' + app.state.timber,
    );
  }

  tapReturnToCamp(app, canvas, hud);
  const carried = await waitUntil(
    function () {
      return manager.current === 'campfire';
    },
    12,
  );
  check(
    '联动：回营后木柴留在备柴垛（woodStack 保持 +1）',
    carried !== null && app.state.woodStack === baseWood + 1,
    'current=' + manager.current + '，woodStack=' + app.state.woodStack,
  );

  const campfire = sceneOf(manager, 'campfire');
  const audit = campfire !== null && typeof campfire.audit === 'function' ? campfire.audit() : null;
  check(
    '联动：营地柴垛真的多了一根（落垛动画的账）',
    audit !== null && audit.storedWood === baseWood + 1,
    'storedWood=' + (audit === null ? 'null' : audit.storedWood),
  );
}

/* --- 截图模式：把场景摆到位后交给合成器出图 ------------------------------ */
async function runShot(mode) {
  const canvas = document.getElementById('gl');
  const hud = document.getElementById('hud');
  const app = await waitForApp(300);
  if (app === null || canvas === null || hud === null) return;
  const manager = app.sceneManager;
  if (mode === 'shot-chopping') {
    tapGoChopping(app, canvas, hud);
    const switched = await waitUntil(
      function () {
        return manager.current === 'chopping';
      },
      30,
    );
    check('截图：已切到劈柴场景', switched !== null, 'current=' + manager.current);
  }
  /*
   * 这里刻意不停帧循环：WebGL 的 drawing buffer 在合成之后会被清空，
   * 如果停掉 rAF，--screenshot 抓到的就是一张黑图。
   * 让 rAF 自然跑一小段虚拟时间，合成器上就有一帧最新画面。
   */
  await sleep(SHOT_SETTLE_MS);
}

async function main() {
  const mode = new URLSearchParams(location.search).get('mode') ?? 'probe';
  try {
    if (mode === 'probe') {
      await runProbe();
    } else {
      await runShot(mode);
    }
  } catch (error) {
    check('探测脚本执行', false, error && error.stack ? error.stack : String(error));
  }
  const target = document.getElementById('verify-result');
  if (target !== null) target.textContent = JSON.stringify(results);
}

await main();
`;

/* -------------------------------------------------------------------------- */
/* 页面装配                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 把产物入口页改成验收页：注入结果容器与探测模块。
 *
 * @param {string} html dist-web/index.html 的内容。
 * @returns {string} verify.html 的内容。
 */
function injectProbe(html) {
  // 结果容器必须保持「无属性」：Chrome --dump-dom 会把 style 属性一并序列化出来，
  // 带属性的 <pre id="verify-result" style="..."> 就匹配不到下面那条正则了。
  //
  // 截图走「画布读回」：探测脚本把主画布缩一半存成 dataURL，塞进这两个 <pre>，
  // Node 侧再解出来存盘。不走 Chrome 的 --screenshot —— 那个开关在虚拟时间
  // + rAF + 软渲染组合下会挂死，而且停掉 rAF 只会截到一张黑图。
  const resultBox =
    '<style>#verify-result { position: absolute; left: -10000px; top: 0; }</style>\n' +
    '<pre id="verify-result"></pre>\n' +
    '<pre id="shot-campfire"></pre>\n' +
    '<pre id="shot-chopping"></pre>';
  const probe = '<script type="module" src="./verify-probe.js"></script>';
  if (html.includes('</body>')) {
    return html.replace('</body>', resultBox + '\n' + probe + '\n</body>');
  }
  return html + '\n' + resultBox + '\n' + probe + '\n';
}

/**
 * 把页面里 <pre id="verify-result"> 的内容反转义回原文。
 *
 * @param {string} text 页面里取到的文本。
 * @returns {string}
 */
function decodeEntities(text) {
  return text
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&amp;/g, '&');
}

/* -------------------------------------------------------------------------- */
/* 主流程                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 确保 dist-web/ 是最新的：直接跑一遍构建脚本。
 *
 * 设 EMBERWOOD_SKIP_BUILD=1 可跳过构建、复用已有产物（调试用）。
 *
 * @returns {Promise<boolean>} 构建是否可用。
 */
async function ensureBuild() {
  if (process.env.EMBERWOOD_SKIP_BUILD === '1') {
    console.log('[verify] 跳过构建（EMBERWOOD_SKIP_BUILD=1），复用现有 dist-web/');
    await syncIndexHtml();
    await copyVendor();
    const entry = path.join(DIST_DIR, 'main.js');
    if (!existsSync(entry)) {
      console.error('[verify] 失败：dist-web/main.js 不存在，先跑 node scripts/build-web.mjs。');
      return false;
    }
    return true;
  }

  console.log('[verify] 构建 dist-web/ …');
  const result = spawnSync('node', [path.join(ROOT, 'scripts', 'build-web.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    console.error('[verify] 构建失败，终止验收。');
    return false;
  }
  return true;
}

async function main() {
  if (!(await ensureBuild())) {
    process.exitCode = 1;
    return;
  }

  await writeFile(path.join(DIST_DIR, 'verify-probe.js'), PROBE_SCRIPT, 'utf8');
  const indexHtml = await readFile(path.join(DIST_DIR, 'index.html'), 'utf8');
  await writeFile(path.join(DIST_DIR, 'verify.html'), injectProbe(indexHtml), 'utf8');

  const chrome = findChrome();
  if (chrome === null) {
    console.error('[verify] 未找到 Chrome 可执行文件，无法验收。');
    process.exitCode = 1;
    return;
  }

  const { server, port } = await startServer(DIST_DIR);
  /* `capture` 参数让入口页开 preserveDrawingBuffer，主画布才读得回像素。 */
  const url = `http://127.0.0.1:${port}/verify.html?capture=1`;
  console.log(`[verify] 无头浏览器打开 ${url}`);

  let html = '';
  try {
    html = await runChromeDumpDom(chrome, url, {
      width: VIEW_WIDTH,
      height: VIEW_HEIGHT,
      virtualTimeMs: VIRTUAL_TIME_MS,
    });
  } finally {
    server.close();
  }

  const match = html.match(/<pre id="verify-result"[^>]*>([\s\S]*?)<\/pre>/);
  if (match === null) {
    console.error('[verify] 失败：页面没有产出验收结果（脚本可能没跑完）。');
    console.error(html.slice(0, 2000));
    process.exitCode = 1;
    return;
  }

  const decoded = decodeEntities(match[1]);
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

  /* --- 证据截图：直接用探测阶段读回的画面 -------------------------------- */
  /*
   * 不用 Chrome 的 --screenshot：那个开关在「虚拟时间 + rAF + 软渲染」组合下
   * 会挂死（实测 >10 分钟无输出），而停掉 rAF 又只会截到一张纯黑图
   * （WebGL 后备缓冲在合成后就被清空了）。
   * 探测脚本已经用 preserveDrawingBuffer 把两帧画面读回成 dataURL，
   * 这里解码落盘即可，顺带保证截图内容与验收时看到的完全一致。
   */
  await mkdir(DOCS_DIR, { recursive: true });
  const shots = [
    { slot: 'shot-campfire', file: 'campfire-app-boot.jpg' },
    { slot: 'shot-chopping', file: 'campfire-app-chopping.jpg' },
  ];
  for (const shot of shots) {
    const found = html.match(new RegExp('<pre id="' + shot.slot + '"[^>]*>([\\s\\S]*?)</pre>'));
    const dataUrl = found === null ? '' : decodeEntities(found[1]).trim();
    if (!dataUrl.startsWith('data:image/')) {
      console.error(`[verify] 截图缺失（docs/${shot.file}）：页面没有回传画面。`);
      continue;
    }
    const base64 = dataUrl.slice(dataUrl.indexOf(',') + 1);
    const bytes = Buffer.from(base64, 'base64');
    await writeFile(path.join(DOCS_DIR, shot.file), bytes);
    console.log(`[verify] 截图：docs/${shot.file}（${(bytes.length / 1024).toFixed(1)} KB）`);
  }

  if (failed > 0) process.exitCode = 1;
}

main().catch((error) => {
  console.error('[verify] 失败：', error);
  process.exitCode = 1;
});
