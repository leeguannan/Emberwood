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
  BoxGeometry,
  BufferAttribute,
  BufferGeometry,
  CircleGeometry,
  ConeGeometry,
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
/**
 * 树木数量区间（棵）。
 *
 * 空地收窄到 5.4m 之后，林带环带面积随之缩小，
 * 树量必须同步上调，否则林缘会稀疏成几根孤杆。
 */
const TREE_COUNT_MIN = 150;
const TREE_COUNT_MAX = 196;
/** 树木之间的最小间距（m），避免树干互相穿插。 */
const TREE_MIN_GAP = 1.6;
/** 树木分布的外沿系数（相对 `forestOuterRadius`）：树集中在近中景，外圈留给林墙。 */
const TREE_OUTER_FACTOR = 0.72;
/** 林下灌木数量（个）：用于把背景补成密林而不是稀疏杆子。 */
const UNDERSTORY_COUNT = 320;
/**
 * 远景林墙：位于森林外沿的一圈高大针叶林。
 * 它不承担"树"的数量，只负责遮住地平线，让背景读作密林而不是稀疏杆子。
 */
const CANOPY_WALL_INNER = 18.6;
const CANOPY_WALL_OUTER = 25.6;
/** 林墙的圈数。 */
const CANOPY_WALL_RINGS = 3;
/** 林墙团块的目标角间距（m）：越小越密，背景越厚。 */
const CANOPY_WALL_SPACING = 3.2;
/** 针叶树冠的最低层数（层）。 */
const CONIFER_MIN_TIERS = 3;
/** 针叶树冠的最高层数（层）。 */
const CONIFER_MAX_TIERS = 5;
/** 针叶树冠单层的圆周分段数（段）：低模但足以读出枝叶起伏。 */
const CONIFER_SEGMENTS = 12;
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

/** 单棵针叶树的参数。 */
interface TreeSpec {
  readonly x: number;
  readonly z: number;
  readonly height: number;
  readonly trunkRadius: number;
  /** 冠幅直径（m）：最底层枝展的宽度。 */
  readonly crownSpread: number;
  /** 冠层数（层）。 */
  readonly tiers: number;
  /** 树冠起点高度（m）：树干在这里以上才开始有枝叶。 */
  readonly trunkTop: number;
  /** 枝叶随机相位（弧度）：让每棵树的层次错开。 */
  readonly phase: number;
}

/**
 * 在林间空地之外按确定性随机分布树木。
 * 半径取 `clearingRadius` → `forestOuterRadius * TREE_OUTER_FACTOR` 的平方根分布
 * （略微偏外圈），并用最小间距做拒绝采样，避免树干挤在一起。
 */
function createTreeSpecs(rand: () => number): TreeSpec[] {
  const count = TREE_COUNT_MIN + Math.floor(rand() * (TREE_COUNT_MAX - TREE_COUNT_MIN + 1));
  const specs: TreeSpec[] = [];
  const rMin = GROUND.clearingRadius * 1.02;
  const rMax = GROUND.forestOuterRadius * TREE_OUTER_FACTOR;
  let attempts = 0;

  while (specs.length < count && attempts < count * 60) {
    attempts += 1;
    const radius = rMin + (rMax - rMin) * Math.pow(rand(), 1.4);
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

    const height = 5.5 + rand() * 6.5;
    specs.push({
      x,
      z,
      height,
      trunkRadius: 0.11 + rand() * 0.19,
      crownSpread: 1.2 + rand() * 1.2,
      tiers:
        CONIFER_MIN_TIERS +
        Math.floor(rand() * (CONIFER_MAX_TIERS - CONIFER_MIN_TIERS + 1)),
      // 树冠起点压到树高的 4%~12%：高俯角特写的画面上缘只能看到离地 1m 左右的
      // 林下空间，枝叶必须压到地面附近，背景才读得出"林间"而不是"空旷旷的土面"。
      trunkTop: height * (0.06 + rand() * 0.1),
      phase: rand() * Math.PI * 2,
    });
  }
  return specs;
}

/**
 * 生成一层针叶枝叶：低模锥体 + 顶点扰动。
 *
 * 扰动沿周向叠加低频噪声与"枝序"梳齿波，让锥面出现参差的枝叶起伏；
 * 底沿再轻微下垂，读作垂枝针叶而不是一只塑料圆锥。
 */
/**
 * 给几何体写入逐顶点色调。
 *
 * 同一套针叶材质下，所有树冠会是同一块死绿；
 * 逐顶点微调（每棵树一个色偏）才能让林墙读成「很多棵树」而不是「一堵绿纸板」。
 */
function tintGeometry(geometry: BufferGeometry, red: number, green: number, blue: number): void {
  const position = geometry.getAttribute('position');
  const colors = new Float32Array(position.count * 3);
  for (let i = 0; i < position.count; i += 1) {
    colors[i * 3] = red;
    colors[i * 3 + 1] = green;
    colors[i * 3 + 2] = blue;
  }
  geometry.setAttribute('color', new BufferAttribute(colors, 3));
}

function createConiferTier(
  radius: number,
  height: number,
  phase: number,
  rand: () => number,
): BufferGeometry {
  const cone = new ConeGeometry(radius, height, CONIFER_SEGMENTS, 2, false);
  const position = cone.getAttribute('position');
  const noiseSeed = FOREST_SEED + Math.floor(phase * 977) * 31;
  for (let i = 0; i < position.count; i += 1) {
    const x = position.getX(i);
    const y = position.getY(i);
    const z = position.getZ(i);
    const len = Math.hypot(x, z);
    if (len < 1e-4) {
      continue;
    }
    const theta = Math.atan2(z, x);
    const branch = Math.sin(theta * 6 + phase) * 0.5 + 0.5;
    const noise = fbm2D(
      Math.cos(theta) * radius * 1.7 + phase * 3.3,
      Math.sin(theta) * radius * 1.7 + y * 0.8,
      noiseSeed,
      2,
    );
    // 扰动要够狠：低模锥体一旦轮廓太规整，逆光下就是一块硬边绿纸板。
    const scale = 1 + (noise - 0.5) * 0.85 + (branch - 0.5) * 0.3;
    position.setX(i, x * scale);
    position.setZ(i, z * scale);
    position.setY(
      i,
      y + (noise - 0.5) * height * 0.16 - Math.max(0, -y / height) * height * 0.12,
    );
  }
  position.needsUpdate = true;
  cone.computeVertexNormals();
  // 随机自转：低模锥面被打破对称，剪影不再千树一面。
  cone.rotateY(rand() * Math.PI * 2);
  return cone;
}

/**
 * 林地草坪的顶点色：木桩周围被踩秃的暖土 → 草绿 → 林缘冷调深苔藓。
 *
 * 这层颜色乘在地面贴图上，负责"大尺度"渐变；贴图本身只管近景细节。
 */
function groundColorAt(x: number, z: number, radius: number): readonly [number, number, number, number] {
  const worn = 1 - smoothstep(0.55, GROUND.grass.wornRadius, radius);
  const grassT = smoothstep(GROUND.grass.wornRadius, GROUND.grass.grassRadius, radius);
  const mossT = smoothstep(GROUND.grass.grassRadius, GROUND.grass.mossRadius, radius);
  const mottle = fbm2D(x * 0.55, z * 0.55, GROUND_NOISE_SEED + 17, 3);

  // 草绿基底：只做轻微偏色，草地的主色交给贴图，避免「绿贴图 × 绿顶点色」过饱和。
  let r = 0.92;
  let g = 1.0;
  let b = 0.84;
  // 踩秃区：暖土。
  r += (1.0 - r) * worn * 0.75;
  g += (0.88 - g) * worn * 0.75;
  b += (0.7 - b) * worn * 0.75;
  // 林缘：冷调深苔藓。
  r += (0.56 - r) * mossT;
  g += (0.68 - g) * mossT;
  b += (0.56 - b) * mossT;
  // 大尺度斑驳，避免整片死平。
  const shade = 0.86 + mottle * 0.26;
  void grassT;
  return [r * shade, g * shade, b * shade, 1];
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
    colorAt: groundColorAt,
  });
  ownedGeometries.push(groundGeometry);

  const ground = new Mesh(groundGeometry, materials.ground);
  ground.name = `${NODE_PREFIX}ground`;
  ground.receiveShadow = true;
  group.add(ground);

  // 边缘渐隐：外圈用一层顶点色 alpha 的暗色过渡环压暗，
  // 让圆盘边界融进林间阴影，避免露出硬边。
  const veilInner = GROUND.clearingRadius * 0.86;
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
      const alpha = clamp(Math.pow(t, 1.5) * 0.8 * (0.72 + 0.28 * mottle), 0, 1);
      return [0.062, 0.086, 0.055, alpha];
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
  const understoryGeometries: BufferGeometry[] = [];
  const farCanopyGeometries: BufferGeometry[] = [];
  const up = new Vector3(0, 1, 0);

  for (const tree of treeSpecs) {
    const baseY = groundHeightAt(tree.x, tree.z) - 0.18;

    // 树干：略带锥度的低面数圆柱，向上略微倾斜；露出树皮，剪影读作针叶树。
    const trunkHeight = tree.trunkTop + 0.5;
    const trunk = new CylinderGeometry(
      tree.trunkRadius * 0.5,
      tree.trunkRadius,
      trunkHeight,
      7,
      2,
      true,
    );
    trunk.rotateZ((treeRand() - 0.5) * 0.07);
    trunk.rotateX((treeRand() - 0.5) * 0.07);
    trunk.translate(tree.x, baseY + trunkHeight * 0.5, tree.z);
    trunkGeometries.push(trunk);

    // 每棵树一个色偏：明度与冷暖各偏一点，林墙才有层次而不是一块死绿。
    const treeShade = 0.68 + treeRand() * 0.5;
    const treeWarm = treeRand();
    const tintRed = treeShade * (0.93 + treeWarm * 0.14);
    const tintGreen = treeShade * (0.98 + treeWarm * 0.04);
    const tintBlue = treeShade * (1.04 - treeWarm * 0.18);

    // 树冠：3~5 层针叶锥体，自下而上逐层收窄，层与层互相咬合不留缝。
    const crownSpan = tree.height - tree.trunkTop;
    const tierStep = crownSpan / tree.tiers;
    const baseRadius = tree.crownSpread * 0.5;
    for (let i = 0; i < tree.tiers; i += 1) {
      const t = tree.tiers === 1 ? 0 : i / (tree.tiers - 1);
      const radius = baseRadius * Math.pow(1 - t * 0.78, 1.05) * (0.88 + treeRand() * 0.2);
      const tierHeight = tierStep * (1.45 + treeRand() * 0.35);
      const tierBaseY = baseY + tree.trunkTop + tierStep * i * 0.82;
      const tier = createConiferTier(radius, tierHeight, tree.phase + i * 0.7, treeRand);
      tier.translate(
        tree.x + (treeRand() - 0.5) * radius * 0.12,
        tierBaseY + tierHeight * 0.5,
        tree.z + (treeRand() - 0.5) * radius * 0.12,
      );
      tintGeometry(tier, tintRed, tintGreen, tintBlue);
      canopyGeometries.push(tier);
    }
  }

  // 远景林墙：森林外沿几圈高大针叶林，遮住地平线，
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
      const wallHeight = 8 + treeRand() * 7;
      const blobRadius = 1.7 + treeRand() * 1.9;
      // 每棵远景树：2~3 层锥体叠出针叶剪影。
      const tiers = 2 + Math.floor(treeRand() * 2);
      for (let k = 0; k < tiers; k += 1) {
        const t = tiers === 1 ? 0 : k / (tiers - 1);
        const tierRadius = blobRadius * (1 - 0.58 * t) * (0.9 + treeRand() * 0.2);
        const tierHeight = wallHeight * (1 - 0.26 * t) * (0.52 + treeRand() * 0.18);
        const cone = new ConeGeometry(tierRadius, tierHeight, 7, 1, false);
        cone.rotateY(treeRand() * Math.PI * 2);
        cone.translate(
          x + (treeRand() - 0.5) * blobRadius * 0.3,
          groundHeightAt(x, z) + tierHeight * 0.5 + wallHeight * 0.34 * k,
          z + (treeRand() - 0.5) * blobRadius * 0.3,
        );
        const farShade = 0.52 + treeRand() * 0.22;
        tintGeometry(cone, farShade * 0.82, farShade * 0.94, farShade * 1.08);
        farCanopyGeometries.push(cone);
      }
    }
  }

  // 林下灌木与蕨丛：把林缘补成连续植被，背景读作密林而不是稀疏杆子。
  // 高俯角镜头只能看到离地 1m 左右的林下层，所以灌木必须够密、够暗、够矮，
  // 才能在画面上缘连成一条"林墙"，把空旷的土面挡在身后。
  const understoryRMin = GROUND.clearingRadius * 1.35;
  const understoryRMax = GROUND.clearingRadius * 2.6;
  for (let i = 0; i < UNDERSTORY_COUNT; i += 1) {
    const radius = understoryRMin + (understoryRMax - understoryRMin) * Math.pow(treeRand(), 1.7);
    const angle = treeRand() * Math.PI * 2;
    const x = Math.cos(angle) * radius;
    const z = Math.sin(angle) * radius;
    const blobRadius = 0.26 + treeRand() * 0.56;
    const blobHeight = 0.44 + treeRand() * 0.82;
    // 灌木：2~3 层小锥体叠出蓬松轮廓。
    const layers = 2 + (treeRand() < 0.55 ? 1 : 0);
    for (let k = 0; k < layers; k += 1) {
      const t = layers === 1 ? 0 : k / (layers - 1);
      const tierRadius = blobRadius * (1 - 0.48 * t) * (0.85 + treeRand() * 0.25);
      const tierHeight = blobHeight * (1 - 0.3 * t) * (0.9 + treeRand() * 0.25);
      const tier = createConiferTier(tierRadius, tierHeight, treeRand() * 6.283, treeRand);
      tier.translate(
        x + (treeRand() - 0.5) * blobRadius * 0.3,
        groundHeightAt(x, z) + tierHeight * 0.42 + blobHeight * 0.2 * k,
        z + (treeRand() - 0.5) * blobRadius * 0.3,
      );
      const bushShade = 0.66 + treeRand() * 0.46;
      const bushWarm = treeRand();
      tintGeometry(
        tier,
        bushShade * (0.94 + bushWarm * 0.12),
        bushShade,
        bushShade * (1.02 - bushWarm * 0.14),
      );
      understoryGeometries.push(tier);
    }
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
    trunks.castShadow = true;
    trunks.receiveShadow = true;
    group.add(trunks);
  }

  const canopyGeometry = mergeGeometries(canopyGeometries, false);
  for (const geometry of canopyGeometries) {
    geometry.dispose();
  }
  if (canopyGeometry) {
    ownedGeometries.push(canopyGeometry);
    canopyGeometry.computeBoundingSphere();
    // 树冠用压暗的"林墙"材质：近处压暗的针叶林才是背景，不能和前景抢亮度。
    const canopy = new Mesh(canopyGeometry, materials.foliageFar);
    canopy.name = `${NODE_PREFIX}canopy`;
    canopy.userData = { treeCount: treeSpecs.length };
    canopy.castShadow = true;
    canopy.receiveShadow = true;
    group.add(canopy);
  }

  const understoryGeometry = mergeGeometries(understoryGeometries, false);
  for (const geometry of understoryGeometries) {
    geometry.dispose();
  }
  if (understoryGeometry) {
    ownedGeometries.push(understoryGeometry);
    understoryGeometry.computeBoundingSphere();
    const understory = new Mesh(understoryGeometry, materials.foliage);
    understory.name = `${NODE_PREFIX}understory`;
    understory.userData = { understoryCount: UNDERSTORY_COUNT };
    understory.castShadow = true;
    understory.receiveShadow = true;
    group.add(understory);
  }

  const farCanopyGeometry = mergeGeometries(farCanopyGeometries, false);
  for (const geometry of farCanopyGeometries) {
    geometry.dispose();
  }
  if (farCanopyGeometry) {
    ownedGeometries.push(farCanopyGeometry);
    farCanopyGeometry.computeBoundingSphere();
    const farCanopy = new Mesh(farCanopyGeometry, materials.foliageFar);
    farCanopy.name = `${NODE_PREFIX}canopy-far`;
    farCanopy.receiveShadow = true;
    group.add(farCanopy);
  }

  /* ---------------------------------------------------------------------- */
  /* 3. 木屑薄层与散落木片                                                */
  /* ---------------------------------------------------------------------- */

  // 方位角约定与 `types.ts` 的 `atan2(x, z)` 一致：0 指向 +Z，顺时针增大。
  const sawdustX = Math.sin(SAWDUST.azimuth) * SAWDUST.distance;
  const sawdustZ = Math.cos(SAWDUST.azimuth) * SAWDUST.distance;
  const sawdustBaseY = groundHeightAt(sawdustX, sawdustZ);

  const poolGeometry = new CylinderGeometry(
    SAWDUST.radius,
    SAWDUST.radius * 1.14,
    SAWDUST.thickness,
    24,
    1,
    false,
  );
  // 边缘做强烈的不规则抖动：薄层读作自然堆积的碎屑，而不是一枚 CAD 圆饼。
  const poolPositions = poolGeometry.getAttribute('position');
  const poolPhase = treeRand() * Math.PI * 2;
  /** 屑堆边缘的径向抖动系数（角度 → 半径倍率）。 */
  const poolWobble = (theta: number): number =>
    1 +
    0.14 * Math.sin(theta * 3 + poolPhase) +
    0.09 * Math.sin(theta * 7 - poolPhase * 1.7) +
    0.05 * Math.sin(theta * 11 + poolPhase * 0.6);
  /** 屑堆顶面在给定极坐标处的高度（世界坐标，木桩中心为原点）。 */
  const poolTopHeight = (radius: number, theta: number): number => {
    const rn = Math.min(1, (radius * poolWobble(theta)) / SAWDUST.radius);
    return (
      sawdustBaseY +
      SAWDUST.thickness * 0.5 +
      SAWDUST.thickness * (0.32 + 0.5 * (1 - rn * rn)) +
      SAWDUST.thickness * 0.16 * Math.sin(theta * 5 + poolPhase)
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
        SAWDUST.thickness * (0.32 + 0.5 * (1 - rn * rn)) +
          SAWDUST.thickness * 0.16 * Math.sin(theta * 5 + poolPhase),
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

  // 木屑颗粒：小碎片实例化，落在薄层上并带高度抖动。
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
    const size = 0.008 + treeRand() * 0.018;
    grainPosition.set(
      sawdustX + Math.cos(angle) * radius,
      // 贴着薄层摆放，再加一点高度抖动。
      poolTopHeight(radius, angle) + size * 0.18 + treeRand() * 0.006,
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

  // 散落木片：绕木桩根部摊开的一圈扁平碎块，把"奶酪圆饼"换成自然碎屑。
  const chipGeometry = new BoxGeometry(1, 0.14, 0.46);
  ownedGeometries.push(chipGeometry);
  const chips = new InstancedMesh(chipGeometry, materials.sawdust, SAWDUST.chipCount);
  chips.name = `${NODE_PREFIX}sawdust-chips`;
  chips.receiveShadow = true;
  const chipMatrix = new Matrix4();
  const chipPosition = new Vector3();
  const chipQuaternion = new Quaternion();
  const chipScale = new Vector3();
  const chipEuler = new Object3D();
  for (let i = 0; i < SAWDUST.chipCount; i += 1) {
    const angle = treeRand() * Math.PI * 2;
    const radius = 0.42 + Math.sqrt(treeRand()) * SAWDUST.chipSpread;
    const chipX = Math.cos(angle) * radius;
    const chipZ = Math.sin(angle) * radius;
    const size = 0.03 + treeRand() * 0.065;
    chipPosition.set(chipX, groundHeightAt(chipX, chipZ) + size * 0.06, chipZ);
    chipEuler.rotation.set(
      (treeRand() - 0.5) * 0.5,
      treeRand() * Math.PI * 2,
      (treeRand() - 0.5) * 0.5,
    );
    chipEuler.updateMatrix();
    chipQuaternion.setFromRotationMatrix(chipEuler.matrix);
    chipScale.set(size, size * 0.9, size);
    chipMatrix.compose(chipPosition, chipQuaternion, chipScale);
    chips.setMatrixAt(i, chipMatrix);
  }
  chips.instanceMatrix.needsUpdate = true;
  chips.computeBoundingSphere();
  group.add(chips);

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
    const rootsMesh = new Mesh(rootBodyGeometry, materials.woodDebris);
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
