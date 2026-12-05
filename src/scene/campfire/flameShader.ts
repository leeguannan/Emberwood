import { Color, Vector2 } from 'three';

/**
 * 篝火火焰自定义 GLSL 着色器。
 *
 * 顶点阶段：
 * - **FBM 湍流卷动**：4 倍频三维值噪声沿 -Y 方向滚动，把旋转体表面撕成火舌；
 * - **暴风雪风偏**：高度越高沿风向水平偏移越多（`pow(h, 1.55)`），
 *   内层火焰继承系数更小，因此外层歪斜、内层相对直立，形态接近真实被风吹的篝火；
 * - **自转与收束**：噪声驱动的切向自转 + 顶部撕裂收束。
 *
 * 片元阶段：
 * - **Additive 柔光边缘渐变**：用 `abs(dot(N, V))` 构造视角相关的边缘衰减，
 *   正对火焰中心时最亮、掠射边缘时几乎透明，配合 `DoubleSide` 让前后壳体叠加出体积感；
 * - **外焰赤橙 → 内焰炽白**：沿高度三段插值，每层再按 `uLayerMix` 向炽白偏移。
 */

/** 火焰顶点着色器源码。 */
export const FLAME_VERTEX_SHADER = /* glsl */ `
uniform float uTime;
uniform float uTurbulenceScale;
uniform float uTurbulenceScroll;
uniform float uTurbulenceAmount;
uniform float uTurbulenceSwirl;
uniform float uWindStrength;
uniform vec2 uWindDirection;
uniform float uWindGust;
uniform float uHeight;
uniform float uLayerFade;

varying vec2 vFlameUv;
varying float vHeight;
varying float vTurbulence;
varying vec3 vViewNormal;
varying vec3 vViewDirection;

float hash13(vec3 p) {
  p = fract(p * 0.3183099 + vec3(0.11, 0.17, 0.13));
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}

float valueNoise3(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  float n000 = hash13(i + vec3(0.0, 0.0, 0.0));
  float n100 = hash13(i + vec3(1.0, 0.0, 0.0));
  float n010 = hash13(i + vec3(0.0, 1.0, 0.0));
  float n110 = hash13(i + vec3(1.0, 1.0, 0.0));
  float n001 = hash13(i + vec3(0.0, 0.0, 1.0));
  float n101 = hash13(i + vec3(1.0, 0.0, 1.0));
  float n011 = hash13(i + vec3(0.0, 1.0, 1.0));
  float n111 = hash13(i + vec3(1.0, 1.0, 1.0));
  return mix(
    mix(mix(n000, n100, f.x), mix(n010, n110, f.x), f.y),
    mix(mix(n001, n101, f.x), mix(n011, n111, f.x), f.y),
    f.z
  );
}

// FBM 湍流：4 倍频，天然形成火焰特有的多尺度卷动。
float fbm3(vec3 p) {
  float sum = 0.0;
  float amplitude = 0.5;
  for (int i = 0; i < 4; i += 1) {
    sum += amplitude * valueNoise3(p);
    p = p * 2.03 + vec3(3.1, 1.7, 5.3);
    amplitude *= 0.5;
  }
  return sum;
}

void main() {
  vFlameUv = uv;
  vec3 displaced = position;
  float h = clamp(position.y / max(uHeight, 0.0001), 0.0, 1.0);
  vHeight = h;

  // --- FBM 湍流卷动 ---------------------------------------------------
  float scroll = uTime * uTurbulenceScroll;
  vec3 noisePos = vec3(
    position.x * uTurbulenceScale,
    position.y * uTurbulenceScale * 0.55 - scroll,
    position.z * uTurbulenceScale
  );
  float primary = fbm3(noisePos);
  float secondary = fbm3(noisePos * 2.17 + vec3(11.3, 7.7, 3.1) + scroll * 0.32);
  vTurbulence = primary;

  float radial = length(displaced.xz);
  vec2 outward = radial > 0.0001 ? displaced.xz / radial : vec2(1.0, 0.0);
  vec2 tangent = vec2(-outward.y, outward.x);

  // 湍流横向位移：内层幅度更小，保持内焰的致密感。
  float amplitude = uTurbulenceAmount * h * (0.45 + 0.55 * uLayerFade);
  displaced.xz += outward * (primary - 0.5) * 2.0 * amplitude;
  displaced.xz += tangent * (secondary - 0.5) * 2.0 * amplitude * uTurbulenceSwirl;

  // --- 自转：噪声驱动的卷动旋转 -------------------------------------
  float spin = (primary - 0.5) * uTurbulenceSwirl * h * 1.8;
  float cosSpin = cos(spin);
  float sinSpin = sin(spin);
  displaced.xz = mat2(cosSpin, -sinSpin, sinSpin, cosSpin) * displaced.xz;

  // --- 暴风雪风偏倾斜 --------------------------------------------------
  // 阵风让风偏强度起伏；高度越高偏得越远；内层火焰继承系数更小。
  float gust = 0.70 + 0.30 * sin(uTime * uWindGust * 6.2831853);
  float wind = uWindStrength * gust * uLayerFade;
  displaced.xz += uWindDirection * wind * pow(h, 1.55);

  // --- 顶部撕裂：按噪声把上半截削成彼此分离的火舌 --------------------
  // 只靠整体缩放只能得到"光滑锥体"，真正的火舌需要噪声决定哪一块被削掉。
  float tongueMask = smoothstep(0.42, 0.78, secondary) * smoothstep(0.24, 0.86, h);
  displaced.xz *= 1.0 - 0.58 * tongueMask;
  displaced.y *= 1.0 - 0.36 * tongueMask * h;
  displaced.y *= 1.0 - 0.1 * h * (0.45 + 0.55 * secondary);
  displaced.xz *= 1.0 - 0.12 * h * h;

  vec4 viewPosition = modelViewMatrix * vec4(displaced, 1.0);
  vViewDirection = normalize(-viewPosition.xyz);
  vViewNormal = normalize(normalMatrix * normal);
  gl_Position = projectionMatrix * viewPosition;
}
`;

/** 火焰片元着色器源码。 */
export const FLAME_FRAGMENT_SHADER = /* glsl */ `
uniform float uTime;
uniform float uOpacity;
uniform float uLayerMix;
uniform vec3 uHotColor;
uniform vec3 uMidColor;
uniform vec3 uCoolColor;

varying vec2 vFlameUv;
varying float vHeight;
varying float vTurbulence;
varying vec3 vViewNormal;
varying vec3 vViewDirection;

void main() {
  float h = vHeight;

  // --- 颜色：底部炽白 → 中部橙 → 顶部赤红 ----------------------------
  vec3 color = mix(uHotColor, uMidColor, smoothstep(0.0, 0.44, h));
  color = mix(color, uCoolColor, smoothstep(0.36, 0.96, h));

  // 湍流明暗（火焰内部的热浪）
  float flicker = 0.68 + 0.42 * vTurbulence;

  // --- Additive 柔光边缘渐变 ------------------------------------------
  // 视线越贴合表面（掠射）贡献越低，正对中心最亮；DoubleSide 让前后壳叠加。
  // 但旋转体侧壁几乎与视线平行，若完全按 facing 衰减，火焰会只剩正对相机的一根亮柱，
  // 因此保留 0.4 的基线贡献，保证整团火焰都有体积感。
  float facing = abs(dot(normalize(vViewNormal), normalize(vViewDirection)));
  float edge = 0.4 + 0.6 * pow(clamp(facing, 0.0, 1.0), 0.75);

  // 高度淡出与根部收束。
  // 注意：淡出不能一路吃到 0，否则火焰上半截会整段消失，只剩贴着地面的一团亮斑。
  float heightFade = 1.0 - 0.5 * smoothstep(0.30, 1.0, h);
  float root = smoothstep(0.0, 0.08, h);

  // 顶部被湍流撕碎：撕裂阈值抬高，让火舌保持可辨的轮廓。
  float tear = smoothstep(0.0, 0.12, (1.0 - h * 1.32) + vTurbulence * 0.5);

  float alpha = uOpacity * edge * heightFade * root * tear * flicker;

  // 细微颗粒感，避免大面积平色
  float grain = 0.88 + 0.24 * fract(sin(dot(vFlameUv, vec2(12.9898, 78.233))) * 43758.5453);
  alpha *= grain;

  // 湍流强的区域半透明，形成火舌之间的通透感，而不是一块实心亮斑。
  alpha *= mix(0.52, 1.0, smoothstep(0.3, 0.68, vTurbulence));

  // 内焰整体向炽白偏移
  color = mix(color, uHotColor, uLayerMix * (1.0 - h * 0.72));

  if (alpha <= 0.002) {
    discard;
  }

  gl_FragColor = vec4(color * (0.82 + 0.5 * flicker), alpha);
  #include <colorspace_fragment>
}
`;

/** 火焰着色器 uniform 集合。 */
export interface FlameUniforms {
  /** 当前时间（s）。 */
  uTime: { value: number };
  /** FBM 湍流尺度。 */
  uTurbulenceScale: { value: number };
  /** FBM 湍流卷动速度。 */
  uTurbulenceScroll: { value: number };
  /** 湍流横向位移强度（m）。 */
  uTurbulenceAmount: { value: number };
  /** 湍流自转强度。 */
  uTurbulenceSwirl: { value: number };
  /** 暴风雪风偏强度（m）。 */
  uWindStrength: { value: number };
  /** 暴风雪风向（xz 平面单位向量）。 */
  uWindDirection: { value: Vector2 };
  /** 阵风频率（Hz）。 */
  uWindGust: { value: number };
  /** 该层火焰高度（m）。 */
  uHeight: { value: number };
  /** 该层风偏继承系数（0=不偏，1=完全偏）。 */
  uLayerFade: { value: number };
  /** 基础不透明度。 */
  uOpacity: { value: number };
  /** 内焰偏白系数。 */
  uLayerMix: { value: number };
  /** 炽白颜色。 */
  uHotColor: { value: Color };
  /** 中段橙颜色。 */
  uMidColor: { value: Color };
  /** 顶部赤红颜色。 */
  uCoolColor: { value: Color };
}

/** 单层火焰的外观参数。 */
export interface FlameLayerStyle {
  /** 该层高度（m）。 */
  readonly height: number;
  /** 该层最大半径（m）。 */
  readonly radius: number;
  /** 风偏继承系数。 */
  readonly layerFade: number;
  /** 内焰偏白系数。 */
  readonly layerMix: number;
  /** 基础不透明度。 */
  readonly opacity: number;
  /** 炽白颜色。 */
  readonly hotColor: number;
  /** 中段颜色。 */
  readonly midColor: number;
  /** 顶部颜色。 */
  readonly coolColor: number;
}

/** 湍流与风场参数（由 `CAMPFIRE` 配置注入）。 */
export interface FlameTurbulenceSettings {
  /** FBM 湍流尺度。 */
  readonly turbulenceScale: number;
  /** FBM 湍流卷动速度。 */
  readonly turbulenceScroll: number;
  /** 湍流横向位移强度（m）。 */
  readonly turbulenceAmount: number;
  /** 湍流自转强度。 */
  readonly turbulenceSwirl: number;
  /** 暴风雪风偏强度（m）。 */
  readonly windStrength: number;
  /** 暴风雪风向（xz 平面单位向量）。 */
  readonly windDirection: { readonly x: number; readonly z: number };
  /** 阵风频率（Hz）。 */
  readonly windGust: number;
}

/** 创建单层火焰的 uniform 集合。 */
export function createFlameUniforms(
  style: FlameLayerStyle,
  settings: FlameTurbulenceSettings,
): FlameUniforms {
  // 风向做一次归一化，保证顶点着色器里可以直接按单位长度平移。
  const wind = new Vector2(settings.windDirection.x, settings.windDirection.z);
  if (wind.lengthSq() > 1e-8) {
    wind.normalize();
  }
  return {
    uTime: { value: 0 },
    uTurbulenceScale: { value: settings.turbulenceScale },
    uTurbulenceScroll: { value: settings.turbulenceScroll },
    uTurbulenceAmount: { value: settings.turbulenceAmount },
    uTurbulenceSwirl: { value: settings.turbulenceSwirl },
    uWindStrength: { value: settings.windStrength },
    uWindDirection: { value: wind },
    uWindGust: { value: settings.windGust },
    uHeight: { value: style.height },
    uLayerFade: { value: style.layerFade },
    uOpacity: { value: style.opacity },
    uLayerMix: { value: style.layerMix },
    uHotColor: { value: new Color(style.hotColor) },
    uMidColor: { value: new Color(style.midColor) },
    uCoolColor: { value: new Color(style.coolColor) },
  };
}
