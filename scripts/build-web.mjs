/**
 * 燃薪 Emberwood · 浏览器试玩包构建
 *
 * 用途：把 TypeScript 源码编译成浏览器可直接加载的 ES Module 产物，
 * 拼出一个自带 three.js 的静态站点目录 `dist-web/`，
 * 之后用任意静态服务器（或直接 `node scripts/dev-web.mjs`）就能在浏览器里试玩。
 *
 * 产物结构：
 *   dist-web/
 *     index.html            —— 从仓库根 index.html 复制并改写路径后的入口页
 *     main.js               —— src/main.ts 编译产物（浏览器入口）
 *     app/ scene/ game/ …   —— 其余编译产物
 *     vendor/three/build/   —— three.module.js + three.core.js
 *     vendor/three/examples/jsm/ —— three 的 examples 模块（按需引入）
 *
 * 用法：
 *   node scripts/build-web.mjs
 *
 * 说明：整个构建链只依赖 `tsc` + Node 内置模块，不引入任何新的 npm 依赖。
 * tsc 一律走仓库本地的安装（node_modules/.bin/tsc，启动器崩了自动换
 * node_modules/typescript/bin/tsc），不依赖 pnpm / npm 等包管理器命令，
 * 因此在只装了 Node 的环境里也能构建。
 */

import { cp, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

import { runTypeScriptCompiler } from './lib/tsc-runner.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** 编译产物目录。 */
export const DIST_DIR = path.join(ROOT, 'dist-web');

/** three 依赖在仓库里的位置（仓库只允许 three / typescript / @types/*）。 */
const THREE_DIR = path.join(ROOT, 'node_modules', 'three');

/**
 * 构建期的路径替换规则。
 *
 * 开发态的 index.html 指向仓库里的 `node_modules` 与 `dist-web/`，
 * 产物里必须改成产物内部的相对路径，否则拷走 `dist-web/` 就打不开。
 */
export const PATH_REPLACEMENTS = [
  { from: './dist-web/main.js', to: './main.js' },
  { from: '/node_modules/three/', to: './vendor/three/' },
];

/* -------------------------------------------------------------------------- */
/* 编译                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 调用 tsc 编译浏览器产物。
 *
 * 用 spawnSync 透传退出码：编译不过就直接非 0 退出，
 * 不允许产出「半成品」dist-web 骗过后续验收。
 *
 * tsc 的启动方式由 `scripts/lib/tsc-runner.mjs` 统一处理：优先
 * `node_modules/.bin/tsc`，启动器本身崩了就自动换
 * `node + node_modules/typescript/bin/tsc` —— 全程不依赖 pnpm / npm 等包管理器命令，
 * 因此在只装了 Node 的环境里也能构建。
 *
 * @param {{ silent?: boolean }} [options] silent 时不打印 tsc 的标准输出（供 dev 模式使用）。
 * @returns {number} tsc 的退出码。
 */
export function compileWeb(options = {}) {
  const args = ['-p', 'tsconfig.web.json'];
  const result = runTypeScriptCompiler({ root: ROOT, args });

  if (!result.ok) {
    if (options.silent !== true) {
      if (result.stdout) process.stdout.write(result.stdout);
      if (result.stderr) process.stderr.write(result.stderr);
    }
    throw new Error(
      `tsc 编译失败（退出码 ${String(result.status)}，启动方式：${result.launcher}）。`,
    );
  }
  return result.status ?? 0;
}

/* -------------------------------------------------------------------------- */
/* index.html 改写                                                            */
/* -------------------------------------------------------------------------- */

/**
 * 把仓库根的 index.html 复制进 dist-web/ 并改写其中的模块路径。
 *
 * 任何一条替换规则没命中都直接报错：说明 index.html 的写法变了，
 * 产物会指向不存在的路径，宁可构建失败也不要静默产出坏包。
 *
 * @returns {Promise<string>} 写入的 HTML 文本。
 */
export async function syncIndexHtml() {
  const source = await readFile(path.join(ROOT, 'index.html'), 'utf8');
  let html = source;
  for (const rule of PATH_REPLACEMENTS) {
    if (!html.includes(rule.from)) {
      throw new Error(`index.html 里找不到待替换的片段：${rule.from}`);
    }
    html = html.split(rule.from).join(rule.to);
  }
  await mkdir(DIST_DIR, { recursive: true });
  await writeFile(path.join(DIST_DIR, 'index.html'), html, 'utf8');
  return html;
}

/* -------------------------------------------------------------------------- */
/* three 依赖搬运                                                              */
/* -------------------------------------------------------------------------- */

/**
 * 把 three 拷进产物，让 dist-web/ 自带依赖、不依赖仓库根的 node_modules。
 *
 * 注意：`three.module.js` 是从同目录的 `three.core.js` 导入的，
 * 只拷 three.module.js 会在浏览器里直接报模块找不到，所以两个都要拷。
 *
 * @returns {Promise<void>}
 */
export async function copyVendor() {
  const vendorRoot = path.join(DIST_DIR, 'vendor', 'three');
  const buildDir = path.join(vendorRoot, 'build');
  await mkdir(buildDir, { recursive: true });

  for (const file of ['three.module.js', 'three.core.js']) {
    await cp(path.join(THREE_DIR, 'build', file), path.join(buildDir, file));
  }

  const jsmSrc = path.join(THREE_DIR, 'examples', 'jsm');
  const jsmDst = path.join(vendorRoot, 'examples', 'jsm');
  await cp(jsmSrc, jsmDst, { recursive: true });
}

/* -------------------------------------------------------------------------- */
/* 产物清单                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 统计目录下的文件数与总体积。
 *
 * @param {string} dir 目录。
 * @returns {Promise<{ files: number, bytes: number }>}
 */
async function measure(dir) {
  let files = 0;
  let bytes = 0;
  const entries = await readdir(dir, { withFileTypes: true });
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      const sub = await measure(full);
      files += sub.files;
      bytes += sub.bytes;
    } else {
      files += 1;
      bytes += (await stat(full)).size;
    }
  }
  return { files, bytes };
}

/**
 * 打印产物清单与总体积。
 *
 * @returns {Promise<void>}
 */
export async function reportArtifacts() {
  const top = await readdir(DIST_DIR, { withFileTypes: true });
  console.log('[build] 产物清单：');
  for (const entry of top.sort((a, b) => a.name.localeCompare(b.name))) {
    const full = path.join(DIST_DIR, entry.name);
    if (entry.isDirectory()) {
      const sub = await measure(full);
      console.log(
        `  ${entry.name}/  ${sub.files} 个文件  ${(sub.bytes / 1024 / 1024).toFixed(2)} MB`,
      );
    } else {
      const size = (await stat(full)).size;
      console.log(`  ${entry.name}  ${(size / 1024).toFixed(1)} KB`);
    }
  }
  const total = await measure(DIST_DIR);
  console.log(
    `[build] 合计 ${total.files} 个文件，${(total.bytes / 1024 / 1024).toFixed(2)} MB → ${path.relative(ROOT, DIST_DIR)}/`,
  );
}

/* -------------------------------------------------------------------------- */
/* 主流程                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 完整构建：清空 → 编译 → 改写入口页 → 搬运 three → 打印清单。
 *
 * @returns {Promise<void>}
 */
export async function buildWeb() {
  await rm(DIST_DIR, { recursive: true, force: true });
  await mkdir(DIST_DIR, { recursive: true });

  console.log('[build] tsc 编译中（tsconfig.web.json）…');
  compileWeb();
  console.log('[build] 编译完成。');

  await syncIndexHtml();
  console.log('[build] index.html 已改写为产物内相对路径。');

  await copyVendor();
  console.log('[build] three 已复制到 dist-web/vendor/three/。');

  await reportArtifacts();
}

async function main() {
  try {
    await buildWeb();
  } catch (error) {
    console.error('[build] 失败：', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}

if (process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
