/**
 * Emberwood（燃薪）· 音频子系统数值常量
 *
 * 音频子系统的全部可调数值集中在此，避免散落在各模块里出现魔法数字。
 */

/** 音效并发池缺省上限（路）。 */
export const DEFAULT_MAX_SFX_CONCURRENCY = 6;

/**
 * 音效并发池硬上限（路）。
 *
 * 微信小游戏的 `InnerAudioContext` 实例数量敏感：实例过多会导致音频被系统回收，
 * 因此本项目的池子最多 6 路，调用方传入更大的值会被截断到这个上限。
 */
export const HARD_MAX_SFX_CONCURRENCY = 6;

/** BGM 交叉淡变缺省时长（ms）。 */
export const DEFAULT_BGM_FADE_MS = 400;

/** 内置调度器帧间隔（ms）。约等于 60fps。 */
export const DEFAULT_FRAME_INTERVAL_MS = 16;

/** BGM 轨道池上限：当前轨 + 一条备用轨，足以完成任意一次交叉淡变。 */
export const MAX_BGM_TRACKS = 2;
