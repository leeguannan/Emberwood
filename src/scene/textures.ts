/**
 * Emberwood（燃薪）· 劈柴专注视角场景 · 材质与贴图管线 · 贴图库
 *
 * 本模块把两条贴图来源统一成 `types.ts` 约定的 `TextureLibrary`：
 *
 *   1. KTX2 烘焙管线（优先路径，商业级资产）
 *      - 用 `three/examples/jsm/loaders/KTX2Loader.js` 加载 Basis Universal 压缩贴图；
 *      - 文件命名约定：`<baseUrl>/<set>_<map>_<size>.ktx2`，
 *        `set` ∈ {bark, endgrain, heartwood, ground}，
 *        `map` ∈ {albedo, normal, roughness, ao}，
 *        `size` 由 `config.TEXTURE_SETS` 决定（albedo/normal/ao = 1024，roughness = 512）；
 *      - 每套贴图的四张用 `Promise.allSettled` 并发加载，**任何一张失败都不抛异常**：
 *        该套贴图整体回落到程序化贴图，已成功加载的贴图会被释放，避免显存泄漏；
 *      - 只有「一套贴图的四张全部来自 KTX2」才算这套贴图烘焙成功；
 *      - 库级开关 `usingBakedKtx2` = 四套贴图全部烘焙成功时才为 true。
 *
 *   2. 程序化兜底贴图（纯 TS，零 DOM）
 *      - **不使用** `document.createElement('canvas')`：直接合成 `Uint8Array` 像素数据，
 *        再用 `THREE.DataTexture` 上传，因此在微信小游戏 / Node 等无 DOM 环境同样可用；
 *      - 高度场由确定性伪随机（mulberry32）+ 可平铺的周期性值噪声 / fbm 合成；
 *      - 法线贴图由高度场做 3×3 Sobel 差分得到切线空间法线（RGB，线性数据）；
 *      - AO 贴图由大半径模糊后的高度场与原高度场的差值近似遮蔽（灰度，线性数据）；
 *      - 粗糙度贴图由高度场 / 噪声映射为灰度（线性数据）。
 *
 * 颜色空间约定：albedo 为 sRGB（`SRGBColorSpace`）；normal / roughness / ao 为线性数据
 * （`NoColorSpace`）。所有贴图尺寸单位为像素（px），场景长度单位为米（m）。
 */

import {
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  LinearMipmapLinearFilter,
  NoColorSpace,
  RepeatWrapping,
  RGBAFormat,
  SRGBColorSpace,
  UnsignedByteType,
  type ColorSpace,
  type Texture,
} from 'three';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';

import { CANOPY, GROUND_ROOTS, MATERIALS, SAWDUST, TEXTURE_SETS } from './config.ts';
import type { PbrTextureSet, TextureLibrary, TextureLibraryOptions } from './types.ts';

/* -------------------------------------------------------------------------- */
/* 常量                                                                        */
/* -------------------------------------------------------------------------- */

/** 四套 PBR 贴图的内部名字（与 `config.TEXTURE_SETS` 的键一一对应）。 */
type SetKey = 'bark' | 'endGrain' | 'heartwood' | 'ground';

/** PBR 通道名。 */
type PbrMapKind = 'albedo' | 'normal' | 'roughness' | 'ao';

/** 贴图集合的固定顺序（同时决定 KTX2 加载的发起顺序）。 */
const SET_ORDER: readonly SetKey[] = ['bark', 'endGrain', 'heartwood', 'ground'];

/** Basis 转码器（`basis_transcoder.js` + `.wasm`）的默认目录。 */
const DEFAULT_TRANSCODER_PATH = 'three/examples/jsm/libs/basis/';

/** 树冠 cookie 的最低亮度（0~1），避免聚光灯边缘被完全切黑。 */
const COOKIE_FLOOR = 0.14;

/**
 * 程序化贴图的随机种子。
 *
 * `config.ts` 没有单独定义贴图种子，这里用 config 中已有的三个种子做确定性组合，
 * 保证「同一份 config 永远产出同一批贴图」，同时不同贴图套之间互不相关。
 */
const SEEDS: Record<SetKey, number> = {
  bark: CANOPY.seed + SAWDUST.seed,
  endGrain: CANOPY.seed + GROUND_ROOTS.seed,
  heartwood: CANOPY.seed * 3 + GROUND_ROOTS.seed,
  ground: SAWDUST.seed * 7 + GROUND_ROOTS.seed * 3,
};

/** 各套贴图的法线梯度放大系数（越大凹凸越夸张）。 */
const NORMAL_STRENGTH: Record<SetKey, number> = {
  bark: 6,
  endGrain: 5,
  heartwood: 4,
  ground: 7,
};

/** 各套贴图的 AO 差值放大系数。 */
const AO_STRENGTH: Record<SetKey, number> = {
  bark: 5,
  endGrain: 4.5,
  heartwood: 4,
  ground: 5.5,
};

/** 各套贴图的高度场 + albedo 生成器（函数声明会被提升，可安全前向引用）。 */
const BUILDERS: Record<SetKey, (params: SetBuildParams) => ProceduralMaps> = {
  bark: buildBarkMaps,
  endGrain: buildEndGrainMaps,
  heartwood: buildHeartwoodMaps,
  ground: buildGroundMaps,
};

/* -------------------------------------------------------------------------- */
/* 贴图规格                                                                    */
/* -------------------------------------------------------------------------- */

/** 一套贴图的规格：KTX2 文件名前缀、贴图尺寸（px）与 UV 平铺次数。 */
interface SetSpec {
  /** KTX2 文件名前缀（小写，区别于 `config.TEXTURE_SETS` 的驼峰键）。 */
  readonly fileKey: string;
  /** Albedo / Normal / AO 尺寸（px）。 */
  readonly size: number;
  /** Roughness 尺寸（px）。 */
  readonly roughnessSize: number;
  /** UV 平铺次数。 */
  readonly repeat: { readonly u: number; readonly v: number };
}

/** 四套贴图的规格表（数值全部来自 `config.TEXTURE_SETS`）。 */
const SET_SPECS: Record<SetKey, SetSpec> = {
  bark: { fileKey: 'bark', ...TEXTURE_SETS.bark },
  endGrain: { fileKey: 'endgrain', ...TEXTURE_SETS.endGrain },
  heartwood: { fileKey: 'heartwood', ...TEXTURE_SETS.heartwood },
  ground: { fileKey: 'ground', ...TEXTURE_SETS.ground },
};

/* -------------------------------------------------------------------------- */
/* 确定性噪声工具                                                              */
/* -------------------------------------------------------------------------- */

/** 把数值夹到 [0, 1]。 */
function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** 标准 smoothstep 插值。 */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge0 === edge1) {
    return x < edge0 ? 0 : 1;
  }
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/**
 * mulberry32 伪随机数发生器。
 *
 * 返回一个产生 [0, 1) 均匀分布的函数；同一 seed 永远得到同一序列。
 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 二维整数格点哈希，返回 [0, 1)。 */
function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 把索引折回 [0, period)，用于平铺采样。 */
function wrapIndex(index: number, period: number): number {
  const wrapped = index % period;
  return wrapped < 0 ? wrapped + period : wrapped;
}

/**
 * 可平铺的二维值噪声。
 *
 * 格点坐标按 `periodX / periodY` 取模，因此当输入坐标在整数个周期两端对齐时，
 * 噪声在接缝处连续——贴图可以无缝平铺。
 */
function valueNoisePeriodic(
  x: number,
  y: number,
  seed: number,
  periodX: number,
  periodY: number,
): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const xa = wrapIndex(x0, periodX);
  const xb = wrapIndex(x0 + 1, periodX);
  const ya = wrapIndex(y0, periodY);
  const yb = wrapIndex(y0 + 1, periodY);
  const n00 = hash2(xa, ya, seed);
  const n10 = hash2(xb, ya, seed);
  const n01 = hash2(xa, yb, seed);
  const n11 = hash2(xb, yb, seed);
  const lower = n00 + (n10 - n00) * sx;
  const upper = n01 + (n11 - n01) * sx;
  return lower + (upper - lower) * sy;
}

/**
 * 可平铺的分形布朗运动（fbm）。
 *
 * @param octaves 倍频层数（越多细节越丰富，耗时线性增长）。
 * @param periodX 第一层在 X 方向的格点周期（必须与坐标跨度一致才能无缝平铺）。
 * @param periodY 第一层在 Y 方向的格点周期。
 */
function fbmPeriodic(
  x: number,
  y: number,
  seed: number,
  octaves: number,
  periodX: number,
  periodY: number,
): number {
  let sum = 0;
  let amplitude = 0.5;
  let norm = 0;
  let px = x;
  let py = y;
  let cx = periodX;
  let cy = periodY;
  for (let i = 0; i < octaves; i += 1) {
    sum += valueNoisePeriodic(px, py, seed + i * 1013, cx, cy) * amplitude;
    norm += amplitude;
    amplitude *= 0.5;
    px *= 2;
    py *= 2;
    cx *= 2;
    cy *= 2;
  }
  return sum / norm;
}

/* -------------------------------------------------------------------------- */
/* 像素写入与派生贴图                                                          */
/* -------------------------------------------------------------------------- */

/** 往 RGBA 缓冲写一个像素（颜色按 sRGB 分量直接写入）。 */
function writeRgba(buffer: Uint8Array, index: number, r: number, g: number, b: number, a = 1): void {
  const offset = index * 4;
  buffer[offset] = Math.round(clamp01(r) * 255);
  buffer[offset + 1] = Math.round(clamp01(g) * 255);
  buffer[offset + 2] = Math.round(clamp01(b) * 255);
  buffer[offset + 3] = Math.round(clamp01(a) * 255);
}

/**
 * 环形可平铺的盒式模糊（水平 + 垂直两趟滑动窗口，O(n)）。
 */
function boxBlurWrap(source: Float32Array, size: number, radius: number): Float32Array {
  const temp = new Float32Array(source.length);
  const result = new Float32Array(source.length);
  const window = radius * 2 + 1;
  for (let y = 0; y < size; y += 1) {
    const row = y * size;
    let sum = 0;
    for (let k = -radius; k <= radius; k += 1) {
      sum += source[row + wrapIndex(k, size)];
    }
    for (let x = 0; x < size; x += 1) {
      temp[row + x] = sum / window;
      sum -= source[row + wrapIndex(x - radius, size)];
      sum += source[row + wrapIndex(x + radius + 1, size)];
    }
  }
  for (let x = 0; x < size; x += 1) {
    let sum = 0;
    for (let k = -radius; k <= radius; k += 1) {
      sum += temp[wrapIndex(k, size) * size + x];
    }
    for (let y = 0; y < size; y += 1) {
      result[y * size + x] = sum / window;
      sum -= temp[wrapIndex(y - radius, size) * size + x];
      sum += temp[wrapIndex(y + radius + 1, size) * size + x];
    }
  }
  return result;
}

/**
 * 由高度场生成切线空间法线贴图（3×3 Sobel 差分）。
 *
 * @param strength 梯度放大系数（无量纲）：越大凹凸越夸张。
 */
function buildNormalMap(height: Float32Array, size: number, strength: number): Uint8Array {
  const buffer = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const ym = wrapIndex(y - 1, size);
    const yp = wrapIndex(y + 1, size);
    for (let x = 0; x < size; x += 1) {
      const xm = wrapIndex(x - 1, size);
      const xp = wrapIndex(x + 1, size);
      const h00 = height[ym * size + xm];
      const h10 = height[ym * size + x];
      const h20 = height[ym * size + xp];
      const h01 = height[y * size + xm];
      const h21 = height[y * size + xp];
      const h02 = height[yp * size + xm];
      const h12 = height[yp * size + x];
      const h22 = height[yp * size + xp];
      // du 沿 +U（列号递增）；dRow 沿行号递增。
      // DataTexture.flipY = false，+V 方向对应行号递减，故法线 Y 分量取 dRow。
      const du = h20 + 2 * h10 + h00 - (h22 + 2 * h12 + h02);
      const dRow = h02 + 2 * h01 + h00 - (h22 + 2 * h21 + h20);
      const nx = -du * strength;
      const ny = dRow * strength;
      const nz = 1;
      const inv = 1 / Math.hypot(nx, ny, nz);
      const index = y * size + x;
      writeRgba(buffer, index, nx * inv * 0.5 + 0.5, ny * inv * 0.5 + 0.5, nz * inv * 0.5 + 0.5);
    }
  }
  return buffer;
}

/**
 * 由高度场与其模糊版本的差值近似环境光遮蔽。
 *
 * 凹处（低于局部平均高度）被判定为被遮挡，输出偏暗；凸处保持接近 1。
 *
 * @param strength 差值放大系数（无量纲）。
 */
function buildAoMap(
  height: Float32Array,
  blurred: Float32Array,
  size: number,
  strength: number,
): Uint8Array {
  const buffer = new Uint8Array(size * size * 4);
  for (let i = 0; i < size * size; i += 1) {
    const occlusion = clamp01(1 + (height[i] - blurred[i]) * strength);
    const value = 0.25 + 0.75 * occlusion;
    writeRgba(buffer, i, value, value, value);
  }
  return buffer;
}

/**
 * 生成粗糙度贴图（灰度，线性数据）。
 *
 * 采样自 `size` 尺寸的高度场，按 `roughnessSize` 降采样；
 * `curve` 返回 0..1 的粗糙度模数，最终粗糙度 = 材质 roughness × 该值。
 */
function buildRoughnessMap(
  height: Float32Array,
  size: number,
  roughnessSize: number,
  curve: (u: number, v: number, h: number) => number,
): Uint8Array {
  const buffer = new Uint8Array(roughnessSize * roughnessSize * 4);
  const step = size / roughnessSize;
  for (let y = 0; y < roughnessSize; y += 1) {
    const v = (y + 0.5) / roughnessSize;
    const sy = Math.min(size - 1, Math.floor(y * step));
    for (let x = 0; x < roughnessSize; x += 1) {
      const u = (x + 0.5) / roughnessSize;
      const sx = Math.min(size - 1, Math.floor(x * step));
      const value = clamp01(curve(u, v, height[sy * size + sx]));
      writeRgba(buffer, y * roughnessSize + x, value, value, value);
    }
  }
  return buffer;
}

/** 一套程序化贴图的四张像素数据。 */
interface ProceduralMaps {
  readonly albedo: Uint8Array;
  readonly normal: Uint8Array;
  readonly roughness: Uint8Array;
  readonly ao: Uint8Array;
}

/** 一套贴图在生成时用到的参数。 */
interface SetBuildParams {
  /** Albedo / Normal / AO 尺寸（px）。 */
  readonly size: number;
  /** Roughness 尺寸（px）。 */
  readonly roughnessSize: number;
  /** 随机种子。 */
  readonly seed: number;
  /** 法线梯度放大系数。 */
  readonly normalStrength: number;
  /** AO 差值放大系数。 */
  readonly aoStrength: number;
}

/**
 * 由高度场 + 已算好的 albedo 组装完整的一套四通道贴图。
 */
function assembleMaps(
  params: SetBuildParams,
  height: Float32Array,
  albedo: Uint8Array,
  roughnessCurve: (u: number, v: number, h: number) => number,
): ProceduralMaps {
  const size = params.size;
  const blurRadius = Math.max(2, Math.round(size / 32));
  const blurred = boxBlurWrap(height, size, blurRadius);
  return {
    albedo,
    normal: buildNormalMap(height, size, params.normalStrength),
    roughness: buildRoughnessMap(height, size, params.roughnessSize, roughnessCurve),
    ao: buildAoMap(height, blurred, size, params.aoStrength),
  };
}

/* -------------------------------------------------------------------------- */
/* 四套程序化贴图                                                              */
/* -------------------------------------------------------------------------- */

/**
 * 树皮基色（sRGB 0..1 空间的线性写法，最终乘以 tone 起伏）。
 *
 * 目标观感：偏暖的深棕橡木/松木 —— 红棕倾向、亮度压在中低调，
 * 不再出现"浅白底 + 黑点"的白桦斑驳感。
 */
const BARK_BASE_R = 0.34;
const BARK_BASE_G = 0.225;
const BARK_BASE_B = 0.138;

/**
 * 树皮：纵向拉长的纤维沟槽 + 深色裂缝，灰褐色调。
 *
 * 高度场用「U 方向高频、V 方向低频」的各向异性 fbm —— 在 V（纵向）方向强相关、
 * 在 U（横向）方向弱相关，于是形成竖直纤维；再叠一层低频脊状噪声取阈值得到裂缝。
 */
function buildBarkMaps(params: SetBuildParams): ProceduralMaps {
  const { size, seed } = params;
  const height = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const fiberPeriodU = 24;
  const fiberPeriodV = 3;
  const crackPeriodU = 8;
  const crackPeriodV = 2;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const fiber = fbmPeriodic(
        u * fiberPeriodU,
        v * fiberPeriodV,
        seed,
        4,
        fiberPeriodU,
        fiberPeriodV,
      );
      const crackNoise = fbmPeriodic(
        u * crackPeriodU + 3.7,
        v * crackPeriodV,
        seed + 991,
        3,
        crackPeriodU,
        crackPeriodV,
      );
      const crack = smoothstep(0.56, 0.72, crackNoise);
      const h = clamp01((fiber * 0.78 - crack * 0.5) * 0.9 + 0.42);
      const index = y * size + x;
      height[index] = h;

      const tint = fbmPeriodic(u * 3, v * 3, seed + 55, 2, 3, 3);
      // 明暗动态范围收窄：旧的 0.66~1.32 跨度过大 —— 亮部被抬到近白、读成
      // "白桦皮"，暗部又直接掉成黑点，整根木头看着像麻子脸。现在把亮部压下来、
      // 暗部抬起来，让纹理读成"木"而不是"斑点"。
      const shade = 0.82 + 0.3 * h;
      const darken = 1 - crack * 0.5;
      const tone = (0.9 + 0.2 * tint) * shade * darken;
      // 基色改成偏暖的深棕橡木/松木（红棕倾向），而不是偏白的灰褐。
      writeRgba(albedo, index, BARK_BASE_R * tone, BARK_BASE_G * tone, BARK_BASE_B * tone);
    }
  }
  return assembleMaps(params, height, albedo, (u, v, h) => {
    const grain = fbmPeriodic(u * 32, v * 32, params.seed + 77, 2, 32, 32);
    // 高频颗粒权重调低：u*32 的噪点会在近处读成高频麻点。
    return 0.88 + 0.1 * grain - 0.06 * h;
  });
}

/**
 * 年轮端面：同心年轮 + 髓射线，中心略暗并带心材色偏。
 *
 * 半径 = 到偏移中心的距离，年轮相位被 fbm 扰动形成不规则年轮；
 * 晚材（窄深色带）与早材（宽浅色带）分别着色。
 */
function buildEndGrainMaps(params: SetBuildParams): ProceduralMaps {
  const { size, seed } = params;
  const height = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const centerX = 0.53;
  const centerY = 0.46;
  const ringCount = 22;
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const dx = u - centerX;
      const dy = v - centerY;
      const distance = Math.hypot(dx, dy);
      const warp = fbmPeriodic(u * 6, v * 6, seed, 3, 6, 6);
      const rings = distance * ringCount + (warp - 0.5) * 2.2;
      const phase = rings - Math.floor(rings);
      const ring = 0.5 + 0.5 * Math.cos(phase * Math.PI * 2);
      const late = smoothstep(0.7, 0.86, phase) * (1 - smoothstep(0.88, 0.98, phase));
      // 髓射线：沿半径方向的细密放射条纹（44 为偶数，保证 ±π 处不断裂）。
      const angle = Math.atan2(dy, dx);
      const ray = Math.abs(Math.sin(angle * 44 + warp * 5));
      const h = clamp01(ring * 0.68 + late * 0.26 + (1 - ray) * 0.06);
      const index = y * size + x;
      height[index] = h;

      const core = 1 - smoothstep(0.02, 0.18, distance);
      const shade = (0.72 + 0.4 * h) * (1 - core * 0.18);
      // 早材（浅黄褐）→ 晚材（深褐）→ 靠近圆心的心材色（红褐）。
      const earlyR = 0.8;
      const earlyG = 0.69;
      const earlyB = 0.49;
      const lateR = 0.5;
      const lateG = 0.36;
      const lateB = 0.22;
      const heartR = 0.58;
      const heartG = 0.37;
      const heartB = 0.23;
      const mix = late * 0.75;
      const baseR = earlyR + (lateR - earlyR) * mix;
      const baseG = earlyG + (lateG - earlyG) * mix;
      const baseB = earlyB + (lateB - earlyB) * mix;
      const r = (baseR + (heartR - baseR) * core) * shade;
      const g = (baseG + (heartG - baseG) * core) * shade;
      const b = (baseB + (heartB - baseB) * core) * shade;
      writeRgba(albedo, index, r, g, b);
    }
  }
  return assembleMaps(params, height, albedo, (u, v, h) => 0.88 + 0.12 * (1 - h));
}

/**
 * 心材内剖面：细密的丝状纤维条纹，暖浅黄。
 *
 * 纤维沿 +U 方向拉长：U 低频（3）、V 高频（32），于是条纹沿 U 延伸。
 */
function buildHeartwoodMaps(params: SetBuildParams): ProceduralMaps {
  const { size, seed } = params;
  const height = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      // 纤维沿 V 方向（竖直）延伸：纵向劈开的切面上，木纹是顺着木轴的丝缕，
      // 若按 U 排列会变成横向条纹，视觉上读成一块平板而不是劈开的木头。
      const fiber = fbmPeriodic(u * 30, v * 3, seed, 3, 30, 3);
      // 更细的丝缕叠加，制造纵深。
      const fine = fbmPeriodic(u * 90, v * 4, seed + 31, 2, 90, 4);
      // 顺纹的深色劈口裂纹：劈柴常沿髓心纵向裂开。
      const raw = fbmPeriodic(u * 14, v * 2, seed + 61, 2, 14, 2);
      const check = Math.pow(Math.max(0, raw - 0.6) / 0.4, 2);
      const blotch = fbmPeriodic(u * 5, v * 5, seed + 17, 2, 5, 5);
      const h = clamp01(fiber * 0.54 + fine * 0.22 + blotch * 0.24);
      const index = y * size + x;
      height[index] = h;

      // 暖奶油色：不能过亮，否则在日光下会被打爆成一张白纸片。
      const shade = 0.72 + 0.42 * h;
      const tone = shade * (0.92 + 0.14 * blotch) * (1 - 0.45 * check);
      writeRgba(albedo, index, 0.74 * tone, 0.62 * tone, 0.42 * tone);
    }
  }
  return assembleMaps(params, height, albedo, (u, v, h) => 0.82 + 0.18 * (1 - h));
}

/**
 * 地面：斑驳林地土壤 + 苔藓斑块 + 少量落叶碎屑色斑。
 *
 * 落叶碎屑先按随机点直接绘制到独立的强度/颜色缓冲，再与土壤颜色混合。
 */
function buildGroundMaps(params: SetBuildParams): ProceduralMaps {
  const { size, seed } = params;
  const height = new Float32Array(size * size);
  const albedo = new Uint8Array(size * size * 4);
  const litterAmount = new Float32Array(size * size);
  const litterColor = new Uint8Array(size * size * 3);

  // 落叶碎屑：确定性随机撒点 + 软边小圆斑（sRGB 反射率，整体偏暖褐）。
  const litterPalette: ReadonlyArray<readonly [number, number, number]> = [
    [0.42, 0.31, 0.16],
    [0.36, 0.2, 0.09],
    [0.22, 0.16, 0.09],
    [0.46, 0.37, 0.23],
  ];
  const random = mulberry32(seed);
  // 碎屑数量要克制：铺得太密会在地面上读成一片橙色噪点。
  const litterCount = 320;
  for (let i = 0; i < litterCount; i += 1) {
    const cx = random() * size;
    const cy = random() * size;
    const radius = 2.4 + random() * 4.2;
    const palette = litterPalette[Math.floor(random() * litterPalette.length) % litterPalette.length];
    const x0 = Math.max(0, Math.floor(cx - radius));
    const x1 = Math.min(size - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const y1 = Math.min(size - 1, Math.ceil(cy + radius));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const distance = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const amount = 1 - smoothstep(radius * 0.55, radius, distance);
        if (amount <= 0) {
          continue;
        }
        const index = y * size + x;
        if (amount > litterAmount[index]) {
          litterAmount[index] = amount;
          litterColor[index * 3] = Math.round(clamp01(palette[0]) * 255);
          litterColor[index * 3 + 1] = Math.round(clamp01(palette[1]) * 255);
          litterColor[index * 3 + 2] = Math.round(clamp01(palette[2]) * 255);
        }
      }
    }
  }

  for (let y = 0; y < size; y += 1) {
    const v = y / size;
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const index = y * size + x;
      const soil = fbmPeriodic(u * 7, v * 7, seed, 4, 7, 7);
      const grain = fbmPeriodic(u * 40, v * 40, seed + 5, 2, 40, 40);
      // 苔藓只出现在低频块状处且强度压低：过强的绿会读成"地上的藻斑"。
      const moss = smoothstep(0.54, 0.82, fbmPeriodic(u * 4, v * 4, seed + 31, 3, 4, 4));
      // 草皮分两个尺度铺开：中尺度成片 + 细尺度成簇，避免整片死平。
      const lawn = smoothstep(0.4, 0.76, fbmPeriodic(u * 9, v * 9, seed + 97, 3, 9, 9));
      const blade = smoothstep(0.3, 0.7, fbmPeriodic(u * 26, v * 26, seed + 53, 2, 26, 26));
      const litter = litterAmount[index];
      const h = clamp01(soil * 0.62 + grain * 0.26 + litter * 0.22);
      height[index] = h;

      const shade = 0.74 + 0.46 * h;
      // 底色：温暖的腐殖土（暖褐）。
      let r = 0.3 * shade;
      let g = 0.245 * shade;
      let b = 0.165 * shade;
      // 草皮：低饱和暖绿，不做荧光绿。
      const grass = Math.max(lawn * 0.68, blade * 0.5);
      r += (0.225 * shade - r) * grass;
      g += (0.3 * shade - g) * grass;
      b += (0.14 * shade - b) * grass;
      // 苔藓：冷调深绿，低强度。
      r += (0.14 * shade - r) * moss * 0.5;
      g += (0.225 * shade - g) * moss * 0.5;
      b += (0.115 * shade - b) * moss * 0.5;
      // 针叶落叶碎屑：直接混入碎屑颜色。
      r += (litterColor[index * 3] / 255 - r) * litter;
      g += (litterColor[index * 3 + 1] / 255 - g) * litter;
      b += (litterColor[index * 3 + 2] / 255 - b) * litter;
      writeRgba(albedo, index, r, g, b);
    }
  }
  return assembleMaps(params, height, albedo, (u, v, h) => 0.88 + 0.12 * h);
}

/* -------------------------------------------------------------------------- */
/* 树冠斑驳 cookie                                                             */
/* -------------------------------------------------------------------------- */

/**
 * 树冠斑驳 cookie：1024×1024 灰度贴图，供 `SpotLight.map` 使用。
 *
 * 由 `config.CANOPY` 描述的若干柔边亮斑叠加在「中心亮、边缘暗」的渐晕上，
 * 模拟树冠缝隙漏下的阳光。
 */
function buildCanopyCookie(size: number): DataTexture {
  const blobBuffer = new Float32Array(size * size);
  const random = mulberry32(CANOPY.seed);
  for (let i = 0; i < CANOPY.blobs; i += 1) {
    // 亮斑中心铺满整张图（不是只堆在中央），才有真实的斑驳感。
    const cx = random() * size;
    const cy = random() * size;
    const radius = CANOPY.blobRadius * (0.32 + random() * 0.62) * size;
    const inner = radius * (1 - CANOPY.blobSoftness);
    const x0 = Math.max(0, Math.floor(cx - radius));
    const x1 = Math.min(size - 1, Math.ceil(cx + radius));
    const y0 = Math.max(0, Math.floor(cy - radius));
    const y1 = Math.min(size - 1, Math.ceil(cy + radius));
    for (let y = y0; y <= y1; y += 1) {
      for (let x = x0; x <= x1; x += 1) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        const amount = 1 - smoothstep(inner, radius, d);
        if (amount <= 0) {
          continue;
        }
        const index = y * size + x;
        blobBuffer[index] = Math.min(1, blobBuffer[index] + amount);
      }
    }
  }

  const buffer = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    const v = (y + 0.5) / size;
    for (let x = 0; x < size; x += 1) {
      const u = (x + 0.5) / size;
      const index = y * size + x;
      const distance = Math.hypot(u - 0.5, v - 0.5) * Math.SQRT2;
      const vignette = 1 - smoothstep(0.3, 0.92, distance);
      // 底部留一点基础亮度，避免聚光灯边缘被完全切黑（与场景环境光留出余量）。
      const light = clamp01(COOKIE_FLOOR + vignette * 0.3 + blobBuffer[index] * 0.72);
      writeRgba(buffer, index, light, light, light);
    }
  }

  const texture = new DataTexture(buffer, size, size, RGBAFormat, UnsignedByteType);
  texture.name = 'canopy-cookie';
  texture.colorSpace = SRGBColorSpace;
  texture.wrapS = ClampToEdgeWrapping;
  texture.wrapT = ClampToEdgeWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.needsUpdate = true;
  return texture;
}

/* -------------------------------------------------------------------------- */
/* 贴图创建与 KTX2 管线                                                        */
/* -------------------------------------------------------------------------- */

/** 拼接资源 URL，避免出现双斜杠。 */
function joinUrl(baseUrl: string, fileName: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '');
  return trimmed.length > 0 ? `${trimmed}/${fileName}` : fileName;
}

/**
 * 读取 Basis 转码器目录。
 *
 * `types.ts` 的 `TextureLibraryOptions` 未定义该字段，这里以可选扩展字段的形式读取，
 * 缺省时使用 `three/examples/jsm/libs/basis/`。
 */
function resolveTranscoderPath(options: TextureLibraryOptions): string {
  const extra = options as { readonly transcoderPath?: unknown };
  const value = extra.transcoderPath;
  return typeof value === 'string' && value.length > 0 ? value : DEFAULT_TRANSCODER_PATH;
}

/** 程序化贴图 → `DataTexture`（统一采样设置）。 */
function createDataTexture(
  data: Uint8Array,
  size: number,
  colorSpace: ColorSpace,
  repeat: { readonly u: number; readonly v: number },
  anisotropy: number,
  name: string,
): DataTexture {
  const texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  texture.name = name;
  texture.colorSpace = colorSpace;
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = true;
  texture.anisotropy = anisotropy;
  texture.repeat.set(repeat.u, repeat.v);
  texture.needsUpdate = true;
  return texture;
}

/** 统一的采样设置（KTX2 贴图自带 mip 链，不重新生成 mipmap）。 */
function configureBakedTexture(
  texture: Texture,
  map: PbrMapKind,
  repeat: { readonly u: number; readonly v: number },
  anisotropy: number,
): void {
  texture.wrapS = RepeatWrapping;
  texture.wrapT = RepeatWrapping;
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.generateMipmaps = false;
  texture.anisotropy = anisotropy;
  texture.repeat.set(repeat.u, repeat.v);
  texture.colorSpace = map === 'albedo' ? SRGBColorSpace : NoColorSpace;
  texture.needsUpdate = true;
}

/** KTX2 文件名：`<set>_<map>_<size>.ktx2`。 */
function ktx2FileName(setKey: string, map: PbrMapKind, size: number): string {
  return `${setKey}_${map}_${size}.ktx2`;
}

/**
 * 加载一套贴图的四张 KTX2。
 *
 * 四张全部成功才返回整套贴图；任何一张失败都返回 null（调用方回落到程序化贴图），
 * 已成功加载的贴图会被立即释放。
 */
async function loadKtx2Set(
  loader: KTX2Loader,
  setKey: SetKey,
  baseUrl: string,
  anisotropy: number,
): Promise<PbrTextureSet | null> {
  const spec = SET_SPECS[setKey];
  const requests: ReadonlyArray<readonly [PbrMapKind, number]> = [
    ['albedo', spec.size],
    ['normal', spec.size],
    ['roughness', spec.roughnessSize],
    ['ao', spec.size],
  ];
  const settled = await Promise.allSettled(
    requests.map(async ([map, size]) => {
      const url = joinUrl(baseUrl, ktx2FileName(spec.fileKey, map, size));
      const texture = await loader.loadAsync(url);
      configureBakedTexture(texture, map, spec.repeat, anisotropy);
      return texture;
    }),
  );
  const loaded: Texture[] = [];
  let complete = true;
  for (const outcome of settled) {
    if (outcome.status === 'fulfilled') {
      loaded.push(outcome.value);
    } else {
      complete = false;
    }
  }
  if (!complete || loaded.length !== requests.length) {
    for (const texture of loaded) {
      texture.dispose();
    }
    return null;
  }
  return {
    albedo: loaded[0],
    normalMap: loaded[1],
    roughnessMap: loaded[2],
    aoMap: loaded[3],
  };
}

/** 内部使用的贴图库（额外暴露 `ready`，供材质库在 KTX2 到位后重绑贴图）。 */
interface TextureLibraryInternal extends TextureLibrary {
  /** KTX2 管线结束（含回落到程序化贴图）后 resolve，永不 reject。 */
  readonly ready: Promise<void>;
}

/* -------------------------------------------------------------------------- */
/* 对外工厂                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 创建贴图库。
 *
 * 同步返回一套**永远可用**的程序化贴图，同时在后台异步加载 KTX2 烘焙资产；
 * 烘焙资产到位后逐套替换程序化贴图（并释放旧贴图）。
 *
 * @param options 渲染器（KTX2 转码能力检测 + 各向异性上限）、KTX2 根目录、各向异性级别。
 */
export function createTextureLibrary(options: TextureLibraryOptions): TextureLibrary {
  const renderer = options.renderer;
  const anisotropy = options.anisotropy ?? renderer.capabilities.getMaxAnisotropy();
  const baseUrl = options.ktx2BaseUrl ?? MATERIALS.ktx2BaseUrl;
  const transcoderPath = resolveTranscoderPath(options);

  /** 当前生效的贴图（可能是程序化，也可能已被 KTX2 替换）。 */
  const sets: Record<SetKey, PbrTextureSet> = {
    bark: buildProceduralSet('bark', anisotropy),
    endGrain: buildProceduralSet('endGrain', anisotropy),
    heartwood: buildProceduralSet('heartwood', anisotropy),
    ground: buildProceduralSet('ground', anisotropy),
  };
  /** 每套贴图是否已经来自 KTX2 烘焙资产。 */
  const baked: Record<SetKey, boolean> = {
    bark: false,
    endGrain: false,
    heartwood: false,
    ground: false,
  };
  const canopyCookie = buildCanopyCookie(CANOPY.textureSize);

  let disposed = false;
  let resolveReady: () => void = () => {};
  const ready = new Promise<void>((resolve) => {
    resolveReady = resolve;
  });

  /** 释放一套贴图的四张纹理。 */
  const disposeSet = (set: PbrTextureSet): void => {
    set.albedo.dispose();
    set.normalMap.dispose();
    set.roughnessMap.dispose();
    set.aoMap.dispose();
  };

  /** 后台跑 KTX2 管线：任何异常都不外抛，最多只是保持程序化贴图。 */
  const runKtx2Pipeline = async (): Promise<void> => {
    let loader: KTX2Loader | null = null;
    try {
      const created = new KTX2Loader();
      loader = created;
      created.setTranscoderPath(transcoderPath);
      created.detectSupport(renderer);
      const outcomes = await Promise.allSettled(
        SET_ORDER.map((setKey) => loadKtx2Set(created, setKey, baseUrl, anisotropy)),
      );
      for (let i = 0; i < outcomes.length; i += 1) {
        const outcome = outcomes[i];
        const setKey = SET_ORDER[i];
        if (outcome.status !== 'fulfilled' || !outcome.value) {
          continue;
        }
        const bakedSet = outcome.value;
        if (disposed) {
          disposeSet(bakedSet);
          continue;
        }
        disposeSet(sets[setKey]);
        sets[setKey] = bakedSet;
        baked[setKey] = true;
      }
    } catch {
      // KTX2 管线整体失败：保持程序化兜底贴图，不影响场景运行。
    } finally {
      if (loader) {
        loader.dispose();
      }
      resolveReady();
    }
  };

  void runKtx2Pipeline();

  const library: TextureLibraryInternal = {
    get bark(): PbrTextureSet {
      return sets.bark;
    },
    get endGrain(): PbrTextureSet {
      return sets.endGrain;
    },
    get heartwood(): PbrTextureSet {
      return sets.heartwood;
    },
    get ground(): PbrTextureSet {
      return sets.ground;
    },
    get canopyCookie(): Texture {
      return canopyCookie;
    },
    get usingBakedKtx2(): boolean {
      return SET_ORDER.every((setKey) => baked[setKey]);
    },
    ready,
    dispose(): void {
      if (disposed) {
        return;
      }
      disposed = true;
      for (const setKey of SET_ORDER) {
        disposeSet(sets[setKey]);
      }
      canopyCookie.dispose();
    },
  };
  return library;
}

/**
 * 生成一套程序化贴图（`Uint8Array` + `DataTexture`），并按 `config.TEXTURE_SETS` 设置平铺。
 */
function buildProceduralSet(setKey: SetKey, anisotropy: number): PbrTextureSet {
  const spec = SET_SPECS[setKey];
  const seed = SEEDS[setKey];
  const params: SetBuildParams = {
    size: spec.size,
    roughnessSize: spec.roughnessSize,
    seed,
    normalStrength: NORMAL_STRENGTH[setKey],
    aoStrength: AO_STRENGTH[setKey],
  };
  const maps = BUILDERS[setKey](params);
  return {
    albedo: createDataTexture(maps.albedo, spec.size, SRGBColorSpace, spec.repeat, anisotropy, `${setKey}-albedo`),
    normalMap: createDataTexture(maps.normal, spec.size, NoColorSpace, spec.repeat, anisotropy, `${setKey}-normal`),
    roughnessMap: createDataTexture(
      maps.roughness,
      spec.roughnessSize,
      NoColorSpace,
      spec.repeat,
      anisotropy,
      `${setKey}-roughness`,
    ),
    aoMap: createDataTexture(maps.ao, spec.size, NoColorSpace, spec.repeat, anisotropy, `${setKey}-ao`),
  };
}

/**
 * 单独生成一套树皮 PBR 贴图（程序化，不走 KTX2）。
 *
 * 为什么需要这个独立出口：篝火营地场景（`src/scene/campfire/**`）持有**自己的**
 * 渲染器与场景树，**不能**复用劈柴场景的 `TextureLibrary`（那会引入 KTX2 加载器
 * 与渲染器耦合）。但木屋 / 木棚 / 挡风墙的原木仍然需要树皮 PBR 才能摆脱
 * 「纯色塑料圆柱」的观感，所以这里把树皮这一套单独开放出来。
 *
 * 平铺次数沿用 `config.TEXTURE_SETS.bark`（u:3 / v:1.6）。
 *
 * @param options 各向异性采样上限（缺省 4，够用且不占额外显存）。
 */
export function createBarkTextureSet(options?: {
  /** 各向异性采样级别；缺省 4。 */
  readonly anisotropy?: number;
}): PbrTextureSet {
  return buildProceduralSet('bark', options?.anisotropy ?? 4);
}
