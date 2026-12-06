/**
 * HUD 画布适配层的单元测试。
 *
 * 适配层解决的是类型差异：DOM 的 `fillStyle` 可能是渐变对象，
 * 而 HUD 只会写字符串色值。这里用假上下文验证读写转发是否正确，
 * 不依赖浏览器环境。
 */

import assert from 'node:assert/strict';
import { describe, it } from 'node:test';

import { adaptDomCanvas2D, createDomHudCanvas } from './campHudCanvas.ts';

/** 记录调用序列的假 DOM 上下文。 */
class FakeDomContext {
  fillStyle: unknown = '#000000';
  strokeStyle: unknown = '#000000';
  lineWidth = 1;
  globalAlpha = 1;
  font = '10px sans-serif';
  textAlign = 'left';
  textBaseline = 'alphabetic';
  readonly calls: string[] = [];

  clearRect(): void {
    this.calls.push('clearRect');
  }
  fillRect(): void {
    this.calls.push('fillRect');
  }
  strokeRect(): void {
    this.calls.push('strokeRect');
  }
  beginPath(): void {
    this.calls.push('beginPath');
  }
  closePath(): void {
    this.calls.push('closePath');
  }
  moveTo(): void {
    this.calls.push('moveTo');
  }
  lineTo(): void {
    this.calls.push('lineTo');
  }
  arc(): void {
    this.calls.push('arc');
  }
  fill(): void {
    this.calls.push('fill');
  }
  stroke(): void {
    this.calls.push('stroke');
  }
  save(): void {
    this.calls.push('save');
  }
  restore(): void {
    this.calls.push('restore');
  }
  translate(): void {
    this.calls.push('translate');
  }
  scale(): void {
    this.calls.push('scale');
  }
  fillText(): void {
    this.calls.push('fillText');
  }
  measureText(text: string): { width: number } {
    return { width: text.length * 6 };
  }
  createLinearGradient(): { addColorStop(): void } {
    return { addColorStop: () => undefined };
  }
}

describe('DOM 上下文适配', () => {
  it('颜色写入会转发回 DOM 上下文', () => {
    const dom = new FakeDomContext();
    const ctx = adaptDomCanvas2D(dom as unknown as CanvasRenderingContext2D);
    ctx.fillStyle = '#c98a3c';
    ctx.strokeStyle = '#f0c078';
    assert.equal(dom.fillStyle, '#c98a3c');
    assert.equal(dom.strokeStyle, '#f0c078');
  });

  it('DOM 里的渐变会被折成字符串色值', () => {
    const dom = new FakeDomContext();
    dom.fillStyle = { gradient: true };
    const ctx = adaptDomCanvas2D(dom as unknown as CanvasRenderingContext2D);
    assert.equal(ctx.fillStyle, '#000000');
  });

  it('线宽 / 透明度 / 字体 / 对齐方式都能转发', () => {
    const dom = new FakeDomContext();
    const ctx = adaptDomCanvas2D(dom as unknown as CanvasRenderingContext2D);
    ctx.lineWidth = 2;
    ctx.globalAlpha = 0.5;
    ctx.font = '12px sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    assert.equal(dom.lineWidth, 2);
    assert.equal(dom.globalAlpha, 0.5);
    assert.equal(dom.font, '12px sans-serif');
    assert.equal(dom.textAlign, 'center');
    assert.equal(dom.textBaseline, 'middle');
  });

  it('绘制方法都转发到 DOM 上下文', () => {
    const dom = new FakeDomContext();
    const ctx = adaptDomCanvas2D(dom as unknown as CanvasRenderingContext2D);
    ctx.save();
    ctx.clearRect(0, 0, 10, 10);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(1, 1);
    ctx.arc(0, 0, 1, 0, Math.PI);
    ctx.closePath();
    ctx.fill();
    ctx.stroke();
    ctx.fillRect(0, 0, 1, 1);
    ctx.fillText('字', 1, 2);
    ctx.restore();
    assert.deepEqual(dom.calls, [
      'save',
      'clearRect',
      'beginPath',
      'moveTo',
      'lineTo',
      'arc',
      'closePath',
      'fill',
      'stroke',
      'fillRect',
      'fillText',
      'restore',
    ]);
  });

  it('measureText 返回宽度', () => {
    const dom = new FakeDomContext();
    const ctx = adaptDomCanvas2D(dom as unknown as CanvasRenderingContext2D);
    assert.equal(ctx.measureText('abc').width, 18);
  });
});

describe('DOM 画布包装', () => {
  it('宽高透传画布', () => {
    const canvas = {
      width: 375,
      height: 667,
      getContext: (id: string) => (id === '2d' ? new FakeDomContext() : null),
    } as unknown as HTMLCanvasElement;
    const wrapped = createDomHudCanvas(canvas);
    assert.equal(wrapped.width, 375);
    assert.equal(wrapped.height, 667);
    assert.notEqual(wrapped.getContext('2d'), null);
  });

  it('非 2D 上下文返回 null', () => {
    const canvas = {
      width: 1,
      height: 1,
      getContext: () => null,
    } as unknown as HTMLCanvasElement;
    assert.equal(createDomHudCanvas(canvas).getContext('2d'), null);
  });
});
