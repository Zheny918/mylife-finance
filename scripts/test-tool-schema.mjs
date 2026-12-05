#!/usr/bin/env node
/*
 * 工具 schema 漂移门禁（1.3.2 新增）
 *
 *   node scripts/test-tool-schema.mjs
 *
 * 为什么需要它：MCP 客户端（Octop / WorkBuddy）是按 `tools/list` 返回的 `inputSchema`
 * 决定传什么字段的。handler 里认、schema 里没声明的字段，会被这类客户端**直接剥掉**，
 * 服务端根本收不到 —— 表现就是「调了没反应 / 改了没生效」，而服务端日志一切正常。
 * 1.3.1 的 tx_update 缺 `time` 就是这样：handler 早就在读 args.time，schema 里没有，
 * 于是「改时刻」在真实客户端里一直不生效（P0-2）。
 *
 * 检查两个方向：
 *   A. handler 读 `args.X`，schema 没声明 X   → **失败**（客户端传不过来，功能静默失效）
 *   B. schema 声明了 X，handler 从不读 X      → 仅告警（可能是留给 helper 消费，也可能纯冗余）
 *
 * A 类的白名单只放两类：服务端注入的字段、helper 统一消费的字段。加白名单必须写清理由，
 * 否则这道门禁就退化成摆设。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SRC = path.join(ROOT, 'src', 'tools.js');
const text = fs.readFileSync(SRC, 'utf8');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra) => {
  if (cond) {
    pass++;
    console.log('  ✓ ' + name + (extra ? '  ' + extra : ''));
  } else {
    fail++;
    console.log('  ✗ ' + name + (extra ? '  → ' + extra : ''));
  }
};

/** 从 `{` 的位置做花括号配对，返回配对的 `}` 下标（跳过字符串/模板/注释/正则里的括号） */
function matchBrace(src, open) {
  let depth = 0;
  for (let i = open; i < src.length; i++) {
    const c = src[i];
    if (c === '/' && src[i + 1] === '/') { const nl = src.indexOf('\n', i); i = nl < 0 ? src.length : nl; continue; }
    if (c === '/' && src[i + 1] === '*') { const end = src.indexOf('*/', i + 2); i = end < 0 ? src.length : end + 1; continue; }
    if (c === "'" || c === '"' || c === '`') {
      const q = c;
      for (let j = i + 1; j < src.length; j++) {
        if (src[j] === '\\') { j++; continue; }
        if (src[j] === q) { i = j; break; }
      }
      continue;
    }
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) return i; }
  }
  return -1;
}

/** 收集所有顶层 `function name(...) { ... }` 的函数体起始/结束位置 */
const FUNCS = new Map();
{
  const re = /^function\s+([A-Za-z_$][\w$]*)\s*\(/gm;
  let m;
  while ((m = re.exec(text))) {
    const brace = text.indexOf('{', m.index);
    if (brace < 0) continue;
    const end = matchBrace(text, brace);
    if (end < 0) continue;
    FUNCS.set(m[1], { start: brace, end, body: text.slice(brace, end + 1) });
  }
}
ok('能解析出函数体', FUNCS.size > 50, FUNCS.size + ' 个顶层函数');

/** 从 handler 出发递归收集它「直接或间接读到的 args.<key>」 */
function argsKeysOf(fnName, depth, seen) {
  const keys = new Set();
  const visit = (name, d) => {
    if (d < 0 || seen.has(name)) return;
    const f = FUNCS.get(name);
    if (!f) return;
    seen.add(name);
    for (const m of f.body.matchAll(/\bargs\.([A-Za-z_$][\w$]*)/g)) keys.add(m[1]);
    for (const m of f.body.matchAll(/\bargs\[\s*'([^']+)'\s*\]/g)) keys.add(m[1]);
    // handler 把整个 args 交给 helper（如 normalizeBudgetPeriod(args, ...)）→ 顺着查
    for (const m of f.body.matchAll(/\b([A-Za-z_$][\w$]*)\s*\(\s*args\b/g)) visit(m[1], d - 1);
  };
  visit(fnName, depth);
  return keys;
}

/** 解析 tools 数组里的每个工具：name / schema 属性 / handler */
const TOOLS = [];
{
  const reName = /^\s{4}name:\s*'([a-z_]+)',/gm;
  let m;
  const names = [];
  while ((m = reName.exec(text))) names.push({ name: m[1], at: m.index });
  for (let i = 0; i < names.length; i++) {
    const from = names[i].at;
    const to = i + 1 < names.length ? names[i + 1].at : text.length;
    const block = text.slice(from, to);

    const propStart = block.indexOf('properties: {');
    let props = [];
    if (propStart >= 0) {
      const open = block.indexOf('{', propStart);
      const close = matchBrace(block, open);
      // 只取**第一层**的键：schema 里 `items: { type: 'array', items: {...} }` 这种嵌套
      // 也会写出 `items: { type:`，直接用正则扫全文会把内层键误当成本工具的字段。
      const body = block.slice(open + 1, close);
      let depth = 0;
      let segStart = 0;
      const flush = (seg) => {
        const m2 = /^\s*([A-Za-z_$][\w$]*)\s*:\s*\{\s*type\s*:/.exec(seg);
        if (m2) props.push(m2[1]);
      };
      for (let i = 0; i < body.length; i++) {
        const c = body[i];
        if (c === '{') depth++;
        else if (c === '}') depth--;
        else if (c === ',' && depth === 0) { flush(body.slice(segStart, i)); segStart = i + 1; }
      }
      flush(body.slice(segStart));
    }
    const hm = /handler:\s*(?:\(\s*args\s*\)\s*=>\s*)?([A-Za-z_$][\w$]*)/.exec(block);
    TOOLS.push({ name: names[i].name, props, handler: hm ? hm[1] : '' });
  }
}
ok('能解析出工具定义', TOOLS.length === 44, TOOLS.length + ' 个工具');

/*
 * A 类白名单：handler 读、但**不该**由 schema 暴露给客户端的字段。
 * 每一条都要有理由，否则门禁形同虚设。
 */
const INJECTED = new Set([
  'userId', // 服务端按登录身份注入（stdio 侧可由参数覆盖，HTTP 侧一律覆盖）
]);
/*
 * handler 读、schema 未声明、但属于「旧别名/内部参数」的，单独列出并要求：
 * 要么在 handler 里继续兼容（那就得进白名单），要么删掉。这里只放已确认的两个历史别名。
 */
const LEGACY_ALIASES = new Set([
  'card_no', // account_add / account_update 早期用 snake_case，现文档统一为 cardNo
]);

// ---------- A 类：handler 读、schema 未声明 ----------
console.log('\n=== A. handler 读了但 schema 没声明（客户端会被剥掉 → 功能静默失效）===');
let aCount = 0;
for (const t of TOOLS) {
  if (!t.handler) continue;
  const keys = argsKeysOf(t.handler, 2, new Set());
  const missing = [...keys].filter((k) => !t.props.includes(k) && !INJECTED.has(k) && !LEGACY_ALIASES.has(k)).sort();
  if (missing.length) {
    aCount++;
    ok(`${t.name} 的 schema 覆盖了 handler 读取的字段`, false, `缺 ${missing.join(', ')}`);
  }
}
ok('全部工具的 schema 都覆盖了 handler 实际读取的字段', aCount === 0, aCount ? `${aCount} 个工具存在漂移` : '');

// ---------- B 类：schema 声明了但 handler 不读（告警） ----------
console.log('\n=== B. schema 声明了但 handler 从不读（仅告警）===');
const redundant = [];
for (const t of TOOLS) {
  if (!t.handler) continue;
  const keys = argsKeysOf(t.handler, 2, new Set());
  const unused = t.props.filter((k) => !keys.has(k) && !INJECTED.has(k)).sort();
  if (unused.length) redundant.push(`${t.name}: ${unused.join(', ')}`);
}
if (redundant.length) {
  for (const r of redundant) console.log('  ! ' + r);
} else {
  console.log('  （无）');
}

// ---------- C. 反向断言：inputSchema 结构完整 ----------
console.log('\n=== C. inputSchema 结构 ===');
// user_list 是唯一真正无参的工具（列出用户不需要参数）；留白名单是为了让「解析失败返回空数组」
// 这种情况仍然会红 —— 否则解析器一坏，整道门禁就静默变绿。
const NO_ARGS_OK = new Set(['user_list']);
const noProps = TOOLS.filter((t) => t.props.length === 0 && !NO_ARGS_OK.has(t.name));
ok('除 user_list 外每个工具都声明了属性', noProps.length === 0, noProps.map((t) => t.name).join(', '));
ok('每个工具都解析到了 handler', TOOLS.every((t) => t.handler), TOOLS.filter((t) => !t.handler).map((t) => t.name).join(', '));

// ---------- D. 明确断言本轮修复的字段确实在 schema 里 ----------
console.log('\n=== D. 1.3.2 修复点回归守卫 ===');
const byName = new Map(TOOLS.map((t) => [t.name, t]));
for (const [tool, fields] of [
  ['tx_update', ['time', 'accountType', 'toAccountType']],
  ['tx_add', ['time']],
]) {
  const t = byName.get(tool);
  for (const f of fields) ok(`${tool}.inputSchema 含 ${f}`, !!t && t.props.includes(f), t ? '' : '工具不存在');
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
if (fail) process.exit(1);
