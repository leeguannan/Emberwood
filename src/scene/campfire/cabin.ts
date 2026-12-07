/**
 * 雪夜营地建筑（以火养营 · 木屋三阶）的 3D 模块。
 *
 * 三阶营地建筑共用一个根节点，按阶段建三个子组：
 * - 阶段 1「原木挡风墙」：半圈去皮原木栅栏 —— 沿弧线切线排布的圆柱原木
 *   （`courses` 层 × `logsPerCourse` 根交错叠放）+ `postCount` 根立柱撑住骨架。
 * - 阶段 2「暖檐避雪木棚」：单坡杉木板条棚顶 —— `plankCount` 根板条沿坡向平铺，
 *   高低两排 `postCount` 根立柱撑起，檐口一侧覆一层薄雪。
 * - 阶段 3「暖光北欧小木屋」：交错原木墙 + 木门 + 两扇暖黄透光小窗 + 双坡屋顶。
 *
 * 数值纪律：所有几何参数一律读自 `config.CAMP_STRUCTURE`，本文件不硬编码任何尺寸；
 * 只有「渲染层专用」的结构性常量（屋面板厚、雪厚、入场动画时长等）留在本文件，
 * 并逐条注明原因。
 *
 * 职责边界：本模块只负责「长什么样、摆在哪、怎么立起来」，
 * 不掺任何玩法规则（造价、阶段效果属于 `src/game/camp/config.ts`）。
 */

import {
  BoxGeometry,
  Color,
  CylinderGeometry,
  ExtrudeGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  PointLight,
  Shape,
  Vector3,
} from 'three';

import { CAMP_STRUCTURE } from '../config.ts';
import type { CabinStructure, PbrTextureSet } from '../types.ts';

export type { CabinStructure };

/* -------------------------------------------------------------------------- */
/* 渲染层专用常量（config 未规定的结构性取值）                                  */
/* -------------------------------------------------------------------------- */

/** 阶段子组的节点名：场景装配与单测共用同一套名字。 */
const STAGE_GROUP_NAMES = {
  /** 阶段 1：原木挡风墙。 */
  windbreak: 'campfire-cabin-windbreak',
  /** 阶段 2：暖檐避雪木棚。 */
  shelter: 'campfire-cabin-shelter',
  /** 阶段 3：暖光北欧小木屋。 */
  cabin: 'campfire-cabin-cabin',
} as const;

/** 根节点名。 */
const ROOT_NAME = 'campfire-cabin-structure';

/** 入场动画时长（s）：从地下升起到完全立住。 */
const ENTRY_DURATION = 0.6;

/** 入场动画的升起行程（m）：建筑从地平线以下钻出来的高度。 */
const ENTRY_RISE = 1.1;

/** 入场动画的起始缩放（1 = 最终尺寸）：配合回弹做出「弹出」手感。 */
const ENTRY_SCALE_FROM = 0.82;

/** 屋面单板厚度（m）：config 未规定屋面构造层厚，取常见木望板尺度。 */
const ROOF_THICKNESS = 0.09;

/** 积雪层厚度（m）：纯装饰的薄雪层。 */
const SNOW_THICKNESS = 0.022;

/** 积雪基色（冷白，夜景下不刺眼）。 */
const SNOW_COLOR = 0xe4ecf8;

/** 屋脊处两坡交叠的长度（m）：避免双坡在屋脊留缝漏天。 */
const ROOF_RIDGE_OVERLAP = 0.16;

/** 屋面基色（深棕木望板，夜色下不至于糊成一块死黑）。 */
const ROOF_COLOR = 0x6f5539;

/** 椽头伸进屋面下的长度（m）：露出部分是 config 里的 rafterExpose。 */
const RAFTER_TAIL_LENGTH = 0.34;

/** 门窗套色（深棕，用来压住洞口边缘）。 */
const TRIM_COLOR = 0x4a3423;

/**
 * 窗台距墙脚的比例：config 未规定窗位，取一个能看见窗、又不挡门的高度。
 * 0.43 会把窗顶顶到 1.25m，几乎与檐口（1.26m）齐平 —— 檐下椽头在真实
 * 营地相机下正好斜切过窗顶，暖光窗上会横着一条黑带。降到 0.33 让窗台落在
 * 第 2 道原木层线上（0.5m），窗顶 1.0m 与椽头拉开净空。
 */
const WINDOW_SILL_RATIO = 0.33;

/** 窗离墙面的贴边距离（m）：config 未规定窗位，窗扇离墙角留一点余量。 */
const WINDOW_EDGE_MARGIN = 0.25;

/** 窗内点光源的作用距离（m）：够照亮门前雪地即可。 */
const WINDOW_LIGHT_DISTANCE = 4.5;

/** 原木端头之间留的接缝（m）：让层与层的错缝在画面上读得出来。 */
const LOG_JOINT_GAP = 0.012;

/**
 * 门窗面板相对原木墙最前表面的凸出量（m）。
 *
 * 正面墙是排圆柱原木：轴心在墙心线 frontX，圆柱最前表面在
 * frontX - logDiameter * 0.5。洞口边那圈被切开的圆柱端面（斜切边）会横在
 * 玻璃前面 —— 暖光窗上那道黑色斜条就是它们，不是 Z-fighting。
 *
 * 所以门窗面板只能**再往前站一点**，让整圈切面落到面板背面之后。
 */
const PANEL_PROUD = 0.006;

/** 门板 / 玻璃的厚度（m）。 */
const PANEL_THICKNESS = 0.05;

/**
 * 洞口相对门板 / 玻璃多出的一圈（m）。
 *
 * 洞口是按**矩形**挖的，而墙面是排圆柱原木：洞口边那圈被切开的圆柱端面
 * （斜切边）会横在玻璃前面 —— 暖光窗上那道黑色斜条就是它们。
 *
 * 所以洞口必须比玻璃大一圈，让端面整体落到玻璃后面。
 */
const CUT_MARGIN = 0.02;

/**
 * 套框（外凸的一圈厚边框）盖住面板边缘的宽度（m）。
 *
 * 套框内沿必须压住面板边缘一点：齐平就是两个面共面，Z-fighting 会让边框闪成斜条。
 */
const FLANGE_OVERLAP = 0.006;

/** 套框在面板之外多出的宽度（m）：盖住洞口边缘。 */
const FLANGE_BAND = 0.05;

/** 套框的厚度（m）：外凸在面板前面。 */
const FLANGE_DEPTH = 0.024;

/**
 * 套框背面探进面板的深度（m）。
 *
 * 套框背面与面板正面不能共面：共面就是 Z-fighting。探进去一点，
 * 两个实体互相交叠，既不共面也没有缝。
 */
const FLANGE_BACK_OVERLAP = 0.004;

/** 窗棂（竖梃）的宽度（m）。 */
const MULLION_WIDTH = 0.05;

/**
 * 窗棂探进玻璃的深度（m）。
 *
 * 窗棂贴在玻璃前面时若与玻璃正面共面，Z-fighting 会让竖梃闪成斜条；
 * 探进去一点就是两个实体交叠。
 */
const MULLION_OVERLAP = 0.01;

/** 可释放的资源（几何体与材质）。 */
type Disposable = { dispose(): void };

/* -------------------------------------------------------------------------- */
/* 对外接口                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 创建雪夜营地的木屋三阶结构。
 *
 * 返回的根节点（`campfire-cabin-structure`）下有三个阶段子组，顺序固定为
 * `campfire-cabin-windbreak` → `campfire-cabin-shelter` → `campfire-cabin-cabin`。
 *
 * `setStage(n)`：n=0 全部隐藏；n=1 只立风栅；n=2 风栅 + 木棚；n=3 全立。
 * 升阶时每一阶各自播一次入场动画（从地下升起 + 轻微缩放弹出，约 0.6s），
 * 降阶直接切到目标状态、不播动画。
 *
 * `options.initialStage` 指定创建时的初始阶段（直接切过去，不播动画）；
 * `options.groundY` 指定地面基准高度（缺省 0）。
 */
export function createCabinStructure(options?: {
  /** 初始阶段（0..3）：创建时直接切到该状态，不播入场动画。 */
  readonly initialStage?: number;
  /** 地面基准高度（m），缺省 0。 */
  readonly groundY?: number;
  /**
   * 树皮 PBR 四通道（可选）。
   *
   * 缺省时三阶建筑的原木是纯色塑料圆柱；接上之后才有纤维沟槽与纵向裂缝。
   */
  readonly barkMaps?: PbrTextureSet;
}): CabinStructure {
  const groundY = options?.groundY ?? 0;

  const root = new Group();
  root.name = ROOT_NAME;

  const disposables: Disposable[] = [];

  const windbreak = buildWindbreak(disposables, options?.barkMaps);
  const shelter = buildShelter(disposables, options?.barkMaps);
  const cabin = buildCabin(disposables, options?.barkMaps);

  const states: StageState[] = [
    createStageState(windbreak),
    createStageState(shelter),
    createStageState(cabin),
  ];
  for (const state of states) {
    state.group.position.y = groundY;
    state.group.visible = false;
    root.add(state.group);
  }

  let currentStage = 0;

  /** 把某一阶摆到入场动画的 t 时刻（t = 0 刚入地，t = 1 完全立住）。 */
  function applyEntryTransform(state: StageState, t: number): void {
    const rise = easeOutCubic(t);
    const pop = easeOutBack(t);
    state.group.position.y = groundY - ENTRY_RISE * (1 - rise);
    state.group.scale.setScalar(ENTRY_SCALE_FROM + (1 - ENTRY_SCALE_FROM) * pop);
  }

  function setStage(stage: number): void {
    const target = clampStage(stage);
    // 重复设置同一阶段：静默返回，不重播动画也不抛错。
    if (target === currentStage) return;
    applyStage(target, true);
  }

  /**
   * 应用目标阶段。
   *
   * `animate = true`（升阶）时，这一阶中还没立起来的部分会播入场动画；
   * `animate = false`（降阶、初始阶段）则直接切到最终状态。
   */
  function applyStage(target: number, animate: boolean): void {
    const raising = target > currentStage;
    currentStage = target;

    for (let index = 0; index < states.length; index += 1) {
      const state = states[index];
      if (!state) continue;
      const stageNumber = index + 1;
      if (stageNumber > target) {
        // 高于目标的阶：立即隐藏，不播退场动画。
        state.built = false;
        state.animating = false;
        state.progress = 1;
        state.group.visible = false;
        applyEntryTransform(state, 1);
        continue;
      }
      if (!state.built) {
        // 首次立起（或被拆掉后重新立起）：升阶时播入场动画。
        state.built = true;
        state.progress = animate ? 0 : 1;
        state.animating = animate;
        state.group.visible = true;
        applyEntryTransform(state, animate ? 0 : 1);
        continue;
      }
      if (!raising || !animate) {
        // 降阶时保留下来的阶：直接切到最终状态，不播动画。
        state.animating = false;
        state.progress = 1;
        applyEntryTransform(state, 1);
      }
      // 升阶时已经立好的阶保持原状（动画继续播或保持完成态）。
    }
  }

  // 初始阶段：直接切到目标状态（构造时没有「升阶」，不播入场动画）。
  applyStage(clampStage(options?.initialStage ?? 0), false);

  return {
    group: root,
    get stage(): number {
      return currentStage;
    },
    setStage,
    update(deltaSeconds: number): void {
      const delta = Math.max(0, deltaSeconds);
      if (delta === 0) return;
      for (const state of states) {
        if (!state.animating) continue;
        state.progress = Math.min(1, state.progress + delta / ENTRY_DURATION);
        applyEntryTransform(state, state.progress);
        if (state.progress >= 1) state.animating = false;
      }
    },
    dispose(): void {
      for (const item of disposables) item.dispose();
      disposables.length = 0;
      root.clear();
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 阶段状态                                                                    */
/* -------------------------------------------------------------------------- */

/** 单个阶段子组的动画状态。 */
interface StageState {
  /** 阶段子组。 */
  readonly group: Group;
  /** 是否已经立起来（曾经可见过）。 */
  built: boolean;
  /** 入场动画进度（0~1）。 */
  progress: number;
  /** 是否正在播入场动画。 */
  animating: boolean;
}

/** 创建一个初始为「未建造」的阶段状态。 */
function createStageState(group: Group): StageState {
  return { group, built: false, progress: 1, animating: false };
}

/** 把阶段号夹到 0..3。 */
function clampStage(stage: number): number {
  if (!Number.isFinite(stage)) return 0;
  return Math.min(Math.max(Math.floor(stage), 0), 3);
}

/* -------------------------------------------------------------------------- */
/* 摆放                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 把树皮 PBR 四通道挂到材质上。
 *
 * 三处约定：
 * - `aoMap.channel = 0`：three 的 aoMap 默认走 uv1，显式压回 uv0；
 * - `normalScale`：原木表面只要**轻轻**起伏，法线调太狠会在夜景里变成噪点；
 * - 不改 `color`：材质基色仍是 config 里的木色，贴图只负责叠加细节。
 */
function applyBarkMaps(material: MeshStandardMaterial, barkMaps?: PbrTextureSet): void {
  if (!barkMaps) return;
  material.map = barkMaps.albedo;
  material.normalMap = barkMaps.normalMap;
  material.roughnessMap = barkMaps.roughnessMap;
  material.aoMap = barkMaps.aoMap;
  material.aoMapIntensity = 0.85;
  material.aoMap.channel = 0;
  material.normalScale.set(0.55, 0.55);
}

/**
 * 把阶段子组摆到火塘外侧。
 *
 * 约定：局部 +X 指向「背离火塘」的方向，局部 -X 即朝向火塘——
 * 于是木屋的门窗、风栅的凹面、棚檐的低边都天然朝向火塘。
 */
function placeStage(
  group: Group,
  direction: { readonly x: number; readonly z: number },
  distance: number,
): void {
  group.position.set(direction.x * distance, 0, direction.z * distance);
  group.rotation.y = Math.atan2(-direction.z, direction.x);
}

/* -------------------------------------------------------------------------- */
/* 阶段 1：原木挡风墙                                                          */
/* -------------------------------------------------------------------------- */

/**
 * 构建阶段 1「原木挡风墙」。
 *
 * 形态：半圈（`arcAngle`）去皮原木栅栏。原木是圆柱段，沿弧线切线排布，
 * `courses` 层 × `logsPerCourse` 根交错叠放；`postCount` 根立柱撑住骨架，
 * 立柱顶端高过原木墙，露出的柱头就是「墙还没砌完」的中间态。
 */
function buildWindbreak(disposables: Disposable[], barkMaps?: PbrTextureSet): Group {
  const cfg = CAMP_STRUCTURE.windbreak;
  const group = new Group();
  group.name = STAGE_GROUP_NAMES.windbreak;
  placeStage(group, cfg.direction, cfg.distance);

  const woodMaterial = new MeshStandardMaterial({
    color: new Color(cfg.woodColor),
    // 去皮木的干涩感：粗糙度高、几乎不反光。
    roughness: 0.82,
    metalness: 0,
  });
  const postMaterial = new MeshStandardMaterial({
    color: new Color(cfg.postColor),
    roughness: 0.88,
    metalness: 0,
  });
  disposables.push(woodMaterial, postMaterial);
  applyBarkMaps(woodMaterial, barkMaps);
  applyBarkMaps(postMaterial, barkMaps);

  // 单位长度的圆柱原木：所有原木共用同一份几何体，靠 scale.y 调整长度。
  const logGeometry = new CylinderGeometry(
    cfg.logDiameter * 0.5,
    cfg.logDiameter * 0.46,
    1,
    10,
    1,
  );
  const postGeometry = new CylinderGeometry(
    cfg.postDiameter * 0.5,
    cfg.postDiameter * 0.46,
    cfg.postHeight,
    10,
    1,
  );
  disposables.push(logGeometry, postGeometry);

  // 弧线等分 → 相邻原木的弦长恒定；乘一点系数让端头互相搭接，不漏风。
  const step = cfg.arcAngle / cfg.logsPerCourse;
  const logLength = 2 * cfg.radius * Math.sin(step / 2) * 1.12;
  const up = new Vector3(0, 1, 0);

  for (let course = 0; course < cfg.courses; course += 1) {
    const y = cfg.logDiameter * 0.5 + course * cfg.logDiameter * 0.95;
    // 相邻层错开四分之一格：看得出交错叠放，又不会溢出弧线两端。
    const stagger = (course % 2 === 0 ? 1 : -1) * step * 0.25;
    for (let index = 0; index < cfg.logsPerCourse; index += 1) {
      // theta = 0 指向背离火塘的方向，因此弧线是「鼓肚朝外、凹面朝火」。
      const theta = -cfg.arcAngle / 2 + (index + 0.5) * step + stagger;
      const log = new Mesh(logGeometry, woodMaterial);
      log.name = `cabin-windbreak-log-${course}-${index}`;
      log.position.set(Math.cos(theta) * cfg.radius, y, Math.sin(theta) * cfg.radius);
      // 原木长轴对齐弧线切线。
      log.quaternion.setFromUnitVectors(
        up,
        new Vector3(-Math.sin(theta), 0, Math.cos(theta)),
      );
      log.scale.set(1, logLength, 1);
      log.castShadow = true;
      log.receiveShadow = true;
      group.add(log);
    }
  }

  for (let index = 0; index < cfg.postCount; index += 1) {
    const theta = -cfg.arcAngle / 2 + ((index + 0.5) * cfg.arcAngle) / cfg.postCount;
    const post = new Mesh(postGeometry, postMaterial);
    post.name = `cabin-windbreak-post-${index}`;
    post.position.set(
      Math.cos(theta) * cfg.radius,
      // 立柱略微下沉，根部才不会浮在雪面上。
      cfg.postHeight * 0.5 - cfg.postDiameter * 0.1,
      Math.sin(theta) * cfg.radius,
    );
    post.castShadow = true;
    post.receiveShadow = true;
    group.add(post);
  }

  return group;
}

/* -------------------------------------------------------------------------- */
/* 阶段 2：暖檐避雪木棚                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 构建阶段 2「暖檐避雪木棚」。
 *
 * 形态：单坡杉木棚顶。`plankCount` 根板条沿坡向铺设、沿宽度方向平铺
 * （板条宽 × 板条数 = 棚顶宽度）；`postCount` 根立柱分高低两排，
 * 低的一侧朝向火塘，檐口因此明显低于另一侧；檐口一侧的坡面上覆一层薄雪。
 */
function buildShelter(disposables: Disposable[], barkMaps?: PbrTextureSet): Group {
  const cfg = CAMP_STRUCTURE.shelter;
  const group = new Group();
  group.name = STAGE_GROUP_NAMES.shelter;
  placeStage(group, cfg.direction, cfg.distance);

  const plankMaterial = new MeshStandardMaterial({
    color: new Color(cfg.woodColor),
    roughness: 0.84,
    metalness: 0,
  });
  const postMaterial = new MeshStandardMaterial({
    color: new Color(cfg.postColor),
    roughness: 0.88,
    metalness: 0,
  });
  const snowMaterial = new MeshStandardMaterial({
    color: new Color(SNOW_COLOR),
    roughness: 0.92,
    metalness: 0,
  });
  disposables.push(plankMaterial, postMaterial, snowMaterial);
  applyBarkMaps(plankMaterial, barkMaps);
  applyBarkMaps(postMaterial, barkMaps);

  const slopeRad = (cfg.slopeDeg * Math.PI) / 180;
  const tanSlope = Math.tan(slopeRad);
  const cosSlope = Math.cos(slopeRad);
  const slopeLength = cfg.depth / cosSlope;

  // 高侧立柱在 +X（背离火塘），低侧在 -X（朝向火塘）：檐口低、屋脊高。
  const highPostX = cfg.depth * 0.5 - cfg.postDiameter * 0.5;
  const lowPostX = -cfg.depth * 0.5 + cfg.postDiameter * 0.5;
  // 棚顶下表面沿 X 的高度：高侧立柱顶恰好等于 postHeight。
  const undersideY = (x: number): number => cfg.postHeight - (highPostX - x) * tanSlope;

  const postGeometry = new CylinderGeometry(
    cfg.postDiameter * 0.5,
    cfg.postDiameter * 0.46,
    1,
    10,
    1,
  );
  disposables.push(postGeometry);

  const postRows: readonly { readonly x: number; readonly height: number }[] = [
    { x: highPostX, height: cfg.postHeight },
    { x: lowPostX, height: undersideY(lowPostX) },
  ];
  for (let rowIndex = 0; rowIndex < postRows.length; rowIndex += 1) {
    const row = postRows[rowIndex];
    if (!row) continue;
    for (const side of [-1, 1] as const) {
      const post = new Mesh(postGeometry, postMaterial);
      post.name = `cabin-shelter-post-${rowIndex}-${side > 0 ? 'right' : 'left'}`;
      post.position.set(
        row.x,
        row.height * 0.5,
        side * (cfg.width * 0.5 - cfg.postDiameter * 0.5),
      );
      post.scale.set(1, row.height, 1);
      post.castShadow = true;
      post.receiveShadow = true;
      group.add(post);
    }
  }

  // 板条：沿坡向铺设，宽度方向平铺 plankCount 根。
  const plankGeometry = new BoxGeometry(slopeLength, cfg.plankThickness, cfg.plankWidth);
  const snowGeometry = new BoxGeometry(slopeLength * 0.5, SNOW_THICKNESS, cfg.plankWidth);
  disposables.push(plankGeometry, snowGeometry);

  const halfThickness = cfg.plankThickness * 0.5;
  // 坡面法线（朝上、朝低侧）：板条与雪层都沿它偏移。
  const normalX = -Math.sin(slopeRad);
  const normalY = Math.cos(slopeRad);

  for (let index = 0; index < cfg.plankCount; index += 1) {
    const z = -cfg.width * 0.5 + cfg.plankWidth * (index + 0.5);
    const centerX = halfThickness * normalX;
    const centerY = undersideY(0) + halfThickness * normalY;

    const plank = new Mesh(plankGeometry, plankMaterial);
    plank.name = `cabin-shelter-plank-${index}`;
    plank.position.set(centerX, centerY, z);
    plank.rotation.z = slopeRad;
    plank.castShadow = true;
    plank.receiveShadow = true;
    group.add(plank);

    // 薄雪：盖在坡面靠檐口的半段上（「檐口一侧有点雪」）。
    const snowCenterX =
      centerX + (-slopeLength * 0.25) * Math.cos(slopeRad) +
      (halfThickness + SNOW_THICKNESS * 0.5) * normalX;
    const snowCenterY =
      centerY + (-slopeLength * 0.25) * Math.sin(slopeRad) +
      (halfThickness + SNOW_THICKNESS * 0.5) * normalY;
    const snow = new Mesh(snowGeometry, snowMaterial);
    snow.name = `cabin-shelter-snow-${index}`;
    snow.position.set(snowCenterX, snowCenterY, z);
    snow.rotation.z = slopeRad;
    snow.castShadow = true;
    snow.receiveShadow = true;
    group.add(snow);
  }

  return group;
}

/* -------------------------------------------------------------------------- */
/* 阶段 3：暖光北欧小木屋                                                      */
/* -------------------------------------------------------------------------- */

/** 墙面洞口（门 / 窗）在墙面局部坐标下的矩形。 */
interface Opening {
  /** 洞口左边界（沿墙延展方向）。 */
  readonly u0: number;
  /** 洞口右边界（沿墙延展方向）。 */
  readonly u1: number;
  /** 洞口下沿（高度）。 */
  readonly y0: number;
  /** 洞口上沿（高度）。 */
  readonly y1: number;
}

/** 一面墙的构造描述。 */
interface WallPlan {
  /** 墙延展的局部轴（'z' = 沿 Z 轴铺，'x' = 沿 X 轴铺）。 */
  readonly axis: 'x' | 'z';
  /** 墙所在的固定坐标（沿另一根轴）。 */
  readonly offset: number;
  /** 墙长（m）。 */
  readonly length: number;
  /** 洞口列表。 */
  readonly openings: readonly Opening[];
}

/**
 * 构建阶段 3「暖光北欧小木屋」。
 *
 * 形态：`courseCount` 层交错原木墙板（每层接缝左右错半段，log cabin 观感），
 * 木门（`doorWidth` / `doorHeight` / `doorColor`），两扇暖黄透光小窗
 * （emissive 材质 + 各挂一盏 PointLight），以及深色双坡屋顶（`roofHeight` /
 * `roofOverhang`）。门窗洞口是把原木层「切开」得到的，所以门窗是真的洞。
 */
function buildCabin(disposables: Disposable[], barkMaps?: PbrTextureSet): Group {
  const cfg = CAMP_STRUCTURE.cabin;
  const group = new Group();
  group.name = STAGE_GROUP_NAMES.cabin;
  placeStage(group, cfg.direction, cfg.distance);

  const logMaterial = new MeshStandardMaterial({
    color: new Color(cfg.woodColor),
    roughness: 0.85,
    metalness: 0,
  });
  const doorMaterial = new MeshStandardMaterial({
    color: new Color(cfg.doorColor),
    roughness: 0.8,
    metalness: 0,
  });
  const trimMaterial = new MeshStandardMaterial({
    color: new Color(TRIM_COLOR),
    roughness: 0.86,
    metalness: 0,
  });
  const roofMaterial = new MeshStandardMaterial({
    color: new Color(ROOF_COLOR),
    roughness: 0.9,
    metalness: 0,
  });
  const snowMaterial = new MeshStandardMaterial({
    color: new Color(SNOW_COLOR),
    roughness: 0.92,
    metalness: 0,
  });
  const glassMaterial = new MeshStandardMaterial({
    // 玻璃本体是深色，亮的是 emissive：夜里看就是两团暖黄的光。
    color: new Color(0x2b2118),
    emissive: new Color(cfg.windowColor),
    emissiveIntensity: cfg.windowEmissiveIntensity,
    roughness: 0.35,
    metalness: 0,
  });
  disposables.push(logMaterial, doorMaterial, trimMaterial, roofMaterial, snowMaterial, glassMaterial);
  // 原木墙、门、门套、屋面板条都复用树皮 PBR；玻璃与雪面不贴。
  applyBarkMaps(logMaterial, barkMaps);
  applyBarkMaps(doorMaterial, barkMaps);
  applyBarkMaps(trimMaterial, barkMaps);
  applyBarkMaps(roofMaterial, barkMaps);

  // 原木层高：墙高按层数均分，最后一层顶正好等于 wallHeight。
  const courseSpacing = cfg.wallHeight / cfg.courseCount;
  const halfWidth = cfg.width * 0.5;
  const halfDepth = cfg.depth * 0.5;

  // 门与窗都开在朝向火塘的正面墙（局部 -X 面）。
  const frontX = -halfDepth;
  const windowCenter = halfWidth - cfg.windowWidth * 0.5 - WINDOW_EDGE_MARGIN;
  const windowSill = courseSpacing * Math.round(cfg.wallHeight * WINDOW_SILL_RATIO / courseSpacing);
  // 洞口必须比玻璃 / 门板**大一圈**（CUT_MARGIN）：
  // 洞口是按「矩形」挖的，而墙面是排圆柱原木 —— 洞口边那圈被切开的圆柱端面
  // （斜切边）会横在玻璃前面，暖光窗上那道黑色斜条就是它们。
  // 洞口大一圈，这圈端面就整体落到面板后面去了。
  const windowGap = CUT_MARGIN;
  const doorGap = CUT_MARGIN;
  const frontOpenings: readonly Opening[] = [
    {
      u0: -cfg.doorWidth * 0.5 - doorGap,
      u1: cfg.doorWidth * 0.5 + doorGap,
      y0: 0,
      y1: cfg.doorHeight + doorGap,
    },
    // 窗洞的竖直下沿取 **windowSill 本值**，不再向下让出 CUT_MARGIN。
    //
    // 洞口是「整层切掉」的：只要洞口与某层原木的竖直区间有一点点交集，
    // 这一层在洞口水平投影内的原木就整段消失。下沿若再往下让出 CUT_MARGIN，
    // 洞口就会探进窗台以下那一层原木（course 1）——窗正下方直接出现一个
    // 黑洞（那层原木没了，透出屋里的黑）。
    //
    // windowSill 正好落在原木层线上（courseSpacing 的整数倍），
    // 于是洞口下沿 = 层线，course 1 与洞口零交集 → 窗台以下那层原木完整保留；
    // course 2（窗台所在层）照常被切开，洞口只存在于窗台之上。
    {
      u0: windowCenter - cfg.windowWidth * 0.5 - windowGap,
      u1: windowCenter + cfg.windowWidth * 0.5 + windowGap,
      y0: windowSill,
      y1: windowSill + cfg.windowHeight + windowGap,
    },
    {
      u0: -windowCenter - cfg.windowWidth * 0.5 - windowGap,
      u1: -windowCenter + cfg.windowWidth * 0.5 + windowGap,
      y0: windowSill,
      y1: windowSill + cfg.windowHeight + windowGap,
    },
  ];

  const walls: readonly WallPlan[] = [
    { axis: 'z', offset: frontX, length: cfg.width, openings: frontOpenings },
    { axis: 'z', offset: halfDepth, length: cfg.width, openings: [] },
    // 两侧墙比正面短一个原木直径：端头正好抵在正背墙的内侧，形成咬合角。
    { axis: 'x', offset: -halfWidth, length: cfg.depth - cfg.logDiameter, openings: [] },
    { axis: 'x', offset: halfWidth, length: cfg.depth - cfg.logDiameter, openings: [] },
  ];

  const logGeometry = new CylinderGeometry(
    cfg.logDiameter * 0.5,
    cfg.logDiameter * 0.46,
    1,
    12,
    1,
  );
  disposables.push(logGeometry);

  for (let wallIndex = 0; wallIndex < walls.length; wallIndex += 1) {
    const plan = walls[wallIndex];
    if (!plan) continue;
    buildWallLogs(plan, cfg.courseCount, courseSpacing, logMaterial, logGeometry, group, wallIndex);
  }

  /* --- 门 --------------------------------------------------------------- */
  // 门板与玻璃的**正面**站在原木墙最前面（frontX - logDiameter * 0.5）再往前一点：
  // 洞口边被切开的圆柱端面（斜切边）整体落在门板背面之后，不会横穿门板。
  const panelFaceX = frontX - cfg.logDiameter * 0.5 - PANEL_PROUD;
  // 面板中心：面板从面板正面向墙里延伸 PANEL_THICKNESS。
  const panelCenterX = panelFaceX + PANEL_THICKNESS * 0.5;

  const door = new Mesh(
    new BoxGeometry(PANEL_THICKNESS, cfg.doorHeight, cfg.doorWidth),
    doorMaterial,
  );
  door.name = 'cabin-cabin-door';
  door.position.set(panelCenterX, cfg.doorHeight * 0.5, 0);
  door.castShadow = true;
  door.receiveShadow = true;
  group.add(door);
  disposables.push(door.geometry);

  // 门套：两根门框 + 一根门楣。
  //
  // 分两层做，这是黑斜条问题的正解：
  // 1) **外凸套框**（FLANGE）：浮在墙前面一圈，压住门板边缘与洞口切边，
  //    内沿探进门板一点（FLANGE_BACK_OVERLAP），不与门板共面；
  // 2) 套框只做一圈，不往墙里插 —— 插进圆柱原木的斜切面就是斜条本身。
  const flangeFaceX = panelFaceX - FLANGE_BACK_OVERLAP;
  const flangeCenterX = flangeFaceX - FLANGE_DEPTH * 0.5;
  for (const side of [-1, 1] as const) {
    const jamb = new Mesh(
      new BoxGeometry(FLANGE_DEPTH, cfg.doorHeight + FLANGE_BAND * 2, FLANGE_BAND),
      trimMaterial,
    );
    jamb.name = `cabin-cabin-door-jamb-${side > 0 ? 'right' : 'left'}`;
    jamb.position.set(
      flangeCenterX,
      cfg.doorHeight * 0.5,
      side * (cfg.doorWidth * 0.5 + FLANGE_OVERLAP - FLANGE_BAND * 0.5),
    );
    jamb.castShadow = true;
    group.add(jamb);
    disposables.push(jamb.geometry);
  }
  const lintel = new Mesh(
    new BoxGeometry(FLANGE_DEPTH, FLANGE_BAND, cfg.doorWidth + FLANGE_BAND * 2),
    trimMaterial,
  );
  lintel.name = 'cabin-cabin-door-lintel';
  lintel.position.set(
    flangeCenterX,
    cfg.doorHeight + FLANGE_OVERLAP - FLANGE_BAND * 0.5,
    0,
  );
  lintel.castShadow = true;
  group.add(lintel);
  disposables.push(lintel.geometry);

  /* --- 窗 --------------------------------------------------------------- */
  for (const side of [-1, 1] as const) {
    const z = side * windowCenter;
    const windowCenterY = windowSill + cfg.windowHeight * 0.5;

    const glass = new Mesh(
      new BoxGeometry(PANEL_THICKNESS, cfg.windowHeight, cfg.windowWidth),
      glassMaterial,
    );
    glass.name = `cabin-cabin-window-${side > 0 ? 'right' : 'left'}`;
    // 玻璃正面与门板同一平面：整圈洞口切边都落在玻璃背面之后。
    glass.position.set(panelCenterX, windowCenterY, z);
    group.add(glass);
    disposables.push(glass.geometry);

    // 窗套：四边外凸在玻璃前面，内沿压住玻璃边缘一点（不是共面）。
    for (const edge of [-1, 1] as const) {
      const vertical = new Mesh(
        new BoxGeometry(FLANGE_DEPTH, cfg.windowHeight + FLANGE_BAND * 2, FLANGE_BAND),
        trimMaterial,
      );
      vertical.name = `cabin-cabin-window-jamb-${side > 0 ? 'right' : 'left'}-${edge > 0 ? 'right' : 'left'}`;
      vertical.position.set(
        flangeCenterX,
        windowCenterY,
        z + edge * (cfg.windowWidth * 0.5 + FLANGE_OVERLAP - FLANGE_BAND * 0.5),
      );
      vertical.castShadow = true;
      group.add(vertical);
      disposables.push(vertical.geometry);
    }
    for (const edge of [-1, 1] as const) {
      const horizontal = new Mesh(
        new BoxGeometry(FLANGE_DEPTH, FLANGE_BAND, cfg.windowWidth + FLANGE_BAND * 2),
        trimMaterial,
      );
      horizontal.name = `cabin-cabin-window-sill-${side > 0 ? 'right' : 'left'}-${edge > 0 ? 'top' : 'bottom'}`;
      horizontal.position.set(
        flangeCenterX,
        windowCenterY + edge * (cfg.windowHeight * 0.5 + FLANGE_OVERLAP - FLANGE_BAND * 0.5),
        z,
      );
      horizontal.castShadow = true;
      group.add(horizontal);
      disposables.push(horizontal.geometry);
    }

    // 窗棂：一根竖梃，把窗户分成两格。
    // 竖梃浮在玻璃前面并探进玻璃一点（MULLION_OVERLAP），
    // 不与玻璃共面 —— 共面就是 Z-fighting，竖梃会闪成斜条。
    const mullion = new Mesh(
      new BoxGeometry(MULLION_OVERLAP + 0.01, cfg.windowHeight, MULLION_WIDTH),
      trimMaterial,
    );
    mullion.name = `cabin-cabin-window-mullion-${side > 0 ? 'right' : 'left'}`;
    mullion.position.set(panelFaceX + MULLION_OVERLAP * 0.5, windowCenterY, z);
    group.add(mullion);
    disposables.push(mullion.geometry);

    // 窗内暖光：照亮门前雪地。
    const light = new PointLight(
      cfg.windowColor,
      cfg.windowLightIntensity,
      WINDOW_LIGHT_DISTANCE,
      2,
    );
    light.name = `cabin-cabin-window-light-${side > 0 ? 'right' : 'left'}`;
    light.position.set(
      panelFaceX - 0.22,
      windowCenterY,
      z,
    );
    group.add(light);
  }

  /* --- 双坡屋顶 --------------------------------------------------------- */
  // 屋脊沿 Z（宽度方向）延伸，两坡分别朝 ±X（深度方向）落下：
  // 半坡的水平跨度 = halfDepth，垂直落差 = roofHeight，出檐再外伸 roofOverhang。
  const pitch = Math.atan2(cfg.roofHeight, halfDepth);
  const cosPitch = Math.cos(pitch);
  const sinPitch = Math.sin(pitch);
  const run = halfDepth + cfg.roofOverhang;
  // 檐口高度：沿屋面从屋脊外推 run 之后的高度。
  const eaveY = cfg.wallHeight + cfg.roofHeight - Math.tan(pitch) * run;
  // 板长：从檐口走到屋脊再越过一小段，两坡在屋脊交叠、不会漏缝。
  const slopeLength = run / cosPitch + ROOF_RIDGE_OVERLAP;
  const roofLength = cfg.width + cfg.roofOverhang * 2;
  const roofGeometry = new BoxGeometry(slopeLength, ROOF_THICKNESS, roofLength);
  const roofSnowGeometry = new BoxGeometry(slopeLength, SNOW_THICKNESS, roofLength - 0.12);
  disposables.push(roofGeometry, roofSnowGeometry);

  for (const side of [-1, 1] as const) {
    // 坡向单位向量：从檐口指向屋脊（越过中线）。
    const slopeX = -side * cosPitch;
    const slopeY = sinPitch;
    // 屋面法线：朝上、朝外。
    const normalX = side * sinPitch;
    const normalY = cosPitch;
    // 板心：从檐口沿坡向推半段板长。
    const centerX = side * run + slopeX * (slopeLength * 0.5);
    const centerY = eaveY + slopeY * (slopeLength * 0.5);

    const roof = new Mesh(roofGeometry, roofMaterial);
    roof.name = `cabin-cabin-roof-${side > 0 ? 'right' : 'left'}`;
    roof.position.set(
      centerX + normalX * ROOF_THICKNESS * 0.5,
      centerY + normalY * ROOF_THICKNESS * 0.5,
      0,
    );
    // 板的长轴对齐坡向。
    roof.rotation.z = side > 0 ? Math.PI - pitch : pitch;
    roof.castShadow = true;
    roof.receiveShadow = true;
    group.add(roof);

    // 屋面积雪：沿坡面铺一层薄雪。
    const snow = new Mesh(roofSnowGeometry, snowMaterial);
    snow.name = `cabin-cabin-roof-snow-${side > 0 ? 'right' : 'left'}`;
    snow.position.set(
      centerX + normalX * (ROOF_THICKNESS + SNOW_THICKNESS) * 0.5,
      centerY + normalY * (ROOF_THICKNESS + SNOW_THICKNESS) * 0.5,
      0,
    );
    snow.rotation.z = roof.rotation.z;
    snow.castShadow = true;
    snow.receiveShadow = true;
    group.add(snow);
  }

  /* --- 檐下外露椽头 + 檐灯 ------------------------------------------------ */
  // 相机在火塘这一侧，屋面底面是背光面：不加结构就是一大块死黑。
  // 所以正面坡檐口排一圈椽头（北欧原木屋的标志），再挂一盏暖灯，
  // 让底面被自家灯光舔亮，而不是被雪原吞掉。
  const rafterGeometry = new BoxGeometry(
    cfg.rafterExpose + RAFTER_TAIL_LENGTH,
    cfg.rafterSize,
    cfg.rafterSize,
  );
  const lanternGeometry = new BoxGeometry(0.13, 0.19, 0.13);
  disposables.push(rafterGeometry, lanternGeometry);

  const lanternMaterial = new MeshStandardMaterial({
    color: new Color(0x4a3320),
    emissive: new Color(cfg.eaveLanternColor),
    emissiveIntensity: 2.4,
    roughness: 0.6,
    metalness: 0,
  });
  disposables.push(lanternMaterial);

  // 只做正面坡（side = -1，朝火塘那一侧）：它是玩家唯一看得见的檐口。
  const frontSide = -1 as const;
  const frontSlopeX = -frontSide * cosPitch;
  const frontSlopeY = sinPitch;
  const frontNormalX = frontSide * sinPitch;
  const frontNormalY = cosPitch;
  const frontEaveX = frontSide * run;
  const frontEaveY = eaveY;

  const rafterSpan = roofLength - 0.24;
  const rafterDivisor = Math.max(1, Number(cfg.rafterCount) - 1);
  for (let index = 0; index < cfg.rafterCount; index += 1) {
    const ratio = Number(cfg.rafterCount) === 1 ? 0.5 : index / rafterDivisor;
    const z = -rafterSpan * 0.5 + rafterSpan * ratio;
    // 沿坡向的位置：椽头是「尾部长度藏在屋面板下、露出长度挑出檐口」的构件。
    //   沿坡向坐标 0 = 檐口线，负 = 朝火塘一侧挑出，正 = 伸进屋面底下。
    //   所以中心点应该落在 (尾部 - 露出) / 2 上：尾部长 0.34m 藏在板下，
    //   露头 0.12m 挑出檐口。写成负号会让整排椽头朝火塘多挑出 0.34m，
    //   正好斜切在窗户前面 —— 暖光窗上的黑色斜条就是它们。
    const along = (RAFTER_TAIL_LENGTH - cfg.rafterExpose) * 0.5;
    const rafter = new Mesh(rafterGeometry, trimMaterial);
    rafter.name = `cabin-cabin-rafter-${index}`;
    rafter.position.set(
      frontEaveX + frontSlopeX * along - frontNormalX * (cfg.rafterSize * 0.5),
      frontEaveY + frontSlopeY * along - frontNormalY * (cfg.rafterSize * 0.5),
      z,
    );
    rafter.rotation.z = pitch;
    rafter.castShadow = true;
    group.add(rafter);
  }

  // 檐灯：挂在正面檐口正中偏下，光从下往上照亮屋面底面。
  const lantern = new Mesh(lanternGeometry, lanternMaterial);
  lantern.name = 'cabin-cabin-eave-lantern';
  lantern.position.set(frontEaveX - 0.06, frontEaveY - 0.24, 0);
  group.add(lantern);

  const lanternLight = new PointLight(
    cfg.eaveLanternColor,
    cfg.eaveLanternIntensity,
    cfg.eaveLanternDistance,
    2,
  );
  lanternLight.name = 'cabin-cabin-eave-light';
  lanternLight.position.set(frontEaveX - 0.06, frontEaveY - 0.3, 0);
  group.add(lanternLight);

  /* --- 山墙（把屋脊下方的三角形空隙补上） -------------------------------- */
  // 山墙斜边与屋面斜边同坡（roofHeight / halfDepth），所以底边正好取 halfDepth。
  const gableHalf = halfDepth;
  const gableThickness = cfg.logDiameter * 0.5;
  const gableShape = new Shape();
  gableShape.moveTo(-gableHalf, 0);
  gableShape.lineTo(gableHalf, 0);
  gableShape.lineTo(0, cfg.roofHeight);
  gableShape.closePath();
  const gableGeometry = new ExtrudeGeometry(gableShape, {
    depth: gableThickness,
    bevelEnabled: false,
  });
  disposables.push(gableGeometry);

  for (const side of [-1, 1] as const) {
    const gable = new Mesh(gableGeometry, logMaterial);
    gable.name = `cabin-cabin-gable-${side > 0 ? 'right' : 'left'}`;
    gable.position.set(
      0,
      cfg.wallHeight,
      side * (halfWidth + cfg.logDiameter * 0.5) - (side > 0 ? gableThickness : 0),
    );
    gable.castShadow = true;
    gable.receiveShadow = true;
    group.add(gable);
  }

  return group;
}

/**
 * 铺一面墙的原木层。
 *
 * 每层由两段原木拼成，接缝位置在层与层之间左右交替（错半段），
 * 形成 log cabin 的经典咬合观感；洞口（门 / 窗）会把相交的层切成更短的段。
 */
function buildWallLogs(
  plan: WallPlan,
  courseCount: number,
  courseSpacing: number,
  material: MeshStandardMaterial,
  geometry: CylinderGeometry,
  group: Group,
  wallIndex: number,
): void {
  const halfLength = plan.length * 0.5;
  for (let course = 0; course < courseCount; course += 1) {
    const yBottom = course * courseSpacing;
    const yTop = yBottom + courseSpacing;
    // 错半段：接缝在 ±1/4 墙长之间交替。
    const joint = (course % 2 === 0 ? -1 : 1) * plan.length * 0.25;
    const segments: readonly { readonly u0: number; readonly u1: number }[] = [
      { u0: -halfLength, u1: joint },
      { u0: joint, u1: halfLength },
    ];
    for (let segmentIndex = 0; segmentIndex < segments.length; segmentIndex += 1) {
      const segment = segments[segmentIndex];
      if (!segment) continue;
      const pieces = subtractOpenings(segment, plan.openings, yBottom, yTop);
      for (let pieceIndex = 0; pieceIndex < pieces.length; pieceIndex += 1) {
        const piece = pieces[pieceIndex];
        if (!piece) continue;
        const length = piece.u1 - piece.u0 - LOG_JOINT_GAP;
        if (length <= 0.03) continue;
        const centerU = (piece.u0 + piece.u1) * 0.5;
        const log = new Mesh(geometry, material);
        log.name = `cabin-cabin-wall-${wallIndex}-${course}-${segmentIndex}-${pieceIndex}`;
        if (plan.axis === 'z') {
          log.position.set(plan.offset, yBottom + courseSpacing * 0.5, centerU);
          // 圆柱长轴（+Y）转到 +Z：原木沿 Z 轴铺。
          log.rotation.x = Math.PI / 2;
        } else {
          log.position.set(centerU, yBottom + courseSpacing * 0.5, plan.offset);
          // 圆柱长轴（+Y）转到 +X：原木沿 X 轴铺。
          log.rotation.z = -Math.PI / 2;
        }
        log.scale.set(1, length, 1);
        log.castShadow = true;
        log.receiveShadow = true;
        group.add(log);
      }
    }
  }
}

/**
 * 从一段原木里挖掉所有与该层竖直相交的洞口。
 *
 * 返回剩下的若干段（沿墙延展方向的一维区间）。
 */
function subtractOpenings(
  segment: { readonly u0: number; readonly u1: number },
  openings: readonly Opening[],
  yBottom: number,
  yTop: number,
): { u0: number; u1: number }[] {
  let pieces: { u0: number; u1: number }[] = [{ ...segment }];
  for (const opening of openings) {
    // 洞口与该层在竖直方向没有交集就不切。
    if (Math.min(yTop, opening.y1) - Math.max(yBottom, opening.y0) <= 0) continue;
    const next: { u0: number; u1: number }[] = [];
    for (const piece of pieces) {
      if (opening.u1 <= piece.u0 || opening.u0 >= piece.u1) {
        next.push(piece);
        continue;
      }
      if (opening.u0 > piece.u0) {
        next.push({ u0: piece.u0, u1: Math.min(opening.u0, piece.u1) });
      }
      if (opening.u1 < piece.u1) {
        next.push({ u0: Math.max(opening.u1, piece.u0), u1: piece.u1 });
      }
    }
    pieces = next;
  }
  return pieces;
}

/* -------------------------------------------------------------------------- */
/* 缓动                                                                        */
/* -------------------------------------------------------------------------- */

/** 缓出三次方（用于升起行程）。 */
function easeOutCubic(t: number): number {
  const inverse = 1 - t;
  return 1 - inverse * inverse * inverse;
}

/** 缓出带回弹（用于缩放弹出）：末段冲过头一点再收回来。 */
function easeOutBack(t: number): number {
  const overshoot = 2.2;
  const shifted = t - 1;
  return 1 + (overshoot + 1) * shifted * shifted * shifted + overshoot * shifted * shifted;
}
