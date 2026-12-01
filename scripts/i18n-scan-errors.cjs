// 错误消息 msgid 扫描：从 src/*.js 与入口文件里抽出 err('...') / i18n.t('...') / msg(req, url, '...')
// 的中文 msgid，与 en.json 比对，报缺译。
//
// 纯 node，零依赖；缺译即退出码 1。用法：
//   node scripts/i18n-scan-errors.cjs           # 人读
//   node scripts/i18n-scan-errors.cjs --json    # 机器读（缺译骨架）
//
// 两个坑（踩过，别再回去）：
//   1. 必须整文件扫描，不能逐行扫 —— `i18n.t(\n  '很长的词条', ...)` 这种跨行调用逐行扫会漏；
//   2. 源码里的 '\n' 是**两个字符**，运行时是真换行，必须把转义复原，否则字典里会多出一条
//      「…targetnn· Octop…」这种假词条，而真正的键永远查不到。
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const i18n = require(path.join(root, 'src', 'i18n.js'));

const CJK = /[\u4e00-\u9fa5]/;
// err('...') / i18n.t('...') —— msgid 在第 1 个参数
const CALL_RE = /\b(?:err|i18n\.t)\(\s*'((?:[^'\\]|\\.)*)'/g;
// msg(req, url, '...') —— webapp.js 的便捷封装，msgid 在第 3 个参数
const MSG_RE = /\bmsg\(\s*req,\s*url,\s*'((?:[^'\\]|\\.)*)'/g;

const unescape = (s) => s.replace(/\\(.)/g, (m, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c));

const targets = fs
  .readdirSync(path.join(root, 'src'))
  .filter((f) => f.endsWith('.js') && f !== 'i18n.js')
  .map((f) => path.join(root, 'src', f));
// 入口文件也有面向前端的文案（401/403 提示、/info 自述）
for (const f of ['server-http.js', 'server.js', 'workbench.js']) {
  const p = path.join(root, f);
  if (fs.existsSync(p)) targets.push(p);
}

const found = new Map(); // msgid -> ['文件:行号']
for (const file of targets) {
  const name = path.relative(root, file).replace(/\\/g, '/');
  const src = fs.readFileSync(file, 'utf8');
  const lineAt = (idx) => src.slice(0, idx).split('\n').length;
  for (const re of [CALL_RE, MSG_RE]) {
    for (const m of src.matchAll(re)) {
      const msgid = unescape(m[1]);
      if (!CJK.test(msgid)) continue;
      if (!found.has(msgid)) found.set(msgid, []);
      found.get(msgid).push(name + ':' + lineAt(m.index));
    }
  }
}

const en = i18n.dict('en');
const missing = [...found.keys()].filter((k) => en[k] === undefined);

if (process.argv.includes('--json')) {
  console.log(JSON.stringify(missing, null, 2));
} else {
  console.log('错误消息 msgid 共 ' + found.size + ' 条 | 已译 ' + (found.size - missing.length) + ' | 缺 ' + missing.length);
  if (missing.length) {
    console.log('\n--- 缺译清单 ---');
    for (const k of missing) console.log('  ' + JSON.stringify(k) + '   @ ' + found.get(k).join(', '));
  }
}

process.exit(missing.length ? 1 : 0);
