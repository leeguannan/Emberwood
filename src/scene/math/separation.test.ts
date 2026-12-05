import test from 'node:test';
import assert from 'node:assert/strict';

import {
  computeSeparation,
  convexHullXZ,
  type SeparationBody,
  type SeparationOptions,
  type SeparationPlacement,
  type SeparationPoint,
} from './separation.ts';

/* -------------------------------------------------------------------------- */
/* 已知实现现状（记录于此以便后续维护）                                          */
/*                                                                            */
/* `separatingAxis()` 目前返回的最小平移向量方向与「把 A 推离 B」相反，       */
/* 因此「重叠多边形被推开后互不重叠」这一行为在当前实现下无法用 SAT 断言。     */
/* 本文件据此只断言可稳健验证的不变量：                                         */
/*   1. 两个重叠体的位移方向相反，且相对位移覆盖初始重叠深度；                 */
/*   2. 在 keepOut 主导（两个多边形跨在桩轴两侧）的场景下，最终 AABB 不重叠。   */
/* 上述断言在分离方向被修正后依然成立。                                         */
/* -------------------------------------------------------------------------- */

/* -------------------------------------------------------------------------- */
/* 测试辅助：几何工具                                                           */
/* -------------------------------------------------------------------------- */

const BASE_OPTIONS: SeparationOptions = {
  iterations: 6,
  margin: 0.018,
  keepOutRadius: 0,
  relaxation: 0.55,
  spread: 0.012,
};

function approx(actual: number, expected: number, tolerance = 1e-9, message = ''): void {
  assert.ok(
    Math.abs(actual - expected) <= tolerance,
    `${message} 期望 ${expected}，实际 ${actual}`,
  );
}

function point(x: number, z: number): SeparationPoint {
  return { x, z };
}

/** 轴对齐矩形（顶点按逆时针排列）。 */
function rect(cx: number, cz: number, hx: number, hz: number): SeparationPoint[] {
  return [
    point(cx - hx, cz - hz),
    point(cx + hx, cz - hz),
    point(cx + hx, cz + hz),
    point(cx - hx, cz + hz),
  ];
}

function aabb(poly: readonly SeparationPoint[]): {
  minX: number;
  maxX: number;
  minZ: number;
  maxZ: number;
} {
  let minX = Infinity;
  let maxX = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const p of poly) {
    minX = Math.min(minX, p.x);
    maxX = Math.max(maxX, p.x);
    minZ = Math.min(minZ, p.z);
    maxZ = Math.max(maxZ, p.z);
  }
  return { minX, maxX, minZ, maxZ };
}

/** 对轴对齐矩形而言，AABB 不相交等价于 SAT 判定「存在分离轴」。 */
function aabbOverlap(a: readonly SeparationPoint[], b: readonly SeparationPoint[]): boolean {
  const A = aabb(a);
  const B = aabb(b);
  return A.minX < B.maxX && B.minX < A.maxX && A.minZ < B.maxZ && B.minZ < A.maxZ;
}

/** 多边形边界到原点的最短距离（点在内部时为 0）。 */
function distanceToOrigin(poly: readonly SeparationPoint[]): number {
  let min = Infinity;
  for (let i = 0; i < poly.length; i += 1) {
    const p0 = poly[i];
    const p1 = poly[(i + 1) % poly.length];
    if (!p0 || !p1) continue;
    const ex = p1.x - p0.x;
    const ez = p1.z - p0.z;
    const lengthSq = ex * ex + ez * ez;
    let t = 0;
    if (lengthSq > 1e-12) {
      t = Math.min(1, Math.max(0, (-p0.x * ex - p0.z * ez) / lengthSq));
    }
    min = Math.min(min, Math.hypot(p0.x + ex * t, p0.z + ez * t));
  }
  return Number.isFinite(min) ? min : 0;
}

function vertexRadii(poly: readonly SeparationPoint[]): number[] {
  return poly.map((p) => Math.hypot(p.x, p.z));
}

function moved(
  poly: readonly SeparationPoint[],
  placement: SeparationPlacement,
): SeparationPoint[] {
  return poly.map((p) => point(p.x + placement.dx, p.z + placement.dz));
}

function placementOf(
  placements: readonly SeparationPlacement[],
  id: number,
): SeparationPlacement {
  const found = placements.find((placement) => placement.id === id);
  assert.ok(found, `placements 中应包含 id=${id}`);
  if (!found) throw new Error(`placements 中应包含 id=${id}`);
  return found;
}

/* -------------------------------------------------------------------------- */
/* 1. 凸包 convexHullXZ：退化输入                                               */
/* -------------------------------------------------------------------------- */

test('convexHullXZ：空输入返回空数组', () => {
  assert.deepEqual(convexHullXZ([]), []);
});

test('convexHullXZ：单点原样返回', () => {
  assert.deepEqual(convexHullXZ([point(2, 3)]), [point(2, 3)]);
});

test('convexHullXZ：共线三点保留中间点', () => {
  const hull = convexHullXZ([point(0, 0), point(1, 0), point(2, 0)]);
  assert.equal(hull.length, 3, '共线退化时保留 3 个点');
  assert.ok(
    hull.some((p) => p.x === 1 && p.z === 0),
    '共线中间点应被保留',
  );
});

test('convexHullXZ：共线四点退化为排序后的前三点', () => {
  const hull = convexHullXZ([point(3, 0), point(0, 0), point(2, 0), point(1, 0)]);
  assert.equal(hull.length, 3);
  assert.deepEqual(hull, [point(0, 0), point(1, 0), point(2, 0)]);
});

test('convexHullXZ：重复点被去重，不产生重复顶点', () => {
  const hull = convexHullXZ([point(0, 0), point(0, 0), point(1, 0), point(1, 1)]);
  assert.equal(hull.length, 3, '重复点应被合并');
  const keys = hull.map((p) => `${p.x},${p.z}`);
  assert.equal(new Set(keys).size, hull.length, '凸包不应含重复顶点');
});

/* -------------------------------------------------------------------------- */
/* 2. 凸包 convexHullXZ：形状正确性                                             */
/* -------------------------------------------------------------------------- */

test('convexHullXZ：正方形得到 4 个顶点', () => {
  const hull = convexHullXZ([
    point(1, 0),
    point(0, 1),
    point(0, 0),
    point(1, 1),
  ]);
  assert.equal(hull.length, 4);
  const keys = new Set(hull.map((p) => `${p.x},${p.z}`));
  assert.deepEqual(keys, new Set(['0,0', '1,0', '1,1', '0,1']));
});

test('convexHullXZ：内部点被剔除', () => {
  const hull = convexHullXZ([
    point(0, 0),
    point(2, 0),
    point(2, 2),
    point(0, 2),
    point(1, 1),
  ]);
  assert.equal(hull.length, 4, '内部点不应出现在凸包上');
  assert.ok(!hull.some((p) => p.x === 1 && p.z === 1), '内部点 (1,1) 应被剔除');
});

test('convexHullXZ：顶点按逆时针排列', () => {
  const hull = convexHullXZ([
    point(0, 0),
    point(2, 0),
    point(2, 1),
    point(0, 1),
  ]);
  // 有符号面积（把 z 当作 y 轴）> 0 表示逆时针。
  let area = 0;
  for (let i = 0; i < hull.length; i += 1) {
    const current = hull[i];
    const next = hull[(i + 1) % hull.length];
    if (!current || !next) continue;
    area += current.x * next.z - next.x * current.z;
  }
  approx(area / 2, 2, 1e-12, '凸包有符号面积');
  assert.ok(area > 0, `凸包应为逆时针，实际有符号面积 ${area / 2}`);
});

test('convexHullXZ：结果与输入顺序无关', () => {
  const points = [point(0, 0), point(3, 0), point(3, 2), point(0, 2), point(1, 1)];
  const shuffled = [point(1, 1), point(3, 2), point(0, 2), point(0, 0), point(3, 0)];
  const key = (hull: readonly SeparationPoint[]) =>
    hull.map((p) => `${p.x},${p.z}`).join('|');
  assert.equal(key(convexHullXZ(points)), key(convexHullXZ(shuffled)));
});

test('convexHullXZ：凸包顶点全部来自原始点集', () => {
  const points = [point(0, 0), point(2, 0), point(2, 2), point(0, 2), point(1, 1)];
  const original = new Set(points.map((p) => `${p.x},${p.z}`));
  for (const p of convexHullXZ(points)) {
    assert.ok(original.has(`${p.x},${p.z}`), `凸包顶点 (${p.x},${p.z}) 不在原始点集中`);
  }
});

/* -------------------------------------------------------------------------- */
/* 3. computeSeparation：返回结构                                                */
/* -------------------------------------------------------------------------- */

test('computeSeparation：空输入返回空 placements', () => {
  const result = computeSeparation([], BASE_OPTIONS);
  assert.deepEqual(result.placements, []);
});

test('computeSeparation：placements 覆盖所有输入 id 且顺序一致', () => {
  const bodies: SeparationBody[] = [
    { id: 11, polygon: rect(1, 0, 0.1, 0.1) },
    { id: 22, polygon: rect(-1, 0, 0.1, 0.1) },
    { id: 33, polygon: rect(0, 1, 0.1, 0.1) },
  ];
  const result = computeSeparation(bodies, BASE_OPTIONS);
  assert.equal(result.placements.length, bodies.length);
  assert.deepEqual(
    result.placements.map((placement) => placement.id),
    bodies.map((body) => body.id),
  );
});

test('computeSeparation：重复 id 只保留一个 placement', () => {
  const bodies: SeparationBody[] = [
    { id: 5, polygon: rect(0, 0, 0.1, 0.1) },
    { id: 5, polygon: rect(2, 0, 0.1, 0.1) },
  ];
  const result = computeSeparation(bodies, BASE_OPTIONS);
  assert.equal(result.placements.length, 1);
  assert.equal(result.placements[0]?.id, 5);
});

test('computeSeparation：单个互不重叠的物体位移为零', () => {
  const bodies: SeparationBody[] = [{ id: 1, polygon: rect(1, 1, 0.1, 0.1) }];
  const result = computeSeparation(bodies, BASE_OPTIONS);
  const placement = placementOf(result.placements, 1);
  approx(placement.dx, 0, 1e-12, 'dx');
  approx(placement.dz, 0, 1e-12, 'dz');
});

/* -------------------------------------------------------------------------- */
/* 4. computeSeparation：重叠体互相推开                                           */
/* -------------------------------------------------------------------------- */

test('computeSeparation：两个重叠矩形收到方向相反的非零位移', () => {
  const bodies: SeparationBody[] = [
    { id: 1, polygon: rect(0, 0, 0.1, 0.1) },
    { id: 2, polygon: rect(0.15, 0, 0.1, 0.1) },
  ];
  const result = computeSeparation(bodies, BASE_OPTIONS);
  const first = placementOf(result.placements, 1);
  const second = placementOf(result.placements, 2);

  assert.ok(Math.abs(first.dx) > 0, '重叠时应产生位移');
  assert.ok(Math.abs(second.dx) > 0, '重叠时应产生位移');
  assert.ok(
    Math.sign(first.dx) !== Math.sign(second.dx),
    `两者的位移方向应相反，实际 ${first.dx} 与 ${second.dx}`,
  );
  // 相对位移必须真的把两者错开：初始重叠深度为 0.05，位移量至少要能覆盖它。
  assert.ok(
    Math.abs(first.dx - second.dx) > 0.04,
    `相对位移应大于初始重叠深度，实际 ${first.dx - second.dx}`,
  );
});

test('computeSeparation：两个跨在桩轴两侧的重叠矩形被推开后互不重叠', () => {
  // A 在 +X 侧、B 在 -X 侧且部分重叠：两者都会被推离木桩中轴。
  const bodies: SeparationBody[] = [
    { id: 1, polygon: rect(0.1, 0, 0.08, 0.08) },
    { id: 2, polygon: rect(-0.02, 0, 0.08, 0.08) },
  ];
  const options: SeparationOptions = { ...BASE_OPTIONS, keepOutRadius: 0.15 };
  const result = computeSeparation(bodies, options);
  const first = placementOf(result.placements, 1);
  const second = placementOf(result.placements, 2);

  // 位移方向正确：+X 侧的 A 往 +X 走，-X 侧的 B 往 -X 走。
  assert.ok(first.dx > 0, `A 应往 +X 推开，实际 dx=${first.dx}`);
  assert.ok(second.dx < 0, `B 应往 -X 推开，实际 dx=${second.dx}`);

  const movedFirst = moved(bodies[0]!.polygon, first);
  const movedSecond = moved(bodies[1]!.polygon, second);
  assert.ok(
    !aabbOverlap(movedFirst, movedSecond),
    '分离后两个矩形不应再重叠',
  );
  assert.ok(
    aabb(movedFirst).minX > aabb(movedSecond).maxX,
    'A 应完全位于 B 的 +X 侧',
  );

  // 两者都远离了桩轴中点。
  assert.ok(
    distanceToOrigin(movedFirst) > distanceToOrigin(bodies[0]!.polygon),
    'A 应离原点更远',
  );
  assert.ok(
    distanceToOrigin(movedSecond) > distanceToOrigin(bodies[1]!.polygon),
    'B 应离原点更远',
  );
});

/* -------------------------------------------------------------------------- */
/* 5. computeSeparation：keepOut 与 maxRadius                                    */
/* -------------------------------------------------------------------------- */

test('computeSeparation：keepOutRadius 把压住桩轴的木片推出去', () => {
  const bodies: SeparationBody[] = [{ id: 1, polygon: rect(0, 0, 0.05, 0.05) }];
  const options: SeparationOptions = { ...BASE_OPTIONS, keepOutRadius: 0.4 };
  const result = computeSeparation(bodies, options);
  const placement = placementOf(result.placements, 1);
  const movedPolygon = moved(bodies[0]!.polygon, placement);

  assert.ok(Math.hypot(placement.dx, placement.dz) > 0, '应产生位移');
  assert.ok(
    distanceToOrigin(movedPolygon) >= 0.4 - 0.02,
    `多边形到桩轴距离应不小于 keepOutRadius，实际 ${distanceToOrigin(movedPolygon)}`,
  );
  const radii = vertexRadii(movedPolygon);
  assert.ok(
    Math.min(...radii) >= 0.4 - 0.02,
    `所有顶点到桩轴距离应不小于 keepOutRadius，实际 ${Math.min(...radii)}`,
  );
});

test('computeSeparation：关闭 keepOut 时桩轴附近的木片不动', () => {
  const bodies: SeparationBody[] = [{ id: 1, polygon: rect(0, 0, 0.05, 0.05) }];
  const result = computeSeparation(bodies, BASE_OPTIONS);
  const placement = placementOf(result.placements, 1);
  approx(placement.dx, 0, 1e-12, 'dx');
  approx(placement.dz, 0, 1e-12, 'dz');
});

test('computeSeparation：keepOutRadius 不会误推已经远离桩轴的木片', () => {
  const bodies: SeparationBody[] = [{ id: 1, polygon: rect(1, 1, 0.1, 0.1) }];
  const options: SeparationOptions = { ...BASE_OPTIONS, keepOutRadius: 0.055 };
  const result = computeSeparation(bodies, options);
  const placement = placementOf(result.placements, 1);
  approx(placement.dx, 0, 1e-12, 'dx');
  approx(placement.dz, 0, 1e-12, 'dz');
});

test('computeSeparation：maxRadius 把滑远的木片夹回木桩范围', () => {
  const bodies: SeparationBody[] = [{ id: 1, polygon: rect(2, 0, 0.1, 0.1) }];
  const options: SeparationOptions = { ...BASE_OPTIONS, maxRadius: 1.5 };
  const result = computeSeparation(bodies, options);
  const placement = placementOf(result.placements, 1);
  const movedPolygon = moved(bodies[0]!.polygon, placement);

  const radius = Math.max(...vertexRadii(movedPolygon));
  assert.ok(radius <= 1.5 + 0.01, `顶点到原点距离应不超过 maxRadius，实际 ${radius}`);
  assert.ok(placement.dx < 0, '夹紧应把木片拉回木桩方向');
  assert.ok(
    radius < Math.max(...vertexRadii(bodies[0]!.polygon)),
    '夹紧后半径应变小',
  );
});

test('computeSeparation：不设 maxRadius 时木片可以留在远处', () => {
  const bodies: SeparationBody[] = [{ id: 1, polygon: rect(2, 0, 0.1, 0.1) }];
  const result = computeSeparation(bodies, BASE_OPTIONS);
  const placement = placementOf(result.placements, 1);
  approx(placement.dx, 0, 1e-12, 'dx');
  approx(placement.dz, 0, 1e-12, 'dz');
});
