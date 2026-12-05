/**
 * 篝火营地模块共用的确定性伪随机。
 *
 * 营地是「程序化生成」的场景：围石形状、炭块分布、火星轨迹、柴垛落位
 * 全部由种子推导。统一走这一个实现，可以保证同一种子在任何设备上
 * 得到完全一致的场景布局（便于回归比对与截图对照）。
 */

/** 一维确定性伪随机（返回 [0,1)）。 */
export function randomUnit(seed: number): number {
  const value = Math.sin(seed * 127.1 + 311.7) * 43758.5453123;
  return value - Math.floor(value);
}

/** 二维确定性伪随机（返回 [0,1)）。 */
export function randomUnit2(x: number, y: number, seed: number): number {
  return randomUnit(x * 37.13 + y * 91.7 + seed * 13.37);
}
