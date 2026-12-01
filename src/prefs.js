'use strict';
/*
 * 每个用户的「默认语言」。
 *
 * 为什么要有它：语言有两个层次，缺一个就说不清 ——
 *   · **默认**（这里）：跟账号走，换设备 / 换浏览器 / 换容器都还是它。
 *     来源是 MCP 连接器地址上的 `?lang=en`（一次配置），或工作台地址栏 `?lang=en`。
 *   · **临时**（Cookie `mylf_lang`）：只影响当前浏览器，界面上的 ZH / EN 按钮写它。
 * 解析顺序见 src/i18n.js 顶部注释；调度在 src/webapp.js 的 resolveLang()。
 *
 * 存哪：不放 users.json（那是凭据，read-modify-write 整体覆盖，高频写会放大丢数据的面），
 *       单开一张 user_prefs 表，和 usage.json 相同的取舍。
 * 删用户：purgeUserData 里一并清掉（见 src/db.js）。
 */
const { db } = require('./db');
const i18n = require('./i18n');

/** 取该用户的默认语言；没设过或值不认识返回 null（交给上层继续兜底） */
function getLang(userId) {
  if (!userId) return null;
  try {
    const row = db.prepare('SELECT lang FROM user_prefs WHERE user_id = ?').get(String(userId));
    return row ? i18n.normalize(row.lang) : null;
  } catch {
    return null;
  }
}

/** 写默认语言；写不进去也不能影响请求（返回 null 表示没写成） */
function setLang(userId, lang) {
  const l = i18n.normalize(lang);
  if (!userId || !l) return null;
  try {
    db.prepare(
      `INSERT INTO user_prefs (user_id, lang, updated_at) VALUES (?, ?, datetime('now'))
       ON CONFLICT(user_id) DO UPDATE SET lang = excluded.lang, updated_at = excluded.updated_at`
    ).run(String(userId), l);
    return l;
  } catch {
    return null;
  }
}

/**
 * 一次请求的最终语言。
 *
 *   seen 来自 i18n.fromRequestEx：地址栏 `?lang=` 与浏览器 Cookie 都算「用户当下的明确选择」，
 *   它们压住账号默认；只有这两者都没有时，才轮到 user_prefs 兜底。
 *
 * @param {{lang:string, source:string}} seen
 * @param {string} [userId] 已认证用户；未登录传 null
 */
function resolve(seen, userId) {
  if (seen.source === 'query' || seen.source === 'cookie') return seen.lang;
  return getLang(userId) || seen.lang;
}

module.exports = { getLang, setLang, resolve };
