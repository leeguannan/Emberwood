/**
 * Emberwood（燃薪）· 劈柴专注视角 · 劈砍交互控制器
 *
 * 100% 还原参考站的「圆木 → 片 → 转 90° → 根 → 整齐码垛」闭环：
 *
 *   1. **多木留桩**：一次劈裂可以产出「片」，所有木片全部留在木桩上，
 *      靠 XZ 排斥算法互相弹开；**绝不在每刀劈完强制转 90°**。
 *   2. **要把片劈成根才转 90°**：点击某块木片时执行 `isPieceTooThinAlongNormal`
 *      （沿刀面法线厚度 < 0.29m 且水平侧宽 > 1.32 倍厚度）；返回 true 时
 *      **不落斧**，改为触发相机绕木桩平滑旋转 ±90°（THREE.Spherical），
 *      并实时同步 `aimNormalLocal`，让引导线正对宽面，一刀把片劈成根。
 *      玩家手动拖拽 OrbitControls 时立即打断旋转。
 *   3. **唯有成根才落草**：只有 `readyForPile === true` 的紧凑木柴根才飞落到桩旁地面。
 *   4. **整段劈完码垛**：木桩上的木片全部成根、或玩家「返回营地」时，
 *      保留真实劈裂后的 Mesh 几何体沿长轴卧平，分批飞入 5→4→3→2→1 交错金字塔柴垛。
 */

import * as THREE from 'three';
import type { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

import {
  MATERIAL_GROUP,
  PILE_MAX_HORIZONTAL_SPAN,
  PILE_MAX_MIN_HORIZONTAL_SPAN,
  computeCrossSectionFootprint,
  isPieceTooThinAlongNormal,
  sliceLogMeshByPlane,
  type MeshData,
  type SliceResult,
} from '../game/meshSlicer.ts';

import { CAMERA_ROTATION, CHOPPING, LOG, SEPARATION, STUMP } from './config.ts';
import {
  createLocalGeometry,
  disposeGeometry,
  rotateMeshDataAboutY,
  translateMeshData,
} from './meshDataAdapter.ts';
import { createLogMeshData } from './logGeometry.ts';
import {
  computeSeparation,
  convexHullXZ,
  type SeparationBody,
  type SeparationPoint,
} from './math/separation.ts';
import { computeCentroid } from './math/pieceFrame.ts';
import { measureSplitVolumes } from './math/volume.ts';
import { horizontalSpansOf } from './math/spans.ts';
import {
  easeInOutCubic,
  easeOutCubic,
  lerp,
  normalizeXZ,
} from './math/spherical.ts';
import type {
  ChoppingScenePhase,
  MaterialLibrary,
  PieceKind,
  PileStacker,
  StumpPiece,
} from './types.ts';

const UP = new THREE.Vector3(0, 1, 0);

/** 成根判定使用的体积占比上限（与 meshSlicer 的 pileVolumeThresholdRatio 同义）。 */
const PILE_VOLUME_RATIO = 0.5;
/**
 * 体积占比容差：切面落在木料质心（而非严格体积平分面）时，两侧占比会
 * 在 0.5 附近轻微偏离（实测约 ±0.5%）。没有这点容差，一刀劈出的
 * 两块「根」会因一侧占比 0.500x 而被判成非根、永远留在桩上。
 */
const PILE_VOLUME_RATIO_TOLERANCE = 0.02;
const PILE_READY_RATIO = PILE_VOLUME_RATIO + PILE_VOLUME_RATIO_TOLERANCE;

/**
 * 单刀切出的任一侧体积占比下限：低于此值视为退化切片（刀面压在网格缝合
 * 边上时切片器会返回体积为 0 的空壳），直接丢弃并沿法线微移重试。
 */
const MIN_CUT_PIECE_RATIO = 0.02;

/**
 * 体积平分面的采样偏移（相对木料在刀面法线上的投影跨度）。
 * 在质心投影附近取样，挑两侧体积最均衡的一刀。
 */
const BALANCED_OFFSET_SAMPLES = [0, 0.02, -0.02, 0.05, -0.05, 0.09, -0.09, 0.14, -0.14];

/** 单块木片的内部状态。 */
interface PieceState {
  readonly id: number;
  readonly mesh: THREE.Mesh;
  /** 世界坐标的 MeshData（切割管线的唯一真相）。 */
  data: MeshData;
  kind: PieceKind;
  readyForPile: boolean;
  cutAzimuth: number;
  footprint: { x: number; z: number }[];
  footprintSize: { width: number; thickness: number; height: number };
  /** 'stump' = 留在桩上；'falling' = 飞落中；'landed' = 已落草；'stacking' = 已进柴垛；'abandoned' = 返回营地时丢弃。 */
  state: 'stump' | 'falling' | 'landed' | 'stacking' | 'abandoned';
  /** 局部坐标系 yaw（薄轴对齐最近一次刀面法线）。 */
  yaw: number;
  /** 最近一次刀面法线（水平单位向量）。 */
  thinAxisX: number;
  thinAxisZ: number;
  /** 落点（水平）。 */
  landingX: number;
  landingZ: number;
}

interface ChopState {
  readonly piece: PieceState;
  readonly normal: THREE.Vector3;
  readonly target: THREE.Vector3;
  readonly right: THREE.Vector3;
  elapsed: number;
  resolved: boolean;
}

interface RotationState {
  readonly piece: PieceState;
  /** 旋转中心：木桩竖轴上的点（y 取相机高度，保证绕桩水平环绕）。 */
  readonly pivotY: number;
  readonly theta0: number;
  readonly theta1: number;
  readonly phi: number;
  readonly radius: number;
  /** controls.target 的球坐标（与相机绕同一竖轴刚性旋转，画面整体绕桩转）。 */
  readonly targetTheta0: number;
  readonly targetTheta1: number;
  readonly targetPhi: number;
  readonly targetRadius: number;
  elapsed: number;
  duration: number;
}

interface DropState {
  readonly piece: PieceState;
  readonly from: THREE.Vector3;
  readonly to: THREE.Vector3;
  readonly fromQuaternion: THREE.Quaternion;
  readonly toQuaternion: THREE.Quaternion;
  readonly arcHeight: number;
  elapsed: number;
  duration: number;
}

/** 控制器构造参数。 */
export interface ChoppingControllerOptions {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly controls: OrbitControls;
  readonly materials: MaterialLibrary;
  readonly pileStacker: PileStacker;
  readonly groundY: number;
  /** 木桩中心（XZ）：XZ 排斥的 keep-out 与相机绕桩旋转都以它为轴。 */
  readonly stumpCenter?: { readonly x: number; readonly z: number };
  /** 桩顶高度（m）：初始圆木与预劈半片的落位高度。 */
  readonly stumpTopY?: number;
  readonly onPhaseChange?: (phase: ChoppingScenePhase) => void;
}

/** 一刀的结算摘要（供 UI 提示与调试）。 */
export interface CutSummary {
  /** 切面法线在木料上的偏移量（沿法线，单位 m）。 */
  readonly offset: number;
  /** 较小一侧的体积占比。 */
  readonly pieceRatio: number;
  /** 较大一侧的体积占比。 */
  readonly remainderRatio: number;
  /** 较小一侧的水平跨度（最大边 / 最小边）。 */
  readonly pieceSpans: { readonly max: number; readonly min: number };
  /** 较大一侧的水平跨度（最大边 / 最小边）。 */
  readonly remainderSpans: { readonly max: number; readonly min: number };
  /** 较小一侧是否成根。 */
  readonly pieceReady: boolean;
  /** 较大一侧是否成根。 */
  readonly remainderReady: boolean;
}

/** 控制器对外接口。 */
export interface ChoppingController {
  readonly phase: ChoppingScenePhase;
  readonly pieces: readonly StumpPiece[];
  /** 还能带回营地的成根木柴数量。 */
  readonly readyRootCount: number;
  /** 当前刀面法线（水平单位向量，由相机指向目标）。 */
  readonly aimNormalLocal: THREE.Vector3;
  /** 当前悬停的木片 id（无悬停为 null）。 */
  readonly hoveredPieceId: number | null;
  /** 最近一刀的结算摘要（尚未落刀为 null）。 */
  readonly lastCut: CutSummary | null;
  /** 最近一次体积平分面搜索的逐样本结果（调试用）。 */
  readonly balanceProbes: readonly {
    readonly fraction: number;
    readonly offset: number;
    readonly ratio: number | null;
  }[];
  update(deltaSeconds: number): void;
  handlePointerMove(ndcX: number, ndcY: number): void;
  handlePointerDown(ndcX: number, ndcY: number): void;
  requestReturnToCamp(): void;
  dispose(): void;
}

class ChoppingControllerImpl implements ChoppingController {
  public lastCut: CutSummary | null = null;
  /** 最近一次体积平分面搜索的逐样本结果（调试用）。 */
  public balanceProbes: {
    readonly fraction: number;
    readonly offset: number;
    readonly ratio: number | null;
  }[] = [];

  private readonly scene: THREE.Scene;
  private readonly camera: THREE.PerspectiveCamera;
  private readonly controls: ChoppingControllerOptions['controls'];
  private readonly materials: MaterialLibrary;
  private readonly pileStacker: PileStacker;
  private readonly groundY: number;
  private readonly stumpCenterX: number;
  private readonly stumpCenterZ: number;
  private readonly stumpTopY: number;
  private readonly onPhaseChange: ((phase: ChoppingScenePhase) => void) | undefined;

  private readonly raycaster = new THREE.Raycaster();
  private readonly pointer = new THREE.Vector2();
  private readonly aimNormal = new THREE.Vector3(0, 0, -1);
  private readonly scratchVector = new THREE.Vector3();

  private readonly pieceList: PieceState[] = [];
  private readonly drops: DropState[] = [];

  private readonly rig = new THREE.Group();
  private readonly axeGroup = new THREE.Group();
  private readonly guideGroup = new THREE.Group();
  private readonly guideLine: THREE.Mesh;
  private readonly guideRing: THREE.Mesh;
  private readonly guideMaterial: THREE.MeshBasicMaterial;
  private readonly axeHeadMaterial: THREE.MeshStandardMaterial;

  phase: ChoppingScenePhase = 'idle';
  private chop: ChopState | null = null;
  private rotation: RotationState | null = null;
  private rotationCooldown = 0;
  private hovered: PieceState | null = null;
  private hoverPoint = new THREE.Vector3();
  private stackingStarted = false;
  private landingCursor = 0;
  private nextPieceId = 1;
  private disposed = false;

  constructor(options: ChoppingControllerOptions) {
    this.scene = options.scene;
    this.camera = options.camera;
    this.controls = options.controls;
    this.materials = options.materials;
    this.pileStacker = options.pileStacker;
    this.groundY = options.groundY;
    this.stumpCenterX = options.stumpCenter?.x ?? 0;
    this.stumpCenterZ = options.stumpCenter?.z ?? 0;
    this.stumpTopY = options.stumpTopY ?? STUMP.height;
    this.onPhaseChange = options.onPhaseChange;

    /* --- 引导线（刀面指示） --------------------------------------------- */
    this.guideMaterial = new THREE.MeshBasicMaterial({
      name: 'chop-guide',
      color: CHOPPING.guideIdleColor,
      transparent: true,
      opacity: 0.85,
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const guideGeometry = new THREE.CylinderGeometry(0.006, 0.006, CHOPPING.guideLength, 8, 1, true);
    this.guideLine = new THREE.Mesh(guideGeometry, this.guideMaterial);
    this.guideLine.name = 'chop-guide-line';
    // 引导组局部 +Y = 瞄准法线；把线段转到局部 +X = 切面内的落刀方向，
    // 于是「环」正对相机画靶心、「线」横跨屏幕指示下一刀走向。
    this.guideLine.rotation.z = -Math.PI / 2;
    this.guideLine.position.x = CHOPPING.guideLength * 0.5;
    this.guideLine.renderOrder = 998;
    this.guideGroup.add(this.guideLine);

    const ringGeometry = new THREE.TorusGeometry(0.052, 0.006, 8, 28);
    this.guideRing = new THREE.Mesh(ringGeometry, this.guideMaterial);
    this.guideRing.name = 'chop-guide-ring';
    this.guideRing.renderOrder = 998;
    this.guideGroup.add(this.guideRing);

    this.guideGroup.visible = false;
    this.rig.name = 'chopping-rig';
    this.rig.add(this.guideGroup);

    /* --- 斧头 ----------------------------------------------------------- */
    this.axeHeadMaterial = new THREE.MeshStandardMaterial({
      name: 'axe-head',
      color: 0x6b6f74,
      roughness: 0.34,
      metalness: 0.86,
    });
    const handleGeometry = new THREE.CylinderGeometry(0.021, 0.026, 0.72, 10, 1);
    const handle = new THREE.Mesh(handleGeometry, this.materials.bark);
    handle.name = 'axe-handle';
    handle.position.y = -0.36;
    handle.castShadow = true;
    this.axeGroup.add(handle);

    const headGeometry = new THREE.BoxGeometry(0.052, 0.15, 0.115);
    const head = new THREE.Mesh(headGeometry, this.axeHeadMaterial);
    head.name = 'axe-head-mesh';
    head.position.set(0, -0.755, 0.012);
    head.castShadow = true;
    this.axeGroup.add(head);

    this.axeGroup.visible = false;
    this.axeGroup.name = 'axe-rig';
    this.rig.add(this.axeGroup);
    this.scene.add(this.rig);

    this.controls.addEventListener('start', this.handleControlsStart);

    this.createInitialPieces();
  }

  /* ------------------------------------------------------------------ */
  /* 状态                                                                */
  /* ------------------------------------------------------------------ */

  get pieces(): readonly StumpPiece[] {
    return this.pieceList.filter((piece) => piece.state !== 'abandoned');
  }

  /**
   * 还能带回营地的成根木柴数量。
   *
   * 已经飞进柴垛的（`stacking`）和返回时被丢弃的（`abandoned`）都不算，
   * 这个数会写进劈柴页的「带着木柴回篝火（+N 根）」按钮。
   */
  get readyRootCount(): number {
    return this.pieceList.filter(
      (piece) => piece.readyForPile && piece.state !== 'stacking' && piece.state !== 'abandoned',
    ).length;
  }

  get aimNormalLocal(): THREE.Vector3 {
    return this.aimNormal;
  }

  get hoveredPieceId(): number | null {
    return this.hovered ? this.hovered.id : null;
  }

  private setPhase(next: ChoppingScenePhase): void {
    if (this.phase === next) return;
    this.phase = next;
    this.onPhaseChange?.(next);
  }

  /* ------------------------------------------------------------------ */
  /* 初始木桩                                                            */
  /* ------------------------------------------------------------------ */

  /**
   * 初始木料：桩顶摆「一根圆木 + 两片真实劈裂出来的半圆片」。
   *
   * - 圆木：整根待劈，玩家第一刀沿正对镜头的方向把它劈成两半；
   * - 半圆片：由 `sliceLogMeshByPlane` 真实劈出（带丝状心材切面），
   *   切面朝向镜头。半片厚度 0.26 < 0.29 且宽厚比 2.0 > 1.32，
   *   因此点击它会命中 `isPieceTooThinAlongNormal` → 触发绕桩 ±90° 旋转，
   *   对准宽面后一刀劈成根。
   *
   * 三块木料全部留在桩上（木桩本身是静态景观，不参与切割）。
   */
  private createInitialPieces(): void {
    const topY = this.stumpTopY + LOG.lift;

    // 镜头方位（相对木桩中心），用于登记切面朝向。
    const cameraAzimuth = Math.atan2(
      this.camera.position.x - this.stumpCenterX,
      this.camera.position.z - this.stumpCenterZ,
    );

    // 相机前向方位：半片切面（薄轴）必须正对前向，
    // 这样 isPieceTooThinAlongNormal 量到的就是真实厚度（0.26 < 0.29），
    // 点击必然触发「绕桩转 90° 对准宽面」。
    const forward = new THREE.Vector3();
    this.camera.getWorldDirection(forward);
    const forwardAzimuth = Math.atan2(forward.x, forward.z);

    // 1) 圆木
    const logData = createLogMeshData(LOG.radius, LOG.height);
    this.addInitialPiece({
      data: logData,
      yaw: 0,
      position: new THREE.Vector3(
        this.stumpCenterX + LOG.logOffsetX,
        topY + LOG.height / 2,
        this.stumpCenterZ + LOG.logOffsetZ,
      ),
      cutAzimuth: cameraAzimuth,
      kind: 'slab',
      readyForPile: false,
    });

    // 2) 两片预劈半圆片：真真切一刀，切面（丝状心材）朝镜头
    const halfSource = createLogMeshData(LOG.radius, LOG.height);
    const cut = sliceLogMeshByPlane(
      halfSource,
      { x: 1, y: 0, z: 0 },
      { x: 0.002, y: 0, z: 0 },
      PILE_READY_RATIO,
    );
    const halves = [
      { data: cut.piece, faceAzimuth: forwardAzimuth, side: -1, negativeSide: true },
      { data: cut.remainder, faceAzimuth: forwardAzimuth, side: 1, negativeSide: false },
    ];

    for (const half of halves) {
      if (!half.data) continue;
      // 半片局部 -X 轴对齐切面法线：yaw 使切面外法线指向 faceAzimuth。
      const yaw = yawForFaceAzimuth(half.faceAzimuth, half.negativeSide);
      this.addInitialPiece({
        data: half.data,
        yaw,
        position: new THREE.Vector3(
          this.stumpCenterX + half.side * LOG.halfOffsetX,
          topY + LOG.height / 2,
          this.stumpCenterZ + LOG.halfOffsetZ,
        ),
        cutAzimuth: half.faceAzimuth,
        kind: 'slab',
        readyForPile: false,
      });
    }
  }

  /** 把一块木料挂到场景里并登记为「留在桩上」的待劈件。 */
  private addInitialPiece(params: {
    readonly data: MeshData;
    readonly yaw: number;
    readonly position: THREE.Vector3;
    readonly cutAzimuth: number;
    readonly kind: PieceKind;
    readonly readyForPile: boolean;
  }): PieceState {
    // 统一约定：每块木料的 MeshData 一律存「世界坐标」，
    // 几何体 = 该数据绕质心归零（不烘焙旋转），mesh.position = 质心。
    // 这样刀面、世界命中点、XZ 排斥与渲染几何永远同一坐标系。
    const rawCentroid = computeCentroid(params.data.positions);
    const rotated = rotateMeshDataAboutY(params.data, params.yaw, rawCentroid);
    const centroid = computeCentroid(rotated.positions);
    const worldData = translateMeshData(
      rotated,
      params.position.x - centroid.x,
      params.position.y - centroid.y,
      params.position.z - centroid.z,
    );
    const worldCentroid = computeCentroid(worldData.positions);

    const geometry = createLocalGeometry(worldData, 0, worldCentroid);
    const mesh = new THREE.Mesh(geometry, [...this.materials.wood]);
    const id = this.nextPieceId++;
    mesh.name = `stump-piece-${id}`;
    mesh.position.set(worldCentroid.x, worldCentroid.y, worldCentroid.z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.scene.add(mesh);

    const cross = computeCrossSectionFootprint(worldData);
    const thinX = Math.sin(params.cutAzimuth);
    const thinZ = Math.cos(params.cutAzimuth);
    const piece: PieceState = {
      id,
      mesh,
      data: worldData,
      kind: params.kind,
      readyForPile: params.readyForPile,
      cutAzimuth: params.cutAzimuth,
      footprint: computeFootprint(worldData),
      footprintSize: { width: cross.width, thickness: cross.thickness, height: cross.height },
      state: 'stump',
      yaw: params.yaw,
      thinAxisX: thinX,
      thinAxisZ: thinZ,
      landingX: worldCentroid.x,
      landingZ: worldCentroid.z,
    };
    this.pieceList.push(piece);
    return piece;
  }

  /* ------------------------------------------------------------------ */
  /* 指针                                                                */
  /* ------------------------------------------------------------------ */

  public handlePointerMove(ndcX: number, ndcY: number): void {
    if (this.disposed) return;
    const hit = this.raycast(ndcX, ndcY);
    if (!hit) {
      this.hovered = null;
      return;
    }
    const piece = this.pieceFromMesh(hit.object);
    this.hovered = piece;
    this.hoverPoint.copy(hit.point);
  }

  public handlePointerDown(ndcX: number, ndcY: number): void {
    if (this.disposed) return;
    if (this.phase === 'chopping' || this.phase === 'rotating' || this.phase === 'stacking') return;

    const hit = this.raycast(ndcX, ndcY);
    if (!hit) return;
    const piece = this.pieceFromMesh(hit.object);
    if (!piece || piece.state !== 'stump') return;

    const normal = this.computeCutNormal();
    const tooThin = isPieceTooThinAlongNormal(
      piece.data,
      { x: normal.x, y: 0, z: normal.z },
      CHOPPING.minCutThickness,
    );

    if (tooThin) {
      // 薄片无法正对下刀：不落斧，改为绕桩转 90° 对准宽面。
      this.startCameraRotation(piece, normal);
      return;
    }

    this.startChop(piece, normal);
  }

  private raycast(ndcX: number, ndcY: number): THREE.Intersection | null {
    this.pointer.set(ndcX, ndcY);
    this.raycaster.setFromCamera(this.pointer, this.camera);
    const targets = this.pieceList
      .filter((piece) => piece.state === 'stump')
      .map((piece) => piece.mesh);
    const hits = this.raycaster.intersectObjects(targets, false);
    return hits.length > 0 ? hits[0]! : null;
  }

  private pieceFromMesh(object: THREE.Object3D): PieceState | null {
    for (const piece of this.pieceList) {
      if (piece.mesh === object) return piece;
    }
    return null;
  }

  /**
   * 刀面法线 = 相机前向（水平投影）。
   *
   * 切面与屏幕平行 → 斧头横向挥落，切面正对木片宽面；
   * 同时保证 `isPieceTooThinAlongNormal` 量的就是「顺着视线方向」的厚度，
   * 不受木片偏离画面中心造成的视差干扰。
   */
  private computeCutNormal(): THREE.Vector3 {
    const forward = new THREE.Vector3();
    this.camera.getWorldDirection(forward);
    const direction = normalizeXZ(forward.x, forward.z);
    return new THREE.Vector3(direction.x, 0, direction.z);
  }

  /* ------------------------------------------------------------------ */
  /* 落斧                                                                */
  /* ------------------------------------------------------------------ */

  private startChop(piece: PieceState, normal: THREE.Vector3): void {
    const forward = new THREE.Vector3();
    this.camera.getWorldDirection(forward);
    const right = new THREE.Vector3().crossVectors(forward, UP).normalize();

    // 落刀点 = 木料质心（切面过实体中心），引导线与斧头都指向这里。
    const centroid = computeCentroid(piece.data.positions);
    const target = new THREE.Vector3(centroid.x, piece.mesh.position.y, centroid.z);

    this.chop = {
      piece,
      normal: normal.clone(),
      target,
      right,
      elapsed: 0,
      resolved: false,
    };
    this.axeGroup.visible = true;
    this.setPhase('chopping');
  }

  private updateChop(delta: number): void {
    const chop = this.chop;
    if (!chop) return;

    chop.elapsed += delta;
    const duration = Math.max(1e-3, CHOPPING.chopDuration);
    const strikeSpan = Math.max(1e-3, CHOPPING.chopResolveDelay);
    const overall = Math.min(1, chop.elapsed / duration);
    const strike = Math.min(1, chop.elapsed / strikeSpan);

    const fall = easeOutCubic(strike);
    const recover = overall > strike ? (overall - strike) / Math.max(1e-3, 1 - strike) : 0;
    const swing = fall * (1 - recover * 0.45);

    const angle = lerp(1.0, 0.06, easeInOutCubic(swing));
    const pivotHeight = lerp(1.05, 0.76, swing);

    this.axeGroup.position.set(
      chop.target.x,
      chop.target.y + pivotHeight,
      chop.target.z,
    );
    this.axeGroup.quaternion.setFromAxisAngle(chop.right, angle);

    if (!chop.resolved && chop.elapsed >= strikeSpan) {
      chop.resolved = true;
      this.applyChop(chop);
    }

    if (chop.elapsed >= duration) {
      this.chop = null;
      this.axeGroup.visible = false;
      if (this.phase === 'chopping') this.setPhase('idle');
    }
  }

  /* ------------------------------------------------------------------ */
  /* 切割与分裂                                                          */
  /* ------------------------------------------------------------------ */

  private applyChop(chop: ChopState): void {
    const piece = chop.piece;
    const normal = chop.normal;
    const bounds = this.planeBounds(piece.data, normal);
    if (!bounds) return;

    const margin = CHOPPING.minPenetration;
    const lo = bounds.min + margin;
    const hi = bounds.max - margin;
    if (hi - lo <= margin) return;

    // 切面落在体积平分面上：一刀劈出两块体积各半，
    // 「片 → 根」的两侧占比判定（readyForPile 的体积比）才成立。
    const offset = this.findBalancedOffset(piece.data, normal, lo, hi, piece.mesh.position.y);
    const result = this.trySlice(piece.data, normal, offset, piece.mesh.position.y);
    if (!result) return;

    // 体积占比必须用「参考点在切面上」的口径：切片器内置 metrics 以世界原点为参考，
    // 斜切时缺失的切面盖会贡献通量误差（实测圆木被劈成 0.34 / 0.66）。
    const planePoint = {
      x: normal.x * offset,
      y: piece.mesh.position.y,
      z: normal.z * offset,
    };
    const volumes = measureSplitVolumes(result.piece, result.remainder, planePoint);
    const pieceRatio = volumes.pieceRatio;
    const remainderRatio = volumes.remainderRatio;

    const pieceSpans = horizontalSpansOf(result.piece);
    const remainderSpans = horizontalSpansOf(result.remainder);
    const childA = this.spawnPiece(result.piece, isPileReady(pieceSpans, pieceRatio), normal);
    const childB = this.spawnPiece(
      result.remainder,
      isPileReady(remainderSpans, remainderRatio),
      normal,
    );

    this.lastCut = {
      offset,
      pieceRatio,
      remainderRatio,
      pieceSpans,
      remainderSpans,
      pieceReady: childA.readyForPile,
      remainderReady: childB.readyForPile,
    };

    // 旧木片退场。
    this.scene.remove(piece.mesh);
    disposeGeometry(piece.mesh.geometry);
    const index = this.pieceList.indexOf(piece);
    if (index >= 0) this.pieceList.splice(index, 1);

    // 多木留桩：所有留在桩上的木片互相弹开。
    this.applySeparation();

    // 唯有成根才落草。
    for (const child of [childA, childB]) {
      if (child.readyForPile) this.scheduleDrop(child);
    }
  }

  /** 木料在刀面法线方向上的投影范围。 */
  private planeBounds(
    data: MeshData,
    normal: THREE.Vector3,
  ): { min: number; max: number } | null {
    let min = Infinity;
    let max = -Infinity;
    for (let i = 0; i < data.positions.length; i += 3) {
      const value =
        (data.positions[i] ?? 0) * normal.x + (data.positions[i + 2] ?? 0) * normal.z;
      if (value < min) min = value;
      if (value > max) max = value;
    }
    if (!Number.isFinite(min) || !Number.isFinite(max)) return null;
    return { min, max };
  }

  /**
   * 在给定偏移处切一刀；若切面正好压在网格缝合边上（没有任何三角形跨越切面）
   * 会切不出东西，就沿法线微移几个候选位置重试。
   */
  private trySlice(
    data: MeshData,
    normal: THREE.Vector3,
    offset: number,
    planeY: number,
  ): SliceResult | null {
    for (const candidate of cutOffsetCandidates(offset)) {
      const planePoint = {
        x: normal.x * candidate,
        y: planeY,
        z: normal.z * candidate,
      };
      const attempt = sliceLogMeshByPlane(
        data,
        { x: normal.x, y: 0, z: normal.z },
        planePoint,
        PILE_READY_RATIO,
      );
      if (!attempt.piece || !attempt.remainder) continue;
      // 切面压在网格缝合边上时，切片器会返回一块体积为 0 的退化壳，
      // 必须丢弃后沿法线微移重试，否则一刀会劈出「一片碎渣 + 整个原木」。
      const total = Math.max(1e-9, attempt.metrics.totalVolume);
      if (attempt.metrics.pieceVolume < total * MIN_CUT_PIECE_RATIO) continue;
      if (attempt.metrics.remainderVolume < total * MIN_CUT_PIECE_RATIO) continue;
      return attempt;
    }
    return null;
  }

  /**
   * 求「体积平分面」：让一刀劈出的两块体积各占一半。
   *
   * 切片器返回的 piece 始终是体积较小的一侧，于是「piece 体积比」随刀面偏移
   * 呈倒 V 形（正中心 0.5、越往边缘越小），并非单调函数，不能用二分查找。
   * 这里改为：以木料质心在刀面法线上的投影为基准，在其附近采样若干位置，
   * 取「两侧体积最均衡」（min(ratio, 1 - ratio) 最大）的那一刀。
   */
  private findBalancedOffset(
    data: MeshData,
    normal: THREE.Vector3,
    lo: number,
    hi: number,
    planeY: number,
  ): number {
    const centroid = computeCentroid(data.positions);
    const base = centroid.x * normal.x + centroid.z * normal.z;
    const span = hi - lo;

    const ratioAt = (offset: number): number => {
      const attempt = this.trySlice(data, normal, offset, planeY);
      if (!attempt) return Number.NaN;
      const planePoint = {
        x: normal.x * offset,
        y: planeY,
        z: normal.z * offset,
      };
      const volumes = measureSplitVolumes(attempt.piece, attempt.remainder, planePoint);
      return volumes.balance;
    };

    let best = Math.min(Math.max(base, lo), hi);
    let bestBalance = -1;
    this.balanceProbes.length = 0;
    for (const fraction of BALANCED_OFFSET_SAMPLES) {
      const offset = Math.min(Math.max(base + fraction * span, lo), hi);
      const ratio = ratioAt(offset);
      this.balanceProbes.push({ fraction, offset, ratio: Number.isFinite(ratio) ? ratio : null });
      if (!Number.isFinite(ratio)) continue;
      const balance = Math.min(ratio, 1 - ratio);
      if (balance > bestBalance) {
        bestBalance = balance;
        best = offset;
      }
    }
    return best;
  }

  private spawnPiece(
    data: MeshData,
    readyForPile: boolean,
    normal: THREE.Vector3,
  ): PieceState {
    const centroid = computeCentroid(data.positions);
    // 数据已是世界坐标：几何体只做质心归零，不烘焙旋转，
    // mesh.position = 质心 → 世界顶点与 data 完全一致。
    const geometry = createLocalGeometry(data, 0, centroid);
    const mesh = new THREE.Mesh(geometry, [...this.materials.wood]);
    const id = this.nextPieceId++;
    mesh.name = `stump-piece-${id}`;
    mesh.position.set(centroid.x, centroid.y, centroid.z);
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    this.scene.add(mesh);

    const cross = computeCrossSectionFootprint(data);
    const piece: PieceState = {
      id,
      mesh,
      data,
      kind: readyForPile ? 'root' : 'slab',
      readyForPile,
      cutAzimuth: Math.atan2(normal.x, normal.z),
      footprint: computeFootprint(data),
      footprintSize: { width: cross.width, thickness: cross.thickness, height: cross.height },
      state: 'stump',
      yaw: Math.atan2(normal.z, -normal.x),
      thinAxisX: normal.x,
      thinAxisZ: normal.z,
      landingX: centroid.x,
      landingZ: centroid.z,
    };
    this.pieceList.push(piece);
    return piece;
  }

  /** XZ 排斥：把留在桩上的木片互相弹开。 */
  private applySeparation(): void {
    const stumpPieces = this.pieceList.filter((piece) => piece.state === 'stump');
    if (stumpPieces.length < 2) return;

    const bodies: SeparationBody[] = stumpPieces.map((piece) => ({
      id: piece.id,
      polygon: piece.footprint,
    }));
    const result = computeSeparation(bodies, {
      iterations: SEPARATION.iterations,
      margin: SEPARATION.margin,
      keepOutRadius: SEPARATION.stumpKeepOut,
      relaxation: SEPARATION.relaxation,
      spread: SEPARATION.spread,
      maxRadius: STUMP.radius,
    });

    for (const placement of result.placements) {
      const piece = stumpPieces.find((candidate) => candidate.id === placement.id);
      if (!piece) continue;
      if (Math.abs(placement.dx) < 1e-6 && Math.abs(placement.dz) < 1e-6) continue;

      piece.data = translateMeshData(piece.data, placement.dx, 0, placement.dz);
      piece.mesh.position.x += placement.dx;
      piece.mesh.position.z += placement.dz;
      piece.footprint = computeFootprint(piece.data);
      piece.landingX += placement.dx;
      piece.landingZ += placement.dz;
    }
  }

  /* ------------------------------------------------------------------ */
  /* 成根落草                                                            */
  /* ------------------------------------------------------------------ */

  private scheduleDrop(piece: PieceState): void {
    const spot = this.nextLandingSpot();
    piece.state = 'falling';
    piece.landingX = spot.x;
    piece.landingZ = spot.z;

    // 落草姿态：沿长轴卧平（本地 +Z 宽轴翻到世界 +Y），落点高度 = 地面 + 半个截面。
    const toQuaternion = new THREE.Quaternion().setFromAxisAngle(
      new THREE.Vector3(1, 0, 0),
      -Math.PI / 2,
    );
    const halfHeight = Math.max(0.02, piece.footprintSize.width / 2);
    this.drops.push({
      piece,
      from: piece.mesh.position.clone(),
      to: new THREE.Vector3(spot.x, this.groundY + halfHeight, spot.z),
      fromQuaternion: piece.mesh.quaternion.clone(),
      toQuaternion,
      arcHeight: 0.26 + (this.landingCursor % 3) * 0.05,
      elapsed: 0,
      duration: 0.46,
    });
    this.setPhase('dropping');
  }

  /** 落点：相机侧方 45°~140° 的扇形环带，按序错开，避免互相穿插。 */
  private nextLandingSpot(): { x: number; z: number } {
    const cameraAzimuth = Math.atan2(
      this.camera.position.x - this.controls.target.x,
      this.camera.position.z - this.controls.target.z,
    );
    const index = this.landingCursor++;
    const ring = Math.floor(index / 5);
    const slot = index % 5;
    const radius = 0.95 + ring * 0.34;
    const azimuth = cameraAzimuth + 0.85 + slot * 0.38 + ring * 0.19;
    return {
      x: this.controls.target.x + Math.sin(azimuth) * radius,
      z: this.controls.target.z + Math.cos(azimuth) * radius,
    };
  }

  private updateDrops(delta: number): void {
    if (this.drops.length === 0) return;

    for (const drop of this.drops) {
      drop.elapsed += delta;
      const t = Math.min(1, drop.elapsed / drop.duration);
      const eased = easeInOutCubic(t);
      drop.piece.mesh.position.lerpVectors(drop.from, drop.to, eased);
      drop.piece.mesh.position.y += Math.sin(Math.PI * t) * drop.arcHeight;
      drop.piece.mesh.quaternion.slerpQuaternions(
        drop.fromQuaternion,
        drop.toQuaternion,
        eased,
      );
    }

    const finished = this.drops.filter((drop) => drop.elapsed >= drop.duration);
    for (const drop of finished) {
      drop.piece.mesh.position.copy(drop.to);
      drop.piece.mesh.quaternion.copy(drop.toQuaternion);
      drop.piece.state = 'landed';
    }
    if (finished.length > 0) {
      this.drops.splice(0, finished.length);
      if (this.drops.length === 0) {
        this.setPhase('idle');
        this.maybeBeginStacking();
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* 相机绕桩旋转（转 90° 对准宽面）                                     */
  /* ------------------------------------------------------------------ */

  private handleControlsStart = (): void => {
    // 手动拖拽立即打断自动旋转。
    if (this.rotation) {
      this.rotation = null;
      this.rotationCooldown = CAMERA_ROTATION.interruptCooldown;
      if (this.phase === 'rotating') this.setPhase('idle');
    }
  };

  private startCameraRotation(piece: PieceState, thinNormal: THREE.Vector3): void {
    if (this.rotationCooldown > 0) return;
    if (this.rotation) return;

    // 绕木桩竖轴旋转：相机与 controls.target 一起刚性绕轴转，整幅画面绕桩转。
    const pivot = new THREE.Vector3(
      this.stumpCenterX,
      this.camera.position.y,
      this.stumpCenterZ,
    );
    const offset = this.scratchVector.copy(this.camera.position).sub(pivot);
    const spherical = new THREE.Spherical().setFromVector3(offset);
    if (spherical.radius < 1e-6) return;

    const targetSpherical = new THREE.Spherical().setFromVector3(
      new THREE.Vector3().copy(this.controls.target).sub(pivot),
    );

    const half = CAMERA_ROTATION.delta;
    const candidates = [spherical.theta + half, spherical.theta - half];

    // 宽轴 = 薄轴在水平面内旋转 90°；选择让新视线更贴近宽轴的一侧，
    // 下一刀沿宽轴落斧，一刀把片劈成根。
    const wideX = -thinNormal.z;
    const wideZ = thinNormal.x;

    let bestTheta = candidates[0]!;
    let bestScore = -Infinity;
    for (const theta of candidates) {
      const sinPhi = Math.sin(spherical.phi);
      const cameraX = pivot.x + spherical.radius * sinPhi * Math.sin(theta);
      const cameraZ = pivot.z + spherical.radius * sinPhi * Math.cos(theta);
      const aim = normalizeXZ(piece.mesh.position.x - cameraX, piece.mesh.position.z - cameraZ);
      const score = Math.abs(aim.x * wideX + aim.z * wideZ);
      if (score > bestScore) {
        bestScore = score;
        bestTheta = theta;
      }
    }

    this.rotation = {
      piece,
      pivotY: pivot.y,
      theta0: spherical.theta,
      theta1: bestTheta,
      phi: spherical.phi,
      radius: spherical.radius,
      targetTheta0: targetSpherical.theta,
      targetTheta1: targetSpherical.theta + (bestTheta - spherical.theta),
      targetPhi: targetSpherical.phi,
      targetRadius: targetSpherical.radius,
      elapsed: 0,
      duration: Math.max(1e-3, CAMERA_ROTATION.duration),
    };
    this.setPhase('rotating');
  }

  private updateCameraRotation(delta: number): void {
    const rotation = this.rotation;
    if (!rotation) return;

    rotation.elapsed += delta;
    const t = Math.min(1, rotation.elapsed / rotation.duration);
    const eased = easeInOutCubic(t);

    const pivotX = this.stumpCenterX;
    const pivotZ = this.stumpCenterZ;
    const sinPhi = Math.sin(rotation.phi);
    const theta = lerp(rotation.theta0, rotation.theta1, eased);
    this.camera.position.set(
      pivotX + rotation.radius * sinPhi * Math.sin(theta),
      rotation.pivotY + rotation.radius * Math.cos(rotation.phi),
      pivotZ + rotation.radius * sinPhi * Math.cos(theta),
    );

    // 目标点同步刚性绕轴旋转：构图整体绕木桩转，景别不漂移。
    const targetTheta = lerp(rotation.targetTheta0, rotation.targetTheta1, eased);
    const targetSinPhi = Math.sin(rotation.targetPhi);
    this.controls.target.set(
      pivotX + rotation.targetRadius * targetSinPhi * Math.sin(targetTheta),
      rotation.pivotY + rotation.targetRadius * Math.cos(rotation.targetPhi),
      pivotZ + rotation.targetRadius * targetSinPhi * Math.cos(targetTheta),
    );
    this.camera.lookAt(this.controls.target);

    if (t >= 1) {
      this.rotation = null;
      this.rotationCooldown = CAMERA_ROTATION.interruptCooldown;
      if (this.phase === 'rotating') this.setPhase('idle');
    }
  }

  /* ------------------------------------------------------------------ */
  /* 码垛                                                                */
  /* ------------------------------------------------------------------ */

  public requestReturnToCamp(): void {
    if (this.disposed || this.stackingStarted) return;
    this.beginStacking();
  }

  private maybeBeginStacking(): void {
    if (this.stackingStarted) return;
    const remaining = this.pieceList.filter((piece) => piece.state === 'stump');
    if (remaining.length === 0) this.beginStacking();
  }

  private beginStacking(): void {
    if (this.stackingStarted) return;
    this.stackingStarted = true;
    this.chop = null;
    this.rotation = null;
    this.axeGroup.visible = false;

    // 仍在飞落的木柴：直接落到落点（返回营地不再等动画走完）。
    for (const drop of this.drops) {
      drop.piece.mesh.position.copy(drop.to);
      drop.piece.mesh.quaternion.copy(drop.toQuaternion);
      drop.piece.state = 'landed';
    }
    this.drops.length = 0;

    // 桩上还没劈成根的木片：返回营地即丢弃（不入柴垛）。
    for (const piece of this.pieceList) {
      if (piece.state !== 'stump') continue;
      piece.state = 'abandoned';
      this.scene.remove(piece.mesh);
      disposeGeometry(piece.mesh.geometry);
    }

    // 只有成根（readyForPile）的木柴才进柴垛：保留真实劈裂后的 Mesh 几何体。
    const roots = this.pieceList.filter(
      (piece) => piece.state === 'landed' && piece.kind === 'root',
    );
    for (const root of roots) {
      root.state = 'stacking';
      this.pileStacker.enqueue(root.mesh);
    }
    this.setPhase(roots.length > 0 ? 'stacking' : 'completed');
  }

  /* ------------------------------------------------------------------ */
  /* 每帧推进                                                            */
  /* ------------------------------------------------------------------ */

  public update(deltaSeconds: number): void {
    if (this.disposed) return;
    const delta = Math.min(0.1, Math.max(0, deltaSeconds));

    if (this.rotationCooldown > 0) this.rotationCooldown = Math.max(0, this.rotationCooldown - delta);

    if (this.rotation) this.updateCameraRotation(delta);
    if (this.chop) this.updateChop(delta);
    this.updateDrops(delta);
    this.pileStacker.update(delta);

    this.updateAimNormal();
    this.updateGuide(delta);

    if (this.phase === 'stacking' && !this.pileStacker.isAnimating && this.pileStacker.pendingCount === 0) {
      this.setPhase('completed');
    }

    this.controls.update();
  }

  private updateAimNormal(): void {
    // 瞄准法线 = 相机前向（水平）。相机绕木桩旋转时逐帧重算，
    // 让引导线实时正对木片宽面（THREE.Spherical 旋转的实时同步点）。
    const forward = new THREE.Vector3();
    this.camera.getWorldDirection(forward);
    const direction = normalizeXZ(forward.x, forward.z);
    this.aimNormal.set(direction.x, 0, direction.z);
  }

  private updateGuide(delta: number): void {
    const piece = this.rotation ? this.rotation.piece : this.hovered;
    if (!piece) {
      this.guideGroup.visible = false;
      return;
    }

    const target = this.rotation ? piece.mesh.position : this.hoverPoint;
    this.guideGroup.visible = true;
    this.guideGroup.position.copy(target);
    this.guideGroup.quaternion.setFromUnitVectors(UP, this.aimNormal);

    let color: number = CHOPPING.guideReadyColor;
    if (this.rotation) {
      color = CHOPPING.guideRotateColor;
    } else {
      const tooThin = isPieceTooThinAlongNormal(
        piece.data,
        { x: this.aimNormal.x, y: 0, z: this.aimNormal.z },
        CHOPPING.minCutThickness,
      );
      color = tooThin ? CHOPPING.guideRotateColor : CHOPPING.guideReadyColor;
    }
    this.guideMaterial.color.setHex(color);

    const pulse = 0.5 + 0.5 * Math.sin(performance.now() * 0.001 * CHOPPING.highlightPulseHz * Math.PI * 2);
    this.guideMaterial.opacity = 0.55 + 0.4 * pulse;
    this.guideRing.scale.setScalar(1 + 0.08 * pulse);
    void delta;
  }

  /* ------------------------------------------------------------------ */
  /* 释放                                                                */
  /* ------------------------------------------------------------------ */

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.controls.removeEventListener('start', this.handleControlsStart);

    for (const piece of this.pieceList) {
      this.scene.remove(piece.mesh);
      disposeGeometry(piece.mesh.geometry);
    }
    this.pieceList.length = 0;

    this.scene.remove(this.rig);
    disposeGeometry(this.guideLine.geometry);
    disposeGeometry(this.guideRing.geometry);
    this.guideMaterial.dispose();
    this.axeHeadMaterial.dispose();
    this.rig.traverse((child) => {
      const mesh = child as THREE.Mesh;
      if (mesh.isMesh && mesh !== this.guideLine && mesh !== this.guideRing) {
        disposeGeometry(mesh.geometry);
      }
    });
  }
}

/**
 * 求绕竖直轴的 yaw，使半片切面外法线指向指定方位角。
 *
 * 半片由「法线 +X 的刀面」劈出：
 * - 负侧半片（刀面 x 的负侧）的切面外法线在局部坐标是 +X；
 * - 正侧半片的切面外法线在局部坐标是 -X。
 * 绕 Y 轴旋转 yaw 后，局部 +X → 世界 (cos yaw, 0, -sin yaw)。
 */
function yawForFaceAzimuth(faceAzimuth: number, negativeSide: boolean): number {
  const dirX = Math.sin(faceAzimuth);
  const dirZ = Math.cos(faceAzimuth);
  return negativeSide ? Math.atan2(-dirZ, dirX) : Math.atan2(dirZ, -dirX);
}

/**
 * 切面偏移候选：主候选是质心投影中点，其后是沿法线的若干微移位置。
 *
 * 网格的 UV 缝合边会让某些切面正好落在「所有三角形都不跨越切面」的退化位置
 * （此时切片器判定为未切开，返回空块）。微移几个候选即可稳定切开。
 */
function cutOffsetCandidates(offset: number): number[] {
  return [offset, offset + 0.0012, offset - 0.0012, offset + 0.0037, offset - 0.0037];
}

/** 木片水平投影凸包（XZ）。 */
function computeFootprint(data: MeshData): { x: number; z: number }[] {  const points: SeparationPoint[] = [];
  for (let i = 0; i < data.positions.length; i += 3) {
    points.push({ x: data.positions[i] ?? 0, z: data.positions[i + 2] ?? 0 });
  }
  return convexHullXZ(points);
}

/** 木片水平跨度（轴对齐包围盒的最大边 / 最小边）。 */
function isPileReady(
  spans: { readonly max: number; readonly min: number },
  volumeRatio: number,
): boolean {
  if (!(volumeRatio <= PILE_READY_RATIO)) return false;
  return (
    spans.max <= PILE_MAX_HORIZONTAL_SPAN + 1e-6 &&
    spans.min <= PILE_MAX_MIN_HORIZONTAL_SPAN + 1e-6
  );
}

/** 创建劈砍控制器。 */
export function createChoppingController(
  options: ChoppingControllerOptions,
): ChoppingController {
  return new ChoppingControllerImpl(options);
}

export { MATERIAL_GROUP };
