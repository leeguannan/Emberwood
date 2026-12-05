/**
 * Emberwood（燃薪）· 篝火营地主场景 · 对外门面
 *
 * 装配顺序：
 *   渲染器 → 场景/相机/OrbitControls → 月光与半球光 → 篝火贴图库
 *   → 火塘(炭床/炭块/围石/交叉木柴/暖光晕) → 火焰(5 层 Lathe + GLSL)
 *   → 火星 → 雪原(雪堆/飘雪/针叶林) → 备柴垛 → 音频接线
 *
 * 说明：本场景以「篝火」为主体，因此**不**复用劈柴场景的纯净红线校验
 * （`FORBIDDEN_SCENE_KEYWORDS` 正是用来禁止篝火出现在劈柴场景里的）。
 *
 * 与劈柴场景的互斥关系（已确认）：本场景的节点名与材质名必然命中篝火词表，
 * 因此 `CampfireScene` 与 `ChoppingScene` **不可挂进同一棵场景图**——后者启动时的
 * 纯净校验会直接判定违规。两者各自持有独立的 `THREE.Scene` 与 renderer，
 * 切换场景 = 销毁当前场景并新建另一棵，而不是把节点互相 `add` 过去。
 */

import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';

import { CAMPFIRE, CAMPFIRE_CAMERA, CAMPFIRE_LIGHTING } from './config.ts';
import { auditCampfire, computeCampfireExpectations, type CampfireObservations } from './campfire/audit.ts';
import { createCampPile, type CampPile } from './campfire/campPile.ts';
import { createCampfireEmbers, type CampfireEmbers } from './campfire/embers.ts';
import { createCampfireFlame, type CampfireFlame } from './campfire/flame.ts';
import { createCampfirePit, type CampfirePit } from './campfire/firePit.ts';
import { createCampfireSnowfield, type CampfireSnowfield } from './campfire/snowfield.ts';
import { createCampfireTextures, type CampfireTextureSet } from './campfire/textures.ts';
import type {
  CampfireAuditReport,
  CampfireScene,
  CampfireSceneOptions,
} from './types.ts';

/** 主场景默认 BGM：温暖炉火北欧弦乐。 */
export const DEFAULT_CAMPFIRE_BGM = 'bgm_snow_camp';
/** 交叉淡变时长（ms）：与音频管理器默认一致。 */
export const CAMPFIRE_BGM_FADE_MS = 400;

class CampfireSceneImpl implements CampfireScene {
  readonly scene: THREE.Scene;
  readonly camera: THREE.PerspectiveCamera;
  readonly renderer: THREE.WebGLRenderer;

  private readonly ownsRenderer: boolean;
  private readonly container: HTMLElement | null;
  private readonly controls: OrbitControls;
  private readonly textures: CampfireTextureSet;
  private readonly pit: CampfirePit;
  private readonly flame: CampfireFlame;
  private readonly embers: CampfireEmbers;
  private readonly snowfield: CampfireSnowfield;
  private readonly pile: CampPile;
  private readonly moon: THREE.DirectionalLight;
  private readonly hemi: THREE.HemisphereLight;
  private readonly audio: CampfireSceneOptions['audio'];
  private elapsed = 0;
  private disposed = false;

  constructor(options: CampfireSceneOptions) {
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
          '[Emberwood] CampfireScene 需要 canvas 或 renderer：当前环境没有 DOM，无法创建 WebGL 渲染器。',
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
    this.renderer.toneMappingExposure = CAMPFIRE_LIGHTING.toneMappingExposure;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;

    /* --- 场景 / 相机 / 控制器 -------------------------------------------- */
    this.scene = options.scene ?? new THREE.Scene();
    this.scene.background = new THREE.Color(CAMPFIRE_LIGHTING.backgroundColor);
    this.scene.fog = new THREE.Fog(
      CAMPFIRE_LIGHTING.fogColor,
      CAMPFIRE_LIGHTING.fogNear,
      CAMPFIRE_LIGHTING.fogFar,
    );

    this.camera = new THREE.PerspectiveCamera(
      CAMPFIRE_CAMERA.fov,
      16 / 9,
      CAMPFIRE_CAMERA.near,
      CAMPFIRE_CAMERA.far,
    );
    this.camera.position.set(
      CAMPFIRE_CAMERA.position.x,
      CAMPFIRE_CAMERA.position.y,
      CAMPFIRE_CAMERA.position.z,
    );
    this.camera.lookAt(CAMPFIRE_CAMERA.target.x, CAMPFIRE_CAMERA.target.y, CAMPFIRE_CAMERA.target.z);

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.target.set(
      CAMPFIRE_CAMERA.target.x,
      CAMPFIRE_CAMERA.target.y,
      CAMPFIRE_CAMERA.target.z,
    );
    this.controls.enableDamping = true;
    this.controls.dampingFactor = CAMPFIRE_CAMERA.dampingFactor;
    this.controls.enablePan = false;
    this.controls.rotateSpeed = CAMPFIRE_CAMERA.rotateSpeed;
    this.controls.zoomSpeed = CAMPFIRE_CAMERA.zoomSpeed;
    this.controls.autoRotateSpeed = CAMPFIRE_CAMERA.autoRotateSpeed;
    this.controls.minPolarAngle = CAMPFIRE_CAMERA.minPolarAngle;
    this.controls.maxPolarAngle = CAMPFIRE_CAMERA.maxPolarAngle;
    this.controls.minDistance = CAMPFIRE_CAMERA.minDistance;
    this.controls.maxDistance = CAMPFIRE_CAMERA.maxDistance;
    this.controls.update();

    /* --- 月光 + 半球补光 ------------------------------------------------- */
    this.moon = new THREE.DirectionalLight(
      CAMPFIRE_LIGHTING.moonColor,
      CAMPFIRE_LIGHTING.moonIntensity,
    );
    this.moon.name = 'campfire-moon';
    this.moon.position.set(
      CAMPFIRE_LIGHTING.moonDirection.x,
      CAMPFIRE_LIGHTING.moonDirection.y,
      CAMPFIRE_LIGHTING.moonDirection.z,
    );
    this.moon.castShadow = true;
    this.moon.shadow.mapSize.set(
      CAMPFIRE_LIGHTING.shadowMapSize,
      CAMPFIRE_LIGHTING.shadowMapSize,
    );
    this.moon.shadow.camera.left = CAMPFIRE_LIGHTING.shadowCamera.left;
    this.moon.shadow.camera.right = CAMPFIRE_LIGHTING.shadowCamera.right;
    this.moon.shadow.camera.top = CAMPFIRE_LIGHTING.shadowCamera.top;
    this.moon.shadow.camera.bottom = CAMPFIRE_LIGHTING.shadowCamera.bottom;
    this.moon.shadow.camera.near = CAMPFIRE_LIGHTING.shadowCamera.near;
    this.moon.shadow.camera.far = CAMPFIRE_LIGHTING.shadowCamera.far;
    this.moon.shadow.bias = CAMPFIRE_LIGHTING.shadowBias;
    this.moon.shadow.normalBias = CAMPFIRE_LIGHTING.shadowNormalBias;
    this.scene.add(this.moon);
    this.scene.add(this.moon.target);

    this.hemi = new THREE.HemisphereLight(
      CAMPFIRE_LIGHTING.hemiSkyColor,
      CAMPFIRE_LIGHTING.hemiGroundColor,
      CAMPFIRE_LIGHTING.hemiIntensity,
    );
    this.hemi.name = 'campfire-hemi';
    this.scene.add(this.hemi);

    /* --- 篝火视觉模块 ---------------------------------------------------- */
    this.textures = createCampfireTextures();

    this.pit = createCampfirePit({ textures: this.textures });
    this.scene.add(this.pit.group);

    this.flame = createCampfireFlame({ baseY: CAMPFIRE.pitDepth * 0.8 });
    this.scene.add(this.flame.group);

    this.embers = createCampfireEmbers({
      textures: this.textures,
      pixelScale: this.computePixelScale(),
    });
    this.scene.add(this.embers.points);

    this.snowfield = createCampfireSnowfield({ textures: this.textures });
    this.scene.add(this.snowfield.group);

    this.pile = createCampPile({});
    this.pile.setStoredCount(options.initialStoredWood ?? 0);
    this.scene.add(this.pile.group);

    /* --- 音频接线 -------------------------------------------------------- */
    this.audio = options.audio;
    if (this.audio) {
      try {
        this.audio.playBgm(DEFAULT_CAMPFIRE_BGM, { fadeMs: CAMPFIRE_BGM_FADE_MS });
      } catch (error) {
        options.onError?.('audio', describeError(error));
      }
    }

    this.resize();
  }

  /* ------------------------------------------------------------------ */
  /* 对外接口                                                            */
  /* ------------------------------------------------------------------ */

  public get storedWoodCount(): number {
    return this.pile.storedCount;
  }

  public setStoredWoodCount(count: number): void {
    this.pile.setStoredCount(count);
  }

  public switchBgm(key: string, fadeMs: number = CAMPFIRE_BGM_FADE_MS): void {
    if (!this.audio) return;
    try {
      this.audio.crossfadeBgm(key, fadeMs);
    } catch {
      // 音频失败不应打断场景运行。
    }
  }

  public update(deltaSeconds: number): void {
    if (this.disposed) return;
    const delta = Math.min(0.1, Math.max(0, deltaSeconds));
    this.elapsed += delta;

    this.flame.update(this.elapsed);
    this.pit.update(this.elapsed);
    this.embers.update(this.elapsed);
    this.snowfield.update(this.elapsed);
    this.pile.update(this.elapsed);

    this.controls.update();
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
    // 火星是屏幕空间点精灵：视口高度变化后必须重算像素缩放，否则会糊成一片。
    this.embers.setPixelScale(this.computePixelScale());
  }

  /** 点精灵像素缩放：视口高度 / (2·tan(fov/2))。 */
  private computePixelScale(): number {
    const fovRadians = (this.camera.fov * Math.PI) / 180;
    const height = this.renderer.domElement.height || 540;
    return height / (2 * Math.tan(fovRadians / 2));
  }

  public audit(): CampfireAuditReport {
    const storedWood = this.pile.storedCount;
    const observed: CampfireObservations = {
      flameLayers: this.flame.layerCount,
      stoneCount: this.pit.stoneCount,
      logCount: this.pit.logCount,
      coalChunkCount: this.pit.coalChunkCount,
      emberCount: this.embers.count,
      snowfallCount: this.snowfield.snowfallCount,
      driftCount: this.snowfield.driftCount,
      storedWood,
      pileCount: this.pile.pileCount,
    };
    const expected = computeCampfireExpectations(storedWood);
    const issues = auditCampfire(observed, expected);

    return {
      ok: issues.length === 0,
      flameLayers: observed.flameLayers,
      expectedFlameLayers: expected.flameLayers,
      stoneCount: observed.stoneCount,
      logCount: observed.logCount,
      coalChunkCount: observed.coalChunkCount,
      emberCount: observed.emberCount,
      snowfallCount: observed.snowfallCount,
      driftCount: observed.driftCount,
      storedWood,
      pileCount: observed.pileCount,
      issues,
    };
  }

  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    this.controls.dispose();
    this.pile.dispose();
    this.snowfield.dispose();
    this.embers.dispose();
    this.flame.dispose();
    this.pit.dispose();
    this.textures.dispose();

    this.scene.clear();

    if (this.ownsRenderer) {
      this.renderer.dispose();
    }
  }
}

/** 把任意异常转成可读文本。 */
function describeError(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** 创建篝火营地主场景。 */
export function createCampfireScene(options: CampfireSceneOptions = {}): CampfireScene {
  return new CampfireSceneImpl(options);
}

export type { CampfireScene, CampfireSceneOptions, CampfireAuditReport };
