import test from 'node:test';
import assert from 'node:assert/strict';

import { FORBIDDEN_SCENE_KEYWORDS } from './config.ts';
import { collectPurityViolations, type PurityNode } from './purity.ts';

/* -------------------------------------------------------------------------- */
/* 测试辅助：构造场景树                                                         */
/* -------------------------------------------------------------------------- */

function node(
  name: string,
  children: readonly PurityNode[] = [],
  materialNames?: readonly string[],
): PurityNode {
  return materialNames === undefined
    ? { name, children }
    : { name, children, materialNames };
}

function isPure(violations: string[]): boolean {
  return violations.length === 0;
}

/* -------------------------------------------------------------------------- */
/* 1. 纯净场景树                                                                */
/* -------------------------------------------------------------------------- */

test('collectPurityViolations：纯净的场景树返回空数组', () => {
  const tree = node('ChoppingScene', [
    node('Stump', [node('BarkSurface'), node('TopFace', [], ['EndGrainMaterial'])]),
    node('Ground', [node('SawdustPool', [], ['SawdustMaterial'])]),
    node('WoodPile', [node('Log_0', [], ['BarkMaterial', 'HeartwoodMaterial'])]),
  ]);
  const violations = collectPurityViolations(tree);
  assert.ok(Array.isArray(violations), '应返回数组');
  assert.ok(isPure(violations), `纯净场景不应有违规，实际 ${JSON.stringify(violations)}`);
});

test('collectPurityViolations：没有子节点与材质名的根节点也是纯净的', () => {
  assert.ok(isPure(collectPurityViolations(node('EmptyScene'))));
});

/* -------------------------------------------------------------------------- */
/* 2. 节点名命中                                                                */
/* -------------------------------------------------------------------------- */

test('collectPurityViolations：节点名命中禁用词时报违规', () => {
  const tree = node('ChoppingScene', [node('Campfire', [node('FlameMesh')])]);
  const violations = collectPurityViolations(tree);

  assert.ok(violations.length > 0, '应报告违规');
  assert.ok(
    violations.some((violation) => violation.includes('Campfire')),
    `违规描述应包含节点名，实际 ${JSON.stringify(violations)}`,
  );
  assert.ok(
    violations.some((violation) => violation.includes('campfire')),
    `违规描述应包含命中的关键字，实际 ${JSON.stringify(violations)}`,
  );
});

test('collectPurityViolations：大小写不敏感地命中 BonFire', () => {
  const violations = collectPurityViolations(node('BonFire'));
  assert.ok(violations.length > 0, '应报告违规');
  assert.ok(
    violations.every((violation) => violation.includes('BonFire')),
    `每条违规都应指明节点名，实际 ${JSON.stringify(violations)}`,
  );
  assert.ok(
    violations.some((violation) => violation.includes('"bonfire"')),
    `应命中 bonfire 关键字，实际 ${JSON.stringify(violations)}`,
  );
});

test('collectPurityViolations：中文禁用词命中', () => {
  const violations = collectPurityViolations(node('篝火堆'));
  assert.ok(violations.length > 0, '应报告违规');
  assert.ok(
    violations.some((violation) => violation.includes('篝火')),
    `违规描述应包含中文关键字，实际 ${JSON.stringify(violations)}`,
  );
});

test('collectPurityViolations：递归进入深层子节点', () => {
  const tree = node('Root', [
    node('Level1', [
      node('Level2', [node('Level3', [node('Level4_Fire', [], ['SafeMaterial'])])]),
    ]),
  ]);
  const violations = collectPurityViolations(tree);

  assert.ok(violations.length > 0, '深层节点命中也应被报告');
  assert.ok(
    violations.some((violation) => violation.includes('Level4_Fire')),
    `应报告最深层节点，实际 ${JSON.stringify(violations)}`,
  );
});

test('collectPurityViolations：违规描述带场景树路径', () => {
  const tree = node('Root', [node('Child', [node('FirePit')])]);
  const violations = collectPurityViolations(tree);
  assert.ok(
    violations.some((violation) => violation.includes('Root/Child/FirePit')),
    `违规描述应包含完整路径，实际 ${JSON.stringify(violations)}`,
  );
});

/* -------------------------------------------------------------------------- */
/* 3. 材质名命中                                                                */
/* -------------------------------------------------------------------------- */

test('collectPurityViolations：材质名命中禁用词时报违规', () => {
  const tree = node('ChoppingScene', [
    node('MysteriousMesh', [], ['EmberGlowMaterial']),
  ]);
  const violations = collectPurityViolations(tree);

  assert.ok(violations.length > 0, '应报告违规');
  assert.ok(
    violations.some(
      (violation) => violation.includes('EmberGlowMaterial') && violation.includes('MysteriousMesh'),
    ),
    `违规描述应同时指明节点名与材质名，实际 ${JSON.stringify(violations)}`,
  );
});

test('collectPurityViolations：节点名干净但材质名违规也算违规', () => {
  const clean = collectPurityViolations(node('WoodPiece', [], ['BarkMaterial']));
  assert.ok(isPure(clean), '干净材质不应触发违规');

  const dirty = collectPurityViolations(node('WoodPiece', [], ['FireMaterial']));
  assert.ok(dirty.length > 0, '材质名违规应被报告');
});

test('collectPurityViolations：同一节点多个材质全部违规都会被报告', () => {
  const violations = collectPurityViolations(
    node('WoodPiece', [], ['FlameMaterial', 'EmberMaterial']),
  );
  assert.ok(
    violations.some((violation) => violation.includes('FlameMaterial')),
    `应报告 FlameMaterial，实际 ${JSON.stringify(violations)}`,
  );
  assert.ok(
    violations.some((violation) => violation.includes('EmberMaterial')),
    `应报告 EmberMaterial，实际 ${JSON.stringify(violations)}`,
  );
});

/* -------------------------------------------------------------------------- */
/* 4. 自定义禁用词                                                              */
/* -------------------------------------------------------------------------- */

test('collectPurityViolations：自定义 keywords 生效', () => {
  const tree = node('LavaFlow', [node('MoltenPool', [], ['CrustMaterial'])]);
  const violations = collectPurityViolations(tree, ['lava', 'molten']);
  assert.ok(violations.length > 0, '应报告违规');
  assert.ok(
    violations.some((violation) => violation.includes('LavaFlow')),
    `应报告 LavaFlow，实际 ${JSON.stringify(violations)}`,
  );
  assert.ok(
    violations.some((violation) => violation.includes('MoltenPool')),
    `应报告 MoltenPool，实际 ${JSON.stringify(violations)}`,
  );
});

test('collectPurityViolations：自定义 keywords 会覆盖默认词表', () => {
  const tree = node('Campfire');
  assert.ok(
    collectPurityViolations(tree, ['lava']).length === 0,
    '自定义词表不含 campfire 时不应报违规',
  );
  assert.ok(
    collectPurityViolations(tree).length > 0,
    '默认词表应能命中 campfire',
  );
});

test('collectPurityViolations：默认词表来自 config.FORBIDDEN_SCENE_KEYWORDS', () => {
  assert.ok(FORBIDDEN_SCENE_KEYWORDS.length > 0, '禁用词表不应为空');
  assert.ok(
    FORBIDDEN_SCENE_KEYWORDS.includes('篝火'),
    '默认禁用词应包含「篝火」',
  );
  assert.ok(
    FORBIDDEN_SCENE_KEYWORDS.includes('bonfire'),
    '默认禁用词应包含 bonfire',
  );
});

/* -------------------------------------------------------------------------- */
/* 5. 共享节点与循环引用                                                        */
/* -------------------------------------------------------------------------- */

test('collectPurityViolations：同一子节点被多处引用只报告一次且不死循环', () => {
  const shared = node('FireNode');
  const tree = node('Root', [shared, node('Branch', [shared]), shared]);
  const violations = collectPurityViolations(tree);

  assert.equal(violations.length, 1, `共享节点只应报告一次，实际 ${JSON.stringify(violations)}`);
  assert.ok(violations[0]?.includes('FireNode'));
});

test('collectPurityViolations：父子互相引用时安全返回', () => {
  const rootChildren: PurityNode[] = [];
  const root: PurityNode = { name: 'Root', children: rootChildren };
  const child: PurityNode = { name: 'Child', children: [root] };
  rootChildren.push(child);

  const violations = collectPurityViolations(root);
  assert.ok(Array.isArray(violations), '循环引用应安全返回数组');
  assert.ok(isPure(violations), '循环引用本身不含违规');
});

test('collectPurityViolations：循环引用中的违规节点仍会被报告且只报一次', () => {
  const rootChildren: PurityNode[] = [];
  const root: PurityNode = { name: 'Root', children: rootChildren };
  const child: PurityNode = { name: 'BlazeNode', children: [root] };
  rootChildren.push(child);

  const violations = collectPurityViolations(root);
  assert.equal(violations.length, 1, `应只报告一次，实际 ${JSON.stringify(violations)}`);
  assert.ok(violations[0]?.includes('BlazeNode'));
});
