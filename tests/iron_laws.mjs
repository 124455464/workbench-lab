/**
 * Workbench Lab 核心业务铁律与工程健康回归守卫
 * 零外部依赖，可在本地或 GitHub Actions 秒级运行，防止“改 A 坏 B”。
 */
import fs from 'fs';
import path from 'path';
import vm from 'vm';
import assert from 'assert';
import { execFileSync } from 'child_process';

function walkJs(dir) {
  const out = [];
  for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) out.push(...walkJs(full));
    else if (ent.isFile() && ent.name.endsWith('.js')) out.push(full);
  }
  return out.sort();
}

// 1. 全量 Cloudflare Pages Functions ESM 语法校验 + 严禁硬编码密钥
{
  const fnFiles = walkJs('functions');
  assert.ok(fnFiles.length >= 10, `Expected >=10 Pages Functions files, got ${fnFiles.length}`);
  const secretRe = /\b(?:AIza[0-9A-Za-z\-_]{30,}|sk-[A-Za-z0-9]{24,}|AQ\.[A-Za-z0-9\-_]{30,})\b/;
  for (const f of fnFiles) {
    execFileSync(process.execPath, ['--check', f], { stdio: 'pipe' });
    const src = fs.readFileSync(f, 'utf8');
    assert.ok(!secretRe.test(src), `SECURITY FAIL: potential hardcoded API key detected in ${f}`);
  }
  console.log(`[Iron 1/8] All ${fnFiles.length} Cloudflare Pages Functions syntax + zero-secret check PASSED`);
}

// 2. HTML 外链脚本完整性 & 3 大出库嵌套页（HJF / KPS / OST）关键 DOM 一致性
{
  const htmlFiles = ['index.html', 'hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html'];
  let checkedRefs = 0;
  for (const hf of htmlFiles) {
    const html = fs.readFileSync(hf, 'utf8');
    for (const m of html.matchAll(/<script\b[^>]*\bsrc=["'](\.\/[^"'?#]+)(?:[?#][^"']*)?["']/gi)) {
      const rel = m[1].replace(/^\.\//, '');
      assert.ok(fs.existsSync(rel), `BROKEN ASSET: ${hf} references missing script ${rel}`);
      checkedRefs++;
    }
    for (const m of html.matchAll(/<link\b[^>]*\bhref=["'](\.\/[^"'?#]+)(?:[?#][^"']*)?["']/gi)) {
      const rel = m[1].replace(/^\.\//, '');
      assert.ok(fs.existsSync(rel), `BROKEN ASSET: ${hf} references missing stylesheet ${rel}`);
      checkedRefs++;
    }
  }
  for (const emb of ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
    const html = fs.readFileSync(emb, 'utf8');
    assert.ok(html.includes('window.__LEDGER_CFG__'), `${emb} missing window.__LEDGER_CFG__`);
    assert.ok(html.includes('shared_ledger_engine.js'), `${emb} must load shared_ledger_engine.js`);
    if (html.includes('getElementById("masterColFilterPop")')) {
      assert.ok(html.includes('pop.id = "masterColFilterPop"') || html.includes('id="masterColFilterPop"'), `${emb} references masterColFilterPop without creating it`);
    }
  }
  for (const modF of ['modules/mod_hjf_embed.js', 'modules/mod_kps_embed.js', 'modules/mod_ost_embed.js']) {
    const src = fs.readFileSync(modF, 'utf8');
    assert.ok(src.includes('openHjfScreenshotTaskModal'), `${modF} must forward dropped/AI-routed images to screenshot modal`);
    assert.ok(src.includes('Date.now() + 4500') || src.includes('deadline'), `${modF} must wait for iframe readiness on cold tab switch`);
  }
  console.log(`[Iron 2/8] HTML script/asset integrity (${checkedRefs} refs) + HJF/KPS/OST embed parity PASSED`);
}

// 3. 5 家公司覆盖 & A/B 岗核心业务铁律（呆滞品原金额、负数回冲、施工管理部全自取）
{
  const companies = ['HJF', 'OST', 'KPS', 'BJL', 'CKM'];
  for (const modF of [
    'modules/mod_16col_yellow.js',
    'modules/mod_yellow_slip.js',
    'modules/mod_photo_check.js',
    'modules/mod_stagnant.js',
    'modules/mod_laobao.js',
    'modules/mod_gas_borrow.js'
  ]) {
    const src = fs.readFileSync(modF, 'utf8');
    for (const c of companies) {
      assert.ok(src.includes(c), `${modF} missing company coverage for ${c}`);
    }
  }

  // 呆滞品铁律：严禁重新引入 7.23 / 1.6 汇率换算系数，必须直出原金额，且历周汇总必须精准核算每周项次与原金额
  const stagSrc = fs.readFileSync('modules/mod_stagnant.js', 'utf8');
  assert.ok(!/\*\s*7\.23\b/.test(stagSrc), 'IRON LAW FAIL: mod_stagnant.js must NOT multiply amount by 7.23');
  assert.ok(!/\*\s*1\.6\b/.test(stagSrc), 'IRON LAW FAIL: mod_stagnant.js must NOT multiply amount by 1.6');
  {
    const stagCtx = {
      console, Math, Date, Set, Map, Array, Object, String, Number, Boolean, RegExp, JSON,
      localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
      window: {},
      WB: {
        Utils: {
          cleanStr: s => String(s == null ? '' : s).trim(),
          formatCode: (s) => String(s == null ? '' : s).trim(),
          parseNum: v => {
            const s = String(v ?? '').trim();
            if (/^[+-]?\d+,\d{1,2}$/.test(s)) return parseFloat(s.replace(',', '.'));
            const n = parseFloat(s.replace(/,/g, ''));
            return Number.isFinite(n) ? n : 0;
          },
          fmtNum: n => String(Math.round(Number(n || 0) * 1e6) / 1e6),
          localTodayStr: () => '2026-12-29',
          toast() {}
        },
        Store: { load: async () => null, save: async () => {} },
        register() {}
      }
    };
    vm.createContext(stagCtx);
    const instrumentedStag = stagSrc.replace(
      'WB.register({',
      'window.__STAG_TEST__ = { parseOutboundQty, resolveRowRoundQty, extractRoundCols, buildWeeklyHistoryReport, setState: s => Object.assign(state, s) }; WB.register({'
    );
    vm.runInContext(instrumentedStag, stagCtx, { filename: 'modules/mod_stagnant.js' });
    const ST = stagCtx.window.__STAG_TEST__;
    assert.strictEqual(ST.parseOutboundQty('出库5，剩余10'), 5);
    assert.strictEqual(ST.parseOutboundQty('出库3，全部出库'), 3);
    assert.strictEqual(ST.parseOutboundQty('出库-2，剩余12'), -2);
    assert.strictEqual(ST.parseOutboundQty('出库1,50，剩余2'), 1.5);
    assert.strictEqual(ST.parseOutboundQty('出库1,200.5，剩余100'), 1200.5);
    assert.strictEqual(ST.parseOutboundQty('退库4'), -4);
    assert.strictEqual(ST.parseOutboundQty('剩余10'), null);
    assert.strictEqual(ST.parseOutboundQty('0'), null);

    // 校验纯「全部出库」与纯「剩余X」逐轮余额回溯，且重复「全部出库」绝不重复计数
    const rFull1 = ST.resolveRowRoundQty('全部出库', 7);
    assert.strictEqual(rFull1.qty, 7);
    assert.strictEqual(rFull1.nextRem, 0);
    const rFull2 = ST.resolveRowRoundQty('全部出库', rFull1.nextRem);
    assert.strictEqual(rFull2.qty, null, 'Repeated 全部出库 after 0 balance must not double-count');
    const rRemOnly = ST.resolveRowRoundQty('剩余6', 10);
    assert.strictEqual(rRemOnly.qty, 4);
    assert.strictEqual(rRemOnly.nextRem, 6);

    // 校验缺字表头（十二次出库数量 / 第十三次）也能精准识别不漏仓
    const rcFlex = ST.extractRoundCols(['序号', '物料编码', '结存主数量', '十二次出库数量', '第十三次']);
    assert.deepStrictEqual(Array.from(rcFlex, x => x.roundNo), [12, 13]);

    ST.setState({
      weekAnchor: { roundNo: 16, startDate: '2026-12-25' },
      priceByCode: {
        '01001': { code: '01001', name: '轴承', unit: '个', price: 100 },
        '02002': { code: '02002', name: '阀门', unit: '个', price: 50 }
      },
      sheetNames: ['综合仓', '配件仓'],
      baseSheets: {
        '综合仓': {
          headers: ['序号', '仓库', '货位', '物料编码', '物料名称', '主单位', '结存主数量', '第十四次出库数量', '第十五次出库数量', '第十五次出库金额', '第十六次出库数量', '第十六次出库金额'],
          rows: [
            // 第十五次出库金额故意放旧版 ×7.23×1.6 残留脏值 3470.40，必须被已导入的原金额表（3*100=300）覆盖！
            ['1', '综合仓', 'A1', '01001', '轴承', '个', '20', '出库2，剩余18', '出库3，剩余15', '3470.40', '出库5，剩余10', '500.00'],
            ['2', '综合仓', 'A2', '01001', '轴承', '个', '10', '', '出库-1，剩余11', '', '全部出库', '']
          ]
        },
        '配件仓': {
          headers: ['序号', '仓库', '货位', '物料编码', '物料名称', '主单位', '结存主数量', '第十五次出库数量', '第十六次出库数量'],
          rows: [
            ['1', '配件仓', 'B1', '02002', '阀门', '个', '8', '出库4，剩余4', '出库1,50，剩余2.5']
          ]
        }
      }
    });
    const rpt = ST.buildWeeklyHistoryReport();
    assert.strictEqual(rpt.weeks.length, 3, 'Should aggregate all 3 historical weeks');
    const w16 = rpt.weeks.find(w => w.roundNo === 16);
    const w15 = rpt.weeks.find(w => w.roundNo === 15);
    const w14 = rpt.weeks.find(w => w.roundNo === 14);
    assert.strictEqual(w16.dateRange, '12-25~12-31');
    assert.strictEqual(w16.itemCount, 3, 'Round 16 includes 综合仓 row1(5) + row2(全部出库=11) + 配件仓(1.5)');
    assert.strictEqual(w16.totalQty, 17.5, '5 + 11 + 1.5 = 17.5');
    assert.strictEqual(w16.totalAmt, 1675, 'Round 16 raw amount = 5*100 + 11*100 + 1.5*50 = 1675');
    assert.strictEqual(w15.dateRange, '12-18~12-24');
    assert.strictEqual(w15.itemCount, 3, 'Round 15 has 3 outbound records (incl. red-ink refund)');
    assert.strictEqual(w15.skuCount, 2, 'Round 15 covers 2 unique SKUs');
    assert.strictEqual(w15.totalQty, 6, '3 + (-1) + 4 = 6');
    assert.strictEqual(w15.totalAmt, 400, 'Must use imported price table (300 - 100 + 200 = 400), NOT stale 3470.40');
    assert.strictEqual(w14.dateRange, '12-11~12-17');
    assert.strictEqual(w14.itemCount, 1);
    assert.strictEqual(w14.totalAmt, 200);
    assert.strictEqual(rpt.totalItems, 7);
    assert.strictEqual(rpt.totalAmt, 2275);

    // 校验同一物资出库总表按「消耗量统计」逐笔次数统计（5笔角钢=5次，总数量873.228，按原金额表算原金额，兼容第1行合并标题+第2行表头）
    ST.setState({
      weekAnchor: { roundNo: 16, startDate: '2026-12-25' },
      historySource: 'auto',
      priceByCode: {
        '05000108669': { code: '05000108669', name: '角钢', unit: '千克', price: 0.85934 },
        '05000044446': { code: '05000044446', name: '[停用]蓬布', unit: '个', price: 10 }
      },
      sheetNames: ['综合仓呆滞品', '呆滞物资消耗量统计'],
      baseSheets: {
        '综合仓呆滞品': {
          headers: ['序号', '仓库', '货位', '物料编码', '物料名称', '主单位', '结存主数量', '第十六次出库数量'],
          rows: [
            ['1', '综合仓', 'A1', '05000108669', '角钢', '千克', '51151.228', '出库873.228，剩余50278'],
            ['2', '综合仓', 'A2', '05000044446', '[停用]蓬布', '个', '50', '出库28，剩余22']
          ]
        },
        '呆滞物资消耗量统计': {
          headers: ['呆滞物资消耗量统计', '', '', '', '', '', '', '', ''],
          rows: [
            ['序号', '日期', '姓名', '公司', '物资编码', '物资名称', '单位', '消耗数量', '备注'],
            ['1', '2026-03-20', '刘凯', 'HJF', '05000108669', '角钢', '千克', '247.14', ''],
            ['2', '2026-03-21', '刘凯', 'HJF', '05000108669', '角钢', '千克', '247.14', ''],
            ['3', '2026-03-22', '刘凯', 'HJF', '05000108669', '角钢', '千克', '164.76', ''],
            ['4', '2026-03-23', '刘凯', 'HJF', '05000108669', '角钢', '千克', '49.428', ''],
            ['5', '2026-03-24', '刘凯', 'HJF', '05000108669', '角钢', '千克', '164.76', ''],
            ['6', '2026-03-25', '刘凯', 'HJF', '05000044446', '[停用]蓬布', '个', '10', ''],
            ['7', '2026-03-26', '刘凯', 'HJF', '05000044446', '[停用]蓬布', '个', '16', ''],
            ['8', '2026-03-26', '刘凯', 'HJF', '05000044446', '[停用]蓬布', '个', '2', '']
          ]
        }
      }
    });
    const rptConsume = ST.buildWeeklyHistoryReport();
    assert.strictEqual(rptConsume.sourceKind, 'consume_sheet', 'Must default to consume_sheet per-issuance counting');
    assert.strictEqual(rptConsume.weeks.length, 1);
    assert.strictEqual(rptConsume.weeks[0].dateRange, '03-20~03-26', 'Must compute real Fri-Thu dates from consume sheet');
    assert.strictEqual(rptConsume.weeks[0].itemCount, 8, '5 角钢 + 3 蓬布 = 8 issuance times (NOT 2 merged rows)');
    assert.strictEqual(rptConsume.weeks[0].skuCount, 2, '2 unique SKUs');
    assert.strictEqual(rptConsume.weeks[0].totalQty, 901.228, '873.228 + 28 = 901.228');
    assert.strictEqual(rptConsume.weeks[0].whBreakdown, '综合仓 8次', 'Must map warehouse from base sheet by code');

    // 铁律：未匹配单价表时绝不回退读取底表/消耗表残留的旧版换算金额列（杜绝旧版 ×7.23 / ×1.6 死灰复燃）
    assert.ok(!stagSrc.includes('表内金额(兜底)') && !stagSrc.includes('消耗表金额(兜底)') && !stagSrc.includes('消耗表反推'),
      'IRON LAW FAIL: mod_stagnant must NEVER read stale workbook amount cells as fallback');
    ST.setState({
      priceByCode: {},
      priceByName: {},
      historySource: 'base',
      sheetNames: ['综合仓'],
      baseSheets: {
        '综合仓': {
          headers: ['序号', '仓库', '货位', '物料编码', '物料名称', '主单位', '结存主数量', '第十五次出库数量', '第十五次出库金额'],
          rows: [['1', '综合仓', 'A1', '01001', '轴承', '个', '20', '出库3，剩余17', '3470.40']]
        }
      }
    });
    const rptNoPrice = ST.buildWeeklyHistoryReport();
    assert.strictEqual(rptNoPrice.totalAmt, 0, 'Without price table, stale x7.23x1.6 workbook amount (3470.40) must NEVER be counted');
    assert.strictEqual(rptNoPrice.weeks[0].pricedCount, 0);
  }

  // 16列 & 黄单 & 3大出库页铁律：负数回冲不算配送 + 施工管理部全自取 + KPS与HJF气体括号规则一致 + 呆滞品独立直接导入
  const c16Src = fs.readFileSync('modules/mod_16col_yellow.js', 'utf8');
  assert.ok(c16Src.includes('isCivilEngDept') && c16Src.includes('施工管理部'), 'mod_16col_yellow must force 施工管理部 to 自取');
  assert.ok(c16Src.includes("finalYellow = isNegative ? '回冲'") || c16Src.includes("? '回冲'"), 'mod_16col_yellow must mark negative qty as 回冲');
  assert.ok(!c16Src.includes('16col:daily-flows') && !stagSrc.includes('16col:daily-flows'), 'Stagnant module must stay decoupled from 16col auto-push (direct import only)');
  const ysSrc = fs.readFileSync('modules/mod_yellow_slip.js', 'utf8');
  assert.ok(ysSrc.includes("'回冲'") && ysSrc.includes('施工管理部'), 'mod_yellow_slip must mark negative qty as 回冲 and clear delivery for 施工管理部');
  for (const emb of ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
    const embSrc = fs.readFileSync(emb, 'utf8');
    assert.ok(embSrc.includes('parsedGasBottleHint'), `${emb} must strip parenthetical gas qty and auto-convert without brackets`);
    assert.ok(/施工管理部[^\n]*defaultPickup:\s*true/.test(embSrc), `${emb} must mark 施工管理部 as defaultPickup: true`);
  }

  // 5 气体剔除铁律（照片核对）
  const pcSrc = fs.readFileSync('modules/mod_photo_check.js', 'utf8');
  assert.ok(pcSrc.includes('丁烷') || pcSrc.includes('氧气'), 'mod_photo_check must retain gas exclusion filter');
  assert.ok(pcSrc.includes('pdfNames'), 'mod_photo_check must initialize pdfNames cleanly');

  console.log('[Iron 3/8] 5-Company coverage + Stagnant raw amount & weekly history + Negative 回冲 + 施工管理部自取 PASSED');
}

// 4. 气体/不在帐打印布局运行时实测（手写部门不吞字 + 存货位置→领料人→CC/在账 紧凑顺排）
{
  const gbSrc = fs.readFileSync('modules/mod_gas_borrow.js', 'utf8');
  // 截取纯工具与渲染函数在沙箱中直接运行验证，不依赖真实浏览器 DOM
  const registered = [];
  const ctx = {
    console,
    Math,
    Date,
    Set,
    Map,
    Array,
    Object,
    String,
    Number,
    Boolean,
    RegExp,
    JSON,
    URL,
    File: class MockFile {},
    window: { WB_HJF_LOGO_B64: '' },
    document: {
      createElement: () => ({ style: {}, classList: { add() {}, remove() {} }, appendChild() {}, remove() {} }),
      getElementById: () => null,
      body: { appendChild() {} },
      head: { appendChild() {} }
    },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    WB: {
      Utils: {
        cleanStr: s => String(s == null ? '' : s).trim(),
        escHtml: s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])),
        parseNum: v => { const n = parseFloat(String(v ?? '').replace(',', '.')); return Number.isFinite(n) ? n : 0; },
        toast() {}
      },
      Store: { load: async () => null, save: async () => {} },
      register: def => registered.push(def)
    }
  };
  vm.createContext(ctx);
  // 暴露内部函数用于白盒回归验证
  const instrumented = gbSrc.replace(
    'WB.register({',
    'window.__GB_TEST__ = { formatSlipDeptLabel, buildSlipRenderRows, buildOffbookRecords }; WB.register({'
  );
  vm.runInContext(instrumented, ctx, { filename: 'modules/mod_gas_borrow.js' });
  const T = ctx.window.__GB_TEST__;
  assert.ok(T && typeof T.formatSlipDeptLabel === 'function', 'mod_gas_borrow test hooks must mount');
  assert.strictEqual(registered.length, 1);
  assert.strictEqual(typeof registered[0].handleIncomingFiles, 'function', 'mod_gas_borrow must expose handleIncomingFiles for AI router');

  // 4a. 手写自定义部门（如「人事」）必须原样显示，绝不吞字
  assert.strictEqual(
    T.formatSlipDeptLabel({ id: '__preview__', kind: 'offbook', company: 'HJF', dept: '人事', source: 'manual' }),
    '人事',
    'Custom typed dept 人事 must display on Borrowin header'
  );
  assert.strictEqual(
    T.formatSlipDeptLabel({ id: '__preview__', kind: 'offbook', company: 'OST', dept: '人事', source: 'manual' }),
    'OST 人事',
    'Custom typed dept under OST must prefix OST'
  );
  // 4b. 标准公司部门自动带英文名
  assert.strictEqual(
    T.formatSlipDeptLabel({ id: '__preview__', kind: 'offbook', company: 'HJF', dept: '电炉一车间', source: 'manual' }),
    '电炉一车间 FURNACE 1'
  );
  assert.strictEqual(
    T.formatSlipDeptLabel({ id: '__preview__', kind: 'offbook', company: 'KPS', dept: '诊所', source: 'manual' }),
    'KPS 诊所 KLINIK'
  );
  // 4c. 自动导入的非公司外部单位仍留空
  assert.strictEqual(
    T.formatSlipDeptLabel({ id: 'rec_auto', kind: 'offbook', company: 'HJF', dept: '中方食堂', source: 'hjf' }),
    ''
  );

  // 4d. 存货位置下方紧贴领料人，再下紧接 CC 或 在账（不因备注行留空行）
  const baseItems = [
    { code: 'P2', name: 'HUAWEI WATCH', model: '春节奖品', unit: '个', qty: '18', loc: 'P2' },
    { code: '', name: '', model: '未入库开手工单', unit: '', qty: '', loc: '' }
  ];
  const rInAcct = T.buildSlipRenderRows({ kind: 'offbook', company: 'HJF', dept: '人事', person: '沙海红', addCC: false, items: baseItems });
  assert.strictEqual(rInAcct[0].loc, 'P2', 'Row 1 keeps 存货位置 P2');
  assert.strictEqual(rInAcct[1].loc, '沙海红', 'Row 2 must place 领料人 directly below P2 (over empty loc cell)');
  assert.strictEqual(rInAcct[1].model, '未入库开手工单', 'Row 2 must preserve existing model/remark text');
  assert.strictEqual(rInAcct[2].loc, '在账', 'Row 3 must place 在账 directly below 领料人 when addCC=false');

  const rOffAcct = T.buildSlipRenderRows({ kind: 'offbook', company: 'HJF', dept: '人事', person: '沙海红', addCC: true, items: baseItems });
  assert.strictEqual(rOffAcct[1].loc, '沙海红');
  assert.strictEqual(rOffAcct[2].loc, 'CC', 'Row 3 must place CC directly below 领料人 when addCC=true');

  // 4e. 规格型号严格按物资一行一行对应（允许为空），备注紧排在规格型号下方一格，绝不塞进物资行的规格型号格
  const rEmptyModel = T.buildSlipRenderRows({
    kind: 'offbook', company: 'HJF', dept: '电炉一车间', person: '李广', addCC: true,
    items: [{ code: '221仓库', name: '耐磨浇注料', model: '', unit: '包', qty: '12', loc: '206', remark: '1.2.4炉修补溜槽使用' }]
  });
  assert.strictEqual(rEmptyModel[0].model, '', 'Material row with empty 规格型号 must stay blank');
  assert.strictEqual(rEmptyModel[0].loc, '206', 'Row 1 keeps 存货位置 206');
  assert.strictEqual(rEmptyModel[1].model, '1.2.4炉修补溜槽使用', 'Remark must sit directly below 规格型号 cell');
  assert.strictEqual(rEmptyModel[1].loc, '李广', '领料人 sits directly below 206 on Row 2');
  assert.strictEqual(rEmptyModel[2].loc, 'CC', 'CC sits directly below 李广 on Row 3');

  // 多条物资且备注去重：型号各归各行，备注紧排最后一条物资下方一格
  const rMulti = T.buildSlipRenderRows({
    kind: 'offbook', company: 'HJF', dept: '电炉一车间', person: '李广', addCC: true,
    items: [
      { code: 'A', name: '物资1', model: 'M1', unit: '个', qty: '1', loc: '206', remark: '共用备注' },
      { code: 'B', name: '物资2', model: '', unit: '个', qty: '2', loc: '206', remark: '共用备注' },
      { code: 'C', name: '物资3', model: 'M3', unit: '个', qty: '3', loc: '206', remark: '单独备注' }
    ]
  });
  assert.strictEqual(rMulti[0].model, 'M1');
  assert.strictEqual(rMulti[1].model, '', 'Row 2 keeps empty 规格型号');
  assert.strictEqual(rMulti[2].model, 'M3');
  assert.strictEqual(rMulti[3].model, '共用备注');
  assert.strictEqual(rMulti[3].loc, '李广');
  assert.strictEqual(rMulti[4].model, '单独备注');
  assert.strictEqual(rMulti[4].loc, 'CC');

  console.log('[Iron 4/8] Gas/Offbook runtime checks (custom dept + 备注排规格型号下方 + 存货位置->领料人->CC/在账) PASSED');
}

// 5. AI 视觉双引擎与顶部路由 + 额度历史闭环守卫
{
  const ocrSrc = fs.readFileSync('functions/api/ocr-shot.js', 'utf8');
  assert.ok(ocrSrc.includes('glm-4.6v-flash'), 'ocr-shot must include Zhipu free glm-4.6v-flash backup');
  assert.ok(ocrSrc.includes("thinking = { type: 'disabled' }"), 'ocr-shot must disable slow thinking on glm-4.6v-flash');
  assert.ok(ocrSrc.includes('export async function onRequestDelete'), 'ocr-shot must support deleting AI history');
  assert.ok(ocrSrc.includes('ai_ocr_history_v1'), 'ocr-shot must persist AI history & token stats to D1');

  const idxSrc = fs.readFileSync('index.html', 'utf8');
  assert.ok(idxSrc.includes('wbAnalyzeImageWithAI'), 'index.html must expose global AI image analyzer');
  assert.ok(idxSrc.includes('openWbAiHistoryModal'), 'index.html must include AI quota & history modal');
  assert.ok(idxSrc.includes('__wbAiResult'), 'index.html must pass __wbAiResult for zero-double-call reuse');

  const engSrc = fs.readFileSync('shared_ledger_engine.js', 'utf8');
  assert.ok(engSrc.includes('f.__wbAiResult'), 'shared_ledger_engine.js must reuse pre-extracted AI result');
  assert.ok(engSrc.includes('elapsedMs'), 'shared_ledger_engine.js must preserve elapsedMs telemetry');

  console.log('[Iron 5/8] AI two-tier failover + top smart router + D1 history/quota hooks PASSED');
}

// 6. 删除线原样保留铁律（严禁在复制/粘贴/导出时剥离删除线）
{
  const coreSrc = fs.readFileSync('core_utils.js', 'utf8');
  assert.ok(!coreSrc.includes('text-decoration:none'), 'core_utils.js must NOT force text-decoration:none on copied HTML');
  assert.ok(!coreSrc.includes('strike: false'), 'core_utils.js must NOT override ExcelJS font.strike to false');
  assert.ok(!coreSrc.includes('stripStrikethroughText') && !coreSrc.includes('stripStrikethroughHtml'), 'core_utils.js must NOT strip strikethrough');
  assert.ok(coreSrc.includes('strikeMatrix = null') && coreSrc.includes('<s>${Utils.escHtml(s)}</s>'), 'copyAsTSV must emit <s> and line-through when strikeMatrix marks cells');
  assert.ok(coreSrc.includes("rows, '_strikeMap'"), 'readSpreadsheet must extract SheetJS font.strike flags');
  for (const emb of ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
    const s = fs.readFileSync(emb, 'utf8');
    assert.ok(!s.includes('"text-decoration:none"'), `${emb}: buildHjfCopyPayload must NOT inject text-decoration:none`);
    assert.ok(!s.includes('[\\u0334-\\u0338'), `${emb}: must NOT strip Unicode combining strikethrough`);
  }
  const ysSrc = fs.readFileSync('modules/mod_yellow_slip.js', 'utf8');
  assert.ok(!ysSrc.includes('cleanStrikeHtml') && !ysSrc.includes('cleanStrike('), 'mod_yellow_slip.js must NOT strip strikethrough on paste');
  assert.ok(ysSrc.includes('strikeClasses') && ysSrc.includes('attachExcelJsStrikeMap') && ysSrc.includes('strikeHjf: state.strikeHjf'), 'mod_yellow_slip.js must capture, persist, render, and copy strikethrough');
  console.log('[Iron 6/8] Strikethrough preservation guard PASSED (core_utils/HJF/KPS/OST/yellow_slip)');
}

// 7. 严格 5 次重复记忆铁律 + 热区追踪 + 四大中枢（wb_power_suite / m.html / snapshots / mobile-inbox）校验
{
  new vm.Script(fs.readFileSync('wb_power_suite.js', 'utf8'), { filename: 'wb_power_suite.js' });
  const mHtml = fs.readFileSync('m.html', 'utf8');
  const mScripts = [...mHtml.matchAll(/<script(?:\s[^>]*)?>([\s\S]*?)<\/script>/gi)].map(x => x[1]);
  assert.ok(mScripts.length >= 1, 'm.html must contain mobile capture script');
  mScripts.forEach((s, i) => new vm.Script(s, { filename: `m.html#script${i}` }));
  assert.ok(fs.existsSync('functions/api/snapshots.js'), 'functions/api/snapshots.js must exist');
  assert.ok(fs.existsSync('functions/api/mobile-inbox.js'), 'functions/api/mobile-inbox.js must exist');

  // 白盒实测 WB.Memory：严格校验 1~4 次绝不生效、目标不固定绝不生效、满 5 次固定目标才生效
  const memCtx = {
    console, Math, Date, Set, Map, Array, Object, String, Number, Boolean, RegExp, JSON,
    setTimeout: () => 0,
    clearTimeout: () => {},
    location: { hostname: 'workbench-lab.pages.dev', protocol: 'https:', search: '', href: 'https://workbench-lab.pages.dev/' },
    navigator: { userAgent: 'node-test' },
    fetch: async () => ({ ok: false, json: async () => ({}) }),
    localStorage: { _m: {}, getItem(k) { return this._m[k] || null; }, setItem(k, v) { this._m[k] = v; }, removeItem(k) { delete this._m[k]; } },
    addEventListener() {},
    removeEventListener() {},
    window: {},
    document: { readyState: 'loading', addEventListener() {}, querySelector: () => null, getElementById: () => null, createElement: () => ({ style: {}, classList: { add() {}, remove() {} } }) }
  };
  memCtx.window = memCtx;
  vm.createContext(memCtx);
  vm.runInContext(fs.readFileSync('core_utils.js', 'utf8'), memCtx, { filename: 'core_utils.js' });
  const M = memCtx.WB.Memory;
  assert.strictEqual(M.GRADUATION_THRESHOLD, 5, 'Memory graduation threshold must be strictly 5');

  // 1~4 次相同修改：绝不自动生效
  for (let i = 1; i <= 4; i++) {
    const r = M.observeEdit({ field: 'name_to_code', fromVal: '车间大锤', toVal: '05000123456', modId: 'mod_hjf_embed' });
    assert.strictEqual(r.count, i);
    assert.strictEqual(r.promoted, false, `Edit #${i} (<5) must NOT promote`);
    assert.strictEqual(M.lookup('name_to_code', '车间大锤'), null, `Edit #${i} (<5) must NOT auto-apply`);
  }
  // 不固定目标（3 次改 A + 2 次改 B = 5 次总改）：绝不自动生效
  for (let i = 0; i < 3; i++) M.observeEdit({ field: 'mat_to_wh', fromVal: '0300001', toVal: '辅料仓', modId: 'mod_hjf_embed' });
  for (let i = 0; i < 2; i++) M.observeEdit({ field: 'mat_to_wh', fromVal: '0300001', toVal: '综合仓', modId: 'mod_hjf_embed' });
  assert.strictEqual(M.lookup('mat_to_wh', '0300001'), null, 'Unstable mixed edits (3+2) must NOT auto-apply');

  // 第 5 次相同固定修改：正式自动激活生效！
  const r5 = M.observeEdit({ field: 'name_to_code', fromVal: '车间大锤', toVal: '05000123456', modId: 'mod_hjf_embed' });
  assert.strictEqual(r5.promoted, true, '5th identical fixed edit must promote to active memory');
  const hit = M.lookup('name_to_code', '车间大锤');
  assert.ok(hit && hit.toVal === '05000123456', 'Graduated 5x rule must match on lookup');

  // 暂停/删除后立刻停止命中
  M.toggleRule(hit.key, false);
  assert.strictEqual(M.lookup('name_to_code', '车间大锤'), null, 'Paused rule must not match');

  // 热区统计计数校验
  M.recordTabOpen('mod_hjf_embed');
  M.recordAction('mod_hjf_embed', '一键核算');
  const st = M.getState();
  assert.strictEqual(st.usageStats.tabs.mod_hjf_embed.count, 1);
  assert.strictEqual(st.usageStats.fieldEdits['mod_hjf_embed::name_to_code'].count, 5);

  // 白盒实测 WB.Trash：左侧栏入口 + 30天自动过期清理 + 静默恢复 / 恢复并跳回双模式 + 记忆规则联动
  const idxHtml = fs.readFileSync('index.html', 'utf8');
  assert.ok(idxHtml.includes('id="wb-trash-btn"') && idxHtml.includes('id="wb-trash-edge-zone"'), 'index.html must mount left-sidebar bottom Trash Bin button & edge trigger');

  const T = memCtx.WB.Trash;
  memCtx.WB.Store.save = async () => {};
  assert.strictEqual(T.RETENTION_DAYS, 30, 'Trash retention must be strictly 30 days');
  let badgeEvents = 0;
  T.onChange(() => { badgeEvents++; });
  let jumpedTo = '';
  memCtx.wbSwitchTabWithFiles = (mod) => { jumpedTo = mod; };
  const restoreLog = [];
  T.registerRestorer('mod_hjf_embed', async (item, opts) => {
    restoreLog.push({ id: item.id, jump: !!opts.jump });
    return { ok: true, msg: 'ok' };
  });

  // 29天前记录必须保留，31天前记录必须自动过期清理
  const nowMs = Date.now();
  const kept29 = T.push({ modId: 'mod_hjf_embed', modLabel: 'HJF出库', title: '29天前旧删行', deletedAt: nowMs - 29 * 86400000, payload: { workRows: [{ name: '螺栓' }] } });
  const old31 = T.push({ modId: 'mod_hjf_embed', modLabel: 'HJF出库', title: '31天前过期删行', deletedAt: nowMs - 31 * 86400000, payload: { workRows: [{ name: '旧项' }] } });
  const activeList = T.list();
  assert.ok(activeList.some(x => x.id === kept29.id), '29-day-old item must remain in Trash');
  assert.ok(!activeList.some(x => x.id === old31.id), '31-day-old item must be auto-purged (>30 days)');
  assert.ok(badgeEvents > 0, 'Trash onChange listeners must fire for sidebar badge');

  // 静默恢复：绝不切页，jump=false，恢复后从垃圾桶移出
  const freshItem = T.push({ modId: 'mod_hjf_embed', modLabel: 'HJF出库', title: '静默恢复测试', payload: { workRows: [{ name: '电焊条' }] } });
  jumpedTo = '';
  const rSilent = await T.restore(freshItem.id, { jump: false });
  assert.strictEqual(rSilent.ok, true, 'Silent restore must succeed');
  assert.strictEqual(jumpedTo, '', 'Silent restore must NOT switch tabs');
  assert.strictEqual(restoreLog[restoreLog.length - 1].jump, false);
  assert.ok(!T.getById(freshItem.id), 'Restored item must be removed from Trash');

  // 恢复并跳回：必须切到目标模块并传递 jump=true
  const rJump = await T.restore(kept29.id, { jump: true });
  assert.strictEqual(rJump.ok, true, 'Jump-back restore must succeed');
  assert.strictEqual(jumpedTo, 'mod_hjf_embed', 'Jump-back restore must switch to target module');
  assert.strictEqual(restoreLog[restoreLog.length - 1].jump, true);

  // 删除记忆规则自动进垃圾桶并可一键恢复
  M.deleteRule(hit.key);
  const memTrash = T.list({ modId: 'wb_memory' });
  assert.strictEqual(memTrash.length, 1, 'Deleting memory rule must push to Trash');
  const rMem = await T.restore(memTrash[0].id, { jump: false });
  assert.strictEqual(rMem.ok, true, 'Memory rule must restore cleanly from Trash');
  assert.strictEqual(M.lookup('name_to_code', '车间大锤')?.toVal, '05000123456', 'Restored memory rule must become active again');

  console.log('[Iron 7/8] WB.Memory strict 5x + WB.Trash 30-day & dual restore + Power Suite PASSED');
}

// 8. 全站 UI 零说明废话铁律（确保现有页面与未来新增模块绝不再出现括号说明/弹窗副标题/💡提示教程，说明只允许留在代码注释里）
{
  const uiFiles = [
    'index.html',
    'm.html',
    'wb_power_suite.js',
    'core_utils.js',
    'shared_ledger_engine.js',
    'hjf_lab_embed.html',
    'kps_lab_embed.html',
    'ost_lab_embed.html',
    ...fs.readdirSync('modules').filter(f => f.endsWith('.js')).map(f => path.join('modules', f))
  ];
  const bannedUiPatterns = [
    /（(?:每日更新一次即可|跨日新增对比|在账实时扣减|点选复制|自动关联上方|不勾选则|留空则|支持中文或|选标准车间|导入后自动|点击任意照片|点击下方|存在本机|越低壁纸越|仅旧网址或|每根重量\s*kg\/根|自动联动|当列数超出)[^）]*）/,
    /💡\s*提示[：:]/,
    /💡\s*点击(?:编码|下方)/,
    /wireToolsTrigger\([^)]*,\s*['"`][^'"`]{2,}['"`]\s*\)/,
    /createModalShell\([^)]*,\s*['"`][^'"`]{2,}['"`]\s*,\s*\d+\s*\)/
  ];
  const violations = [];
  for (const f of uiFiles) {
    const lines = fs.readFileSync(f, 'utf8').split('\n');
    lines.forEach((line, idx) => {
      const trimmed = line.trim();
      // 代码注释里允许自由写说明，绝不拦截
      if (!trimmed || trimmed.startsWith('//') || trimmed.startsWith('*') || trimmed.startsWith('/*') || trimmed.startsWith('<!--')) return;
      for (const re of bannedUiPatterns) {
        if (re.test(line)) {
          violations.push(`${f}:${idx + 1}: ${trimmed.slice(0, 120)}`);
        }
      }
    });
  }
  assert.strictEqual(
    violations.length,
    0,
    `UI ZERO-FLUFF IRON LAW FAIL (${violations.length} violations):\n` + violations.join('\n')
  );
  console.log(`[Iron 8/8] UI zero-fluff guard PASSED (${uiFiles.length} UI files verified, 0 explanatory subtitles/tips)`);
}

// 9. 三端（HJF/KPS/OST）纯货位判定钢材(6104CD) / 油脂(6105|GD1-YZ) 铁律：严禁按关键字猜测钢材/油脂
{
  const embeds = ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html'];
  for (const file of embeds) {
    const src = fs.readFileSync(file, 'utf8');
    // 静态守卫：必备函数、禁止在行分类/getGroupOrder里用 LARGE_STEEL_KW / OIL_KW / OIL_CODES
    assert.ok(src.includes('function matchLocSteelOrOil('), `${file}: missing matchLocSteelOrOil`);
    assert.ok(src.includes('function resolveStockLocTag('), `${file}: missing resolveStockLocTag`);
    assert.ok(src.includes('function syncSpecialStockLocTag('), `${file}: missing syncSpecialStockLocTag`);
    assert.ok(src.includes('function reapplyStockLocGrouping('), `${file}: missing reapplyStockLocGrouping`);
    assert.ok(!src.includes('const isOil = OIL_CODES.has('), `${file}: legacy keyword isOil must be removed`);
    assert.ok(!src.includes('if (LARGE_STEEL_KW.some('), `${file}: legacy keyword LARGE_STEEL_KW tagging must be removed`);
    assert.ok(src.includes('resolveStockLocTag(r.code, r.warehouse)'), `${file}: procurement slips must split by resolveStockLocTag`);
    assert.ok(src.includes('locPosSet') && src.includes('locList:'), `${file}: must preserve positive-qty locList`);
    assert.ok(src.includes('reapplyStockLocGrouping(true)'), `${file}: must reapply stock-location grouping on startup/upload/cloud sync`);

    // 截取 helper 与 getGroupOrder 做 VM 白盒行为验证
    const startIdx = src.indexOf('function matchLocSteelOrOil(');
    const endMarker = 'function isPureNumericSpecialCode(';
    const endIdx = src.indexOf(endMarker, startIdx);
    assert.ok(startIdx > 0 && endIdx > startIdx, `${file}: cannot extract stock-location helper slice`);
    const snippet = src.slice(startIdx, endIdx);
    const sortStart = src.indexOf('function sortAndInsertBlankRows(');
    const sortEnd = src.indexOf('// 10.', sortStart);
    assert.ok(sortStart > 0 && sortEnd > sortStart, `${file}: cannot extract sortAndInsertBlankRows slice`);
    const sortSnippet = src.slice(sortStart, sortEnd);

    const ctx = vm.createContext({
      String, Array, Map, Set, RegExp, Math, Boolean, Number, parseInt,
      normalizeMaterialCode: (s) => String(s || '').trim(),
      kText: (s) => String(s || '').trim(),
      HJF_GAS_AUTO_MATCH: { '氧气': { code: '05000120340' } },
      isFiveGasRow: () => false,
      getWarehouseRank: (w) => String(w || '').includes('综合仓') ? 20 : 80,
      hjfStockMap: new Map([
        ['05000138685', { code: '05000138685', locs: '6104CD-A2', locList: ['6104CD-A2'] }],
        ['05000044782', { code: '05000044782', locs: '6105-A1', locList: ['6105-A1'] }],
        ['05000099999', { code: '05000099999', locs: 'GD1-YZ-03', locList: ['GD1-YZ-03'] }],
        ['05000111111', { code: '05000111111', locs: '6102A-B1', locList: ['6102A-B1'] }]
      ]),
      masterRecords: [
        { code: '05000138685', name: '镀锌网格板 3.2m×1m×60mm', warehouse: '综合仓', special: '' },
        { code: '05000111111', name: '钢板 Q235 齿轮油', warehouse: '综合仓', special: '大型钢材；油脂' }
      ],
      workRows: [
        { _id: '1', date: '2026-12-29', dept: '电炉一车间', person: '张三', warehouse: '综合仓', code: '05000111111', name: '普通螺栓', special: '大型钢材', _deptRank: 1, _origIdx: 1 },
        { _id: '2', date: '2026-12-29', dept: '电炉一车间', person: '张三', warehouse: '综合仓', code: '05000138685', name: '镀锌网格板 3.2m×1m×60mm', special: '', _deptRank: 1, _origIdx: 2 },
        { _id: '3', date: '2026-12-29', dept: '电炉一车间', person: '张三', warehouse: '综合仓', code: '05000044782', name: '油脂A', special: '', _deptRank: 1, _origIdx: 3 }
      ],
      STORAGE_KEYS: { MASTER: 'm', WORK: 'w' },
      saveKv: () => {}
    });
    vm.runInContext(`${snippet}\n${sortSnippet}`, ctx);

    // 镀锌网格板(6104CD)必须归为钢材(20)，油脂(6105/GD1-YZ)归为30，仅名称含关键词但货位不在6104CD/6105的必须归为普通综合仓(10)
    assert.strictEqual(ctx.resolveStockLocTag('05000138685', '综合仓'), 'steel', `${file}: 05000138685 (6104CD) must be steel`);
    assert.strictEqual(ctx.getGroupOrder({ code: '05000138685', warehouse: '综合仓', special: '' }), 20, `${file}: 6104CD groupOrder must be 20`);
    assert.strictEqual(ctx.resolveStockLocTag('05000044782', '综合仓'), 'oil', `${file}: 6105 item must be oil`);
    assert.strictEqual(ctx.getGroupOrder({ code: '05000044782', warehouse: '综合仓', special: '' }), 30, `${file}: 6105 groupOrder must be 30`);
    assert.strictEqual(ctx.resolveStockLocTag('05000099999', '综合仓'), 'oil', `${file}: GD1-YZ item must be oil`);
    assert.strictEqual(ctx.resolveStockLocTag('05000111111', '综合仓'), '', `${file}: 6102A item must NOT be steel/oil`);
    assert.strictEqual(ctx.getGroupOrder({ code: '05000111111', warehouse: '综合仓', special: '大型钢材；油脂' }), 10, `${file}: legacy keyword special tags must NOT override stock location`);

    // reapplyStockLocGrouping 必须清洗旧关键字标签、补齐6104CD/6105标签并在普通综合仓/钢材/油脂之间插入空行
    const changed = ctx.reapplyStockLocGrouping(false);
    assert.strictEqual(changed, true, `${file}: reapplyStockLocGrouping must detect change`);
    assert.strictEqual(ctx.masterRecords[0].special, '钢材(6104CD)', `${file}: master steel tag missing`);
    assert.strictEqual(ctx.masterRecords[1].special, '', `${file}: legacy keyword tags must be stripped from master`);
    assert.strictEqual(ctx.workRows.length, 5, `${file}: 3 distinct groups (ordinary/6104CD/6105) must have 2 blank separator rows`);
    assert.strictEqual(ctx.workRows[0].code, '05000111111');
    assert.strictEqual(ctx.workRows[1]._isBlank, true);
    assert.strictEqual(ctx.workRows[2].code, '05000138685');
    assert.strictEqual(ctx.workRows[3]._isBlank, true);
    assert.strictEqual(ctx.workRows[4].code, '05000044782');
  }
  console.log('[Iron 9/9] Pure stock-location steel(6104CD)/oil(6105|GD1-YZ) separation PASSED (HJF/KPS/OST)');
}

// 10. 办公用品判定防误伤铁律：严禁裸 "A4"/"A3"/"F4" 子串匹配把 A402 焊条/A4-80 螺栓误判为办公用品
{
  const embeds = ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html'];
  for (const file of embeds) {
    const src = fs.readFileSync(file, 'utf8');
    const kwStart = src.indexOf('const OFFICE_KW = [');
    const kwEnd = src.indexOf('const LABOR_KW = [', kwStart);
    assert.ok(kwStart > 0 && kwEnd > kwStart, `${file}: cannot extract OFFICE_KW block`);
    const kwBlock = src.slice(kwStart, kwEnd);
    assert.ok(!/,\s*"(?:A4|A3|F4)"\s*,/.test(kwBlock), `${file}: bare "A4"/"A3"/"F4" must not exist in OFFICE_KW`);
    assert.ok(kwBlock.includes('"焊条"') && kwBlock.includes('"焊丝"'), `${file}: OFFICE_EXCLUDE must exclude welding consumables`);

    const ctx = vm.createContext({ String, RegExp, Array, Boolean });
    vm.runInContext(`${kwBlock}\nfunction testIsOffice(fullName) {
      const fullNameLower = String(fullName || '').toLowerCase();
      const isOfficePaperSize = OFFICE_PAPER_SIZE_RE.test(fullNameLower) && !OFFICE_NON_PAPER_MODEL_RE.test(fullNameLower);
      return (OFFICE_KW.some(k => fullNameLower.includes(k.toLowerCase())) || isOfficePaperSize) && !OFFICE_EXCLUDE.some(k => fullNameLower.includes(k.toLowerCase()));
    }`, ctx);
    assert.strictEqual(ctx.testIsOffice('[停用]不锈钢焊条 A402 直径4.2mm'), false, `${file}: A402 welding rod must NOT be office supply`);
    assert.strictEqual(ctx.testIsOffice('不锈钢焊条 A302 3.2mm'), false, `${file}: A302 welding rod must NOT be office supply`);
    assert.strictEqual(ctx.testIsOffice('不锈钢外六角螺栓 A4-80 M12'), false, `${file}: A4-80 bolt must NOT be office supply`);
    assert.strictEqual(ctx.testIsOffice('A4复印纸 70g'), true, `${file}: A4 paper must remain office supply`);
    assert.strictEqual(ctx.testIsOffice('Kertas A4'), true, `${file}: Kertas A4 must remain office supply`);
    assert.strictEqual(ctx.testIsOffice('A3 打印纸'), true, `${file}: A3 paper must remain office supply`);
    assert.strictEqual(ctx.testIsOffice('A4'), true, `${file}: standalone A4 must remain office supply`);

    if (file !== 'kps_lab_embed.html') {
      const fnStart = src.indexOf('function fixDuplicateUsageSubject(');
      const fnEnd = src.indexOf('// 5.', fnStart);
      assert.ok(fnStart > 0 && fnEnd > fnStart, `${file}: cannot extract fixDuplicateUsageSubject`);
      const healCtx = vm.createContext({
        kText: (v) => String(v || '').trim(),
        isPureNumericSpecialCode: () => false,
        resolveDeptConfig: () => ({ type: 'prod' })
      });
      vm.runInContext(src.slice(fnStart, fnEnd), healCtx);
      const healed = healCtx.fixDuplicateUsageSubject({ name: '[停用]不锈钢焊条 A402 直径4.2mm', usage: '办公用品', subject: '51010301', dept: '机修车间' });
      assert.strictEqual(healed.usage, '其他综合物资', `${file}: cached A402 welding rod must auto-heal usage`);
      assert.strictEqual(healed.subject, '510107', `${file}: cached A402 welding rod must auto-heal subject`);
    }
  }
  const ostCfg = fs.readFileSync('ost_vnext/ost_rules_config.js', 'utf8');
  assert.ok(!/'(?:A4|A3|F4)'/.test(ostCfg.slice(ostCfg.indexOf('office: ['), ostCfg.indexOf('officeExclude: ['))), 'ost_rules_config.js: bare A4/A3/F4 must not exist in office array');
  assert.ok(ostCfg.includes("'焊条'") && ostCfg.includes("'焊丝'"), 'ost_rules_config.js: officeExclude must exclude welding consumables');
  console.log('[Iron 10/10] Office keyword boundary & welding-rod exclusion PASSED (HJF/KPS/OST/ost_rules_config)');
}

// 11. 不在帐对照防串配铁律：PVC软管/其他综合物资绝不能误命中 气动阀(GD1:0667)，全部阀/泵/软管纳入刚需严格匹配
{
  for (const file of ['hjf_lab_embed.html', 'ost_lab_embed.html']) {
    const src = fs.readFileSync(file, 'utf8');
    const kwStart = src.indexOf('const STRICT_SPEC_KW = [');
    const kwEnd = src.indexOf('const FUZZY_GENERAL_KW = [', kwStart);
    const fnStart = src.indexOf('const OFF_PURPOSE_STOP_RE = ');
    const fnEnd = src.indexOf('function isOffStockWorkbookMatrix(', fnStart);
    assert.ok(kwStart > 0 && kwEnd > kwStart && fnStart > 0 && fnEnd > fnStart, `${file}: cannot extract findPgMatch slice`);
    const ctx = vm.createContext({
      String, Array, Set, Map, RegExp, Math, Boolean,
      kText: (v) => String(v || '').trim(),
      normalizeOffStockCode: (c) => String(c || '').trim(),
      isPlaceholderOffCode: (c) => !c || /^GD1|^P\d$/i.test(String(c)),
      pgMap: new Map(),
      pgList: [
        { name: '气动阀', code: '0667', wh: 'GD1', category: 'GD1集装箱Kontainer GD1', spec: 'AYK 644H-125', loc: 'GD1-183' },
        { name: '白色抹布', code: '0999', wh: '不在帐', category: '清洁用品', spec: '/', loc: 'A1' }
      ]
    });
    vm.runInContext(`${src.slice(kwStart, kwEnd)}\n${src.slice(fnStart, fnEnd)}`, ctx);
    assert.strictEqual(ctx.isStrictSpecItem('气动阀'), true, `${file}: 气动阀 must be strict`);
    assert.strictEqual(ctx.isStrictSpecItem('[停用]PVC软管\\承插/Φ12 2 1.0Mpa'), true, `${file}: PVC软管 must be strict`);
    assert.strictEqual(
      ctx.findPgMatch('05000044774', '[停用]PVC软管\\承插/Φ12 2 1.0Mpa', '[停用]PVC软管', '承插/Φ12', '气动阀 AYK 644H-125 集装箱', '其他综合物资'),
      null,
      `${file}: PVC软管 must NEVER match 气动阀 GD1:0667`
    );
    assert.strictEqual(
      ctx.findPgMatch('05000123456', '塑料水桶', '塑料水桶', '', 'AYK 125 气动阀用', '其他综合物资'),
      null,
      `${file}: non-strict item with remark hitting 气动阀 spec must NEVER match 气动阀`
    );
    const okHit = ctx.findPgMatch('', '抹布', '抹布', '', '清洁用', '其他综合物资');
    assert.ok(okHit && okHit.code === '0999', `${file}: genuine consumable match (抹布) must still work`);
  }
  console.log('[Iron 11/11] Off-book findPgMatch anti-collision (PVC软管 != 气动阀 GD1:0667) PASSED (HJF/OST)');
}

// 12. 隐藏底表（原始部门 Excel 快照）与出库防重解耦 + 左侧边栏入口铁律（HJF/KPS/OST 全三端）
{
  for (const file of ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
    const src = fs.readFileSync(file, 'utf8');
    // 已彻底移除工作界面手动「移入隐藏表 / ignoredRecords / #ignoredPanel」
    assert.ok(!src.includes('id="ignoredPanel"'), `${file}: manual #ignoredPanel must be removed from work interface`);
    assert.ok(!src.includes('moveSelectedMasterRowsToIgnored'), `${file}: manual moveSelectedMasterRowsToIgnored must be removed`);
    assert.ok(!src.includes('let ignoredRecords = [];'), `${file}: ignoredRecords state must be removed`);
    // 隐藏底表（deptFileSnapshots）与出库防重（masterRecords）严格解耦，绝不双标冲突
    assert.ok(src.includes('const baselineSnap = sameFile ? null : track.current;'), `${file}: re-running same file must never compare against track.previous`);
    assert.ok(src.includes("e.data.type === 'wb-dept-snap-reload'"), `${file}: must reload deptFileSnapshots on sidebar modal edit`);
    assert.ok(src.includes('item._alreadyInMaster = true;\n      item._crossDateAdded = false;'), `${file}: already-opened row must clear _crossDateAdded`);
    assert.ok(src.includes('if (item._crossDateAdded && !item._alreadyInMaster)'), `${file}: crossDateAlerts must exclude already-opened rows`);
    assert.ok(src.includes('const isCrossDate = !row._isBlank && !isOpened && Boolean(row._crossDateAdded);'), `${file}: renderWorkTable must enforce mutual exclusivity`);

    // 行为回归：v1 -> v2(含未出库行+新增12-25行) -> 同文件重跑v2 -> v3(新增12-18错填日期行)
    const snapStart = src.indexOf('function hashSnapshotDual(');
    const snapEnd = src.indexOf('function renderDeptSnapshotStatus(', snapStart);
    assert.ok(snapStart > 0 && snapEnd > snapStart, `${file}: cannot extract dept snapshot helpers`);
    const ctx = vm.createContext({
      String, Array, Set, Map, Math, Date, Object, Number, Boolean,
      normalizeMaterialCode: (c) => String(c || '').trim(),
      deptFileSnapshots: {},
      DEPT_SNAP_MAX_MONTHS: 2,
      DEPT_SNAP_MAX_TRACKS: 3
    });
    vm.runInContext(src.slice(snapStart, snapEnd), ctx);

    const v1 = [
      { rowDate: '2026-12-20', code: '05000010001', name: '不锈角钢', spec: '40x40', qtyNorm: '5' },
      { rowDate: '2026-12-22', code: '05000010002', name: '手套', spec: '', qtyNorm: '10' }
    ];
    const r1 = ctx.diffAndUpdateDeptSnapshot('电炉一车间', '2026-12', '电炉12月.xlsx', 'Sheet1', v1);
    assert.strictEqual(r1.isBaseline, true, `${file}: v1 must create baseline`);
    assert.strictEqual(r1.newlyAddedIndices.size, 0, `${file}: v1 baseline must flag 0 added rows`);

    const v2 = v1.concat([
      { rowDate: '2026-12-25', code: '05000010003', name: '焊条', spec: 'A402', qtyNorm: '20' }
    ]);
    const r2 = ctx.diffAndUpdateDeptSnapshot('电炉一车间', '2026-12', '电炉12月_v2.xlsx', 'Sheet1', v2);
    assert.strictEqual(r2.replaced, true, `${file}: v2 must replace baseline`);
    assert.deepStrictEqual(Array.from(r2.newlyAddedIndices), [2], `${file}: v2 must flag only the newly added 12-25 row`);
    assert.strictEqual(ctx.deptFileSnapshots['电炉一车间::2026-12'].tracks[0].current.lastAdded.length, 1, `${file}: lastAdded must persist 1 item`);
    assert.strictEqual(ctx.deptFileSnapshots['电炉一车间::2026-12'].tracks[0].current.dateMin, '2026-12-20', `${file}: dateMin must be recorded`);
    assert.strictEqual(ctx.deptFileSnapshots['电炉一车间::2026-12'].tracks[0].current.dateMax, '2026-12-25', `${file}: dateMax must be recorded`);

    const r2Repeat = ctx.diffAndUpdateDeptSnapshot('电炉一车间', '2026-12', '电炉12月_v2.xlsx', 'Sheet1', v2);
    assert.strictEqual(r2Repeat.sameFile, true, `${file}: repeating v2 must detect sameFile`);
    assert.strictEqual(r2Repeat.newlyAddedIndices.size, 0, `${file}: repeating v2 must NEVER re-flag 12-25 row`);

    const v3 = v2.concat([
      { rowDate: '2026-12-18', code: '05000010004', name: '螺栓', spec: 'M12', qtyNorm: '30' }
    ]);
    const r3 = ctx.diffAndUpdateDeptSnapshot('电炉一车间', '2026-12', '电炉12月_v3.xlsx', 'Sheet1', v3);
    assert.deepStrictEqual(Array.from(r3.newlyAddedIndices), [3], `${file}: v3 must flag only newly added 12-18 row`);
    assert.strictEqual(ctx.deptFileSnapshots['电炉一车间::2026-12'].tracks[0].current.lastAdded[0].date, '2026-12-18', `${file}: lastAdded must reflect 12-18`);
  }
  const indexHtml = fs.readFileSync('index.html', 'utf8');
  const powerSuite = fs.readFileSync('wb_power_suite.js', 'utf8');
  assert.ok(indexHtml.includes('id="wb-raw-base-btn"') && indexHtml.includes("['wb-raw-base-btn', 'openRawBaseModal']"), 'index.html must mount 📂 隐藏底表 in left sidebar footer');
  assert.ok(powerSuite.includes('function openRawBaseModal(') && powerSuite.includes('openRawBaseModal,'), 'wb_power_suite.js must implement and export openRawBaseModal');
  assert.ok(powerSuite.includes("const { overlay, body, hdrActions } = createModalShell('wb-raw-base-modal'"), 'openRawBaseModal must destructure hdrActions from createModalShell');
  assert.ok(!/\bhdr\.insertBefore/.test(powerSuite), 'wb_power_suite.js must not reference undefined hdr');

  // 校验 wb_power_suite.js 与 HJF 嵌入端的签名哈希完全一致（确保手动更换/导入与自动录入无缝衔接）
  const hjfSrc = fs.readFileSync('hjf_lab_embed.html', 'utf8');
  const hjfSnapCtx = vm.createContext({ String, Array, Object, Math, normalizeMaterialCode: (c) => /^[1-9]\d{9}$/.test(String(c||'').trim()) ? '0'+String(c).trim() : String(c||'').trim() });
  vm.runInContext(hjfSrc.slice(hjfSrc.indexOf('function hashSnapshotDual('), hjfSrc.indexOf('function normalizeSnapSlot(')), hjfSnapCtx);
  const psStart = powerSuite.indexOf('function rawHashDual(');
  const psEnd = powerSuite.indexOf('function rawNormalizeSlot(');
  const psCtx = vm.createContext({ String, Array, Object, Math, Number, global: {} });
  vm.runInContext(powerSuite.slice(psStart, psEnd), psCtx);
  const normQtyB = psCtx.rawNormalizeNum('20.00');
  assert.strictEqual(normQtyB, '20', 'rawNormalizeNum must normalize 20.00 -> 20');
  assert.strictEqual(psCtx.rawNormalizeNum('1,200.50'), '1200.5', 'rawNormalizeNum must normalize comma thousands');
  const sigA = hjfSnapCtx.makeDeptSnapRowSig('2026-12-25', '05000010003', '焊条', 'A402', '20');
  const sigB = psCtx.rawRowSig('2026-12-25', '5000010003', '焊条', 'A402', normQtyB);
  assert.strictEqual(sigA, sigB, 'wb_power_suite.js rawRowSig must match HJF makeDeptSnapRowSig identically (incl. leading-0 & qty normalization)');
  console.log('[Iron 12/12] Decoupled raw-file snapshot + sidebar hidden base PASSED (HJF/KPS/OST)');
}

// 13. 油脂(6105)防覆盖铁律：调度中心/汽修厂「维修车辆」油脂行必须保留 汽修/51010606，绝不能被 isOil 覆盖回 其他综合物资/510107
{
  for (const file of ['hjf_lab_embed.html', 'ost_lab_embed.html']) {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(
      src.includes('const keepAutoRepair = (usage === "汽修" && subject === "51010606");') &&
      src.includes('if (deptCfg.type !== "maint" && !keepAutoRepair) usage = "其他综合物资";') &&
      src.includes('if (deptCfg.type !== "admin" && deptCfg.type !== "canteen" && deptCfg.type !== "maint" && !keepAutoRepair) subject = "510107";'),
      `${file}: isOil must preserve 汽修/51010606`
    );
    const fnStart = src.indexOf('function fixDuplicateUsageSubject(');
    const fnEnd = src.indexOf('// 5.', fnStart);
    assert.ok(fnStart > 0 && fnEnd > fnStart, `${file}: cannot extract fixDuplicateUsageSubject`);
    const healCtx = vm.createContext({
      kText: (v) => String(v || '').trim(),
      isPureNumericSpecialCode: () => false,
      resolveDeptConfig: (dept) => dept === '调度中心' ? { type: 'auto' } : { type: 'prod' }
    });
    vm.runInContext(src.slice(fnStart, fnEnd), healCtx);
    const healed = healCtx.fixDuplicateUsageSubject({
      dept: '调度中心', person: 'DISPATCH 沈志聪', name: 'Shell\\46# 液压油', remark: '维修车辆使用', usage: '其他综合物资', subject: '510107'
    });
    assert.strictEqual(healed.usage, '汽修', `${file}: cached auto-repair oil row must heal usage to 汽修`);
    assert.strictEqual(healed.subject, '51010606', `${file}: cached auto-repair oil row must heal subject to 51010606`);
    const nonAuto = healCtx.fixDuplicateUsageSubject({
      dept: '电炉一车间', person: '张三', name: 'Shell\\46# 液压油', remark: '维修车辆使用', usage: '其他综合物资', subject: '510107'
    });
    assert.strictEqual(nonAuto.subject, '510107', `${file}: non-auto dept must NOT heal to 51010606`);
  }
  console.log('[Iron 13/13] Auto-repair oil (汽修/51010606) preservation & cache heal PASSED (HJF/OST)');
}

// 14. 钢材换算防漏判重复铁律（HJF/KPS/OST 全三端 + shared_ledger_engine.js）
{
  const sleSrc = fs.readFileSync('shared_ledger_engine.js', 'utf8');
  const fnStart = sleSrc.indexOf('function getSteelRemarkUnitEn(');
  const fnEnd = sleSrc.indexOf('function applySingleSteelRowToWorktable(', fnStart);
  assert.ok(fnStart > 0 && fnEnd > fnStart, 'Cannot extract writeSteelCalcBackToRow');
  const synced = [];
  const ctx = vm.createContext({
    String, Number, Math,
    formatSteelNum: (n) => String(Number(Number(n).toFixed(2))),
    syncMasterRowEdit: (row) => synced.push({ ...row })
  });
  vm.runInContext(sleSrc.slice(fnStart, fnEnd), ctx);
  const target = { _id: 'r1', date: '2026-12-29', dept: '原料一车间', code: '05000063197', name: '[停用]钢板\\δ=3×1500×6000mm Q235B', qty: '2', unit: '张', remark: '维修用' };
  ctx.writeSteelCalcBackToRow(target, { outVal: 423.9, outUnit: '千克', pieces: 2 }, true, true);
  assert.strictEqual(target.qty, '423.9');
  assert.strictEqual(target._origQty, '2', 'must snapshot original qty before first steel conversion');
  assert.strictEqual(target._origUnit, '张', 'must snapshot original unit');
  assert.strictEqual(target._origRemark, '维修用', 'must snapshot original remark');
  assert.strictEqual(target._steelConverted, true);
  // 再次换算不得覆盖原始申报数量
  ctx.writeSteelCalcBackToRow(target, { outVal: 635.85, outUnit: '千克', pieces: 3 }, true, true);
  assert.strictEqual(target._origQty, '2', 're-converting must preserve earliest _origQty');

  for (const file of ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(src.includes('shared_ledger_engine.js?v=20270101c'), `${file}: must reference shared_ledger_engine.js?v=20270101c`);
    assert.ok(src.includes('existingSteelWeightKeys') && src.includes('keepOrigMeta'), `${file}: must support steel conversion dedup & merge metadata preservation`);

    // 模拟 runAudit 建键 + auditSingleSheet 判重
    const buildStart = src.indexOf('const existingKeys = new Set();');
    const buildEnd = src.indexOf('const state = {', buildStart);
    assert.ok(buildStart > 0 && buildEnd > buildStart, `${file}: cannot extract existingKeys builder`);
    const dedupCtx = vm.createContext({
      Set, Map, String, Boolean, RegExp,
      normalizeQtyKey: (q) => String(q ?? '').replace(/\.0+$/, '').trim(),
      dedupMergedName: (n) => String(n || '').trim(),
      steelWeightMap: new Map([['05000063197', 211.95]]),
      masterRecords: [
        // 场景1：新换算（含 _origQty/_origRemark）
        { date: '2026-12-29', dept: '原料一车间', code: '05000063197', name: '[停用]钢板\\δ=3×1500×6000mm Q235B', qty: '423.9', unit: '千克', remark: '2PCS维修用', _origQty: '2', _origRemark: '维修用', _origPieces: '2', _steelConverted: true },
        // 场景2：旧数据（无 _origQty，有 2batang 前缀）
        { date: '2026-12-28', dept: '电炉一车间', code: '05000088888', name: '方管', qty: '120', unit: 'kg', remark: '2batang护栏用' },
        // 场景3：旧数据（无 _origQty、无前缀，仅 kg 单位钢材）
        { date: '2026-12-27', dept: '机修车间', code: '05000063197', name: '[停用]钢板\\δ=3×1500×6000mm Q235B', qty: '423.9', unit: '千克', remark: '补板' }
      ]
    });
    vm.runInContext(src.slice(buildStart, buildEnd) + '\nthis.ek = existingKeys; this.sw = existingSteelWeightKeys;', dedupCtx);
    const hitCheck = (item) => {
      const rem = String(item.remark || '').trim();
      const baseRem = rem.replace(/^\s*\d+(?:\.\d+)?\s*(?:batang|pcs|roll)\s*/i, '').replace(/\s*[（(]\s*\d+(?:\.\d+)?\s*(?:根|张|片|块|板|卷)\s*[）)]/g, '').trim();
      const fp = `${item.date}|${item.dept}|${item.code}|${dedupCtx.normalizeQtyKey(item.qty)}|${rem}`;
      const isPiece = !item.unit || /^(?:张|根|支|片|块|板|卷|条|pcs|batang|roll)$/i.test(item.unit);
      return dedupCtx.ek.has(fp) || (isPiece && dedupCtx.sw.has(`${item.date}|${item.dept}|${item.code}|${baseRem}`));
    };
    assert.strictEqual(hitCheck({ date: '2026-12-29', dept: '原料一车间', code: '05000063197', qty: '2', unit: '张', remark: '维修用' }), true, `${file}: scenario 1 (_origQty) must match as duplicate`);
    assert.strictEqual(hitCheck({ date: '2026-12-29', dept: '原料一车间', code: '05000063197', qty: '1', unit: '张', remark: '维修用' }), false, `${file}: brand-new 1张 with _origQty=2 must NOT false-positive`);
    assert.strictEqual(hitCheck({ date: '2026-12-28', dept: '电炉一车间', code: '05000088888', qty: '2', unit: '根', remark: '护栏用' }), true, `${file}: scenario 2 (batang prefix) must match as duplicate`);
    assert.strictEqual(hitCheck({ date: '2026-12-28', dept: '电炉一车间', code: '05000088888', qty: '3', unit: '根', remark: '护栏用' }), false, `${file}: brand-new 3根 with 2batang must NOT false-positive`);
    assert.strictEqual(hitCheck({ date: '2026-12-27', dept: '机修车间', code: '05000063197', qty: '2', unit: '张', remark: '补板' }), true, `${file}: scenario 3 (legacy kg steel w/o prefix) must match as duplicate`);
  }
  console.log('[Iron 14/14] Steel conversion anti-duplicate (snapshot + prefix + legacy kg fallback) PASSED (HJF/KPS/OST)');
}

// 15. 请购与配送跨日联动铁律（方案B增强：纯仓库+货位空行合单扣减 ｜ A岗/B岗同构 ｜ 未开单忽略 ｜ 半审批整单扣除非分开配送 ｜ 跨日 原日−1 / 同意日+1 ｜ 备注与行备注分离）
{
  for (const file of ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
    const src = fs.readFileSync(file, 'utf8');
    assert.ok(src.includes('overrideResolvedDate'), `${file}: commitProcItemsToApproved/approveProcItem must accept overrideResolvedDate`);
    assert.ok(src.includes('p.resolvedDate = useResolved;'), `${file}: commitProcItemsToApproved must stamp resolvedDate from useResolved`);
    assert.ok(src.includes('item.resolvedDate = getLocalTodayDateStr();'), `${file}: rejectProcItem must stamp resolvedDate`);
    assert.ok(src.includes('✅ 算${origDate.slice(5)}'), `${file}: cross-day pending items must show 算MM-DD button`);
    assert.ok(src.includes('wb-pr-updated'), `${file}: persistProcApprovals must post wb-pr-updated`);
    assert.ok(src.includes('wb-proc-reload'), `${file}: must handle wb-proc-reload from delivery desk`);
  }

  const m16 = fs.readFileSync('modules/mod_16col_yellow.js', 'utf8');
  for (const token of [
    'hjf_deliv_pr_hold_v1', 'kps_deliv_pr_hold_v1',
    'function classifyPrItemWhCat', 'function buildPrSlipGroups',
    'function toggleSplitPrSlip', 'async function resolvePrSlipAll',
    'id="d-sync-pr"', 'wb-pr-updated', '请购暂扣（仓+货位）',
    'd-pr-split', 'd-pr-unsplit', 'd-pr-approve-slip',
    'await syncProcApprovals(true, false);', 'data-rdate='
  ]) {
    assert.ok(m16.includes(token), `mod_16col_yellow.js missing PR-delivery token: ${token}`);
  }
  assert.ok(!m16.includes('class="d-pr-cand"'), 'old docNo candidate dropdown must be removed in Scheme B');
  assert.ok(m16.includes("headers: ['日期', '来源', '分类', '单据号', '部门/领料人', '货位', '行数', '物资摘要', '备注', '行备注']"), 'delivery & self-pickup tables must display 备注 & 行备注');

  const grabFn = (name) => {
    const start = m16.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, `cannot find function ${name}`);
    let depth = 0, end = -1;
    for (let i = m16.indexOf('{', start); i < m16.length; i++) {
      if (m16[i] === '{') depth++;
      else if (m16[i] === '}') {
        depth--;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    assert.ok(end > start, `cannot find end of function ${name}`);
    return m16.slice(start, end);
  };

  const vmCode = [
    `const DELIV_CATS = [
      { id: 'aux', label: '辅料仓' },
      { id: 'parts', label: '配件仓' },
      { id: 'gen_1', label: 'P3' },
      { id: 'gen_2', label: 'P7' },
      { id: 'gen_3', label: 'P2' },
      { id: 'off_other', label: '不在帐其他' }
    ];`,
    `const CAT_LABEL_MAP = Object.fromEntries(DELIV_CATS.map(c => [c.id, c.label]));`,
    `const PR_SRC_CFG = [
      { src: 'hjf', label: 'HJF', desk: 'hjf_ost' },
      { src: 'ost_vnext', label: 'OST(新)', desk: 'hjf_ost' },
      { src: 'kps', label: 'KPS', desk: 'kps_bjl_ckm' }
    ];`,
    `const DESK_A_EXCLUDED_LOCS = new Set(['6-07', '6-08', '6K13', '9']);`,
    grabFn('normalizeDeskALoc'),
    grabFn('isDeskAExcludedLoc'),
    grabFn('matchLocSteelOrOil'),
    grabFn('getLocalTodayIso'),
    grabFn('normPrMatCode'),
    grabFn('normPrDeptCore'),
    grabFn('normPrMatName'),
    grabFn('getPrKey'),
    grabFn('getPrResolvedDate'),
    grabFn('getPrEffectiveOutDate'),
    grabFn('daysBetweenIso'),
    grabFn('doesPrMatchItem'),
    grabFn('buildPrLookup'),
    grabFn('inferOffbookSubComp'),
    grabFn('getDocSourceKey'),
    grabFn('formatDocSourceLabel'),
    grabFn('normalizeDateFilterObj'),
    grabFn('isDateFilterAll'),
    grabFn('getDateFilterUpperBound'),
    grabFn('matchesDateFilter'),
    grabFn('formatDateFilterLabel'),
    grabFn('classifyPrItemWhCat'),
    grabFn('buildPrSlipGroups'),
    grabFn('setPrSlipOutDate'),
    grabFn('toggleSplitPrSlip'),
    grabFn('computeDeliverySummary'),
    grabFn('fmtRegPlusCarryText'),
    grabFn('buildDeliveryReportText'),
    `this.api = { classifyPrItemWhCat, buildPrSlipGroups, setPrSlipOutDate, toggleSplitPrSlip, computeDeliverySummary, buildDeliveryReportText };`
  ].join('\n');

  const mkHarness = (docsByDate, prHjf = [], prKps = [], steelSet = new Set(), excludedMap = new Map()) => {
    const prState = {
      items: { hjf: prHjf, ost_vnext: [], kps: prKps },
      loaded: { hjf: true, ost_vnext: true, kps: true },
      byDesk: {
        hjf_ost: { manualBinds: {}, manualUnbinds: {}, heldDocs: {}, splitSlips: {}, prOutDates: {}, recentActions: [] },
        kps_bjl_ckm: { manualBinds: {}, manualUnbinds: {}, heldDocs: {}, splitSlips: {}, prOutDates: {}, recentActions: [] }
      }
    };
    const rawState = { docs: docsByDate };
    const ctx = vm.createContext({
      Set, Map, Array, Object, String, Number, Boolean, RegExp, Date, Math,
      prState,
      rawState,
      normIsoDateAny: (v) => {
        const s = String(v || '').trim();
        const m = s.match(/(\d{4})[.\-\/年](\d{1,2})[.\-\/月](\d{1,2})/);
        return m ? `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}` : s;
      },
      isFiveGasItem: (name) => /氧气|乙炔|氩气|二氧化碳|氮气/.test(String(name || '')),
      isPrExcludedForDeskA: (code, wh, loc) => {
        if (loc && ['6-07', '6-08', '6K13', '9'].includes(String(loc).trim().toUpperCase())) return true;
        const arr = excludedMap.get(String(code || '').trim());
        return Array.isArray(arr) && arr.length > 0 && arr.every(lp => ['6-07', '6-08', '6K13', '9'].includes(lp));
      },
      lookupStockLocCategory: (code) => steelSet.has(String(code || '').trim()) ? { catId: 'gen_1', source: '现存量', matchedLoc: '6104CD' } : null,
      resolveOffbookCategory: () => ({ catId: 'off_other', source: '', matchedLoc: '' }),
      persistPrHoldDesk: () => {},
      U: { toast: () => {} },
      collectRawDeliveryDocs: () => {
        const allDocMap = new Map();
        const availDatesSet = new Set();
        rawState.docs.forEach(d => {
          availDatesSet.add(d.date);
          allDocMap.set(`${d.src}|${d.docNo}`, {
            src: d.src,
            subComp: d.subComp || d.src,
            docNo: d.docNo,
            date: d.date,
            dept: d.dept,
            cats: new Set(d.items.map(it => it.catId)),
            items: d.items.map(it => ({ ...it }))
          });
        });
        return { allDocMap, availDatesSet, offSelfByDate: new Map(), stockHitByDate: new Map(), selfItems: [] };
      }
    });
    vm.runInContext(vmCode, ctx);
    return { ctx, prState, rawState, api: ctx.api };
  };

  // 场景 1：5 张 P3 单据，电厂 P3 + 煤气站 P3 待同意 → 5 - 2 = 3 单
  const p3Docs = [1, 2, 3, 4, 5].map(i => ({
    src: 'hjf', docNo: `CK-P3-${i}`, date: '2026-12-30', dept: `部门${i}`,
    items: [{ catId: 'gen_1', catLabel: 'P3', dept: `部门${i}`, wh: '综合仓', code: `05000${i}`, name: '钢板', qty: 1, unit: '张', loc: '6104CD', rem: '' }]
  }));
  const prP3 = [
    { id: 'p1', sig: 's1', procDept: '设备', status: 'pending', row: { date: '2026-12-30', dept: '电厂', warehouse: '综合仓', code: '050001', name: '钢板', qty: 1 } },
    { id: 'p2', sig: 's2', procDept: '维修', status: 'pending', row: { date: '2026-12-30', dept: '煤气站一车间', warehouse: '综合仓', code: '050002', name: '槽钢', qty: 2 } }
  ];
  const h1 = mkHarness(p3Docs, prP3, [], new Set(['050001', '050002']));
  const s1 = h1.api.computeDeliverySummary('2026-12-30', 'hjf_ost');
  assert.strictEqual(s1.stats.gen_1.rawTotal, 5);
  assert.strictEqual(s1.stats.gen_1.prHold, 2);
  assert.strictEqual(s1.stats.gen_1.total, 3, '5 P3 docs minus 2 PR slips = 3');
  assert.ok(h1.api.buildDeliveryReportText(s1, '2026-12-30').includes('原5−暂2') && h1.api.buildDeliveryReportText(s1, '2026-12-30').includes('请购暂扣（不配送）：2 单（P3 2）'));

  // 场景 2：同部门+同仓+同货位但不同请购部门（图1 安全部 综合仓）→ 合算 1 单；通用仓 P2 与 综合仓 P2 分算 2 单
  const p2Docs = [1, 2, 3, 4].map(i => ({
    src: 'hjf', docNo: `CK-P2-${i}`, date: '2026-12-23', dept: '安全部',
    items: [{ catId: 'gen_3', catLabel: 'P2', dept: '安全部', wh: '综合仓', code: `05001${i}`, name: '油漆', qty: 1, unit: '桶', loc: 'P2', rem: '' }]
  }));
  const prP2 = [
    { id: 'a1', sig: 'sa1', procDept: '设备', status: 'pending', row: { date: '2026-12-23', dept: '安全部', warehouse: '综合仓', code: '05000145728', name: '面漆', qty: 2 } },
    { id: 'a2', sig: 'sa2', procDept: '事', status: 'pending', row: { date: '2026-12-23', dept: '安全部', warehouse: '综合仓', code: '05000115078', name: '油漆', qty: 2 } },
    { id: 'a3', sig: 'sa3', procDept: '设备', status: 'pending', row: { date: '2026-12-23', dept: '安全部', warehouse: '通用仓', code: '05000199999', name: '刷子', qty: 3 } },
    // 未开单必须完全忽略
    { id: 'u1', sig: 'su1', procDept: '未开单（之后开）', status: 'unopened', row: { date: '2026-12-23', dept: '煤气站一车间', warehouse: '通用仓', code: '0500018751', name: '滚筒刷头', qty: 30 } },
    // 五气与 A岗排除货位必须忽略
    { id: 'g1', sig: 'sg1', procDept: '设备', status: 'pending', row: { date: '2026-12-23', dept: '维修车间', warehouse: '综合仓', code: '05000999', name: '氧气', qty: 2 } },
    { id: 'x1', sig: 'sx1', procDept: '设备', status: 'pending', row: { date: '2026-12-23', dept: '电厂', warehouse: '综合仓', code: 'EXCL-1', name: '备件X', qty: 1 } }
  ];
  const h2 = mkHarness(p2Docs, prP2, [], new Set(), new Map([['EXCL-1', ['6-08']]]));
  const s2 = h2.api.computeDeliverySummary('2026-12-23', 'hjf_ost');
  assert.strictEqual(s2.stats.gen_3.prHold, 2, '安全部综合仓(2 items diff procDept)=1 + 通用仓=1, unopened/gas/6-08 ignored');
  assert.strictEqual(s2.stats.gen_3.total, 2, '4 P2 - 2 = 2');

  // 场景 3：半审批整单暂扣 + 手动点击「分开配送」释放原日期 + 跨日同意补送 +1
  const prMix = [
    { id: 'm1', sig: 'sm1', status: 'approved', resolvedDate: '2026-12-30', row: { date: '2026-12-30', dept: '原料一车间', warehouse: '配件仓', code: '090001', name: '托辊', qty: 10 } },
    { id: 'm2', sig: 'sm2', status: 'pending', row: { date: '2026-12-30', dept: '原料一车间', warehouse: '配件仓', code: '090002', name: '直角尺', qty: 2 } }
  ];
  const partDoc = [{ src: 'hjf', docNo: 'CK-PT-1', date: '2026-12-30', dept: '原料一车间', items: [{ catId: 'parts', catLabel: '配件仓', dept: '原料一车间', wh: '配件仓', code: '090001', name: '托辊', qty: 10, unit: '个', loc: 'P4', rem: '' }] }];
  const h3 = mkHarness(partDoc, prMix);
  const s3Held = h3.api.computeDeliverySummary('2026-12-30', 'hjf_ost');
  assert.strictEqual(s3Held.stats.parts.prHold, 1, 'slip with 1 approved + 1 pending must hold whole slip');
  assert.strictEqual(s3Held.stats.parts.total, 0);
  assert.strictEqual(s3Held.prHeldSlips[0].canSplit, true, 'mixed approved+pending slip must expose split button');
  // 切到次日：不扣次日，但进入 prOverduePendingSlips 提醒
  const s3NextBefore = h3.api.computeDeliverySummary('2026-12-31', 'hjf_ost');
  assert.strictEqual(s3NextBefore.stats.parts.prHold, 0, 'must NOT deduct earlier pending slip from current date view');
  assert.strictEqual(s3NextBefore.prOverduePendingSlips.length, 1, 'overdue pending slip must surface inline');

  // 手动「分开配送」→ 原日恢复不扣；次日同意待回复项 → 次日 +1 补送，原日仍不扣
  h3.api.toggleSplitPrSlip('hjf_ost', s3Held.prHeldSlips[0].slipKey, true);
  const s3SplitD1 = h3.api.computeDeliverySummary('2026-12-30', 'hjf_ost');
  assert.strictEqual(s3SplitD1.stats.parts.prHold, 0, 'after split, approved portion releases origDate');
  assert.strictEqual(s3SplitD1.stats.parts.total, 1);
  prMix[1].status = 'approved';
  prMix[1].resolvedDate = '2026-12-31';
  const s3SplitD1After = h3.api.computeDeliverySummary('2026-12-30', 'hjf_ost');
  const s3SplitD2After = h3.api.computeDeliverySummary('2026-12-31', 'hjf_ost');
  assert.strictEqual(s3SplitD1After.stats.parts.total, 1, 'split origDate stays 1 (no retroactive -1)');
  assert.strictEqual(s3SplitD2After.stats.parts.carryover, 1, 'split pending item approved next day adds +1 carryover');
  assert.strictEqual(s3SplitD2After.stats.parts.total, 1);

  // 场景 4：未拆分整单跨日同意 → 原日 −1 / 同意日 +1；点击「算前天」→ 原日 0 / 今天 0
  const prCross = [{ id: 'c1', sig: 'sc1', status: 'approved', resolvedDate: '2026-12-31', row: { date: '2026-12-30', dept: '原料一车间', warehouse: '配件仓', code: '090009', name: '轴承', qty: 1 } }];
  const h4 = mkHarness(partDoc, prCross);
  assert.strictEqual(h4.api.computeDeliverySummary('2026-12-30', 'hjf_ost').stats.parts.total, 0, 'cross-day deferred stays -1 on origDate');
  assert.strictEqual(h4.api.computeDeliverySummary('2026-12-31', 'hjf_ost').stats.parts.carryover, 1, 'cross-day deferred adds +1 on resolvedDate');
  prCross[0].resolvedDate = '2026-12-30';
  assert.strictEqual(h4.api.computeDeliverySummary('2026-12-30', 'hjf_ost').stats.parts.total, 1, '算前天 restores origDate');
  assert.strictEqual(h4.api.computeDeliverySummary('2026-12-31', 'hjf_ost').stats.parts.carryover, 0, '算前天 does not add +1 next day');

  // 场景 5：B岗 KPS 同步生效
  const kpsDocs = [1, 2].map(i => ({ src: 'kps', docNo: `KP-${i}`, date: '2026-12-30', dept: '机修', items: [{ catId: 'parts', catLabel: '配件仓', dept: '机修', wh: '配件仓', code: `K${i}`, name: '螺丝', qty: 5, unit: '套', loc: 'P4', rem: '' }] }));
  const kpsPr = [{ id: 'kp1', sig: 'skp1', status: 'pending', row: { date: '2026-12-30', dept: '机修', warehouse: '配件仓', code: 'K1', name: '螺丝', qty: 5 } }];
  const hB = mkHarness(kpsDocs, [], kpsPr);
  const sB = hB.api.computeDeliverySummary('2026-12-30', 'kps_bjl_ckm');
  assert.strictEqual(sB.stats.parts.rawTotal, 2);
  assert.strictEqual(sB.stats.parts.prHold, 1);
  assert.strictEqual(sB.stats.parts.total, 1, 'Desk B KPS must use identical Scheme B deduction');

  // 场景 6：领料单日期 2027-01-01、实际出库/入单 2027-01-02 → 默认按 2027-01-02 扣减且可手改至 2027-01-03，不污染原领料日期
  const prOutShift = [
    { id: 'os1', sig: 'sos1', status: 'pending', createdAt: '2027/1/2 09:30:00', row: { date: '2027-01-01', dept: '调度中心', warehouse: '综合仓', code: '0500991', name: '手套', qty: 2 } },
    { id: 'os2', sig: 'sos2', status: 'pending', createdAt: '2027/1/2 09:35:00', row: { date: '2027-01-01', dept: '调度中心', warehouse: '综合仓', code: '0500992', name: '胶带', qty: 3 } }
  ];
  const outDocs = [
    { src: 'hjf', docNo: 'CK-0102', date: '2027-01-02', dept: '调度中心', items: [{ catId: 'gen_3', catLabel: 'P2', dept: '调度中心', wh: '综合仓', code: '0500991', name: '手套', qty: 2, unit: '双', loc: 'P2', rem: '' }] },
    { src: 'hjf', docNo: 'CK-0103', date: '2027-01-03', dept: '调度中心', items: [{ catId: 'gen_3', catLabel: 'P2', dept: '调度中心', wh: '综合仓', code: '0500991', name: '手套', qty: 2, unit: '双', loc: 'P2', rem: '' }] }
  ];
  const h6 = mkHarness(outDocs, prOutShift);
  const s6d1 = h6.api.computeDeliverySummary('2027-01-01', 'hjf_ost');
  const s6d2 = h6.api.computeDeliverySummary('2027-01-02', 'hjf_ost');
  assert.strictEqual(s6d1.stats.gen_3.prHold, 0, '2027-01-01 req entered on 01-02 must NOT hold 01-01');
  assert.strictEqual(s6d2.stats.gen_3.prHold, 1, 'must hold 2027-01-02 by createdAt');
  assert.strictEqual(s6d2.prHeldSlips[0].reqDate, '2027-01-01', 'must keep reqDate=01-01 for display hint');
  assert.strictEqual(s6d2.prHeldSlips[0].outDate, '2027-01-02');
  h6.api.setPrSlipOutDate('hjf_ost', s6d2.prHeldSlips[0].items, '2027-01-03', s6d2.prHeldSlips[0].slipKey);
  assert.strictEqual(h6.api.computeDeliverySummary('2027-01-02', 'hjf_ost').stats.gen_3.prHold, 0, 'shift to 01-03 must release 01-02');
  assert.strictEqual(h6.api.computeDeliverySummary('2027-01-03', 'hjf_ost').stats.gen_3.prHold, 1, 'shift to 01-03 must hold 01-03');
  assert.strictEqual(prOutShift[0].row.date, '2027-01-01', 'must never mutate source requisition row.date');

  console.log('[Iron 15/15] Scheme B PR-delivery (wh+loc, Desk A/B, unopened ignored, splitSlips, cross-day -1/+1, outDate shift, remarks) PASSED');
}

// 16. 气体/不在帐总账与待打行内可编辑 + 待打直入总账 + 删除无刷新不重置滚动条/拖拽位置
{
  const gb = fs.readFileSync('modules/mod_gas_borrow.js', 'utf8');
  assert.ok(gb.includes('min-width:132px;width:132px;">日期</th>'), 'ledger date column must be wide enough for full YYYY年MM月DD日');
  assert.ok(gb.includes('.gb-ltbl th.gb-sticky-r'), 'ledger/queue action column must stay sticky right');
  assert.ok(gb.includes('id="gb-ledger-batch"') && gb.includes('data-act-to-ledger='), 'queue must support both batch and per-row push-to-ledger');
  assert.ok(gb.includes('class="gb-qcell') && gb.includes('data-qfield="remark"'), 'queue rows must be inline editable');
  assert.ok(gb.includes('exportGeneralLedgerExcel(buildSortedLedgerRows(true))'), 'ledger export must read live rows');
  assert.ok(gb.includes('copyGeneralLedgerTsv(buildSortedLedgerRows(true), ev)'), 'ledger copy must read live rows');
  assert.ok(gb.includes('removeRecRowsInPlace('), 'deletes and queue-to-ledger moves must update DOM in-place');

  const delBlockStart = gb.indexOf("root.querySelectorAll('[data-act-del]')");
  const delBlockEnd = gb.indexOf('  let _gbMountedRoot = null;', delBlockStart);
  assert.ok(delBlockStart > 0 && delBlockEnd > delBlockStart, 'cannot locate [data-act-del] block');
  assert.ok(!gb.slice(delBlockStart, delBlockEnd).includes('renderModule(root)'), '[data-act-del] must not call renderModule(root)');

  const offDelStart = gb.indexOf("root.querySelectorAll('[data-off-idx]')");
  const offDelEnd = gb.indexOf("} else if (state.activeTab === 'auto')", offDelStart);
  assert.ok(gb.slice(offDelStart, offDelEnd).includes('Number(inp.dataset.offIdx)'), 'offbook input handlers must read dataset.offIdx dynamically');

  const autoDelStart = gb.indexOf("root.querySelectorAll('[data-auto-idx]')");
  const autoDelEnd = gb.indexOf("} else if (state.activeTab === 'ledger')", autoDelStart);
  assert.ok(gb.slice(autoDelStart, autoDelEnd).includes('Number(inp.dataset.autoIdx)'), 'auto-board input handlers must read dataset.autoIdx dynamically');

  assert.ok(gb.includes('date: today') && gb.includes('onShow()'), 'mod_gas_borrow must reset gasForm/offForm date to today on hydrate and onShow');
  console.log('[Iron 16/16] mod_gas_borrow ledger/queue inline edit, direct push-to-ledger & no-refresh delete PASSED');
}

// 17. 配送明细细分 HJF / OST（含不在帐拆分公司与多来源筛选）+ 全视图多选日期/区间筛选
{
  const m16 = fs.readFileSync('modules/mod_16col_yellow.js', 'utf8');
  for (const token of [
    "renderMultiDatePickerHtml('d-mdp'",
    "renderMultiDatePickerHtml('off-mdp'",
    "renderMultiDatePickerHtml('m1-mdp'",
    'data-dpill-src=',
    'data-dkpi-src=',
    '不在帐-HJF',
    '不在帐-OST',
    '不在帐-KPS',
    '不在帐-BJL',
    '不在帐-CKM',
    'function inferOffbookSubComp',
    'function formatDocSourceLabel',
    'function matchesDateFilter'
  ]) {
    assert.ok(m16.includes(token), `mod_16col_yellow.js missing token: ${token}`);
  }

  const grabFn17 = (name) => {
    const start = m16.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, `cannot find function ${name}`);
    let depth = 0, end = -1;
    for (let i = m16.indexOf('{', start); i < m16.length; i++) {
      if (m16[i] === '{') depth++;
      else if (m16[i] === '}') {
        depth--;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    return m16.slice(start, end);
  };

  const ctx17 = vm.createContext({
    Set, Map, Array, Object, String, Number, Boolean, RegExp, Date, Math,
    prState: {
      items: { hjf: [], ost_vnext: [], kps: [] },
      loaded: { hjf: true, ost_vnext: true, kps: true },
      byDesk: {
        hjf_ost: { manualBinds: {}, manualUnbinds: {}, heldDocs: {} },
        kps_bjl_ckm: { manualBinds: {}, manualUnbinds: {}, heldDocs: {} }
      }
    },
    normIsoDateAny: (v) => String(v || '').trim(),
    persistPrHoldDesk: () => {},
    U: { toast: () => {} },
    collectRawDeliveryDocs: () => {
      const docs = [
        { src: 'offbook', subComp: 'hjf', docNo: '2026-12-29|hjf|原料一车间|aux', date: '2026-12-29', dept: '原料一车间', cats: new Set(['aux']), items: [{ catId: 'aux', catLabel: '辅料仓', dept: '原料一车间', code: 'A1', name: '抹布', qty: 1, unit: '件', loc: 'A1', rem: '' }] },
        { src: 'offbook', subComp: 'ost', docNo: '2026-12-30|ost|HSE|off_other', date: '2026-12-30', dept: 'HSE', cats: new Set(['off_other']), items: [{ catId: 'off_other', catLabel: '不在帐其他', dept: 'HSE', code: 'OST-1', name: '警示带', qty: 2, unit: '卷', loc: 'B1', rem: '' }] },
        { src: 'ost', subComp: 'ost', docNo: 'CK-OST-1', date: '2026-12-31', dept: '电炉一车间', cats: new Set(['gen_3']), items: [{ catId: 'gen_3', catLabel: 'P2', dept: '电炉一车间', code: '0500001', name: '螺栓', qty: 5, unit: '套', loc: 'P2', rem: '' }] }
      ];
      const selfItems = [
        { src: 'hjf', subComp: 'hjf', date: '2026-12-29', docNo: 'CK-SELF-1', wh: '综合仓', dept: '施工管理部', code: 'S1', name: '手套', qty: 2, unit: '副', loc: 'A1', rem: '自取' },
        { src: 'offbook', subComp: 'ost', date: '2026-12-30', docNo: '-', wh: '不在帐', dept: 'HSE', code: '', name: '胶带', qty: 1, unit: '卷', loc: '', rem: '自取' }
      ];
      const allDocMap = new Map();
      const availDatesSet = new Set();
      docs.forEach(d => { availDatesSet.add(d.date); allDocMap.set(`${d.src}|${d.docNo}`, d); });
      return { allDocMap, availDatesSet, offSelfByDate: new Map([['2026-12-30', 1]]), stockHitByDate: new Map(), selfItems };
    }
  });
  vm.runInContext([
    `const DELIV_CATS = [{ id:'aux',label:'辅料仓'},{id:'parts',label:'配件仓'},{id:'gen_1',label:'P3'},{id:'gen_2',label:'P7'},{id:'gen_3',label:'P2'},{id:'off_other',label:'不在帐其他'}];`,
    `const CAT_LABEL_MAP = Object.fromEntries(DELIV_CATS.map(c => [c.id, c.label]));`,
    `const PR_SRC_CFG = [{ src:'hjf',label:'HJF',desk:'hjf_ost'},{src:'ost_vnext',label:'OST(新)',desk:'hjf_ost'},{src:'kps',label:'KPS',desk:'kps_bjl_ckm'}];`,
    grabFn17('getLocalTodayIso'),
    grabFn17('normPrMatCode'),
    grabFn17('normPrDeptCore'),
    grabFn17('normPrMatName'),
    grabFn17('getPrKey'),
    grabFn17('getPrResolvedDate'),
    grabFn17('getPrEffectiveOutDate'),
    grabFn17('daysBetweenIso'),
    grabFn17('doesPrMatchItem'),
    grabFn17('buildPrLookup'),
    grabFn17('resolvePrBinding'),
    grabFn17('inferOffbookSubComp'),
    grabFn17('getDocSourceKey'),
    grabFn17('formatDocSourceLabel'),
    grabFn17('normalizeDateFilterObj'),
    grabFn17('isDateFilterAll'),
    grabFn17('getDateFilterUpperBound'),
    grabFn17('matchesDateFilter'),
    grabFn17('formatDateFilterLabel'),
    grabFn17('classifyPrItemWhCat'),
    grabFn17('buildPrSlipGroups'),
    grabFn17('computeDeliverySummary'),
    grabFn17('fmtRegPlusCarryText'),
    grabFn17('buildDeliveryReportText'),
    `this.api = { inferOffbookSubComp, formatDocSourceLabel, computeDeliverySummary, buildDeliveryReportText };`
  ].join('\n'), ctx17);

  for (const tok of [
    'data-tab="selfpickup"',
    'function collectRawSelfDocs',
    'function computeSelfSummary',
    'function buildSelfReportText',
    'function exportSelfWorkbook',
    "renderMultiDatePickerHtml('s-mdp'",
    'id="s-table-box"',
    'data-spill-src=',
    'data-skpi-src=',
    'data-scat=',
    "name: '自取汇总'",
    "name: '自取明细'"
  ]) {
    assert.ok(m16.includes(tok), `mod_16col_yellow.js missing standalone self-pickup token: ${tok}`);
  }
  assert.ok(!m16.includes('id="d-self-panel"'), 'redundant inline #d-self-panel must be removed from 配送明细');
  assert.ok(!m16.includes('delivState.selfSrc'), 'removed delivState.selfSrc must not linger');
  assert.ok(!m16.includes('delivState.selfPage'), 'removed delivState.selfPage must not linger');

  const ctxSelf = vm.createContext({
    Set, Map, Array, Object, String, Number, Boolean, RegExp, Date, Math,
    buckets: {
      hjf: {
        selfRows: [
          ['', 'CK-SELF-1', '2026-12-29', '综合仓', '', '施工管理部', 'S1', '手套', '副', 2, '自取', '', '', '', '', 'A1'],
          ['', 'CK-SELF-1', '2026-12-29', '综合仓', '', '施工管理部', 'S2', '安全帽', '顶', 1, '自取', '', '', '', '', 'A2'],
          ['', 'CK-SELF-2', '2026-12-30', '综合仓', '', '机修车间', 'S3', '氧气', '瓶', 1, '自取', '', '', '', '', 'Q1']
        ]
      },
      ost: { selfRows: [] },
      ost_vnext: { selfRows: [] },
      kps: { selfRows: [] },
      bjl: { selfRows: [] },
      ckm: { selfRows: [] }
    },
    rebuildStockLocIndex: () => {},
    normIsoDateAny: (v) => String(v || '').trim(),
    parseQty: (v) => Number(v) || 0,
    isFiveGasItem: (name) => /氧气|乙炔|氩气|二氧化碳|氮气|丙烷/.test(String(name || '')),
    resolveInbookCategory: () => ({ catId: 'aux', source: '规则', matchedLoc: '' }),
    getMergedOffbookRows: () => [
      { group: 'hjf_ost', isGas: false, isSelfPickup: true, isoDate: '2026-12-30', company: 'OST', deptPerson: 'HSE', code: '', name: '胶带', qty: 1, unit: '卷', loc: '', remark: '自取' },
      { group: 'hjf_ost', isGas: false, isSelfPickup: false, isoDate: '2026-12-30', company: 'HJF', deptPerson: '原料一车间', code: '', name: '抹布', qty: 2, unit: '件', loc: '', remark: '配送' }
    ],
    isOffbookSelfPickup: () => false,
    resolveOffbookCategory: () => ({ catId: 'off_other', source: '规则', matchedLoc: '' }),
    normalizeOffbookDeptKey: (v) => String(v || '').trim(),
    U: { toast: () => {} }
  });
  vm.runInContext([
    `const DELIV_CATS = [{ id:'aux',label:'辅料仓'},{id:'parts',label:'配件仓'},{id:'gen_1',label:'P3'},{id:'gen_2',label:'P7'},{id:'gen_3',label:'P2'},{id:'off_other',label:'不在帐其他'}];`,
    `const CAT_LABEL_MAP = Object.fromEntries(DELIV_CATS.map(c => [c.id, c.label]));`,
    `const DESK_A_EXCLUDED_LOCS = new Set(['6-07', '6-08', '6K13', '9']);`,
    grabFn17('normalizeDeskALoc'),
    grabFn17('isDeskAExcludedLoc'),
    grabFn17('inferOffbookSubComp'),
    grabFn17('normalizeDateFilterObj'),
    grabFn17('isDateFilterAll'),
    grabFn17('getDateFilterUpperBound'),
    grabFn17('matchesDateFilter'),
    grabFn17('formatDateFilterLabel'),
    grabFn17('collectRawSelfDocs'),
    grabFn17('computeSelfSummary'),
    grabFn17('buildSelfReportText'),
    `this.api = { computeSelfSummary, buildSelfReportText };`
  ].join('\n'), ctxSelf);

  const selfAll = ctxSelf.api.computeSelfSummary({ dates: [], start: '', end: '' }, 'hjf_ost');
  assert.strictEqual(selfAll.totals.total, 2, 'self-pickup must dedup CK-SELF-1 (2 rows -> 1 doc) + 1 offbook OST doc and skip gas');
  assert.strictEqual(selfAll.totals.hjf, 1, 'must count 1 in-book HJF self-pickup doc');
  assert.strictEqual(selfAll.totals.offByComp.ost, 1, 'must count 1 offbook OST self-pickup doc');
  assert.strictEqual(selfAll.totalRows, 3, 'must count 3 total self-pickup rows across 2 docs');
  const selfRep = ctxSelf.api.buildSelfReportText(selfAll, { dates: [], start: '', end: '' });
  assert.ok(selfRep.includes('【自取单据汇总（A岗·HJF+OST）') && selfRep.includes('不在帐 1[HJF 0/OST 1]') && selfRep.includes('共 3 行'), `unexpected self report: ${selfRep}`);
  const selfDay = ctxSelf.api.computeSelfSummary({ dates: ['2026-12-29'], start: '', end: '' }, 'hjf_ost');
  assert.strictEqual(selfDay.totals.total, 1, 'self-pickup date filter must include 12-29 only');
  assert.strictEqual(selfDay.totalRows, 2);

  assert.strictEqual(ctx17.api.inferOffbookSubComp({ company: 'OST' }, false), 'ost');
  assert.strictEqual(ctx17.api.inferOffbookSubComp({ deptPerson: 'HSE (SAFETY) 张三' }, false), 'ost');
  assert.strictEqual(ctx17.api.inferOffbookSubComp({ company: 'HJF', deptPerson: '原料一车间' }, false), 'hjf');
  assert.strictEqual(ctx17.api.formatDocSourceLabel({ src: 'offbook', subComp: 'ost' }), '不在帐·OST');
  assert.strictEqual(ctx17.api.formatDocSourceLabel({ src: 'offbook', subComp: 'hjf' }), '不在帐·HJF');

  const sAll = ctx17.api.computeDeliverySummary({ dates: [], start: '', end: '' }, 'hjf_ost');
  assert.strictEqual(sAll.totals.offByComp.hjf, 1, 'must count 1 offbook HJF slip');
  assert.strictEqual(sAll.totals.offByComp.ost, 1, 'must count 1 offbook OST slip');
  assert.strictEqual(sAll.selfItems.length, 2, 'must include both in-book and off-book self-pickup rows');
  const repAll = ctx17.api.buildDeliveryReportText(sAll, { dates: [], start: '', end: '' });
  assert.ok(repAll.includes('不在帐 2[HJF 1/OST 1]'), `report must show offbook HJF/OST breakdown: ${repAll}`);
  assert.ok(repAll.includes('自取：2 行（'), `report must summarize self-pickup breakdown: ${repAll}`);

  const sMulti = ctx17.api.computeDeliverySummary({ dates: ['2026-12-29', '2026-12-31'], start: '', end: '' }, 'hjf_ost');
  assert.strictEqual(sMulti.totals.total, 2, 'multi-day checkbox filter must include 12-29 & 12-31 only');
  assert.strictEqual(sMulti.totals.offByComp.hjf, 1);
  assert.strictEqual(sMulti.totals.offByComp.ost, 0);
  assert.strictEqual(sMulti.selfItems.length, 1, 'multi-day filter must filter selfItems too');

  const sRange = ctx17.api.computeDeliverySummary({ dates: [], start: '2026-12-29', end: '2026-12-30' }, 'hjf_ost');
  assert.strictEqual(sRange.totals.total, 2, 'date range filter must include 12-29 & 12-30 only');
  assert.strictEqual(sRange.totals.ost, 0);
  assert.strictEqual(sRange.selfItems.length, 2);

  console.log('[Iron 17/17] Delivery HJF/OST breakdown, multi-day picker & standalone 自取明细 tab PASSED');
}

// 18. A岗（HJF/OST/OST(新)）专属排除货位（6-07 / 6-08 / 6K13 / 9）仅在本模块生效：不入配送/自取、单据整理留空、B岗与其他出库模块零影响
{
  const m16 = fs.readFileSync('modules/mod_16col_yellow.js', 'utf8');
  for (const tok of [
    "new Set(['6-07', '6-08', '6K13', '9'])",
    'function normalizeDeskALoc',
    'function isDeskAExcludedLoc',
    'const isDeskAExLoc = DESK_A_MODES.includes(mode) && isDeskAExcludedLoc(loc);',
    'if (DESK_A_MODES.includes(mode) && isDeskAExcludedLoc(loc)) return false;',
    'if (!isDeskB && isDeskAExcludedLoc(loc)) return;',
    'if (!isDeskB && isDeskAExcludedLoc(it.loc)) return;'
  ]) {
    assert.ok(m16.includes(tok), `mod_16col_yellow.js missing Desk A excluded-loc token: ${tok}`);
  }
  for (const other of ['hjf_lab_embed.html', 'ost_lab_embed.html', 'kps_lab_embed.html', 'shared_ledger_engine.js', 'modules/mod_yellow_slip.js', 'modules/mod_photo_check.js']) {
    const src = fs.readFileSync(other, 'utf8');
    assert.ok(!src.includes('DESK_A_EXCLUDED_LOCS') && !src.includes("'6K13'"), `${other}: must NOT inherit mod_16col_yellow Desk A excluded locations`);
  }

  const grabFn18 = (name) => {
    const start = m16.indexOf(`  function ${name}(`);
    assert.ok(start >= 0, `cannot find function ${name}`);
    let depth = 0, end = -1;
    for (let i = m16.indexOf('{', start); i < m16.length; i++) {
      if (m16[i] === '{') depth++;
      else if (m16[i] === '}') {
        depth--;
        if (depth === 0) { end = i + 1; break; }
      }
    }
    return m16.slice(start, end);
  };

  const ctx18 = vm.createContext({
    Set, Map, Array, Object, String, Number, Boolean, RegExp, Date, Math,
    buckets: {
      hjf: {
        mainRows: [
          ['HJF', 'CK-EX-1', '2026-12-30', '综合仓', '', '电炉一车间', 'C1', '物资A', '件', 1, '', '', '是', '', '', '6-07'],
          ['HJF', 'CK-EX-2', '2026-12-30', '综合仓', '', '电炉一车间', 'C2', '物资B', '件', 1, '', '', '是', '', '', '6－08'],
          ['HJF', 'CK-EX-3', '2026-12-30', '综合仓', '', '电炉一车间', 'C3', '物资C', '件', 1, '', '', '是', '', '', '6k13'],
          ['HJF', 'CK-EX-4', '2026-12-30', '综合仓', '', '电炉一车间', 'C4', '物资D', '件', 1, '', '', '是', '', '', "'9"],
          ['HJF', 'CK-OK-1', '2026-12-30', '综合仓', '', '电炉一车间', 'C5', '物资E', '件', 1, '', '', '是', '', '', '9-01'],
          ['HJF', 'CK-OK-2', '2026-12-30', '综合仓', '', '电炉一车间', 'C6', '物资F', '件', 1, '', '', '是', '', '', '6-070']
        ],
        selfRows: [
          ['HJF', 'CK-S-EX', '2026-12-30', '综合仓', '', '施工管理部', 'S1', '物资S', '件', 1, '自取', '', '', '', '', '6-08'],
          ['HJF', 'CK-S-EX9', '2026-12-30', '综合仓', '', '施工管理部', 'S2', '物资S2', '件', 1, '自取', '', '', '', '', '9'],
          ['HJF', 'CK-S-OK', '2026-12-30', '综合仓', '', '施工管理部', 'S3', '物资S3', '件', 1, '自取', '', '', '', '', 'A1']
        ]
      },
      ost: { mainRows: [['CK-OST-EX', '2026-12-30', '综合仓', '', 'HSE', 'O1', '物资O', '件', 1, '', '', '是', '', '', '', '6K13']], selfRows: [['CK-OST-S-EX', '2026-12-30', '综合仓', '', 'HSE', 'O2', '物资O2', '件', 1, '自取', '', '', '', '', '', '6-07']] },
      ost_vnext: { mainRows: [], selfRows: [] },
      kps: { mainRows: [['CK-KPS-KEEP', '2026-12-30', '综合仓', '', '电炉一车间', 'K1', '物资K', '件', 1, '', '是', '', '', '6-08']], selfRows: [['CK-KPS-S-KEEP', '2026-12-30', '综合仓', '', '施工管理部', 'K2', '物资K2', '件', 1, '自取', '', '', '', '9']] },
      bjl: { mainRows: [], selfRows: [] },
      ckm: { mainRows: [], selfRows: [] }
    },
    DESK_A_MODES: ['hjf', 'ost', 'ost_vnext'],
    EXCLUDE_LOCS: new Set(['6104CD-C1', '6105-1']),
    DELIV_CATS: [{ id: 'aux', label: '辅料仓' }, { id: 'off_other', label: '不在帐其他' }],
    CAT_LABEL_MAP: { aux: '辅料仓', off_other: '不在帐其他' },
    rebuildStockLocIndex: () => {},
    normIsoDateAny: (v) => String(v || '').trim(),
    parseQty: (v) => Number(v) || 0,
    isCivilEngDept: (d) => String(d || '').includes('施工管理部'),
    isExcludedGasOrOil: () => false,
    isFiveGasItem: () => false,
    resolveInbookCategory: () => ({ catId: 'aux', source: '规则', matchedLoc: '' }),
    getMergedOffbookRows: () => [
      { group: 'hjf_ost', isGas: false, isDelivery: true, isSelfPickup: false, isoDate: '2026-12-30', company: 'HJF', deptPerson: '电炉一车间', name: '不在帐排除', qty: 1, loc: '6-07', remark: '' },
      { group: 'kps_bjl_ckm', isGas: false, isDelivery: true, isSelfPickup: false, isoDate: '2026-12-30', company: 'KPS', deptPerson: '电炉一车间', name: '不在帐B岗保留', qty: 1, loc: '6-07', remark: '' }
    ],
    isOffbookSelfPickup: () => false,
    resolveOffbookCategory: () => ({ catId: 'off_other', source: '规则', matchedLoc: '' }),
    inferOffbookSubComp: (it, isDeskB) => isDeskB ? 'kps' : 'hjf',
    normalizeOffbookDeptKey: (v) => String(v || '').trim()
  });
  vm.runInContext([
    `const DESK_A_EXCLUDED_LOCS = new Set(['6-07', '6-08', '6K13', '9']);`,
    grabFn18('normalizeDeskALoc'),
    grabFn18('isDeskAExcludedLoc'),
    grabFn18('isSelfPickupRowByMode'),
    grabFn18('collectRawDeliveryDocs'),
    grabFn18('collectRawSelfDocs'),
    `this.api = { isDeskAExcludedLoc, isSelfPickupRowByMode, collectRawDeliveryDocs, collectRawSelfDocs };`
  ].join('\n'), ctx18);

  assert.strictEqual(ctx18.api.isDeskAExcludedLoc('6-07'), true);
  assert.strictEqual(ctx18.api.isDeskAExcludedLoc('6－08'), true);
  assert.strictEqual(ctx18.api.isDeskAExcludedLoc(' 6k13 '), true);
  assert.strictEqual(ctx18.api.isDeskAExcludedLoc("'9"), true);
  assert.strictEqual(ctx18.api.isDeskAExcludedLoc(9), true);
  assert.strictEqual(ctx18.api.isDeskAExcludedLoc('9-01'), false);
  assert.strictEqual(ctx18.api.isDeskAExcludedLoc('6-070'), false);
  assert.strictEqual(ctx18.api.isDeskAExcludedLoc('19'), false);

  assert.strictEqual(ctx18.api.isSelfPickupRowByMode(ctx18.buckets.hjf.selfRows[0], 'hjf'), false, 'Desk A excluded loc must block even 施工管理部 self-pickup derivation');
  assert.strictEqual(ctx18.api.isSelfPickupRowByMode(ctx18.buckets.kps.selfRows[0], 'kps'), true, 'Desk B must keep 9 as self-pickup');

  const dA = ctx18.api.collectRawDeliveryDocs('hjf_ost');
  assert.strictEqual(Array.from(dA.allDocMap.values()).map(d => d.docNo).sort().join(','), 'CK-OK-1,CK-OK-2', 'Desk A delivery must exclude 6-07/6-08/6K13/9 and keep 9-01/6-070');
  assert.strictEqual(Array.from(dA.selfItems, x => x.docNo).join(','), 'CK-S-OK', 'Desk A delivery selfItems must exclude 6-08/9');
  const sA = ctx18.api.collectRawSelfDocs('hjf_ost');
  assert.strictEqual(Array.from(sA.allDocMap.values()).map(d => d.docNo).join(','), 'CK-S-OK', 'Desk A self-pickup tab must exclude 6-07/6-08/9');

  const dB = ctx18.api.collectRawDeliveryDocs('kps_bjl_ckm');
  assert.strictEqual(dB.allDocMap.size, 2, 'Desk B delivery must NOT filter 6-07/6-08');
  assert.strictEqual(Array.from(dB.selfItems, x => x.docNo).join(','), 'CK-KPS-S-KEEP', 'Desk B selfItems must NOT filter 9');
  const sB = ctx18.api.collectRawSelfDocs('kps_bjl_ckm');
  assert.strictEqual(Array.from(sB.allDocMap.values()).map(d => d.docNo).join(','), 'CK-KPS-S-KEEP', 'Desk B self-pickup tab must NOT filter 9');

  console.log('[Iron 18/18] Desk A excluded locs (6-07/6-08/6K13/9) strictly isolated in mod_16col_yellow PASSED');
}

// 19. 辅料仓出库独立子模块（1. 日常开单，HJF/KPS 21 项周期配额、均衡拆 4 炉、大宗物资出库、收支项目留空、总账实时核扣与回滚）
{
  const idxHtml = fs.readFileSync('index.html', 'utf8');
  const hjfEmb = fs.readFileSync('modules/mod_hjf_embed.js', 'utf8');
  const kpsEmb = fs.readFileSync('modules/mod_kps_embed.js', 'utf8');
  const hjfHtml = fs.readFileSync('hjf_lab_embed.html', 'utf8');
  const kpsHtml = fs.readFileSync('kps_lab_embed.html', 'utf8');
  const auxSrc = fs.readFileSync('modules/mod_aux_outbound.js', 'utf8');

  assert.ok(idxHtml.includes('mod_aux_outbound.js?v='), 'index.html must load mod_aux_outbound.js with ?v=');
  assert.ok(/const DEFAULT_ORDER = \[[^\]]*'mod_aux_outbound'/.test(idxHtml), 'DEFAULT_ORDER must include mod_aux_outbound');
  assert.ok(/g_daily_billing[\s\S]*?'mod_aux_outbound'/.test(idxHtml), 'BILLING_GROUPS g_daily_billing must include mod_aux_outbound');
  assert.ok(hjfHtml.includes("e.data.type === 'wb-aux-ledger-reload'"), 'hjf_lab_embed.html must handle wb-aux-ledger-reload');
  assert.ok(kpsHtml.includes("e.data.type === 'wb-aux-ledger-reload'"), 'kps_lab_embed.html must handle wb-aux-ledger-reload');
  assert.ok(hjfEmb.includes('hjf_lab_embed.html?v=20270101d'), 'mod_hjf_embed.js must bump hjf_lab_embed.html version');
  assert.ok(kpsEmb.includes('kps_lab_embed.html?v=20270101d'), 'mod_kps_embed.js must bump kps_lab_embed.html version');
  assert.ok(auxSrc.includes("WB.Undo.register('mod_aux_outbound'"), 'mod_aux_outbound must use verified WB.Undo.register API');
  assert.ok(auxSrc.includes("U.wireToolsTrigger(root, '#aux-btn-more', '#aux-tools-vault'"), 'mod_aux_outbound must use verified 5-arg wireToolsTrigger');

  const auxCtx = {
    console, Math, Date, Set, Map, Array, Object, String, Number, Boolean, RegExp, JSON,
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { getElementById: () => null, querySelector: () => null },
    window: {},
    WB: {
      Utils: {
        cleanStr: s => String(s == null ? '' : s).trim(),
        parseNum: v => {
          const s = String(v ?? '').trim();
          if (/^[+-]?\d+,\d{1,2}$/.test(s)) return parseFloat(s.replace(',', '.'));
          const n = parseFloat(s.replace(/,/g, ''));
          return Number.isFinite(n) ? n : 0;
        },
        localTodayStr: () => '2026-12-31',
        escHtml: s => String(s ?? ''),
        toast() {}
      },
      Store: { load: async () => null, save: async () => {} },
      Trash: { registerRestorer() {}, push() {} },
      Undo: { register() {}, seed() {}, record() {} },
      register() {}
    }
  };
  auxCtx.window = auxCtx;
  vm.createContext(auxCtx);
  const inst = auxSrc.replace(
    'WB.register({',
    'window.__AUX_TEST__ = { DEFAULT_CATALOG, COMPANY_CFG, splitIntoFour, splitIntoN, parseFurnaceListFromRemark, parsePackInfoFromRemark, parseRequisitionMatrix, looksLikeRequisitionTsv, allocateByWeights, buildDraftRows, buildItemRemark, normCode, cloneDefaultCatalog, buildAuxCopyPayload, computeAuxCycleAlerts, getSelectedWsIds, toggleSelectedWs, loadQuotaCycleToWork, state }; WB.register({'
  );
  vm.runInContext(inst, auxCtx, { filename: 'modules/mod_aux_outbound.js' });
  const A = auxCtx.window.__AUX_TEST__;

  assert.ok(auxSrc.includes('1. 工作台') && auxSrc.includes('2. 今日') && auxSrc.includes('3. 底表') && auxSrc.includes('4. 配额库'), 'must render HJF-style 4 tabs');
  assert.ok(auxSrc.includes('aux-excel-grid') && auxSrc.includes('aux-paste-req') && auxSrc.includes('handleIncomingFiles'), 'must support HJF-style editable grid and requisition import/paste/drop');
  for (const tok of ['buildAuxCopyPayload', 'copyMatrixWithExcelFormat', 'wireAuxExcelGrid', 'id="aux-work-table"', 'id="aux-today-table"', 'id="aux-work-bulkbar"', 'id="aux-today-bulkbar"', 'excel-cell-selected', 'excel-cell-active', 'runAuxAutoScroll', 'data-wb-pan-wrap="1"', 'id="aux-btn-pan"', 'data-aux-mws=', 'computeAuxCycleAlerts']) {
    assert.ok(auxSrc.includes(tok), `mod_aux_outbound.js missing required token: ${tok}`);
  }
  const coreSrc = fs.readFileSync('core_utils.js', 'utf8');
  const idxSrc = fs.readFileSync('index.html', 'utf8');
  assert.ok(coreSrc.includes('installGlobalPanEngine()') && coreSrc.includes('togglePanMode(') && coreSrc.includes('registerCopyProvider(') && coreSrc.includes("addEventListener('copy'") && coreSrc.includes('.aux-grid-wrap') && coreSrc.includes('.lb-excel-wrap') && coreSrc.includes('.gb-xl-wrap'), 'core_utils.js must provide global delegated pan engine and central copy provider covering all panels');
  assert.ok(!coreSrc.includes('table:not(.data-table) tbody td'), 'core_utils.js must NOT hijack clicks on grid table cells for auto-copy');
  assert.ok(idxSrc.includes('id="wb-pan-btn"') && idxSrc.includes('WB.setNavBadge = function'), 'index.html must expose global pan toggle button and sidebar nav badge API');
  for (const ef of ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
    assert.ok(fs.readFileSync(ef, 'utf8').includes("e.data.type === 'wb-set-pan-mode'"), `${ef} must sync wb-set-pan-mode from topbar toggle`);
  }
  assert.ok(auxSrc.includes("U.registerCopyProvider('mod_aux_outbound'") && auxSrc.includes('function isAnyVisibleAuxModalOpen()'), 'mod_aux_outbound.js must use central synchronous Ctrl+C provider and visible-modal check');
  assert.ok(!auxSrc.includes("document.querySelector('.modal-overlay, #wb-mod-tools-modal')"), 'mod_aux_outbound.js must NOT block hotkeys on hidden #wb-settings-modal.modal-overlay');
  assert.ok(!auxSrc.includes('popCopyBadge(ev,'), 'mod_aux_outbound.js must NOT pass MouseEvent as text arg to popCopyBadge');
  for (const badBtn of ['id="aux-w-copy"', 'id="aux-work-copysel"', 'id="aux-td-copy"', 'id="aux-today-copysel"', 'data-aux-bcopy', 'class="kpi-grid"']) {
    assert.ok(!auxSrc.includes(badBtn), `mod_aux_outbound.js must remove ${badBtn} to match HJF Ctrl+C-only workflow`);
  }
  assert.ok(!auxSrc.includes("addEventListener('copy'"), 'mod_aux_outbound.js must NOT register global copy event listener (P0-4)');
  assert.ok(!auxSrc.includes('data-aux-cell='), 'mod_aux_outbound.js must NOT embed per-cell <input> inside grid cells');
  const copyTest = A.buildAuxCopyPayload([['2026-12-31', '电炉一', '李广', '03000003120', '电极糊', '25', '吨', '05000013201', '', '', '510107', '', '', '']], 0);
  assert.ok(copyTest.plainText.includes('2026-12-31\t电炉一\t李广\t03000003120\t电极糊\t25'), 'buildAuxCopyPayload must produce tab-separated plainText');
  assert.ok(copyTest.htmlText.includes('mso-number-format:"\\@";white-space:nowrap;">03000003120'), 'buildAuxCopyPayload must format col 3 with Excel text format');
  assert.ok(copyTest.htmlText.includes('mso-number-format:"\\@";white-space:nowrap;">05000013201'), 'buildAuxCopyPayload must format col 7 with Excel text format');
  assert.ok(copyTest.htmlText.includes('mso-number-format:"\\@";white-space:nowrap;">510107'), 'buildAuxCopyPayload must format col 10 with Excel text format');
  const subCopy = A.buildAuxCopyPayload([['03000003120', '电极糊', '25']], 3);
  assert.ok(subCopy.htmlText.includes('mso-number-format:"\\@";white-space:nowrap;">03000003120'), 'buildAuxCopyPayload must respect colOffset for partial range copy');

  // 实单粘贴识别（含复合包装 8包骨料2包粉料 -> 10包 & 14列成品防误判）
  const paste4 = [
    '2026.12.30\t李广\t辅料仓\t03000003120\t电极糊\t电极糊\t吨\t75\t1.2.4#炉生产使用  （75包）',
    '2026.12.30\t李广\t辅料仓\t03000003121\t脱模剂\t脱模剂\t吨\t67.5\t1.2.4#炉生产使用  （50包）',
    '2026.12.30\t李广\t辅料仓\t03000003149\t镁质炮泥\t镁质炮泥\t吨\t60\t1.2.4#炉生产使用  (60袋)',
    '2026.12.30\t李广\t辅料仓\t03000003150\t铁沟料\t铁沟料\t吨\t11\t1.2.4#炉生产使用（8包骨料2包粉料）'
  ].join('\n');
  assert.strictEqual(A.looksLikeRequisitionTsv(paste4), true, 'must auto-detect copied 9-col requisition slip');
  assert.strictEqual(A.looksLikeRequisitionTsv('电炉一车间\tFURNACE 1 李广\t辅料仓生产领用\t03000003120\t电极糊\t25\t吨\tHF999999999NT9999\t冶炼1号炉\t大宗物资出库\t\t1号炉'), false, 'must NOT mistake 14-col outbound table for requisition slip');
  const pkInfo = A.parsePackInfoFromRemark('1.2.4#炉生产使用（8包骨料2包粉料）');
  assert.strictEqual(pkInfo.packQty, 10, 'composite pack 8+2 must total 10');
  assert.strictEqual(pkInfo.packUnit, '包');
  assert.strictEqual(pkInfo.detail, '8包骨料2包粉料');
  const p4Res = A.parseRequisitionMatrix(paste4.split('\n').map(l => l.split('\t')), {
    compId: 'hjf', ws: A.COMPANY_CFG.hjf.workshops[0], date: '2026-12-30', catalog: A.cloneDefaultCatalog()
  });
  assert.strictEqual(p4Res.rows.length, 12, '4 items x 3 furnaces (1.2.4#) = 12 rows');
  const tglRows = Array.from(p4Res.rows).filter(r => r.code === '03000003150');
  assert.strictEqual(tglRows.map(r => r.qty).join(','), '4.4,3.3,3.3', '铁沟料 11吨/10包 across 3 furnaces -> [4,3,3] x 1.1 = [4.4,3.3,3.3]');
  assert.ok(tglRows[0].remark.includes('4包 共10包（8包骨料2包粉料）'), 'remark must keep composite breakdown');
  const ztmRes = A.parseRequisitionMatrix(
    [['2026.1.1', '李广', '辅料仓', '03000003126', '铸铁模', '铸铁模', '吨', '10', '1.2.4号炉使用 （2托） 本月使用量']],
    { compId: 'hjf', ws: A.COMPANY_CFG.hjf.workshops[0], date: '2026-01-01', catalog: A.cloneDefaultCatalog() }
  );
  assert.strictEqual(ztmRes.rows.length, 3, '铸铁模 10吨 (2托) across 1.2.4号炉 must emit all 3 furnace rows (never drop 4号炉)');
  assert.strictEqual(ztmRes.rows.map(r => r.line).join(','), '冶炼1号炉,冶炼2号炉,冶炼4号炉');
  assert.strictEqual(ztmRes.rows.map(r => r.qty).join(','), '4,3,3');
  assert.ok(ztmRes.rows.every(r => r.remark.includes('共2托')), 'every split row must keep 共2托 pack total');

  // 多车间勾选合并生成 + 月初(1~5日)/周一警示自动消退测试
  A.state.compId = 'hjf';
  A.state.selectedWsByComp = { hjf: ['f1'], kps: ['f3'] };
  A.toggleSelectedWs('hjf', 'f2');
  assert.strictEqual(Array.from(A.getSelectedWsIds('hjf')).join(','), 'f1,f2', 'must allow selecting f1+f2 simultaneously');
  A.loadQuotaCycleToWork('weekly', false);
  const mwDepts = new Set(Array.from(A.state.workRowsByComp.hjf, r => r.dept));
  assert.ok(mwDepts.has('电炉一车间') && mwDepts.has('电炉二车间'), 'multi-workshop weekly load must include both 电炉一 and 电炉二');
  A.toggleSelectedWs('hjf', 'f2'); // 恢复仅 f1
  assert.strictEqual(Array.from(A.getSelectedWsIds('hjf')).join(','), 'f1');

  const alBoth = A.computeAuxCycleAlerts('2027-01-04', 'hjf', [], A.DEFAULT_CATALOG);
  assert.strictEqual(alBoth.isEarlyMonth, true);
  assert.strictEqual(alBoth.isMonday, true);
  assert.strictEqual(alBoth.badgeText, '月初+周一');
  assert.strictEqual(alBoth.badgeLevel, 'danger');
  const alWkDone = A.computeAuxCycleAlerts('2027-01-04', 'hjf', [{ compId: 'hjf', date: '2027-01-04', rows: [{ code: '03000003120' }] }], A.DEFAULT_CATALOG);
  assert.strictEqual(alWkDone.weeklyDone, true);
  assert.strictEqual(alWkDone.badgeText, '月初');
  const alAllDone = A.computeAuxCycleAlerts('2027-01-04', 'hjf', [{ compId: 'hjf', date: '2027-01-04', rows: [{ code: '03000003120' }, { code: '03000003126' }] }], A.DEFAULT_CATALOG);
  assert.strictEqual(alAllDone.badgeText, '');
  const alMonOnly = A.computeAuxCycleAlerts('2027-01-11', 'hjf', [{ compId: 'hjf', date: '2027-01-04', rows: [{ code: '03000003120' }] }], A.DEFAULT_CATALOG);
  assert.strictEqual(alMonOnly.isEarlyMonth, false);
  assert.strictEqual(alMonOnly.isMonday, true);
  assert.strictEqual(alMonOnly.badgeText, '周一');
  assert.strictEqual(alMonOnly.badgeLevel, 'warn');
  const alNormal = A.computeAuxCycleAlerts('2027-01-15', 'hjf', [], A.DEFAULT_CATALOG);
  assert.strictEqual(alNormal.badgeText, '');
  assert.strictEqual(A.DEFAULT_CATALOG.length, 21, 'catalog must contain all 21 items from image 1');
  assert.strictEqual(A.DEFAULT_CATALOG.filter(x => x.cycle === 'weekly').length, 4, 'must have 4 weekly yellow items');
  assert.strictEqual(A.DEFAULT_CATALOG.filter(x => x.cycle === 'monthly').length, 17, 'must have 17 monthly blue items');
  assert.strictEqual(A.DEFAULT_CATALOG.filter(x => x.cat === 'prod').length, 7, 'must have 7 prod split-4 items');
  assert.strictEqual(A.DEFAULT_CATALOG.filter(x => x.cat === 'long').length, 11, 'must have 11 long-asset items');
  assert.strictEqual(A.DEFAULT_CATALOG.filter(x => x.cat === 'normal').length, 3, 'must have 3 normal aux items');
  assert.strictEqual(A.normCode('5000013201'), '05000013201', '黄沙 10-digit code must pad leading 0 to 11 digits');
  const dmj = A.DEFAULT_CATALOG.find(x => x.code === '03000003121');
  assert.strictEqual(dmj.factor.hjf, 1.2, '脱模剂 HJF must be 1.2 ton/bag');
  assert.strictEqual(dmj.factor.kps, 1.3, '脱模剂 KPS must be 1.3 ton/bag');

  // 均衡整数自动拆分校验（4炉与3炉）
  assert.strictEqual(Array.from(A.splitIntoFour(84)).join(','), '21,21,21,21');
  assert.strictEqual(Array.from(A.splitIntoFour(75)).join(','), '19,19,19,18');
  assert.strictEqual(Array.from(A.splitIntoFour(50)).join(','), '13,13,12,12');
  assert.strictEqual(Array.from(A.splitIntoFour(30)).join(','), '8,8,7,7');
  assert.strictEqual(Array.from(A.splitIntoFour(27)).join(','), '7,7,7,6');
  assert.strictEqual(Array.from(A.splitIntoFour(25)).join(','), '7,6,6,6');
  assert.strictEqual(Array.from(A.splitIntoFour(90)).join(','), '23,23,22,22');
  assert.strictEqual(Array.from(A.splitIntoFour(1)).join(','), '1,0,0,0');
  assert.strictEqual(Array.from(A.splitIntoN(50, 3)).join(','), '17,17,16');
  assert.strictEqual(Array.from(A.allocateByWeights(67.5, [17, 17, 16])).join(','), '22.95,22.95,21.6');
  const dec = Array.from(A.splitIntoFour(181.3));
  assert.strictEqual(Math.round(dec.reduce((s, x) => s + x, 0) * 1000) / 1000, 181.3, 'decimal split sum must stay exact');

  // 实单解析回归：10 列无表头领料单（含 1.2.4# 跳3号炉、67.5吨/50包比例拆、60袋两周使用量、3号炉烘炉新物资兰炭大料）
  const parsedReal = A.parseRequisitionMatrix([
    ['2026.12.25', '李广', '辅料仓', '05000126897', '快速测温热电偶', '快速测温热电偶\\KZ 单支 L=600mm 大纸管 Φ4 KV602P 0~1800℃', '个', '2200', '1.2.3.4#炉生产使用 （44箱）', ''],
    ['2026.12.30', '李广', '辅料仓', '03000003209', '兰炭大料', '兰炭大料\\30-70mm', '吨', '40', '3号炉烘炉使用（大修物资）', ''],
    ['2026.12.30', '李广', '辅料仓', '03000003120', '电极糊', '电极糊', '吨', '75', '1.2.4#炉生产使用 （75包）', ''],
    ['2026.12.30', '李广', '辅料仓', '03000003121', '脱模剂', '脱模剂', '吨', '67.5', '1.2.4#炉生产使用 （50包）', ''],
    ['2026.12.30', '李广', '辅料仓', '03000003149', '镁质炮泥', '镁质炮泥', '吨', '60', '1.2.4#炉生产使用 （60袋）', '两周使用量']
  ], { compId: 'hjf', ws: A.COMPANY_CFG.hjf.workshops[0], date: '2026-12-30', catalog: A.cloneDefaultCatalog() });
  assert.strictEqual(parsedReal.rows.length, 11, '1+1+3+3+3 = 11 rows from real 5-line requisition slip');
  assert.strictEqual(parsedReal.newItems.length, 1, 'must detect 兰炭大料 03000003209 as new item');
  const tcRow = Array.from(parsedReal.rows).find(r => r.code === '05000126897');
  assert.strictEqual(tcRow.date, '2026-12-25');
  assert.strictEqual(tcRow.qty, '2200');
  assert.strictEqual(tcRow.warehouse, '辅料仓长期资产领用');
  assert.ok(tcRow.remark.includes('44箱') && tcRow.subject === '');
  const ltRow = Array.from(parsedReal.rows).find(r => r.code === '03000003209');
  assert.strictEqual(ltRow.line, '冶炼3号炉');
  assert.strictEqual(ltRow.usage, '大宗物资出库');
  assert.ok(ltRow.remark.includes('大修物资') && ltRow.subject === '');
  const djRows = Array.from(parsedReal.rows).filter(r => r.code === '03000003120');
  assert.strictEqual(djRows.map(r => r.line).join(','), '冶炼1号炉,冶炼2号炉,冶炼4号炉');
  assert.strictEqual(djRows.map(r => r.qty).join(','), '25,25,25');
  const tmRows = Array.from(parsedReal.rows).filter(r => r.code === '03000003121');
  assert.strictEqual(tmRows.map(r => r.line).join(','), '冶炼1号炉,冶炼2号炉,冶炼4号炉');
  assert.strictEqual(tmRows.map(r => r.qty).join(','), '22.95,22.95,21.6');
  assert.strictEqual(tmRows[0].remark, '1号炉生产使用 17包 共50包 周用量 2026-12-30');
  const mzRows = Array.from(parsedReal.rows).filter(r => r.code === '03000003149');
  assert.strictEqual(mzRows.map(r => r.qty).join(','), '20,20,20');
  assert.ok(mzRows[0].remark.includes('20袋 共60袋 两周使用量 2026-12-30'));

  // HJF 电炉二车间（5~8号炉）：电极糊 84包/周 + 铸铁模 100个/月 + 铁口钻头Φ36 100个/月 + 吹氧管Φ16 2捆/月
  const hjfF2Rows = A.buildDraftRows({
    compId: 'hjf',
    ws: A.COMPANY_CFG.hjf.workshops[1],
    date: '2026-12-31',
    personName: '葛继伟',
    catalog: A.cloneDefaultCatalog(),
    selections: { '03000003120': true, '03000003126': true, '05000013586': true, '05000123242': true },
    qtyMap: {},
    allocOverrides: {}
  });
  const pasteRows = Array.from(hjfF2Rows).filter(r => r.code === '03000003120');
  assert.strictEqual(pasteRows.length, 4, '电极糊 must split into 4 furnace rows');
  assert.strictEqual(pasteRows.map(r => r.line).join(','), '冶炼5号炉,冶炼6号炉,冶炼7号炉,冶炼8号炉');
  assert.ok(pasteRows.every(r => r.warehouse === '辅料仓生产领用' && r.usage === '大宗物资出库' && r.subject === '' && r.project === 'HF999999999NT9999' && r.qty === '21'));
  assert.strictEqual(pasteRows[0].remark, '5号炉生产使用 21包 共84包 周用量 2026-12-31');
  assert.strictEqual(pasteRows[0].special, 'P8');

  const moldRows = Array.from(hjfF2Rows).filter(r => r.code === '03000003126');
  assert.strictEqual(moldRows.length, 4, '铸铁模 must split into 4 furnace rows');
  assert.ok(moldRows.every(r => r.qty === '25' && !r.remark.includes('包')), 'unit 个 must NOT write 包 in remark');
  assert.strictEqual(moldRows[0].remark, '5号炉生产使用 月用量 2026-12-31');

  const drillRows = Array.from(hjfF2Rows).filter(r => r.code === '05000013586');
  assert.strictEqual(drillRows.length, 1, '铁口钻头Φ36 must be 1 long-asset row');
  assert.strictEqual(drillRows[0].warehouse, '辅料仓长期资产领用');
  assert.strictEqual(drillRows[0].subject, '');
  assert.strictEqual(drillRows[0].remark, '5.6.7.8号炉生产使用 月用量 2026-12-31');

  const pipeRows = Array.from(hjfF2Rows).filter(r => r.code === '05000123242');
  assert.strictEqual(pipeRows.length, 1);
  assert.strictEqual(pipeRows[0].qty, '5040', '2 bundles * 2520m = 5040m');
  assert.strictEqual(pipeRows[0].remark, '5.6.7.8号炉生产使用 2捆 月用量 2026-12-31');

  // KPS 电炉三车间（9~12号炉）：脱模剂 50包/周 -> 13/13/12/12 * 1.3吨/包
  const kpsF3Rows = A.buildDraftRows({
    compId: 'kps',
    ws: A.COMPANY_CFG.kps.workshops[0],
    date: '2026-12-31',
    personName: '徐开通',
    catalog: A.cloneDefaultCatalog(),
    selections: { '03000003121': true },
    qtyMap: { '03000003121': 50 },
    allocOverrides: {}
  });
  assert.strictEqual(kpsF3Rows.length, 4);
  assert.strictEqual(Array.from(kpsF3Rows, r => r.line).join(','), '冶炼9号炉,冶炼10号炉,冶炼11号炉,冶炼12号炉');
  assert.strictEqual(Array.from(kpsF3Rows, r => r.qty).join(','), '16.9,16.9,15.6,15.6');
  assert.ok(Array.from(kpsF3Rows).every(r => r.project === 'KP999999999NT9999' && r.usage === '大宗物资出库' && r.subject === ''));
  assert.strictEqual(kpsF3Rows[0].remark, '9号炉生产使用 13包 共50包 周用量 2026-12-31');

  // 端到端异步回归：领料单导入更新配额 -> 入总账核扣 -> 防重复双击 -> 撤回回滚库存 -> 垃圾桶恢复 -> HJF/KPS 总账物理隔离
  const dbStore = {
    HJF_Ledger_DB_v292: { hjf_stock_base_v1: [{ code: '03000003120', baseQty: 100, name: '电极糊', unit: '吨' }], hjf_master_records_v292: [] },
    KPS_Ledger_DB_v1: { kps_stock_base_v1: [{ code: '03000003121', baseQty: 200, name: '脱模剂', unit: '吨' }], kps_master_records_v1: [] }
  };
  const trashed = [];
  const toasts = [];
  const e2eCtx = {
    console, Math, Date, Set, Map, Array, Object, String, Number, Boolean, RegExp, JSON, Promise,
    fetch: async () => ({ ok: false }),
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { getElementById: () => null, querySelector: () => null },
    indexedDB: {
      open(name) {
        const req = { result: null, onupgradeneeded: null, onsuccess: null, onerror: null };
        queueMicrotask(() => {
          req.result = {
            objectStoreNames: { contains: () => true },
            close() {},
            transaction(_store, _mode) {
              const tx = { oncomplete: null, onerror: null };
              tx.objectStore = () => ({
                get(k) {
                  const rq = { result: undefined, onsuccess: null, onerror: null };
                  queueMicrotask(() => { rq.result = dbStore[name]?.[k]; if (rq.onsuccess) rq.onsuccess(); });
                  return rq;
                },
                put(v, k) {
                  if (!dbStore[name]) dbStore[name] = {};
                  dbStore[name][k] = JSON.parse(JSON.stringify(v));
                  queueMicrotask(() => { if (tx.oncomplete) tx.oncomplete(); });
                }
              });
              return tx;
            }
          };
          if (req.onsuccess) req.onsuccess();
        });
        return req;
      }
    },
    window: {},
    WB: {
      Utils: {
        cleanStr: s => String(s == null ? '' : s).trim(),
        parseNum: v => Number(v) || 0,
        localTodayStr: () => '2026-12-31',
        escHtml: s => String(s ?? ''),
        toast: (m) => toasts.push(m)
      },
      Store: { load: async () => null, save: async () => {} },
      Trash: { registerRestorer() {}, push: (it) => trashed.push(it) },
      Undo: { register() {}, seed() {}, record() {} },
      register() {}
    }
  };
  e2eCtx.window = e2eCtx;
  vm.createContext(e2eCtx);
  const instE2E = auxSrc.replace(
    'WB.register({',
    'window.__AUX_E2E__ = { state, applyParsedRequisition, parseRequisitionMatrix, buildDraftRows, COMPANY_CFG, commitCurrentDraft, rollbackBatch, restoreBatchFromTrash, refreshLiveStock }; WB.register({'
  );
  vm.runInContext(instE2E, e2eCtx, { filename: 'modules/mod_aux_outbound.js' });
  const E = e2eCtx.window.__AUX_E2E__;
  E.state.compId = 'hjf';
  E.state.wsByComp.hjf = 'f2';
  E.state.date = '2026-12-31';
  E.state.syncQuotaOnImport = true;
  const imp = E.parseRequisitionMatrix([
    ['2026.12.31', '葛继伟', '辅料仓', '03000003120', '电极糊', '电极糊', '吨', '84', '5.6.7.8#炉生产使用 （84包）', ''],
    ['2026.12.31', '葛继伟', '辅料仓', '03000003209', '兰炭大料', '兰炭大料\\30-70mm', '吨', '40', '6号炉烘炉使用（大修物资）', '']
  ], { compId: 'hjf', ws: E.COMPANY_CFG.hjf.workshops[1], date: '2026-12-31', catalog: E.state.catalog });
  E.applyParsedRequisition(imp, 'replace');
  assert.strictEqual(E.state.catalog.length, 22, 'applyParsedRequisition must sync new item 兰炭大料 into catalog');
  assert.strictEqual(E.state.workRowsByComp.hjf.length, 5, '4 rows 电极糊 + 1 row 兰炭大料');
  await E.commitCurrentDraft();
  assert.strictEqual(dbStore.HJF_Ledger_DB_v292.hjf_master_records_v292.length, 5, 'HJF commit must write 5 worktable rows');
  assert.strictEqual(dbStore.KPS_Ledger_DB_v1.kps_master_records_v1.length, 0, 'HJF commit must NOT touch KPS ledger');
  assert.strictEqual(E.state.stockCache.hjf.map.get('03000003120').liveQty, 16, '100 - 84 = 16 live stock after commit');
  await E.commitCurrentDraft();
  assert.strictEqual(dbStore.HJF_Ledger_DB_v292.hjf_master_records_v292.length, 5, 'duplicate commit must be blocked');
  const bId = E.state.batches[0].id;
  await E.rollbackBatch(bId, true);
  assert.strictEqual(dbStore.HJF_Ledger_DB_v292.hjf_master_records_v292.length, 0, 'rollback must remove committed rows');
  assert.strictEqual(E.state.stockCache.hjf.map.get('03000003120').liveQty, 100, 'rollback must restore live stock to 100');
  assert.strictEqual(trashed.length, 1, 'rollback must push batch to WB.Trash');
  await E.restoreBatchFromTrash(trashed[0], { jump: false });
  assert.strictEqual(dbStore.HJF_Ledger_DB_v292.hjf_master_records_v292.length, 5, 'trash restore must re-add rows');
  assert.strictEqual(E.state.stockCache.hjf.map.get('03000003120').liveQty, 16, 'trash restore must re-deduct stock');

  console.log('[Iron 19/19] Auxiliary warehouse HJF-panel (21 items, requisition import, 1.2.4# split, ledger sync & rollback) PASSED');
}

// 20. 全站流畅度与合成层防回退守卫（禁用 background-attachment:fixed、backdrop-filter:blur 及常驻 non-passive wheel）
{
  const idxHtml = fs.readFileSync('index.html', 'utf8');
  const coreSrc = fs.readFileSync('core_utils.js', 'utf8');
  const auxSrc = fs.readFileSync('modules/mod_aux_outbound.js', 'utf8');
  assert.ok(idxHtml.includes('id="wb-wp-layer"'), 'index.html must mount GPU-promoted #wb-wp-layer for wallpaper');
  assert.ok(!/background-attachment\s*:\s*fixed/i.test(idxHtml), 'index.html must NOT use background-attachment: fixed');
  assert.ok(!/backdrop-filter\s*:\s*blur\(/i.test(idxHtml), 'index.html must NOT use backdrop-filter: blur(...)');
  assert.ok(coreSrc.includes('setShiftWheelActive'), 'core_utils.js must bind Shift+wheel dynamically');
  assert.ok(coreSrc.includes('global.removeEventListener(\'mousemove\', onPanMove)'), 'core_utils.js must detach pan mousemove when idle');
  assert.ok(auxSrc.includes('contain:layout style'), 'mod_aux_outbound.js .aux-grid-wrap must enable CSS containment');
  assert.ok(auxSrc.includes('window.removeEventListener(\'mousemove\', onAuxDragMouseMove)'), 'mod_aux_outbound.js must detach drag mousemove when idle');
  console.log('[Iron 20/20] Frame-drop & compositor guards (GPU wallpaper, no blur, lazy listeners, containment) PASSED');
}

// 21. 请购记录长期保留（防误删/防旧云覆盖/不跳顶重刷）+ 诊所清洁用品分类修复（HJF/KPS/OST）
{
  for (const fname of ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
    const src = fs.readFileSync(fname, 'utf8');
    assert.ok(src.includes('CLINIC_CLEANING_EXCLUDE_RE'), `${fname} must exclude clinic cleaning items from medical classification`);
    assert.ok(/async function clearRejectedProc\(\)[\s\S]{0,240}confirm\(/.test(src), `${fname} clearRejectedProc must require confirm()`);
    assert.ok(src.includes('let _savedProcScrollY = 0;'), `${fname} must preserve 3.请购 scroll position on tab switch`);
    assert.ok(src.includes('parseProcTs(rp) > parseProcTs(lp)'), `${fname} remote merge must compare parsed timestamps instead of overwriting blindly`);
    assert.ok(src.includes('pChanged = JSON.stringify(arrP) !== JSON.stringify(procApprovals)'), `${fname} wb-proc-reload must skip redundant re-renders`);
  }
  const m16 = fs.readFileSync('modules/mod_16col_yellow.js', 'utf8');
  assert.ok(m16.includes('function parsePrTs(p)'), 'mod_16col_yellow must parse PR timestamps instead of string-compare');
  assert.ok(m16.includes('mergePrLists(j.data.procApprovals, localList)'), 'mod_16col_yellow D1 writeback must merge remote PR items');

  // Behavioral check on HJF clinic cleaning regex extracted from source
  const hjfSrc = fs.readFileSync('hjf_lab_embed.html', 'utf8');
  const medKwMatch = hjfSrc.match(/const MEDICAL_KW = (\[[\s\S]*?\]);/);
  const cleanReMatch = hjfSrc.match(/const CLINIC_CLEANING_EXCLUDE_RE = (\/[\s\S]*?\/i);/);
  assert.ok(medKwMatch && cleanReMatch, 'HJF MEDICAL_KW and CLINIC_CLEANING_EXCLUDE_RE must be extractable');
  const MEDICAL_KW = vm.runInNewContext(medKwMatch[1]);
  const CLINIC_CLEANING_EXCLUDE_RE = vm.runInNewContext(cleanReMatch[1]);
  const isMed = (code, fullName, remark) => {
    const allText = `${fullName} ${remark}`;
    const isClinicCleaning = CLINIC_CLEANING_EXCLUDE_RE.test(fullName);
    const hasExplicitMedicalName = MEDICAL_KW.some(k => fullName.includes(k));
    const hasMedicalRemark = MEDICAL_KW.some(k => allText.includes(k));
    return hasExplicitMedicalName
      || (code.startsWith('070000') && !isClinicCleaning)
      || (hasMedicalRemark && (!isClinicCleaning || (/洗手液/.test(fullName) && /医用洗手液|医疗用品/.test(allText))));
  };
  assert.strictEqual(isMed('07000002539', '[停用]洗洁剂 Sunlight Sunlight ukuran 800 gram', '用于洗洁剂洗患者毯子和床'), false, 'Sunlight detergent must NOT be medical');
  assert.strictEqual(isMed('07000006305', '[停用]地板清洁剂Super Pell fresh Apple地板清洁剂Pembersih Lantai, pouch 770 ml', '用于拖地所有区域在诊所'), false, 'Floor cleaner must NOT be medical');
  assert.strictEqual(isMed('07000002066', '[停用]抹布 Lap Kanebo Plas Chamois', '用抹布洗诊所救护车和汽车'), false, 'Cleaning rag must NOT be medical');
  assert.strictEqual(isMed('07000006194', '[停用]樟脑球 Campor BallsSwallow; isi 5 pcs - Pewangi Toilet', '诊所每个住院房与公共厕所'), false, 'Mothballs must NOT be medical');
  assert.strictEqual(isMed('07000002052', '[停用]垃圾袋 Trash Bag Ukuran尺码 120 X 140 cm厘米', '用于在诊所，所有区使用'), false, 'Trash bag must NOT be medical');
  assert.strictEqual(isMed('07000006179', '洗手液HAND WASH容量ISI 5L升', '医疗用品（医用洗手液，适用）'), true, 'Explicit 医用洗手液 must stay medical');
  assert.strictEqual(isMed('07000006179', '洗手液HAND WASH容量ISI 5L升', '诊所普通卫生间洗手'), false, 'Ordinary hand wash without medical remark must NOT be medical');
  assert.strictEqual(isMed('07000009999', '医用纱布', '诊所使用'), true, 'Explicit medical gauze must stay medical');

  // Date comparison sanity check (2027/1/10 > 2027/1/2)
  const parseTs = s => Date.parse(String(s).replace(/-/g, '/'));
  assert.ok(parseTs('2027/1/10 09:00:00') > parseTs('2027/1/2 09:00:00'), 'parsed timestamp must rank Jan 10 newer than Jan 2');
  console.log('[Iron 21/21] PR long-term retention, no-refresh scroll & clinic cleaning classification PASSED');
}

// 22. Excel 日期格误转 1899/1900 序列号（如填 1.1 变 1900-1-1 2:24:00 / Dec 31 1899）恢复为 M.D 日期并提示歧义
{
  for (const fname of ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
    const src = fs.readFileSync(fname, 'utf8');
    assert.ok(src.includes('function recoverExcel1900MdSerial(v)'), `${fname} must define recoverExcel1900MdSerial`);
    assert.ok(src.includes('d.startsWith("未识别(")'), `${fname} buildDateAuditHtml must not slice 未识别( labels`);
    assert.ok(src.includes('源单1900时间格'), `${fname} must flag ambiguous recovered 1900 dates`);
    assert.ok(src.includes('val.getFullYear() <= 1900'), `${fname} ExcelJS fallback must preserve time on 1900 dates`);
  }
  const hjfSrc = fs.readFileSync('hjf_lab_embed.html', 'utf8');
  const fnMatch = hjfSrc.match(/function recoverExcel1900MdSerial\(v\) \{[\s\S]*?\n\}/);
  const pDateMatch = hjfSrc.match(/function pDate\(v, allowDotMonthDay = false\) \{[\s\S]*?\n\}/);
  assert.ok(fnMatch && pDateMatch, 'HJF recoverExcel1900MdSerial and pDate must be extractable');

  const testDateInput = { value: '2027-01-01' };
  const dtCtx = {
    Date, Math, Number, String, Array, RegExp, Object,
    formatDateIso: (y, m, d) => `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`,
    kText: v => String(v ?? '').trim(),
    document: { getElementById: id => id === 'dateInput' ? testDateInput : null }
  };
  vm.runInNewContext(`${fnMatch[0]}\n${pDateMatch[0]}`, dtCtx);

  const d11 = new Date(1899, 11, 31, 2, 24, 0); // SheetJS serial 1.1
  assert.strictEqual(dtCtx.pDate(d11, true), '2027-01-01', 'SheetJS Date(1899-12-31 02:24:00) under 2027-01-01 must recover to 2027-01-01');
  assert.strictEqual(dtCtx.pDate('Sun Dec 31 1899 02:24:00 GMT+0922 (印度尼西亚东部时间)', true), '2027-01-01', 'Stringified 1899 Date must recover to 2027-01-01');
  assert.strictEqual(dtCtx.pDate('1900-1-1 2:24:00', true), '2027-01-01', 'Excel display string 1900-1-1 2:24:00 must recover to 2027-01-01');
  assert.strictEqual(dtCtx.pDate(d11, false), '', 'Must NOT recover 1899/1900 serial when allowDotMonthDay is false');

  testDateInput.value = '2027-01-10';
  assert.strictEqual(dtCtx.pDate(d11, true), '2027-01-10', 'Ambiguous 1.1 under 2027-01-10 must align to 2027-01-10');
  testDateInput.value = '2026-12-31';
  assert.strictEqual(dtCtx.pDate('1900-1-12 7:26:24', true), '2026-12-31', '12.31 Excel 1900 string must recover to 2026-12-31');

  assert.strictEqual(dtCtx.recoverExcel1900MdSerial(new Date(1899, 11, 30, 12, 0, 0)), null, 'Time-only 0.5 serial must be rejected');
  assert.strictEqual(dtCtx.recoverExcel1900MdSerial(new Date(1900, 0, 1, 0, 0, 0)), null, 'Bare integer serial without fractional day must be rejected');
  assert.strictEqual(dtCtx.recoverExcel1900MdSerial(new Date(1899, 11, 31, 14, 33, 17)), null, 'Random non-.DD timestamp must be rejected');
  assert.strictEqual(dtCtx.recoverExcel1900MdSerial(d11).ambiguous, true, '1.1 must be flagged ambiguous (.1 vs .10)');
  console.log('[Iron 22/22] Excel 1899/1900 M.D serial date recovery & audit chip guard PASSED');
}

// 23. 呆滞品全表纯黑字体守卫（含综合仓/通用仓已有旧列、richText、列默认字体及回退导出）
{
  const stagSrc = fs.readFileSync('modules/mod_stagnant.js', 'utf8');
  const coreSrc = fs.readFileSync('core_utils.js', 'utf8');
  assert.ok(stagSrc.includes('Array.isArray(cell.value.richText)'), 'mod_stagnant must strip blue color from richText runs');
  assert.ok(stagSrc.includes('ws.eachRow({ includeEmpty: false }, (rObj, rn) => {'), 'mod_stagnant must force black font across ALL sheets including existing warehouse columns');
  assert.ok(stagSrc.includes('(ws.columns || []).forEach(col =>'), 'mod_stagnant must reset column-level font colors to FF000000');
  assert.ok(stagSrc.includes('forceBlackFont: true'), 'mod_stagnant fallback export must pass forceBlackFont: true');
  assert.ok(coreSrc.includes('if (cfg.forceBlackFont)'), 'core_utils exportWorkbook must honor cfg.forceBlackFont');
  console.log('[Iron 23/23] Stagnant all-sheet pure black font guard PASSED');
}

// 24. 全站「旧代码残余」零回退守卫（popCopyBadge 传参 / 隐藏弹窗拦截 / blur 残留 / 表格悬停劫持 / 呆滞导出全锁黑 / 底表清空确认）
{
  const uiFiles = [
    'index.html', 'core_utils.js', 'wb_power_suite.js', 'shared_ledger_engine.js',
    'hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html',
    ...fs.readdirSync('modules').filter(f => f.endsWith('.js')).map(f => `modules/${f}`)
  ];
  for (const f of uiFiles) {
    const s = fs.readFileSync(f, 'utf8');
    assert.ok(!/U\.popCopyBadge\(\s*(?:ev|e|event)\s*,/.test(s), `${f} must NOT pass MouseEvent as first arg to U.popCopyBadge`);
    assert.ok(!/document\.querySelector\(\s*['"]\.modal-overlay(?!\s*\[)/.test(s), `${f} must NOT use bare document.querySelector('.modal-overlay...') which matches hidden #wb-settings-modal`);
    assert.ok(!/backdrop-filter\s*:\s*blur\(/i.test(s), `${f} must NOT keep backdrop-filter: blur(...)`);
    assert.ok(!/table:not\(\.data-table\)\s+tbody\s+td/.test(s), `${f} must NOT hijack all non-.data-table tbody td clicks or hover styles`);
  }
  const stagSrc = fs.readFileSync('modules/mod_stagnant.js', 'utf8');
  const forceBlackHits = (stagSrc.match(/forceBlackFont:\s*true/g) || []).length;
  assert.ok(forceBlackHits >= 6, `mod_stagnant must set forceBlackFont: true on all 6 exportWorkbook sheet configs (got ${forceBlackHits})`);
  for (const fname of ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
    const src = fs.readFileSync(fname, 'utf8');
    assert.ok(/function clearMasterBySelectedDate\(\)[\s\S]{0,360}confirm\(/.test(src), `${fname} clearMasterBySelectedDate must require confirm()`);
    assert.ok(/function pruneMasterKeepRecent7Days\(\)[\s\S]{0,420}confirm\(/.test(src), `${fname} pruneMasterKeepRecent7Days must require confirm()`);
  }
  console.log(`[Iron 24/24] Global zero-leftover guard PASSED (${uiFiles.length} UI files verified)`);
}

// 25. 多分表钢材单重表一次性导入解析守卫（复合文本格式 / 印尼逗号小数 / 跳过瓷砖与无表头草稿表）
{
  const engineSrc = fs.readFileSync('shared_ledger_engine.js', 'utf8');
  const parseFnMatch = engineSrc.match(/function parseSteelWeightCell\([\s\S]*?\n\}/);
  const impFnMatch = engineSrc.match(/async function importSteelWeightExcel\(evt\) \{[\s\S]*?\n\}/);
  assert.ok(parseFnMatch && impFnMatch, 'parseSteelWeightCell and importSteelWeightExcel must be extractable from shared_ledger_engine.js');

  const kText = v => String(v ?? '').trim();
  const parseQtyValue = v => {
    const s = String(v ?? '').trim().replace(/,/g, '.');
    const m = s.match(/^(\d+(?:\.\d+)?)\s*(?:kg|千克|公斤)?$/i);
    return m ? Number(m[1]) : null;
  };
  const steelCtx = {
    kText, parseQtyValue, Array, RegExp, Math, parseFloat, console,
    normalizeMaterialCode: c => String(c ?? '').replace(/^'/, '').trim(),
    mergeNameAndSpec: (n, s) => s && !n.includes(s) ? `${n} ${s}`.trim() : n
  };
  vm.runInNewContext(parseFnMatch[0], steelCtx);

  const cases = [
    ['30/根', '', '千克', 30, 0],
    ['238KG/根', '', '千克', 238, 0],
    ['6米/根 40千克/根', '', '千克', 40, 6],
    ['2800kg/捆、23kg/根', '', '千克', 23, 0],
    ['11.300千克/根', '', '千克', 11.3, 0],
    ['11,300千克/根', '', '千克', 11.3, 0],
    ['6米/根', '', '米', null, 6],
    ['6米/根、理论重量2kg/根', '', '千克', 2, 6],
    ['6米/根、理论重量5.635kg/根', '', '千克', 5.635, 6],
    ['7.32KG/根、6米/根', '', '千克', 7.32, 6],
    ['34kg/根', '', '公斤', 34, 0],
    ['21kg/根', '', '公斤', 21, 0],
    ['6米/根/95千克/根', '', '公斤', 95, 6],
    ['10.9千克/根', '', '千克', 10.9, 0],
    ['211.95/张', '', '千克', 211.95, 0],
    ['2800kg/捆', '', '千克', null, 0],
    ['', '圆钢 Φ20mm 6米/根 14.8kg/根', '千克', 14.8, 6],
  ];
  for (const [raw, spec, unit, expW, expLen] of cases) {
    const got = steelCtx.parseSteelWeightCell(raw, spec, unit);
    assert.strictEqual(got.unitWeight, expW, `parseSteelWeightCell("${raw}", "${spec}", "${unit}") weight expected ${expW}, got ${got.unitWeight}`);
    assert.strictEqual(got.barLen, expLen, `parseSteelWeightCell("${raw}", "${spec}", "${unit}") barLen expected ${expLen}, got ${got.barLen}`);
  }

  // 端到端模拟多分表工作簿（HJF圆钢 + HJF钢板[单位重量在主单位前] + HJF瓷砖 + Sheet4 + Sheet1）
  const stored = new Map();
  const toasts = [];
  const sheets = {
    'HJF圆钢': [
      ['物料编码 Kode Material', '物料名称 Nama Material', '长描述', '主单位', '单位重量 Spesifikasi / Berat'],
      ['05000136387', '不锈钢方钢', '', '千克', '30/根'],
      ['05000106543', '不锈钢圆钢', '', '千克', '6米/根 40千克/根'],
      ['05000110977', '碳素圆钢', '', '千克', '2800kg/捆、23kg/根'],
      ['05000136385', '圆钢', '', '千克', '11,300千克/根'],
      ['05000073259', '[停用]圆钢', '', '米', '6米/根'],
      ['05000090791', '不锈钢圆钢', '', '千克', '6米/根、理论重量5.635kg/根'],
      ['05000097800', '不锈钢圆钢', '', '千克', '7.32KG/根、6米/根'],
      ['05000023829', '碳素圆钢', '', '公斤', '6米/根/95千克/根'],
    ],
    'HJF钢板': [
      ['物料编码', '物料名称', '单位重量 Spesifikasi / Berat', '主单位'],
      ['05000063197', '钢板', '211.95kg/张', '千克'],
    ],
    'HJF瓷砖': [
      ['物料编码', '物料名称', '主单位', '单位重量 Spesifikasi / Berat'],
      ['06000000001', '瓷砖600x600', '箱', '30kg/箱'],
    ],
    'Sheet4': [
      ['09000000001', '草稿杂项', '99'],
    ],
    'Sheet1': [
      ['09000000002', '临时笔记', '88'],
    ],
  };
  const impCtx = {
    ...steelCtx,
    Promise, Set, Map,
    readWorkbookSafe: async () => ({ SheetNames: Object.keys(sheets), Sheets: sheets }),
    XLSX: { utils: { sheet_to_json: (ws) => ws } },
    hjfSteelWeightMap: stored,
    steelCalcRows: [],
    upsertSteelWeightMemory: (code, name, unitWeight, mainUnit, barLen) => {
      stored.set(code, { code, name, unitWeight, mainUnit, barLen });
      return true;
    },
    persistSteelWeights: async () => {},
    renderSteelCalcTable: () => {},
    inferSteelOutUnit: () => 'kg',
    showToast: (m) => toasts.push(m),
    document: { getElementById: () => null },
  };
  vm.runInNewContext(`${parseFnMatch[0]}\n${impFnMatch[0]}`, impCtx);
  await impCtx.importSteelWeightExcel({ target: { files: [{ name: 'steel.xlsx' }], value: 'x' } });

  assert.strictEqual(stored.size, 9, `expected 9 steel rows across HJF圆钢+HJF钢板, got ${stored.size}`);
  assert.strictEqual(stored.get('05000136385')?.unitWeight, 11.3);
  assert.strictEqual(stored.get('05000110977')?.unitWeight, 23);
  assert.strictEqual(stored.get('05000073259')?.unitWeight, 0);
  assert.strictEqual(stored.get('05000073259')?.barLen, 6);
  assert.strictEqual(stored.get('05000063197')?.unitWeight, 211.95, 'weight col before 主单位 must still parse');
  assert.ok(!stored.has('06000000001'), 'HJF瓷砖 must be skipped');
  assert.ok(!stored.has('09000000001') && !stored.has('09000000002'), 'headerless Sheet4/Sheet1 must be skipped when standard tabs exist');
  assert.ok(toasts.some(t => t.includes('2 个分表') && t.includes('9 条') && t.includes('HJF瓷砖') && t.includes('Sheet4') && t.includes('Sheet1')), `unexpected toast: ${toasts.join(' | ')}`);
  console.log('[Iron 25/25] Multi-sheet steel weight text parser & tile/scratch tab skip guard PASSED');
}

// 26. 气体/不在帐「待打」打开表单/合并编辑立即入总账（原位同步防重）+ 复制重开不改旧单
{
  const gbSrc = fs.readFileSync('modules/mod_gas_borrow.js', 'utf8');
  const idxHtml = fs.readFileSync('index.html', 'utf8');
  assert.ok(idxHtml.includes('mod_gas_borrow.js?v=20270101b'), 'index.html must bump mod_gas_borrow.js version to 20270101b');
  assert.ok(gbSrc.includes('id="gb-merge-edit-batch"'), 'queue toolbar must expose merge-edit batch button');
  assert.ok(gbSrc.includes('id="gb-off-editing-badge"') && gbSrc.includes('id="gb-off-detach-edit"'), 'offbook editor must show linked total-ledger badge with detach button');
  assert.ok(gbSrc.includes('id="gb-gas-editing-badge"') && gbSrc.includes('id="gb-gas-detach-edit"'), 'gas editor must show linked total-ledger badge with detach button');

  const toasts = [];
  let confirmCalls = 0;
  const gbCtx = {
    console, Math, Date, Set, Map, Array, Object, String, Number, Boolean, RegExp, JSON,
    setTimeout: () => 0,
    clearTimeout: () => {},
    confirm: () => { confirmCalls++; return false; },
    localStorage: { getItem: () => null, setItem() {}, removeItem() {} },
    document: { getElementById: () => null, querySelector: () => null, createElement: () => ({ style: {}, contentDocument: null, remove() {} }), body: { appendChild() {} } },
    window: {},
    WB: {
      Store: { load: async () => null, save: async () => {} },
      Trash: { registerRestorer() {}, push() {} },
      Utils: {
        toast: (m, t) => toasts.push({ m, t }),
        cleanStr: s => String(s ?? '').trim(),
        escHtml: s => String(s ?? '')
      },
      register() {}
    }
  };
  gbCtx.window = gbCtx;
  vm.createContext(gbCtx);
  const inst = gbSrc.replace(
    'WB.register({',
    'window.__GB_MERGE__ = { state, cloneRecordToForm, mergeQueueRecordsToEditor, syncEditingLedgerFromForm, commitCurrentFormToLedger, getActivePreviewRecord, printRecordsAndRecordLedger, buildSlipRenderRows, getActiveEditingLedgerRecord }; WB.register({'
  );
  vm.runInContext(inst, gbCtx, { filename: 'modules/mod_gas_borrow.js' });
  const M = gbCtx.window.__GB_MERGE__;

  const mkR1 = () => ({
    id: 'q1', slipNo: 'NB270101-01', kind: 'offbook', company: 'HJF', addCC: true,
    dept: '回转窑二车间', date: '2027-01-01', person: '蒋洪建', loc: '不在账', inLedger: false,
    items: [{ code: '手工单', name: '风镐\\G10', unit: '个', qty: '4', loc: '不在账', remark: '车间检修耐材使用' }]
  });
  const mkR2 = () => ({
    id: 'q2', slipNo: 'NB270101-02', kind: 'offbook', company: 'HJF', addCC: true,
    dept: '回转窑二车间', date: '2027-01-01', person: '蒋洪建', loc: 'K13', inLedger: false,
    items: [{ code: '手工单', name: '工字钢 150mm×100mm', unit: '根', qty: '2', loc: 'K13', remark: '平台加固' }]
  });
  const mkGas = () => ({
    id: 'qg', slipNo: 'QT270101-01', kind: 'gas', company: 'HJF',
    dept: '回转窑二车间', date: '2027-01-01', person: '蒋洪建', gasType: '氧气', bottles: 2, loc: 'Q1', inLedger: false,
    items: [{ name: '氧气', qty: 2, unit: '瓶', loc: 'Q1', remark: '空瓶换满瓶2瓶' }]
  });
  const mkOther = () => ({
    id: 'q3', slipNo: 'NB270101-03', kind: 'offbook', company: 'HJF', addCC: true,
    dept: '原料一车间', date: '2027-01-01', person: '张三', loc: '不在账', inLedger: false,
    items: [{ code: '手工单', name: '扳手', unit: '把', qty: '1', loc: '不在账', remark: '' }]
  });

  // 1) 待打不在帐点「打开表单」：立即入总账、原位同步、打印/入总账不重复新增
  M.state.records = [mkR1()];
  M.state.checkedIds = ['q1'];
  assert.strictEqual(M.cloneRecordToForm('q1', null), true);
  assert.strictEqual(M.state.records[0].inLedger, true, '打开表单 on pending offbook row must immediately enter total ledger');
  assert.strictEqual(M.state.checkedIds.length, 0);
  assert.strictEqual(M.state.offForm.editingLedgerId, 'q1');
  assert.strictEqual(M.state.offForm.date, '2027-01-01', 'must preserve queue date');
  M.state.offForm.items[0].qty = '9';
  M.syncEditingLedgerFromForm('offbook', true);
  assert.strictEqual(M.state.records[0].items[0].qty, '9', 'live edit must sync into ledger row');
  M.printRecordsAndRecordLedger([M.getActivePreviewRecord()]);
  assert.strictEqual(M.state.records.length, 1, 'printing opened form must update in-place without duplicate row');
  assert.strictEqual(M.state.records[0].slipNo, 'NB270101-01', 'must preserve slipNo');

  // 2) 已入总账点「复制重开」：不改旧单，不绑定 editingLedgerId
  assert.strictEqual(M.cloneRecordToForm('q1', null), true);
  assert.strictEqual(M.state.offForm.editingLedgerId, '', '复制重开 from ledger must NOT overwrite historical record');
  M.state.offForm.items[0].qty = '99';
  assert.strictEqual(M.state.records[0].items[0].qty, '9', 'historical ledger row must stay unchanged');

  // 3) 待打气体点「打开表单」：立即入总账并原位同步
  M.state.records = [mkGas()];
  M.state.checkedIds = ['qg'];
  assert.strictEqual(M.cloneRecordToForm('qg', null), true);
  assert.strictEqual(M.state.records[0].inLedger, true, '打开表单 on pending gas row must immediately enter total ledger');
  assert.strictEqual(M.state.gasForm.editingLedgerId, 'qg');
  M.state.gasForm.inputQty = 4;
  M.commitCurrentFormToLedger(null);
  assert.strictEqual(M.state.records.length, 1, 'committing linked gas form must NOT duplicate');
  assert.strictEqual(M.state.records[0].bottles, 4);

  // 4) 混入气体合并拦截
  M.state.records = [mkR1(), mkGas()];
  M.state.checkedIds = ['q1', 'qg'];
  assert.strictEqual(M.mergeQueueRecordsToEditor(null), false, 'mixing gas with offbook must be blocked');

  // 5) 跨车间不弹原生 confirm，改走 warn toast 且立即合并入总账
  M.state.records = [mkR1(), mkOther()];
  M.state.checkedIds = ['q1', 'q3'];
  toasts.length = 0;
  confirmCalls = 0;
  assert.strictEqual(M.mergeQueueRecordsToEditor(null), true, 'cross-dept merge succeeds with warning toast');
  assert.strictEqual(confirmCalls, 0, 'must NOT call native confirm()');
  assert.ok(toasts.some(t => t.t === 'warn' && t.m.includes('部门')), `expected warn toast for dept mismatch, got: ${JSON.stringify(toasts)}`);
  assert.strictEqual(M.state.records.filter(r => !r.inLedger).length, 0);
  assert.strictEqual(M.state.records.filter(r => r.inLedger).length, 1);

  // 6) 同车间同日期两条不在帐点「合并编辑」：立即合为 1 张总账单，改完同步且打印仍算 1 张
  M.state.records = [mkR1(), mkR2()];
  M.state.checkedIds = ['q1', 'q2'];
  toasts.length = 0;
  assert.strictEqual(M.mergeQueueRecordsToEditor(null), true);
  assert.ok(toasts.some(t => t.t === 'success'), 'matching merge should show success toast');
  assert.strictEqual(M.state.records.filter(r => !r.inLedger).length, 0, 'source pending queue rows must be consumed immediately');
  assert.strictEqual(M.state.records.filter(r => r.inLedger).length, 1, 'total ledger must immediately hold 1 merged slip');
  const mergedRec = M.state.records[0];
  assert.strictEqual(M.state.offForm.editingLedgerId, mergedRec.id);
  assert.strictEqual(M.state.offForm.date, '2027-01-01');

  const prev = M.getActivePreviewRecord();
  assert.strictEqual(prev.slipNo, mergedRec.slipNo, 'preview short code must match real ledger slipNo');
  const slipRows = M.buildSlipRenderRows(prev);
  assert.strictEqual(slipRows[0].name, '风镐\\G10');
  assert.strictEqual(slipRows[1].name, '工字钢 150mm×100mm');
  assert.strictEqual(slipRows[2].model, '车间检修耐材使用');
  assert.strictEqual(slipRows[3].model, '平台加固');
  assert.strictEqual(slipRows[2].loc, '蒋洪建');
  assert.strictEqual(slipRows[3].loc, 'CC');

  M.state.offForm.items[0].qty = '5';
  M.printRecordsAndRecordLedger([M.getActivePreviewRecord()]);
  assert.strictEqual(M.state.records.length, 1, 'print must keep exactly 1 merged ledger record');
  assert.strictEqual(M.state.records[0].items[0].qty, '5', 'edited quantity must sync to merged ledger record');
  assert.strictEqual(M.state.records[0].slipNo, mergedRec.slipNo);

  console.log('[Iron 26/26] Pending queue 打开表单/合并编辑 instant ledger sync & zero-duplicate guard PASSED');
}

// 27. OST 永久总账极简 3 行重排 + 缺失物料编码智能匹配引擎（防误覆盖、去重复计数、无原生弹窗增量）
{
  const olSrc = fs.readFileSync('modules/ost_ledger_v41.js', 'utf8');
  const ostSrc = fs.readFileSync('modules/mod_ost.js', 'utf8');
  const idxHtml = fs.readFileSync('index.html', 'utf8');
  assert.ok(idxHtml.includes('ost_ledger_v41.js?v=20270102a'), 'index.html must bump ost_ledger_v41.js to 20270102a');
  assert.ok(idxHtml.includes('mod_ost.js?v=20270102b'), 'index.html must bump mod_ost.js to 20270102b');
  assert.ok(ostSrc.includes("restock && state.subTab !== 'ledger'"), 'mod_ost must hide duplicate restock pill on ledger tab');
  assert.ok(ostSrc.includes('p9DraftRows') && ostSrc.includes('id="o-p9-commit-ledger"') && ostSrc.includes('class="p9-head-row"') && ostSrc.includes('class="p9-strip"'), 'mod_ost must render compact 2-row editable staging workbench');
  assert.ok(ostSrc.includes('class="p9-excel-grid"') && ostSrc.includes('id="o-p9-bulkbar"') && ostSrc.includes('function startP9CellEdit') && ostSrc.includes('p9-fill-handle') && ostSrc.includes('function pushP9Undo') && ostSrc.includes('data-wb-pan-wrap="1"'), 'mod_ost P9 must use HJF-style Excel spreadsheet grid with dblclick edit, top batch bar, fill handle, undo, and pan wrap');
  const auditFnSlice = ostSrc.slice(ostSrc.indexOf('async function auditRequisitionFile'), ostSrc.indexOf('async function recheckCachedP9WithStock'));
  assert.ok(!auditFnSlice.includes('syncP9PayloadAuto'), 'auditRequisitionFile must land in staging draft and NOT auto-commit into permanent ledger');
  assert.ok(ostSrc.includes("accessory:      { label: '配件'") && ostSrc.includes('openP9DraftAutoCodeModal') && ostSrc.includes('openP9BatchCkModal'), 'mod_ost must support 配件 status, draft auto-code, and batch CK modal');
  assert.ok(olSrc.includes('function isAccessoryItem') && olSrc.includes("segChip('ACCESSORY', '配件'") && olSrc.includes('id="oer-set-acc"') && olSrc.includes('openStockCodePicker,'), 'ost_ledger_v41 must support independent 配件 status and export openStockCodePicker');

  assert.ok(olSrc.includes('class="ol-head-row"') && olSrc.includes('class="ol-nav-row"') && olSrc.includes('class="ol-strip"'), 'ost_ledger_v41 must use unified 3-row layout');
  assert.ok(!olSrc.includes('id="ol-kpi-restocked"'), 'redundant giant KPI cards must be removed');
  assert.ok(!olSrc.includes("tabSnap === 'details' && colIdx === 5"), 'duplicate edit icon in 出库单号 col must be removed');
  assert.ok(olSrc.includes('id="ol-auto-code"') && olSrc.includes('id="oer-pick-code"') && olSrc.includes('ol-doc-code-btn'), 'must expose auto-code matcher in header, row editor, and file summary');
  assert.ok(olSrc.includes("natureFilter === 'NO_CODE'") && olSrc.includes('ol-nocode-pill'), 'must support NO_CODE filter and empty code pill');

  // 行为测试：加载 OstLedgerV41 测试 buildStockSearchIndex + matchStockCandidates
  const mockStock = new Map([
    ['05000012345', [{ code: '05000012345', name: '[停用]六角螺栓', spec: 'M16×60mm', wh: 'P9仓库', loc: '2105', qty: 20 }]],
    ['05000099999', [{ code: '05000099999', name: '六角螺栓', spec: 'M16x60mm 8.8级', wh: '综合仓', loc: 'A1', qty: 100 }]],
    ['05000011111', [{ code: '05000011111', name: '六角螺栓', spec: 'M20×80mm', wh: '综合仓', loc: 'A2', qty: 5 }]],
    ['05000022222', [{ code: '05000022222', name: '不锈钢弯头', spec: 'DN50', wh: 'P9仓库', loc: '2105', qty: 8 }]],
    ['05000033333', [{ code: '05000033333', name: '不锈钢弯头', spec: 'DN50', wh: '综合仓', loc: 'B1', qty: 30 }]],
  ]);
  const olCtx = {
    console, Math, Date, Set, Map, Array, Object, String, Number, Boolean, RegExp, JSON, Promise,
    setTimeout: () => 0,
    clearTimeout: () => {},
    window: { __wbOstStockMap: mockStock },
    document: { getElementById: () => null, querySelector: () => null },
    WB: {
      Store: { load: async () => null, save: async () => {} },
      Utils: {
        cleanStr: s => String(s ?? '').trim(),
        escHtml: s => String(s ?? ''),
        parseNum: v => Number(v),
        fmtNum: v => String(v),
        localTodayStr: () => '2027-01-01',
        toast: () => {},
        wireToolsTrigger: () => {},
        attachFlipTabs: () => {},
        renderPagedTable: () => {}
      }
    }
  };
  olCtx.window.WB = olCtx.WB;
  vm.createContext(olCtx);
  vm.runInContext(olSrc, olCtx, { filename: 'modules/ost_ledger_v41.js' });
  const OL = olCtx.window.OstLedgerV41;
  const idx = OL.buildStockSearchIndex(mockStock);
  assert.strictEqual(idx.length, 5);

  const exactHits = OL.matchStockCandidates({ materialName: '六角螺栓', spec: 'M16x60mm' }, idx);
  assert.strictEqual(exactHits[0].entry.code, '05000012345', '[停用] and × vs x must normalize to exact match');
  assert.strictEqual(exactHits[0].score, 100);
  assert.strictEqual(exactHits[1].entry.code, '05000099999', 'spec substring must rank second');
  assert.strictEqual(exactHits[1].score, 85);

  const p9Pref = OL.matchStockCandidates({ materialName: '不锈钢弯头', spec: 'DN50' }, idx);
  assert.strictEqual(p9Pref[0].entry.code, '05000022222', 'tie score must prefer P9(2105) stock');

  const fuzzyHits = OL.matchStockCandidates({ materialName: '弯头', spec: '' }, idx);
  assert.ok(fuzzyHits.length >= 1 && fuzzyHits[0].score === 50, 'partial name must return fuzzy candidates');

  const noneHits = OL.matchStockCandidates({ materialName: '完全不存在的神秘设备', spec: 'XYZ999' }, idx);
  assert.strictEqual(noneHits.length, 0, 'unrelated item must return empty candidates');

  console.log('[Iron 27/27] OST P9 staging workbench, 配件 status, 3-row ledger & stock code matcher PASSED');
}

// 28. 配送明细「请购暂存」一键撤回（同意/算MM-DD/拒绝/解绑/绑定 + 已拒剔除撤回）+ 3.请购「同意日期」全链路（新增/卡片/表格/底表 _intakeDate 同步）
{
  const m16 = fs.readFileSync('modules/mod_16col_yellow.js', 'utf8');
  const idxHtml = fs.readFileSync('index.html', 'utf8');
  const engineSrc = fs.readFileSync('shared_ledger_engine.js', 'utf8');
  assert.ok(idxHtml.includes('mod_16col_yellow.js?v=20270101c'), 'index.html must bump mod_16col_yellow.js to 20270101c');
  assert.ok(m16.includes('class="d-pr-outdate"') && m16.includes('prOutDates:'), 'mod_16col_yellow must expose inline PR outbound date shift');

  for (const tok of [
    'recentActions: []',
    'function pushPrRecentAction',
    'async function revertPrItem',
    'async function undoRecentPrAction',
    "target.resolvedDate = '';",
    'd-pr-revert',
    'd-pr-undo',
    'd-pr-clear-recent',
    'recentPrActions.length'
  ]) {
    assert.ok(m16.includes(tok), `mod_16col_yellow.js missing PR undo token: ${tok}`);
  }

  // 验证 mergePrLists 下撤回（resolvedDate: '' 且 updatedTs 更大）能覆盖云端旧同意状态
  const parsePrTsMatch = m16.match(/function parsePrTs\(p\) \{[\s\S]*?\n  \}/);
  const mergePrMatch = m16.match(/function mergePrLists\(localArr, remoteArr\) \{[\s\S]*?\n  \}/);
  assert.ok(parsePrTsMatch && mergePrMatch, 'parsePrTs and mergePrLists must be extractable');
  const prCtx = { Map, Array, Object, String, Number, Date };
  vm.runInNewContext(`${parsePrTsMatch[0]}\n${mergePrMatch[0]}`, prCtx);
  const merged = prCtx.mergePrLists(
    [{ id: 'p1', status: 'pending', resolvedDate: '', updatedTs: 2000 }],
    [{ id: 'p1', status: 'approved', resolvedDate: '2027-01-01', updatedTs: 1000 }]
  );
  assert.strictEqual(merged[0].status, 'pending', 'newer revert must override stale remote approved status');
  assert.strictEqual(merged[0].resolvedDate, '', 'reverted resolvedDate="" must wipe stale remote date');

  // 3.请购「同意日期」三公司一致 + 严禁混入 +新增 栏 + 历史记录 updatedAt 回显兜底
  assert.ok(engineSrc.includes('async function updateProcResolvedDate(id, rawDate)'), 'shared_ledger_engine must define updateProcResolvedDate');
  assert.ok(engineSrc.includes('function getProcResolvedDateDisplay(p)'), 'shared_ledger_engine must define getProcResolvedDateDisplay');
  assert.ok(!engineSrc.includes('manualProcResolvedDate'), 'addManualProcItem must NOT read manualProcResolvedDate');
  for (const fname of ['hjf_lab_embed.html', 'kps_lab_embed.html', 'ost_lab_embed.html']) {
    const src = fs.readFileSync(fname, 'utf8');
    assert.ok(!src.includes('manualProcResolvedDate'), `${fname} +新增 must NOT contain manualProcResolvedDate`);
    assert.ok(src.includes('>同意日期</th>'), `${fname} must display 同意日期 column in card and table views`);
    assert.ok((src.match(/getProcResolvedDateDisplay\(/g) || []).length >= 3, `${fname} must use getProcResolvedDateDisplay in slip header, card rows, and table rows`);
    assert.ok(src.includes('同意 ${escapeHtml(slipResDates.join("/"))}'), `${fname} slip header must show compact 同意 date pill`);
    assert.ok((src.match(/updateProcResolvedDate\(/g) || []).length >= 2, `${fname} must wire editable updateProcResolvedDate in both card and table views`);
    assert.ok(src.includes('item.resolvedDate = "";'), `${fname} revertProcItem must clear resolvedDate`);
    assert.ok(src.includes('id="procDateFilter"'), `${fname} must expose procDateFilter select in filter bar`);
    assert.ok(src.includes('function setProcDateFilter(dt)'), `${fname} must define setProcDateFilter`);
    assert.ok(src.includes('function getProcFilterDate(p)'), `${fname} must define getProcFilterDate`);
    assert.ok(src.includes('const useResolved = overrideValid || existingValid || intakeDay;'), `${fname} commitProcItemsToApproved must preserve manual resolvedDate`);
  }

  // 行为测试：getProcResolvedDateDisplay 兼容历史已同意记录 updatedAt 回显
  const dispMatch = engineSrc.match(/function getProcResolvedDateDisplay\(p\) \{[\s\S]*?\n\}/);
  assert.ok(dispMatch, 'getProcResolvedDateDisplay must be extractable');
  const dCtx = { String, RegExp };
  vm.runInNewContext(dispMatch[0], dCtx);
  assert.strictEqual(dCtx.getProcResolvedDateDisplay({ status: 'approved', resolvedDate: '2026-12-28', updatedAt: '2026/12/23 09:05:00' }), '2026-12-28', 'explicit resolvedDate wins');
  assert.strictEqual(dCtx.getProcResolvedDateDisplay({ status: 'approved', updatedAt: '2026/12/23 09:05:00' }), '2026-12-23', 'legacy approved record falls back to updatedAt');
  assert.strictEqual(dCtx.getProcResolvedDateDisplay({ status: 'pending', updatedAt: '2026/12/23 09:05:00' }), '', 'pending record without resolvedDate stays blank');
  assert.strictEqual(dCtx.getProcResolvedDateDisplay({ status: 'approved', updatedAt: '2027/1/2 08:00:00' }), '2027-01-02', 'single-digit month/day must zero-pad');
  assert.strictEqual(dCtx.getProcResolvedDateDisplay({ status: 'rejected', updatedAt: '2026-12-29T06:10:00Z' }), '2026-12-29', 'legacy rejected ISO updatedAt supported');

  // 行为测试：updateProcResolvedDate 同步更新 item.resolvedDate 与底表 _intakeDate
  const updMatch = engineSrc.match(/async function updateProcResolvedDate\(id, rawDate\) \{[\s\S]*?\n\}/);
  assert.ok(updMatch, 'updateProcResolvedDate must be extractable');
  let savedFlag = false;
  let persistedProc = false;
  const master = [{ _id: 'r1', date: '2026-12-23', dept: '安全部', code: '050001', qty: '2', _intakeDate: '2027-01-01' }];
  const proc = [{ id: 'p1', status: 'approved', resolvedDate: '2027-01-01', row: { _id: 'r1', date: '2026-12-23', dept: '安全部', code: '050001', qty: '2' } }];
  const uCtx = {
    window: {},
    Date, String, Array, RegExp,
    kText: s => String(s ?? '').trim(),
    procApprovals: proc,
    masterRecords: master,
    getLocalTodayDateStr: () => '2027-01-02',
    persistAllState: () => { savedFlag = true; },
    persistProcApprovals: async () => { persistedProc = true; },
    showToast: () => {}
  };
  vm.runInNewContext(updMatch[0], uCtx);
  await uCtx.updateProcResolvedDate('p1', '2026-12-30');
  assert.strictEqual(proc[0].resolvedDate, '2026-12-30');
  assert.strictEqual(master[0]._intakeDate, '2026-12-30');
  assert.strictEqual(savedFlag, true);
  assert.strictEqual(persistedProc, true);

  console.log('[Iron 28/28] 配送明细 PR undo & 3.请购 同意日期 full-chain guard PASSED');
}

console.log('ALL 28 IRON-LAW REGRESSION SUITES PASSED!');

