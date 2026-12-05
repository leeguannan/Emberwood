import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { InstancedMesh, Mesh, PointLight, Sprite } from 'three';

import { CAMPFIRE } from '../config.ts';
import { createCampfirePit } from './firePit.ts';
import { createCampfireTextures, type CampfireTextureSet } from './textures.ts';

/** 小尺寸贴图，避免单测里做无谓的大图计算。 */
function makeTextures(): CampfireTextureSet {
  return createCampfireTextures({ coalBedSize: 64, charSize: 64, glowSize: 64 });
}

/** 按名字前缀统计节点数量。 */
function countByName(root: { children: readonly unknown[] }, prefix: string): number {
  let total = 0;
  const walk = (node: unknown): void => {
    const object = node as { name?: string; children?: unknown[] };
    if (typeof object.name === 'string' && object.name.startsWith(prefix)) total += 1;
    for (const child of object.children ?? []) walk(child);
  };
  walk(root);
  return total;
}

describe('createCampfirePit：火塘的六层视觉要素', () => {
  it('12 块围石、6 根交叉木柴、54 粒炭块', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    assert.equal(pit.stoneCount, CAMPFIRE.stoneCount);
    assert.equal(pit.logCount, CAMPFIRE.logCount);
    assert.equal(pit.coalChunkCount, CAMPFIRE.coalChunkCount);
    pit.dispose();
    textures.dispose();
  });

  it('围石法线保持球面平滑：顶点没有被撕出裂缝', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    let checked = 0;
    pit.group.traverse((node) => {
      const mesh = node as Mesh;
      if (!mesh.isMesh) return;
      if (!mesh.name.startsWith('campfire-stone-')) return;
      const position = mesh.geometry.getAttribute('position');
      const normal = mesh.geometry.getAttribute('normal');
      for (let vertex = 0; vertex < position.count; vertex += 1) {
        const y = position.getY(vertex);
        // 底部被压平，法线必然偏离球面方向，只校验上半部分。
        if (y <= 0.05) continue;
        const length = Math.hypot(position.getX(vertex), y, position.getZ(vertex)) || 1;
        const dot =
          (position.getX(vertex) * normal.getX(vertex) +
            y * normal.getY(vertex) +
            position.getZ(vertex) * normal.getZ(vertex)) /
          length;
        // 若按顶点序号扰动非索引几何，相邻面会被撕开，法线就会偏离球面方向。
        assert.ok(dot > 0.9, `围石顶点 ${vertex} 的法线偏离球面方向（dot=${dot}）`);
        checked += 1;
      }
    });
    assert.ok(checked > 100, '应当检查到足够多的围石顶点');
    pit.dispose();
    textures.dispose();
  });

  it('每块围石都带一层积雪（雪帽节点数 = 围石数）', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    assert.equal(countByName(pit.group, 'campfire-stone-cap-'), CAMPFIRE.stoneCount);
    pit.dispose();
    textures.dispose();
  });

  it('炭块用 InstancedMesh 一次绘制', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    const chunks = pit.group.getObjectByName('campfire-coal-chunks');
    assert.ok(chunks instanceof InstancedMesh);
    assert.equal(chunks.count, CAMPFIRE.coalChunkCount);
    pit.dispose();
    textures.dispose();
  });

  it('炭床是一张下凹的圆盘，带自发光贴图', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    const bed = pit.group.getObjectByName('campfire-coal-bed');
    assert.ok(bed instanceof Mesh);
    const material = bed.material as unknown as { emissiveMap?: unknown; map?: unknown };
    assert.ok(material.emissiveMap, '炭床必须有 emissiveMap');
    assert.ok(material.map, '炭床必须有 albedo');
    pit.dispose();
    textures.dispose();
  });

  it('3 层加法暖光晕 Sprite', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    const sprites = pit.group.children.filter((child) => child instanceof Sprite);
    assert.equal(sprites.length, CAMPFIRE.glowLayers);
    for (const sprite of sprites) {
      const material = (sprite as Sprite).material as unknown as { blending: number; opacity: number };
      assert.equal(material.blending, 2, '光晕应为加法混合');
      assert.ok(material.opacity > 0);
    }
    pit.dispose();
    textures.dispose();
  });

  it('火焰主光源是 PointLight，强度来自配置', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    assert.ok(pit.light instanceof PointLight);
    assert.equal(pit.light.intensity, CAMPFIRE.fireLightIntensity);
    assert.equal(pit.light.distance, CAMPFIRE.fireLightDistance);
    pit.dispose();
    textures.dispose();
  });

  it('余烬脉动：推进动画后炭床自发光强度发生变化', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    const bed = pit.group.getObjectByName('campfire-coal-bed') as Mesh;
    const material = bed.material as unknown as { emissiveIntensity: number };
    const before = material.emissiveIntensity;
    pit.update(0.37);
    assert.notEqual(material.emissiveIntensity, before);
    pit.dispose();
    textures.dispose();
  });
});
