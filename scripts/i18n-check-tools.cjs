// 工具面英文化检查：MCP 的 tools/list 里每一条 description 与每个属性的 description
// 都必须有英文译文，且结构（name/type/enum/required）跨语言完全一致。
//
// 纯 node，零依赖；缺译或结构漂移即退出码 1。
// 用法：node scripts/i18n-check-tools.cjs [--json]
//
// 注：src/tools.js 会顺便 require ./db（SQLite），这里把数据目录指到一个临时目录，
//     不改动任何真实数据；只是为了拿到 list 里的静态文案。
'use strict';
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

process.env.MYLF_DATA_DIR = process.env.MYLF_DATA_DIR || path.join(os.tmpdir(), 'mylf-i18n-check-tools');
process.env.MYLF_I18N_WARN = '0';
process.env.MYLF_I18N_STRICT = '0';

const root = path.join(__dirname, '..');
const i18n = require(path.join(root, 'src', 'i18n.js'));
const tools = require(path.join(root, 'src', 'tools.js'));

const en = i18n.dict('en');
const zhList = tools.list;
const enList = tools.listFor('en');

const missing = new Set();
function collect(text) {
  if (typeof text !== 'string' || !/[\u4e00-\u9fa5]/.test(text)) return;
  if (en[text] === undefined) missing.add(text);
}

for (const tool of zhList) {
  collect(tool.description);
  const props = (tool.inputSchema && tool.inputSchema.properties) || {};
  for (const k of Object.keys(props)) {
    if (props[k]) collect(props[k].description);
  }
}

// 结构一致性：英文清单必须与中文清单同名、同序、同 schema 骨架
const struct = [];
if (enList.length !== zhList.length) struct.push('工具数量不一致：' + zhList.length + ' vs ' + enList.length);
for (let i = 0; i < Math.min(zhList.length, enList.length); i++) {
  const a = zhList[i];
  const b = enList[i];
  if (a.name !== b.name) struct.push('第 ' + (i + 1) + ' 个工具名不一致：' + a.name + ' vs ' + b.name);
  const ka = JSON.stringify(Object.keys(a.inputSchema || {}));
  const kb = JSON.stringify(Object.keys(b.inputSchema || {}));
  if (ka !== kb) struct.push(a.name + ' 的 inputSchema 顶层键不一致：' + ka + ' vs ' + kb);
  const reqA = JSON.stringify((a.inputSchema && a.inputSchema.required) || []);
  const reqB = JSON.stringify((b.inputSchema && b.inputSchema.required) || []);
  if (reqA !== reqB) struct.push(a.name + ' 的 required 不一致：' + reqA + ' vs ' + reqB);
  const pa = (a.inputSchema && a.inputSchema.properties) || {};
  const pb = (b.inputSchema && b.inputSchema.properties) || {};
  if (JSON.stringify(Object.keys(pa)) !== JSON.stringify(Object.keys(pb))) {
    struct.push(a.name + ' 的属性键不一致');
    continue;
  }
  for (const k of Object.keys(pa)) {
    const ta = JSON.stringify(pa[k] && pa[k].type);
    const tb = JSON.stringify(pb[k] && pb[k].type);
    if (ta !== tb) struct.push(a.name + '.' + k + ' 的 type 不一致：' + ta + ' vs ' + tb);
    const ea = JSON.stringify(pa[k] && pa[k].enum);
    const eb = JSON.stringify(pb[k] && pb[k].enum);
    if (ea !== eb) struct.push(a.name + '.' + k + ' 的 enum 不一致：' + ea + ' vs ' + eb);
  }
  // 英文清单里不允许残留中文（除非它就是同一个 msgid 未译，已由 missing 报告）
  const flat = JSON.stringify(b);
  const cjk = flat.match(/[\u4e00-\u9fa5]/g);
  if (cjk) struct.push(b.name + ' 的英文描述仍含中文 ' + cjk.length + ' 处');
}

const asJson = process.argv.includes('--json');
const okAll = missing.size === 0 && struct.length === 0;

if (asJson) {
  console.log(JSON.stringify({ tools: zhList.length, missing: [...missing], struct }, null, 2));
} else {
  if (missing.size) {
    console.log('缺译 ' + missing.size + ' 条：');
    for (const s of missing) console.log('  - ' + JSON.stringify(s));
  }
  if (struct.length) {
    console.log('结构/一致性 ' + struct.length + ' 条问题：');
    for (const s of struct) console.log('  - ' + s);
  }
  if (okAll) console.log('工具面：' + zhList.length + ' 个工具的描述全部有英文译文，且结构跨语言一致 ✓');
}

process.exit(okAll ? 0 : 1);
