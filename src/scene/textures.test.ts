/**
 * 树皮贴图色调回归测试。
 *
 * 背景：树皮贴图原先基色偏白、明暗动态范围过大（亮部 sRGB 0.50 / 暗部 0.10），
 * 在近景木桩与营地原木上会读成"浅白底 + 黑点"的白桦斑驳感。
 * 这里把观感固化成可回归的量化口径：压深、抬底、收窄动态范围、明确红棕暖调。
 */
import assert from 'node:assert/strict';
import test from 'node:test';

import { createBarkTextureSet } from './textures.ts';

/** 从 albedo 贴图里统计亮度与通道均值。 */
function analyzeBark(): {
  meanLum: number;
  maxLum: number;
  minLum: number;
  meanR: number;
  meanG: number;
  meanB: number;
} {
  const set = createBarkTextureSet({ anisotropy: 1 });
  // @types/three 里 Texture 的 image 泛型默认是 unknown，这里收窄成 DataTexture 的形状。
  const data = (set.albedo.image as { data: Uint8Array }).data;
  assert.equal(data.length % 4, 0, 'albedo 必须是 RGBA 排列');
  const count = data.length / 4;
  let sum = 0;
  let max = 0;
  let min = 255;
  let sumR = 0;
  let sumG = 0;
  let sumB = 0;
  for (let i = 0; i < data.length; i += 4) {
    const r = data[i] ?? 0;
    const g = data[i + 1] ?? 0;
    const b = data[i + 2] ?? 0;
    const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
    sum += lum;
    sumR += r;
    sumG += g;
    sumB += b;
    if (lum > max) max = lum;
    if (lum < min) min = lum;
  }
  set.albedo.dispose();
  set.normalMap.dispose();
  set.roughnessMap.dispose();
  set.aoMap.dispose();
  return {
    meanLum: sum / count / 255,
    maxLum: max / 255,
    minLum: min / 255,
    meanR: sumR / count / 255,
    meanG: sumG / count / 255,
    meanB: sumB / count / 255,
  };
}

test('树皮贴图：整体压深，不再读成浅白底', () => {
  const stats = analyzeBark();
  assert.ok(
    stats.meanLum <= 0.26,
    `平均亮度应压到 0.26 以下（实际 ${stats.meanLum.toFixed(3)}），否则仍是浅白桦皮观感`,
  );
});

test('树皮贴图：亮部不出现近白像素', () => {
  const stats = analyzeBark();
  assert.ok(
    stats.maxLum <= 0.34,
    `最亮像素亮度应 ≤ 0.34（实际 ${stats.maxLum.toFixed(3)}），近白会读成白桦底`,
  );
});

test('树皮贴图：暗部不塌成纯黑点', () => {
  const stats = analyzeBark();
  assert.ok(
    stats.minLum >= 0.08,
    `最暗像素亮度应 ≥ 0.08（实际 ${stats.minLum.toFixed(3)}），否则回到黑点斑驳`,
  );
});

test('树皮贴图：明暗动态范围收窄，斑驳感被压掉', () => {
  const stats = analyzeBark();
  const contrast = stats.maxLum - stats.minLum;
  assert.ok(
    contrast <= 0.24,
    `明暗动态范围应 ≤ 0.24（实际 ${contrast.toFixed(3)}），过大即读成麻子脸`,
  );
});

test('树皮贴图：明确的红棕暖调（橡木/松木），不是灰白', () => {
  const stats = analyzeBark();
  assert.ok(
    stats.meanR >= stats.meanB * 2,
    `红通道应至少是蓝通道的 2 倍（实际 R=${stats.meanR.toFixed(3)} B=${stats.meanB.toFixed(3)}）`,
  );
  assert.ok(
    stats.meanB <= 0.16,
    `蓝通道均值应 ≤ 0.16（实际 ${stats.meanB.toFixed(3)}），蓝通道高会读成灰白`,
  );
  assert.ok(
    stats.meanG < stats.meanR,
    '绿通道应低于红通道，形成偏暖的棕',
  );
});
