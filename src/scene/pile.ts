/**
 * Emberwood（燃薪）· 金字塔柴垛（分批飞入）
 *
 * 本模块负责「劈柴专注视角」里最收尾的一段演出：把已经成根、已经劈裂成型的
 * 木柴（真实几何体）按 5→4→3→2→1 的交错金字塔槽位逐批飞进柴垛。
 *
 * 几何体约定（由调用方 `chopping.ts` 保证）：
 *   - `mesh.geometry` 已经把质心平移到原点，**就是真实劈裂后的几何体**，
 *     本模块原样保留，不重建、不简化、不替换；
 *   - 本地 +Y = 纤维方向 = 木柴长轴；
 *   - 本地 -X = 薄轴（劈面法向的一半）；
 *   - 本地 +Z = 宽轴（劈面年轮朝向观众的另一侧）；
 *   - `mesh.position` = 它在地面上的世界落点。
 *
 * 坐标换算（长度单位一律 m）：
 *   - 槽位本地坐标 `xLocal` / `yLocal` 的单位是「柴径」，
 *     `yLocal = layer × √3/2`（等边三角形嵌槽高度，见 `STACK_LAYER_HEIGHT`）；
 *   - 垛间距沿世界 +X 排列，取 `config.PILE.pileSpacing`。
 *
 * 场景纯净红线：本模块只搬运木柴，不创建任何篝火 / 火焰类对象。
 */

import { Quaternion, Vector3, type BufferGeometry, type Mesh } from 'three';

import { computeStackPyramidSlot, type PyramidSlot } from '../game/meshSlicer.ts';
import type { PileStacker, PileStackerOptions } from './types.ts';
import { PILE } from './config.ts';

/* -------------------------------------------------------------------------- */
/* 常量                                                                        */
/* -------------------------------------------------------------------------- */

/** 单帧最大推进步长（s）：切后台回来时 dt 可能是几十秒，必须夹住避免动画瞬移。 */
const MAX_DELTA = 0.1;

/** 尺寸退化阈值（m）：包围盒为 0 时用它判定「几何体不可用」。 */
const SIZE_EPS = 1e-6;

/** 飞行弧线抬升区间（m）：让飞行动作有重量感。 */
const ARC_HEIGHT_MIN = 0.35;
const ARC_HEIGHT_MAX = 0.6;

/**
 * 卧平四元数：绕本地 +X 轴转 -90°。
 *
 * 轴向映射（本地 → 世界）：
 *   - 本地 +Y（纤维 / 长轴） → 世界 -Z（躺平，指向观众）；
 *   - 本地 +Z（宽轴）       → 世界 +Y（竖直朝上，劈面年轮正对观众）；
 *   - 本地 +X（薄轴）       → 世界 +X（水平）。
 *
 * 该四元数是常量，只读使用。
 */
const FLAT_QUATERNION = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), -Math.PI / 2);

/* -------------------------------------------------------------------------- */
/* 缓动与工具                                                                  */
/* -------------------------------------------------------------------------- */

/** cubic in-out 缓动：两头慢、中间快。 */
function easeInOutCubic(t: number): number {
  if (t <= 0) return 0;
  if (t >= 1) return 1;
  return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
}

/** 确定性伪随机（0..1）：同一槽位序号永远得到同一条弧线高度，保证可重现。 */
function hash01(seed: number): number {
  const x = Math.sin(seed * 127.1 + 311.7) * 43758.5453;
  return x - Math.floor(x);
}

/** 把数值夹进区间。 */
function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

/* -------------------------------------------------------------------------- */
/* 内部数据结构                                                                */
/* -------------------------------------------------------------------------- */

/** 已登记的木柴（几何体引用与 mesh 绑定，用于统一释放）。 */
interface RegisteredPiece {
  readonly mesh: Mesh;
  readonly geometry: BufferGeometry;
}

/** 飞行中的一块木柴。 */
interface FlyingPiece extends RegisteredPiece {
  /** 分配的槽位（跨垛累计序号）。 */
  readonly slot: PyramidSlot;
  /** 起飞瞬间的世界位置（地面落点）。 */
  readonly startPosition: Vector3;
  /** 起飞瞬间的世界朝向。 */
  readonly startQuaternion: Quaternion;
  /** 目标世界位置（槽位中心）。 */
  readonly targetPosition: Vector3;
  /** 弧线抬升高度（m）。 */
  readonly arcHeight: number;
  /** 起飞时刻（内部时钟，s）。 */
  readonly startTime: number;
  /** 飞行时长（s）。 */
  readonly duration: number;
}

/* -------------------------------------------------------------------------- */
/* 实现                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 金字塔柴垛堆叠器。
 *
 * 时序模型：
 *   - 内部时钟 `clock` 以秒推进，由 `update(dt)` 累加；
 *   - 每 `batchSize` 件为一批，批内第 i 件在 `batchStartTime + i × batchStagger` 起飞；
 *   - 一批起飞完毕后，等 `batchInterval` 再开下一批；
 *   - 每件飞行 `flightDuration` 秒，位置沿抛物线弧、四元数沿球面插值。
 */
class PileStackerImpl implements PileStacker {
  private readonly options: PileStackerOptions;

  /** 柴垛锚点（第一垛中心）副本，避免外部改动影响已排布的槽位。 */
  private readonly anchor: Vector3;
  /** 柴径（m）。 */
  private readonly logDiameter: number;
  /** 底层根数（5）。 */
  private readonly baseWidth: number;
  /** 单件飞行时长（s）。 */
  private readonly flightDuration: number;
  /** 每批起飞件数。 */
  private readonly batchSize: number;
  /** 批内起飞间隔（s）。 */
  private readonly batchStagger: number;
  /** 批间隔（s）。 */
  private readonly batchInterval: number;
  /** 缩放下限。 */
  private readonly scaleMin: number;
  /** 缩放上限。 */
  private readonly scaleMax: number;

  /** 排队中（已登记、尚未起飞）。 */
  private readonly queue: RegisteredPiece[] = [];
  /** 飞行中。 */
  private readonly flying: FlyingPiece[] = [];
  /** 全部登记过的木柴（落位的也留着，用于统一释放几何体）。 */
  private readonly registered: RegisteredPiece[] = [];

  /** 内部动画时钟（s）。 */
  private clock = 0;
  /** 下一个槽位序号（跨垛累计，从 0 开始）。 */
  private nextSlotIndex = 0;
  /** 已落位数量。 */
  private settledCount = 0;
  /** 当前批的起飞基准时刻（s）。 */
  private batchStartTime = 0;
  /** 当前批已起飞件数。 */
  private launchedInBatch = 0;
  /** 是否已释放。 */
  private disposed = false;

  constructor(options: PileStackerOptions) {
    this.options = options;
    this.anchor = options.anchor.clone();
    this.logDiameter =
      Number.isFinite(options.logDiameter) && options.logDiameter > 0
        ? options.logDiameter
        : PILE.logDiameter;
    this.baseWidth =
      Number.isFinite(options.baseWidth) && options.baseWidth >= 1
        ? Math.floor(options.baseWidth)
        : PILE.baseWidth;
    this.flightDuration =
      Number.isFinite(options.flightDuration) && options.flightDuration > 0
        ? options.flightDuration
        : PILE.flightDuration;
    this.batchSize =
      Number.isFinite(options.batchSize) && options.batchSize >= 1
        ? Math.floor(options.batchSize)
        : PILE.batchSize;
    this.batchStagger =
      Number.isFinite(options.batchStagger) && options.batchStagger > 0 ? options.batchStagger : 0;
    this.batchInterval =
      Number.isFinite(options.batchInterval) && options.batchInterval > 0 ? options.batchInterval : 0;
    this.scaleMin = Number.isFinite(options.scaleClamp.min) ? options.scaleClamp.min : 0;
    this.scaleMax = Number.isFinite(options.scaleClamp.max) ? options.scaleClamp.max : Infinity;
    if (this.scaleMax < this.scaleMin) this.scaleMax = this.scaleMin;
    // 起始槽位序号：右侧已有一垛预置金字塔时，动态码垛从下一垛（index 15）开始排。
    this.nextSlotIndex =
      Number.isFinite(options.startIndex) && (options.startIndex ?? 0) >= 0
        ? Math.floor(options.startIndex ?? 0)
        : 0;
  }

  /* ---------------------------------------------------------------------- */
  /* 对外接口                                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * 登记一块待码垛木柴。
   *
   * 只做三件事：按柴径算统一缩放、补齐材质槽、压入队列；
   * **不重建、不简化、不替换几何体**。
   */
  enqueue(mesh: Mesh): void {
    if (this.disposed) return;

    const geometry = mesh.geometry;
    this.applyUniformSectionScale(mesh, geometry);
    this.ensureMaterialSlots(mesh);

    const piece: RegisteredPiece = { mesh, geometry };
    this.registered.push(piece);
    this.queue.push(piece);
  }

  /** 推进动画。`deltaSeconds` 会被夹到 ≤ 0.1s，避免切后台回来时瞬移。 */
  update(deltaSeconds: number): void {
    if (this.disposed) return;
    if (!Number.isFinite(deltaSeconds) || deltaSeconds <= 0) return;

    this.clock += Math.min(deltaSeconds, MAX_DELTA);

    this.pumpLaunches();
    this.advanceFlights();
  }

  /** 是否还有木柴待飞入或正在飞。 */
  get isAnimating(): boolean {
    return this.queue.length > 0 || this.flying.length > 0;
  }

  /** 已落位数量。 */
  get filledCount(): number {
    return this.settledCount;
  }

  /** 待飞入数量（排队中未起飞 + 飞行中）。 */
  get pendingCount(): number {
    return this.queue.length + this.flying.length;
  }

  /**
   * 释放所有登记过的木柴几何体。
   *
   * 材质是共享库（`bark` / `endGrain` / `heartwood`），**只释放几何体，不 dispose 材质**。
   */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;

    const seen = new Set<BufferGeometry>();
    for (const piece of this.registered) {
      if (seen.has(piece.geometry)) continue;
      seen.add(piece.geometry);
      piece.geometry.dispose();
    }

    this.registered.length = 0;
    this.queue.length = 0;
    this.flying.length = 0;
  }

  /* ---------------------------------------------------------------------- */
  /* 内部实现                                                                */
  /* ---------------------------------------------------------------------- */

  /**
   * 统一截面缩放。
   *
   * `s = clamp(logDiameter / max(width, thickness), scaleClamp.min, scaleClamp.max)`，
   * 其中 `width` 取本地包围盒 z 尺寸（宽轴）、`thickness` 取 x 尺寸（薄轴）。
   *
   * 缩放只作用于**截面**（本地 X / Z 两个轴），本地 Y（纤维 / 长轴）保持 1，
   * 这样扁平劈柴不会被压成方条，同时保留真实的几何长度。
   *
   * 关于法线：three 的内置材质渲染时会用 `normalMatrix`（模型视图矩阵的逆转置）
   * 处理非均匀缩放，法线不会失真；只有当几何体缺 `normal` 属性时才补算。
   */
  private applyUniformSectionScale(mesh: Mesh, geometry: BufferGeometry): void {
    const position = geometry.getAttribute('position');

    let width = 0;
    let thickness = 0;
    if (position) {
      geometry.computeBoundingBox();
      const box = geometry.boundingBox;
      if (box) {
        width = box.max.z - box.min.z;
        thickness = box.max.x - box.min.x;
      }
    }

    const maxDim = Math.max(width, thickness);
    // 包围盒为 0（退化 / 空几何体）时按柴径兜底，缩放系数落到 1。
    const reference = maxDim > SIZE_EPS ? maxDim : Math.max(this.logDiameter, SIZE_EPS);

    let scale = this.logDiameter / reference;
    if (!Number.isFinite(scale) || scale <= 0) scale = 1;
    scale = clamp(scale, this.scaleMin, this.scaleMax);

    mesh.scale.set(scale, 1, scale);

    if (!geometry.getAttribute('normal')) geometry.computeVertexNormals();
  }

  /**
   * 材质槽兜底：几何体分 BARK / END_GRAIN / HEARTWOOD 三组，
   * 共享材质库按同一顺序补齐，绝不替换调用方已经设好的材质。
   */
  private ensureMaterialSlots(mesh: Mesh): void {
    const current = mesh.material;
    if (Array.isArray(current) && current.length >= 3) return;
    const materials = this.options.materials;
    mesh.material = [materials.bark, materials.endGrain, materials.heartwood];
  }

  /** 槽位 → 世界坐标换算。 */
  private computeTargetPosition(slot: PyramidSlot): Vector3 {
    return new Vector3(
      // x：槽位本地 x（单位 = 柴径）+ 垛序号偏移（相邻垛沿世界 +X 排列）
      this.anchor.x + slot.xLocal * this.logDiameter + slot.pileIndex * PILE.pileSpacing,
      // y：层高（单位 = 柴径，√3/2 每层）+ 底层圆半径抬升
      this.anchor.y + slot.yLocal * this.logDiameter + this.logDiameter / 2,
      // z：单排码放，槽位本地 z 恒为 0
      this.anchor.z,
    );
  }

  /** 起飞调度：按批放行，到点就把队首木柴送上天。 */
  private pumpLaunches(): void {
    for (;;) {
      if (this.queue.length === 0) return;

      const launchTime = this.batchStartTime + this.launchedInBatch * this.batchStagger;
      if (this.clock < launchTime) return;

      const piece = this.queue.shift();
      if (!piece) return;

      this.launch(piece, launchTime);
      this.launchedInBatch += 1;

      if (this.launchedInBatch >= this.batchSize) {
        // 本批最后一件起飞 → 等一个批间隔再开下一批
        this.batchStartTime = launchTime + this.batchInterval;
        this.launchedInBatch = 0;
      }
    }
  }

  /** 让一块木柴起飞：分配槽位、算出目标姿态、记录起点。 */
  private launch(piece: RegisteredPiece, startTime: number): void {
    const slot = computeStackPyramidSlot(this.nextSlotIndex, this.baseWidth);
    this.nextSlotIndex += 1;

    const mesh = piece.mesh;
    const targetPosition = slot
      ? this.computeTargetPosition(slot)
      : mesh.position.clone();
    const targetSlot: PyramidSlot = slot ?? {
      index: this.nextSlotIndex - 1,
      pileIndex: 0,
      slotInPile: 0,
      layer: 0,
      column: 0,
      xLocal: 0,
      yLocal: 0,
      zLocal: 0,
    };

    const arcHeight = ARC_HEIGHT_MIN + (ARC_HEIGHT_MAX - ARC_HEIGHT_MIN) * hash01(this.nextSlotIndex - 1);

    this.flying.push({
      mesh: piece.mesh,
      geometry: piece.geometry,
      slot: targetSlot,
      startPosition: mesh.position.clone(),
      startQuaternion: mesh.quaternion.clone(),
      targetPosition,
      arcHeight,
      startTime,
      duration: this.flightDuration,
    });
  }

  /** 推进所有飞行中的木柴，落到目标槽位后转为静态堆叠态。 */
  private advanceFlights(): void {
    for (let i = this.flying.length - 1; i >= 0; i -= 1) {
      const piece = this.flying[i];
      if (!piece) continue;

      const raw = piece.duration > 0 ? (this.clock - piece.startTime) / piece.duration : 1;
      const t = clamp(raw, 0, 1);
      const e = easeInOutCubic(t);

      // 位置：起点 → 终点的直线插值 + 抛物线抬升（顶点抬升量 = arcHeight）
      piece.mesh.position.lerpVectors(piece.startPosition, piece.targetPosition, e);
      piece.mesh.position.y += piece.arcHeight * 4 * e * (1 - e);

      // 姿态：地面随机朝向 → 卧平四元数
      piece.mesh.quaternion.slerpQuaternions(piece.startQuaternion, FLAT_QUATERNION, e);

      if (t >= 1) {
        piece.mesh.position.copy(piece.targetPosition);
        piece.mesh.quaternion.copy(FLAT_QUATERNION);
        this.settledCount += 1;
        this.flying.splice(i, 1);
      }
    }
  }
}

/* -------------------------------------------------------------------------- */
/* 工厂                                                                        */
/* -------------------------------------------------------------------------- */

/**
 * 创建金字塔柴垛堆叠器。
 *
 * @param options 锚点、柴径、批次时序与共享材质库，契约见 `types.ts`。
 */
export function createPileStacker(options: PileStackerOptions): PileStacker {
  return new PileStackerImpl(options);
}
