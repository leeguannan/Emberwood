/**
 * Emberwood（燃薪）· 劈柴专注视角场景配置
 *
 * 全局约定：长度单位一律为米（m），与 `src/game/meshSlicer.ts` 完全一致；
 * 角度默认弧度，名字带 `Deg` 后缀的才是角度。
 *
 * 本文件是 `src/scene/**` 渲染层的唯一数值来源：场景搭建、材质管线、劈砍交互、
 * 码垛动画四个模块共享这里的常量，任何调参只改本文件。
 */

/* -------------------------------------------------------------------------- */
/* 木桩                                                                        */
/* -------------------------------------------------------------------------- */

export const STUMP = {
  /** 桩身半径（m）。宽而矮的劈柴墩：顶面要同时放下圆木与两片预劈半片。 */
  radius: 0.66,
  /** 桩身高（m），桩顶即 y = height。 */
  height: 0.5,
  /** 桩顶切面半径（m），略小于桩身，形成砍削后的收口。 */
  topRadius: 0.62,
  /** 桩顶边缘倒角（m）。 */
  topBevel: 0.03,
  /** 桩身周向分段数（越密根瘤越细腻）。 */
  radialSegments: 72,
  /** 桩身纵向分段数。 */
  heightSegments: 24,
  /** 根瘤（burl）数量。 */
  burlCount: 9,
  /** 单个根瘤最大凸起半径（m）。 */
  burlRadius: 0.13,
  /** 根瘤沿桩身的高度分布区间（归一化 0..1）。 */
  burlBand: { min: 0.08, max: 0.62 },
  /** 根瘤在桩身上的角度抖动（弧度）。 */
  burlAngularJitter: 0.55,
  /** 树皮径向起伏幅度（m）。 */
  barkRelief: 0.018,
  /** 桩底埋入地面的深度（m），避免出现悬空缝隙。 */
  sinkDepth: 0.06,
} as const;

/* -------------------------------------------------------------------------- */
/* 待劈圆木                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 待劈圆木与预劈木片。
 *
 * 闭环标定（与 `src/game/meshSlicer.ts` 的阈值严格对齐，已用真实几何体复测）：
 * - 圆木半径 R = 0.26 → 劈半得到 0.52 × 0.26 的半圆片；
 * - 半圆片水平最大跨度 0.52 > PILE_MAX_HORIZONTAL_SPAN(0.47) → `isSlab`，
 *   `readyForPile = false` → **半片留在桩上**（多木留桩）；
 * - 半圆片厚度 0.26 < CHOPPING.minCutThickness(0.29) 且宽厚比 2.0 > 1.32
 *   → `isPieceTooThinAlongNormal` 返回 true → 触发 ±90° 球面旋转后一刀劈成根；
 * - 根为 0.26 × 0.26 → minSpan 0.26 ≤ PILE_MAX_MIN_HORIZONTAL_SPAN(0.31)、
 *   maxSpan 0.368 ≤ PILE_MAX_HORIZONTAL_SPAN(0.47) → `readyForPile = true` → 落草入垛。
 */
export const LOG = {
  /** 圆木半径（m）。 */
  radius: 0.26,
  /** 圆木高度（m）。 */
  height: 0.5,
  /** 圆木底面离开桩顶的间隙（m），避免与桩顶共面闪烁。 */
  lift: 0.002,
  /** 圆木周向分段数。 */
  radialSegments: 56,
  /** 圆木纵向分段数。 */
  heightSegments: 12,
  /** 树皮径向起伏幅度（m）。 */
  barkRelief: 0.009,
  /** 端面年轮环数。 */
  endGrainRings: 11,
  /** 随机种子。 */
  seed: 424242,
  /** 预劈半片的数量（摆在圆木左右）。 */
  preSplitHalves: 2,
  /** 圆木在桩顶的横向偏移（m）：略靠镜头一侧，让出后方位置给两片预劈半片。 */
  logOffsetX: 0,
  /** 圆木在桩顶的纵向偏移（m）。 */
  logOffsetZ: 0.2,
  /** 预劈半片的横向偏移（m）。 */
  halfOffsetX: 0.28,
  /** 预劈半片的纵向偏移（m）。 */
  halfOffsetZ: -0.12,
  /** 预劈半片绕竖直轴的转角（弧度）：0 = 切面正对镜头，露出丝状心材。 */
  halfTilt: 0,
} as const;

/* -------------------------------------------------------------------------- */
/* 地面与林间空地                                                              */
/* -------------------------------------------------------------------------- */

export const GROUND = {
  /**
   * 林间空地半径（m），圆形空地之外的森林环带由树木围合。
   *
   * 高俯角特写（仰角 35°~48°）的画面上缘只够看到 6m~8m 外的地面，
   * 林线若留在 13m 外，背景就只剩一片空地土面。因此把空地收窄到 3.8m，
   * 让针叶林边缘直接顶到画面上缘，读作"林间空地"而不是"旷野"。
   */
  clearingRadius: 3.8,
  /** 森林环带外半径（m）。 */
  forestOuterRadius: 26,
  /** 环形分段数。 */
  radialSegments: 96,
  /** 地面径向分段数。 */
  rings: 48,
  /** 地面起伏幅度（m），做出林地土坡质感。 */
  relief: 0.085,
  /** 地面 y 基准。 */
  y: 0,
  /**
   * 林地草坪的顶点色渐变（乘在地面贴图上）。
   *
   * 三段：木桩周围被踩秃的暖土 → 草绿 → 林缘冷调深苔藓。
   */
  grass: {
    /** 踩秃区（暖土）半径（m）。 */
    wornRadius: 1.25,
    /** 草地过渡结束半径（m）。 */
    grassRadius: 2.3,
    /** 苔藓过渡结束半径（m）。 */
    mossRadius: 5.2,
  },
} as const;

/** 树冠斑驳光影（Canopy Light Cookie）。 */
export const CANOPY = {
  /** cookie 贴图边长（px）。 */
  textureSize: 1024,
  /** 主光斑数量。 */
  blobs: 26,
  /** 光斑半径占比（0..1，相对贴图边长）。 */
  blobRadius: 0.17,
  /** 斑驳边缘柔度（0..1）。 */
  blobSoftness: 0.62,
  /** 光斑随机种子，保证每次加载一致。 */
  seed: 20261205,
} as const;

/* -------------------------------------------------------------------------- */
/* 木屑池与地面散落柴根                                                        */
/* -------------------------------------------------------------------------- */

export const SAWDUST = {
  /**
   * 木屑薄层相对木桩中心的方位（弧度）。
   *
   * 取 0.75（介于 +Z 与 +X 之间）：正对镜头一侧的右前方，
   * 木屑紧贴木桩根部铺开，既能被看见又不会挡在木桩前面。
   */
  azimuth: 0.75,
  /** 木屑薄层中心距木桩（m）：紧贴木桩底座，不做独立色块。 */
  distance: 0.62,
  /** 木屑薄层外半径（m）。 */
  radius: 0.22,
  /** 木屑层厚度（m）：薄薄一层浮土，不是奶酪圆饼。 */
  thickness: 0.012,
  /** 细碎木屑颗粒数（视觉碎屑点）。 */
  grainCount: 96,
  /** 散落木片（扁平碎块）数量。 */
  chipCount: 30,
  /** 散落木片的散布半径（m）。 */
  chipSpread: 0.85,
  /** 随机种子。 */
  seed: 7781,
} as const;

export const GROUND_ROOTS = {
  /** 地面散落柴根数量（纯装饰，不可交互）。 */
  count: 9,
  /** 散布环内半径（m）。 */
  innerRadius: 1.15,
  /** 散布环外半径（m）。 */
  outerRadius: 2.35,
  /** 柴根长度范围（m）。 */
  lengthRange: { min: 0.3, max: 0.48 },
  /** 柴根直径范围（m）。 */
  diameterRange: { min: 0.09, max: 0.15 },
  /** 随机种子。 */
  seed: 33127,
} as const;

/* -------------------------------------------------------------------------- */
/* 劈砍交互                                                                    */
/* -------------------------------------------------------------------------- */

export const CHOPPING = {
  /**
   * 「薄片」判定阈值，沿用 meshSlicer 的语义：
   * 厚度 < minCutThickness 且水平最大弦长 > aspectRatio × 厚度 时需要转镜头。
   */
  minCutThickness: 0.29,
  /** 宽厚比阈值。 */
  aspectRatio: 1.32,
  /** 劈砍时刀面必须真正穿过实体的最小穿透深度（m）。 */
  minPenetration: 0.02,
  /** 落斧动画时长（s）。 */
  chopDuration: 0.46,
  /** 落斧后到新几何体生效的延迟（s）。 */
  chopResolveDelay: 0.17,
  /** 目标件高亮呼吸频率（Hz）。 */
  highlightPulseHz: 1.15,
  /** 引导线长度（m）。 */
  guideLength: 0.62,
  /** 引导线颜色：可下刀。 */
  guideReadyColor: 0xffc46b,
  /** 引导线颜色：薄片需要转镜头。 */
  guideRotateColor: 0x7fd4ff,
  /** 引导线颜色：无效目标。 */
  guideIdleColor: 0x6d7a86,
} as const;

/** 多木留桩的 XZ 排斥参数。 */
export const SEPARATION = {
  /** 迭代次数。 */
  iterations: 6,
  /** 两块木片之间的最小 XZ 间隙（m）。 */
  margin: 0.018,
  /** 木片中心到木桩中心的最小水平距离（m），保证不悬空。 */
  stumpKeepOut: 0.055,
  /** 单次迭代的位移收敛系数（0..1），越小越软。 */
  relaxation: 0.55,
  /** 排斥后的额外外扩（m），让木片之间留出可见缝隙。 */
  spread: 0.012,
} as const;

/** 镜头绕木桩的球面旋转。 */
export const CAMERA_ROTATION = {
  /** 旋转角度（弧度），固定 ±90°。 */
  delta: Math.PI / 2,
  /** 旋转时长（s）。 */
  duration: 0.62,
  /** 旋转缓动：cubic in-out。 */
  easing: 'easeInOutCubic' as const,
  /** 手动拖拽 OrbitControls 打断后保留的最小等待时间（s），避免连点抖动。 */
  interruptCooldown: 0.12,
  /** 绕桩旋转中心的高度（m），默认取桩顶。 */
  pivotHeightOffset: 0,
} as const;

/* -------------------------------------------------------------------------- */
/* 相机                                                                        */
/* -------------------------------------------------------------------------- */

export const CAMERA = {
  /** 竖直视场角（度），横屏基准。 */
  fov: 54,
  /** 近裁剪面（m）。 */
  near: 0.05,
  /** 远裁剪面（m）。 */
  far: 220,
  /**
   * 构图基准（横屏）。
   *
   * 对标 screen.toys/firewood 的高俯角特写：焦点压在木桩与待劈原木之间，
   * 相机从 38° 仰角俯看，画面里只留林间空地，右侧自然带出柴垛。
   */
  framing: {
    /** 焦点（世界坐标）：木桩与待劈原木之间，而不是右侧柴垛。 */
    focus: { x: 0.18, y: 0.66, z: 0.05 },
    /** 仰角（度）：相机相对水平面的高度角，35°~48° 为高俯角。 */
    elevation: 38,
    /** 方位角（度）：相机绕 Y 轴相对 +Z 的偏角，正值让柴垛退到右后方。 */
    azimuth: 10,
    /** 焦点到相机的距离（m）：近景特写的核心参数。 */
    distance: 2.4,
    /** 横屏锚点宽高比：达到该值时按纯横屏构图取景。 */
    landscapeAspect: 1.6,
    /** 竖屏锚点宽高比（9:16）：达到该值时按纯竖屏构图取景。 */
    portraitAspect: 0.5625,
  },
  /**
   * 竖屏（9:16 等窄画幅）补偿。
   *
   * 窄画幅的横向视野只有横屏的三成，若沿用横屏构图柴垛会整垛出画；
   * 因此竖屏下拉远、抬高焦点并放宽视场，让木桩居中偏下、柴垛在右后方完整可见。
   */
  portrait: {
    /** 竖屏视场角（度）。 */
    fov: 76,
    /** 竖屏距离倍率（相对 framing.distance）。 */
    distanceScale: 1.68,
    /** 竖屏焦点抬升（m）：把木桩压到画面下半部分。 */
    focusLift: 0.68,
  },
  /** 极角下限（弧度），防止钻到地面以下。 */
  minPolarAngle: 0.42,
  /** 极角上限（弧度）。 */
  maxPolarAngle: 1.44,
  /** 缩放下限（m）。 */
  minDistance: 1.15,
  /** 缩放上限（m）。 */
  maxDistance: 6.4,
  /** 阻尼系数。 */
  dampingFactor: 0.075,
  /** 水平旋转速度。 */
  rotateSpeed: 0.62,
  /** 缩放速度。 */
  zoomSpeed: 0.8,
  /** 自动旋转速度（弧度/分钟），0 表示关闭。 */
  autoRotateSpeed: 0,
} as const;

/* -------------------------------------------------------------------------- */
/* 材质与贴图管线                                                              */
/* -------------------------------------------------------------------------- */

/** 三套 PBR 材质的贴图规格（Blender 高模烘焙输出）。 */
export const TEXTURE_SETS = {
  /** 树皮。 */
  bark: {
    /** Albedo / Normal / AO 分辨率。 */
    size: 1024,
    /** Roughness 分辨率。 */
    roughnessSize: 512,
    /** 贴图重复次数（UV 平铺）。 */
    repeat: { u: 3, v: 1.6 },
  },
  /** 年轮端面。 */
  endGrain: {
    size: 1024,
    roughnessSize: 512,
    repeat: { u: 1, v: 1 },
  },
  /** 丝状心材内剖面。 */
  heartwood: {
    size: 1024,
    roughnessSize: 512,
    repeat: { u: 1.4, v: 1 },
  },
  /** 地面。 */
  ground: {
    size: 1024,
    roughnessSize: 512,
    /** 贴图重复次数：地面圆盘直径 52m，18 次平铺 → 每格约 2.9m，颗粒不至于太碎。 */
    repeat: { u: 18, v: 18 },
  },
} as const;

export const MATERIALS = {
  /** KTX2 贴图根目录（相对运行时资源根）。 */
  ktx2BaseUrl: 'assets/ktx2',
  /** 各向异性采样上限，缺省取渲染器能力上限。 */
  anisotropy: 8,
  /** 树皮粗糙度基准值。 */
  barkRoughness: 0.94,
  /** 年轮粗糙度基准值。 */
  endGrainRoughness: 0.82,
  /** 心材粗糙度基准值（新鲜劈面更亮更滑）。 */
  heartwoodRoughness: 0.66,
  /** 环境贴图强度。 */
  envMapIntensity: 0.72,
  /** 树皮法线强度。 */
  barkNormalScale: 1.15,
  /** 年轮法线强度。 */
  endGrainNormalScale: 0.85,
  /** 心材法线强度。 */
  heartwoodNormalScale: 0.6,
} as const;

/* -------------------------------------------------------------------------- */
/* 灯光                                                                        */
/* -------------------------------------------------------------------------- */

export const LIGHTING = {
  /** 太阳光方向（从场景指向光源）。 */
  sunDirection: { x: -3.2, y: 5.4, z: 2.6 },
  /** 太阳光强度。 */
  sunIntensity: 3.1,
  /** 太阳光颜色。 */
  sunColor: 0xffe6bd,
  /** 阴影贴图边长（px）。 */
  shadowMapSize: 2048,
  /** 阴影相机正交范围（m）。 */
  shadowCamera: { left: -4.2, right: 4.2, top: 4.2, bottom: -4.2, near: 0.5, far: 22 },
  /** 阴影偏移。 */
  shadowBias: -0.0006,
  /** 阴影法线偏移。 */
  shadowNormalBias: 0.022,
  /** 树冠斑驳光（SpotLight）位置。 */
  canopyPosition: { x: 1.6, y: 5.6, z: 1.2 },
  /** 树冠斑驳光照射目标。 */
  canopyTarget: { x: 0, y: 0.35, z: 0 },
  /** 树冠斑驳光角度（弧度）。 */
  canopyAngle: 0.72,
  /** 树冠斑驳光半影（0..1）。 */
  canopyPenumbra: 0.42,
  /** 树冠斑驳光强度。 */
  canopyIntensity: 26,
  /** 树冠斑驳光距离衰减（m）。 */
  canopyDistance: 18,
  /** 树冠斑驳光衰减指数。 */
  canopyDecay: 1.6,
  /** 树冠斑驳光颜色。 */
  canopyColor: 0xffe3b0,
  /** 半球光天顶色。 */
  hemiSkyColor: 0xbcd4e6,
  /** 半球光地面色。 */
  hemiGroundColor: 0x5b4a35,
  /** 半球光强度。 */
  hemiIntensity: 0.85,
  /** 补光强度。 */
  fillIntensity: 0.34,
} as const;

/* -------------------------------------------------------------------------- */
/* 柴垛                                                                        */
/* -------------------------------------------------------------------------- */

export const PILE = {
  /** 金字塔底层根数（5→4→3→2→1）。 */
  baseWidth: 5,
  /** 柴径（m），金字塔层间距按 √3/2 × 柴径递增；与四分片 0.26 × 0.26 一致。 */
  logDiameter: 0.26,
  /** 单垛槽位数（5×6/2 = 15）。 */
  slotsPerPile: 15,
  /**
   * 柴垛锚点（世界坐标），位于画面右侧、略靠木桩身后。
   *
   * 距离必须够近：高俯角特写下柴垛要「自然带出」在画面右侧，
   * 竖屏（9:16）还要完整入画，锚点太远就只能拍到一片空地。
   */
  anchor: { x: 1.25, y: 0, z: -0.95 },
  /** 相邻柴垛沿 +X 的间距（m）。 */
  pileSpacing: 1.5,
  /** 预置完整金字塔的垛数（垛 0 = 预置，玩家新劈的柴入垛 1）。 */
  prebuiltPiles: 1,
  /** 分批飞入时每批数量。 */
  batchSize: 5,
  /** 批内单件起飞间隔（s）。 */
  batchStagger: 0.085,
  /** 批与批之间间隔（s）。 */
  batchInterval: 0.16,
  /** 单件飞行动画时长（s）。 */
  flightDuration: 0.72,
  /** 飞行动画缓动。 */
  easing: 'easeInOutCubic' as const,
  /** 统一缩放夹紧区间。 */
  scaleClamp: { min: 0.62, max: 1.12 },
} as const;

/* -------------------------------------------------------------------------- */
/* 篝火营地                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 篝火营地（`CampfireScene`）的全部数值来源。
 *
 * 与劈柴专注视角的关系：`ChoppingScene` 的纯净红线禁止出现篝火，
 * `CampfireScene` 则**以**篝火为主体，两者互斥、不可共用同一个场景图。
 */
export const CAMPFIRE = {
  /* --- 火塘 ----------------------------------------------------------- */
  /** 火塘内半径（m）：炭床与围石的内圈。 */
  pitRadius: 1.16,
  /** 火塘地面凹陷深度（m）：中心比外围低，做出下沉火塘。 */
  pitDepth: 0.16,
  /** 炭床半径（m）。 */
  coalBedRadius: 0.94,
  /** 炭床贴图边长（px），龟裂网络在此分辨率上生成。 */
  coalBedTextureSize: 512,
  /** 炭床脉动频率（Hz）：余烬明暗呼吸。 */
  coalPulseHz: 0.42,
  /** 炭块颗粒数量（火塘内的碎炭）。 */
  coalChunkCount: 54,
  /** 炭块最小半径（m）。 */
  coalChunkRadiusMin: 0.055,
  /** 炭块最大半径（m）。 */
  coalChunkRadiusMax: 0.13,

  /* --- 围石 ----------------------------------------------------------- */
  /** 围石数量：12 块覆雪花岗岩。 */
  stoneCount: 12,
  /**
   * 围石底半径（m）：天然花岗岩是「宽大于高」的扁块，
   * 半径 0.28 对应直径 0.56m，比高度大出一倍才像石头、不像蘑菇立柱。
   */
  stoneRadius: 0.28,
  /**
   * 围石半高（m）：几何体是半径 1 的单位球，缩放后实际全高约 2 倍该值
   * 再减去底部压扁量，因此 0.2 对应约 0.28m 净高。
   */
  stoneHeight: 0.2,
  /**
   * 围石半埋在雪面下的高度（m）：石头只露出上半截，坐实在雪里而不是浮着。
   */
  stoneSinkDepth: 0.06,
  /** 每块石头在宽度上的随机起伏幅度（比例，0.5~1.5 之间取）。 */
  stoneWidthJitter: 0.26,
  /** 每块石头在高度上的随机起伏幅度（比例）。 */
  stoneHeightJitter: 0.3,
  /** 围石顶面覆雪的雪线高度（局部坐标，-1~1）。 */
  snowLineHeight: 0.16,
  /** 围石顶面覆雪厚度（m）。 */
  snowCapThickness: 0.045,

  /* --- 交叉木柴 ------------------------------------------------------- */
  /** 交叉木柴数量：6 根。 */
  logCount: 6,
  /** 交叉木柴长度（m）。 */
  logLength: 1.08,
  /** 交叉木柴直径（m）。 */
  logDiameter: 0.145,
  /** 交叉木柴底端外扩半径（m，围成帐篷脚）。 */
  logFootRadius: 0.82,
  /** 交叉木柴顶端汇聚半径（m）。 */
  logTopRadius: 0.13,
  /** 焦裂火纹贴图边长（px）。 */
  charTextureSize: 512,
  /** 焦裂火纹脉动频率（Hz）。 */
  charPulseHz: 1.35,

  /* --- 火焰 ----------------------------------------------------------- */
  /** 火焰嵌套层数：5 层 LatheGeometry。 */
  flameLayers: 5,
  /** 火焰高度（m）。 */
  flameHeight: 1.68,
  /** 火焰最大半径（m，外焰底部）。 */
  flameRadius: 0.72,
  /** 火焰周向分段数。 */
  flameRadialSegments: 48,
  /** 火焰纵向分段数。 */
  flameHeightSegments: 42,
  /** FBM 湍流尺度。 */
  turbulenceScale: 3.6,
  /** FBM 倍频数。 */
  turbulenceOctaves: 4,
  /** FBM 湍流卷动速度。 */
  turbulenceScroll: 0.66,
  /** 湍流横向位移强度（m）。 */
  turbulenceAmount: 0.34,
  /** 湍流自转强度（rad）。 */
  turbulenceSwirl: 0.7,
  /** 暴风雪风偏强度（m，火焰顶部的水平偏移量）。 */
  windStrength: 0.46,
  /** 暴风雪风向（单位向量，xz 平面；模长精确为 1，风自西北吹向东南）。 */
  windDirection: { x: -0.8, z: 0.6 },
  /** 阵风频率（Hz）：风偏强度在此频率上起伏。 */
  windGustHz: 0.19,
  /** 内层火焰的风偏继承系数（内层更直立，越小越直）。 */
  windLayerFalloff: 0.62,
  /** 火焰基础不透明度。 */
  flameOpacity: 0.28,
  /** 各层火焰亮度权重（由外焰到内焰）：外层厚而暗、内层薄而炽白。 */
  flameLayerBrightness: [0.85, 0.7, 0.58, 0.48, 0.4],

  /* --- 灯光与暖光晕 ---------------------------------------------------- */
  /** 火焰点光源脉动频率（Hz）。 */
  lightPulseHz: 1.85,
  /** 火焰点光源基础强度。 */
  fireLightIntensity: 3.8,
  /** 炭床余烬补光强度：从炭床向上照亮木柴腹面与围石内壁。 */
  emberLightIntensity: 1.3,
  /** 火焰点光源脉动幅度（强度比例）。 */
  fireLightPulseDepth: 0.26,
  /** 火焰点光源距离衰减（m）。 */
  fireLightDistance: 13,
  /** 暖光晕 Sprite 层数。 */
  glowLayers: 3,
  /** 暖光晕 Sprite 尺寸（m，由内向外）。 */
  glowScales: [1.15, 2.05, 3.0],
  /** 暖光晕 Sprite 不透明度（由内向外）。 */
  glowOpacities: [0.5, 0.24, 0.11],
  /** 暖光晕贴图边长（px）。 */
  glowTextureSize: 256,

  /* --- 材质基调 -------------------------------------------------------- */
  /** 焦裂火纹自发光强度基准（脉动围绕该值波动）。 */
  charEmissiveIntensity: 0.85,
  /** 炭床自发光强度基准（脉动围绕该值波动）。 */
  coalBedEmissiveIntensity: 0.3,
  /** 花岗岩基色。 */
  graniteBaseColor: 0xcfd6e0,
  /** 花岗岩顶点色亮度基准。 */
  graniteVertexBrightness: 0.88,
  /** 雪地基色（夜景色，避免过曝成白）。 */
  snowGroundColor: 0x7c8b9f,
  /** 雪堆基色。 */
  snowDriftColor: 0x8b9aae,

  /* --- 火星 ----------------------------------------------------------- */
  /** 火星数量：38 粒。 */
  emberCount: 38,
  /** 火星上升高度（m）。 */
  emberRiseHeight: 2.35,
  /** 火星生命期（s）。 */
  emberLifetime: 2.8,
  /** 火星横向摆动幅度（m）。 */
  emberSway: 0.34,
  /** 火星点精灵世界尺寸（m，随距离衰减换算成屏幕像素）。 */
  emberSize: 0.045,

  /* --- 雪 ------------------------------------------------------------- */
  /** 雪堆丘陵数量。 */
  snowDriftCount: 7,
  /** 雪堆丘陵最大半径（m）。 */
  snowDriftRadius: 3.6,
  /** 飘雪粒子数量。 */
  snowfallCount: 320,
  /** 飘雪覆盖半径（m）。 */
  snowfallRadius: 15,
  /** 飘雪下落速度（m/s）。 */
  snowfallFallSpeed: 0.9,
  /** 飘雪横向风速（m/s）。 */
  snowfallWindSpeed: 1.5,

  /* --- 备柴垛 --------------------------------------------------------- */
  /** 备柴垛锚点（世界坐标）：篝火左后方的一排柴垛。 */
  pileAnchor: { x: -2.62, y: 0, z: -2.18 },
  /** 备柴垛底层根数（5→4→3→2→1）。 */
  pileBaseWidth: 5,
  /** 备柴垛柴径（m）。 */
  pileLogDiameter: 0.26,
  /** 单垛槽位数（5×6/2 = 15）。 */
  pileSlotsPerPile: 15,
  /** 相邻柴垛间距（m，沿 +X）。 */
  pileSpacing: 1.46,
  /** 备柴垛最大垛数（存柴上限）。 */
  maxPiles: 6,
  /** 备柴垛木柴长度（m）。 */
  pileLogLength: 0.47,
  /** 备柴垛单根落位动画时长（s）。 */
  pileDropDuration: 0.55,
} as const;

/** 篝火场景相机。 */
export const CAMPFIRE_CAMERA = {
  /** 视场角（度）。 */
  fov: 46,
  /** 近裁剪面（m）。 */
  near: 0.05,
  /** 远裁剪面（m）。 */
  far: 180,
  /** 初始位置（m）。 */
  position: { x: 2.05, y: 1.4, z: 2.78 },
  /** 初始注视点（m）：篝火中心。 */
  target: { x: 0, y: 0.8, z: 0 },
  /** 极角下限（弧度）。 */
  minPolarAngle: 0.46,
  /** 极角上限（弧度）。 */
  maxPolarAngle: 1.42,
  /** 缩放下限（m）。 */
  minDistance: 1.4,
  /** 缩放上限（m）。 */
  maxDistance: 8.2,
  /** 阻尼系数。 */
  dampingFactor: 0.075,
  /** 水平旋转速度。 */
  rotateSpeed: 0.55,
  /** 缩放速度。 */
  zoomSpeed: 0.8,
  /** 自动旋转速度（弧度/分钟），0 表示关闭。 */
  autoRotateSpeed: 0,
} as const;

/** 篝火场景灯光（夜色雪原 + 火焰暖光）。 */
export const CAMPFIRE_LIGHTING = {
  /** 月光方向（从场景指向光源）。 */
  moonDirection: { x: 2.6, y: 4.8, z: -2.2 },
  /** 月光强度。 */
  moonIntensity: 0.55,
  /** 月光颜色。 */
  moonColor: 0xa9c6e4,
  /** 半球光天顶色。 */
  hemiSkyColor: 0x4a6b8f,
  /** 半球光地面色。 */
  hemiGroundColor: 0x1d2530,
  /** 半球光强度。 */
  hemiIntensity: 0.55,
  /** 色调映射曝光（ACES Filmic）。 */
  toneMappingExposure: 0.95,
  /** 环境贴图强度（夜色雪原几乎不反射）。 */
  envMapIntensity: 0.18,
  /** 阴影贴图边长（px）。 */
  shadowMapSize: 1024,
  /** 阴影相机正交范围（m）。 */
  shadowCamera: { left: -6.2, right: 6.2, top: 6.2, bottom: -6.2, near: 0.5, far: 26 },
  /** 阴影偏移。 */
  shadowBias: -0.0008,
  /** 阴影法线偏移。 */
  shadowNormalBias: 0.05,
  /** 场景雾色（雪夜蓝灰）。 */
  fogColor: 0x1a2532,
  /** 雾起始距离（m）。 */
  fogNear: 8,
  /** 雾结束距离（m）。 */
  fogFar: 42,
  /** 背景色（雪夜蓝灰）。 */
  backgroundColor: 0x1a2532,
} as const;

/* -------------------------------------------------------------------------- */
/* 雪夜营地建筑（以火养营 · 木屋三阶）                                          */
/* -------------------------------------------------------------------------- */

/**
 * 营地建筑的 3D 几何参数。
 *
 * 玩法数值（造价、阶段效果）不在这里——它们属于 `src/game/camp/config.ts`。
 * 这里只管「长什么样、多大、摆在哪」：改构图动这里，改规则动那边。
 */
export const CAMP_STRUCTURE = {
  /* --- 阶段 1：原木挡风墙 ------------------------------------------------ */
  windbreak: {
    /** 栅栏中心相对火塘的方向（背风面 = 风的去向；单位向量，xz 平面）。 */
    direction: { x: -0.8, z: 0.6 },
    /** 栅栏中心距火塘中心的距离（m）。 */
    distance: 2.06,
    /** 栅栏弧线半径（m）。 */
    radius: 1.24,
    /** 栅栏包裹的圆心角（弧度）：半圈。 */
    arcAngle: Math.PI,
    /** 水平原木层数。 */
    courses: 3,
    /** 每层原木根数。 */
    logsPerCourse: 9,
    /** 原木直径（m）：去皮杉木。 */
    logDiameter: 0.185,
    /** 立柱数量（沿弧线均布）。 */
    postCount: 3,
    /** 立柱直径（m）。 */
    postDiameter: 0.16,
    /** 立柱高度（m）。 */
    postHeight: 1.04,
    /** 去皮原木基色（浅杉木色）。 */
    woodColor: 0xd7bb8d,
    /** 立柱基色（稍深，压住画面下部）。 */
    postColor: 0x9c7c54,
  },

  /* --- 阶段 2：暖檐避雪木棚 ---------------------------------------------- */
  shelter: {
    /** 木棚中心相对火塘的方向（背对篝火主视线的一侧）。 */
    direction: { x: -0.99, z: -0.14 },
    /**
     * 木棚中心距火塘中心的距离（m）。
     *
     * 3.2 而不是 2.3：营地相机架在火塘的右后方，木棚一旦离火塘太近，
     * 它的斜屋面会横切到远处木屋的暖光窗上（屏幕里就是一条黑色斜条）。
     * 退到 3.2m 之后棚顶落在木屋窗户的视线之外，窗户才完整透亮；
     * 挡风墙 2.06m → 木棚 3.2m → 木屋 5.3m，三段递进的间距也均匀了。
     */
    distance: 3.2,
    /** 立柱数量（前后各 2 根）。 */
    postCount: 4,
    /** 立柱直径（m）。 */
    postDiameter: 0.12,
    /** 立柱高度（m）。 */
    postHeight: 1.52,
    /** 棚顶进深（m，水平投影）。 */
    depth: 1.95,
    /** 棚顶宽度（m）。 */
    width: 1.72,
    /** 棚顶倾角（度）：单坡雪檐，低的一侧朝向火塘。 */
    slopeDeg: 17,
    /** 屋面板条数。 */
    plankCount: 8,
    /** 板条宽度（m）。 */
    plankWidth: 0.215,
    /** 板条厚度（m）。 */
    plankThickness: 0.045,
    /** 杉木板条基色。 */
    woodColor: 0x8f7048,
    /** 立柱基色。 */
    postColor: 0x6f563a,
  },

  /* --- 阶段 3：暖光北欧小木屋 -------------------------------------------- */
  cabin: {
    /** 小屋中心相对火塘的方向（背对篝火主视线的一侧）。 */
    direction: { x: -0.58, z: -0.81 },
    /** 小屋中心距火塘中心的距离（m）。 */
    distance: 5.3,
    /** 小屋宽度（m）。 */
    width: 3.05,
    /** 小屋进深（m）。 */
    depth: 2.5,
    /** 墙高（m）。 */
    wallHeight: 1.5,
    /** 交错原木墙板层数。 */
    courseCount: 6,
    /** 原木直径（m）。 */
    logDiameter: 0.26,
    /** 门宽（m）。 */
    doorWidth: 0.72,
    /** 门高（m）。 */
    doorHeight: 1.3,
    /** 窗宽（m）。 */
    windowWidth: 0.62,
    /** 窗高（m）。 */
    windowHeight: 0.5,
    /** 窗户暖黄自发光强度。 */
    windowEmissiveIntensity: 3.2,
    /** 窗内点光源强度（照亮门前雪地）。 */
    windowLightIntensity: 3,
    /** 屋脊高度（m，相对墙顶）。 */
    roofHeight: 0.7,
    /** 屋面出檐（m）。 */
    roofOverhang: 0.42,
    /** 原木墙板基色。 */
    woodColor: 0x8c6440,
    /** 门板基色。 */
    doorColor: 0x5e3f28,
    /** 暖黄窗光基色。 */
    windowColor: 0xffc46b,
    /** 檐下外露椽头数量。 */
    rafterCount: 9,
    /** 椽头截面边长（m）。 */
    rafterSize: 0.085,
    /** 椽头露出长度（m）。 */
    rafterExpose: 0.12,
    /** 檐下挂灯颜色。 */
    eaveLanternColor: 0xffb765,
    /** 檐下挂灯强度。 */
    eaveLanternIntensity: 2.6,
    /** 檐下挂灯照射距离（m）。 */
    eaveLanternDistance: 3.6,
  },
} as const;

/* -------------------------------------------------------------------------- */
/* 围炉生活（铁架吊壶 / 烤红薯 / 雪狐）                                        */
/* -------------------------------------------------------------------------- */

/** 围炉生活的 3D 几何参数。 */
export const CAMP_LIFE_SCENE = {
  /* --- 铁架吊壶 --------------------------------------------------------- */
  hearth: {
    /** 铁架位置相对火塘的方向（画面右侧，不挡火塘正面）。 */
    direction: { x: 0.88, z: -0.47 },
    /** 铁架距火塘中心的距离（m）。 */
    distance: 1.62,
    /** 铁架顶高（m）。 */
    height: 1.78,
    /** 铁架腿数。 */
    legCount: 3,
    /** 铁架腿直径（m）。 */
    legDiameter: 0.042,
    /** 铁架腿外张半径（m）。 */
    legSpread: 0.42,
    /** 吊绳长度（m）。 */
    ropeLength: 0.52,
    /** 吊壶壶身高（m）。 */
    kettleHeight: 0.23,
    /** 吊壶壶身最大半径（m）。 */
    kettleRadius: 0.145,
    /** 壶嘴长度（m）。 */
    spoutLength: 0.16,
    /** 提梁拱高（m）。 */
    handleHeight: 0.15,
    /** 铁器基色。 */
    ironColor: 0x3a3d42,
    /** 壶身基色（铸铁带一点暖）。 */
    kettleColor: 0x4a4239,
  },

  /* --- 烤红薯 ----------------------------------------------------------- */
  sweetPotato: {
    /** 红薯位置相对火塘的方向。 */
    direction: { x: -0.42, z: 0.9 },
    /** 红薯距火塘中心的距离（m）。 */
    distance: 0.66,
    /** 红薯离地高度（m）：架在炭床边缘。 */
    height: 0.1,
    /** 红薯长度（m）。 */
    length: 0.19,
    /** 红薯半径（m）。 */
    radius: 0.062,
    /** 红薯基色。 */
    skinColor: 0x8c4a2c,
    /** 烤焦面基色。 */
    charColor: 0x3a2317,
  },

  /* --- 雪狐访客 --------------------------------------------------------- */
  fox: {
    /** 雪狐蹲坐位置相对火塘的方向（画面右后方，蹲在火边打盹）。 */
    direction: { x: 0.62, z: -0.78 },
    /** 雪狐距火塘中心的距离（m）：要落在围石圈外、又不贴到镜头前的地面上。 */
    distance: 2.45,
    /** 体长（m，蹲姿含臀）。 */
    bodyLength: 0.6,
    /** 肩高（m）。 */
    shoulderHeight: 0.33,
    /** 头长（m）。 */
    headLength: 0.23,
    /** 吻部长（m）。 */
    snoutLength: 0.1,
    /** 耳高（m）。 */
    earHeight: 0.12,
    /** 尾长（m）。 */
    tailLength: 0.44,
    /** 尾根半径（m）。 */
    tailRadius: 0.105,
    /** 毛色（雪白）。 */
    furColor: 0xf3efe7,
    /** 腹侧与面颊暖影色。 */
    bellyColor: 0xe0d6c4,
    /** 鼻尖与耳内色。 */
    accentColor: 0x4b3b33,
  },
} as const;

/* -------------------------------------------------------------------------- */
/* 场景纯净红线                                                                */
/* -------------------------------------------------------------------------- */

/**
 * 场景纯净红线：ChoppingScene 内严禁出现的对象名关键字。
 *
 * 劈柴专注视角只做「林间空地 + 木桩 + 柴垛」，绝不允许出现篝火/火堆/火焰。
 * `src/scene/purity.test.ts` 会扫描整棵场景图断言这一点。
 */
export const FORBIDDEN_SCENE_KEYWORDS = [
  'campfire',
  'bonfire',
  'firepit',
  'fire_pit',
  'flame',
  'flames',
  'ember',
  'blaze',
  'fire',
  '篝火',
  '火堆',
  '火焰',
] as const;
