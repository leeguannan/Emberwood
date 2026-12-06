/**
 * Emberwood（燃薪）· 劈柴专注视角场景 · 材质与贴图管线 · 材质库。
 *
 * 本模块只负责「材质」，贴图由 `textures.ts` 提供。所有材质都是 `MeshStandardMaterial`
 * （PBR 工作流），参数全部取自 `config.ts` 的 `MATERIALS`，方便美术侧单点调参。
 *
 * 单位约定：
 * - `normalScale` 为无量纲倍率（1 = 与程序化法线贴图原始强度一致）。
 * - `aoMapIntensity` 为无量纲倍率（0 = 关闭环境光遮蔽，1 = 完全按贴图强度）。
 * - `envMapIntensity` 为无量纲倍率（1 = 与场景环境光等强度）。
 * - 所有颜色常量均为 sRGB 十六进制字面量，`MeshStandardMaterial` 会按 sRGB 解释。
 */

import { DoubleSide, FrontSide, MeshStandardMaterial, Vector2, type Texture } from 'three';

import { MATERIAL_GROUP, type MaterialGroupIndex } from '../game/meshSlicer.ts';
import { MATERIALS } from './config.ts';
import type { MaterialLibrary, MaterialLibraryOptions, PbrTextureSet, TextureLibrary } from './types.ts';

/**
 * 贴图库的可选扩展能力。
 *
 * `types.ts` 的 `TextureLibrary` 契约里没有暴露「KTX2 烘焙完成」的信号，
 * 这里用鸭子类型探测可选的 `ready` 字段：存在就等它 resolve 后把材质重绑到烘焙贴图，
 * 不存在（其他实现者提供的库）则保持一次性绑定，行为完全兼容。
 */
interface TextureLibraryWithReady {
  readonly ready?: unknown;
}

/** 把一套 PBR 贴图绑定到材质上，并标记着色器需要重编译。 */
function bindPbrTextures(material: MeshStandardMaterial, set: PbrTextureSet): void {
  material.map = set.albedo;
  material.normalMap = set.normalMap;
  material.roughnessMap = set.roughnessMap;
  material.aoMap = set.aoMap;
  // AO 与 albedo 共用同一套 UV：几何体只有 `uv` 一套顶点属性，
  // three 的 aoMap 默认 channel 为 1（uv1），显式压回 0 避免采样恒为 (0,0)。
  material.aoMap.channel = 0;
  material.needsUpdate = true;
}

/**
 * 取出贴图库上的可选 `ready` Promise。
 *
 * @returns 可等待的 Promise；库未提供该能力时返回 `null`。
 */
function getReadyPromise(textures: TextureLibrary): Promise<unknown> | null {
  // 交叉类型避免「弱类型检测」把无共同属性的对象判为不兼容。
  const candidate = textures as TextureLibrary & TextureLibraryWithReady;
  const ready = candidate.ready;
  if (ready === null || ready === undefined) {
    return null;
  }
  if (typeof (ready as { then?: unknown }).then !== 'function') {
    return null;
  }
  return ready as Promise<unknown>;
}

/**
 * 创建场景材质库。
 *
 * 木材三件套 `wood` 的下标严格等于 `meshSlicer.ts` 的 `MATERIAL_GROUP`：
 * - `wood[0]` → `MATERIAL_GROUP.BARK`（树皮，0）
 * - `wood[1]` → `MATERIAL_GROUP.END_GRAIN`（年轮端面，1）
 * - `wood[2]` → `MATERIAL_GROUP.HEARTWOOD`（心材，2）
 *
 * 因此几何体的 `materialIndex` 可以直接作为 `wood` 的下标使用。
 *
 * @param options 贴图库与环境贴图强度配置。
 * @returns 材质库实例，调用方负责在场景销毁时调用 `dispose()`。
 */
export function createMaterialLibrary(options: MaterialLibraryOptions): MaterialLibrary {
  const textures = options.textures;
  const envMapIntensity = options.envMapIntensity ?? MATERIALS.envMapIntensity;

  /* ---------------------------------------------------------------------- */
  /* 木材三件套                                                              */
  /* ---------------------------------------------------------------------- */

  /** 树皮：粗糙度最高，法线最强，突出纵向纤维与深色裂缝。 */
  const bark = new MeshStandardMaterial({
    name: 'bark',
    map: textures.bark.albedo,
    normalMap: textures.bark.normalMap,
    roughnessMap: textures.bark.roughnessMap,
    aoMap: textures.bark.aoMap,
    aoMapIntensity: 0.9,
    normalScale: new Vector2(MATERIALS.barkNormalScale, MATERIALS.barkNormalScale),
    roughness: MATERIALS.barkRoughness,
    metalness: 0,
    envMapIntensity,
    side: FrontSide,
  });

  /** 年轮端面：同心圆纹理，粗糙度居中。 */
  const endGrain = new MeshStandardMaterial({
    name: 'end-grain',
    map: textures.endGrain.albedo,
    normalMap: textures.endGrain.normalMap,
    roughnessMap: textures.endGrain.roughnessMap,
    aoMap: textures.endGrain.aoMap,
    aoMapIntensity: 0.85,
    normalScale: new Vector2(MATERIALS.endGrainNormalScale, MATERIALS.endGrainNormalScale),
    roughness: MATERIALS.endGrainRoughness,
    metalness: 0,
    envMapIntensity,
    side: FrontSide,
  });

  /** 心材：新鲜劈面，最光滑（粗糙度最低），法线最弱。 */
  const heartwood = new MeshStandardMaterial({
    name: 'heartwood',
    map: textures.heartwood.albedo,
    normalMap: textures.heartwood.normalMap,
    roughnessMap: textures.heartwood.roughnessMap,
    aoMap: textures.heartwood.aoMap,
    aoMapIntensity: 0.8,
    normalScale: new Vector2(MATERIALS.heartwoodNormalScale, MATERIALS.heartwoodNormalScale),
    roughness: MATERIALS.heartwoodRoughness,
    metalness: 0,
    envMapIntensity,
    side: FrontSide,
  });

  /**
   * 地面散落的旧柴根：风化发暗的旧木。
   *
   * 直接用树皮材质会读成一地白棍子（树皮贴图本身偏白桦木色），
   * 这里压一层暗褐色，让它退回"背景杂物"的层级。
   */
  const woodDebris = new MeshStandardMaterial({
    name: 'wood-debris',
    map: textures.bark.albedo,
    normalMap: textures.bark.normalMap,
    roughnessMap: textures.bark.roughnessMap,
    aoMap: textures.bark.aoMap,
    aoMapIntensity: 0.9,
    normalScale: new Vector2(MATERIALS.barkNormalScale, MATERIALS.barkNormalScale),
    roughness: 0.98,
    metalness: 0,
    color: 0x6b5942,
    envMapIntensity,
    side: FrontSide,
  });

  /**
   * 三套木材材质按 `MATERIAL_GROUP` 建立映射。
   *
   * 用 `Record<MaterialGroupIndex, MeshStandardMaterial>` 是为了让「漏写某个材质组」
   * 在编译期就报错，而不是运行时才发现数组下标错位。
   */  const woodByGroup: Record<MaterialGroupIndex, MeshStandardMaterial> = {
    [MATERIAL_GROUP.BARK]: bark,
    [MATERIAL_GROUP.END_GRAIN]: endGrain,
    [MATERIAL_GROUP.HEARTWOOD]: heartwood,
  };

  /**
   * 木材三件套：下标严格等于 `MATERIAL_GROUP`。
   * `wood[0]`=BARK(0)、`wood[1]`=END_GRAIN(1)、`wood[2]`=HEARTWOOD(2)。
   */
  const wood: readonly [MeshStandardMaterial, MeshStandardMaterial, MeshStandardMaterial] = [
    woodByGroup[MATERIAL_GROUP.BARK],
    woodByGroup[MATERIAL_GROUP.END_GRAIN],
    woodByGroup[MATERIAL_GROUP.HEARTWOOD],
  ];

  /* ---------------------------------------------------------------------- */
  /* 地面 / 木屑 / 落叶 / 树冠                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * 林地地面：苔藓草地贴图，粗糙度接近 1，靠 AO 表现坑洼。
   *
   * `vertexColors` 打开后由 `environment.ts` 的地面顶点色接管大尺度渐变
   * （踩秃暖土 → 草绿 → 林缘深苔藓），贴图只负责近景细节。
   */
  const ground = new MeshStandardMaterial({
    name: 'ground',
    map: textures.ground.albedo,
    normalMap: textures.ground.normalMap,
    roughnessMap: textures.ground.roughnessMap,
    aoMap: textures.ground.aoMap,
    aoMapIntensity: 0.9,
    normalScale: new Vector2(0.75, 0.75),
    roughness: 0.95,
    metalness: 0,
    vertexColors: true,
    envMapIntensity,
    side: FrontSide,
  });

  /** 木屑薄层：借用心材纤维贴图做底纹，压成低饱和的浅木色。 */
  const sawdust = new MeshStandardMaterial({
    name: 'sawdust',
    map: textures.heartwood.albedo,
    color: 0x9d907c,
    roughness: 0.99,
    metalness: 0,
    envMapIntensity,
    side: FrontSide,
  });

  /** 落叶：暖橙褐色，双面渲染（叶片本身没有背面）。 */
  const leafLitter = new MeshStandardMaterial({
    name: 'leaf-litter',
    color: 0xc07a33,
    roughness: 0.92,
    metalness: 0,
    envMapIntensity,
    side: DoubleSide,
  });

  /** 树冠：绿色系、高粗糙度；平滑着色以逼近叶簇的体积感（几何为低模，轮廓仍为程式化）。 */
  const foliage = new MeshStandardMaterial({
    name: 'foliage',
    color: 0x2f4522,
    roughness: 0.95,
    metalness: 0,
    // 逐顶点色调：每棵树/每丛灌木各偏一点，林墙才不是一块死绿。
    vertexColors: true,
    // 平面着色：低模针叶层按面片着色，枝叶起伏才有明暗层次，
    // 否则一片平滑绿面会读成剪纸。
    flatShading: true,
    envMapIntensity,
    side: DoubleSide,
  });

  /**
   * 远景针叶林：压暗并偏冷，制造空气透视，
   * 让背景林墙退到剪影层而不是和近景树抢注意力。
   */
  const foliageFar = new MeshStandardMaterial({
    name: 'foliage-far',
    color: 0x22331a,
    roughness: 0.98,
    metalness: 0,
    vertexColors: true,
    flatShading: true,
    envMapIntensity,
    side: DoubleSide,
  });

  /* ---------------------------------------------------------------------- */
  /* 环境贴图                                                                */
  /* ---------------------------------------------------------------------- */

  /** 参与环境贴图的全部材质（顺序固定，便于排查）。 */
  const allMaterials: readonly MeshStandardMaterial[] = [
    bark,
    endGrain,
    heartwood,
    ground,
    sawdust,
    leafLitter,
    foliage,
    foliageFar,
    woodDebris,
  ];

  /**
   * 统一应用环境贴图（IBL）。
   *
   * @param envMap 环境贴图（通常为 PMREM 处理后的 `Texture`）。
   * @param intensity 环境光强度，缺省用 `config.MATERIALS.envMapIntensity`。
   */
  const applyEnvironment = (envMap: Texture, intensity?: number): void => {
    const value = intensity ?? envMapIntensity;
    for (const material of allMaterials) {
      material.envMap = envMap;
      material.envMapIntensity = value;
      material.needsUpdate = true;
    }
  };

  /* ---------------------------------------------------------------------- */
  /* KTX2 烘焙到位后的贴图重绑                                                */
  /* ---------------------------------------------------------------------- */

  /** 把所有材质重新指向（可能是 KTX2 烘焙后的）贴图。 */
  const rebindTextures = (): void => {
    bindPbrTextures(bark, textures.bark);
    bindPbrTextures(endGrain, textures.endGrain);
    bindPbrTextures(heartwood, textures.heartwood);
    bindPbrTextures(ground, textures.ground);
    sawdust.map = textures.heartwood.albedo;
    sawdust.needsUpdate = true;
  };

  const ready = getReadyPromise(textures);
  if (ready !== null) {
    void ready.then(
      () => {
        try {
          rebindTextures();
        } catch {
          // 重绑失败不影响已在场景中生效的材质，忽略即可。
        }
      },
      () => {
        // 贴图库未就绪：保持当前（程序化兜底）贴图。
      },
    );
  }

  const library: MaterialLibrary = {
    wood,
    bark,
    endGrain,
    heartwood,
    ground,
    sawdust,
    leafLitter,
    foliage,
    foliageFar,
    woodDebris,
    applyEnvironment,
    dispose(): void {
      for (const material of allMaterials) {
        material.dispose();
      }
    },
  };

  return library;
}
