'use strict';
/*
 * 运行日志（stdout）—— 给 `docker logs` 看现场用
 *
 * 和 src/audit.js 的分工，别混淆：
 *   audit.log   写盘、留证据、事后能回看（谁在什么时候从哪个 IP 做了什么）
 *   logger      打 stdout、看现场（连上了吗 / 报错了吗 / 慢不慢），随容器日志轮转
 * 依赖方向单向：audit 调 logger 做镜像；logger 不 require audit（否则成环）。
 *
 * 三档（MYLF_LOG_LEVEL）：
 *   off    只有启动横幅
 *   info   启动横幅 + 每次 tools/call 一行 + 审计事件 + 异常的 HTTP 请求（默认）
 *   debug  再加 initialize/tools/list/ping、全量访问日志、tools/call 的入参
 *
 * MYLF_LOG_JSON=1 时输出 NDJSON（{"t","level","tag",...}），方便以后接日志采集。
 *
 * ★ 纪律（与 audit 一脉相承）：日志里不放业务数据。
 *   默认只记工具名 / 耗时 / 结果字节数 / 错误原因；入参只在 debug 档出现，
 *   且键名像密码、token 的一律打码 —— 打码规则刻意和 audit.js 保持一致，
 *   免得出现「审计里打了码、日志里漏了」这种更糟的情况。
 */
const LEVELS = { off: 0, info: 1, debug: 2 };
const RAW_LEVEL = String(process.env.MYLF_LOG_LEVEL || 'info').trim().toLowerCase();
const LEVEL = Object.prototype.hasOwnProperty.call(LEVELS, RAW_LEVEL) ? LEVELS[RAW_LEVEL] : LEVELS.info;
const LEVEL_NAME = LEVEL === LEVELS.off ? 'off' : LEVEL === LEVELS.debug ? 'debug' : 'info';
const JSON_MODE = /^(1|true|yes|on)$/i.test(String(process.env.MYLF_LOG_JSON || ''));

const MAX_VAL = 200;
const SECRET_KEY = /pass|pwd|token|secret|cookie|authorization/i;

/**
 * 值 → 单行 token。含空白、引号、等号时加引号，否则原样。
 * 注意：null/undefined/空串统一成 `-`，避免出现 `err=` 这种看着像被截断的样子。
 */
function fmt(v) {
  if (v === null || v === undefined || v === '') return '-';
  if (typeof v === 'number' || typeof v === 'boolean') return String(v);
  const s = String(v).slice(0, MAX_VAL);
  return /[\s"=]/.test(s) ? JSON.stringify(s) : s;
}

/**
 * 打一行。
 * @param {'info'|'debug'} level
 * @param {string} tag  行首标签：up / http / tool / rpc / audit
 * @param {object} fields  k=v 字段（键名命中 SECRET_KEY 时值打码）
 * @param {string} [tail] 追加在末尾的原样片段（已经拼好的句子，如 `GET /api/x`）
 */
function emit(level, tag, fields, tail) {
  if (LEVEL <= 0 || LEVEL < LEVELS[level]) return;
  const rec = fields && typeof fields === 'object' ? fields : {};
  const keys = Object.keys(rec).filter((k) => rec[k] !== undefined);

  if (JSON_MODE) {
    const obj = { t: new Date().toISOString(), level, tag };
    for (const k of keys) obj[k] = SECRET_KEY.test(k) ? '***' : rec[k];
    if (tail) obj.msg = String(tail);
    process.stdout.write(JSON.stringify(obj) + '\n');
    return;
  }

  const parts = keys.map((k) => `${k}=${SECRET_KEY.test(k) ? '***' : fmt(rec[k])}`);
  if (tail) parts.push(String(tail).slice(0, 500));
  process.stdout.write(`[mcp-http] ${tag}${parts.length ? ' ' + parts.join(' ') : ''}\n`);
}

const info = (tag, fields, tail) => emit('info', tag, fields, tail);
const debug = (tag, fields, tail) => emit('debug', tag, fields, tail);
const warn = (tag, fields, tail) => emit('info', tag, Object.assign({ level: 'warn' }, fields || {}), tail);
const error = (tag, fields, tail) => emit('info', tag, Object.assign({ level: 'error' }, fields || {}), tail);

/**
 * 审计事件镜像到 stdout。
 * detail 摊平成 `d.xxx`，比塞一段 JSON 更好 grep（`grep d.target=bob` 直接命中）。
 */
function audit(rec) {
  if (!rec || LEVEL <= 0) return;
  const f = { ev: rec.ev, userId: rec.userId, ip: rec.ip };
  const d = rec.detail && typeof rec.detail === 'object' ? rec.detail : null;
  if (d) {
    for (const k of Object.keys(d)) {
      const v = d[k];
      f['d.' + k] = Array.isArray(v) ? v.join('|') : v;
    }
  }
  emit('info', 'audit', f);
}

module.exports = {
  LEVEL,
  LEVEL_NAME,
  JSON_MODE,
  enabled: (lv) => LEVEL > 0 && LEVEL >= (LEVELS[lv] || 0),
  info,
  debug,
  warn,
  error,
  audit,
  fmt,
};
