/**
 * Emberwood（燃薪）· 劈柴专注视角 · 对外门面
 *
 * 装配顺序：
 *   渲染器 → 相机/OrbitControls → 贴图库(KTX2) → 材质库 → 林间环境(含 PMREM)
 *   → 金字塔柴垛 → 劈砍闭环控制器 → HUD → 纯净校验
 *
 * 闭环：圆木 → 片（留在桩上，XZ 排斥弹开）→ 转 90° → 根（落草）→ 5→4→3→2→1 码垛。
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

import {
  advanceCampState,
  toCampStateBridge,
} from '../game/camp/campState.ts';
import type { CampState, CampStateBridge } from '../game/camp/types.ts';
import { createChoppingController, type ChoppingController, type CutSummary } from './chopping.ts';
import {
  resolveChoppingCameraFraming,
  type ChoppingCameraFraming,
} from './cameraFraming.ts';
import { CAMERA, MATERIALS, PILE, STUMP } from './config.ts';
import {
  computeChoppingHudLayout,
  hitChoppingHudAction,
  paintChoppingHud,
  type ChoppingHudLayout,
} from './campfire/campHud.ts';
import { createDomHudCanvas } from './campfire/campHudCanvas.ts';
import { buildChoppingHudModel } from './campfire/campHudBridge.ts';
import { createEnvironment } from './environment.ts';
import { createHud, type Hud } from './hud.ts';
import { createLocalGeometry } from './meshDataAdapter.ts';
import { createMaterialLibrary } from './materials.ts';
import { computeCentroid } from './math/pieceFrame.ts';
import { createPileStacker } from './pile.ts';
import { createPrebuiltPile, type PrebuiltPileResult } from './prebuiltPile.ts';
import { collectPurityViolations, type PurityNode } from './purity.ts';
import { createStumpMeshData } from './stumpGeometry.ts';
import { createTextureLibrary } from './textures.ts';
import type {
  CampHudCanvas,
  CampHudCanvas2D,
  ChoppingScene,
  ChoppingSceneOptions,
  ChoppingScenePhase,
  EnvironmentResult,
  MaterialLibrary,
  PileStacker,
  StumpPiece,
  TextureLibrary,
} from './types.ts';

const PHASE_HINT: Record<ChoppingScenePhase, string> = {
  idle: '点击劈砍',
  chopping: '劈！',
  rotating: '转动视角·对准宽面',
  dropping: '成根·落草',
  stacking: '码垛中',
  completed: '本段完成',
};

/** 把 THREE 场景图转成纯净校验用的结构视图。 */
function toPurityNode(object: THREE.Object3D): PurityNode {
  const materialNames: string[] = [];
  const mesh = object as THREE.Mesh & { material?: THREE.Material | THREE.Material[] };
  const material = mesh.material;
  if (Array.isArray(material)) {
    for (const entry of material) materialNames.push(entry.name);
  } else if (material) {
    materialNames.push(material.name);
  }
  return {
    name: object.name,
    children: object.children.map(toPurityNode),
    materialNames,
  };
}

class ChoppingSceneImpl implements ChoppingScene {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;

  private readonly ownsRenderer: boolean;
  private readonly textures: TextureLibrary;
  private readonly materials: MaterialLibrary;
  private readonly environment: EnvironmentResult;
  private readonly pileStacker: PileStacker;
  private readonly controller: ChoppingController;
  private readonly controls: OrbitControls;
  private readonly hud: Hud | null;
  private readonly container: HTMLElement | null;
  /** 根瘤大木桩（静态景观，不参与切割）。 */
  private readonly stumpMesh: THREE.Mesh;
  /** 右侧预置的 5→4→3→2→1 交错金字塔柴垛。 */
  private readonly prebuiltPile: PrebuiltPileResult;
  private readonly onPurityViolation: ((violations: readonly string[]) => void) | undefined;
  /** 「带着木柴回篝火」回调（宿主据此切回篝火营地页）。 */
  private readonly onReturnToCamp: ((rootsReady: number) => void) | undefined;
  /** 营地状态（与篝火页共享同一份，劈柴时火照样在烧）。 */
  private readonly campState: CampState | null;
  /** 营地只读桥（劈柴页用得上添柴 / 倒计时）。 */
  private readonly campBridge: CampStateBridge | null;
  /** HUD 绘制目标（宿主传入优先，浏览器自建覆盖层次之）。 */
  private hudCanvas: CampHudCanvas | null = null;
  private hudContext: CampHudCanvas2D | null = null;
  private hudOverlay: HTMLCanvasElement | null = null;
  private hudLayout: ChoppingHudLayout | null = null;
  private hudViewportWidth = 0;
  private hudViewportHeight = 0;
  private hudPixelRatio = 1;
  private readonly hudSafeTop: number;
  /** 已上报劈柴产出的成根数量（增量上报，避免重复计数）。 */
  private reportedRoots = 0;
  /** 最近一次应用的取景（用于判断玩家是否已手动调整过相机）。 */
  private appliedFraming: ChoppingCameraFraming | null = null;
  /** 最近一次应用取景时的视口宽高比。 */
  private appliedAspect = 16 / 9;
  private disposed = false;

  constructor(options: ChoppingSceneOptions) {
    this.container = options.container ?? null;
    this.hudSafeTop = options.safeTop ?? 0;
    this.campState = options.camp ?? null;
    this.campBridge = this.campState === null ? null : toCampStateBridge(this.campState);

    /* --- 渲染器 --------------------------------------------------------- */
    if (options.renderer) {
      this.renderer = options.renderer;
      this.ownsRenderer = false;
    } else {
      const canvas =
        options.canvas ??
        (typeof document !== 'undefined' ? document.createElement('canvas') : undefined);
      if (!canvas) {
        throw new Error(
          '[Emberwood] ChoppingScene 需要 canvas 或 renderer：当前环境没有 DOM，无法创建 WebGL 渲染器。',
        );
      }
      this.renderer = new THREE.WebGLRenderer({
        canvas,
        antialias: true,
        alpha: false,
        powerPreference: 'high-performance',
      });
      this.ownsRenderer = true;
    }
    this.renderer.setPixelRatio(
      typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1,
    );
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.02;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    /* --- 场景 / 相机 / 控制器 -------------------------------------------- */
    this.scene = options.scene ?? new THREE.Scene();
    // 背景与雾：林间空地高俯角下看不到天空，远处只能看见林子。
    // 用一层「暗林雾」把远处针叶林压成柔和的深色剪影，
    // 避免背景变成一堵平铺的亮绿色板（也顺手干掉了空旷地平线）。
    this.scene.background = new THREE.Color(0x23291c);
    this.scene.fog = new THREE.Fog(0x23291c, 4.2, 13.5);

    this.camera = new THREE.PerspectiveCamera(
      CAMERA.fov,
      16 / 9,
      CAMERA.near,
      CAMERA.far,
    );

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = CAMERA.dampingFactor;
    this.controls.enablePan = false;
    this.controls.rotateSpeed = CAMERA.rotateSpeed;
    this.controls.zoomSpeed = CAMERA.zoomSpeed;
    this.controls.autoRotateSpeed = CAMERA.autoRotateSpeed;
    this.controls.minPolarAngle = CAMERA.minPolarAngle;
    this.controls.maxPolarAngle = CAMERA.maxPolarAngle;
    this.controls.minDistance = CAMERA.minDistance;
    this.controls.maxDistance = CAMERA.maxDistance;
    this.applyCameraFraming(16 / 9);
    this.controls.update();

    /* --- 贴图 / 材质 / 环境 ---------------------------------------------- */
    this.textures = createTextureLibrary({
      renderer: this.renderer,
      ktx2BaseUrl: options.ktx2BaseUrl ?? MATERIALS.ktx2BaseUrl,
      anisotropy: MATERIALS.anisotropy,
    });

    this.materials = createMaterialLibrary({ textures: this.textures });

    this.environment = createEnvironment({
      materials: this.materials,
      renderer: this.renderer,
      envMapIntensity: MATERIALS.envMapIntensity,
    });
    this.scene.add(this.environment.group);
    this.scene.environment = this.environment.environmentMap;

    // 树冠斑驳 cookie 统一采用贴图库版本（与 KTX2 管线同源）。
    this.environment.canopySpot.map = this.textures.canopyCookie;

    /* --- 柴垛 + 劈砍闭环 -------------------------------------------------- */
    // 右侧预置一垛 5→4→3→2→1 交错金字塔，玩家新劈的根从下一垛继续排。
    this.prebuiltPile = createPrebuiltPile({
      materials: this.materials,
      anchor: this.environment.pileAnchor,
      logDiameter: PILE.logDiameter,
      baseWidth: PILE.baseWidth,
      pileIndex: 0,
    });
    this.scene.add(this.prebuiltPile.group);

    this.pileStacker = createPileStacker({
      materials: this.materials,
      anchor: this.environment.pileAnchor,
      logDiameter: PILE.logDiameter,
      baseWidth: PILE.baseWidth,
      flightDuration: PILE.flightDuration,
      batchSize: PILE.batchSize,
      batchStagger: PILE.batchStagger,
      batchInterval: PILE.batchInterval,
      scaleClamp: PILE.scaleClamp,
      startIndex: PILE.slotsPerPile * PILE.prebuiltPiles,
    });

    /* --- 根瘤大木桩（静态） ------------------------------------------------ */
    const stumpData = createStumpMeshData();
    const stumpCentroid = computeCentroid(stumpData.positions);
    const stumpGeometry = createLocalGeometry(stumpData, 0, stumpCentroid);
    this.stumpMesh = new THREE.Mesh(stumpGeometry, [...this.materials.wood]);
    this.stumpMesh.name = 'burl-stump';
    this.stumpMesh.position.set(stumpCentroid.x, stumpCentroid.y, stumpCentroid.z);
    this.stumpMesh.castShadow = true;
    this.stumpMesh.receiveShadow = true;
    this.scene.add(this.stumpMesh);

    this.controller = createChoppingController({
      scene: this.scene,
      camera: this.camera,
      controls: this.controls,
      materials: this.materials,
      pileStacker: this.pileStacker,
      groundY: this.environment.groundY,
      stumpCenter: { x: stumpCentroid.x, z: stumpCentroid.z },
      stumpTopY: STUMP.height,
      onPhaseChange: (phase) => {
        this.hud?.setHint(PHASE_HINT[phase]);
        options.onPhaseChange?.(phase);
      },
    });

    this.onPurityViolation = options.onPurityViolation;
    this.onReturnToCamp = options.onReturnToCamp;

    /* --- HUD -------------------------------------------------------------- */
    this.hud =
      options.enableHud === false
        ? null
        : createHud({
            container: this.container,
            onFirstInteraction: () => undefined,
          });

    if (this.hud) {
      this.hud.setLoading(0.2, 'Loading assets… 0 / 4');
      const ready = (this.textures as unknown as { ready?: Promise<void> }).ready;
      if (ready && typeof ready.then === 'function') {
        ready
          .then(() => {
            this.hud?.setLoading(1, 'Loading assets… 4 / 4');
            this.hud?.hideLoading();
          })
          .catch(() => this.hud?.hideLoading());
      } else {
        this.hud.hideLoading();
      }
    }

    /* --- 劈柴页顶部倒计时 HUD（营地火势） --------------------------------- */
    // 宿主传入画布优先（微信小游戏没有 DOM）；浏览器预览则在容器上叠一层
    // pointer-events:none 的 2D 画布——它只负责画，命中仍走 handlePointerDown。
    this.hudOverlay =
      options.enableHud === false ? null : this.createBrowserHudOverlay();
    this.hudCanvas =
      options.hudCanvas ?? (this.hudOverlay === null ? null : createDomHudCanvas(this.hudOverlay));
    this.hudContext = this.hudCanvas?.getContext('2d') ?? null;

    /* --- 输入 ------------------------------------------------------------ */
    this.renderer.domElement.addEventListener('pointermove', this.handlePointerMove, {
      passive: true,
    });
    this.renderer.domElement.addEventListener('pointerdown', this.onPointerDownEvent, {
      passive: true,
    });

    this.resize();
  }

  /* ------------------------------------------------------------------ */
  /* 输入                                                                */
  /* ------------------------------------------------------------------ */

  private readonly handlePointerMove = (event: PointerEvent): void => {
    if (this.disposed) return;
    const { x, y } = this.toNdc(event);
    this.controller.handlePointerMove(x, y);
  };

  private readonly onPointerDownEvent = (event: PointerEvent): void => {
    if (this.disposed) return;
    this.hud?.markInteraction();
    const rect = this.renderer.domElement.getBoundingClientRect();
    this.handleCanvasPointerDown(event.clientX - rect.left, event.clientY - rect.top);
  };

  /**
   * 处理一次指针点击（坐标为画布左上角原点的 CSS 像素）。
   *
   * 浏览器里场景会自动挂 pointerdown 监听；微信小游戏没有 DOM，
   * 由接入层把触摸坐标转发到这里即可。
   *
   * 命中顺序：先顶部 HUD（倒计时条旁的「添柴 +32s」），再劈砍控制器。
   */
  public handlePointerDown(x: number, y: number): boolean {
    if (this.disposed) return false;
    this.hud?.markInteraction();
    return this.handleCanvasPointerDown(x, y);
  }

  /** 画布坐标 → HUD 命中 / 劈砍派发。 */
  private handleCanvasPointerDown(x: number, y: number): boolean {
    // HUD 优先：点到「添柴加火」就不该触发劈砍。
    if (this.handleHudPointerDown(x, y)) return true;
    const { x: ndcX, y: ndcY } = this.toNdcFromCanvas(x, y);
    this.controller.handlePointerDown(ndcX, ndcY);
    return true;
  }

  /**
   * 处理劈柴页 HUD 的点击。
   *
   * 劈柴页顶栏只有一个可点动作：「带着木柴回篝火（+N 根）」——
   * 命中后先把成根的柴收进柴垛，再把「该回营地了」这件事抛给宿主。
   * 命中返回 true，调用方就不再往下派发给劈砍控制器。
   */
  private handleHudPointerDown(localX: number, localY: number): boolean {
    const layout = this.hudLayout;
    const state = this.campState;
    if (layout === null || state === null) return false;

    const rootsReady = this.controller.readyRootCount;
    const model = buildChoppingHudModel(state, rootsReady);
    const action = hitChoppingHudAction(layout, localX, localY, model.returnEnabled);
    if (action !== 'returnToCamp') return false;

    // 先收工（成根的柴分批码进金字塔柴垛），再通知宿主切回篝火页。
    this.controller.requestReturnToCamp();
    this.onReturnToCamp?.(rootsReady);
    return true;
  }

  private toNdc(event: PointerEvent): { x: number; y: number } {
    const rect = this.renderer.domElement.getBoundingClientRect();
    return this.toNdcFromCanvas(event.clientX - rect.left, event.clientY - rect.top);
  }

  /** 画布内 CSS 像素 → NDC。 */
  private toNdcFromCanvas(x: number, y: number): { x: number; y: number } {
    const element = this.renderer.domElement;
    const rect = element.getBoundingClientRect();
    const width = rect.width || element.clientWidth || 1;
    const height = rect.height || element.clientHeight || 1;
    return {
      x: (x / width) * 2 - 1,
      y: -(y / height) * 2 + 1,
    };
  }

  /* ------------------------------------------------------------------ */
  /* 对外接口                                                            */
  /* ------------------------------------------------------------------ */

  public update(deltaSeconds: number): void {
    if (this.disposed) return;
    // 营地火势在劈柴时照样往下走——倒计时必须是真的，不能是冻结的数字。
    this.advanceCamp(deltaSeconds);
    this.controller.update(deltaSeconds);
    this.paintChoppingHudFrame();
    this.renderer.render(this.scene, this.camera);
  }

  /** 推进营地状态并把成根的柴上报给营地（备柴垛 +1 或建材 +1）。 */
  private advanceCamp(deltaSeconds: number): void {
    const state = this.campState;
    if (state === null) return;
    advanceCampState(state, deltaSeconds);
    // 成根的柴才进柴垛：成根数增加多少就上报多少。
    const roots = this.controller.pieces.reduce(
      (total, piece) => total + (piece.kind === 'root' ? 1 : 0),
      0,
    );
    if (roots > this.reportedRoots) {
      const gained = roots - this.reportedRoots;
      this.reportedRoots = roots;
      for (let index = 0; index < gained; index += 1) {
        this.campBridge?.reportSplit();
      }
    } else if (roots < this.reportedRoots) {
      this.reportedRoots = roots;
    }
  }

  /**
   * 绘制劈柴页顶部的倒计时条与「添柴 +32s」按钮。
   *
   * 倒计时是低压力解压的核心反馈：它不是威胁提示，而是「还够烧多久」的温柔提醒。
   */
  private paintChoppingHudFrame(): void {
    const ctx = this.hudContext;
    const state = this.campState;
    if (ctx === null || state === null) return;
    const width = this.hudViewportWidth;
    const height = this.hudViewportHeight;
    if (width <= 0 || height <= 0) return;

    const layout = computeChoppingHudLayout({ width, height, safeTop: this.hudSafeTop });
    this.hudLayout = layout;

    const canvasWidth = this.hudCanvas?.width ?? width;
    const canvasHeight = this.hudCanvas?.height ?? height;
    ctx.clearRect(0, 0, canvasWidth, canvasHeight);

    ctx.save();
    try {
      const ratio = this.hudPixelRatio;
      if (ratio !== 1 && typeof ctx.scale === 'function') {
        ctx.scale(ratio, ratio);
      }
      paintChoppingHud(ctx, layout, buildChoppingHudModel(state, this.controller.readyRootCount));
    } finally {
      ctx.restore();
    }
  }

  /**
   * 浏览器预览用的 HUD 覆盖画布。
   *
   * 叠在 WebGL 画布之上、`pointer-events: none`——它只负责"画"，
   * 命中测试仍然走 `handlePointerDown`（避免 2D 画布吃掉轨道相机的拖拽）。
   * 没有容器或没有 DOM 时返回 null（微信路径由宿主传入 hudCanvas）。
   */
  private createBrowserHudOverlay(): HTMLCanvasElement | null {
    const container = this.container;
    if (container === null || typeof document === 'undefined') return null;
    const overlay = document.createElement('canvas');
    overlay.style.position = 'absolute';
    overlay.style.left = '0';
    overlay.style.top = '0';
    overlay.style.pointerEvents = 'none';
    overlay.style.zIndex = '10';
    if (container.style.position === '' || container.style.position === 'static') {
      container.style.position = 'relative';
    }
    container.appendChild(overlay);
    return overlay;
  }

  /**
   * 按视口宽高比应用取景。
   *
   * 横屏：焦点压在木桩与待劈原木之间，40° 高俯角近景，柴垛退到右后方。
   * 竖屏：拉远 + 抬高焦点 + 放宽视场，保证柴垛在右后方完整可见。
   */
  private applyCameraFraming(aspect: number): void {
    const framing = resolveChoppingCameraFraming(aspect);
    this.camera.fov = framing.fov;
    this.camera.position.set(framing.position.x, framing.position.y, framing.position.z);
    this.camera.lookAt(framing.target.x, framing.target.y, framing.target.z);
    this.camera.updateProjectionMatrix();
    this.controls.target.set(framing.target.x, framing.target.y, framing.target.z);
    this.appliedFraming = framing;
    this.appliedAspect = aspect;
  }

  /** 玩家是否已经手动拖动过相机（拖动后不再自动重排构图）。 */
  private isFramingIntact(): boolean {
    const framing = this.appliedFraming;
    if (framing === null) return false;
    const position = this.camera.position;
    const target = this.controls.target;
    const same = (a: number, b: number): boolean => Math.abs(a - b) < 1e-4;
    return (
      same(position.x, framing.position.x) &&
      same(position.y, framing.position.y) &&
      same(position.z, framing.position.z) &&
      same(target.x, framing.target.x) &&
      same(target.y, framing.target.y) &&
      same(target.z, framing.target.z)
    );
  }

  public resize(width?: number, height?: number): void {
    const element = this.renderer.domElement;
    const container = this.container;
    const fallbackWidth =
      (container?.clientWidth || 0) ||
      (typeof window !== 'undefined' ? window.innerWidth : 0) ||
      element.clientWidth ||
      960;
    const fallbackHeight =
      (container?.clientHeight || 0) ||
      (typeof window !== 'undefined' ? window.innerHeight : 0) ||
      element.clientHeight ||
      540;

    const w = Math.max(1, Math.round(width ?? fallbackWidth));
    const h = Math.max(1, Math.round(height ?? fallbackHeight));

    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();

    // 构图随画幅走：玩家没动过相机时始终按当前宽高比重排；
    // 玩家已经手动拖过相机时，只有画幅比例真的变了才重排（避免打断操作）。
    const aspectChanged = Math.abs(w / h - this.appliedAspect) > 0.05 * this.appliedAspect;
    if (this.isFramingIntact() || aspectChanged) {
      this.applyCameraFraming(w / h);
    }

    // HUD 覆盖层：浏览器自建的画布按设备像素比放大，保证文字不发虚。
    if (this.hudOverlay !== null) {
      const ratio = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
      this.hudOverlay.width = Math.max(1, Math.round(w * ratio));
      this.hudOverlay.height = Math.max(1, Math.round(h * ratio));
      this.hudOverlay.style.width = `${w}px`;
      this.hudOverlay.style.height = `${h}px`;
      this.hudViewportWidth = w;
      this.hudViewportHeight = h;
      this.hudPixelRatio = ratio;
    } else if (this.hudCanvas !== null) {
      // 宿主画布（微信）：画布自身的宽高就是布局视口。
      this.hudViewportWidth = this.hudCanvas.width;
      this.hudViewportHeight = this.hudCanvas.height;
      this.hudPixelRatio = 1;
    }
  }

  public requestReturnToCamp(): void {
    this.controller.requestReturnToCamp();
  }

  public get phase(): ChoppingScenePhase {
    return this.controller.phase;
  }

  public get pieces(): readonly StumpPiece[] {
    return this.controller.pieces;
  }

  public get lastCut(): CutSummary | null {
    return this.controller.lastCut;
  }

  public get balanceProbes(): readonly {
    readonly fraction: number;
    readonly offset: number;
    readonly ratio: number | null;
  }[] {
    return this.controller.balanceProbes;
  }

  public checkPurity(): readonly string[] {
    const violations = collectPurityViolations(toPurityNode(this.scene));
    if (violations.length > 0) {
      this.onPurityViolation?.(violations);
    }
    return violations;
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.renderer.domElement.removeEventListener('pointermove', this.handlePointerMove);
    this.renderer.domElement.removeEventListener('pointerdown', this.onPointerDownEvent);
    this.hudOverlay?.remove();

    this.hud?.dispose();
    this.controller.dispose();
    this.controls.dispose();
    this.pileStacker.dispose();
    this.prebuiltPile.dispose();
    this.stumpMesh.geometry.dispose();
    this.environment.dispose();
    this.materials.dispose();
    this.textures.dispose();

    this.scene.clear();

    if (this.ownsRenderer) {
      this.renderer.dispose();
    }
  }
}

/** 创建劈柴专注视角场景。 */
export function createChoppingScene(options: ChoppingSceneOptions = {}): ChoppingScene {
  return new ChoppingSceneImpl(options);
}

export type { ChoppingScene, ChoppingSceneOptions };
