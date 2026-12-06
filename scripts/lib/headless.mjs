/**
 * Emberwood（燃薪）· 无头浏览器工具箱
 *
 * 仓库里没有打包链路（`minigame/` 只有依赖声明），所以想在浏览器里跑
 * `src/` 下的 TypeScript，只能现场转译 + 起本地静态服务 + 用本机 Chrome
 * 的无头 SwiftShader 打开。这套工具被两个脚本共用：
 *
 *   - `scripts/render-camp.mjs`：截屏取景（视觉验收）。
 *   - `scripts/verify-camp.mjs`：跑玩法闭环（行为验收）。
 *
 * 放在这里而不是各自复制一份，是为了「转译规则只有一处」：导入后缀改写、
 * 静态根、Chrome 探活这几件事一旦分叉，两边的结论就对不上了。
 */

import { spawn, spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';

import ts from 'typescript';

/** 递归列出目录下的 TypeScript 源文件（跳过测试文件）。 */
export async function listSourceFiles(dir) {
  const entries = await readdir(dir, { withFileTypes: true });
  const files = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...(await listSourceFiles(full)));
    } else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.test.ts')) {
      files.push(full);
    }
  }
  return files;
}

/** 把编译产物里的相对导入从 `./x.ts` 改写成 `./x.js`。 */
export function rewriteImportSpecifiers(code) {
  return code.replace(/(from\s*['"])(\.[^'"]*?)\.ts(['"])/g, '$1$2.js$3');
}

/**
 * 把 `src/scene` 与 `src/game` 下的 TypeScript 转译到 `outDir`。
 *
 * @param {{ root: string, outDir: string }} options
 * @returns {Promise<number>} 转译文件数
 */
export async function transpileSources({ root, outDir }) {
  const sources = [
    ...(await listSourceFiles(path.join(root, 'src', 'scene'))),
    ...(await listSourceFiles(path.join(root, 'src', 'game'))),
  ];

  const compilerOptions = {
    module: ts.ModuleKind.ESNext,
    target: ts.ScriptTarget.ES2022,
    isolatedModules: true,
    useDefineForClassFields: true,
    removeComments: false,
  };

  let count = 0;
  for (const file of sources) {
    const source = await readFile(file, 'utf8');
    const { outputText } = ts.transpileModule(source, {
      compilerOptions,
      fileName: file,
    });
    const relative = path.relative(root, file).replace(/\.ts$/, '.js');
    const target = path.join(outDir, relative);
    const { mkdir, writeFile } = await import('node:fs/promises');
    await mkdir(path.dirname(target), { recursive: true });
    await writeFile(target, rewriteImportSpecifiers(outputText), 'utf8');
    count += 1;
  }
  return count;
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.wasm': 'application/wasm',
};

/** 起一个只读的本地静态服务器（静态根即转译产物目录）。 */
export function startServer(root) {
  return new Promise((resolve) => {
    const server = createServer((req, res) => {
      void (async () => {
        const url = new URL(req.url ?? '/', 'http://127.0.0.1');
        let filePath = path.join(root, decodeURIComponent(url.pathname));
        if (url.pathname === '/' || url.pathname === '') {
          filePath = path.join(root, 'index.html');
        }
        if (!filePath.startsWith(root)) {
          res.writeHead(403).end('forbidden');
          return;
        }
        try {
          const info = await stat(filePath);
          if (!info.isFile()) {
            res.writeHead(404).end('not found');
            return;
          }
          const ext = path.extname(filePath);
          const body = await readFile(filePath);
          res.writeHead(200, { 'content-type': MIME[ext] ?? 'application/octet-stream' });
          res.end(body);
        } catch {
          res.writeHead(404).end('not found');
        }
      })();
    });
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      resolve({ server, port: address.port });
    });
  });
}

/**
 * 找一台真的能跑起来的 Chrome。
 *
 * 有些机器上残留着半卸载的旧 Chrome：框架缺失时 `--version` 就会失败，
 * 所以这里逐个探活，取第一个真的能启动的。
 */
export function findChrome() {
  const candidates = [
    '/Applications/Google Chrome Dev.app/Contents/MacOS/Google Chrome Dev',
    '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    '/Applications/Google Chrome/Contents/MacOS/Google Chrome',
    '/Applications/Chromium.app/Contents/MacOS/Chromium',
    '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    '/Applications/115Browser.app/Contents/MacOS/115Browser',
  ];
  for (const candidate of candidates) {
    if (!existsSync(candidate)) continue;
    const probe = spawnSync(candidate, ['--version'], { stdio: 'ignore' });
    if (probe.status === 0) return candidate;
  }
  return null;
}

/** 无头 Chrome 的公共参数（SwiftShader 软渲染，CI 里也能跑）。 */
export function chromeArgs({ width, height, url, extra = [] }) {
  return [
    '--headless=new',
    '--disable-gpu',
    '--enable-unsafe-swiftshader',
    '--use-gl=angle',
    '--use-angle=swiftshader',
    '--hide-scrollbars',
    '--no-sandbox',
    '--allow-file-access-from-files',
    `--window-size=${width},${height}`,
    ...extra,
    url,
  ];
}

/** 无头 Chrome 截图。 */
export function runChromeScreenshot(chrome, url, outPath, { width, height, waitMs }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      chrome,
      chromeArgs({
        width,
        height,
        url,
        extra: [`--virtual-time-budget=${waitMs}`, `--screenshot=${outPath}`],
      }),
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stderr = '';
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve();
      else reject(new Error(`Chrome 退出码 ${code}\n${stderr.slice(-2000)}`));
    });
  });
}

/**
 * 无头 Chrome 抓取最终 DOM（用来把页面里的验收结果读回 Node）。
 *
 * @param {{ virtualTimeMs?: number }} options
 * @returns {Promise<string>} 页面 HTML
 */
export function runChromeDumpDom(chrome, url, { width, height, virtualTimeMs = 12000 }) {
  return new Promise((resolve, reject) => {
    const child = spawn(
      chrome,
      chromeArgs({
        width,
        height,
        url,
        extra: [`--virtual-time-budget=${virtualTimeMs}`, '--dump-dom'],
      }),
      { stdio: ['ignore', 'pipe', 'pipe'] },
    );
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += String(chunk);
    });
    child.stderr.on('data', (chunk) => {
      stderr += String(chunk);
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code === 0) resolve(stdout);
      else reject(new Error(`Chrome 退出码 ${code}\n${stderr.slice(-2000)}`));
    });
  });
}
