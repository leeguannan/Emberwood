import {
  AdditiveBlending,
  BufferAttribute,
  CircleGeometry,
  Color,
  CylinderGeometry,
  IcosahedronGeometry,
  Euler,
  Group,
  InstancedMesh,
  Matrix4,
  Mesh,
  MeshStandardMaterial,
  PointLight,
  Quaternion,
  Sprite,
  SpriteMaterial,
  Vector3,
} from 'three';

import { CAMPFIRE } from '../config.ts';
import type { PbrTextureSet } from '../types.ts';
import type { CampfireTextureSet } from './textures.ts';
import { randomUnit, randomUnit2 } from './random.ts';

/**
 * 篝火火塘：炭床地面 + 炭块颗粒 + 覆雪花岗岩围石 + 交叉焦裂木柴 + 暖光晕。
 *
 * 视觉目标：火塘不是一个"洞 + 几个锥体"，而是有层次、有材质对比、有余温呼吸的
 * 实景——灰烬炭床（龟裂红热）→ 碎炭颗粒 → 花岗岩围石（顶部积雪）→
 * 焦黑开裂的交叉木柴（缝隙透出橙红火纹）→ 叠加在整组之上的加法暖光晕。
 */

/** 火塘实例。 */
export interface CampfirePit {
  /** 火塘根节点。 */
  readonly group: Group;
  /** 围石数量。 */
  readonly stoneCount: number;
  /** 交叉木柴数量。 */
  readonly logCount: number;
  /** 炭块颗粒数量。 */
  readonly coalChunkCount: number;
  /** 火焰主光源。 */
  readonly light: PointLight;
  /** 更新动画（传入累计秒数）。 */
  update(elapsedSeconds: number): void;
  /** 释放所有几何体、材质与贴图引用。 */
  dispose(): void;
}

/** 创建火塘。 */
export function createCampfirePit(options: {
  /** 篝火贴图库。 */
  readonly textures: CampfireTextureSet;
  /** 树皮 PBR 贴图（可选，用于焦黑木柴的表面细节）。 */
  readonly barkMaps?: PbrTextureSet;
}): CampfirePit {
  const { textures } = options;
  const group = new Group();
  group.name = 'campfire-pit';

  const disposables: { dispose(): void }[] = [];

  /* ---------------------------------------------------------------------- */
  /* 炭床地面：下凹的灰烬盘 + 龟裂红热 emissiveMap                           */
  /* ---------------------------------------------------------------------- */
  const bedGeometry = new CircleGeometry(CAMPFIRE.pitRadius, 96);
  {
    const position = bedGeometry.getAttribute('position');
    for (let index = 0; index < position.count; index += 1) {
      const x = position.getX(index);
      const y = position.getY(index);
      const radius = Math.min(Math.hypot(x, y) / CAMPFIRE.pitRadius, 1);
      position.setZ(index, -CAMPFIRE.pitDepth * (1 - radius * radius));
    }
    position.needsUpdate = true;
    bedGeometry.computeVertexNormals();
  }
  bedGeometry.rotateX(-Math.PI / 2);

  const bedMaterial = new MeshStandardMaterial({
    map: textures.coalBedAlbedo,
    emissiveMap: textures.coalBedEmissive,
    emissive: new Color(0xffffff),
    emissiveIntensity: CAMPFIRE.coalBedEmissiveIntensity,
    roughness: 0.96,
    metalness: 0,
    color: new Color(0xb9b2aa),
  });
  textures.coalBedAlbedo.repeat.set(2.4, 2.4);
  textures.coalBedEmissive.repeat.set(2.4, 2.4);

  const bed = new Mesh(bedGeometry, bedMaterial);
  bed.name = 'campfire-coal-bed';
  bed.receiveShadow = true;
  group.add(bed);
  disposables.push(bedGeometry, bedMaterial);

  /* ---------------------------------------------------------------------- */
  /* 灰烬过渡圈：把炭床边缘柔和地融进雪地                                    */
  /* ---------------------------------------------------------------------- */
  const haloGeometry = new CircleGeometry(CAMPFIRE.pitRadius * 1.34, 64);
  {
    const position = haloGeometry.getAttribute('position');
    const colors = new Float32Array(position.count * 4);
    for (let index = 0; index < position.count; index += 1) {
      const x = position.getX(index);
      const y = position.getY(index);
      const radius = Math.min(Math.hypot(x, y) / (CAMPFIRE.pitRadius * 1.34), 1);
      const inner = Math.min(radius / 0.74, 1);
      colors[index * 4] = 0.34;
      colors[index * 4 + 1] = 0.31;
      colors[index * 4 + 2] = 0.29;
      colors[index * 4 + 3] = 0.62 * (1 - inner) * (1 - inner);
    }
    haloGeometry.setAttribute('color', new BufferAttribute(colors, 4));
  }
  haloGeometry.rotateX(-Math.PI / 2);
  haloGeometry.translate(0, 0.004, 0);
  const haloMaterial = new MeshStandardMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    roughness: 1,
    metalness: 0,
  });
  const halo = new Mesh(haloGeometry, haloMaterial);
  halo.name = 'campfire-ash-halo';
  group.add(halo);
  disposables.push(haloGeometry, haloMaterial);

  /* ---------------------------------------------------------------------- */
  /* 炭块颗粒：散落在炭床上的碎炭                                           */
  /* ---------------------------------------------------------------------- */
  const chunkGeometry = new IcosahedronGeometry(1, 0);
  const chunkMaterial = new MeshStandardMaterial({
    color: new Color(0xffffff),
    roughness: 0.9,
    metalness: 0,
    emissive: new Color(0xff5a1e),
    emissiveIntensity: 0.22,
  });
  const chunks = new InstancedMesh(chunkGeometry, chunkMaterial, CAMPFIRE.coalChunkCount);
  chunks.name = 'campfire-coal-chunks';
  chunks.castShadow = true;
  chunks.receiveShadow = true;
  const chunkMatrix = new Matrix4();
  const chunkQuaternion = new Quaternion();
  const chunkPosition = new Vector3();
  const chunkScale = new Vector3();
  for (let index = 0; index < CAMPFIRE.coalChunkCount; index += 1) {
    const angle = randomUnit(index * 3.7 + 0.13) * Math.PI * 2;
    const distance = Math.sqrt(randomUnit(index * 5.1 + 2.71)) * CAMPFIRE.coalBedRadius * 0.9;
    const radius =
      CAMPFIRE.coalChunkRadiusMin +
      (CAMPFIRE.coalChunkRadiusMax - CAMPFIRE.coalChunkRadiusMin) *
        randomUnit(index * 7.3 + 4.19);
    const x = Math.cos(angle) * distance;
    const z = Math.sin(angle) * distance;
    const dip = -CAMPFIRE.pitDepth * (1 - (distance / CAMPFIRE.pitRadius) ** 2);
    chunkPosition.set(x, dip + radius * 0.42, z);
    chunkQuaternion.setFromEuler(
      new Euler(
        randomUnit(index * 11.1) * Math.PI,
        randomUnit(index * 13.7) * Math.PI,
        randomUnit(index * 17.9) * Math.PI,
        'XYZ',
      ),
    );
    chunkScale.set(radius, radius * 0.72, radius * (0.85 + 0.3 * randomUnit(index * 19.3)));
    chunkMatrix.compose(chunkPosition, chunkQuaternion, chunkScale);
    chunks.setMatrixAt(index, chunkMatrix);
    // 三成炭块带余烬红，其余是冷灰炭。
    const ember = randomUnit(index * 23.1 + 6.3) > 0.7;
    chunks.setColorAt(
      index,
      ember
        ? new Color(0x7a3312)
        : new Color(0x1d1a18).lerp(new Color(0x4a453f), randomUnit(index * 29.7)),
    );
  }
  chunks.instanceMatrix.needsUpdate = true;
  if (chunks.instanceColor) chunks.instanceColor.needsUpdate = true;
  group.add(chunks);
  disposables.push(chunkGeometry, chunkMaterial);

  /* ---------------------------------------------------------------------- */
  /* 围石：12 块花岗岩，顶部覆雪                                            */
  /* ---------------------------------------------------------------------- */
  const graniteMaterial = new MeshStandardMaterial({
    color: new Color(CAMPFIRE.graniteBaseColor),
    vertexColors: true,
    roughness: 0.95,
    metalness: 0.04,
  });
  const snowMaterial = new MeshStandardMaterial({
    color: new Color(0xeaf1fa),
    roughness: 0.86,
    metalness: 0,
  });
  disposables.push(graniteMaterial, snowMaterial);

  for (let index = 0; index < CAMPFIRE.stoneCount; index += 1) {
    const angle = (index / CAMPFIRE.stoneCount) * Math.PI * 2 + (randomUnit(index * 2.9) - 0.5) * 0.12;
    const distance = CAMPFIRE.pitRadius + CAMPFIRE.stoneRadius * 0.78;
    const stone = buildGraniteStone(index);
    const stoneMesh = new Mesh(stone.geometry, graniteMaterial);
    stoneMesh.name = `campfire-stone-${index}`;
    // 每块石头的宽高与朝向都做自然随机起伏：一圈完全一样的规整石头
    // 会读成「围栏」，而不是天然散落的火塘围石。
    const widthScale = 1 + (randomUnit(index * 61.3 + 4.7) - 0.5) * CAMPFIRE.stoneWidthJitter;
    const heightScale = 1 + (randomUnit(index * 67.9 + 8.1) - 0.5) * CAMPFIRE.stoneHeightJitter;
    const tiltX = (randomUnit(index * 71.3 + 2.3) - 0.5) * 0.26;
    const tiltZ = (randomUnit(index * 73.1 + 6.7) - 0.5) * 0.26;
    const yaw = randomUnit(index * 31.7) * Math.PI * 2;
    const radiusX = CAMPFIRE.stoneRadius * widthScale;
    const radiusZ = CAMPFIRE.stoneRadius * (2 - widthScale);
    const halfHeight = CAMPFIRE.stoneHeight * heightScale;
    // 半埋进雪面：几何底面落在雪面下 stoneSinkDepth，石头是「坐」在雪里的。
    const stoneY = halfHeight * 0.42 - CAMPFIRE.stoneSinkDepth;
    stoneMesh.position.set(Math.cos(angle) * distance, stoneY, Math.sin(angle) * distance);
    stoneMesh.rotation.set(tiltX, yaw, tiltZ);
    stoneMesh.scale.set(radiusX, halfHeight, radiusZ);
    // 围石不投影：它围在火心正中间，一旦投影就会在雪地上射出 12 条笔直黑辐条。
    stoneMesh.receiveShadow = true;
    group.add(stoneMesh);
    disposables.push(stone.geometry);

    // 雪帽：贴合石顶轮廓的薄雪壳，宽度略小于石身（不能宽成蘑菇帽）。
    const cap = buildSnowCap(index);
    const capMesh = new Mesh(cap.geometry, snowMaterial);
    capMesh.name = `campfire-stone-cap-${index}`;
    capMesh.position.set(Math.cos(angle) * distance, stoneY, Math.sin(angle) * distance);
    capMesh.rotation.set(tiltX, yaw, tiltZ);
    capMesh.scale.set(radiusX * 0.9, halfHeight * 0.62, radiusZ * 0.9);
    capMesh.receiveShadow = true;
    group.add(capMesh);
    disposables.push(cap.geometry);
  }

  /* ---------------------------------------------------------------------- */
  /* 交叉木柴：6 根，3 对 X 交叉，焦黑开裂                                   */
  /* ---------------------------------------------------------------------- */
  const charMaterial = new MeshStandardMaterial({
    color: new Color(0x6b4f3b),
    emissiveMap: textures.charEmissive,
    // 焦黑木柴内部仍有余烬：暗红自发光让木柴在背光面也保持"炭火"质感。
    emissive: new Color(0xd4461a),
    emissiveIntensity: CAMPFIRE.charEmissiveIntensity,
    roughness: 0.82,
    metalness: 0,
  });
  if (options.barkMaps) {
    charMaterial.map = options.barkMaps.albedo;
    charMaterial.normalMap = options.barkMaps.normalMap;
    charMaterial.roughnessMap = options.barkMaps.roughnessMap;
    charMaterial.normalScale.set(1.4, 1.4);
  }
  textures.charEmissive.repeat.set(1.2, 2.6);
  disposables.push(charMaterial);

  const logTopHeight = Math.sqrt(
    Math.max(
      CAMPFIRE.logLength * CAMPFIRE.logLength -
        (CAMPFIRE.logFootRadius - CAMPFIRE.logTopRadius) ** 2,
      0.01,
    ),
  );
  const logGeometries: CylinderGeometry[] = [];
  for (let index = 0; index < CAMPFIRE.logCount; index += 1) {
    const geometry = buildCharredLog(index);
    logGeometries.push(geometry);
    const angle = (index / CAMPFIRE.logCount) * Math.PI * 2;
    const foot = new Vector3(
      Math.cos(angle) * CAMPFIRE.logFootRadius,
      0,
      Math.sin(angle) * CAMPFIRE.logFootRadius,
    );
    const top = new Vector3(
      Math.cos(angle + Math.PI) * CAMPFIRE.logTopRadius,
      logTopHeight,
      Math.sin(angle + Math.PI) * CAMPFIRE.logTopRadius,
    );
    const direction = top.clone().sub(foot);
    const length = direction.length();
    const mesh = new Mesh(geometry, charMaterial);
    mesh.name = `campfire-log-${index}`;
    mesh.scale.set(1, length / CAMPFIRE.logLength, 1);
    mesh.position.copy(foot).add(top).multiplyScalar(0.5);
    mesh.quaternion.setFromUnitVectors(new Vector3(0, 1, 0), direction.normalize());
    mesh.castShadow = true;
    mesh.receiveShadow = true;
    group.add(mesh);
    disposables.push(geometry);
  }

  /* ---------------------------------------------------------------------- */
  /* 暖光晕：叠加在整组之上的加法 Sprite                                     */
  /* ---------------------------------------------------------------------- */
  const glowSprites: Sprite[] = [];
  const glowScales = CAMPFIRE.glowScales;
  const glowOpacities = CAMPFIRE.glowOpacities;
  for (let index = 0; index < CAMPFIRE.glowLayers; index += 1) {
    const material = new SpriteMaterial({
      map: textures.glow,
      color: new Color(0xffb066),
      blending: AdditiveBlending,
      transparent: true,
      depthWrite: false,
      depthTest: true,
      opacity: glowOpacities[index] ?? 0.2,
    });
    const sprite = new Sprite(material);
    sprite.name = `campfire-glow-${index}`;
    sprite.position.set(0, 0.42 + index * 0.08, 0);
    sprite.scale.setScalar(glowScales[index] ?? 2);
    sprite.renderOrder = 30 + index;
    group.add(sprite);
    glowSprites.push(sprite);
    disposables.push(material);
  }

  /* ---------------------------------------------------------------------- */
  /* 火焰主光源                                                              */
  /* ---------------------------------------------------------------------- */
  const light = new PointLight(0xff8a3a, CAMPFIRE.fireLightIntensity, CAMPFIRE.fireLightDistance, 2);
  // 炭床余烬补光：从炭床向上打，给木柴腹面与围石内壁一层暖橙反光，
  // 否则背光的木柴会塌成纯黑剪影。
  const emberLight = new PointLight(0xff5a1e, CAMPFIRE.emberLightIntensity, 3.4, 2);
  emberLight.position.set(0, 0.14, 0);
  light.name = 'campfire-fire-light';
  light.position.set(0, 0.52, 0);
  // 火焰主光**不投阴影**。
  //
  // 点光源就坐在火塘正中央，围石与交叉木柴围着它一圈：任何一圈遮挡物
  // 都会在雪地上投出一条笔直的黑色辐条，12 块围石就是 12 条硬辐条，
  // 读起来像「雪地裂了」而不是「火在烧」。
  //
  // 方向感交给月光平行光（CampfireScene 的 moon，PCFSoftShadowMap），
  // 火焰只负责「暖色衰减」，不负责「投影」。
  light.castShadow = false;
  group.add(light);
  group.add(emberLight);

  return {
    group,
    stoneCount: CAMPFIRE.stoneCount,
    logCount: CAMPFIRE.logCount,
    coalChunkCount: CAMPFIRE.coalChunkCount,
    light,
    update(elapsedSeconds: number): void {
      // 余烬呼吸：多正弦叠加，避免单频的机械感。
      const emberPulse =
        0.5 +
        0.32 * Math.sin(elapsedSeconds * CAMPFIRE.coalPulseHz * Math.PI * 2) +
        0.18 * Math.sin(elapsedSeconds * 1.37 + 1.1);
      bedMaterial.emissiveIntensity =
        CAMPFIRE.coalBedEmissiveIntensity * (0.55 + 0.75 * emberPulse);
      chunkMaterial.emissiveIntensity = 0.06 + 0.34 * emberPulse;
      charMaterial.emissiveIntensity =
        CAMPFIRE.charEmissiveIntensity *
        (0.4 + 1.2 * emberPulse * (0.7 + 0.3 * Math.sin(elapsedSeconds * 8.4)));

      const flamePulse =
        0.5 +
        0.34 * Math.sin(elapsedSeconds * CAMPFIRE.lightPulseHz * Math.PI * 2) +
        0.16 * Math.sin(elapsedSeconds * 5.3 + 0.6);
      light.intensity =
        CAMPFIRE.fireLightIntensity * (1 - CAMPFIRE.fireLightPulseDepth + CAMPFIRE.fireLightPulseDepth * 2 * flamePulse);
      light.position.x = CAMPFIRE.windDirection.x * 0.06 * flamePulse;
      light.position.z = CAMPFIRE.windDirection.z * 0.06 * flamePulse;
      emberLight.intensity = CAMPFIRE.emberLightIntensity * (0.7 + 0.45 * emberPulse);

      for (let index = 0; index < glowSprites.length; index += 1) {
        const sprite = glowSprites[index];
        if (!sprite) continue;
        const base = glowScales[index] ?? 2;
        const baseOpacity = glowOpacities[index] ?? 0.2;
        const breathe = 1 + 0.09 * Math.sin(elapsedSeconds * 2.4 + index * 1.3);
        sprite.scale.setScalar(base * breathe);
        (sprite.material as SpriteMaterial).opacity = baseOpacity * (0.72 + 0.5 * flamePulse);
      }
    },
    dispose(): void {
      for (const item of disposables) item.dispose();
      group.clear();
    },
  };
}

/**
 * 构建一块不规则花岗岩。
 *
 * 顶点沿法线做确定性扰动得到粗糙岩面，底部被压平以贴合地面，
 * 顶点色给出花岗岩的灰度色差。
 */
function buildGraniteStone(index: number): { geometry: IcosahedronGeometry } {
  const geometry = new IcosahedronGeometry(1, 3);
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  for (let vertex = 0; vertex < position.count; vertex += 1) {
    const x = position.getX(vertex);
    const y = position.getY(vertex);
    const z = position.getZ(vertex);
    // 抖动必须只依赖「原始位置」：二十面体是非索引几何，同一位置会出现多次，
    // 若按顶点序号抖动，相邻面会被撕开，渲染成满屏黑色裂缝。
    const jitter =
      1 + (randomUnit2(x * 7.3, y * 5.1 + z * 3.7, index * 41.3 + 17) - 0.5) * 0.12;
    let nx = x * jitter;
    let ny = y * jitter;
    let nz = z * jitter;
    // 压平底部：石头坐实在地面上，而不是浮在球体上。
    // 用连续权重过渡，硬阈值会在赤道留下一圈尖锐折痕，看起来像碎钻。
    if (ny < 0) {
      const squash = 0.42 + 0.58 * smoothstep(-0.95, 0.02, ny);
      ny *= squash;
    }
    position.setXYZ(vertex, nx, ny, nz);
    // 顶点色必须随「位置」变化而不是随顶点序号变化：
    // 二十面体是非索引几何，按序号取随机会让每个三角形各自明暗不一，石头看起来像碎钻。
    const shade =
      0.86 + randomUnit2(x * 2.7, z * 2.7 + y * 1.9, index * 43.7 + 17) * 0.22;
    const brightness = shade * CAMPFIRE.graniteVertexBrightness;
    colors[vertex * 3] = brightness * 0.96;
    colors[vertex * 3 + 1] = brightness;
    colors[vertex * 3 + 2] = brightness * 1.06;
  }
  position.needsUpdate = true;
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
  // 不调用 computeVertexNormals：二十面体自带球面法线，保留它才能得到圆润的岩面，
  // 重算法线会让每个三角面独立着色，看起来像碎钻而不是石头。
  return { geometry };
}

/** 平滑阶跃插值（0 → edge0，1 → edge1），用于连续过渡。 */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - edge0) / (edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/** 构建石块顶部的雪帽（浅碟状壳）。 */
function buildSnowCap(index: number): { geometry: IcosahedronGeometry } {
  const geometry = new IcosahedronGeometry(1, 3);
  const position = geometry.getAttribute('position');
  for (let vertex = 0; vertex < position.count; vertex += 1) {
    const x = position.getX(vertex);
    const y = position.getY(vertex);
    const z = position.getZ(vertex);
    const jitter =
      1 + (randomUnit2(x * 7.3, y * 5.1 + z * 3.7, index * 47.9 + 23) - 0.5) * 0.16;
    position.setXYZ(vertex, x * jitter, Math.max(y * jitter, -0.05) * 0.9, z * jitter);
  }
  position.needsUpdate = true;
  // 同样保留球面平滑法线，雪帽是积雪，不是碎面。
  return { geometry };
}

/**
 * 构建一根焦黑木柴。
 *
 * 圆柱沿轴向做正弦弯曲（真实木柴的天然弧度），端面略微收细。
 */
function buildCharredLog(index: number): CylinderGeometry {
  const geometry = new CylinderGeometry(
    CAMPFIRE.logDiameter * 0.5,
    CAMPFIRE.logDiameter * 0.42,
    CAMPFIRE.logLength,
    12,
    10,
  );
  const position = geometry.getAttribute('position');
  const bend = (randomUnit(index * 53.3) - 0.5) * 0.16;
  for (let vertex = 0; vertex < position.count; vertex += 1) {
    const x = position.getX(vertex);
    const y = position.getY(vertex);
    const z = position.getZ(vertex);
    const t = y / CAMPFIRE.logLength + 0.5;
    const offset = Math.sin(t * Math.PI) * bend;
    const twist = Math.sin(t * Math.PI) * 0.12 * (randomUnit(index * 59.1) - 0.5) * 2;
    position.setXYZ(vertex, x + offset, y, z + twist);
  }
  position.needsUpdate = true;
  geometry.computeVertexNormals();
  return geometry;
}

