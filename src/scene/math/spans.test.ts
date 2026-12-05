import test from 'node:test';
import assert from 'node:assert/strict';

import { horizontalSpansOf } from './spans.ts';
import type { MeshData } from '../../game/meshSlicer.ts';

/* -------------------------------------------------------------------------- */
/* 测试辅助：浮点比较与网格构造                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 相对误差比较：浮点断言一律走相对误差，避免量级变化时绝对误差失效。
 * 容差含义：|actual - expected| <= tolerance * max(1, |expected|)。
 */
function approx(actual: number, expected: number, tolerance = 1e-9, message = ''): void {
  const scale = Math.max(1, Math.abs(expected));
  assert.ok(
    Math.abs(actual - expected) <= tolerance * scale,
    `${message} 期望 ${expected}（相对误差 ≤ ${tolerance}），实际 ${actual}`,
  );
}

/**
 * 用一组 XZ 点构造 MeshData（纯 TS，不依赖 three）。
 *
 * 每个点占 3 个浮点（x, y, z）：`horizontalSpansOf` 只读取 positions[i]（x）
 * 与 positions[i + 2]（z），y（垂直轴）完全不参与水平投影。
 */
function meshFromXZ(points: readonly (readonly [number, number])[], y = 0): MeshData {
  const positions: number[] = [];
  for (const [x, z] of points) {
    positions.push(x, y, z);
  }
  return { positions, normals: [], uvs: [], groups: [] };
}

/* -------------------------------------------------------------------------- */
/* 1. 基本形状：正方形 / 长方形                                                 */
/* -------------------------------------------------------------------------- */

test('horizontalSpansOf：正方形的最大跨度是对角线、最小跨度是边长', () => {
  const side = 1.5;
  const spans = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [side, 0],
      [side, side],
      [0, side],
    ]),
  );

  // max = 凸包顶点之间的最大点距 = 对角线 s·√2；
  // min = 凸包每条边到最远顶点的距离的最小值 = s。
  approx(spans.max, side * Math.SQRT2, 1e-9, '最大跨度');
  approx(spans.min, side, 1e-9, '最小跨度');
});

test('horizontalSpansOf：长方形 a×b（a>b）的最大跨度是对角线、最小跨度是短边', () => {
  const a = 4;
  const b = 2;
  const spans = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [a, 0],
      [a, b],
      [0, b],
    ]),
  );

  approx(spans.max, Math.hypot(a, b), 1e-9, '最大跨度');
  // 两条长边的「边到最远顶点距离」为 b，两条短边为 a，取最小值得 b。
  approx(spans.min, b, 1e-9, '最小跨度');
});

test('horizontalSpansOf：等边三角形的最大跨度是边长、最小跨度是高度', () => {
  const side = 2;
  const height = (side * Math.sqrt(3)) / 2;
  const spans = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [side, 0],
      [side / 2, height],
    ]),
  );

  approx(spans.max, side, 1e-9, '最大跨度');
  approx(spans.min, height, 1e-9, '最小跨度');
});

test('horizontalSpansOf：直角三角形的最小跨度是斜边到直角的距离', () => {
  // 直角边 4 与 3：最大跨度 = 斜边 5；
  // 三条边到最远顶点的距离分别是 3、12/5、4，最小值为 12/5 = 2.4。
  const spans = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [4, 0],
      [0, 3],
    ]),
  );

  approx(spans.max, 5, 1e-9, '最大跨度');
  approx(spans.min, 12 / 5, 1e-9, '最小跨度');
});

/* -------------------------------------------------------------------------- */
/* 2. 退化输入                                                                 */
/* -------------------------------------------------------------------------- */

test('horizontalSpansOf：空网格返回 0/0', () => {
  const empty: MeshData = { positions: [], normals: [], uvs: [], groups: [] };
  const spans = horizontalSpansOf(empty);
  approx(spans.max, 0, 1e-12, '最大跨度');
  approx(spans.min, 0, 1e-12, '最小跨度');
});

test('horizontalSpansOf：不足两个顶点时返回 0/0', () => {
  // 源码在 positions.length < 6（不足两个顶点）时直接返回 { max: 0, min: 0 }。
  const single: MeshData = {
    positions: [3, 0, 4],
    normals: [],
    uvs: [],
    groups: [],
  };
  const spans = horizontalSpansOf(single);
  approx(spans.max, 0, 1e-12, '最大跨度');
  approx(spans.min, 0, 1e-12, '最小跨度');
});

test('horizontalSpansOf：两个顶点给出两点距离、最小跨度为 0', () => {
  // 凸包退化成线段：源码走 hull.length === 2 分支，min 直接为 0。
  const spans = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [3, 4],
    ]),
  );
  approx(spans.max, 5, 1e-9, '最大跨度');
  approx(spans.min, 0, 1e-12, '最小跨度');
});

test('horizontalSpansOf：共线三点的最大跨度是端点距离、最小跨度为 0', () => {
  // 共线时凸包退化（保留排序后的 3 个点），所有顶点都落在每条边的直线上，
  // 「边到最远顶点距离」恒为 0。
  const spans = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [1, 0],
      [4, 0],
    ]),
  );
  approx(spans.max, 4, 1e-9, '最大跨度');
  approx(spans.min, 0, 1e-12, '最小跨度');
});

test('horizontalSpansOf：重复顶点不改变结果', () => {
  const square = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ]),
  );
  const withDuplicates = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [0, 0],
      [2, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ]),
  );
  approx(withDuplicates.max, square.max, 1e-9, '最大跨度');
  approx(withDuplicates.min, square.min, 1e-9, '最小跨度');
});

/* -------------------------------------------------------------------------- */
/* 3. 投影口径：与高度无关、与水平坐标有关                                     */
/* -------------------------------------------------------------------------- */

test('horizontalSpansOf：结果与垂直方向（y）无关', () => {
  const points: readonly (readonly [number, number])[] = [
    [0, 0],
    [3, 0],
    [3, 2],
    [0, 2],
  ];
  const flat = horizontalSpansOf(meshFromXZ(points, 0));
  const lifted = horizontalSpansOf(meshFromXZ(points, 12.5));

  // 水平投影只取 x 与 z，y（垂直轴）不参与，因此抬高整块木料不影响跨度。
  approx(lifted.max, flat.max, 1e-12, '最大跨度');
  approx(lifted.min, flat.min, 1e-12, '最小跨度');
});

test('horizontalSpansOf：改变 z（水平坐标）会改变结果', () => {
  // z 属于 XZ 投影平面，因此沿 z 拉伸会同时改变最大与最小跨度；
  // 这与「投影到 XZ 平面」的语义一致（水平轴是 x 与 z，垂直轴是 y）。
  const base = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ]),
  );
  const stretched = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [1, 0],
      [1, 3],
      [0, 3],
    ]),
  );
  approx(stretched.max, Math.hypot(1, 3), 1e-9, '拉伸后的最大跨度');
  approx(stretched.min, 1, 1e-9, '拉伸后的最小跨度');
  assert.ok(stretched.max > base.max, '沿 z 拉伸后最大跨度应变大');
});

/* -------------------------------------------------------------------------- */
/* 4. 凸包口径：内部点与顶点顺序                                              */
/* -------------------------------------------------------------------------- */

test('horizontalSpansOf：内部点被凸包剔除，不影响结果', () => {
  const withoutCenter = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
    ]),
  );
  const withCenter = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [2, 0],
      [2, 2],
      [0, 2],
      [1, 1],
    ]),
  );
  approx(withCenter.max, withoutCenter.max, 1e-9, '最大跨度');
  approx(withCenter.min, withoutCenter.min, 1e-9, '最小跨度');
});

test('horizontalSpansOf：结果与顶点顺序无关', () => {
  const ordered = horizontalSpansOf(
    meshFromXZ([
      [0, 0],
      [2, 0],
      [2, 1],
      [0, 1],
    ]),
  );
  const shuffled = horizontalSpansOf(
    meshFromXZ([
      [0, 1],
      [2, 1],
      [0, 0],
      [2, 0],
    ]),
  );
  approx(shuffled.max, ordered.max, 1e-9, '最大跨度');
  approx(shuffled.min, ordered.min, 1e-9, '最小跨度');
});

test('horizontalSpansOf：最小跨度不大于最大跨度', () => {
  const samples: readonly (readonly (readonly [number, number])[])[] = [
    [
      [0, 0],
      [1, 0],
      [1, 1],
      [0, 1],
    ],
    [
      [0, 0],
      [4, 0],
      [0, 3],
    ],
    [
      [0, 0],
      [5, 0],
    ],
  ];
  for (const points of samples) {
    const spans = horizontalSpansOf(meshFromXZ(points));
    assert.ok(spans.min <= spans.max + 1e-12, `最小跨度 ${spans.min} 不应大于最大跨度 ${spans.max}`);
  }
});
