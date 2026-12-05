import type { MeshData } from '../../game/meshSlicer.ts';

/**
 * 体积计算参考点。
 */
export interface VolumeReference {
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/**
 * 以 `ref` 为参考点计算网格的有符号体积（散度定理）。
 *
 * 切片后的两块网格都缺失「切面盖」（切面封盖退化成窄条时面积为 0），
 * 因此体积公式会漏掉切面的通量项。把参考点放在切面上时，
 * 缺失盖上所有点与参考点的连线都落在切面内，与法线正交，通量贡献恰好为 0，
 * 得到的体积就是实体的真实体积。
 *
 * meshSlicer 内置的 metrics 用的是世界原点做参考点，斜切时通量项不为 0，
 * 会让「体积占比」明显偏移（实测圆木被劈成 0.34 / 0.66），
 * 因此场景层的体积平分面搜索改用本函数。
 */
export function signedVolumeAbout(data: MeshData, ref: VolumeReference): number {
  const positions = data.positions;
  let total = 0;
  for (let i = 0; i + 8 < positions.length; i += 9) {
    const ax = (positions[i] ?? 0) - ref.x;
    const ay = (positions[i + 1] ?? 0) - ref.y;
    const az = (positions[i + 2] ?? 0) - ref.z;
    const bx = (positions[i + 3] ?? 0) - ref.x;
    const by = (positions[i + 4] ?? 0) - ref.y;
    const bz = (positions[i + 5] ?? 0) - ref.z;
    const cx = (positions[i + 6] ?? 0) - ref.x;
    const cy = (positions[i + 7] ?? 0) - ref.y;
    const cz = (positions[i + 8] ?? 0) - ref.z;
    total +=
      ax * (by * cz - bz * cy) + ay * (bz * cx - bx * cz) + az * (bx * cy - by * cx);
  }
  return total / 6;
}

/**
 * 用「参考点在切面上」的体积口径测量一刀两块的体积占比。
 *
 * @param piece 切片器给出的较小一侧
 * @param remainder 切片器给出的较大一侧
 * @param ref 切面上的参考点（法线 * 偏移）
 */
export function measureSplitVolumes(
  piece: MeshData,
  remainder: MeshData,
  ref: VolumeReference,
): {
  readonly pieceVolume: number;
  readonly remainderVolume: number;
  readonly totalVolume: number;
  readonly pieceRatio: number;
  readonly remainderRatio: number;
  /** 两侧体积占比的均衡度，1 表示完全对半。 */
  readonly balance: number;
} {
  const pieceVolume = Math.abs(signedVolumeAbout(piece, ref));
  const remainderVolume = Math.abs(signedVolumeAbout(remainder, ref));
  const totalVolume = pieceVolume + remainderVolume;
  if (!(totalVolume > 1e-9)) {
    return {
      pieceVolume: 0,
      remainderVolume: 0,
      totalVolume: 0,
      pieceRatio: 0.5,
      remainderRatio: 0.5,
      balance: 0.5,
    };
  }
  const pieceRatio = pieceVolume / totalVolume;
  const remainderRatio = remainderVolume / totalVolume;
  return {
    pieceVolume,
    remainderVolume,
    totalVolume,
    pieceRatio,
    remainderRatio,
    balance: Math.min(pieceRatio, remainderRatio),
  };
}
