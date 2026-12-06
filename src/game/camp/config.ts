/**
 * Emberwood（燃薪）· 营地生存系统数值（玩法层唯一来源）
 *
 * 这里定义的是**玩法**：火势曲线、体力、木屋造价、烹煮时长、雪狐概率。
 * 渲染层（`src/scene/**`）只读取这些数值，不重新定义——否则同一件事
 * 会有两个真值源，改数值必然漏改一处。
 *
 * 渲染层自己的几何参数（栅栏几根、屋子多大、狐狸多长）放在
 * `src/scene/config.ts`，两者职责不重叠。
 */

/* -------------------------------------------------------------------------- */
/* 火势                                                                        */
/* -------------------------------------------------------------------------- */

export const CAMP_LIFE = {
  /** 基础燃烧速度（比例/秒）：0.55%/s，满火约 3 分钟（181.8s）。 */
  burnRatePerSec: 0.0055,

  /** 余烬缓燃触发阈值（火势比例）：低于此值自动切入余烬态。 */
  emberThreshold: 0.25,

  /** 余烬缓燃衰减倍率（0.65 = 衰减慢 35%，换取从容补救窗）。 */
  emberDecayMultiplier: 0.65,

  /**
   * 单根木柴提供的火势比例（0.176）。
   *
   * 与 `fuelExtensionSec` 是同一条公式的两端：`0.176 / 0.0055 = 32s`，
   * 所以「添柴 +32s」不是文案，是算出来的。`fireLife.test.ts` 会守住这个等式。
   */
  fuelRatioPerLog: 0.176,

  /** 单根木柴的名义延寿秒数（标在「添柴加火」按钮上）。 */
  fuelExtensionSec: 32,

  /** 火势上限（比例）。 */
  fireRatioMax: 1,

  /** 余烬态的最低火势：低于此值开始回升（禅意模式下永远不灭）。 */
  emberFloorRatio: 0.02,

  /* --- 环境 ------------------------------------------------------------- */

  /** 天气周期（s）：暴风雪与潮雪按此周期确定性轮转。 */
  stormCycleSec: 240,

  /** 暴风雪额外风蚀（比例/秒，满强度时）。 */
  blizzardErosionPerSec: 0.0008,

  /** 潮雪额外衰减（比例/秒，满强度时）。 */
  wetSnowDecayPerSec: 0.0006,

  /** 木屋阶段 1 的风蚀削减比例（0.3 = 降低 30%）。 */
  stage1WindReduction: 0.3,

  /* --- 体力 ------------------------------------------------------------- */

  /** 体力上限。 */
  staminaMax: 100,

  /** 劈柴单根体力消耗（点）。 */
  staminaCostPerSplit: 3,

  /** 营地观火时的基础体力恢复速度（点/秒）。 */
  staminaRecoverPerSec: 0.5,

  /** 观火休息的体力恢复倍率（1.5x）。 */
  restRecoveryMultiplier: 1.5,

  /** 木屋阶段 2 带来的营地体力恢复倍率（翻倍）。 */
  cabinStage2RecoveryMultiplier: 2,

  /* --- Buff ------------------------------------------------------------- */

  /** 暖身慢燃 Buff 时长（s）：喝下热茶 / 吃完烤红薯后生效。 */
  warmBuffDurationSec: 120,

  /** 暖身慢燃 Buff 的燃烧倍率（0.6 = 燃烧慢 40%，火更经烧）。 */
  warmBuffBurnMultiplier: 0.6,

  /* --- 禅意无压模式 ------------------------------------------------------ */

  /** 禅意模式下火势的自动维持下限（比例）。 */
  zenFireFloor: 0.35,

  /** 禅意模式下火势的自动回升速度（比例/秒）。 */
  zenRegenPerSec: 0.015,

  /* --- 建材 ------------------------------------------------------------- */

  /** 一根木柴可转化的建材数。 */
  timberPerLog: 1,

  /** 寒橡木段（雪狐赠礼之一）折算的建材数。 */
  coldOakTimber: 3,

  /** 松脂（雪狐赠礼之一）提供的火势比例：相当于一次迷你添柴。 */
  rosinFireRatio: 0.12,

  /* --- 围炉烹煮 --------------------------------------------------------- */

  /** 烹煮需要的最低火势（比例）。低于此值火塘挂壶会凉。 */
  brewFireThreshold: 0.45,

  /* --- 雪狐 ------------------------------------------------------------- */

  /** 雪狐每次判定的出现概率（0.35 = 35%）。 */
  foxSpawnChance: 0.35,

  /** 雪狐停留时长（s）。 */
  foxStaySec: 45,

  /** 雪狐出现判定的间隔（s）。 */
  foxCheckIntervalSec: 20,
} as const;

/* -------------------------------------------------------------------------- */
/* 木屋三阶                                                                    */
/* -------------------------------------------------------------------------- */

/** 一阶营地建筑的静态定义。 */
export interface CabinStageDef {
  /** 阶段序号（1..3）。 */
  readonly stage: number;
  /** 阶段 id。 */
  readonly id: 'windbreak' | 'shelter' | 'cabin';
  /** 中文名。 */
  readonly name: string;
  /** 效果一句话（HUD 与 README 共用同一份文案）。 */
  readonly effect: string;
  /** 建造所需建材数（本阶独立消耗，不累计）。 */
  readonly cost: number;
}

/**
 * 木屋三阶建造线。
 *
 * 造价按**本阶独立消耗**解释：阶段 1 花 12，阶段 2 再花 28，阶段 3 再花 60，
 * 全线走完共 100 建材。
 */
export const CABIN_STAGES: readonly CabinStageDef[] = [
  {
    stage: 1,
    id: 'windbreak',
    name: '原木挡风墙',
    effect: '永久降低暴风雪风蚀 30%',
    cost: 12,
  },
  {
    stage: 2,
    id: 'shelter',
    name: '暖檐避雪木棚',
    effect: '免疫潮雪衰减，营地回体力翻倍',
    cost: 28,
  },
  {
    stage: 3,
    id: 'cabin',
    name: '暖光北欧小木屋',
    effect: '微信分享名片的永久主视觉背景',
    cost: 60,
  },
];

/* -------------------------------------------------------------------------- */
/* 围炉烹煮                                                                    */
/* -------------------------------------------------------------------------- */

/** 烹煮品类。 */
export type BrewKind = 'tea' | 'sweetPotato';

/** 一道围炉烹煮的定义。 */
export interface BrewDef {
  readonly kind: BrewKind;
  /** 中文名。 */
  readonly name: string;
  /** 烹煮总时长（s）。 */
  readonly brewSec: number;
  /** 完成后的提示语。 */
  readonly readyHint: string;
}

/** 围炉烹煮清单：吊壶煮茶 / 火塘边烤红薯。 */
export const BREW_DEFS: Readonly<Record<BrewKind, BrewDef>> = {
  tea: {
    kind: 'tea',
    name: '吊壶煮茶',
    brewSec: 45,
    readyHint: '茶香漫出来了',
  },
  sweetPotato: {
    kind: 'sweetPotato',
    name: '烤红薯',
    brewSec: 60,
    readyHint: '薯皮烤得焦香',
  },
};

/* -------------------------------------------------------------------------- */
/* 雪狐                                                                        */
/* -------------------------------------------------------------------------- */

/** 雪狐赠礼种类。 */
export type FoxGiftKind = 'rosin' | 'coldOak';

/** 雪狐赠礼定义。 */
export interface FoxGiftDef {
  readonly id: FoxGiftKind;
  /** 中文名。 */
  readonly name: string;
  /** 获得后的说明。 */
  readonly desc: string;
}

/** 雪狐赠礼清单。 */
export const FOX_GIFTS: Readonly<Record<FoxGiftKind, FoxGiftDef>> = {
  rosin: {
    id: 'rosin',
    name: '稀有松脂',
    desc: '捏一小撮就能把火苗叫醒',
  },
  coldOak: {
    id: 'coldOak',
    name: '寒橡木段',
    desc: '雪线以上长的木头，纹理硬得可爱',
  },
};
