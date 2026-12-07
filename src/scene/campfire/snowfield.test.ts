import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { ConeGeometry, Group, Mesh, MeshStandardMaterial, Points } from 'three';

import { CAMPFIRE } from '../config.ts';
import { createCampfireSnowfield } from './snowfield.ts';
import { createCampfireTextures } from './textures.ts';

/** 针叶林树冠与雪帽的命名前缀。 */
const CONE_PREFIX = 'campfire-spruce-cone-';
const CAP_PREFIX = 'campfire-spruce-cap-';

/** 浮点比较容差：帽尖与树冠顶点是同一个数学量，浮点累加会有 1ulp 级误差。 */
const EPSILON = 1e-9;

/** 从雪原根节点里收集针叶林的树冠与雪帽，按 `index-tier` 配对。 */
function collectSpruceTiers(group: Group): {
  cones: Map<string, Mesh>;
  caps: Map<string, Mesh>;
} {
  const cones = new Map<string, Mesh>();
  const caps = new Map<string, Mesh>();
  group.traverse((node) => {
    const mesh = node as Mesh;
    if (!mesh.isMesh) return;
    if (mesh.name.startsWith(CAP_PREFIX)) {
      caps.set(mesh.name.slice(CAP_PREFIX.length), mesh);
    } else if (mesh.name.startsWith(CONE_PREFIX)) {
      cones.set(mesh.name.slice(CONE_PREFIX.length), mesh);
    }
  });
  return { cones, caps };
}

/** 读取锥体几何体的构造高度（ConeGeometry 原点在几何中心，尖端在 +height/2）。 */
function coneHeight(mesh: Mesh): number {
  const geometry = mesh.geometry as ConeGeometry;
  return geometry.parameters.height;
}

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

  it('雪帽必须压在树冠上：帽底严格低于树冠顶点，不能飘在半空', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const snowfield = createCampfireSnowfield({ textures });
    const { cones, caps } = collectSpruceTiers(snowfield.group);
    assert.ok(caps.size > 0, '针叶林应有积雪顶层');
    assert.equal(caps.size, cones.size, '每层树冠都应配一块雪顶');

    for (const [key, cap] of caps) {
      const cone = cones.get(key);
      assert.ok(cone, `第 ${key} 层缺少对应的树冠`);
      const tree = cap.parent;
      assert.ok(tree, '雪帽应挂在树 Group 下');
      // 树组局部坐标系：tree.scale 同时缩放 cone 与 cap 的局部坐标，
      // 所以两边乘上同一个缩放系数 s 再比较。
      const s = tree.scale.y;
      const coneH = coneHeight(cone);
      const capH = coneHeight(cap);
      const apex = (cone.position.y + coneH / 2) * s;
      const capBottom = (cap.position.y - capH / 2) * s;
      assert.ok(
        capBottom < apex,
        `第 ${key} 层雪帽底面 ${capBottom.toFixed(4)} 必须严格低于树冠顶点 ${apex.toFixed(4)}，否则雪帽会悬空`,
      );
    }
    snowfield.dispose();
    textures.dispose();
  });

  it('雪帽尖与树冠顶点相接或略高，雪帽不会缩在树冠中段', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const snowfield = createCampfireSnowfield({ textures });
    const { cones, caps } = collectSpruceTiers(snowfield.group);
    assert.ok(caps.size > 0, '针叶林应有积雪顶层');

    for (const [key, cap] of caps) {
      const cone = cones.get(key);
      assert.ok(cone, `第 ${key} 层缺少对应的树冠`);
      const tree = cap.parent;
      assert.ok(tree, '雪帽应挂在树 Group 下');
      const s = tree.scale.y;
      const coneH = coneHeight(cone);
      const capH = coneHeight(cap);
      const apex = (cone.position.y + coneH / 2) * s;
      const capTip = (cap.position.y + capH / 2) * s;
      assert.ok(
        capTip >= apex - EPSILON,
        `第 ${key} 层雪帽尖 ${capTip.toFixed(4)} 不应低于树冠顶点 ${apex.toFixed(4)}，否则雪帽缩在树冠中段`,
      );
    }
    snowfield.dispose();
    textures.dispose();
  });

  it('同一棵树的任何一层都没有悬空的雪帽', () => {
    const textures = createCampfireTextures({ coalBedSize: 32, charSize: 32, glowSize: 32 });
    const snowfield = createCampfireSnowfield({ textures });
    const { cones, caps } = collectSpruceTiers(snowfield.group);
    assert.ok(caps.size > 0, '针叶林应有积雪顶层');

    // 按树分组，逐层检查帽底与树冠顶点的关系。
    const layersByTree = new Map<string, { key: string; capBottom: number; apex: number }[]>();
    for (const [key, cap] of caps) {
      const cone = cones.get(key);
      assert.ok(cone, `第 ${key} 层缺少对应的树冠`);
      const tree = cap.parent;
      assert.ok(tree, '雪帽应挂在树 Group 下');
      const s = tree.scale.y;
      const layers = layersByTree.get(tree.name) ?? [];
      layers.push({
        key,
        capBottom: (cap.position.y - coneHeight(cap) / 2) * s,
        apex: (cone.position.y + coneHeight(cone) / 2) * s,
      });
      layersByTree.set(tree.name, layers);
    }

    assert.ok(layersByTree.size > 0, '应有针叶林');
    for (const [treeName, layers] of layersByTree) {
      assert.ok(layers.length > 0, `${treeName} 至少应有一层树冠`);
      for (const layer of layers) {
        assert.ok(
          layer.capBottom < layer.apex,
          `${treeName} 第 ${layer.key} 层雪帽悬空：帽底 ${layer.capBottom.toFixed(4)} 高于树冠顶点 ${layer.apex.toFixed(4)}`,
        );
      }
    }
    snowfield.dispose();
    textures.dispose();
  });
});
