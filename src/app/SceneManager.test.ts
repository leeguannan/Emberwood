/**
 * 双场景总控端到端测试
 *
 * 覆盖用户要求的完整闭环：
 *   篝火 → 劈柴 → 产出成根 → 返回篝火备柴 +N → 添柴延寿 → 建造木屋 → 触发微信上报 / 分享
 * 并确认来回切换 5 次后场景节点与事件监听无泄漏。
 *
 * 真实场景在 Node 里跑不起来（需要真 WebGL 上下文），所以这里用**注入式假场景**：
 * 假场景内部仍然走**真的 HUD 布局与命中测试**（`computeCampHudLayout` /
 * `hitCampHudAction` / `hitCampSocialAction` / `computeChoppingHudLayout` /
 * `hitChoppingHudAction`），所以「按钮点得到、点得到就真的触发」这条链路是被测到的，
 * 而不是被测试替身绕过。
 */

import assert from 'node:assert/strict';
import test from 'node:test';

import * as THREE from 'three';

import type { AudioManager } from '../audio/AudioManager.ts';
import {
  addFuel,
  buildNextCabinStage,
  createCampState,
  reportSplit,
  setDivertToTimber,
  setZenMode,
  storeTimber,
  toCampStateBridge,
} from '../game/camp/campState.ts';
import type { CampState } from '../game/camp/types.ts';
import { buildCampHudModel } from '../scene/campfire/campHudBridge.ts';
import {
  computeCampHudLayout,
  computeChoppingHudLayout,
  hitCampHudAction,
  hitCampSocialAction,
  hitChoppingHudAction,
  mergeCampHudButtons,
} from '../scene/campfire/campHud.ts';
import type { CampHudAction, CampHudLayout, CampHudRect } from '../scene/campfire/campHud.ts';
import type {
  CampfireAuditReport,
  CampfireScene,
  CampfireSceneOptions,
  ChoppingScene,
  ChoppingSceneOptions,
} from '../scene/types.ts';
import type { SocialLayer } from '../wechat/index.ts';
import type { AdEntryDecision, AdEntryInput, AdRewardKind } from '../wechat/rewardedAd.ts';
import type { ShareCardModel, ShareResult } from '../wechat/share.ts';
import { SceneManager } from './SceneManager.ts';

/* -------------------------------------------------------------------------- */
/* 测试替身                                                                    */
/* -------------------------------------------------------------------------- */

/** 假画布：统计事件监听数量，用来断言场景切换不漏监听。 */
class FakeCanvas {
  public width = 1280;
  public height = 720;

  private readonly listeners = new Map<string, Set<(event: Event) => void>>();

  public addEventListener(type: string, listener: (event: Event) => void): void {
    const set = this.listeners.get(type) ?? new Set<(event: Event) => void>();
    set.add(listener);
    this.listeners.set(type, set);
  }

  public removeEventListener(type: string, listener: (event: Event) => void): void {
    this.listeners.get(type)?.delete(listener);
  }

  public getBoundingClientRect(): {
    readonly left: number;
    readonly top: number;
    readonly width: number;
    readonly height: number;
  } {
    return { left: 0, top: 0, width: this.width, height: this.height };
  }

  /** 当前挂着的监听总数。 */
  public listenerCount(): number {
    let total = 0;
    for (const set of this.listeners.values()) {
      total += set.size;
    }
    return total;
  }
}

/** 假 renderer：只记录被销毁了几次（共享 renderer 不该被场景切换销毁）。 */
interface FakeRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly disposals: { count: number };
}

function createFakeRenderer(canvas: FakeCanvas): FakeRenderer {
  const disposals = { count: 0 };
  const fake = {
    domElement: canvas,
    autoClear: true,
    setPixelRatio: (): void => {},
    setSize: (): void => {},
    clearDepth: (): void => {},
    render: (): void => {},
    dispose: (): void => {
      disposals.count += 1;
    },
  };
  return { renderer: fake as unknown as THREE.WebGLRenderer, disposals };
}

/** 假营地场景句柄。 */
interface FakeCampfire {
  readonly scene: CampfireScene;
  /** 当前的 HUD 布局（每次都按最新状态重算）。 */
  layout(): CampHudLayout;
  /** 落垛动画触发过的垛数。 */
  readonly pileDrops: number[];
}

/** 假劈柴场景句柄。 */
interface FakeChopping {
  readonly scene: ChoppingScene;
  /** 模拟劈出一根成根木柴。 */
  chopRoot(): void;
  /** 当前成根数量。 */
  roots(): number;
}

/** 全局探针：记录测试期间发生的一切。 */
interface FakeProbe {
  campfireCreated: number;
  campfireDisposed: number;
  choppingCreated: number;
  choppingDisposed: number;
  liveNodes: number;
  pileDrops: number[];
  sfx: string[];
  bgm: string[];
  reports: { readonly bestSec: number; readonly splits: number }[];
  shares: ShareCardModel[];
  adWatches: AdRewardKind[];
  rankOpens: number;
  purityChecks: number;
  purityViolations: string[];
  logs: string[];
  campfire: FakeCampfire | null;
  chopping: FakeChopping | null;
}

function createProbe(): FakeProbe {
  return {
    campfireCreated: 0,
    campfireDisposed: 0,
    choppingCreated: 0,
    choppingDisposed: 0,
    liveNodes: 0,
    pileDrops: [],
    sfx: [],
    bgm: [],
    reports: [],
    shares: [],
    adWatches: [],
    rankOpens: 0,
    purityChecks: 0,
    purityViolations: [],
    logs: [],
    campfire: null,
    chopping: null,
  };
}

/** 假营地场景工厂。 */
function createFakeCampfire(
  options: CampfireSceneOptions,
  probe: FakeProbe,
  canvas: FakeCanvas,
): FakeCampfire {
  const state = options.camp as CampState;
  const scene = new THREE.Scene();
  const root = new THREE.Object3D();
  root.name = 'fake-campfire-root';
  scene.add(root);
  probe.campfireCreated += 1;
  probe.liveNodes += 1;

  let lastStored = state.woodStack;
  const pileDrops: number[] = [];

  // 真实场景会在 renderer.domElement 上挂 pointerdown；这里照做，用来测泄漏。
  const onPointerDown = (): void => {};
  canvas.addEventListener('pointerdown', onPointerDown);

  const layout = (): CampHudLayout =>
    computeCampHudLayout(
      { width: canvas.width, height: canvas.height, safeTop: options.safeTop ?? 0 },
      options.social?.getSocialHud() ?? null,
    );

  const applyHudAction = (action: CampHudAction): void => {
    switch (action) {
      case 'addFuel':
        addFuel(state);
        break;
      case 'storeTimber':
        storeTimber(state);
        break;
      case 'buildCabin':
        buildNextCabinStage(state);
        break;
      case 'toggleZen':
        setZenMode(state, !state.zenMode);
        break;
      case 'toggleDivert':
        setDivertToTimber(state, !state.divertToTimber);
        break;
      case 'goChopping':
        options.onGoChopping?.();
        break;
      default:
        break;
    }
  };

  const fake: CampfireScene = {
    scene,
    camera: new THREE.PerspectiveCamera(46, 16 / 9, 0.05, 180),
    renderer: options.renderer as THREE.WebGLRenderer,
    get storedWoodCount(): number {
      return lastStored;
    },
    setStoredWoodCount(count: number): void {
      lastStored = count;
    },
    camp: toCampStateBridge(state),
    campState: state,
    get cabinStage(): number {
      return state.cabinStage;
    },
    buildNextCabinStage(): boolean {
      return buildNextCabinStage(state) !== null;
    },
    startBrew(): boolean {
      return false;
    },
    petFox(): boolean {
      return false;
    },
    setZenMode(enabled: boolean): void {
      setZenMode(state, enabled);
    },
    setDivertToTimber(enabled: boolean): void {
      setDivertToTimber(state, enabled);
    },
    handlePointerDown(x: number, y: number): boolean {
      const current = layout();
      const merged = mergeCampHudButtons(current, buildCampHudModel(state).buttons);
      const action = hitCampHudAction(merged, x, y);
      if (action !== null) {
        applyHudAction(action);
        return true;
      }
      const socialAction = hitCampSocialAction(current, x, y);
      if (socialAction !== null) {
        options.onSocialAction?.(socialAction);
        return true;
      }
      return false;
    },
    pickInteractiveAt(): null {
      return null;
    },
    switchBgm(key: string): void {
      probe.bgm.push(key);
    },
    update(): void {
      // 真实场景在这里检测柴垛变化并走逐根落垛动画。
      if (state.woodStack !== lastStored) {
        lastStored = state.woodStack;
        pileDrops.push(lastStored);
        probe.pileDrops.push(lastStored);
      }
    },
    resize(): void {},
    audit(): CampfireAuditReport {
      return {
        ok: true,
        flameLayers: 0,
        expectedFlameLayers: 0,
        stoneCount: 0,
        logCount: 0,
        coalChunkCount: 0,
        emberCount: 0,
        snowfallCount: 0,
        driftCount: 0,
        storedWood: lastStored,
        pileCount: 0,
        issues: [],
      };
    },
    dispose(): void {
      canvas.removeEventListener('pointerdown', onPointerDown);
      scene.clear();
      probe.campfireDisposed += 1;
      probe.liveNodes -= 1;
    },
  };

  options.audio?.playBgm('bgm_snow_camp', { fadeMs: 400 });

  const handle: FakeCampfire = { scene: fake, layout, pileDrops };
  probe.campfire = handle;
  return handle;
}

/** 假劈柴场景工厂。 */
function createFakeChopping(
  options: ChoppingSceneOptions,
  probe: FakeProbe,
  canvas: FakeCanvas,
): FakeChopping {
  const state = options.camp as CampState;
  const scene = new THREE.Scene();
  const root = new THREE.Object3D();
  root.name = 'fake-chopping-root';
  scene.add(root);
  probe.choppingCreated += 1;
  probe.liveNodes += 1;

  let roots = 0;
  const onPointerMove = (): void => {};
  const onPointerDown = (): void => {};
  canvas.addEventListener('pointermove', onPointerMove);
  canvas.addEventListener('pointerdown', onPointerDown);

  const fake: ChoppingScene = {
    scene,
    camera: new THREE.PerspectiveCamera(38, 16 / 9, 0.05, 60),
    renderer: options.renderer as THREE.WebGLRenderer,
    phase: 'idle',
    pieces: [],
    lastCut: null,
    update(): void {},
    handlePointerDown(x: number, y: number): boolean {
      const layout = computeChoppingHudLayout({
        width: canvas.width,
        height: canvas.height,
        safeTop: options.safeTop ?? 0,
      });
      const action = hitChoppingHudAction(layout, x, y, true);
      if (action === 'returnToCamp') {
        options.onReturnToCamp?.(roots);
        return true;
      }
      return false;
    },
    resize(): void {},
    requestReturnToCamp(): void {
      options.onReturnToCamp?.(roots);
    },
    checkPurity(): readonly string[] {
      probe.purityChecks += 1;
      return probe.purityViolations;
    },
    dispose(): void {
      canvas.removeEventListener('pointermove', onPointerMove);
      canvas.removeEventListener('pointerdown', onPointerDown);
      scene.clear();
      probe.choppingDisposed += 1;
      probe.liveNodes -= 1;
    },
  };

  const handle: FakeChopping = {
    scene: fake,
    chopRoot(): void {
      roots += 1;
      reportSplit(state);
    },
    roots(): number {
      return roots;
    },
  };
  probe.chopping = handle;
  return handle;
}

/** 假社交层。 */
function createFakeSocial(
  probe: FakeProbe,
  onReward: (kind: AdRewardKind) => void,
): SocialLayer {
  let panelOpen = false;
  const layer = {
    isPanelAvailable: true,
    panel: {
      open(): boolean {
        panelOpen = true;
        probe.rankOpens += 1;
        return true;
      },
      close(): boolean {
        panelOpen = false;
        return true;
      },
      isBlocking(): boolean {
        return panelOpen;
      },
    },
    ad: {
      evaluate(input: AdEntryInput): AdEntryDecision {
        const visible = input.fireRatio <= 0.22;
        return {
          visible,
          kind: visible ? 'relight' : null,
          reason: visible ? 'visible' : 'fire-ok',
        };
      },
      watch(kind: AdRewardKind): Promise<boolean> {
        probe.adWatches.push(kind);
        onReward(kind);
        return Promise.resolve(true);
      },
    },
    share: {
      share(model: ShareCardModel): Promise<ShareResult> {
        probe.shares.push(model);
        return Promise.resolve({ ok: true, imageUrl: '' });
      },
    },
    report(bestSec: number, splits: number): Promise<void> {
      probe.reports.push({ bestSec, splits });
      return Promise.resolve();
    },
    render(): boolean {
      return false;
    },
    touchStart(): boolean {
      return false;
    },
    touchEnd(): boolean {
      return false;
    },
    resize(): void {},
    flush(): Promise<void> {
      return Promise.resolve();
    },
    dispose(): void {},
  };
  return layer as unknown as SocialLayer;
}

/** 假音频管理器。 */
function createFakeAudio(probe: FakeProbe): AudioManager {
  return {
    playBgm(key: string): void {
      probe.bgm.push(key);
    },
    crossfadeBgm(key: string): void {
      probe.bgm.push(key);
    },
    playSfx(key: string): boolean {
      probe.sfx.push(key);
      return true;
    },
    handleAppHide(): void {},
    handleAppShow(): void {},
  } as unknown as AudioManager;
}

/* -------------------------------------------------------------------------- */
/* 小工具                                                                      */
/* -------------------------------------------------------------------------- */

/** 矩形中心点。 */
function center(rect: CampHudRect): { readonly x: number; readonly y: number } {
  return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
}

/** 在 HUD 底部按钮行里找一颗按钮。 */
function findButton(layout: CampHudLayout, action: CampHudAction): CampHudRect {
  const button = layout.buttons.find((item) => item.action === action);
  assert.ok(button !== undefined, 'HUD 上应该能找到 ' + action + ' 按钮');
  assert.ok(button.enabled, action + ' 按钮应该是可用态');
  return button.rect;
}

/** 在左上角社交行里找一颗入口。 */
function findSocialButton(
  layout: CampHudLayout,
  action: 'openRank' | 'shareCard' | 'watchAd',
): CampHudRect {
  const button = layout.socialButtons.find((item) => item.action === action);
  assert.ok(button !== undefined, '社交行上应该能找到 ' + action + ' 入口');
  assert.ok(button.enabled, action + ' 入口应该是可用态');
  return button.rect;
}

/** 推进一个宏任务（等异步的分享 / 广告流程落地）。 */
function tick(): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, 0);
  });
}

/* -------------------------------------------------------------------------- */
/* 用例                                                                        */
/* -------------------------------------------------------------------------- */

test('总控全链路：篝火 → 劈柴 → 产出成根 → 回营备柴 +N → 添柴 → 建造木屋 → 上报分享', async () => {
  const probe = createProbe();
  const canvas = new FakeCanvas();
  const { renderer, disposals } = createFakeRenderer(canvas);
  const state = createCampState({
    fireRatio: 0.5,
    stamina: 80,
    woodStack: 3,
    timber: 100,
    cabinStage: 0,
  });

  let manager: SceneManager;
  const social = createFakeSocial(probe, (kind): void => {
    manager.handleAdReward(kind);
  });
  manager = new SceneManager({
    renderer,
    canvas: canvas as unknown as HTMLCanvasElement,
    state,
    social,
    audio: createFakeAudio(probe),
    viewport: { width: 1280, height: 720 },
    onLog: (message): void => {
      probe.logs.push(message);
    },
    createCampfire: (options): CampfireScene =>
      createFakeCampfire(options, probe, canvas).scene,
    createChopping: (options): ChoppingScene => createFakeChopping(options, probe, canvas).scene,
  });

  /* --- 1. 默认进篝火营地 --------------------------------------------- */
  manager.start();
  assert.equal(manager.current, 'campfire');
  assert.equal(probe.campfireCreated, 1);
  assert.ok(probe.bgm.includes('bgm_snow_camp'), '营地场景要起营地 BGM');

  /* --- 2. 点「去劈柴」 ------------------------------------------------ */
  const goRect = findButton(probe.campfire!.layout(), 'goChopping');
  const goPoint = center(goRect);
  probe.campfire!.scene.handlePointerDown(goPoint.x, goPoint.y);
  assert.equal(manager.current, 'campfire', '切换是淡变异步的，当帧还没换');
  manager.update(0.5);
  assert.equal(manager.current, 'chopping');
  assert.equal(probe.choppingCreated, 1);
  assert.equal(probe.campfireDisposed, 1, '旧场景要被销毁');
  assert.ok(probe.bgm.includes('bgm_snow_chop'), '进劈柴页要交叉淡变到林间环境音');
  assert.ok(probe.purityChecks >= 1, '进劈柴页要做纯净度校验');
  assert.equal(disposals.count, 0, '共享 renderer 不能被场景切换销毁');

  /* --- 3. 劈出 3 根 -------------------------------------------------- */
  probe.chopping!.chopRoot();
  probe.chopping!.chopRoot();
  probe.chopping!.chopRoot();
  assert.equal(probe.chopping!.roots(), 3);
  assert.equal(state.splits, 3);
  assert.equal(state.woodStack, 6, '成根的木柴要进备柴垛');

  /* --- 4. 点「带着木柴回篝火」 ---------------------------------------- */
  const choppingLayout = computeChoppingHudLayout({ width: 1280, height: 720, safeTop: 0 });
  const backPoint = center(choppingLayout.returnButton);
  manager.choppingScene!.handlePointerDown(backPoint.x, backPoint.y);
  manager.update(0.5);
  assert.equal(manager.current, 'campfire');
  assert.equal(state.woodStack, 6, '新劈的 3 根要带回营地的备柴垛');
  assert.equal(probe.choppingDisposed, 1);

  /* --- 5. 落垛动画 ---------------------------------------------------- */
  manager.update(0.1);
  assert.deepEqual(probe.pileDrops, [6], '柴垛变多要触发逐根落垛动画');
  assert.ok(probe.sfx.includes('log_drop'), '落垛要播音效');

  /* --- 6. 添柴延寿 --------------------------------------------------- */
  const fuelRect = findButton(probe.campfire!.layout(), 'addFuel');
  const fuelPoint = center(fuelRect);
  const fireBefore = state.fireRatio;
  const woodBefore = state.woodStack;
  probe.campfire!.scene.handlePointerDown(fuelPoint.x, fuelPoint.y);
  assert.equal(state.woodStack, woodBefore - 1, '添柴要消耗一根备柴');
  assert.ok(state.fireRatio > fireBefore, '添柴要抬火势（延寿）');

  /* --- 7. 建造木屋（三阶） -------------------------------------------- */
  for (let stage = 0; stage < 3; stage += 1) {
    const buildRect = findButton(probe.campfire!.layout(), 'buildCabin');
    const buildPoint = center(buildRect);
    probe.campfire!.scene.handlePointerDown(buildPoint.x, buildPoint.y);
  }
  assert.equal(state.cabinStage, 3, '三次建造要推到阶段 3（暖光北欧小木屋）');
  assert.equal(state.timber, 0, '建材要被扣光（12 + 28 + 60 = 100）');

  /* --- 8. 分享名片（阶段 3 自动带木屋主视觉文案） --------------------- */
  const shareRect = findSocialButton(probe.campfire!.layout(), 'shareCard');
  const sharePoint = center(shareRect);
  probe.campfire!.scene.handlePointerDown(sharePoint.x, sharePoint.y);
  await tick();
  assert.equal(probe.shares.length, 1, '点分享要真的拉起分享');
  assert.match(probe.shares[0]?.subtitle ?? '', /暖光北欧小木屋/);

  /* --- 9. 好友守夜榜 -------------------------------------------------- */
  const rankRect = findSocialButton(probe.campfire!.layout(), 'openRank');
  const rankPoint = center(rankRect);
  probe.campfire!.scene.handlePointerDown(rankPoint.x, rankPoint.y);
  assert.equal(probe.rankOpens, 1, '点好友榜要真的打开面板');

  /* --- 10. 微信上报 --------------------------------------------------- */
  assert.ok(probe.reports.length >= 1, '回营要上报守夜成绩');

  /* --- 11. 火势低位 → 看视频领松脂 ------------------------------------ */
  state.fireRatio = 0.1;
  const adRect = findSocialButton(probe.campfire!.layout(), 'watchAd');
  const adPoint = center(adRect);
  probe.campfire!.scene.handlePointerDown(adPoint.x, adPoint.y);
  await tick();
  assert.deepEqual(probe.adWatches, ['relight'], '火势低位要能拉起激励广告');
  assert.equal(state.rosin, 1, '看完视频要发松脂');
  assert.ok(state.fireRatio > 0.1, '发松脂要顺带补火');
});

test('火势充足时不出现激励广告入口', () => {
  const probe = createProbe();
  const canvas = new FakeCanvas();
  const { renderer } = createFakeRenderer(canvas);
  const state = createCampState({ fireRatio: 0.8, stamina: 90, woodStack: 5, timber: 0 });

  let manager: SceneManager;
  manager = new SceneManager({
    renderer,
    canvas: canvas as unknown as HTMLCanvasElement,
    state,
    social: createFakeSocial(probe, (kind): void => {
      manager.handleAdReward(kind);
    }),
    audio: createFakeAudio(probe),
    viewport: { width: 1280, height: 720 },
    createCampfire: (options): CampfireScene =>
      createFakeCampfire(options, probe, canvas).scene,
    createChopping: (options): ChoppingScene => createFakeChopping(options, probe, canvas).scene,
  });
  manager.start();

  const socialButtons = probe.campfire!.layout().socialButtons;
  assert.equal(
    socialButtons.find((item) => item.action === 'watchAd'),
    undefined,
    '火势充足时不该出现看视频入口',
  );
});

test('来回切换 5 次后场景节点与事件监听无泄漏', () => {
  const probe = createProbe();
  const canvas = new FakeCanvas();
  const { renderer, disposals } = createFakeRenderer(canvas);
  const state = createCampState({ fireRatio: 0.6, stamina: 80, woodStack: 2, timber: 0 });

  let manager: SceneManager;
  manager = new SceneManager({
    renderer,
    canvas: canvas as unknown as HTMLCanvasElement,
    state,
    social: createFakeSocial(probe, (kind): void => {
      manager.handleAdReward(kind);
    }),
    audio: createFakeAudio(probe),
    viewport: { width: 1280, height: 720 },
    createCampfire: (options): CampfireScene =>
      createFakeCampfire(options, probe, canvas).scene,
    createChopping: (options): ChoppingScene => createFakeChopping(options, probe, canvas).scene,
  });
  manager.start();

  const baselineListeners = canvas.listenerCount();
  const baselineNodes = probe.liveNodes;
  assert.ok(baselineListeners > 0, '场景本来就该在画布上挂监听');

  for (let round = 0; round < 5; round += 1) {
    manager.goChopping();
    manager.update(0.5);
    assert.equal(manager.current, 'chopping');
    manager.returnToCamp(0);
    manager.update(0.5);
    assert.equal(manager.current, 'campfire');
  }

  assert.equal(canvas.listenerCount(), baselineListeners, '来回切换后监听数不能涨');
  assert.equal(probe.liveNodes, baselineNodes, '来回切换后场景节点数不能涨');
  // 循环结束时停在营地场景，所以营地场景多出来的那一个还活着（当前场景），
  // 劈柴场景则必须成对创建与销毁。
  assert.equal(
    probe.campfireCreated - probe.campfireDisposed,
    1,
    '营地场景只允许剩当前这一个活着',
  );
  assert.equal(probe.choppingCreated, probe.choppingDisposed, '劈柴场景要成对创建与销毁');
  assert.equal(disposals.count, 0, '共享 renderer 不该被场景切换销毁');

  manager.dispose();
  assert.equal(canvas.listenerCount(), 0, '总控释放后要把画布监听摘干净');
});

test('劈柴场景纯净度违规要被记下来', () => {
  const probe = createProbe();
  probe.purityViolations = ['fake-campfire-flame'];
  const canvas = new FakeCanvas();
  const { renderer } = createFakeRenderer(canvas);
  const state = createCampState({ fireRatio: 0.6, stamina: 80, woodStack: 2, timber: 0 });

  let manager: SceneManager;
  manager = new SceneManager({
    renderer,
    canvas: canvas as unknown as HTMLCanvasElement,
    state,
    social: createFakeSocial(probe, (kind): void => {
      manager.handleAdReward(kind);
    }),
    audio: createFakeAudio(probe),
    viewport: { width: 1280, height: 720 },
    onLog: (message): void => {
      probe.logs.push(message);
    },
    createCampfire: (options): CampfireScene =>
      createFakeCampfire(options, probe, canvas).scene,
    createChopping: (options): ChoppingScene => createFakeChopping(options, probe, canvas).scene,
  });
  manager.start();

  manager.goChopping();
  manager.update(0.5);
  assert.equal(manager.current, 'chopping');
  assert.ok(
    probe.logs.some((line) => line.includes('纯净度')),
    '纯净度违规要被记进日志',
  );
});
