import {
  AdditiveBlending,
  Color,
  DoubleSide,
  Group,
  LatheGeometry,
  Mesh,
  ShaderMaterial,
  SplineCurve,
  Vector2,
} from 'three';

import { CAMPFIRE } from '../config.ts';
import {
  FLAME_FRAGMENT_SHADER,
  FLAME_VERTEX_SHADER,
  type FlameLayerStyle,
  type FlameUniforms,
  createFlameUniforms,
} from './flameShader.ts';

/**
 * 篝火火焰：5 层嵌套 `LatheGeometry` + 自定义 `ShaderMaterial`。
 *
 * 每层是一个独立的旋转体壳：
 * - 外层宽而矮、赤橙、噪声幅度大、被风吹得最歪；
 * - 内层细而高、炽白、噪声幅度小、几乎直立。
 *
 * 5 层加法叠加后形成有体积、有内部层次、有风偏形态的火焰，
 * 而不是"一个锥体加一块色板"。
 */

/** 单层火焰的归一化轮廓（半径比、高度比）。 */
type ProfilePoint = readonly [number, number];

/** 外焰轮廓：底部张开、顶部收拢并撕碎。 */
const OUTER_PROFILE: readonly ProfilePoint[] = [
  [0.42, 0.0],
  [0.78, 0.05],
  [1.0, 0.14],
  [0.99, 0.26],
  [0.88, 0.4],
  [0.72, 0.54],
  [0.54, 0.68],
  [0.36, 0.8],
  [0.18, 0.91],
  [0.06, 0.97],
  [0.0, 1.0],
];

/** 内焰轮廓：更细更长，根部收得更紧。 */
const INNER_PROFILE: readonly ProfilePoint[] = [
  [0.3, 0.0],
  [0.62, 0.07],
  [0.86, 0.18],
  [0.95, 0.32],
  [0.9, 0.47],
  [0.76, 0.62],
  [0.56, 0.75],
  [0.34, 0.87],
  [0.13, 0.96],
  [0.0, 1.0],
];

/** 各层高度系数（外 → 内）。 */
const HEIGHT_FACTORS: readonly number[] = [0.6, 0.72, 0.83, 0.93, 1.0];

/** 各层半径系数（外 → 内）。 */
const RADIUS_FACTORS: readonly number[] = [1.0, 0.82, 0.64, 0.47, 0.32];

/** 各层炽白颜色（外 → 内）。 */
const HOT_COLORS: readonly number[] = [0xff9d3a, 0xffb551, 0xffcb6b, 0xffdc96, 0xfff6e2];

/** 各层中段颜色（外 → 内）。 */
const MID_COLORS: readonly number[] = [0xff5a12, 0xff8f2c, 0xffb95a, 0xffb54a, 0xffd18c];

/** 各层顶部颜色（外 → 内）。 */
const COOL_COLORS: readonly number[] = [0xff2e05, 0xff4408, 0xff5c12, 0xff7a22, 0xffa24a];

/** 火焰实例。 */
export interface CampfireFlame {
  /** 火焰根节点。 */
  readonly group: Group;
  /** 火焰层数。 */
  readonly layerCount: number;
  /**
   * 设置火焰强度（0..1）。
   *
   * 篝火主画面的火势（`CampState.fireRatio`）直接驱动这里：火越弱，
   * 火焰越矮、越窄、越透明；火熄灭（0）时整簇火焰不可见，只剩炭床余烬。
   */
  setIntensity(ratio: number): void;
  /** 更新动画（传入累计秒数）。 */
  update(elapsedSeconds: number): void;
  /** 释放几何体与材质。 */
  dispose(): void;
}

/** 创建火焰实例。 */
export function createCampfireFlame(options: { baseY?: number } = {}): CampfireFlame {
  const baseY = options.baseY ?? 0;
  const group = new Group();
  group.name = 'campfire-flame';
  group.position.y = baseY;

  const layerCount = CAMPFIRE.flameLayers;
  const uniformsList: FlameUniforms[] = [];
  const materials: ShaderMaterial[] = [];
  const geometries: LatheGeometry[] = [];
  /** 每层的基准不透明度，用于按火势整体压暗。 */
  const baseOpacities: number[] = [];
  /** 当前火势强度（0..1），由 `setIntensity` 写入。 */
  let intensity = 1;

  for (let index = 0; index < layerCount; index += 1) {
    const t = layerCount > 1 ? index / (layerCount - 1) : 0;
    const heightFactor = interpolateFactor(HEIGHT_FACTORS, t);
    const radiusFactor = interpolateFactor(RADIUS_FACTORS, t);
    const layerFade = Math.pow(CAMPFIRE.windLayerFalloff, index);

    const style: FlameLayerStyle = {
      height: CAMPFIRE.flameHeight * heightFactor,
      radius: CAMPFIRE.flameRadius * radiusFactor,
      layerFade,
      layerMix: t,
      opacity: CAMPFIRE.flameOpacity * (CAMPFIRE.flameLayerBrightness[index] ?? 0.4),
      hotColor: HOT_COLORS[index] ?? HOT_COLORS[HOT_COLORS.length - 1] ?? 0xffffff,
      midColor: MID_COLORS[index] ?? MID_COLORS[MID_COLORS.length - 1] ?? 0xffffff,
      coolColor: COOL_COLORS[index] ?? COOL_COLORS[COOL_COLORS.length - 1] ?? 0xffffff,
    };

    const uniforms = createFlameUniforms(style, {
      turbulenceScale: CAMPFIRE.turbulenceScale,
      turbulenceScroll: CAMPFIRE.turbulenceScroll,
      turbulenceAmount: CAMPFIRE.turbulenceAmount,
      turbulenceSwirl: CAMPFIRE.turbulenceSwirl,
      windStrength: CAMPFIRE.windStrength,
      windDirection: CAMPFIRE.windDirection,
      windGust: CAMPFIRE.windGustHz,
    });
    uniformsList.push(uniforms);
    baseOpacities.push(style.opacity);

    const material = new ShaderMaterial({
      uniforms: uniforms as unknown as Record<string, { value: unknown }>,
      vertexShader: FLAME_VERTEX_SHADER,
      fragmentShader: FLAME_FRAGMENT_SHADER,
      transparent: true,
      blending: AdditiveBlending,
      depthWrite: false,
      depthTest: true,
      side: DoubleSide,
      toneMapped: false,
    });
    materials.push(material);

    const geometry = buildFlameGeometry(t, style.radius, style.height);
    geometries.push(geometry);

    const mesh = new Mesh(geometry, material);
    mesh.name = `campfire-flame-layer-${index}`;
    // 内层后绘制，使其加法叠加在最后（视觉上更靠内、更炽白）。
    mesh.renderOrder = 10 + index;
    mesh.frustumCulled = false;
    group.add(mesh);
  }

  return {
    group,
    layerCount,
    setIntensity(ratio: number): void {
      intensity = Math.min(1, Math.max(0, ratio));
    },
    update(elapsedSeconds: number): void {
      // 火势越弱，火焰越矮越窄越透明；熄灭时整簇火焰不可见，只剩炭床余烬。
      const heightScale = 0.22 + 0.78 * intensity;
      const radiusScale = 0.45 + 0.55 * intensity;
      const opacityScale = Math.pow(intensity, 1.15);

      for (let index = 0; index < uniformsList.length; index += 1) {
        const uniforms = uniformsList[index];
        if (!uniforms) continue;
        uniforms.uTime.value = elapsedSeconds;
        const baseOpacity = baseOpacities[index] ?? 1;
        uniforms.uOpacity.value = baseOpacity * opacityScale;
      }
      // 整体呼吸：火焰强度随时间缓慢起伏，避免机械重复。
      const breathe = 1 + 0.035 * Math.sin(elapsedSeconds * 2.15);
      group.scale.set(
        breathe * radiusScale,
        (1 + 0.06 * Math.sin(elapsedSeconds * 1.7 + 0.8)) * heightScale,
        breathe * radiusScale,
      );
    },
    dispose(): void {
      for (const geometry of geometries) geometry.dispose();
      for (const material of materials) material.dispose();
      group.clear();
    },
  };
}

/**
 * 构建单层火焰的旋转体几何。
 *
 * 轮廓在「外焰 profile」与「内焰 profile」之间按层号插值，
 * 再用 Catmull-Rom 样条重采样到 `flameHeightSegments` 段，
 * 保证纵向足够细腻、旋转后不会出现折面棱角。
 */
function buildFlameGeometry(
  layerMix: number,
  radius: number,
  height: number,
): LatheGeometry {
  const controlPoints = OUTER_PROFILE.map((point, index) => {
    const inner = INNER_PROFILE[index] ?? INNER_PROFILE[INNER_PROFILE.length - 1] ?? [0, 1];
    const blended: ProfilePoint = [
      point[0] + (inner[0] - point[0]) * layerMix,
      point[1] + (inner[1] - point[1]) * layerMix,
    ];
    return new Vector2(blended[0] * radius, blended[1] * height);
  });

  const curve = new SplineCurve(controlPoints);
  const samples = Math.max(CAMPFIRE.flameHeightSegments, controlPoints.length);
  const profile = curve.getPoints(samples);
  // 底部略微下沉，保证火焰与炭床衔接处没有缝隙。
  profile[0] = new Vector2(profile[0].x, profile[0].y - height * 0.02);

  const geometry = new LatheGeometry(profile, CAMPFIRE.flameRadialSegments);
  geometry.computeBoundingSphere();
  return geometry;
}

/** 在系数表上做线性插值。 */
function interpolateFactor(factors: readonly number[], t: number): number {
  if (factors.length === 0) return 1;
  if (factors.length === 1) return factors[0] ?? 1;
  const scaled = t * (factors.length - 1);
  const lower = Math.min(Math.floor(scaled), factors.length - 2);
  const upper = lower + 1;
  const local = scaled - lower;
  const a = factors[lower] ?? 1;
  const b = factors[upper] ?? a;
  return a + (b - a) * local;
}

/** 导出层色，供自检使用。 */
export const FLAME_LAYER_COLORS = {
  hot: HOT_COLORS,
  mid: MID_COLORS,
  cool: COOL_COLORS,
} as const;

/** 导出层系数，供自检使用。 */
export const FLAME_LAYER_FACTORS = {
  height: HEIGHT_FACTORS,
  radius: RADIUS_FACTORS,
} as const;

/** 颜色转字符串，供调试输出。 */
export function describeFlameColor(color: number): string {
  return `#${new Color(color).getHexString()}`;
}
