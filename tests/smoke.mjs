import fs from 'fs';
import vm from 'vm';
import assert from 'assert';
import { onRequestGet, onRequestPost, onRequestDelete } from '../functions/api/ocr-shot.js';
import { runLayoutStandardsCheck } from './layout_standards.mjs';

function extractInlineScripts(htmlPath) {
  const html = fs.readFileSync(htmlPath, 'utf8');
  return [...html.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)]
    .filter(m => !/src\s*=/.test(m[0].split('>')[0]))
    .map(m => m[1]);
}

function makeDomMock() {
  const noopEl = () => ({
    style: {},
    children: [],
    classList: { add() {}, remove() {}, contains: () => true, toggle() {} },
    addEventListener() {},
    removeEventListener() {},
    querySelector: () => null,
    querySelectorAll: () => [],
    closest: () => null,
    appendChild() {},
    remove() {},
    value: '',
    checked: false,
    textContent: '',
    innerHTML: '',
    dataset: {}
  });
  const doc = {
    getElementById: () => noopEl(),
    querySelector: () => noopEl(),
    querySelectorAll: () => [],
    createElement: () => noopEl(),
    addEventListener() {},
    removeEventListener() {},
    body: noopEl(),
    activeElement: { tagName: 'BODY', isContentEditable: false }
  };
  const ctx = {
    window: {},
    document: doc,
    navigator: {},
    location: { hostname: 'workbench-lab.pages.dev', protocol: 'https:', search: '', href: 'https://workbench-lab.pages.dev/', pathname: '/' },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    sessionStorage: { getItem: () => null, setItem() {} },
    URL: { createObjectURL: () => 'blob:mock', revokeObjectURL() {} },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {},
    requestAnimationFrame: () => 0,
    fetch: async () => new Response('{}'),
    setTimeout,
    clearTimeout,
    setInterval: () => 0,
    clearInterval() {},
    CustomEvent: class {},
    console
  };
  ctx.window = ctx;
  ctx.self = ctx;
  ctx.parent = ctx;
  return { ctx, doc, noopEl };
}

// 1. Syntax check all JS + HTML inline scripts
const jsFiles = [
  'core_utils.js',
  'shared_ledger_engine.js',
  'modules/mod_hjf_embed.js',
  'modules/mod_kps_embed.js',
  'modules/mod_16col_yellow.js',
  'modules/mod_yellow_slip.js',
  'modules/mod_photo_check.js',
  'modules/mod_ost.js',
  'modules/ost_ledger_v41.js'
];
for (const f of jsFiles) {
  new vm.Script(fs.readFileSync(f, 'utf8'), { filename: f });
}
for (const htmlFile of ['index.html', 'hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
  const scripts = extractInlineScripts(htmlFile);
  scripts.forEach((s, i) => new vm.Script(s, { filename: `${htmlFile}#script${i}` }));
}
console.log('[1/5] Syntax check PASSED (all JS + HTML inline scripts + ESM ocr-shot.js)');

// 2. /api/ocr-shot Pages Function (unconfigured + Gemini flagship cascade + AQ. Vertex fallback + 429->Zhipu Free failover + smart_route)
{
  const gJson = await (await onRequestGet({ env: {} })).json();
  assert.strictEqual(gJson.ok, true);
  assert.strictEqual(gJson.configured, false);
  assert.strictEqual(gJson.models[0], 'gemini-4-hydrogen', 'Primary high-capability model must lead cascade');

  const gFreeOnly = await (await onRequestGet({ env: { ZHIPU_API_KEY: 'zp-free-test', QWEN_API_KEY: 'qw-free-test' } })).json();
  assert.strictEqual(gFreeOnly.configured, true);
  assert.strictEqual(gFreeOnly.backupProviders.length, 2);
  assert.strictEqual(gFreeOnly.backupProviders[0].id, 'zhipu-free');
  assert.strictEqual(gFreeOnly.backupProviders[0].models[0], 'glm-4.6v-flash');

  const pUnconf = await (await onRequestPost({
    request: new Request('https://x/api/ocr-shot', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ imageBase64: 'AAAA', mimeType: 'image/png', module: 'hjf' })
    }),
    env: {}
  })).json();
  assert.strictEqual(pUnconf.configured, false);

  const origFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url, key: init.headers['x-goog-api-key'] });
    if (url.includes('generativelanguage.googleapis.com')) {
      return new Response('Forbidden', { status: 403 });
    }
    return new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              isControlCard: false,
              meta: { date: '2026.12.14', dept: '水系统', person: '卢亚辉', warehouse: '', pickupFlag: '补单' },
              rows: [
                { code: '03000003169', name: '2026.12.14 非氧化性杀菌剂', spec: 'SCT991', unit: '吨', qty: '15', remark: '水池调节水质用', pickupFlag: '补单' },
                { code: '03000003180', name: '缓蚀阻垢剂', spec: 'ISCT3210', unit: '吨', qty: '20,00', remark: '水池调节水质用', pickupFlag: '补单' }
              ]
            })
          }]
        }
      }]
    }), { status: 200 });
  };
  try {
    const jOk = await (await onRequestPost({
      request: new Request('https://x/api/ocr-shot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: 'AAAA', mimeType: 'image/png', module: 'hjf', mode: 'auto' })
      }),
      env: { GEMINI_API_KEY: 'AQ.Ab8SmokeTestKey' }
    })).json();
    assert.strictEqual(jOk.ok, true);
    assert.strictEqual(jOk.tier, 'primary');
    assert.strictEqual(jOk.fallbackUsed, false);
    assert.strictEqual(calls.length, 2);
    assert.strictEqual(jOk.data.meta.date, '2026-12-14');
    assert.strictEqual(jOk.data.rows[0].name, '非氧化性杀菌剂');
    assert.strictEqual(jOk.data.rows[1].qty, '20');

    // Verify Gemini 429 quota exhaustion automatically fails over to Tier 2 Free Backup AI (Zhipu GLM-4.6V-Flash with thinking disabled)
    const failoverLog = [];
    globalThis.fetch = async (url, init) => {
      failoverLog.push(url);
      if (url.includes('generativelanguage.googleapis.com')) {
        return new Response('RESOURCE_EXHAUSTED: quota exceeded', { status: 429 });
      }
      if (url.includes('open.bigmodel.cn')) {
        const reqBody = JSON.parse(init.body);
        assert.strictEqual(reqBody.model, 'glm-4.6v-flash');
        assert.deepStrictEqual(reqBody.thinking, { type: 'disabled' }, 'glm-4.6v-flash must disable slow thinking for fast OCR');
        assert.strictEqual(init.headers.Authorization, 'Bearer zhipu-free-key');
        return new Response(JSON.stringify({
          choices: [{
            message: {
              content: '```json\n' + JSON.stringify({
                isControlCard: false,
                routing: { docType: 'gas_borrow', company: 'HJF', targetMod: 'mod_gas_borrow', confidence: 'high', summary: 'HJF 电炉一车间 氧气领用单' },
                meta: { date: '2026-12-28', dept: '电炉一车间', person: '李广' },
                rows: [{ code: '', name: '氧气', spec: '', unit: '瓶', qty: '10', remark: '生产切割用' }]
              }) + '\n```'
            }
          }]
        }), { status: 200 });
      }
      return new Response('Unexpected URL', { status: 500 });
    };
    const jFailover = await (await onRequestPost({
      request: new Request('https://x/api/ocr-shot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: 'AAAA', mimeType: 'image/png', module: 'global', mode: 'smart_route' })
      }),
      env: { GEMINI_API_KEY: 'gm-exhausted', ZHIPU_API_KEY: 'zhipu-free-key' }
    })).json();
    assert.strictEqual(jFailover.ok, true, '429 on Gemini must fail over to Zhipu free backup');
    assert.strictEqual(jFailover.engine, 'zhipu-free');
    assert.strictEqual(jFailover.model, 'glm-4.6v-flash');
    assert.strictEqual(jFailover.tier, 'backup-free');
    assert.strictEqual(jFailover.fallbackUsed, true);
    assert.strictEqual(jFailover.data.routing.targetMod, 'mod_gas_borrow');
    assert.strictEqual(jFailover.data.routing.docType, 'gas_borrow');
    assert.ok(failoverLog.some(u => u.includes('gemini-4-hydrogen')), 'Should try gemini-4-hydrogen first');
    assert.ok(failoverLog.some(u => u.includes('open.bigmodel.cn')), 'Should fail over to Zhipu BigModel');

    // Verify smart_route deterministic guardrails (Yellow Slip CCHF -> mod_yellow_slip; KPS dept -> mod_kps_embed)
    globalThis.fetch = async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              isControlCard: false,
              routing: { docType: 'unknown', company: '', targetMod: 'mod_hjf_embed', confidence: 'low', summary: '' },
              meta: { docNo: 'CCHF202612280001', date: '2026-12-28', dept: '电炉一车间' },
              rows: [{ code: '03000003121', name: '脱模剂', unit: '吨', qty: '5' }]
            })
          }]
        }
      }]
    }), { status: 200 });
    const jRouteYellow = await (await onRequestPost({
      request: new Request('https://x/api/ocr-shot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: 'AAAA', mimeType: 'image/jpeg', module: 'global', mode: 'smart_route' })
      }),
      env: { GEMINI_API_KEY: 'test-key' }
    })).json();
    assert.strictEqual(jRouteYellow.data.routing.targetMod, 'mod_yellow_slip', 'CCHF docNo guardrail must route to mod_yellow_slip');
    assert.strictEqual(jRouteYellow.data.routing.company, 'HJF');
    assert.strictEqual(jRouteYellow.data.routing.confidence, 'high');

    globalThis.fetch = async () => new Response(JSON.stringify({
      candidates: [{
        content: {
          parts: [{
            text: JSON.stringify({
              isControlCard: false,
              routing: { docType: 'requisition', company: '', targetMod: 'mod_hjf_embed', confidence: 'high', summary: '' },
              meta: { date: '2026-12-28', dept: '电炉三车间', person: '张三' },
              rows: [{ code: '05000112233', name: '耐火砖', unit: '块', qty: '100' }]
            })
          }]
        }
      }]
    }), { status: 200 });
    const jRouteKps = await (await onRequestPost({
      request: new Request('https://x/api/ocr-shot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: 'AAAA', mimeType: 'image/jpeg', module: 'global', mode: 'smart_route' })
      }),
      env: { GEMINI_API_KEY: 'test-key' }
    })).json();
    assert.strictEqual(jRouteKps.data.routing.company, 'KPS');
    assert.strictEqual(jRouteKps.data.routing.targetMod, 'mod_kps_embed', 'KPS dept guardrail must route to mod_kps_embed');

    // Verify mode:'slip' is honored (never downgraded to auto/controlCard) and preserves meta.remark + multi-row
    globalThis.fetch = async () => ({
      ok: true,
      text: async () => JSON.stringify({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                isControlCard: true,
                meta: { docNo: 'CCHF2026121600015711', date: '2026-12-16', dept: '电炉一车间', remark: 'FURNACE 1 李广' },
                rows: [
                  { code: '03000003121', name: '脱模剂', unit: '吨', qty: '15.6' },
                  { code: '03000003121', name: '脱模剂', unit: '吨', qty: '13.2' }
                ]
              })
            }]
          }
        }]
      })
    });
    const rSlip = await onRequestPost({
      request: new Request('https://x/api/ocr-shot', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ imageBase64: 'data:image/jpeg;base64,AAAA', module: 'hjf', mode: 'slip' })
      }),
      env: { GEMINI_API_KEY: 'test-key' }
    });
    const jSlip = await rSlip.json();
    assert.strictEqual(jSlip.ok, true);
    assert.strictEqual(jSlip.data.isControlCard, false, 'mode=slip must force isControlCard=false');
    assert.strictEqual(jSlip.data.meta.dept, '电炉一车间');
    assert.strictEqual(jSlip.data.meta.remark, 'FURNACE 1 李广');
    assert.strictEqual(jSlip.data.rows.length, 2, 'mode=slip must preserve all rows');
    assert.strictEqual(jSlip.data.rows[0].code, '03000003121');
    assert.ok(jSlip.recordId, 'Successful OCR must return recordId');

    // Verify GET ?history=1 returns stats + recorded entries, and DELETE removes single record
    const jHist = await (await onRequestGet({
      request: new Request('https://x/api/ocr-shot?history=1'),
      env: { GEMINI_API_KEY: 'test-key', ZHIPU_API_KEY: 'zhipu-free-key' }
    })).json();
    assert.strictEqual(jHist.ok, true);
    assert.ok(jHist.stats && jHist.stats.today.total >= 4, 'Today stats must accumulate OCR calls');
    assert.ok(Array.isArray(jHist.records) && jHist.records.some(r => r.id === jSlip.recordId), 'History records must include latest OCR call');
    const jDel = await (await onRequestDelete({
      request: new Request(`https://x/api/ocr-shot?history=1&id=${encodeURIComponent(jSlip.recordId)}`, { method: 'DELETE' }),
      env: {}
    })).json();
    assert.strictEqual(jDel.ok, true);
    const jHistAfter = await (await onRequestGet({
      request: new Request('https://x/api/ocr-shot?history=1'),
      env: {}
    })).json();
    assert.ok(!jHistAfter.records.some(r => r.id === jSlip.recordId), 'Deleted record must be removed from history');
  } finally {
    globalThis.fetch = origFetch;
  }
  console.log('[2/5] /api/ocr-shot (Gemini flagship + 429->Zhipu Free failover + smart_route + history/quota) PASSED');
}

// 3. core_utils.js pure-clipboard image guard + local OCR anti-pollution + stock calibration
{
  const { ctx, doc } = makeDomMock();
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('core_utils.js', 'utf8'), ctx);
  const ocr = ctx.WB.ScreenshotOcr;

  const mkEvt = ({ plain = '', html = '', hasImg = true, targetTag = 'DIV', activeTag = 'BODY', defaultPrevented = false }) => {
    doc.activeElement = { tagName: activeTag, isContentEditable: false };
    return {
      defaultPrevented,
      target: { tagName: targetTag, isContentEditable: false },
      clipboardData: {
        getData: t => (t === 'text/plain' ? plain : t === 'text/html' ? html : ''),
        items: hasImg ? [{ kind: 'file', type: 'image/png', getAsFile: () => ({ name: 'a.png', type: 'image/png', size: 512 }) }] : []
      }
    };
  };
  assert.strictEqual(ocr.extractPureClipboardImages(mkEvt({ plain: '03000003169', html: '<table><tr><td>03000003169</td></tr></table>' })).length, 0);
  assert.strictEqual(ocr.extractPureClipboardImages(mkEvt({ targetTag: 'INPUT', activeTag: 'INPUT' })).length, 0);
  assert.strictEqual(ocr.extractPureClipboardImages(mkEvt({})).length, 1);

  const stockDb = new Map([
    ['03000003169', { code: '03000003169', name: '非氧化性杀菌剂', spec: 'SCT991', unit: '吨', warehouse: '辅料仓', hint: '✅' }],
    ['03000003180', { code: '03000003180', name: '缓蚀阻垢剂', spec: 'ISCT3210', unit: '吨', warehouse: '辅料仓', hint: '✅' }]
  ]);
  const parsed = ocr.parseOcrText(
    '2026.12.14 | 卢亚辉 | 03000003169 | 非氧化性杀菌剂 | 吨 | 15 | 水系统 | 水池调节水质用 | 补单\n' +
    '3000003180 | 乱码 | 吨 | 20 | 水池调节水质用 | 补单',
    { knownPersons: ['卢亚辉'], lookupByCode: c => stockDb.get(c) || null }
  );
  assert.strictEqual(parsed.rows[0].code, '03000003169');
  assert.strictEqual(parsed.rows[0].name, '非氧化性杀菌剂');
  assert.strictEqual(parsed.rows[1].code, '03000003180');
  assert.strictEqual(parsed.rows[1].name, '缓蚀阻垢剂');
  console.log('[3/5] core_utils.js paste guard + local OCR + stock calibration PASSED');
}

// 4. HJF + KPS with shared_ledger_engine.js (gas 40L parity + dept->person + paste guard)
function bootEmbedWithShared(htmlPath) {
  const { ctx } = makeDomMock();
  vm.createContext(ctx);
  for (const s of extractInlineScripts(htmlPath)) {
    vm.runInContext(s, ctx);
  }
  vm.runInContext(fs.readFileSync('shared_ledger_engine.js', 'utf8'), ctx);
  return ctx;
}
{
  const hjf = bootEmbedWithShared('hjf_lab_embed.html');
  assert.strictEqual(hjf.__LEDGER_CFG__.module, 'hjf');
  const deptCfg = hjf.resolveDeptConfig('汽修厂', '王龙');
  const rO2 = hjf.classifyRow({ code: '', name: '氧气', spec: '', qty: '20', unit: '', warehouse: '不在账', person: '王龙', remark: '', rawDept: '汽修厂' }, deptCfg, '2026-12-14', 1);
  const rC2H2 = hjf.classifyRow({ code: '', name: '乙炔', spec: '', qty: '20', unit: '', warehouse: '不在账', person: '王龙', remark: '', rawDept: '汽修厂' }, deptCfg, '2026-12-14', 2);
  const rCo2 = hjf.classifyRow({ code: '05000119579', name: '二氧化碳', spec: '', qty: '15', unit: '', warehouse: '不在账', person: '王龙', remark: '', rawDept: '汽修厂' }, deptCfg, '2026-12-14', 3);
  assert.strictEqual(rO2.code, '05000120340');
  assert.strictEqual(rO2.warehouse, '自制材料仓');
  assert.strictEqual(rO2.remark, '空瓶换满瓶20瓶');
  assert.strictEqual(rC2H2.qty, '800');
  assert.strictEqual(rC2H2.unit, '升');
  assert.strictEqual(rCo2.qty, '600');
  assert.strictEqual(rCo2.remark, '空瓶换满瓶15瓶');
  const rAr5 = hjf.classifyRow({ code: '05000099999', name: '氩气', spec: '', qty: '5', unit: '瓶', warehouse: '综合仓', person: '王龙', remark: '汽机检修空瓶换满瓶 自提', rawDept: '汽修厂' }, deptCfg, '2026-12-15', 4);
  const rAr7 = hjf.classifyRow({ code: '05000099999', name: '氩气', spec: '', qty: '7', unit: '瓶', warehouse: '综合仓', person: '王龙', remark: '锅炉检修空瓶换满瓶 自提', rawDept: '汽修厂' }, deptCfg, '2026-12-15', 5);
  const rPropane = hjf.classifyRow({ code: '05000088888', name: '丙烷', spec: '', qty: '3', unit: '瓶', warehouse: '综合仓', person: '王龙', remark: '食堂专用', rawDept: '汽修厂' }, deptCfg, '2026-12-15', 6);
  const rArrestor = hjf.classifyRow({ code: '05000119658', name: '[停用]氧气回火器', spec: 'HF-2', qty: '10', unit: '个', warehouse: '通用仓', person: '刘俊飞', remark: 'JETTY HJF 维修用', rawDept: '码头运营中心公共' }, deptCfg, '2026-12-17', 7);
  assert.strictEqual(rAr5.remark, '空瓶换满瓶5瓶');
  assert.strictEqual(rAr5.pickup, '自取');
  assert.strictEqual(rAr5.code, '05000099999');
  assert.strictEqual(rAr7.remark, '空瓶换满瓶7瓶');
  assert.strictEqual(rAr7.pickup, '自取');
  assert.strictEqual(rPropane.remark, '食堂专用');
  assert.ok(!rArrestor.remark.includes('空瓶换满瓶'), `氧气回火器 remark must not become 空瓶换满瓶, got: ${rArrestor.remark}`);
  assert.strictEqual(rArrestor.code, '05000119658');
  assert.strictEqual(rArrestor.warehouse, '通用仓');
  const grouped = hjf.sortAndInsertBlankRows([
    { ...rC2H2, date: '2026-12-15' },
    { ...rArrestor, date: '2026-12-15' },
    { ...rO2, date: '2026-12-15' },
    { ...rAr5, date: '2026-12-15' }
  ]);
  assert.strictEqual(grouped.length, 5, `Expected 1 non-gas + 1 blank + 3 contiguous gases = 5 rows, got ${grouped.length}`);
  assert.strictEqual(grouped[0].code, '05000119658');
  assert.strictEqual(grouped[1]._isBlank, true);
  assert.ok(!grouped[2]._isBlank && !grouped[3]._isBlank && !grouped[4]._isBlank, 'All 5-gas rows must be contiguous with no blank row between 综合仓 and 自制材料仓');
  assert.deepStrictEqual(Array.from(hjf.resolveHjfDefaultPersonsForDept('汽修厂').persons), ['王龙']);

  const kps = bootEmbedWithShared('kps_lab_embed.html');
  assert.strictEqual(kps.__LEDGER_CFG__.module, 'kps');
  const kpsDept = kps.resolveDeptConfig('电炉三车间', '徐开通');
  const kAr5 = kps.classifyRow({ code: '05000099999', name: '氩气', spec: '', qty: '5', unit: '瓶', warehouse: '综合仓', person: '徐开通', remark: '炉前检修 自提', rawDept: '电炉三车间' }, kpsDept, '2026-12-15', 1);
  assert.strictEqual(kAr5.remark, '空瓶换满瓶5瓶');
  assert.strictEqual(kAr5.pickup, '自取');
  assert.deepStrictEqual(Array.from(kps.resolveHjfDefaultPersonsForDept('电炉三车间').persons), ['徐开通']);
  assert.deepStrictEqual(Array.from(kps.resolveHjfDefaultPersonsForDept('煤气站三车间').persons), ['李娟', '郑春梅', '啊乐飞']);
  console.log('[4/5] HJF & KPS + shared_ledger_engine.js (5-gas remark + 40L + dept->person + paste guard) PASSED');
}

// 5. OST P9 + Permanent Ledger (no DUPLICATE alert, SHORTAGE kept, mixed boxes marked 部分出库)
{
  const storeMap = new Map();
  const { ctx, noopEl } = makeDomMock();
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('core_utils.js', 'utf8'), ctx);
  ctx.WB.Store.load = async k => storeMap.get(k) || null;
  ctx.WB.Store.save = async (k, v) => { storeMap.set(k, v); };
  ctx.WB.Utils.toast = () => {};
  let capturedTable = null;
  ctx.WB.Utils.renderPagedTable = (_el, opts) => { capturedTable = opts; };
  vm.runInContext(fs.readFileSync('modules/ost_ledger_v41.js', 'utf8'), ctx);

  const L = ctx.OstLedgerV41;
  const payload = {
    sourceFile: 'OST380_P9_SMOKE.xlsx',
    sheetName: '横版',
    docType: 'OST380领用单',
    reqNo: 'NO_SMOKE',
    reqDate: '2026-12-14',
    department: 'OST4×380电厂',
    requester: '张三',
    items: [
      { seq: '1', materialCode: '1001P20304262', materialName: '钢管', spec: '', unit: '根', qty: 817, boxMark: 'OST-SDDQ-331-2/4', hasStockOnScreen: true, totalStock: 30, stockShortage: 787 },
      { seq: '2', materialCode: '1001P99999999', materialName: '未入库件', spec: '', unit: '套', qty: 3, boxMark: 'OST-SDDQ-331-2/4', hasStockOnScreen: false, totalStock: 0, stockShortage: 0 }
    ]
  };
  await L.syncP9PayloadAuto(payload);
  await L.syncP9PayloadAuto({ ...payload, sourceFile: 'OST380_P9_SMOKE_DUP.xlsx', reqNo: 'NO_SMOKE_2' });
  const alerts = await L.refreshHealthWithStock();
  assert.ok(!alerts.some(a => a.code === 'DUPLICATE'));
  assert.ok(alerts.some(a => a.code === 'SHORTAGE'));
  assert.ok(alerts.some(a => a.code === 'PARTIAL_BOX' && a.title.includes('部分出库')));

  let html = '';
  await L.mount({ isConnected: true, set innerHTML(v) { html = v; }, get innerHTML() { return html; }, querySelector: () => noopEl(), querySelectorAll: () => [] });
  assert.ok(/混合箱<\/span>\s*<b[^>]*>4<\/b>/.test(html), `expected 混合箱 4 chip in rendered HTML`);
  const realRows = capturedTable.rows.filter(r => r[0]);
  assert.ok(realRows.every(r => r[15] === '部分出库（同一唛头混合箱）'));
  console.log('[5/6] OST P9 + Permanent Ledger (部分出库 + no DUPLICATE + SHORTAGE kept) PASSED');
}

// 6. Latency / P9 concurrent hydration & CK sync / D1 mod_ost_ledger permission / Photo Check local IDB
{
  const { canAccessModKey } = await import('../functions/api/data/_d1_lib.js');
  const ostUser = { role: 'user', allowedMods: ['mod_ost'] };
  const hjfUser = { role: 'user', allowedMods: ['mod_hjf_embed'] };
  assert.strictEqual(canAccessModKey(ostUser, 'mod_ost_ledger'), true);
  assert.strictEqual(canAccessModKey(ostUser, 'ost_ledger_v41'), true);
  assert.strictEqual(canAccessModKey(hjfUser, 'mod_ost_ledger'), false);

  const storeMap = new Map([
    ['mod_ost_ledger', {
      docs: [{
        id: 'existing_doc_1',
        sourceFile: 'OLD_P9.xlsx',
        sheetName: '横版',
        docType: 'OST380领用单',
        reqNo: 'OLD_1',
        reqDate: '2026-12-10',
        department: 'OST4×380电厂',
        requesters: '李四',
        addedAt: 1000,
        items: [{ uid: 'u1', seq: '1', materialCode: '1001P00000001', materialName: '旧件', spec: '', unit: '个', qty: 2, boxMark: '', normBox: '', hasStockOnScreen: true, allocated: 2, ckNos: ['CK261210001'], sysDates: ['2026-12-10'], requester: '李四' }]
      }],
      errors: [],
      lastUpdatedAt: 1000
    }]
  ]);
  const { ctx } = makeDomMock();
  vm.createContext(ctx);
  vm.runInContext(fs.readFileSync('core_utils.js', 'utf8'), ctx);
  ctx.WB.Store.load = async k => {
    await new Promise(r => setTimeout(r, 30));
    return storeMap.get(k) || null;
  };
  ctx.WB.Store.save = async (k, v) => { storeMap.set(k, v); };
  ctx.WB.Utils.toast = () => {};
  vm.runInContext(fs.readFileSync('modules/ost_ledger_v41.js', 'utf8'), ctx);

  const L = ctx.OstLedgerV41;
  const newPayload = {
    sourceFile: 'NEW_P9_RACE.xlsx',
    sheetName: '横版',
    docType: 'OST380领用单',
    reqNo: 'RACE_01',
    reqDate: '2026-10-30',
    department: 'OST4×380电厂',
    requester: '张素根',
    items: [{ seq: '1', materialCode: '1001P20304262', materialName: '钢管', spec: '', unit: '根', qty: 5, boxMark: 'OST-BOX-1/1', hasStockOnScreen: true }]
  };
  const [, , ckRes] = await Promise.all([
    L.getStats(),
    L.syncP9PayloadAuto(newPayload),
    L.updateDocCkRealtime(newPayload, 'CK202612150200113', '2026-10-30', '张素根')
  ]);
  assert.strictEqual(ckRes.ok, true);
  assert.strictEqual(ckRes.updatedRows, 1);
  assert.strictEqual(ckRes.effectiveDate, '2026-12-15');
  const stFinal = await L.getStats();
  assert.strictEqual(stFinal.docCount, 2);
  assert.strictEqual(stFinal.detailCount, 2);
  const rowsFinal = L.getSearchableRows();
  assert.strictEqual(rowsFinal[rowsFinal.length - 1][1], '2026-12-15', 'CK20261215... doc must sort at the very end under 2026-12-15');
  assert.strictEqual(rowsFinal[rowsFinal.length - 1][5], 'CK202612150200113');
  const savedPayload = storeMap.get('mod_ost_ledger');
  assert.strictEqual(savedPayload.docs.length, 2);
  assert.strictEqual(savedPayload.details, undefined, 'persistLedger must omit redundant details array');
  assert.strictEqual(savedPayload.fileSummary, undefined, 'persistLedger must omit redundant fileSummary array');

  const photoSrc = fs.readFileSync('modules/mod_photo_check.js', 'utf8');
  new vm.Script(photoSrc, { filename: 'modules/mod_photo_check.js' });
  assert.ok(photoSrc.includes('WB_PhotoCheck_Pages_v1'), 'mod_photo_check must persist pdfPages to local IDB');
  assert.ok(photoSrc.includes("addEventListener('beforeunload'"), 'mod_photo_check must guard beforeunload while scanning');
  assert.ok(photoSrc.includes('secondaryMatchScore'), 'mod_photo_check must support secondary dept/name/remark matching');
  assert.ok(photoSrc.includes('runAiRescanProblemPages'), 'mod_photo_check must support AI secondary rescan');
  assert.ok(photoSrc.includes("tessedit_pageseg_mode: '11'"), 'mod_photo_check must enable Tesseract PSM 11 for grid tables');
  assert.ok(photoSrc.includes('cropRawCanvas'), 'mod_photo_check must include raw unbinarized left-col OCR fallback');
  assert.ok(photoSrc.includes('pQtySum'), 'mod_photo_check secondaryMatchScore must match multi-row summed qty');

  const yellowSrc = fs.readFileSync('modules/mod_yellow_slip.js', 'utf8');
  new vm.Script(yellowSrc, { filename: 'modules/mod_yellow_slip.js' });
  assert.ok(yellowSrc.includes('findFuzzyDocCandidates'), 'mod_yellow_slip must support 5<->6 fuzzy doc matching');
  assert.ok(yellowSrc.includes('quickMarkByTailInput'), 'mod_yellow_slip must support inline photo tail quick-mark');
  assert.ok(yellowSrc.includes('data-scroll-id="unmatched-photos"'), 'mod_yellow_slip must preserve photo grid scroll position');
  assert.ok(yellowSrc.includes('isOffBookBorrowLayout'), 'mod_yellow_slip must route Borrow List slips to off-book instead of OST');
  assert.ok(yellowSrc.includes('isLikelyOstErpDoc'), 'mod_yellow_slip must guard OST against short/non-zero CK borrow numbers');
  assert.ok(yellowSrc.includes('y-ost-move-bad-off'), 'mod_yellow_slip must support one-click move of misclassified OST cards to off-book');

  const laobaoSrc = fs.readFileSync('modules/mod_laobao.js', 'utf8');
  new vm.Script(laobaoSrc, { filename: 'modules/mod_laobao.js' });
  assert.ok(laobaoSrc.includes('hiddenSheetSet'), 'mod_laobao must skip hidden Excel sheets');
  assert.ok(laobaoSrc.includes('stdExcludedCols'), 'mod_laobao must isolate right-side standard reference tables');
  assert.ok(laobaoSrc.includes('rowPpeSum'), 'mod_laobao must retain pro-rated >0 quantities on partial-leave rows');
  assert.strictEqual(ctx.WB.Utils.parseNum('1,5双'), 1.5, 'parseNum must parse unit-suffixed Indonesian decimal 1,5双');
  assert.strictEqual(ctx.WB.Utils.parseNum('4,00卷'), 4, 'parseNum must parse unit-suffixed Indonesian decimal 4,00卷');
  assert.strictEqual(ctx.WB.Utils.parseNum('30个'), 30, 'parseNum must parse 30个');
  assert.ok(laobaoSrc.includes('ppeLeaveHit'), 'mod_laobao must recognize leave text written inside PPE column');
  assert.ok(laobaoSrc.includes('colorLeave && !textLeave'), 'mod_laobao must exclude PPE on pure red-fill leave rows');
  assert.ok(laobaoSrc.includes('const iCo ='), 'mod_laobao loadCnRosterFile must parse optional company column');

  console.log('[6/6] D1 perm + P9 CK date + Photo Check + Yellow Slip + Laobao PASSED');
}

// 7. Global Layout Standards (auto-discovers all modules/*.js + enforces P0/P1 rules & HJF parity)
{
  const res = runLayoutStandardsCheck({ silent: true });
  console.log(`[7/7] Global Layout Standards PASSED (${res.checkedModules} modules, ${res.registeredModules} registered)`);
  if (res.warnings.length) {
    res.warnings.forEach(w => console.log('  ⚠️ ' + w));
  }
}

console.log('ALL 7 SMOKE SUITES PASSED!');
