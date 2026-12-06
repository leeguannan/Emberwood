/**
 * Emberwood（燃薪）· 双场景总控
 *
 * 为什么要有这一层：
 * - 微信小游戏只有一块主屏 Canvas，`WebGLRenderer` 只能有一个。所以两个场景
 *   各自 `new THREE.Scene()`，但**共用同一个 renderer**；切换时销毁旧场景
 *   （renderer 保留）再挂新场景，而不是各自建 renderer。
 * - 两个场景的玩法状态是同一份 `CampState`：劈柴页劈出的木柴要带回营地的
 *   备柴垛，营地添柴的火势也要在劈柴页继续掉。
 * - 社交层（好友守夜榜 / 分享 / 看视频领松脂）挂在营地上，通过 HUD 社交入口
 *   触发；广告入口必须随火势实时出现与消失，所以入口状态是每帧算出来的。
 *
 * 转场用纯 WebGL 的黑幕实现（独立 scene + 正交相机 + 半透明黑片），
 * 不碰 DOM，微信端同样能用。
 */

import * as THREE from 'three';

import type { AudioManager } from '../audio/AudioManager.ts';
import { CABIN_STAGES } from '../game/camp/config.ts';
import { createCampState } from '../game/camp/campState.ts';
import type { CampState } from '../game/camp/types.ts';
import type {
  CampfireAudioBridge,
  CampfireScene,
  CampfireSceneOptions,
  CampHudCanvas,
  CampSocialAction,
  CampSocialHudButton,
  CampSocialHudSource,
  CampSocialHudState,
  ChoppingScene,
  ChoppingSceneOptions,
} from '../scene/types.ts';
import { createCampfireScene } from '../scene/CampfireScene.ts';
import { createChoppingScene } from '../scene/ChoppingScene.ts';
import type { SocialLayer } from '../wechat/index.ts';
import type { AdRewardKind } from '../wechat/rewardedAd.ts';
import type { ShareCardModel } from '../wechat/share.ts';

/* -------------------------------------------------------------------------- */
/* 常量                                                                        */
/* -------------------------------------------------------------------------- */

/** 场景种类。 */
export type SceneKind = 'campfire' | 'chopping';

/** 淡入淡出时长（秒）。 */
const FADE_SECONDS = 0.45;

/** 场景切换时的 BGM 交叉淡变时长（毫秒）。 */
const BGM_FADE_MS = 600;

/** 劈柴场景的环境音 key。 */
export const CHOPPING_BGM = 'bgm_snow_chop';

/** 看视频领松脂：发到的松脂数量。 */
const AD_ROSIN_REWARD = 1;

/** 看视频领松脂：顺带补的火（与 `useRosin` 的补火幅度同量级）。 */
const AD_RELIGHT_RATIO = 0.12;

/** 看视频领体力：恢复的体力。 */
const AD_STAMINA_REWARD = 30;

/* -------------------------------------------------------------------------- */
/* 类型                                                                        */
/* -------------------------------------------------------------------------- */

/** 营地场景工厂（单测可注入假场景，避免无 WebGL 环境跑不了）。 */
export type CampfireSceneFactory = (options: CampfireSceneOptions) => CampfireScene;

/** 劈柴场景工厂（单测可注入假场景）。 */
export type ChoppingSceneFactory = (options: ChoppingSceneOptions) => ChoppingScene;

/** 视口尺寸。 */
export interface SceneViewport {
  readonly width: number;
  readonly height: number;
  readonly pixelRatio?: number;
}

/** 总控入参。 */
export interface SceneManagerOptions {
  /** 全局唯一的 renderer（两个场景共用）。 */
  readonly renderer: THREE.WebGLRenderer;
  /** 主屏画布（两个场景共用同一个 renderer，所以也是同一个画布）。 */
  readonly canvas: HTMLCanvasElement;
  /** HUD 挂载容器（浏览器用；微信端传 null）。 */
  readonly container?: HTMLElement | null;
  /** 顶部安全区高度（微信胶囊区）。 */
  readonly safeTop?: number;
  /** HUD 2D 画布。 */
  readonly hudCanvas?: CampHudCanvas | null;
  /** 共享的唯一营地状态；缺省新建一份。 */
  readonly state?: CampState;
  /** 社交层（好友榜 / 分享 / 广告）。 */
  readonly social?: SocialLayer | null;
  /** 音频管理器。 */
  readonly audio?: AudioManager | null;
  /** 视口尺寸。 */
  readonly viewport?: SceneViewport | null;
  /** 日志回调。 */
  readonly onLog?: (message: string, detail?: unknown) => void;
  /** 营地场景工厂（缺省用真实实现）。 */
  readonly createCampfire?: CampfireSceneFactory;
  /** 劈柴场景工厂（缺省用真实实现）。 */
  readonly createChopping?: ChoppingSceneFactory;
}

/* -------------------------------------------------------------------------- */
/* 总控                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 篝火 ↔ 劈柴 双场景总控。
 *
 * 对外只暴露三件事：当前场景（`current`）、共享状态（`state`）、
 * 以及每帧推进（`update`）。场景内部细节一律由本类持有。
 */
export class SceneManager {
  /** 当前场景。 */
  private currentScene: SceneKind = 'campfire';

  /** 共享的唯一营地状态。 */
  public readonly state: CampState;

  /** 共享的唯一渲染器（两个场景共用）。 */
  private readonly renderer: THREE.WebGLRenderer;

  /** 主屏画布（与 renderer 的 domElement 是同一个）。 */
  private readonly canvas: HTMLCanvasElement;

  /** HUD 挂载容器。 */
  private readonly container: HTMLElement | null;

  /** 顶部安全区高度。 */
  private readonly safeTop: number;

  /** 初始视口。 */
  private readonly viewport: SceneViewport | null;

  /** HUD 2D 画布。 */
  private readonly hudCanvas: CampHudCanvas | null;

  /** 社交层。 */
  private readonly social: SocialLayer | null;

  /** 音频管理器。 */
  private readonly audio: AudioManager | null;

  /** 传给营地场景的音频桥。 */
  private readonly audioBridge: CampfireAudioBridge | null;

  /** 营地场景（未进入时为 null）。 */
  private campfire: CampfireScene | null = null;

  /** 劈柴场景（未进入时为 null）。 */
  private chopping: ChoppingScene | null = null;

  /** 场景工厂。 */
  private readonly createCampfire: CampfireSceneFactory;
  private readonly createChopping: ChoppingSceneFactory;

  /** 进劈柴前的柴垛 / 建材基线，回营时用来算「新劈回几根」。 */
  private baseWoodStack = 0;
  private baseTimber = 0;

  /** 待执行的场景替换（淡出到全黑的那一刻才真正换）。 */
  private pendingSwap: (() => void) | null = null;

  /** 待回营携带的木柴根数。 */
  private pendingRoots = 0;

  /** 黑幕当前不透明度（0 = 全透，1 = 全黑）。 */
  private fadeAlpha = 0;

  /** 黑幕目标不透明度。 */
  private fadeTarget = 0;

  /** 黑幕用的独立场景（叠在主场景之上渲染）。 */
  private readonly fadeScene = new THREE.Scene();

  /** 黑幕用的正交相机。 */
  private readonly fadeCamera = new THREE.OrthographicCamera(-1, 1, 1, -1, -1, 1);

  /** 黑幕材质。 */
  private readonly fadeMaterial = new THREE.MeshBasicMaterial({
    color: 0x000000,
    transparent: true,
    opacity: 0,
    depthTest: false,
    depthWrite: false,
  });

  /** 是否已释放。 */
  private disposed = false;

  /** 日志回调。 */
  private readonly onLog: (message: string, detail?: unknown) => void;

  /** 社交入口来源（每帧读，供 HUD 取用）。 */
  private readonly socialSource: CampSocialHudSource | null;

  constructor(options: SceneManagerOptions) {
    this.state = options.state ?? createCampState();
    this.renderer = options.renderer;
    this.canvas = options.canvas;
    this.container = options.container ?? null;
    this.safeTop = options.safeTop ?? 0;
    this.viewport = options.viewport ?? null;
    this.hudCanvas = options.hudCanvas ?? null;
    this.social = options.social ?? null;
    this.audio = options.audio ?? null;
    this.onLog =
      options.onLog ??
      ((message: string): void => {
        // 默认不打扰宿主；上层可以传 onLog 接自己的日志。
        void message;
      });

    const audio = this.audio;
    this.audioBridge =
      audio === null
        ? null
        : {
            playBgm: (key, playOptions) => {
              audio.playBgm(key, playOptions);
            },
            crossfadeBgm: (key, fadeMs) => {
              audio.crossfadeBgm(key, fadeMs);
            },
            playSfx: (key, sfxOptions) => {
              return audio.playSfx(key, sfxOptions);
            },
            handleAppHide: () => {
              audio.handleAppHide();
            },
            handleAppShow: () => {
              audio.handleAppShow();
            },
          };

    this.createCampfire = options.createCampfire ?? createCampfireScene;
    this.createChopping = options.createChopping ?? createChoppingScene;

    this.socialSource =
      this.social === null
        ? null
        : {
            getSocialHud: (): CampSocialHudState | null => this.buildSocialHud(),
          };

    // 黑幕：一张铺满屏幕的半透明黑片。
    const quad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.fadeMaterial);
    quad.frustumCulled = false;
    this.fadeScene.add(quad);

    // 社交浮层（好友守夜榜）会挡住 3D 交互，所以面板打开时要把点击截下来。
    this.attachSocialPointerGuard();
  }

  /* ---------------------------------------------------------------------- */
  /* 只读状态                                                                */
  /* ---------------------------------------------------------------------- */

  /** 当前场景。 */
  public get current(): SceneKind {
    return this.currentScene;
  }

  /** 营地场景（不在营地时为 null）。 */
  public get campfireScene(): CampfireScene | null {
    return this.campfire;
  }

  /** 劈柴场景（不在劈柴页时为 null）。 */
  public get choppingScene(): ChoppingScene | null {
    return this.chopping;
  }

  /* ---------------------------------------------------------------------- */
  /* 生命周期                                                                */
  /* ---------------------------------------------------------------------- */

  /** 建立营地场景（游戏入口）。 */
  public start(): void {
    if (this.disposed) return;
    if (this.campfire !== null) return;
    this.buildCampfire();
    if (this.viewport !== null) {
      this.resize(this.viewport.width, this.viewport.height, this.viewport.pixelRatio ?? 1);
    }
  }

  /** 每帧推进。 */
  public update(deltaSeconds: number): void {
    if (this.disposed) return;
    const dt = Number.isFinite(deltaSeconds) && deltaSeconds > 0 ? deltaSeconds : 0;
    this.advanceFade(dt);
    if (this.currentScene === 'campfire') {
      this.campfire?.update(dt);
    } else {
      this.chopping?.update(dt);
    }
    this.social?.render();
    this.renderFade();
  }

  /** 视口变化。 */
  public resize(width: number, height: number, pixelRatio?: number): void {
    if (this.disposed) return;
    const ratio = pixelRatio === undefined ? 1 : pixelRatio;
    this.campfire?.resize(width, height);
    this.chopping?.resize(width, height);
    this.social?.resize({ width, height, pixelRatio: ratio });
    this.renderer.setPixelRatio(ratio);
    this.renderer.setSize(width, height, false);
  }

  /** 前台隐藏（暂停音频）。 */
  public handleAppHide(): void {
    this.audioBridge?.handleAppHide();
  }

  /** 前台恢复。 */
  public handleAppShow(): void {
    this.audioBridge?.handleAppShow();
  }

  /**
   * 宿主输入转发（微信小游戏没有 DOM 事件，触摸要由宿主喂进来）。
   *
   * 好友守夜榜是全屏浮层：面板开着的时候点击归面板，不透到 3D 场景。
   */
  public handlePointerDown(x: number, y: number): void {
    if (this.disposed) return;
    const social = this.social;
    if (social !== null && social.panel.isBlocking()) {
      social.touchStart(x, y);
      social.touchEnd(x, y);
      return;
    }
    if (this.currentScene === 'campfire') {
      this.campfire?.handlePointerDown(x, y);
      return;
    }
    this.chopping?.handlePointerDown(x, y);
  }

  /** 释放全部资源（共享 renderer 由上层决定是否销毁）。 */
  public dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.detachSocialPointerGuard();
    this.disposeScenes();
    this.fadeScene.clear();
    this.fadeMaterial.dispose();
  }

  /* ---------------------------------------------------------------------- */
  /* 场景切换                                                                */
  /* ---------------------------------------------------------------------- */

  /** 去劈柴（营地 HUD「去劈柴」按钮）。 */
  public goChopping(): void {
    if (this.disposed) return;
    if (this.currentScene === 'chopping') return;
    if (this.pendingSwap !== null) return;
    this.pendingSwap = (): void => {
      this.swapToChopping();
    };
    this.fadeTarget = 1;
  }

  /** 回营地（劈柴页「带着木柴回篝火」按钮）。 */
  public returnToCamp(roots: number): void {
    if (this.disposed) return;
    if (this.currentScene !== 'chopping') return;
    if (this.pendingSwap !== null) return;
    this.pendingRoots = Number.isFinite(roots) && roots > 0 ? Math.floor(roots) : 0;
    this.pendingSwap = (): void => {
      this.swapToCampfire(this.pendingRoots);
    };
    this.fadeTarget = 1;
  }

  /* ---------------------------------------------------------------------- */
  /* 社交层                                                                  */
  /* ---------------------------------------------------------------------- */

  /**
   * 看视频领松脂的奖励到账。
   *
   * 「relight」发 1 份松脂并顺带补火；「stamina」恢复体力。
   */
  public handleAdReward(kind: AdRewardKind): void {
    if (kind === 'relight') {
      this.state.rosin += AD_ROSIN_REWARD;
      this.state.fireRatio = Math.min(1, this.state.fireRatio + AD_RELIGHT_RATIO);
      this.log('看视频领松脂：松脂 +1，火势回升', {
        rosin: this.state.rosin,
        fireRatio: this.state.fireRatio,
      });
      return;
    }
    this.state.stamina = Math.min(100, this.state.stamina + AD_STAMINA_REWARD);
    this.log('看视频领体力：体力 +' + AD_STAMINA_REWARD, { stamina: this.state.stamina });
  }

  /** 上报本次守夜成绩（回营与释放时各报一次）。 */
  public reportProgress(): void {
    const social = this.social;
    if (social === null) return;
    void social.report(Math.round(this.state.watchSec), this.state.splits);
  }

  /* ---------------------------------------------------------------------- */
  /* 内部实现                                                                */
  /* ---------------------------------------------------------------------- */

  /** 建营地场景。 */
  private buildCampfire(): void {
    const options: CampfireSceneOptions = {
      renderer: this.renderer,
      canvas: this.canvas,
      camp: this.state,
      safeTop: this.safeTop,
      social: this.socialSource,
      onGoChopping: (): void => {
        this.goChopping();
      },
      onSocialAction: (action): void => {
        this.handleSocialAction(action);
      },
      ...(this.container === null ? {} : { container: this.container }),
      ...(this.hudCanvas === null ? {} : { hudCanvas: this.hudCanvas }),
      ...(this.audioBridge === null ? {} : { audio: this.audioBridge }),
    };
    this.campfire = this.createCampfire(options);
    this.currentScene = 'campfire';
  }

  /** 切到劈柴场景。 */
  private swapToChopping(): void {
    this.disposeScenes();
    this.baseWoodStack = this.state.woodStack;
    this.baseTimber = this.state.timber;

    const options: ChoppingSceneOptions = {
      renderer: this.renderer,
      canvas: this.canvas,
      camp: this.state,
      safeTop: this.safeTop,
      onReturnToCamp: (roots): void => {
        this.returnToCamp(roots);
      },
      onPurityViolation: (violations): void => {
        this.log('劈柴场景纯净度校验未通过', violations);
      },
      ...(this.container === null ? {} : { container: this.container }),
      ...(this.hudCanvas === null ? {} : { hudCanvas: this.hudCanvas }),
    };
    this.chopping = this.createChopping(options);
    this.currentScene = 'chopping';

    // 纯净度：劈柴页不允许出现任何篝火节点 / 材质。
    const violations = this.chopping.checkPurity();
    if (violations.length > 0) {
      this.log('劈柴场景纯净度校验未通过', violations);
    }

    this.audio?.crossfadeBgm(CHOPPING_BGM, BGM_FADE_MS);
    this.log('进入劈柴场景');
  }

  /** 切回营地场景，并把新劈的木柴带回备柴垛。 */
  private swapToCampfire(roots: number): void {
    this.disposeScenes();

    const grownWood = Math.max(0, this.state.woodStack - this.baseWoodStack);
    const grownTimber = Math.max(0, this.state.timber - this.baseTimber);

    // 先把状态回退到进劈柴前：让营地场景按旧垛数建起来；
    // 建完再把新柴补回去 —— 场景检测到柴垛变多就会走逐根落垛动画。
    this.state.woodStack = this.baseWoodStack;
    this.state.timber = this.baseTimber;

    const options: CampfireSceneOptions = {
      renderer: this.renderer,
      canvas: this.canvas,
      camp: this.state,
      safeTop: this.safeTop,
      social: this.socialSource,
      onGoChopping: (): void => {
        this.goChopping();
      },
      onSocialAction: (action): void => {
        this.handleSocialAction(action);
      },
      ...(this.container === null ? {} : { container: this.container }),
      ...(this.hudCanvas === null ? {} : { hudCanvas: this.hudCanvas }),
      ...(this.audioBridge === null ? {} : { audio: this.audioBridge }),
    };
    this.campfire = this.createCampfire(options);
    this.currentScene = 'campfire';

    // 补回新劈的柴：营地场景下一帧会检测到柴垛变多 → 落垛动画。
    this.state.woodStack = this.baseWoodStack + grownWood;
    this.state.timber = this.baseTimber + grownTimber;

    if (grownWood > 0) {
      this.audio?.playSfx('log_drop');
    }

    this.reportProgress();
    this.log('回到营地，带回木柴 ' + roots + ' 根', {
      woodStack: this.state.woodStack,
      timber: this.state.timber,
    });
  }

  /** 销毁当前场景（renderer 保留）。 */
  private disposeScenes(): void {
    if (this.campfire !== null) {
      this.campfire.dispose();
      this.campfire = null;
    }
    if (this.chopping !== null) {
      this.chopping.dispose();
      this.chopping = null;
    }
  }

  /** 推进黑幕淡变；淡出到位的那一刻执行场景替换。 */
  private advanceFade(deltaSeconds: number): void {
    if (this.pendingSwap === null && this.fadeAlpha === this.fadeTarget) return;
    const step = deltaSeconds / FADE_SECONDS;
    if (this.fadeAlpha < this.fadeTarget) {
      this.fadeAlpha = Math.min(this.fadeTarget, this.fadeAlpha + step);
    } else if (this.fadeAlpha > this.fadeTarget) {
      this.fadeAlpha = Math.max(this.fadeTarget, this.fadeAlpha - step);
    }
    this.fadeMaterial.opacity = this.fadeAlpha;

    if (this.pendingSwap !== null && this.fadeAlpha >= 1) {
      const swap = this.pendingSwap;
      this.pendingSwap = null;
      swap();
      this.fadeTarget = 0;
    }
  }

  /** 把黑幕叠在主场景之上渲染。 */
  private renderFade(): void {
    if (this.fadeAlpha <= 0.001) return;
    const renderer = this.renderer;
    const previousAutoClear = renderer.autoClear;
    renderer.autoClear = false;
    renderer.clearDepth();
    renderer.render(this.fadeScene, this.fadeCamera);
    renderer.autoClear = previousAutoClear;
  }

  /* ---------------------------------------------------------------------- */
  /* 社交入口                                                                */
  /* ---------------------------------------------------------------------- */

  /** 每帧算一次社交入口状态（广告入口随火势实时出现 / 消失）。 */
  private buildSocialHud(): CampSocialHudState | null {
    const social = this.social;
    if (social === null) return null;

    const rank: CampSocialHudButton | null = social.isPanelAvailable
      ? { action: 'openRank', label: '好友守夜榜', enabled: true, accent: 'calm' }
      : null;
    const share: CampSocialHudButton = {
      action: 'shareCard',
      label: '分享名片',
      enabled: true,
      accent: 'calm',
    };

    const decision = social.ad.evaluate({
      fireRatio: this.state.fireRatio,
      stamina: this.state.stamina,
      woodStack: this.state.woodStack,
    });
    const ad: CampSocialHudButton | null =
      decision.visible && decision.kind !== null
        ? { action: 'watchAd', label: '看视频领松脂', enabled: true, accent: 'warm' }
        : null;

    return { rank, share, ad };
  }

  /** 社交入口点击分发。 */
  private handleSocialAction(action: CampSocialAction): void {
    const social = this.social;
    if (social === null) return;
    if (action === 'openRank') {
      const opened = social.panel.open();
      this.log(opened ? '打开好友守夜榜' : '好友守夜榜当前不可用');
      return;
    }
    if (action === 'shareCard') {
      void this.shareCard();
      return;
    }
    void this.watchAd();
  }

  /** 拉起分享名片。 */
  private async shareCard(): Promise<void> {
    const social = this.social;
    if (social === null) return;
    const subtitle = this.shareSubtitle();
    const model: ShareCardModel = {
      bestSec: Math.round(this.state.watchSec),
      splits: this.state.splits,
      stage: 'campfire',
      ...(subtitle === null ? {} : { subtitle }),
    };
    const result = await social.share.share(model);
    this.log(result.ok ? '分享名片已拉起' : '分享未完成：' + (result.reason ?? '未知原因'), result);
  }

  /** 阶段 3 木屋解锁后，名片自动带上木屋主视觉文案。 */
  private shareSubtitle(): string | null {
    const stage = this.state.cabinStage;
    if (stage < 1) return null;
    const def = CABIN_STAGES.find((item) => item.stage === stage);
    if (def === undefined) return null;
    return def.name + ' · 我的雪夜营地';
  }

  /** 拉起激励广告。 */
  private async watchAd(): Promise<void> {
    const social = this.social;
    if (social === null) return;
    const decision = social.ad.evaluate({
      fireRatio: this.state.fireRatio,
      stamina: this.state.stamina,
      woodStack: this.state.woodStack,
    });
    if (!decision.visible || decision.kind === null) {
      this.log('当前火势与体力都还撑得住，不需要看视频');
      return;
    }
    const rewarded = await social.ad.watch(decision.kind);
    this.log(rewarded ? '看视频完成' : '看视频未看完，没有发放奖励');
  }

  /* ---------------------------------------------------------------------- */
  /* 输入拦截                                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * 好友守夜榜面板是全屏浮层，打开时要把点击截下来，别穿透到 3D 场景。
   *
   * 监听挂在 canvas 上、且注册在场景之前 —— 场景自己也会在 canvas 上挂
   * pointerdown，按注册顺序总控先跑，能拦住。
   */
  private attachSocialPointerGuard(): void {
    const canvas = this.canvas as unknown as {
      addEventListener?: (type: string, listener: (event: Event) => void) => void;
      removeEventListener?: (type: string, listener: (event: Event) => void) => void;
    };
    if (typeof canvas.addEventListener !== 'function') return;
    canvas.addEventListener('pointerdown', this.handleSocialPointerDown);
  }

  /** 摘掉输入拦截。 */
  private detachSocialPointerGuard(): void {
    const canvas = this.canvas as unknown as {
      removeEventListener?: (type: string, listener: (event: Event) => void) => void;
    };
    if (typeof canvas.removeEventListener !== 'function') return;
    canvas.removeEventListener('pointerdown', this.handleSocialPointerDown);
  }

  /** 面板打开时把点击交给社交层，并阻止穿透。 */
  private readonly handleSocialPointerDown = (event: Event): void => {
    const social = this.social;
    if (social === null) return;
    if (!social.panel.isBlocking()) return;
    const point = this.toCanvasPoint(event);
    social.touchStart(point.x, point.y);
    social.touchEnd(point.x, point.y);
    const stoppable = event as Event & { stopImmediatePropagation?: () => void };
    if (typeof stoppable.stopImmediatePropagation === 'function') {
      stoppable.stopImmediatePropagation();
    }
  };

  /** 把事件坐标换算成画布内 CSS 像素。 */
  private toCanvasPoint(event: Event): { readonly x: number; readonly y: number } {
    const pointer = event as Event & { clientX?: number; clientY?: number };
    const canvas = this.canvas as unknown as {
      getBoundingClientRect?: () => { readonly left: number; readonly top: number };
    };
    const rect =
      typeof canvas.getBoundingClientRect === 'function' ? canvas.getBoundingClientRect() : null;
    const x = (pointer.clientX ?? 0) - (rect?.left ?? 0);
    const y = (pointer.clientY ?? 0) - (rect?.top ?? 0);
    return { x, y };
  }

  /** 日志。 */
  private log(message: string, detail?: unknown): void {
    this.onLog(message, detail);
  }
}
