#!/usr/bin/env node
/**
 * 校验 ost_vnext/ost_rules_config.js 与 HJF/KPS 架构 1:1 对齐且物理隔离无冲突
 */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import OST_VNEXT_CONFIG, {
  OST_VNEXT_CORE,
  OST_VNEXT_COLS_14,
  OST_VNEXT_HEADERS_14,
  OST_VNEXT_STORAGE,
  OST_VNEXT_DEPT_MAPS,
  OST_VNEXT_WAREHOUSE_RULES,
  OST_VNEXT_USAGE_SUBJECT_RULES,
  OST_VNEXT_OUTBOUND_EXPORT_CONFIG
} from './ost_rules_config.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const rootDir = path.resolve(__dirname, '..');

// 1. 14 列对齐校验
assert.equal(OST_VNEXT_COLS_14.length, 14, 'OST_VNEXT_COLS_14 must have 14 columns');
assert.equal(OST_VNEXT_HEADERS_14.length, 14, 'OST_VNEXT_HEADERS_14 must have 14 headers');
const hjfHtml = fs.readFileSync(path.join(rootDir, 'hjf_lab_embed.html'), 'utf8');
assert.ok(hjfHtml.includes('"车间", "领料人", "仓库", "物料编码"'), 'HJF reference headers intact');

// 2. 32 个车间校验 & 安环 = HSE (SAFETY) & 领料人零污染
assert.equal(OST_VNEXT_DEPT_MAPS.length, 32, 'OST_VNEXT_DEPT_MAPS must have 32 workshops matching HJF');
const hseDept = OST_VNEXT_DEPT_MAPS.find(d => d.std === '安环部');
assert.ok(hseDept, '安环部 preset must exist');
assert.equal(hseDept.prefix, 'HSE (SAFETY)', 'OST 安环部 prefix must be HSE (SAFETY)');
assert.ok(hseDept.keys.includes('HSE') && hseDept.keys.includes('SAFETY'), '安环部 keys must cover HSE and SAFETY');

const whDept = OST_VNEXT_DEPT_MAPS.find(d => d.std === '仓储物流部');
assert.ok(whDept && whDept.prefix === '' && whDept.noPrefix === true, '仓储物流部 must have empty prefix');

for (const d of OST_VNEXT_DEPT_MAPS) {
  assert.ok(Array.isArray(d.persons) && d.persons.length === 0, `Workshop ${d.std} must not hardcode HJF persons`);
  assert.ok(d.std && typeof d.rank === 'number', `Workshop ${d.std} must have std and numeric rank`);
}

// 3. 存储物理隔离校验（绝不与 HJF / KPS 撞键）
assert.equal(OST_VNEXT_STORAGE.indexedDbName, 'OST_Ledger_DB_v1');
assert.notEqual(OST_VNEXT_STORAGE.indexedDbName, 'HJF_Ledger_DB_v292');
assert.notEqual(OST_VNEXT_STORAGE.indexedDbName, 'KPS_Ledger_DB_v1');
for (const [k, v] of Object.entries(OST_VNEXT_STORAGE.d1Keys)) {
  assert.ok(!v.startsWith('hjf_') && !v.startsWith('kps_'), `D1 key ${k}=${v} must not collide with HJF/KPS`);
}
assert.equal(OST_VNEXT_STORAGE.d1Keys.personCache, 'ost_dept_persons_v1', 'Must inherit live OST person cache');

// 4. 关键规则完整性校验
assert.equal(OST_VNEXT_WAREHOUSE_RULES.gasLitersPerBottle, 40);
assert.equal(OST_VNEXT_USAGE_SUBJECT_RULES.strictGuards.canteenSubjectOnlyForCanteen, true);
assert.equal(OST_VNEXT_USAGE_SUBJECT_RULES.strictGuards.medicalSubjectOnlyForClinic, true);
assert.equal(OST_VNEXT_USAGE_SUBJECT_RULES.strictGuards.rejectedDoNotBlockDedup, true);
assert.equal(OST_VNEXT_OUTBOUND_EXPORT_CONFIG.headers16.length, 16);
assert.equal(OST_VNEXT_OUTBOUND_EXPORT_CONFIG.headers14.length, 14);
assert.ok(OST_VNEXT_CONFIG && OST_VNEXT_CORE.companyKey === 'ost_vnext');
assert.equal(OST_VNEXT_CONFIG.p9.enabled, true, 'P9 must be preserved in OST vNext');
assert.equal(OST_VNEXT_CONFIG.p9.p9LocCode, '2105', 'P9 location code must remain 2105');
assert.equal(OST_VNEXT_CONFIG.p9.subTabs.length, 6, 'OST vNext must have 6 sub-tabs including P9核对 & P9总账');

console.log('OST vNext rules verification PASSED (14 cols, 32 workshops w/ HSE (SAFETY), P9 preserved, zero HJF person leakage, full storage isolation)');
