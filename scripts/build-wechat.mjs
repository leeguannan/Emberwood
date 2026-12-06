/**
 * Emberwood（燃薪）· 微信小游戏真机包构建脚本
 *
 * 用途：把仓库根的 `src/`（TypeScript）打成微信小游戏能直接跑的工程壳。
 * 微信开发者工具不认 TypeScript，也不认 `import './x.ts'` 这种显式扩展名写法，
 * 所以这里做一次「TS → CommonJS」的整包编译，再把运行时依赖与资源补齐。
 *
 * 流程：
 *   1. 清掉上一次的产物（dist / miniprogram_npm / assets / 开放数据域子包副本），
 *      保证可重复执行；
 *   2. 用 TypeScript 编译器把 src/ 编译成 CommonJS，输出到 minigame/dist/
 *      （src/app/x.ts → dist/app/x.js，正好对上 game.js 的 require 路径）；
 *   3. 把 three 打成 miniprogram_npm/three/index.js
 *      —— 这是微信「构建 npm」的手工等价物，让运行时 require('three') 能解析；
 *      上游 three 0.187 的 CommonJS 构建已废弃（只是 require(esm) 的垫片），
 *      故这里额外做一次 ESM→CJS 定式转译；
 *   4. 把仓库根 assets/ 原样复制到 minigame/assets/（音频清单用的是
 *      `assets/audio/...` 相对路径，复制后路径不变）；
 *   5. 把 src/wechat 的编译产物同步到开放数据域子包 openDataContext/wechatlib/
 *      —— 微信规定主域与开放数据域不能互相 require，真机上只能 require 子包内部的文件；
 *   6. 打印产物清单与总体积；
 *   7. 做一次「内核纯净度」自查：扫描 dist 目录下所有 .js 里是否出现
 *      `document.` / `window.` / `eval(` / `new Function(` 这类
 *      微信端不存在（或被审核禁止）的串 —— **只报告，不因此让构建失败**。
 *
 * 用法：
 *   node scripts/build-wechat.mjs
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdir, readdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/* -------------------------------------------------------------------------- */
/* 路径                                                                        */
/* -------------------------------------------------------------------------- */

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MINIGAME_DIR = path.join(ROOT, 'minigame');
const DIST_DIR = path.join(MINIGAME_DIR, 'dist');
const NPM_DIR = path.join(MINIGAME_DIR, 'miniprogram_npm');
const THREE_DST = path.join(NPM_DIR, 'three');
const ASSETS_DST = path.join(MINIGAME_DIR, 'assets');
const ASSETS_SRC = path.join(ROOT, 'assets');
/** 开放数据域子包目录：微信规定它与主域互相隔离，只能 require 自己目录下的文件。 */
const OPEN_DATA_DIR = path.join(MINIGAME_DIR, 'openDataContext');
const OPEN_DATA_LIB = path.join(OPEN_DATA_DIR, 'wechatlib');
const TSC_BIN = path.join(ROOT, 'node_modules', '.bin', 'tsc');
const TSC_JS = path.join(ROOT, 'node_modules', 'typescript', 'bin', 'tsc');
const BUILD_TSCONFIG = path.join(MINIGAME_DIR, 'tsconfig.build.json');

/** 纯净度自查要盯的禁用串。 */
const FORBIDDEN_PATTERNS = [
  { label: 'document.', regex: /\bdocument\s*\./g },
  { label: 'window.', regex: /\bwindow\s*\./g },
  { label: 'eval(', regex: /\beval\s*\(/g },
  { label: 'new Function(', regex: /\bnew\s+Function\s*\(/g },
];

/* -------------------------------------------------------------------------- */
/* 主流程                                                                      */
/* -------------------------------------------------------------------------- */

async function main() {
  step('1/7', '清理旧产物');
  await clean();

  step('2/7', '编译 TypeScript → CommonJS');
  await compileTypeScript();

  step('3/7', '复制 three 到 miniprogram_npm');
  await copyThree();

  step('4/7', '复制 assets 资源');
  await copyAssets();

  step('5/7', '同步开放数据域子包');
  await copyOpenDataLib();

  step('6/7', '产物清单与体积');
  const report = await reportArtifacts();

  step('7/7', '内核纯净度自查');
  const purity = await scanPurity();

  await printSummary(report, purity);
}

/* -------------------------------------------------------------------------- */
/* 1. 清理                                                                     */
/* -------------------------------------------------------------------------- */

/** 清掉上一次构建留下的东西，保证脚本可重复执行。 */
async function clean() {
  for (const dir of [DIST_DIR, NPM_DIR, ASSETS_DST, OPEN_DATA_LIB]) {
    await rm(dir, { recursive: true, force: true });
  }
  log(`   已清理：minigame/dist、minigame/miniprogram_npm、minigame/assets、minigame/openDataContext/wechatlib`);
}

/* -------------------------------------------------------------------------- */
/* 2. 编译                                                                     */
/* -------------------------------------------------------------------------- */

/**
 * 调 tsc 编译微信包。
 *
 * 编译失败必须以非 0 退出——半成品产物比没有产物更危险：
 * 真机跑起来才发现缺模块，排查成本远高于构建期就红。
 */
async function compileTypeScript() {
  if (!existsSync(BUILD_TSCONFIG)) {
    fail(`找不到 ${path.relative(ROOT, BUILD_TSCONFIG)}`);
  }

  const args = ['-p', BUILD_TSCONFIG];
  let result;
  if (existsSync(TSC_BIN)) {
    result = spawnSync(TSC_BIN, args, { cwd: ROOT, stdio: 'inherit' });
  } else if (existsSync(TSC_JS)) {
    // .bin 缺失时的兜底：直接用 Node 跑 typescript 的 CLI。
    result = spawnSync(process.execPath, [TSC_JS, ...args], { cwd: ROOT, stdio: 'inherit' });
  } else {
    fail('找不到 TypeScript 编译器（node_modules/.bin/tsc）。请先在仓库根安装依赖。');
    return;
  }

  if (result.error) {
    fail(`调用 tsc 失败：${result.error.message}`);
  }
  if (result.status !== 0) {
    fail(`tsc 编译失败（退出码 ${result.status}）。产物未生成，请修正类型错误后重试。`);
  }
  await writeDistPackageJson();
  log(`   tsc 编译通过 → ${path.relative(ROOT, DIST_DIR)}`);
}

/**
 * 在 dist/ 里发一份 package.json，把产物钉死为 CommonJS。
 *
 * 起因：minigame/package.json 声明了 "type": "module"（那是给 pnpm / 微信「构建 npm」
 * 看的），Node 会顺着它把 dist/*.js 当成 ESM，于是 `exports is not defined`。
 * 微信运行时本身不认 package.json，但让产物在 Node 侧也能被 require，
 * 才能对 require 路径做真刀真枪的验证。
 */
async function writeDistPackageJson() {
  await writeFile(
    path.join(DIST_DIR, 'package.json'),
    `${JSON.stringify({ type: 'commonjs' }, null, 2)}\n`,
    'utf8',
  );
}

/* -------------------------------------------------------------------------- */
/* 3. three                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 把 three 放进 miniprogram_npm/。
 *
 * 微信「构建 npm」会把每个依赖打成 `miniprogram_npm/<pkg>/index.js`，
 * 运行时 `require('<pkg>')` 就去那里找。这里手工做等价的事：
 *
 *   miniprogram_npm/three/package.json  入口声明（main → ./index.js）
 *   miniprogram_npm/three/index.js      CommonJS 产物（three.core.js + three.module.js 合并）
 *
 * **为什么不能直接复制 three 自带的 build/three.cjs**：
 * three 0.187 起把 CommonJS 构建标记为废弃，build/three.cjs 只有 631 字节，
 * 内容是 `module.exports = require('./three.module.js')` —— 它依赖 Node 的
 * require(esm) 能力，而微信小游戏运行时只认 CommonJS，直接 require 一个
 * 带 export 语法的 ESM 文件会在真机上抛 SyntaxError。
 * 所以这里把上游的两个 ESM 文件做一次**定式转译**，合并成单个 CommonJS 产物：
 *
 *   three.core.js    顶层声明 + 末尾一条 export { ... }
 *   three.module.js  顶部一条 import { ... } from './three.core.js'，
 *                    一条 export { ... } from './three.core.js'，末尾一条 export { ... }
 *
 * 转译办法：core 整体包一层作用域并返回其导出表；module 再包一层作用域，
 * 把 import 名单从 core 的导出表里解构出来，然后返回自己的导出表；
 * 最后 module.exports = re-export 表 + module 本地表。
 *
 * **只带运行时需要的这一份**：three 整包还带 src/ 与 examples/jsm/，
 * 体积远超标（小游戏主包上限 4MB），而本项目只用核心 three。
 */
async function copyThree() {
  const threeSrc = resolveThreePackageDir();
  const buildDir = path.join(threeSrc, 'build');
  const coreSrc = path.join(buildDir, 'three.core.js');
  const moduleSrc = path.join(buildDir, 'three.module.js');

  if (!existsSync(coreSrc) || !existsSync(moduleSrc)) {
    fail(
      `找不到 ${path.relative(ROOT, coreSrc)} / ${path.relative(ROOT, moduleSrc)}。\n` +
        '   当前 three 版本没有这套「core + module」拆分，无法做 ESM→CJS 转译。',
    );
    return;
  }

  const pkg = JSON.parse(await readFile(path.join(threeSrc, 'package.json'), 'utf8'));
  const bundle = bundleThreeAsCommonJs(
    await readFile(coreSrc, 'utf8'),
    await readFile(moduleSrc, 'utf8'),
  );

  await mkdir(THREE_DST, { recursive: true });
  await writeFile(path.join(THREE_DST, 'index.js'), bundle, 'utf8');
  await writeFile(
    path.join(THREE_DST, 'package.json'),
    `${JSON.stringify(
      {
        name: 'three',
        version: pkg.version,
        description: 'three.js —— miniprogram_npm 构建产物（ESM 源码转译出的 CommonJS 单文件）',
        main: './index.js',
        miniprogram: './index.js',
      },
      null,
      2,
    )}\n`,
    'utf8',
  );

  log(
    `   three ${pkg.version} → ${path.relative(ROOT, THREE_DST)}` +
      `（ESM→CJS 转译，${formatBytes(Buffer.byteLength(bundle))}）`,
  );
  verifyThreeBundle(path.join(THREE_DST, 'index.js'));
}

/**
 * 真的把转译产物 load 一次，确认它能在 CommonJS 环境下跑起来。
 *
 * 这一步是「定式转译」的安全网：只要上游 three 改了导出结构，
 * 转译出来的文件就可能语法错误或缺导出，在这里能第一时间炸出来，
 * 而不是等到真机上白屏。
 */
function verifyThreeBundle(entry) {
  try {
    const scoped = createRequire(entry);
    const mod = scoped(entry);
    const count = Object.keys(mod).length;
    if (typeof mod.WebGLRenderer !== 'function' || typeof mod.REVISION !== 'string') {
      fail(`three 转译产物缺少关键导出（WebGLRenderer / REVISION），产物不可用：${entry}`);
    }
    log(`     ✓ 转译产物自检通过：导出 ${count} 项，REVISION=${mod.REVISION}`);
  } catch (error) {
    fail(`three 转译产物无法在 CommonJS 下加载：${error.message}`);
  }
}

/** 找到 three 包目录：优先用 minigame/ 自己的依赖，退回仓库根的依赖。 */
function resolveThreePackageDir() {
  const candidates = [
    path.join(MINIGAME_DIR, 'node_modules', 'three'),
    path.join(ROOT, 'node_modules', 'three'),
  ];
  for (const dir of candidates) {
    if (existsSync(path.join(dir, 'package.json'))) {
      return dir;
    }
  }
  fail('找不到 three 包（minigame/node_modules/three 或 node_modules/three）。请先安装依赖。');
  return candidates[0];
}

/** 解析 `export { a, b }` / `export { a } from './x'` 里的名字表。 */
function parseExportNames(source) {
  return source
    .split(',')
    .map((item) => item.trim())
    .filter(Boolean);
}

/**
 * 把 three 的两个 ESM 文件合并成一个 CommonJS 单文件。
 *
 * 结构假设（three 0.187 实测）：
 *   - three.core.js    只有末尾一条 `export { ... };`
 *   - three.module.js  顶部一条 `import { ... } from './three.core.js';`、
 *                      一条 `export { ... } from './three.core.js';`、
 *                      末尾一条 `export { ... };`
 * 一旦上游改了结构，这里会直接抛错，而不是产出半成品。
 */
function bundleThreeAsCommonJs(coreSource, moduleSource) {
  for (const [tag, source] of [
    ['three.core.js', coreSource],
    ['three.module.js', moduleSource],
  ]) {
    const stray = source
      .split('\n')
      .filter((line) => /^\s*(export\s+(const|let|var|function|class|default)|import\s+[^'{])/.test(line));
    if (stray.length > 0) {
      fail(
        `${tag} 出现了本转译器不认识的 ESM 语法，无法安全合并：\n   ${stray.slice(0, 3).join('\n   ')}`,
      );
    }
  }

  const coreExportMatch = coreSource.match(/^export \{([^}]*)\};\s*$/m);
  if (!coreExportMatch) {
    fail('three.core.js 里找不到末尾的 `export { ... };`，无法做 ESM→CJS 转译。');
  }
  const coreNames = parseExportNames(coreExportMatch[1]);
  const coreBody = coreSource.replace(/^export \{[^}]*\};\s*$/m, '');

  const importMatch = moduleSource.match(/^import \{([^}]*)\} from '\.\/three\.core\.js';\s*$/m);
  const reExportMatch = moduleSource.match(/^export \{([^}]*)\} from '\.\/three\.core\.js';\s*$/m);
  const finalExportMatch = moduleSource.match(/^export \{([^}]*)\};\s*$/m);
  if (!importMatch || !reExportMatch || !finalExportMatch) {
    fail('three.module.js 的 ESM 语句形态与预期不符（import / export-from / export 各一条），无法安全合并。');
  }
  const importedNames = parseExportNames(importMatch[1]);
  const reExportNames = parseExportNames(reExportMatch[1]);
  const finalNames = parseExportNames(finalExportMatch[1]);
  const moduleBody = moduleSource
    .replace(/^import \{[^}]*\} from '\.\/three\.core\.js';\s*$/m, '')
    .replace(/^export \{[^}]*\} from '\.\/three\.core\.js';\s*$/m, '')
    .replace(/^export \{[^}]*\};\s*$/m, '');

  const coreTable = coreNames.map((name) => `      ${name}: ${name},`).join('\n');
  const importTable = importedNames.map((name) => `      ${name},`).join('\n');
  const finalTable = finalNames.map((name) => `      ${name}: ${name},`).join('\n');
  const reExportTable = reExportNames.map((name) => `    ${name}: __three_core.${name},`).join('\n');

  return `/**
 * three.js —— CommonJS 运行时代码（由 three.core.js + three.module.js 合并转译而来）。
 *
 * 上游 three 已废弃 CommonJS 构建（build/three.cjs 仅是 require(esm) 的垫片），
 * 而微信小游戏运行时只认 CommonJS，故在此把两个 ESM 文件合并成单文件产物。
 * 由 scripts/build-wechat.mjs 自动生成，请勿手工修改。
 */
(function (root, factory) {
  var __three = factory();
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = __three;
  } else {
    root.THREE = __three;
  }
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  var __three_core = (function () {
${coreBody}
    return {
${coreTable}
    };
  })();

  var __three_module = (function () {
    var {
${importTable}
    } = __three_core;
${moduleBody}
    return {
${finalTable}
    };
  })();

  var __exports = {
${reExportTable}
  };
  for (var __key in __three_module) {
    __exports[__key] = __three_module[__key];
  }
  return __exports;
});
`;
}

/* 4. assets                                                                   */
/* -------------------------------------------------------------------------- */

/** 复制音频等资源。清单里写的是 `assets/audio/...`，复制到 minigame/assets/ 后路径不变。 */
async function copyAssets() {
  if (!existsSync(ASSETS_SRC)) {
    log('   仓库根没有 assets/，跳过资源复制');
    return;
  }
  await mkdir(MINIGAME_DIR, { recursive: true });
  await cp(ASSETS_SRC, ASSETS_DST, { recursive: true });
  log(`   assets → ${path.relative(ROOT, ASSETS_DST)}`);
}

/* --------------------------------------------------------------------------
   5. 开放数据域子包
   ------------------------------------------------------------------------ */

/**
 * 把 src/wechat 的编译产物同步到开放数据域子包里。
 *
 * **为什么需要这一步**：微信官方文档明确写着「开放数据域是一个封闭、独立的
 * JavaScript 作用域」，且「主域和开放数据域中的代码不能相互 require」——
 * 开放数据域的 index.js 里不能 `require('../../lib/render.js')`。
 * 所以 `openDataContext/index.js` 直接 require 主域的 `../dist/wechat/**` 在真机上
 * 必然失败（开发者工具宽松，真机严格）。
 *
 * 做法：把 dist/wechat/ 整目录复制到 openDataContext/wechatlib/。
 * src/wechat 内部的依赖全是同目录相对引用（constants / rankModel / cloudStorage /
 * rankLayout / rankPainter / platform / openDataDomain），复制过去后相对路径原样成立，
 * 整个子包不依赖主域、不依赖 three。
 */
async function copyOpenDataLib() {
  const srcDir = path.join(DIST_DIR, 'wechat');
  if (!existsSync(srcDir)) {
    fail(`找不到 ${path.relative(ROOT, srcDir)}：开放数据域没有可同步的编译产物。`);
    return;
  }

  await mkdir(OPEN_DATA_LIB, { recursive: true });
  await cp(srcDir, OPEN_DATA_LIB, { recursive: true });

  // 和 dist/ 一样，给子包也钉一份 CommonJS 声明：
  // minigame/package.json 声明的是 "type": "module"（给 pnpm / 微信「构建 npm」看的），
  // Node 会顺着它把 minigame/ 下的 .js 当 ESM，于是子包里的 require 会炸。
  // 微信运行时本身不认 package.json，这纯粹是为了让产物在 Node 侧也能被真实验证。
  await writeFile(
    path.join(OPEN_DATA_DIR, 'package.json'),
    `${JSON.stringify({ type: 'commonjs' }, null, 2)}\n`,
    'utf8',
  );

  // 安全网：子包里的每个 require 都必须留在子包内部，否则真机上会加载失败。
  const files = (await listFiles(OPEN_DATA_LIB)).filter((rel) => rel.endsWith('.js'));
  const outside = [];
  for (const rel of files) {
    const text = await readFile(path.join(OPEN_DATA_LIB, rel), 'utf8');
    for (const match of text.matchAll(/require\(\s*["']([^"']+)["']\s*\)/g)) {
      const request = match[1];
      if (!request.startsWith('.')) {
        outside.push(`${rel} → ${request}（第三方包）`);
        continue;
      }
      const resolved = path.resolve(path.dirname(path.join(OPEN_DATA_LIB, rel)), request);
      if (!resolved.startsWith(OPEN_DATA_LIB)) {
        outside.push(`${rel} → ${request}（越出开放数据域）`);
      }
    }
  }
  if (outside.length > 0) {
    fail(
      '开放数据域子包里出现了指向子包之外的 require，真机上会加载失败：\n     - ' +
        outside.join('\n     - '),
    );
  }

  log(
    `   ${path.relative(ROOT, OPEN_DATA_LIB)}：${files.length} 个文件` +
      `（开放数据域与主域互相隔离，这里放的是主域编译产物的同源副本）`,
  );
}

/* -------------------------------------------------------------------------- */
/* 5. 产物清单                                                                 */
/* -------------------------------------------------------------------------- */

/** 递归列出目录下的所有文件（相对路径，按字典序）。 */
async function listFiles(dir, base = dir) {
  if (!existsSync(dir)) {
    return [];
  }
  const entries = await readdir(dir, { withFileTypes: true });
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      out.push(...(await listFiles(full, base)));
    } else if (entry.isFile()) {
      out.push(path.relative(base, full));
    }
  }
  return out.sort();
}

/** 求一组文件的总体积（字节）。 */
async function totalSize(dir) {
  const files = await listFiles(dir);
  let total = 0;
  for (const rel of files) {
    total += (await stat(path.join(dir, rel))).size;
  }
  return { total, count: files.length, files };
}

/** 打印产物清单与总体积。 */
async function reportArtifacts() {
  const dist = await totalSize(DIST_DIR);
  const npm = await totalSize(NPM_DIR);
  const assets = await totalSize(ASSETS_DST);
  const openData = await totalSize(OPEN_DATA_LIB);

  const sections = [
    { title: 'minigame/dist（编译产物）', dir: DIST_DIR, data: dist },
    { title: 'minigame/miniprogram_npm（运行时依赖）', dir: NPM_DIR, data: npm },
    { title: 'minigame/assets（音频资源）', dir: ASSETS_DST, data: assets },
    { title: 'minigame/openDataContext/wechatlib（开放数据域子包副本）', dir: OPEN_DATA_LIB, data: openData },
  ];

  for (const section of sections) {
    log(`   ${section.title}：${section.data.count} 个文件，${formatBytes(section.data.total)}`);
    for (const rel of section.data.files) {
      const size = (await stat(path.join(section.dir, rel))).size;
      log(`     - ${rel}（${formatBytes(size)}）`);
    }
  }

  const total = dist.total + npm.total + assets.total + openData.total;
  log(`   合计：${formatBytes(total)}`);

  return { dist, npm, assets, openData, total };
}

/* -------------------------------------------------------------------------- */
/* 6. 纯净度自查                                                               */
/* -------------------------------------------------------------------------- */

/**
 * 扫描 dist 目录下所有 .js 里的禁用串。
 *
 * 微信小游戏运行在无 DOM 的 JS 引擎里，`document.` / `window.` 一定是死代码
 * （多半是浏览器兜底分支）；`eval(` / `new Function(` 则是审核禁止的动态执行。
 * 这里**只报告**：命中不等于出错——`typeof window !== 'undefined'` 这种守卫写法
 * 在微信端是安全的，需要人读一眼上下文再下结论。
 */
async function scanPurity() {
  const files = (await listFiles(DIST_DIR)).filter((rel) => rel.endsWith('.js'));
  const hits = [];

  for (const rel of files) {
    const text = await readFile(path.join(DIST_DIR, rel), 'utf8');
    const lines = text.split('\n');
    lines.forEach((line, index) => {
      for (const { label, regex } of FORBIDDEN_PATTERNS) {
        regex.lastIndex = 0;
        if (regex.test(line)) {
          hits.push({ file: rel, line: index + 1, label, text: line.trim() });
        }
      }
    });
  }

  log(`   扫描 ${files.length} 个产物文件，命中 ${hits.length} 处`);
  for (const hit of hits) {
    log(`     ! ${hit.file}:${hit.line}  [${hit.label}]  ${truncate(hit.text, 96)}`);
  }
  if (hits.length === 0) {
    log('     干净：没有出现 document. / window. / eval( / new Function(');
  }

  return { files: files.length, hits };
}

/* -------------------------------------------------------------------------- */
/* 汇总                                                                        */
/* -------------------------------------------------------------------------- */

/** 打印收尾摘要（含产物路径的自检结果）。 */
async function printSummary(report, purity) {
  const expected = [
    { rel: 'dist/app/wechatBoot.js', desc: '主域启动入口（game.js require 的目标）' },
    { rel: 'dist/wechat/openDataDomain.js', desc: '开放数据域入口（openDataContext/index.js require 的目标）' },
  ];

  log('');
  log('   关键产物自检：');
  let missing = 0;
  for (const item of expected) {
    const full = path.join(MINIGAME_DIR, item.rel);
    const ok = existsSync(full);
    if (!ok) {
      missing += 1;
    }
    log(`     ${ok ? '✓' : '✗'} ${item.rel} —— ${item.desc}`);
  }
  if (missing > 0) {
    log('');
    log(`   注意：有 ${missing} 个关键产物缺失。`);
    log('   · dist/app/wechatBoot.js 依赖 src/app/wechatBoot.ts 存在（由上层契约提供）；');
    log('   · 缺失时 game.js 的 require 会在真机上抛错，务必补齐后再打包。');
  }

  log('');
  log('   require 解析自检（用 Node 真的解析一遍）：');
  const resolutions = [
    { from: path.join(MINIGAME_DIR, 'game.js'), request: './dist/app/wechatBoot.js', desc: "game.js → require('./dist/app/wechatBoot.js')" },
    { from: path.join(MINIGAME_DIR, 'openDataContext', 'index.js'), request: '../dist/wechat/openDataDomain.js', desc: "openDataContext/index.js → require('../dist/wechat/openDataDomain.js')" },
    { from: path.join(MINIGAME_DIR, 'openDataContext', 'index.js'), request: './wechatlib/openDataDomain.js', desc: "openDataContext/index.js → require('./wechatlib/openDataDomain.js')（真机路径）" },
    { from: path.join(DIST_DIR, 'app', 'wechatBoot.js'), request: 'three', desc: "dist 内 → require('three')" },
  ];
  for (const item of resolutions) {
    try {
      const scoped = createRequire(item.from);
      const resolved = scoped.resolve(item.request);
      log(`     ✓ ${item.desc} → ${path.relative(ROOT, resolved)}`);
    } catch (error) {
      log(`     ✗ ${item.desc} → 解析失败：${error.code ?? error.message}`);
    }
  }

  log('');
  log(`   纯净度自查：${purity.files} 个文件 / ${purity.hits.length} 处命中（详见 minigame/README.md）`);
  log(`   总体积：${formatBytes(report.total)}`);
}

/* -------------------------------------------------------------------------- */
/* 工具                                                                        */
/* -------------------------------------------------------------------------- */

/** 打印带步骤编号的标题。 */
function step(index, title) {
  log(`[${index}] ${title}`);
}

/** 打印一行普通日志。 */
function log(message) {
  process.stdout.write(`${message}\n`);
}

/** 打印一行错误日志并以非 0 退出码结束脚本。 */
function fail(message) {
  process.stderr.write(`构建失败：${message}\n`);
  process.exit(1);
}

/** 字节数转人类可读体积。 */
function formatBytes(bytes) {
  if (bytes < 1024) {
    return `${bytes} B`;
  }
  if (bytes < 1024 * 1024) {
    return `${(bytes / 1024).toFixed(1)} KB`;
  }
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

/** 截断过长的行。 */
function truncate(text, max) {
  return text.length <= max ? text : `${text.slice(0, max - 1)}…`;
}

await main();
