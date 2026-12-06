/**
 * Emberwood（燃薪）· 好友守夜榜数据模型单元测试
 *
 * 覆盖三件事：脏数据不能进榜、名次必须并列正确、文案格式稳定。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  NICKNAME_FALLBACK,
  compareRankEntries,
  formatNightWatch,
  formatShareAchievement,
  indexOfSelf,
  pageCountOf,
  parseRankEntries,
  parseRankEntry,
  rankBadgeText,
  rankEntries,
  sanitizeAvatarUrl,
  sanitizeNickname,
  sliceRankPage,
  clampPageIndex,
  stepPageIndex,
  truncateByCodePoint,
} from './rankModel.ts';
import type { RawFriendData } from './rankModel.ts';
import { RANK_PAGE_SIZE } from './constants.ts';

/* -------------------------------------------------------------------------- */
/* 测试数据                                                                    */
/* -------------------------------------------------------------------------- */

/** 造一条好友托管数据：值必须是字符串，与微信真实返回一致。 */
function friend(
  openid: string,
  bestSec: string,
  splits: string,
  nickname = `守夜人${openid}`,
  avatarUrl = 'https://thirdwx.qcloud.com/x.png',
): RawFriendData {
  return {
    openid,
    nickname,
    avatarUrl,
    KVDataList: [
      { key: 'ranxin_best_sec', value: bestSec },
      { key: 'ranxin_splits', value: splits },
    ],
  };
}

/* -------------------------------------------------------------------------- */
/* 昵称与头像消毒                                                              */
/* -------------------------------------------------------------------------- */

test('truncateByCodePoint：不劈开 emoji 代理对', () => {
  // 🔥 是单个码点、两个 UTF-16 单元；截 1 位应得到完整 emoji。
  assert.equal(truncateByCodePoint('🔥柴', 1), '🔥');
  assert.equal(truncateByCodePoint('🔥柴', 2), '🔥柴');
});

test('truncateByCodePoint：短于上限时原样返回', () => {
  assert.equal(truncateByCodePoint('守夜人', 12), '守夜人');
});

test('sanitizeNickname：空白 / 空串 / 纯控制字符回退为默认名', () => {
  assert.equal(sanitizeNickname('   '), NICKNAME_FALLBACK);
  assert.equal(sanitizeNickname(''), NICKNAME_FALLBACK);
  assert.equal(sanitizeNickname('\u0000\u0001'), NICKNAME_FALLBACK);
  assert.equal(sanitizeNickname(undefined), NICKNAME_FALLBACK);
  assert.equal(sanitizeNickname(null), NICKNAME_FALLBACK);
  assert.equal(sanitizeNickname(12345), NICKNAME_FALLBACK);
});

test('sanitizeNickname：折叠连续空白与换行（防止撑坏单行排版）', () => {
  assert.equal(sanitizeNickname('张  三\n守夜'), '张 三 守夜');
});

test('sanitizeNickname：超长按码点截断到 12', () => {
  const long = '一二三四五六七八九十十一十二十三';
  const sanitized = sanitizeNickname(long);
  assert.equal(Array.from(sanitized).length, 12);
});

test('sanitizeAvatarUrl：只接受 http(s)，其它一律空串', () => {
  assert.equal(sanitizeAvatarUrl('https://a/b.png'), 'https://a/b.png');
  assert.equal(sanitizeAvatarUrl('http://a/b.png'), 'http://a/b.png');
  assert.equal(sanitizeAvatarUrl('javascript:alert(1)'), '');
  assert.equal(sanitizeAvatarUrl('data:image/png;base64,AA'), '');
  assert.equal(sanitizeAvatarUrl(undefined), '');
});

/* -------------------------------------------------------------------------- */
/* 解析                                                                        */
/* -------------------------------------------------------------------------- */

test('parseRankEntry：未上报（时长与劈柴都是 0）的好友不入榜', () => {
  assert.equal(parseRankEntry(friend('a', '0', '0'), 0), null);
});

test('parseRankEntry：只上报了劈柴也算入榜（守夜 0 但劈柴有数）', () => {
  const entry = parseRankEntry(friend('a', '0', '37'), 0);
  assert.ok(entry !== null);
  assert.equal(entry.bestSec, 0);
  assert.equal(entry.splits, 37);
});

test('parseRankEntry：脏值被消毒为 0，全部归零后按未上报处理', () => {
  // NaN / 负数 / 非数字都消毒成 0；两项都为 0 等价于「从未上报」，不入榜。
  assert.equal(parseRankEntry(friend('a', 'abc', '-9'), 0), null);
  // 只坏了一项时仍然入榜，坏的那项算 0。
  const partial = parseRankEntry(friend('a', 'abc', '37'), 0);
  assert.ok(partial !== null);
  assert.equal(partial.bestSec, 0);
  assert.equal(partial.splits, 37);
});

test('parseRankEntry：缺 keyList 或非对象返回 null', () => {
  assert.equal(parseRankEntry(null, 0), null);
  assert.equal(parseRankEntry({ openid: 'a' }, 0), null);
});

test('parseRankEntries：同一玩家多条数据取最大值', () => {
  const list = [friend('a', '100', '5'), friend('a', '900', '3'), friend('b', '500', '50')];
  const entries = parseRankEntries(list);
  assert.equal(entries.length, 2);
  const a = entries.find((entry) => entry.openid === 'a');
  assert.ok(a !== undefined);
  assert.equal(a.bestSec, 900);
  assert.equal(a.splits, 5);
});

test('parseRankEntries：空 / 非法输入返回空数组', () => {
  assert.deepEqual(parseRankEntries(null), []);
  assert.deepEqual(parseRankEntries([]), []);
});

/* -------------------------------------------------------------------------- */
/* 排序与名次                                                                  */
/* -------------------------------------------------------------------------- */

test('compareRankEntries：守夜时长降序优先于劈柴数', () => {
  const longQuiet = { id: 'a', openid: 'a', nickname: '甲', avatarUrl: '', bestSec: 7200, splits: 1 };
  const shortBusy = { id: 'b', openid: 'b', nickname: '乙', avatarUrl: '', bestSec: 3600, splits: 99 };
  assert.ok(compareRankEntries(longQuiet, shortBusy) < 0);
});

test('compareRankEntries：时长相同才比劈柴数', () => {
  const moreSplits = { id: 'a', openid: 'a', nickname: '甲', avatarUrl: '', bestSec: 3600, splits: 99 };
  const lessSplits = { id: 'b', openid: 'b', nickname: '乙', avatarUrl: '', bestSec: 3600, splits: 9 };
  assert.ok(compareRankEntries(moreSplits, lessSplits) < 0);
});

test('rankEntries：完全并列共享名次，下一名跳号（1,1,3）', () => {
  const ranked = rankEntries([
    { id: 'a', openid: 'a', nickname: '甲', avatarUrl: '', bestSec: 3600, splits: 10 },
    { id: 'b', openid: 'b', nickname: '乙', avatarUrl: '', bestSec: 3600, splits: 10 },
    { id: 'c', openid: 'c', nickname: '丙', avatarUrl: '', bestSec: 600, splits: 3 },
  ]);
  assert.deepEqual(
    ranked.map((entry) => entry.rank),
    [1, 1, 3],
  );
  // tied 的语义是「与上一行成绩相同」——第一名没有上一行，所以首行恒为 false。
  assert.deepEqual(
    ranked.map((entry) => entry.tied),
    [false, true, false],
  );
});

/* -------------------------------------------------------------------------- */
/* 分页                                                                        */
/* -------------------------------------------------------------------------- */

/** 造 N 条递增的榜单数据。 */
function makeEntries(count: number): ReturnType<typeof rankEntries> {
  return rankEntries(
    Array.from({ length: count }, (_unused, index) => ({
      id: `p${index}`,
      openid: `p${index}`,
      nickname: `守夜人${index}`,
      avatarUrl: '',
      bestSec: (count - index) * 60,
      splits: count - index,
    })),
  );
}

test('pageCountOf：向上取整，至少 1 页', () => {
  assert.equal(pageCountOf(0, RANK_PAGE_SIZE), 1);
  assert.equal(pageCountOf(1, RANK_PAGE_SIZE), 1);
  assert.equal(pageCountOf(RANK_PAGE_SIZE, RANK_PAGE_SIZE), 1);
  assert.equal(pageCountOf(RANK_PAGE_SIZE + 1, RANK_PAGE_SIZE), 2);
});

test('sliceRankPage：第一页取前 8 名，名次从 1 开始', () => {
  const page = sliceRankPage(makeEntries(20), 0, RANK_PAGE_SIZE);
  assert.equal(page.pageIndex, 0);
  assert.equal(page.pageCount, 3);
  assert.equal(page.entries.length, RANK_PAGE_SIZE);
  assert.equal(page.fromRank, 1);
  assert.equal(page.toRank, RANK_PAGE_SIZE);
  assert.equal(page.total, 20);
});

test('sliceRankPage：末页只取剩下的几条', () => {
  const page = sliceRankPage(makeEntries(20), 2, RANK_PAGE_SIZE);
  assert.equal(page.entries.length, 4);
  assert.equal(page.fromRank, 17);
  assert.equal(page.toRank, 20);
});

test('sliceRankPage：页码越界被夹取（不返回空页）', () => {
  const over = sliceRankPage(makeEntries(20), 99, RANK_PAGE_SIZE);
  assert.equal(over.pageIndex, 2);
  const under = sliceRankPage(makeEntries(20), -5, RANK_PAGE_SIZE);
  assert.equal(under.pageIndex, 0);
});

test('sliceRankPage：空榜单返回 0 条但保留页结构', () => {
  const page = sliceRankPage([], 0, RANK_PAGE_SIZE);
  assert.equal(page.entries.length, 0);
  assert.equal(page.pageCount, 1);
  assert.equal(page.total, 0);
  assert.equal(page.fromRank, 0);
});

test('clampPageIndex：越界夹取、非有限值归零', () => {
  assert.equal(clampPageIndex(-1, 3), 0);
  assert.equal(clampPageIndex(9, 3), 2);
  assert.equal(clampPageIndex(Number.NaN, 3), 0);
  assert.equal(clampPageIndex(1, 0), 0);
});

test('stepPageIndex：不循环回绕，并用 changed 让 UI 判禁用态', () => {
  // 首尾再翻页原地不动，避免玩家翻到第一页又跳到末页的错乱感。
  assert.deepEqual(stepPageIndex(0, -1, 3), { pageIndex: 0, changed: false });
  assert.deepEqual(stepPageIndex(2, 1, 3), { pageIndex: 2, changed: false });
  assert.deepEqual(stepPageIndex(0, 1, 3), { pageIndex: 1, changed: true });
});

/* -------------------------------------------------------------------------- */
/* 文案                                                                        */
/* -------------------------------------------------------------------------- */

test('formatNightWatch：小时级、分钟级、秒级三档', () => {
  assert.equal(formatNightWatch(3 * 3600 + 7 * 60), '3 小时 07 分');
  assert.equal(formatNightWatch(12 * 60 + 5), '12 分 05 秒');
  assert.equal(formatNightWatch(42), '42 秒');
  assert.equal(formatNightWatch(0), '0 秒');
});

test('formatNightWatch：脏值不产出 NaN', () => {
  assert.equal(formatNightWatch(Number.NaN), '0 秒');
  assert.equal(formatNightWatch(-100), '0 秒');
  assert.equal(formatNightWatch(Number.POSITIVE_INFINITY), '0 秒');
});

test('formatShareAchievement：战绩文案带守夜与劈柴', () => {
  assert.equal(formatShareAchievement(3600, 37), '守夜 1 小时 00 分 · 劈柴 37 根');
  assert.equal(formatShareAchievement(0, 0), '守夜 0 秒 · 劈柴 0 根');
});

test('rankBadgeText：前三名有奖牌文案，其余直接给名次', () => {
  assert.equal(rankBadgeText(1), '1');
  assert.equal(rankBadgeText(4), '4');
  assert.equal(rankBadgeText(120), '120');
});

test('indexOfSelf：命中返回下标，未上榜返回 -1', () => {
  const ranked = makeEntries(5);
  assert.equal(indexOfSelf(ranked, 'p2'), 2);
  assert.equal(indexOfSelf(ranked, 'nobody'), -1);
  assert.equal(indexOfSelf([], 'p0'), -1);
});
