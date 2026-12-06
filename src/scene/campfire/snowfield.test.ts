import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Mesh, MeshStandardMaterial, Points } from 'three';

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

  it('针叶林每层树冠都盖着明显的白色积雪顶层', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const snowfield = createCampfireSnowfield({ textures });
    // 雪顶挂在每棵树的 Group 下（不是营地的直接子节点），必须遍历整棵树。
    const caps: Mesh[] = [];
    let treeCount = 0;
    snowfield.group.traverse((node) => {
      const mesh = node as Mesh;
      if (!mesh.isMesh) return;
      if (mesh.name.startsWith('campfire-spruce-cap-')) caps.push(mesh);
    });
    for (const child of snowfield.group.children) {
      if (child.name.startsWith('campfire-spruce-') && !child.name.includes('-cap-')) treeCount += 1;
    }
    assert.ok(caps.length > 0, '针叶林应有积雪顶层');
    // 每棵树 3 层树冠，每层一块雪顶。
    assert.equal(caps.length, treeCount * 3, '每层树冠都应有一块雪顶');

    for (const cap of caps) {
      const material = cap.material as MeshStandardMaterial;
      const hex = material.color.getHex();
      const red = (hex >> 16) & 0xff;
      const blue = hex & 0xff;
      // 冷蓝白：蓝通道明显高于红通道，才读得出是月光下的积雪而不是灰岩。
      assert.ok(blue > red, `雪顶颜色应偏冷蓝，实际 ${hex.toString(16)}`);
      assert.ok(red > 120, `雪顶应足够亮，实际 ${hex.toString(16)}`);
    }
    snowfield.dispose();
    textures.dispose();
  });

  it('火塘周围不再是硬边纯白圆盘：雪垫带渐变且半透明', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const snowfield = createCampfireSnowfield({ textures });
    const pad = snowfield.group.getObjectByName('campfire-snow-pad') as Mesh;
    assert.ok(pad, '应有雪垫节点');
    const material = pad.material as MeshStandardMaterial;
    assert.equal(material.transparent, true, '雪垫必须半透明，否则边缘是硬边');
    assert.equal(material.depthWrite, false, '雪垫不该写深度，否则会切穿地面');
    assert.equal(material.vertexColors, true, '雪垫靠顶点色做径向渐变');

    const color = pad.geometry.getAttribute('color');
    assert.ok(color, '雪垫必须有顶点色');
    assert.equal(color.itemSize, 4, '顶点色必须带 alpha 通道');
    let minAlpha = Number.POSITIVE_INFINITY;
    let maxAlpha = Number.NEGATIVE_INFINITY;
    for (let vertex = 0; vertex < color.count; vertex += 1) {
      const alpha = color.getW(vertex);
      minAlpha = Math.min(minAlpha, alpha);
      maxAlpha = Math.max(maxAlpha, alpha);
    }
    assert.ok(
      maxAlpha - minAlpha > 0.2,
      `雪垫 alpha 应有径向渐变，实际跨度 ${maxAlpha - minAlpha}`,
    );
    // 渐变方向：圆心最实（火塘周围的踏雪暖痕），外缘淡出到全透明融进雪地。
    // CircleGeometry 的顶点 0 是圆心。
    const centerAlpha = color.getW(0);
    assert.ok(maxAlpha > 0.4, '雪垫应有一段可见的不透明度');
    assert.ok(centerAlpha >= maxAlpha - 1e-6, '雪垫圆心应最实');
    assert.ok(minAlpha < 0.05, '雪垫外缘必须淡出到近全透明，否则仍有硬边');
    snowfield.dispose();
    textures.dispose();
  });
});
