'use strict';
/*
 * 极简 i18n（零依赖，供工作台模板 / MCP 工具面 / CLI 共用）
 *
 * 设计取舍（改之前先读完）：
 *  1. **msgid 就是中文原文**（gettext 风格），不另编语义 key。
 *     好处：中文是源语言，zh-CN 下 t() 原样返回 ⇒ 老用户升级后界面一个字都不变，
 *     历史测试里 34 条中文期望值也不用改；改中文文案时不会出现「key 还在、译文过期」。
 *  2. 字典查不到就**回退中文**；设 MYLF_I18N_STRICT=1 时改为抛错 —— 测试/CI 用它兜漏译，
 *     生产环境绝不因为缺一条译文把页面搞崩。
 *  3. 英文复数：值可以写成 {"one":"{n} entry","other":"{n} entries"}，按 vars.n 选；
 *     中文侧不涉及复数，msgid 里直接写「共 {n} 笔」。
 *  4. 语言解析优先级（`fromRequestEx` 会同时告出「来自哪一层」）：
 *       URL ?lang=  →  Cookie mylf_lang  →  **账号默认（user_prefs，见 src/prefs.js）**
 *       →  Accept-Language  →  环境变量 MYLF_LANG  →  zh-CN
 *     · `?lang=` 是「定成账号默认」：带身份时写进 user_prefs，并清掉本浏览器 Cookie，一次配置处处生效
 *       （MCP 连接器地址后面加 `?lang=en` 就是这条路径）。
 *     · Cookie 是「只在这个浏览器临时改」：界面上 ZH / EN 按钮写的就是它，会话级、关浏览器即失效。
 *     · 所以默认与临时不会互相覆盖：Cookie 只在有值时才压住账号默认。
 */
const fs = require('node:fs');
const path = require('node:path');

const LOCALES_DIR = path.join(__dirname, 'locales');
const FALLBACK = 'zh-CN';
const SUPPORTED = ['zh-CN', 'en'];
const COOKIE = 'mylf_lang';

const dictCache = new Map();
const fileCache = new Map();
const missing = new Set();

/** 把 en / en-US / en_US / zh / zh-Hans / zh-cn 收敛到 SUPPORTED 里的规范值；不认识返回 null */
function normalize(input) {
  const raw = String(input || '').trim().toLowerCase().replace(/_/g, '-');
  if (!raw) return null;
  if (raw === 'en' || raw.startsWith('en-')) return 'en';
  if (raw === 'zh' || raw.startsWith('zh-')) return FALLBACK;
  return null;
}

/** Accept-Language: "en-US,en;q=0.9,zh-CN;q=0.8" → 'en'（按 q 值挑第一个认识的） */
function fromAcceptLanguage(header) {
  const parts = String(header || '').split(',');
  const ranked = [];
  for (const part of parts) {
    const [tag, ...params] = part.split(';');
    const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
    const weight = q ? Number(q.slice(2)) : 1;
    const lang = normalize(tag);
    if (lang) ranked.push({ lang, weight: Number.isFinite(weight) ? weight : 1 });
  }
  ranked.sort((a, b) => b.weight - a.weight);
  return ranked.length ? ranked[0].lang : null;
}

function readCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const i = part.indexOf('=');
    if (i < 0) continue;
    const k = part.slice(0, i).trim();
    if (!k) continue;
    try {
      out[k] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      out[k] = part.slice(i + 1).trim();
    }
  }
  return out;
}

/**
 * 解析本次请求的语言（不做任何 IO，除读一次 Cookie 头）
 * @param {{headers?: object, method?: string}} req
 * @param {URL} url
 */
function fromRequest(req, url) {
  return fromRequestEx(req, url).lang;
}

/**
 * 同 fromRequest，但把「这个语言是从哪来的」也带出来。
 *
 * 为什么要知道来源：账号默认语言（`user_prefs`）只该在**没有更明确指示**时兜底 ——
 * 地址栏写了 `?lang=`、或本浏览器已经选过（Cookie），都算更明确的指示，不能被默认值盖掉。
 * 来源枚举：query | cookie | header | env | default。
 */
function fromRequestEx(req, url) {
  const q = url && url.searchParams ? normalize(url.searchParams.get('lang')) : null;
  if (q) return { lang: q, source: 'query' };
  const ck = normalize(readCookies(req && req.headers && req.headers.cookie)[COOKIE]);
  if (ck) return { lang: ck, source: 'cookie' };
  const al = fromAcceptLanguage(req && req.headers && req.headers['accept-language']);
  if (al) return { lang: al, source: 'header' };
  if (process.env.MYLF_LANG) return { lang: defaultLang(), source: 'env' };
  return { lang: FALLBACK, source: 'default' };
}

/** 没有请求上下文时（stdio MCP、CLI、脚本）用的默认语言 */
function defaultLang() {
  return normalize(process.env.MYLF_LANG) || FALLBACK;
}

/**
 * 「本次调用」的语言（可重入，同步作用域）。
 *
 * 为什么需要它：工具 handler（记账、报表、查重）是**同步**函数，里面拼出的文案
 * （`note: '无字段变更'`、`reasonText`、导入告警）在写法上拿不到请求对象。
 * 出口处用 withLang(lang, () => handler(args)) 包一层，handler 内部所有 t() 就自动是
 * 本次请求的语言；出了这一层立刻恢复，不会串到别的请求。
 *
 * 前提：作用域内的函数必须同步（不能 await），否则并发请求会互相看到对方的语言。
 * tools.js / importers.js 里的 handler 全是同步的 —— 加 await 时要同步改这里。
 */
let currentLang = null;

function currentLang_() {
  return currentLang || defaultLang();
}

function withLang(lang, fn) {
  const prev = currentLang;
  const next = normalize(lang);
  if (next) currentLang = next;
  try {
    return fn();
  } finally {
    currentLang = prev;
  }
}

/**
 * 占位符替换。
 *
 * 变量值可以是字符串/数字，也可以是 `(lang) => string`：后者用于「变量本身也要翻译」的情况
 * （例如分类类型「收入/支出」、父级描述「已挂在「餐饮」下」）。
 * 错误对象是先 throw 后按请求语言渲染的，变量在 throw 那一刻还不知道目标语言，
 * 所以这里允许延迟求值 —— 存 `message` 时传 'zh-CN'，发给客户端时传实际语言。
 */
function tpl(s, vars, lang) {
  if (!vars) return s;
  return String(s).replace(/\{(\w+)\}/g, (m, k) => {
    const v = vars[k];
    if (v === undefined || v === null) return m;
    if (typeof v === 'function') return String(v(lang || FALLBACK));
    return String(v);
  });
}

function pickPlural(value, vars) {
  if (value && typeof value === 'object') {
    const n = vars ? Number(vars.n) : NaN;
    if (n === 1 && value.one !== undefined) return value.one;
    return value.other !== undefined ? value.other : value.one;
  }
  return value;
}

/** 读语言包（文件缺失就当空字典，绝不抛错） */
function dict(lang) {
  const l = normalize(lang) || FALLBACK;
  if (l === FALLBACK) return {};
  if (dictCache.has(l)) return dictCache.get(l);
  let d = {};
  try {
    d = JSON.parse(fs.readFileSync(path.join(LOCALES_DIR, l + '.json'), 'utf8'));
  } catch {
    d = {};
  }
  dictCache.set(l, d);
  return d;
}

/**
 * 翻译一条 msgid。
 * @param {string} msg 中文原文（同时是字典键）
 * @param {object} [vars] 占位符变量，如 {n: 3, name: '招行'}
 * @param {string} [lang] 目标语言，缺省取 MYLF_LANG / zh-CN
 */
function t(msg, vars, lang) {
  const l = normalize(lang) || currentLang_();
  if (l === FALLBACK) return tpl(msg, vars, l);
  const hit = pickPlural(dict(l)[msg], vars);
  if (hit === undefined) {
    if (process.env.MYLF_I18N_STRICT && /^(1|true|yes|on)$/i.test(process.env.MYLF_I18N_STRICT)) {
      throw new Error('i18n 缺失译文（' + l + '）：' + msg);
    }
    if (!missing.has(msg)) {
      missing.add(msg);
      // 只提示一次，避免刷屏；不影响功能
      if (process.env.MYLF_I18N_WARN !== '0') console.warn('[i18n] 缺少 ' + l + ' 译文：' + msg);
    }
    return tpl(msg, vars, l);
  }
  return tpl(hit, vars, l);
}

/** <html lang> 用的值：zh-CN / en */
function htmlLang(lang) {
  return normalize(lang) || FALLBACK;
}

/**
 * 写入 Cookie 的 Set-Cookie 值。
 *
 * ★ 故意**不设 Max-Age** —— 是个会话 Cookie。为什么：
 *   浏览器里的 Cookie 现在只是「本浏览器的临时选择」（优先级高于账号默认语言），
 *   账号默认语言存在服务端（`user_prefs`，见 src/prefs.js）。
 *   如果这里写死一年，客户端上早就定了语言，之后在账号里改默认语言根本盖不住它 ——
 *   用户会以为「配置没生效」。会话 Cookie 关掉浏览器就没了，正好符合「临时」语义。
 */
function cookieHeader(lang) {
  return COOKIE + '=' + encodeURIComponent(htmlLang(lang)) + '; Path=/; SameSite=Lax';
}

/** 清除语言 Cookie（`?lang=` 把语言定为账号默认时要顺手清掉，否则旧 Cookie 还压着它） */
function clearCookieHeader() {
  return COOKIE + '=; Path=/; Max-Age=0; SameSite=Lax';
}

/** 调色板：供模板侧 t() 与调试用 */
function messages(lang) {
  return dict(lang);
}

/* ------------------------------------------------------------ 模板渲染 */

/**
 * 模板约定（5 个 *.html 都要满足，缺了就按原文发出去）：
 *   <html lang="{{LANG}}">                    ← 替换成 zh-CN / en
 *   <script id="mylf-i18n">{{I18N}}</script>  ← 替换成 {lang, dict} 的 JSON
 * JSON 里的 '<' 转义成 \u003c，避免出现 </script> 提前闭合。
 *
 * 静态壳（导航、表头、按钮、placeholder）在**服务端**按字典替换文本节点和常用属性，
 * 这样模板标记里一个 data-i18n 都不用加；JS 动态拼的文案走浏览器端 T()（src/vendor/i18n.js）。
 * 只有字典里有的词才替换 —— 品牌名、单位、用户数据不会被误翻。
 */
const SKIP_REGIONS = /<script\s+id="mylf-i18n"[\s\S]*?<\/script>|<style\b[\s\S]*?<\/style>|<!--[\s\S]*?-->/gi;
const SCRIPT_REGIONS = /<script\b[^>]*>([\s\S]*?)<\/script>/gi;
const ATTR_RE = /\b(placeholder|title|aria-label|alt)="([^"]*)"/g;

function hit(d, key) {
  const v = d[key];
  if (v !== undefined && typeof v !== 'object') return v;
  // 文本节点里可能带换行和缩进（HTML 排版），压缩空白再查一次 ——
  // 这样重排缩进不会让译文静默失效（漏译会被 scripts/i18n-scan.cjs 抓出来）
  const collapsed = collapse(key);
  if (collapsed !== key) {
    const v2 = d[collapsed];
    if (v2 !== undefined && typeof v2 !== 'object') return v2;
  }
  return null;
}

function collapse(s) {
  return String(s).replace(/\s+/g, ' ').trim();
}

/** 静态壳：整段文本节点 + 常用属性，只认「整段等于词条」 */
function translateMarkupChunk(chunk, d) {
  if (!chunk) return chunk;
  let out = chunk.replace(/>([^<>]+)</g, (m, text) => {
    const key = text.trim();
    if (!key) return m;
    const v = hit(d, key);
    return v === null ? m : '>' + text.replace(key, v) + '<';
  });
  out = out.replace(ATTR_RE, (m, attr, val) => {
    const v = hit(d, val);
    return v === null ? m : attr + '="' + String(v).replace(/"/g, '&quot;') + '"';
  });
  return out;
}

/**
 * 脚本体：只翻「完整文本节点」和「完整字符串字面量」。
 *
 * 判定方式：中文片段两侧必须是 `>` / `<` / 引号 / 反引号 / 串首尾 —— 也就是它自成一段。
 * 反例 `'共 ' + n + ' 笔'` 里「共」「笔」两侧是空格或 1 个字，会被跳过，
 * 这类拼接句必须手工改写成 T('共 {n} 笔', {n}) 才能译通顺。
 *
 * ★ 关键安全性：片段正则只吃中文/中文标点，**永远不含引号、反斜杠、反引号**，
 *   所以替换不可能破坏字符串边界或 JS 语法 —— 这也是放弃「正则包 T()」那版 codemod 的原因
 *   （那版把模板字面量里的 HTML 属性当成了字符串，把 data-act="..." 改成了 data-act=")。
 */
const RUN_RE = /[（「《]?[\u4e00-\u9fa5][\u4e00-\u9fa5，。、：；！？（）「」《》…—]*/g;
const BOUND = new Set(['>', '<', "'", '"', '`', undefined]);

function isBounded(text, offset, len) {
  const prev = offset === 0 ? undefined : text[offset - 1];
  const next = text[offset + len];
  return BOUND.has(prev) && BOUND.has(next);
}

/** 收集脚本体里可翻的词条（扫描器与运行时共用同一套规则，避免假绿灯） */
function collectScriptKeys(text, out) {
  for (const m of text.matchAll(RUN_RE)) {
    if (m[0].length < 2) continue;
    if (!isBounded(text, m.index, m[0].length)) continue;
    out.add(m[0]);
  }
  return out;
}

const LITERAL_RE = /(['"])((?:\\.|(?!\1)[^\\])*?)\1/g;

/**
 * 第二遍：整条字符串字面量作为词条（处理 `'token 换登录'` 这类带 ASCII 前缀/后缀的）。
 * 安全性：只做「内容替换」，且译文若含引号/反斜杠/反引号直接跳过 —— 不改变字面量边界。
 */
function translateLiterals(chunk, d) {
  return chunk.replace(LITERAL_RE, (m, q, body) => {
    if (!/[\u4e00-\u9fa5]/.test(body)) return m;
    if (/[<>\n]/.test(body) || body.length > 80) return m;   // HTML 片段不是词条
    const v = hit(d, body);
    if (v === null) return m;
    if (v.includes(q) || v.includes('\\') || v.includes('`') || v.includes('${')) return m;
    return q + v + q;
  });
}

/** 收集「整条字面量」词条（扫描器复用，保证与运行时同源） */
function collectLiteralKeys(text, out) {
  for (const m of text.matchAll(LITERAL_RE)) {
    const body = m[2];
    if (!/[\u4e00-\u9fa5]/.test(body)) continue;
    if (body.length < 2 || body.length > 80) continue;
    if (/[<>\n]/.test(body)) continue;
    out.add(body);
  }
  return out;
}

function translateScriptChunk(chunk, d) {
  if (!chunk) return chunk;
  const runs = chunk.replace(RUN_RE, (m, offset, whole) => {
    if (m.length < 2) return m;
    if (!isBounded(whole, offset, m.length)) return m;
    const v = hit(d, m);
    return v === null ? m : v;
  });
  return runs;
}

function translateMarkup(src, d) {
  let out = '';
  let last = 0;
  for (const m of src.matchAll(SKIP_REGIONS)) {
    out += translateMarkupChunk(src.slice(last, m.index), d) + m[0];
    last = m.index + m[0].length;
  }
  out += translateMarkupChunk(src.slice(last), d);

  // 第二遍：脚本体（跳过 i18n 配置块本身）
  return out.replace(SCRIPT_REGIONS, (whole, body) => {
    if (/^\s*\{\{I18N\}\}\s*$/.test(body)) return whole;
    return whole.replace(body, translateScriptChunk(body, d));
  });
}

function readTemplate(file) {
  let st;
  try {
    st = fs.statSync(file);
  } catch {
    return null;
  }
  const hit = fileCache.get(file);
  if (hit && hit.mtime === st.mtimeMs) return hit.src;
  const src = fs.readFileSync(file, 'utf8');
  fileCache.set(file, { mtime: st.mtimeMs, src });
  return src;
}

function renderHtml(file, lang) {
  const raw = readTemplate(file);
  if (raw === null) return null;
  const l = htmlLang(lang);
  const d = dict(l);
  const src = l === FALLBACK ? raw : translateMarkup(raw, d);
  const json = JSON.stringify({ lang: l, dict: d }).replace(/</g, '\\u003c');
  return src.split('{{LANG}}').join(l).split('{{I18N}}').join(json);
}

/* ------------------------------------------------------------ 错误消息 */

/**
 * 带 msgid 的错误。
 *
 * 为什么不在 throw 的地方直接 `t(...)`：错误是在**深层的数据层**抛的，那里拿不到
 * 这次请求的语言（MCP 一次 tools/call、HTTP 一次 REST 调用都可能来自不同语言的客户端）。
 * 所以 throw 时只带「msgid + 变量」，到**出口边界**（webapp.js 的 json 响应、
 * server-http.js 的 MCP 错误对象）再用请求语言渲染一次。
 *
 * `message` 固定是中文（源语言）：日志、审计、历史测试里的中文期望值全都不用改，
 * 只有真正发给客户端的那一句会变成英文。
 */
class I18nError extends Error {
  constructor(id, vars) {
    // 固定用源语言（中文）生成 message：日志、审计、历史测试的中文期望值都不受影响；
    // 发给客户端时再 localizeError(e, lang) 渲染成请求语言。
    super(t(id, vars, FALLBACK));
    this.name = 'I18nError';
    this.id = id;
    this.vars = vars || {};
  }
}

/** `throw err('未找到交易 {id}', { id })`，比 `new Error('未找到交易 ' + id)` 安全（不会漏空格） */
function err(id, vars) {
  return new I18nError(id, vars);
}

/**
 * 出口边界用：把错误渲染成请求语言的一句话。
 * 非 I18nError（Node/系统错误）原样返回 —— 不猜、不乱翻。
 */
function localizeError(e, lang) {
  if (!e) return '';
  if (e instanceof I18nError) return t(e.id, e.vars, lang);
  return String(e.message || e);
}

/** 把任意结构的错误对象换成「渲染好的字符串」，用于 JSON 响应 */
function errorPayload(e, lang) {
  return { ok: false, error: localizeError(e, lang) };
}

module.exports = {
  SUPPORTED, FALLBACK, COOKIE,
  normalize, fromAcceptLanguage, fromRequest, fromRequestEx, defaultLang, currentLang: currentLang_, withLang,
  t, dict, messages, htmlLang, cookieHeader, clearCookieHeader, renderHtml,
  collectScriptKeys, translateScriptChunk, collapse, translateLiterals, collectLiteralKeys,
  I18nError, err, localizeError, errorPayload,
};
