import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { CAMPFIRE } from '../config.ts';
import { auditCampfire, computeCampfireExpectations } from './audit.ts';

describe('computeCampfireExpectations：篝火要素的期望值契约', () => {
  it('期望值全部取自 config.CAMPFIRE', () => {
    const expected = computeCampfireExpectations(0);
    assert.equal(expected.flameLayers, CAMPFIRE.flameLayers);
    assert.equal(expected.stoneCount, CAMPFIRE.stoneCount);
    assert.equal(expected.logCount, CAMPFIRE.logCount);
    assert.equal(expected.coalChunkCount, CAMPFIRE.coalChunkCount);
    assert.equal(expected.emberCount, CAMPFIRE.emberCount);
    assert.equal(expected.snowfallCount, CAMPFIRE.snowfallCount);
    assert.equal(expected.driftCount, CAMPFIRE.snowDriftCount);
  });

  it('商业级视觉要素数量达标：5 层火焰 / 12 围石 / 6 木柴 / 38 火星', () => {
    assert.equal(CAMPFIRE.flameLayers, 5);
    assert.equal(CAMPFIRE.stoneCount, 12);
    assert.equal(CAMPFIRE.logCount, 6);
    assert.equal(CAMPFIRE.emberCount, 38);
  });

  it('柴垛数按每垛 15 槽进位：0→0，1→1，15→1，16→2', () => {
    assert.equal(computeCampfireExpectations(0).pileCount, 0);
    assert.equal(computeCampfireExpectations(1).pileCount, 1);
    assert.equal(computeCampfireExpectations(15).pileCount, 1);
    assert.equal(computeCampfireExpectations(16).pileCount, 2);
    assert.equal(computeCampfireExpectations(90).pileCount, 6);
  });

  it('负数存柴量被夹到 0', () => {
    assert.equal(computeCampfireExpectations(-5).pileCount, 0);
  });
});

describe('auditCampfire：实测值与期望值逐项比对', () => {
  const baseline = {
    flameLayers: CAMPFIRE.flameLayers,
    stoneCount: CAMPFIRE.stoneCount,
    logCount: CAMPFIRE.logCount,
    coalChunkCount: CAMPFIRE.coalChunkCount,
    emberCount: CAMPFIRE.emberCount,
    snowfallCount: CAMPFIRE.snowfallCount,
    driftCount: CAMPFIRE.snowDriftCount,
    storedWood: 0,
    pileCount: 0,
  };

  it('全部达标时返回空数组', () => {
    const issues = auditCampfire(baseline, computeCampfireExpectations(0));
    assert.deepEqual(issues, []);
  });

  it('火焰层数不足会被点名', () => {
    const issues = auditCampfire(
      { ...baseline, flameLayers: 3 },
      computeCampfireExpectations(0),
    );
    assert.equal(issues.length, 1);
    assert.match(issues[0] ?? '', /火焰层数 3 ≠ 期望 5/);
  });

  it('存柴 16 根却只有一垛会被点名', () => {
    const issues = auditCampfire(
      { ...baseline, storedWood: 16, pileCount: 1 },
      computeCampfireExpectations(16),
    );
    assert.equal(issues.length, 1);
    assert.match(issues[0] ?? '', /柴垛数 1 ≠ 期望 2/);
  });

  it('多个要素同时不达标时逐条列出', () => {
    const issues = auditCampfire(
      { ...baseline, stoneCount: 10, emberCount: 20 },
      computeCampfireExpectations(0),
    );
    assert.equal(issues.length, 2);
  });
});
