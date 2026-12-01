'use strict';
/*
 * 版本号的唯一来源 = 根 package.json
 *
 * 为什么单独一个文件：`serverInfo.version` 以前在两个入口里各写死了一个 '1.0.0'，
 * 发到 1.3.0 还报 1.0.0 —— 客户端看到的就是错版本。发版只该改 package.json 一处。
 *
 * 路径：仓库里是 <root>/src/version.js → ../package.json；
 *      镜像里是 /app/src/version.js → /app/package.json（application layer 就摊在 /app）。
 *      两处相对位置一致，所以同一个 `../package.json` 都成立。
 *
 * 读失败时**不抛**：拿不到版本号是小事，不能因此让服务起不来（打成占位 + 一行告警）。
 */
let version = '0.0.0';
try {
  const pkg = require('../package.json');
  if (pkg && typeof pkg.version === 'string' && pkg.version) version = pkg.version;
} catch (e) {
  console.error('[version] 读取 package.json 失败，serverInfo.version 退化为 0.0.0：' + (e && e.message));
}

module.exports = { version };
