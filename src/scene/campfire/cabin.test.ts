import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BoxGeometry, Group, Mesh, Object3D, PointLight } from 'three';

import { CAMP_STRUCTURE } from '../config.ts';
import { createCabinStructure } from './cabin.ts';

/** 阶段子组名：三阶固定命名，单测与场景装配共用同一套。 */
const STAGE_NAMES = {
  windbreak: 'campfire-cabin-windbreak',
  shelter: 'campfire-cabin-shelter',
  cabin: 'campfire-cabin-cabin',
} as const;

/** 从根节点里取出一个阶段子组。 */
function stageGroup(root: Object3D, name: string): Group {
  const group = root.getObjectByName(name);
  assert.ok(group instanceof Group, `缺少阶段子组 ${name}`);
  return group;
}

/** 统计节点树里满足名字前缀的节点数量。 */
function countByName(root: Object3D, prefix: string): number {
  let total = 0;
  root.traverse((node) => {
    if (node.name.startsWith(prefix)) total += 1;
  });
  return total;
}

describe('createCabinStructure：木屋三阶的显隐与阶段', () => {
  it('根节点与三阶子组使用约定名称', () => {
    const cabin = createCabinStructure();
    assert.equal(cabin.group.name, 'campfire-cabin-structure');
    for (const name of Object.values(STAGE_NAMES)) {
      assert.ok(cabin.group.getObjectByName(name), `缺少阶段子组 ${name}`);
    }
    cabin.dispose();
  });

  it('初始为 0 阶：三阶子组全部隐藏', () => {
    const cabin = createCabinStructure();
    assert.equal(cabin.stage, 0);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.windbreak).visible, false);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.shelter).visible, false);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.cabin).visible, false);
    cabin.dispose();
  });

  it('initialStage：创建时直接切到目标阶段，不播入场动画', () => {
    const cabin = createCabinStructure({ initialStage: 2, groundY: 0.4 });
    assert.equal(cabin.stage, 2);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.windbreak).visible, true);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.shelter).visible, true);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.cabin).visible, false);
    // 直接切过去意味着已经在最终姿态：贴地、缩放为 1。
    const windbreak = stageGroup(cabin.group, STAGE_NAMES.windbreak);
    assert.ok(Math.abs(windbreak.position.y - 0.4) < 1e-6);
    assert.ok(Math.abs(windbreak.scale.x - 1) < 1e-6);
    cabin.dispose();
  });

  it('setStage(1)：只立起原木挡风墙', () => {
    const cabin = createCabinStructure();
    cabin.setStage(1);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.windbreak).visible, true);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.shelter).visible, false);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.cabin).visible, false);
    cabin.dispose();
  });

  it('setStage(2)：风栅与木棚都立起，小屋仍隐藏', () => {
    const cabin = createCabinStructure();
    cabin.setStage(2);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.windbreak).visible, true);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.shelter).visible, true);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.cabin).visible, false);
    cabin.dispose();
  });

  it('setStage(3)：三阶全部立起', () => {
    const cabin = createCabinStructure();
    cabin.setStage(3);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.windbreak).visible, true);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.shelter).visible, true);
    assert.equal(stageGroup(cabin.group, STAGE_NAMES.cabin).visible, true);
    cabin.dispose();
  });

  it('stage 回读当前阶段号', () => {
    const cabin = createCabinStructure();
    cabin.setStage(2);
    assert.equal(cabin.stage, 2);
    cabin.setStage(3);
    assert.equal(cabin.stage, 3);
    cabin.setStage(0);
    assert.equal(cabin.stage, 0);
    cabin.dispose();
  });

  it('重复设置同一阶段不抛错，也不改变状态', () => {
    const cabin = createCabinStructure();
    cabin.setStage(3);
    const windbreak = stageGroup(cabin.group, STAGE_NAMES.windbreak);
    const before = windbreak.position.y;
    assert.doesNotThrow(() => {
      cabin.setStage(3);
      cabin.setStage(3);
    });
    assert.equal(cabin.stage, 3);
    assert.equal(windbreak.position.y, before);
    cabin.dispose();
  });

  it('初始阶段之后再升阶，新的一阶仍会播入场动画', () => {
    const cabin = createCabinStructure({ initialStage: 2 });
    cabin.setStage(3);
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);
    assert.equal(house.visible, true);
    // 刚立起时还在地平线以下，推进动画后才升上来。
    assert.ok(house.position.y < 0, '新的一阶应从地下开始升起');
    cabin.update(0.6);
    assert.ok(Math.abs(house.position.y) < 1e-6);
    cabin.dispose();
  });

  it('dispose() 不抛错，并清空根节点下的子节点', () => {
    const cabin = createCabinStructure();
    cabin.setStage(3);
    assert.doesNotThrow(() => {
      cabin.dispose();
    });
    assert.equal(cabin.group.children.length, 0);
  });
});

describe('createCabinStructure：入场动画', () => {
  it('升阶时建筑从地下升起，动画推进后回到地面基准', () => {
    const cabin = createCabinStructure({ groundY: 0.5 });
    cabin.setStage(1);
    const windbreak = stageGroup(cabin.group, STAGE_NAMES.windbreak);
    // 刚立起时还在地平线以下。
    assert.ok(windbreak.position.y < 0.5, '入场起点应在地面以下');
    cabin.update(0.6);
    assert.ok(Math.abs(windbreak.position.y - 0.5) < 1e-6, '动画结束后应落在地面基准上');
    assert.ok(Math.abs(windbreak.scale.x - 1) < 1e-6, '动画结束后缩放应回到 1');
    cabin.dispose();
  });

  it('动画由 deltaSeconds 累积推进，不依赖墙钟时间', () => {
    const cabin = createCabinStructure();
    cabin.setStage(1);
    const windbreak = stageGroup(cabin.group, STAGE_NAMES.windbreak);
    const start = windbreak.position.y;
    cabin.update(0.2);
    const middle = windbreak.position.y;
    assert.ok(middle > start, '推进后应向上升起');
    cabin.update(0.2);
    assert.ok(windbreak.position.y > middle, '继续推进应继续上升');
    cabin.dispose();
  });

  it('降阶直接切到目标状态，不播退场动画', () => {
    const cabin = createCabinStructure();
    cabin.setStage(3);
    cabin.update(1);
    const windbreak = stageGroup(cabin.group, STAGE_NAMES.windbreak);
    const shelter = stageGroup(cabin.group, STAGE_NAMES.shelter);
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);
    assert.ok(Math.abs(windbreak.position.y) < 1e-6);

    cabin.setStage(1);
    // 保留下来的风栅直接落到最终状态。
    assert.ok(Math.abs(windbreak.position.y) < 1e-6, '降阶后不应处于升起中途');
    // 被降下去的两阶立即隐藏。
    assert.equal(shelter.visible, false);
    assert.equal(house.visible, false);
    cabin.dispose();
  });
});

describe('createCabinStructure：三阶的几何与材质', () => {
  it('阶段 1：原木层数 × 每层根数 + 立柱数量', () => {
    const cabin = createCabinStructure();
    cabin.setStage(1);
    const windbreak = stageGroup(cabin.group, STAGE_NAMES.windbreak);
    const cfg = CAMP_STRUCTURE.windbreak;
    assert.equal(
      countByName(windbreak, 'cabin-windbreak-log-'),
      cfg.courses * cfg.logsPerCourse,
    );
    assert.equal(countByName(windbreak, 'cabin-windbreak-post-'), cfg.postCount);
    cabin.dispose();
  });

  it('阶段 2：板条数量与立柱数量取自配置', () => {
    const cabin = createCabinStructure();
    cabin.setStage(2);
    const shelter = stageGroup(cabin.group, STAGE_NAMES.shelter);
    const cfg = CAMP_STRUCTURE.shelter;
    assert.equal(countByName(shelter, 'cabin-shelter-plank-'), cfg.plankCount);
    // 前后两排立柱：每排左右各一根。
    assert.equal(countByName(shelter, 'cabin-shelter-post-'), cfg.postCount);
    cabin.dispose();
  });

  it('阶段 3：两扇暖黄窗各挂一盏 PointLight，强度取自配置', () => {
    const cabin = createCabinStructure();
    cabin.setStage(3);
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);
    const lights: PointLight[] = [];
    house.traverse((node) => {
      if (node instanceof PointLight) lights.push(node);
    });
    // 两扇窗各一盏 + 檐下一盏挂灯（把屋面底面从死黑里救出来）。
    assert.equal(lights.length, 3);
    const windowLights = lights.filter(
      (light) => light.intensity === CAMP_STRUCTURE.cabin.windowLightIntensity,
    );
    assert.equal(windowLights.length, 2);
    const eaveLights = lights.filter(
      (light) => light.intensity === CAMP_STRUCTURE.cabin.eaveLanternIntensity,
    );
    assert.equal(eaveLights.length, 1);
    cabin.dispose();
  });

  it('阶段 3：正面檐口排一圈外露椽头，数量取自配置', () => {
    const cabin = createCabinStructure();
    cabin.setStage(3);
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);
    const cfg = CAMP_STRUCTURE.cabin;
    assert.equal(countByName(house, 'cabin-cabin-rafter-'), cfg.rafterCount);
    // 椽头必须挂在屋面底面之下、朝火塘那一侧的檐口线上。
    const rafter = house.getObjectByName('cabin-cabin-rafter-0');
    assert.ok(rafter instanceof Mesh);
    assert.ok(rafter.geometry instanceof BoxGeometry);
    assert.equal(rafter.geometry.parameters.width, cfg.rafterExpose + 0.34);
    assert.ok(rafter.position.x < 0, '椽头应挑出在朝火塘的檐口外侧');
    cabin.dispose();
  });

  it('阶段 3：门与窗的洞口尺寸取自配置', () => {
    const cabin = createCabinStructure();
    cabin.setStage(3);
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);
    const cfg = CAMP_STRUCTURE.cabin;

    const door = house.getObjectByName('cabin-cabin-door');
    assert.ok(door instanceof Mesh);
    assert.ok(door.geometry instanceof BoxGeometry);
    // 门板几何：X = 厚度，Y = 门高，Z = 门宽。
    assert.equal(door.geometry.parameters.height, cfg.doorHeight);
    assert.equal(door.geometry.parameters.depth, cfg.doorWidth);

    const window = house.getObjectByName('cabin-cabin-window-right');
    assert.ok(window instanceof Mesh);
    assert.ok(window.geometry instanceof BoxGeometry);
    // 窗扇几何：Y = 窗高，Z = 窗宽。
    assert.equal(window.geometry.parameters.height, cfg.windowHeight);
    assert.equal(window.geometry.parameters.depth, cfg.windowWidth);
    cabin.dispose();
  });
});
