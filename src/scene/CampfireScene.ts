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

import {
  advanceCampState,
  buildNextCabinStage as buildNextCabinStageInState,
  createCampState,
  petFox as petFoxInState,
  setDivertToTimber as setDivertToTimberInState,
  setZenMode as setZenModeInState,
  startBrew as startBrewInState,
  toCampStateBridge,
} from '../game/camp/campState.ts';
import type { BrewKind, CampState } from '../game/camp/types.ts';
import { CAMPFIRE, CAMPFIRE_CAMERA, CAMPFIRE_LIGHTING } from './config.ts';
import { resolveCampfireCameraFraming } from './cameraFraming.ts';
import { auditCampfire, computeCampfireExpectations, type CampfireObservations } from './campfire/audit.ts';
import { createCabinStructure, type CabinStructure } from './campfire/cabin.ts';
import { createCampPile, type CampPile } from './campfire/campPile.ts';
import { createCampfireEmbers, type CampfireEmbers } from './campfire/embers.ts';
import { createCampfireFlame, type CampfireFlame } from './campfire/flame.ts';
import { createCampfirePit, type CampfirePit } from './campfire/firePit.ts';
import { createHearthRig, type HearthRig } from './campfire/hearth.ts';
import { createSnowFox, type SnowFox } from './campfire/fox.ts';
import { createCampfireSnowfield, type CampfireSnowfield } from './campfire/snowfield.ts';
import { createCampfireTextures, type CampfireTextureSet } from './campfire/textures.ts';
import {
  computeCampHudLayout,
  hitCampHudAction,
  hitCampSocialAction,
  mergeCampHudButtons,
  paintCampHud,
  type CampHudAction,
  type CampHudLayout,
} from './campfire/campHud.ts';
import { buildCampHudModel } from './campfire/campHudBridge.ts';
import { createDomHudCanvas } from './campfire/campHudCanvas.ts';
import type {
  CampfireAuditReport,
  CampfireScene,
  CampfireSceneOptions,
  CampHudCanvas,
  CampHudCanvas2D,
  CampInteractAction,
  CampSocialAction,
  CampSocialHudSource,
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
  /** 「去劈柴」回调（宿主决定怎么换场景）。 */
  private readonly onGoChopping: (() => void) | undefined;
  /**
   * 社交入口来源（好友榜 / 分享 / 看广告）。
   *
   * 每帧读一次 `getSocialHud()`，所以「看视频领松脂」这类入口能随火势实时出现 / 消失。
   * 缺省 = 营地 HUD 上没有任何社交入口。
   */
  private readonly socialSource: CampSocialHudSource | null;
  /** 社交入口点击回调（上层 App 接去开面板 / 拉分享 / 拉广告）。 */
  private readonly onSocialAction: ((action: CampSocialAction) => void) | undefined;
  /** 营地玩法状态（与劈柴页共享同一实例）。 */
  private readonly campData: CampState;
  /** 营地状态只读桥（对外暴露给主画面 HUD 与劈柴页）。 */
  private readonly campBridge: CampfireScene['camp'];
  /** 木屋三阶建筑。 */
  private readonly cabin: CabinStructure;
  /** 围炉生活陈设（铁架吊壶 + 烤红薯）。 */
  private readonly hearth: HearthRig;
  /** 雪夜小雪狐访客。 */
  private readonly fox: SnowFox;
  /** 射线拾取器：点击吊壶 / 红薯 / 雪狐。 */
  private readonly raycaster = new THREE.Raycaster();
  /** 拾取用的归一化设备坐标。 */
  private readonly pointerNdc = new THREE.Vector2();
  /** HUD 绘制目标（宿主传入或浏览器自建）。 */
  private readonly hudCanvas: CampHudCanvas | null;
  /** HUD 2D 上下文（拿不到就不画）。 */
  private readonly hudContext: CampHudCanvas2D | null;
  /** 浏览器自建的覆盖画布（销毁时要摘掉）。 */
  private readonly hudOverlay: HTMLCanvasElement | null;
  /** HUD 布局（随视口尺寸变化重算）。 */
  private hudLayout: CampHudLayout | null = null;
  /** HUD 视口宽（CSS 像素）。 */
  private hudViewportWidth = 0;
  /** HUD 视口高（CSS 像素）。 */
  private hudViewportHeight = 0;
  /** HUD 画布的设备像素比（浏览器自建覆盖层时 > 1）。 */
  private hudPixelRatio = 1;
  /** 顶部安全区高度（刘海 / 胶囊）。 */
  private readonly hudSafeTop: number;
  /** 浏览器环境的 pointerdown 监听（dispose 时要摘掉）。 */
  private onPointerDown: ((event: Event) => void) | null = null;
  /** 用户手动操作轨道相机（拖拽 / 滚轮 / 触摸）时触发。 */
  private readonly handleCameraUserInput = (): void => {
    if (this.applyingCameraFraming) return;
    this.userMovedCamera = true;
  };
  /** 上一次同步到视觉模块的木屋阶段。 */
  private lastCabinStage = -1;
  /** 上一次同步到视觉模块的备柴数。 */
  private lastStoredWood = -1;
  /** 上一次同步到视觉模块的雪狐在场状态。 */
  private lastFoxPresent = false;
  /**
   * 用户是否已经手动操作过轨道相机。
   *
   * 一旦为 true，之后的 resize **不再回写**相机的 position / target / fov——
   * 否则用户刚摆好的构图会在每次视口变化（旋转设备、WeChat 的 onWindowResize、
   * 键盘弹出收起）时被拉回程序化机位。
   */
  private userMovedCamera = false;
  /** 程序化改相机时的护栏：避免自身的 update 被当成用户操作。 */
  private applyingCameraFraming = false;
  private elapsed = 0;
  private disposed = false;

  constructor(options: CampfireSceneOptions) {
    this.container = options.container ?? null;
    this.hudSafeTop = options.safeTop ?? 0;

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
    // `start` 只在真实的指针 / 滚轮 / 触摸输入时触发（OrbitControls 内部派发），
    // 程序化 `update()` 不会触发——用它区分「用户自己转了相机」与「我们改机位」。
    this.controls.addEventListener('start', this.handleCameraUserInput);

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

    this.pit = createCampfirePit({ textures: this.textures, barkMaps: this.textures.bark });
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

    this.pile = createCampPile({ barkMaps: this.textures.bark });
    this.scene.add(this.pile.group);

    /* --- 营地玩法状态 ---------------------------------------------------- */
    // 外部传入时用同一实例（劈柴页与主画面共享），否则自建一份。
    const initialWood = options.campState?.woodStack ?? options.initialStoredWood ?? 0;
    this.campData = options.camp ?? createCampState({ ...options.campState, woodStack: initialWood });
    if (options.camp !== undefined && options.campState !== undefined) {
      Object.assign(this.campData, options.campState);
    }
    this.campBridge = toCampStateBridge(this.campData);
    // 初始化载入已有存柴：直接落地，不播落入动画（否则整垛木柴悬在半空）。
    this.pile.setStoredCount(this.campData.woodStack, { immediate: true });
    this.lastStoredWood = this.campData.woodStack;

    /* --- 营地建筑与围炉生活 ---------------------------------------------- */
    this.cabin = createCabinStructure({
      initialStage: this.campData.cabinStage,
      barkMaps: this.textures.bark,
    });
    this.scene.add(this.cabin.group);

    this.hearth = createHearthRig({});
    this.scene.add(this.hearth.group);

    this.fox = createSnowFox({});
    this.fox.setVisible(false);
    this.scene.add(this.fox.group);

    /* --- 营地 HUD -------------------------------------------------------- */
    // 宿主传入优先（微信小游戏没有 DOM，传 wx.createCanvas() 的画布）；
    // 浏览器预览则在容器上叠一层 2D 画布（pointer-events: none，不挡轨道相机）。
    this.hudOverlay =
      options.enableHud === false ? null : this.createBrowserHudOverlay();
    this.hudCanvas =
      options.hudCanvas ?? (this.hudOverlay === null ? null : createDomHudCanvas(this.hudOverlay));
    this.hudContext = this.hudCanvas?.getContext('2d') ?? null;
    // 社交入口：来源与点击回调都由上层注入，缺省 = 营地里没有任何社交入口。
    this.socialSource = options.social ?? null;
    this.onSocialAction = options.onSocialAction;

    /* --- 指针接线（浏览器环境自动绑定） --------------------------------- */
    const domElement = this.renderer.domElement as HTMLCanvasElement;
    if (typeof domElement.addEventListener === 'function') {
      this.onPointerDown = (event: Event): void => {
        const pointer = event as PointerEvent;
        // 统一用「画布内相对坐标」（微信 onTouchStart 也是这个口径）。
        const rect =
          typeof domElement.getBoundingClientRect === 'function'
            ? domElement.getBoundingClientRect()
            : null;
        const left = rect ? rect.left : 0;
        const top = rect ? rect.top : 0;
        this.handlePointerDown(pointer.clientX - left, pointer.clientY - top);
      };
      domElement.addEventListener('pointerdown', this.onPointerDown);
    }

    /* --- 音频接线 -------------------------------------------------------- */
    this.audio = options.audio;
    this.onGoChopping = options.onGoChopping;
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

  public get camp(): CampfireScene['camp'] {
    return this.campBridge;
  }

  public get campState(): CampState {
    return this.campData;
  }

  public get cabinStage(): number {
    return this.campData.cabinStage;
  }

  public buildNextCabinStage(): boolean {
    return buildNextCabinStageInState(this.campData) !== null;
  }

  public startBrew(kind: BrewKind): boolean {
    return startBrewInState(this.campData, kind);
  }

  public petFox(): boolean {
    return petFoxInState(this.campData) !== null;
  }

  public setZenMode(enabled: boolean): void {
    setZenModeInState(this.campData, enabled);
  }

  public setDivertToTimber(enabled: boolean): void {
    setDivertToTimberInState(this.campData, enabled);
  }

  /**
   * 处理一次指针点击（坐标为画布左上角原点的 CSS 像素）。
   *
   * 浏览器里场景会自动挂 pointerdown 监听；微信小游戏没有 DOM，
   * 由接入层把触摸坐标转发到这里即可。
   *
   * 命中顺序：先底部 HUD 按钮（屏幕空间），再左上角社交入口，最后 3D 陈设（吊壶 / 红薯 / 雪狐）。
   */
  public handlePointerDown(x: number, y: number): boolean {
    if (this.disposed) return false;
    const hudAction = this.pickHudAction(x, y);
    if (hudAction !== null) {
      return this.runHudAction(hudAction);
    }
    // 社交入口：命中就把动作抛给上层，**不再**往下做 3D 拾取。
    const socialAction = this.pickSocialAction(x, y);
    if (socialAction !== null) {
      this.onSocialAction?.(socialAction);
      return true;
    }
    const action = this.pickInteractAction(x, y);
    if (action === null) return false;
    if (action === 'brew:tea') return this.startBrew('tea');
    if (action === 'brew:sweetPotato') return this.startBrew('sweetPotato');
    if (action === 'fox:pet') return this.petFox();
    return false;
  }

  /**
   * 查询某个点下压着哪个可交互陈设（吊壶 / 烤红薯 / 雪狐）。
   *
   * 宿主可以用它做「点这里会有反应」的提示光标，也可以用来做自动化验收：
   * 不用真的点击，先问清楚这个点能不能交互。
   */
  public pickInteractiveAt(x: number, y: number): CampInteractAction | null {
    if (this.disposed) return null;
    return this.pickInteractAction(x, y);
  }

  /** HUD 命中测试（屏幕空间）。 */
  private pickHudAction(x: number, y: number): CampHudAction | null {
    const layout = this.hudLayout;
    if (layout === null) return null;
    // 布局里的槽位不带玩法状态，必须先把模型的可用态合进去——
    // 否则禁用的按钮也会被命中，玩家点了没反应会以为卡住。
    const merged = mergeCampHudButtons(layout, buildCampHudModel(this.campData).buttons);
    return hitCampHudAction(merged, x, y);
  }

  /**
   * 社交入口命中测试（屏幕空间）。
   *
   * 社交行在**左上角**，和底部按钮行互不相交，所以这里直接用布局里的
   * `socialButtons` 命中即可；置灰的入口不命中（点了没反应会像卡住）。
   */
  private pickSocialAction(x: number, y: number): CampSocialAction | null {
    const layout = this.hudLayout;
    if (layout === null) return null;
    return hitCampSocialAction(layout, x, y);
  }

  /** 执行 HUD 按钮动作。 */
  private runHudAction(action: CampHudAction): boolean {
    switch (action) {
      case 'goChopping':
        // 去劈柴：营地页只抛事件，换场景由宿主决定。
        this.onGoChopping?.();
        return true;
      case 'addFuel':
        return this.campBridge.addFuel();
      case 'storeTimber':
        return this.campBridge.storeTimber();
      case 'buildCabin':
        return this.buildNextCabinStage();
      case 'brewTea':
        return this.startBrew('tea');
      case 'brewPotato':
        return this.startBrew('sweetPotato');
      case 'toggleZen':
        this.setZenMode(!this.campData.zenMode);
        return true;
      case 'toggleDivert':
        // 劈柴页只专注劈柴，木料分流开关挪到了营地页的按钮行。
        this.setDivertToTimber(!this.campData.divertToTimber);
        return true;
      case 'petFox':
        return this.petFox();
      default:
        return false;
    }
  }

  /** 射线拾取：返回命中的交互动作（未命中返回 null）。 */
  private pickInteractAction(x: number, y: number): CampInteractAction | null {
    const element = this.renderer.domElement as HTMLCanvasElement;
    const rect =
      typeof element.getBoundingClientRect === 'function'
        ? element.getBoundingClientRect()
        : null;
    const width = rect && rect.width > 0 ? rect.width : element.width || 1;
    const height = rect && rect.height > 0 ? rect.height : element.height || 1;

    this.pointerNdc.set((x / width) * 2 - 1, -(y / height) * 2 + 1);
    this.raycaster.setFromCamera(this.pointerNdc, this.camera);

    const targets: THREE.Object3D[] = [this.hearth.kettle, this.hearth.sweetPotato, this.fox.group];
    const hits = this.raycaster.intersectObjects(targets, true);
    for (const hit of hits) {
      const action = findInteractAction(hit.object);
      if (action !== null) return action;
    }
    return null;
  }

  public update(deltaSeconds: number): void {
    if (this.disposed) return;
    const delta = Math.min(0.1, Math.max(0, deltaSeconds));
    this.elapsed += delta;

    // 营地玩法状态推进：火在烧、体力在回（营地观火 1.5x）、烹煮在煮、雪狐可能会来。
    advanceCampState(this.campData, delta, { resting: true });

    // 火势驱动火焰：越弱越矮越暗，熄灭时整簇火焰不可见。
    this.flame.setIntensity(this.campData.fireRatio);
    this.flame.update(this.elapsed);
    this.pit.update(this.elapsed);
    // 火塘暖光随火势变暗（火灭后只剩炭床微光，不至于全黑）。
    this.pit.light.intensity *= 0.22 + 0.78 * this.campData.fireRatio;
    this.embers.update(this.elapsed);
    this.snowfield.update(this.elapsed);
    this.pile.update(this.elapsed);

    this.syncCampVisuals();

    // 营地陈设的自主动画（升阶入场、蒸汽、火焰轻摆、雪狐呼吸）由各自的
    // update 推进：不调用它们，建筑会永远埋在地下、雪狐会永远透明。
    this.cabin.update(delta);
    this.hearth.update(delta);
    this.fox.update(delta);

    this.paintCampHudFrame();

    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  /** 把营地状态同步到视觉模块（只在值变化时动手，避免每帧重建几何）。 */
  private syncCampVisuals(): void {
    if (this.lastCabinStage !== this.campData.cabinStage) {
      this.lastCabinStage = this.campData.cabinStage;
      this.cabin.setStage(this.lastCabinStage);
    }

    if (this.lastStoredWood !== this.campData.woodStack) {
      this.lastStoredWood = this.campData.woodStack;
      this.pile.setStoredCount(this.lastStoredWood);
    }

    const brew = this.campData.brew;
    const progress = brew !== null && brew.totalSec > 0 ? brew.elapsedSec / brew.totalSec : 0;
    this.hearth.setBrew(brew?.kind ?? null, progress);

    const foxPresent = this.campData.fox !== null && this.campData.fox.present;
    if (foxPresent !== this.lastFoxPresent) {
      this.lastFoxPresent = foxPresent;
      this.fox.setVisible(foxPresent);
    }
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
    // 竖屏取景：按新宽高比重算 fov / position / controls.target。
    // 用户手动 orbit 过之后这里会跳过（见 applyCameraFraming 的取舍说明）。
    this.applyCameraFraming(w, h);
    // 火星是屏幕空间点精灵：视口高度变化后必须重算像素缩放，否则会糊成一片。
    this.embers.setPixelScale(this.computePixelScale());

    // HUD 覆盖层：浏览器自建的画布按设备像素比放大，保证文字不发虚。
    if (this.hudOverlay !== null) {
      const ratio =
        typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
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

  /**
   * 按当前视口宽高比重算相机取景（竖屏自适应）。
   *
   * 取景来源：`resolveCampfireCameraFraming(aspect)`——
   * - 横屏（16:9）沿用 `CAMPFIRE_CAMERA` 的基准机位，与改动前**逐字段一致**；
   * - 窄画幅（手机竖屏）按 `CAMPFIRE_CAMERA.portrait` 拉远、偏移方位角、
   *   抬焦点、放宽视场，让火塘 / 备柴垛 / 篝火木屋 / 右侧吊壶同时入画。
   *
   * 取舍说明（用户 orbit 与 resize 的冲突）：
   * 设备旋转、WeChat 的 onWindowResize、键盘弹收起都会触发 resize。
   * 若这里无条件回写机位，用户刚手动摆好的构图会被**反复拉回**程序化机位，
   * 且看不出是为什么。所以：**用户一旦手动 orbit 过（OrbitControls 的 `start`
   * 事件 = 真实指针 / 滚轮 / 触摸输入），之后的 resize 只更新 `camera.aspect`
   * 与投影矩阵，不再动 position / target / fov**——宁可让取景不是竖屏最优，
   * 也不夺走用户对构图的控制权。aspect 更新是渲染正确性的硬要求，且只影响
   * 投影比例、不裁切内容，与「不夺走控制权」不冲突。
   */
  private applyCameraFraming(width: number, height: number): void {
    if (this.userMovedCamera) return;
    const framing = resolveCampfireCameraFraming(width / height);
    this.applyingCameraFraming = true;
    try {
      this.camera.fov = framing.fov;
      this.camera.position.set(framing.position.x, framing.position.y, framing.position.z);
      this.controls.target.set(framing.target.x, framing.target.y, framing.target.z);
      this.camera.updateProjectionMatrix();
      this.controls.update();
    } finally {
      this.applyingCameraFraming = false;
    }
  }

  /** 点精灵像素缩放：视口高度 / (2·tan(fov/2))。 */
  private computePixelScale(): number {
    const fovRadians = (this.camera.fov * Math.PI) / 180;
    const height = this.renderer.domElement.height || 540;
    return height / (2 * Math.tan(fovRadians / 2));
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

  /** 绘制一帧营地 HUD，并刷新命中用的布局。 */
  private paintCampHudFrame(): void {
    const ctx = this.hudContext;
    if (ctx === null) return;
    const width = this.hudViewportWidth;
    const height = this.hudViewportHeight;
    if (width <= 0 || height <= 0) return;

    // 社交入口**每帧**读一次：广告入口要随火势实时出现 / 消失。
    const social = this.socialSource?.getSocialHud() ?? null;
    const layout = computeCampHudLayout({ width, height, safeTop: this.hudSafeTop }, social);
    this.hudLayout = layout;

    // 清理用设备像素（此刻上下文是恒等变换）。
    const canvasWidth = this.hudCanvas?.width ?? width;
    const canvasHeight = this.hudCanvas?.height ?? height;
    ctx.clearRect(0, 0, canvasWidth, canvasHeight);

    ctx.save();
    try {
      const ratio = this.hudPixelRatio;
      if (ratio !== 1 && typeof ctx.scale === 'function') {
        ctx.scale(ratio, ratio);
      }
      paintCampHud(ctx, layout, buildCampHudModel(this.campData));
    } finally {
      ctx.restore();
    }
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

    if (this.onPointerDown !== null) {
      const domElement = this.renderer.domElement as HTMLCanvasElement;
      if (typeof domElement.removeEventListener === 'function') {
        domElement.removeEventListener('pointerdown', this.onPointerDown);
      }
      this.onPointerDown = null;
    }
    if (this.hudOverlay !== null) {
      this.hudOverlay.remove();
    }

    this.controls.removeEventListener('start', this.handleCameraUserInput);
    this.controls.dispose();
    this.cabin.dispose();
    this.hearth.dispose();
    this.fox.dispose();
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

/**
 * 沿父链向上找交互标记。
 *
 * 交互物（吊壶、红薯、雪狐）都带 `userData.interactive`；
 * 拾取命中的是子网格，所以要往上回溯到带标记的祖先。
 */
function findInteractAction(object: THREE.Object3D): CampInteractAction | null {
  let current: THREE.Object3D | null = object;
  while (current !== null) {
    const marker = current.userData['interactive'];
    if (typeof marker === 'string') {
      if (marker === 'brew:tea' || marker === 'brew:sweetPotato' || marker === 'fox:pet') {
        return marker;
      }
    }
    current = current.parent;
  }
  return null;
}

/** 创建篝火营地主场景。 */
export function createCampfireScene(options: CampfireSceneOptions = {}): CampfireScene {
  return new CampfireSceneImpl(options);
}

export type { CampfireScene, CampfireSceneOptions, CampfireAuditReport };
