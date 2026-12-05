import test from 'node:test';
import assert from 'node:assert/strict';

import {
  cartesianToSpherical,
  easeInOutCubic,
  easeOutCubic,
  lerp,
  normalizeXZ,
  shortestAngleDelta,
  type SphericalLike,
} from './spherical.ts';

/* -------------------------------------------------------------------------- */
/* 测试辅助：浮点比较与球面/笛卡尔互转                                          */
/* -------------------------------------------------------------------------- */

const TAU = Math.PI * 2;

function approx(actual: number, expected: number, tolerance = 1e-9, message = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message} 期望 ${expected}，实际 ${actual}`,
  );
}

/** 球面 → 笛卡尔（three.js 约定：x = r·sinφ·sinθ、y = r·cosφ、z = r·sinφ·cosθ）。 */
function sphericalToCartesian(s: SphericalLike): { x: number; y: number; z: number } {
  const sinPhi = Math.sin(s.phi);
  return {
    x: s.radius * sinPhi * Math.sin(s.theta),
    y: s.radius * Math.cos(s.phi),
    z: s.radius * sinPhi * Math.cos(s.theta),
  };
}

/* -------------------------------------------------------------------------- */
/* 1. 笛卡尔 → 球面                                                            */
/* -------------------------------------------------------------------------- */

test('笛卡尔转球面：坐标轴上的四个正交方向', () => {
  const up = cartesianToSpherical(0, 1, 0);
  approx(up.radius, 1, 1e-12, '上方半径');
  approx(up.phi, 0, 1e-12, '上方极角');
  approx(up.theta, 0, 1e-12, '上方方位角');

  const down = cartesianToSpherical(0, -1, 0);
  approx(down.radius, 1, 1e-12, '下方半径');
  approx(down.phi, Math.PI, 1e-12, '下方极角');

  const front = cartesianToSpherical(0, 0, 1);
  approx(front.radius, 1, 1e-12, '前方半径');
  approx(front.phi, Math.PI / 2, 1e-12, '前方极角');
  approx(front.theta, 0, 1e-12, '前方方位角');

  const right = cartesianToSpherical(1, 0, 0);
  approx(right.radius, 1, 1e-12, '右方半径');
  approx(right.phi, Math.PI / 2, 1e-12, '右方极角');
  approx(right.theta, Math.PI / 2, 1e-12, '右方方位角');
});

test('笛卡尔转球面：一般向量的半径、极角与方位角', () => {
  const s = cartesianToSpherical(1, 2, 3);
  approx(s.radius, Math.sqrt(14), 1e-12, '半径');
  approx(s.phi, Math.acos(2 / Math.sqrt(14)), 1e-12, '极角');
  approx(s.theta, Math.atan2(1, 3), 1e-12, '方位角');
});

test('零向量退化为原点球面坐标', () => {
  const s = cartesianToSpherical(0, 0, 0);
  approx(s.radius, 0, 0, '半径');
  approx(s.phi, 0, 0, '极角');
  approx(s.theta, 0, 0, '方位角');
});

test('半径小于 1e-9 的退化输入按零向量处理', () => {
  const s = cartesianToSpherical(1e-12, 0, 0);
  approx(s.radius, 0, 0, '半径');
  approx(s.phi, 0, 0, '极角');
  approx(s.theta, 0, 0, '方位角');
});

/* -------------------------------------------------------------------------- */
/* 2. 球面 ↔ 笛卡尔往返                                                         */
/* -------------------------------------------------------------------------- */

test('球面 → 笛卡尔 → 球面 往返一致', () => {
  const samples: SphericalLike[] = [
    { radius: 1, phi: 0.3, theta: 0.7 },
    { radius: 2.5, phi: Math.PI / 2, theta: -1.2 },
    { radius: 0.8, phi: 2.4, theta: 3.0 },
    { radius: 12, phi: 1.1, theta: -2.8 },
  ];
  for (const source of samples) {
    const cartesian = sphericalToCartesian(source);
    const round = cartesianToSpherical(cartesian.x, cartesian.y, cartesian.z);
    approx(round.radius, source.radius, 1e-9, '往返半径');
    approx(round.phi, source.phi, 1e-9, '往返极角');
    approx(round.theta, source.theta, 1e-9, '往返方位角');
  }
});

test('笛卡尔 → 球面 → 笛卡尔 往返还原原始坐标', () => {
  const samples: [number, number, number][] = [
    [1, 2, 3],
    [-4, 0.5, 2.5],
    [0, -3, 0],
    [0.2, 0.3, -0.4],
  ];
  for (const [x, y, z] of samples) {
    const s = cartesianToSpherical(x, y, z);
    const back = sphericalToCartesian(s);
    approx(back.x, x, 1e-9, '往返 x');
    approx(back.y, y, 1e-9, '往返 y');
    approx(back.z, z, 1e-9, '往返 z');
  }
});

/* -------------------------------------------------------------------------- */
/* 3. 水平归一化 normalizeXZ                                                    */
/* -------------------------------------------------------------------------- */

test('normalizeXZ：把水平向量归一为单位长度', () => {
  const unit = normalizeXZ(3, 4);
  approx(unit.x, 0.6, 1e-12, 'x');
  approx(unit.z, 0.8, 1e-12, 'z');
  approx(Math.hypot(unit.x, unit.z), 1, 1e-12, '归一后长度');
});

test('normalizeXZ：零向量回落到 (0, -1)', () => {
  const fallback = normalizeXZ(0, 0);
  approx(fallback.x, 0, 0, 'x');
  approx(fallback.z, -1, 0, 'z');
});

test('normalizeXZ：极小向量同样按零向量回落', () => {
  const fallback = normalizeXZ(1e-12, -1e-12);
  approx(fallback.x, 0, 0, 'x');
  approx(fallback.z, -1, 0, 'z');
});

test('normalizeXZ：方向不变，只改长度', () => {
  const unit = normalizeXZ(-2, 0.5);
  approx(unit.x, -2 / Math.hypot(2, 0.5), 1e-12, 'x');
  approx(unit.z, 0.5 / Math.hypot(2, 0.5), 1e-12, 'z');
});

/* -------------------------------------------------------------------------- */
/* 4. 线性插值 lerp                                                             */
/* -------------------------------------------------------------------------- */

test('lerp：端点取原值', () => {
  approx(lerp(2, 6, 0), 2, 1e-12, 't=0');
  approx(lerp(2, 6, 1), 6, 1e-12, 't=1');
});

test('lerp：中点为算术平均', () => {
  approx(lerp(2, 6, 0.5), 4, 1e-12, 't=0.5');
  approx(lerp(-3, 5, 0.25), -1, 1e-12, 't=0.25');
});

test('lerp：允许外插', () => {
  approx(lerp(2, 6, -1), -2, 1e-12, 't=-1');
  approx(lerp(2, 6, 2), 10, 1e-12, 't=2');
});

test('lerp：起止相同时恒等于该值', () => {
  approx(lerp(7, 7, 0.37), 7, 1e-12, '常量插值');
});

/* -------------------------------------------------------------------------- */
/* 5. 缓动曲线                                                                 */
/* -------------------------------------------------------------------------- */

test('easeInOutCubic：0 / 0.5 / 1 三个关键点', () => {
  approx(easeInOutCubic(0), 0, 1e-12, 't=0');
  approx(easeInOutCubic(0.5), 0.5, 1e-12, 't=0.5');
  approx(easeInOutCubic(1), 1, 1e-12, 't=1');
});

test('easeInOutCubic：区间外被钳制到 0 与 1', () => {
  approx(easeInOutCubic(-0.5), 0, 1e-12, 't=-0.5');
  approx(easeInOutCubic(2), 1, 1e-12, 't=2');
});

test('easeInOutCubic：单调不减且落在 [0,1]', () => {
  let previous = -1;
  for (let step = 0; step <= 100; step += 1) {
    const value = easeInOutCubic(step / 100);
    assert.ok(value >= previous, `t=${step / 100} 处出现回退：${value} < ${previous}`);
    assert.ok(value >= 0 && value <= 1, `t=${step / 100} 处越界：${value}`);
    previous = value;
  }
});

test('easeOutCubic：端点取 0 与 1', () => {
  approx(easeOutCubic(0), 0, 1e-12, 't=0');
  approx(easeOutCubic(1), 1, 1e-12, 't=1');
});

test('easeOutCubic：中途值符合 1-(1-t)³', () => {
  approx(easeOutCubic(0.5), 0.875, 1e-12, 't=0.5');
  approx(easeOutCubic(0.25), 1 - 0.75 ** 3, 1e-12, 't=0.25');
});

test('easeOutCubic：单调不减、区间外钳制', () => {
  let previous = -1;
  for (let step = 0; step <= 100; step += 1) {
    const value = easeOutCubic(step / 100);
    assert.ok(value >= previous, `t=${step / 100} 处出现回退：${value} < ${previous}`);
    previous = value;
  }
  approx(easeOutCubic(-1), 0, 1e-12, 't=-1');
  approx(easeOutCubic(3), 1, 1e-12, 't=3');
});

/* -------------------------------------------------------------------------- */
/* 6. 最短角差 shortestAngleDelta                                               */
/* -------------------------------------------------------------------------- */

test('shortestAngleDelta：同角度为零差', () => {
  approx(shortestAngleDelta(0, 0), 0, 1e-12, '同角');
  approx(shortestAngleDelta(1.3, 1.3), 0, 1e-12, '同角');
});

test('shortestAngleDelta：普通区间内取直接差值', () => {
  approx(shortestAngleDelta(0, Math.PI / 2), Math.PI / 2, 1e-12, '正向');
  approx(shortestAngleDelta(Math.PI / 2, 0), -Math.PI / 2, 1e-12, '反向');
});

test('shortestAngleDelta：整圈偏移被归一为零', () => {
  approx(shortestAngleDelta(0, TAU), 0, 1e-12, '整圈');
  approx(shortestAngleDelta(0, 2 * TAU), 0, 1e-12, '两圈');
  approx(shortestAngleDelta(0.5, 0.5 + TAU), 0, 1e-12, '带初值整圈');
});

test('shortestAngleDelta：超过整圈时取余数', () => {
  approx(shortestAngleDelta(0, TAU + 0.5), 0.5, 1e-12, '正向');
  approx(shortestAngleDelta(0, -TAU - 0.5), -0.5, 1e-12, '反向');
});

test('shortestAngleDelta：跨越 ±π 时取最短路径', () => {
  // 179° → -179°：直接差 -358°，最短路径只有 +2°。
  approx(
    shortestAngleDelta(Math.PI - 0.1, -Math.PI + 0.1),
    0.2,
    1e-12,
    '跨 ±π 最短路径',
  );
  // 3 rad → -3 rad：直接差 -6 rad，最短路径 2π-6 ≈ 0.283 rad。
  approx(shortestAngleDelta(3, -3), TAU - 6, 1e-12, '3 → -3');
  assert.ok(shortestAngleDelta(3, -3) > 0, '3 → -3 应取正向最短路径');
});

test('shortestAngleDelta：结果落在 [-π, π] 且互为相反数', () => {
  const samples: [number, number][] = [
    [0, 0.4],
    [0, Math.PI],
    [0, -Math.PI],
    [2.9, -2.9],
    [-2.9, 2.9],
    [1, 1 + 3 * TAU],
  ];
  for (const [from, to] of samples) {
    const delta = shortestAngleDelta(from, to);
    assert.ok(delta >= -Math.PI && delta <= Math.PI, `越界角差：${delta}`);
    approx(shortestAngleDelta(to, from), -delta, 1e-12, '反对称性');
  }
});
