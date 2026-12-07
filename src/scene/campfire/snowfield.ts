import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  Color,
  ConeGeometry,
  CylinderGeometry,
  Group,
  Mesh,
  MeshStandardMaterial,
  PlaneGeometry,
  Points,
  ShaderMaterial,
  SphereGeometry,
} from 'three';

import { CAMPFIRE } from '../config.ts';
import { randomUnit } from './random.ts';
import { fbm2 } from './textures.ts';
import type { CampfireTextureSet } from './textures.ts';

/**
 * 雪原环境：起伏雪地 + 雪堆丘陵 + 远景针叶林剪影 + 暴风雪飘雪。
 *
 * 雪地不是一块平板：近处平坦（营地可站立），远处以分形噪声隆起成雪丘，
 * 配合低饱和的冷蓝灰材质与月光，把暖色篝火衬托成画面唯一暖源。
 */

/** 雪原实例。 */
export interface CampfireSnowfield {
  /** 雪原根节点。 */
  readonly group: Group;
  /** 雪堆丘陵数量。 */
  readonly driftCount: number;
  /** 飘雪粒子数量。 */
  readonly snowfallCount: number;
  /** 更新动画（传入累计秒数）。 */
  update(elapsedSeconds: number): void;
  /** 释放几何体与材质。 */
  dispose(): void;
}

/** 创建雪原。 */
export function createCampfireSnowfield(options: {
  /** 篝火贴图库。 */
  readonly textures: CampfireTextureSet;
}): CampfireSnowfield {
  const group = new Group();
  group.name = 'campfire-snowfield';
  const disposables: { dispose(): void }[] = [];

  /* ---------------------------------------------------------------------- */
  /* 雪地：远处隆起的分形起伏，近处保持营地平整                                */
  /* ---------------------------------------------------------------------- */
  const groundGeometry = new PlaneGeometry(74, 74, 118, 118);
  {
    const position = groundGeometry.getAttribute('position');
    const colors = new Float32Array(position.count * 3);
    for (let index = 0; index < position.count; index += 1) {
      const x = position.getX(index);
      const y = position.getY(index);
      const distance = Math.hypot(x, y);
      const far = smoothstep(3.5, 15, distance);
      const noise = fbm2(x * 0.08 + 12.5, y * 0.08 + 4.25, 4, 77, 4) - 0.5;
      const ripple = fbm2(x * 0.31 + 3.5, y * 0.31 + 8.75, 4, 421, 3) - 0.5;
      position.setZ(index, (noise * 2.6 + ripple * 0.5) * far - far * 0.15);

      // 顶点色：营地中心的雪被踩踏过（略暗、略暖），向外逐渐转成冷白，
      // 再往远处压成夜色里的深蓝灰。整张雪地因此有连续的明暗过渡，
      // 不需要再额外铺一块硬边圆盘（那块圆盘就是原来雪地上那道突兀白圈）。
      const trampled = 1 - smoothstep(0.6, 3.4, distance);
      const night = smoothstep(9, 30, distance);
      const grain = fbm2(x * 0.55 + 3.1, y * 0.55 + 6.7, 4, 913, 3);
      const shade = 0.92 + grain * 0.16 - trampled * 0.16 - night * 0.34;
      // 踩踏区偏暖（雪被压实后反照灰土），远处偏冷蓝。
      colors[index * 3] = shade * (1 - night * 0.06 + trampled * 0.05);
      colors[index * 3 + 1] = shade * (1 + night * 0.01);
      colors[index * 3 + 2] = shade * (1 + night * 0.12 - trampled * 0.05);
    }
    position.needsUpdate = true;
    groundGeometry.setAttribute('color', new BufferAttribute(colors, 3));
    groundGeometry.computeVertexNormals();
  }
  groundGeometry.rotateX(-Math.PI / 2);
  const groundMaterial = new MeshStandardMaterial({
    color: new Color(CAMPFIRE.snowGroundColor),
    vertexColors: true,
    roughness: 0.93,
    metalness: 0,
  });
  const ground = new Mesh(groundGeometry, groundMaterial);
  ground.name = 'campfire-snow-ground';
  ground.receiveShadow = true;
  group.add(ground);
  disposables.push(groundGeometry, groundMaterial);

  /* ---------------------------------------------------------------------- */
  /* 雪堆丘陵                                                                  */
  /* ---------------------------------------------------------------------- */
  const driftMaterial = new MeshStandardMaterial({
    color: new Color(CAMPFIRE.snowDriftColor),
    roughness: 0.9,
    metalness: 0,
  });
  disposables.push(driftMaterial);

  for (let index = 0; index < CAMPFIRE.snowDriftCount; index += 1) {
    const angle = randomUnit(index * 7.3 + 1.1) * Math.PI * 2;
    const distance = 7.5 + randomUnit(index * 11.9 + 2.7) * 12;
    const radius =
      CAMPFIRE.snowDriftRadius * (0.34 + 0.66 * randomUnit(index * 13.7 + 5.3));
    const geometry = new SphereGeometry(1, 22, 12, 0, Math.PI * 2, 0, Math.PI * 0.5);
    const position = geometry.getAttribute('position');
    for (let vertex = 0; vertex < position.count; vertex += 1) {
      const x = position.getX(vertex);
      const y = position.getY(vertex);
      const z = position.getZ(vertex);
      const jitter = 1 + (randomUnit(index * 23.3 + vertex * 0.41) - 0.5) * 0.22;
      position.setXYZ(vertex, x * jitter, y * jitter * (0.42 + 0.3 * randomUnit(index * 29.1)), z * jitter);
    }
    position.needsUpdate = true;
    geometry.computeVertexNormals();
    const drift = new Mesh(geometry, driftMaterial);
    drift.name = `campfire-snow-drift-${index}`;
    drift.position.set(Math.cos(angle) * distance, -0.15, Math.sin(angle) * distance);
    drift.scale.set(radius, radius * (0.55 + 0.4 * randomUnit(index * 31.7)), radius);
    drift.rotation.y = randomUnit(index * 37.9) * Math.PI * 2;
    drift.receiveShadow = true;
    group.add(drift);
    disposables.push(geometry);
  }

  /* ---------------------------------------------------------------------- */
  /* 远景针叶林：被雪与雾吞没的暗色剪影，撑起雪原纵深                          */
  /* ---------------------------------------------------------------------- */
  // 树冠分两种材质：下层是压暗的冷绿（夜色里的针叶），上层是带月光冷蓝的
  // 雪顶。纯黑的三角锥读起来是「贴上去的剪影」，加上雪顶才有厚度。
  const treeMaterial = new MeshStandardMaterial({
    color: new Color(0x22303a),
    roughness: 1,
    metalness: 0,
    flatShading: true,
  });
  const snowCapMaterial = new MeshStandardMaterial({
    // 冷蓝白：月光的颜色，不是纯白。纯白在夜景里会立刻跳出画面。
    color: new Color(0x9fb6cf),
    roughness: 0.88,
    metalness: 0,
    flatShading: true,
  });
  const trunkMaterial = new MeshStandardMaterial({
    color: new Color(0x241f1c),
    roughness: 1,
    metalness: 0,
  });
  disposables.push(treeMaterial, snowCapMaterial, trunkMaterial);

  const treeCount = 16;
  const radiusScale = 0.62;
  const heightScale = 1.85;
  const coneGeometries = [0, 1, 2].map((tier) => {
    const scale = 1 - tier * 0.27;
    const geometry = new ConeGeometry(radiusScale * scale, heightScale * scale, 7);
    return geometry;
  });
  // 雪顶：比树冠略小、略高的锥体，压在树冠顶上形成「帽檐」。
  const snowCapGeometries = [0, 1, 2].map((tier) => {
    const scale = 1 - tier * 0.27;
    const geometry = new ConeGeometry(radiusScale * scale * 0.82, heightScale * scale * 0.42, 7);
    return geometry;
  });
  disposables.push(...coneGeometries, ...snowCapGeometries);
  const trunkGeometry = new CylinderGeometry(0.07, 0.1, 0.6, 6);
  disposables.push(trunkGeometry);

  for (let index = 0; index < treeCount; index += 1) {
    const angle = (index / treeCount) * Math.PI * 2 + randomUnit(index * 41.3) * 0.3;
    const distance = 12 + randomUnit(index * 43.7 + 3.3) * 12;
    const scale = 0.85 + randomUnit(index * 47.1 + 7.7) * 0.9;
    const tree = new Group();
    tree.name = `campfire-spruce-${index}`;
    tree.position.set(Math.cos(angle) * distance, -0.1, Math.sin(angle) * distance);
    tree.scale.setScalar(scale);
    tree.rotation.y = randomUnit(index * 53.9) * Math.PI * 2;

    const trunk = new Mesh(trunkGeometry, trunkMaterial);
    trunk.position.y = 0.3;
    tree.add(trunk);

    for (let tier = 0; tier < coneGeometries.length; tier += 1) {
      const geometry = coneGeometries[tier];
      const capGeometry = snowCapGeometries[tier];
      if (!geometry || !capGeometry) continue;
      const coneY = 0.62 + tier * 0.72 * (1 - tier * 0.1);
      const cone = new Mesh(geometry, treeMaterial);
      cone.name = `campfire-spruce-cone-${index}-${tier}`;
      cone.position.y = coneY;
      tree.add(cone);
      // 雪顶只盖住树冠的上半段：帽尖与树冠顶点精确重合，帽体紧裹树冠上段。
      //
      // 偏移量必须按**当前层**的锥体高度算，绝不能借用整棵树的随机 scale：
      // tree.scale.setScalar(scale) 已经同时缩放了 cone 与 cap 的局部坐标，
      // 两者的相对位置只由各自的局部 y 决定。若把整棵树的 scale 当成锥体高度，
      // 树越大帽子抬得越高，帽底会整体高出树冠顶点，变成飘在半空的三角帽
      // （scale 大到 1.75 且 tier 高时，偏移量甚至超过整层锥体的高度）。
      const tierScale = 1 - tier * 0.27;
      const coneHeight = heightScale * tierScale;
      const cap = new Mesh(capGeometry, snowCapMaterial);
      cap.name = `campfire-spruce-cap-${index}-${tier}`;
      // 帽高 H_cap = 0.42 * coneHeight：
      //   帽尖 = coneY + 0.29 * coneHeight + 0.21 * coneHeight = coneY + 0.5 * coneHeight
      //         = 树冠顶点（coneY + coneHeight / 2），帽尖与树尖精确相接；
      //   帽底 = coneY + 0.29 * coneHeight - 0.21 * coneHeight = coneY + 0.08 * coneHeight
      //         严格低于树冠顶点，帽子不会浮空。
      cap.position.y = coneY + coneHeight * 0.29;
      tree.add(cap);
    }
    group.add(tree);
  }

  /* ---------------------------------------------------------------------- */
  /* 暴风雪飘雪                                                                  */
  /* ---------------------------------------------------------------------- */
  const snowCount = CAMPFIRE.snowfallCount;
  const snowPositions = new Float32Array(snowCount * 3);
  const snowParams = new Float32Array(snowCount * 4);
  const fallSpan = 9;
  for (let index = 0; index < snowCount; index += 1) {
    const angle = randomUnit(index * 61.1) * Math.PI * 2;
    const distance = Math.sqrt(randomUnit(index * 67.3 + 1.7)) * CAMPFIRE.snowfallRadius;
    snowPositions[index * 3] = Math.cos(angle) * distance;
    snowPositions[index * 3 + 1] = randomUnit(index * 71.7 + 2.9) * fallSpan;
    snowPositions[index * 3 + 2] = Math.sin(angle) * distance;
    snowParams[index * 4] = 0.55 + randomUnit(index * 73.9 + 4.1) * 0.9;
    snowParams[index * 4 + 1] = 0;
    snowParams[index * 4 + 2] = 0.4 + randomUnit(index * 79.3 + 6.7) * 0.9;
    snowParams[index * 4 + 3] = randomUnit(index * 83.7 + 8.3);
  }

  const snowGeometry = new BufferGeometry();
  snowGeometry.setAttribute('position', new BufferAttribute(snowPositions, 3));
  snowGeometry.setAttribute('aSnowParams', new BufferAttribute(snowParams, 4));

  const snowMaterial = new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uFallSpeed: { value: CAMPFIRE.snowfallFallSpeed },
      uWindSpeed: { value: CAMPFIRE.snowfallWindSpeed },
      uRadius: { value: CAMPFIRE.snowfallRadius },
      uSpan: { value: fallSpan },
      uMap: { value: options.textures.snowSprite },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uFallSpeed;
      uniform float uWindSpeed;
      uniform float uRadius;
      uniform float uSpan;

      attribute vec4 aSnowParams;

      varying float vAlpha;

      void main() {
        float speed = aSnowParams.x;
        float size = aSnowParams.z;
        float phase = aSnowParams.w;

        float fall = uTime * uFallSpeed * speed;
        float y = mod(position.y - fall + phase * uSpan, uSpan);

        // 横向被风持续推移，超出半径后从另一侧卷入。
        float wrapped = mod(position.x + uWindSpeed * uTime + uRadius, uRadius * 2.0) - uRadius;
        vec3 displaced = vec3(wrapped, y, position.z);
        displaced.z += sin(uTime * 0.7 + phase * 6.2831) * 0.42 * size;
        displaced.x += sin(uTime * 1.1 + phase * 4.1) * 0.16 * size;

        vec4 viewPosition = modelViewMatrix * vec4(displaced, 1.0);
        float distanceScale = 190.0 / max(-viewPosition.z, 0.1);
        gl_PointSize = clamp(size * distanceScale * 0.9, 1.0, 12.0);
        gl_Position = projectionMatrix * viewPosition;

        // 远处的雪更淡（与雾一致），近处更清晰。
        vAlpha = 0.28 + 0.5 * (1.0 - smoothstep(2.0, 16.0, -viewPosition.z));
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;

      varying float vAlpha;

      void main() {
        vec4 sprite = texture2D(uMap, gl_PointCoord);
        if (sprite.a <= 0.01) {
          discard;
        }
        gl_FragColor = vec4(sprite.rgb, sprite.a * vAlpha);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });

  const snowfall = new Points(snowGeometry, snowMaterial);
  snowfall.name = 'campfire-snowfall';
  snowfall.frustumCulled = false;
  snowfall.renderOrder = 40;
  group.add(snowfall);
  disposables.push(snowGeometry, snowMaterial);

  /* ---------------------------------------------------------------------- */
  /* 营地中心的踏雪凹面                                                       */
  /* ---------------------------------------------------------------------- */
  // 原来这里铺了一块半径 1.55m 的**不透明纯白圆盘**（campfire-snow-pad），
  // 结果在雪地上留下一圈生硬的白色边缘，像贴了张纸。
  // 现在改成一块半径更大、边缘按 smoothstep 淡出的薄凹面：
  // 中心略低（被踩实）、颜色略暖，外圈完全透明，融进雪地本身。
  const padRadius = CAMPFIRE.pitRadius * 2.1;
  const padGeometry = new CircleGeometry(padRadius, 64);
  {
    const position = padGeometry.getAttribute('position');
    const colors = new Float32Array(position.count * 4);
    for (let index = 0; index < position.count; index += 1) {
      const x = position.getX(index);
      const y = position.getY(index);
      const radius = Math.min(Math.hypot(x, y) / padRadius, 1);
      // 中心下沉一点点，外圈抬起一点点，形成连续的浅碟。
      position.setZ(index, -0.012 * (1 - radius * radius));
      const fade = 1 - smoothstep(0.35, 1, radius);
      colors[index * 4] = 0.74;
      colors[index * 4 + 1] = 0.78;
      colors[index * 4 + 2] = 0.86;
      colors[index * 4 + 3] = fade * 0.55;
    }
    padGeometry.setAttribute('color', new BufferAttribute(colors, 4));
  }
  padGeometry.rotateX(-Math.PI / 2);
  const padMaterial = new MeshStandardMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    roughness: 0.95,
    metalness: 0,
  });
  const pad = new Mesh(padGeometry, padMaterial);
  pad.name = 'campfire-snow-pad';
  pad.position.y = 0.006;
  pad.receiveShadow = true;
  group.add(pad);
  disposables.push(padGeometry, padMaterial);

  return {
    group,
    driftCount: CAMPFIRE.snowDriftCount,
    snowfallCount: snowCount,
    update(elapsedSeconds: number): void {
      const uniforms = snowMaterial.uniforms;
      const timeUniform = uniforms['uTime'];
      if (timeUniform) {
        (timeUniform as { value: number }).value = elapsedSeconds;
      }
    },
    dispose(): void {
      for (const item of disposables) item.dispose();
      group.clear();
    },
  };
}

/** 平滑阶跃（`edge0 < edge1`）。 */
function smoothstep(edge0: number, edge1: number, x: number): number {
  if (edge1 === edge0) return x < edge0 ? 0 : 1;
  const t = Math.min(Math.max((x - edge0) / (edge1 - edge0), 0), 1);
  return t * t * (3 - 2 * t);
}
