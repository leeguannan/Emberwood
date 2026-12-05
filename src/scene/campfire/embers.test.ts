import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Points, ShaderMaterial } from 'three';

import { CAMPFIRE } from '../config.ts';
import { createCampfireEmbers } from './embers.ts';
import { createCampfireTextures } from './textures.ts';

describe('createCampfireEmbers：38 粒火星', () => {
  it('数量与配置一致', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const embers = createCampfireEmbers({ textures });
    assert.equal(embers.count, CAMPFIRE.emberCount);
    assert.equal(embers.count, 38);
    embers.dispose();
    textures.dispose();
  });

  it('使用 Points + ShaderMaterial 并开启加法混合', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const embers = createCampfireEmbers({ textures });
    assert.ok(embers.points instanceof Points);
    const material = embers.points.material;
    assert.ok(material instanceof ShaderMaterial);
    assert.equal(material.blending, 2); // AdditiveBlending
    assert.equal(material.depthWrite, false);
    embers.dispose();
    textures.dispose();
  });

  it('点精灵按视口换算像素尺寸：不再使用固定系数随距离膨胀', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const embers = createCampfireEmbers({ textures, pixelScale: 1234 });
    const material = embers.points.material as ShaderMaterial;
    const shader = material.vertexShader;
    // 固定系数（240.0 / 距离）会让火星在近处算出上千像素的直径，加法混合直接糊成白屏。
    assert.doesNotMatch(shader, /240\.0\s*\//);
    assert.match(shader, /uPixelScale/);
    const uniforms = material.uniforms as unknown as Record<string, { value: number }>;
    assert.equal(uniforms['uPixelScale']?.value, 1234);
    embers.setPixelScale(640);
    assert.equal(uniforms['uPixelScale']?.value, 640);
    embers.dispose();
    textures.dispose();
  });

  it('每个火星都带生命期参数（seed/speed/size/phase）', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const embers = createCampfireEmbers({ textures });
    const params = embers.points.geometry.getAttribute('aEmberParams');
    assert.equal(params.count, CAMPFIRE.emberCount);
    assert.equal(params.itemSize, 4);
    embers.dispose();
    textures.dispose();
  });

  it('推进动画后着色器时间被推进', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const embers = createCampfireEmbers({ textures });
    const material = embers.points.material as ShaderMaterial;
    const uniform = material.uniforms.uTime as { value: number } | undefined;
    assert.ok(uniform);
    const before = uniform.value;
    embers.update(1.5);
    assert.ok(uniform.value > before);
    embers.dispose();
    textures.dispose();
  });
});
