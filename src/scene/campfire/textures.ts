import {
  ClampToEdgeWrapping,
  DataTexture,
  LinearFilter,
  RGBAFormat,
  RepeatWrapping,
  SRGBColorSpace,
  UnsignedByteType,
} from 'three';

import { createBarkTextureSet } from '../textures.ts';
import type { PbrTextureSet } from '../types.ts';

/**
 * 篝火营地程序化贴图库。
 *
 * 全部贴图在运行时用纯 TypeScript 生成（`DataTexture` + `Uint8Array`），
 * 不依赖 DOM canvas、不依赖网络资产，因此在微信小游戏与浏览器预览中表现一致。
 *
 * 贴图清单：
 * - `coalBedAlbedo`：炭床灰烬表面（冷灰 + 黑灰炭块 + 灰白灰烬斑）。
 * - `coalBedEmissive`：龟裂红热网络（黑 → 暗红 → 橙 → 炽黄），作为 `emissiveMap`。
 * - `charEmissive`：木柴焦裂火纹（黑 → 暗红 → 橙），作为焦黑木柴的 `emissiveMap`。
 * - `glow`：暖光晕径向渐变（加法混合 Sprite）。
 * - `emberSprite`：火星点精灵。
 * - `snowSprite`：飘雪点精灵。
 */

/** 篝火贴图集合。 */
export interface CampfireTextureSet {
  /** 炭床灰烬反照率贴图。 */
  readonly coalBedAlbedo: DataTexture;
  /** 炭床龟裂红热自发光贴图。 */
  readonly coalBedEmissive: DataTexture;
  /** 木柴焦裂火纹自发光贴图。 */
  readonly charEmissive: DataTexture;
  /** 暖光晕径向渐变贴图。 */
  readonly glow: DataTexture;
  /** 火星点精灵贴图。 */
  readonly emberSprite: DataTexture;
  /** 飘雪点精灵贴图。 */
  readonly snowSprite: DataTexture;
  /**
   * 树皮 PBR 四通道（albedo / normal / roughness / ao）。
   *
   * 木屋、木棚、挡风墙、备柴垛的原木都复用这一套，
   * 否则纯色圆柱在夜景里会读成「塑料管子」。
   */
  readonly bark: PbrTextureSet;
  /** 释放所有贴图占用的 GPU 资源。 */
  dispose(): void;
}

/** 贴图生成参数。 */
export interface CampfireTextureOptions {
  /** 炭床贴图边长（px）。 */
  coalBedSize?: number;
  /** 焦裂火纹贴图边长（px）。 */
  charSize?: number;
  /** 光晕贴图边长（px）。 */
  glowSize?: number;
}

/** 二维整数哈希，返回 [0,1)。 */
function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263) ^ Math.imul(seed, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** 三维整数哈希，返回 [0,1)。 */
function hash3(x: number, y: number, seed: number): number {
  return hash2(x, Math.imul(y, 31) + (seed >> 3), seed);
}

/** 线性插值。 */
function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

/** 钳制到 [0,1]。 */
function clamp01(value: number): number {
  return value < 0 ? 0 : value > 1 ? 1 : value;
}

/** 平滑阶跃（`edge0 < edge1`）。 */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}

/** 二维值噪声（周期性，可平铺）。 */
function valueNoise2(x: number, y: number, period: number, seed: number): number {
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const fx = x - x0;
  const fy = y - y0;
  const ux = fx * fx * (3 - 2 * fx);
  const uy = fy * fy * (3 - 2 * fy);
  const wrap = (v: number): number => ((v % period) + period) % period;
  const xa = wrap(x0);
  const xb = wrap(x0 + 1);
  const ya = wrap(y0);
  const yb = wrap(y0 + 1);
  const n00 = hash2(xa, ya, seed);
  const n10 = hash2(xb, ya, seed);
  const n01 = hash2(xa, yb, seed);
  const n11 = hash2(xb, yb, seed);
  return lerp(lerp(n00, n10, ux), lerp(n01, n11, ux), uy);
}

/** 二维分形噪声（周期性，可平铺）。 */
export function fbm2(
  x: number,
  y: number,
  basePeriod: number,
  seed: number,
  octaves: number,
): number {
  let sum = 0;
  let amplitude = 0.5;
  let period = basePeriod;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += amplitude * valueNoise2(x * period, y * period, period, seed + i * 977);
    norm += amplitude;
    amplitude *= 0.5;
    period *= 2;
  }
  return sum / norm;
}

/**
 * 周期性 Voronoi 边界距离场。
 *
 * 返回 `F2 - F1`（第二近与最近特征点的距离差）：在胞体边界上趋近 0，
 * 在胞体中心较大。用它可以画出龟裂网络。
 */
function voronoiEdge(x: number, y: number, cells: number, seed: number, jitter: number): number {
  const cx = Math.floor(x * cells);
  const cy = Math.floor(y * cells);
  let f1 = Number.POSITIVE_INFINITY;
  let f2 = Number.POSITIVE_INFINITY;
  for (let j = -1; j <= 1; j += 1) {
    for (let i = -1; i <= 1; i += 1) {
      const gx = cx + i;
      const gy = cy + j;
      const wx = ((gx % cells) + cells) % cells;
      const wy = ((gy % cells) + cells) % cells;
      const jitterX = hash3(wx, wy, seed) - 0.5;
      const jitterY = hash3(wx, wy, seed + 5171) - 0.5;
      const px = (gx + 0.5 + jitterX * jitter) / cells;
      const py = (gy + 0.5 + jitterY * jitter) / cells;
      const dx = px - x;
      const dy = py - y;
      const d = dx * dx + dy * dy;
      if (d < f1) {
        f2 = f1;
        f1 = d;
      } else if (d < f2) {
        f2 = d;
      }
    }
  }
  return Math.sqrt(f2) - Math.sqrt(f1);
}

/** 写入 RGBA 像素。 */
function writePixel(
  buffer: Uint8Array,
  index: number,
  r: number,
  g: number,
  b: number,
  a = 255,
): void {
  buffer[index] = clamp01(r) * 255;
  buffer[index + 1] = clamp01(g) * 255;
  buffer[index + 2] = clamp01(b) * 255;
  buffer[index + 3] = clamp01(a) * 255;
}

/** 创建 RGBA 数据贴图。 */
function createTexture(
  buffer: Uint8Array,
  size: number,
  options: { srgb: boolean; repeat: boolean },
): DataTexture {
  const texture = new DataTexture(buffer, size, size, RGBAFormat, UnsignedByteType);
  texture.magFilter = LinearFilter;
  texture.minFilter = LinearFilter;
  texture.generateMipmaps = false;
  texture.wrapS = options.repeat ? RepeatWrapping : ClampToEdgeWrapping;
  texture.wrapT = options.repeat ? RepeatWrapping : ClampToEdgeWrapping;
  if (options.srgb) {
    texture.colorSpace = SRGBColorSpace;
  }
  texture.needsUpdate = true;
  return texture;
}

/**
 * 生成炭床贴图对。
 *
 * - 反照率：冷灰灰烬基底 + 深黑炭块 + 灰白灰烬飞溅。
 * - 自发光：两层 Voronoi 龟裂网络叠加 fbm 热力分布，黑 → 暗红 → 橙 → 炽黄。
 */
function buildCoalBedMaps(size: number): { albedo: DataTexture; emissive: DataTexture } {
  const albedo = new Uint8Array(size * size * 4);
  const emissive = new Uint8Array(size * size * 4);
  const aspect = size / size;

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const v = y / size;
      const index = (y * size + x) * 4;

      // 主龟裂网（大胞体）
      const edgeMain = voronoiEdge(u, v, 9, 1337, 0.85);
      const crackMain = 1 - smoothstep(0.0, 0.028, edgeMain);
      // 次级龟裂网（小胞体，制造细分裂纹）
      const edgeFine = voronoiEdge(u, v, 23, 8423, 0.9);
      const crackFine = 1 - smoothstep(0.0, 0.014, edgeFine);
      // fbm 扰动，让裂纹边界不规则
      const warp = fbm2(u * aspect, v * aspect, 6, 991, 4);
      const crack = clamp01(
        crackMain * (0.72 + 0.45 * warp) + crackFine * 0.42 * (0.4 + 0.8 * warp),
      );

      // 热力分布：中心更热，边缘更冷
      const dx = u - 0.5;
      const dy = v - 0.5;
      const radius = Math.sqrt(dx * dx + dy * dy) * 2;
      const heatMask = 1 - smoothstep(0.35, 1.05, radius);
      const heatNoise = fbm2(u * aspect, v * aspect, 5, 271, 4);
      const heat = clamp01(crack * (0.35 + 0.85 * heatMask) * (0.55 + 0.75 * heatNoise));

      // 自发光颜色：黑 → 暗红 → 橙 → 炽黄
      const hot = smoothstep(0.55, 1.0, heat);
      const warm = smoothstep(0.18, 0.62, heat);
      const emR = clamp01(0.55 * warm + 0.45 * hot);
      const emG = clamp01(0.1 * warm + 0.55 * hot);
      const emB = clamp01(0.02 * warm + 0.22 * hot);
      writePixel(emissive, index, emR, emG, emB);

      // 反照率：灰烬底色 + 黑炭块面 + 灰白飞溅
      const ash = fbm2(u * aspect, v * aspect, 12, 3301, 5);
      const speck = fbm2(u * aspect, v * aspect, 42, 5501, 3);
      const base = 0.1 + 0.16 * ash;
      const char = 0.045 + 0.05 * ash;
      const face = lerp(base, char, clamp01(1 - crack * 1.6));
      const r = face + 0.09 * Math.max(0, speck - 0.62) * 2.4;
      const g = face * 0.96 + 0.085 * Math.max(0, speck - 0.62) * 2.4;
      const b = face * 0.92 + 0.08 * Math.max(0, speck - 0.62) * 2.4;
      writePixel(albedo, index, r, g, b);
    }
  }

  return {
    albedo: createTexture(albedo, size, { srgb: true, repeat: true }),
    emissive: createTexture(emissive, size, { srgb: true, repeat: true }),
  };
}

/**
 * 生成木柴焦裂火纹自发光贴图。
 *
 * 裂纹沿木柴轴向拉长（各向异性 Voronoi），中心亮橙、边缘暗红，
 * 模拟炭化木柴内部透出的余火。
 */
function buildCharEmissive(size: number): DataTexture {
  const buffer = new Uint8Array(size * size * 4);

  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const u = x / size;
      const v = y / size;
      const index = (y * size + x) * 4;

      // 各向异性：U 方向（环向）疏、V 方向（轴向）更疏 → 少量纵向裂纹
      const edge = voronoiEdge(u * 1.7, v * 0.5, 9, 4471, 0.9);
      const warp = fbm2(u * 1.7, v * 0.5, 7, 6151, 4);
      // 裂纹线要细：只有贴近边界的极窄条带才算裂纹，其余全是炭黑木体。
      const crack = clamp01((1 - smoothstep(0.0, 0.03, edge)) * (0.4 + 0.55 * warp));

      // 炭化表面的斑驳（无裂纹处的暗红余温），刻意压得很暗
      const soot = fbm2(u * 1.7, v * 0.5, 14, 7717, 3);
      const heat = clamp01(crack * (0.45 + 0.55 * soot));

      const warm = smoothstep(0.18, 0.68, heat);
      const hot = smoothstep(0.75, 1.0, heat);
      // 炭黑木体本身也带一点暗红余温（基色），裂纹处更亮更橙，
      // 这样即使木柴背对火光，焦裂火纹依然可辨。
      writePixel(
        buffer,
        index,
        clamp01(0.22 + 0.34 * warm + 0.46 * hot),
        clamp01(0.035 + 0.07 * warm + 0.27 * hot),
        clamp01(0.006 + 0.012 * warm + 0.06 * hot),
      );
    }
  }

  return createTexture(buffer, size, { srgb: true, repeat: true });
}

/** 生成暖光晕径向渐变贴图。 */
function buildGlow(size: number): DataTexture {
  const buffer = new Uint8Array(size * size * 4);
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const index = (y * size + x) * 4;
      const dx = (x - center) / center;
      const dy = (y - center) / center;
      const r = Math.sqrt(dx * dx + dy * dy);
      const falloff = Math.pow(clamp01(1 - r), 2.6);
      const core = Math.pow(clamp01(1 - r * 2.6), 3.2);
      const alpha = clamp01(falloff * 0.82 + core * 0.55);
      writePixel(
        buffer,
        index,
        1.0,
        clamp01(0.62 + 0.34 * core),
        clamp01(0.26 + 0.42 * core),
        alpha,
      );
    }
  }
  return createTexture(buffer, size, { srgb: true, repeat: false });
}

/** 生成径向点精灵贴图（火星 / 飘雪共用）。 */
function buildPointSprite(
  size: number,
  inner: readonly [number, number, number],
  outer: readonly [number, number, number],
  sharpness: number,
): DataTexture {
  const buffer = new Uint8Array(size * size * 4);
  const center = (size - 1) / 2;
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const index = (y * size + x) * 4;
      const dx = (x - center) / center;
      const dy = (y - center) / center;
      const r = Math.sqrt(dx * dx + dy * dy);
      const a = Math.pow(clamp01(1 - r), sharpness);
      const mix = clamp01(r * 1.6);
      writePixel(
        buffer,
        index,
        lerp(inner[0], outer[0], mix),
        lerp(inner[1], outer[1], mix),
        lerp(inner[2], outer[2], mix),
        a,
      );
    }
  }
  return createTexture(buffer, size, { srgb: true, repeat: false });
}

/** 创建篝火贴图库。 */
export function createCampfireTextures(options: CampfireTextureOptions = {}): CampfireTextureSet {
  const coalBedSize = options.coalBedSize ?? 512;
  const charSize = options.charSize ?? 256;
  const glowSize = options.glowSize ?? 256;

  const coalBed = buildCoalBedMaps(coalBedSize);
  const charEmissive = buildCharEmissive(charSize);
  const glow = buildGlow(glowSize);
  const emberSprite = buildPointSprite(64, [1, 0.96, 0.82], [1, 0.42, 0.1], 2.2);
  const snowSprite = buildPointSprite(32, [1, 1, 1], [0.72, 0.82, 0.94], 1.6);
  const bark = createBarkTextureSet();

  return {
    coalBedAlbedo: coalBed.albedo,
    coalBedEmissive: coalBed.emissive,
    charEmissive,
    glow,
    emberSprite,
    snowSprite,
    bark,
    dispose(): void {
      coalBed.albedo.dispose();
      coalBed.emissive.dispose();
      charEmissive.dispose();
      glow.dispose();
      emberSprite.dispose();
      snowSprite.dispose();
      bark.albedo.dispose();
      bark.normalMap.dispose();
      bark.roughnessMap.dispose();
      bark.aoMap.dispose();
    },
  };
}
