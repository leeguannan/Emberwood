import {
  CircleGeometry,
  Color,
  CylinderGeometry,
  Group,
  IcosahedronGeometry,
  LatheGeometry,
  Mesh,
  MeshBasicMaterial,
  MeshStandardMaterial,
  SphereGeometry,
  TorusGeometry,
  Vector2,
  Vector3,
} from 'three';

import type { BrewKind } from '../../game/camp/types.ts';
import { CAMP_LIFE_SCENE } from '../config.ts';
import type { HearthRig } from '../types.ts';
import { randomUnit } from './random.ts';

export type { HearthRig };

/**
 * 围炉生活陈设：火塘铁架吊壶（煮茶）+ 炭床边烤红薯。
 *
 * 模块职责：
 * - 只做「陈设」的表现层：几何搭建、蒸汽、吊壶微摆、火光在铁器上的暖反射；
 * - 不含任何玩法规则（何时开煮、煮多久、耗多少柴）——外部通过
 *   `setBrew(kind, progress)` 把状态推进来，这里只负责把状态翻译成画面；
 * - 所有几何尺寸一律取自 `config.CAMP_LIFE_SCENE`，模块内不写死任何几何数值。
 *
 * 摆放约定：
 * - `group` 的原点在**火塘中心的地面基准线**上（`group.position.y = groundY`）；
 *   铁架与红薯作为子节点，按 config 的「方向 + 距离」向火塘外侧摆放。
 *
 * 拾取约定（与接入层的射线拾取对齐）：
 * - `kettle.userData.interactive === 'brew:tea'`；
 * - `sweetPotato.userData.interactive === 'brew:sweetPotato'`；
 * - 两者是**组节点**，其全部子网格沿用同一 `interactive` 标记，
 *   因此射线无论命中组本身还是子网格，都能读到同一个交互标识；
 * - 注意：`kettle` / `sweetPotato` 是 Group，本身没有可拾取的面，
 *   拾取时请用 `recursive = true`，或直接以子网格为拾取目标。
 *
 * 状态约定（供单测断言的只读字段）：
 * - `userData.brewKind`：`'tea' | 'sweetPotato' | null`，表示该节点当前对应的烹煮；
 * - `userData.brewProgress`：`0..1` 的**已夹紧**进度（不在烹煮时为 0）。
 *   这两个字段由 `setBrew` 写入，只读使用，不要在别处改写。
 */

/** 铁架与吊壶的几何参数（取自 `config.CAMP_LIFE_SCENE.hearth`）。 */
const HEARTH = CAMP_LIFE_SCENE.hearth;

/** 烤红薯的几何参数（取自 `config.CAMP_LIFE_SCENE.sweetPotato`）。 */
const POTATO = CAMP_LIFE_SCENE.sweetPotato;

/* -------------------------------------------------------------------------- */
/* 模块内部实现常量（动效参数，不是几何尺寸，故不来自 config）                */
/* -------------------------------------------------------------------------- */

/** 壶嘴冒出的蒸汽粒数：少量即可，过多会把壶体糊住。 */
const STEAM_COUNT = 7;
/** 单粒蒸汽的生命期（s）。 */
const STEAM_LIFETIME = 1.7;
/** 蒸汽在生命期内飘升的高度（m）。 */
const STEAM_RISE_HEIGHT = 0.62;
/** 单粒蒸汽的半径（m）。 */
const STEAM_RADIUS = 0.026;
/** 吊壶摆动的最大横向位移（m）：刻意取 0.01~0.02 之间的极小幅。 */
const KETTLE_SWING_METERS = 0.015;
/** 吊壶摆动角速度（rad/s）。 */
const KETTLE_SWING_RATE = 0.62;
/** 茶汤由浅到深的两个颜色（progress 0 → 1）。 */
const TEA_LIGHT_COLOR = 0xcaa463;
const TEA_DARK_COLOR = 0x5a3113;
/** 壶身被火光映出的基础暖光强度。 */
const FIRE_REFLECT_INTENSITY = 0.12;
/** 茶煮到头时额外叠加的暖光强度上限。 */
const BREW_GLOW_INTENSITY = 0.38;
/** 红薯从生到熟的膨胀量上限（缩放 1 → 1.06）。 */
const POTATO_SWELL = 0.06;
/** 压住红薯的小炭块数量。 */
const POTATO_COAL_COUNT = 3;
/** 单帧 dt 上限（s）：防止卡顿帧让蒸汽瞬移。 */
const MAX_DELTA_SECONDS = 0.1;

/** 蒸汽粒：各自独立上升与淡出的小球。 */
interface SteamPuff {
  /** 蒸汽球节点。 */
  readonly mesh: Mesh;
  /** 蒸汽球材质：每粒独立，才能各自淡出。 */
  readonly material: MeshBasicMaterial;
  /** 随机种子：决定横向偏移与摆动相位。 */
  readonly seed: number;
  /** 已存活时间（s）。 */
  life: number;
}

/** 围炉生活陈设的创建参数。 */
export interface HearthRigOptions {
  /** 地面基准高度（m）：所有陈设的 y 基线，缺省 0。 */
  readonly groundY?: number;
}

/**
 * 创建围炉生活陈设：火塘铁架吊壶（煮茶）与炭床边烤红薯。
 *
 * @param options 可选的创建参数（地面基准高度）。
 * @returns 符合 `HearthRig` 契约的陈设实例。
 */
export function createHearthRig(options: HearthRigOptions = {}): HearthRig {
  const groundY = options.groundY ?? 0;

  const group = new Group();
  group.name = 'hearth-rig';
  // 原点落在火塘中心的地面基准线上；铁架与红薯作为子节点向外摆放。
  group.position.y = groundY;

  /** 本模块自己 new 出来的资源：dispose 时逐个释放（共享资源不在此列）。 */
  const disposables: { dispose(): void }[] = [];

  /* ---------------------------------------------------------------------- */
  /* 铁架：三根外张的锻铁细腿 + 顶部横杆 + 吊钩                             */
  /* ---------------------------------------------------------------------- */
  const ironMaterial = new MeshStandardMaterial({
    color: new Color(HEARTH.ironColor),
    metalness: 0.82,
    roughness: 0.46,
    // 铁器靠近火塘，留一点极弱的暖自发光，火光闪动时才有反射感。
    emissive: new Color(0xff5a1e),
    emissiveIntensity: 0,
  });
  disposables.push(ironMaterial);

  /** 铁架自身的位置（相对火塘中心，按 config 的方向 + 距离）。 */
  const rig = new Group();
  rig.name = 'hearth-stand';
  const rigPlacement = offsetFromDirection(HEARTH.direction, HEARTH.distance);
  rig.position.set(rigPlacement.x, 0, rigPlacement.z);
  group.add(rig);

  // 顶部收拢半径：三条腿向中心收拢，横杆就架在收拢处。
  const topSpread = HEARTH.legSpread * 0.22;
  const up = new Vector3(0, 1, 0);
  const legTops: Vector3[] = [];
  for (let index = 0; index < HEARTH.legCount; index += 1) {
    const angle = Math.PI * 0.5 + (index * Math.PI * 2) / HEARTH.legCount;
    const foot = new Vector3(
      Math.cos(angle) * HEARTH.legSpread,
      0,
      Math.sin(angle) * HEARTH.legSpread,
    );
    const top = new Vector3(
      Math.cos(angle) * topSpread,
      HEARTH.height,
      Math.sin(angle) * topSpread,
    );
    legTops.push(top);

    const legGeometry = new CylinderGeometry(
      HEARTH.legDiameter * 0.42,
      HEARTH.legDiameter * 0.56,
      foot.distanceTo(top),
      8,
    );
    const leg = new Mesh(legGeometry, ironMaterial);
    leg.name = `hearth-leg-${index}`;
    leg.position.copy(foot).add(top).multiplyScalar(0.5);
    leg.quaternion.setFromUnitVectors(up, top.clone().sub(foot).normalize());
    leg.castShadow = true;
    rig.add(leg);
    disposables.push(legGeometry);
  }

  // 横杆：连接「最靠后」的两条腿的顶部（按 z 排序取后两根），
  // 这样无论腿数怎么变，横杆都稳稳落在腿顶，吊绳从杆中点垂下。
  const backTops = [...legTops].sort((a, b) => a.z - b.z).slice(0, 2);
  const barStart = backTops[0] ?? new Vector3(0, HEARTH.height, 0);
  const barEnd = backTops[1] ?? barStart;
  const barDirection = barEnd.clone().sub(barStart);
  const barLength = barDirection.length();

  const barGeometry = new CylinderGeometry(
    HEARTH.legDiameter * 0.44,
    HEARTH.legDiameter * 0.44,
    barLength,
    8,
  );
  const bar = new Mesh(barGeometry, ironMaterial);
  bar.name = 'hearth-crossbar';
  bar.position.copy(barStart).add(barEnd).multiplyScalar(0.5);
  if (barLength > 1e-4) bar.quaternion.setFromUnitVectors(up, barDirection.normalize());
  bar.castShadow = true;
  rig.add(bar);
  disposables.push(barGeometry);

  // 吊钩：横杆中点上的小铁环，吊绳从这里垂下。
  const hookPoint = barStart.clone().add(barEnd).multiplyScalar(0.5);
  const hookGeometry = new TorusGeometry(
    HEARTH.legDiameter * 0.9,
    HEARTH.legDiameter * 0.22,
    6,
    12,
  );
  const hook = new Mesh(hookGeometry, ironMaterial);
  hook.name = 'hearth-hook';
  hook.position.copy(hookPoint);
  hook.rotation.y = Math.atan2(barDirection.z, barDirection.x);
  rig.add(hook);
  disposables.push(hookGeometry);

  /* ---------------------------------------------------------------------- */
  /* 吊绳 + 吊壶：壶身挂在横杆下，随风轻摆                                   */
  /* ---------------------------------------------------------------------- */
  // 摆动支点在横杆中点：整个「绳 + 壶」一起绕它转，绳顶始终咬在杆上。
  const swing = new Group();
  swing.name = 'hearth-swing';
  swing.position.copy(hookPoint);
  rig.add(swing);

  const ropeMaterial = new MeshStandardMaterial({
    color: new Color(0x6b5a44),
    roughness: 0.95,
    metalness: 0,
  });
  disposables.push(ropeMaterial);

  const ropeGeometry = new CylinderGeometry(
    HEARTH.legDiameter * 0.26,
    HEARTH.legDiameter * 0.3,
    HEARTH.ropeLength,
    6,
  );
  const rope = new Mesh(ropeGeometry, ropeMaterial);
  rope.name = 'hearth-rope';
  rope.position.y = -HEARTH.ropeLength * 0.5;
  swing.add(rope);
  disposables.push(ropeGeometry);

  const kettleMaterial = new MeshStandardMaterial({
    color: new Color(HEARTH.kettleColor),
    metalness: 0.86,
    roughness: 0.4,
    emissive: new Color(0xff6a22),
    emissiveIntensity: FIRE_REFLECT_INTENSITY,
  });
  disposables.push(kettleMaterial);

  const kettle = new Group();
  kettle.name = 'hearth-kettle';
  // 提梁拱顶正好抵住绳底，所以壶身原点要再往下挪「壶高 + 提梁拱高」。
  kettle.position.y = -(HEARTH.ropeLength + HEARTH.kettleHeight + HEARTH.handleHeight);
  swing.add(kettle);

  /* --- 壶身：LatheGeometry 烧水壶轮廓（直筒腹 + 收口顶） ------------------ */
  const radius = HEARTH.kettleRadius;
  const height = HEARTH.kettleHeight;
  const bodyProfile: Vector2[] = [
    new Vector2(0, 0),
    new Vector2(radius * 0.7, 0),
    new Vector2(radius * 0.93, height * 0.12),
    new Vector2(radius, height * 0.24),
    new Vector2(radius, height * 0.6),
    new Vector2(radius * 0.92, height * 0.76),
    new Vector2(radius * 0.66, height * 0.9),
    new Vector2(radius * 0.54, height),
  ];
  const bodyGeometry = new LatheGeometry(bodyProfile, 24);
  const body = new Mesh(bodyGeometry, kettleMaterial);
  body.name = 'hearth-kettle-body';
  body.castShadow = true;
  kettle.add(body);
  disposables.push(bodyGeometry);

  /* --- 壶盖 + 盖钮 -------------------------------------------------------- */
  const lidProfile: Vector2[] = [
    new Vector2(0, 0),
    new Vector2(radius * 0.46, 0),
    new Vector2(radius * 0.44, height * 0.02),
    new Vector2(radius * 0.26, height * 0.045),
    new Vector2(0, height * 0.05),
  ];
  const lidGeometry = new LatheGeometry(lidProfile, 20);
  const lid = new Mesh(lidGeometry, kettleMaterial);
  lid.name = 'hearth-kettle-lid';
  lid.position.y = height;
  kettle.add(lid);
  disposables.push(lidGeometry);

  const knobGeometry = new SphereGeometry(radius * 0.13, 10, 8);
  const knob = new Mesh(knobGeometry, kettleMaterial);
  knob.name = 'hearth-kettle-knob';
  knob.position.y = height + height * 0.05 + radius * 0.07;
  kettle.add(knob);
  disposables.push(knobGeometry);

  /* --- 提梁：横跨壶身的半圆铁环（拱高 = handleHeight） -------------------- */
  const handleGeometry = new TorusGeometry(
    HEARTH.handleHeight,
    HEARTH.legDiameter * 0.3,
    6,
    18,
    Math.PI,
  );
  const handle = new Mesh(handleGeometry, kettleMaterial);
  handle.name = 'hearth-kettle-handle';
  handle.position.y = height;
  // 转 90° 让提梁横跨在壶口上方（与壶嘴垂直），避免提梁压在壶嘴上。
  handle.rotation.y = Math.PI * 0.5;
  kettle.add(handle);
  disposables.push(handleGeometry);

  /* --- 壶嘴：从肩部斜向上的锥管 ------------------------------------------ */
  const spoutDirection = new Vector3(Math.cos(0.62), Math.sin(0.62), 0).normalize();
  const spoutBase = new Vector3(radius * 0.86, height * 0.52, 0);
  const spoutGeometry = new CylinderGeometry(
    HEARTH.legDiameter * 0.26,
    HEARTH.legDiameter * 0.5,
    HEARTH.spoutLength,
    8,
  );
  const spout = new Mesh(spoutGeometry, kettleMaterial);
  spout.name = 'hearth-kettle-spout';
  spout.position
    .copy(spoutBase)
    .add(spoutDirection.clone().multiplyScalar(HEARTH.spoutLength * 0.5));
  spout.quaternion.setFromUnitVectors(up, spoutDirection);
  kettle.add(spout);
  disposables.push(spoutGeometry);

  // 壶嘴口：略外翻的一小段，蒸汽就从这里冒出来。
  const spoutTipGeometry = new CylinderGeometry(
    HEARTH.legDiameter * 0.42,
    HEARTH.legDiameter * 0.27,
    HEARTH.legDiameter * 0.6,
    8,
  );
  const spoutTip = new Mesh(spoutTipGeometry, kettleMaterial);
  spoutTip.name = 'hearth-kettle-spout-tip';
  spoutTip.position
    .copy(spoutBase)
    .add(spoutDirection.clone().multiplyScalar(HEARTH.spoutLength + HEARTH.legDiameter * 0.3));
  spoutTip.quaternion.setFromUnitVectors(up, spoutDirection);
  kettle.add(spoutTip);
  disposables.push(spoutTipGeometry);

  /** 壶嘴口在壶局部坐标系里的位置：蒸汽的出生点。 */
  const spoutTipLocal = spoutBase
    .clone()
    .add(spoutDirection.clone().multiplyScalar(HEARTH.spoutLength + HEARTH.legDiameter * 0.6));

  /* --- 茶汤面：壶内的一小片液面，颜色随进度变深 --------------------------- */
  const teaGeometry = new CircleGeometry(radius * 0.5, 20);
  teaGeometry.rotateX(-Math.PI / 2);
  const teaMaterial = new MeshStandardMaterial({
    color: new Color(TEA_LIGHT_COLOR),
    roughness: 0.32,
    metalness: 0,
    emissive: new Color(0x2a1405),
    emissiveIntensity: 0.45,
  });
  const tea = new Mesh(teaGeometry, teaMaterial);
  tea.name = 'hearth-kettle-tea';
  tea.position.y = height * 0.66;
  kettle.add(tea);
  disposables.push(teaGeometry, teaMaterial);

  /* ---------------------------------------------------------------------- */
  /* 蒸汽：壶嘴冒出的少量半透明小球                                         */
  /* ---------------------------------------------------------------------- */
  const steamGeometry = new SphereGeometry(STEAM_RADIUS, 8, 6);
  disposables.push(steamGeometry);
  const steam: SteamPuff[] = [];
  for (let index = 0; index < STEAM_COUNT; index += 1) {
    const material = new MeshBasicMaterial({
      color: new Color(0xe9f0f6),
      transparent: true,
      opacity: 0,
      depthWrite: false,
    });
    disposables.push(material);
    const mesh = new Mesh(steamGeometry, material);
    mesh.name = `hearth-steam-${index}`;
    mesh.visible = false;
    mesh.renderOrder = 28;
    rig.add(mesh);
    steam.push({
      mesh,
      material,
      seed: randomUnit(index * 5.7 + 1.3),
      life: randomUnit(index * 9.1 + 2.7) * STEAM_LIFETIME,
    });
  }

  /* ---------------------------------------------------------------------- */
  /* 烤红薯：炭床边缘的弯椭圆 + 压住它的小炭块                               */
  /* ---------------------------------------------------------------------- */
  const potatoMaterial = new MeshStandardMaterial({
    color: new Color(POTATO.skinColor),
    roughness: 0.86,
    metalness: 0,
  });
  disposables.push(potatoMaterial);

  const sweetPotato = new Group();
  sweetPotato.name = 'hearth-sweet-potato';
  const potatoPlacement = offsetFromDirection(POTATO.direction, POTATO.distance);
  sweetPotato.position.set(potatoPlacement.x, POTATO.height, potatoPlacement.z);
  group.add(sweetPotato);

  const potatoGeometry = new SphereGeometry(1, 18, 12);
  {
    const position = potatoGeometry.getAttribute('position');
    // 球面分段不会正好落在赤道极值上，长轴会差几个百分点；
    // 这里按实际跨度反算缩放，保证红薯长度精确等于 config 的 length。
    let zMin = Infinity;
    let zMax = -Infinity;
    for (let index = 0; index < position.count; index += 1) {
      const z = position.getZ(index);
      if (z < zMin) zMin = z;
      if (z > zMax) zMax = z;
    }
    const zSpan = zMax - zMin || 1;
    const zScale = POTATO.length / zSpan;
    const half = POTATO.length * 0.5;
    for (let index = 0; index < position.count; index += 1) {
      const x = position.getX(index);
      const y = position.getY(index);
      const z = (position.getZ(index) - zMin) * zScale - half;
      // 弯度：沿长轴按二次曲线偏移，做出红薯天然的弯钩。
      const bend = POTATO.radius * 0.55 * (z / half) ** 2;
      position.setXYZ(index, x * POTATO.radius + bend, y * POTATO.radius, z);
    }
    position.needsUpdate = true;
    potatoGeometry.computeVertexNormals();
  }
  const potatoBody = new Mesh(potatoGeometry, potatoMaterial);
  potatoBody.name = 'hearth-sweet-potato-body';
  potatoBody.rotation.set(0.16, randomUnit(3.1) * Math.PI, 0.1);
  potatoBody.castShadow = true;
  sweetPotato.add(potatoBody);
  disposables.push(potatoGeometry);

  // 压住红薯的炭块：作为 group 的子节点（不跟红薯一起膨胀），
  // 落在炭床上、斜靠着红薯的下缘。
  const coalMaterial = new MeshStandardMaterial({
    color: new Color(0x1a1512),
    roughness: 0.92,
    metalness: 0,
    emissive: new Color(0x6b1e05),
    emissiveIntensity: 0.32,
  });
  disposables.push(coalMaterial);
  const coalGeometry = new IcosahedronGeometry(1, 0);
  disposables.push(coalGeometry);
  for (let index = 0; index < POTATO_COAL_COUNT; index += 1) {
    const coal = new Mesh(coalGeometry, coalMaterial);
    coal.name = `hearth-sweet-potato-coal-${index}`;
    const coalRadius = POTATO.radius * (0.32 + randomUnit(index * 7.7 + 3.3) * 0.16);
    const angle = (index / POTATO_COAL_COUNT) * Math.PI * 2 + 0.4;
    coal.scale.setScalar(coalRadius);
    coal.rotation.set(randomUnit(index * 11.3), randomUnit(index * 13.9) * Math.PI, randomUnit(index * 17.1));
    coal.position.set(
      sweetPotato.position.x + Math.cos(angle) * POTATO.radius * 1.3,
      coalRadius * 0.82,
      sweetPotato.position.z + Math.sin(angle) * POTATO.radius * 1.3,
    );
    coal.castShadow = true;
    group.add(coal);
  }

  /* ---------------------------------------------------------------------- */
  /* 拾取标记：组节点与全部子网格共用同一标签                                */
  /* ---------------------------------------------------------------------- */
  markInteractive(kettle, 'brew:tea');
  markInteractive(sweetPotato, 'brew:sweetPotato');

  /* ---------------------------------------------------------------------- */
  /* 烹煮状态：外部推进，内部翻译成画面                                      */
  /* ---------------------------------------------------------------------- */
  /** 当前烹煮状态。 */
  const state: { kind: BrewKind | null; progress: number } = { kind: null, progress: 0 };
  const skinColor = new Color(POTATO.skinColor);
  const charColor = new Color(POTATO.charColor);
  const teaLight = new Color(TEA_LIGHT_COLOR);
  const teaDark = new Color(TEA_DARK_COLOR);

  /** 把当前状态写进画面（颜色、缩放、蒸汽、暖光）。 */
  function applyBrew(): void {
    const brewingTea = state.kind === 'tea';
    const brewingPotato = state.kind === 'sweetPotato';

    // 只读状态字段：供接入层与单测断言。
    kettle.userData.brewKind = brewingTea ? 'tea' : null;
    kettle.userData.brewProgress = brewingTea ? state.progress : 0;
    sweetPotato.userData.brewKind = brewingPotato ? 'sweetPotato' : null;
    sweetPotato.userData.brewProgress = brewingPotato ? state.progress : 0;

    // 壶身暖光：煮茶越久越暖；空闲时只保留火光反射的基线。
    kettleMaterial.emissiveIntensity =
      FIRE_REFLECT_INTENSITY + (brewingTea ? state.progress * BREW_GLOW_INTENSITY : 0);

    // 茶汤：由浅变深；不煮茶时回到浅色。
    teaMaterial.color.copy(teaLight).lerp(teaDark, brewingTea ? state.progress : 0);

    // 红薯：生皮 → 烤焦；不在烤时回到生皮色并收回膨胀。
    potatoMaterial.color.copy(skinColor).lerp(charColor, brewingPotato ? state.progress : 0);
    sweetPotato.scale.setScalar(1 + (brewingPotato ? state.progress * POTATO_SWELL : 0));

    // 蒸汽：只在煮茶时冒。
    for (const puff of steam) {
      puff.mesh.visible = brewingTea;
      if (!brewingTea) puff.material.opacity = 0;
    }
  }

  /** 累计动画时间（s）：用 dt 推进，不依赖墙钟时间。 */
  let elapsed = 0;

  return {
    group,
    kettle,
    sweetPotato,
    setBrew(kind: BrewKind | null, progress: number): void {
      // 非法 kind 一律按空闲处理。
      const normalized: BrewKind | null =
        kind === 'tea' || kind === 'sweetPotato' ? kind : null;
      // progress 夹紧到 0..1；非有限数按 0 处理。
      const clamped = Number.isFinite(progress) ? Math.min(1, Math.max(0, progress)) : 0;
      state.kind = normalized;
      state.progress = clamped;
      applyBrew();
    },
    update(deltaSeconds: number): void {
      const delta = Math.min(Math.max(deltaSeconds, 0), MAX_DELTA_SECONDS);
      elapsed += delta;

      // 吊壶轻摆：支点在横杆中点，壶心的横向位移 = ropeLength × sin(角度)。
      const swingAngle = KETTLE_SWING_METERS / HEARTH.ropeLength;
      swing.rotation.z = Math.sin(elapsed * KETTLE_SWING_RATE) * swingAngle;
      swing.rotation.x = Math.sin(elapsed * KETTLE_SWING_RATE * 0.83 + 1.1) * swingAngle * 0.55;

      // 火光在铁器上的暖反射：双频抖动，避免单频的机械感。
      const flicker = 0.7 + 0.3 * Math.sin(elapsed * 5.3) * Math.sin(elapsed * 2.1 + 0.6);
      ironMaterial.emissiveIntensity = 0.045 * flicker;
      kettleMaterial.emissiveIntensity =
        FIRE_REFLECT_INTENSITY * flicker +
        (state.kind === 'tea' ? state.progress * BREW_GLOW_INTENSITY : 0);

      // 蒸汽：壶嘴口出生，向上飘并淡出。
      const origin = steamOriginLocal();
      const density = state.kind === 'tea' ? 0.18 + 0.82 * state.progress : 0;
      for (const puff of steam) {
        if (!puff.mesh.visible) continue;
        puff.life += delta;
        if (puff.life >= STEAM_LIFETIME) puff.life -= STEAM_LIFETIME;
        const t = puff.life / STEAM_LIFETIME;
        // 横向漂移：随寿命展开的锥形扩散 + 轻微摆动。
        const drift = (puff.seed - 0.5) * STEAM_RADIUS * 3.2 * (0.4 + t);
        const sway = Math.sin(elapsed * 1.7 + puff.seed * 6.283) * STEAM_RISE_HEIGHT * 0.14 * t;
        puff.mesh.position.set(
          origin.x + drift + sway,
          origin.y + t * STEAM_RISE_HEIGHT,
          origin.z + drift * 0.7 + sway * 0.6,
        );
        puff.mesh.scale.setScalar(0.45 + t * 1.5);
        puff.material.opacity = density * 0.5 * (1 - t) ** 1.35;
      }
    },
    dispose(): void {
      for (const item of disposables) item.dispose();
      group.clear();
    },
  };

  /** 壶嘴口在铁架局部坐标系里的位置（蒸汽的出生点）。 */
  function steamOriginLocal(): Vector3 {
    return spoutTipLocal
      .clone()
      .add(kettle.position)
      .applyEuler(swing.rotation)
      .add(swing.position);
  }
}

/**
 * 把 config 的「方向 + 距离」换算成水平落点（相对火塘中心）。
 */
function offsetFromDirection(
  direction: { readonly x: number; readonly z: number },
  distance: number,
): { readonly x: number; readonly z: number } {
  const length = Math.hypot(direction.x, direction.z) || 1;
  return { x: (direction.x / length) * distance, z: (direction.z / length) * distance };
}

/**
 * 给可交互节点及其全部子网格打上同一拾取标记。
 *
 * 射线可能命中组内的任意一个子网格，标记统一后接入层只需读 `userData.interactive`。
 */
function markInteractive(node: Group, tag: string): void {
  node.traverse((child) => {
    child.userData.interactive = tag;
  });
}
