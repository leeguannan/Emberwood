/**
 * Emberwood（燃薪）· TypeScript 编译器启动器
 *
 * 两个构建脚本（`scripts/build-web.mjs` / `scripts/build-wechat.mjs`）都要调
 * `tsc`，但「怎么找到并启动 tsc」这件事如果各写一份，两边的结论就会对不上，
 * 所以抽到这里共用。
 *
 * ## 为什么不能直接 spawn `node_modules/.bin/tsc`
 *
 * 实测（macOS，pnpm 安装）：
 *
 *   - `node_modules/.bin/tsc` 是包管理器生成的 **shell wrapper**，内部要用
 *     `sed` / `dirname` / `uname` 拼出真实路径，再 `exec node` 去跑
 *     `../typescript/bin/tsc`。在 PATH 精简的机器上（只装了 Node、没装 coreutils
 *     的容器 / 最小化镜像），这些命令找不到 → wrapper 崩掉，路径被拼成
 *     `/typescript/bin/tsc` → Node 报 `Cannot find module '/typescript/bin/tsc'`。
 *     这个报错长得像「没装 TypeScript」，其实是**启动器本身坏了**，极具误导性。
 *   - `node_modules/typescript/bin/tsc` 是纯 JS 入口（`require('../lib/tsc.js')`），
 *     用 `process.execPath` 跑它**零外部依赖**，任何装了 Node 的机器都能用。
 *
 * ## 启动顺序
 *
 *   1. `node_modules/.bin/tsc` —— 用户点名的常规路径，优先。
 *   2. `node + node_modules/typescript/bin/tsc` —— 启动器本身崩了时的兜底。
 *   3. 两者都不在 → 报错（明确告诉用户先装依赖），**绝不静默产出坏包**。
 *
 * 任何情况下都**不再**退回到 `pnpm exec tsc` —— 那正是本模块要修掉的问题。
 *
 * ## 输出语义
 *
 * 内部一律用 `pipe` 收集 stdout/stderr，这样才能识别「启动器崩了」并自动换方式；
 * 调用方决定要不要把内容转述到终端（`silent` 为真时什么都不打印）。
 */

import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import path from 'node:path';

/** 启动器崩溃的特征（wrapper 缺 coreutils、Node 找不到模块、文件不存在等）。 */
const LAUNCHER_BROKEN_PATTERN =
  /command not found|Cannot find module|MODULE_NOT_FOUND|ENOENT|bad interpreter|No such file or directory/i;

/**
 * 列出当前机器上可用的 tsc 启动方式，按优先级排列。
 *
 * @param {string} root 仓库根目录。
 * @returns {{label: string, command: string, commandArgs: string[]}[]} 候选启动方式。
 */
export function resolveTscLaunchers(root) {
  const binPath = path.join(root, 'node_modules', '.bin', 'tsc');
  const cliPath = path.join(root, 'node_modules', 'typescript', 'bin', 'tsc');
  const launchers = [];
  if (existsSync(binPath)) {
    launchers.push({ label: 'node_modules/.bin/tsc', command: binPath, commandArgs: [] });
  }
  if (existsSync(cliPath)) {
    launchers.push({
      label: 'node + node_modules/typescript/bin/tsc',
      command: process.execPath,
      commandArgs: [cliPath],
    });
  }
  return launchers;
}

/**
 * 跑一次 tsc。
 *
 * @param {object} options 选项。
 * @param {string} options.root 仓库根目录（工作目录）。
 * @param {readonly string[]} options.args tsc 命令行参数。
 * @returns {{ok: boolean, status: number|null, stdout: string, stderr: string, launcher: string, attempts: {label: string, status: number|null, stderr: string}[]}}
 *   ok 为真表示编译通过。
 */
export function runTypeScriptCompiler({ root, args }) {
  const launchers = resolveTscLaunchers(root);
  if (launchers.length === 0) {
    throw new Error(
      '找不到 TypeScript 编译器：node_modules/.bin/tsc 与 node_modules/typescript/bin/tsc 都不存在。' +
        '请先在仓库根目录安装依赖（npm install / pnpm install）后再构建。',
    );
  }

  const attempts = [];
  let last = null;
  for (const launcher of launchers) {
    const result = spawnSync(launcher.command, [...launcher.commandArgs, ...args], {
      cwd: root,
      stdio: 'pipe',
      encoding: 'utf8',
    });
    const stdout = typeof result.stdout === 'string' ? result.stdout : '';
    const stderr = typeof result.stderr === 'string' ? result.stderr : '';
    const status = typeof result.status === 'number' ? result.status : null;
    attempts.push({ label: launcher.label, status, stderr });

    if (result.error === undefined || result.error === null) {
      if (status === 0) {
        return { ok: true, status, stdout, stderr, launcher: launcher.label, attempts };
      }
      // 退出码非 0：如果 stderr 命中「启动器坏了」的特征，就换下一种方式重试；
      // 否则这是真实的编译错误，直接把结果交回调用方，不要用别的方式再跑一遍。
      if (!LAUNCHER_BROKEN_PATTERN.test(stderr)) {
        return { ok: false, status, stdout, stderr, launcher: launcher.label, attempts };
      }
    }
    last = { ok: false, status, stdout, stderr, launcher: launcher.label, attempts };
  }

  const failure = last ?? {
    ok: false,
    status: null,
    stdout: '',
    stderr: '',
    launcher: launchers[0]?.label ?? 'unknown',
    attempts,
  };
  failure.attempts = attempts;
  return failure;
}
