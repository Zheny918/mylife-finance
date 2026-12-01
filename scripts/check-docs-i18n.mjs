#!/usr/bin/env node
/**
 * 中英文档一致性门禁（零依赖）
 *
 *   node scripts/check-docs-i18n.mjs
 *
 * 翻译文档最容易出的三种问题，肉眼看不出来：
 *   1. 少翻一节（结构悄悄缩水）—— 比对标题「层级 + 编号」序列，逐位相等才算过
 *   2. 代码块被吃掉或语言标记写错 —— 比对 ``` 围栏数量
 *   3. 英文版里残留未翻的中文 —— 除白名单（示例数据、语言互链文字）外应为 0
 * 另外校验两份英文文档都有回中文的语言互链、中文版有回英文的链接。
 *
 * 退出码：0 全过；1 有失败项。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

let pass = 0;
let fail = 0;
const ok = (name, cond, extra = '') => {
  if (cond) {
    pass++;
    console.log(`  ✓ ${name}${extra ? '  ' + extra : ''}`);
  } else {
    fail++;
    console.log(`  ✗ ${name}${extra ? '  ' + extra : ''}`);
  }
};

/** 逐行切分，同时标出哪些行在 ``` 围栏内 */
function parse(file) {
  const text = fs.readFileSync(file, 'utf8');
  const lines = text.split('\n');
  const headings = [];
  const fences = [];
  let inFence = false;
  let fenceLang = '';
  for (const line of lines) {
    const fence = line.match(/^\s*```(.*)$/);
    if (fence) {
      if (!inFence) {
        inFence = true;
        fenceLang = fence[1].trim();
        fences.push(fenceLang);
      } else {
        inFence = false;
      }
      continue;
    }
    if (inFence) continue;
    const h = line.match(/^(#{1,6})\s+(.*)$/);
    if (h) {
      const num = (h[2].match(/^(\d+(?:\.\d+)*)/) || [, ''])[1];
      headings.push(`${h[1].length}:${num}`);
    }
  }
  if (inFence) throw new Error(`${file}: 代码围栏没有闭合`);
  return { text, lines, headings, fences };
}

/** 结构摘要：形如 2:1 3:3.1 2:2 —— 只有层级和编号，与语言无关 */
const shape = (h) => h.join(' ');

/**
 * 白名单：以下几类中文是「必须原样出现」的，不算漏译
 *  - 语言互链文字（中文）
 *  - 示例数据：分类名、账户名、导入表头别名
 *  - 被引用的产品原始文案：msgid 示例、外部（Octop 连接器）返回的提示原文
 */
const ALLOW = [
  '中文',
  '外出美食',
  '食品酒水',
  '三餐',
  '招商银行',
  '招行',
  '微信',
  '餐饮',
  '日期', // 导入表头别名 日期 / 交易日期
  '交易日期',
  '未找到交易', // err() msgid 示例
  '会被当作公网地址', // Octop 连接器校验返回的原文
  '待结清', // 中文界面状态标签对照
];

function cjkLeftovers(file) {
  const lines = fs.readFileSync(file, 'utf8').split('\n');
  const bad = [];
  let inFence = false;
  lines.forEach((line, i) => {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      return;
    }
    if (!/[\u4e00-\u9fff]/.test(line)) return;
    // 代码块内只查注释外的中文？—— 一律要求：代码块里只允许白名单示例数据
    if (ALLOW.some((w) => line.includes(w))) return;
    bad.push(`${path.relative(ROOT, file)}:${i + 1}  ${line.trim().slice(0, 90)}`);
  });
  return bad;
}

const PAIRS = [
  {
    label: 'README',
    zh: 'README.md',
    en: 'README.en.md',
    zhLink: /\[English\]\(README\.en\.md\)/,
    enLink: /\[(简体中文|中文)\]\(README\.md\)/,
  },
  {
    label: 'OCTOP-DEPLOY',
    zh: 'docs/OCTOP-DEPLOY.md',
    en: 'docs/OCTOP-DEPLOY.en.md',
    zhLink: /\[English\]\(OCTOP-DEPLOY\.en\.md\)/,
    enLink: /\[(简体中文|中文)\]\(OCTOP-DEPLOY\.md\)/,
  },
];

for (const p of PAIRS) {
  const zhPath = path.join(ROOT, p.zh);
  const enPath = path.join(ROOT, p.en);
  console.log(`\n=== ${p.label} ===`);
  ok(`${p.en} 存在`, fs.existsSync(enPath));
  if (!fs.existsSync(enPath)) continue;

  const zh = parse(zhPath);
  const en = parse(enPath);

  // 1. 标题结构：层级 + 编号序列逐位相等
  const zhS = shape(zh.headings);
  const enS = shape(en.headings);
  if (zhS === enS) {
    ok('标题层级与编号一一对应', true, `${zh.headings.length} 个标题`);
  } else {
    ok('标题层级与编号一一对应', false, `${zh.headings.length} vs ${en.headings.length}`);
    const a = zh.headings;
    const b = en.headings;
    for (let i = 0; i < Math.max(a.length, b.length); i++) {
      if (a[i] !== b[i]) {
        console.log(`      首个差异 #${i + 1}: 中文 ${a[i] || '(缺)'} / 英文 ${b[i] || '(缺)'}`);
        break;
      }
    }
  }

  // 2. 代码块数量与语言标记
  ok(
    '代码块数量与语言标记一致',
    zh.fences.length === en.fences.length && zh.fences.every((f, i) => f === en.fences[i]),
    `中文 ${zh.fences.length} / 英文 ${en.fences.length}`
  );

  // 3. 语言互链
  ok('中文版链到英文版', p.zhLink.test(zh.text));
  ok('英文版链回中文版', p.enLink.test(en.text));

  // 4. 英文版无残留中文
  const left = cjkLeftovers(enPath);
  ok(
    '英文版无残留未译中文（白名单除外）',
    left.length === 0,
    left.length ? `\n      ${left.slice(0, 8).join('\n      ')}` : ''
  );

  // 5. 行数量级不能腰斩（防「翻了一半」）
  const ratio = en.lines.length / zh.lines.length;
  ok('篇幅相当（英文/中文行数比 ≥ 0.6）', ratio >= 0.6, `${en.lines.length} / ${zh.lines.length} = ${ratio.toFixed(2)}`);
}

console.log(`\n结果：${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
