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

import { createChoppingController, type ChoppingController, type CutSummary } from './chopping.ts';
import { CAMERA, MATERIALS, PILE, STUMP } from './config.ts';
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
  private disposed = false;

  constructor(options: ChoppingSceneOptions) {
    this.container = options.container ?? null;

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
    this.scene.background = new THREE.Color(0x8ea7bb);
    this.scene.fog = new THREE.Fog(0x8ea7bb, 9, 30);

    this.camera = new THREE.PerspectiveCamera(
      CAMERA.fov,
      16 / 9,
      CAMERA.near,
      CAMERA.far,
    );
    this.camera.position.set(CAMERA.position.x, CAMERA.position.y, CAMERA.position.z);
    this.camera.lookAt(CAMERA.target.x, CAMERA.target.y, CAMERA.target.z);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(CAMERA.target.x, CAMERA.target.y, CAMERA.target.z);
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

    /* --- 输入 ------------------------------------------------------------ */
    this.renderer.domElement.addEventListener('pointermove', this.handlePointerMove, {
      passive: true,
    });
    this.renderer.domElement.addEventListener('pointerdown', this.handlePointerDown, {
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

  private readonly handlePointerDown = (event: PointerEvent): void => {
    if (this.disposed) return;
    this.hud?.markInteraction();
    const { x, y } = this.toNdc(event);
    this.controller.handlePointerDown(x, y);
  };

  private toNdc(event: PointerEvent): { x: number; y: number } {
    const element = this.renderer.domElement;
    const rect = element.getBoundingClientRect();
    const width = rect.width || element.clientWidth || 1;
    const height = rect.height || element.clientHeight || 1;
    return {
      x: ((event.clientX - rect.left) / width) * 2 - 1,
      y: -((event.clientY - rect.top) / height) * 2 + 1,
    };
  }

  /* ------------------------------------------------------------------ */
  /* 对外接口                                                            */
  /* ------------------------------------------------------------------ */

  public update(deltaSeconds: number): void {
    if (this.disposed) return;
    this.controller.update(deltaSeconds);
    this.renderer.render(this.scene, this.camera);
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
    this.renderer.domElement.removeEventListener('pointerdown', this.handlePointerDown);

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
