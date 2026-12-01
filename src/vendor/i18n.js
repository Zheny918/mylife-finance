/*
 * 浏览器端 i18n（零依赖，被 5 个页面共用）
 *
 * 约定：
 *   - 服务端把 {lang, dict} 的 JSON 塞进 <script id="mylf-i18n" type="application/json">；
 *   - 本文件必须在业务脚本之前加载（模板里紧跟 <meta charset>）；
 *   - 暴露 window.T(msg, vars) 与 window.__MYLF_LANG；
 *   - 缺译文时回退中文原文，并把 msgid 收集到 window.__MYLF_MISS（测试用来兜漏译）。
 *
 * 为什么函数叫 T 而不是 t：模板里 t / tr 早就是循环变量和日期变量（`${f} 至 ${t}`），
 * 叫 t() 会被局部变量遮蔽，1.2.x 那次试点就是这么炸的。
 */
(function () {
  var cfg = window.__MYLF_CFG__ || null;
  if (!cfg) {
    var el = document.getElementById('mylf-i18n');
    if (el && el.textContent) {
      try { cfg = JSON.parse(el.textContent); } catch (e) { cfg = null; }
    }
  }
  if (!cfg) cfg = {};
  var LANG = cfg.lang || 'zh-CN';
  var DICT = cfg.dict || {};

  function fill(s, vars) {
    if (!vars) return s;
    return String(s).replace(/\{(\w+)\}/g, function (m, k) {
      return vars[k] === undefined || vars[k] === null ? m : String(vars[k]);
    });
  }

  function plural(value, vars) {
    if (!value || typeof value !== 'object') return value;
    var n = vars ? Number(vars.n) : NaN;
    if (n === 1 && value.one !== undefined) return value.one;
    return value.other !== undefined ? value.other : value.one;
  }

  window.__MYLF_LANG = LANG;
  window.T = function (msg, vars) {
    if (LANG === 'zh-CN') return fill(msg, vars);
    var hit = plural(DICT[msg], vars);
    if (hit === undefined) {
      (window.__MYLF_MISS = window.__MYLF_MISS || []).push(msg);
      return fill(msg, vars);
    }
    return fill(hit, vars);
  };

  // 日期/数字的本地化格式（en 用 en-US，zh 用 zh-CN）
  window.__MYLF_NUM_LOCALE = LANG === 'en' ? 'en-US' : 'zh-CN';
})();
