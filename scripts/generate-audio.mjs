#!/usr/bin/env node
/**
 * Emberwood（燃薪）· 音频资产生成脚本
 *
 * 用途：为《燃薪》生成 BGM 与 SFX 资产（`assets/audio/**`）。
 *
 * 双通道设计：
 * - **通道 A（ElevenLabs）**：需要 `ELEVENLABS_API_KEY` 环境变量，或
 *   `~/.dsh/secrets/elevenlabs.key` 文件。音乐走 `POST /v1/music`，
 *   音效走 `POST /v1/sound-generation`。
 * - **通道 B（本地占位合成，默认）**：纯 Node 写 PCM 16-bit WAV，再调用
 *   `/opt/homebrew/bin/ffmpeg` 编码成 `mp3_44100_96`。无 key 时自动走这条通道，
 *   绝不报错中止。
 *
 * 用法：
 *   node scripts/generate-audio.mjs                    # 有 key 走 A，否则走 B
 *   node scripts/generate-audio.mjs --channel=elevenlabs   # 强制 A（无 key 报错）
 *   node scripts/generate-audio.mjs --channel=placeholder  # 强制 B
 *   node scripts/generate-audio.mjs --channel=elevenlabs --only=bgm   # 只重跑 BGM，省额度
 *
 * 安全约束：
 * - API key 只从环境变量 / 密钥文件读取，绝不写进代码、日志或产物；
 * - 不引入任何第三方 npm 依赖，只用 Node 内置模块与系统 ffmpeg。
 */

import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const PROJECT_ROOT = resolve(HERE, '..');
const AUDIO_ROOT = join(PROJECT_ROOT, 'assets', 'audio');
const BGM_DIR = join(AUDIO_ROOT, 'bgm');
const SFX_DIR = join(AUDIO_ROOT, 'sfx');

const SAMPLE_RATE = 44100;
const FFMPEG_PATH = process.env.FFMPEG_PATH ?? '/opt/homebrew/bin/ffmpeg';
const FFPROBE_PATH = process.env.FFPROBE_PATH ?? '/opt/homebrew/bin/ffprobe';
const MP3_BITRATE = '96k';
const SECRET_FILE = join(homedir(), '.dsh', 'secrets', 'elevenlabs.key');

/* -------------------------------------------------------------------------- */
/* 曲目规格                                                                     */
/* -------------------------------------------------------------------------- */

/** BGM 规格：prompt 用于通道 A，render 用于通道 B。 */
const BGM_SPECS = [
  {
    key: 'bgm_snow_camp',
    durationSec: 8,
    musicLengthMs: 30000,
    loopBedSec: 20,
    prompt: [
      'Warm Nordic string ensemble score for a snowy forest campsite at night.',
      'Slow 60 BPM, warm cello and viola pad chords with a soft felt piano arpeggio,',
      'deep sustained low drone, gentle and intimate hearth-side mood,',
      'wide reverb tail, no vocals, no drums, no drum machine, no percussion hits,',
      'pure instrumental, calm and comforting.',
      'Steady even texture without big dynamic build-ups, suitable for seamless looping.',
    ].join(' '),
    render: renderCampBgm,
  },
  {
    key: 'bgm_snow_chop',
    durationSec: 5,
    musicLengthMs: 30000,
    loopBedSec: 16,
    prompt: [
      'Light and breezy acoustic guitar rhythm for chopping wood in a pine forest.',
      'Upbeat 96 BPM, plucked nylon-string guitar repeating pattern,',
      'warm fingerpicked chords, light shaker and soft kick, wood-block percussion,',
      'playful and brisk folk feel, no vocals, no drum machine, no synth pads,',
      'pure instrumental.',
      'Consistent repeating groove without big dynamic build-ups, suitable for seamless looping.',
    ].join(' '),
    render: renderChopBgm,
  },
];

/** SFX 规格：text 用于通道 A，render 用于通道 B。 */
const SFX_SPECS = [
  {
    key: 'chop_hit',
    durationSec: 0.55,
    apiDurationSec: 0.55,
    text: 'A single axe strike biting into a log on a wooden stump, sharp woody impact with a dry low thud, close and dry, no music, no reverb',
    render: renderChopHit,
  },
  {
    key: 'log_split',
    durationSec: 0.4,
    apiDurationSec: 0.5,
    text: 'Wood fibers cracking and splitting apart, short crisp snap with splintering crack, close mic, no music',
    render: renderLogSplit,
  },
  {
    key: 'log_drop',
    durationSec: 0.6,
    apiDurationSec: 0.6,
    text: 'A split log dropping onto frozen ground, dull low thud with a soft snow crunch, muffled, no music',
    render: renderLogDrop,
  },
  {
    key: 'fire_crackle',
    durationSec: 1.2,
    apiDurationSec: 1.2,
    text: 'Small flames crackling gently with tiny ember pops, intimate close fireplace, continuous soft crackle, no music',
    render: renderFireCrackle,
  },
  {
    key: 'fire_rise',
    durationSec: 0.9,
    apiDurationSec: 0.9,
    text: 'Flames flaring up quickly as fresh wood is added, rising airy whoosh with crackling embers, no music',
    render: renderFireRise,
  },
  {
    key: 'snow_step',
    durationSec: 0.35,
    apiDurationSec: 0.5,
    text: 'A single footstep crunching in deep fresh snow, soft powdery squeak with fine grain texture, no music',
    render: renderSnowStep,
  },
  {
    key: 'ui_tap',
    durationSec: 0.12,
    apiDurationSec: 0.5,
    text: 'A short clean soft user interface button tap, subtle sine click, very short, no music',
    render: renderUiTap,
  },
];

/* -------------------------------------------------------------------------- */
/* 通用工具                                                                     */
/* -------------------------------------------------------------------------- */

const TAU = Math.PI * 2;

/** 确定性伪随机（xorshift32），保证同一版本脚本生成的资产完全一致。 */
function createRandom(seed) {
  let state = seed >>> 0 || 0x9e3779b9;
  return () => {
    state ^= state << 13;
    state >>>= 0;
    state ^= state >>> 17;
    state ^= state << 5;
    state >>>= 0;
    return state / 0x100000000;
  };
}

/** 峰值归一化。 */
function normalize(samples, peak = 0.89) {
  let max = 0;
  for (const value of samples) {
    const abs = Math.abs(value);
    if (abs > max) {
      max = abs;
    }
  }
  if (max <= 1e-9) {
    return;
  }
  const gain = peak / max;
  for (let i = 0; i < samples.length; i += 1) {
    samples[i] *= gain;
  }
}

/** 叠加一个带包络的周期音（可含多个谐波）。 */
function addTone(out, startSample, freq, amp, envelope, harmonics = 1) {
  const start = Math.max(0, startSample);
  const end = out.length;
  for (let i = start; i < end; i += 1) {
    // 相位用绝对时间（保证同频音叠加关系稳定），包络用相对起点的局部时间。
    const phase = i / SAMPLE_RATE;
    const local = (i - startSample) / SAMPLE_RATE;
    const env = envelope(local);
    if (env === 0) {
      continue;
    }
    let value = 0;
    for (let h = 1; h <= harmonics; h += 1) {
      value += (1 / h) * Math.sin(TAU * freq * h * phase);
    }
    out[i] += amp * env * value;
  }
}

/** 叠加一个带包络的噪声段。 */
function addNoise(out, startSample, lengthSamples, amp, envelope, random) {
  const end = Math.min(out.length, startSample + lengthSamples);
  for (let i = Math.max(0, startSample); i < end; i += 1) {
    const t = (i - startSample) / SAMPLE_RATE;
    const env = envelope(t);
    if (env === 0) {
      continue;
    }
    out[i] += amp * env * (random() * 2 - 1);
  }
}

/** 一阶低通滤波（就地）。 */
function lowpass(samples, cutoffHz) {
  const alpha = 1 - Math.exp((-TAU * cutoffHz) / SAMPLE_RATE);
  let previous = 0;
  for (let i = 0; i < samples.length; i += 1) {
    previous += alpha * (samples[i] - previous);
    samples[i] = previous;
  }
}

/** 指数衰减包络。 */
function decay(tau) {
  return (t) => Math.exp(-t / tau);
}

/** 起音 + 指数衰减包络。 */
function pluckEnvelope(tau, attack = 0.004) {
  return (t) => (t < attack ? t / attack : Math.exp(-(t - attack) / tau));
}

/** sin² 形包络：两端为 0，中间为 1（用于和弦铺底，保证拼接点连续）。 */
function swellEnvelope(durationSec) {
  return (t) => {
    const x = Math.min(1, Math.max(0, t / durationSec));
    return Math.sin(Math.PI * x) ** 2;
  };
}

/**
 * 把频率量化到「总时长的整数分之一」网格上。
 *
 * 这样 sin(2π·f·t) 在 t = 0 与 t = T 处完全一致，波形可以无缝循环。
 */
function quantizeFreq(freq, totalSec) {
  return Math.round(freq * totalSec) / totalSec;
}

/** 把秒数换算成采样点下标。 */
function toSample(seconds) {
  return Math.round(seconds * SAMPLE_RATE);
}

/* -------------------------------------------------------------------------- */
/* BGM 合成：篝火营地（温暖、缓慢的北欧弦乐 pad）                                  */
/* -------------------------------------------------------------------------- */

function renderCampBgm(totalSec = 8) {
  const out = new Float32Array(Math.round(totalSec * SAMPLE_RATE));
  const beat = totalSec / 8; // 60 BPM → 一拍 1 秒
  const random = createRandom(0x51a3c1);

  // 和弦进行：Dm7 → Bb → F → C，每个和弦两拍。
  const chords = [
    { root: 73.42, notes: [146.83, 174.61, 220.0, 261.63] }, // Dm7
    { root: 58.27, notes: [116.54, 146.83, 174.61, 220.0] }, // Bb
    { root: 87.31, notes: [87.31, 130.81, 174.61, 220.0] }, // F
    { root: 65.41, notes: [130.81, 196.0, 261.63, 329.63] }, // C
  ];
  const chordLen = beat * 2;

  for (let index = 0; index < chords.length; index += 1) {
    const chord = chords[index];
    const start = toSample(index * chordLen);
    const envelope = swellEnvelope(chordLen);
    for (const note of chord.notes) {
      const freq = quantizeFreq(note, totalSec);
      // 弦乐 pad：基频 + 两个柔和谐波。
      addTone(out, start, freq, 0.085, envelope, 3);
    }
    // 低音根音：温厚的长音。
    addTone(out, start, quantizeFreq(chord.root, totalSec), 0.12, envelope, 2);
  }

  // 持续低音 drone：保证整段循环连贯，音量用量化 LFO 缓慢起伏。
  const droneFreq = quantizeFreq(73.42, totalSec);
  const lfoFreq = quantizeFreq(0.25, totalSec);
  for (let i = 0; i < out.length; i += 1) {
    const t = i / SAMPLE_RATE;
    const lfo = 0.55 + 0.45 * Math.cos(TAU * lfoFreq * t);
    out[i] += 0.055 * lfo * Math.sin(TAU * droneFreq * t);
  }

  // 缓慢琶音：每拍一个音，柔和的绒感音色；最后一音在循环点前结束。
  const arpeggio = [
    [146.83, 220.0, 261.63, 220.0],
    [116.54, 174.61, 220.0, 174.61],
    [130.81, 174.61, 220.0, 261.63],
    [130.81, 196.0, 261.63, 196.0],
  ];
  for (let index = 0; index < 8; index += 1) {
    // 每两拍换一组琶音，音高与当前和弦对齐。
    const notes = arpeggio[Math.floor(index / 2)];
    const freq = quantizeFreq(notes[index % 4], totalSec);
    const start = toSample(index * beat);
    const envelope = pluckEnvelope(0.85, 0.03);
    // 绒感音色：基频 + 轻微的 2.76 倍频（管钟式泛音）。
    for (let i = start; i < Math.min(out.length, start + toSample(beat * 0.92)); i += 1) {
      const t = (i - start) / SAMPLE_RATE;
      const env = envelope(t);
      if (env === 0) {
        continue;
      }
      out[i] +=
        0.075 * env * (Math.sin(TAU * freq * t) + 0.32 * Math.sin(TAU * freq * 2.76 * t));
    }
  }

  // 极轻的空气感噪声，模拟篝火边的空气流动。
  addNoise(out, 0, out.length, 0.006, () => 1, random);
  lowpass(out, 900);

  normalize(out, 0.82);
  return out;
}

/* -------------------------------------------------------------------------- */
/* BGM 合成：林间劈柴（轻快拨弦）                                               */
/* -------------------------------------------------------------------------- */

function renderChopBgm(totalSec = 5) {
  const out = new Float32Array(Math.round(totalSec * SAMPLE_RATE));
  const beat = totalSec / 8; // 96 BPM → 一拍 0.625 秒
  const eighth = beat / 2;
  const random = createRandom(0x2c0f11);

  const chords = [
    { root: 65.41, notes: [261.63, 329.63, 392.0] }, // C
    { root: 49.0, notes: [196.0, 246.94, 293.66] }, // G
    { root: 55.0, notes: [220.0, 261.63, 329.63] }, // Am
    { root: 43.65, notes: [174.61, 220.0, 261.63] }, // F
  ];
  const chordLen = beat * 2;

  // 拨弦音型：每和弦 4 个八分音符，2 拍内重复一次。
  const pattern = [
    [0, 1, 2, 1],
    [0, 1, 2, 1],
    [0, 1, 2, 1],
    [0, 1, 2, 1],
  ];
  for (let index = 0; index < chords.length; index += 1) {
    const chord = chords[index];
    for (let step = 0; step < 4; step += 1) {
      const note = chord.notes[pattern[index][step] % chord.notes.length];
      const freq = quantizeFreq(note, totalSec);
      const start = toSample(index * chordLen + step * eighth);
      // 尼龙弦拨奏：快速衰减的复合谐波。
      for (let i = start; i < Math.min(out.length, start + toSample(eighth * 1.6)); i += 1) {
        const t = (i - start) / SAMPLE_RATE;
        const env = pluckEnvelope(0.16, 0.003)(t);
        if (env === 0) {
          continue;
        }
        out[i] +=
          0.16 *
          env *
          (Math.sin(TAU * freq * t) +
            0.5 * Math.sin(TAU * freq * 2 * t) +
            0.28 * Math.sin(TAU * freq * 3 * t) +
            0.14 * Math.sin(TAU * freq * 4 * t));
      }
    }
    // 贝斯：每拍一个短促拨弦低音。
    for (let b = 0; b < 2; b += 1) {
      const freq = quantizeFreq(chord.root, totalSec);
      const start = toSample(index * chordLen + b * beat);
      for (let i = start; i < Math.min(out.length, start + toSample(beat * 0.9)); i += 1) {
        const t = (i - start) / SAMPLE_RATE;
        const env = pluckEnvelope(0.22, 0.004)(t);
        out[i] += 0.13 * env * Math.sin(TAU * freq * t);
      }
    }
  }

  // 轻打击：底鼓在每小节首拍与第三拍；沙锤在每个八分音符。
  for (let b = 0; b < 4; b += 1) {
    const start = toSample(b * beat * 2);
    const length = toSample(0.16);
    for (let i = start; i < Math.min(out.length, start + length); i += 1) {
      const t = (i - start) / SAMPLE_RATE;
      const env = Math.exp(-t / 0.055);
      const sweep = 118 * Math.exp(-t / 0.03) + 44;
      out[i] += 0.22 * env * Math.sin(TAU * sweep * t);
    }
  }
  for (let s = 0; s < 16; s += 1) {
    const start = toSample(s * eighth);
    const length = toSample(0.06);
    addNoise(out, start, length, 0.05, decay(0.022), random);
  }

  normalize(out, 0.85);
  return out;
}

/* -------------------------------------------------------------------------- */
/* SFX 合成                                                                     */
/* -------------------------------------------------------------------------- */

function renderChopHit(totalSec = 0.55) {
  const out = new Float32Array(Math.round(totalSec * SAMPLE_RATE));
  const random = createRandom(0x1001);

  // 低频冲击：90Hz 下扫到 45Hz。
  for (let i = 0; i < out.length; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t / 0.085);
    const sweep = 90 * Math.exp(-t / 0.035) + 45;
    out[i] += 0.55 * env * Math.sin(TAU * sweep * t);
  }
  // 噪声爆裂：木材纤维被劈开的一瞬。
  addNoise(out, 0, toSample(0.16), 0.7, decay(0.035), random);
  // 木质共鸣：几组短促的谐振峰。
  for (const freq of [196, 392, 780]) {
    addTone(out, 0, freq, 0.16, decay(0.09), 2);
  }
  const click = new Float32Array(out.length);
  addNoise(click, 0, toSample(0.03), 0.5, decay(0.006), random);
  lowpass(click, 5200);
  for (let i = 0; i < out.length; i += 1) {
    out[i] += click[i] * 0.8;
  }

  normalize(out, 0.92);
  return out;
}

function renderLogSplit(totalSec = 0.4) {
  const out = new Float32Array(Math.round(totalSec * SAMPLE_RATE));
  const random = createRandom(0x1002);

  // 三次快速劈啪。
  for (const offset of [0, 0.042, 0.095]) {
    const start = toSample(offset);
    addNoise(out, start, toSample(0.06), 0.75, decay(0.012), random);
    for (const freq of [1180, 2360]) {
      addTone(out, start, freq, 0.22, decay(0.035), 1);
    }
  }
  // 尾部的一点低频木头塌陷。
  for (let i = 0; i < out.length; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t / 0.07) * (t > 0.1 ? 1 : 0);
    out[i] += 0.3 * env * Math.sin(TAU * (150 * Math.exp(-t / 0.05) + 70) * t);
  }

  normalize(out, 0.9);
  return out;
}

function renderLogDrop(totalSec = 0.6) {
  const out = new Float32Array(Math.round(totalSec * SAMPLE_RATE));
  const random = createRandom(0x1003);

  // 闷响：低频下滑 + 低通噪声。
  for (let i = 0; i < out.length; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t / 0.11);
    const sweep = 82 * Math.exp(-t / 0.06) + 38;
    out[i] += 0.6 * env * Math.sin(TAU * sweep * t);
  }
  const noise = new Float32Array(out.length);
  addNoise(noise, 0, toSample(0.2), 0.5, decay(0.05), random);
  lowpass(noise, 700);
  for (let i = 0; i < out.length; i += 1) {
    out[i] += noise[i] * 0.75;
  }
  // 落地后的木质敲击。
  addTone(out, 0, 240, 0.14, decay(0.05), 2);

  normalize(out, 0.88);
  return out;
}

function renderFireCrackle(totalSec = 1.2) {
  const out = new Float32Array(Math.round(totalSec * SAMPLE_RATE));
  const random = createRandom(0x1004);

  // 随机短噪声脉冲。
  let cursor = 0;
  while (cursor < out.length) {
    const gap = Math.floor(random() * 0.05 * SAMPLE_RATE);
    cursor += gap;
    if (cursor >= out.length) {
      break;
    }
    const length = toSample(0.004 + random() * 0.012);
    const amp = 0.18 + random() * 0.5;
    const bright = 1800 + random() * 4200;
    addNoise(out, cursor, length, amp, decay(0.004), random);
    addTone(out, cursor, bright, amp * 0.28, decay(0.006), 1);
    cursor += length;
  }
  // 底层火焰嘶声。
  const bed = new Float32Array(out.length);
  addNoise(bed, 0, out.length, 0.05, () => 1, random);
  lowpass(bed, 2200);
  for (let i = 0; i < out.length; i += 1) {
    out[i] += bed[i] * 0.6;
  }

  normalize(out, 0.8);
  return out;
}

function renderFireRise(totalSec = 0.9) {
  const out = new Float32Array(Math.round(totalSec * SAMPLE_RATE));
  const random = createRandom(0x1005);

  // 上行扫频：噪声被一个中心频率从 300Hz 扫到 2600Hz 的载波调制。
  for (let i = 0; i < out.length; i += 1) {
    const t = i / SAMPLE_RATE;
    const x = Math.min(1, t / totalSec);
    const center = 300 * Math.pow(2600 / 300, x);
    const env = Math.sin(Math.PI * x) ** 1.4;
    out[i] += 0.55 * env * (random() * 2 - 1) * Math.sin(TAU * center * t);
    // 低频火势推进。
    const lowEnv = Math.sin(Math.PI * x) ** 2;
    out[i] += 0.3 * lowEnv * Math.sin(TAU * (70 + 40 * x) * t);
  }
  // 尾部的噼啪颗粒。
  let cursor = toSample(0.25);
  while (cursor < out.length) {
    const length = toSample(0.003 + random() * 0.01);
    addNoise(out, cursor, length, 0.3, decay(0.004), random);
    cursor += length + Math.floor(random() * 0.02 * SAMPLE_RATE);
  }

  normalize(out, 0.85);
  return out;
}

function renderSnowStep(totalSec = 0.35) {
  const out = new Float32Array(Math.round(totalSec * SAMPLE_RATE));
  const random = createRandom(0x1006);

  // 粉状噪声：高频成分随时间衰减，模拟雪的松散质感。
  const noise = new Float32Array(out.length);
  addNoise(noise, 0, toSample(0.22), 0.8, decay(0.06), random);
  for (let i = 0; i < noise.length; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t / 0.055) * (1 + 0.35 * Math.sin(TAU * 1400 * t));
    out[i] += noise[i] * env;
  }
  lowpass(out, 5200);
  // 踩实的闷响。
  for (let i = 0; i < out.length; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t / 0.045);
    out[i] += 0.25 * env * Math.sin(TAU * (95 * Math.exp(-t / 0.03) + 55) * t);
  }

  normalize(out, 0.82);
  return out;
}

function renderUiTap(totalSec = 0.12) {
  const out = new Float32Array(Math.round(totalSec * SAMPLE_RATE));
  for (let i = 0; i < out.length; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t / 0.013);
    out[i] += 0.6 * env * Math.sin(TAU * 1420 * t);
    out[i] += 0.2 * env * Math.sin(TAU * 2840 * t);
  }

  normalize(out, 0.8);
  return out;
}

/* -------------------------------------------------------------------------- */
/* WAV 编码与 ffmpeg 封装                                                        */
/* -------------------------------------------------------------------------- */

/** 把 Float32 单声道采样编码成 16-bit PCM WAV。 */
function encodeWav(samples) {
  const dataSize = samples.length * 2;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20); // PCM
  buffer.writeUInt16LE(1, 22); // 单声道
  buffer.writeUInt32LE(SAMPLE_RATE, 24);
  buffer.writeUInt32LE(SAMPLE_RATE * 2, 28);
  buffer.writeUInt16LE(2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < samples.length; i += 1) {
    const clamped = Math.max(-1, Math.min(1, samples[i]));
    buffer.writeInt16LE(Math.round(clamped * 32767), 44 + i * 2);
  }
  return buffer;
}

/** 用 ffmpeg 把 WAV 编码成微信友好的 mp3（44.1kHz / 96kbps / 单声道）。 */
function encodeMp3(wavPath, mp3Path) {
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    wavPath,
    '-c:a',
    'libmp3lame',
    '-b:a',
    MP3_BITRATE,
    '-ac',
    '1',
    '-ar',
    String(SAMPLE_RATE),
    '-map_metadata',
    '-1',
    '-write_xing',
    '1',
    mp3Path,
  ];
  const result = spawnSync(FFMPEG_PATH, args, { encoding: 'utf8' });
  if (result.error) {
    throw new Error(`调用 ffmpeg 失败（${FFMPEG_PATH}）：${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`ffmpeg 编码失败（${result.status}）：${result.stderr}`);
  }
}

/** 用 ffprobe 读取 mp3 时长；ffprobe 不可用时返回 null。 */
function probeDuration(mp3Path) {
  if (!existsSync(FFPROBE_PATH)) {
    return null;
  }
  const result = spawnSync(
    FFPROBE_PATH,
    ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=nw=1:nk=1', mp3Path],
    { encoding: 'utf8' },
  );
  if (result.status !== 0) {
    return null;
  }
  const value = Number.parseFloat(String(result.stdout).trim());
  return Number.isFinite(value) ? value : null;
}

/* -------------------------------------------------------------------------- */
/* 通道 A：ElevenLabs                                                            */
/* -------------------------------------------------------------------------- */

/**
 * 读取 API key：只认环境变量或密钥文件，绝不落到代码 / 日志 / 产物里。
 *
 * 优先级：`ELEVENLABS_API_KEY` 环境变量 > `~/.dsh/secrets/elevenlabs.key`。
 */
function readApiKey() {
  const fromEnv = process.env.ELEVENLABS_API_KEY;
  if (typeof fromEnv === 'string' && fromEnv.trim() !== '') {
    return fromEnv.trim();
  }
  if (existsSync(SECRET_FILE)) {
    const fromFile = readFileSync(SECRET_FILE, 'utf8').trim();
    if (fromFile !== '') {
      return fromFile;
    }
  }
  return null;
}

/**
 * 把 ElevenLabs 的错误响应翻译成一句可执行的中文原因。
 *
 * 官方文档：Music API 需要付费套餐；Sound Effects API 在免费档可用。
 */
function explainElevenLabsError(status, body) {
  if (status === 402 || body.includes('paid_plan_required')) {
    return 'Music API 需要付费套餐（当前 key 为免费档），请升级 ElevenLabs 订阅后重跑本脚本';
  }
  if (status === 401) {
    return 'API key 无效或缺少该接口权限';
  }
  if (status === 429) {
    return '触发并发或频率限制，请稍后重试';
  }
  if (status === 422) {
    return '请求参数不被接受（检查 model_id / duration / prompt 长度）';
  }
  return `HTTP ${status}`;
}

/**
 * 调用 ElevenLabs Music API 生成 BGM。
 *
 * 官方契约：`POST https://api.elevenlabs.io/v1/music`
 * - query `output_format=mp3_44100_128`
 * - body `prompt`（≤4100 字符）、`music_length_ms`（3000–600000）、
 *   `model_id`（`music_v1` / `music_v2` / `music_v2_5`，默认 `music_v1`）、`force_instrumental`
 * - 响应头带 `song-id`，响应体是音频流
 */
async function fetchElevenLabsMusic(apiKey, spec) {
  const url = 'https://api.elevenlabs.io/v1/music?output_format=mp3_44100_128';
  const musicLengthMs = Math.min(600000, Math.max(3000, spec.musicLengthMs ?? 30000));
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    },
    body: JSON.stringify({
      prompt: spec.prompt,
      music_length_ms: musicLengthMs,
      model_id: 'music_v2_5',
      force_instrumental: true,
    }),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw Object.assign(
      new Error(
        `ElevenLabs Music API 失败：${explainElevenLabsError(response.status, detail)}｜${detail.slice(0, 200)}`,
      ),
      {
        status: response.status,
        code: response.status === 402 ? 'paid_plan_required' : 'music_api_error',
      },
    );
  }
  return Buffer.from(await response.arrayBuffer());
}

/**
 * 付费墙降级：用 Sound Effects API 生成**可无缝循环的音乐音床**。
 *
 * 背景：Music API 对免费档返回 HTTP 402 `paid_plan_required`，而 Sound Effects API
 * 在免费档可用，且支持 `loop: true`（首尾匹配的无缝循环）。用它生成
 * 「循环音乐床」是可用的降级方案——素材仍来自 ElevenLabs，只是不再是完整编曲；
 * 升级订阅后重跑 `--only=bgm` 会自动回到 Music API。
 *
 * 官方契约：`POST https://api.elevenlabs.io/v1/sound-generation?output_format=pcm_44100`
 * - `loop` 的语义要求 PCM/WAV，故这里取 PCM（16bit / 44.1kHz / 立体声）
 */
async function fetchElevenLabsLoopBed(apiKey, spec) {
  const url = 'https://api.elevenlabs.io/v1/sound-generation?output_format=pcm_44100';
  const durationSeconds = Math.min(30, Math.max(0.5, spec.loopBedSec ?? 20));
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'audio/pcm',
    },
    body: JSON.stringify({
      text: `Seamless loop, ${spec.prompt}`,
      duration_seconds: durationSeconds,
      prompt_influence: 0.35,
      model_id: 'eleven_text_to_sound_v3',
      loop: true,
    }),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw Object.assign(
      new Error(
        `ElevenLabs 循环音床生成失败：${explainElevenLabsError(response.status, detail)}｜${detail.slice(0, 200)}`,
      ),
      { status: response.status },
    );
  }
  return Buffer.from(await response.arrayBuffer());
}

/** 把 16bit / 44.1kHz / 立体声 PCM 包成 WAV 容器。 */
function pcmToWav(pcmBuffer, channels = 2, sampleRate = SAMPLE_RATE) {
  const dataSize = pcmBuffer.length;
  const buffer = Buffer.alloc(44 + dataSize);
  buffer.write('RIFF', 0, 'ascii');
  buffer.writeUInt32LE(36 + dataSize, 4);
  buffer.write('WAVE', 8, 'ascii');
  buffer.write('fmt ', 12, 'ascii');
  buffer.writeUInt32LE(16, 16);
  buffer.writeUInt16LE(1, 20);
  buffer.writeUInt16LE(channels, 22);
  buffer.writeUInt32LE(sampleRate, 24);
  buffer.writeUInt32LE(sampleRate * channels * 2, 28);
  buffer.writeUInt16LE(channels * 2, 32);
  buffer.writeUInt16LE(16, 34);
  buffer.write('data', 36, 'ascii');
  buffer.writeUInt32LE(dataSize, 40);
  pcmBuffer.copy(buffer, 44);
  return buffer;
}

/**
 * 调用 ElevenLabs Sound Effects API 生成音效。
 *
 * 官方契约：`POST https://api.elevenlabs.io/v1/sound-generation`
 * - query `output_format=mp3_44100_128`
 * - body `text`（必填）、`duration_seconds`（0.5–30）、`prompt_influence`（0–1，默认 0.3）、
 *   `model_id`（`eleven_text_to_sound_v2` 默认但已弃用 / `eleven_text_to_sound_v3` 推荐）、
 *   `loop`（平滑循环，仅 PCM/WAV 有意义）
 */
async function fetchElevenLabsSfx(apiKey, spec) {
  const url = 'https://api.elevenlabs.io/v1/sound-generation?output_format=mp3_44100_128';
  const durationSeconds = Math.min(30, Math.max(0.5, spec.apiDurationSec ?? spec.durationSec ?? 1));
  const response = await fetch(url, {
    method: 'POST',
    headers: {
      'xi-api-key': apiKey,
      'Content-Type': 'application/json',
      Accept: 'audio/mpeg',
    },
    body: JSON.stringify({
      text: spec.text,
      duration_seconds: durationSeconds,
      prompt_influence: 0.4,
      model_id: 'eleven_text_to_sound_v3',
    }),
  });
  if (!response.ok) {
    const detail = await response.text();
    throw new Error(
      `ElevenLabs Sound Effects API 失败：${explainElevenLabsError(response.status, detail)}｜${detail.slice(0, 200)}`,
    );
  }
  return Buffer.from(await response.arrayBuffer());
}

/* -------------------------------------------------------------------------- */
/* 响度归一化                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 解码 mp3 并统计峰值 / 均方根电平。
 *
 * ElevenLabs 的 SFX 模型不做响度归一化，同一批音效之间能差 40 dB
 * （实测 chop_hit 峰值 0.005 而 log_drop 峰值 0.863），直接进游戏会出现
 * 「劈柴声听不见、落木声震耳」的问题，所以资产阶段必须统一响度。
 */
function measureAudioStats(mp3Path) {
  const result = spawnSync(
    FFMPEG_PATH,
    ['-v', 'error', '-i', mp3Path, '-f', 's16le', '-ac', '1', '-ar', String(SAMPLE_RATE), '-'],
    { maxBuffer: 512 * 1024 * 1024 },
  );
  if (result.error || result.status !== 0 || result.stdout.length < 4) {
    return null;
  }
  const samples = new Int16Array(result.stdout.buffer, result.stdout.byteOffset, result.stdout.length / 2);
  let peak = 0;
  let sumSquares = 0;
  for (let i = 0; i < samples.length; i += 1) {
    const value = samples[i] / 32768;
    const abs = Math.abs(value);
    if (abs > peak) {
      peak = abs;
    }
    sumSquares += value * value;
  }
  const rms = Math.sqrt(sumSquares / samples.length);
  const toDb = (value) => (value <= 0 ? -Infinity : Number((20 * Math.log10(value)).toFixed(1)));
  return { peak: Number(peak.toFixed(4)), rms: Number(rms.toFixed(4)), peakDbfs: toDb(peak), rmsDbfs: toDb(rms) };
}

/**
 * 两遍响度归一化：先 EBU R128（loudnorm）统一整体响度，再按峰值补齐增益并限幅。
 *
 * - 第一遍：`loudnorm=I=-18:TP=-1.5:LRA=11`，把整体响度拉到统一的 LUFS；
 * - 第二遍：按实测峰值算增益（上限 `maxGainDb`，避免把噪声底一起抬爆），
 *   再用 `alimiter` 兜底防削波。
 */
function normalizeLoudness(inputPath, outputPath, options = {}) {
  const targetI = options.targetI ?? -18;
  const targetPeak = options.targetPeak ?? 0.85;
  const maxGainDb = options.maxGainDb ?? 12;
  const workDir = dirname(outputPath);

  const pass1 = join(workDir, `.norm1-${basename(outputPath)}`);
  const run = (args) => {
    const result = spawnSync(FFMPEG_PATH, args, { encoding: 'utf8' });
    if (result.error) {
      throw new Error(`调用 ffmpeg 失败（${FFMPEG_PATH}）：${result.error.message}`);
    }
    if (result.status !== 0) {
      throw new Error(`ffmpeg 归一化失败（${result.status}）：${result.stderr}`);
    }
  };

  try {
    run([
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      inputPath,
      '-af',
      `loudnorm=I=${targetI}:TP=-1.5:LRA=11`,
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      '-map_metadata',
      '-1',
      pass1,
    ]);

    const stats = measureAudioStats(pass1);
    let gainDb = 0;
    if (stats && stats.peak > 0.0001) {
      const wanted = 20 * Math.log10(targetPeak / stats.peak);
      gainDb = Number(Math.min(maxGainDb, Math.max(0, wanted)).toFixed(2));
    }

    run([
      '-y',
      '-hide_banner',
      '-loglevel',
      'error',
      '-i',
      pass1,
      '-af',
      `volume=${gainDb}dB,alimiter=limit=0.89:attack=5:release=50`,
      '-c:a',
      'libmp3lame',
      '-b:a',
      '128k',
      '-map_metadata',
      '-1',
      outputPath,
    ]);
    return { gainDb, targetI, targetPeak, stats: measureAudioStats(outputPath) };
  } finally {
    rmSync(pass1, { force: true });
  }
}

/* -------------------------------------------------------------------------- */
/* 无缝循环处理与可验证指标                                                       */
/* -------------------------------------------------------------------------- */

/**
 * 用 ffmpeg 把首尾做等功率交叉淡化，产出真正可无缝循环的 mp3。
 *
 * 做法：把尾部 `fade` 秒与头部 `fade` 秒交叉淡化后拼回主体，
 * 于是「文件尾（= 原始开头）」接「文件头（= 原始结尾的淡出段）」时波形连续。
 */
function makeSeamlessLoop(inputPath, outputPath, fadeSec = 2) {
  const total = probeDuration(inputPath);
  if (total === null || total <= fadeSec * 2 + 0.2) {
    return false;
  }
  const body = total - fadeSec;
  const filter = [
    `[0:a]atrim=0:${body.toFixed(3)},asetpts=N/SR/TB[body]`,
    `[0:a]atrim=${body.toFixed(3)}:${total.toFixed(3)},asetpts=N/SR/TB[tail]`,
    `[0:a]atrim=0:${fadeSec},asetpts=N/SR/TB[head]`,
    `[tail][head]acrossfade=d=${fadeSec}:c1=tri:c2=tri[xf]`,
    `[body][xf]concat=n=2:v=0:a=1[out]`,
  ].join(';');
  const args = [
    '-y',
    '-hide_banner',
    '-loglevel',
    'error',
    '-i',
    inputPath,
    '-filter_complex',
    filter,
    '-map',
    '[out]',
    '-c:a',
    'libmp3lame',
    '-b:a',
    '128k',
    '-map_metadata',
    '-1',
    outputPath,
  ];
  const result = spawnSync(FFMPEG_PATH, args, { encoding: 'utf8' });
  if (result.error) {
    throw new Error(`调用 ffmpeg 失败（${FFMPEG_PATH}）：${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`ffmpeg 无缝循环处理失败（${result.status}）：${result.stderr}`);
  }
  return true;
}

/**
 * 解码 mp3 并测量「循环接缝」相对「曲内最大瞬变」的连续性。
 *
 * - 先裁掉 mp3 解码后首尾的静音填充（encoder delay / padding）；
 * - `seamDelta`：末尾最后一个有效样本与首个有效样本之差（接缝处的跳变）；
 * - `maxDelta`：有效区间内相邻样本的最大跳变；
 * - `ratio = seamDelta / maxDelta`：< 1 表示接缝比曲内最大瞬变更平滑，即可无缝循环。
 */
function measureLoopContinuity(mp3Path) {
  const result = spawnSync(
    FFMPEG_PATH,
    ['-v', 'error', '-i', mp3Path, '-f', 's16le', '-ac', '1', '-ar', String(SAMPLE_RATE), '-'],
    { maxBuffer: 512 * 1024 * 1024 },
  );
  if (result.error || result.status !== 0 || result.stdout.length < 4) {
    return null;
  }
  const samples = new Int16Array(result.stdout.buffer, result.stdout.byteOffset, result.stdout.length / 2);
  const threshold = 200;
  let head = 0;
  while (head < samples.length && Math.abs(samples[head]) < threshold) {
    head += 1;
  }
  let tail = samples.length - 1;
  while (tail > head && Math.abs(samples[tail]) < threshold) {
    tail -= 1;
  }
  if (tail <= head + 1) {
    return null;
  }
  let maxDelta = 0;
  for (let i = head + 1; i <= tail; i += 1) {
    const delta = Math.abs(samples[i] - samples[i - 1]);
    if (delta > maxDelta) {
      maxDelta = delta;
    }
  }
  const seamDelta = Math.abs(samples[tail] - samples[head]);
  return {
    seamDelta,
    maxDelta,
    ratio: maxDelta === 0 ? 0 : Number((seamDelta / maxDelta).toFixed(3)),
  };
}

/* -------------------------------------------------------------------------- */
/* 主流程                                                                       */
/* -------------------------------------------------------------------------- */

function parseArgs(argv) {
  const options = { channel: 'auto', out: AUDIO_ROOT, only: 'all', normalizeOnly: false };
  for (const arg of argv) {
    if (arg.startsWith('--channel=')) {
      options.channel = arg.slice('--channel='.length);
    } else if (arg.startsWith('--out=')) {
      options.out = resolve(process.cwd(), arg.slice('--out='.length));
    } else if (arg.startsWith('--only=')) {
      options.only = arg.slice('--only='.length);
    } else if (arg === '--normalize-only') {
      options.normalizeOnly = true;
    }
  }
  if (!['auto', 'elevenlabs', 'placeholder'].includes(options.channel)) {
    throw new Error(`未知通道：${options.channel}（可选 auto / elevenlabs / placeholder）`);
  }
  if (!['all', 'bgm', 'sfx'].includes(options.only)) {
    throw new Error(`未知范围：${options.only}（可选 all / bgm / sfx）`);
  }
  return options;
}

function sha256(buffer) {
  return createHash('sha256').update(buffer).digest('hex');
}

/**
 * 扫描磁盘上的实际音频文件（key → 绝对路径）。
 *
 * 用于「清单 ↔ 磁盘」一致性核对：局部重跑后清单可能漏掉未重跑那一组的条目，
 * 这里做最后一道保险，保证清单永远与磁盘上的文件一一对应。
 */
function scanAudioFiles(outDir) {
  const found = new Map();
  for (const [dir, type] of [
    [join(outDir, 'bgm'), 'bgm'],
    [join(outDir, 'sfx'), 'sfx'],
  ]) {
    if (!existsSync(dir)) {
      continue;
    }
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.mp3')) {
        continue;
      }
      found.set(name.slice(0, -'.mp3'.length), { path: join(dir, name), type });
    }
  }
  return found;
}

/**
 * 读取上一版清单条目（按 key 索引）。
 *
 * 用途：`--only=bgm` / `--only=sfx` 局部重跑时，未重跑的那一组不能从清单里消失——
 * 清单必须始终与磁盘上的实际文件一一对应。
 */
function readPreviousItems(outDir) {
  const manifestPath = join(outDir, 'manifest.json');
  if (!existsSync(manifestPath)) {
    return new Map();
  }
  try {
    const parsed = JSON.parse(readFileSync(manifestPath, 'utf8'));
    const items = Array.isArray(parsed.items) ? parsed.items : [];
    return new Map(items.map((item) => [item.key, item]));
  } catch {
    return new Map();
  }
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  const apiKey = readApiKey();

  let channel = options.channel;
  if (channel === 'auto') {
    channel = apiKey === null ? 'placeholder' : 'elevenlabs';
  }
  if (channel === 'elevenlabs' && apiKey === null) {
    console.error(
      '需要 ElevenLabs API key：请设置环境变量 ELEVENLABS_API_KEY，或写入 ~/.dsh/secrets/elevenlabs.key',
    );
    process.exitCode = 1;
    return;
  }
  if (!existsSync(FFMPEG_PATH)) {
    console.error(`找不到 ffmpeg：${FFMPEG_PATH}（可用 FFMPEG_PATH 环境变量指定）`);
    process.exitCode = 1;
    return;
  }

  const bgmDir = join(options.out, 'bgm');
  const sfxDir = join(options.out, 'sfx');
  mkdirSync(bgmDir, { recursive: true });
  mkdirSync(sfxDir, { recursive: true });

  const workDir = mkdtempSync(join(tmpdir(), 'emberwood-audio-'));
  const items = [];
  const errors = [];
  const previousItems = readPreviousItems(options.out);

  try {
    // BGM：通道 A 的产物再做一次首尾交叉淡化，得到真正无缝的循环段。
    for (const spec of BGM_SPECS) {
      // 默认走 Music API；若被付费墙挡住，降级为 Sound Effects 循环音床（仍来自 ElevenLabs）。
      let bgmSource = 'elevenlabs';
      const mp3Path = join(bgmDir, `${spec.key}.mp3`);
      let buffer;
      let loopNorm = null;
      if (options.only === 'sfx') {
        const previous = previousItems.get(spec.key);
        if (previous) {
          items.push(previous);
          console.log(`· bgm/${spec.key}.mp3（跳过，沿用清单条目）`);
        }
        continue;
      }
      if (options.normalizeOnly) {
        if (!existsSync(mp3Path)) {
          errors.push({ key: spec.key, type: 'bgm', message: '仅归一化模式：文件不存在' });
          continue;
        }
        const normalizedPath = join(workDir, `${spec.key}.norm.mp3`);
        const norm = normalizeLoudness(mp3Path, normalizedPath, { targetI: -16, targetPeak: 0.8 });
        writeFileSync(mp3Path, readFileSync(normalizedPath));
        const buffer = readFileSync(mp3Path);
        const previous = previousItems.get(spec.key);
        items.push({
          ...(previous ?? {}),
          key: spec.key,
          type: 'bgm',
          path: `assets/audio/bgm/${spec.key}.mp3`,
          durationSec: Number((probeDuration(mp3Path) ?? 0).toFixed(2)),
          source: previous?.source ?? 'placeholder',
          bytes: buffer.byteLength,
          sha256: sha256(buffer),
          normalized: true,
          gainDb: norm.gainDb,
          stats: norm.stats,
        });
        console.log(
          `✓ bgm/${spec.key}.mp3（归一化 +${norm.gainDb}dB，峰值 ${norm.stats?.peakDbfs}dBFS）`,
        );
        continue;
      }
      try {
        if (channel === 'elevenlabs') {
          const rawPath = join(workDir, `${spec.key}.raw.mp3`);
          let raw;
          // 原生无缝循环（loop=true 生成的循环音床）不需要交叉淡化——
          // 实测交叉淡化反而会把首尾本就匹配的素材接缝处弄出断点（接缝比 0.20 → 1.76）。
          let bedLoopNative = false;
          try {
            raw = await fetchElevenLabsMusic(apiKey, spec);
          } catch (musicError) {
            if (musicError.status !== 402) {
              throw musicError;
            }
            // Music API 付费墙：降级到 Sound Effects 的无缝循环音床（素材仍来自 ElevenLabs）。
            const pcm = await fetchElevenLabsLoopBed(apiKey, spec);
            const wavPath = join(workDir, `${spec.key}.loopbed.wav`);
            writeFileSync(wavPath, pcmToWav(pcm));
            const bedMp3 = join(workDir, `${spec.key}.loopbed.mp3`);
            encodeMp3(wavPath, bedMp3);
            raw = readFileSync(bedMp3);
            bgmSource = 'elevenlabs-soundloop';
            bedLoopNative = true;
            console.log(
              `  ↳ Music API 付费墙（402），已降级为 ElevenLabs 无缝循环音床：bgm/${spec.key}.mp3`,
            );
          }
          writeFileSync(rawPath, raw);
          if (bedLoopNative) {
            // 模型原生生成的首尾匹配循环：直接使用，不再做交叉淡化拼接。
            writeFileSync(mp3Path, raw);
          } else {
            // Music API 没有 loop 参数，需要自行做首尾交叉淡化拼回。
            makeSeamlessLoop(rawPath, mp3Path, 2);
          }
          const normalizedPath = join(workDir, `${spec.key}.norm.mp3`);
          const norm = normalizeLoudness(mp3Path, normalizedPath, { targetI: -16, targetPeak: 0.8 });
          writeFileSync(mp3Path, readFileSync(normalizedPath));
          loopNorm = norm;
        } else {
          const wavPath = join(workDir, `${spec.key}.wav`);
          writeFileSync(wavPath, encodeWav(spec.render(spec.durationSec)));
          encodeMp3(wavPath, mp3Path);
        }
        buffer = readFileSync(mp3Path);
      } catch (error) {
        errors.push({ key: spec.key, type: 'bgm', message: error.message });
        console.error(`✗ bgm/${spec.key}.mp3：${error.message}`);
        // 通道 A 失败时保留磁盘上已有的旧文件，并在清单里如实标注来源，
        // 避免「清单没有、磁盘却有」这种静默不一致。
        if (existsSync(mp3Path)) {
          const previous = previousItems.get(spec.key);
          if (previous) {
            items.push({ ...previous, note: `通道 A 生成失败，沿用既有文件：${error.message.split('｜')[0]}` });
          } else {
            buffer = readFileSync(mp3Path);
            const fallbackDuration = probeDuration(mp3Path) ?? spec.durationSec;
            items.push({
              key: spec.key,
              type: 'bgm',
              path: `assets/audio/bgm/${spec.key}.mp3`,
              durationSec: Number(fallbackDuration.toFixed(2)),
              source: 'placeholder',
              loopProcessed: false,
              bytes: buffer.byteLength,
              sha256: sha256(buffer),
              note: `通道 A 生成失败，保留占位文件：${error.message.split('｜')[0]}`,
            });
          }
          console.log(`  ↳ 已保留既有文件 bgm/${spec.key}.mp3（清单已如实标注来源）`);
        }
        continue;
      }
      const durationSec = probeDuration(mp3Path) ?? spec.durationSec;
      const item = {
        key: spec.key,
        type: 'bgm',
        path: `assets/audio/bgm/${spec.key}.mp3`,
        durationSec: Number(durationSec.toFixed(2)),
        source: channel === 'elevenlabs' ? bgmSource : 'placeholder',
        // loopProcessed = 是否做了交叉淡化拼接；loopNative = 模型原生生成的首尾匹配循环。
        loopProcessed: channel === 'elevenlabs' && bgmSource === 'elevenlabs',
        loopNative: bgmSource === 'elevenlabs-soundloop',
        bytes: buffer.byteLength,
        sha256: sha256(buffer),
      };
      if (channel === 'elevenlabs') {
        item.loopContinuity = measureLoopContinuity(mp3Path);
        item.normalized = true;
        item.gainDb = loopNorm?.gainDb ?? 0;
        item.stats = loopNorm?.stats ?? measureAudioStats(mp3Path);
      }
      items.push(item);
      console.log(
        `✓ bgm/${spec.key}.mp3（${item.durationSec}s，${(item.bytes / 1024).toFixed(1)} KB` +
          `${item.loopContinuity ? `，接缝比 ${item.loopContinuity.ratio}` : ''}）`,
      );
    }

    // SFX
    for (const spec of SFX_SPECS) {
      const mp3Path = join(sfxDir, `${spec.key}.mp3`);
      let buffer;
      if (options.only === 'bgm') {
        const previous = previousItems.get(spec.key);
        if (previous) {
          items.push(previous);
          console.log(`· sfx/${spec.key}.mp3（跳过，沿用清单条目）`);
        }
        continue;
      }
      if (options.normalizeOnly) {
        if (!existsSync(mp3Path)) {
          errors.push({ key: spec.key, type: 'sfx', message: '仅归一化模式：文件不存在' });
          continue;
        }
        const normalizedPath = join(workDir, `${spec.key}.norm.mp3`);
        const norm = normalizeLoudness(mp3Path, normalizedPath, { targetI: -18, targetPeak: 0.85 });
        writeFileSync(mp3Path, readFileSync(normalizedPath));
        buffer = readFileSync(mp3Path);
        const previous = previousItems.get(spec.key);
        items.push({
          ...(previous ?? {}),
          key: spec.key,
          type: 'sfx',
          path: `assets/audio/sfx/${spec.key}.mp3`,
          durationSec: Number((probeDuration(mp3Path) ?? 0).toFixed(2)),
          source: previous?.source ?? 'placeholder',
          bytes: buffer.byteLength,
          sha256: sha256(buffer),
          normalized: true,
          gainDb: norm.gainDb,
          stats: norm.stats,
        });
        console.log(
          `✓ sfx/${spec.key}.mp3（归一化 +${norm.gainDb}dB，峰值 ${norm.stats?.peakDbfs}dBFS）`,
        );
        continue;
      }
      try {
        let sfxNorm = null;
        if (channel === 'elevenlabs') {
          buffer = await fetchElevenLabsSfx(apiKey, spec);
          const rawPath = join(workDir, `${spec.key}.raw.mp3`);
          writeFileSync(rawPath, buffer);
          const normalizedPath = join(workDir, `${spec.key}.norm.mp3`);
          sfxNorm = normalizeLoudness(rawPath, normalizedPath, { targetI: -18, targetPeak: 0.85 });
          writeFileSync(mp3Path, readFileSync(normalizedPath));
        } else {
          const wavPath = join(workDir, `${spec.key}.wav`);
          writeFileSync(wavPath, encodeWav(spec.render(spec.durationSec)));
          encodeMp3(wavPath, mp3Path);
          buffer = readFileSync(mp3Path);
        }
      } catch (error) {
        errors.push({ key: spec.key, type: 'sfx', message: error.message });
        console.error(`✗ sfx/${spec.key}.mp3：${error.message}`);
        if (existsSync(mp3Path)) {
          const previous = previousItems.get(spec.key);
          if (previous) {
            items.push({ ...previous, note: `通道 A 生成失败，沿用既有文件：${error.message.split('｜')[0]}` });
          } else {
            buffer = readFileSync(mp3Path);
            const fallbackDuration = probeDuration(mp3Path) ?? spec.durationSec;
            items.push({
              key: spec.key,
              type: 'sfx',
              path: `assets/audio/sfx/${spec.key}.mp3`,
              durationSec: Number(fallbackDuration.toFixed(2)),
              source: 'placeholder',
              bytes: buffer.byteLength,
              sha256: sha256(buffer),
              note: `通道 A 生成失败，保留占位文件：${error.message.split('｜')[0]}`,
            });
          }
          console.log(`  ↳ 已保留既有文件 sfx/${spec.key}.mp3（清单已如实标注来源）`);
        }
        continue;
      }
      const durationSec = probeDuration(mp3Path) ?? spec.durationSec;
      const item = {
        key: spec.key,
        type: 'sfx',
        path: `assets/audio/sfx/${spec.key}.mp3`,
        durationSec: Number(durationSec.toFixed(2)),
        source: channel === 'elevenlabs' ? 'elevenlabs' : 'placeholder',
        bytes: buffer.byteLength,
        sha256: sha256(buffer),
      };
      if (channel === 'elevenlabs') {
        item.normalized = true;
        item.gainDb = sfxNorm?.gainDb ?? 0;
        item.stats = sfxNorm?.stats ?? measureAudioStats(mp3Path);
      }
      items.push(item);
      console.log(
        `✓ sfx/${spec.key}.mp3（${item.durationSec}s，${(item.bytes / 1024).toFixed(1)} KB` +
          `${item.stats ? `，峰值 ${item.stats.peakDbfs}dBFS` : ''}）`,
      );
    }
  } finally {
    rmSync(workDir, { recursive: true, force: true });
  }

  // 清单 ↔ 磁盘 一致性核对：磁盘上有、清单里没有的文件必须补录，否则运行时
  // 会加载「清单之外」的资产，形成静默不一致。
  const listed = new Set(items.map((item) => item.key));
  for (const [key, file] of scanAudioFiles(options.out)) {
    if (listed.has(key)) {
      continue;
    }
    const buffer = readFileSync(file.path);
    const durationSec = probeDuration(file.path) ?? 0;
    items.push({
      key,
      type: file.type,
      path: `assets/audio/${file.type}/${key}.mp3`,
      durationSec: Number(durationSec.toFixed(2)),
      source: 'placeholder',
      bytes: buffer.byteLength,
      sha256: sha256(buffer),
      note: '本次未重新生成，按磁盘实际文件补录',
    });
    console.log(`⚠ ${file.type}/${key}.mp3 不在清单中，已按磁盘实际补录`);
  }

  const manifest = {
    generatedAt: new Date().toISOString(),
    channel: channel === 'elevenlabs' ? 'elevenlabs' : 'placeholder',
    sampleRate: SAMPLE_RATE,
    bitrate: channel === 'elevenlabs' ? '128k' : MP3_BITRATE,
    items,
    errors,
  };
  writeFileSync(join(options.out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`);

  const totalBytes = items.reduce((sum, item) => sum + item.bytes, 0);
  console.log(
    `\n完成：${items.length} 个文件，合计 ${(totalBytes / 1024).toFixed(1)} KB，通道 ${manifest.channel}` +
      `${errors.length > 0 ? `，${errors.length} 项失败` : ''}`,
  );
  console.log(`清单：${join(options.out, 'manifest.json')}`);
  if (errors.length > 0) {
    process.exitCode = 1;
  }
}

/** 导出合成函数，便于单独调试与复用（不影响直接执行的入口行为）。 */
export {
  renderCampBgm,
  renderChopBgm,
  renderChopHit,
  renderLogSplit,
  renderLogDrop,
  renderFireCrackle,
  renderFireRise,
  renderSnowStep,
  renderUiTap,
  encodeWav,
  makeSeamlessLoop,
  measureLoopContinuity,
};

const invokedDirectly =
  process.argv[1] !== undefined && import.meta.url === pathToFileURL(process.argv[1]).href;

if (invokedDirectly) {
  await main();
}
