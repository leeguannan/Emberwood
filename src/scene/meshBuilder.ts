/**
 * Emberwood（燃薪）· 程序化网格累加器
 *
 * 供 `logGeometry.ts` / `rootGeometry.ts` / `stumpGeometry.ts` 共用。
 *
 * `MeshData.groups` 的 count 是**顶点口径**且必须是 3 的倍数，因此这里先按组
 * 记录三角索引，最后再展开成非索引化顶点，保证组边界连续覆盖全部顶点。
 */

import type { MaterialGroupIndex, MeshData, MeshGroupRange } from '../game/meshSlicer.ts';

interface PendingGroup {
  readonly materialIndex: MaterialGroupIndex;
  /** 本组使用的顶点池下标。 */
  readonly indices: number[];
}

export class MeshBuilder {
  private readonly positions: number[] = [];
  private readonly normals: number[] = [];
  private readonly uvs: number[] = [];
  private readonly pending: PendingGroup[] = [];

  private current: PendingGroup | null = null;

  beginGroup(materialIndex: MaterialGroupIndex): void {
    this.current = { materialIndex, indices: [] };
    this.pending.push(this.current);
  }

  endGroup(): void {
    this.current = null;
  }

  addVertex(
    x: number,
    y: number,
    z: number,
    nx: number,
    ny: number,
    nz: number,
    u: number,
    v: number,
  ): number {
    const index = this.positions.length / 3;
    this.positions.push(x, y, z);
    this.normals.push(nx, ny, nz);
    this.uvs.push(u, v);
    return index;
  }

  addTriangle(a: number, b: number, c: number): void {
    this.current?.indices.push(a, b, c);
  }

  addQuad(a: number, b: number, c: number, d: number): void {
    this.addTriangle(a, b, c);
    this.addTriangle(a, c, d);
  }

  build(): MeshData {
    const positions: number[] = [];
    const normals: number[] = [];
    const uvs: number[] = [];
    const groups: MeshGroupRange[] = [];

    for (const group of this.pending) {
      const start = positions.length / 3;
      for (const vertex of group.indices) {
        positions.push(
          this.positions[vertex * 3] ?? 0,
          this.positions[vertex * 3 + 1] ?? 0,
          this.positions[vertex * 3 + 2] ?? 0,
        );
        normals.push(
          this.normals[vertex * 3] ?? 0,
          this.normals[vertex * 3 + 1] ?? 0,
          this.normals[vertex * 3 + 2] ?? 0,
        );
        uvs.push(this.uvs[vertex * 2] ?? 0, this.uvs[vertex * 2 + 1] ?? 0);
      }
      groups.push({
        start,
        count: positions.length / 3 - start,
        materialIndex: group.materialIndex,
      });
    }

    return { positions, normals, uvs, groups };
  }
}
