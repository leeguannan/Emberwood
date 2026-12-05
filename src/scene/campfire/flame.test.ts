import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { AdditiveBlending, Color, ShaderMaterial } from 'three';

import { CAMPFIRE } from '../config.ts';
import { createCampfireFlame, FLAME_LAYER_COLORS, FLAME_LAYER_FACTORS } from './flame.ts';
import {
  createFlameUniforms,
  FLAME_FRAGMENT_SHADER,
  FLAME_VERTEX_SHADER,
  type FlameTurbulenceSettings,
} from './flameShader.ts';

/** 相对亮度（sRGB 近似，够用做梯度判定）。 */
function luminance(color: number): number {
  const c = new Color(color);
  return 0.2126 * c.r + 0.7152 * c.g + 0.0722 * c.b;
}

const TURBULENCE: FlameTurbulenceSettings = {
  turbulenceScale: CAMPFIRE.turbulenceScale,
  turbulenceScroll: CAMPFIRE.turbulenceScroll,
  turbulenceAmount: CAMPFIRE.turbulenceAmount,
  turbulenceSwirl: CAMPFIRE.turbulenceSwirl,
  windStrength: CAMPFIRE.windStrength,
  windDirection: CAMPFIRE.windDirection,
  windGust: CAMPFIRE.windGustHz,
};

describe('createCampfireFlame：5 层嵌套 Lathe 火焰', () => {
  it('层数为 5', () => {
    const flame = createCampfireFlame();
    assert.equal(flame.layerCount, 5);
    assert.equal(flame.group.children.length, 5);
    flame.dispose();
  });

  it('每层都是 ShaderMaterial 且开启 Additive 混合', () => {
    const flame = createCampfireFlame();
    for (const child of flame.group.children) {
      const material = (child as unknown as { material?: ShaderMaterial }).material;
      assert.ok(material instanceof ShaderMaterial);
      assert.equal(material.transparent, true);
      assert.equal(material.depthWrite, false);
      assert.equal(material.blending, AdditiveBlending);
    }
    flame.dispose();
  });

  it('高度系数递增、半径系数递减：外焰包住内焰', () => {
    const heights = FLAME_LAYER_FACTORS.height;
    const radii = FLAME_LAYER_FACTORS.radius;
    assert.equal(heights.length, 5);
    for (let index = 1; index < heights.length; index += 1) {
      assert.ok((heights[index] ?? 0) > (heights[index - 1] ?? 0), '高度应逐层升高');
      assert.ok((radii[index] ?? 0) < (radii[index - 1] ?? 0), '半径应逐层收窄');
    }
  });
});

describe('火焰配色：外焰赤橙 → 内焰炽白', () => {
  it('同一层的炽白 > 中橙 > 赤红的亮度', () => {
    for (let layer = 0; layer < 5; layer += 1) {
      const hot = FLAME_LAYER_COLORS.hot[layer] ?? 0;
      const mid = FLAME_LAYER_COLORS.mid[layer] ?? 0;
      const cool = FLAME_LAYER_COLORS.cool[layer] ?? 0;
      assert.ok(luminance(hot) > luminance(mid), `第 ${layer} 层炽白应亮于中橙`);
      assert.ok(luminance(mid) > luminance(cool), `第 ${layer} 层中橙应亮于赤红`);
    }
  });

  it('内焰整体比外焰更白更亮', () => {
    const innerHot = FLAME_LAYER_COLORS.hot[4] ?? 0;
    const outerHot = FLAME_LAYER_COLORS.hot[0] ?? 0;
    assert.ok(luminance(innerHot) > luminance(outerHot));
  });
});

describe('火焰 GLSL：FBM 湍流 + 暴风雪风偏 + Additive 边缘渐变', () => {
  it('顶点着色器包含 FBM 湍流与风场 uniform', () => {
    assert.match(FLAME_VERTEX_SHADER, /fbm3/);
    assert.match(FLAME_VERTEX_SHADER, /uTurbulenceScale/);
    assert.match(FLAME_VERTEX_SHADER, /uTurbulenceScroll/);
    assert.match(FLAME_VERTEX_SHADER, /uWindDirection/);
    assert.match(FLAME_VERTEX_SHADER, /uWindGust/);
    assert.match(FLAME_VERTEX_SHADER, /uWindStrength/);
  });

  it('Additive 边缘衰减保留基线贡献，旋转体侧壁不会塌成一根亮柱', () => {
    // 纯 pow(facing, n) 会让几乎与视线平行的侧壁完全透明，火焰只剩中心一条光柱。
    assert.match(FLAME_FRAGMENT_SHADER, /0\.4\s*\+\s*0\.6\s*\*/);
    assert.match(FLAME_FRAGMENT_SHADER, /pow\(clamp\(facing/);
  });

  it('顶点着色器按噪声撕裂出分离的火舌，而不是光滑锥体', () => {
    assert.match(FLAME_VERTEX_SHADER, /tongueMask/);
    assert.match(FLAME_VERTEX_SHADER, /smoothstep\(0\.42,\s*0\.78/);
  });

  it('片元着色器按视线夹角做柔光边缘渐变', () => {
    assert.match(FLAME_FRAGMENT_SHADER, /vViewNormal/);
    assert.match(FLAME_FRAGMENT_SHADER, /vViewDirection/);
    assert.match(FLAME_FRAGMENT_SHADER, /dot\(/);
  });

  it('shader 中声明的 uniform 全部能在 uniforms 集合里找到', () => {
    const declared = new Set<string>();
    for (const source of [FLAME_VERTEX_SHADER, FLAME_FRAGMENT_SHADER]) {
      const pattern = /uniform\s+\w+\s+(\w+)\s*;/g;
      let match = pattern.exec(source);
      while (match) {
        declared.add(match[1] ?? '');
        match = pattern.exec(source);
      }
    }
    assert.ok(declared.size >= 10, `应声明至少 10 个 uniform，实际 ${declared.size}`);

    const uniforms = createFlameUniforms(
      {
        height: 1,
        radius: 0.4,
        layerFade: 1,
        layerMix: 0,
        opacity: 1,
        hotColor: 0xffffff,
        midColor: 0xff9900,
        coolColor: 0xff2200,
      },
      TURBULENCE,
    );
    for (const name of declared) {
      assert.ok(name in uniforms, `uniform ${name} 缺少对应的 uniforms 项`);
    }
  });

  it('风偏方向与配置一致（单位向量）', () => {
    const uniforms = createFlameUniforms(
      {
        height: 1,
        radius: 0.4,
        layerFade: 1,
        layerMix: 0,
        opacity: 1,
        hotColor: 0xffffff,
        midColor: 0xff9900,
        coolColor: 0xff2200,
      },
      TURBULENCE,
    );
    const direction = uniforms.uWindDirection.value;
    assert.ok(Math.abs(direction.length() - 1) < 1e-6, '风向应为归一化向量');
    assert.equal(direction.x, CAMPFIRE.windDirection.x);
    assert.equal(direction.y, CAMPFIRE.windDirection.z);
  });
});
