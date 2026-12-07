import { CAMERA, CAMPFIRE_CAMERA } from './config.ts';

/** 三维向量（世界坐标）。 */
export interface FramingVec3 {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * 相机取景结果（位置 + 注视点 + 视场角）。
 *
 * 劈柴页与营地页共用同一套几何语义，判定「某点是否入画」的投影算法
 * （`isWithinFraming`）因此可以跨页复用。
 */
export interface CameraFraming {
  /** 相机位置（世界坐标）。 */
  readonly position: FramingVec3;
  /** 注视点（世界坐标）。 */
  readonly target: FramingVec3;
  /** 竖直视场角（度）。 */
  readonly fov: number;
}

/** 劈柴页相机的取景结果。 */
export interface ChoppingCameraFraming extends CameraFraming {}

/** 营地页相机的取景结果。 */
export interface CampfireCameraFraming extends CameraFraming {}

const DEG_TO_RAD = Math.PI / 180;

function clamp(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return value < min ? min : value > max ? max : value;
}

function lerp(from: number, to: number, t: number): number {
  return from + (to - from) * t;
}

/** 三维向量线性插值。 */
function lerpVec3(from: FramingVec3, to: FramingVec3, t: number): FramingVec3 {
  return {
    x: lerp(from.x, to.x, t),
    y: lerp(from.y, to.y, t),
    z: lerp(from.z, to.z, t),
  };
}

/**
 * 竖屏混合系数：1 = 纯竖屏构图，0 = 纯横屏构图。
 *
 * 横屏锚点与竖屏锚点之间线性插值，保证从 4:3 到 9:16 的过渡不跳变。
 */
export function resolvePortraitBlend(aspect: number): number {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const { landscapeAspect, portraitAspect } = CAMERA.framing;
  const span = landscapeAspect - portraitAspect;
  if (span <= 0) return 0;
  return clamp((landscapeAspect - safeAspect) / span, 0, 1);
}

/**
 * 按视口宽高比求解劈柴页的相机取景。
 *
 * 构图意图（见 `CAMERA.framing`）：
 * - 焦点压在木桩与待劈原木之间，右侧留出柴垛；
 * - 40° 左右的高俯角压掉地平线，只留林间空地；
 * - 竖屏按 `CAMERA.portrait` 拉远、抬焦点、放宽视场，保证柴垛完整入画。
 */
export function resolveChoppingCameraFraming(aspect: number): ChoppingCameraFraming {
  const blend = resolvePortraitBlend(aspect);
  const fov = lerp(CAMERA.fov, CAMERA.portrait.fov, blend);
  const distance = CAMERA.framing.distance * lerp(1, CAMERA.portrait.distanceScale, blend);
  const target: FramingVec3 = {
    x: CAMERA.framing.focus.x,
    y: CAMERA.framing.focus.y + CAMERA.portrait.focusLift * blend,
    z: CAMERA.framing.focus.z,
  };

  const elevation = CAMERA.framing.elevation * DEG_TO_RAD;
  const azimuth = CAMERA.framing.azimuth * DEG_TO_RAD;
  const cosElevation = Math.cos(elevation);
  const sinElevation = Math.sin(elevation);

  // 视线方向（相机 → 焦点）。azimuth 为正时相机偏向 -X，柴垛自然退到右后方。
  const direction = {
    x: cosElevation * Math.sin(azimuth),
    y: -sinElevation,
    z: -cosElevation * Math.cos(azimuth),
  };

  return {
    position: {
      x: target.x - distance * direction.x,
      y: target.y - distance * direction.y,
      z: target.z - distance * direction.z,
    },
    target,
    fov,
  };
}

/* -------------------------------------------------------------------------- */
/* 营地页                                                                      */
/* -------------------------------------------------------------------------- */

/**
 * 营地页的**纯竖屏**构图。
 *
 * 从 `CAMPFIRE_CAMERA` 的基准机位出发，按 `CAMPFIRE_CAMERA.portrait` 改写：
 * - 距离按 `distanceScale` 放大（窄画幅横向视野只有横屏的三成，必须拉远）；
 * - 方位角按 `azimuthOffset` 偏移（柴垛 / 木屋摆到左侧、吊壶摆到右侧）；
 * - 注视点按 `focusLift` 抬升（把营地压到画面中下部，给顶部夜空留白）；
 * - 视场角换成 `portrait.fov`。
 *
 * 仰角保持不变（相机与注视点一起抬高），因此不会触碰 OrbitControls 的
 * `minPolarAngle` / `maxPolarAngle` 限制；距离 7.19m 仍在 `maxDistance` 8.2 之内。
 */
function resolveCampfirePortraitFraming(): CampfireCameraFraming {
  const base = CAMPFIRE_CAMERA;
  const target: FramingVec3 = {
    x: base.target.x,
    y: base.target.y + base.portrait.focusLift,
    z: base.target.z,
  };
  const offset = {
    x: base.position.x - base.target.x,
    y: base.position.y - base.target.y,
    z: base.position.z - base.target.z,
  };
  const distance = Math.hypot(offset.x, offset.y, offset.z);
  const elevation = Math.asin(offset.y / distance);
  // 方位角约定与劈柴页一致：atan2(x, z)，正值让相机偏向 +X。
  const azimuth = Math.atan2(offset.x, offset.z) + base.portrait.azimuthOffset * DEG_TO_RAD;
  const scaled = distance * base.portrait.distanceScale;
  const cosElevation = Math.cos(elevation);
  return {
    position: {
      x: target.x + scaled * cosElevation * Math.sin(azimuth),
      y: target.y + scaled * Math.sin(elevation),
      z: target.z + scaled * cosElevation * Math.cos(azimuth),
    },
    target,
    fov: base.portrait.fov,
  };
}

/**
 * 按视口宽高比求解营地页的相机取景。
 *
 * 构图意图（见 `CAMPFIRE_CAMERA.portrait`）：
 * - 横屏沿用基准机位：火塘居中，备柴垛与木屋在左后，铁架吊壶在右；
 * - 窄画幅（手机竖屏）拉远、偏移方位角、抬焦点、放宽视场，
 *   让火塘 / 备柴垛 / 篝火木屋 / 吊壶四组关键物件同时入画且左右不被裁切。
 *
 * 横竖屏锚点沿用劈柴页那套（`CAMERA.framing` 的 1.6 / 0.5625），
 * 保证同一台设备在两页之间的过渡节奏一致；16:9 时 blend = 0，
 * 结果与 `CAMPFIRE_CAMERA` 的原始字段**逐个相等**（横屏行为零回归）。
 */
export function resolveCampfireCameraFraming(aspect: number): CampfireCameraFraming {
  const blend = resolvePortraitBlend(aspect);
  const portrait = resolveCampfirePortraitFraming();
  return {
    position: lerpVec3(CAMPFIRE_CAMERA.position, portrait.position, blend),
    target: lerpVec3(CAMPFIRE_CAMERA.target, portrait.target, blend),
    fov: lerp(CAMPFIRE_CAMERA.fov, portrait.fov, blend),
  };
}

/**
 * 判断世界点是否落在相机取景范围内。
 *
 * 用于校验构图：木桩与柴垛这些「必须入画」的关键锚点在任何画幅下都不能出画。
 */
export function isWithinFraming(
  framing: CameraFraming,
  aspect: number,
  point: FramingVec3,
): boolean {
  const safeAspect = Number.isFinite(aspect) && aspect > 0 ? aspect : 16 / 9;
  const tanVertical = Math.tan((framing.fov * DEG_TO_RAD) / 2);
  const tanHorizontal = tanVertical * safeAspect;

  const offset = {
    x: point.x - framing.position.x,
    y: point.y - framing.position.y,
    z: point.z - framing.position.z,
  };

  // 视线方向与屏幕右向（由注视点与相机位置反推）。
  const forward = {
    x: framing.target.x - framing.position.x,
    y: framing.target.y - framing.position.y,
    z: framing.target.z - framing.position.z,
  };
  const forwardLength = Math.hypot(forward.x, forward.y, forward.z);
  if (forwardLength < 1e-6) return false;
  const f = {
    x: forward.x / forwardLength,
    y: forward.y / forwardLength,
    z: forward.z / forwardLength,
  };
  const right = { x: -f.z, y: 0, z: f.x };
  const rightLength = Math.hypot(right.x, right.z);
  if (rightLength < 1e-6) return false;
  const r = { x: right.x / rightLength, y: 0, z: right.z / rightLength };
  const up = {
    x: f.y * r.z - f.z * r.y,
    y: f.z * r.x - f.x * r.z,
    z: f.x * r.y - f.y * r.x,
  };

  const depth = offset.x * f.x + offset.y * f.y + offset.z * f.z;
  if (depth <= 1e-6) return false;
  const lateral = offset.x * r.x + offset.y * r.y + offset.z * r.z;
  const vertical = offset.x * up.x + offset.y * up.y + offset.z * up.z;

  return Math.abs(lateral / depth) <= tanHorizontal && Math.abs(vertical / depth) <= tanVertical;
}
