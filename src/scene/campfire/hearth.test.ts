import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Group, Mesh } from 'three';

import type { BrewKind } from '../../game/camp/types.ts';
import { CAMP_LIFE_SCENE } from '../config.ts';
import { createHearthRig } from './hearth.ts';

/** 收集节点树里的全部名字（用于结构快照）。 */
function collectNames(root: Group): string[] {
  const names: string[] = [];
  root.traverse((node) => {
    names.push(node.name);
  });
  return names;
}

describe('createHearthRig：围炉生活陈设', () => {
  it('kettle / sweetPotato 带正确的拾取标记与名字', () => {
    const rig = createHearthRig();
    assert.equal(rig.kettle.userData.interactive, 'brew:tea');
    assert.equal(rig.sweetPotato.userData.interactive, 'brew:sweetPotato');
    assert.equal(rig.kettle.name, 'hearth-kettle');
    assert.equal(rig.sweetPotato.name, 'hearth-sweet-potato');
    rig.dispose();
  });

  it('子网格沿用同一拾取标记（射线命中子网格也能识别）', () => {
    const rig = createHearthRig();
    const body = rig.kettle.getObjectByName('hearth-kettle-body');
    assert.ok(body);
    assert.equal(body.userData.interactive, 'brew:tea');
    const potatoBody = rig.sweetPotato.getObjectByName('hearth-sweet-potato-body');
    assert.ok(potatoBody);
    assert.equal(potatoBody.userData.interactive, 'brew:sweetPotato');
    rig.dispose();
  });

  it('铁架与红薯按 config 的方向 / 距离摆在火塘外侧', () => {
    const rig = createHearthRig();
    const stand = rig.group.getObjectByName('hearth-stand');
    assert.ok(stand);
    assert.ok(
      Math.abs(Math.hypot(stand.position.x, stand.position.z) - CAMP_LIFE_SCENE.hearth.distance) < 1e-6,
      '铁架距火塘中心的距离应等于 config 的 hearth.distance',
    );
    assert.ok(
      Math.abs(
        Math.hypot(rig.sweetPotato.position.x, rig.sweetPotato.position.z) -
          CAMP_LIFE_SCENE.sweetPotato.distance,
      ) < 1e-6,
      '红薯距火塘中心的距离应等于 config 的 sweetPotato.distance',
    );
    assert.equal(rig.sweetPotato.position.y, CAMP_LIFE_SCENE.sweetPotato.height);
    rig.dispose();
  });

  it('壶身轮廓取自 config（半径 = kettleRadius，高 = kettleHeight）', () => {
    const rig = createHearthRig();
    const body = rig.group.getObjectByName('hearth-kettle-body');
    assert.ok(body instanceof Mesh);
    body.geometry.computeBoundingBox();
    const box = body.geometry.boundingBox;
    assert.ok(box);
    assert.ok(
      Math.abs((box.max.x - box.min.x) * 0.5 - CAMP_LIFE_SCENE.hearth.kettleRadius) < 1e-6,
      '壶身最大半径应等于 config 的 kettleRadius',
    );
    assert.ok(
      Math.abs(box.max.y - box.min.y - CAMP_LIFE_SCENE.hearth.kettleHeight) < 1e-6,
      '壶身高应等于 config 的 kettleHeight',
    );
    rig.dispose();
  });

  it('红薯尺寸取自 config（长 = length，横截面半径 = radius）', () => {
    const rig = createHearthRig();
    const body = rig.group.getObjectByName('hearth-sweet-potato-body');
    assert.ok(body instanceof Mesh);
    body.geometry.computeBoundingBox();
    const box = body.geometry.boundingBox;
    assert.ok(box);
    assert.ok(
      Math.abs(box.max.z - box.min.z - CAMP_LIFE_SCENE.sweetPotato.length) < 1e-6,
      '红薯长度应等于 config 的 sweetPotato.length',
    );
    assert.ok(
      Math.abs((box.max.y - box.min.y) * 0.5 - CAMP_LIFE_SCENE.sweetPotato.radius) < 1e-6,
      '红薯半径应等于 config 的 sweetPotato.radius',
    );
    rig.dispose();
  });

  it('setBrew(null / tea / sweetPotato) 不抛错且不改变 group 结构', () => {
    const rig = createHearthRig();
    const before = collectNames(rig.group);
    assert.doesNotThrow(() => {
      rig.setBrew(null, 0);
      rig.setBrew('tea', 0.5);
      rig.setBrew('sweetPotato', 0.5);
      rig.setBrew(null, 0);
    });
    assert.deepEqual(collectNames(rig.group), before, 'setBrew 不应增删节点');
    rig.dispose();
  });

  it('progress 越界被夹紧到 0..1（可从 userData.brewProgress 与缩放读出）', () => {
    const rig = createHearthRig();

    rig.setBrew('sweetPotato', 5);
    assert.equal(rig.sweetPotato.userData.brewProgress, 1);
    assert.ok(
      Math.abs(rig.sweetPotato.scale.x - 1.06) < 1e-6,
      'progress 上限时红薯应膨胀到 1.06',
    );

    rig.setBrew('sweetPotato', -3);
    assert.equal(rig.sweetPotato.userData.brewProgress, 0);
    assert.ok(Math.abs(rig.sweetPotato.scale.x - 1) < 1e-6, 'progress 下限时红薯应回到原大小');

    rig.setBrew('tea', 42);
    assert.equal(rig.kettle.userData.brewProgress, 1);

    rig.setBrew('tea', -1);
    assert.equal(rig.kettle.userData.brewProgress, 0);

    rig.setBrew(null, 7);
    assert.equal(rig.kettle.userData.brewProgress, 0);
    assert.equal(rig.sweetPotato.userData.brewProgress, 0);

    rig.dispose();
  });

  it('非法 kind 视为空闲态', () => {
    const rig = createHearthRig();
    rig.setBrew('coffee' as BrewKind, 0.5);
    assert.equal(rig.kettle.userData.brewKind, null);
    assert.equal(rig.sweetPotato.userData.brewKind, null);
    assert.equal(rig.kettle.userData.brewProgress, 0);
    rig.dispose();
  });

  it('煮茶时冒蒸汽，空闲时蒸汽隐藏', () => {
    const rig = createHearthRig();
    const puff = rig.group.getObjectByName('hearth-steam-0');
    assert.ok(puff);
    assert.equal(puff.visible, false, '初始不应有蒸汽');

    rig.setBrew('tea', 0.6);
    assert.equal(puff.visible, true, '煮茶时应有蒸汽');

    rig.setBrew('sweetPotato', 0.6);
    assert.equal(puff.visible, false, '烤红薯时壶嘴不冒蒸汽');

    rig.setBrew(null, 0);
    assert.equal(puff.visible, false);
    rig.dispose();
  });

  it('update 用 dt 推进蒸汽与摆动，且不依赖墙钟时间', () => {
    const rig = createHearthRig();
    rig.setBrew('tea', 0.8);
    const puff = rig.group.getObjectByName('hearth-steam-0');
    assert.ok(puff);
    const before = puff.position.y;
    rig.update(0.5);
    assert.notEqual(puff.position.y, before, '蒸汽应随 dt 上升');

    // 两个全新实例喂同样的 dt 序列，必须得到同样的结果（不使用 Date.now / performance.now）。
    const first = createHearthRig();
    const second = createHearthRig();
    first.setBrew('tea', 0.8);
    second.setBrew('tea', 0.8);
    for (const delta of [0.1, 0.2, 0.3]) {
      first.update(delta);
      second.update(delta);
    }
    const firstPuff = first.group.getObjectByName('hearth-steam-0');
    const secondPuff = second.group.getObjectByName('hearth-steam-0');
    assert.ok(firstPuff && secondPuff);
    assert.ok(
      Math.abs(firstPuff.position.y - secondPuff.position.y) < 1e-9,
      '相同 dt 序列应得到相同结果',
    );

    rig.dispose();
    first.dispose();
    second.dispose();
  });

  it('dispose() 不抛错，并清空 group 子节点', () => {
    const rig = createHearthRig();
    assert.doesNotThrow(() => {
      rig.dispose();
    });
    assert.equal(rig.group.children.length, 0);
  });
});
