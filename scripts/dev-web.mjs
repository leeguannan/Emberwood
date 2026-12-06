/**
 * 燃薪 Emberwood · 浏览器试玩开发服务器
 *
 * 用途：一条命令把「编译 → 静态服务 → 改代码自动重建」串起来，
 * 在浏览器里直接试玩《燃薪·Emberwood》，改一行 TypeScript 刷新页面就能看到效果。
 *
 * 为什么服务的是**仓库根目录**而不是 dist-web/：
 *   开发态的 index.html 用 importmap 指向 `/node_modules/three/...`，
 *   入口脚本指向 `./dist-web/main.js`——两者都要求以仓库根为站点根。
 *
 * 用法：
 *   node scripts/dev-web.mjs            # 默认 127.0.0.1:5173（被占用则顺延）
 *   node scripts/dev-web.mjs --port 6000
 *
 * 退出：Ctrl+C。
 */

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { compileWeb, syncIndexHtml } from './build-web.mjs';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC_DIR = path.join(ROOT, 'src');

/** 端口扫描起点。 */
const DEFAULT_PORT = 5173;
/** 端口最多顺延多少个。 */
const PORT_TRIES = 20;
/** 文件变更后的防抖时间（毫秒），避免一次保存触发多次重建。 */
const DEBOUNCE_MS = 300;

/** 静态资源的 Content-Type 表。 */
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.map': 'application/json; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
  '.md': 'text/markdown; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.wasm': 'application/wasm',
  '.ktx2': 'application/octet-stream',
  '.basis': 'application/octet-stream',
};

/**
 * 猜一个文件的 Content-Type。
 *
 * @param {string} filePath 文件路径。
 * @returns {string}
 */
function contentTypeOf(filePath) {
  const ext = path.extname(filePath).toLowerCase();
  return MIME[ext] ?? 'application/octet-stream';
}

/**
 * 把 URL 路径解析成仓库内的真实文件路径。
 *
 * 目录会被解析成目录下的 index.html；越界的路径（../）直接拒绝。
 *
 * @param {string} urlPath URL 路径。
 * @returns {string|null} 真实路径，非法时返回 null。
 */
function resolveTarget(urlPath) {
  let decoded;
  try {
    decoded = decodeURIComponent(urlPath.split('?')[0] ?? '/');
  } catch {
    return null;
  }
  if (decoded === '' || decoded === '/') decoded = '/index.html';

  const target = path.resolve(ROOT, '.' + path.posix.normalize(decoded));
  if (target !== ROOT && !target.startsWith(ROOT + path.sep)) return null;

  try {
    const stat = fs.statSync(target);
    if (stat.isDirectory()) {
      const index = path.join(target, 'index.html');
      return fs.existsSync(index) ? index : null;
    }
    return target;
  } catch {
    return null;
  }
}

/**
 * 起一个静态服务器，服务仓库根目录。
 *
 * @param {number} startPort 起始端口。
 * @returns {Promise<{ server: http.Server, port: number }>}
 */
function startStaticServer(startPort) {
  const server = http.createServer((req, res) => {
    const target = resolveTarget(req.url ?? '/');
    if (target === null) {
      res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('404 Not Found');
      return;
    }
    fs.readFile(target, (error, data) => {
      if (error !== null) {
        res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
        res.end('404 Not Found');
        return;
      }
      res.writeHead(200, {
        'Content-Type': contentTypeOf(target),
        'Cache-Control': 'no-store',
      });
      res.end(data);
    });
  });

  return new Promise((resolve, reject) => {
    let port = startPort;
    const tryListen = () => {
      server.once('error', (error) => {
        const code = error && typeof error === 'object' ? error.code : undefined;
        if (code === 'EADDRINUSE' && port - startPort < PORT_TRIES) {
          port += 1;
          tryListen();
          return;
        }
        reject(error);
      });
      server.listen(port, '127.0.0.1', () => {
        server.removeAllListeners('error');
        resolve({ server, port });
      });
    };
    tryListen();
  });
}

/* -------------------------------------------------------------------------- */
/* 文件监听                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 递归监听源码目录与入口配置，变更后防抖重建。
 *
 * 不监听仓库根目录整体：dist-web/ 就在根下，监听了会自触发无限重建。
 */
class RebuildWatcher {
  constructor(onChange) {
    this.onChange = onChange;
    this.watchers = [];
    this.timer = null;
  }

  /** 开始监听。 */
  start() {
    this.watchDir(SRC_DIR);
    this.watchFile(path.join(ROOT, 'index.html'));
    this.watchFile(path.join(ROOT, 'tsconfig.web.json'));
  }

  /** 停止监听。 */
  stop() {
    for (const watcher of this.watchers) {
      try {
        watcher.close();
      } catch {
        // 忽略关闭异常：进程退出时无需纠结。
      }
    }
    this.watchers = [];
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
  }

  /**
   * 监听一个目录（非递归），并递归挂到所有子目录上。
   *
   * @param {string} dir 目录。
   */
  watchDir(dir) {
    let watcher;
    try {
      watcher = fs.watch(dir, { persistent: true }, (eventType, filename) => {
        if (filename === null || filename === undefined) return;
        const name = String(filename);
        if (name.endsWith('.ts')) this.schedule();
      });
    } catch {
      return;
    }
    this.watchers.push(watcher);

    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isDirectory()) this.watchDir(path.join(dir, entry.name));
    }
  }

  /**
   * 监听单个文件。
   *
   * @param {string} filePath 文件路径。
   */
  watchFile(filePath) {
    try {
      const watcher = fs.watch(filePath, { persistent: true }, () => this.schedule());
      this.watchers.push(watcher);
    } catch {
      // 文件不存在时忽略（例如 tsconfig.web.json 还没建）。
    }
  }

  /** 防抖：短时间内多次变更只重建一次。 */
  schedule() {
    if (this.timer !== null) clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.onChange();
    }, DEBOUNCE_MS);
  }
}

/* -------------------------------------------------------------------------- */
/* 主流程                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 重新编译并同步入口页。
 *
 * @returns {void}
 */
function rebuild() {
  const started = Date.now();
  try {
    compileWeb({ silent: true });
    syncIndexHtml().catch(() => {
      // 入口页改写失败不影响编译产物，重建提示已经打过了。
    });
    console.log(`[dev] 已重建（${Date.now() - started}ms），刷新页面即可。`);
  } catch (error) {
    console.error('[dev] 重建失败：', error instanceof Error ? error.message : error);
  }
}

async function main() {
  const portArgIndex = process.argv.indexOf('--port');
  const startPort =
    portArgIndex >= 0 && process.argv[portArgIndex + 1] !== undefined
      ? Number(process.argv[portArgIndex + 1])
      : DEFAULT_PORT;

  console.log('[dev] 首次编译…');
  const result = spawnSync('node', [path.join(ROOT, 'scripts', 'build-web.mjs')], {
    cwd: ROOT,
    stdio: 'inherit',
  });
  if (result.status !== 0) {
    console.error('[dev] 首次编译失败，先把编译错误修掉再起服务。');
    process.exitCode = 1;
    return;
  }

  const { server, port } = await startStaticServer(startPort);
  console.log('');
  console.log(`[dev] 试玩地址： http://127.0.0.1:${port}/index.html`);
  console.log(`[dev] 静态根目录：${ROOT}`);
  console.log('[dev] 正在监听 src/**/*.ts 与 index.html，改动后会自动重建（Ctrl+C 退出）。');
  console.log('');

  const watcher = new RebuildWatcher(rebuild);
  watcher.start();

  const shutdown = () => {
    watcher.stop();
    server.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

await main();
