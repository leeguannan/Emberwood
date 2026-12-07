/**
 * 相机取景的自适应测试（node:test）。
 *
 * 覆盖两件事：
 * 1. **营地页竖屏取景**（任务 A）：390×844 下火塘 / 备柴垛 / 篝火木屋 / 右侧吊壶
 *    四组关键物件必须同时入画，且左右不被裁切；
 * 2. **横屏回归**：16:9 下解析结果必须与 `CAMPFIRE_CAMERA` 的原始配置逐字段相等——
 *    竖屏适配不得改变横屏行为。
 *
 * 判定用的是与运行时同一套投影算法（`isWithinFraming`）：把世界点投到
 * 相机坐标系，比较横向 / 纵向的斜率与 tan(半视场角)。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';

import { CAMPFIRE_CAMERA } from './config.ts';
import {
  isWithinFraming,
  resolveCampfireCameraFraming,
  resolvePortraitBlend,
  type CameraFraming,
  type FramingVec3,
} from './cameraFraming.ts';

/** 竖屏手机视口（iPhone 14 尺寸）。 */
const PORTRAIT_WIDTH = 390;
const PORTRAIT_HEIGHT = 844;
/** 竖屏宽高比。 */
const PORTRAIT_ASPECT = PORTRAIT_WIDTH / PORTRAIT_HEIGHT;

/** 横屏视口（16:9 桌面 / 平板横屏）。 */
const LANDSCAPE_WIDTH = 1440;
const LANDSCAPE_HEIGHT = 810;
/** 横屏宽高比。 */
const LANDSCAPE_ASPECT = LANDSCAPE_WIDTH / LANDSCAPE_HEIGHT;

/**
 * 营地关键物件的锚点（世界坐标）。
 *
 * 数值来自真实几何的包围盒实测，不是拍脑袋：
 * - 火塘：`src/scene/campfire/firePit.ts` 的围石与交叉木柴，中心在篝火原点；
 * - 备柴垛：`src/scene/campfire/campPile.ts` 的首垛锚点（`CAMPFIRE.pileAnchor`）；
 * - 篝火木屋：`src/scene/campfire/cabin.ts` 的屋体中心（三阶木屋的位置最远，最难入画）；
 * - 吊壶：`src/scene/campfire/hearth.ts` 的铁架 + 壶身包围盒中心（画面右侧）。
 */
const CAMP_ANCHORS: { readonly name: string; readonly point: FramingVec3 }[] = [
  { name: '火塘', point: { x: 0, y: 0.3, z: 0 } },
  { name: '备柴垛', point: { x: -2.62, y: 0.58, z: -2.18 } },
  { name: '篝火木屋', point: { x: -3.074, y: 1.2, z: -4.293 } },
  { name: '右侧吊壶', point: { x: 1.4993, y: 1.0763, z: -0.8094 } },
];

/** 未做竖屏适配的基准取景（= `CAMPFIRE_CAMERA` 原始配置）。 */
const BASELINE_FRAMING: CameraFraming = {
  position: CAMPFIRE_CAMERA.position,
  target: CAMPFIRE_CAMERA.target,
  fov: CAMPFIRE_CAMERA.fov,
};

/** 相机位置到注视点的距离。 */
function distanceOf(framing: CameraFraming): number {
  return Math.hypot(
    framing.position.x - framing.target.x,
    framing.position.y - framing.target.y,
    framing.position.z - framing.target.z,
  );
}

/** 极角（从 +Y 轴量起，three.js 的 OrbitControls 口径）。 */
function polarAngleOf(framing: CameraFraming): number {
  const dy = framing.position.y - framing.target.y;
  return Math.acos(dy / distanceOf(framing));
}

describe('营地页相机取景 · 竖屏自适应', () => {
  it('390×844 竖屏：火塘 / 备柴垛 / 篝火木屋 / 右侧吊壶全部入画', () => {
    const framing = resolveCampfireCameraFraming(PORTRAIT_ASPECT);
    for (const anchor of CAMP_ANCHORS) {
      assert.equal(
        isWithinFraming(framing, PORTRAIT_ASPECT, anchor.point),
        true,
        `${anchor.name} 在 390×844 竖屏下应当入画`,
      );
    }
  });

  it('竖屏适配确实起了作用：吊壶在基准机位下出画，适配后入画', () => {
    const kettle = CAMP_ANCHORS.find((anchor) => anchor.name === '右侧吊壶');
    assert.ok(kettle !== undefined);

    assert.equal(
      isWithinFraming(BASELINE_FRAMING, PORTRAIT_ASPECT, kettle.point),
      false,
      '基准横屏机位在窄画幅下装不下吊壶（这正是本次要修的问题）',
    );

    const framing = resolveCampfireCameraFraming(PORTRAIT_ASPECT);
    assert.equal(
      isWithinFraming(framing, PORTRAIT_ASPECT, kettle.point),
      true,
      '竖屏取景后吊壶应当入画',
    );
  });

  it('横屏 16:9：解析结果与 CAMPFIRE_CAMERA 原值逐字段一致（回归保护）', () => {
    const framing = resolveCampfireCameraFraming(LANDSCAPE_ASPECT);
    assert.deepEqual(framing.position, CAMPFIRE_CAMERA.position);
    assert.deepEqual(framing.target, CAMPFIRE_CAMERA.target);
    assert.equal(framing.fov, CAMPFIRE_CAMERA.fov);
  });

  it('横屏 16:9：基准取景与解析取景的入画判定完全一致（回归保护）', () => {
    const framing = resolveCampfireCameraFraming(LANDSCAPE_ASPECT);
    for (const anchor of CAMP_ANCHORS) {
      assert.equal(
        isWithinFraming(framing, LANDSCAPE_ASPECT, anchor.point),
        isWithinFraming(BASELINE_FRAMING, LANDSCAPE_ASPECT, anchor.point),
        `${anchor.name} 在横屏下的入画判定不应改变`,
      );
    }
  });

  it('竖屏取景不违反 OrbitControls 的距离与极角限制', () => {
    const framing = resolveCampfireCameraFraming(PORTRAIT_ASPECT);
    const distance = distanceOf(framing);
    assert.ok(
      distance >= CAMPFIRE_CAMERA.minDistance,
      `距离 ${distance} 不应小于 minDistance ${CAMPFIRE_CAMERA.minDistance}`,
    );
    assert.ok(
      distance <= CAMPFIRE_CAMERA.maxDistance,
      `距离 ${distance} 不应大于 maxDistance ${CAMPFIRE_CAMERA.maxDistance}`,
    );

    const polar = polarAngleOf(framing);
    assert.ok(
      polar >= CAMPFIRE_CAMERA.minPolarAngle,
      `极角 ${polar} 不应小于 minPolarAngle ${CAMPFIRE_CAMERA.minPolarAngle}`,
    );
    assert.ok(
      polar <= CAMPFIRE_CAMERA.maxPolarAngle,
      `极角 ${polar} 不应大于 maxPolarAngle ${CAMPFIRE_CAMERA.maxPolarAngle}`,
    );
  });

  it('横竖屏之间连续过渡：视场角随宽高比单调变化且不越界', () => {
    // 宽高比从宽到窄排列：视场角应当单调**增大**（窄画幅需要更宽的视野）。
    const aspects = [16 / 9, 1.6, 1.2, 1, 0.75, 0.5625, 390 / 844];
    let previous = Number.NEGATIVE_INFINITY;
    for (const aspect of aspects) {
      const framing = resolveCampfireCameraFraming(aspect);
      assert.ok(
        framing.fov >= CAMPFIRE_CAMERA.fov - 1e-9,
        '视场角不应小于横屏基准值',
      );
      assert.ok(
        framing.fov <= CAMPFIRE_CAMERA.portrait.fov + 1e-9,
        '视场角不应大于竖屏值',
      );
      assert.ok(
        framing.fov >= previous - 1e-9,
        `宽高比 ${aspect} 处视场角应单调不减`,
      );
      previous = framing.fov;
    }
  });

  it('竖屏下四组锚点都离画面中心留有余量（不会被裁在边缘）', () => {
    const framing = resolveCampfireCameraFraming(PORTRAIT_ASPECT);
    const tanVertical = Math.tan((framing.fov * Math.PI) / 180 / 2);
    const tanHorizontal = tanVertical * PORTRAIT_ASPECT;

    for (const anchor of CAMP_ANCHORS) {
      // 复用 isWithinFraming 的几何：横向 / 纵向斜率必须留 10% 余量。
      const offset = {
        x: anchor.point.x - framing.position.x,
        y: anchor.point.y - framing.position.y,
        z: anchor.point.z - framing.position.z,
      };
      const forward = {
        x: framing.target.x - framing.position.x,
        y: framing.target.y - framing.position.y,
        z: framing.target.z - framing.position.z,
      };
      const forwardLength = Math.hypot(forward.x, forward.y, forward.z);
      const f = {
        x: forward.x / forwardLength,
        y: forward.y / forwardLength,
        z: forward.z / forwardLength,
      };
      const rightLength = Math.hypot(-f.z, f.x);
      const r = { x: -f.z / rightLength, y: 0, z: f.x / rightLength };
      const up = {
        x: f.y * r.z - f.z * r.y,
        y: f.z * r.x - f.x * r.z,
        z: f.x * r.y - f.y * r.x,
      };
      const depth = offset.x * f.x + offset.y * f.y + offset.z * f.z;
      const lateral = offset.x * r.x + offset.y * r.y + offset.z * r.z;
      const vertical = offset.x * up.x + offset.y * up.y + offset.z * up.z;

      assert.ok(
        Math.abs(lateral / depth) <= tanHorizontal * 0.9,
        `${anchor.name} 横向贴边太近，容易被裁切`,
      );
      assert.ok(
        Math.abs(vertical / depth) <= tanVertical * 0.9,
        `${anchor.name} 纵向贴边太近，容易被裁切`,
      );
    }
  });
});

describe('竖屏混合系数（劈柴页既有行为 · 回归保护）', () => {
  it('16:9 为纯横屏，390×844 为纯竖屏', () => {
    assert.equal(resolvePortraitBlend(LANDSCAPE_ASPECT), 0);
    assert.equal(resolvePortraitBlend(PORTRAIT_ASPECT), 1);
  });
});
