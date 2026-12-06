import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { Vector3 } from 'three';

import { STACK_LAYER_HEIGHT } from '../../game/meshSlicer.ts';
import { CAMPFIRE } from '../config.ts';
import { createCampPile } from './campPile.ts';

/** 推进动画若干帧（campPile.update 以累计秒数驱动）。 */
function advance(pile: { update(elapsedSeconds: number): void }, seconds: number): void {
  const step = 1 / 60;
  let elapsed = 0;
  while (elapsed < seconds) {
    elapsed += step;
    pile.update(elapsed);
  }
}

/**
 * 从木柴的 y 坐标反推它在哪一层。
 *
 * 层高是 `STACK_LAYER_HEIGHT × 柴径`（√3/2，交错嵌槽），
 * 不是「一根直径」——用整数直径换算会把层号读错。
 */
function layerOf(y: number): number {
  return Math.round(
    (y - CAMPFIRE.pileLogDiameter * 0.5) / (CAMPFIRE.pileLogDiameter * STACK_LAYER_HEIGHT),
  );
}

describe('createCampPile：5→4→3→2→1 交错金字塔备柴垛', () => {
  it('初始为空：没有任何木柴', () => {
    const pile = createCampPile({});
    assert.equal(pile.storedCount, 0);
    assert.equal(pile.pileCount, 0);
    assert.equal(pile.group.children.length, 0);
    pile.dispose();
  });

  it('存入 5 根时底层排满 5 根并居中对称', () => {
    const pile = createCampPile({});
    pile.setStoredCount(5);
    assert.equal(pile.storedCount, 5);
    assert.equal(pile.group.children.length, 5);

    const offsets = pile.group.children
      .map((child) => child.position.x - CAMPFIRE.pileAnchor.x)
      .map((value) => Number((value / CAMPFIRE.pileLogDiameter).toFixed(3)))
      .sort((a, b) => a - b);
    assert.deepEqual(offsets, [-2, -1, 0, 1, 2]);
    pile.dispose();
  });

  it('存满 15 根时层分布为 5/4/3/2/1', () => {
    const pile = createCampPile({});
    pile.setStoredCount(15);
    advance(pile, 1);
    assert.equal(pile.group.children.length, 15);

    const layerCounts = new Map<number, number>();
    for (const child of pile.group.children) {
      const layer = layerOf(child.position.y);
      layerCounts.set(layer, (layerCounts.get(layer) ?? 0) + 1);
    }
    assert.deepEqual([...layerCounts.values()], [5, 4, 3, 2, 1]);
    pile.dispose();
  });

  it('每层相对下层居中错开半根（交错而非对齐）', () => {
    const pile = createCampPile({});
    pile.setStoredCount(15);
    advance(pile, 1);

    const layerOffsets = new Map<number, number[]>();
    for (const child of pile.group.children) {
      const layer = layerOf(child.position.y);
      const offset = Number(
        ((child.position.x - CAMPFIRE.pileAnchor.x) / CAMPFIRE.pileLogDiameter).toFixed(3),
      );
      const list = layerOffsets.get(layer) ?? [];
      list.push(offset);
      layerOffsets.set(layer, list);
    }
    // 第二层 4 根：[-1.5, -0.5, 0.5, 1.5]，相对底层的整数偏移错开半根。
    assert.deepEqual([...(layerOffsets.get(1) ?? [])].sort((a, b) => a - b), [-1.5, -0.5, 0.5, 1.5]);
    pile.dispose();
  });

  it('层高用交错贴合间距（√3/2 × 柴径），层间不留悬空缝隙', () => {
    const pile = createCampPile({});
    pile.setStoredCount(15);
    advance(pile, 1);

    // 底层柴心 = 柴径/2；第 n 层柴心 = 柴径/2 + n × (√3/2) × 柴径。
    const expected = (layer: number): number =>
      CAMPFIRE.pileLogDiameter * 0.5 + layer * STACK_LAYER_HEIGHT * CAMPFIRE.pileLogDiameter;
    for (const child of pile.group.children) {
      const layer = layerOf(child.position.y);
      const actual = child.position.y;
      assert.ok(
        Math.abs(actual - expected(layer)) < 1e-6,
        `第 ${layer} 层柴心 y=${actual}，期望 ${expected(layer)}（悬空缝隙）`,
      );
    }
    pile.dispose();
  });

  it('immediate 载入：木柴直接落地，不悬在半空', () => {
    const pile = createCampPile({});
    pile.setStoredCount(9, { immediate: true });
    for (const child of pile.group.children) {
      const layer = layerOf(child.position.y);
      const expected =
        CAMPFIRE.pileLogDiameter * 0.5 + layer * STACK_LAYER_HEIGHT * CAMPFIRE.pileLogDiameter;
      assert.ok(
        Math.abs(child.position.y - expected) < 1e-6,
        `immediate 载入后第 ${layer} 层柴仍在悬空：y=${child.position.y}`,
      );
      assert.equal(child.scale.x, 1, 'immediate 载入的柴必须是满尺寸');
    }
    pile.dispose();
  });

  it('存柴减少时木柴退场消失', () => {
    const pile = createCampPile({});
    pile.setStoredCount(8);
    assert.equal(pile.group.children.length, 8);
    pile.setStoredCount(3);
    advance(pile, 1);
    assert.equal(pile.group.children.length, 3);
    assert.equal(pile.storedCount, 3);
    pile.dispose();
  });

  it('存柴清空后柴垛完全清场', () => {
    const pile = createCampPile({});
    pile.setStoredCount(15);
    pile.setStoredCount(0);
    advance(pile, 1);
    assert.equal(pile.group.children.length, 0);
    assert.equal(pile.pileCount, 0);
    pile.dispose();
  });

  it('存柴上限为 maxPiles × 每垛 15 槽', () => {
    const pile = createCampPile({});
    pile.setStoredCount(9999);
    assert.equal(pile.storedCount, CAMPFIRE.maxPiles * CAMPFIRE.pileSlotsPerPile);
    assert.equal(pile.pileCount, CAMPFIRE.maxPiles);
    pile.dispose();
  });

  it('木柴卧放：长轴沿 Z 而不是竖直 Y', () => {
    const pile = createCampPile({});
    pile.setStoredCount(1);
    const log = pile.group.children[0];
    assert.ok(log);
    // 卧平四元数绕 X 轴 -90°：本地 +Y 映射到世界 +Z（允许极小的随机偏转）。
    const axis = new Vector3(0, 1, 0).applyQuaternion(log.quaternion);
    assert.ok(Math.abs(axis.z) > 0.99, `长轴应指向 +Z，实际 ${axis.toArray()}`);
    assert.ok(Math.abs(axis.y) < 0.06, `不应残留竖直分量，实际 ${axis.toArray()}`);
    pile.dispose();
  });
});
