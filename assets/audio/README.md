# 《燃薪》音频资产说明

本目录存放《燃薪》（微信小游戏）的 BGM 与音效资源。资产由 `scripts/generate-audio.mjs`
统一生成，运行时由 `src/audio/manifest.ts` 中的 `AUDIO_MANIFEST` 引用。

## 目录结构

```
assets/audio/
├── manifest.json            # 生成清单：key / 路径 / 时长 / 来源 / 字节数 / sha256 / 归一化增益 / 实测电平
├── bgm/
│   ├── bgm_snow_camp.mp3    # 温暖炉火北欧弦乐音床（ElevenLabs 原生无缝循环，20s）
│   └── bgm_snow_chop.mp3    # 林间轻快木吉他韵律音床（ElevenLabs 原生无缝循环，16s）
└── sfx/
    ├── chop_hit.mp3         # 劈柴命中        ← 真实 ElevenLabs
    ├── log_split.mp3        # 木材裂开        ← 真实 ElevenLabs
    ├── log_drop.mp3         # 投柴落地        ← 真实 ElevenLabs
    ├── fire_crackle.mp3     # 火焰噼啪        ← 真实 ElevenLabs
    ├── fire_rise.mp3        # 添柴窜火        ← 真实 ElevenLabs
    ├── snow_step.mp3        # 踩雪            ← 真实 ElevenLabs
    └── ui_tap.mp3           # UI 点击         ← 真实 ElevenLabs
```

## 当前资产来源（2026-12 实测）

| 类别 | key | 来源 | 说明 |
| --- | --- | --- | --- |
| SFX | 7 条全部 | `elevenlabs` | `eleven_text_to_sound_v3` 真实生成，已做响度归一化 |
| BGM | 2 首 | `elevenlabs-soundloop` | **ElevenLabs Music API 返回 HTTP 402 `paid_plan_required`（当前 key 为免费档）**，已自动降级为 Sound Effects API 的 `loop: true` 原生无缝循环音乐音床——素材仍来自 ElevenLabs，但不是完整编曲 |

复现命令：

```bash
node scripts/generate-audio.mjs --channel=elevenlabs --only=bgm
```

脚本会：

1. 用 Music API（`model_id: music_v2_5`、`music_length_ms`、`force_instrumental`）生成两首 BGM；
2. **无缝循环分两条路径**：
   - Music API 没有 `loop` 参数（官方契约只有 `prompt` / `music_length_ms` / `model_id` /
     `seed` / `force_instrumental` / `respect_sections_durations` / `sign_with_c2pa`），
     脚本自行把尾部 2s 与头部 2s 交叉淡化后拼回；
   - Sound Effects API 支持 `loop: true`（仅 PCM/WAV 有意义），返回的素材**本身就是首尾匹配
     的无缝循环**，此时**不再做交叉淡化**——实测交叉淡化反而会把本已匹配的接缝弄出断点
     （接缝比 0.20 → 1.76）；
   - 两条路径都用 `measureLoopContinuity` 计算「接缝跳变 / 曲内最大相邻跳变」之比（<1 即无缝）；
3. 对全部音频做响度归一化；
4. 重写 `manifest.json`，并在结束时**核对清单与磁盘文件是否一一对应**
   （磁盘有而清单没有的文件会自动补录并打印 `⚠`，不会静默不一致）。

只重做音效：`node scripts/generate-audio.mjs --channel=elevenlabs --only=sfx`；
只对磁盘上已有文件重新归一化（不调用 API、不消耗额度）：
`node scripts/generate-audio.mjs --normalize-only`。

## 两种来源通道

| 通道 | 来源 | 何时使用 | 产物特征 |
| --- | --- | --- | --- |
| `placeholder` | 本地程序化合成（纯 Node 写 PCM16 WAV → ffmpeg 转 mp3） | 无 API key、或上游不可用时的兜底 | 程序化音色，风格对位但非最终品质 |
| `elevenlabs` | ElevenLabs Music API / Sound Effects API | 配置了付费 API key 后重跑 | 真实配乐与音效，风格提示词见脚本内常量 |

当前仓库内的资产来源记录在 `manifest.json` 的 `channel` 与每个条目的 `source` 字段。

### 通道 A：ElevenLabs（真实资产）

1. 配置 API key（二选一，**不要写进代码或仓库**）：
   - 环境变量：`export ELEVENLABS_API_KEY=...`
   - 文件：`~/.dsh/secrets/elevenlabs.key`（权限 600）
2. 执行：`node scripts/generate-audio.mjs --channel=elevenlabs`
   - 无 key 时脚本会直接报错退出，不会静默回落成占位资产。
   - Music API 需要**付费套餐**；免费 key 会收到 HTTP 402 `paid_plan_required`，脚本会给出中文提示。
3. 产物写入同名路径；`manifest.json` 的 `source` 变为 `elevenlabs`。
4. 上游失败时**保留磁盘上的既有文件**并在清单如实标注来源与 `note`，同时把失败原因写入 `errors` 数组、以退出码 1 结束——绝不出现「清单说没有、磁盘却有」的静默不一致。

### 通道 B：占位合成（默认）

```bash
node scripts/generate-audio.mjs            # 默认：无 key 即走占位通道
node scripts/generate-audio.mjs --channel=placeholder   # 强制走占位通道
```

- 不依赖任何 npm 包，只用 Node 内置模块与系统 `ffmpeg`（本机为 `/opt/homebrew/bin/ffmpeg`）。
- BGM 以「所有周期成分的频率量化到 1/总时长 网格」的方式保证循环点相位连续，
  首尾无交叉淡入淡出，循环处跳变小于曲内最大相邻采样跳变（听感无缝）。
- 占位资产请勿用于最终发布，只用于联调、跑通链路与占位预算。

## 响度归一化（ElevenLabs 不做归一化，必须自行处理）

ElevenLabs Sound Effects 输出的原始响度差异极大：本次生成的 `chop_hit` 峰值仅 0.005、
`log_drop` 峰值 0.863，相差约 45dB——直接进游戏就是「劈柴声听不见、落木声震耳」。

脚本对每个产物执行**两遍归一化**：

1. 第一遍 `loudnorm=I=-18:TP=-1.5:LRA=11`（EBU R128）；
2. 第二遍按第一遍实测峰值计算增益，并接 `alimiter=limit=0.89` 兜住峰值（上限 +12dB）。

归一化后的实测值（`manifest.json` 的 `stats` 字段同源）：

| key | 峰值 | RMS | 说明 |
| --- | --- | --- | --- |
| chop_hit | -0.8dBFS | -10.8dBFS | 劈砍主音，最响 |
| log_split | -3.1dBFS | -22.6dBFS | |
| log_drop | -1.1dBFS | -25.9dBFS | |
| fire_crackle | -1.3dBFS | -32.4dBFS | 稀疏脉冲，RMS 天然低（噼啪声本就断续） |
| fire_rise | -1.5dBFS | -15.8dBFS | |
| snow_step | -0.9dBFS | -21.0dBFS | |
| ui_tap | -1.1dBFS | -20.5dBFS | |

**峰值已统一在 -1dBFS 附近，RMS 差异保留**——强行拉齐 RMS 会抬高噪声底并抹平音效个性。
运行时听感均衡由 `src/audio/manifest.ts` 的逐条 `volume` 调节（已按上表做过一版补偿）；
要再平衡时改那里即可，无需重跑生成脚本。

## 包体预算与 CDN 建议

微信小游戏**主包上限 4MB**（分包另计）。当前资产合计约 680KB（SFX 真实资产 80KB + 2 首真实 BGM 600KB），
仍有余量，但若换成 Music API 的完整编曲（每首通常 1–3MB），两首就会撑爆主包。

推荐做法：

1. **BGM 走远程 URL**：把 BGM 上传到 CDN，`manifest.ts` 的 `src` 直接填 `https://...`
   （`wx.createInnerAudioContext()` 支持网络地址）。
2. **本地缓存**：首次进入时用 `wx.downloadFile` 拉到 `wx.env.USER_DATA_PATH`，
   再把 `src` 换成本地文件路径，避免重复下载与弱网卡顿。
3. **SFX 留在主包**：7 条音效合计体积小，是首屏必需资源，建议随包发布。
4. 切换远程/本地源时无需改动 `AudioManager`：它只关心 `src` 字符串，
   由调用方在 `playBgm` 前完成下载与替换。

## 命名与体积上限约定

- 命名：`<类别>_<语义>`，全小写下划线；BGM 前缀 `bgm_`，音效前缀按玩法语义命名
  （如 `chop_hit`、`fire_rise`）。key 必须与 `src/audio/manifest.ts` 中的 key 完全一致。
- 目录：`bgm/` 与 `sfx/` 分开，路径固定为 `assets/audio/<类>/<key>.mp3`。
- 编码：单声道、44.1kHz、`libmp3lame`、目标码率 96–128kbps（微信友好）。
- 体积上限（建议值）：
  - 单条 SFX ≤ 60KB（约 4–6 秒 @96kbps），短促音效 ≤ 20KB。
  - 单首 BGM ≤ 500KB（占位/短循环）或走 CDN（完整长度，无本地上限）。
  - `assets/audio` 本地资产合计 ≤ 1MB，为主包其余资源留出余量。
- 时长约定：BGM 短循环 5–8 秒；一次性音效 ≤ 1.5 秒；循环类音效（火焰噼啪）≤ 2 秒。
- 新增资产后必须重新生成 `manifest.json`（记录 key、路径、时长、来源、字节数、sha256），
  便于回溯与体积巡检。
