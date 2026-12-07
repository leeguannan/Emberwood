import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { BoxGeometry, Group, Mesh, Object3D, PerspectiveCamera, PointLight, Raycaster, Vector2, Vector3 } from 'three';

import { CAMPFIRE_CAMERA, CAMP_STRUCTURE } from '../config.ts';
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

/* -------------------------------------------------------------------------- */
/* 正面墙原木层的几何探针                                                       */
/* -------------------------------------------------------------------------- */

/**
 * 取正面墙（wallIndex = 0）某一层原木沿墙延展方向（Z 轴）的覆盖区间。
 *
 * 命名约定：`cabin-cabin-wall-${wallIndex}-${course}-${segmentIndex}-${pieceIndex}`。
 * 正面墙沿 Z 轴铺（plan.axis === 'z'），所以原木的长度落在 `scale.y` 上，
 * 中心在 `position.z`；区间两端各留了 LOG_JOINT_GAP 的原木接缝。
 */
function frontWallCourseSpans(
  house: Object3D,
  course: number,
): { readonly u0: number; readonly u1: number }[] {
  const spans: { u0: number; u1: number }[] = [];
  house.traverse((node) => {
    const parts = node.name.split('-');
    // cabin-cabin-wall-0-1-0-2 → 7 段
    if (parts.length !== 7) return;
    if (parts[0] !== 'cabin' || parts[1] !== 'cabin' || parts[2] !== 'wall') return;
    if (Number(parts[3]) !== 0 || Number(parts[4]) !== course) return;
    const mesh = node as Mesh;
    const half = mesh.scale.y * 0.5;
    spans.push({ u0: mesh.position.z - half, u1: mesh.position.z + half });
  });
  return spans;
}

/** 若干区间在 [u0, u1] 内的并集长度。 */
function coveredLength(
  spans: readonly { readonly u0: number; readonly u1: number }[],
  u0: number,
  u1: number,
): number {
  const sorted = [...spans].sort((a, b) => a.u0 - b.u0);
  let total = 0;
  let cursor = u0;
  for (const span of sorted) {
    if (span.u1 <= cursor) continue;
    if (span.u0 >= u1) break;
    const start = Math.max(span.u0, cursor);
    const end = Math.min(span.u1, u1);
    if (end > start) total += end - start;
    cursor = Math.max(cursor, end);
  }
  return total;
}

/** 正面墙某层原木在 [u0, u1] 区间内是否还有实体。 */
function hasLogIn(house: Object3D, course: number, u0: number, u1: number): boolean {
  return coveredLength(frontWallCourseSpans(house, course), u0, u1) > 0;
}

/**
 * 正面墙在 [u0, u1] 区间内**第一个被洞口切空**的原木层。
 *
 * 洞口是「整层切掉」的，所以第一个被切空的层就是洞口所在层，
 * 洞口的竖直下沿正好落在这一层的下沿上（上一层原木的上沿）。
 * 找不到被切空的层时返回 -1。
 */
function firstCutCourse(house: Object3D, courseCount: number, u0: number, u1: number): number {
  for (let course = 0; course < courseCount; course += 1) {
    if (!hasLogIn(house, course, u0, u1)) return course;
  }
  return -1;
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

  it('阶段 3：门板与玻璃站在原木墙最前面之前，洞口切边落在它们背面之后', () => {
    const cabin = createCabinStructure();
    cabin.setStage(3);
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);
    const cfg = CAMP_STRUCTURE.cabin;
    // 原木墙轴心在墙心线 frontX，圆柱最前表面 = frontX - logDiameter * 0.5。
    const frontX = -cfg.depth * 0.5;
    const logFront = frontX - cfg.logDiameter * 0.5;

    const door = house.getObjectByName('cabin-cabin-door') as Mesh;
    const glass = house.getObjectByName('cabin-cabin-window-right') as Mesh;
    for (const [name, panel] of [
      ['门板', door],
      ['玻璃', glass],
    ] as const) {
      const thickness = (panel.geometry as BoxGeometry).parameters.width;
      const faceX = panel.position.x - thickness * 0.5;
      assert.ok(
        faceX < logFront,
        `${name}正面应站到原木最前表面之前，实际 faceX=${faceX} logFront=${logFront}`,
      );
      // 正面与原木表面之间要留出可见的净空，不能埋进原木里。
      assert.ok(
        logFront - faceX < cfg.logDiameter * 0.5,
        `${name}不该深陷进原木墙里`,
      );
    }
    cabin.dispose();
  });

  it('阶段 3：窗套浮在墙前面，不插进圆柱原木（插进去就是黑斜条）', () => {
    const cabin = createCabinStructure();
    cabin.setStage(3);
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);
    const cfg = CAMP_STRUCTURE.cabin;
    const frontX = -cfg.depth * 0.5;
    const logFront = frontX - cfg.logDiameter * 0.5;

    const flanges = house.children.filter((node) => {
      const name = node.name;
      return (
        name.startsWith('cabin-cabin-window-jamb-') ||
        name.startsWith('cabin-cabin-window-sill-') ||
        name.startsWith('cabin-cabin-door-jamb-') ||
        name === 'cabin-cabin-door-lintel'
      );
    }) as Mesh[];
    assert.ok(flanges.length > 0, '应有门套与窗套');
    for (const flange of flanges) {
      const thickness = (flange.geometry as BoxGeometry).parameters.width;
      const backX = flange.position.x + thickness * 0.5;
      assert.ok(
        backX <= logFront + 1e-6,
        `${flange.name} 背面不能插进原木：backX=${backX} logFront=${logFront}`,
      );
    }
    cabin.dispose();
  });

  it('阶段 3：窗棂与玻璃不共面（探进玻璃一点，避免 Z-fighting 闪成斜条）', () => {
    const cabin = createCabinStructure();
    cabin.setStage(3);
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);
    const glass = house.getObjectByName('cabin-cabin-window-right') as Mesh;
    const mullion = house.getObjectByName('cabin-cabin-window-mullion-right') as Mesh;
    assert.ok(glass instanceof Mesh && mullion instanceof Mesh);

    const glassFaceX = glass.position.x - (glass.geometry as BoxGeometry).parameters.width * 0.5;
    const mullionBackX = mullion.position.x + (mullion.geometry as BoxGeometry).parameters.width * 0.5;
    assert.ok(
      mullionBackX > glassFaceX + 1e-6,
      `窗棂背面应探进玻璃一点，不能与玻璃正面共面：mullionBack=${mullionBackX} glassFace=${glassFaceX}`,
    );
    cabin.dispose();
  });

  it('阶段 3：从营地相机朝窗户打射线，窗前没有任何构件（黑斜条就是被挡出来的）', () => {
    const cabin = createCabinStructure({ initialStage: 3 });
    cabin.group.updateMatrixWorld(true);
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);

    // 验收口径就是玩家实际看到的那台相机：营地相机朝火塘，木屋在它正对面。
    const camera = new PerspectiveCamera(
      CAMPFIRE_CAMERA.fov,
      1440 / 810,
      CAMPFIRE_CAMERA.near,
      CAMPFIRE_CAMERA.far,
    );
    camera.position.set(
      CAMPFIRE_CAMERA.position.x,
      CAMPFIRE_CAMERA.position.y,
      CAMPFIRE_CAMERA.position.z,
    );
    camera.lookAt(CAMPFIRE_CAMERA.target.x, CAMPFIRE_CAMERA.target.y, CAMPFIRE_CAMERA.target.z);
    camera.updateMatrixWorld(true);

    const raycaster = new Raycaster();
    const ndc = new Vector2();
    for (const side of ['left', 'right'] as const) {
      const glass = house.getObjectByName(`cabin-cabin-window-${side}`);
      assert.ok(glass instanceof Mesh, `缺少玻璃 ${side}`);
      glass.geometry.computeBoundingBox();
      const box = glass.geometry.boundingBox;
      assert.ok(box);

      // 窗扇四角投到屏幕上的矩形，往里收 12% 避开边框角落的透视毛刺。
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const x of [box.min.x, box.max.x]) {
        for (const y of [box.min.y, box.max.y]) {
          for (const z of [box.min.z, box.max.z]) {
            const projected = glass.localToWorld(new Vector3(x, y, z)).project(camera);
            minX = Math.min(minX, projected.x);
            maxX = Math.max(maxX, projected.x);
            minY = Math.min(minY, projected.y);
            maxY = Math.max(maxY, projected.y);
          }
        }
      }
      const insetX = (maxX - minX) * 0.12;
      const insetY = (maxY - minY) * 0.12;
      minX += insetX;
      maxX -= insetX;
      minY += insetY;
      maxY -= insetY;

      let glassHits = 0;
      let total = 0;
      for (let ix = 0; ix < 11; ix += 1) {
        for (let iy = 0; iy < 11; iy += 1) {
          ndc.set(
            minX + ((maxX - minX) * ix) / 10,
            minY + ((maxY - minY) * iy) / 10,
          );
          raycaster.setFromCamera(ndc, camera);
          const first = raycaster.intersectObject(cabin.group, true)[0];
          if (!first) continue;
          const name = first.object.name ?? '';
          total += 1;
          if (name === `cabin-cabin-window-${side}`) glassHits += 1;
          assert.ok(
            name.startsWith('cabin-cabin-window-'),
            `窗 ${side} 前方被 ${name} 挡住了（暖光窗上的黑斜条就是这么来的）`,
          );
        }
      }
      assert.ok(total > 0, `窗 ${side} 没有采样到任何命中`);
      assert.ok(
        glassHits / total >= 0.4,
        `窗 ${side} 应当大面积露出玻璃，实际玻璃占比 ${glassHits}/${total}`,
      );
    }
    cabin.dispose();
  });
});

describe('createCabinStructure：窗洞不侵入窗台以下的原木层', () => {
  /** 取一扇窗的玻璃，并给出它的水平投影与窗台（玻璃下沿）。 */
  function windowProbe(
    house: Object3D,
    side: 'left' | 'right',
  ): {
    readonly u0: number;
    readonly u1: number;
    readonly sill: number;
    readonly width: number;
  } {
    const glass = house.getObjectByName(`cabin-cabin-window-${side}`);
    assert.ok(glass instanceof Mesh, `缺少玻璃 ${side}`);
    const parameters = (glass.geometry as BoxGeometry).parameters;
    const width = parameters.depth;
    const height = parameters.height;
    return {
      u0: glass.position.z - width * 0.5,
      u1: glass.position.z + width * 0.5,
      // 窗台 = 玻璃下沿。
      sill: glass.position.y - height * 0.5,
      width,
    };
  }

  it('阶段 3：正面墙窗台以下那一层原木完整保留（不再被窗洞切空）', () => {
    const cabin = createCabinStructure({ initialStage: 3 });
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);
    const cfg = CAMP_STRUCTURE.cabin;
    const courseSpacing = cfg.wallHeight / cfg.courseCount;
    // 窗台所在的那一层（course 1，区间 [0.25, 0.5]）正是被切空的受害者。
    const sillCourse = 1;

    for (const side of ['left', 'right'] as const) {
      const probe = windowProbe(house, side);
      const spans = frontWallCourseSpans(house, sillCourse);
      const overlapping = spans.filter((span) => span.u1 > probe.u0 && span.u0 < probe.u1);
      assert.ok(
        overlapping.length >= 1,
        `窗 ${side} 下方的 course ${sillCourse} 层里一截原木都没有`,
      );
      const covered = coveredLength(spans, probe.u0, probe.u1);
      const ratio = covered / (probe.u1 - probe.u0);
      assert.ok(
        ratio >= 0.95,
        `窗 ${side} 下方的 course ${sillCourse} 层只覆盖了 ${covered.toFixed(4)}/${(probe.u1 - probe.u0).toFixed(4)}，窗台下方仍是破口`,
      );
      // 覆盖到的必须是实打实的原木段，不是 0.03 长度的残渣。
      const longest = Math.max(...overlapping.map((span) => span.u1 - span.u0));
      assert.ok(
        longest >= probe.width * 0.5,
        `窗 ${side} 下方的原木段太短：${longest.toFixed(4)}`,
      );
    }
    // 原木层高不变：窗台仍落在层线上。
    assert.ok(Math.abs(courseSpacing * 2 - 0.5) < 1e-9);
    cabin.dispose();
  });

  it('阶段 3：窗洞的竖直下沿落在窗台上，不向下侵入窗台以下的原木层', () => {
    const cabin = createCabinStructure({ initialStage: 3 });
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);
    const cfg = CAMP_STRUCTURE.cabin;
    const courseSpacing = cfg.wallHeight / cfg.courseCount;

    for (const side of ['left', 'right'] as const) {
      const probe = windowProbe(house, side);

      // 窗台必须正好压在原木层线上，洞口才能与原木层对齐。
      const onCourseLine = Math.abs(probe.sill / courseSpacing - Math.round(probe.sill / courseSpacing));
      assert.ok(onCourseLine < 1e-9, `窗 ${side} 的窗台没有落在原木层线上：sill=${probe.sill}`);

      // 第一个被切空的层 = 洞口所在层；洞口的竖直下沿落在这一层的下沿上。
      const cutCourse = firstCutCourse(house, cfg.courseCount, probe.u0, probe.u1);
      assert.ok(
        cutCourse >= 0,
        `窗 ${side} 前方没有任何一层被切开，窗洞不见了`,
      );
      const openingBottom = cutCourse * courseSpacing;
      assert.ok(
        openingBottom >= probe.sill - 1e-9,
        `窗 ${side} 的洞口下沿 ${openingBottom} 低于窗台 ${probe.sill}，向下侵入了窗台以下的原木层`,
      );
      assert.equal(cutCourse, 2, `窗 ${side} 的洞口应当从窗台所在层（course 2）开始`);

      // 窗台以下的两层原木（course 0、course 1）在窗洞水平投影内都还在。
      for (const course of [0, 1]) {
        assert.ok(
          hasLogIn(house, course, probe.u0, probe.u1),
          `窗 ${side} 下方的 course ${course} 层被切空了`,
        );
      }
    }
    cabin.dispose();
  });

  it('阶段 3：窗套下沿压住窗台切口边，不留破口', () => {
    const cabin = createCabinStructure({ initialStage: 3 });
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);

    for (const side of ['left', 'right'] as const) {
      const probe = windowProbe(house, side);
      const flange = house.getObjectByName(`cabin-cabin-window-sill-${side}-bottom`);
      assert.ok(flange instanceof Mesh, `缺少窗 ${side} 的下窗套`);
      const band = (flange.geometry as BoxGeometry).parameters.height;
      const bottom = flange.position.y - band * 0.5;
      const top = flange.position.y + band * 0.5;
      // 下窗套必须覆盖窗台这条切口边，并且往下压过一点，压住原木层线。
      assert.ok(
        bottom <= probe.sill && top >= probe.sill,
        `窗 ${side} 的下窗套 [${bottom.toFixed(4)}, ${top.toFixed(4)}] 没盖住窗台 ${probe.sill}`,
      );
      assert.ok(
        bottom < probe.sill,
        `窗 ${side} 的下窗套下沿 ${bottom} 没压过窗台 ${probe.sill}，切口边会露缝`,
      );
    }
    cabin.dispose();
  });

  it('阶段 3：门洞仍然存在（门所在位置的各层原木都被切开）', () => {
    const cabin = createCabinStructure({ initialStage: 3 });
    const house = stageGroup(cabin.group, STAGE_NAMES.cabin);
    const cfg = CAMP_STRUCTURE.cabin;

    const door = house.getObjectByName('cabin-cabin-door');
    assert.ok(door instanceof Mesh, '门板不见了');
    const doorWidth = (door.geometry as BoxGeometry).parameters.depth;
    // 取门洞中段，避开两侧的原木接缝余量。
    const u0 = -doorWidth * 0.5 + 0.05;
    const u1 = doorWidth * 0.5 - 0.05;

    // 门洞从墙脚起：每一层在门的位置都被切开。
    for (let course = 0; course < cfg.courseCount; course += 1) {
      assert.equal(
        hasLogIn(house, course, u0, u1),
        false,
        `course ${course} 在门洞位置不该有原木`,
      );
    }
    // 门的竖直下沿在墙脚：第一个被切空的层就是 course 0。
    assert.equal(firstCutCourse(house, cfg.courseCount, u0, u1), 0);
    cabin.dispose();
  });
});
