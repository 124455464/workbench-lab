/**
 * 模块：气体/不在帐领用单自动生成 & 统一 12 列总账（HJF 物资领用单 A4 上下两联模板）
 * 核心规则：
 * 1. 只要打印（单张打印 / 批量打印 / 草稿直接打印）即自动记入统一总账（防重不重复记账）。
 * 2. 统一 12 列总账格式（1:1 对齐财务/仓储总账）：
 *    日期 | 编码 | 名称 | 印尼语 | 型号 | 单位 | 数量 | 领料人 | 货位 | (空列:额外备注1) | (空列:额外备注2) | 备注
 *    - 气体与不在帐共用一张总账；严格按「日期升序 -> 同日内气体组(新加往下排) -> 同日内不在帐组(新加往下排)」自动排序。
 *    - 第 10、11 列空表头仅不在帐使用（额外备注/特殊说明），气体自动留空。
 * 3. 支持自由选择日期区间（今天/近7天/本月/自定义）筛选、一键复制 12 列总账、或导出 12 列总账 Excel (.xlsx)。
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

  // 不在帐 Excel 面板 9 列（含 额外备注1 / 额外备注2 / 备注）
  const OFF_COLS = ['code', 'name', 'indo', 'model', 'unit', 'qty', 'loc', 'extra1', 'extra2', 'remark'];

  function getHjfLogoSrc() {
    if (typeof window !== 'undefined' && window.WB_HJF_LOGO_B64) {
      return 'data:image/png;base64,' + window.WB_HJF_LOGO_B64;
    }
    return './vendor/hjf_logo.png';
  }

  function makeBlankOffRow() {
    return { code: '', name: '', indo: '', model: '', unit: '', qty: '', loc: '', extra1: '', extra2: '', remark: '' };
  }

  let state = {
    activeTab: 'gas', // 'gas' | 'offbook'
    bottomTab: 'ledger', // 'ledger' (已打印总账) | 'queue' (待打印队列)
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

  function fmtCnDate(dStr) {
    const iso = normIsoDate(dStr);
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return iso;
    return `${m[1]}年${Number(m[2])}月${Number(m[3])}日`;
  }

  function normIsoDate(dStr) {
    const s = String(dStr || '').trim();
    const m = s.match(/(\d{4})[.\-\/年](\d{1,2})[.\-\/月](\d{1,2})/);
    if (!m) return todayStr();
    return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
  }

  function uid() {
    return 'gb_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function esc(s) {
    return U.escHtml ? U.escHtml(String(s ?? '')) : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function combineDeptPerson(dept, person) {
    const d = String(dept || '').trim();
    const p = String(person || '').trim();
    if (d && p) {
      if (p.includes(d)) return p;
      return `${d} ${p}`;
    }
    return p || d;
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
      { code, name: gasType, indo, model: '', unit: '瓶', qty: bottles, loc, extra1: '', extra2: '', remark },
      { code: '', name: '', indo: '', model: remark, unit: '', qty: '', loc: person, extra1: '', extra2: '', remark: '', _isGasNoteRow: true }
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
      inLedger: Boolean(opts.inLedger),
      printedAt: opts.printedAt || '',
      createdAt: opts.createdAt || Date.now(),
      ledgerSeq: opts.ledgerSeq || Date.now(),
      source: opts.source || 'manual'
    };
  }

  function buildOffbookRecords(opts) {
    const dept = String(opts.dept || '').trim();
    const date = normIsoDate(opts.date);
    const person = String(opts.person || '').trim();
    const rawItems = Array.isArray(opts.items) ? opts.items : [];
    const cleaned = rawItems
      .filter(it => it && (it.name || it.code || it.model || it.qty || it.loc || it.remark))
      .map(it => ({
        code: String(it.code || '').trim(),
        name: String(it.name || '').trim(),
        indo: String(it.indo || '').trim(),
        model: String(it.model || '').trim(),
        unit: String(it.unit || '').trim(),
        qty: it.qty === '' || it.qty == null ? '' : String(it.qty).trim(),
        loc: String(it.loc || '').trim(),
        extra1: String(it.extra1 || '').trim(),
        extra2: String(it.extra2 || '').trim(),
        remark: String(it.remark || '').trim()
      }));
    if (!cleaned.length) return [];

    const out = [];
    const maxPerSlip = 6;
    const baseTs = opts.createdAt || Date.now();
    for (let i = 0; i < cleaned.length; i += maxPerSlip) {
      const chunk = cleaned.slice(i, i + maxPerSlip).map(x => ({ ...x }));
      if (person && chunk.length < 6 && !chunk.some(it => it.loc === person)) {
        chunk.push({ code: '', name: '', indo: '', model: '', unit: '', qty: '', loc: person, extra1: '', extra2: '', remark: '', _isPersonRow: true });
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
        remark: chunk[0] ? (chunk[0].remark || chunk[0].model) : '',
        items: chunk,
        inLedger: Boolean(opts.inLedger),
        printedAt: opts.printedAt || '',
        createdAt: baseTs + i,
        ledgerSeq: baseTs + i,
        source: opts.source || 'manual'
      });
    }
    return out;
  }

  function persistState() {
    WB.Store.save(MOD_ID, {
      activeTab: state.activeTab,
      bottomTab: state.bottomTab,
      records: state.records.slice(0, 1500),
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
      if (Array.isArray(saved.records)) {
        // 兼容旧版数据：旧版已打印过的自动标记 inLedger = true
        state.records = saved.records.map(r => ({
          ...r,
          inLedger: r.inLedger != null ? Boolean(r.inLedger) : Boolean(r.printedAt),
          ledgerSeq: r.ledgerSeq || r.createdAt || Date.now()
        }));
      }
      if (saved.activeTab === 'gas' || saved.activeTab === 'offbook') state.activeTab = saved.activeTab;
      if (saved.bottomTab === 'ledger' || saved.bottomTab === 'queue') state.bottomTab = saved.bottomTab;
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
            ? saved.offForm.items.map(x => ({ ...makeBlankOffRow(), ...x }))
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

  /** 接收 HJF 推送的气体与不在帐记录（先进入待打印队列，打印即自动记入总账） */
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
    const nowBase = Date.now();
    gasItems.forEach((g, idx) => {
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
        inLedger: false,
        createdAt: nowBase + idx,
        source: g.source || 'hjf'
      }));
    });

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
          model: o.model || '',
          unit: o.unit || '',
          qty: o.qty ?? '',
          loc: o.loc || '',
          extra1: o.extra1 || '',
          extra2: o.extra2 || '',
          remark: o.remark || ''
        });
      }
      let offset = 100;
      for (const grp of groups.values()) {
        const built = buildOffbookRecords({ ...grp, inLedger: false, createdAt: nowBase + offset });
        offset += built.length + 1;
        newRecs.push(...built);
      }
    }

    if (newRecs.length) {
      newRecs.forEach(r => state.records.push(r));
      state.activeTab = gasItems.length ? 'gas' : 'offbook';
      state.bottomTab = 'queue'; // 推送后切到待打印队列方便直接批量打印入总账
      state.selectedRecordId = newRecs[0].id;
      state.checkedIds = newRecs.map(r => r.id);
      persistState();
      if (!silent) {
        const gasSlipCnt = newRecs.filter(r => r.kind === 'gas').length;
        const offSlipCnt = newRecs.filter(r => r.kind === 'offbook').length;
        const parts = [];
        if (gasSlipCnt) parts.push(`气体 ${gasSlipCnt} 张`);
        if (offSlipCnt) parts.push(`不在帐 ${offSlipCnt} 张`);
        U.toast(`✅ 已载入待打印队列：${parts.join(' + ')}（点击打印即自动记入总账）`, 'success');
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

  /**
   * 展开已入总账的记录为严格的 12 列总账行：
   * 排序铁律：
   * 1. 日期升序（旧日期在上，新日期在下）
   * 2. 同日期内：气体放一起（rank=0）、不在帐放一起（rank=1）
   * 3. 同日期同类型内：按入账先后 ledgerSeq 升序（新加入的自动往下排）
   */
  function buildSortedLedgerRows(applyFilters = true) {
    const q = applyFilters ? (state.filterQuery || '').trim().toLowerCase() : '';
    const ds = applyFilters ? (state.filterDateStart || '').trim() : '';
    const de = applyFilters ? (state.filterDateEnd || '').trim() : '';
    const fk = applyFilters ? state.filterKind : 'all';

    const ledgerRecs = state.records
      .filter(r => r && r.inLedger)
      .slice()
      .sort((a, b) => {
        const da = normIsoDate(a.date);
        const db = normIsoDate(b.date);
        if (da !== db) return da.localeCompare(db);
        const ka = a.kind === 'gas' ? 0 : 1;
        const kb = b.kind === 'gas' ? 0 : 1;
        if (ka !== kb) return ka - kb;
        return (a.ledgerSeq || a.createdAt || 0) - (b.ledgerSeq || b.createdAt || 0);
      });

    const rows = [];
    for (const r of ledgerRecs) {
      if (fk !== 'all' && r.kind !== fk) continue;
      const isoDate = normIsoDate(r.date);
      if (ds && isoDate < ds) continue;
      if (de && isoDate > de) continue;

      const cnDate = fmtCnDate(isoDate);
      const deptPerson = combineDeptPerson(r.dept, r.person);

      if (r.kind === 'gas') {
        const first = (r.items && r.items[0]) || {};
        const rowObj = {
          recId: r.id,
          kind: 'gas',
          isoDate,
          cols: [
            cnDate,
            '', // 气体编码留空
            r.gasType || first.name || '氧气',
            first.indo || '',
            '', // 气体型号留空
            first.unit || '瓶',
            Number(r.bottles || first.qty) || 0,
            deptPerson,
            r.loc || first.loc || '',
            '', // 空列1：气体留空
            '', // 空列2：气体留空
            r.remark || `空瓶换满瓶${r.bottles || first.qty || 1}瓶`
          ]
        };
        if (!q || rowObj.cols.join(' ').toLowerCase().includes(q)) rows.push(rowObj);
      } else {
        const validItems = (r.items || []).filter(it => it && !it._isPersonRow && (it.name || it.code || it.model || it.qty || it.remark));
        const list = validItems.length ? validItems : [{ code: '', name: '', indo: '', model: '', unit: '', qty: '', loc: r.loc || '', extra1: '', extra2: '', remark: r.remark || '' }];
        list.forEach(it => {
          const qtyNum = Number(String(it.qty ?? '').replace(/,/g, '').trim());
          const qtyVal = (it.qty !== '' && it.qty != null && Number.isFinite(qtyNum)) ? qtyNum : (it.qty ?? '');
          const rowObj = {
            recId: r.id,
            kind: 'offbook',
            isoDate,
            cols: [
              cnDate,
              it.code || '',
              it.name || '',
              it.indo || '',
              it.model || '',
              it.unit || '',
              qtyVal,
              deptPerson,
              it.loc || '',
              it.extra1 || '', // 额外备注1（仅不在帐）
              it.extra2 || '', // 额外备注2（仅不在帐）
              it.remark || ''
            ]
          };
          if (!q || rowObj.cols.join(' ').toLowerCase().includes(q)) rows.push(rowObj);
        });
      }
    }
    return rows;
  }

  function getQueueRecords() {
    const q = (state.filterQuery || '').trim().toLowerCase();
    const ds = (state.filterDateStart || '').trim();
    const de = (state.filterDateEnd || '').trim();
    return state.records
      .filter(r => {
        if (state.filterKind !== 'all' && r.kind !== state.filterKind) return false;
        const rd = normIsoDate(r.date);
        if (ds && rd < ds) return false;
        if (de && rd > de) return false;
        if (!q) return true;
        const hay = `${r.dept} ${r.date} ${r.person} ${r.gasType} ${r.loc} ${r.remark} ${(r.items || []).map(x => `${x.code} ${x.name} ${x.model} ${x.loc}`).join(' ')}`.toLowerCase();
        return hay.includes(q);
      })
      .sort((a, b) => {
        // 未打印优先置顶，其次按日期升序 -> 气体在前不在帐在后
        if (Boolean(a.inLedger) !== Boolean(b.inLedger)) return a.inLedger ? 1 : -1;
        const da = normIsoDate(a.date), db = normIsoDate(b.date);
        if (da !== db) return da.localeCompare(db);
        const ka = a.kind === 'gas' ? 0 : 1, kb = b.kind === 'gas' ? 0 : 1;
        if (ka !== kb) return ka - kb;
        return (a.createdAt || 0) - (b.createdAt || 0);
      });
  }

  function renderSingleSlipHtml(rec) {
    const rows = Array.isArray(rec.items) ? rec.items.slice(0, 6) : [];
    const totalRows = Math.max(6, rows.length);
    const bodyTrs = [];
    for (let i = 0; i < totalRows; i++) {
      const r = rows[i] || {};
      const slipModel = r.model || (rec.kind === 'offbook' ? r.remark : '') || '';
      bodyTrs.push(`
        <tr>
          <td class="gb-c">${i + 1}</td>
          <td class="gb-c">${esc(r.code || '')}</td>
          <td class="gb-c">${esc(r.name || '')}</td>
          <td class="gb-c">${esc(r.indo || '')}</td>
          <td class="gb-l">${esc(slipModel)}</td>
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

  /** 核心铁律：只要打印，就自动记入统一 12 列总账（草稿直接打印也会自动落库入总账，防重复） */
  function printRecordsAndRecordLedger(recs) {
    const rawList = (Array.isArray(recs) ? recs : [recs]).filter(Boolean);
    if (!rawList.length) {
      U.toast('没有可打印的领用单', 'warn');
      return;
    }

    const nowTs = Date.now();
    const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
    const finalPrintList = [];
    let newlyAddedToLedger = 0;

    rawList.forEach((r, idx) => {
      if (r.id === '__preview__') {
        // 草稿直接点打印：自动保存并入总账
        if (state.activeTab === 'gas') {
          const f = state.gasForm;
          const bottles = f.inputUnit === '升'
            ? Math.max(1, Math.round((Number(f.inputQty) || 0) / 40))
            : (Number(f.inputQty) || 1);
          const created = buildGasRecord({
            gasType: f.gasType,
            dept: f.dept,
            date: f.date,
            person: f.person,
            bottles,
            loc: f.loc,
            remark: f.remark || `空瓶换满瓶${bottles}瓶`,
            inLedger: true,
            printedAt: nowStr,
            ledgerSeq: nowTs + idx,
            source: 'manual'
          });
          state.records.push(created);
          state.selectedRecordId = created.id;
          finalPrintList.push(created);
          newlyAddedToLedger++;
        } else {
          const createdList = buildOffbookRecords({
            dept: state.offForm.dept,
            date: state.offForm.date,
            person: state.offForm.person,
            items: state.offForm.items,
            inLedger: true,
            printedAt: nowStr,
            createdAt: nowTs + idx,
            source: 'manual'
          });
          if (!createdList.length) return;
          createdList.forEach(c => {
            state.records.push(c);
            finalPrintList.push(c);
            newlyAddedToLedger++;
          });
          state.selectedRecordId = createdList[0].id;
        }
      } else {
        const hit = state.records.find(x => x.id === r.id);
        if (hit) {
          if (!hit.inLedger) {
            hit.inLedger = true;
            hit.ledgerSeq = nowTs + idx;
            newlyAddedToLedger++;
          }
          hit.printedAt = nowStr;
          finalPrintList.push(hit);
        } else {
          finalPrintList.push(r);
        }
      }
    });

    if (!finalPrintList.length) {
      U.toast('请先填写有效物资后再打印', 'warn');
      return;
    }

    const pagesHtml = finalPrintList.map(rec => `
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
        <title>HJF 物资领用单打印 (${finalPrintList.length}页)</title>
        <style>${buildPrintStyles()}</style>
      </head>
      <body>${pagesHtml}</body>
      </html>`);
    win.document.close();
    win.focus();
    setTimeout(() => { try { win.print(); } catch (_) {} }, 280);

    persistState();
    if (newlyAddedToLedger > 0) {
      U.toast(`🖨️ 已发起打印，并自动将 ${newlyAddedToLedger} 张联单记入总账（按日期+分类排序）`, 'success');
    }
    if (activeRoot && activeRoot.isConnected) renderModule(activeRoot);
  }

  function writeOneSlipToExcelSheet(ws, rec, startRow, logoImageId) {
    const thin = { style: 'thin', color: { argb: 'FF000000' } };
    const allBorder = { top: thin, left: thin, bottom: thin, right: thin };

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

    const rMeta = startRow + 1;
    ws.mergeCells(rMeta, 1, rMeta, 8);
    ws.getRow(rMeta).height = 22;
    const cMeta = ws.getCell(rMeta, 1);
    cMeta.value = `领料部门Borrowin: ${rec.dept || ''}     日期Date: ${fmtDotDate(rec.date)}`;
    cMeta.font = { name: 'SimSun', size: 10, bold: true };
    cMeta.alignment = { horizontal: 'left', vertical: 'middle' };
    for (let c = 1; c <= 8; c++) ws.getCell(rMeta, c).border = allBorder;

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

    const items = Array.isArray(rec.items) ? rec.items.slice(0, 6) : [];
    for (let i = 0; i < 6; i++) {
      const rIdx = startRow + 3 + i;
      ws.getRow(rIdx).height = 20;
      const it = items[i] || {};
      const slipModel = it.model || (rec.kind === 'offbook' ? it.remark : '') || '';
      const vals = [i + 1, it.code || '', it.name || '', it.indo || '', slipModel, it.unit || '', it.qty ?? '', it.loc || ''];
      vals.forEach((v, cIdx) => {
        const cell = ws.getCell(rIdx, cIdx + 1);
        cell.value = v;
        cell.font = { name: 'SimSun', size: 10 };
        cell.alignment = { horizontal: cIdx === 4 ? 'left' : 'center', vertical: 'middle', wrapText: true };
        cell.border = allBorder;
      });
    }

    const rNote = startRow + 9;
    ws.mergeCells(rNote, 1, rNote, 8);
    ws.getRow(rNote).height = 54;
    const cNote = ws.getCell(rNote, 1);
    cNote.value = NOTE_LINES.join('\n');
    cNote.font = { name: 'SimSun', size: 8.5, color: { argb: 'FF555555' } };
    cNote.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    for (let c = 1; c <= 8; c++) ws.getCell(rNote, c).border = allBorder;

    const rSign = startRow + 10;
    ws.getRow(rSign).height = 22;
    ws.mergeCells(rSign, 1, rSign, 3);
    ws.mergeCells(rSign, 4, rSign, 5);
    ws.mergeCells(rSign, 6, rSign, 8);
    const s1 = ws.getCell(rSign, 1); s1.value = '仓库员pihak warehouse'; s1.font = { name: 'SimSun', size: 10, bold: true }; s1.alignment = { horizontal: 'left', vertical: 'middle' };
    const s2 = ws.getCell(rSign, 4); s2.value = '领料人penerima'; s2.font = { name: 'SimSun', size: 10, bold: true }; s2.alignment = { horizontal: 'center', vertical: 'middle' };
    const s3 = ws.getCell(rSign, 6); s3.value = '仓储领导pimpinan warehouse'; s3.font = { name: 'SimSun', size: 10, bold: true }; s3.alignment = { horizontal: 'right', vertical: 'middle' };
  }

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
        U.toast(`✅ 已导出同版式联单 Excel（含官方Logo）：${fname}`, 'success');
        return;
      } catch (err) {
        console.warn('[GasBorrow ExcelJS]', err);
      }
    }
    U.toast('Excel 导出组件尚未加载完成，请稍候重试', 'warn');
  }

  /** 导出严格的 12 列总账 Excel（日期 | 编码 | 名称 | 印尼语 | 型号 | 单位 | 数量 | 领料人 | 货位 | 空 | 空 | 备注） */
  async function exportGeneralLedgerExcel(ledgerRows) {
    if (!ledgerRows.length) {
      U.toast('当前时间范围内没有已入总账的记录', 'warn');
      return;
    }
    const headers12 = ['日期', '编码', '名称', '印尼语', '型号', '单位', '数量', '领料人', '货位', '', '', '备注'];
    const rangeTag = (state.filterDateStart || state.filterDateEnd)
      ? `${state.filterDateStart || '起'}_至_${state.filterDateEnd || '今'}`
      : `全部_${todayStr()}`;
    const fname = `气体与不在帐总账_${rangeTag}.xlsx`;

    if (window.ExcelJS) {
      try {
        const wb = new ExcelJS.Workbook();
        const thin = { style: 'thin', color: { argb: 'FF000000' } };
        const border = { top: thin, left: thin, bottom: thin, right: thin };

        const ws = wb.addWorksheet('总账');
        ws.addRow(headers12);
        ws.getRow(1).height = 24;
        ws.getRow(1).eachCell({ includeEmpty: true }, (c, colNumber) => {
          c.font = { name: 'SimSun', size: 10.5, bold: true };
          c.alignment = { horizontal: 'center', vertical: 'middle' };
          c.border = border;
          if (colNumber === 3) {
            c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
          }
        });

        ledgerRows.forEach(rObj => {
          const row = ws.addRow(rObj.cols);
          row.height = 20;
          row.eachCell({ includeEmpty: true }, (c, colNumber) => {
            c.font = { name: 'SimSun', size: 10 };
            c.border = border;
            c.alignment = { horizontal: (colNumber === 12 ? 'left' : 'center'), vertical: 'middle' };
            if (colNumber === 3) {
              c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
            }
          });
        });

        ws.columns = [
          { width: 14 }, // 日期
          { width: 12 }, // 编码
          { width: 22 }, // 名称
          { width: 14 }, // 印尼语
          { width: 18 }, // 型号
          { width: 7 },  // 单位
          { width: 9 },  // 数量
          { width: 24 }, // 领料人
          { width: 16 }, // 货位
          { width: 14 }, // 空列1 (额外备注1)
          { width: 16 }, // 空列2 (额外备注2)
          { width: 24 }  // 备注
        ];

        const buf = await wb.xlsx.writeBuffer();
        const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = fname;
        a.click();
        setTimeout(() => URL.revokeObjectURL(a.href), 5000);
        U.toast(`✅ 已导出 12 列总账（${ledgerRows.length} 行，按日期+气体/不在帐分组排序）：${fname}`, 'success');
        return;
      } catch (err) {
        console.warn('[Ledger ExcelJS]', err);
      }
    }

    if (window.XLSX) {
      const wb = XLSX.utils.book_new();
      const ws = XLSX.utils.aoa_to_sheet([headers12, ...ledgerRows.map(r => r.cols)]);
      XLSX.utils.book_append_sheet(wb, ws, '总账');
      XLSX.writeFile(wb, fname);
      U.toast(`✅ 已导出 12 列总账（${ledgerRows.length} 行）`, 'success');
    }
  }

  function copyGeneralLedgerTsv(ledgerRows) {
    if (!ledgerRows.length) {
      U.toast('当前时间范围内没有已入总账的记录', 'warn');
      return;
    }
    const tsv = ledgerRows.map(r => r.cols.map(v => String(v ?? '').replace(/\t|\r|\n/g, ' ')).join('\t')).join('\n');
    navigator.clipboard?.writeText(tsv).then(() => {
      U.toast(`📋 已复制 ${ledgerRows.length} 行 12 列总账，可直接粘贴进总账 Excel`, 'success');
    }).catch(() => U.toast('复制失败，请手动导出 Excel', 'warn'));
  }

  /** 处理不在帐 Excel 表格粘贴（支持直接从 Excel/WPS/HJF 复制多行多列自动往下排） */
  function handleOffExcelPaste(e, startRowIdx, startColIdx, root) {
    const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
    if (!text) return;
    const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    while (rawLines.length && !rawLines[rawLines.length - 1].trim()) rawLines.pop();
    const isMulti = rawLines.length > 1 || rawLines[0].includes('\t');
    if (!isMulti) return;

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

      // 智能识别 HJF 14 列整行粘贴
      if (cols.length >= 12 && startColIdx === 0) {
        if (rOffset === 0 && !state.offForm.dept && cols[0]) state.offForm.dept = cols[0];
        if (rOffset === 0 && !state.offForm.person && cols[1]) state.offForm.person = cols[1];
        targetRow.loc = cols[2] || '';
        targetRow.code = cols[3] || '';
        targetRow.name = cols[4] || '';
        targetRow.qty = cols[5] || '';
        targetRow.unit = cols[6] || '';
        targetRow.remark = cols[11] || '';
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
    const ledgerRows = buildSortedLedgerRows(true);
    const allLedgerCount = state.records.filter(r => r.inLedger).length;
    const pendingCount = state.records.filter(r => !r.inLedger).length;
    const queueRecords = getQueueRecords();
    const checkedSet = new Set(state.checkedIds);
    const filteredGasBottles = ledgerRows.filter(r => r.kind === 'gas').reduce((s, r) => s + (Number(r.cols[6]) || 0), 0);
    const filteredOffLines = ledgerRows.filter(r => r.kind === 'offbook').length;

    root.innerHTML = `
      <style>
        .gb-wrap { display:flex; flex-direction:column; gap:12px; padding:12px 14px 20px; }
        .gb-top { display:flex; flex-wrap:wrap; align-items:center; justify-content:space-between; gap:10px; background:var(--card-bg,#fff); border:1px solid var(--border,#e2e8f0); border-radius:12px; padding:10px 14px; }
        .gb-tabs { display:flex; gap:6px; align-items:center; flex-wrap:wrap; }
        .gb-tab { border:1px solid #cbd5e1; background:#f8fafc; color:#334155; padding:6px 14px; border-radius:8px; font-weight:700; font-size:13px; cursor:pointer; }
        .gb-tab.active { background:#0f172a; color:#fff; border-color:#0f172a; }
        .gb-main { display:grid; grid-template-columns: minmax(450px, 580px) 1fr; gap:14px; align-items:start; }
        @media (max-width: 1180px) { .gb-main { grid-template-columns: 1fr; } }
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
        .gb-xl-wrap { border:1px solid #94a3b8; border-radius:6px; overflow:auto; max-height:300px; background:#fff; margin-bottom:10px; }
        .gb-xl-tbl { width:100%; min-width:700px; border-collapse:collapse; font-size:12px; }
        .gb-xl-tbl th { background:#f1f5f9; color:#334155; font-weight:700; border:1px solid #cbd5e1; padding:5px 4px; text-align:center; position:sticky; top:0; z-index:2; user-select:none; white-space:nowrap; }
        .gb-xl-tbl td { border:1px solid #cbd5e1; padding:0; height:28px; background:#fff; }
        .gb-xl-tbl td.gb-xl-rn { background:#f8fafc; color:#64748b; text-align:center; font-size:11px; font-weight:700; width:26px; user-select:none; }
        .gb-xl-tbl td input { width:100%; height:28px; border:none; outline:none; padding:0 5px; font-size:12px; background:transparent; color:#0f172a; }
        .gb-xl-tbl td input:focus { background:#eff6ff; box-shadow:inset 0 0 0 1.5px #2563eb; }
        .gb-rec-table { width:100%; border-collapse:collapse; font-size:12px; }
        .gb-rec-table th, .gb-rec-table td { border:1px solid #e2e8f0; padding:6px 7px; text-align:center; white-space:nowrap; }
        .gb-rec-table th { background:#f8fafc; color:#334155; font-weight:700; position:sticky; top:0; z-index:2; }
        .gb-rec-table td.gb-name-col { background:#fff7db; font-weight:600; color:#0f172a; }
        .gb-rec-table td.gb-left { text-align:left; }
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
            <button class="gb-tab ${state.activeTab === 'offbook' ? 'active' : ''}" id="gb-tab-off">📋 不在帐领用单 (Excel粘贴)</button>
            <span style="font-size:12px;color:#059669;font-weight:700;margin-left:4px;">📌 规则：只要打印即自动记入总账（按日期+气体/不在帐分组排序）</span>
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
            <button class="btn btn-primary" id="gb-print-cur">🖨️ 打印当前联单(自动入总账)</button>
            <button class="btn" id="gb-exp-cur">📥 导出当前联单 Excel</button>
            <button class="btn" id="gb-print-batch" ${checkedSet.size ? '' : 'disabled'}>🖨️ 批量打印选中并入总账(${checkedSet.size})</button>
            <button class="btn" id="gb-exp-batch" ${checkedSet.size ? '' : 'disabled'}>📥 批量联单 Excel(${checkedSet.size})</button>
          </div>
        </div>

        <div class="gb-main">
          <!-- 左侧：填单区 -->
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
                  <label>货位 / 存货位置</label>
                  <input id="gb-gas-loc" value="${esc(state.gasForm.loc)}" placeholder="kps氧气站 / P7"/>
                </div>
                <div class="gb-field">
                  <label>领料部门 (Borrowin)</label>
                  <input id="gb-gas-dept" value="${esc(state.gasForm.dept)}" placeholder="例如：OST码头 / 维修车间"/>
                </div>
                <div class="gb-field">
                  <label>日期 (Date)</label>
                  <input type="date" id="gb-gas-date" value="${esc(normIsoDate(state.gasForm.date))}"/>
                </div>
                <div class="gb-field">
                  <label>领料人（自动填联单第2行 + 总账领料人）</label>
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
                <label>备注（自动生成「空瓶换满瓶X瓶」）</label>
                <input id="gb-gas-remark" value="${esc(state.gasForm.remark)}" placeholder="空瓶换满瓶14瓶"/>
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button class="btn btn-primary" id="gb-save-print-gas" style="flex:1;">🖨️ 打印并自动记入总账</button>
                <button class="btn" id="gb-save-gas" title="暂存到待打印队列，打印时自动入总账">💾 暂存待打印</button>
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
                  <label>领料人（自动组合到总账「领料人」列）</label>
                  <input id="gb-off-person" value="${esc(state.offForm.person)}" placeholder="例如：李建夫（甲供）自取"/>
                </div>
              </div>
              <div style="font-size:11.5px;color:#0369a1;background:#f0f9ff;border:1px solid #bae6fd;border-radius:6px;padding:5px 8px;margin-bottom:8px;">
                📌 <b>Excel 粘贴直通</b>：点击任意单元格按 <code>Ctrl+V</code> 自动往下排；右侧 <b>额外备注1 / 额外备注2</b> 对应总账空表头两列（仅不在帐需要）。
              </div>
              <div class="gb-xl-wrap">
                <table class="gb-xl-tbl">
                  <thead>
                    <tr>
                      <th style="width:26px;">#</th>
                      <th style="width:66px;">编码</th>
                      <th style="min-width:94px;">名称</th>
                      <th style="width:58px;">印尼语</th>
                      <th style="min-width:86px;">型号</th>
                      <th style="width:44px;">单位</th>
                      <th style="width:52px;">数量</th>
                      <th style="width:74px;">货位</th>
                      <th style="width:76px;background:#fef3c7;">额外备注1</th>
                      <th style="width:84px;background:#fef3c7;">额外备注2</th>
                      <th style="min-width:88px;">备注</th>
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
                <button class="btn btn-primary" id="gb-save-print-off" style="flex:1;">🖨️ 打印并自动记入总账</button>
                <button class="btn" id="gb-save-off" title="暂存到待打印队列，打印时自动入总账">💾 暂存待打印</button>
              </div>
            `}
          </div>

          <!-- 右侧：1:1 A4 上下两联实时预览 -->
          <div class="gb-card" style="padding:10px 12px;">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
              <div style="font-weight:800;font-size:13px;color:#0f172a;">
                👁️ A4 上下两联实时预览 ${previewRec.id === '__preview__' ? '<span style="color:#64748b;font-weight:500;">(草稿预览)</span>' : `<span style="color:#059669;font-weight:600;">(${previewRec.inLedger ? '已打印入总账' : '待打印队列'} · ${esc(previewRec.dept || '未填部门')})</span>`}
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

        <!-- 底部：12 列统一总账 + 待打印队列 -->
        <div class="gb-card">
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;">
              <button class="gb-tab ${state.bottomTab === 'ledger' ? 'active' : ''}" id="gb-btab-ledger" style="padding:4px 11px;font-size:12.5px;">📒 统一总账 · 12列 (${allLedgerCount}单 / ${ledgerRows.length}行)</button>
              <button class="gb-tab ${state.bottomTab === 'queue' ? 'active' : ''}" id="gb-btab-queue" style="padding:4px 11px;font-size:12.5px;">🖨️ 领用单队列 (${pendingCount}待打 / ${state.records.length}全部)</button>
              <select id="gb-filter-kind" style="height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 8px;font-size:12px;">
                <option value="all" ${state.filterKind === 'all' ? 'selected' : ''}>全部(气体+不在帐)</option>
                <option value="gas" ${state.filterKind === 'gas' ? 'selected' : ''}>仅气体</option>
                <option value="offbook" ${state.filterKind === 'offbook' ? 'selected' : ''}>仅不在帐</option>
              </select>
              <input type="date" id="gb-date-start" value="${esc(state.filterDateStart)}" style="height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 6px;font-size:12px;"/>
              <span style="color:#94a3b8;">~</span>
              <input type="date" id="gb-date-end" value="${esc(state.filterDateEnd)}" style="height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 6px;font-size:12px;"/>
              <button class="gb-quick-btn" id="gb-q-today">今天</button>
              <button class="gb-quick-btn" id="gb-q-7d">近7天</button>
              <button class="gb-quick-btn" id="gb-q-month">本月</button>
              <button class="gb-quick-btn" id="gb-q-all">全部</button>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
              <input id="gb-filter-q" value="${esc(state.filterQuery)}" placeholder="搜索部门/领料人/名称/货位..." style="height:28px;width:165px;border:1px solid #cbd5e1;border-radius:6px;padding:0 8px;font-size:12px;"/>
              <button class="btn" id="gb-copy-ledger" style="height:28px;padding:0 9px;font-size:12px;">📋 复制12列总账</button>
              <button class="btn btn-primary" id="gb-exp-ledger" style="height:28px;padding:0 10px;font-size:12px;">📊 导出总账 Excel (${ledgerRows.length}行)</button>
            </div>
          </div>

          <div style="font-size:12px;color:#475569;margin-bottom:8px;display:flex;gap:14px;flex-wrap:wrap;align-items:center;">
            <span>总账筛选：<b>${ledgerRows.length}</b> 行（气体 <b>${filteredGasBottles}</b> 瓶 · 不在帐 <b>${filteredOffLines}</b> 行）</span>
            <span style="color:#0369a1;">排序：<b>日期升序 → 同日内气体在前(新加往下排) → 不在帐在后(新加往下排)</b></span>
          </div>

          ${state.bottomTab === 'ledger' ? `
            <div style="max-height:360px;overflow:auto;border:1px solid #cbd5e1;border-radius:8px;">
              <table class="gb-rec-table">
                <thead>
                  <tr>
                    <th style="width:36px;">#</th>
                    <th>日期</th>
                    <th>编码</th>
                    <th style="background:#fff2cc;">名称</th>
                    <th>印尼语</th>
                    <th>型号</th>
                    <th>单位</th>
                    <th>数量</th>
                    <th>领料人</th>
                    <th>货位</th>
                    <th title="额外备注1（仅不在帐）" style="min-width:70px;"></th>
                    <th title="额外备注2（仅不在帐）" style="min-width:80px;"></th>
                    <th>备注</th>
                    <th style="width:94px;">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${ledgerRows.length === 0 ? `
                    <tr><td colspan="14" style="text-align:center;color:#94a3b8;padding:24px;">暂无已入总账记录。只要点击「打印」，联单就会自动按 12 列格式排序记入此处总账！</td></tr>
                  ` : ledgerRows.map((rowObj, idx) => `
                    <tr class="gb-rec-row ${state.selectedRecordId === rowObj.recId ? 'active' : ''}" data-rec-id="${rowObj.recId}">
                      <td style="color:#94a3b8;">${idx + 1}</td>
                      <td>${esc(rowObj.cols[0])}</td>
                      <td>${esc(rowObj.cols[1])}</td>
                      <td class="gb-name-col">${esc(rowObj.cols[2])}</td>
                      <td>${esc(rowObj.cols[3])}</td>
                      <td>${esc(rowObj.cols[4])}</td>
                      <td>${esc(rowObj.cols[5])}</td>
                      <td><b>${esc(rowObj.cols[6])}</b></td>
                      <td>${esc(rowObj.cols[7])}</td>
                      <td>${esc(rowObj.cols[8])}</td>
                      <td>${esc(rowObj.cols[9])}</td>
                      <td>${esc(rowObj.cols[10])}</td>
                      <td class="gb-left">${esc(rowObj.cols[11])}</td>
                      <td onclick="event.stopPropagation();">
                        <button class="btn" data-act-print="${rowObj.recId}" title="补打此联单" style="padding:1px 6px;font-size:11px;">🖨️</button>
                        <button class="btn" data-act-del="${rowObj.recId}" title="从总账删除整张联单" style="padding:1px 6px;font-size:11px;color:#e11d48;">🗑️</button>
                      </td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          ` : `
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
              <span style="font-size:12px;color:#64748b;">勾选下方待打印联单后点击顶部「批量打印选中并入总账」，即可一次性打印并全部入总账。</span>
              <button class="btn" id="gb-del-checked" ${checkedSet.size ? '' : 'disabled'} style="height:26px;padding:0 8px;font-size:11.5px;color:#e11d48;">🗑️ 删除选中(${checkedSet.size})</button>
            </div>
            <div style="max-height:340px;overflow:auto;border:1px solid #cbd5e1;border-radius:8px;">
              <table class="gb-rec-table">
                <thead>
                  <tr>
                    <th style="width:32px;"><input type="checkbox" id="gb-chk-all" ${queueRecords.length && queueRecords.every(r => checkedSet.has(r.id)) ? 'checked' : ''}/></th>
                    <th style="width:74px;">类型</th>
                    <th style="width:96px;">日期</th>
                    <th>领料部门</th>
                    <th>物资与数量</th>
                    <th>货位</th>
                    <th>领料人</th>
                    <th>备注</th>
                    <th style="width:82px;">总账状态</th>
                    <th style="width:140px;">操作</th>
                  </tr>
                </thead>
                <tbody>
                  ${queueRecords.length === 0 ? `
                    <tr><td colspan="10" style="text-align:center;color:#94a3b8;padding:24px;">队列为空。可在 HJF 出库核算勾选气体/不在帐一键推送至此，或在上方填单。</td></tr>
                  ` : queueRecords.map(r => {
                    const first = (r.items && r.items[0]) || {};
                    const validOffCnt = (r.items || []).filter(x => x && !x._isPersonRow && (x.name || x.code)).length;
                    const summary = r.kind === 'gas'
                      ? `${r.gasType || first.name} × ${r.bottles || first.qty} 瓶`
                      : `${first.name || first.code || '未填物资'}${validOffCnt > 1 ? ` 等${validOffCnt}项` : (first.qty ? ` × ${first.qty}${first.unit || ''}` : '')}`;
                    return `
                      <tr class="gb-rec-row ${state.selectedRecordId === r.id ? 'active' : ''}" data-rec-id="${r.id}">
                        <td onclick="event.stopPropagation();"><input type="checkbox" class="gb-rec-chk" data-chk-id="${r.id}" ${checkedSet.has(r.id) ? 'checked' : ''}/></td>
                        <td><span class="gb-badge ${r.kind === 'gas' ? 'gb-badge-gas' : 'gb-badge-off'}">${r.kind === 'gas' ? '⛽ 气体' : '📋 不在帐'}</span></td>
                        <td>${esc(fmtCnDate(r.date))}</td>
                        <td><b>${esc(r.dept || '-')}</b></td>
                        <td class="gb-name-col">${esc(summary)}</td>
                        <td>${esc(r.loc || first.loc || '-')}</td>
                        <td>${esc(r.person || '-')}</td>
                        <td class="gb-left">${esc(r.remark || '')}</td>
                        <td>${r.inLedger ? `<span style="color:#059669;font-weight:700;">✅ 已入总账</span>` : `<span style="color:#d97706;font-weight:700;">⏳ 待打印</span>`}</td>
                        <td onclick="event.stopPropagation();">
                          <button class="btn btn-primary" data-act-print="${r.id}" title="打印并自动入总账" style="padding:1px 7px;font-size:11px;">🖨️ 打印</button>
                          <button class="btn" data-act-exp="${r.id}" title="导出此联单Excel" style="padding:1px 6px;font-size:11px;">📥</button>
                          <button class="btn" data-act-del="${r.id}" title="删除" style="padding:1px 6px;font-size:11px;color:#e11d48;">🗑️</button>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
              </table>
            </div>
          `}
        </div>
      </div>
    `;

    // 绑定事件
    root.querySelector('#gb-tab-gas').onclick = () => { state.activeTab = 'gas'; state.selectedRecordId = ''; renderModule(root); };
    root.querySelector('#gb-tab-off').onclick = () => { state.activeTab = 'offbook'; state.selectedRecordId = ''; renderModule(root); };
    root.querySelector('#gb-btab-ledger').onclick = () => { state.bottomTab = 'ledger'; renderModule(root); };
    root.querySelector('#gb-btab-queue').onclick = () => { state.bottomTab = 'queue'; renderModule(root); };
    const newDraftBtn = root.querySelector('#gb-new-draft');
    if (newDraftBtn) newDraftBtn.onclick = () => { state.selectedRecordId = ''; renderModule(root); };

    root.querySelector('#gb-print-cur').onclick = () => printRecordsAndRecordLedger([getActivePreviewRecord()]);
    root.querySelector('#gb-exp-cur').onclick = () => exportRecordsExcel([getActivePreviewRecord()]);
    root.querySelector('#gb-print-batch').onclick = () => printRecordsAndRecordLedger(state.records.filter(r => checkedSet.has(r.id)));
    root.querySelector('#gb-exp-batch').onclick = () => exportRecordsExcel(state.records.filter(r => checkedSet.has(r.id)));
    root.querySelector('#gb-exp-ledger').onclick = () => exportGeneralLedgerExcel(ledgerRows);
    root.querySelector('#gb-copy-ledger').onclick = () => copyGeneralLedgerTsv(ledgerRows);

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

      root.querySelector('#gb-save-print-gas').onclick = () => {
        state.selectedRecordId = '';
        printRecordsAndRecordLedger([getActivePreviewRecord()]);
      };
      root.querySelector('#gb-save-gas').onclick = () => {
        const f = state.gasForm;
        const bottles = f.inputUnit === '升'
          ? Math.max(1, Math.round((Number(f.inputQty) || 0) / 40))
          : (Number(f.inputQty) || 1);
        const rec = buildGasRecord({
          gasType: f.gasType, dept: f.dept, date: f.date, person: f.person,
          bottles, loc: f.loc, remark: f.remark || `空瓶换满瓶${bottles}瓶`,
          inLedger: false, source: 'manual'
        });
        state.records.push(rec);
        state.selectedRecordId = rec.id;
        state.bottomTab = 'queue';
        persistState();
        U.toast('✅ 已暂存到待打印队列（打印后自动记入总账）', 'info');
        renderModule(root);
      };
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
            }
            const next = root.querySelector(`input[data-off-idx="${rIdx + 1}"][data-off-col="${cIdx}"]`);
            if (next) next.focus();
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
      root.querySelector('#gb-save-print-off').onclick = () => {
        state.selectedRecordId = '';
        printRecordsAndRecordLedger([getActivePreviewRecord()]);
      };
      root.querySelector('#gb-save-off').onclick = () => {
        const recs = buildOffbookRecords({
          dept: state.offForm.dept, date: state.offForm.date, person: state.offForm.person,
          items: state.offForm.items, inLedger: false, source: 'manual'
        });
        if (!recs.length) return U.toast('请至少填写或粘贴一行物资', 'warn');
        recs.forEach(r => state.records.push(r));
        state.selectedRecordId = recs[0].id;
        state.bottomTab = 'queue';
        persistState();
        U.toast(`✅ 已暂存 ${recs.length} 张不在帐联单到待打印队列（打印后自动入总账）`, 'info');
        renderModule(root);
      };
    }

    // 底部筛选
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
          state.checkedIds = Array.from(new Set([...state.checkedIds, ...queueRecords.map(r => r.id)]));
        } else {
          const rm = new Set(queueRecords.map(r => r.id));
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
        if (rec) printRecordsAndRecordLedger([rec]);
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
    const delCheckedBtn = root.querySelector('#gb-del-checked');
    if (delCheckedBtn) {
      delCheckedBtn.onclick = () => {
        if (!checkedSet.size) return;
        if (!confirm(`确定删除选中的 ${checkedSet.size} 条记录吗？`)) return;
        state.records = state.records.filter(r => !checkedSet.has(r.id));
        state.checkedIds = [];
        if (checkedSet.has(state.selectedRecordId)) state.selectedRecordId = '';
        persistState();
        renderModule(root);
      };
    }
  }

  WB.register({
    id: MOD_ID,
    title: '气体/不在帐领用单',
    icon: '⛽',
    desc: '打印即入12列统一总账（日期升序+气体/不在帐分组）· 支持自由时间导出',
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
