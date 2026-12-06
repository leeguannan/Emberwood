import {
  CapsuleGeometry,
  CatmullRomCurve3,
  Color,
  ConeGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  SphereGeometry,
  TubeGeometry,
  Vector3,
} from 'three';

import { CAMP_LIFE_SCENE } from '../config.ts';
import type { SnowFox } from '../types.ts';
import { randomUnit } from './random.ts';

/**
 * 雪夜小雪狐访客：蹲在火塘边打盹的治愈系小狐狸。
 *
 * 视觉目标：这不是一只"站在火边的动物模型"，而是一团**雪白蓬松、刚被火烤暖**的毛球：
 * 身体压扁成前低后高的蹲姿，头微垂像在打盹，两只三角耳略微后折，
 * 一条蓬松的大尾巴从臀后绕过身侧、卷到身前搭在前爪上。
 *
 * 行为目标：
 * - 雪狐是**概率访客**，初始完全不在画面里（`visible === false`）；
 * - 出现时淡入并从火塘外侧小步挪进来；
 * - 消失时淡出后彻底隐藏；
 * - 被玩家轻抚（`pet()`）时身体轻抖、尾巴摇得更快、头微微抬起。
 *
 * 所有几何尺寸一律取自 `CAMP_LIFE_SCENE.fox`，本文件不硬编码任何体量数字；
 * 只有动画节拍（淡入时长、呼吸周期等）与造型比例系数是本模块的固定约定。
 */

/** 淡入 / 淡出时长（s）。 */
const FADE_SECONDS = 0.5;
/** 入场挪入时长（s）。 */
const ENTRY_SECONDS = 0.8;
/** 轻抚反馈时长（s）。 */
const PET_SECONDS = 0.8;
/** 呼吸周期（s）：睡着的狐狸呼吸很慢。 */
const BREATH_PERIOD = 2.4;
/** 耳朵抖动间隔（s）。 */
const EAR_FLICK_INTERVAL = 3.6;
/** 尾巴基础摆动角速度（rad/s）。 */
const TAIL_SWAY_SPEED = 1.5;
/** 尾巴基础摆幅（rad）。 */
const TAIL_SWAY_AMPLITUDE = 0.15;
/** 入场时从火塘外侧挪入的位移（m）：只挪一小步，不做长距离行走。 */
const ENTRY_TRAVEL = 0.34;
/** 耳朵后折角（rad）：三角耳略微朝后压，像在放松。 */
const EAR_BACK_FOLD = -0.3;
/** 打盹时头的自然前倾角（rad）。 */
const HEAD_REST_PITCH = 0.08;
/** 蹲姿躯干俯仰角（rad）：绕 X 轴正值让躯干前端（前爪一侧）下沉，形成前低后高。 */
const TORSO_PITCH = 0.13;
/** 毛发的暖色自发光颜色：被火烤到的暖意，强度很低。 */
const FUR_WARM_EMISSIVE = 0x8a4a1e;
/** 毛发自发光强度（配合 FUR_WARM_EMISSIVE）。 */
const FUR_EMISSIVE_INTENSITY = 0.1;

export type { SnowFox } from '../types.ts';

/**
 * 创建雪狐。
 *
 * @param options.groundY 地面基线高度（m），默认 0；雪狐的脚底落在该高度上。
 */
export function createSnowFox(options?: { readonly groundY?: number }): SnowFox {
  const fox = CAMP_LIFE_SCENE.fox;
  const groundY = options?.groundY ?? 0;

  const group = new Group();
  group.name = 'campfire-snow-fox';
  // 射线拾取约定：命中本组任意节点后，交给上层调用 pet()。
  group.userData.interactive = 'fox:pet';
  group.visible = false;

  /** 承载整体缩放抖动（轻抚反馈），避免连地面位移一起抖。 */
  const rig = new Group();
  rig.name = 'campfire-snow-fox-rig';
  group.add(rig);

  const materials: MeshStandardMaterial[] = [];
  const disposables: { dispose(): void }[] = [];

  /* ---------------------------------------------------------------------- */
  /* 材质：毛色 / 腹侧暖影 / 鼻尖耳内爪垫                                    */
  /* ---------------------------------------------------------------------- */
  const furMaterial = new MeshStandardMaterial({
    color: new Color(fox.furColor),
    roughness: 0.9,
    metalness: 0,
    emissive: new Color(FUR_WARM_EMISSIVE),
    emissiveIntensity: FUR_EMISSIVE_INTENSITY,
    transparent: true,
    opacity: 0,
  });
  const bellyMaterial = new MeshStandardMaterial({
    color: new Color(fox.bellyColor),
    roughness: 0.9,
    metalness: 0,
    emissive: new Color(FUR_WARM_EMISSIVE),
    emissiveIntensity: FUR_EMISSIVE_INTENSITY * 0.6,
    transparent: true,
    opacity: 0,
  });
  const accentMaterial = new MeshStandardMaterial({
    color: new Color(fox.accentColor),
    roughness: 0.72,
    metalness: 0,
    transparent: true,
    opacity: 0,
  });
  materials.push(furMaterial, bellyMaterial, accentMaterial);

  /* ---------------------------------------------------------------------- */
  /* 落位与朝向：蹲在火塘边，头冲着火塘                                    */
  /* ---------------------------------------------------------------------- */
  // 方向向量（取自 config 的 fox.direction），指向火塘中心。
  const toFire = new Vector3(fox.direction.x, 0, fox.direction.z).normalize();
  // 蹲位（取自 config 的 fox.distance），y 基线 = groundY。
  const basePosition = new Vector3(
    toFire.x * fox.distance,
    groundY,
    toFire.z * fox.distance,
  );
  group.position.copy(basePosition);
  // 本地 +Z 为「正前方」：雪狐蹲在 config 的 fox.direction 一侧，
  // 头要冲着火塘，所以正前方要指向 −direction（从雪狐指回火塘中心）。
  group.rotation.y = Math.atan2(-toFire.x, -toFire.z);

  /* ---------------------------------------------------------------------- */
  /* 躯干：压扁的胶囊，前低后高的蹲姿                                       */
  /* ---------------------------------------------------------------------- */
  const bodyPivot = new Group();
  bodyPivot.name = 'campfire-snow-fox-body';
  rig.add(bodyPivot);

  // 躯干半径取自 config 的 fox.shoulderHeight 的一半（蹲姿压扁）。
  const bodyRadius = fox.shoulderHeight * 0.5;
  // 躯干圆柱段长度取自 config 的 fox.bodyLength。
  const torsoGeometry = new CapsuleGeometry(bodyRadius, fox.bodyLength * 0.16, 6, 18);
  // 倾角挂在外层：胶囊先在自身里转成沿 +Z（前后方向），再由父级做「前低后高」的俯仰。
  const torsoTilt = new Group();
  torsoTilt.name = 'campfire-snow-fox-torso-tilt';
  torsoTilt.rotation.x = TORSO_PITCH;
  bodyPivot.add(torsoTilt);
  const torso = new Mesh(torsoGeometry, furMaterial);
  torso.name = 'campfire-snow-fox-torso';
  // 胶囊默认沿 +Y 生成，转成沿 +Z（前后方向）。
  torso.rotation.x = Math.PI / 2;
  torso.position.set(0, fox.shoulderHeight * 0.56, fox.bodyLength * 0.02);
  torso.scale.set(1, 0.88, 1);
  torso.castShadow = true;
  torsoTilt.add(torso);
  disposables.push(torsoGeometry);

  // 臀部：蹲坐时后端明显隆起。
  const haunchGeometry = new SphereGeometry(fox.shoulderHeight * 0.52, 20, 16);
  const haunch = new Mesh(haunchGeometry, furMaterial);
  haunch.name = 'campfire-snow-fox-haunch';
  haunch.position.set(0, fox.shoulderHeight * 0.5, -fox.bodyLength * 0.18);
  haunch.scale.set(1, 0.94, 1);
  haunch.castShadow = true;
  bodyPivot.add(haunch);
  disposables.push(haunchGeometry);

  // 胸腹浅色球：从正面能看见的一小块暖影。
  const chestGeometry = new SphereGeometry(fox.shoulderHeight * 0.36, 18, 14);
  const chest = new Mesh(chestGeometry, bellyMaterial);
  chest.name = 'campfire-snow-fox-chest';
  chest.position.set(0, fox.shoulderHeight * 0.2, fox.bodyLength * 0.14);
  chest.scale.set(0.78, 0.62, 0.85);
  chest.castShadow = true;
  bodyPivot.add(chest);
  disposables.push(chestGeometry);

  /* ---------------------------------------------------------------------- */
  /* 头：微低的椭球 + 小圆吻 + 三角耳                                        */
  /* ---------------------------------------------------------------------- */
  const headPivot = new Group();
  headPivot.name = 'campfire-snow-fox-head';
  // 头探出躯干前端、略高于肩线：既能看清五官，也留出耳朵的高度。
  headPivot.position.set(0, fox.shoulderHeight * 0.8, fox.bodyLength * 0.3);
  headPivot.rotation.x = HEAD_REST_PITCH;
  rig.add(headPivot);

  const headGeometry = new SphereGeometry(fox.headLength * 0.5, 22, 18);
  const head = new Mesh(headGeometry, furMaterial);
  head.name = 'campfire-snow-fox-skull';
  head.scale.set(0.98, 0.92, 1.06);
  head.castShadow = true;
  headPivot.add(head);
  disposables.push(headGeometry);

  // 面颊暖影：两侧各一小块浅色，让脸有层次。
  const cheekGeometry = new SphereGeometry(fox.headLength * 0.2, 14, 12);
  for (const side of [-1, 1]) {
    const cheek = new Mesh(cheekGeometry, bellyMaterial);
    cheek.name = `campfire-snow-fox-cheek-${side > 0 ? 'right' : 'left'}`;
    cheek.position.set(side * fox.headLength * 0.32, -fox.headLength * 0.08, fox.headLength * 0.34);
    cheek.scale.set(0.8, 0.72, 1);
    headPivot.add(cheek);
  }
  disposables.push(cheekGeometry);

  // 吻部：小而圆，向前下方探出（打盹的姿态）。
  const snoutGeometry = new CapsuleGeometry(fox.snoutLength * 0.3, fox.snoutLength * 0.42, 4, 14);
  const snout = new Mesh(snoutGeometry, furMaterial);
  snout.name = 'campfire-snow-fox-snout';
  snout.rotation.x = Math.PI / 2;
  snout.rotation.z = -0.22;
  snout.position.set(0, -fox.headLength * 0.14, fox.headLength * 0.42);
  headPivot.add(snout);
  disposables.push(snoutGeometry);

  // 鼻尖：accentColor 的小圆球。
  const noseGeometry = new SphereGeometry(fox.snoutLength * 0.14, 12, 10);
  const nose = new Mesh(noseGeometry, accentMaterial);
  nose.name = 'campfire-snow-fox-nose';
  nose.position.set(0, -fox.headLength * 0.2, fox.headLength * 0.42 + fox.snoutLength * 0.58);
  headPivot.add(nose);
  disposables.push(noseGeometry);

  // 眼睛：深色小点，打盹时半闭；贴在头表面（前移一点，避免埋进毛里）。
  const eyeGeometry = new SphereGeometry(fox.headLength * 0.055, 10, 8);
  for (const side of [-1, 1]) {
    const eye = new Mesh(eyeGeometry, accentMaterial);
    eye.name = `campfire-snow-fox-eye-${side > 0 ? 'right' : 'left'}`;
    eye.position.set(side * fox.headLength * 0.2, fox.headLength * 0.07, fox.headLength * 0.47);
    eye.scale.set(1, 0.72, 0.6);
    headPivot.add(eye);
  }
  disposables.push(eyeGeometry);

  // 三角耳：外耳（fur）+ 内耳（accentColor），略微后折。
  const earOuterGeometry = new ConeGeometry(fox.headLength * 0.3, fox.earHeight, 3);
  const earInnerGeometry = new ConeGeometry(fox.headLength * 0.17, fox.earHeight * 0.72, 3);
  const earPivots: Group[] = [];
  for (const side of [-1, 1]) {
    const earPivot = new Group();
    earPivot.name = `campfire-snow-fox-ear-${side > 0 ? 'right' : 'left'}`;
    earPivot.position.set(
      side * fox.headLength * 0.26,
      fox.headLength * 0.42,
      fox.headLength * 0.02,
    );
    earPivot.rotation.x = EAR_BACK_FOLD;
    headPivot.add(earPivot);

    const outer = new Mesh(earOuterGeometry, furMaterial);
    outer.name = `campfire-snow-fox-ear-outer-${side > 0 ? 'right' : 'left'}`;
    outer.castShadow = true;
    earPivot.add(outer);

    const inner = new Mesh(earInnerGeometry, accentMaterial);
    inner.name = `campfire-snow-fox-ear-inner-${side > 0 ? 'right' : 'left'}`;
    inner.position.z = fox.headLength * 0.05;
    inner.scale.set(0.8, 0.78, 1);
    earPivot.add(inner);

    earPivots.push(earPivot);
  }
  disposables.push(earOuterGeometry, earInnerGeometry);

  /* ---------------------------------------------------------------------- */
  /* 前爪：搭在身前，尾巴正好卷到爪子上方                                    */
  /* ---------------------------------------------------------------------- */
  const pawGeometry = new SphereGeometry(fox.shoulderHeight * 0.13, 14, 12);
  const padGeometry = new SphereGeometry(fox.shoulderHeight * 0.07, 10, 8);
  for (const side of [-1, 1]) {
    const paw = new Mesh(pawGeometry, furMaterial);
    paw.name = `campfire-snow-fox-paw-${side > 0 ? 'right' : 'left'}`;
    paw.position.set(
      side * fox.shoulderHeight * 0.22,
      fox.shoulderHeight * 0.09,
      fox.bodyLength * 0.28,
    );
    paw.scale.set(1, 0.7, 1.35);
    paw.castShadow = true;
    rig.add(paw);

    // 爪垫：藏在爪底的一小点暖色。
    const pad = new Mesh(padGeometry, accentMaterial);
    pad.name = `campfire-snow-fox-pad-${side > 0 ? 'right' : 'left'}`;
    pad.position.set(
      side * fox.shoulderHeight * 0.22,
      fox.shoulderHeight * 0.04,
      fox.bodyLength * 0.3,
    );
    pad.scale.set(1, 0.6, 1.2);
    rig.add(pad);
  }
  disposables.push(pawGeometry, padGeometry);

  /* ---------------------------------------------------------------------- */
  /* 尾巴：蓬松大尾巴从臀后绕过身侧，卷到身前搭在前爪上                      */
  /* ---------------------------------------------------------------------- */
  const tailPivot = new Group();
  tailPivot.name = 'campfire-snow-fox-tail';
  tailPivot.position.set(0, fox.shoulderHeight * 0.33, -fox.bodyLength * 0.16);
  rig.add(tailPivot);

  // 尾巴弧线半径由 config 的 fox.tailLength 推导（0.42 为造型比例系数）。
  const tailArc = fox.tailLength * 0.42;
  // 弧线的高度走向：从臀后垂下 → 绕身侧时贴着雪地 → 尾尖再抬起搭到前爪上。
  const tailCurve = new CatmullRomCurve3([
    new Vector3(0, 0, 0),
    new Vector3(tailArc * 0.72, -0.01, -tailArc * 0.55),
    new Vector3(tailArc * 1.15, -0.006, tailArc * 0.05),
    new Vector3(tailArc * 1.02, 0.005, tailArc * 0.82),
    new Vector3(tailArc * 0.4, 0.012, tailArc * 1.15),
  ]);
  const tailGeometry = new TubeGeometry(tailCurve, 22, fox.tailRadius, 10, false);
  const tail = new Mesh(tailGeometry, furMaterial);
  tail.name = 'campfire-snow-fox-tail-fur';
  tail.castShadow = true;
  tailPivot.add(tail);
  disposables.push(tailGeometry);

  // 尾尖：浅色一小团，卷到身前爪子上方。
  const tailTipGeometry = new SphereGeometry(fox.tailRadius * 0.68, 14, 12);
  const tailTip = new Mesh(tailTipGeometry, bellyMaterial);
  tailTip.name = 'campfire-snow-fox-tail-tip';
  tailTip.position.copy(tailCurve.getPoint(1));
  tailTip.castShadow = true;
  tailPivot.add(tailTip);
  disposables.push(tailTipGeometry);

  /* ---------------------------------------------------------------------- */
  /* 拾取标记：递归落到每个子节点                                              */
  /* ---------------------------------------------------------------------- */
  // 上层用 intersectObjects([...], true) 做递归拾取，命中任何一块毛球都要能触发 pet()，
  // 因此把 'fox:pet' 标记递归写进整棵子树（group 自身也带标记）。
  group.traverse((object) => {
    object.userData.interactive = 'fox:pet';
  });

  /* ---------------------------------------------------------------------- */
  /* 动画状态                                                                */
  /* ---------------------------------------------------------------------- */
  let visibleIntent = false;
  let fade = 0;
  let entryProgress = 0;
  let petTimer = 0;
  let time = 0;

  /** 把整体不透明度写进所有材质。 */
  const applyFade = (): void => {
    const opaque = fade >= 0.999;
    for (const material of materials) {
      material.opacity = fade;
      // 半透明期间关闭深度写入，避免自遮挡把毛球切成硬壳；完全不透明后恢复。
      material.depthWrite = opaque;
    }
  };

  return {
    group,
    get visible(): boolean {
      return visibleIntent;
    },
    setVisible(next: boolean): void {
      if (next === visibleIntent) return;
      visibleIntent = next;
      if (next) {
        // 首次出现时重播入场位移。
        if (fade <= 0) entryProgress = 0;
        group.visible = true;
      }
    },
    pet(): void {
      // 雪狐不在场时，轻抚什么都不做。
      if (!visibleIntent) return;
      petTimer = PET_SECONDS;
    },
    update(deltaSeconds: number): void {
      const dt = Math.min(0.1, Math.max(0, deltaSeconds));
      time += dt;

      /* --- 淡入 / 淡出 --------------------------------------------------- */
      const fadeTarget = visibleIntent ? 1 : 0;
      if (fade < fadeTarget) {
        fade = Math.min(fadeTarget, fade + dt / FADE_SECONDS);
      } else if (fade > fadeTarget) {
        fade = Math.max(fadeTarget, fade - dt / FADE_SECONDS);
      }
      if (fade <= 0 && !visibleIntent) {
        group.visible = false;
      }
      applyFade();

      /* --- 入场：朝火塘方向小步挪入 -------------------------------------- */
      if (visibleIntent && entryProgress < 1) {
        entryProgress = Math.min(1, entryProgress + dt / ENTRY_SECONDS);
      }
      const entryEase = easeOutCubic(entryProgress);
      // 从火塘外侧往火塘方向靠近；挪动时带一点点上下起伏，像小步走。
      const travel = (1 - entryEase) * ENTRY_TRAVEL;
      const bob = Math.sin(entryProgress * Math.PI * 3) * (1 - entryEase) * 0.012;
      group.position.set(
        basePosition.x + toFire.x * travel,
        basePosition.y + bob,
        basePosition.z + toFire.z * travel,
      );

      /* --- 呼吸：胸腹起伏 ------------------------------------------------ */
      const breath = Math.sin((time / BREATH_PERIOD) * Math.PI * 2);
      bodyPivot.scale.set(1 + breath * 0.012, 1 + breath * 0.045, 1 + breath * 0.012);

      /* --- 耳朵：偶尔抖一下 --------------------------------------------- */
      const earIndex = Math.floor(time / EAR_FLICK_INTERVAL);
      const earPhase = (time % EAR_FLICK_INTERVAL) / EAR_FLICK_INTERVAL;
      const earStrength = randomUnit(earIndex * 13.7 + 4.3);
      const earFlick = earPhase < 0.16 ? Math.sin((earPhase / 0.16) * Math.PI) * earStrength : 0;
      const leftEar = earPivots[0];
      const rightEar = earPivots[1];
      if (leftEar) leftEar.rotation.x = EAR_BACK_FOLD - earFlick * 0.4;
      if (rightEar) {
        // 两只耳朵错开一点，不会像机械开关一样同步。
        const rightLag = randomUnit(earIndex * 7.1 + 1.3);
        rightEar.rotation.x = EAR_BACK_FOLD - earFlick * 0.32 * (0.55 + 0.45 * rightLag);
      }

      /* --- 尾巴：缓慢摆动；被轻抚时加快 ---------------------------------- */
      if (petTimer > 0) petTimer = Math.max(0, petTimer - dt);
      const petActive = petTimer > 0;
      const petProgress = petActive ? 1 - petTimer / PET_SECONDS : 1;
      const petEnvelope = petActive ? Math.sin(petProgress * Math.PI) : 0;
      const tailSpeed = petActive ? TAIL_SWAY_SPEED * 2.6 : TAIL_SWAY_SPEED;
      const tailAmplitude = petActive ? TAIL_SWAY_AMPLITUDE * 1.8 : TAIL_SWAY_AMPLITUDE;
      tailPivot.rotation.y = Math.sin(time * tailSpeed) * tailAmplitude;
      tailPivot.rotation.z = Math.cos(time * tailSpeed * 0.7) * tailAmplitude * 0.35;

      /* --- 轻抚反馈：身体轻抖 + 头微抬 ------------------------------------ */
      const shake = Math.sin(time * 42) * 0.03 * petEnvelope;
      rig.scale.set(1 + shake, 1 - shake * 0.7, 1 + shake * 0.4);
      headPivot.rotation.x = HEAD_REST_PITCH - petEnvelope * 0.22;
    },
    dispose(): void {
      for (const item of disposables) item.dispose();
      for (const material of materials) material.dispose();
      group.clear();
    },
  };
}

/** 缓出三次方：入场挪入先快后慢，像「小步凑近后停下」。 */
function easeOutCubic(t: number): number {
  const inverted = 1 - t;
  return 1 - inverted * inverted * inverted;
}
