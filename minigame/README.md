# 燃薪 · Emberwood —— 微信小游戏真机工程壳

本目录是《燃薪 · Emberwood》的**微信小游戏运行壳**：把仓库根的 TypeScript 源码
（`src/`）编译成微信小游戏能直接跑的 CommonJS 包，并补齐运行时依赖与资源。

> 仓库根 `src/` 里的浏览器入口（`src/main.ts`）**不进**微信包；
> 微信侧改走 `src/app/wechatBoot.ts` 导出的 `bootWechatApp()`。

---

## 一、目录结构

```
minigame/
├── game.js                  主域启动入口：require dist/app/wechatBoot.js 并启动
├── game.json                小游戏配置（竖屏 / 开放数据域声明）
├── project.config.json      微信开发者工具「导入项目」用的工程配置
├── package.json             pnpm 工作区里给 minigame/ 声明的依赖（three / @types/three）
├── tsconfig.build.json      TS → CommonJS 的构建用 tsconfig（继承仓库根 tsconfig.json）
│
├── openDataContext/         开放数据域（子域）——好友守夜榜
│   ├── index.js             子域入口：require 主域产物，失败则回退到 wechatlib 副本
│   ├── package.json         声明 {"type":"commonjs"}，把子包钉死为 CJS（Node 侧验证用）
│   └── wechatlib/           【构建产物】src/wechat 编译产物的同源副本（子域专用）
│
├── dist/                    【构建产物】src/ 编译出的 CommonJS
│   ├── package.json         声明 {"type":"commonjs"}，把产物钉死为 CJS
│   ├── app/                 src/app/ 的编译结果（wechatBoot.js / GameApp.js / SceneManager.js）
│   ├── scene/  game/  audio/  wechat/
│
├── miniprogram_npm/         【构建产物】运行时 npm 依赖
│   └── three/
│       ├── index.js         three 的 CommonJS 单文件产物（ESM→CJS 转译而来）
│       └── package.json     入口声明（main → ./index.js）
│
└── assets/                  【构建产物】音频资源（从仓库根 assets/ 原样复制）
    └── audio/bgm|sfx/*.mp3
```

**入口与 require 路径的对应关系**（构建后必须成立）：

| 入口文件 | require 的目标 | 产物来源 |
| --- | --- | --- |
| `minigame/game.js` | `./dist/app/wechatBoot.js` | `src/app/wechatBoot.ts` |
| `minigame/openDataContext/index.js` | `../dist/wechat/openDataDomain.js`（主域产物）<br>`./wechatlib/openDataDomain.js`（真机回退） | `src/wechat/openDataDomain.ts` |
| `dist/**/*.js` | `three` | `miniprogram_npm/three/index.js` |

### 开放数据域为什么要多一份 `wechatlib/`

微信官方文档「开放数据域」写得很明确：

> 「开放数据域」是一个**封闭、独立的 JavaScript 作用域**……
> **主域和开放数据域中的代码不能相互 require**。
> 例如在 `src/myOpenDataContext/index.js` 中**不能** `require('../../lib/render.js')`。

也就是说 `openDataContext/index.js` 在**真机上**不能 require 主域的 `../dist/wechat/**`
（开发者工具相对宽松，真机严格）。所以构建脚本会把 `src/wechat` 的编译产物
**整目录复制**到 `openDataContext/wechatlib/`——`src/wechat` 内部的依赖全是同目录相对引用
（`constants` / `rankModel` / `cloudStorage` / `rankLayout` / `rankPainter` / `platform` / `openDataDomain`），
复制过去后相对路径原样成立，整个子包不依赖主域、不依赖 three。

子域入口的写法是「先试主域产物、失败再回退子包副本」，两条路径指向同一份源码的编译结果：

```js
let createOpenDataDomain;
try {
  ({ createOpenDataDomain } = require('../dist/wechat/openDataDomain.js'));
} catch (error) {
  ({ createOpenDataDomain } = require('./wechatlib/openDataDomain.js'));
}
createOpenDataDomain({ api: wx });
```

构建脚本还会**校验**子包里每个 `require(...)` 都没有越出子包目录，越界即构建失败。

---

## 二、跑构建脚本

在**仓库根**执行：

```bash
node scripts/build-wechat.mjs
```

脚本七步走，可重复执行（每次先清 `dist/` / `miniprogram_npm/` / `assets/` / `openDataContext/wechatlib/`）：

1. 清理旧产物；
2. `tsc -p minigame/tsconfig.build.json`：把 `src/` 编译成 CommonJS 到 `minigame/dist/`；
   **编译失败会以非 0 退出码结束**，不会留下半成品；
3. 打 `miniprogram_npm/three`：把 three 打成 CommonJS 单文件（见第四节）；
4. 复制仓库根 `assets/` 到 `minigame/assets/`（音频清单里写的是 `assets/audio/...` 相对路径，复制后路径不变）；
5. 同步开放数据域子包：把 `dist/wechat/` 复制到 `openDataContext/wechatlib/`（见第一节）；
6. 打印产物清单与总体积；
7. 「内核纯净度」自查 + require 路径解析自检（见第五、六节）。

产物路径由 `minigame/tsconfig.build.json` 的 `rootDir: "../src"` + `outDir: "./dist"` 决定：
`src/app/x.ts` → `minigame/dist/app/x.js`、`src/wechat/x.ts` → `minigame/dist/wechat/x.js`。

---

## 三、用微信开发者工具打开

1. 打开**微信开发者工具** → 「导入项目」→ **项目类型选「小游戏」**；
2. 目录选到本仓库的 **`minigame/`**（不是仓库根）；
3. AppID 用 `touristappid`（占位，见第四节）或换成你自己的小游戏 AppID；
4. 导入前**先在仓库根跑一次** `node scripts/build-wechat.mjs`，
   否则 `dist/` 是空的，导入后游戏启动会报「模块找不到」；
5. 导入后点「编译」，真机预览时用「预览」生成二维码扫码。

> `project.config.json` 里 `miniprogramRoot: "./"`，所以小游戏工程的根就是 `minigame/` 本身。

---

## 四、appid 占位与 three 的处理

### appid

`project.config.json` 里写的是占位 `touristappid`（微信的「游客/测试号」占位），
本地跑、真机扫码预览都能用；**正式发布前必须换成自己注册的小游戏 AppID**。

### three 为什么不是直接复制 `build/three.cjs`

three **0.187 起把 CommonJS 构建标记为废弃**：`build/three.cjs` 只有 631 字节，
内容只是一句 `module.exports = require('./three.module.js')`——
它依赖 Node 的 `require(esm)` 能力，而**微信小游戏运行时只认 CommonJS**，
直接 require 一个带 `export` 语法的 ESM 文件会在真机上抛 `SyntaxError`。

所以构建脚本做了一次**定式 ESM→CJS 转译**，把上游两个 ESM 文件合并成一个 CommonJS 单文件：

```
three.core.js     顶层声明 + 末尾一条 export { ... }
three.module.js   顶部一条 import { ... } from './three.core.js'
                  一条 export { ... } from './three.core.js'
                  末尾一条 export { ... }
```

转译办法：core 整体包一层作用域并返回其导出表；module 再包一层作用域，
把 import 名单从 core 的导出表里解构出来，再返回自己的导出表；
最后 `module.exports = re-export 表 + module 本地表`。

转译后脚本会**真的把它 load 一次**做自检（导出项数、`WebGLRenderer` / `REVISION` 是否在位），
上游 three 一旦改了导出结构，构建期就会直接失败，而不是等到真机白屏。

已实测：转译产物的导出集合与上游 ESM 构建**完全一致**（各 443 项），
`REVISION = 187`，`BufferGeometry` / `MeshBasicMaterial` / `Scene` 等均可正常构造使用。

---

## 五、内核纯净度自查

构建脚本第 7 步会扫描 `minigame/dist/` 下所有 `.js`，报告
`document.` / `window.` / `eval(` / `new Function(` 四类禁用串
（微信端无 DOM；`eval` / `new Function` 是审核禁止的动态执行）。
**只报告，不会因此让构建失败**——命中不等于出错，`typeof window !== 'undefined'` 这种守卫写法在微信端是安全的。

最近一次自查结论：

- 命中 **27 处**，全部集中在 `src/scene/` 的**浏览器路径**代码
  （`CampfireScene` / `ChoppingScene` / `hud` / `textures`）；
- 逐条看过上下文：除 `scene/textures.js` 的一处**注释**外，
  其余命中全部位于**函数体内**，且都带 `typeof document !== 'undefined'` /
  `typeof window !== 'undefined'` 守卫，模块顶层没有任何一处直接访问 DOM；
- 结论：**微信端不会因为这些命中而崩**，但说明浏览器场景代码被一起打进了微信包
  （属于死代码体积，不是错误）。如果后续要瘦身微信包，可以考虑把
  `src/scene/` 的浏览器分支拆出去。

---

## 六、构建期自检

脚本末尾会用 Node 的 `createRequire` **真的把 require 路径解析一遍**，
并在 README 之外打印结果，验收时可对着看：

```
✓ game.js → require('./dist/app/wechatBoot.js')            → minigame/dist/app/wechatBoot.js
✓ openDataContext/index.js → require('../dist/wechat/openDataDomain.js')
                                                          → minigame/dist/wechat/openDataDomain.js
✓ openDataContext/index.js → require('./wechatlib/openDataDomain.js')（真机路径）
                                                           → minigame/openDataContext/wechatlib/openDataDomain.js
✓ dist 内 → require('three')                               → 可解析
✓ three 转译产物自检：导出 443 项，REVISION=187
```

> `dist/` 与 `openDataContext/` 下各有一份 `package.json`（`{"type":"commonjs"}`）。
> `minigame/package.json` 声明了 `"type": "module"`（那是给 pnpm / 微信「构建 npm」看的），
> 没有这两份声明，Node 会把产物当成 ESM，导致 `exports is not defined in ES module scope`。
> 微信运行时本身不认 package.json，这两份文件纯粹是为了让产物能在 Node 侧被真刀真枪地验证。

---

## 七、体积与包大小

最近一次构建（`src/` 完整编译通过后统计）：

| 产物 | 文件数 | 体积 |
| --- | --- | --- |
| `minigame/dist/`（编译产物） | 64 | 约 0.78 MB |
| `minigame/miniprogram_npm/`（three） | 2 | 约 2.06 MB |
| `minigame/assets/`（音频） | 11 | 约 0.64 MB |
| `minigame/openDataContext/wechatlib/`（子域副本） | 11 | 约 0.12 MB |
| **合计** | | **约 3.58 MB** |

微信小游戏**主包上限 4MB**（开放数据域目录不能设成分包，它也算进主包），当前余量约 0.4MB，已经贴着线。后续要加内容时，优先考虑：

- 把音频改成远程 URL（`minigame/assets/` 只留必要音效）；
- 或把音频挪进分包（`game.json` 的 `subpackages`）。

---

## 八、`packOptions.ignore` 的取舍

`project.config.json` 的 `packOptions.ignore` 忽略了 `node_modules/`、`.git/`、
`*.ts`、`*.md` 以及根级的 `package.json` / `pnpm-lock.yaml` / `tsconfig.build.json`
（后三个用 `regexp` 精确锚定根目录，避免误伤 `miniprogram_npm/three/package.json`）。

**刻意没有忽略 `dist/` 与 `assets/`**，这点与最初的工程设想不同，说明一下：

- `minigame/dist/` 是**运行时载荷**——`game.js` 直接 `require('./dist/app/wechatBoot.js')`，
  忽略了它，上传包里就没有游戏代码，真机启动立刻报模块找不到；
- `minigame/assets/` 是**音频资源**——音频清单里写的是 `assets/audio/...` 相对路径，
  忽略了它，微信端就找不到 mp3。

所以「不该进包的东西」在本工程里指的是 pnpm 依赖与 TypeScript 源码本身，
而不是 `dist/` 与 `assets/`。

---

## 九、常见问题

**Q：导入后启动报「模块找不到」/ `require('./dist/app/wechatBoot.js')` 失败？**
A：没跑构建脚本，或构建失败了。`dist/` 是构建产物，不在版本库里，先在仓库根跑 `node scripts/build-wechat.mjs`。

**Q：`node scripts/build-wechat.mjs` 报 tsc 错误？**
A：那是 `src/` 侧的真实类型错误，脚本会带着非 0 退出码失败，不会产出半成品。先修 `src/`。

**Q：微信开发者工具提示「构建 npm」？**
A：不需要。本目录的 `miniprogram_npm/` 已经由 `scripts/build-wechat.mjs` 生成好了，
工具里不需要再点一次「构建 npm」（那会覆盖掉转译产物）。

**Q：改了 `src/` 之后真机上没变化？**
A：改的是 TS 源码，必须重新跑 `node scripts/build-wechat.mjs` 再在开发者工具里重新编译。

**Q：真机上好友守夜榜空白 / 开放数据域报「模块找不到」？**
A：多半是 `openDataContext/wechatlib/` 没生成。微信规定主域与开放数据域互相隔离，
子域只能 require 自己目录下的文件；构建脚本第 5 步会同步这份副本，缺了就重跑构建脚本。

**Q：上传时提示包体积超限？**
A：当前主包约 3.58MB，上限 4MB。先砍 `minigame/assets/` 里的音频（改成远程 URL），
再考虑对 three 做 tree-shaking（本仓库不允许新增依赖，暂时做不了）。

**Q：`minigame/dist/`、`minigame/assets/`、`minigame/miniprogram_npm/`、
`minigame/openDataContext/wechatlib/` 要不要提交到 git？**
A：都是构建产物，**不要提交**。仓库根 `.gitignore` 目前只覆盖了 `minigame/dist/` 与
`minigame/node_modules/`，其余三项还需要补进 `.gitignore`（不在本任务写权限内，尚未处理）。
