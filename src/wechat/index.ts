/**
 * Emberwood（燃薪）· 微信社交与商业化适配层的统一出口
 *
 * 上层（场景 / 游戏循环）只应该 import 这个文件，不该直接摸 `wx.*`：
 *
 * ```ts
 * const social = createSocialLayer({ overlayCanvas, adUnitId, onReward });
 * social.report(bestSec, splits);              // 上报好友榜
 * social.panel.open();                         // 打开好友守夜榜
 * const entry = social.ad.evaluate(gameState);  // 该不该显示松脂入口
 * await social.ad.watch(kind);
 * await social.share.share({ bestSec, splits, stage: 'campfire' });
 * ```
 *
 * 四个子系统各自独立降级：非微信环境（Web 端 / 单测）里上报只落本地、
 * 面板打不开、广告入口恒不可见、分享直接返回失败。上层因此**不需要写任何环境判断**。
 */

import { AD_REWARD_COPY, createRewardedAdController } from './rewardedAd.ts';
import type {
  AdEntryDecision,
  AdEntryInput,
  AdRewardKind,
  RewardedAdController,
} from './rewardedAd.ts';
import { createCloudStorageReporter } from './cloudStorage.ts';
import type { CloudStorageReporter } from './cloudStorage.ts';
import { createRankPanel } from './rankPanel.ts';
import type { PanelCanvas2D, RankPanel } from './rankPanel.ts';
import { createShareService } from './share.ts';
import type { ShareService } from './share.ts';
import {
  createMemoryStorage,
  createPlatformRuntime,
  createSystemClock,
  createWechatStorage,
  detectWxApi,
  readViewport,
  tryCall,
} from './platform.ts';
import type { PlatformClock, PlatformRuntime, PlatformStorage, Viewport, WxApi } from './platform.ts';

export type { AdEntryDecision, AdEntryInput, AdRewardKind, RewardedAdController };
export type { CloudSnapshot, CloudStorageReporter, CloudUploadResult } from './cloudStorage.ts';
export type { PanelCanvas2D, RankPanel, RankPanelOptions, RankPanelState } from './rankPanel.ts';
export type { ShareCardModel, ShareResult, ShareService, ShareStage } from './share.ts';
export type { RankEntry, RankPage, RankedEntry } from './rankModel.ts';
export type { PlatformRuntime, Viewport } from './platform.ts';
export { AD_REWARD_COPY } from './rewardedAd.ts';
export { createOpenDataDomain } from './openDataDomain.ts';

/* -------------------------------------------------------------------------- */
/* 选项                                                                        */
/* -------------------------------------------------------------------------- */

/** 叠层画布：主域拿来贴 sharedCanvas 的那张 2D 画布。 */
export interface OverlayCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d'): PanelCanvas2D | null;
}

/** 社交层选项。 */
export interface SocialLayerOptions {
  /** 微信 API；省略则自动探测 `globalThis.wx`（非微信环境为 null）。 */
  readonly api?: WxApi | null;
  /** 视口；省略则从 systemInfo 读。 */
  readonly viewport?: Viewport;
  /** 激励视频广告位 id。 */
  readonly adUnitId?: string;
  /** 时钟（测试注入，默认系统时钟）。 */
  readonly clock?: PlatformClock;
  /** 存储（测试注入，默认 wx.setStorageSync / 非微信环境内存）。 */
  readonly storage?: PlatformStorage;
  /** 2D 叠层画布（把好友榜贴上来）。没有则好友榜不可用。 */
  readonly overlayCanvas?: OverlayCanvas | null;
  /** 发奖回调：只有通过 isEnded 校验才会被调用。 */
  readonly onReward: (kind: AdRewardKind) => void;
  /** 分享标题前缀（渠道标记）。 */
  readonly shareTitlePrefix?: string;
  /** 面板自行关闭（点 × / 点面板外）时通知上层。 */
  readonly onPanelClose?: () => void;
  readonly onLog?: (message: string, detail?: unknown) => void;
}

/** 社交层句柄。 */
export interface SocialLayer {
  readonly cloud: CloudStorageReporter;
  readonly panel: RankPanel;
  readonly ad: RewardedAdController;
  readonly share: ShareService;
  readonly platform: PlatformRuntime;
  /** 好友榜是否可用（叠层与开放域都在）。不可用时上层应置灰按钮。 */
  readonly isPanelAvailable: boolean;
  /**
   * 每帧调用：把好友榜贴到叠层上。
   *
   * 返回 `true` 表示这一帧被面板占用（上层应暂停劈柴输入）。
   */
  render(): boolean;
  /** 触控按下。返回 true 表示被面板吃掉。 */
  touchStart(x: number, y: number): boolean;
  /** 触控抬起。返回 true 表示被面板吃掉。 */
  touchEnd(x: number, y: number): boolean;
  /** 视口变化（旋屏 / 窗口尺寸）。 */
  resize(viewport: Viewport): void;
  /** 上报一次成绩（内部节流 + 只升不降）。 */
  report(bestSec: number, splits: number): Promise<void>;
  /** 切后台 / 退出前强制冲掉待上报数据。 */
  flush(): Promise<void>;
  dispose(): void;
}

/* -------------------------------------------------------------------------- */
/* 创建                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 创建社交层。
 *
 * 只依赖平台能力与几个回调，不从场景 / 渲染层取任何东西，
 * 因此 Web 预览、单测、微信端可以共用同一份装配代码。
 */
export function createSocialLayer(options: SocialLayerOptions): SocialLayer {
  const api = options.api === undefined ? detectWxApi() : options.api;
  const clock = options.clock ?? createSystemClock();
  const storage = options.storage ?? (api === null ? createMemoryStorage() : createWechatStorage(api));
  const viewport = options.viewport ?? readViewport(api);
  const log = options.onLog ?? ((): void => undefined);
  const platform = createPlatformRuntime({ api, clock, storage, viewport });

  const cloud = createCloudStorageReporter({
    api,
    clock,
    storage,
    onError: (scope, message) => {
      log(`${scope}: ${message}`);
    },
  });

  const overlayCanvas = options.overlayCanvas ?? null;
  const panel = createRankPanel({
    api,
    clock,
    canvas: overlayCanvas,
    viewport,
    pixelRatio: viewport.pixelRatio,
    ...(options.onPanelClose === undefined ? {} : { onClose: options.onPanelClose }),
    onLog: log,
  });

  const ad = createRewardedAdController({
    api,
    clock,
    storage,
    adUnitId: options.adUnitId ?? '',
    onGrant: options.onReward,
    onLog: log,
  });

  const share = createShareService({
    api,
    ...(options.shareTitlePrefix === undefined ? {} : { titlePrefix: options.shareTitlePrefix }),
    onLog: log,
  });

  // 好友榜要三个条件同时成立才可能真的打开：叠层画布、开放域实例、
  // 以及宿主提供 getOpenDataContext。少任何一样，上层都应当把按钮置灰，
  // 而不是让玩家点下去得到一张空弹窗。
  const openDataContext = api === null ? null : readOpenDataContext(api);

  return {
    cloud,
    panel,
    ad,
    share,
    platform,
    isPanelAvailable: openDataContext !== null && overlayCanvas !== null,
    render: () => panel.render(),
    touchStart(x, y) {
      if (!panel.isBlocking()) {
        return false;
      }
      panel.onTouchStart(x, y);
      return true;
    },
    touchEnd(x, y) {
      if (!panel.isBlocking()) {
        return false;
      }
      return panel.onTouchEnd(x, y);
    },
    resize(next) {
      panel.resize(next, next.pixelRatio);
    },
    async report(bestSec, splits) {
      const result = await cloud.report(bestSec, splits);
      if (!result.ok) {
        log('cloud report failed', result.reason);
      }
      // 顺带刷新右上角转发的文案，让玩家从菜单分享时也带着最新战绩。
      share.enableShareMenu({ bestSec, splits, stage: 'campfire' });
    },
    async flush() {
      const result = await cloud.flush();
      if (!result.ok) {
        log('cloud flush failed', result.reason);
      }
    },
    dispose() {
      panel.dispose();
      ad.dispose();
      share.dispose();
      cloud.dispose();
    },
  };
}

/* -------------------------------------------------------------------------- */
/* 能力探测                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 取一次开放域实例，只用来判定「好友榜是否可用」。
 *
 * `getOpenDataContext` 在基础库版本不够时可能缺失或抛错，两种都按不可用处理。
 */
function readOpenDataContext(candidate: WxApi): unknown | null {
  const getOpenDataContext = candidate.getOpenDataContext;
  if (getOpenDataContext === undefined) {
    return null;
  }
  return tryCall(() => getOpenDataContext.call(candidate) ?? null);
}

/* -------------------------------------------------------------------------- */
/* 便捷                                                                        */
/* -------------------------------------------------------------------------- */

/** 类型收窄：入口可见且带奖励类型时，上层才能放心取值。 */
export function shouldOfferReward(
  decision: AdEntryDecision,
): decision is AdEntryDecision & { readonly visible: true; readonly kind: AdRewardKind } {
  return decision.visible && decision.kind !== null;
}

/** 取入口文案。 */
export function rewardCopyOf(kind: AdRewardKind): {
  readonly label: string;
  readonly detail: string;
  readonly reward: string;
} {
  return AD_REWARD_COPY[kind];
}

/** 纯查询便捷入口（不想持有控制器时用）。 */
export function entryFor(controller: RewardedAdController, input: AdEntryInput): AdEntryDecision {
  return controller.evaluate(input);
}
