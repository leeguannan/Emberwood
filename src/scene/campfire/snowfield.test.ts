import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Points } from 'three';

import { CAMPFIRE } from '../config.ts';
import { createCampfireSnowfield } from './snowfield.ts';
import { createCampfireTextures } from './textures.ts';

describe('createCampfireSnowfield：雪原、丘陵与飘雪', () => {
  it('7 个雪堆丘陵、320 粒飘雪', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const snowfield = createCampfireSnowfield({ textures });
    assert.equal(snowfield.driftCount, CAMPFIRE.snowDriftCount);
    assert.equal(snowfield.driftCount, 7);
    assert.equal(snowfield.snowfallCount, CAMPFIRE.snowfallCount);
    assert.equal(snowfield.snowfallCount, 320);
    snowfield.dispose();
    textures.dispose();
  });

  it('飘雪用 Points 绘制，顶点数与配置一致', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const snowfield = createCampfireSnowfield({ textures });
    const snowfall = snowfield.group.children.find(
      (child): child is Points => child instanceof Points,
    );
    assert.ok(snowfall, '应有飘雪粒子节点');
    assert.equal(snowfall.geometry.getAttribute('position').count, CAMPFIRE.snowfallCount);
    snowfield.dispose();
    textures.dispose();
  });

  it('雪堆丘陵是独立的半球网格而非贴图', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const snowfield = createCampfireSnowfield({ textures });
    const drifts = snowfield.group.children.filter((child) =>
      child.name.startsWith('campfire-snow-drift-'),
    );
    assert.equal(drifts.length, CAMPFIRE.snowDriftCount);
    snowfield.dispose();
    textures.dispose();
  });

  it('远处有针叶林剪影撑起纵深', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const snowfield = createCampfireSnowfield({ textures });
    const trees = snowfield.group.children.filter((child) =>
      child.name.startsWith('campfire-spruce-'),
    );
    assert.ok(trees.length > 0, '应有针叶林剪影');
    snowfield.dispose();
    textures.dispose();
  });
});
