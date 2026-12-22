/**
 * 模块：气体/不在帐领用单自动生成（HJF 物资领用单 Equipment (Materials) Borrow List 上下两联 A4 模板）
 * 功能：
 * 1. 自动接收 HJF 出库核算检出的「氧气/二氧化碳（气体）」与「排除气体后的不在帐物资」，一键生成规范领用单。
 * 2. 使用真实 HJF 官方 Logo 图片（网页预览 / A4 两联打印 / ExcelJS 导出三端一致）。
 * 3. 不在帐领用单采用 Excel 表格输入面板：支持直接 Ctrl+V 粘贴多行多列自动往下排新行、回车换行、方向键切换。
 * 4. 云端 D1 账单记录：支持自由选择日期区间（今天/近7天/本月/自定义）筛选并一键导出账单明细 + 汇总统计 Excel。
 */
(function () {
  const U = WB.Utils;
  const MOD_ID = 'mod_gas_borrow';
  const INBOX_KEY = 'wb_gas_borrow_inbox_v1';

  const GAS_DEFAULTS = {
    '氧气': { name: '氧气', loc: 'kps氧气站', unit: '瓶', litersPerBottle: 40 },
    '二氧化碳': { name: '二氧化碳', loc: 'P7', unit: '瓶', litersPerBottle: 40 },
    '乙炔': { name: '乙炔', loc: '综合仓', unit: '瓶', litersPerBottle: 40 },
    '氮气': { name: '氮气', loc: 'kps氧气站', unit: '瓶', litersPerBottle: 40 },
    '氩气': { name: '氩气', loc: '综合仓', unit: '瓶', litersPerBottle: 40 }
  };

  const NOTE_LINES = [
    '※备注：1.此 领用单除签字外，不得手写及涂改。',
    '2.此领用单为系统未入库，需紧急领用物资时所用。',
    '3.此领用单名称、规格为到站清单数据，实际系统出库以系统入库单名称、规格数据为准。',
    '4.此领用单所对应物资，为系统入库后，转成系统出库单的依据，一经签字，确认有效。'
  ];

  const OFF_COLS = ['code', 'name', 'indo', 'model', 'unit', 'qty', 'loc'];

  function getHjfLogoSrc() {
    if (typeof window !== 'undefined' && window.WB_HJF_LOGO_B64) {
      return 'data:image/png;base64,' + window.WB_HJF_LOGO_B64;
    }
    return './vendor/hjf_logo.png';
  }

  function makeBlankOffRow() {
    return { code: '', name: '', indo: '', model: '', unit: '', qty: '', loc: '' };
  }

  let state = {
    activeTab: 'gas', // 'gas' | 'offbook'
    records: [],
    selectedRecordId: '',
    checkedIds: [],
    filterKind: 'all', // 'all' | 'gas' | 'offbook'
    filterDateStart: '',
    filterDateEnd: '',
    filterQuery: '',
    gasForm: {
      dept: '',
      date: todayStr(),
      person: '',
      gasType: '氧气',
      inputQty: 1,
      inputUnit: '瓶',
      loc: 'kps氧气站',
      remark: '空瓶换满瓶1瓶',
      code: '',
      indo: ''
    },
    offForm: {
      dept: '',
      date: todayStr(),
      person: '',
      items: [makeBlankOffRow(), makeBlankOffRow(), makeBlankOffRow()]
    },
    _hydrated: false
  };

  let activeRoot = null;

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function offsetDaysStr(deltaDays) {
    const d = new Date();
    d.setDate(d.getDate() + deltaDays);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function monthStartStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  }

  function fmtDotDate(dStr) {
    const s = String(dStr || '').trim();
    if (!s) return todayStr().replace(/-/g, '.');
    const m = s.match(/(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
    if (!m) return s;
    return `${m[1]}.${String(m[2]).padStart(2, '0')}.${String(m[3]).padStart(2, '0')}`;
  }

  function normIsoDate(dStr) {
    const s = String(dStr || '').trim();
    const m = s.match(/(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
    if (!m) return todayStr();
    return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  }

  function uid() {
    return 'gb_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function esc(s) {
    return U.escHtml ? U.escHtml(String(s ?? '')) : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function calcGasBottles(qty, unit, remark, gasType) {
    const rm = String(remark || '');
    const mEx = rm.match(/空瓶换满瓶\s*(\d+(?:\.\d+)?)\s*瓶/);
    if (mEx) return Math.max(1, Math.round(Number(mEx[1])));
    const mBot = rm.match(/(\d+(?:\.\d+)?)\s*瓶/);
    const num = Number(String(qty ?? '').replace(/,/g, '').trim()) || 0;
    const u = String(unit || '').trim().toLowerCase();
    if (u === '升' || u === 'l' || u === '公升' || u === 'liter') {
      if (num > 0) return Math.max(1, Math.round(num / 40));
      if (mBot) return Math.max(1, Math.round(Number(mBot[1])));
      return 1;
    }
    if (u === '瓶' || u === '个' || u === 'ea' || u === 'pcs' || u === '罐') {
      return num > 0 ? Math.round(num * 100) / 100 : (mBot ? Number(mBot[1]) : 1);
    }
    if (gasType === '二氧化碳' && num >= 40 && num % 40 === 0) {
      return Math.round(num / 40);
    }
    if (mBot && num <= 0) return Math.max(1, Math.round(Number(mBot[1])));
    return num > 0 ? Math.round(num * 100) / 100 : 1;
  }

  function buildGasRecord(opts) {
    const gasType = GAS_DEFAULTS[opts.gasType] ? opts.gasType : (String(opts.name || '').includes('二氧化碳') ? '二氧化碳' : '氧气');
    const cfg = GAS_DEFAULTS[gasType] || GAS_DEFAULTS['氧气'];
    const bottles = opts.bottles != null
      ? Math.max(0.01, Number(opts.bottles) || 1)
      : calcGasBottles(opts.qty, opts.unit, opts.remark, gasType);
    const loc = String(opts.loc || '').trim() || cfg.loc;
    const person = String(opts.person || '').trim();
    const remark = String(opts.remark || '').trim() || `空瓶换满瓶${bottles}瓶`;
    const dept = String(opts.dept || '').trim();
    const date = normIsoDate(opts.date);
    const code = String(opts.code || '').trim();
    const indo = String(opts.indo || '').trim();

    const items = [
      { code, name: gasType, indo, model: '', unit: '瓶', qty: bottles, loc },
      { code: '', name: '', indo: '', model: remark, unit: '', qty: '', loc: person }
    ];

    return {
      id: opts.id || uid(),
      kind: 'gas',
      gasType,
      dept,
      date,
      person,
      loc,
      bottles,
      remark,
      items,
      printedAt: opts.printedAt || '',
      createdAt: opts.createdAt || Date.now(),
      source: opts.source || 'manual'
    };
  }

  function buildOffbookRecords(opts) {
    const dept = String(opts.dept || '').trim();
    const date = normIsoDate(opts.date);
    const person = String(opts.person || '').trim();
    const rawItems = Array.isArray(opts.items) ? opts.items : [];
    const cleaned = rawItems
      .filter(it => it && (it.name || it.code || it.model || it.qty || it.loc))
      .map(it => ({
        code: String(it.code || '').trim(),
        name: String(it.name || '').trim(),
        indo: String(it.indo || '').trim(),
        model: String(it.model || '').trim(),
        unit: String(it.unit || '').trim(),
        qty: it.qty === '' || it.qty == null ? '' : String(it.qty).trim(),
        loc: String(it.loc || '').trim()
      }));
    if (!cleaned.length) return [];

    // 每张 A4 联单最多 6 行，超出自动分单（若需附领料人行则每单最多 5 行物资 + 1 行领料人，或直接放 6 行）
    const out = [];
    const maxPerSlip = 6;
    for (let i = 0; i < cleaned.length; i += maxPerSlip) {
      const chunk = cleaned.slice(i, i + maxPerSlip).map(x => ({ ...x }));
      if (person && chunk.length < 6 && !chunk.some(it => it.loc === person)) {
        chunk.push({ code: '', name: '', indo: '', model: '', unit: '', qty: '', loc: person });
      }
      out.push({
        id: (i === 0 && opts.id) ? opts.id : uid(),
        kind: 'offbook',
        gasType: '',
        dept,
        date,
        person,
        loc: chunk[0] ? chunk[0].loc : '',
        bottles: 0,
        remark: chunk[0] ? chunk[0].model : '',
        items: chunk,
        printedAt: opts.printedAt || '',
        createdAt: opts.createdAt || Date.now(),
        source: opts.source || 'manual'
      });
    }
    return out;
  }

  function persistState() {
    WB.Store.save(MOD_ID, {
      activeTab: state.activeTab,
      records: state.records.slice(0, 1000),
      selectedRecordId: state.selectedRecordId,
      filterKind: state.filterKind,
      filterDateStart: state.filterDateStart,
      filterDateEnd: state.filterDateEnd,
      gasForm: state.gasForm,
      offForm: state.offForm
    });
  }

  async function hydrateState() {
    if (state._hydrated) return;
    const saved = await WB.Store.load(MOD_ID);
    if (saved && typeof saved === 'object') {
      if (Array.isArray(saved.records)) state.records = saved.records;
      if (saved.activeTab === 'gas' || saved.activeTab === 'offbook') state.activeTab = saved.activeTab;
      if (saved.selectedRecordId) state.selectedRecordId = saved.selectedRecordId;
      if (saved.filterKind) state.filterKind = saved.filterKind;
      if (typeof saved.filterDateStart === 'string') state.filterDateStart = saved.filterDateStart;
      if (typeof saved.filterDateEnd === 'string') state.filterDateEnd = saved.filterDateEnd;
      if (saved.gasForm && typeof saved.gasForm === 'object') state.gasForm = { ...state.gasForm, ...saved.gasForm };
      if (saved.offForm && typeof saved.offForm === 'object') {
        state.offForm = {
          ...state.offForm,
          ...saved.offForm,
          items: Array.isArray(saved.offForm.items) && saved.offForm.items.length
            ? saved.offForm.items
            : [makeBlankOffRow(), makeBlankOffRow(), makeBlankOffRow()]
        };
      }
    }
    state._hydrated = true;
    consumeInboxIfAny(true);
  }

  function consumeInboxIfAny(silent = false) {
    try {
      const raw = localStorage.getItem(INBOX_KEY);
      if (!raw) return 0;
      localStorage.removeItem(INBOX_KEY);
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.length) {
        return ingestIncomingItems(arr, silent);
      }
    } catch (_) {}
    return 0;
  }

  /** 同时接收 HJF 推送的「气体」与「不在帐」条目 */
  function ingestIncomingItems(items, silent = false) {
    if (!Array.isArray(items) || !items.length) return 0;
    const gasItems = [];
    const offItems = [];
    for (const it of items) {
      if (!it) continue;
      if (it.kind === 'offbook') offItems.push(it);
      else gasItems.push(it);
    }

    const newRecs = [];
    for (const g of gasItems) {
      newRecs.push(buildGasRecord({
        gasType: g.gasType || g.name,
        dept: g.dept,
        date: g.date,
        person: g.person,
        bottles: g.bottles,
        qty: g.qty,
        unit: g.unit,
        loc: g.loc,
        remark: g.remark,
        code: g.code || '',
        indo: g.indo || '',
        source: g.source || 'hjf'
      }));
    }

    // 不在帐按「部门 + 领料人 + 日期」自动合并成联单（每 6 行自动分单）
    if (offItems.length) {
      const groups = new Map();
      for (const o of offItems) {
        const key = `${String(o.dept || '').trim()}||${String(o.person || '').trim()}||${normIsoDate(o.date)}`;
        if (!groups.has(key)) {
          groups.set(key, { dept: o.dept || '', person: o.person || '', date: normIsoDate(o.date), source: o.source || 'hjf', items: [] });
        }
        groups.get(key).items.push({
          code: o.code || '',
          name: o.name || '',
          indo: o.indo || '',
          model: o.model || o.remark || '',
          unit: o.unit || '',
          qty: o.qty ?? '',
          loc: o.loc || ''
        });
      }
      for (const grp of groups.values()) {
        const built = buildOffbookRecords(grp);
        newRecs.push(...built);
      }
    }

    if (newRecs.length) {
      for (let i = newRecs.length - 1; i >= 0; i--) {
        state.records.unshift(newRecs[i]);
      }
      state.activeTab = gasItems.length ? 'gas' : 'offbook';
      state.selectedRecordId = newRecs[0].id;
      state.checkedIds = newRecs.map(r => r.id);
      persistState();
      if (!silent) {
        const gasSlipCnt = newRecs.filter(r => r.kind === 'gas').length;
        const offSlipCnt = newRecs.filter(r => r.kind === 'offbook').length;
        const parts = [];
        if (gasSlipCnt) parts.push(`气体 ${gasSlipCnt} 张`);
        if (offSlipCnt) parts.push(`不在帐 ${offSlipCnt} 张`);
        U.toast(`✅ 已自动导入 ${parts.join(' + ')} 领用单，可直接预览/打印/导出`, 'success');
      }
      if (activeRoot && activeRoot.isConnected) renderModule(activeRoot);
    }
    return newRecs.length;
  }

  function getActivePreviewRecord() {
    if (state.selectedRecordId) {
      const found = state.records.find(r => r.id === state.selectedRecordId);
      if (found) return found;
    }
    if (state.activeTab === 'gas') {
      const f = state.gasForm;
      const bottles = f.inputUnit === '升'
        ? Math.max(1, Math.round((Number(f.inputQty) || 0) / 40))
        : (Number(f.inputQty) || 1);
      return buildGasRecord({
        id: '__preview__',
        gasType: f.gasType,
        dept: f.dept,
        date: f.date,
        person: f.person,
        bottles,
        loc: f.loc,
        remark: f.remark || `空瓶换满瓶${bottles}瓶`,
        code: f.code,
        indo: f.indo
      });
    }
    const built = buildOffbookRecords({
      id: '__preview__',
      dept: state.offForm.dept,
      date: state.offForm.date,
      person: state.offForm.person,
      items: state.offForm.items
    });
    return built[0] || {
      id: '__preview__',
      kind: 'offbook',
      dept: state.offForm.dept,
      date: state.offForm.date,
      person: state.offForm.person,
      items: []
    };
  }

  function getFilteredRecords() {
    const q = (state.filterQuery || '').trim().toLowerCase();
    const ds = (state.filterDateStart || '').trim();
    const de = (state.filterDateEnd || '').trim();
    return state.records.filter(r => {
      if (state.filterKind !== 'all' && r.kind !== state.filterKind) return false;
      const rd = normIsoDate(r.date);
      if (ds && rd < ds) return false;
      if (de && rd > de) return false;
      if (!q) return true;
      const hay = `${r.dept} ${r.date} ${r.person} ${r.gasType} ${r.loc} ${r.remark} ${(r.items || []).map(x => `${x.code} ${x.name} ${x.model} ${x.loc}`).join(' ')}`.toLowerCase();
      return hay.includes(q);
    });
  }

  function renderSingleSlipHtml(rec) {
    const rows = Array.isArray(rec.items) ? rec.items.slice(0, 6) : [];
    const totalRows = Math.max(6, rows.length);
    const bodyTrs = [];
    for (let i = 0; i < totalRows; i++) {
      const r = rows[i] || {};
      bodyTrs.push(`
        <tr>
          <td class="gb-c">${i + 1}</td>
          <td class="gb-c">${esc(r.code || '')}</td>
          <td class="gb-c">${esc(r.name || '')}</td>
          <td class="gb-c">${esc(r.indo || '')}</td>
          <td class="gb-l">${esc(r.model || '')}</td>
          <td class="gb-c">${esc(r.unit || '')}</td>
          <td class="gb-c">${esc(r.qty ?? '')}</td>
          <td class="gb-c">${esc(r.loc || '')}</td>
        </tr>
      `);
    }
    return `
      <div class="gb-slip">
        <div class="gb-top-box">
          <div class="gb-logo-wrap"><img src="${getHjfLogoSrc()}" alt="HJF" class="gb-logo-img"/></div>
          <div class="gb-title">物资领用单Equipment (Materials) Borrow List</div>
        </div>
        <div class="gb-meta-bar">
          <span>领料部门Borrowin：<b>${esc(rec.dept || '')}</b></span>
          <span style="margin-left:28px;">日期Date：<b>${esc(fmtDotDate(rec.date))}</b></span>
        </div>
        <table class="gb-tbl">
          <colgroup>
            <col style="width:5.5%"/>
            <col style="width:11%"/>
            <col style="width:13.5%"/>
            <col style="width:17%"/>
            <col style="width:24%"/>
            <col style="width:7%"/>
            <col style="width:7.5%"/>
            <col style="width:14.5%"/>
          </colgroup>
          <thead>
            <tr>
              <th>序号</th>
              <th>编码</th>
              <th>存货名称<br/>Description</th>
              <th>印尼语Indonesia</th>
              <th>规格型号<br/>Model</th>
              <th>单位</th>
              <th>数量</th>
              <th>存货位置</th>
            </tr>
          </thead>
          <tbody>
            ${bodyTrs.join('')}
          </tbody>
        </table>
        <div class="gb-notes">
          ${NOTE_LINES.map(l => `<div>${esc(l)}</div>`).join('')}
        </div>
        <div class="gb-sign-row">
          <span>仓库员pihak warehouse</span>
          <span>领料人penerima</span>
          <span>仓储领导pimpinan warehouse</span>
        </div>
      </div>
    `;
  }

  function buildPrintStyles() {
    return `
      @page { size: A4 portrait; margin: 9mm 10mm; }
      * { box-sizing: border-box; }
      body { margin: 0; padding: 0; font-family: "SimSun", "Songti SC", "Microsoft YaHei", serif; color: #000; background: #fff; }
      .gb-a4-page { width: 190mm; margin: 0 auto; page-break-after: always; }
      .gb-a4-page:last-child { page-break-after: auto; }
      .gb-slip { width: 100%; margin-bottom: 14mm; }
      .gb-slip:last-child { margin-bottom: 0; }
      .gb-top-box { border: 1px solid #000; border-bottom: none; display: flex; align-items: center; padding: 5px 10px; min-height: 52px; }
      .gb-logo-wrap { flex: 0 0 132px; display: flex; align-items: center; }
      .gb-logo-img { max-width: 126px; max-height: 42px; width: auto; height: auto; display: block; object-fit: contain; }
      .gb-title { flex: 1; text-align: center; font-size: 16px; font-weight: 900; letter-spacing: 0.4px; padding-right: 26px; font-family: "SimHei", "Microsoft YaHei", serif; }
      .gb-meta-bar { border: 1px solid #000; border-bottom: none; padding: 5px 8px; font-size: 11.5px; line-height: 1.4; }
      .gb-tbl { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 11px; }
      .gb-tbl th, .gb-tbl td { border: 1px solid #000; padding: 3px 4px; height: 24px; vertical-align: middle; word-break: break-all; }
      .gb-tbl th { font-weight: 700; text-align: center; line-height: 1.25; background: #fff; }
      .gb-c { text-align: center; }
      .gb-l { text-align: left; }
      .gb-notes { border: 1px solid #000; border-top: none; padding: 6px 8px; font-size: 9.5px; line-height: 1.48; color: #555; }
      .gb-sign-row { display: flex; justify-content: space-between; padding: 6px 42px 0 4px; font-size: 11px; font-weight: 600; }
    `;
  }

  function printRecords(recs) {
    const list = (Array.isArray(recs) ? recs : [recs]).filter(Boolean);
    if (!list.length) {
      U.toast('没有可打印的领用单', 'warn');
      return;
    }
    const pagesHtml = list.map(rec => `
      <div class="gb-a4-page">
        ${renderSingleSlipHtml(rec)}
        ${renderSingleSlipHtml(rec)}
      </div>
    `).join('');

    const win = window.open('', '_blank', 'width=920,height=1050');
    if (!win) {
      U.toast('浏览器拦截了打印窗口，请允许本站弹窗后重试', 'warn');
      return;
    }
    win.document.open();
    win.document.write(`<!doctype html>
      <html lang="zh-CN">
      <head>
        <meta charset="utf-8"/>
        <title>HJF 物资领用单打印 (${list.length}页)</title>
        <style>${buildPrintStyles()}</style>
      </head>
      <body>${pagesHtml}</body>
      </html>`);
    win.document.close();
    win.focus();
    setTimeout(() => { try { win.print(); } catch (_) {} }, 280);

    const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
    let touched = false;
    list.forEach(r => {
      if (r.id && r.id !== '__preview__') {
        const hit = state.records.find(x => x.id === r.id);
        if (hit) { hit.printedAt = nowStr; touched = true; }
      }
    });
    if (touched) {
      persistState();
      if (activeRoot && activeRoot.isConnected) renderModule(activeRoot);
    }
  }

  function writeOneSlipToExcelSheet(ws, rec, startRow, logoImageId) {
    const thin = { style: 'thin', color: { argb: 'FF000000' } };
    const allBorder = { top: thin, left: thin, bottom: thin, right: thin };

    // Row 1: Logo + Title
    const rTitle = startRow;
    ws.mergeCells(rTitle, 1, rTitle, 2);
    ws.mergeCells(rTitle, 3, rTitle, 8);
    ws.getRow(rTitle).height = 42;
    if (logoImageId != null) {
      ws.addImage(logoImageId, {
        tl: { col: 0.12, row: rTitle - 0.88 },
        ext: { width: 122, height: 38 }
      });
    } else {
      const cLogo = ws.getCell(rTitle, 1);
      cLogo.value = 'HJF\nPT. HALMAHERA JAYA FERONIKEL';
      cLogo.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF991B1B' } };
      cLogo.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    }
    const cTitle = ws.getCell(rTitle, 3);
    cTitle.value = '物资领用单Equipment (Materials) Borrow List';
    cTitle.font = { name: 'SimHei', size: 14, bold: true };
    cTitle.alignment = { horizontal: 'center', vertical: 'middle' };
    for (let c = 1; c <= 8; c++) {
      ws.getCell(rTitle, c).border = {
        top: thin,
        left: c === 1 ? thin : undefined,
        right: c === 8 ? thin : undefined,
        bottom: thin
      };
    }

    // Row 2: Dept + Date
    const rMeta = startRow + 1;
    ws.mergeCells(rMeta, 1, rMeta, 8);
    ws.getRow(rMeta).height = 22;
    const cMeta = ws.getCell(rMeta, 1);
    cMeta.value = `领料部门Borrowin: ${rec.dept || ''}     日期Date: ${fmtDotDate(rec.date)}`;
    cMeta.font = { name: 'SimSun', size: 10, bold: true };
    cMeta.alignment = { horizontal: 'left', vertical: 'middle' };
    for (let c = 1; c <= 8; c++) ws.getCell(rMeta, c).border = allBorder;

    // Row 3: Headers
    const rHdr = startRow + 2;
    ws.getRow(rHdr).height = 28;
    const headers = ['序号', '编码', '存货名称\nDescription', '印尼语Indonesia', '规格型号\nModel', '单位', '数量', '存货位置'];
    headers.forEach((h, idx) => {
      const cell = ws.getCell(rHdr, idx + 1);
      cell.value = h;
      cell.font = { name: 'SimSun', size: 10, bold: true };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = allBorder;
    });

    // Rows 4..9: 6 data rows
    const items = Array.isArray(rec.items) ? rec.items.slice(0, 6) : [];
    for (let i = 0; i < 6; i++) {
      const rIdx = startRow + 3 + i;
      ws.getRow(rIdx).height = 20;
      const it = items[i] || {};
      const vals = [i + 1, it.code || '', it.name || '', it.indo || '', it.model || '', it.unit || '', it.qty ?? '', it.loc || ''];
      vals.forEach((v, cIdx) => {
        const cell = ws.getCell(rIdx, cIdx + 1);
        cell.value = v;
        cell.font = { name: 'SimSun', size: 10 };
        cell.alignment = { horizontal: cIdx === 4 ? 'left' : 'center', vertical: 'middle', wrapText: true };
        cell.border = allBorder;
      });
    }

    // Row 10: Notes
    const rNote = startRow + 9;
    ws.mergeCells(rNote, 1, rNote, 8);
    ws.getRow(rNote).height = 54;
    const cNote = ws.getCell(rNote, 1);
    cNote.value = NOTE_LINES.join('\n');
    cNote.font = { name: 'SimSun', size: 8.5, color: { argb: 'FF555555' } };
    cNote.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    for (let c = 1; c <= 8; c++) ws.getCell(rNote, c).border = allBorder;

    // Row 11: Signatures
    const rSign = startRow + 10;
    ws.getRow(rSign).height = 22;
    ws.mergeCells(rSign, 1, rSign, 3);
    ws.mergeCells(rSign, 4, rSign, 5);
    ws.mergeCells(rSign, 6, rSign, 8);
    const s1 = ws.getCell(rSign, 1); s1.value = '仓库员pihak warehouse'; s1.font = { name: 'SimSun', size: 10, bold: true }; s1.alignment = { horizontal: 'left', vertical: 'middle' };
    const s2 = ws.getCell(rSign, 4); s2.value = '领料人penerima'; s2.font = { name: 'SimSun', size: 10, bold: true }; s2.alignment = { horizontal: 'center', vertical: 'middle' };
    const s3 = ws.getCell(rSign, 6); s3.value = '仓储领导pimpinan warehouse'; s3.font = { name: 'SimSun', size: 10, bold: true }; s3.alignment = { horizontal: 'right', vertical: 'middle' };
  }

  /** 导出同版式 A4 上下两联 Excel */
  async function exportRecordsExcel(recs) {
    const list = (Array.isArray(recs) ? recs : [recs]).filter(Boolean);
    if (!list.length) {
      U.toast('没有可导出的领用单', 'warn');
      return;
    }
    if (window.ExcelJS) {
      try {
        const wb = new ExcelJS.Workbook();
        let logoImageId = null;
        if (window.WB_HJF_LOGO_B64) {
          logoImageId = wb.addImage({ base64: window.WB_HJF_LOGO_B64, extension: 'png' });
        }
        const usedNames = new Set();
        list.forEach((rec, idx) => {
          const baseName = `${rec.kind === 'gas' ? (rec.gasType || '气体') : '不在帐'}_${(rec.dept || '领用单').replace(/[\\/?*[\]:]/g, '').slice(0, 12)}_${idx + 1}`;
          let sName = baseName.slice(0, 31);
          let n = 2;
          while (usedNames.has(sName)) { sName = `${baseName.slice(0, 27)}_${n++}`; }
          usedNames.add(sName);

          const ws = wb.addWorksheet(sName, {
            pageSetup: {
              paperSize: 9,
              orientation: 'portrait',
              fitToPage: true,
              fitToWidth: 1,
              fitToHeight: 1,
              margins: { left: 0.35, right: 0.35, top: 0.35, bottom: 0.35, header: 0.1, footer: 0.1 }
            }
          });
          ws.columns = [
            { width: 6 }, { width: 13 }, { width: 15 }, { width: 17 },
            { width: 25 }, { width: 7 }, { width: 8 }, { width: 15 }
          ];
          writeOneSlipToExcelSheet(ws, rec, 1, logoImageId);
          ws.getRow(12).height = 20;
          ws.getRow(13).height = 14;
          writeOneSlipToExcelSheet(ws, rec, 14, logoImageId);
        });

        const buf = await wb.xlsx.writeBuffer();
        const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const a = document.createElement('a');
        const fname = list.length === 1
          ? `HJF物资领用单_${list[0].kind === 'gas' ? list[0].gasType : '不在帐'}_${list[0].dept || '单据'}_${fmtDotDate(list[0].date)}.xlsx`
          : `HJF物资领用单_批量${list.length}张_${todayStr()}.xlsx`;
        a.href = URL.createObjectURL(blob);
        a.download = fname;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        U.toast(`✅ 已导出同版式 Excel（含官方Logo）：${fname}`, 'success');
        return;
      } catch (err) {
        console.warn('[GasBorrow ExcelJS]', err);
      }
    }

    if (window.XLSX) {
      const wb = XLSX.utils.book_new();
      list.forEach((rec, idx) => {
        const rows = [];
        const pushHalf = () => {
          rows.push(['HJF', '', '物资领用单Equipment (Materials) Borrow List', '', '', '', '', '']);
          rows.push([`领料部门Borrowin: ${rec.dept || ''}   日期Date: ${fmtDotDate(rec.date)}`]);
          rows.push(['序号', '编码', '存货名称 Description', '印尼语Indonesia', '规格型号 Model', '单位', '数量', '存货位置']);
          for (let i = 0; i < 6; i++) {
            const it = (rec.items && rec.items[i]) || {};
            rows.push([i + 1, it.code || '', it.name || '', it.indo || '', it.model || '', it.unit || '', it.qty ?? '', it.loc || '']);
          }
          rows.push([NOTE_LINES.join('\n')]);
          rows.push(['仓库员pihak warehouse', '', '', '领料人penerima', '', '仓储领导pimpinan warehouse', '', '']);
        };
        pushHalf();
        rows.push([]);
        pushHalf();
        const ws = XLSX.utils.aoa_to_sheet(rows);
        XLSX.utils.book_append_sheet(wb, ws, `领用单_${idx + 1}`);
      });
      XLSX.writeFile(wb, `HJF物资领用单_${todayStr()}.xlsx`);
      U.toast(`✅ 已导出 Excel（${list.length} 张）`, 'success');
    } else {
      U.toast('Excel 导出组件尚未加载完成，请稍候重试', 'warn');
    }
  }

  /** 按当前筛选时间段导出账单明细 + 汇总统计 Excel */
  async function exportBillingLedgerExcel(recs) {
    const list = Array.isArray(recs) ? recs : [];
    if (!list.length) {
      U.toast('当前时间范围内没有可导出的账单记录', 'warn');
      return;
    }
    const detailRows = [];
    const summaryMap = new Map();

    list.forEach(r => {
      const typeLabel = r.kind === 'gas' ? '气体' : '不在帐';
      const dateStr = normIsoDate(r.date);
      const printLabel = r.printedAt ? '已打印' : '未打印';
      const srcLabel = r.source === 'hjf' ? 'HJF推送' : '手动填单';

      if (r.kind === 'gas') {
        const first = (r.items && r.items[0]) || {};
        const qtyNum = Number(r.bottles || first.qty) || 0;
        const name = r.gasType || first.name || '气体';
        const unit = first.unit || '瓶';
        const loc = r.loc || first.loc || '';
        detailRows.push([
          dateStr, typeLabel, r.dept || '', r.person || '', first.code || '', name,
          first.indo || '', r.remark || '', unit, qtyNum, loc, printLabel, srcLabel
        ]);
        const sk = `${typeLabel}||${r.dept || ''}||${name}||${unit}`;
        const acc = summaryMap.get(sk) || { typeLabel, dept: r.dept || '', name, unit, qty: 0, count: 0 };
        acc.qty += qtyNum;
        acc.count += 1;
        summaryMap.set(sk, acc);
      } else {
        const validItems = (r.items || []).filter(it => it && (it.name || it.code || it.model || it.qty));
        const rowsToPush = validItems.length ? validItems : [{ code: '', name: '', indo: '', model: r.remark || '', unit: '', qty: '', loc: r.loc || '' }];
        rowsToPush.forEach(it => {
          const qtyNum = Number(String(it.qty ?? '').replace(/,/g, '').trim());
          detailRows.push([
            dateStr, typeLabel, r.dept || '', r.person || '', it.code || '', it.name || '',
            it.indo || '', it.model || '', it.unit || '', Number.isFinite(qtyNum) && it.qty !== '' ? qtyNum : (it.qty ?? ''),
            it.loc || '', printLabel, srcLabel
          ]);
          const sk = `${typeLabel}||${r.dept || ''}||${it.name || it.code || '未命名'}||${it.unit || ''}`;
          const acc = summaryMap.get(sk) || { typeLabel, dept: r.dept || '', name: it.name || it.code || '未命名', unit: it.unit || '', qty: 0, count: 0 };
          acc.qty += Number.isFinite(qtyNum) ? qtyNum : 0;
          acc.count += 1;
          summaryMap.set(sk, acc);
        });
      }
    });

    const summaryRows = Array.from(summaryMap.values())
      .sort((a, b) => a.typeLabel.localeCompare(b.typeLabel) || a.dept.localeCompare(b.dept) || a.name.localeCompare(b.name))
      .map(s => [s.typeLabel, s.dept, s.name, s.unit, Math.round(s.qty * 100) / 100, s.count]);

    const rangeTag = (state.filterDateStart || state.filterDateEnd)
      ? `${state.filterDateStart || '起'}_至_${state.filterDateEnd || '今'}`
      : `全部_${todayStr()}`;
    const fname = `气体与不在帐账单记录_${rangeTag}.xlsx`;

    if (window.ExcelJS) {
      try {
        const wb = new ExcelJS.Workbook();
        const thin = { style: 'thin', color: { argb: 'FFCBD5E1' } };
        const border = { top: thin, left: thin, bottom: thin, right: thin };

        const ws1 = wb.addWorksheet('账单明细');
        const h1 = ['日期', '类型', '领料部门', '领料人', '编码', '存货名称', '印尼语', '规格型号/备注', '单位', '数量', '存货位置', '打印状态', '来源'];
        ws1.addRow(h1);
        ws1.getRow(1).eachCell(c => {
          c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
          c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
          c.alignment = { horizontal: 'center', vertical: 'middle' };
          c.border = border;
        });
        ws1.getRow(1).height = 24;
        detailRows.forEach(r => {
          const row = ws1.addRow(r);
          row.eachCell(c => { c.border = border; c.alignment = { vertical: 'middle' }; });
        });
        ws1.columns = [
          { width: 12 }, { width: 9 }, { width: 18 }, { width: 12 }, { width: 15 }, { width: 22 },
          { width: 16 }, { width: 24 }, { width: 8 }, { width: 10 }, { width: 14 }, { width: 10 }, { width: 10 }
        ];

        const ws2 = wb.addWorksheet('汇总统计');
        const h2 = ['类型', '领料部门', '物资名称', '单位', '合计数量', '单据/条数'];
        ws2.addRow(h2);
        ws2.getRow(1).eachCell(c => {
          c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
          c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0369A1' } };
          c.alignment = { horizontal: 'center', vertical: 'middle' };
          c.border = border;
        });
        ws2.getRow(1).height = 24;
        summaryRows.forEach(r => {
          const row = ws2.addRow(r);
          row.eachCell(c => { c.border = border; c.alignment = { vertical: 'middle' }; });
        });
        ws2.columns = [{ width: 10 }, { width: 20 }, { width: 24 }, { width: 10 }, { width: 12 }, { width: 12 }];

        const buf = await wb.xlsx.writeBuffer();
        const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = fname;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        U.toast(`✅ 已导出账单记录（${detailRows.length} 条明细）：${fname}`, 'success');
        return;
      } catch (err) {
        console.warn('[Billing ExcelJS]', err);
      }
    }

    if (window.XLSX) {
      const wb = XLSX.utils.book_new();
      const ws1 = XLSX.utils.aoa_to_sheet([
        ['日期', '类型', '领料部门', '领料人', '编码', '存货名称', '印尼语', '规格型号/备注', '单位', '数量', '存货位置', '打印状态', '来源'],
        ...detailRows
      ]);
      const ws2 = XLSX.utils.aoa_to_sheet([
        ['类型', '领料部门', '物资名称', '单位', '合计数量', '单据/条数'],
        ...summaryRows
      ]);
      XLSX.utils.book_append_sheet(wb, ws1, '账单明细');
      XLSX.utils.book_append_sheet(wb, ws2, '汇总统计');
      XLSX.writeFile(wb, fname);
      U.toast(`✅ 已导出账单记录（${detailRows.length} 条明细）`, 'success');
    }
  }

  /** 处理不在帐 Excel 表格粘贴（支持直接从 Excel/WPS/HJF 复制多行多列自动往下排） */
  function handleOffExcelPaste(e, startRowIdx, startColIdx, root) {
    const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
    if (!text) return;
    const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    while (rawLines.length && !rawLines[rawLines.length - 1].trim()) rawLines.pop();
    const isMulti = rawLines.length > 1 || rawLines[0].includes('\t');
    if (!isMulti) return; // 单个纯文本走默认粘贴

    e.preventDefault();
    let appliedRows = 0;

    rawLines.forEach((line, rOffset) => {
      const cols = line.split('\t').map(v => v.trim());
      if (cols.every(v => !v)) return;
      const targetRowIdx = startRowIdx + rOffset;
      while (state.offForm.items.length <= targetRowIdx) {
        state.offForm.items.push(makeBlankOffRow());
      }
      const targetRow = state.offForm.items[targetRowIdx];

      // 智能识别：若粘贴了 HJF 14 列整行（车间|领料人|仓库|编码|名称|数量|单位|...|备注）
      if (cols.length >= 12 && startColIdx === 0) {
        if (rOffset === 0 && !state.offForm.dept && cols[0]) state.offForm.dept = cols[0];
        if (rOffset === 0 && !state.offForm.person && cols[1]) state.offForm.person = cols[1];
        targetRow.loc = cols[2] || '';
        targetRow.code = cols[3] || '';
        targetRow.name = cols[4] || '';
        targetRow.qty = cols[5] || '';
        targetRow.unit = cols[6] || '';
        targetRow.model = cols[11] || '';
      } else {
        for (let cOffset = 0; cOffset < cols.length; cOffset++) {
          const cIdx = startColIdx + cOffset;
          if (cIdx >= OFF_COLS.length) break;
          targetRow[OFF_COLS[cIdx]] = cols[cOffset];
        }
      }
      appliedRows++;
    });

    if (appliedRows > 0) {
      state.selectedRecordId = '';
      U.toast(`📋 已按 Excel 格式自动向下排入 ${appliedRows} 行（共 ${state.offForm.items.length} 行）`, 'success');
      renderModule(root);
    }
  }

  function renderModule(root) {
    activeRoot = root;
    const previewRec = getActivePreviewRecord();
    const filteredRecords = getFilteredRecords();
    const checkedSet = new Set(state.checkedIds);
    const gasCount = state.records.filter(r => r.kind === 'gas').length;
    const offCount = state.records.filter(r => r.kind === 'offbook').length;
    const filteredGasBottles = filteredRecords.filter(r => r.kind === 'gas').reduce((s, r) => s + (Number(r.bottles) || 0), 0);
    const filteredOffCount = filteredRecords.filter(r => r.kind === 'offbook').length;

    root.innerHTML = `
      <style>
        .gb-wrap { display:flex; flex-direction:column; gap:12px; padding:12px 14px 20px; }
        .gb-top { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; background:var(--card-bg,#fff); border:1px solid var(--border,#e2e8f0); border-radius:12px; padding:10px 14px; }
        .gb-tabs { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
        .gb-tab { border:1px solid #cbd5e1; background:#f8fafc; color:#334155; padding:6px 14px; border-radius:8px; font-weight:700; font-size:13px; cursor:pointer; }
        .gb-tab.active { background:#0f172a; color:#fff; border-color:#0f172a; }
        .gb-main { display:grid; grid-template-columns: minmax(420px, 540px) 1fr; gap:14px; align-items:start; }
        @media (max-width: 1120px) { .gb-main { grid-template-columns: 1fr; } }
        .gb-card { background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:14px; box-shadow:0 1px 3px rgba(15,23,42,.04); }
        .gb-field-grid { display:grid; grid-template-columns:1fr 1fr; gap:10px; margin-bottom:10px; }
        .gb-field label { display:block; font-size:11.5px; font-weight:700; color:#475569; margin-bottom:4px; }
        .gb-field input, .gb-field select { width:100%; height:34px; padding:0 10px; border:1px solid #cbd5e1; border-radius:8px; font-size:13px; background:#fff; color:#0f172a; }
        .gb-preview-stage { background:#e2e8f0; border-radius:10px; padding:14px; overflow:auto; max-height:74vh; display:flex; justify-content:center; }
        .gb-preview-sheet { background:#fff; width:680px; min-width:620px; padding:18px 20px; box-shadow:0 6px 24px rgba(15,23,42,.18); border-radius:4px; color:#000; font-family:"SimSun","Songti SC","Microsoft YaHei",serif; }
        .gb-preview-sheet .gb-slip { margin-bottom:20px; }
        .gb-preview-sheet .gb-slip:last-child { margin-bottom:0; }
        .gb-preview-sheet .gb-top-box { border:1px solid #000; border-bottom:none; display:flex; align-items:center; padding:4px 8px; min-height:46px; }
        .gb-preview-sheet .gb-logo-wrap { flex:0 0 124px; display:flex; align-items:center; }
        .gb-preview-sheet .gb-logo-img { max-width:118px; max-height:38px; width:auto; height:auto; display:block; object-fit:contain; }
        .gb-preview-sheet .gb-title { flex:1; text-align:center; font-size:15px; font-weight:900; padding-right:16px; font-family:"SimHei","Microsoft YaHei",serif; }
        .gb-preview-sheet .gb-meta-bar { border:1px solid #000; border-bottom:none; padding:4px 8px; font-size:11.5px; }
        .gb-preview-sheet .gb-tbl { width:100%; border-collapse:collapse; table-layout:fixed; font-size:11px; }
        .gb-preview-sheet .gb-tbl th, .gb-preview-sheet .gb-tbl td { border:1px solid #000; padding:3px 4px; height:22px; text-align:center; word-break:break-all; }
        .gb-preview-sheet .gb-tbl td.gb-l { text-align:left; }
        .gb-preview-sheet .gb-notes { border:1px solid #000; border-top:none; padding:5px 7px; font-size:9.5px; line-height:1.45; color:#555; }
        .gb-preview-sheet .gb-sign-row { display:flex; justify-content:space-between; padding:5px 30px 0 4px; font-size:11px; font-weight:600; }
        .gb-xl-wrap { border:1px solid #94a3b8; border-radius:6px; overflow:auto; max-height:310px; background:#fff; margin-bottom:10px; }
        .gb-xl-tbl { width:100%; min-width:520px; border-collapse:collapse; font-size:12px; }
        .gb-xl-tbl th { background:#f1f5f9; color:#334155; font-weight:700; border:1px solid #cbd5e1; padding:5px 4px; text-align:center; position:sticky; top:0; z-index:2; user-select:none; }
        .gb-xl-tbl td { border:1px solid #cbd5e1; padding:0; height:28px; background:#fff; }
        .gb-xl-tbl td.gb-xl-rn { background:#f8fafc; color:#64748b; text-align:center; font-size:11px; font-weight:700; width:28px; user-select:none; }
        .gb-xl-tbl td input { width:100%; height:28px; border:none; outline:none; padding:0 5px; font-size:12px; background:transparent; color:#0f172a; }
        .gb-xl-tbl td input:focus { background:#eff6ff; box-shadow:inset 0 0 0 1.5px #2563eb; }
        .gb-rec-table { width:100%; border-collapse:collapse; font-size:12.5px; }
        .gb-rec-table th, .gb-rec-table td { border-bottom:1px solid #e2e8f0; padding:7px 8px; text-align:left; }
        .gb-rec-table th { background:#f8fafc; color:#475569; font-weight:700; position:sticky; top:0; z-index:2; }
        .gb-rec-row { cursor:pointer; }
        .gb-rec-row:hover { background:#f1f5f9; }
        .gb-rec-row.active { background:#eff6ff; }
        .gb-badge { display:inline-block; padding:2px 7px; border-radius:999px; font-size:11px; font-weight:700; }
        .gb-badge-gas { background:#dbeafe; color:#1d4ed8; }
        .gb-badge-off { background:#fef3c7; color:#b45309; }
        .gb-quick-btn { height:28px; padding:0 8px; font-size:11.5px; border:1px solid #cbd5e1; background:#fff; color:#334155; border-radius:6px; cursor:pointer; font-weight:600; }
        .gb-quick-btn:hover { background:#f1f5f9; }
      </style>

      <div class="gb-wrap">
        <div class="gb-top">
          <div class="gb-tabs">
            <button class="gb-tab ${state.activeTab === 'gas' ? 'active' : ''}" id="gb-tab-gas">⛽ 气体领用单 (氧气/二氧化碳)</button>
            <button class="gb-tab ${state.activeTab === 'offbook' ? 'active' : ''}" id="gb-tab-off">📋 不在帐领用单 (Excel表格粘贴)</button>
            <span style="font-size:12px;color:#64748b;margin-left:4px;">账单总计：<b>${state.records.length}</b> 张（气体 ${gasCount} · 不在帐 ${offCount}）</span>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
            <button class="btn btn-primary" id="gb-print-cur">🖨️ 打印当前联单(A4两联)</button>
            <button class="btn" id="gb-exp-cur">📥 导出当前联单 Excel</button>
            <button class="btn" id="gb-print-batch" ${checkedSet.size ? '' : 'disabled'}>🖨️ 批量打印(${checkedSet.size})</button>
            <button class="btn" id="gb-exp-batch" ${checkedSet.size ? '' : 'disabled'}>📥 批量联单 Excel(${checkedSet.size})</button>
          </div>
        </div>

        <div class="gb-main">
          <!-- 左侧：快速填单区 -->
          <div class="gb-card">
            ${state.activeTab === 'gas' ? `
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:6px;flex-wrap:wrap;">
                <div style="font-weight:800;font-size:14px;color:#0f172a;">⛽ 氧气 / 二氧化碳自动换算开单</div>
                <span style="font-size:11px;color:#0369a1;background:#e0f2fe;padding:2px 8px;border-radius:999px;font-weight:700;">40升=1瓶 · 氧气→kps氧气站 · 二氧化碳→P7</span>
              </div>
              <div class="gb-field-grid">
                <div class="gb-field">
                  <label>气体名称</label>
                  <select id="gb-gas-type">
                    ${Object.keys(GAS_DEFAULTS).map(k => `<option value="${k}" ${state.gasForm.gasType === k ? 'selected' : ''}>${k}</option>`).join('')}
                  </select>
                </div>
                <div class="gb-field">
                  <label>存货位置（可微调）</label>
                  <input id="gb-gas-loc" value="${esc(state.gasForm.loc)}" placeholder="kps氧气站 / P7"/>
                </div>
                <div class="gb-field">
                  <label>领料部门 (Borrowin)</label>
                  <input id="gb-gas-dept" value="${esc(state.gasForm.dept)}" placeholder="例如：OST码头 / 电炉一车间"/>
                </div>
                <div class="gb-field">
                  <label>日期 (Date)</label>
                  <input type="date" id="gb-gas-date" value="${esc(normIsoDate(state.gasForm.date))}"/>
                </div>
                <div class="gb-field">
                  <label>领料人（自动填第2行存货位置）</label>
                  <input id="gb-gas-person" value="${esc(state.gasForm.person)}" placeholder="例如：李国胜"/>
                </div>
                <div class="gb-field">
                  <label>数量与单位（选「升」自动÷40转瓶）</label>
                  <div style="display:flex;gap:6px;">
                    <input type="number" step="any" min="0" id="gb-gas-qty" value="${esc(state.gasForm.inputQty)}" style="flex:1;"/>
                    <select id="gb-gas-unit" style="width:76px;">
                      <option value="瓶" ${state.gasForm.inputUnit === '瓶' ? 'selected' : ''}>瓶</option>
                      <option value="升" ${state.gasForm.inputUnit === '升' ? 'selected' : ''}>升</option>
                    </select>
                  </div>
                </div>
              </div>
              <div class="gb-field" style="margin-bottom:12px;">
                <label>规格型号 / 备注（自动生成「空瓶换满瓶X瓶」）</label>
                <input id="gb-gas-remark" value="${esc(state.gasForm.remark)}" placeholder="空瓶换满瓶14瓶"/>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-primary" id="gb-save-gas" style="flex:1;">✅ 生成并记入账单</button>
                <button class="btn" id="gb-save-print-gas">🖨️ 生成并直接打印</button>
              </div>
              <div style="margin-top:10px;padding:8px 10px;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:8px;font-size:11.5px;color:#475569;line-height:1.5;">
                💡 <b>与 HJF 自动联动</b>：在「HJF 出库核算」核算完成后，下方会自动检出<b>气体</b>与<b>不在帐物资</b>，勾选推送即可批量生成联单与账单记录。
              </div>
            ` : `
              <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;gap:6px;flex-wrap:wrap;">
                <div style="font-weight:800;font-size:14px;color:#0f172a;">📋 不在帐物资领用单（Excel 表格面板）</div>
                <div style="display:flex;gap:5px;">
                  <button class="btn" id="gb-off-addrow" style="padding:3px 9px;font-size:12px;">+ 加一行</button>
                  <button class="btn" id="gb-off-clear" style="padding:3px 9px;font-size:12px;color:#e11d48;">清空表</button>
                </div>
              </div>
              <div class="gb-field-grid">
                <div class="gb-field">
                  <label>领料部门 (Borrowin)</label>
                  <input id="gb-off-dept" value="${esc(state.offForm.dept)}" placeholder="输入领料部门"/>
                </div>
                <div class="gb-field">
                  <label>日期 (Date)</label>
                  <input type="date" id="gb-off-date" value="${esc(normIsoDate(state.offForm.date))}"/>
                </div>
                <div class="gb-field" style="grid-column:1 / -1;">
                  <label>领料人（选填，自动补入存货位置）</label>
                  <input id="gb-off-person" value="${esc(state.offForm.person)}" placeholder="例如：张三"/>
                </div>
              </div>
              <div style="font-size:11.5px;color:#0369a1;background:#f0f9ff;border:1px solid #bae6fd;border-radius:6px;padding:5px 8px;margin-bottom:8px;">
                📌 <b>Excel 粘贴直通</b>：点击任意单元格按 <code>Ctrl+V</code> 直接粘贴 Excel / HJF 多行数据，自动向下扩行排布（超 6 行自动分页生成多张联单）。
              </div>
              <div class="gb-xl-wrap">
                <table class="gb-xl-tbl">
                  <thead>
                    <tr>
                      <th style="width:28px;">#</th>
                      <th style="width:74px;">编码</th>
                      <th style="min-width:96px;">存货名称</th>
                      <th style="width:66px;">印尼语</th>
                      <th style="min-width:96px;">规格/备注</th>
                      <th style="width:46px;">单位</th>
                      <th style="width:54px;">数量</th>
                      <th style="width:74px;">位置</th>
                      <th style="width:24px;"></th>
                    </tr>
                  </thead>
                  <tbody>
                    ${state.offForm.items.map((it, idx) => `
                      <tr>
                        <td class="gb-xl-rn">${idx + 1}</td>
                        ${OFF_COLS.map((ck, cIdx) => `
                          <td><input data-off-idx="${idx}" data-off-col="${cIdx}" data-off-k="${ck}" value="${esc(it[ck] ?? '')}" /></td>
                        `).join('')}
                        <td style="text-align:center;"><button type="button" data-off-del="${idx}" style="border:none;background:none;color:#e11d48;cursor:pointer;font-weight:700;width:100%;height:26px;">×</button></td>
                      </tr>
                    `).join('')}
                  </tbody>
                </table>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-primary" id="gb-save-off" style="flex:1;">✅ 生成不在帐领用单并记入账单</button>
                <button class="btn" id="gb-save-print-off">🖨️ 生成并直接打印</button>
              </div>
            `}
          </div>

          <!-- 右侧：1:1 A4 上下两联实时预览 -->
          <div class="gb-card" style="padding:10px 12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <div style="font-weight:800;font-size:13px;color:#0f172a;">
                👁️ A4 上下两联实时预览 ${previewRec.id === '__preview__' ? '<span style="color:#64748b;font-weight:500;">(草稿预览)</span>' : `<span style="color:#059669;font-weight:600;">(已保存记录 · ${esc(previewRec.dept || '未填部门')})</span>`}
              </div>
              ${previewRec.id !== '__preview__' ? `<button class="btn" id="gb-new-draft" style="padding:3px 9px;font-size:11.5px;">+ 切回新建草稿</button>` : ''}
            </div>
            <div class="gb-preview-stage">
              <div class="gb-preview-sheet">
                ${renderSingleSlipHtml(previewRec)}
                ${renderSingleSlipHtml(previewRec)}
              </div>
            </div>
          </div>
        </div>

        <!-- 底部：云端账单记录 + 自由时间导出 -->
        <div class="gb-card">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;">
              <span style="font-weight:800;font-size:14px;color:#0f172a;">🗂️ 账单记录（云端 D1 实时同步）</span>
              <select id="gb-filter-kind" style="height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 8px;font-size:12px;">
                <option value="all" ${state.filterKind === 'all' ? 'selected' : ''}>全部类型 (${state.records.length})</option>
                <option value="gas" ${state.filterKind === 'gas' ? 'selected' : ''}>仅气体 (${gasCount})</option>
                <option value="offbook" ${state.filterKind === 'offbook' ? 'selected' : ''}>仅不在帐 (${offCount})</option>
              </select>
              <span style="font-size:12px;color:#64748b;margin-left:4px;">时间：</span>
              <input type="date" id="gb-date-start" value="${esc(state.filterDateStart)}" style="height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 6px;font-size:12px;"/>
              <span style="color:#94a3b8;">~</span>
              <input type="date" id="gb-date-end" value="${esc(state.filterDateEnd)}" style="height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 6px;font-size:12px;"/>
              <button class="gb-quick-btn" id="gb-q-today">今天</button>
              <button class="gb-quick-btn" id="gb-q-7d">近7天</button>
              <button class="gb-quick-btn" id="gb-q-month">本月</button>
              <button class="gb-quick-btn" id="gb-q-all">全部</button>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
              <input id="gb-filter-q" value="${esc(state.filterQuery)}" placeholder="搜索部门/领料人/物资..." style="height:28px;width:170px;border:1px solid #cbd5e1;border-radius:6px;padding:0 8px;font-size:12px;"/>
              <button class="btn btn-primary" id="gb-exp-billing" style="height:28px;padding:0 10px;font-size:12px;">📊 导出账单明细 Excel (${filteredRecords.length}单)</button>
              <button class="btn" id="gb-del-checked" ${checkedSet.size ? '' : 'disabled'} style="height:28px;padding:0 8px;font-size:12px;color:#e11d48;">🗑️ 删选中(${checkedSet.size})</button>
            </div>
          </div>

          <div style="font-size:12px;color:#475569;margin-bottom:8px;display:flex;gap:14px;flex-wrap:wrap;">
            <span>当前筛选：<b>${filteredRecords.length}</b> 张账单</span>
            <span>气体合计：<b>${filteredGasBottles}</b> 瓶</span>
            <span>不在帐单据：<b>${filteredOffCount}</b> 张</span>
            ${(state.filterDateStart || state.filterDateEnd) ? `<span style="color:#0369a1;">日期范围：<b>${state.filterDateStart || '不限'} ~ ${state.filterDateEnd || '不限'}</b></span>` : ''}
          </div>

          <div style="max-height:320px;overflow:auto;border:1px solid #e2e8f0;border-radius:8px;">
            <table class="gb-rec-table">
              <thead>
                <tr>
                  <th style="width:32px;text-align:center;"><input type="checkbox" id="gb-chk-all" ${filteredRecords.length && filteredRecords.every(r => checkedSet.has(r.id)) ? 'checked' : ''}/></th>
                  <th style="width:76px;">类型</th>
                  <th style="width:94px;">日期</th>
                  <th>领料部门</th>
                  <th>物资与数量</th>
                  <th style="width:96px;">存货位置</th>
                  <th style="width:82px;">领料人</th>
                  <th>备注</th>
                  <th style="width:76px;">打印</th>
                  <th style="width:136px;text-align:right;">操作</th>
                </tr>
              </thead>
              <tbody>
                ${filteredRecords.length === 0 ? `
                  <tr><td colspan="10" style="text-align:center;color:#94a3b8;padding:24px;">当前筛选条件下暂无账单记录。可在上方填单，或在 HJF 出库核算中勾选气体/不在帐一键推送至此。</td></tr>
                ` : filteredRecords.map(r => {
                  const first = (r.items && r.items[0]) || {};
                  const validOffCnt = (r.items || []).filter(x => x && (x.name || x.code)).length;
                  const summary = r.kind === 'gas'
                    ? `${r.gasType || first.name} × ${r.bottles || first.qty} 瓶`
                    : `${first.name || first.code || '未填物资'}${validOffCnt > 1 ? ` 等${validOffCnt}项` : (first.qty ? ` × ${first.qty}${first.unit || ''}` : '')}`;
                  return `
                    <tr class="gb-rec-row ${state.selectedRecordId === r.id ? 'active' : ''}" data-rec-id="${r.id}">
                      <td style="text-align:center;" onclick="event.stopPropagation();"><input type="checkbox" class="gb-rec-chk" data-chk-id="${r.id}" ${checkedSet.has(r.id) ? 'checked' : ''}/></td>
                      <td><span class="gb-badge ${r.kind === 'gas' ? 'gb-badge-gas' : 'gb-badge-off'}">${r.kind === 'gas' ? '⛽ 气体' : '📋 不在帐'}</span></td>
                      <td>${esc(fmtDotDate(r.date))}</td>
                      <td><b>${esc(r.dept || '-')}</b></td>
                      <td>${esc(summary)}</td>
                      <td>${esc(r.loc || first.loc || '-')}</td>
                      <td>${esc(r.person || '-')}</td>
                      <td style="color:#475569;">${esc(r.remark || '')}</td>
                      <td>${r.printedAt ? `<span style="color:#059669;font-weight:700;">已打</span>` : `<span style="color:#94a3b8;">未打</span>`}</td>
                      <td style="text-align:right;white-space:nowrap;" onclick="event.stopPropagation();">
                        <button class="btn" data-act-print="${r.id}" style="padding:2px 7px;font-size:11.5px;">🖨️</button>
                        <button class="btn" data-act-exp="${r.id}" style="padding:2px 7px;font-size:11.5px;">📥</button>
                        <button class="btn" data-act-del="${r.id}" style="padding:2px 7px;font-size:11.5px;color:#e11d48;">🗑️</button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      </div>
    `;

    // 绑定事件
    root.querySelector('#gb-tab-gas').onclick = () => { state.activeTab = 'gas'; state.selectedRecordId = ''; renderModule(root); };
    root.querySelector('#gb-tab-off').onclick = () => { state.activeTab = 'offbook'; state.selectedRecordId = ''; renderModule(root); };
    const newDraftBtn = root.querySelector('#gb-new-draft');
    if (newDraftBtn) newDraftBtn.onclick = () => { state.selectedRecordId = ''; renderModule(root); };

    root.querySelector('#gb-print-cur').onclick = () => printRecords([getActivePreviewRecord()]);
    root.querySelector('#gb-exp-cur').onclick = () => exportRecordsExcel([getActivePreviewRecord()]);
    root.querySelector('#gb-print-batch').onclick = () => printRecords(state.records.filter(r => checkedSet.has(r.id)));
    root.querySelector('#gb-exp-batch').onclick = () => exportRecordsExcel(state.records.filter(r => checkedSet.has(r.id)));
    root.querySelector('#gb-exp-billing').onclick = () => exportBillingLedgerExcel(filteredRecords);

    if (state.activeTab === 'gas') {
      const syncGasPreview = () => {
        state.selectedRecordId = '';
        const previewEl = root.querySelector('.gb-preview-sheet');
        if (previewEl) {
          const rec = getActivePreviewRecord();
          previewEl.innerHTML = renderSingleSlipHtml(rec) + renderSingleSlipHtml(rec);
        }
      };
      const gasTypeEl = root.querySelector('#gb-gas-type');
      const locEl = root.querySelector('#gb-gas-loc');
      const qtyEl = root.querySelector('#gb-gas-qty');
      const unitEl = root.querySelector('#gb-gas-unit');
      const remarkEl = root.querySelector('#gb-gas-remark');
      const deptEl = root.querySelector('#gb-gas-dept');
      const dateEl = root.querySelector('#gb-gas-date');
      const personEl = root.querySelector('#gb-gas-person');

      const updateAutoRemark = () => {
        const bottles = state.gasForm.inputUnit === '升'
          ? Math.max(1, Math.round((Number(state.gasForm.inputQty) || 0) / 40))
          : (Number(state.gasForm.inputQty) || 1);
        state.gasForm.remark = `空瓶换满瓶${bottles}瓶`;
        if (remarkEl) remarkEl.value = state.gasForm.remark;
      };

      gasTypeEl.onchange = () => {
        state.gasForm.gasType = gasTypeEl.value;
        const cfg = GAS_DEFAULTS[state.gasForm.gasType];
        if (cfg) { state.gasForm.loc = cfg.loc; locEl.value = cfg.loc; }
        syncGasPreview();
      };
      locEl.oninput = () => { state.gasForm.loc = locEl.value; syncGasPreview(); };
      deptEl.oninput = () => { state.gasForm.dept = deptEl.value; syncGasPreview(); };
      dateEl.onchange = () => { state.gasForm.date = dateEl.value; syncGasPreview(); };
      personEl.oninput = () => { state.gasForm.person = personEl.value; syncGasPreview(); };
      qtyEl.oninput = () => { state.gasForm.inputQty = qtyEl.value; updateAutoRemark(); syncGasPreview(); };
      unitEl.onchange = () => { state.gasForm.inputUnit = unitEl.value; updateAutoRemark(); syncGasPreview(); };
      remarkEl.oninput = () => { state.gasForm.remark = remarkEl.value; syncGasPreview(); };

      const saveGas = (andPrint) => {
        const f = state.gasForm;
        const bottles = f.inputUnit === '升'
          ? Math.max(1, Math.round((Number(f.inputQty) || 0) / 40))
          : (Number(f.inputQty) || 1);
        const rec = buildGasRecord({
          gasType: f.gasType,
          dept: f.dept,
          date: f.date,
          person: f.person,
          bottles,
          loc: f.loc,
          remark: f.remark || `空瓶换满瓶${bottles}瓶`,
          source: 'manual'
        });
        state.records.unshift(rec);
        state.selectedRecordId = rec.id;
        persistState();
        U.toast(`✅ 已生成 ${rec.gasType} 领用单（${rec.bottles} 瓶）并记入账单`, 'success');
        renderModule(root);
        if (andPrint) printRecords([rec]);
      };
      root.querySelector('#gb-save-gas').onclick = () => saveGas(false);
      root.querySelector('#gb-save-print-gas').onclick = () => saveGas(true);
    } else {
      const syncOffPreview = () => {
        state.selectedRecordId = '';
        const previewEl = root.querySelector('.gb-preview-sheet');
        if (previewEl) {
          const rec = getActivePreviewRecord();
          previewEl.innerHTML = renderSingleSlipHtml(rec) + renderSingleSlipHtml(rec);
        }
      };
      root.querySelector('#gb-off-dept').oninput = e => { state.offForm.dept = e.target.value; syncOffPreview(); };
      root.querySelector('#gb-off-date').onchange = e => { state.offForm.date = e.target.value; syncOffPreview(); };
      root.querySelector('#gb-off-person').oninput = e => { state.offForm.person = e.target.value; syncOffPreview(); };
      root.querySelector('#gb-off-addrow').onclick = () => {
        state.offForm.items.push(makeBlankOffRow());
        renderModule(root);
      };
      root.querySelector('#gb-off-clear').onclick = () => {
        state.offForm.items = [makeBlankOffRow(), makeBlankOffRow(), makeBlankOffRow()];
        state.selectedRecordId = '';
        renderModule(root);
      };
      root.querySelectorAll('[data-off-idx]').forEach(inp => {
        const rIdx = Number(inp.dataset.offIdx);
        const cIdx = Number(inp.dataset.offCol);
        const k = inp.dataset.offK;
        inp.oninput = () => {
          if (state.offForm.items[rIdx]) state.offForm.items[rIdx][k] = inp.value;
          syncOffPreview();
        };
        inp.addEventListener('paste', ev => handleOffExcelPaste(ev, rIdx, cIdx, root));
        inp.addEventListener('keydown', ev => {
          if (ev.key === 'Enter' || ev.key === 'ArrowDown') {
            ev.preventDefault();
            if (rIdx + 1 >= state.offForm.items.length) {
              state.offForm.items.push(makeBlankOffRow());
              renderModule(root);
              const next = root.querySelector(`input[data-off-idx="${rIdx + 1}"][data-off-col="${cIdx}"]`);
              if (next) next.focus();
            } else {
              const next = root.querySelector(`input[data-off-idx="${rIdx + 1}"][data-off-col="${cIdx}"]`);
              if (next) next.focus();
            }
          } else if (ev.key === 'ArrowUp' && rIdx > 0) {
            ev.preventDefault();
            const prev = root.querySelector(`input[data-off-idx="${rIdx - 1}"][data-off-col="${cIdx}"]`);
            if (prev) prev.focus();
          }
        });
      });
      root.querySelectorAll('[data-off-del]').forEach(btn => {
        btn.onclick = () => {
          const idx = Number(btn.dataset.offDel);
          state.offForm.items.splice(idx, 1);
          if (!state.offForm.items.length) state.offForm.items.push(makeBlankOffRow());
          renderModule(root);
        };
      });
      const saveOff = (andPrint) => {
        const recs = buildOffbookRecords({
          dept: state.offForm.dept,
          date: state.offForm.date,
          person: state.offForm.person,
          items: state.offForm.items,
          source: 'manual'
        });
        if (!recs.length) return U.toast('请至少填写或粘贴一行物资', 'warn');
        for (let i = recs.length - 1; i >= 0; i--) state.records.unshift(recs[i]);
        state.selectedRecordId = recs[0].id;
        persistState();
        U.toast(`✅ 已生成 ${recs.length} 张不在帐领用单并记入账单`, 'success');
        renderModule(root);
        if (andPrint) printRecords(recs);
      };
      root.querySelector('#gb-save-off').onclick = () => saveOff(false);
      root.querySelector('#gb-save-print-off').onclick = () => saveOff(true);
    }

    // 账单筛选与快捷时间段
    root.querySelector('#gb-filter-kind').onchange = e => { state.filterKind = e.target.value; renderModule(root); };
    root.querySelector('#gb-date-start').onchange = e => { state.filterDateStart = e.target.value; renderModule(root); };
    root.querySelector('#gb-date-end').onchange = e => { state.filterDateEnd = e.target.value; renderModule(root); };
    root.querySelector('#gb-q-today').onclick = () => { state.filterDateStart = todayStr(); state.filterDateEnd = todayStr(); renderModule(root); };
    root.querySelector('#gb-q-7d').onclick = () => { state.filterDateStart = offsetDaysStr(-6); state.filterDateEnd = todayStr(); renderModule(root); };
    root.querySelector('#gb-q-month').onclick = () => { state.filterDateStart = monthStartStr(); state.filterDateEnd = todayStr(); renderModule(root); };
    root.querySelector('#gb-q-all').onclick = () => { state.filterDateStart = ''; state.filterDateEnd = ''; renderModule(root); };
    root.querySelector('#gb-filter-q').oninput = e => { state.filterQuery = e.target.value; renderModule(root); };

    const chkAll = root.querySelector('#gb-chk-all');
    if (chkAll) {
      chkAll.onchange = () => {
        if (chkAll.checked) {
          state.checkedIds = Array.from(new Set([...state.checkedIds, ...filteredRecords.map(r => r.id)]));
        } else {
          const rm = new Set(filteredRecords.map(r => r.id));
          state.checkedIds = state.checkedIds.filter(id => !rm.has(id));
        }
        renderModule(root);
      };
    }
    root.querySelectorAll('.gb-rec-chk').forEach(cb => {
      cb.onchange = () => {
        const id = cb.dataset.chkId;
        if (cb.checked) state.checkedIds = Array.from(new Set([...state.checkedIds, id]));
        else state.checkedIds = state.checkedIds.filter(x => x !== id);
        renderModule(root);
      };
    });
    root.querySelectorAll('.gb-rec-row').forEach(tr => {
      tr.onclick = () => {
        state.selectedRecordId = tr.dataset.recId;
        renderModule(root);
      };
    });
    root.querySelectorAll('[data-act-print]').forEach(btn => {
      btn.onclick = () => {
        const rec = state.records.find(r => r.id === btn.dataset.actPrint);
        if (rec) printRecords([rec]);
      };
    });
    root.querySelectorAll('[data-act-exp]').forEach(btn => {
      btn.onclick = () => {
        const rec = state.records.find(r => r.id === btn.dataset.actExp);
        if (rec) exportRecordsExcel([rec]);
      };
    });
    root.querySelectorAll('[data-act-del]').forEach(btn => {
      btn.onclick = () => {
        const id = btn.dataset.actDel;
        state.records = state.records.filter(r => r.id !== id);
        state.checkedIds = state.checkedIds.filter(x => x !== id);
        if (state.selectedRecordId === id) state.selectedRecordId = '';
        persistState();
        renderModule(root);
      };
    });
    root.querySelector('#gb-del-checked').onclick = () => {
      if (!checkedSet.size) return;
      if (!confirm(`确定删除选中的 ${checkedSet.size} 条账单记录吗？`)) return;
      state.records = state.records.filter(r => !checkedSet.has(r.id));
      state.checkedIds = [];
      if (checkedSet.has(state.selectedRecordId)) state.selectedRecordId = '';
      persistState();
      renderModule(root);
    };
  }

  WB.register({
    id: MOD_ID,
    title: '气体/不在帐领用单',
    icon: '⛽',
    desc: '氧气/二氧化碳自动换算(瓶) + 不在帐Excel粘贴开单 + 账单记录时间段导出',
    async mount(container) {
      await hydrateState();
      consumeInboxIfAny(false);
      renderModule(container);
    },
    async receiveGasItems(items) {
      await hydrateState();
      ingestIncomingItems(items, false);
    }
  });
})();
