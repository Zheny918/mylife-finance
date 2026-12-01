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

  /* ------------------------------------------------------------ 语言切换按钮
   *
   * 语义（和 src/i18n.js 顶部的三层解析对齐）：
   *   按钮 = **只改当前浏览器**（写会话 Cookie `mylf_lang` 后重载），不动账号默认语言。
   *   要改「默认」（换设备也生效）就在地址栏用一次 `?lang=en`，或写进 MCP 连接器地址。
   *
   * 为什么不在服务端渲染 active 态：模板要在中英两套渲染里保持完全一致（i18n 门禁按结构比对），
   * 少一处按语言分叉就少一处漏翻的机会。
   */
  function wireLangSwitch() {
    var box = document.getElementById && document.getElementById('langSwitch');
    if (!box || !box.querySelectorAll) return;
    var btns = box.querySelectorAll('[data-lang]');
    for (var i = 0; i < btns.length; i++) {
      (function (b) {
        var on = b.getAttribute('data-lang') === LANG;
        if (on && b.classList) b.classList.add('active');
        if (!on && b.classList) b.classList.remove('active');
        if (b.setAttribute) b.setAttribute('aria-current', on ? 'true' : 'false');
        if (typeof b.addEventListener !== 'function') return;
        b.addEventListener('click', function () {
          var to = b.getAttribute('data-lang');
          // 会话 Cookie（不设 max-age）：关掉浏览器就回到账号默认语言
          document.cookie = 'mylf_lang=' + encodeURIComponent(to) + '; path=/; samesite=lax';
          window.location.reload();
        });
      })(btns[i]);
    }
  }

  // 桩 DOM（测试）里不一定有 addEventListener，别为了一个按钮把整页脚本搞崩
  if (document.readyState === 'loading' && typeof document.addEventListener === 'function') {
    document.addEventListener('DOMContentLoaded', wireLangSwitch);
  } else {
    wireLangSwitch();
  }
})();
