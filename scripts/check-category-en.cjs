// 内置分类英文名完整性检查：每个种子分类都要有英文名，且同 type 内不重名。
// 纯 node，零依赖；有问题退出码 1。
//   node scripts/check-category-en.cjs
'use strict';
const path = require('node:path');
const fs = require('node:fs');

const root = path.join(__dirname, '..');
// 直接读源码里的两棵树，避免 require db.js 触发建库
const src = fs.readFileSync(path.join(root, 'src', 'db.js'), 'utf8');

function grab(name) {
  const start = src.indexOf('const ' + name + ' = {');
  if (start < 0) throw new Error('找不到 ' + name);
  let i = src.indexOf('{', start);
  let depth = 0;
  for (let j = i; j < src.length; j++) {
    if (src[j] === '{') depth++;
    else if (src[j] === '}') {
      depth--;
      if (depth === 0) return src.slice(i, j + 1);
    }
  }
  throw new Error(name + ' 未闭合');
}

const tree = eval('(' + grab('DEFAULT_CATEGORY_TREE') + ')');
const en = eval('(' + grab('DEFAULT_CATEGORY_EN') + ')');

const problems = [];
const seenEn = { EXPENSE: new Map(), INCOME: new Map() };
let total = 0;

for (const type of Object.keys(tree)) {
  for (const parent of Object.keys(tree[type])) {
    const names = [parent, ...tree[type][parent]];
    for (const zh of names) {
      total++;
      const e = en[zh];
      if (!e) {
        problems.push(`缺英文名：${type} / ${zh}`);
        continue;
      }
      const key = e.toLowerCase();
      if (seenEn[type].has(key)) {
        problems.push(`英文重名（同 ${type}）："${e}" 同时对应「${seenEn[type].get(key)}」和「${zh}」`);
      } else {
        seenEn[type].set(key, zh);
      }
    }
  }
}

// 反向：映射表里有没有已经不在树里的僵尸条目
const treeNames = new Set();
for (const type of Object.keys(tree)) {
  for (const parent of Object.keys(tree[type])) {
    treeNames.add(parent);
    for (const ch of tree[type][parent]) treeNames.add(ch);
  }
}
for (const zh of Object.keys(en)) {
  if (!treeNames.has(zh)) problems.push(`多余的英文名（不在分类树里）：${zh}`);
}

console.log(`种子分类 ${total} 个 | 英文名 ${Object.keys(en).length} 条`);
if (problems.length) {
  console.log('问题 ' + problems.length + ' 条：');
  for (const p of problems) console.log('  - ' + p);
  process.exit(1);
}
console.log('每个种子分类都有唯一英文名 ✓');
