import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Group, Mesh, Object3D, Vector3 } from 'three';

import { CAMP_LIFE_SCENE } from '../config.ts';
import { createSnowFox } from './fox.ts';

/** 收集根节点下的全部节点（含根）。 */
function collectNodes(root: Group): Object3D[] {
  const nodes: Object3D[] = [];
  const walk = (node: Object3D): void => {
    nodes.push(node);
    for (const child of node.children) walk(child);
  };
  walk(root);
  return nodes;
}

describe('createSnowFox：雪夜小雪狐访客', () => {
  it('初始不可见：雪狐是概率访客，没出现时不占画面', () => {
    const fox = createSnowFox();
    assert.equal(fox.visible, false);
    assert.equal(fox.group.visible, false);
    fox.dispose();
  });

  it('setVisible 切换在场状态', () => {
    const fox = createSnowFox();
    fox.setVisible(true);
    assert.equal(fox.visible, true);
    assert.equal(fox.group.visible, true);
    fox.setVisible(false);
    assert.equal(fox.visible, false);
    fox.dispose();
  });

  it('根节点带射线拾取标识 fox:pet', () => {
    const fox = createSnowFox();
    assert.equal(fox.group.userData.interactive, 'fox:pet');
    fox.dispose();
  });

  it('子网格也带拾取标识：递归拾取命中任意一块毛球都能触发轻抚', () => {
    const fox = createSnowFox();
    const nodes = collectNodes(fox.group);
    for (const node of nodes) {
      assert.equal(
        (node.userData as { interactive?: string }).interactive,
        'fox:pet',
        `节点 ${node.name} 应当带拾取标识`,
      );
    }
    fox.dispose();
  });

  it('节点命名遵循拾取约定：根节点与本体子树都有固定名字', () => {
    const fox = createSnowFox();
    assert.equal(fox.group.name, 'campfire-snow-fox');
    assert.ok(fox.group.getObjectByName('campfire-snow-fox-body'), '应当存在本体子树');
    const nodes = collectNodes(fox.group);
    assert.ok(nodes.length > 1, '雪狐应当由多个节点组成');
    for (const node of nodes) {
      assert.ok(typeof node.name === 'string' && node.name.length > 0, '节点必须带 name');
      assert.ok(
        node.name.startsWith('campfire-snow-fox'),
        `节点名 ${node.name} 应当带雪狐前缀`,
      );
    }
    fox.dispose();
  });

  it('蹲位与朝向取自 config 的 fox.direction / fox.distance', () => {
    const fox = createSnowFox({ groundY: 0.2 });
    const foxConfig = CAMP_LIFE_SCENE.fox;
    const length = Math.hypot(foxConfig.direction.x, foxConfig.direction.z);
    const expectedX = (foxConfig.direction.x / length) * foxConfig.distance;
    const expectedZ = (foxConfig.direction.z / length) * foxConfig.distance;
    assert.ok(Math.abs(fox.group.position.x - expectedX) < 1e-6);
    assert.ok(Math.abs(fox.group.position.z - expectedZ) < 1e-6);
    assert.equal(fox.group.position.y, 0.2);
    fox.dispose();
  });

  it('头冲着火塘：本地 +Z 正前方指向火塘中心', () => {
    const fox = createSnowFox();
    const foxConfig = CAMP_LIFE_SCENE.fox;
    const forward = new Vector3();
    fox.group.getWorldDirection(forward);
    const toFire = new Vector3(-foxConfig.direction.x, 0, -foxConfig.direction.z).normalize();
    assert.ok(forward.dot(toFire) > 0.999, '正前方应当指向火塘');
    fox.dispose();
  });

  it('pet() 在雪狐不可见时不抛错', () => {
    const fox = createSnowFox();
    assert.doesNotThrow(() => fox.pet());
    fox.dispose();
  });

  it('pet() 在雪狐可见时不抛错', () => {
    const fox = createSnowFox();
    fox.setVisible(true);
    assert.doesNotThrow(() => fox.pet());
    fox.update(0.1);
    assert.doesNotThrow(() => fox.pet());
    fox.dispose();
  });

  it('update 推进动画：淡入后材质不透明度上升', () => {
    const fox = createSnowFox();
    fox.setVisible(true);
    const body = fox.group.getObjectByName('campfire-snow-fox-torso') as Mesh;
    const material = body.material as unknown as { opacity: number };
    assert.equal(material.opacity, 0);
    for (let step = 0; step < 10; step += 1) fox.update(0.1);
    assert.ok(material.opacity > 0.9, '推进约 1s 后应当基本淡入完成');
    fox.dispose();
  });

  it('update 推进动画：淡出结束后彻底隐藏', () => {
    const fox = createSnowFox();
    fox.setVisible(true);
    for (let step = 0; step < 10; step += 1) fox.update(0.1);
    fox.setVisible(false);
    for (let step = 0; step < 10; step += 1) fox.update(0.1);
    assert.equal(fox.group.visible, false);
    assert.equal(fox.visible, false);
    fox.dispose();
  });

  it('dispose() 不抛错', () => {
    const fox = createSnowFox();
    assert.doesNotThrow(() => fox.dispose());
  });
});
