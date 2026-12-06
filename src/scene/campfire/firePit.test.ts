import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Box3, InstancedMesh, Mesh, PointLight, Sprite, Vector3 } from 'three';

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

  it('围石宽大于高、半埋进雪面，且宽高与朝向各不相同', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    const stones = pit.group.children.filter((child) =>
      child.name.startsWith('campfire-stone-') && !child.name.includes('-cap-'),
    ) as Mesh[];
    assert.equal(stones.length, CAMPFIRE.stoneCount);

    const widths: number[] = [];
    const heights: number[] = [];
    for (const stone of stones) {
      const box = new Box3().setFromObject(stone);
      const size = new Vector3();
      box.getSize(size);
      widths.push(Math.max(size.x, size.z));
      heights.push(size.y);
      // 宽必须明显大于高：之前围石是「蘑菇立柱」（宽 0.38m、高 0.88m），
      // 读起来像一圈栅栏柱而不是天然散落的石头。
      assert.ok(
        Math.max(size.x, size.z) > size.y * 1.5,
        `围石 ${stone.name} 应宽大于高：宽 ${Math.max(size.x, size.z).toFixed(3)} 高 ${size.y.toFixed(3)}`,
      );
      // 半埋：底面必须低于雪面。
      assert.ok(box.min.y < 0, `围石 ${stone.name} 应半埋进雪面，minY=${box.min.y}`);
    }
    // 宽高起伏：不能每块都一样，否则读成规整的围栏。
    assert.ok(
      Math.max(...widths) - Math.min(...widths) > 0.1,
      '围石宽度应有自然起伏',
    );
    assert.ok(
      Math.max(...heights) - Math.min(...heights) > 0.05,
      '围石高度应有自然起伏',
    );
    pit.dispose();
    textures.dispose();
  });

  it('雪帽是贴合石顶的薄壳，宽度小于石身（不是蘑菇帽）', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    const stones = pit.group.children.filter(
      (child) => child.name.startsWith('campfire-stone-') && !child.name.includes('-cap-'),
    ) as Mesh[];
    const caps = pit.group.children.filter((child) =>
      child.name.startsWith('campfire-stone-cap-'),
    ) as Mesh[];
    assert.equal(caps.length, stones.length);

    for (const [index, cap] of caps.entries()) {
      const capBox = new Box3().setFromObject(cap);
      const capSize = new Vector3();
      capBox.getSize(capSize);
      const stoneBox = new Box3().setFromObject(stones[index] as Mesh);
      const stoneSize = new Vector3();
      stoneBox.getSize(stoneSize);
      assert.ok(
        capSize.x < stoneSize.x && capSize.z < stoneSize.z,
        `雪帽 ${cap.name} 必须比石身窄：${capSize.x.toFixed(3)} vs ${stoneSize.x.toFixed(3)}`,
      );
      assert.ok(
        capSize.y < stoneSize.y,
        `雪帽 ${cap.name} 应是薄壳：${capSize.y.toFixed(3)} vs ${stoneSize.y.toFixed(3)}`,
      );
    }
    pit.dispose();
    textures.dispose();
  });

  it('围石与雪帽都不投影：否则雪地上会出现 12 条笔直黑辐条', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    pit.group.traverse((node) => {
      const mesh = node as Mesh;
      if (!mesh.isMesh) return;
      if (!mesh.name.startsWith('campfire-stone-')) return;
      assert.equal(
        mesh.castShadow,
        false,
        `${mesh.name} 不该投影：围石绕着火心一圈，投影会在雪地射出笔直黑辐条`,
      );
    });
    pit.dispose();
    textures.dispose();
  });

  it('火焰主光源不投影：点光源坐在火心中央，投影只会画出黑辐条', () => {
    const textures = makeTextures();
    const pit = createCampfirePit({ textures });
    const light = pit.group.getObjectByName('campfire-fire-light') as PointLight;
    assert.ok(light, '应有火焰主光源');
    assert.equal(
      light.castShadow,
      false,
      '火焰主光不投阴影，方向感交给月光平行光',
    );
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
