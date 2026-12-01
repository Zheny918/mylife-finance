/**
 * 英文渲染残留检查：把 5 个模板按 en 渲染一遍，看还有哪些中文没被翻译。
 *
 *   node scripts/i18n-check.cjs
 *
 * 判定：
 *   - 跳过 <script id="mylf-i18n"> 里的词典本身（键本来就是中文）
 *   - 跳过注释（/* *\/、//、<!-- -->）：注释是给维护者看的，不翻
 *   - 跳过 T('...') 的词条参数：那是 msgid，不是用户可见文本
 * 剩下的每一行都是「英文界面上真会露出中文」的地方，必须为 0。
 */
const path = require('node:path');
const fs = require('node:fs');
const i18n = require(path.join(__dirname, '..', 'src', 'i18n.js'));

const TEMPLATES = ['workbench', 'login', 'account', 'admin', 'dashboard'];
const CJK = /[\u4e00-\u9fa5]/;
// 允许残留的品牌/技术名词（真要加就写在这里，并说明为什么）
const ALLOW = [
  'MyLife',
];

function stripNoise(src) {
  return src
    .replace(/<script\s+id="mylf-i18n"[\s\S]*?<\/script>/g, '')
    .replace(/\/\*[\s\S]*?\*\//g, '')          // 块注释
    .replace(/(^|\s)\/\/[^\n]*/g, '$1')        // 行注释（前面必须有空白的 //，避免误伤 URL）
    .replace(/<!--[\s\S]*?-->/g, '')
    // T('…') / T("…") 的词条参数
    .replace(/\bT\(\s*'(?:[^'\\]|\\.)*'/g, 'T(')
    .replace(/\bT\(\s*"(?:[^"\\]|\\.)*"/g, 'T(');
}

let bad = 0;
for (const name of TEMPLATES) {
  const out = i18n.renderHtml(path.join(__dirname, '..', 'src', name + '-template.html'), 'en');
  if (out === null) {
    console.log('✗ 模板缺失：' + name);
    bad++;
    continue;
  }
  const lines = stripNoise(out).split('\n');
  const hits = [];
  lines.forEach((line, i) => {
    if (!CJK.test(line)) return;
    let text = line;
    for (const ok of ALLOW) text = text.split(ok).join('');
    if (!CJK.test(text)) return;
    hits.push('  ' + (i + 1) + ': ' + line.trim().replace(/\s+/g, ' ').slice(0, 120));
  });
  console.log((hits.length ? '✗ ' : '✓ ') + name + '：残留 ' + hits.length + ' 行');
  hits.forEach((h) => console.log(h));
  bad += hits.length;
}
console.log('---');
console.log(bad === 0 ? '英文渲染无残留中文 ✓' : '合计残留 ' + bad + ' 行');
process.exitCode = bad === 0 ? 0 : 1;
