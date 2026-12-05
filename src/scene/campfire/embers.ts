import {
  AdditiveBlending,
  BufferAttribute,
  BufferGeometry,
  Color,
  Points,
  ShaderMaterial,
  Vector2,
} from 'three';

import { CAMPFIRE } from '../config.ts';
import type { CampfireTextureSet } from './textures.ts';
import { randomUnit } from './random.ts';

/**
 * 篝火火星：38 粒上升的余烬。
 *
 * 用 `Points` + 自定义着色器实现：
 * - 每粒火星有独立的速度、相位、尺寸与横向摆动频率；
 * - 生命期用 `fract()` 循环，上升轨迹叠加横向摆动与暴风雪风偏；
 * - 颜色随生命期由炽白 → 橙 → 暗红，尺寸与透明度同步衰减。
 */

/** 火星实例。 */
export interface CampfireEmbers {
  /** 火星根节点。 */
  readonly points: Points;
  /** 火星数量。 */
  readonly count: number;
  /** 更新动画（传入累计秒数）。 */
  update(elapsedSeconds: number): void;
  /** 更新点精灵的像素缩放（视口高度变化后必须重算，否则火星会糊成一片）。 */
  setPixelScale(pixelScale: number): void;
  /** 释放几何体与材质。 */
  dispose(): void;
}

/** 创建火星。 */
export function createCampfireEmbers(options: {
  /** 篝火贴图库。 */
  readonly textures: CampfireTextureSet;
  /** 初始半径（m），决定火星从火塘周围的哪一圈升起。 */
  readonly radius?: number;
  /** 点精灵像素缩放：视口高度 / (2·tan(fov/2))，由场景门面按实际视口注入。 */
  readonly pixelScale?: number;
}): CampfireEmbers {
  const count = CAMPFIRE.emberCount;
  const radius = options.radius ?? CAMPFIRE.coalBedRadius * 0.55;

  const positions = new Float32Array(count * 3);
  const params = new Float32Array(count * 4);

  for (let index = 0; index < count; index += 1) {
    const angle = randomUnit(index * 3.1 + 0.7) * Math.PI * 2;
    const distance = Math.sqrt(randomUnit(index * 5.3 + 1.9)) * radius;
    positions[index * 3] = Math.cos(angle) * distance;
    positions[index * 3 + 1] = 0.18 + randomUnit(index * 7.9) * 0.16;
    positions[index * 3 + 2] = Math.sin(angle) * distance;

    // x: 随机种子；y: 上升速度倍率；z: 点尺寸；w: 生命相位
    params[index * 4] = randomUnit(index * 11.7 + 4.3);
    params[index * 4 + 1] = 0.65 + randomUnit(index * 13.1 + 2.1) * 0.8;
    params[index * 4 + 2] = 0.45 + randomUnit(index * 17.3 + 6.5) * 0.85;
    params[index * 4 + 3] = randomUnit(index * 19.9 + 8.7);
  }

  const geometry = new BufferGeometry();
  geometry.setAttribute('position', new BufferAttribute(positions, 3));
  geometry.setAttribute('aEmberParams', new BufferAttribute(params, 4));

  const material = new ShaderMaterial({
    uniforms: {
      uTime: { value: 0 },
      uRiseHeight: { value: CAMPFIRE.emberRiseHeight },
      uSway: { value: CAMPFIRE.emberSway },
      uSize: { value: CAMPFIRE.emberSize },
      uPixelScale: { value: options.pixelScale ?? 900 },
      uLifetime: { value: CAMPFIRE.emberLifetime },
      uWindDirection: { value: new Vector2(CAMPFIRE.windDirection.x, CAMPFIRE.windDirection.z) },
      uWindStrength: { value: CAMPFIRE.windStrength },
      uMap: { value: options.textures.emberSprite },
      uHotColor: { value: new Color(0xfff3d0) },
      uWarmColor: { value: new Color(0xff7a1e) },
      uCoolColor: { value: new Color(0x8c2404) },
    },
    vertexShader: /* glsl */ `
      uniform float uTime;
      uniform float uRiseHeight;
      uniform float uSway;
      uniform float uSize;
      uniform float uPixelScale;
      uniform float uLifetime;
      uniform vec2 uWindDirection;
      uniform float uWindStrength;

      attribute vec4 aEmberParams;

      varying float vLife;
      varying float vSeed;

      void main() {
        float seed = aEmberParams.x;
        float speed = aEmberParams.y;
        float size = aEmberParams.z;
        float phase = aEmberParams.w;

        float life = fract(uTime / max(uLifetime, 0.001) * speed + phase);
        vLife = life;
        vSeed = seed;

        vec3 displaced = position;
        float rise = life * uRiseHeight * (0.55 + 0.6 * speed);

        // 横向摆动：不同火星的频率与相位都不同，避免整齐划一。
        displaced.x += sin(uTime * (1.1 + seed * 1.7) + phase * 6.2831) * uSway * life;
        displaced.z += cos(uTime * (0.9 + seed * 1.3) + phase * 4.7) * uSway * life * 0.75;

        // 暴风雪风偏：越高偏得越远。
        displaced.xz += uWindDirection * uWindStrength * rise * 0.42;
        displaced.y += rise;

        vec4 viewPosition = modelViewMatrix * vec4(displaced, 1.0);
        // uSize 是火星的世界尺寸（m），乘以像素缩放再除以视距，得到屏幕像素尺寸。
        gl_PointSize =
          uSize * size * (1.0 - life * 0.55) * (uPixelScale / max(-viewPosition.z, 0.1));
        gl_Position = projectionMatrix * viewPosition;
      }
    `,
    fragmentShader: /* glsl */ `
      uniform sampler2D uMap;
      uniform vec3 uHotColor;
      uniform vec3 uWarmColor;
      uniform vec3 uCoolColor;

      varying float vLife;
      varying float vSeed;

      void main() {
        vec4 sprite = texture2D(uMap, gl_PointCoord);
        float alpha = sprite.a;
        if (alpha <= 0.01) {
          discard;
        }

        vec3 color = mix(uHotColor, uWarmColor, smoothstep(0.0, 0.45, vLife));
        color = mix(color, uCoolColor, smoothstep(0.5, 1.0, vLife));
        // 每粒火星的亮度略有差异。
        color *= 0.72 + 0.46 * vSeed;

        float fade = 1.0 - smoothstep(0.55, 1.0, vLife);
        float flicker = 0.82 + 0.18 * sin(vLife * 42.0 + vSeed * 19.0);

        gl_FragColor = vec4(color, alpha * fade * flicker);
        #include <colorspace_fragment>
      }
    `,
    transparent: true,
    blending: AdditiveBlending,
    depthWrite: false,
    depthTest: true,
    toneMapped: false,
  });

  const points = new Points(geometry, material);
  points.name = 'campfire-embers';
  points.frustumCulled = false;
  points.renderOrder = 25;

  return {
    points,
    count,
    update(elapsedSeconds: number): void {
      const uniforms = material.uniforms;
      if (uniforms['uTime']) {
        (uniforms['uTime'] as { value: number }).value = elapsedSeconds;
      }
    },
    setPixelScale(pixelScale: number): void {
      const uniforms = material.uniforms;
      if (uniforms['uPixelScale']) {
        (uniforms['uPixelScale'] as { value: number }).value = pixelScale;
      }
    },
    dispose(): void {
      geometry.dispose();
      material.dispose();
    },
  };
}

