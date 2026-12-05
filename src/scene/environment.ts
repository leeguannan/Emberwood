/**
 * Emberwood（燃薪）· 劈柴专注视角 · 林间场景与灯光
 *
 * 本模块只负责「静态环境」：林间空地（地面）、森林环带（树）、木屑池、
 * 地面散落柴根，以及灯光管线（太阳 / 半球 / 树冠斑驳光 + 弱补光）
 * 与 RoomEnvironment PMREM 环境贴图。
 *
 * 明确不做：篝火 / 火堆 / 火焰任何物件（劈柴专注视角只有林间空地）；
 * 柴垛、劈砍闭环、木桩由并行模块负责，本文件不重复产出，避免场景里出现两份。
 *
 * 所有可调数值一律取自 `config.ts`；本文件内部只保留少量「结构性常量」
 * （随机种子、平坦区半径等），不引入新的视觉调参入口。
 */

import {
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  CylinderGeometry,
  DataTexture,
  DirectionalLight,
  DoubleSide,
  Group,
  HemisphereLight,
  InstancedMesh,
  LinearFilter,
  LinearMipmapLinearFilter,
  Matrix4,
  Mesh,
  MeshBasicMaterial,
  Object3D,
  PMREMGenerator,
  Quaternion,
  RGBAFormat,
  SphereGeometry,
  SpotLight,
  UnsignedByteType,
  Vector3,
} from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';

import type { EnvironmentOptions, EnvironmentResult } from './types.ts';
import {
  CANOPY,
  GROUND,
  GROUND_ROOTS,
  LIGHTING,
  MATERIALS,
  PILE,
  SAWDUST,
} from './config.ts';

/* -------------------------------------------------------------------------- */
/* 内部常量                                                                    */
/* -------------------------------------------------------------------------- */

/** 地面起伏噪声种子（内部固定，保证每次加载完全一致）。 */
const GROUND_NOISE_SEED = 0x51a7c0;
/** 木桩中心完全压平的半径（m）：该范围内地面基本水平，保证木桩不悬空。 */
const GROUND_FLAT_RADIUS = 1.2;
/** 地面起伏由压平区过渡到完整起伏的半径（m）。 */
const GROUND_FALL_OFF_RADIUS = 6.5;
/** 森林环带随机种子（内部固定）。 */
const FOREST_SEED = 0x2f6d19;
/** 树木数量区间（棵）。 */
const TREE_COUNT_MIN = 44;
const TREE_COUNT_MAX = 64;
/** 树木之间的最小间距（m），避免树干互相穿插。 */
const TREE_MIN_GAP = 1.75;
/** 树木分布的外沿系数（相对 `forestOuterRadius`）：树集中在近中景，外圈留给林墙。 */
const TREE_OUTER_FACTOR = 0.86;
/** 林下灌木数量（个）：用于把背景补成密林而不是稀疏杆子。 */
const UNDERSTORY_COUNT = 58;
/**
 * 远景林墙：位于森林外沿的一圈高大树冠团块。
 * 它不承担"树"的数量，只负责遮住地平线，让背景读作密林而不是稀疏杆子。
 */
const CANOPY_WALL_INNER = 21.6;
const CANOPY_WALL_OUTER = 25.6;
/** 林墙的圈数。 */
const CANOPY_WALL_RINGS = 3;
/** 林墙团块的目标角间距（m）：越小越密，背景越厚。 */
const CANOPY_WALL_SPACING = 3.6;
/** 地面散落柴根：木桩中心最小避让半径（m）。 */
const ROOT_KEEP_OUT_CENTER = 1.0;
/** 地面散落柴根：柴垛锚点最小避让半径（m）。 */
const ROOT_KEEP_OUT_PILE = 1.2;
/** 场景对象统一命名前缀（避开场景纯净红线的关键字）。 */
const NODE_PREFIX = 'forest-';

/* -------------------------------------------------------------------------- */
/* 数值工具                                                                    */
/* -------------------------------------------------------------------------- */

/** 区间钳制。 */
function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/** 平滑阶跃（Hermite），edge0 < edge1。 */
function smoothstep(edge0: number, edge1: number, x: number): number {
  const span = edge1 - edge0;
  if (span === 0) {
    return x < edge0 ? 0 : 1;
  }
  const t = clamp((x - edge0) / span, 0, 1);
  return t * t * (3 - 2 * t);
}

/**
 * 确定性伪随机数发生器（mulberry32）。
 * 同一个种子永远给出同一串数字，保证场景每次加载完全一致。
 */
function createRandom(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 二维整数哈希，返回 0..1。 */
function hash2D(x: number, y: number, seed: number): number {
  let h = Math.imul(x | 0, 374761393) ^ Math.imul(y | 0, 668265263) ^ Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

/** 二维值噪声（双线性 + smoothstep 插值），返回 0..1。 */
function valueNoise2D(x: number, y: number, seed: number): number {
  const xi = Math.floor(x);
  const yi = Math.floor(y);
  const xf = x - xi;
  const yf = y - yi;
  const u = xf * xf * (3 - 2 * xf);
  const v = yf * yf * (3 - 2 * yf);
  const n00 = hash2D(xi, yi, seed);
  const n10 = hash2D(xi + 1, yi, seed);
  const n01 = hash2D(xi, yi + 1, seed);
  const n11 = hash2D(xi + 1, yi + 1, seed);
  const a = n00 + (n10 - n00) * u;
  const b = n01 + (n11 - n01) * u;
  return a + (b - a) * v;
}

/** 分形叠加噪声，返回 0..1。 */
function fbm2D(x: number, y: number, seed: number, octaves: number): number {
  let sum = 0;
  let amp = 0.5;
  let freq = 1;
  let norm = 0;
  for (let i = 0; i < octaves; i += 1) {
    sum += valueNoise2D(x * freq, y * freq, seed + i * 7919) * amp;
    norm += amp;
    amp *= 0.5;
    freq *= 2.03;
  }
  return norm > 0 ? sum / norm : 0;
}

/** 点到线段（XZ 平面）的最短距离。 */
function distancePointToSegment(
  px: number,
  pz: number,
  ax: number,
  az: number,
  bx: number,
  bz: number,
): number {
  const dx = bx - ax;
  const dz = bz - az;
  const lenSq = dx * dx + dz * dz;
  let t = lenSq > 0 ? ((px - ax) * dx + (pz - az) * dz) / lenSq : 0;
  t = clamp(t, 0, 1);
  return Math.hypot(px - (ax + dx * t), pz - (az + dz * t));
}

/* -------------------------------------------------------------------------- */
/* 地面高度场                                                                  */
/* -------------------------------------------------------------------------- */

/**
 * 地面高度场：径向抬升 + 分形噪声位移。
 *
 * - 半径 `GROUND_FLAT_RADIUS` 内完全水平，保证木桩与地面贴合、不悬空；
 * - 起伏幅度不超过 `GROUND.relief`（径向抬升 55% + 噪声 45%）；
 * - 外圈缓慢抬升，把林间空地自然过渡成森林坡地。
 */
function groundHeightAt(x: number, z: number): number {
  const radius = Math.hypot(x, z);
  const flat = smoothstep(GROUND_FLAT_RADIUS, GROUND_FALL_OFF_RADIUS, radius);
  const lift = GROUND.relief * 0.55 * smoothstep(GROUND.clearingRadius * 0.5, GROUND.forestOuterRadius, radius);
  const noise = fbm2D(x * 0.13, z * 0.13, GROUND_NOISE_SEED, 3) * 2 - 1;
  return GROUND.y + lift + noise * GROUND.relief * 0.45 * flat;
}

/* -------------------------------------------------------------------------- */
/* 径向网格                                                                    */
/* -------------------------------------------------------------------------- */

/** 径向网格描述。 */
interface RadialGridSpec {
  /** 内半径（m），0 表示从原点起。 */
  readonly rInner: number;
  /** 外半径（m）。 */
  readonly rOuter: number;
  /** 径向分段数。 */
  readonly rings: number;
  /** 环向分段数。 */
  readonly segments: number;
  /** 高度采样。 */
  readonly heightAt: (x: number, z: number) => number;
  /** 可选顶点色（含 alpha）。 */
  readonly colorAt?: (x: number, z: number, radius: number) => readonly [number, number, number, number];
  /** 径向分布指数：1 = 均匀，>1 更靠近中心。 */
  readonly bias?: number;
}

/** 确保网格法线朝上（+Y）。 */
function ensureUpwardNormals(geometry: BufferGeometry): void {
  geometry.computeVertexNormals();
  const normals = geometry.getAttribute('normal');
  let sum = 0;
  for (let i = 0; i < normals.count; i += 1) {
    sum += normals.getY(i);
  }
  if (sum >= 0) {
    return;
  }
  const index = geometry.getIndex();
  if (!index) {
    return;
  }
  const array = index.array;
  for (let i = 0; i < array.length; i += 3) {
    const swap = array[i + 1];
    array[i + 1] = array[i + 2];
    array[i + 2] = swap;
  }
  index.needsUpdate = true;
  geometry.computeVertexNormals();
}

/**
 * 生成同心圆径向网格（地面圆盘 / 过渡环都用它）。
 * 中心使用独立顶点，避免退化三角形；法线统一朝上。
 */
function buildRadialGrid(spec: RadialGridSpec): BufferGeometry {
  const { rInner, rOuter, rings, segments, heightAt } = spec;
  const bias = spec.bias ?? 1;
  const hasColor = spec.colorAt !== undefined;
  const positions: number[] = [];
  const uvs: number[] = [];
  const colors: number[] = [];
  const indices: number[] = [];
  const invDiameter = 1 / (rOuter * 2);

  const pushVertex = (x: number, z: number): number => {
    const index = positions.length / 3;
    positions.push(x, heightAt(x, z), z);
    uvs.push(x * invDiameter + 0.5, z * invDiameter + 0.5);
    if (hasColor && spec.colorAt) {
      const color = spec.colorAt(x, z, Math.hypot(x, z));
      colors.push(color[0], color[1], color[2], color[3]);
    }
    return index;
  };

  const ringRadius = (i: number): number => {
    const t = i / rings;
    return rInner + (rOuter - rInner) * Math.pow(t, bias);
  };

  const ringIndices: number[][] = [];
  const firstRing = rInner <= 0 ? 1 : 0;
  if (rInner <= 0) {
    ringIndices.push([pushVertex(0, 0)]);
  }

  for (let i = firstRing; i <= rings; i += 1) {
    const radius = ringRadius(i);
    const ring: number[] = [];
    for (let j = 0; j <= segments; j += 1) {
      const angle = (j / segments) * Math.PI * 2;
      ring.push(pushVertex(Math.cos(angle) * radius, Math.sin(angle) * radius));
    }
    ringIndices.push(ring);
  }

  // 中心扇面。
  if (ringIndices.length > 1 && ringIndices[0].length === 1) {
    const center = ringIndices[0][0];
    const first = ringIndices[1];
    for (let j = 0; j < segments; j += 1) {
      indices.push(center, first[j + 1], first[j]);
    }
  }

  // 环带四边形。
  const quadStart = ringIndices.length > 1 && ringIndices[0].length === 1 ? 2 : 1;
  for (let i = quadStart; i < ringIndices.length; i += 1) {
    const inner = ringIndices[i - 1];
    const outer = ringIndices[i];
    for (let j = 0; j < segments; j += 1) {
      indices.push(inner[j], outer[j + 1], outer[j]);
      indices.push(inner[j], inner[j + 1], outer[j + 1]);
    }
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(new Float32Array(positions), 3));
  geometry.setAttribute('uv', new BufferAttribute(new Float32Array(uvs), 2));
  if (hasColor) {
    geometry.setAttribute('color', new BufferAttribute(new Float32Array(colors), 4));
  }
  geometry.setIndex(indices);
  ensureUpwardNormals(geometry);
  geometry.computeBoundingSphere();
  return geometry;
}

/* -------------------------------------------------------------------------- */
/* 树冠斑驳 cookie                                                             */
/* -------------------------------------------------------------------------- */

/**
 * 程序化生成树冠斑驳光影贴图（SpotLight.map）。
 *
 * 不依赖 `textures.ts` 的 `canopyCookie`（并行开发、接口未定），这里用
 * `DataTexture` + 纯 TS 噪声现场烘一张：暗部打底 + `CANOPY.blobs` 个柔边亮斑，
 * 模拟阳光穿过树冠缝隙的斑驳光影。参数全部取自 `config.CANOPY`。
 */
function createCanopyCookie(): DataTexture {
  const size = CANOPY.textureSize;
  const rand = createRandom(CANOPY.seed);
  const pixels = new Float32Array(size * size);

  // 暗部打底 + 低频块状噪声，避免暗部完全死平。
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const grain = hash2D(x >> 3, y >> 3, CANOPY.seed);
      pixels[y * size + x] = 0.14 + grain * 0.1;
    }
  }

  // 亮斑（树叶缝隙漏下来的阳光）。
  const softness = clamp(CANOPY.blobSoftness, 0.01, 0.99);
  const inner = (1 - softness) * (1 - softness);
  for (let b = 0; b < CANOPY.blobs; b += 1) {
    const cx = rand() * size;
    const cy = rand() * size;
    const radius = CANOPY.blobRadius * size * (0.55 + rand() * 0.9);
    const peak = 0.72 + rand() * 0.28;
    const reach = Math.ceil(radius);
    const y0 = Math.floor(cy - reach);
    const y1 = Math.ceil(cy + reach);
    const x0 = Math.floor(cx - reach);
    const x1 = Math.ceil(cx + reach);
    const invRadiusSq = 1 / (radius * radius);
    for (let y = y0; y < y1; y += 1) {
      const py = y < 0 ? y + size : y >= size ? y - size : y;
      for (let x = x0; x < x1; x += 1) {
        const px = x < 0 ? x + size : x >= size ? x - size : x;
        const dx = x - cx;
        const dy = y - cy;
        const d2 = (dx * dx + dy * dy) * invRadiusSq;
        if (d2 >= 1) {
          continue;
        }
        const weight = d2 <= inner ? 1 : 1 - smoothstep(inner, 1, d2);
        const target = weight * peak;
        const slot = py * size + px;
        if (target > pixels[slot]) {
          pixels[slot] = target;
        }
      }
    }
  }

  // 径向压暗：贴图四角对应聚光锥之外，压暗可避免出现方形硬边。
  const half = size * 0.5;
  const data = new Uint8Array(size * size * 4);
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const nx = (x + 0.5 - half) / half;
      const ny = (y + 0.5 - half) / half;
      const vignette = 1 - 0.55 * smoothstep(0.5, 1, Math.hypot(nx, ny));
      const value = clamp(pixels[y * size + x] * vignette, 0, 1);
      const byte = Math.round(value * 255);
      const offset = (y * size + x) * 4;
      data[offset] = byte;
      data[offset + 1] = byte;
      data[offset + 2] = byte;
      data[offset + 3] = 255;
    }
  }

  const texture = new DataTexture(data, size, size, RGBAFormat, UnsignedByteType);
  texture.name = `${NODE_PREFIX}canopy-cookie`;
  texture.generateMipmaps = true;
  texture.minFilter = LinearMipmapLinearFilter;
  texture.magFilter = LinearFilter;
  texture.needsUpdate = true;
  return texture;
}

/* -------------------------------------------------------------------------- */
/* 森林环带                                                                    */
/* -------------------------------------------------------------------------- */

/** 单棵树的参数。 */
interface TreeSpec {
  readonly x: number;
  readonly z: number;
  readonly height: number;
  readonly trunkRadius: number;
  readonly crownSpread: number;
  readonly layers: number;
  readonly trunkTop: number;
}

/**
 * 在林间空地之外按确定性随机分布树木。
 * 半径取 `clearingRadius` → `forestOuterRadius * TREE_OUTER_FACTOR` 的平方根分布
 * （略微偏外圈），并用最小间距做拒绝采样，避免树干挤在一起。
 */
function createTreeSpecs(rand: () => number): TreeSpec[] {
  const count = TREE_COUNT_MIN + Math.floor(rand() * (TREE_COUNT_MAX - TREE_COUNT_MIN + 1));
  const specs: TreeSpec[] = [];
  const rMin = GROUND.clearingRadius * 1.03;
  const rMax = GROUND.forestOuterRadius * TREE_OUTER_FACTOR;
  let attempts = 0;

  while (specs.length < count && attempts < count * 40) {
    attempts += 1;
    const radius = rMin + (rMax - rMin) * Math.sqrt(rand());
    const angle = rand() * Math.PI * 2;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;

    let overlapped = false;
    for (const other of specs) {
      if (Math.hypot(other.x - x, other.z - z) < TREE_MIN_GAP) {
        overlapped = true;
        break;
      }
    }
    if (overlapped) {
      continue;
    }

    const height = 5 + rand() * 6;
    specs.push({
      x,
      z,
      height,
      trunkRadius: 0.12 + rand() * 0.2,
      crownSpread: 1.6 + rand() * 1.8,
      layers: 2 + Math.floor(rand() * 3),
      // 树冠起点压到树高的 38%~50%：树干露下半截，剪影读作树而不是杆子。
      trunkTop: height * (0.38 + rand() * 0.12),
    });
  }
  return specs;
}

/* -------------------------------------------------------------------------- */
/* 工厂                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 创建「劈柴专注视角」的林间场景环境。
 *
 * 产出：林间空地地面、森林环带（合并几何）、木屑池与碎屑、地面散落柴根、
 * 太阳 / 半球 / 树冠斑驳光三盏灯、弱补光，以及 RoomEnvironment PMREM 环境贴图。
 */
export function createEnvironment(options: EnvironmentOptions): EnvironmentResult {
  const { materials, renderer } = options;
  const envMapIntensity = options.envMapIntensity ?? MATERIALS.envMapIntensity;

  /** 场景根节点。 */
  const group = new Group();
  group.name = `${NODE_PREFIX}environment`;

  /** 本模块自建的贴图 / 材质 / 几何体，dispose 时统一回收。 */
  const ownedGeometries: BufferGeometry[] = [];
  const ownedMaterials: MeshBasicMaterial[] = [];
  const ownedTextures: DataTexture[] = [];

  /* ---------------------------------------------------------------------- */
  /* 1. 林间空地                                                             */
  /* ---------------------------------------------------------------------- */

  const groundGeometry = buildRadialGrid({
    rInner: 0,
    rOuter: GROUND.forestOuterRadius,
    rings: GROUND.rings,
    segments: GROUND.radialSegments,
    heightAt: groundHeightAt,
    bias: 1.35,
  });
  ownedGeometries.push(groundGeometry);

  const ground = new Mesh(groundGeometry, materials.ground);
  ground.name = `${NODE_PREFIX}ground`;
  ground.receiveShadow = true;
  group.add(ground);

  // 边缘渐隐：外圈用一层顶点色 alpha 的暗色过渡环压暗，
  // 让圆盘边界融进林间阴影，避免露出硬边。
  const veilInner = GROUND.clearingRadius * 0.72;
  const veilOuter = GROUND.forestOuterRadius * 1.004;
  const veilGeometry = buildRadialGrid({
    rInner: veilInner,
    rOuter: veilOuter,
    rings: 22,
    segments: GROUND.radialSegments,
    heightAt: (x, z) => groundHeightAt(x, z) + 0.006,
    bias: 0.85,
    colorAt: (x, z, radius) => {
      const t = smoothstep(veilInner, veilOuter, radius);
      const mottle = fbm2D(x * 0.22, z * 0.22, FOREST_SEED, 2);
      const alpha = clamp(Math.pow(t, 1.35) * 0.92 * (0.78 + 0.22 * mottle), 0, 1);
      return [0.055, 0.075, 0.05, alpha];
    },
  });
  ownedGeometries.push(veilGeometry);

  const veilMaterial = new MeshBasicMaterial({
    vertexColors: true,
    transparent: true,
    depthWrite: false,
    side: DoubleSide,
    toneMapped: false,
  });
  ownedMaterials.push(veilMaterial);

  const groundVeil = new Mesh(veilGeometry, veilMaterial);
  groundVeil.name = `${NODE_PREFIX}ground-veil`;
  groundVeil.renderOrder = 2;
  group.add(groundVeil);

  /* ---------------------------------------------------------------------- */
  /* 2. 森林环带                                                             */
  /* ---------------------------------------------------------------------- */

  const treeRand = createRandom(FOREST_SEED);
  const treeSpecs = createTreeSpecs(treeRand);

  const trunkGeometries: BufferGeometry[] = [];
  const canopyGeometries: BufferGeometry[] = [];
  const up = new Vector3(0, 1, 0);

  for (const tree of treeSpecs) {
    const baseY = groundHeightAt(tree.x, tree.z) - 0.18;

    // 树干：略带锥度的低面数圆柱，向上略微倾斜。
    const trunkHeight = tree.trunkTop + 0.6;
    const trunk = new CylinderGeometry(
      tree.trunkRadius * 0.55,
      tree.trunkRadius,
      trunkHeight,
      9,
      2,
      true,
    );
    trunk.rotateZ((treeRand() - 0.5) * 0.09);
    trunk.rotateX((treeRand() - 0.5) * 0.09);
    trunk.translate(tree.x, baseY + trunkHeight * 0.5, tree.z);
    trunkGeometries.push(trunk);

    // 冠幅半径基准：保证树冠总宽落在 1.6m~3.4m 区间内。
    const crownBase = tree.crownSpread * 0.46;

    // 斜枝：从树干中上部伸出，末端托住树冠，剪影不再是一根光杆。
    const branchCount = 2 + Math.floor(treeRand() * 2);
    for (let b = 0; b < branchCount; b += 1) {
      const attachT = 0.5 + treeRand() * 0.42;
      const attachY = baseY + tree.trunkTop * attachT;
      const angle = treeRand() * Math.PI * 2;
      const length = crownBase * (1.1 + treeRand() * 0.7);
      const tilt = 0.5 + treeRand() * 0.42;
      const direction = new Vector3(
        Math.cos(angle) * Math.sin(tilt),
        Math.cos(tilt),
        Math.sin(angle) * Math.sin(tilt),
      );
      const branch = new CylinderGeometry(
        tree.trunkRadius * 0.16,
        tree.trunkRadius * 0.4,
        length,
        5,
        1,
        true,
      );
      branch.applyQuaternion(new Quaternion().setFromUnitVectors(up, direction));
      branch.translate(
        tree.x + direction.x * length * 0.5,
        attachY + direction.y * length * 0.5,
        tree.z + direction.z * length * 0.5,
      );
      trunkGeometries.push(branch);
    }

    // 树冠：2~4 层，每层由 2~3 个交错的扁球组成；越往上略收窄。
    const crownSpan = Math.min(
      tree.height - tree.trunkTop,
      crownBase * (tree.layers <= 2 ? 2.2 : 3),
    );
    const layerStep = crownSpan / Math.max(1, tree.layers - 1);
    for (let i = 0; i < tree.layers; i += 1) {
      const t = tree.layers === 1 ? 0 : i / (tree.layers - 1);
      const layerY = baseY + tree.trunkTop + crownSpan * t;
      const crownRadius = crownBase * (1.06 - 0.18 * t) * (0.9 + treeRand() * 0.22);
      // 竖直半轴：尽量让上下层咬合，但不超过扁球的观感上限。
      const halfHeight = clamp(
        Math.max(crownRadius * 0.52, layerStep * 0.55),
        crownRadius * 0.5,
        crownRadius * 0.95,
      );
      const blobCount = 2 + (treeRand() < 0.5 ? 1 : 0);
      const layerPhase = treeRand() * Math.PI * 2;
      for (let k = 0; k < blobCount; k += 1) {
        const blobAngle = layerPhase + (k / blobCount) * Math.PI * 2 + (treeRand() - 0.5) * 0.6;
        const blobOffset = crownRadius * (0.18 + treeRand() * 0.42);
        const blob = new SphereGeometry(1, 9, 6);
        blob.scale(
          crownRadius * (0.82 + treeRand() * 0.3),
          halfHeight,
          crownRadius * (0.82 + treeRand() * 0.3),
        );
        blob.rotateY(treeRand() * Math.PI * 2);
        blob.rotateX((treeRand() - 0.5) * 0.4);
        blob.translate(
          tree.x + Math.cos(blobAngle) * blobOffset,
          layerY + (treeRand() - 0.5) * crownRadius * 0.18,
          tree.z + Math.sin(blobAngle) * blobOffset,
        );
        canopyGeometries.push(blob);
      }
    }
  }

  // 远景林墙：森林外沿几圈高大树冠团块，遮住地平线，
  // 让背景读作密林而不是稀疏杆子（不计入树木数量）。
  for (let ring = 0; ring < CANOPY_WALL_RINGS; ring += 1) {
    const band = (CANOPY_WALL_OUTER - CANOPY_WALL_INNER) / CANOPY_WALL_RINGS;
    const rInner = CANOPY_WALL_INNER + band * ring;
    const rOuter = rInner + band;
    const rMid = (rInner + rOuter) * 0.5;
    const blobTotal = Math.max(12, Math.round((Math.PI * 2 * rMid) / CANOPY_WALL_SPACING));
    const phase = treeRand() * Math.PI * 2;
    for (let i = 0; i < blobTotal; i += 1) {
      // 抖动远小于团块间距，避免相邻团块之间出现天空缝隙。
      const angle =
        phase + (i / blobTotal) * Math.PI * 2 + (treeRand() - 0.5) * 0.06;
      const radius = rInner + band * treeRand();
      const x = Math.cos(angle) * radius;
      const z = Math.sin(angle) * radius;
      const blobRadius = 2.6 + treeRand() * 2.4;
      const wallHeight = 7 + treeRand() * 6;
      const blob = new SphereGeometry(1, 9, 6);
      blob.scale(blobRadius, wallHeight * 0.5, blobRadius * (0.8 + treeRand() * 0.34));
      blob.rotateY(treeRand() * Math.PI * 2);
      // 埋深一点，保证林墙根部与地面之间不漏出天空缝隙。
      blob.translate(x, groundHeightAt(x, z) + wallHeight * 0.5 - 1.4, z);
      canopyGeometries.push(blob);
    }
  }

  // 林下灌木：把林缘补成连续植被，背景读作密林而不是稀疏杆子。
  const understoryRMin = GROUND.clearingRadius * 0.94;
  const understoryRMax = GROUND.forestOuterRadius * 0.98;
  for (let i = 0; i < UNDERSTORY_COUNT; i += 1) {
    const radius = understoryRMin + (understoryRMax - understoryRMin) * Math.sqrt(treeRand());
    const angle = treeRand() * Math.PI * 2;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const blobRadius = 0.62 + treeRand() * 1.05;
    const blobHeight = 0.55 + treeRand() * 1.75;
    const blob = new SphereGeometry(1, 8, 5);
    blob.scale(blobRadius, blobHeight * 0.55, blobRadius * (0.85 + treeRand() * 0.3));
    blob.rotateY(treeRand() * Math.PI * 2);
    blob.translate(x, groundHeightAt(x, z) + blobHeight * 0.42, z);
    canopyGeometries.push(blob);
  }

  const trunkGeometry = mergeGeometries(trunkGeometries, false);
  for (const geometry of trunkGeometries) {
    geometry.dispose();
  }
  if (trunkGeometry) {
    ownedGeometries.push(trunkGeometry);
    trunkGeometry.computeBoundingSphere();
    const trunks = new Mesh(trunkGeometry, materials.bark);
    trunks.name = `${NODE_PREFIX}trunks`;
    trunks.userData = { treeCount: treeSpecs.length };
    group.add(trunks);
  }

  const canopyGeometry = mergeGeometries(canopyGeometries, false);
  for (const geometry of canopyGeometries) {
    geometry.dispose();
  }
  if (canopyGeometry) {
    ownedGeometries.push(canopyGeometry);
    canopyGeometry.computeBoundingSphere();
    const canopy = new Mesh(canopyGeometry, materials.foliage);
    canopy.name = `${NODE_PREFIX}canopy`;
    canopy.userData = { understoryCount: UNDERSTORY_COUNT };
    group.add(canopy);
  }

  /* ---------------------------------------------------------------------- */
  /* 3. 木屑池与碎屑                                                         */
  /* ---------------------------------------------------------------------- */

  // 方位角约定与 `types.ts` 的 `atan2(x, z)` 一致：0 指向 +Z，顺时针增大。
  const sawdustX = Math.sin(SAWDUST.azimuth) * SAWDUST.distance;
  const sawdustZ = Math.cos(SAWDUST.azimuth) * SAWDUST.distance;
  const sawdustBaseY = groundHeightAt(sawdustX, sawdustZ);

  const poolGeometry = new CylinderGeometry(
    SAWDUST.radius,
    SAWDUST.radius * 1.1,
    SAWDUST.thickness,
    30,
    1,
    false,
  );
  // 顶面堆成缓丘，边缘做不规则抖动：屑堆读作自然堆积，而不是一枚 CAD 圆盘。
  const poolPositions = poolGeometry.getAttribute('position');
  const poolPhase = treeRand() * Math.PI * 2;
  /** 屑堆边缘的径向抖动系数（角度 → 半径倍率）。 */
  const poolWobble = (theta: number): number =>
    1 +
    0.075 * Math.sin(theta * 3 + poolPhase) +
    0.045 * Math.sin(theta * 7 - poolPhase * 1.7);
  /** 屑堆顶面在给定极坐标处的高度（世界坐标，木桩中心为原点）。 */
  const poolTopHeight = (radius: number, theta: number): number => {
    const rn = Math.min(1, (radius * poolWobble(theta)) / SAWDUST.radius);
    return (
      sawdustBaseY +
      SAWDUST.thickness * 0.5 +
      SAWDUST.thickness * (0.42 + 0.55 * (1 - rn * rn)) +
      SAWDUST.thickness * 0.14 * Math.sin(theta * 5 + poolPhase)
    );
  };
  for (let i = 0; i < poolPositions.count; i += 1) {
    const px = poolPositions.getX(i);
    const py = poolPositions.getY(i);
    const pz = poolPositions.getZ(i);
    const radius = Math.hypot(px, pz);
    if (radius < 1e-5) {
      continue;
    }
    const theta = Math.atan2(pz, px);
    const scaled = poolWobble(theta);
    poolPositions.setX(i, px * scaled);
    poolPositions.setZ(i, pz * scaled);
    if (py > 0) {
      const rn = Math.min(1, (radius * scaled) / SAWDUST.radius);
      poolPositions.setY(
        i,
        SAWDUST.thickness * (0.42 + 0.55 * (1 - rn * rn)) +
          SAWDUST.thickness * 0.14 * Math.sin(theta * 5 + poolPhase),
      );
    }
  }
  poolPositions.needsUpdate = true;
  poolGeometry.computeVertexNormals();
  ownedGeometries.push(poolGeometry);

  const sawdustPool = new Mesh(poolGeometry, materials.sawdust);
  sawdustPool.name = `${NODE_PREFIX}sawdust-pool`;
  sawdustPool.position.set(sawdustX, sawdustBaseY + SAWDUST.thickness * 0.5, sawdustZ);
  sawdustPool.receiveShadow = true;
  group.add(sawdustPool);

  // 木屑颗粒：小碎片实例化，落在池面并带高度抖动。
  const grainGeometry = new CylinderGeometry(0.5, 0.34, 0.36, 5, 1, false);
  ownedGeometries.push(grainGeometry);
  const grains = new InstancedMesh(grainGeometry, materials.sawdust, SAWDUST.grainCount);
  grains.name = `${NODE_PREFIX}sawdust-grains`;
  grains.receiveShadow = true;
  const grainMatrix = new Matrix4();
  const grainPosition = new Vector3();
  const grainQuaternion = new Quaternion();
  const grainScale = new Vector3();
  const grainEuler = new Object3D();
  for (let i = 0; i < SAWDUST.grainCount; i += 1) {
    const angle = treeRand() * Math.PI * 2;
    const radius = Math.sqrt(treeRand()) * SAWDUST.radius * 0.98;
    const size = 0.01 + treeRand() * 0.025;
    grainPosition.set(
      sawdustX + Math.cos(angle) * radius,
      // 贴着堆面摆放，再加一点高度抖动。
      poolTopHeight(radius, angle) + size * 0.18 + treeRand() * 0.008,
      sawdustZ + Math.sin(angle) * radius,
    );
    grainEuler.rotation.set(treeRand() * Math.PI, treeRand() * Math.PI, treeRand() * Math.PI);
    grainEuler.updateMatrix();
    grainQuaternion.setFromRotationMatrix(grainEuler.matrix);
    grainScale.set(size, size, size);
    grainMatrix.compose(grainPosition, grainQuaternion, grainScale);
    grains.setMatrixAt(i, grainMatrix);
  }
  grains.instanceMatrix.needsUpdate = true;
  grains.computeBoundingSphere();
  group.add(grains);

  /* ---------------------------------------------------------------------- */
  /* 4. 地面散落柴根（纯装饰）                                                */
  /* ---------------------------------------------------------------------- */

  const rootRand = createRandom(GROUND_ROOTS.seed);
  const rootBodies: BufferGeometry[] = [];
  const rootCuts: BufferGeometry[] = [];
  const rootSpecs: {
    x: number;
    z: number;
    length: number;
    diameter: number;
    yaw: number;
    pitch: number;
  }[] = [];

  let rootAttempts = 0;
  while (rootSpecs.length < GROUND_ROOTS.count && rootAttempts < 600) {
    rootAttempts += 1;
    const length = GROUND_ROOTS.lengthRange.min + rootRand() * (GROUND_ROOTS.lengthRange.max - GROUND_ROOTS.lengthRange.min);
    const diameter = GROUND_ROOTS.diameterRange.min + rootRand() * (GROUND_ROOTS.diameterRange.max - GROUND_ROOTS.diameterRange.min);
    const half = length * 0.5;
    const radius = diameter * 0.5;
    // 避开木桩中心 1.0m：连同柴根本体一起让开。
    const minRadius = Math.max(GROUND_ROOTS.innerRadius, ROOT_KEEP_OUT_CENTER + half + radius);
    if (minRadius > GROUND_ROOTS.outerRadius) {
      continue;
    }
    const radiusAt = minRadius + rootRand() * (GROUND_ROOTS.outerRadius - minRadius);
    const angle = rootRand() * Math.PI * 2;
    const x = Math.cos(angle) * radiusAt;
    const z = Math.sin(angle) * radiusAt;
    const yaw = rootRand() * Math.PI * 2;
    const ax = x - Math.cos(yaw) * half;
    const az = z - Math.sin(yaw) * half;
    const bx = x + Math.cos(yaw) * half;
    const bz = z + Math.sin(yaw) * half;
    // 避开右侧柴垛区。
    if (distancePointToSegment(PILE.anchor.x, PILE.anchor.z, ax, az, bx, bz) < ROOT_KEEP_OUT_PILE) {
      continue;
    }
    // 避开木屑池，免得柴根插进屑堆。
    if (distancePointToSegment(sawdustX, sawdustZ, ax, az, bx, bz) < SAWDUST.radius + 0.18) {
      continue;
    }
    rootSpecs.push({ x, z, length, diameter, yaw, pitch: (rootRand() - 0.5) * 0.16 });
  }

  for (const root of rootSpecs) {
    const radius = root.diameter * 0.5;
    const axis = new Vector3(
      Math.cos(root.yaw) * Math.cos(root.pitch),
      Math.sin(root.pitch),
      Math.sin(root.yaw) * Math.cos(root.pitch),
    ).normalize();
    const quaternion = new Quaternion().setFromUnitVectors(up, axis);
    const center = new Vector3(
      root.x,
      groundHeightAt(root.x, root.z) + radius * 0.82,
      root.z,
    );

    // 外皮：略带锥度的开口圆柱，横躺在地上。
    const body = new CylinderGeometry(radius, radius * 0.86, root.length, 9, 1, true);
    body.applyQuaternion(quaternion);
    body.translate(center.x, center.y, center.z);
    rootBodies.push(body);

    // 一端露出年轮断面。
    const cutOffset = root.length * 0.5 + 0.001;
    const cut = new CircleGeometry(radius * 0.94, 12);
    cut.rotateX(-Math.PI / 2);
    cut.applyQuaternion(quaternion);
    cut.translate(center.x + axis.x * cutOffset, center.y + axis.y * cutOffset, center.z + axis.z * cutOffset);
    rootCuts.push(cut);

    // 另一端收口（断口），保持外皮材质。
    const breakOffset = root.length * 0.5 + 0.001;
    const broken = new CircleGeometry(radius * 0.84, 10);
    broken.rotateX(-Math.PI / 2);
    broken.applyQuaternion(new Quaternion().setFromUnitVectors(up, axis.clone().negate()));
    broken.translate(center.x - axis.x * breakOffset, center.y - axis.y * breakOffset, center.z - axis.z * breakOffset);
    rootBodies.push(broken);
  }

  const rootBodyGeometry = mergeGeometries(rootBodies, false);
  for (const geometry of rootBodies) {
    geometry.dispose();
  }
  if (rootBodyGeometry) {
    ownedGeometries.push(rootBodyGeometry);
    rootBodyGeometry.computeBoundingSphere();
    const rootsMesh = new Mesh(rootBodyGeometry, materials.bark);
    rootsMesh.name = `${NODE_PREFIX}ground-roots`;
    rootsMesh.receiveShadow = true;
    group.add(rootsMesh);
  }

  const rootCutGeometry = mergeGeometries(rootCuts, false);
  for (const geometry of rootCuts) {
    geometry.dispose();
  }
  if (rootCutGeometry) {
    ownedGeometries.push(rootCutGeometry);
    rootCutGeometry.computeBoundingSphere();
    const cutsMesh = new Mesh(rootCutGeometry, materials.endGrain);
    cutsMesh.name = `${NODE_PREFIX}ground-root-cuts`;
    cutsMesh.receiveShadow = true;
    group.add(cutsMesh);
  }

  /* ---------------------------------------------------------------------- */
  /* 5. 灯光管线                                                             */
  /* ---------------------------------------------------------------------- */

  // 太阳：主光，唯一投影光源。
  const sun = new DirectionalLight(LIGHTING.sunColor, LIGHTING.sunIntensity);
  sun.name = `${NODE_PREFIX}sun`;
  sun.position.set(LIGHTING.sunDirection.x, LIGHTING.sunDirection.y, LIGHTING.sunDirection.z);
  sun.castShadow = true;
  sun.shadow.mapSize.set(LIGHTING.shadowMapSize, LIGHTING.shadowMapSize);
  sun.shadow.camera.left = LIGHTING.shadowCamera.left;
  sun.shadow.camera.right = LIGHTING.shadowCamera.right;
  sun.shadow.camera.top = LIGHTING.shadowCamera.top;
  sun.shadow.camera.bottom = LIGHTING.shadowCamera.bottom;
  sun.shadow.camera.near = LIGHTING.shadowCamera.near;
  sun.shadow.camera.far = LIGHTING.shadowCamera.far;
  sun.shadow.camera.updateProjectionMatrix();
  sun.shadow.bias = LIGHTING.shadowBias;
  sun.shadow.normalBias = LIGHTING.shadowNormalBias;
  const sunTarget = new Object3D();
  sunTarget.name = `${NODE_PREFIX}sun-target`;
  group.add(sunTarget);
  sun.target = sunTarget;
  group.add(sun);

  // 半球光：天光 + 地面反弹。
  const hemi = new HemisphereLight(
    LIGHTING.hemiSkyColor,
    LIGHTING.hemiGroundColor,
    LIGHTING.hemiIntensity,
  );
  hemi.name = `${NODE_PREFIX}hemi`;
  group.add(hemi);

  // 树冠斑驳光：贴上程序化 cookie，把直射阳光打碎成斑驳光影。
  const cookie = createCanopyCookie();
  ownedTextures.push(cookie);
  const canopySpot = new SpotLight(
    LIGHTING.canopyColor,
    LIGHTING.canopyIntensity,
    LIGHTING.canopyDistance,
    LIGHTING.canopyAngle,
    LIGHTING.canopyPenumbra,
    LIGHTING.canopyDecay,
  );
  canopySpot.name = `${NODE_PREFIX}canopy-spot`;
  canopySpot.position.set(
    LIGHTING.canopyPosition.x,
    LIGHTING.canopyPosition.y,
    LIGHTING.canopyPosition.z,
  );
  canopySpot.map = cookie;
  const spotTarget = new Object3D();
  spotTarget.name = `${NODE_PREFIX}canopy-spot-target`;
  spotTarget.position.set(
    LIGHTING.canopyTarget.x,
    LIGHTING.canopyTarget.y,
    LIGHTING.canopyTarget.z,
  );
  group.add(spotTarget);
  canopySpot.target = spotTarget;
  group.add(canopySpot);

  // 弱补光：与太阳反方向的一缕冷色天光，只压暗部、不制造第二组投影。
  const fillLight = new DirectionalLight(LIGHTING.hemiSkyColor, LIGHTING.fillIntensity);
  fillLight.name = `${NODE_PREFIX}fill-light`;
  fillLight.position.set(-LIGHTING.sunDirection.x, 2.2, -LIGHTING.sunDirection.z);
  const fillTarget = new Object3D();
  fillTarget.name = `${NODE_PREFIX}fill-target`;
  group.add(fillTarget);
  fillLight.target = fillTarget;
  group.add(fillLight);

  /* ---------------------------------------------------------------------- */
  /* 6. 环境贴图（RoomEnvironment PMREM）                                      */
  /* ---------------------------------------------------------------------- */

  const pmrem = new PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();
  const room = new RoomEnvironment();
  const environmentTarget = pmrem.fromScene(room, 0.04);
  room.dispose();
  const environmentMap = environmentTarget.texture;
  environmentMap.name = `${NODE_PREFIX}environment-map`;

  // 门面也会调用 `materials.applyEnvironment`；这里先接一次，
  // 保证 `envMapIntensity` 立即生效（幂等，重复调用无副作用）。
  materials.applyEnvironment(environmentMap, envMapIntensity);

  /* ---------------------------------------------------------------------- */
  /* 7. 返回                                                                  */
  /* ---------------------------------------------------------------------- */

  const pileAnchor = new Vector3(PILE.anchor.x, PILE.anchor.y, PILE.anchor.z);

  return {
    group,
    groundY: GROUND.y,
    pileAnchor,
    sun,
    hemi,
    canopySpot,
    environmentMap,
    dispose(): void {
      // 释放本模块自建的资源；materials.* 由材质库自己 dispose。
      for (const geometry of ownedGeometries) {
        geometry.dispose();
      }
      ownedGeometries.length = 0;
      for (const material of ownedMaterials) {
        material.dispose();
      }
      ownedMaterials.length = 0;
      for (const texture of ownedTextures) {
        texture.dispose();
      }
      ownedTextures.length = 0;
      // 聚光灯 cookie 也要单独解绑后释放。
      canopySpot.map = null;
      grains.dispose();
      environmentTarget.dispose();
      pmrem.dispose();
      group.clear();
    },
  };
}
