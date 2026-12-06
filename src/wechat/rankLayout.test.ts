/**
 * Emberwood（燃薪）· 好友榜排版与命中单元测试
 *
 * 这里守住一条产品红线：**看得见的地方必须点得着**。
 * 排版与命中共用同一套几何函数，测试就按「同一个视口算出的矩形必须互相对齐」来断言。
 */

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  avatarSizeFor,
  computeHitRegions,
  computePanelRect,
  computeRankLayout,
  fontScaleFor,
  hitRegionsFor,
  hitTest,
  isAnimationActive,
  layoutPageCount,
  panelAnimation,
  rectContains,
} from './rankLayout.ts';
import { rankEntries, sliceRankPage } from './rankModel.ts';
import { RANK_PAGE_SIZE, RANK_PANEL_MAX_HEIGHT_RATIO, RANK_PANEL_MAX_WIDTH, RANK_PANEL_ANIM_MS } from './constants.ts';

/* -------------------------------------------------------------------------- */
/* 测试数据                                                                    */
/* -------------------------------------------------------------------------- */

/** 造 count 条榜单数据并按页切片。 */
function pageOf(count: number, pageIndex = 0) {
  const ranked = rankEntries(
    Array.from({ length: count }, (_unused, index) => ({
      id: `p${index}`,
      openid: `p${index}`,
      nickname: `守夜人${index}`,
      avatarUrl: '',
      bestSec: (count - index) * 61,
      splits: count - index,
    })),
  );
  return sliceRankPage(ranked, pageIndex, RANK_PAGE_SIZE);
}

/* -------------------------------------------------------------------------- */
/* 面板尺寸                                                                    */
/* -------------------------------------------------------------------------- */

test('computePanelRect：iPhone SE 窄屏也不越界', () => {
  const rect = computePanelRect(320, 568);
  assert.ok(rect.width <= RANK_PANEL_MAX_WIDTH);
  assert.ok(rect.x >= 0, '面板左边不能出屏');
  assert.ok(rect.x + rect.width <= 320.0001, '面板右边不能出屏');
  assert.ok(rect.height <= 568 * RANK_PANEL_MAX_HEIGHT_RATIO + 0.0001);
});

test('computePanelRect：宽屏（iPad）宽度被封顶在 640', () => {
  const rect = computePanelRect(1366, 1024);
  assert.equal(rect.width, RANK_PANEL_MAX_WIDTH);
  // 封顶后应当水平居中。
  assert.ok(Math.abs(rect.x - (1366 - RANK_PANEL_MAX_WIDTH) / 2) < 0.0001);
});

test('computePanelRect：面板始终水平居中且不溢出', () => {
  for (const [width, height] of [
    [375, 667],
    [390, 844],
    [414, 896],
    [768, 1024],
    [320, 480],
  ] as const) {
    const rect = computePanelRect(width, height);
    const left = rect.x;
    const right = width - (rect.x + rect.width);
    assert.ok(Math.abs(left - right) < 0.0001, `${width}x${height} 未居中`);
    assert.ok(rect.height > 0 && rect.height <= height, `${width}x${height} 高度越界`);
  }
});

test('computePanelRect：极小视口不产生负尺寸', () => {
  const rect = computePanelRect(1, 1);
  assert.ok(rect.width > 0);
  assert.ok(rect.height > 0);
});

/* -------------------------------------------------------------------------- */
/* 头像与字号                                                                  */
/* -------------------------------------------------------------------------- */

test('avatarSizeFor：不越出行高，且有下限', () => {
  assert.ok(avatarSizeFor(84) <= 84);
  assert.ok(avatarSizeFor(84) >= 16);
  assert.equal(avatarSizeFor(0), 16);
});

test('fontScaleFor：375 基准为 1，宽屏放大但封顶 1.35', () => {
  assert.equal(fontScaleFor(375), 1);
  assert.ok(fontScaleFor(640) <= 1.35);
  assert.equal(fontScaleFor(640), 1.35);
  // 极窄屏也不无限缩小（下限 0.8）。
  assert.equal(fontScaleFor(100), 0.8);
});

test('layoutPageCount：空榜也有 1 页', () => {
  assert.equal(layoutPageCount(0), 1);
  assert.equal(layoutPageCount(RANK_PAGE_SIZE), 1);
  assert.equal(layoutPageCount(RANK_PAGE_SIZE + 1), 2);
});

/* -------------------------------------------------------------------------- */
/* 命中区域                                                                    */
/* -------------------------------------------------------------------------- */

test('hitRegionsFor：三个按钮都在面板内', () => {
  const panel = computePanelRect(375, 667);
  const hits = hitRegionsFor(375, 667);
  assert.equal(hits.length, 3);
  assert.deepEqual(
    hits.map((hit) => hit.action).sort(),
    ['close', 'next', 'prev'],
  );
  for (const hit of hits) {
    assert.ok(rectContains(panel, hit.rect.x, hit.rect.y), `${hit.action} 左上角出界`);
    assert.ok(
      rectContains(panel, hit.rect.x + hit.rect.width, hit.rect.y + hit.rect.height),
      `${hit.action} 右下角出界`,
    );
  }
});

test('hitRegionsFor：不依赖榜单数据 —— 空榜也能算出按钮', () => {
  // 这正是主域能命中的原因：主域不知道子域有几条数据。
  assert.deepEqual(hitRegionsFor(375, 667), computeHitRegions(computePanelRect(375, 667)));
});

test('同一视口下排版的 hits 与 hitRegionsFor 完全一致', () => {
  const layout = computeRankLayout(375, 667, pageOf(20));
  assert.deepEqual(layout.hits, hitRegionsFor(375, 667));
});

test('「上一页」按钮落在面板左半、 「下一页」落在右半，二者不重叠', () => {
  const panel = computePanelRect(375, 667);
  const hits = hitRegionsFor(375, 667);
  const prev = hits.find((hit) => hit.action === 'prev');
  const next = hits.find((hit) => hit.action === 'next');
  assert.ok(prev !== undefined && next !== undefined);
  const mid = panel.x + panel.width / 2;
  assert.ok(prev.rect.x + prev.rect.width <= mid, '上一页不该越过中线');
  assert.ok(next.rect.x >= mid, '下一页不该越过中线');
});

test('关闭按钮优先于其它命中（压在右上角）', () => {
  const layout = computeRankLayout(375, 667, pageOf(20));
  const close = layout.hits.find((hit) => hit.action === 'close');
  assert.ok(close !== undefined);
  // 关闭按钮中心点应当命中 close。
  const centerX = close.rect.x + close.rect.width / 2;
  const centerY = close.rect.y + close.rect.height / 2;
  assert.equal(hitTest(layout, centerX, centerY), 'close');
});

test('命中测试：点面板外返回 null', () => {
  const layout = computeRankLayout(375, 667, pageOf(20));
  assert.equal(hitTest(layout, 0, 0), null);
  assert.equal(hitTest(layout, 374, 666), null);
});

test('rectContains：边界上的点算命中（避免 1px 缝隙）', () => {
  const rect = { x: 10, y: 20, width: 30, height: 40 };
  assert.equal(rectContains(rect, 10, 20), true);
  assert.equal(rectContains(rect, 40, 60), true);
  assert.equal(rectContains(rect, 9.9, 20), false);
});

/* -------------------------------------------------------------------------- */
/* 主排版                                                                      */
/* -------------------------------------------------------------------------- */

test('computeRankLayout：行数与当页条目数一致', () => {
  const layout = computeRankLayout(375, 667, pageOf(20));
  assert.equal(layout.rows.length, RANK_PAGE_SIZE);
});

test('computeRankLayout：末页行数少于页容量', () => {
  // 20 条 → 3 页，末页 4 条。
  const layout = computeRankLayout(375, 667, pageOf(20, 2));
  assert.equal(layout.rows.length, 4);
});

test('computeRankLayout：空榜时 0 行，但底栏仍然有位置（不会跳到别处）', () => {
  const empty = computeRankLayout(375, 667, pageOf(0));
  assert.equal(empty.rows.length, 0);
  const full = computeRankLayout(375, 667, pageOf(RANK_PAGE_SIZE));
  // 空榜与满页的底栏 y 必须相同：翻页、清空时按钮不能乱跑。
  assert.equal(empty.footnote.y, full.footnote.y);
});

test('computeRankLayout：行不超出列表区，且逐行向下排', () => {
  const layout = computeRankLayout(375, 667, pageOf(20));
  let previousBottom = layout.list.y - 1;
  for (const row of layout.rows) {
    assert.ok(row.rect.y >= previousBottom, '行与行不能重叠');
    assert.ok(row.rect.y + row.rect.height <= layout.list.y + layout.list.height + 0.0001, '行不能超出列表区');
    previousBottom = row.rect.y + row.rect.height;
    // 头像在行内垂直居中。
    assert.ok(Math.abs(row.avatar.y + row.avatar.height / 2 - (row.rect.y + row.rect.height / 2)) < 0.0001);
    // 昵称在头像右侧。
    assert.ok(row.nickname.x > row.avatar.x + row.avatar.width);
  }
});

test('computeRankLayout：标题在面板内部上方，底栏在面板内部下方', () => {
  const layout = computeRankLayout(375, 667, pageOf(20));
  assert.ok(layout.title.y > layout.panel.y);
  assert.ok(layout.title.y < layout.list.y);
  assert.ok(layout.footnote.y > layout.list.y + layout.list.height);
  assert.ok(layout.footnote.y < layout.panel.y + layout.panel.height);
});

test('computeRankLayout：字号随面板宽度缩放', () => {
  const small = computeRankLayout(320, 568, pageOf(20));
  const large = computeRankLayout(768, 1024, pageOf(20));
  assert.ok(large.font.nickname >= small.font.nickname);
  assert.ok(large.font.title > small.font.title);
});

/* -------------------------------------------------------------------------- */
/* 动效                                                                        */
/* -------------------------------------------------------------------------- */

test('panelAnimation：淡入从透明到不透明', () => {
  const start = panelAnimation(0);
  assert.equal(start.opacity, 0);
  const end = panelAnimation(RANK_PANEL_ANIM_MS);
  assert.equal(end.opacity, 1);
  const mid = panelAnimation(RANK_PANEL_ANIM_MS / 2);
  assert.ok(mid.opacity > 0 && mid.opacity < 1);
});

test('panelAnimation：退场反向，超时后停在完全透明', () => {
  assert.equal(panelAnimation(0, true).opacity, 1);
  assert.equal(panelAnimation(RANK_PANEL_ANIM_MS, true).opacity, 0);
  assert.equal(panelAnimation(RANK_PANEL_ANIM_MS * 10, true).opacity, 0);
});

test('panelAnimation：极端输入不产出 NaN', () => {
  for (const elapsed of [Number.NaN, -1, Number.POSITIVE_INFINITY]) {
    const animation = panelAnimation(elapsed);
    assert.ok(Number.isFinite(animation.opacity));
    assert.ok(Number.isFinite(animation.scale));
    assert.ok(animation.opacity >= 0 && animation.opacity <= 1);
  }
});

test('isAnimationActive：动效结束后不再请求下一帧', () => {
  assert.equal(isAnimationActive(0), true);
  assert.equal(isAnimationActive(RANK_PANEL_ANIM_MS - 1), true);
  assert.equal(isAnimationActive(RANK_PANEL_ANIM_MS), false);
});
