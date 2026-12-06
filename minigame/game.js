/**
 * 燃薪 · Emberwood —— 微信小游戏主域启动入口。
 * 主屏 Canvas 由 wx.createCanvas() 创建；音频的 onHide/onShow 管控在 bootWechatApp 内部绑定。
 */
const { bootWechatApp } = require('./dist/app/wechatBoot.js');

bootWechatApp();
