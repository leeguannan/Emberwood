/**
 * 营地场景的**社交入口接线**测试（node:test）。
 *
 * 这里不碰真实 WebGL：用**假渲染器 + 假 2D 上下文**把场景跑起来，
 * 验证这条链路：上层注入社交来源 → 场景每帧读一次 → 点社交入口抛回调。
 *
 * 纯逻辑（布局、命中、绘制）在 `campfire/campHud.test.ts` 里测；
 * 这里只测「场景有没有把社交入口接对」。
 */

import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import * as THREE from 'three';

import { createCampfireScene } from './CampfireScene.ts';
import { computeCampHudLayout } from './campfire/campHud.ts';
import { CAMPFIRE_CAMERA } from './config.ts';
import { isWithinFraming, resolveCampfireCameraFraming } from './cameraFraming.ts';
import type { CampHudCanvas, CampHudCanvas2D, CampSocialAction, CampSocialHudState } from './types.ts';

/* -------------------------------------------------------------------------- */
/* 假环境                                                                        */
/* -------------------------------------------------------------------------- */

/** HUD 视口：竖屏手机尺寸。 */
const VIEWPORT_WIDTH = 390;
const VIEWPORT_HEIGHT = 844;

/** 假 DOM 文档：OrbitControls 只需要 add / removeEventListener。 */
const fakeDocument = {
  addEventListener(): void {},
  removeEventListener(): void {},
  pointerLockElement: null,
};

/** 假画布元素：OrbitControls 与射线拾取用到的最小接口。 */
function createFakeElement(width: number, height: number) {
  return {
    style: {} as Record<string, string>,
    ownerDocument: fakeDocument,
    width,
    height,
    clientWidth: width,
    clientHeight: height,
    addEventListener(): void {},
    removeEventListener(): void {},
    getRootNode(): unknown {
      return null;
    },
    setPointerCapture(): void {},
    releasePointerCapture(): void {},
    getBoundingClientRect() {
      return { left: 0, top: 0, right: width, bottom: height, width, height, x: 0, y: 0 };
    },
  };
}

/** 假渲染器：只提供场景构造与每帧渲染真正用到的那几个方法。 */
function createFakeRenderer(width: number, height: number): THREE.WebGLRenderer {
  const renderer = {
    domElement: createFakeElement(width, height),
    shadowMap: { enabled: false, type: 0 },
    setPixelRatio(): void {},
    setSize(): void {},
    render(): void {},
    dispose(): void {},
    toneMapping: 0,
    toneMappingExposure: 1,
    outputColorSpace: '',
  };
  return renderer as unknown as THREE.WebGLRenderer;
}

/** 假 2D 上下文：记下画过的文案，方便断言社交入口确实画出来了。 */
function createFakeHudContext(): { ctx: CampHudCanvas2D; texts: string[] } {
  const texts: string[] = [];
  const ctx: CampHudCanvas2D = {
    fillStyle: '',
    strokeStyle: '',
    lineWidth: 1,
    globalAlpha: 1,
    font: '',
    textAlign: 'left',
    textBaseline: 'top',
    clearRect(): void {},
    fillRect(): void {},
    beginPath(): void {},
    closePath(): void {},
    moveTo(): void {},
    lineTo(): void {},
    arc(): void {},
    fill(): void {},
    stroke(): void {},
    save(): void {},
    restore(): void {},
    fillText(text: string): void {
      texts.push(text);
    },
    measureText(text: string): { readonly width: number } {
      return { width: text.length * 6 };
    },
    createLinearGradient(): { addColorStop(offset: number, color: string): void } {
      return { addColorStop(): void {} };
    },
  };
  return { ctx, texts };
}

/** 假 HUD 画布（微信小游戏路径：宿主传入 `wx.createCanvas()` 的结果）。 */
function createFakeHudCanvas(): { canvas: CampHudCanvas; texts: string[] } {
  const { ctx, texts } = createFakeHudContext();
  const canvas = {
    width: VIEWPORT_WIDTH,
    height: VIEWPORT_HEIGHT,
    getContext(): CampHudCanvas2D | null {
      return ctx;
    },
  };
  return { canvas: canvas as unknown as CampHudCanvas, texts };
}

/** 三颗入口齐全的社交状态。 */
function makeSocialState(): CampSocialHudState {
  return {
    rank: { action: 'openRank', label: '好友守夜榜', enabled: true, accent: 'warm' },
    share: { action: 'shareCard', label: '分享名片', enabled: true, accent: 'calm' },
    ad: { action: 'watchAd', label: '看视频领松脂', enabled: true, accent: 'warm' },
  };
}

/* -------------------------------------------------------------------------- */
/* 竖屏取景                                                                      */
/* -------------------------------------------------------------------------- */

/** 营地关键物件的锚点（世界坐标）：数值来自真实几何的包围盒实测。 */
const CAMP_ANCHORS: { readonly name: string; readonly point: { x: number; y: number; z: number } }[] =
  [
    { name: '火塘', point: { x: 0, y: 0.3, z: 0 } },
    { name: '备柴垛', point: { x: -2.62, y: 0.58, z: -2.18 } },
    { name: '篝火木屋', point: { x: -3.074, y: 1.2, z: -4.293 } },
    { name: '右侧吊壶', point: { x: 1.4993, y: 1.0763, z: -0.8094 } },
  ];

/** 横屏视口（16:9）。 */
const LANDSCAPE_WIDTH = 1440;
const LANDSCAPE_HEIGHT = 810;

describe('CampfireScene 竖屏取景', () => {
  it('390×844：相机切到竖屏取景，四组关键物件全部入画', () => {
    const scene = createCampfireScene({
      renderer: createFakeRenderer(VIEWPORT_WIDTH, VIEWPORT_HEIGHT),
      enableHud: false,
    });

    try {
      scene.resize(VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
      const framing = resolveCampfireCameraFraming(VIEWPORT_WIDTH / VIEWPORT_HEIGHT);

      assert.equal(scene.camera.fov, framing.fov, '视场角应切到竖屏值');
      assert.ok(
        Math.abs(scene.camera.position.x - framing.position.x) < 1e-6 &&
          Math.abs(scene.camera.position.y - framing.position.y) < 1e-6 &&
          Math.abs(scene.camera.position.z - framing.position.z) < 1e-6,
        '相机位置应与竖屏取景一致',
      );

      // 相机朝向 = 注视点（说明 controls.target 也已同步）。
      const forward = new THREE.Vector3();
      scene.camera.getWorldDirection(forward);
      const expected = new THREE.Vector3(
        framing.target.x - framing.position.x,
        framing.target.y - framing.position.y,
        framing.target.z - framing.position.z,
      ).normalize();
      assert.ok(forward.distanceTo(expected) < 1e-6, '相机应当朝向竖屏取景的注视点');

      for (const anchor of CAMP_ANCHORS) {
        assert.equal(
          isWithinFraming(framing, VIEWPORT_WIDTH / VIEWPORT_HEIGHT, anchor.point),
          true,
          `${anchor.name} 在 390×844 竖屏下应当入画`,
        );
      }
    } finally {
      scene.dispose();
    }
  });

  it('横屏 16:9：相机保持基准机位（回归保护）', () => {
    const scene = createCampfireScene({
      renderer: createFakeRenderer(LANDSCAPE_WIDTH, LANDSCAPE_HEIGHT),
      enableHud: false,
    });

    try {
      scene.resize(LANDSCAPE_WIDTH, LANDSCAPE_HEIGHT);
      assert.equal(scene.camera.fov, CAMPFIRE_CAMERA.fov, '横屏视场角应保持原值');
      assert.ok(
        Math.abs(scene.camera.position.x - CAMPFIRE_CAMERA.position.x) < 1e-6 &&
          Math.abs(scene.camera.position.y - CAMPFIRE_CAMERA.position.y) < 1e-6 &&
          Math.abs(scene.camera.position.z - CAMPFIRE_CAMERA.position.z) < 1e-6,
        '横屏相机位置应与原值一致',
      );
    } finally {
      scene.dispose();
    }
  });

  it('用户手动 orbit 之后，resize 不再把机位拉回程序化取景', () => {
    const scene = createCampfireScene({
      renderer: createFakeRenderer(VIEWPORT_WIDTH, VIEWPORT_HEIGHT),
      enableHud: false,
    });

    try {
      scene.resize(VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
      const framing = resolveCampfireCameraFraming(VIEWPORT_WIDTH / VIEWPORT_HEIGHT);

      // 模拟一次真实拖拽：OrbitControls 的 'start' 事件只在指针 / 滚轮输入时派发。
      const controls = (
        scene as unknown as { controls: { dispatchEvent(event: { type: string }): void } }
      ).controls;
      controls.dispatchEvent({ type: 'start' });

      // 用户自己挪动了机位。
      scene.camera.position.set(1, 3, 5);

      // 视口变成横屏：不该再被拉回。
      scene.resize(LANDSCAPE_WIDTH, LANDSCAPE_HEIGHT);
      assert.ok(
        Math.abs(scene.camera.position.x - 1) < 1e-6 &&
          Math.abs(scene.camera.position.y - 3) < 1e-6 &&
          Math.abs(scene.camera.position.z - 5) < 1e-6,
        '用户摆好的机位不应被 resize 拉回',
      );
      assert.equal(scene.camera.fov, framing.fov, '用户 orbit 后不应再改写视场角');
    } finally {
      scene.dispose();
    }
  });
});

/* -------------------------------------------------------------------------- */
/* 用例                                                                          */
/* -------------------------------------------------------------------------- */

describe('CampfireScene 社交入口', () => {
  it('注入社交来源后，点社交按钮会抛对应回调', () => {
    const { canvas, texts } = createFakeHudCanvas();
    const fired: CampSocialAction[] = [];
    const scene = createCampfireScene({
      renderer: createFakeRenderer(VIEWPORT_WIDTH, VIEWPORT_HEIGHT),
      hudCanvas: canvas,
      enableHud: false,
      social: { getSocialHud: () => makeSocialState() },
      onSocialAction: (action) => {
        fired.push(action);
      },
    });

    try {
      scene.resize(VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
      scene.update(0.016);

      // 社交入口确实画出来了。
      const all = texts.join('\n');
      assert.ok(all.includes('好友守夜榜'), `社交文案缺失：${all}`);

      // 用同一套布局算出社交按钮的位置（场景与布局共用同一坐标系）。
      const layout = computeCampHudLayout(
        { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT, safeTop: 0 },
        makeSocialState(),
      );
      assert.equal(layout.socialButtons.length, 3);

      for (const button of layout.socialButtons) {
        const x = button.rect.x + button.rect.width / 2;
        const y = button.rect.y + button.rect.height / 2;
        const handled = scene.handlePointerDown(x, y);
        assert.equal(handled, true, `点社交入口 ${button.action} 应当被处理`);
      }

      assert.deepEqual(fired, ['openRank', 'shareCard', 'watchAd']);
    } finally {
      scene.dispose();
    }
  });

  it('不传社交来源时，点同一坐标不会触发回调', () => {
    const { canvas } = createFakeHudCanvas();
    const fired: CampSocialAction[] = [];
    const scene = createCampfireScene({
      renderer: createFakeRenderer(VIEWPORT_WIDTH, VIEWPORT_HEIGHT),
      hudCanvas: canvas,
      enableHud: false,
      onSocialAction: (action) => {
        fired.push(action);
      },
    });

    try {
      scene.resize(VIEWPORT_WIDTH, VIEWPORT_HEIGHT);
      scene.update(0.016);

      const layout = computeCampHudLayout(
        { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT, safeTop: 0 },
        makeSocialState(),
      );
      const first = layout.socialButtons[0];
      assert.ok(first !== undefined);
      const x = first.rect.x + first.rect.width / 2;
      const y = first.rect.y + first.rect.height / 2;

      scene.handlePointerDown(x, y);
      assert.deepEqual(fired, [], '没有社交来源就不该有社交回调');
    } finally {
      scene.dispose();
    }
  });

  it('社交来源每帧都读：入口可以随火势实时出现 / 消失', () => {
    const { canvas, texts } = createFakeHudCanvas();
    let visible = false;
    const fired: CampSocialAction[] = [];
    const scene = createCampfireScene({
      renderer: createFakeRenderer(VIEWPORT_WIDTH, VIEWPORT_HEIGHT),
      hudCanvas: canvas,
      enableHud: false,
      social: {
        getSocialHud: () =>
          visible
            ? {
                ad: { action: 'watchAd', label: '看视频领松脂', enabled: true, accent: 'warm' },
              }
            : null,
      },
      onSocialAction: (action) => {
        fired.push(action);
      },
    });

    try {
      scene.resize(VIEWPORT_WIDTH, VIEWPORT_HEIGHT);

      // 第一帧：没有入口 → 不画、点不到。
      scene.update(0.016);
      assert.ok(!texts.join('\n').includes('看视频领松脂'), '没入口时不该画出来');

      const layout = computeCampHudLayout(
        { width: VIEWPORT_WIDTH, height: VIEWPORT_HEIGHT, safeTop: 0 },
        { ad: { action: 'watchAd', label: '看视频领松脂', enabled: true, accent: 'warm' } },
      );
      const ad = layout.socialButtons[0];
      assert.ok(ad !== undefined);
      const x = ad.rect.x + ad.rect.width / 2;
      const y = ad.rect.y + ad.rect.height / 2;
      scene.handlePointerDown(x, y);
      assert.deepEqual(fired, [], '入口还没出现时点不到');

      // 第二帧：入口出现 → 画出来、点得到。
      visible = true;
      scene.update(0.016);
      assert.ok(texts.join('\n').includes('看视频领松脂'), '入口出现后应当画出来');
      scene.handlePointerDown(x, y);
      assert.deepEqual(fired, ['watchAd']);
    } finally {
      scene.dispose();
    }
  });
});
