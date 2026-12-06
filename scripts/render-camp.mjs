/**
 * Emberwood（燃薪）· 篝火营地无头取景脚本
 *
 * 用途：仓库里没有打包链路（`minigame/` 只有依赖声明），所以「画面到底长什么样」
 * 一直只能靠人肉回忆。这个脚本把 `src/scene` 与 `src/game` 的 TypeScript
 * 现场转译成浏览器可加载的 ES Module，再用本机 Chrome 的无头 SwiftShader
 * 截一张图，作为视觉验收的客观证据。
 *
 * 流程：
 *   1. 用 TypeScript 编译器 API 转译 `src` 下的 TypeScript（跳过 `*.test.ts`）；
 *   2. 把编译产物里的 `./x.ts` 导入改写成 `./x.js`；
 *   3. 生成 `index.html`（import map 指向 `node_modules/three`）；
 *   4. 起一个本地静态服务器，让 Chrome 以 `--screenshot` 截屏。
 *
 * 用法：
 *   node scripts/render-camp.mjs [--out docs/campfire-scene.png] [--scene camp] [--stage 3] [--wait 6000]
 *
 * 参数：
 *   --out    截图输出路径（默认 docs/campfire-scene.png）
 *   --scene  取景场景：camp（篝火营地，默认）或 chopping（劈柴页）
 *   --stage  木屋阶段 0..3（默认 3，把三阶都立起来看整体效果）
 *   --wait   渲染等待毫秒（默认 6000）
 *   --size   窗口尺寸，默认 1440x810
 *   --url    只输出截图路径、不截图（调试用）
 */

import { mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  findChrome,
  runChromeScreenshot,
  startServer,
  transpileSources,
} from './lib/headless.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const OUT_DIR = path.join(ROOT, '.tmp', 'render');
// 静态根就是转译产物目录：index.html 与 src/ 同级，node_modules 以软链方式挂进来。
const SERVE_ROOT = OUT_DIR;

/* -------------------------------------------------------------------------- */
/* 参数解析                                                                    */
/* -------------------------------------------------------------------------- */

function parseArgs(argv) {
  const args = {
    out: 'docs/campfire-scene.png',
    stage: 3,
    scene: 'camp',
    fox: false,
    zen: false,
    wait: 6000,
    width: 1440,
    height: 810,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const flag = argv[i];
    const value = argv[i + 1];
    if (flag === '--out') {
      args.out = String(value);
      i += 1;
    } else if (flag === '--stage') {
      args.stage = Number(value);
      i += 1;
    } else if (flag === '--scene') {
      args.scene = String(value) === 'chopping' ? 'chopping' : 'camp';
      i += 1;
    } else if (flag === '--fox') {
      args.fox = true;
    } else if (flag === '--zen') {
      args.zen = true;
    } else if (flag === '--wait') {
      args.wait = Number(value);
      i += 1;
    } else if (flag === '--size') {
      const [w, h] = String(value).split('x');
      args.width = Number(w);
      args.height = Number(h);
      i += 1;
    }
  }
  return args;
}

const args = parseArgs(process.argv.slice(2));

/* -------------------------------------------------------------------------- */
/* 1. 转译                                                                     */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* 2. 生成入口页                                                               */
/* -------------------------------------------------------------------------- */

const HTML_TEMPLATE = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="utf-8" />
<title>Emberwood · 篝火营地取景</title>
<style>
  /* 画布必须按「截图尺寸」铺满，不能用 100vh：
     无头 Chrome 的布局视口比 --window-size 矮一截（工具栏高度），
     100vh 撑不满就会在截图底部留下一条纯黑遮幅。 */
  html, body { margin: 0; padding: 0; background: #0b0d0c; overflow: hidden; width: __WIDTH__px; height: __HEIGHT__px; }
  #stage { position: relative; width: __WIDTH__px; height: __HEIGHT__px; }
  canvas { display: block; }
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
<script type="module">
import { createCampfireScene } from './src/scene/CampfireScene.js';
import { createChoppingScene } from './src/scene/ChoppingScene.js';
import { createCampState, setZenMode } from './src/game/camp/campState.js';

const SCENE = '__SCENE__';
const STAGE = __STAGE__;
const SHOW_FOX = __SHOW_FOX__;
const ZEN = __ZEN__;

const container = document.getElementById('stage');
const canvas = document.createElement('canvas');
container.appendChild(canvas);

// 出错就把栈打到页面上：黑图比没有报错更让人费解。
function showError(error) {
  const text = error && error.stack ? error.stack : String(error);
  document.body.innerHTML = '<pre style="color:#ff6b6b;font:16px/1.5 monospace;padding:24px;white-space:pre-wrap">'
    + text.replace(/[<>&]/g, (ch) => ({ '<': '&lt;', '>': '&gt;', '&': '&amp;' }[ch]))
    + '</pre>';
}
window.addEventListener('error', (event) => showError(event.error ?? event.message));
window.addEventListener('unhandledrejection', (event) => showError(event.reason));

const state = createCampState({
  fireRatio: 0.82,
  timber: 100,
  cabinStage: STAGE,
  woodStack: 9,
});
if (SHOW_FOX) {
  state.fox = {
    present: true,
    remainingSec: 60,
    petted: false,
    gift: null,
  };
}
setZenMode(state, ZEN);

let scene;
if (SCENE === 'chopping') {
  scene = createChoppingScene({ canvas, container, camp: state });
} else {
  scene = createCampfireScene({
    canvas,
    container,
    camp: state,
    initialStoredWood: 9,
  });
}

let frames = 0;
function tick() {
  try {
    frames += 1;
    scene.update(1 / 60);
  } catch (error) {
    showError(error);
    window.__RENDER_DONE__ = true;
    return;
  }
  if (frames < 240) requestAnimationFrame(tick);
  else window.__RENDER_DONE__ = true;
}
tick();
</script>
</body>
</html>
`;

/* -------------------------------------------------------------------------- */
/* 3. 静态服务器 + 无头截图                                                    */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* 主流程                                                                      */
/* -------------------------------------------------------------------------- */

async function main() {
  await rm(OUT_DIR, { recursive: true, force: true });
  await mkdir(OUT_DIR, { recursive: true });

  const count = await transpileSources({ root: ROOT, outDir: OUT_DIR });
  console.log(`[render] 已转译 ${count} 个 TypeScript 模块`);

  await writeFile(
    path.join(OUT_DIR, 'index.html'),
    HTML_TEMPLATE
      .replace('__STAGE__', String(args.stage))
      .replace('__SCENE__', args.scene)
      .replace('__SHOW_FOX__', String(args.fox))
      .replace('__ZEN__', String(args.zen))
      // 注意用全局替换：__WIDTH__ / __HEIGHT__ 在样式里各出现两次
      // （html/body 与 #stage），只替换第一次会让 #stage 拿到非法声明。
      .replace(/__WIDTH__/g, String(args.width))
      .replace(/__HEIGHT__/g, String(args.height)),
    'utf8',
  );

  // node_modules 需要在同一静态根下可访问：把它软链到转译产物目录里。
  const nodeModulesLink = path.join(SERVE_ROOT, 'node_modules');
  if (!existsSync(nodeModulesLink)) {
    await symlink(path.join(ROOT, 'node_modules'), nodeModulesLink, 'dir');
  }

  const { server, port } = await startServer(SERVE_ROOT);
  const url = `http://127.0.0.1:${port}/index.html`;
  console.log(`[render] 临时站点：${url}`);

  const chrome = findChrome();
  if (chrome === null) {
    server.close();
    throw new Error('未找到 Chrome 可执行文件，无法取景。');
  }

  const outPath = path.resolve(ROOT, args.out);
  await mkdir(path.dirname(outPath), { recursive: true });

  try {
    await runChromeScreenshot(chrome, url, outPath, {
      width: args.width,
      height: args.height,
      waitMs: args.wait,
    });
  } finally {
    server.close();
  }

  console.log(`[render] 截图已输出：${path.relative(ROOT, outPath)}`);
}

main().catch((error) => {
  console.error('[render] 失败：', error);
  process.exitCode = 1;
});
