#!/usr/bin/env node
/**
 * 运行日志（stdout）的格式与档位测试 —— 不需要 Docker、不需要外部进程
 *
 *   node scripts/test-log-format.mjs
 *
 * 覆盖：
 *   1. src/logger.js 三档（off / info / debug）+ JSON 模式 + 打码 + 含空格值加引号
 *   2. 服务端在 info 档真的打出：启动横幅 / 每笔 tools/call 一行 / 401 / 敏感工具审计
 *   3. info 档**不该**出现的：debug 行、工具入参（`args=`）、成功的 MCP 请求再来一条 http
 *   4. debug 档真的多出 initialize/tools-list 行和入参
 *   5. 敏感工具写进 /data/audit.log（非敏感的不写）
 *
 * 做法：进程内 `require('../server-http.js')`（它会 listen），用假 fetch 打真请求，
 * 同时把 process.stdout.write 截下来当断言素材。刻意不 spawn 子进程 —— 本机沙箱
 * 里 spawn 一律 EBUSY，用进程内启动才能在任何环境跑。
 *
 * 退出码：0 全过；1 有失败项。
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createRequire } from 'node:module';

const require_ = createRequire(import.meta.url);
const PORT = Number(process.env.LOGTEST_PORT || 3487);
const PORT2 = PORT + 1;
const BASE = `http://127.0.0.1:${PORT}`;
const BASE2 = `http://127.0.0.1:${PORT2}`;
const TOKEN = 'logtest-token-123';
const DATA_DIR = path.join(os.tmpdir(), 'mylf-logtest-' + process.pid + '-' + Date.now());

let pass = 0;
const failures = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass++;
    log(`  ✓ ${name}${extra ? '  ' + extra : ''}`);
  } else {
    failures.push(name);
    log(`  ✗ ${name}${extra ? '  ' + extra : ''}`);
  }
};

// ---------------- stdout 截获 ----------------
// ★ 必须在 require server-http 之前装好，否则抓不到启动横幅。
const realWrite = process.stdout.write.bind(process.stdout);
let captured = [];
let echo = false;
process.stdout.write = (chunk, ...rest) => {
  captured.push(String(chunk));
  return echo ? realWrite(chunk, ...rest) : true;
};
// 断言与分节标题必须走真实 stdout：走 console.log 会被上面截获，结果跑完只剩一行汇总
const log = (s) => realWrite(String(s) + '\n');
const linesSince = (n) => captured.slice(n).join('').split('\n').filter(Boolean);
const mark = () => captured.length;

const fresh = (rel) => {
  const p = require_.resolve(rel);
  delete require_.cache[p];
  return p;
};

// ---------------- 1. logger 单测（三档 + JSON + 打码） ----------------
log('\n=== logger 三档 ===');

const loggerPath = require_.resolve('../src/logger.js');
const loadLogger = (env) => {
  delete require_.cache[loggerPath];
  for (const [k, v] of Object.entries(env)) {
    if (v === null) delete process.env[k];
    else process.env[k] = v;
  }
  return require_(loggerPath);
};

{
  const lg = loadLogger({ MYLF_LOG_LEVEL: 'off', MYLF_LOG_JSON: null });
  const m = mark();
  lg.info('tool', { name: 'tx_add' });
  lg.debug('rpc', { name: 'x' });
  lg.audit({ ev: 'login.ok', userId: 'a' });
  ok('off 档什么都不打', linesSince(m).length === 0, linesSince(m).join('|'));
}

{
  const lg = loadLogger({ MYLF_LOG_LEVEL: 'info' });
  const m = mark();
  lg.info('tool', { userId: 'admin', name: 'tx_add', ok: true, ms: 8, size: 412 });
  lg.debug('rpc', { userId: 'admin' }, 'method=tools/list');
  const got = linesSince(m);
  ok('info 档打 info 行、丢掉 debug 行', got.length === 1 && /\] tool /.test(got[0]), got.join('|'));
  ok('info 行是 k=v 形式且可 grep',
    /userId=admin name=tx_add ok=true ms=8 size=412$/.test(got[0] || ''), got[0]);
  ok('enabled() 与档位一致', lg.enabled('info') === true && lg.enabled('debug') === false);
}

{
  const lg = loadLogger({ MYLF_LOG_LEVEL: 'debug' });
  const m = mark();
  lg.debug('rpc', { userId: 'admin' }, 'method=tools/list');
  ok('debug 档打 debug 行', linesSince(m).length === 1, linesSince(m).join('|'));
}

{
  const lg = loadLogger({ MYLF_LOG_LEVEL: 'info' });
  const m = mark();
  lg.info('x', { token: 'abc', password: 'p', MYLF_HTTP_TOKEN: 't', note: 'ok' });
  const got = linesSince(m).join('');
  ok('token / password 一律打码',
    /token=\*\*\*/.test(got) && /password=\*\*\*/.test(got) && /note=ok/.test(got), got);
  const m2 = mark();
  lg.info('tool', { err: 'Invalid date 2026/13/01' });
  ok('含空格的值加引号（否则 grep 粘行）', /err="Invalid date 2026\/13\/01"/.test(linesSince(m2).join('')), linesSince(m2).join(''));
  const m3 = mark();
  lg.info('x', { a: null, b: '', c: undefined });
  ok('空值统一成 -（不出现 place= 这种看着像截断的）', /a=- b=-/.test(linesSince(m3).join('')), linesSince(m3).join(''));
}

{
  const lg = loadLogger({ MYLF_LOG_LEVEL: 'info', MYLF_LOG_JSON: '1' });
  const m = mark();
  lg.info('tool', { userId: 'admin', name: 'tx_add', ok: true, ms: 8 });
  const raw = linesSince(m)[0] || '';
  let parsed = null;
  try { parsed = JSON.parse(raw); } catch { /* 下面断言会红 */ }
  ok('MYLF_LOG_JSON=1 输出可解析的 NDJSON',
    !!parsed && parsed.tag === 'tool' && parsed.userId === 'admin' && typeof parsed.t === 'string', raw);
}

// 回到 info，供下面的服务端用（server-http 会 require 这个模块）
loadLogger({ MYLF_LOG_LEVEL: 'info', MYLF_LOG_JSON: null });

// ---------------- 2. 服务端集成（info 档） ----------------
log('\n=== 服务端 info 档 ===');

fs.mkdirSync(DATA_DIR, { recursive: true });
Object.assign(process.env, {
  MYLF_DATA_DIR: DATA_DIR,
  MYLF_HTTP_PORT: String(PORT),
  MYLF_HTTP_HOST: '127.0.0.1',
  MYLF_HTTP_TOKEN: TOKEN,
  MYLF_ADMIN_USER: 'admin',
  MYLF_ADMIN_PASSWORD: 'AdminPass123',
  MYLF_LOG_LEVEL: 'info',
});

const bootMark = mark();
fresh('../src/logger.js');
fresh('../server-http.js');
require_('../server-http.js');

const waitUp = async (base) => {
  for (let i = 0; i < 60; i++) {
    try {
      const r = await fetch(base + '/health', { signal: AbortSignal.timeout(500) });
      if (r.ok) return true;
    } catch { /* 还没起来 */ }
    await new Promise((r) => setTimeout(r, 100));
  }
  return false;
};
ok('服务起来了（/health 200）', await waitUp(BASE));

const boot = linesSince(bootMark).join('');
ok('横幅第一行仍是 listening（脚本/文档按它认启动）', /\[mcp-http\] listening on http:\/\/127\.0\.0\.1:/.test(boot), boot.split('\n')[0]);
ok('横幅补了版本 / 启动时间 / 数据目录可写',
  /\[mcp-http\] up v=\d+\.\d+\.\d+ pid=\d+ at=\d{4}-\d{2}-\d{2}T/.test(boot) && /dataDir=/.test(boot) && /writable=1/.test(boot), boot.split('\n')[1] || '');
ok('横幅标出当前日志档位', /log=info/.test(boot));

const rpc = async (base, body) => {
  const r = await fetch(base + '/mcp/admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + TOKEN },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  return { status: r.status, body: await r.text() };
};
const call = async (base, name, args) =>
  rpc(base, { jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } });
const textOf = (j) => {
  try {
    const o = JSON.parse(j);
    return (o.result && o.result.content && o.result.content[0] && o.result.content[0].text) || '';
  } catch {
    return '';
  }
};
// audit.log 只有「有事件」时才存在（appendFileSync 才创建），首次读要给个兜底
const readAudit = () => {
  try {
    return fs.readFileSync(path.join(DATA_DIR, 'audit.log'), 'utf8');
  } catch {
    return '';
  }
};

{
  const m = mark();
  await rpc(BASE, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  const got = linesSince(m);
  ok('info 档不打 initialize（只有 debug 才打）', !got.some((l) => /method=initialize/.test(l)), got.join('|'));
}

{
  const m = mark();
  const r = await call(BASE, 'tx_add', { date: '2026-12-01', type: 'EXPENSE', amount: 88, account: '招行', description: '日志测试' });
  const got = linesSince(m);
  ok('tx_add 成功 → 一行 tool（ok=true + ms + size）',
    got.some((l) => /\] tool userId=admin name=tx_add ok=true ms=\d+ size=\d+/.test(l)), got.join('|'));
  ok('info 档不带入参（args= 是 debug 才有的）', !got.some((l) => /args=/.test(l)), got.join('|'));
  ok('成功的 MCP 请求不再重复打一条 http（避免刷屏）', !got.some((l) => /\] http /.test(l)), got.join('|'));
  ok('tx_add 不写审计文件（日常记账刻意不记）',
    !readAudit().includes('tx_add'), '');
  const id = (JSON.parse(textOf(r.body) || '{}') || {}).transaction;
  globalThis.__id = id && id.id ? id.id : null;
}

{
  const m = mark();
  await call(BASE, 'tx_update', { date: '2026/13/01' });
  const got = linesSince(m).join('|');
  ok('失败调用 → ok=false 且带 err= 原因', /ok=false/.test(got) && /err=/.test(got), got);
}

{
  const m = mark();
  const r = await fetch(BASE + '/mcp/admin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
    signal: AbortSignal.timeout(5000),
  });
  await r.text();
  const got = linesSince(m).join('|');
  ok('没带凭据的 401 会留一条 http 行（排查「连不上」靠它）',
    r.status === 401 && /status=401/.test(got) && /POST \/mcp\/admin/.test(got), got);
}

{
  const m = mark();
  const r = await fetch(BASE + '/login', { signal: AbortSignal.timeout(5000) });
  await r.text();
  const got = linesSince(m).join('|');
  ok('成功的普通请求不进 info 档（否则工作台的 /api 会把工具行淹掉）',
    r.status === 200 && !/\] http /.test(got), got);
}

{
  const m = mark();
  const r = await fetch(BASE + '/health', { signal: AbortSignal.timeout(5000) });
  await r.text();
  ok('/health 探针在 info 档不刷屏', r.status === 200 && linesSince(m).length === 0, linesSince(m).join('|'));
}

// ---------------- 3. 敏感工具写审计 ----------------
log('\n=== 敏感工具审计 ===');

{
  const m = mark();
  const before = readAudit();
  const r = await call(BASE, 'tx_delete', { id: globalThis.__id || 'nope' });
  await r;
  const got = linesSince(m).join('|');
  const after = readAudit();
  ok('tx_delete 在 stdout 多一条 audit ev=tool.call（带 IP）',
    /audit ev=tool\.call userId=admin ip=\S+ d\.name=tx_delete/.test(got), got);
  ok('同时落进 /data/audit.log', after.includes('"ev":"tool.call"') && after.length > before.length, '');
}

// ---------------- 4. debug 档（同进程再起一个实例） ----------------
log('\n=== 服务端 debug 档 ===');

Object.assign(process.env, { MYLF_HTTP_PORT: String(PORT2), MYLF_LOG_LEVEL: 'debug' });
fresh('../src/logger.js');
fresh('../server-http.js');
require_('../server-http.js');
ok('第二个实例（debug）也起来了', await waitUp(BASE2));

{
  const m = mark();
  await rpc(BASE2, { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26' } });
  await rpc(BASE2, { jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const got = linesSince(m).join('|');
  ok('debug 档能看到 initialize / tools/list', /method=initialize/.test(got) && /method=tools\/list/.test(got), '');
}

{
  const m = mark();
  await call(BASE2, 'tx_add', { date: '2026-12-02', type: 'EXPENSE', amount: 5, account: '招行', token: 'hide-me' });
  const got = linesSince(m).join('|');
  ok('debug 档带出入参（args=...）', /args=\{/.test(got), got.slice(0, 160));
  ok('入参里的 token 照样打码（打码不分档位）', !/hide-me/.test(got), got.slice(0, 160));
}

// ---------------- 收尾 ----------------
process.stdout.write = realWrite;
echo = false;
log(`\n结果：${pass} 通过 / ${failures.length} 失败`);
if (failures.length) {
  log('失败项：');
  for (const f of failures) log('  - ' + f);
}
try {
  fs.rmSync(DATA_DIR, { recursive: true, force: true });
} catch { /* Windows 上句柄没释放会删不掉，不影响断言 */ }
process.exit(failures.length ? 1 : 0);
