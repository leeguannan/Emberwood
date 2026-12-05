/**
 * Emberwood（燃薪）· 音频资源清单
 *
 * 清单是「逻辑 key → 资源路径」的唯一真相：场景层只认 key，不关心文件在哪。
 *
 * 路径约定：
 * - BGM：`assets/audio/bgm/<key>.mp3`
 * - SFX：`assets/audio/sfx/<key>.mp3`
 *
 * 若改用 CDN 远程地址（例如 BGM 走 `https://.../bgm_snow_camp.mp3` 并用
 * `wx.downloadFile` 缓存到本地），只需替换本文件里的 `src`，无需改动调用方。
 */

import type { AudioManifest } from './types.ts';

/** 燃薪全部音频资源清单。 */
export const AUDIO_MANIFEST: AudioManifest = {
  bgm: [
    {
      // 篝火营地：温暖缓慢的北欧弦乐，营火旁安静休息时播放。
      key: 'bgm_snow_camp',
      src: 'assets/audio/bgm/bgm_snow_camp.mp3',
      volume: 0.62,
      loop: true,
    },
    {
      // 林间劈柴：轻快的木吉他韵律，砍柴时播放。
      key: 'bgm_snow_chop',
      src: 'assets/audio/bgm/bgm_snow_chop.mp3',
      volume: 0.55,
      loop: true,
    },
  ],
  sfx: [
    {
      // 斧头命中木桩。
      key: 'chop_hit',
      src: 'assets/audio/sfx/chop_hit.mp3',
      // 实测峰值 -0.8dBFS / RMS -10.8dBFS，是最响的一条，略微压低避免盖过其他音。
      volume: 0.75,
    },
    {
      // 木材沿纹理裂开。
      key: 'log_split',
      src: 'assets/audio/sfx/log_split.mp3',
      // 实测 RMS -22.6dBFS，略抬。
      volume: 0.9,
    },
    {
      // 劈好的柴落回地面。
      key: 'log_drop',
      src: 'assets/audio/sfx/log_drop.mp3',
      // 实测 RMS -25.9dBFS，偏轻，抬一档。
      volume: 0.95,
    },
    {
      // 火焰噼啪燃烧。
      key: 'fire_crackle',
      src: 'assets/audio/sfx/fire_crackle.mp3',
      // 稀疏脉冲音（RMS -32.4dBFS），靠 volume 补偿；峰值已归一化到 -1.3dBFS。
      volume: 0.8,
    },
    {
      // 添柴后火苗窜起。
      key: 'fire_rise',
      src: 'assets/audio/sfx/fire_rise.mp3',
      // 实测 RMS -15.8dBFS，稍抬即可。
      volume: 0.75,
    },
    {
      // 踩在雪上的脚步声。
      key: 'snow_step',
      src: 'assets/audio/sfx/snow_step.mp3',
      // 实测 RMS -21.0dBFS，略抬。
      volume: 0.75,
    },
    {
      // UI 点击反馈。
      key: 'ui_tap',
      src: 'assets/audio/sfx/ui_tap.mp3',
      // 实测 RMS -20.5dBFS，略抬。
      volume: 0.75,
    },
  ],
};
