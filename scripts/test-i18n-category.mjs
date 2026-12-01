#!/usr/bin/env node
/**
 * 分类英文名（name_en）与「按名解析」的行为测试
 *
 *   MYLF_DATA_DIR=C:/zzytest/_cattest node scripts/test-i18n-category.mjs
 *
 * 覆盖：
 *   1. 全新库：137 个内置分类都带 name_en，且同类型内不重复
 *   2. 按英文名记账 → 落到同一条中文分类上，不新建分类（这是最容易翻车的地方）
 *   3. 按「一级/二级」或「一级 > 二级」路径记账 → 建成两级
 *   4. 老库回填：把 name_en 清空后重新加载 db，应自动补回
 *   5. category_add 传英文名不新建重复；category_update 能改/清英文名
 *
 * 退出码：0 全过；1 有失败项。
 */
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '..');
const require_ = createRequire(import.meta.url);

const DATA_DIR = process.env.MYLF_DATA_DIR;
if (!DATA_DIR) {
  console.log('拒绝运行：请设置 MYLF_DATA_DIR 指向临时目录，例如');
  console.log('  MYLF_DATA_DIR=C:/zzytest/_cattest node scripts/test-i18n-category.mjs');
  process.exit(1);
}
fs.mkdirSync(DATA_DIR, { recursive: true });
process.env.MYLF_I18N_WARN = '0';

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

const db = require_(path.join(ROOT, 'src', 'db.js'));
const tools = require_(path.join(ROOT, 'src', 'tools.js'));
const UID = 'cattest';

const catCount = () => db.db.prepare('SELECT COUNT(*) c FROM categories WHERE user_id = ?').get(UID).c;
const catByName = (name) => db.db.prepare('SELECT * FROM categories WHERE user_id = ? AND name = ?').get(UID, name);

console.log('\n=== 1. 内置分类的英文名 ===');
{
  db.seedCategoriesIfEmpty(UID);
  const rows = db.db.prepare('SELECT name, name_en, type FROM categories WHERE user_id = ?').all(UID);
  ok('内置分类总数是 137', rows.length === 137, rows.length + ' 条');
  const noEn = rows.filter((r) => !r.name_en);
  ok('每个分类都有英文名', noEn.length === 0, noEn.map((r) => r.name).join(', ') || '137/137');
  for (const type of ['EXPENSE', 'INCOME']) {
    const en = rows.filter((r) => r.type === type && r.name_en).map((r) => r.name_en.toLowerCase());
    ok(`${type} 内英文名不重复`, new Set(en).size === en.length, `${en.length} 个`);
  }
  ok('中文名与英文名不是同一套字符串', catByName('外出美食').name_en === 'Dining Out', catByName('外出美食').name_en);
}

console.log('\n=== 2. 按英文名记账落到中文分类上 ===');
{
  const before = catCount();
  const r = tools.txAdd({ userId: UID, account: '测试账户', amount: 88, type: 'EXPENSE', category: 'Dining Out', date: '2026-11-16' });
  ok('记账成功', r.ok === true);
  ok('分类没有新增（复用了内置分类）', catCount() === before, `${before} → ${catCount()}`);
  const tx = db.db.prepare('SELECT category_id FROM transactions WHERE id = ?').get(r.transaction.id);
  ok('挂到「外出美食」上', tx.category_id === catByName('外出美食').id);
  const r2 = tools.txAdd({ userId: UID, account: '测试账户', amount: 20, type: 'EXPENSE', category: 'dining out', date: '2026-11-17' });
  ok('大小写不敏感（dining out）', catCount() === before && r2.ok === true);
}

console.log('\n=== 3. 路径写法 ===');
{
  const before = catCount();
  const r = tools.txAdd({
    userId: UID, account: '测试账户', amount: 12, type: 'EXPENSE',
    category: 'Food & Drink/Late Night', date: '2026-11-18',
  });
  ok('路径记账成功', r.ok === true);
  const child = catByName('Late Night');
  ok('二级分类建成', !!child);
  ok('挂在「食品酒水」下', child && child.parent_id === catByName('食品酒水').id);
  ok('只新增 1 个分类', catCount() === before + 1, `${before} → ${catCount()}`);

  const before2 = catCount();
  tools.txAdd({ userId: UID, account: '测试账户', amount: 30, type: 'EXPENSE', category: 'Food & Drink > Brunch', date: '2026-11-19' });
  ok('「> 」分隔符同样可用', !!catByName('Brunch') && catCount() === before2 + 1);
  ok('父级仍是同一个「食品酒水」', catByName('Brunch').parent_id === catByName('食品酒水').id);
}

console.log('\n=== 4. category_add / category_update ===');
{
  const before = catCount();
  const a = tools.categoryAdd({ userId: UID, name: 'Dining Out', type: 'EXPENSE' });
  ok('新增英文名分类不会造出重复项', catCount() === before, `${before} → ${catCount()}`);
  ok('返回的是内置那条', a.category && a.category.name === '外出美食', a.category && a.category.name);

  const b = tools.categoryAdd({ userId: UID, name: '我的自定义', type: 'EXPENSE', nameEn: 'My Custom' });
  ok('自定义分类写入 nameEn', b.category && b.category.name_en === 'My Custom', b.category && b.category.name_en);

  const u = tools.categoryUpdate({ userId: UID, id: b.category.id, nameEn: 'My Own' });
  ok('category_update 改英文名', u.category && u.category.name_en === 'My Own', u.category && u.category.name_en);
  const u2 = tools.categoryUpdate({ userId: UID, id: b.category.id, nameEn: '' });
  ok('传空字符串可清空英文名', u2.category && !u2.category.name_en, JSON.stringify(u2.category && u2.category.name_en));

  const list = tools.categoryList({ userId: UID });
  ok('category_list 带 nameEn 别名', list.categories.every((c) => 'nameEn' in c));
}

console.log('\n=== 5. 老库回填 ===');
{
  // 模拟老库：把所有 name_en 清空，再让 db.js 重新加载一次
  db.db.prepare("UPDATE categories SET name_en = NULL WHERE user_id = ?").run(UID);
  const cleared = db.db.prepare('SELECT COUNT(*) c FROM categories WHERE user_id = ? AND name_en IS NULL').get(UID).c;
  ok('已清空 name_en', cleared > 0, cleared + ' 条');

  delete require_.cache[require_.resolve(path.join(ROOT, 'src', 'db.js'))];
  const db2 = require_(path.join(ROOT, 'src', 'db.js'));
  // 回填只认「内置分类的中文名」：用户自建的分类（Late Night / Brunch / 我的自定义…）应保持 NULL
  const builtin = new Set(Object.keys(db2.DEFAULT_CATEGORY_EN));
  const rows = db2.db.prepare('SELECT name, name_en FROM categories WHERE user_id = ?').all(UID);
  const builtinLeft = rows.filter((r) => builtin.has(r.name) && !r.name_en);
  const customFilled = rows.filter((r) => !builtin.has(r.name) && r.name_en);
  ok('内置分类全部回填', builtinLeft.length === 0, builtinLeft.map((r) => r.name).join(', ') || '0 条遗漏');
  ok('用户自建分类不被乱填', customFilled.length === 0, customFilled.map((r) => r.name).join(', ') || '0 条误填');
  ok('回填值正确', db2.db.prepare('SELECT name_en FROM categories WHERE user_id = ? AND name = ?').get(UID, '外出美食').name_en === 'Dining Out');
}

console.log(`\n结果：${pass} 通过 / ${failures.length} 失败`);
if (failures.length) {
  console.log('失败项：');
  for (const f of failures) console.log('  - ' + f);
  process.exit(1);
}
