/**
 * Emberwood（燃薪）· 音频子系统类型契约
 *
 * 本文件只声明结构，不含任何运行时逻辑：
 * - `AudioContextLike` 屏蔽 `wx.createInnerAudioContext()` 与浏览器 `<audio>` 的差异；
 * - `AudioScheduler` 把「时间」抽象出来，使淡变曲线能在 node:test 里被假时钟精确驱动；
 * - `AudioManifest` 是资源清单契约，具体数据由 `manifest.ts` 提供。
 */

/** 音频上下文最小抽象：屏蔽 wx.createInnerAudioContext 与浏览器差异。 */
export interface AudioContextLike {
  src: string;
  loop: boolean;
  volume: number;
  currentTime: number;
  play(): void;
  pause(): void;
  stop(): void;
  destroy(): void;
  onPlay(listener: () => void): void;
  onPause(listener: () => void): void;
  onStop(listener: () => void): void;
  onEnded(listener: () => void): void;
  onCanplay(listener: () => void): void;
  onError(listener: (error: { readonly errMsg: string }) => void): void;
}

/** 创建音频上下文的工厂。 */
export type AudioContextFactory = () => AudioContextLike;

/** 调度器抽象：让淡变曲线可在 node:test 里被确定性驱动。 */
export interface AudioScheduler {
  /** 当前时刻（ms，单调递增）。 */
  now(): number;
  /** 注册逐帧回调，返回句柄。 */
  tick(callback: (elapsedMs: number) => void): number;
  /** 取消句柄。 */
  cancel(handle: number): void;
}

/** BGM 曲目定义。 */
export interface BgmTrackDefinition {
  readonly key: string;
  readonly src: string;
  readonly volume: number;
  readonly loop: boolean;
}

/** 音效定义。 */
export interface SfxDefinition {
  readonly key: string;
  readonly src: string;
  readonly volume: number;
  /** 同一音效的最小重触发间隔（ms），防止叠音刺耳。缺省 0。 */
  readonly minRetriggerMs?: number;
}

/** 音频资源清单。 */
export interface AudioManifest {
  readonly bgm: readonly BgmTrackDefinition[];
  readonly sfx: readonly SfxDefinition[];
}
