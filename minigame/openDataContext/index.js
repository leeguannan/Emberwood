/**
 * 燃薪 · Emberwood —— 开放数据域（好友守夜榜）子域入口。
 * 复用主仓 src/wechat/openDataDomain.ts 的实现：拉好友的 ranxin_best_sec / ranxin_splits，画到共享画布。
 *
 * 微信官方规定（见开发者工具文档「开放数据域」）：
 *   「开放数据域是一个封闭、独立的 JavaScript 作用域」，
 *   「主域和开放数据域中的代码不能相互 require」。
 * 换句话说，真机上不能从本文件 require 主域的 `../dist/wechat/openDataDomain.js`。
 * 因此构建脚本会把**同一份编译产物**同步到本目录下的 `wechatlib/`
 * （子包内部互相引用不受隔离限制），这里先试主域产物、失败再回退到子包内的副本，
 * 两条路径指向的都是同一份 src/wechat 编译结果。
 */
let createOpenDataDomain;
try {
  // 开发者工具等宽松环境下这条路径可直接解析到主域编译产物。
  ({ createOpenDataDomain } = require('../dist/wechat/openDataDomain.js'));
} catch (error) {
  // 真机上主域文件不可见，改用开放数据域子包内部的同源副本。
  ({ createOpenDataDomain } = require('./wechatlib/openDataDomain.js'));
}

createOpenDataDomain({ api: wx });
