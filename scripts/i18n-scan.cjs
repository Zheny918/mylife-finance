/**
 * 抽取所有需要翻译的 msgid（填 en.json / 漏译检查共用）
 *
 *   node scripts/i18n-scan.cjs            # 统计 + 缺译清单（缺就退出码 1）
 *   node scripts/i18n-scan.cjs --json     # 输出缺译项的 JSON 骨架
 *
 * 规则必须和 src/i18n.js / src/vendor/i18n.js 保持一致，否则会出现
 * 「扫描通过但页面还有中文」的假绿灯：
 *   - 静态壳：文本节点整段等于词条才替换；placeholder/title/aria-label/alt 同理
 *   - 脚本体：连续中文片段（≥2 字）作为词条
 *   - T('...') 手动调用：显式词条
 */
const fs = require('node:fs');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const LOCALES = path.join(ROOT, 'src', 'locales');
const CJK = /[\u4e00-\u9fa5]/;
const RUN_RE = /[\u4e00-\u9fa5][\u4e00-\u9fa5，。、：；！？（）「」《》…—]*/g;

const TEMPLATES = ['workbench', 'admin', 'account', 'login', 'dashboard']
  .map((n) => path.join(ROOT, 'src', n + '-template.html'));

const i18n = require(path.join(ROOT, 'src', 'i18n.js'));

function collectTemplate(file) {
  const src = fs.readFileSync(file, 'utf8');
  const keys = new Set();
  const skip = /<script\s+id="mylf-i18n"[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi;

  // 1) 静态壳（不含 script）
  let last = 0;
  const chunks = [];
  for (const m of src.matchAll(skip)) {
    chunks.push(src.slice(last, m.index));
    last = m.index + m[0].length;
  }
  chunks.push(src.slice(last));
  for (const chunk of chunks) {
    const outside = chunk.replace(/<script\b[^>]*>[\s\S]*?<\/script>/gi, '');
    for (const m of outside.matchAll(/>([^<>]+)</g)) {
      const k = i18n.collapse(m[1]);
      if (k && CJK.test(k)) keys.add(k);
    }
    for (const m of outside.matchAll(/\b(?:placeholder|title|aria-label|alt)="([^"]*)"/g)) {
      if (m[1] && CJK.test(m[1])) keys.add(i18n.collapse(m[1]));
    }
  }

  // 2) 脚本体：与运行时同一套边界规则（src/i18n.js）
  for (const m of src.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)) {
    const body = m[1];
    if (/^\s*\{\{I18N\}\}\s*$/.test(body)) continue;
    i18n.collectScriptKeys(body, keys);

  }

  // 3) T('...') 显式调用（拼接句手工改写后的词条）
  for (const m of src.matchAll(/\bT\(\s*(['"])((?:\\.|(?!\1)[^\\])*?)\1/g)) {
    if (CJK.test(m[2])) keys.add(m[2]);
  }
  return keys;
}

const all = new Set();
for (const f of TEMPLATES) collectTemplate(f).forEach((k) => all.add(k));

// 服务端代码里的 i18n.t('...')
const SERVER_FILES = [
  'src/tools.js', 'src/webapp.js', 'src/api.js', 'src/accounts.js',
  'src/importers.js', 'src/cli.js', 'src/dashboard.js', 'server-http.js',
];
// 源码里的字面量带转义（'\n' 是两个字符），运行时是真换行 —— 不复原就会多出一条假词条
const unescape = (s) => s.replace(/\\(.)/g, (m, c) => (c === 'n' ? '\n' : c === 't' ? '\t' : c === 'r' ? '\r' : c));
for (const rel of SERVER_FILES) {
  const src = fs.readFileSync(path.join(ROOT, rel), 'utf8');
  for (const m of src.matchAll(/\bi18n\.t\(\s*(['"])((?:\\.|(?!\1)[^\\])*?)\1/g)) {
    if (CJK.test(m[2])) all.add(unescape(m[2]));
  }
}

let en = {};
try {
  en = JSON.parse(fs.readFileSync(path.join(LOCALES, 'en.json'), 'utf8'));
} catch { en = {}; }

const missing = [...all].filter((k) => en[k] === undefined).sort();

if (process.argv.includes('--json')) {
  const out = {};
  missing.forEach((k) => { out[k] = ''; });
  console.log(JSON.stringify(out, null, 2));
} else {
  console.log('msgid 合计', all.size, '| 已译', all.size - missing.length, '| 缺', missing.length);
  if (missing.length) {
    console.log('\n--- 缺译清单 ---');
    missing.forEach((k) => console.log('  ' + k));
  }
  process.exitCode = missing.length ? 1 : 0;
}
