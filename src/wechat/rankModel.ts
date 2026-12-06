/**
 * Emberwood（燃薪）· 好友守夜榜的纯逻辑
 *
 * 这里只做「数据 → 名次」的推导，不碰 wx、不碰 Canvas，因此：
 * - 开放数据域（子域）可以直接引用；
 * - `node:test` 里可以完整单测每一支分支（脏数据、并列名次、翻页边界）。
 *
 * 微信侧的数据形态是 `wx.getFriendCloudStorage` 的 `res.data`：
 * 每位好友带 `openid` / `nickname` / `avatarUrl` / `KVDataList`。
 * 但**好友数据是用户可控的**：昵称可能超长、KV 可能缺失、数值可能被改成
 * 非法字符串。所有入口一律先过 `parseRankEntries` 消毒，绝不信任原始字段。
 */

import {
  CLOUD_KEY_BEST_SEC,
  CLOUD_KEY_SPLITS,
  CLOUD_MAX_SECONDS,
  CLOUD_MAX_SPLITS,
  RANK_PAGE_SIZE,
} from './constants.ts';
import { readKvNumber, sanitizeSeconds, sanitizeSplits } from './cloudStorage.ts';
import type { WxKvData } from './platform.ts';

/* -------------------------------------------------------------------------- */
/* 条目                                                                        */
/* -------------------------------------------------------------------------- */

/** 榜单条目：解析 + 消毒后的好友成绩。 */
export interface RankEntry {
  /** 稳定身份（openid；缺失时退化为 `nickname#index`）。 */
  readonly id: string;
  /** 原始 openid（可能为空串）。 */
  readonly openid: string;
  /** 展示用昵称（已截断、已兜底）。 */
  readonly nickname: string;
  /** 头像地址（可能为空串）。 */
  readonly avatarUrl: string;
  /** 守夜最高时长（秒，已消毒）。 */
  readonly bestSec: number;
  /** 累计劈柴数（根，已消毒）。 */
  readonly splits: number;
}

/** 榜单条目 + 名次。 */
export interface RankedEntry extends RankEntry {
  /** 名次，从 1 开始；并列时共享同一个名次（1,1,3 式竞赛排名）。 */
  readonly rank: number;
  /** 是否与上一名并列。 */
  readonly tied: boolean;
}

/** 好友数据的宽松输入形态（微信回参 / 单测构造都能直接喂）。 */
export interface RawFriendData {
  readonly openid?: unknown;
  readonly nickname?: unknown;
  readonly avatarUrl?: unknown;
  readonly KVDataList?: readonly WxKvData[] | undefined;
}

/** 昵称最大展示字数。 */
export const NICKNAME_MAX_CHARS = 12;

/** 昵称缺失时的兜底名。 */
export const NICKNAME_FALLBACK = '无名守夜人';

/* -------------------------------------------------------------------------- */
/* 文本消毒                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 消毒昵称：去控制字符、折叠空白、截断到 `NICKNAME_MAX_CHARS`。
 *
 * 微信昵称可以含 emoji（代理对），截断时必须按码点而不是 UTF-16 单元，
 * 否则会把一个 emoji 劈成半个（渲染成方块）。
 */
export function sanitizeNickname(value: unknown): string {
  if (typeof value !== 'string') {
    return NICKNAME_FALLBACK;
  }
  // 控制字符**替换成空格**而不是删掉：换行 / 制表符本身就是词的边界，
  // 直接删会把「三」和「守夜」粘成「三守夜」，昵称就变了。
  const cleaned = value.replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
  if (cleaned.length === 0) {
    return NICKNAME_FALLBACK;
  }
  return truncateByCodePoint(cleaned, NICKNAME_MAX_CHARS);
}

/** 按码点截断（不会劈开 emoji / 代理对）。 */
export function truncateByCodePoint(text: string, maxCodePoints: number): string {
  if (maxCodePoints <= 0) {
    return '';
  }
  let count = 0;
  let index = 0;
  while (index < text.length && count < maxCodePoints) {
    const code = text.charCodeAt(index);
    const isHighSurrogate = code >= 0xd800 && code <= 0xdbff;
    index += isHighSurrogate && index + 1 < text.length ? 2 : 1;
    count += 1;
  }
  return text.slice(0, index);
}

/** 消毒头像地址：只接受 http(s)，其它（空串 / 非法值）返回空串。 */
export function sanitizeAvatarUrl(value: unknown): string {
  if (typeof value !== 'string' || value.length === 0) {
    return '';
  }
  if (!/^https?:\/\//i.test(value)) {
    return '';
  }
  return value;
}

/* -------------------------------------------------------------------------- */
/* 解析                                                                        */
/* -------------------------------------------------------------------------- */

/** 把一位好友的原始数据解析成榜单条目；数据完全非法时返回 null。 */
export function parseRankEntry(raw: RawFriendData | null | undefined, index: number): RankEntry | null {
  if (raw === null || raw === undefined || typeof raw !== 'object') {
    return null;
  }
  const bestSec = sanitizeSeconds(readKvNumber(raw.KVDataList, CLOUD_KEY_BEST_SEC));
  const splits = sanitizeSplits(readKvNumber(raw.KVDataList, CLOUD_KEY_SPLITS));
  const openid = typeof raw.openid === 'string' ? raw.openid : '';
  const nickname = sanitizeNickname(raw.nickname);
  const avatarUrl = sanitizeAvatarUrl(raw.avatarUrl);
  // 既没时长也没劈柴数：说明这人从未上报过，不该占用榜单名额。
  if (bestSec === 0 && splits === 0) {
    return null;
  }
  return {
    id: openid.length > 0 ? openid : `${nickname}#${index}`,
    openid,
    nickname,
    avatarUrl,
    bestSec: Math.min(bestSec, CLOUD_MAX_SECONDS),
    splits: Math.min(splits, CLOUD_MAX_SPLITS),
  };
}

/**
 * 解析整份好友数据。
 *
 * 顺带做三件微信侧必须做的事：
 * 1. 过滤从未上报的好友；
 * 2. 按 `id` 去重（同一好友可能因为分页 / 重复上报出现多次），成绩取更大者；
 * 3. 过滤掉远超上限的脏值（`sanitize` 已截断，这里只保证不再溢出）。
 */
export function parseRankEntries(
  rawList: readonly RawFriendData[] | null | undefined,
): readonly RankEntry[] {
  // 微信在未授权 / 未登录时可能直接给 null，别让上层每处都判空。
  if (rawList === null || rawList === undefined || rawList.length === 0) {
    return [];
  }
  const merged = new Map<string, RankEntry>();
  rawList.forEach((raw, index) => {
    const entry = parseRankEntry(raw, index);
    if (entry === null) {
      return;
    }
    const existing = merged.get(entry.id);
    if (existing === undefined) {
      merged.set(entry.id, entry);
      return;
    }
    merged.set(entry.id, {
      ...existing,
      bestSec: Math.max(existing.bestSec, entry.bestSec),
      splits: Math.max(existing.splits, entry.splits),
    });
  });
  return [...merged.values()];
}

/* -------------------------------------------------------------------------- */
/* 排序                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 排序：守夜时长降序 → 劈柴数降序 → 昵称升序（保证结果稳定、可复现）。
 *
 * 不用 `localeCompare`：开放数据域里没有稳定的 ICU 实现，不同机型排序会飘。
 * 这里用码点比较，只为「稳定」不为「符合语言习惯」。
 */
export function compareRankEntries(a: RankEntry, b: RankEntry): number {
  if (a.bestSec !== b.bestSec) {
    return b.bestSec - a.bestSec;
  }
  if (a.splits !== b.splits) {
    return b.splits - a.splits;
  }
  return a.nickname < b.nickname ? -1 : a.nickname > b.nickname ? 1 : 0;
}

/** 排序并打名次（竞赛排名：并列共享名次，后一名跳号）。 */
export function rankEntries(entries: readonly RankEntry[]): readonly RankedEntry[] {
  const sorted = [...entries].sort(compareRankEntries);
  const ranked: RankedEntry[] = [];
  for (let index = 0; index < sorted.length; index += 1) {
    const entry = sorted[index]!;
    const previous = index > 0 ? ranked[index - 1] : undefined;
    const tied =
      previous !== undefined &&
      previous.bestSec === entry.bestSec &&
      previous.splits === entry.splits;
    ranked.push({
      ...entry,
      rank: tied && previous !== undefined ? previous.rank : index + 1,
      tied,
    });
  }
  return ranked;
}

/* -------------------------------------------------------------------------- */
/* 分页                                                                        */
/* -------------------------------------------------------------------------- */

/** 分页结果。 */
export interface RankPage {
  /** 当前页条目。 */
  readonly entries: readonly RankedEntry[];
  /** 页码（0 基）。 */
  readonly pageIndex: number;
  /** 总页数（至少 1，空榜也会给一页空页）。 */
  readonly pageCount: number;
  /** 当前页起始名次（1 基；空页为 0）。 */
  readonly fromRank: number;
  /** 当前页结束名次（1 基；空页为 0）。 */
  readonly toRank: number;
  /** 总条目数。 */
  readonly total: number;
}

/** 计算总页数（空榜返回 1）。 */
export function pageCountOf(total: number, pageSize: number = RANK_PAGE_SIZE): number {
  const size = Math.max(1, Math.floor(pageSize));
  const count = Math.max(0, Math.floor(total));
  return Math.max(1, Math.ceil(count / size));
}

/**
 * 取一页。
 *
 * 越界页码会被夹到 `[0, pageCount - 1]`：翻页按钮连点、数据刷新后页数变少，
 * 都可能让调用方拿到过期页码，这里统一收口而不是让调用方各自判断。
 */
export function sliceRankPage(
  ranked: readonly RankedEntry[],
  pageIndex: number,
  pageSize: number = RANK_PAGE_SIZE,
): RankPage {
  const size = Math.max(1, Math.floor(pageSize));
  const total = ranked.length;
  const pageCount = pageCountOf(total, size);
  const clamped = clampPageIndex(pageIndex, pageCount);
  const start = clamped * size;
  const entries = ranked.slice(start, start + size);
  return {
    entries,
    pageIndex: clamped,
    pageCount,
    fromRank: total === 0 ? 0 : start + 1,
    toRank: total === 0 ? 0 : start + entries.length,
    total,
  };
}

/** 夹取页码到合法区间。 */
export function clampPageIndex(pageIndex: number, pageCount: number): number {
  const max = Math.max(0, pageCount - 1);
  if (!Number.isFinite(pageIndex)) {
    return 0;
  }
  return Math.min(Math.max(0, Math.floor(pageIndex)), max);
}

/**
 * 翻页：`delta` 为正向后、为负向前，到头/到尾返回原页码（配合禁用态样式）。
 *
 * 刻意**不循环**：榜单首尾回绕会让玩家以为数据在跳。
 */
export function stepPageIndex(
  pageIndex: number,
  delta: number,
  pageCount: number,
): { readonly pageIndex: number; readonly changed: boolean } {
  const current = clampPageIndex(pageIndex, pageCount);
  const next = clampPageIndex(current + Math.trunc(delta), pageCount);
  return { pageIndex: next, changed: next !== current };
}

/* -------------------------------------------------------------------------- */
/* 时长文案                                                                    */
/* -------------------------------------------------------------------------- */

/** 守夜时长文案（如「3 小时 07 分」「12 分 05 秒」）。 */
export function formatNightWatch(seconds: unknown): string {
  const total = sanitizeSeconds(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  if (hours > 0) {
    return `${hours} 小时 ${pad2(minutes)} 分`;
  }
  if (minutes > 0) {
    return `${minutes} 分 ${pad2(secs)} 秒`;
  }
  return `${secs} 秒`;
}

/** 分享用文案：`守夜 2 小时 41 分 · 劈柴 37 根`。 */
export function formatShareAchievement(seconds: unknown, splits: unknown): string {
  const watch = sanitizeSeconds(seconds);
  const count = sanitizeSplits(splits);
  return `守夜 ${formatNightWatch(watch)} · 劈柴 ${count} 根`;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/* -------------------------------------------------------------------------- */
/* 自身高亮                                                                    */
/* -------------------------------------------------------------------------- */

/** 自己那一条在榜内的位置（找不到返回 -1）。 */
export function indexOfSelf(ranked: readonly RankedEntry[], openid: string): number {
  if (openid.length === 0) {
    return -1;
  }
  return ranked.findIndex((entry) => entry.openid === openid);
}

/**
 * 名次徽章文案：前三名给奖牌序号，其余给数字。
 *
 * 前三名的视觉用 `RANK_MEDAL_COLORS`，文案仍然返回 `1/2/3`，
 * 避免开放域与主域对「奖牌」的理解分叉。
 */
export function rankBadgeText(rank: number): string {
  if (!Number.isFinite(rank) || rank <= 0) {
    return '-';
  }
  return String(Math.floor(rank));
}
