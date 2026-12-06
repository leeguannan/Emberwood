/**
 * Emberwood（燃薪）· 微信社交与商业化适配层数值常量
 *
 * 适配层的全部可调数值集中在此，避免魔法数字散落在各模块：
 * 托管数据 key、本地存储 key、开放数据域消息协议、排行榜排版、
 * 分享卡片尺寸、激励广告的每日上限 / 冷却 / 触发阈值。
 *
 * 注意：本文件是 `src/wechat/**` 的唯一数值来源，与 `src/scene/config.ts`
 * 分开——场景数值属渲染层，本文件只管平台能力。
 */

/* -------------------------------------------------------------------------- */
/* 托管数据（wx.setUserCloudStorage）                                          */
/* -------------------------------------------------------------------------- */

/** 好友榜主指标：守夜最高时长（秒）。 */
export const CLOUD_KEY_BEST_SEC = 'ranxin_best_sec';

/** 好友榜副指标：累计劈柴数量（根）。 */
export const CLOUD_KEY_SPLITS = 'ranxin_splits';

/**
 * 微信托管数据的单项长度上限（字节）。
 *
 * 官方限制：`key + value` 合计不得超过 1K 字节；`key` 本身不得超过 128 字节。
 * 本项目两个 key 都是短常量，真正需要守住的是 value 长度。
 */
export const CLOUD_KV_MAX_BYTES = 1024;

/** 单个 key 的字节上限（官方限制）。 */
export const CLOUD_KEY_MAX_BYTES = 128;

/** 单次上传允许携带的 key 数量上限（官方限制：每个用户 128 对）。 */
export const CLOUD_KV_MAX_PAIRS = 128;

/** 上传节流窗口（ms）：一局内多次上报合并成一次。 */
export const CLOUD_UPLOAD_THROTTLE_MS = 3_000;

/** 上传失败后的最大重试次数（不含首次）。 */
export const CLOUD_UPLOAD_MAX_RETRY = 2;

/** 上传失败重试的退避基数（ms），按 2^attempt 指数增长。 */
export const CLOUD_UPLOAD_RETRY_BASE_MS = 1_500;

/**
 * 守夜时长的上榜上限（秒）：10 年。
 *
 * 托管数据是好友榜的唯一信任来源，必须挡住「改内存刷榜」的异常值：
 * 超过上限的数值按上限截断，负数 / NaN / Infinity 一律归零。
 */
export const CLOUD_MAX_SECONDS = 365 * 24 * 60 * 60 * 10;

/** 累计劈柴数的上榜上限（根）。 */
export const CLOUD_MAX_SPLITS = 9_999_999;

/* -------------------------------------------------------------------------- */
/* 本地存储 key                                                                */
/* -------------------------------------------------------------------------- */

/** 托管数据的本地快照：跨启动只升不降，也用于断网补发。 */
export const STORAGE_KEY_CLOUD_SNAPSHOT = 'ranxin.cloud.snapshot';

/** 激励广告的每日计数 / 冷却 / 事务状态。 */
export const STORAGE_KEY_AD_STATE = 'ranxin.ad.rewarded';

/* -------------------------------------------------------------------------- */
/* 开放数据域消息协议                                                          */
/* -------------------------------------------------------------------------- */

/** 主域 → 开放域：打开榜单弹窗（携带排版与尺寸）。 */
export const RANK_MESSAGE_OPEN = 'ranxin:rank:open';

/** 主域 → 开放域：关闭榜单弹窗（停止绘制，省电）。 */
export const RANK_MESSAGE_CLOSE = 'ranxin:rank:close';

/** 主域 → 开放域：翻页（只发增量 ±1，状态由开放域自持）。 */
export const RANK_MESSAGE_NAV = 'ranxin:rank:nav';

/** 主域 → 开放域：仅更新排版（屏幕旋转 / 窗口变化）。 */
export const RANK_MESSAGE_LAYOUT = 'ranxin:rank:layout';

/** 主域 → 开放域：下发自己的 openid（用于榜单自身行高亮）。 */
export const RANK_MESSAGE_SELF = 'ranxin:rank:self';

/* -------------------------------------------------------------------------- */
/* 排行榜排版                                                                  */
/* -------------------------------------------------------------------------- */

/** 每页好友条数。 */
export const RANK_PAGE_SIZE = 8;

/** 面板最大宽度（逻辑 px，小游戏触摸坐标系）。 */
export const RANK_PANEL_MAX_WIDTH = 640;

/** 面板与屏幕边缘的最小留白（逻辑 px）。 */
export const RANK_PANEL_GUTTER = 24;

/** 面板最大高度占屏比。 */
export const RANK_PANEL_MAX_HEIGHT_RATIO = 0.78;

/** 榜单行高（逻辑 px）。 */
export const RANK_ROW_HEIGHT = 84;

/** 头像直径占行高的比例。 */
export const RANK_AVATAR_RATIO = 0.62;

/** 头名 / 榜眼的奖牌配色（描边与文字）。 */
export const RANK_MEDAL_COLORS = ['#f6c96b', '#d9dde3', '#c08a5a'] as const;

/** sharedCanvas 的最大渲染倍率（高分屏上限，避免 4K 级离屏画布）。 */
export const RANK_MAX_RENDER_SCALE = 2;

/** 弹窗打开 / 关闭的动画时长（ms，仅主域做淡入用）。 */
export const RANK_PANEL_ANIM_MS = 160;

/* -------------------------------------------------------------------------- */
/* 触控                                                                        */
/* -------------------------------------------------------------------------- */

/** 按下到抬起允许的最大位移（逻辑 px），超过视为滑动而非点击。 */
export const TAP_MOVE_TOLERANCE = 12;

/* -------------------------------------------------------------------------- */
/* 分享                                                                        */
/* -------------------------------------------------------------------------- */

/** 分享卡片宽度（px）。官方建议消息卡片比例为 5:4。 */
export const SHARE_CARD_WIDTH = 500;

/** 分享卡片高度（px）。 */
export const SHARE_CARD_HEIGHT = 400;

/**
 * 分享标题的最大字数（超出截断，避免卡片标题被系统折行截断）。
 *
 * 定 34 不是随手取的：正文最长的一档是
 * 「我守夜 99 小时 59 分，劈柴 9999999 根」这类，而末尾的引导语
 * 「来燃薪替我守一会儿」占 9 个码点 + 1 个逗号；要给完整战绩留够位置，
 * 总上限必须 ≥ 战绩 21 字 + 分隔 1 字 + 引导 9 字 = 31。取 34 留 3 字余量。
 */
export const SHARE_TITLE_MAX_CHARS = 34;

/** 分享卡片文案区域占卡片高度的比例（底部渐变压条）。 */
export const SHARE_CAPTION_BAND_RATIO = 0.46;

/* -------------------------------------------------------------------------- */
/* 激励视频广告                                                                */
/* -------------------------------------------------------------------------- */

/** 每个自然日的激励视频次数上限（本地计数，与微信侧配额独立）。 */
export const AD_DAILY_LIMIT = 5;

/** 两次广告之间的最小间隔（ms），从上一次 `onClose` 关闭时刻起算。 */
export const AD_COOLDOWN_MS = 35_000;

/** 广告拉取失败后重试前的等待（ms），同时充当连点防抖。 */
export const AD_RETRY_DELAY_MS = 3_000;

/** 火势告警阈值：火势 ≤ 22% 时提供「松脂引燃复燃」入口。 */
export const FIRE_LOW_RATIO = 0.22;

/** 体力告警阈值：体力 < 24 时提供「体力回满」入口（还需柴垛存量告急）。 */
export const STAMINA_LOW_THRESHOLD = 24;

/** 柴垛存量告警阈值：存量 ≤ 1 根。 */
export const WOOD_STACK_LOW_THRESHOLD = 1;
