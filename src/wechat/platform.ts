/**
 * Emberwood（燃薪）· 微信平台探测层
 *
 * 三个职责，且只有这三个：
 * 1. 声明本项目用到的微信全局能力子集（**本地声明，不依赖任何第三方类型包**，
 *    也不要求 tsconfig 打开 DOM lib）；
 * 2. 做 Node / 浏览器安全的探测与调用包装（`typeof globalThis.wx === 'object'`），
 *    在单测与桌面调试环境里所有能力都降级成内存实现，绝不抛「wx is not defined」；
 * 3. 提供可注入的时钟与存储抽象，让上层业务能用假时钟 / 假存储精确单测。
 *
 * 上层模块（托管数据、榜单、分享、广告）只允许通过本文件触达平台，
 * 不得直接 `wx.xxx`，这样微信基础库版本差异只会脏这一个文件。
 */

/* -------------------------------------------------------------------------- */
/* 微信能力子集（本地声明）                                                     */
/* -------------------------------------------------------------------------- */

/** `KVDataList` 中的一项。 */
export interface WxKvData {
  readonly key: string;
  readonly value: string;
}

/** `wx.setUserCloudStorage` 的回参。 */
export interface WxCloudStorageResult {
  /** 部分基础库会带；失败时用于诊断。 */
  readonly errMsg?: string;
}

/** 托管数据里的一位好友 / 自己。 */
export interface WxUserGameData {
  readonly openid?: string;
  readonly nickname?: string;
  readonly avatarUrl?: string;
  readonly KVDataList?: readonly WxKvData[];
}

/** `wx.getFriendCloudStorage` 的回参。 */
export interface WxFriendCloudStorageResult {
  readonly data?: readonly WxUserGameData[];
  readonly errMsg?: string;
}

/** `wx.getUserCloudStorage` 的回参。 */
export interface WxUserCloudStorageResult {
  readonly KVDataList?: readonly WxKvData[];
  readonly errMsg?: string;
}

/** `wx.getOpenDataContext` 返回的开放域实例。 */
export interface WxOpenDataContext {
  /** 开放域的离屏画布（主域可读，用于绘制到屏幕）。 */
  readonly canvas: WxCanvas;
  /** 主域 → 开放域单向发消息。 */
  postMessage(message: unknown): void;
}

/** 图片对象（开放域画头像用）。 */
export interface WxImage {
  src: string;
  width: number;
  height: number;
  onload: (() => void) | null;
  onerror: ((event: unknown) => void) | null;
}

/** 2D 画布的上下文子集（小游戏 CanvasRenderingContext2D）。 */
export interface WxCanvasContext2D {
  fillStyle: string;
  strokeStyle: string;
  globalAlpha: number;
  lineWidth: number;
  font: string;
  textAlign: string;
  textBaseline: string;
  roundRect?(x: number, y: number, width: number, height: number, radius: number): void;
  fillRect(x: number, y: number, width: number, height: number): void;
  clearRect(x: number, y: number, width: number, height: number): void;
  beginPath(): void;
  closePath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  arc(
    x: number,
    y: number,
    radius: number,
    startAngle: number,
    endAngle: number,
    counterclockwise?: boolean,
  ): void;
  rect(x: number, y: number, width: number, height: number): void;
  fill(): void;
  stroke(): void;
  clip(): void;
  save(): void;
  restore(): void;
  measureText(text: string): { readonly width: number };
  fillText(text: string, x: number, y: number): void;
  drawImage(image: WxImage, x: number, y: number, width: number, height: number): void;
  createLinearGradient(
    x0: number,
    y0: number,
    x1: number,
    y1: number,
  ): {
    addColorStop(offset: number, color: string): void;
  };
}

/** 画布对象（屏幕画布 / 离屏画布 / 2D 画布共用）。 */
export interface WxCanvas {
  width: number;
  height: number;
  getContext(contextId: '2d'): WxCanvasContext2D | null;
  toTempFilePath?(options: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    destWidth?: number;
    destHeight?: number;
    fileType?: 'png' | 'jpg';
    quality?: number;
    success?: (result: { readonly tempFilePath: string }) => void;
    fail?: (error: { readonly errMsg: string }) => void;
  }): void;
  toTempFilePathSync?(options?: {
    x?: number;
    y?: number;
    width?: number;
    height?: number;
    destWidth?: number;
    destHeight?: number;
    fileType?: 'png' | 'jpg';
    quality?: number;
  }): string;
}

/** 激励视频广告实例子集。 */
export interface WxRewardedVideoAd {
  load(): Promise<void>;
  show(): Promise<void>;
  onLoad(listener: () => void): void;
  offLoad?(listener: () => void): void;
  onError(listener: (error: { readonly errMsg?: string }) => void): void;
  offError?(listener: (error: { readonly errMsg?: string }) => void): void;
  onClose(listener: (result: { readonly isEnded?: boolean } | undefined) => void): void;
  offClose?(listener: (result: { readonly isEnded?: boolean } | undefined) => void): void;
  destroy?(): void;
}

/** `wx.shareAppMessage` / `wx.onShareAppMessage` 的卡片内容。 */
export interface WxShareMessageOptions {
  title?: string;
  imageUrl?: string;
  imageUrlId?: string;
  query?: string;
  promise?: Promise<WxShareMessageOptions>;
}

/** `wx.getSystemInfoSync` 里本模块用到的字段。 */
export interface WxSystemInfo {
  readonly windowWidth?: number;
  readonly windowHeight?: number;
  readonly pixelRatio?: number;
  readonly SDKVersion?: string;
  readonly platform?: string;
}

/** 本模块用到的微信全局能力子集；全部可选，缺哪个就降级哪个。 */
export interface WxApi {
  setUserCloudStorage?(options: {
    KVDataList?: readonly WxKvData[];
    success?: (result: WxCloudStorageResult) => void;
    fail?: (error: WxCloudStorageResult) => void;
  }): void;
  setUserCloudStorageSync?(options: { KVDataList?: readonly WxKvData[] }): void;
  getFriendCloudStorage?(options: {
    keyList?: readonly string[];
    success?: (result: WxFriendCloudStorageResult) => void;
    fail?: (error: WxFriendCloudStorageResult) => void;
  }): void;
  getUserCloudStorage?(options: {
    keyList?: readonly string[];
    success?: (result: WxUserCloudStorageResult) => void;
    fail?: (error: WxUserCloudStorageResult) => void;
  }): void;
  getOpenDataContext?(): WxOpenDataContext;
  getSharedCanvas?(): WxCanvas;
  onMessage?(listener: (message: unknown) => void): void;
  createRewardedVideoAd?(options: {
    adUnitId: string;
    disableFallbackSharePage?: boolean;
  }): WxRewardedVideoAd;
  shareAppMessage?(options: WxShareMessageOptions): void;
  onShareAppMessage?(listener: () => WxShareMessageOptions): void;
  showShareMenu?(options?: { withShareTicket?: boolean; menus?: readonly string[] }): void;
  getSystemInfoSync?(): WxSystemInfo;
  getStorageSync?(key: string): unknown;
  setStorageSync?(key: string, value: unknown): void;
  removeStorageSync?(key: string): void;
  createImage?(): WxImage;
  createCanvas?(): WxCanvas;
  createOffscreenCanvas?(options: { type?: '2d' | 'webgl'; width?: number; height?: number }): WxCanvas;
  onHide?(listener: () => void): void;
  onShow?(listener: () => void): void;
  triggerGC?(): void;
}

/** 拿微信全局对象；非微信环境返回 null。 */
export function detectWxApi(): WxApi | null {
  const scope = globalThis as { wx?: unknown };
  const candidate = scope.wx;
  if (typeof candidate !== 'object' || candidate === null) {
    return null;
  }
  return candidate as WxApi;
}

/** 当前是否运行在微信小游戏里。 */
export function isWechatRuntime(): boolean {
  return detectWxApi() !== null;
}

/**
 * 安全调用一个可选平台能力。
 *
 * 微信基础库版本跨度大，能力缺失或调用抛错都不应该把游戏打崩：
 * 统一在这里吞掉异常并返回 `null`，让上层按「能力不可用」处理。
 */
export function tryCall<T>(fn: () => T): T | null {
  try {
    return fn();
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/* 时钟抽象                                                                    */
/* -------------------------------------------------------------------------- */

/** 可注入时钟：测试里换成假时钟，业务层不直接摸 `Date` / `setTimeout`。 */
export interface PlatformClock {
  /** 当前时间戳（ms，等价 `Date.now()`）。 */
  now(): number;
  /** 延时执行，返回可取消的句柄。 */
  setTimeout(callback: () => void, delayMs: number): number;
  /** 取消延时。 */
  clearTimeout(handle: number): void;
  /** 本地日期键（`YYYY-MM-DD`，按设备时区；跨日清零靠它）。 */
  localDayKey(timestampMs: number): string;
}

/** Node 定时器句柄 ↔ 自增 id 的映射（微信返回 number，Node 返回对象）。 */
const nodeTimerHandles: Map<number, unknown> = new Map();
let nextTimerId = 1;

/** 系统时钟（微信与 Node 通用）。 */
export function createSystemClock(): PlatformClock {
  return {
    now: () => Date.now(),
    setTimeout: (callback, delayMs) => {
      const handle: unknown = setTimeout(callback, Math.max(0, delayMs));
      // 微信 / 浏览器返回 number，可直接当句柄；Node 返回对象，映射成自增 id。
      if (typeof handle === 'number') {
        return handle;
      }
      const id = nextTimerId++;
      nodeTimerHandles.set(id, handle);
      return id;
    },
    clearTimeout: (handle) => {
      const nodeHandle = nodeTimerHandles.get(handle);
      if (nodeHandle !== undefined) {
        nodeTimerHandles.delete(handle);
        clearTimeout(nodeHandle as never);
        return;
      }
      clearTimeout(handle as never);
    },
    localDayKey: (timestampMs) => formatLocalDayKey(timestampMs),
  };
}

/**
 * 把时间戳格式化成设备本地时区的 `YYYY-MM-DD`。
 *
 * 不走 `toISOString()`：那是 UTC，会让东八区玩家在早上 8 点才「跨日」。
 */
export function formatLocalDayKey(timestampMs: number): string {
  const date = new Date(timestampMs);
  const year = date.getFullYear();
  const month = date.getMonth() + 1;
  const day = date.getDate();
  return `${year}-${pad2(month)}-${pad2(day)}`;
}

function pad2(value: number): string {
  return value < 10 ? `0${value}` : String(value);
}

/* -------------------------------------------------------------------------- */
/* 存储抽象                                                                    */
/* -------------------------------------------------------------------------- */

/**
 * 可注入存储。
 *
 * 微信侧走同步 API（`wx.getStorageSync` / `wx.setStorageSync`）：小游戏的存档都是
 * 小对象、且需要在帧内即读即写，异步 API 在这里只会制造竞态。
 * 读写失败（存储满、被系统清理、隐私模式）一律降级为「无数据」，不让游戏崩。
 */
export interface PlatformStorage {
  /** 读取并反序列化；不存在 / 损坏 / 不可用返回 null。 */
  get(key: string): unknown;
  /** 序列化写入；失败返回 false。 */
  set(key: string, value: unknown): boolean;
  /** 删除；失败返回 false。 */
  remove(key: string): boolean;
}

/** 微信本地存储（`wx.*StorageSync`）；非微信环境自动退化为内存存储。 */
export function createWechatStorage(api: WxApi | null = detectWxApi()): PlatformStorage {
  if (api === null || typeof api.getStorageSync !== 'function') {
    return createMemoryStorage();
  }
  return {
    get(key): unknown {
      const raw = tryCall(() => api.getStorageSync!(key));
      if (raw === undefined || raw === null || raw === '') {
        return null;
      }
      // 微信的 setStorageSync 会保存结构化对象；只有字符串才需要反序列化。
      if (typeof raw === 'string') {
        try {
          return JSON.parse(raw) as unknown;
        } catch {
          return null;
        }
      }
      return raw;
    },
    set(key, value): boolean {
      if (typeof api.setStorageSync !== 'function') {
        return false;
      }
      return tryCall(() => {
        api.setStorageSync!(key, value);
        return true;
      }) === true;
    },
    remove(key): boolean {
      if (typeof api.removeStorageSync !== 'function') {
        return false;
      }
      return tryCall(() => {
        api.removeStorageSync!(key);
        return true;
      }) === true;
    },
  };
}

/** 内存存储（单测 / 桌面调试；进程内有效）。 */
export function createMemoryStorage(
  seed: Readonly<Record<string, unknown>> = {},
): PlatformStorage & { readonly dump: () => Record<string, unknown> } {
  const map = new Map<string, unknown>();
  for (const [key, value] of Object.entries(seed)) {
    map.set(key, deepClone(value));
  }
  return {
    get(key): unknown {
      const value = map.get(key);
      return value === undefined ? null : deepClone(value);
    },
    set(key, value): boolean {
      map.set(key, deepClone(value));
      return true;
    },
    remove(key): boolean {
      return map.delete(key);
    },
    dump: () => Object.fromEntries(map.entries()),
  };
}

/** 结构化克隆（只覆盖 JSON 能表达的存档形态，足够本项目使用）。 */
function deepClone<T>(value: T): T {
  if (value === null || typeof value !== 'object') {
    return value;
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

/* -------------------------------------------------------------------------- */
/* 视口信息                                                                    */
/* -------------------------------------------------------------------------- */

/** 视口信息（逻辑像素，即小游戏触摸坐标系）。 */
export interface Viewport {
  readonly width: number;
  readonly height: number;
  /** 设备像素比，用于 sharedCanvas 的高分屏渲染。 */
  readonly pixelRatio: number;
}

/**
 * 读取窗口尺寸。
 *
 * 优先 `wx.getSystemInfoSync()`（小游戏无 `window`）；取不到就用调用方兜底值。
 */
export function readViewport(api: WxApi | null = detectWxApi()): Viewport {
  const info = api !== null && typeof api.getSystemInfoSync === 'function'
    ? tryCall(() => api.getSystemInfoSync!())
    : null;
  const width = info?.windowWidth;
  const height = info?.windowHeight;
  const pixelRatio = info?.pixelRatio;
  return {
    width: typeof width === 'number' && width > 0 ? width : 375,
    height: typeof height === 'number' && height > 0 ? height : 667,
    pixelRatio: typeof pixelRatio === 'number' && pixelRatio > 0 ? pixelRatio : 2,
  };
}

/* -------------------------------------------------------------------------- */
/* 环境构建                                                                    */
/* -------------------------------------------------------------------------- */

/** 平台运行环境（时钟 + 存储 + 视口 + api）。 */
export interface PlatformRuntime {
  readonly api: WxApi | null;
  readonly clock: PlatformClock;
  readonly storage: PlatformStorage;
  readonly viewport: Viewport;
}

/** 组装默认运行环境：微信侧用真实能力，其它环境自动降级。 */
export function createPlatformRuntime(
  overrides: {
    readonly api?: WxApi | null;
    readonly clock?: PlatformClock;
    readonly storage?: PlatformStorage;
    readonly viewport?: Viewport;
  } = {},
): PlatformRuntime {
  const api = overrides.api === undefined ? detectWxApi() : overrides.api;
  return {
    api,
    clock: overrides.clock ?? createSystemClock(),
    storage: overrides.storage ?? createWechatStorage(api),
    viewport: overrides.viewport ?? readViewport(api),
  };
}
