/**
 * Emberwood（燃薪）· 劈柴专注视角 · 共享类型契约
 *
 * `src/scene/**` 被拆成四个互不重叠的模块，靠本文件对齐接口：
 *
 *   textures.ts   →  贴图库（KTX2 管线 + 程序化兜底）
 *   materials.ts  →  材质库（三套木材 PBR + 地面/木屑/落叶/植被）
 *   environment.ts→  林间空地、根瘤木桩、粉尘池、地面柴根、灯光与 PMREM 环境
 *   pile.ts       →  金字塔柴垛分批飞入
 *   chopping.ts   →  劈砍闭环（导引线、下斧、多木留桩、球面转镜头、成根落草）
 *   ChoppingScene.ts → 对外门面
 *
 * 约定：`src/scene/math/**` 内的模块是纯函数（不 import three），
 * 因此可以被 node:test 直接单测。
 */

import type {
  DirectionalLight,
  Group,
  HemisphereLight,
  Mesh,
  MeshStandardMaterial,
  Scene,
  SpotLight,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three';

import type { MeshData } from '../game/meshSlicer.ts';

/* -------------------------------------------------------------------------- */
/* 贴图库                                                                      */
/* -------------------------------------------------------------------------- */

/** 一套完整 PBR 贴图：Albedo + NormalMap + RoughnessMap + AO。 */
export interface PbrTextureSet {
  /** 基色贴图，sRGB。 */
  readonly albedo: Texture;
  /** 切线空间法线贴图，线性。 */
  readonly normalMap: Texture;
  /** 粗糙度贴图，线性。 */
  readonly roughnessMap: Texture;
  /** 环境光遮蔽贴图，线性。 */
  readonly aoMap: Texture;
}

export interface TextureLibraryOptions {
  /** 渲染器实例：KTX2 转码能力检测与各向异性上限都依赖它。 */
  readonly renderer: WebGLRenderer;
  /** KTX2 贴图根目录；缺省或加载失败时走程序化兜底贴图。 */
  readonly ktx2BaseUrl?: string;
  /** 各向异性采样级别；缺省取 `renderer.capabilities.getMaxAnisotropy()`。 */
  readonly anisotropy?: number;
}

/**
 * 贴图库：四套 PBR（树皮 / 年轮 / 心材 / 地面）+ 树冠斑驳 cookie。
 *
 * 贴图来源优先级：KTX2 烘焙资产 → 程序化生成兜底。
 */
export interface TextureLibrary {
  readonly bark: PbrTextureSet;
  readonly endGrain: PbrTextureSet;
  readonly heartwood: PbrTextureSet;
  readonly ground: PbrTextureSet;
  /** 树冠斑驳光影 cookie，供 `SpotLight.map` 使用（灰度，中心亮边缘暗）。 */
  readonly canopyCookie: Texture;
  /** 实际是否加载到了 KTX2 烘焙资产（false = 走了程序化兜底）。 */
  readonly usingBakedKtx2: boolean;
  dispose(): void;
}

/* -------------------------------------------------------------------------- */
/* 材质库                                                                      */
/* -------------------------------------------------------------------------- */

export interface MaterialLibraryOptions {
  readonly textures: TextureLibrary;
  /** 环境贴图强度基线，缺省取 config.MATERIALS.envMapIntensity。 */
  readonly envMapIntensity?: number;
}

/**
 * 材质库。
 *
 * `wood` 的顺序必须严格对应 `meshSlicer.ts` 的 `MATERIAL_GROUP`：
 * `[BARK(0), END_GRAIN(1), HEARTWOOD(2)]`。
 */
export interface MaterialLibrary {
  /** 三套木材材质，索引即 `MATERIAL_GROUP` 的 materialIndex。 */
  readonly wood: readonly [MeshStandardMaterial, MeshStandardMaterial, MeshStandardMaterial];
  readonly bark: MeshStandardMaterial;
  readonly endGrain: MeshStandardMaterial;
  readonly heartwood: MeshStandardMaterial;
  readonly ground: MeshStandardMaterial;
  readonly sawdust: MeshStandardMaterial;
  readonly leafLitter: MeshStandardMaterial;
  readonly foliage: MeshStandardMaterial;
  /** 统一设置环境贴图与强度。 */
  applyEnvironment(envMap: Texture, intensity?: number): void;
  dispose(): void;
}

/* -------------------------------------------------------------------------- */
/* 场景环境                                                                    */
/* -------------------------------------------------------------------------- */

export interface EnvironmentOptions {
  readonly materials: MaterialLibrary;
  readonly renderer: WebGLRenderer;
  /** 环境贴图强度，缺省取 `config.MATERIALS.envMapIntensity`。 */
  readonly envMapIntensity?: number;
}

/** 静态场景环境：林间空地、根瘤木桩、木屑池、地面柴根、灯光与 PMREM 环境。 */
export interface EnvironmentResult {
  /** 全部静态场景对象的根节点。 */
  readonly group: Group;
  /** 地面基准高度（m）。 */
  readonly groundY: number;
  /** 金字塔柴垛锚点（世界坐标）。 */
  readonly pileAnchor: Vector3;
  /** 主阳光。 */
  readonly sun: DirectionalLight;
  /** 半球补光。 */
  readonly hemi: HemisphereLight;
  /** 树冠斑驳光（已挂载 `.map` cookie）。 */
  readonly canopySpot: SpotLight;
  /** RoomEnvironment PMREM 环境贴图。 */
  readonly environmentMap: Texture;
  dispose(): void;
}

/* -------------------------------------------------------------------------- */
/* 柴垛                                                                        */
/* -------------------------------------------------------------------------- */

export interface PileStackerOptions {
  readonly materials: MaterialLibrary;
  /** 柴垛锚点（世界坐标），第一垛的中心。 */
  readonly anchor: Vector3;
  /** 柴径（m）：金字塔层间距 = √3/2 × 柴径。 */
  readonly logDiameter: number;
  /** 底层根数（5→4→3→2→1）。 */
  readonly baseWidth: number;
  /** 单件飞行动画时长（s）。 */
  readonly flightDuration: number;
  /** 每批起飞件数。 */
  readonly batchSize: number;
  /** 批内起飞间隔（s）。 */
  readonly batchStagger: number;
  /** 批间隔（s）。 */
  readonly batchInterval: number;
  /** 统一缩放夹紧区间。 */
  readonly scaleClamp: { readonly min: number; readonly max: number };
  /**
   * 起始槽位序号（跨垛累计，默认 0）。
   * 右侧已预置一垛 5→4→3→2→1 金字塔时，动态码垛传 15 → 排到下一垛。
   */
  readonly startIndex?: number;
}

/**
 * 金字塔柴垛：接收已成根的木柴（真实劈裂后的 Mesh），
 * 沿长轴卧平后分批飞入 5→4→3→2→1 交错槽位。
 */
export interface PileStacker {
  /** 登记一块待码垛木柴。mesh 的几何体已是真实劈裂结果。 */
  enqueue(mesh: Mesh): void;
  /** 推进动画。 */
  update(deltaSeconds: number): void;
  /** 是否正在飞入。 */
  readonly isAnimating: boolean;
  /** 已落位数量。 */
  readonly filledCount: number;
  /** 待飞入数量。 */
  readonly pendingCount: number;
  dispose(): void;
}

/* -------------------------------------------------------------------------- */
/* 木片 / 柴根                                                                 */
/* -------------------------------------------------------------------------- */

/** 木片（留在木桩上继续劈）与柴根（成根，可落草码垛）。 */
export type PieceKind = 'slab' | 'root';

/**
 * 木桩上的一块待劈物。
 *
 * 几何体约定：`mesh.geometry` 已经把质心平移到原点，纤维方向对齐本地 +Y，
 * 薄轴对齐本地 -X，宽轴对齐本地 +Z；`mesh.position` 是它在世界里的落点。
 */
export interface StumpPiece {
  readonly id: number;
  readonly mesh: Mesh;
  /** 与 mesh 对应的 MeshData（世界坐标，材质组顺序同 meshSlicer 约定）。 */
  readonly data: MeshData;
  /** 当前类别。 */
  readonly kind: PieceKind;
  /** 是否已成根（可落草、可码垛）。 */
  readonly readyForPile: boolean;
  /** 切面法线方位角 `atan2(x, z)`（弧度）。 */
  readonly cutAzimuth: number;
  /** 水平投影凸包（XZ），供 XZ 排斥使用。 */
  readonly footprint: ReadonlyArray<{ readonly x: number; readonly z: number }>;
  /** 截面足迹（米）。 */
  readonly footprintSize: { readonly width: number; readonly thickness: number; readonly height: number };
}

/* -------------------------------------------------------------------------- */
/* 对外门面                                                                    */
/* -------------------------------------------------------------------------- */

/** 劈柴场景的对外状态。 */
export type ChoppingScenePhase =
  /** 空闲，可点击木片。 */
  | 'idle'
  /** 落斧动画中。 */
  | 'chopping'
  /** 镜头绕木桩旋转中（薄片需要转 90°）。 */
  | 'rotating'
  /** 柴根正在飞落桩旁地面。 */
  | 'dropping'
  /** 全部收工，木柴正在分批码垛。 */
  | 'stacking'
  /** 已完成本段。 */
  | 'completed';

export interface ChoppingSceneOptions {
  /** 渲染画布；缺省时按 `container` 尺寸自动创建。 */
  readonly canvas?: HTMLCanvasElement;
  /** 挂载容器；缺省时使用传入的 canvas 或不挂载。 */
  readonly container?: HTMLElement;
  /** 外部渲染器（复用已有 WebGL 上下文）。 */
  readonly renderer?: WebGLRenderer;
  /** 外部场景（默认新建）。 */
  readonly scene?: Scene;
  /** KTX2 烘焙贴图根目录。 */
  readonly ktx2BaseUrl?: string;
  /** 是否显示 HUD（无 DOM 环境下自动跳过）。 */
  readonly enableHud?: boolean;
  /** 状态变化回调。 */
  readonly onPhaseChange?: (phase: ChoppingScenePhase) => void;
  /** 场景纯净校验回调：返回 false 表示发现违规对象。 */
  readonly onPurityViolation?: (violations: readonly string[]) => void;
}

/**
 * 劈柴专注视角场景。
 *
 * 闭环：圆木 → 片（留在桩上，XZ 排斥弹开）→ 转 90° → 根（落草）→ 5→4→3→2→1 码垛。
 */
export interface ChoppingScene {
  readonly scene: Scene;
  readonly camera: import('three').PerspectiveCamera;
  readonly renderer: WebGLRenderer;
  /** 当前阶段（idle/chopping/rotating/dropping/stacking/completed）。 */
  readonly phase: ChoppingScenePhase;
  /** 木桩上待劈的木片（圆木 + 预劈半片 + 劈出来的片）。 */
  readonly pieces: readonly StumpPiece[];
  /** 最近一刀的结算摘要（尚未落刀为 null）：两侧体积占比与跨度、成根与否。 */
  readonly lastCut: import('./chopping.ts').CutSummary | null;
  /** 帧推进（秒）。 */
  update(deltaSeconds: number): void;
  /** 尺寸变化。 */
  resize(width?: number, height?: number): void;
  /** 返回营地：触发收工，把所有柴根分批码进金字塔柴垛。 */
  requestReturnToCamp(): void;
  /** 场景纯净校验：返回违规对象名列表（空数组 = 纯净）。 */
  checkPurity(): readonly string[];
  dispose(): void;
}

/* -------------------------------------------------------------------------- */
/* 篝火营地场景                                                                */
/* -------------------------------------------------------------------------- */

/**
 * 篝火场景的音频桥。
 *
 * 刻意只声明最小接口：`src/scene/**` 不直接依赖 `src/audio/**`，
 * 由接入层把 `AudioManager` 实例传进来即可（两者签名天然兼容）。
 */
export interface CampfireAudioBridge {
  /** 播放 BGM（缺省 400ms 淡入）。 */
  playBgm(key: string, options?: { readonly fadeMs?: number }): void;
  /** 交叉淡变到另一首 BGM。 */
  crossfadeBgm(key: string, fadeMs?: number): void;
  /** 播放音效；并发池满时返回 false。 */
  playSfx(key: string, options?: { readonly volume?: number }): boolean;
  /** 小游戏切后台。 */
  handleAppHide(): void;
  /** 小游戏回前台。 */
  handleAppShow(): void;
}

export interface CampfireSceneOptions {
  /** 渲染画布；缺省时按 `container` 尺寸自动创建。 */
  readonly canvas?: HTMLCanvasElement;
  /** 挂载容器；缺省时使用传入的 canvas 或不挂载。 */
  readonly container?: HTMLElement;
  /** 外部渲染器（复用已有 WebGL 上下文）。 */
  readonly renderer?: WebGLRenderer;
  /** 外部场景（默认新建）。 */
  readonly scene?: Scene;
  /** 音频桥（可选；典型来源是 `src/audio/AudioManager.ts`）。 */
  readonly audio?: CampfireAudioBridge;
  /** 初始存柴数量（决定备柴垛的垛数与层数）。 */
  readonly initialStoredWood?: number;
  /** 运行期错误回调（scope：模块名）。 */
  readonly onError?: (scope: string, message: string) => void;
}

/**
 * 篝火营地完整性自检报告。
 *
 * 用来在没有真机渲染的环境里，用可测的数值证明"商业级视觉要素"确实在场：
 * 火焰层数、围石数、交叉木柴数、炭块数、火星数、飘雪数、雪堆数、备柴垛状态。
 */
export interface CampfireAuditReport {
  /** 是否全部达标。 */
  readonly ok: boolean;
  /** 实际火焰层数。 */
  readonly flameLayers: number;
  /** 期望火焰层数（config.CAMPFIRE.flameLayers）。 */
  readonly expectedFlameLayers: number;
  /** 围石数量。 */
  readonly stoneCount: number;
  /** 交叉木柴数量。 */
  readonly logCount: number;
  /** 炭块颗粒数量。 */
  readonly coalChunkCount: number;
  /** 火星数量。 */
  readonly emberCount: number;
  /** 飘雪粒子数量。 */
  readonly snowfallCount: number;
  /** 雪堆丘陵数量。 */
  readonly driftCount: number;
  /** 当前存柴数量。 */
  readonly storedWood: number;
  /** 当前柴垛数量。 */
  readonly pileCount: number;
  /** 未达标项说明。 */
  readonly issues: readonly string[];
}

/**
 * 篝火营地场景（主场景）。
 *
 * 视觉要素：5 层嵌套 LatheGeometry 火焰（自定义 GLSL，FBM 湍流 + 风偏）、
 * 龟裂红热炭床（emissiveMap 脉动）、炭块颗粒、12 块覆雪花岗岩围石、
 * 6 根带焦裂火纹的交叉木柴、加法暖光晕、38 粒火星、雪堆丘陵与飘雪，
 * 以及随存柴数增减的 5→4→3→2→1 交错金字塔备柴垛。
 */
export interface CampfireScene {
  readonly scene: Scene;
  readonly camera: import('three').PerspectiveCamera;
  readonly renderer: WebGLRenderer;
  /** 当前存柴数量。 */
  readonly storedWoodCount: number;
  /** 设置存柴数量（备柴垛实时增减）。 */
  setStoredWoodCount(count: number): void;
  /** 切换 BGM（缺省 400ms 交叉淡变）；未接音频桥时为空操作。 */
  switchBgm(key: string, fadeMs?: number): void;
  /** 帧推进（秒）。 */
  update(deltaSeconds: number): void;
  /** 尺寸变化。 */
  resize(width?: number, height?: number): void;
  /** 完整性自检报告。 */
  audit(): CampfireAuditReport;
  /** 释放资源。 */
  dispose(): void;
}
