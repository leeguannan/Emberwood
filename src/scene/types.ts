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
  Object3D,
  Scene,
  SpotLight,
  Texture,
  Vector3,
  WebGLRenderer,
} from 'three';

import type { MeshData } from '../game/meshSlicer.ts';
import type { BrewKind, CampState, CampStateBridge } from '../game/camp/types.ts';
import type { CampHudCanvas2D } from './campfire/campHud.ts';

export type { BrewKind, CampState, CampStateBridge };
export type { CampHudCanvas2D };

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
  /** 远景针叶林材质（空气透视用）。 */
  readonly foliageFar: MeshStandardMaterial;
  /** 地面散落柴根：风化发暗的旧木材质。 */
  readonly woodDebris: MeshStandardMaterial;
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
/* 雪夜营地建筑 / 围炉生活                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 木屋三阶的 3D 结构。
 *
 * 三阶共用一个根节点：`setStage(n)` 会把 1..n 阶依次立起来（n 小于当前阶段
 * 时直接切到目标状态），每阶自带入场动画（从地里升起 / 逐块拼起）。
 */
export interface CabinStructure {
  /** 根节点（挂到场景下）。 */
  readonly group: Group;
  /** 当前已建成的最高阶段（0 = 空地）。 */
  readonly stage: number;
  /** 设置阶段（0..3）。 */
  setStage(stage: number): void;
  /** 推进动画。 */
  update(deltaSeconds: number): void;
  /** 释放几何体与材质。 */
  dispose(): void;
}

/**
 * 围炉生活的可交互陈设：铁架吊壶 + 炭床边的烤红薯。
 *
 * `kettle` / `sweetPotato` 是给射线拾取用的可交互节点，
 * 点击它们会触发煮茶 / 烤红薯。
 */
export interface HearthRig {
  /** 根节点。 */
  readonly group: Group;
  /** 吊壶（可点击）。 */
  readonly kettle: Object3D;
  /** 烤红薯（可点击）。 */
  readonly sweetPotato: Object3D;
  /** 设置烹煮状态：`null` = 空闲；`progress` 为 0..1 的完成度。 */
  setBrew(kind: BrewKind | null, progress: number): void;
  /** 推进动画。 */
  update(deltaSeconds: number): void;
  /** 释放几何体与材质。 */
  dispose(): void;
}

/** 雪狐访客（蹲在火边打盹的小家伙）。 */
export interface SnowFox {
  /** 根节点。 */
  readonly group: Group;
  /** 是否在场上。 */
  readonly visible: boolean;
  /** 显示 / 隐藏（带淡入淡出）。 */
  setVisible(visible: boolean): void;
  /** 轻抚反馈（缩放抖动 + 尾巴摇）。 */
  pet(): void;
  /** 推进动画（呼吸、耳朵抖动、尾巴摆动）。 */
  update(deltaSeconds: number): void;
  /** 释放几何体与材质。 */
  dispose(): void;
}

/* -------------------------------------------------------------------------- */
/* 对外门面                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 营地 3D 陈设的可交互动作。
 *
 * 交互物（吊壶、红薯、雪狐）通过 `userData.interactive` 标记自己，
 * 拾取命中子网格时沿父链向上回溯找这个标记。
 */
export type CampInteractAction = 'brew:tea' | 'brew:sweetPotato' | 'fox:pet';

/**
 * 营地 HUD 的绘制目标。
 *
 * 刻意只声明最小能力：浏览器里可以传普通 `<canvas>`（getContext('2d')），
 * 微信小游戏里可以传 `wx.createCanvas()` 得到的离屏画布。
 * 这样 HUD 绘制逻辑在两端完全一致，不需要分叉。
 */
export interface CampHudCanvas {
  readonly width: number;
  readonly height: number;
  getContext(contextId: '2d'): import('./campfire/campHud.ts').CampHudCanvas2D | null;
}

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
  /**
   * 营地状态（可选）：劈柴时火照样在烧，劈完的柴要回写营地。
   *
   * 传入后，劈柴页顶部会显示「距离熄灭 MM:SS」，倒计时随劈柴页实时推进；
   * 柴根成根即调用 `camp.reportSplit()` 上报，木材按「木材分流」开关落入
   * 柴垛或建材库；页面右上角的「添柴 +32s」按钮可以直接给火添柴。
   */
  readonly camp?: CampState;
  /** 状态变化回调。 */
  readonly onPhaseChange?: (phase: ChoppingScenePhase) => void;
  /**
   * 「带着木柴回篝火」按钮回调（参数为本次要带回营地的成根木柴数量）。
   *
   * 劈柴页只负责把柴备好；什么时候切回篝火营地页由宿主决定，
   * 所以这里只抛事件，不自己换场景。
   */
  readonly onReturnToCamp?: (rootsReady: number) => void;
  /** 场景纯净校验回调：返回 false 表示发现违规对象。 */
  readonly onPurityViolation?: (violations: readonly string[]) => void;
  /**
   * 劈柴页 HUD 绘制目标（可选）。
   *
   * 传入后会在页面顶部画出「距离熄灭 MM:SS」进度条与添柴提示。
   * 微信小游戏无 DOM，传入 `wx.createCanvas()` 的离屏画布即可；
   * 浏览器环境留空则不绘制。
   */
  readonly hudCanvas?: CampHudCanvas;
  /** HUD 顶部安全区高度（刘海 / 胶囊，CSS 像素）。 */
  readonly safeTop?: number;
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
  /**
   * 处理一次指针点击（坐标为画布左上角原点的 CSS 像素）。
   *
   * 浏览器里场景会自动挂 pointerdown 监听；微信小游戏没有 DOM，
   * 由接入层把触摸坐标转发到这里即可。命中顶部「添柴 +32s」时只加柴，
   * 不会触发劈砍。
   */
  handlePointerDown(x: number, y: number): boolean;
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

/* -------------------------------------------------------------------------- */
/* 营地 HUD 社交入口                                                            */
/* -------------------------------------------------------------------------- */

/**
 * 营地 HUD 上的社交入口动作。
 *
 * 三个入口的顺序是固定的：**好友守夜榜 → 分享名片 → 看视频领松脂**。
 * 动作本身不含玩法语义，场景只负责把点击转抛给上层（见 `onSocialAction`）。
 */
export type CampSocialAction = 'openRank' | 'shareCard' | 'watchAd';

/** 单颗社交入口按钮的展示态。 */
export interface CampSocialHudButton {
  readonly action: CampSocialAction;
  readonly label: string;
  readonly enabled: boolean;
  readonly accent: 'warm' | 'calm';
}

/**
 * 社交入口按钮组；某项为 null / 缺省 = 该入口整颗不出现（不是置灰）。
 *
 * 「不出现」与「置灰」是两件事：置灰表示入口在、但此刻不可点（仍占位）；
 * 不出现表示这个入口此刻根本不存在（例如广告还没看完、榜单没解锁）。
 */
export interface CampSocialHudState {
  readonly rank?: CampSocialHudButton | null;
  readonly share?: CampSocialHudButton | null;
  readonly ad?: CampSocialHudButton | null;
}

/**
 * 社交入口来源：每帧读取，保证广告入口随火势实时出现 / 消失。
 *
 * 实现方只需要给一个取数函数，场景每帧问它一次要画什么；
 * 这样「看视频领松脂」这类入口才能跟着火势实时冒出来或收回去。
 */
export interface CampSocialHudSource {
  getSocialHud(): CampSocialHudState | null;
}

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
  /**
   * 营地玩法状态（可选）：与劈柴页共享同一份状态。
   *
   * 缺省时场景自建一份并通过 `campState` 对外暴露；
   * 接入方（游戏壳层）负责在两个场景之间传递同一实例。
   */
  readonly camp?: CampState;
  /** 初始营地状态覆盖（存档恢复用；与 `camp` 合并后生效）。 */
  readonly campState?: Partial<CampState>;
  /** 是否显示 HUD（无 DOM 环境下自动跳过）。 */
  readonly enableHud?: boolean;
  /**
   * 社交入口来源（好友榜 / 分享 / 看广告）。缺省 = 不显示任何社交入口。
   *
   * 场景**每帧**调用一次 `getSocialHud()`，所以入口可以随火势实时出现 / 消失。
   */
  readonly social?: CampSocialHudSource | null;
  /**
   * 玩家点了社交入口时回调（由上层 App 接去开面板 / 拉分享 / 拉广告）。
   *
   * 场景只负责「点了哪颗」，打开面板、唤起分享、拉激励视频都归上层。
   */
  readonly onSocialAction?: (action: CampSocialAction) => void;
  /**
   * 「去劈柴」按钮回调：营地页把玩家送进劈柴场景。
   *
   * 场景本身**不**负责换场景——劈柴页与营地页的切换由宿主（游戏壳层）决定，
   * 这里只抛事件，与 `ChoppingSceneOptions.onReturnToCamp` 对称。
   */
  readonly onGoChopping?: () => void;
  /** HUD 顶部安全区高度（刘海 / 胶囊，CSS 像素）。 */
  readonly safeTop?: number;
  /**
   * 营地 HUD 绘制目标（可选）。
   *
   * 缺省时浏览器环境会自动在容器上叠一层 2D 画布（pointer-events: none）；
   * 微信小游戏无 DOM，由接入层传入 `wx.createCanvas()` 得到的画布。
   */
  readonly hudCanvas?: CampHudCanvas;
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
  /**
   * 营地玩法状态桥（主画面 HUD 与劈柴页共享同一份状态）。
   *
   * 桥只暴露劈柴页需要的最小能力：火势、剩余时间、禅意开关、单根延寿秒数，
   * 以及「添柴 / 存入建材库 / 上报劈柴产出」三个动作。
   */
  readonly camp: CampStateBridge;
  /** 完整营地状态（建造、烹煮、雪狐、建材库都走它）。 */
  readonly campState: CampState;
  /** 当前木屋阶段（0 = 空地，1..3 = 三阶营地建筑）。 */
  readonly cabinStage: number;
  /** 建造下一阶木屋；建材不足时返回 false。 */
  buildNextCabinStage(): boolean;
  /** 开始围炉烹煮；火势不够时返回 false。 */
  startBrew(kind: BrewKind): boolean;
  /** 轻抚雪狐；雪狐不在场时返回 false。 */
  petFox(): boolean;
  /** 切换禅意无压模式（关闭熄灭失败判定，木材全转建材）。 */
  setZenMode(enabled: boolean): void;
  /** 切换木材分流：false = 柴垛，true = 营地建材库。 */
  setDivertToTimber(enabled: boolean): void;
  /**
   * 处理一次指针点击（坐标为画布左上角原点的 CSS 像素）。
   *
   * 浏览器环境会自动绑定 pointerdown；微信小游戏没有 DOM，
   * 由接入层把触摸坐标转发到这里即可。
   *
   * 命中顺序：先 HUD 按钮，再 3D 陈设（吊壶 / 红薯 / 雪狐）。
   */
  handlePointerDown(x: number, y: number): boolean;
  /** 查询某个点下压着哪个可交互陈设（未命中返回 null）。 */
  pickInteractiveAt(x: number, y: number): CampInteractAction | null;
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
