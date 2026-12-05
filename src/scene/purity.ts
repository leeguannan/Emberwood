/**
 * Emberwood（燃薪）· 场景纯净校验（纯 TS，可被 node:test 直接单测）
 *
 * 硬指标：ChoppingScene 绝不出现篝火。
 * 校验方式：遍历场景图，逐个检查节点名与材质名是否命中禁用词表
 * （`config.FORBIDDEN_SCENE_KEYWORDS`）。
 *
 * 与篝火场景的互斥关系（已确认）：
 * - `CampfireScene` 以火塘为场景主体，节点名与材质名必然命中篝火词表；
 * - 因此 `CampfireScene` 与 `ChoppingScene` **不可挂进同一棵场景图**——
 *   后者启动时的纯净校验会直接判定违规。
 * - 两者在实现上各自持有独立的 `THREE.Scene` 与 renderer，不共享场景图；
 *   切换场景 = 销毁当前场景并新建另一棵，而不是把节点互相 `add` 过去。
 */

import { FORBIDDEN_SCENE_KEYWORDS } from './config.ts';

/** 场景图节点的最小结构（THREE.Object3D 天然满足）。 */
export interface PurityNode {
  readonly name: string;
  readonly children: readonly PurityNode[];
  /** 可选的材质名（用于捕捉「篝火火焰」这类只体现在材质上的违规）。 */
  readonly materialNames?: readonly string[];
}

function includesKeyword(text: string, keyword: string): boolean {
  return text.toLowerCase().includes(keyword.toLowerCase());
}

/**
 * 收集场景中的纯净违规项。
 *
 * @returns 违规描述列表；空数组代表纯净。
 */
export function collectPurityViolations(
  root: PurityNode,
  keywords: readonly string[] = FORBIDDEN_SCENE_KEYWORDS,
): string[] {
  const violations: string[] = [];
  const visited = new Set<PurityNode>();

  const walk = (node: PurityNode, path: string): void => {
    if (visited.has(node)) return;
    visited.add(node);

    const label = path === '' ? (node.name || '(anonymous)') : `${path}/${node.name || '(anonymous)'}`;
    for (const keyword of keywords) {
      if (includesKeyword(node.name, keyword)) {
        violations.push(`${label} (节点名命中 "${keyword}")`);
      }
      for (const materialName of node.materialNames ?? []) {
        if (includesKeyword(materialName, keyword)) {
          violations.push(`${label} (材质名 "${materialName}" 命中 "${keyword}")`);
        }
      }
    }

    for (const child of node.children ?? []) {
      walk(child, label);
    }
  };

  walk(root, '');
  return violations;
}
