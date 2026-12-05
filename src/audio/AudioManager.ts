/**
 * Emberwood（燃薪）· 音频管理器
 *
 * 对外只暴露三个能力：
 * - BGM：单轨硬切 / 双轨交叉淡变 / 淡出停止；
 * - SFX：定长并发池，池满时抢占开始播放最早的一路；
 * - 生命周期：切后台暂停全部，回前台只恢复暂停前在播的音频。
 *
 * 关键设计：
 * - **所有时间都取自注入的 `AudioScheduler`**，因此 node:test 可以注入手动推进的
 *   假时钟，精确断言淡变曲线（进度、时长、终态）；
 * - **SFX 池不新建上下文来抢占**，而是 `stop()` 掉最老的一路后原地复用，
 *   保证 `wx.createInnerAudioContext()` 的实例总数恒定 ≤ 6；
 * - **淡变曲线是线性互补增益**：`oldGain + newGain ≡ 1`，
 *   实际音量 = 各自目标音量 × 增益，因此任一时刻两条轨的混合权重之和恒为 1。
 */

import {
  DEFAULT_BGM_FADE_MS,
  DEFAULT_MAX_SFX_CONCURRENCY,
  HARD_MAX_SFX_CONCURRENCY,
  MAX_BGM_TRACKS,
} from './constants.ts';
import { createIntervalScheduler } from './scheduler.ts';
import type {
  AudioContextFactory,
  AudioContextLike,
  AudioManifest,
  AudioScheduler,
  BgmTrackDefinition,
  SfxDefinition,
} from './types.ts';

/** 音频管理器构造参数。 */
export interface AudioManagerOptions {
  readonly manifest: AudioManifest;
  readonly createContext: AudioContextFactory;
  /** 缺省用基于 setInterval(16ms) / Date.now() 的内置调度器。 */
  readonly scheduler?: AudioScheduler;
  /** SFX 同时活跃的最大 InnerAudioContext 数量，缺省 6（硬上限 6，不得更高）。 */
  readonly maxSfxConcurrency?: number;
  /** BGM 交叉淡变时长（ms），缺省 400。 */
  readonly bgmFadeMs?: number;
  /** 出错回调。 */
  readonly onError?: (scope: 'bgm' | 'sfx', key: string, message: string) => void;
}

/** 一路 SFX 占用的槽位。 */
interface SfxSlot {
  readonly ctx: AudioContextLike;
  /** 当前播放的音效 key（未播放时为上一次的值，仅供排错）。 */
  key: string;
  /** 当前播放的目标音量。 */
  volume: number;
  /** 本路最近一次开始播放的时刻（调度器时间），用于抢占最老的一路。 */
  startedAt: number;
  /** 本路是否处于「正在播放」状态。 */
  playing: boolean;
  /** 播放代号：每次 play 递增，用于丢弃抢占前遗留的过期 ended 事件。 */
  playId: number;
}

/** 一路 BGM 轨道。 */
interface BgmTrack {
  readonly ctx: AudioContextLike;
  /** 轨道当前承载的曲目 key。 */
  key: string;
  /** 该曲目的目标音量。 */
  volume: number;
  /** 轨道是否正在播放。 */
  playing: boolean;
}

/** 暂停前的播放快照，用于「只恢复原本在播的音频」。 */
interface ResumeSnapshot {
  readonly bgm: boolean;
  readonly sfx: readonly SfxSlot[];
}

/** 交叉淡变某一时刻的增益分配。 */
export interface CrossfadeGains {
  /** 旧轨增益（1 → 0）。 */
  readonly oldGain: number;
  /** 新轨增益（0 → 1）。 */
  readonly newGain: number;
}

/**
 * 计算交叉淡变在进度 `progress`（0..1）上的增益分配。
 *
 * 线性互补：任一进度下 `oldGain + newGain === 1`，因此「旧轨归零」与「新轨到位」
 * 恰好同时发生，不会出现两轨同时响（叠加）或两轨同时哑（塌音）的缝隙。
 */
export function computeCrossfadeGains(progress: number): CrossfadeGains {
  const p = Math.min(1, Math.max(0, progress));
  return { oldGain: 1 - p, newGain: p };
}

/** 音频管理器。 */
export class AudioManager {
  private readonly manifest: AudioManifest;
  private readonly createContext: AudioContextFactory;
  private readonly scheduler: AudioScheduler;
  private readonly maxSfxConcurrency: number;
  private readonly bgmFadeMs: number;
  private readonly onError:
    | ((scope: 'bgm' | 'sfx', key: string, message: string) => void)
    | undefined;

  /** SFX 池：长度恒 ≤ maxSfxConcurrency。 */
  private readonly sfxSlots: SfxSlot[] = [];
  /** BGM 轨道池：长度恒 ≤ MAX_BGM_TRACKS。 */
  private readonly bgmTracks: BgmTrack[] = [];
  /** 当前主轨。 */
  private bgmCurrent: BgmTrack | null = null;
  /** 淡入中的新轨（非空说明正处于交叉淡变中）。 */
  private bgmIncoming: BgmTrack | null = null;
  /** 正在运行的淡变调度句柄。 */
  private fadeHandle: number | null = null;
  /** 各音效最近一次成功播放的时刻，用于 minRetriggerMs 判定。 */
  private readonly lastPlayedAt = new Map<string, number>();
  /** 暂停前的播放快照。 */
  private resumeSnapshot: ResumeSnapshot | null = null;
  /** 是否已释放。 */
  private disposed = false;

  constructor(options: AudioManagerOptions) {
    this.manifest = options.manifest;
    this.createContext = options.createContext;
    this.scheduler = options.scheduler ?? createIntervalScheduler();
    const requested = options.maxSfxConcurrency ?? DEFAULT_MAX_SFX_CONCURRENCY;
    this.maxSfxConcurrency = Math.max(1, Math.min(requested, HARD_MAX_SFX_CONCURRENCY));
    this.bgmFadeMs = Math.max(0, options.bgmFadeMs ?? DEFAULT_BGM_FADE_MS);
    this.onError = options.onError;
  }

  /** 当前正在播放的 BGM key；没有则返回 null。 */
  get currentBgmKey(): string | null {
    return this.bgmCurrent === null ? null : this.bgmCurrent.key;
  }

  /** 当前 BGM 是否正在播放。 */
  get isBgmPlaying(): boolean {
    return this.bgmCurrent !== null && this.bgmCurrent.playing;
  }

  /** 当前活跃的 SFX 实例数（恒 ≤ maxSfxConcurrency）。 */
  get activeSfxCount(): number {
    let count = 0;
    for (const slot of this.sfxSlots) {
      if (slot.playing) {
        count += 1;
      }
    }
    return count;
  }

  /** 播放指定 BGM；key 与当前相同则不重启。 */
  playBgm(key: string, options?: { readonly fadeMs?: number }): void {
    if (this.disposed) {
      return;
    }
    const definition = this.findBgm(key);
    if (definition === null) {
      this.reportError('bgm', key, '未知的 BGM key');
      return;
    }
    const fadeMs = options?.fadeMs;
    if (fadeMs !== undefined && fadeMs > 0) {
      this.crossfadeBgm(key, fadeMs);
      return;
    }
    if (this.bgmCurrent !== null && this.bgmCurrent.key === key && this.bgmCurrent.playing) {
      return;
    }
    this.cancelFade();
    this.discardIncomingTrack();
    const track = this.acquireBgmTrack();
    this.prepareBgmTrack(track, definition);
    this.bgmCurrent = track;
    track.ctx.volume = definition.volume;
    track.playing = true;
    track.ctx.play();
  }

  /** 交叉淡变到指定 BGM：旧轨淡出、新轨淡入，默认 400ms。 */
  crossfadeBgm(key: string, fadeMs?: number): void {
    if (this.disposed) {
      return;
    }
    const definition = this.findBgm(key);
    if (definition === null) {
      this.reportError('bgm', key, '未知的 BGM key');
      return;
    }
    if (this.bgmCurrent !== null && this.bgmCurrent.key === key && this.bgmIncoming === null) {
      return;
    }
    const duration = Math.max(0, fadeMs ?? this.bgmFadeMs);
    this.cancelFade();
    this.discardIncomingTrack();
    const outgoing = this.bgmCurrent;
    const incoming = this.acquireBgmTrack();
    this.prepareBgmTrack(incoming, definition);
    incoming.ctx.volume = 0;
    incoming.playing = true;
    // 淡变期间新轨必须已经在播，否则会出现「先淡入静音再出声」的迟滞。
    incoming.ctx.play();
    this.bgmIncoming = incoming;
    this.startFade(outgoing, incoming, duration);
  }

  /** 淡出并停止 BGM。 */
  stopBgm(fadeMs?: number): void {
    if (this.disposed) {
      return;
    }
    const current = this.bgmCurrent;
    if (current === null) {
      return;
    }
    const duration = Math.max(0, fadeMs ?? this.bgmFadeMs);
    this.cancelFade();
    this.discardIncomingTrack();
    if (duration <= 0) {
      this.finishBgmStop(current);
      return;
    }
    const start = this.scheduler.now();
    this.fadeHandle = this.scheduler.tick((elapsed) => {
      const progress = Math.min(1, Math.max(elapsed, this.scheduler.now() - start) / duration);
      current.ctx.volume = current.volume * (1 - progress);
      if (progress >= 1) {
        this.cancelFade();
        this.finishBgmStop(current);
      }
    });
  }

  /** 播放一次性音效；池满时抢占最老的一路。返回是否真的播放。 */
  playSfx(key: string, options?: { readonly volume?: number }): boolean {
    if (this.disposed) {
      return false;
    }
    const definition = this.findSfx(key);
    if (definition === null) {
      this.reportError('sfx', key, '未知的音效 key');
      return false;
    }
    const now = this.scheduler.now();
    if (!this.checkRetrigger(definition, now)) {
      return false;
    }
    const slot = this.acquireSfxSlot(now);
    if (slot === null) {
      return false;
    }
    const volume = options?.volume ?? definition.volume;
    slot.ctx.src = definition.src;
    slot.ctx.volume = volume;
    slot.key = key;
    slot.volume = volume;
    slot.startedAt = now;
    slot.playing = true;
    slot.playId += 1;
    this.bindSfxPlaybackEvents(slot, slot.playId);
    this.lastPlayedAt.set(key, now);
    slot.ctx.play();
    return true;
  }

  /** 暂停全部音频（切后台）。 */
  pauseAll(): void {
    if (this.disposed) {
      return;
    }
    if (this.resumeSnapshot === null) {
      const sfx: SfxSlot[] = [];
      for (const slot of this.sfxSlots) {
        if (slot.playing) {
          sfx.push(slot);
        }
      }
      this.resumeSnapshot = {
        bgm: this.bgmCurrent !== null && this.bgmCurrent.playing,
        sfx,
      };
    }
    if (this.bgmCurrent !== null && this.bgmCurrent.playing) {
      this.bgmCurrent.ctx.pause();
    }
    if (this.bgmIncoming !== null && this.bgmIncoming.playing) {
      this.bgmIncoming.ctx.pause();
    }
    for (const slot of this.sfxSlots) {
      if (slot.playing) {
        slot.ctx.pause();
      }
    }
  }

  /** 恢复全部音频（回前台）。 */
  resumeAll(): void {
    if (this.disposed) {
      return;
    }
    const snapshot = this.resumeSnapshot;
    this.resumeSnapshot = null;
    if (snapshot === null) {
      return;
    }
    if (snapshot.bgm && this.bgmCurrent !== null) {
      this.bgmCurrent.playing = true;
      this.bgmCurrent.ctx.play();
    }
    for (const slot of snapshot.sfx) {
      // 已经结束（playing=false）的音效不能被重新放出来。
      if (!slot.playing) {
        continue;
      }
      slot.ctx.play();
    }
  }

  /** 切后台回调（由宿主绑定 wx.onHide）。 */
  handleAppHide(): void {
    this.pauseAll();
  }

  /** 回前台回调（由宿主绑定 wx.onShow）。 */
  handleAppShow(): void {
    this.resumeAll();
  }

  /** 释放所有上下文与调度句柄。 */
  dispose(): void {
    if (this.disposed) {
      return;
    }
    this.disposed = true;
    this.cancelFade();
    for (const track of this.bgmTracks) {
      this.silenceAndDestroy(track.ctx);
      track.playing = false;
    }
    for (const slot of this.sfxSlots) {
      this.silenceAndDestroy(slot.ctx);
      slot.playing = false;
    }
    this.bgmTracks.length = 0;
    this.sfxSlots.length = 0;
    this.bgmCurrent = null;
    this.bgmIncoming = null;
    this.resumeSnapshot = null;
    this.lastPlayedAt.clear();
  }

  /* ------------------------------------------------------------------ */
  /* 内部：BGM                                                            */
  /* ------------------------------------------------------------------ */

  private findBgm(key: string): BgmTrackDefinition | null {
    for (const definition of this.manifest.bgm) {
      if (definition.key === key) {
        return definition;
      }
    }
    return null;
  }

  /** 取一条可用的 BGM 轨道：优先复用空闲轨，否则新建（池上限 MAX_BGM_TRACKS）。 */
  private acquireBgmTrack(): BgmTrack {
    for (const track of this.bgmTracks) {
      if (track !== this.bgmCurrent && track !== this.bgmIncoming) {
        return track;
      }
    }
    if (this.bgmTracks.length < MAX_BGM_TRACKS) {
      const track: BgmTrack = {
        ctx: this.createContextSafely(),
        key: '',
        volume: 0,
        playing: false,
      };
      this.bgmTracks.push(track);
      this.bindBgmEvents(track);
      return track;
    }
    // 池已满且没有空闲轨：复用当前轨（极端并发场景，交叉淡变会被打断）。
    const fallback = this.bgmTracks[0];
    if (fallback === undefined) {
      throw new Error('BGM 轨道池不可用');
    }
    return fallback;
  }

  /** 把轨道装载为指定曲目（改 src / loop），不触碰播放状态。 */
  private prepareBgmTrack(track: BgmTrack, definition: BgmTrackDefinition): void {
    track.ctx.src = definition.src;
    track.ctx.loop = definition.loop;
    track.key = definition.key;
    track.volume = definition.volume;
  }

  private bindBgmEvents(track: BgmTrack): void {
    track.ctx.onError((error) => {
      this.reportError('bgm', track.key, error.errMsg);
      track.playing = false;
      // 自愈：出错后清空当前轨状态，下次 playBgm 仍可重新起播。
      if (this.bgmCurrent === track) {
        this.bgmCurrent = null;
      }
      if (this.bgmIncoming === track) {
        this.bgmIncoming = null;
      }
    });
  }

  /** 结束交叉淡变：旧轨归零并停止，新轨成为当前轨。 */
  private finishFade(outgoing: BgmTrack | null, incoming: BgmTrack): void {
    if (outgoing !== null) {
      outgoing.ctx.volume = 0;
      outgoing.playing = false;
      outgoing.ctx.stop();
    }
    incoming.ctx.volume = incoming.volume;
    incoming.playing = true;
    this.bgmCurrent = incoming;
    this.bgmIncoming = null;
  }

  private finishBgmStop(current: BgmTrack): void {
    current.ctx.volume = 0;
    current.playing = false;
    current.ctx.stop();
    if (this.bgmCurrent === current) {
      this.bgmCurrent = null;
    }
  }

  /** 丢弃正在淡入但尚未成为主轨的轨道。 */
  private discardIncomingTrack(): void {
    const incoming = this.bgmIncoming;
    if (incoming === null) {
      return;
    }
    incoming.ctx.volume = 0;
    incoming.playing = false;
    incoming.ctx.stop();
    this.bgmIncoming = null;
  }

  /**
   * 启动交叉淡变。
   *
   * 进度由调度器给出的 `elapsedMs` 决定，曲线严格线性：
   * 旧轨音量 = 旧轨目标 × (1 - p)，新轨音量 = 新轨目标 × p，
   * 且旧轨目标 × (1 - p) + 新轨目标 × p 的**混合权重**之和恒为 1。
   */
  private startFade(outgoing: BgmTrack | null, incoming: BgmTrack, durationMs: number): void {
    if (durationMs <= 0) {
      this.finishFade(outgoing, incoming);
      return;
    }
    const start = this.scheduler.now();
    this.fadeHandle = this.scheduler.tick((elapsed) => {
      const effective = Math.max(elapsed, this.scheduler.now() - start);
      const progress = Math.min(1, effective / durationMs);
      const gains = computeCrossfadeGains(progress);
      if (outgoing !== null) {
        outgoing.ctx.volume = outgoing.volume * gains.oldGain;
      }
      incoming.ctx.volume = incoming.volume * gains.newGain;
      if (progress >= 1) {
        this.cancelFade();
        this.finishFade(outgoing, incoming);
      }
    });
  }

  private cancelFade(): void {
    if (this.fadeHandle === null) {
      return;
    }
    this.scheduler.cancel(this.fadeHandle);
    this.fadeHandle = null;
  }

  /* ------------------------------------------------------------------ */
  /* 内部：SFX                                                            */
  /* ------------------------------------------------------------------ */

  private findSfx(key: string): SfxDefinition | null {
    for (const definition of this.manifest.sfx) {
      if (definition.key === key) {
        return definition;
      }
    }
    return null;
  }

  /** minRetriggerMs 判定：距上次成功播放太近则拒绝本次触发。 */
  private checkRetrigger(definition: SfxDefinition, now: number): boolean {
    const minGap = definition.minRetriggerMs ?? 0;
    if (minGap <= 0) {
      return true;
    }
    const last = this.lastPlayedAt.get(definition.key);
    if (last === undefined) {
      return true;
    }
    return now - last >= minGap;
  }

  /**
   * 取得一个 SFX 槽位。
   *
   * - 有空闲槽 → 复用；
   * - 池未满 → 新建（实例总数因此恒 ≤ maxSfxConcurrency）；
   * - 池满 → 抢占「开始播放最早」的一路：先 `stop()` 再原地复用，
   *   **不会**额外创建上下文。
   */
  private acquireSfxSlot(now: number): SfxSlot | null {
    for (const slot of this.sfxSlots) {
      if (!slot.playing) {
        return slot;
      }
    }
    if (this.sfxSlots.length < this.maxSfxConcurrency) {
      const slot: SfxSlot = {
        ctx: this.createContextSafely(),
        key: '',
        volume: 0,
        startedAt: now,
        playing: false,
        playId: 0,
      };
      this.sfxSlots.push(slot);
      return slot;
    }
    let oldest = this.sfxSlots[0];
    if (oldest === undefined) {
      return null;
    }
    for (const slot of this.sfxSlots) {
      if (slot.startedAt < oldest.startedAt) {
        oldest = slot;
      }
    }
    oldest.playing = false;
    oldest.ctx.stop();
    return oldest;
  }

  /**
   * 绑定本路播放事件。
   *
   * 每次播放都重新绑定回调，并用 `playId` 过滤掉抢占前遗留的过期 `ended` 事件，
   * 避免「旧音频结束」误把「新一轮播放」标记为已结束。
   */
  private bindSfxPlaybackEvents(slot: SfxSlot, playId: number): void {
    slot.ctx.onEnded(() => {
      if (slot.playId !== playId) {
        return;
      }
      slot.playing = false;
    });
    slot.ctx.onError((error) => {
      if (slot.playId !== playId) {
        return;
      }
      this.reportError('sfx', slot.key, error.errMsg);
      slot.playing = false;
    });
  }

  /* ------------------------------------------------------------------ */
  /* 内部：通用                                                            */
  /* ------------------------------------------------------------------ */

  private createContextSafely(): AudioContextLike {
    try {
      return this.createContext();
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      this.reportError('sfx', '', `音频上下文创建失败：${message}`);
      throw error;
    }
  }

  private silenceAndDestroy(ctx: AudioContextLike): void {
    try {
      ctx.stop();
    } catch {
      // 忽略：平台在已销毁的上下文上抛错属于正常情况。
    }
    try {
      ctx.destroy();
    } catch {
      // 同上。
    }
  }

  private reportError(scope: 'bgm' | 'sfx', key: string, message: string): void {
    const handler = this.onError;
    if (handler === undefined) {
      return;
    }
    try {
      handler(scope, key, message);
    } catch {
      // 用户回调抛错不能影响音频子系统自身的状态机。
    }
  }
}
