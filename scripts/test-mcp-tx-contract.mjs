#!/usr/bin/env node
/*
 * tx_add / tx_update 的 MCP 契约测试（1.3.2）
 *
 *   MYLF_DATA_DIR=C:/zzytest/_t132/smoke SMOKE_DATA_DIR=C:/zzytest/_t132/smoke \
 *   SMOKE_BASE=http://127.0.0.1:3510 SMOKE_ADMIN_PASSWORD=AdminPass123 \
 *   node scripts/test-mcp-tx-contract.mjs
 *
 * 为什么单独一个脚本而不是塞进 e2e-octop-mcp：
 *   - e2e 那支**不幂等**，且断言精确条数，塞进去会互相干扰；
 *   - 这一支要**直读 SQLite 看物理列**（time / tags 是不是 NULL），
 *     光看接口返回值分辨不出 NULL 与 ''（读视图故意把两者都归一成 ''）。
 *
 * SMOKE_DATA_DIR 必须给：它既用于直读库表，也用来**确认自己没连到真实库**。
 * 缺了直接拒绝运行，不静默跳过。
 */
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';

const BASE = process.env.SMOKE_BASE || 'http://127.0.0.1:3510';
const ADMIN_USER = process.env.SMOKE_ADMIN_USER || 'admin';
const ADMIN_PW = process.env.SMOKE_ADMIN_PASSWORD || 'AdminPass123';
const DATA_DIR = process.env.SMOKE_DATA_DIR || process.env.MYLF_DATA_DIR || '';
const TEST_USER = process.env.SMOKE_CONTRACT_USER || 'contract';
const TEST_PW = 'ContractPass123';

if (!DATA_DIR) {
  console.error('拒绝运行：请设置 SMOKE_DATA_DIR 指向被测实例的数据目录，例如');
  console.error('  SMOKE_DATA_DIR=C:/zzytest/_t132/smoke SMOKE_BASE=http://127.0.0.1:3510 node scripts/test-mcp-tx-contract.mjs');
  process.exit(3);
}
const DB_PATH = path.join(DATA_DIR, 'finance.db');
if (!fs.existsSync(DB_PATH)) {
  console.error(`拒绝运行：${DB_PATH} 不存在（数据目录填错了？）`);
  process.exit(3);
}

let pass = 0;
const failures = [];
const ok = (name, cond, extra) => {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}${extra ? '  ' + extra : ''}`);
  } else {
    failures.push(name);
    console.log(`  ✗ ${name}${extra ? '  ' + extra : ''}`);
  }
};

/* 只读打开：绝不改被测库；WAL 下并发读是安全的 */
const ro = new DatabaseSync(DB_PATH, { readOnly: true });
const rawTx = (id) => ro.prepare('SELECT id, date, time, tags FROM transactions WHERE id = ?').get(id) || null;

let token = '';
let sessionId = null;

async function login() {
  const r = await fetch(`${BASE}/api/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ userId: ADMIN_USER, password: ADMIN_PW }),
  });
  if (!r.ok) throw new Error(`管理员登录失败 HTTP ${r.status}（检查 SMOKE_ADMIN_PASSWORD）`);
  return (r.headers.getSetCookie ? r.headers.getSetCookie() : []).map((c) => c.split(';')[0]).join('; ');
}

/** 建测试用户拿 token；已存在就轮换 token（旧值不可知） */
async function ensureUser(cookie) {
  const created = await fetch(`${BASE}/api/admin/users`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: JSON.stringify({ userId: TEST_USER, password: TEST_PW, role: 'member' }),
  });
  if (created.ok) return (await created.json()).token;
  const rotated = await fetch(`${BASE}/api/admin/users/${TEST_USER}/token`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', cookie },
    body: '{}',
  });
  if (!rotated.ok) throw new Error(`准备用户 ${TEST_USER} 失败 HTTP ${rotated.status}`);
  return (await rotated.json()).token;
}

async function rpc(msg) {
  const headers = {
    'Content-Type': 'application/json',
    Accept: 'application/json, text/event-stream',
    'MCP-Protocol-Version': '2025-03-26',
  };
  if (sessionId) headers['Mcp-Session-Id'] = sessionId;
  if (token) headers.Authorization = 'Bearer ' + token;
  const r = await fetch(`${BASE}/mcp/${encodeURIComponent(TEST_USER)}`, {
    method: 'POST',
    headers,
    body: JSON.stringify(msg),
  });
  const sid = r.headers.get('mcp-session-id');
  if (sid) sessionId = sid;
  if (r.status === 202) return { status: 202, body: null };
  const txt = await r.text();
  return { status: r.status, body: txt ? JSON.parse(txt) : null };
}

const call = (name, args) =>
  rpc({ jsonrpc: '2.0', id: Math.floor(Math.random() * 1e6), method: 'tools/call', params: { name, arguments: args || {} } });

/** 成功调用 → 解析 payload；失败调用 → { __error: '...' } */
function payloadOf(r) {
  const res = r.body && r.body.result;
  if (!res) return { __error: `无 result（HTTP ${r.status}）` };
  const text = (res.content && res.content[0] && res.content[0].text) || '';
  if (res.isError) return { __error: text };
  try {
    return JSON.parse(text);
  } catch {
    return { __error: `非法 JSON：${text.slice(0, 80)}` };
  }
}

(async () => {
  console.log('BASE =', BASE);
  console.log('DB   =', DB_PATH);

  token = await ensureUser(await login());
  ok('测试用户与 MCP token 就绪', !!token);

  const init = await rpc({ jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'tx-contract', version: '1' } } });
  ok('initialize 200', init.status === 200);
  await rpc({ jsonrpc: '2.0', method: 'notifications/initialized' });

  // ---------- 1. schema 漂移：客户端按 inputSchema 传参，schema 没声明就等于收不到 ----------
  console.log('\n=== 1. tx_update 的 inputSchema ===');
  const list = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list' });
  const txUpdateDef = (list.body.result.tools || []).find((t) => t.name === 'tx_update');
  const props = Object.keys((txUpdateDef && txUpdateDef.inputSchema && txUpdateDef.inputSchema.properties) || {});
  for (const f of ['time', 'accountType', 'toAccountType']) {
    ok(`tx_update 声明了 ${f}`, props.includes(f), props.join(','));
  }

  // ---------- 2. 时间三档优先级 ----------
  console.log('\n=== 2. 时间语义（date 自带 > 显式 time > 保留原值）===');
  const tag = 'ct' + Date.now().toString(36);
  const acc = '契约账户-' + tag;
  const cat = '餐饮';

  const added = payloadOf(await call('tx_add', { account: acc, amount: 66, type: 'EXPENSE', category: cat, date: '2026-03-05T09:15:30', description: '契约-' + tag }));
  const tid = added.transaction && added.transaction.id;
  ok('tx_add 建账成功', !!tid, added.__error || '');
  ok('tx_add 把 date 里的时分秒落库', rawTx(tid) && rawTx(tid).time === '09:15:30', JSON.stringify(rawTx(tid)));

  // P0-2：只改 date 且带 T，时刻必须跟着变
  const d1 = payloadOf(await call('tx_update', { id: tid, date: '2026-06-01T21:45:10' }));
  ok('tx_update：date 带 T 改写时刻（旧实现改不动）', rawTx(tid).date === '2026-06-01' && rawTx(tid).time === '21:45:10', JSON.stringify(rawTx(tid)));

  // 只改日期（不带 T）→ 原时刻保留
  const d2 = payloadOf(await call('tx_update', { id: tid, date: '2026-06-02' }));
  ok('tx_update：date 不带 T 时保留原时刻', rawTx(tid).date === '2026-06-02' && rawTx(tid).time === '21:45:10', JSON.stringify(rawTx(tid)));

  // 显式 time 优先级最高
  const d3 = payloadOf(await call('tx_update', { id: tid, date: '2026-06-02', time: '07:05:00' }));
  ok('tx_update：显式 time 优先', rawTx(tid).time === '07:05:00', JSON.stringify(rawTx(tid)));

  // 非法时刻：必须报错，且不能把原时刻静默删掉（旧实现 normTime→null 直接写成 NULL 还回 ok）
  const d4 = payloadOf(await call('tx_update', { id: tid, time: '25:99:99' }));
  ok('非法 time 返回错误而不是清空', !!d4.__error, JSON.stringify(d4).slice(0, 120));
  ok('非法 time 之后原时刻仍在', rawTx(tid).time === '07:05:00', JSON.stringify(rawTx(tid)));

  const d5 = payloadOf(await call('tx_update', { id: tid, date: '2026-02-30' }));
  ok('不存在的日期返回错误', !!d5.__error, JSON.stringify(d5).slice(0, 120));

  // ---------- 3. 00:00:00 ≡ 未设时刻；tags '' ≡ NULL ----------
  console.log('\n=== 3. 空值归一（物理列）===');
  payloadOf(await call('tx_update', { id: tid, date: '2026-06-02T00:00:00' }));
  ok('date 带 T00:00:00 → time 列 NULL', rawTx(tid).time === null, JSON.stringify(rawTx(tid)));

  payloadOf(await call('tx_update', { id: tid, tags: '标签-' + tag }));
  ok('tags 写入正常', rawTx(tid).tags === '标签-' + tag, JSON.stringify(rawTx(tid)));
  payloadOf(await call('tx_update', { id: tid, tags: '' }));
  ok('tx_update tags:"" → tags 列 NULL（P1-2）', rawTx(tid).tags === null, JSON.stringify(rawTx(tid)));

  const added2 = payloadOf(await call('tx_add', { account: acc, amount: 5, type: 'EXPENSE', category: cat, date: '2026-03-06', description: '空标签-' + tag, tags: '' }));
  const tid2 = added2.transaction && added2.transaction.id;
  ok('tx_add tags:"" → tags 列 NULL', !!tid2 && rawTx(tid2).tags === null, JSON.stringify(rawTx(tid2)));

  // ---------- 4. 未知字段 ----------
  console.log('\n=== 4. 未知字段（只未知 → 报错；有命中 → 带 ignoredFields）===');
  const u1 = payloadOf(await call('tx_update', { id: tid, amount: 77, noSuchField: 1 }));
  ok('未知字段 + 有已知字段命中 → 正常执行', !u1.__error && u1.ok === true, JSON.stringify(u1).slice(0, 120));
  ok('……并带 ignoredFields 提示', Array.isArray(u1.ignoredFields) && u1.ignoredFields.includes('noSuchField'), JSON.stringify(u1.ignoredFields || null));
  ok('……已知字段确实生效', rawTx(tid) && Number(u1.transaction && u1.transaction.amount) === 77, JSON.stringify(u1.transaction && u1.transaction.amount));

  const u2 = payloadOf(await call('tx_update', { id: tid, noSuchField: 1, amountX: 2 }));
  ok('一个已知字段都没命中 → 报错', !!u2.__error && /不支持的字段|Unsupported field/.test(u2.__error), JSON.stringify(u2).slice(0, 140));
  ok('……报错信息点名了这两个字段', !!u2.__error && u2.__error.includes('noSuchField') && u2.__error.includes('amountX'), u2.__error);

  const u3 = payloadOf(await call('tx_update', { id: tid }));
  ok('只传 id（无变更）→ 正常返回，不带 ignoredFields', !u3.__error && u3.ok === true && !('ignoredFields' in u3), JSON.stringify(u3).slice(0, 120));

  // `_` 前缀：留给调用方带自己的元数据（如 _traceId），两档都放过
  const u4 = payloadOf(await call('tx_update', { id: tid, _traceId: 'abc', noSuchField2: 1, amount: 78 }));
  ok('`_` 前缀键不参与判定且不进 ignoredFields', !u4.__error && Array.isArray(u4.ignoredFields) && !u4.ignoredFields.includes('_traceId') && u4.ignoredFields.includes('noSuchField2'), JSON.stringify(u4.ignoredFields || null));

  // 身份字段不是「有意义的已知字段」：只带 userId 的调用不该被当成「命中」
  const u5 = payloadOf(await call('tx_update', { id: tid, userId: TEST_USER, bogusField: 1 }));
  ok('只带 userId + 未知字段 → 仍报错（userId 不算命中）', !!u5.__error, JSON.stringify(u5).slice(0, 140));

  // tx_add 侧同样生效（保护面不只在 tx_update）
  const u6 = payloadOf(await call('tx_add', { account: acc, amount: 1, type: 'EXPENSE', category: cat, date: '2026-03-07', description: '未知字段-' + tag, oopsField: 1 }));
  ok('tx_add 未知字段 + 有命中 → 带 ignoredFields', !u6.__error && Array.isArray(u6.ignoredFields) && u6.ignoredFields.includes('oopsField'), JSON.stringify(u6.ignoredFields || null));

  console.log(`\n结果：${pass} 通过 / ${failures.length} 失败`);
  if (failures.length) {
    console.log('失败项：');
    for (const f of failures) console.log('  - ' + f);
  }
  ro.close();
  process.exit(failures.length ? 1 : 0);
})().catch((e) => {
  console.error('测试异常：', e && e.stack ? e.stack : e);
  process.exit(2);
});
