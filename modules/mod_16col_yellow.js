/**
 * 模块 1：材料出库单精简整理与配送分类统计
 * 视图：[HJF (16列+自取) | OST (16列单据整理) | KPS (14列单表) | 不在帐 (12列+公司分组) | 配送明细 (HJF+OST+不在帐)]
 * 隔离存储：mod_16col_yellow / ost_17col_dedup_v1 / kps_14col_dedup_v1 / offbook_12col_v1（独立防重互不污染）
 */
(function () {
  'use strict';

  const U = WB.Utils;
  const MODE_KEY = 'wb_16col_company_mode_v1';

  const HEADERS_16 = [
    '库存组织', '单据号', '出库日期', '仓库', '出入库类型', '领料部门',
    '物料编码', '物料名称', '单位', '实发数量', '备注', '行备注',
    '是否配送', '黄单是否回收', '欠请购单', '货位编码'
  ];
  const COL_WIDTHS_16 = [24, 22, 12, 10, 26, 18, 14, 22, 8, 12, 26, 32, 10, 14, 12, 18];

  // OST 16列模板（去掉序号，严格对齐模板：行高/字体/深蓝宋体表头/筛选箭头/对齐）
  const OST_HEADERS_16 = [
    '出库单号', '日期', '仓库', '出库类别', '部门',
    '材料编码', '材料名称', '单位', '实发数量', '备注',
    '行备注', '是否配送', '黄单是否回收', '备注', '欠请购单', '货位编码'
  ];
  const OST_COL_WIDTHS_16 = [20, 12, 12, 11, 16, 16, 24, 8, 11, 16, 16, 9, 8, 8, 8, 12];
  const OST_COL_ALIGNS_16 = ['left', 'left', 'left', 'left', 'left', 'left', 'left', 'left', 'right', 'left', 'left', 'center', 'center', 'left', 'center', 'left'];
  const OST_WRAP_COLS_16 = [4, 6, 9, 10]; // 部门 / 材料名称 / 备注 / 行备注

  // KPS 14列单表
  const KPS_14COL_CONFIG = {
    companyKey: 'kps',
    orgFilter: 'PT. KARUNIA PERMAI SENTOSA',
    dedupStorageKey: 'kps_14col_dedup_v1',
    enablePickupSheet: true,
    outputHeaders: [
      '出库单号', '出库日期', '仓库', '出入库类型', '领料部门',
      '物料编码', '物料名称', '单位', '实发数量', '行备注',
      '是否配送', '黄单是否回收', '备注', '货位编码'
    ],
    colWidths: [22, 12, 10, 26, 18, 14, 24, 8, 12, 30, 10, 14, 26, 18],
    deliveryDefault: '是',
    pickupDeliveryValue: '',
    yellowSlipDefault: '是'
  };

  // 不在帐 12列统一模板（图3，与 mod_gas_borrow 总账完全一致）
  const OFF_HEADERS_12 = [
    '日期', '编码', '名称', '印尼语', '型号', '单位',
    '数量', '领料人', '货位', '', '', '备注'
  ];
  const OFF_COL_WIDTHS_12 = [14, 12, 22, 12, 20, 8, 10, 24, 18, 12, 12, 26];

  const DELIV_CATS = [
    { id: 'aux',       label: '辅料仓' },
    { id: 'parts',     label: '配件仓' },
    { id: 'gen_1',     label: 'P3' },
    { id: 'gen_2',     label: 'P7' },
    { id: 'gen_3',     label: 'P2' },
    { id: 'off_other', label: '不在帐其他' }
  ];
  const CAT_LABEL_MAP = Object.fromEntries(DELIV_CATS.map(c => [c.id, c.label]));

  const EXCLUDE_LOCS = new Set(['6104CD-C1', '6105-1']);
  // 仅在 A岗（HJF/OST/OST(新)）本模块过滤配送/自取，并在单据整理中留空「是否配送」；不影响 B岗与其他出库模块
  const DESK_A_EXCLUDED_LOCS = new Set(['6-07', '6-08', '6K13', '9']);
  function normalizeDeskALoc(locRaw) {
    return String(locRaw ?? '')
      .replace(/^'+/, '')
      .replace(/[\u2010-\u2015\u2212\uFF0D]/g, '-')
      .replace(/\s+/g, '')
      .toUpperCase();
  }
  function isDeskAExcludedLoc(locRaw) {
    const k = normalizeDeskALoc(locRaw);
    return Boolean(k) && DESK_A_EXCLUDED_LOCS.has(k);
  }
  const GAS_OIL_WORDS = [
    '氧气', '乙炔', '氮气', '氩气', '二氧化碳', '丙烷', '液化气', '丁烷',
    '柴油', '汽油', '煤油', '机油', '润滑油', '液压油', '齿轮油', '重油', '黄油'
  ];
  const FIVE_GAS_WORDS = ['氧气', '乙炔', '氮气', '氩气', '二氧化碳', 'OKSIGEN', 'ASETILEN', 'OXYGEN', 'ACETYLENE', 'NITROGEN', 'ARGON', 'KARBONDIOKSIDA'];
  const KEEP_TOOL_WORDS = ['表', '管', '阀', '枪', '回火', '面罩', '灭火器', '检测仪', '报警'];

  const VALID_MODES = ['hjf', 'ost', 'ost_vnext', 'kps', 'bjl', 'ckm', 'offbook', 'delivery', 'selfpickup'];
  const DESK_A_MODES = ['hjf', 'ost', 'ost_vnext'];
  const DESK_B_MODES = ['kps', 'bjl', 'ckm'];
  const DESK_MODE_KEY = 'wb_16col_active_desk_v1';
  const isHjf16Mode = m => (m === 'hjf' || m === 'ost_vnext' || m === 'bjl' || m === 'ckm');
  const savedMode = localStorage.getItem(MODE_KEY) || 'hjf';
  let companyMode = VALID_MODES.includes(savedMode) ? savedMode : 'hjf';
  const _savedDesk16 = localStorage.getItem(DESK_MODE_KEY);
  let activeDesk = DESK_B_MODES.includes(companyMode) ? 'B' : (DESK_A_MODES.includes(companyMode) ? 'A' : (_savedDesk16 === 'B' ? 'B' : 'A'));

  function makeEmptyBucket() {
    return {
      mainRows: [],
      selfRows: [],
      activeView: 'main',
      page: 1,
      sourceName: '',
      dedupEnabled: true,
      seenCounts: {},
      lastTotalCount: 0,
      lastSkippedCount: 0,
      seqStart: 1,
      dateFilter: { dates: [], start: '', end: '' },
      _loaded: false
    };
  }

  const buckets = {
    hjf: makeEmptyBucket(),
    ost: makeEmptyBucket(),
    ost_vnext: makeEmptyBucket(),
    kps: makeEmptyBucket(),
    bjl: makeEmptyBucket(),
    ckm: makeEmptyBucket()
  };

  const offState = {
    // 每项: { id, origin: 'excel'|'gas_borrow', isoDate, cnDate, code, name, indo, model, unit, qty, deptPerson, loc, extra1, extra2, remark, company, group: 'hjf_ost'|'kps_bjl_ckm', isDelivery, isSelfPickup, yellowRec, docKey }
    excelRows: [],
    linkedRows: [],
    linkedOverrides: {}, // { [linkedId]: { ...patchedFields } }
    hiddenLinkedIds: [], // 已从不在帐移除的联动行 ID（重新同步不复活）
    p4RefItems: [], // 导入的 P4 不在帐对照库：[{ code, name, model, loc }]
    p4RefSource: '',
    p4RefSets: { codes: new Set(), nameModels: new Set(), names: new Set() },
    activeGroup: 'hjf_ost', // 'hjf_ost' | 'kps_bjl_ckm' | 'p4' | 'self' | 'all'
    dateFilter: 'ALL',
    sourceName: '',
    lastLinkedAt: '',
    page: 1,
    _focusRowId: '',
    _loaded: false
  };

  const STOCK_LOC_STORE_KEY = 'mod16_stock_loc_ref_v1';
  const stockLocState = {
    manualItems: [], // 手动导入现存量货位表：[{ code, loc }]
    manualSource: '',
    hjfDbItems: [], // 从 HJF_Ledger_DB_v292 自动读取的现存量货位
    ostVnextDbItems: [], // 从 OST_Ledger_DB_v1 自动读取的现存量货位
    steelCodes: new Set(), // 6104CD 钢材类物料编码
    oilCodes: new Set(), // 6105 / GD1-YZ 油脂类物料编码
    codeLocMap: new Map(), // 编码 -> 命中的货位原文
    rawLocsByCode: new Map(), // 编码 -> 全部已知货位数组（用于 A岗 6-07/6-08/6K13/9 排除判定）
    lastSyncedAt: ''
  };

  const DELIV_DESK_LS_KEY = 'wb_deliv_desk_group_v1';
  const _savedDelivDesk = (() => { try { return localStorage.getItem(DELIV_DESK_LS_KEY) === 'kps_bjl_ckm' ? 'kps_bjl_ckm' : 'hjf_ost'; } catch { return 'hjf_ost'; } })();
  const delivState = {
    deskGroup: _savedDelivDesk, // 'hjf_ost' (A岗) | 'kps_bjl_ckm' (B岗)
    dateFilter: { dates: [], start: '', end: '' },
    activeCat: 'ALL',
    activeSrc: 'ALL',
    searchQ: '',
    page: 1
  };
  const selfPickState = {
    deskGroup: _savedDelivDesk,
    dateFilter: { dates: [], start: '', end: '' },
    activeCat: 'ALL',
    activeSrc: 'ALL',
    searchQ: '',
    page: 1
  };

  // 请购审批与配送明细跨日关联（A岗: HJF+OST(新) ｜ B岗: KPS）
  const PR_SRC_CFG = [
    { src: 'hjf',       label: 'HJF',     desk: 'hjf_ost',     db: 'HJF_Ledger_DB_v292', key: 'hjf_proc_approvals_v1',       d1: 'hjf_ledger_db',       iframeId: 'wb-hjf-iframe',       masterKey: 'hjf_master_records_v292' },
    { src: 'ost_vnext', label: 'OST(新)', desk: 'hjf_ost',     db: 'OST_Ledger_DB_v1',   key: 'ost_vnext_proc_approvals_v1', d1: 'ost_vnext_ledger_db', iframeId: 'wb-ost-embed-iframe', masterKey: 'ost_vnext_master_records_v1' },
    { src: 'kps',       label: 'KPS',     desk: 'kps_bjl_ckm', db: 'KPS_Ledger_DB_v1',   key: 'kps_proc_approvals_v1',       d1: 'kps_ledger_db',       iframeId: 'wb-kps-iframe',       masterKey: 'kps_master_records_v1' }
  ];
  const PR_HOLD_KEYS = {
    hjf_ost: 'hjf_deliv_pr_hold_v1',
    kps_bjl_ckm: 'kps_deliv_pr_hold_v1'
  };
  const prState = {
    items: { hjf: [], ost_vnext: [], kps: [] },
    loaded: { hjf: false, ost_vnext: false, kps: false },
    byDesk: {
      hjf_ost: { manualBinds: {}, manualUnbinds: {}, heldDocs: {}, splitSlips: {}, prOutDates: {}, recentActions: [] },
      kps_bjl_ckm: { manualBinds: {}, manualUnbinds: {}, heldDocs: {}, splitSlips: {}, prOutDates: {}, recentActions: [] }
    },
    lastSyncedAt: ''
  };

  function getState(mode) {
    return buckets[mode] || buckets.hjf;
  }

  function getStoreKey(mode) {
    if (mode === 'kps') return KPS_14COL_CONFIG.dedupStorageKey;
    if (mode === 'bjl') return 'bjl_16col_dedup_v1';
    if (mode === 'ckm') return 'ckm_16col_dedup_v1';
    if (mode === 'ost') return 'ost_17col_dedup_v1';
    if (mode === 'ost_vnext') return 'ost_vnext_16col_dedup_v1';
    return 'mod_16col_yellow';
  }

  function normIsoDateAny(val) {
    if (val == null || val === '') return '';
    const s = String(val).trim();
    if (/^\d{5}(?:\.\d+)?$/.test(s)) {
      const serial = Number(s);
      if (serial > 20000 && serial < 80000) {
        const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
        if (!isNaN(d.getTime())) {
          return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
        }
      }
    }
    const m4 = s.match(/(\d{4})[.\-\/年](\d{1,2})[.\-\/月](\d{1,2})/);
    if (m4) return `${m4[1]}-${String(m4[2]).padStart(2, '0')}-${String(m4[3]).padStart(2, '0')}`;
    const m2 = s.match(/^(\d{2})[.\-\/](\d{1,2})[.\-\/](\d{1,2})$/);
    if (m2) return `20${m2[1]}-${String(m2[2]).padStart(2, '0')}-${String(m2[3]).padStart(2, '0')}`;
    const fmt = U.formatDate ? U.formatDate(val) : '';
    const mf = String(fmt || '').match(/(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
    if (mf) return `${mf[1]}-${String(mf[2]).padStart(2, '0')}-${String(mf[3]).padStart(2, '0')}`;
    return fmt || s;
  }

  function fmtCnDate(iso) {
    const d = normIsoDateAny(iso);
    const m = d.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return d;
    return `${m[1]}年${Number(m[2])}月${Number(m[3])}日`;
  }

  function parseQty(val) {
    return typeof U.parseNum === 'function' ? U.parseNum(val) : (Number(val) || 0);
  }

  function makeRowSig(r, mode) {
    if (mode === 'kps') {
      return [r[0], r[1], r[2], r[4], r[5], r[8], r[13], r[12], r[9]].map(v => String(v ?? '').trim()).join('|');
    }
    if (mode === 'ost') {
      // OST 16列（无序号）: [单号, 日期, 仓库, 出库类别, 部门, 材料编码, 材料名称, 单位, 实发数量, 备注, 行备注, 是否配送, 黄单, 备注2, 欠请购, 货位]
      const row = (Array.isArray(r) && r.length === 17) ? r.slice(1) : r;
      return [row[0], row[1], row[2], row[4], row[5], row[8], row[15], row[9], row[10]].map(v => String(v ?? '').trim()).join('|');
    }
    return [r[1], r[2], r[3], r[5], r[6], r[9], r[15], r[10], r[11]].map(v => String(v ?? '').trim()).join('|');
  }

  function getSeenTotalCount(st) {
    return Object.values((st && st.seenCounts) || {}).reduce((s, n) => s + (Number(n) || 0), 0);
  }

  function persistState(mode) {
    if (mode === 'offbook') {
      WB.Store.save('offbook_12col_v1', {
        excelRows: offState.excelRows,
        linkedOverrides: offState.linkedOverrides,
        hiddenLinkedIds: offState.hiddenLinkedIds,
        sourceName: offState.sourceName,
        p4RefItems: offState.p4RefItems,
        p4RefSource: offState.p4RefSource,
        activeGroup: offState.activeGroup,
        dateFilter: offState.dateFilter
      });
      return;
    }
    const st = getState(mode);
    WB.Store.save(getStoreKey(mode), {
      mainRows: st.mainRows,
      selfRows: st.selfRows,
      sourceName: st.sourceName,
      dedupEnabled: st.dedupEnabled,
      seenCounts: st.seenCounts,
      lastTotalCount: st.lastTotalCount,
      lastSkippedCount: st.lastSkippedCount
    });
  }

  function isCivilEngDept(deptRaw) {
    return String(deptRaw || '').includes('施工管理部');
  }

  function isSelfPickupRowByMode(row, mode) {
    if (!Array.isArray(row)) return false;
    const isKps = mode === 'kps';
    const isOst = mode === 'ost';
    const wh = String(row[isKps || isOst ? 2 : 3] || '').trim();
    const dept = String(row[isKps || isOst ? 4 : 5] || '').trim();
    const name = String(row[isKps || isOst ? 6 : 7] || '').trim();
    const qty = parseQty(row[isKps || isOst ? 8 : 9]);
    const rem = String(row[isKps ? 12 : (isOst ? 9 : 10)] || '').trim();
    const lrem = String(row[isKps ? 9 : (isOst ? 10 : 11)] || '').trim();
    const loc = String(row[isKps ? 13 : 15] || '').trim();
    const combined = `${rem} ${lrem}`;
    if (qty < 0 || lrem === 'KP-J' || lrem === 'BJ-J') return false;
    if (DESK_A_MODES.includes(mode) && isDeskAExcludedLoc(loc)) return false;
    if (isCivilEngDept(dept)) return true; // 施工管理部全部为自取（含「施工管理部公共」等）
    return (wh === '通用仓' || wh === '综合仓') && combined.includes('自取') && !combined.includes('补单')
      && !EXCLUDE_LOCS.has(loc) && !isExcludedGasOrOil(name);
  }

  async function hydrateBucket(mode) {
    const st = getState(mode);
    const saved = await WB.Store.load(getStoreKey(mode));
    if (saved) {
      const isDeskAMode = DESK_A_MODES.includes(mode);
      let loadedMain = Array.isArray(saved.mainRows) ? saved.mainRows : [];
      // 兼容旧版 OST 17列（含序号）缓存 → 自动裁掉首列序号转为 16列
      if (mode === 'ost') {
        loadedMain = loadedMain.map(r => (Array.isArray(r) && r.length === 17) ? r.slice(1) : r);
      }
      // 负数数量（回冲/退库）自动清空「是否配送」并标「回冲」；施工管理部全部为自取（不计配送）；A岗指定排除货位留空「是否配送」
      loadedMain.forEach(r => {
        if (!Array.isArray(r)) return;
        const qIdx = isHjf16Mode(mode) ? 9 : 8;
        const deptIdx = (mode === 'kps' || mode === 'ost') ? 4 : 5;
        const dIdx = mode === 'kps' ? 10 : (mode === 'ost' ? 11 : 12);
        const locIdx = mode === 'kps' ? 13 : 15;
        const yIdx = dIdx + 1;
        if (r[qIdx] !== '' && r[qIdx] != null && parseQty(r[qIdx]) < 0) {
          r[dIdx] = '';
          r[yIdx] = '回冲';
        } else if (isCivilEngDept(r[deptIdx]) || (isDeskAMode && isDeskAExcludedLoc(r[locIdx]))) {
          r[dIdx] = '';
        }
      });
      st.mainRows = loadedMain;
      let loadedSelf = Array.isArray(saved.selfRows) ? saved.selfRows : [];
      if (mode === 'ost') {
        loadedSelf = loadedSelf.map(r => (Array.isArray(r) && r.length === 17) ? r.slice(1) : r);
      }
      if (isDeskAMode) {
        loadedSelf = loadedSelf.filter(r => !Array.isArray(r) || !isDeskAExcludedLoc(r[15]));
      }
      loadedSelf.forEach(r => {
        if (!Array.isArray(r)) return;
        const deptIdx = (mode === 'kps' || mode === 'ost') ? 4 : 5;
        const dIdx = mode === 'kps' ? 10 : (mode === 'ost' ? 11 : 12);
        if (isCivilEngDept(r[deptIdx])) r[dIdx] = '';
      });
      // 旧版 OST/KPS 缓存无 selfRows 时自动派生；已有缓存也补齐所有未收录的「施工管理部」自取行
      if (!loadedSelf.length && loadedMain.length && !isHjf16Mode(mode)) {
        loadedSelf = loadedMain.filter(r => isSelfPickupRowByMode(r, mode)).map(r => [...r]);
      } else if (loadedMain.length) {
        const selfKey = r => JSON.stringify(r);
        const existingKeys = new Set(loadedSelf.map(selfKey));
        loadedMain.forEach(r => {
          if (isSelfPickupRowByMode(r, mode) && isCivilEngDept(r[(mode === 'kps' || mode === 'ost') ? 4 : 5])) {
            const k = selfKey(r);
            if (!existingKeys.has(k)) {
              existingKeys.add(k);
              loadedSelf.push([...r]);
            }
          }
        });
      }
      st.selfRows = loadedSelf;
      st.sourceName = saved.sourceName || '';
      if (typeof saved.dedupEnabled === 'boolean') st.dedupEnabled = saved.dedupEnabled;
      st.seenCounts = (saved.seenCounts && typeof saved.seenCounts === 'object') ? saved.seenCounts : {};
      st.lastTotalCount = Number(saved.lastTotalCount) || st.mainRows.length;
      st.lastSkippedCount = Number(saved.lastSkippedCount) || 0;
    }
    st._loaded = true;
  }

  async function hydrateOffbook(forceSyncGas = false) {
    if (!offState._loaded) {
      const saved = await WB.Store.load('offbook_12col_v1');
      if (saved) {
        offState.excelRows = Array.isArray(saved.excelRows) ? saved.excelRows : [];
        offState.linkedOverrides = (saved.linkedOverrides && typeof saved.linkedOverrides === 'object') ? saved.linkedOverrides : {};
        offState.hiddenLinkedIds = Array.isArray(saved.hiddenLinkedIds) ? saved.hiddenLinkedIds : [];
        offState.sourceName = saved.sourceName || '';
        offState.p4RefItems = Array.isArray(saved.p4RefItems) ? saved.p4RefItems : [];
        offState.p4RefSource = saved.p4RefSource || '';
        rebuildP4RefSets();
        if (['hjf_ost', 'kps_bjl_ckm', 'p4', 'self', 'all'].includes(saved.activeGroup)) offState.activeGroup = saved.activeGroup;
        if (saved.dateFilter) {
          offState.dateFilter = saved.dateFilter;
        } else {
          const xlDates = Array.from(new Set(offState.excelRows.map(x => x.isoDate).filter(Boolean)));
          offState.dateFilter = xlDates.length === 1 ? xlDates[0] : 'ALL';
        }
      }
      offState._loaded = true;
    }
    if (forceSyncGas || !offState.lastLinkedAt) {
      await syncGasBorrowLinkedRows(true);
    }
  }

  async function syncGasBorrowLinkedRows(silent = false) {
    try {
      const gb = await WB.Store.load('mod_gas_borrow');
      const recs = (gb && Array.isArray(gb.records)) ? gb.records : [];
      const linked = [];
      recs.forEach(r => {
        if (!r || !r.inLedger) return;
        const isoDate = normIsoDateAny(r.date);
        const cnDate = fmtCnDate(isoDate);
        const deptPerson = r.deptPersonOverride != null
          ? String(r.deptPersonOverride).trim()
          : [r.dept, r.person].map(s => String(s || '').trim()).filter(Boolean).join(' ');
        const isOst = r.company === 'OST' || /\bOST\b/i.test(deptPerson) || /\bOST\b/i.test(String(r.dept || ''));
        const company = isOst ? 'OST' : 'HJF';
        if (r.kind === 'gas') {
          const first = (r.items && r.items[0]) || {};
          linked.push({
            id: `gb_${r.id}_0`,
            origin: 'gas_borrow',
            isoDate,
            cnDate,
            code: first.code || '',
            name: r.gasType || first.name || '氧气',
            indo: first.indo || '',
            model: first.model || '',
            unit: first.unit || '瓶',
            qty: parseQty(r.bottles || first.qty),
            deptPerson,
            loc: r.loc || first.loc || '',
            extra1: first.extra1 || '',
            extra2: first.extra2 || '',
            remark: r.remark || '',
            company,
            group: 'hjf_ost',
            isDelivery: false, // 气体不计入配送分类
            isSelfPickup: false,
            yellowRec: '',
            docKey: `GB:${r.id}`,
            isGas: true
          });
        } else {
          (r.items || []).forEach((it, idx) => {
            if (!it || it._isPersonRow || it._isCcRow) return;
            if (!(it.name || it.code || it.model || it.qty || it.remark)) return;
            const isSelf = isOffbookSelfPickup([it.remark, it.model, it.extra1, it.extra2, deptPerson, r.dept, it.loc, it.name], '');
            linked.push({
              id: `gb_${r.id}_${idx}`,
              origin: 'gas_borrow',
              isoDate,
              cnDate,
              code: it.code || '',
              name: it.name || '',
              indo: it.indo || '',
              model: it.model || '',
              unit: it.unit || '',
              qty: it.qty === '' || it.qty == null ? '' : parseQty(it.qty),
              deptPerson,
              loc: it.loc || '',
              extra1: it.extra1 || '',
              extra2: it.extra2 || '',
              remark: it.remark || '',
              company,
              group: 'hjf_ost',
              isDelivery: !isSelf,
              isSelfPickup: isSelf,
              yellowRec: '',
              docKey: `GB:${r.id}`,
              isGas: false
            });
          });
        }
      });
      offState.linkedRows = linked;
      offState.lastLinkedAt = new Date().toTimeString().slice(0, 8);
      if (!silent) U.toast(`已同步气体/不在帐总账 ${linked.length} 行`, 'success');
    } catch (_) {
      if (!silent) U.toast('同步气体/不在帐总账失败', 'warn');
    }
  }

  const OFFBOOK_STD_DEPTS = [
    { std: '电炉一车间', keys: ['电炉一车间', '电炉一', '1#电炉', '2#电炉', '3#电炉', '4#电炉', 'FURNACE 1'] },
    { std: '电炉二车间', keys: ['电炉二车间', '电炉二', '5#电炉', '6#电炉', '7#电炉', '8#电炉', '电路二车间', 'FURNACE 2'] },
    { std: '回转窑一车间', keys: ['回转窑一车间', '回转窑一', '窑一', 'ROTARY KILN 1', 'KILN 1'] },
    { std: '回转窑二车间', keys: ['回转窑二车间', '回转窑二', '窑二', 'ROTARY KILN 2', 'KILN 2'] },
    { std: '机修车间', keys: ['机修车间', '机修', '检修车间', 'FABRIKASI'] },
    { std: '维修车间', keys: ['维修车间', '综合维修', '维修部', 'MAINTENANCE'] },
    { std: '煤气站一车间', keys: ['煤气站一车间', '煤气站一', '煤气一', 'GAS STATION 1'] },
    { std: '煤气站二车间', keys: ['煤气站二车间', '煤气站二', '煤气二', 'GAS STATION 2'] },
    { std: '原料一车间', keys: ['原料一车间', '原料一', 'RAW MATRIAL 1', 'RAW MATERIAL 1'] },
    { std: '原料二车间', keys: ['原料二车间', '原料二', 'RAW MATEIAL 2', 'RAW MATERIAL 2'] },
    { std: '施工管理部', keys: ['施工管理部', '土建', 'CIVIL ENGINEERING'] },
    { std: '质检部', keys: ['质检部', '化验室', '质检中心', '检化验', '实验室', 'LABOLATORIUM', 'LABORATORIUM', 'LABORATORY'] },
    { std: '火法码头', keys: ['火法码头', '码头运营中心', '码头', 'JETTY HJF', 'JETTY'] },
    { std: '设备部', keys: ['设备部', '设备科', 'EQUIPMENT'] },
    { std: '氧气站', keys: ['氧气站', '空压站', '制氧站', '制氧车间', 'OXYGEN STATION', 'OXYGEN'] },
    { std: '电仪部', keys: ['电仪部', '电力服务中心', '变电站', '供电车间', '电气车间', '电仪', 'ELEKTRIK', 'ELEKTRIX', 'ELECTRICAL'] },
    { std: '调度中心', keys: ['调度中心', '技术调度室', '调度室', '调度', 'DISPATCH'] },
    { std: '汽修厂', keys: ['汽修厂', 'P2汽修', '运输汽修部', '汽修车间', '汽修班', '汽修', 'WORKSHOP'] },
    { std: '电厂', keys: ['电厂', '发电厂', 'POWERPLANT', 'POWER PLANT'] },
    { std: '水系统', keys: ['水系统', '水泵房', '水处理车间', '水处理', '循环水', '净水站', 'POMPA AIR'] },
    { std: '安环部', keys: ['HSE (SAFETY)', 'HSE(SAFETY)', '安环部', '安环'] },
    { std: '安全部', keys: ['安全部', '安全科', 'SAFETY'] },
    { std: '环境部', keys: ['环境部', '环保部', 'ENVIRONMENT'] },
    { std: '仓储物流部', keys: ['仓储物流部', '仓储物流', '仓储部', '物流部'] },
    { std: '诊所', keys: ['诊所', '医务室', '卫生所', 'KLINIK'] },
    { std: '中方食堂', keys: ['中方食堂', '食堂', 'HJF KITCHEN', 'KITCHEN'] },
    { std: '生产部', keys: ['生产部', 'PRODUKSI'] },
    { std: '中方行政', keys: ['中方行政', '现场人事行政', '行政部', 'ADM TKA'] },
    { std: '印方后勤服务', keys: ['印方后勤服务', '后勤服务部', '后勤服务', 'GA SERVICE TKI'] },
    { std: '印方后勤维修', keys: ['印方后勤维修', '后勤维修部', '后勤维修', 'GA MTC TKI'] },
    { std: '后勤运输', keys: ['后勤运输', '后勤运输部', '运输部', 'GA Transport'] },
    { std: '印方人事', keys: ['印方人事', 'HR TKI', '人事部'] },
    { std: 'IT', keys: ['IT部门', '信息部', '信息管理'] }
  ];

  function isOffbookSelfPickup(textParts, delivRaw = '') {
    const d = String(delivRaw || '').trim();
    if (d === '否' || /自取|补单/.test(d)) return true;
    const joined = (Array.isArray(textParts) ? textParts : [textParts]).map(v => String(v || '')).join(' ');
    return /自取|补单|施工管理部/.test(joined);
  }

  function normalizeOffbookDeptKey(rawDeptPerson) {
    const cleaned = String(rawDeptPerson || '')
      .replace(/自取|补单/g, ' ')
      .replace(/[（(]\s*(?:甲供|乙供|不在帐|在账)\s*[）)]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();
    if (!cleaned) return '未知部门';
    const up = cleaned.toUpperCase();
    let best = '';
    let bestLen = 0;
    for (const d of OFFBOOK_STD_DEPTS) {
      for (const k of d.keys) {
        const ku = k.toUpperCase();
        if (up.includes(ku) && ku.length > bestLen) {
          best = d.std;
          bestLen = ku.length;
        }
      }
    }
    if (best) return best;
    return cleaned.split(' ')[0] || cleaned;
  }

  function isExcludedGasOrOil(name) {
    const s = String(name || '');
    if (KEEP_TOOL_WORDS.some(k => s.includes(k))) return false;
    return GAS_OIL_WORDS.some(w => s.includes(w));
  }

  function isFiveGasItem(name, code) {
    const s = String(name || '').toUpperCase();
    const c = String(code || '').trim();
    if (['05000120340', '05000121046', '05000084050', '05000119579', '05000084051'].includes(c)) return true;
    if (KEEP_TOOL_WORDS.some(k => s.includes(k))) return false;
    return FIVE_GAS_WORDS.some(w => s.includes(w.toUpperCase()));
  }

  /** 统一货位判别：6104CD=钢材(gen_1/P3)，6105 或 GD1-YZ=油脂(gen_2/P7)，彻底去掉按字猜测 */
  function matchLocSteelOrOil(locRaw) {
    const loc = String(locRaw || '').toUpperCase().trim();
    if (!loc) return '';
    if (loc.includes('6104CD')) return 'gen_1';
    if (loc.includes('GD1-YZ') || /(^|[\s\-_,/])6105/.test(loc)) return 'gen_2';
    return '';
  }

  function rebuildStockLocIndex() {
    const steelCodes = new Set();
    const oilCodes = new Set();
    const codeLocMap = new Map();
    const rawLocsByCode = new Map();
    const registerEntry = (codeRaw, locRaw) => {
      const code = normP4Compact(codeRaw);
      if (!code || code.length < 3 || P4_GENERIC_CODES.has(code)) return;
      const locStr = String(locRaw || '').trim();
      if (!locStr) return;
      const parts = locStr.split(/[\/|,;；]+/).map(s => s.trim()).filter(Boolean);
      const candidates = parts.length ? parts : [locStr];
      if (!rawLocsByCode.has(code)) rawLocsByCode.set(code, new Set());
      const rawSet = rawLocsByCode.get(code);
      for (const lp of candidates) {
        if (lp) rawSet.add(lp);
        const hit = matchLocSteelOrOil(lp);
        if (hit === 'gen_1') {
          steelCodes.add(code);
          if (!codeLocMap.has(code)) codeLocMap.set(code, lp);
        } else if (hit === 'gen_2') {
          oilCodes.add(code);
          if (!codeLocMap.has(code)) codeLocMap.set(code, lp);
        }
      }
    };

    // 1) 手动导入的现存量货位表
    (stockLocState.manualItems || []).forEach(it => it && registerEntry(it.code, it.loc));
    // 2) 自动读取的 HJF_Ledger_DB_v292 现存量（hjf_stock_base_v1 / hjf_off_stock_total_v1 / p3 / gd1）
    (stockLocState.hjfDbItems || []).forEach(it => it && registerEntry(it.code, it.loc));
    // 2b) 自动读取的 OST_Ledger_DB_v1 现存量
    (stockLocState.ostVnextDbItems || []).forEach(it => it && registerEntry(it.code, it.loc));
    // 3) 已导入的 HJF / OST(新) 16列出库单（r[6]=物料编码, r[15]=货位编码）
    (buckets.hjf.mainRows || []).forEach(r => {
      if (Array.isArray(r) && r.length >= 16) registerEntry(r[6], r[15]);
    });
    (buckets.ost_vnext.mainRows || []).forEach(r => {
      if (Array.isArray(r) && r.length >= 16) registerEntry(r[6], r[15]);
    });

    stockLocState.steelCodes = steelCodes;
    stockLocState.oilCodes = oilCodes;
    stockLocState.codeLocMap = codeLocMap;
    stockLocState.rawLocsByCode = rawLocsByCode;
  }

  function lookupStockLocCategory(codeRaw) {
    const code = normP4Compact(codeRaw);
    if (!code || code.length < 3 || P4_GENERIC_CODES.has(code)) return null;
    if (stockLocState.steelCodes.has(code)) {
      return { catId: 'gen_1', source: '现存量', matchedLoc: stockLocState.codeLocMap.get(code) || '6104CD' };
    }
    if (stockLocState.oilCodes.has(code)) {
      return { catId: 'gen_2', source: '现存量', matchedLoc: stockLocState.codeLocMap.get(code) || '6105' };
    }
    return null;
  }

  function isPrExcludedForDeskA(codeRaw, rawWh, rawLoc) {
    if (rawLoc && isDeskAExcludedLoc(rawLoc)) return true;
    const whParen = String(rawWh || '').match(/[（(]([^（）()]+)[）)]/);
    if (whParen && isDeskAExcludedLoc(whParen[1])) return true;
    const code = normP4Compact(codeRaw);
    if (code && stockLocState.rawLocsByCode && stockLocState.rawLocsByCode.has(code)) {
      const locs = Array.from(stockLocState.rawLocsByCode.get(code));
      if (locs.length > 0 && locs.every(lp => isDeskAExcludedLoc(lp))) return true;
    }
    return false;
  }

  async function hydrateStockLocManual() {
    try {
      const saved = await WB.Store.load(STOCK_LOC_STORE_KEY);
      if (saved && typeof saved === 'object') {
        stockLocState.manualItems = Array.isArray(saved.items) ? saved.items : [];
        stockLocState.manualSource = saved.sourceName || '';
      }
    } catch {}
    rebuildStockLocIndex();
  }

  async function readHjfStockLocFromIdb() {
    const found = [];
    if (typeof indexedDB === 'undefined') return found;
    try {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('HJF_Ledger_DB_v292', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const getKey = key => new Promise(resolve => {
        try {
          const tx = db.transaction('kv', 'readonly');
          const req = tx.objectStore('kv').get(key);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch { resolve(null); }
      });
      const [inStock, offStock, p3Items, gd1Items] = await Promise.all([
        getKey('hjf_stock_base_v1'),
        getKey('hjf_off_stock_total_v1'),
        getKey('hjf_p3_items_v292'),
        getKey('hjf_gd1_items_v292')
      ]);
      try { db.close(); } catch {}

      (Array.isArray(inStock) ? inStock : []).forEach(it => {
        if (!it || !it.code) return;
        const locs = Array.isArray(it.locList) && it.locList.length
          ? it.locList.join(' / ')
          : String(it.locs || it.loc || '');
        if (locs) found.push({ code: it.code, loc: locs });
      });
      [offStock, p3Items, gd1Items].forEach(arr => {
        (Array.isArray(arr) ? arr : []).forEach(it => {
          if (!it || !it.code) return;
          const loc = String(it.loc || it.location || '');
          if (loc) found.push({ code: it.code, loc });
        });
      });
    } catch {}
    return found;
  }

  async function readOstVnextStockLocFromIdb() {
    const found = [];
    if (typeof indexedDB === 'undefined') return found;
    try {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open('OST_Ledger_DB_v1', 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const getKey = key => new Promise(resolve => {
        try {
          const tx = db.transaction('kv', 'readonly');
          const req = tx.objectStore('kv').get(key);
          req.onsuccess = () => resolve(req.result || null);
          req.onerror = () => resolve(null);
        } catch { resolve(null); }
      });
      const [inStock, offStock, p3Items, gd1Items] = await Promise.all([
        getKey('ost_vnext_stock_base_v1'),
        getKey('ost_vnext_off_stock_total_v1'),
        getKey('ost_vnext_p3_items_v1'),
        getKey('ost_vnext_gd1_items_v1')
      ]);
      try { db.close(); } catch {}
      (Array.isArray(inStock) ? inStock : []).forEach(it => {
        if (!it || !it.code) return;
        const locs = Array.isArray(it.locList) && it.locList.length ? it.locList.join(' / ') : String(it.locs || it.loc || '');
        if (locs) found.push({ code: it.code, loc: locs });
      });
      [offStock, p3Items, gd1Items].forEach(arr => {
        (Array.isArray(arr) ? arr : []).forEach(it => {
          if (!it || !it.code) return;
          const loc = String(it.loc || it.location || '');
          if (loc) found.push({ code: it.code, loc });
        });
      });
    } catch {}
    return found;
  }

  async function syncHjfStockLocIndex(silent = true) {
    await hydrateStockLocManual();
    const [dbItems, ostVnItems] = await Promise.all([readHjfStockLocFromIdb(), readOstVnextStockLocFromIdb()]);
    stockLocState.hjfDbItems = dbItems;
    stockLocState.ostVnextDbItems = ostVnItems;
    stockLocState.lastSyncedAt = new Date().toTimeString().slice(0, 5);
    rebuildStockLocIndex();
    if (!silent) {
      U.toast(`已同步现存量货位：6104CD ${stockLocState.steelCodes.size} 项 / 6105 ${stockLocState.oilCodes.size} 项`, 'success');
    }
    return { steel: stockLocState.steelCodes.size, oil: stockLocState.oilCodes.size };
  }

  function getLocalTodayIso() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function normPrMatCode(v) {
    const s = String(v == null ? '' : v).replace(/^'+/, '').trim();
    if (!s) return '';
    if (/^[1-9]\d{9}$/.test(s)) return '0' + s;
    return s;
  }

  function normPrDeptCore(v) {
    return String(v == null ? '' : v)
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/\s+/g, '')
      .trim()
      .toUpperCase();
  }

  function normPrMatName(v) {
    return String(v == null ? '' : v)
      .replace(/^[\[【]停用[\]】]/, '')
      .replace(/\s+/g, '')
      .trim()
      .toUpperCase();
  }

  function getPrKey(src, p) {
    return `${src}|${(p && (p.id || p.sig)) || ''}`;
  }

  function getPrResolvedDate(p) {
    if (p && p.resolvedDate && /^20\d{2}-\d{2}-\d{2}$/.test(p.resolvedDate)) return p.resolvedDate;
    const upd = String((p && p.updatedAt) || '').trim();
    const m = upd.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
    if (m) return `${m[1]}-${m[2].padStart(2, '0')}-${m[3].padStart(2, '0')}`;
    return getLocalTodayIso();
  }

  function daysBetweenIso(d1, d2) {
    if (!/^20\d{2}-\d{2}-\d{2}$/.test(d1 || '') || !/^20\d{2}-\d{2}-\d{2}$/.test(d2 || '')) return 999;
    const t1 = Date.parse(d1 + 'T00:00:00Z');
    const t2 = Date.parse(d2 + 'T00:00:00Z');
    return Math.round(Math.abs(t1 - t2) / 86400000);
  }

  function doesPrMatchItem(prMeta, item, fallbackDept = '', ignoreDept = false) {
    if (!prMeta || !item) return false;
    if (!ignoreDept) {
      const pd = normPrDeptCore(prMeta.dept);
      const id = normPrDeptCore(item.dept || fallbackDept);
      if (pd && id && pd !== id && !(pd.length >= 2 && id.length >= 2 && (pd.includes(id) || id.includes(pd)))) return false;
    }
    const pc = normPrMatCode(prMeta.code);
    const ic = normPrMatCode(item.code);
    if (pc && ic) return pc === ic;
    const pn = normPrMatName(prMeta.name);
    const inm = normPrMatName(item.name);
    if (!pn || !inm) return false;
    return pn === inm || (pn.length >= 2 && inm.length >= 2 && (pn.includes(inm) || inm.includes(pn)));
  }

  function prOpenKv(dbName) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error || new Error('IDB打开失败'));
    });
  }

  async function readPrApprovalsFromIdb(cfg) {
    if (typeof indexedDB === 'undefined') return null;
    try {
      const db = await prOpenKv(cfg.db);
      const val = await new Promise(resolve => {
        const tx = db.transaction('kv', 'readonly');
        const rq = tx.objectStore('kv').get(cfg.key);
        rq.onsuccess = () => resolve(Array.isArray(rq.result) ? rq.result : []);
        rq.onerror = () => resolve([]);
      });
      try { db.close(); } catch {}
      return val;
    } catch {
      return null;
    }
  }

  function parsePrTs(p) {
    if (!p || typeof p !== 'object') return 0;
    if (typeof p.updatedTs === 'number' && Number.isFinite(p.updatedTs) && p.updatedTs > 0) return p.updatedTs;
    const s = String(p.updatedAt || p.createdAt || '').trim();
    if (!s) return 0;
    const t = Date.parse(s.replace(/-/g, '/'));
    return Number.isFinite(t) ? t : 0;
  }

  function mergePrLists(localArr, remoteArr) {
    const map = new Map();
    const put = p => {
      if (!p || typeof p !== 'object') return;
      const k = p.id || p.sig;
      if (!k) return;
      const prev = map.get(k);
      if (!prev) { map.set(k, p); return; }
      const pTs = parsePrTs(p);
      const prevTs = parsePrTs(prev);
      map.set(k, pTs > prevTs ? { ...prev, ...p } : { ...p, ...prev });
    };
    (localArr || []).forEach(put);
    (remoteArr || []).forEach(put);
    return Array.from(map.values());
  }

  async function hydratePrHoldDesk(desk) {
    const key = PR_HOLD_KEYS[desk];
    if (!key) return;
    try {
      const saved = await WB.Store.load(key);
      if (saved && typeof saved === 'object') {
        prState.byDesk[desk] = {
          manualBinds: (saved.manualBinds && typeof saved.manualBinds === 'object') ? saved.manualBinds : {},
          manualUnbinds: (saved.manualUnbinds && typeof saved.manualUnbinds === 'object') ? saved.manualUnbinds : {},
          heldDocs: (saved.heldDocs && typeof saved.heldDocs === 'object') ? saved.heldDocs : {},
          splitSlips: (saved.splitSlips && typeof saved.splitSlips === 'object') ? saved.splitSlips : {},
          prOutDates: (saved.prOutDates && typeof saved.prOutDates === 'object') ? saved.prOutDates : {},
          recentActions: Array.isArray(saved.recentActions) ? saved.recentActions.slice(0, 20) : []
        };
      }
    } catch {}
  }

  function persistPrHoldDesk(desk) {
    const key = PR_HOLD_KEYS[desk];
    if (!key) return;
    WB.Store.save(key, prState.byDesk[desk]);
  }

  function pushPrRecentAction(desk, entry) {
    const store = prState.byDesk[desk];
    if (!store || !entry || !entry.prKey) return;
    const prev = Array.isArray(store.recentActions) ? store.recentActions : [];
    store.recentActions = [entry, ...prev.filter(x => x && x.prKey !== entry.prKey)].slice(0, 20);
    persistPrHoldDesk(desk);
  }

  function getPrEffectiveOutDate(pr, store) {
    if (!pr) return '';
    const map = (store && store.prOutDates && typeof store.prOutDates === 'object') ? store.prOutDates : null;
    const ov = (map && pr.prKey && /^20\d{2}-\d{2}-\d{2}$/.test(String(map[pr.prKey] || ''))) ? String(map[pr.prKey]) : '';
    if (ov) return ov;
    if (pr.createdDate && /^20\d{2}-\d{2}-\d{2}$/.test(pr.createdDate)) return pr.createdDate;
    return pr.prDate || '';
  }

  function buildPrLookup(deskGroup) {
    const byKey = new Map();
    const bySig = new Map();
    const pendingList = [];
    PR_SRC_CFG.filter(c => c.desk === deskGroup).forEach(cfg => {
      (prState.items[cfg.src] || []).forEach(p => {
        if (!p || (p.status !== 'pending' && p.status !== 'approved' && p.status !== 'rejected')) return;
        const pk = getPrKey(cfg.src, p);
        const rawCreated = normIsoDateAny(p.createdAt) || normIsoDateAny(p.row && p.row._intakeDate);
        const rec = {
          src: cfg.src,
          label: cfg.label,
          prKey: pk,
          prId: p.id || '',
          prSig: p.sig || '',
          status: p.status,
          resolvedDate: (p.status === 'approved' || p.status === 'rejected') ? getPrResolvedDate(p) : '',
          prDate: normIsoDateAny(p.row && p.row.date),
          createdDate: /^20\d{2}-\d{2}-\d{2}$/.test(rawCreated || '') ? rawCreated : '',
          dept: String((p.row && p.row.dept) || '').trim(),
          code: normPrMatCode(p.row && p.row.code),
          name: String((p.row && p.row.name) || '').trim(),
          qty: (p.row && p.row.qty !== undefined) ? p.row.qty : '',
          unit: String((p.row && p.row.unit) || '').trim(),
          raw: p
        };
        byKey.set(pk, rec);
        if (rec.prSig) bySig.set(`${cfg.src}|${rec.prSig}`, rec);
        if (rec.status === 'pending') pendingList.push(rec);
      });
    });
    return { byKey, bySig, pendingList };
  }

  function resolvePrBinding(lookup, b) {
    if (!b) return null;
    if (lookup.byKey.has(b.prKey)) return lookup.byKey.get(b.prKey);
    if (b.prSig && lookup.bySig.has(`${b.src}|${b.prSig}`)) return lookup.bySig.get(`${b.src}|${b.prSig}`);
    return null;
  }

  function inferOffbookSubComp(it, isDeskB) {
    const raw = String((it && it.company) || '').toUpperCase().trim();
    const ctx = [it && it.company, it && it.deptPerson, it && it.remark, it && it.code].map(v => String(v || '')).join(' ');
    if (isDeskB) {
      if (raw === 'CKM' || /\bCKM\b/i.test(ctx)) return 'ckm';
      if (raw === 'BJL' || /\bBJL\b/i.test(ctx)) return 'bjl';
      return 'kps';
    }
    if (raw === 'OST' || /\bOST\b|^OST-/i.test(ctx) || /HSE\s*\(?\s*SAFETY\s*\)?/i.test(ctx)) return 'ost';
    return 'hjf';
  }

  function getDocSourceKey(doc) {
    if (!doc) return '';
    if (doc.src === 'offbook') return `off_${doc.subComp || 'hjf'}`;
    return doc.src;
  }

  function formatDocSourceLabel(doc) {
    if (!doc) return '';
    if (doc.src === 'offbook') return `不在帐·${String(doc.subComp || 'hjf').toUpperCase()}`;
    if (doc.src === 'ost_vnext') return 'OST(新)';
    return String(doc.src || '').toUpperCase();
  }

  function normalizeDateFilterObj(f) {
    if (!f || f === 'ALL') return { dates: [], start: '', end: '' };
    if (typeof f === 'string') {
      const s = f.trim();
      return s && s !== 'ALL' ? { dates: [s], start: '', end: '' } : { dates: [], start: '', end: '' };
    }
    return {
      dates: Array.isArray(f.dates) ? Array.from(new Set(f.dates.map(v => String(v || '').trim()).filter(Boolean))).sort() : [],
      start: String(f.start || '').trim(),
      end: String(f.end || '').trim()
    };
  }

  function isDateFilterAll(f) {
    const o = normalizeDateFilterObj(f);
    return !o.dates.length && !o.start && !o.end;
  }

  function getDateFilterUpperBound(f) {
    const o = normalizeDateFilterObj(f);
    if (o.dates.length) return o.dates[o.dates.length - 1];
    if (o.end) return o.end;
    if (o.start) return o.start;
    return '';
  }

  function matchesDateFilter(isoDate, f) {
    const o = normalizeDateFilterObj(f);
    if (!o.dates.length && !o.start && !o.end) return true;
    const d = String(isoDate || '').trim();
    if (o.dates.length) return o.dates.includes(d);
    if (!d) return false;
    if (o.start && d < o.start) return false;
    if (o.end && d > o.end) return false;
    return true;
  }

  function formatDateFilterLabel(f) {
    const o = normalizeDateFilterObj(f);
    if (o.dates.length === 1) return o.dates[0];
    if (o.dates.length > 1) return `已选 ${o.dates.length} 天`;
    if (o.start && o.end) return o.start === o.end ? o.start : `${o.start.slice(5)}~${o.end.slice(5)}`;
    if (o.start) return `${o.start.slice(5)}起`;
    if (o.end) return `至${o.end.slice(5)}`;
    return '全部日期';
  }

  function formatDateFilterFileTag(f) {
    const o = normalizeDateFilterObj(f);
    if (o.dates.length === 1) return o.dates[0];
    if (o.dates.length > 1) return `${o.dates[0]}等${o.dates.length}天`;
    if (o.start && o.end) return o.start === o.end ? o.start : `${o.start}_${o.end}`;
    if (o.start) return `${o.start}起`;
    if (o.end) return `至${o.end}`;
    return '全部';
  }

  const _openDatePopovers = new Set();

  function renderMultiDatePickerHtml(idPrefix, availDates, dateCountsMap, filterObj) {
    const o = normalizeDateFilterObj(filterObj);
    const label = formatDateFilterLabel(o);
    const isAll = !o.dates.length && !o.start && !o.end;
    const isOpen = _openDatePopovers.has(idPrefix);
    const checkedSet = new Set(o.dates);
    return `
      <div class="m1-mdp-wrap" data-mdp="${idPrefix}" style="position:relative;display:inline-block;">
        <button type="button" class="btn ${isAll ? '' : 'btn-primary'}" id="${idPrefix}-btn" style="height:30px;padding:0 9px;font-size:12px;">📅 ${U.escHtml(label)} ▾</button>
        <div id="${idPrefix}-pop" style="display:${isOpen ? 'block' : 'none'};position:absolute;top:34px;left:0;z-index:1200;min-width:262px;background:#fff;border:1px solid #cbd5e1;border-radius:10px;box-shadow:0 12px 28px rgba(15,23,42,.18);padding:10px;color:#0f172a;">
          <div style="display:flex;gap:4px;flex-wrap:wrap;margin-bottom:8px;">
            <button type="button" class="btn ${isAll ? 'btn-primary' : ''}" data-mdp-preset="all" style="font-size:11px;padding:2px 7px;height:24px;">全部</button>
            <button type="button" class="btn" data-mdp-preset="1" style="font-size:11px;padding:2px 7px;height:24px;" ${availDates.length ? '' : 'disabled'}>最新1天</button>
            <button type="button" class="btn" data-mdp-preset="3" style="font-size:11px;padding:2px 7px;height:24px;" ${availDates.length ? '' : 'disabled'}>近3天</button>
            <button type="button" class="btn" data-mdp-preset="7" style="font-size:11px;padding:2px 7px;height:24px;" ${availDates.length ? '' : 'disabled'}>近7天</button>
          </div>
          <div style="display:flex;gap:4px;align-items:center;margin-bottom:8px;font-size:11.5px;">
            <input type="date" id="${idPrefix}-start" value="${U.escHtml(o.start)}" style="flex:1;min-width:0;height:26px;border:1px solid #cbd5e1;border-radius:6px;padding:0 4px;font-size:11.5px;" />
            <span>~</span>
            <input type="date" id="${idPrefix}-end" value="${U.escHtml(o.end)}" style="flex:1;min-width:0;height:26px;border:1px solid #cbd5e1;border-radius:6px;padding:0 4px;font-size:11.5px;" />
          </div>
          <div style="max-height:190px;overflow-y:auto;border:1px solid #e2e8f0;border-radius:6px;padding:4px 6px;">
            ${availDates.length ? availDates.map(dt => `
              <label style="display:flex;align-items:center;justify-content:space-between;gap:8px;padding:3px 2px;font-size:12px;cursor:pointer;">
                <span style="display:inline-flex;align-items:center;gap:6px;">
                  <input type="checkbox" data-mdp-dt="${U.escHtml(dt)}" ${checkedSet.has(dt) ? 'checked' : ''} />
                  <span>${U.escHtml(dt)}</span>
                </span>
                <span style="color:#64748b;font-size:11px;">${dateCountsMap && dateCountsMap.get(dt) != null ? dateCountsMap.get(dt) : ''}</span>
              </label>
            `).join('') : '<div style="color:#94a3b8;font-size:11.5px;text-align:center;padding:8px;">暂无日期</div>'}
          </div>
          <div style="display:flex;justify-content:flex-end;gap:6px;margin-top:8px;">
            <button type="button" class="btn btn-primary" id="${idPrefix}-done" style="font-size:11.5px;padding:2px 10px;height:25px;">完成</button>
          </div>
        </div>
      </div>
    `;
  }

  function wireMultiDatePicker(root, idPrefix, availDates, filterObj, onUpdate) {
    const wrap = root.querySelector(`[data-mdp="${idPrefix}"]`);
    const btn = root.querySelector(`#${idPrefix}-btn`);
    const pop = root.querySelector(`#${idPrefix}-pop`);
    if (!wrap || !btn || !pop) return;
    const apply = (next, closeAfter = false) => {
      if (closeAfter) _openDatePopovers.delete(idPrefix);
      else _openDatePopovers.add(idPrefix);
      onUpdate(normalizeDateFilterObj(next));
    };
    btn.onclick = (e) => {
      e.stopPropagation();
      if (_openDatePopovers.has(idPrefix)) {
        _openDatePopovers.delete(idPrefix);
        pop.style.display = 'none';
      } else {
        _openDatePopovers.add(idPrefix);
        pop.style.display = 'block';
      }
    };
    pop.onclick = (e) => e.stopPropagation();
    const doneBtn = root.querySelector(`#${idPrefix}-done`);
    if (doneBtn) doneBtn.onclick = () => { _openDatePopovers.delete(idPrefix); pop.style.display = 'none'; };
    const startInp = root.querySelector(`#${idPrefix}-start`);
    const endInp = root.querySelector(`#${idPrefix}-end`);
    if (startInp) startInp.onchange = () => apply({ dates: [], start: startInp.value, end: endInp ? endInp.value : '' }, false);
    if (endInp) endInp.onchange = () => apply({ dates: [], start: startInp ? startInp.value : '', end: endInp.value }, false);
    wrap.querySelectorAll('[data-mdp-preset]').forEach(pBtn => {
      pBtn.onclick = () => {
        const pv = pBtn.dataset.mdpPreset;
        if (pv === 'all') apply({ dates: [], start: '', end: '' }, true);
        else {
          const n = Number(pv) || 1;
          const picked = availDates.slice(0, n);
          apply({ dates: picked, start: '', end: '' }, true);
        }
      };
    });
    wrap.querySelectorAll('[data-mdp-dt]').forEach(cb => {
      cb.onchange = () => {
        const cur = new Set(normalizeDateFilterObj(filterObj).dates);
        if (cb.checked) cur.add(cb.dataset.mdpDt);
        else cur.delete(cb.dataset.mdpDt);
        apply({ dates: Array.from(cur), start: '', end: '' }, false);
      };
    });
    if (!window.__m16MdpOutBound) {
      window.__m16MdpOutBound = true;
      document.addEventListener('click', () => {
        if (!_openDatePopovers.size) return;
        _openDatePopovers.forEach(id => {
          const p = document.getElementById(`${id}-pop`);
          if (p) p.style.display = 'none';
        });
        _openDatePopovers.clear();
      });
    }
  }

  function collectRawDeliveryDocs(deskGroup) {
    rebuildStockLocIndex();
    const isDeskB = deskGroup === 'kps_bjl_ckm';
    const availDatesSet = new Set();
    const allDocMap = new Map(); // `${src}|${docNo}` -> { src, subComp, docNo, date, dept, cats: Set, items: [] }
    const offSelfByDate = new Map();
    const stockHitByDate = new Map();

    const pushItem = (src, docNo, date, dept, wh, code, name, qty, unit, loc, rem, res, subComp = '', remark = '', lineRemark = '') => {
      if (date) availDatesSet.add(date);
      const catId = (res && typeof res === 'object') ? res.catId : res;
      const catSource = (res && typeof res === 'object') ? (res.source || '') : '';
      const matchedLoc = (res && typeof res === 'object') ? (res.matchedLoc || '') : '';
      if (catSource === '现存量') {
        stockHitByDate.set(date || '', (stockHitByDate.get(date || '') || 0) + 1);
      }
      const key = `${src}|${docNo}`;
      if (!allDocMap.has(key)) {
        allDocMap.set(key, { src, subComp: subComp || src, docNo, date, dept, cats: new Set(), items: [] });
      }
      const d = allDocMap.get(key);
      d.cats.add(catId);
      const rmk = String(remark || '').trim();
      const lrmk = String(lineRemark || '').trim();
      d.items.push({ catId, catLabel: CAT_LABEL_MAP[catId] || catId, catSource, matchedLoc, dept, wh, code, name, qty, unit, loc, rem, remark: rmk, lineRemark: lrmk });
    };

    const selfItems = [];
    const feedHjf16Self = (srcKey) => {
      (buckets[srcKey]?.selfRows || []).forEach(r => {
        const dt = normIsoDateAny(r[2]);
        const qty = r[9];
        const name = String(r[7] || '').trim();
        const code = String(r[6] || '').trim();
        const loc = String(r[15] || '').trim();
        const remark = String(r[10] || '').trim();
        const lineRemark = String(r[11] || '').trim();
        if (parseQty(qty) < 0 || isFiveGasItem(name, code)) return;
        if (!isDeskB && isDeskAExcludedLoc(loc)) return;
        if (dt) availDatesSet.add(dt);
        selfItems.push({
          src: srcKey, subComp: srcKey, date: dt,
          docNo: String(r[1] || '').trim(),
          wh: String(r[3] || '').trim(),
          dept: String(r[5] || '').trim(),
          code, name, qty,
          unit: String(r[8] || '').trim(),
          loc,
          rem: `${remark} ${lineRemark}`.trim(),
          remark,
          lineRemark
        });
      });
    };

    const feedHjf16Bucket = (srcKey) => {
      (buckets[srcKey]?.mainRows || []).forEach(r => {
        const docNo = String(r[1] || '').trim();
        const dt = normIsoDateAny(r[2]);
        const wh = String(r[3] || '').trim();
        const dept = String(r[5] || '').trim();
        const code = String(r[6] || '').trim();
        const name = String(r[7] || '').trim();
        const unit = String(r[8] || '').trim();
        const qty = r[9];
        const remark = String(r[10] || '').trim();
        const lineRemark = String(r[11] || '').trim();
        const rem = `${remark} ${lineRemark}`.trim();
        const deliv = String(r[12] || '').trim();
        const loc = String(r[15] || '').trim();
        if (!docNo || deliv !== '是' || parseQty(qty) < 0) return;
        if (wh === '自制材料仓' || isCivilEngDept(dept) || r[11] === 'KP-J' || r[11] === 'BJ-J') return;
        if (!isDeskB && isDeskAExcludedLoc(loc)) return;
        if (/自取|补单/.test(rem)) return;
        if (isFiveGasItem(name, code)) return;
        pushItem(srcKey, docNo, dt, dept, wh, code, name, qty, unit, loc, rem, resolveInbookCategory(srcKey, r), '', remark, lineRemark);
      });
    };

    if (!isDeskB) {
      feedHjf16Bucket('hjf');
      feedHjf16Bucket('ost_vnext');
      feedHjf16Self('hjf');
      feedHjf16Self('ost_vnext');
      (buckets.ost.mainRows || []).forEach(rawRow => {
        const r = (Array.isArray(rawRow) && rawRow.length === 17) ? rawRow.slice(1) : rawRow;
        const docNo = String(r[0] || '').trim();
        const dt = normIsoDateAny(r[1]);
        const wh = String(r[2] || '').trim();
        const dept = String(r[4] || '').trim();
        const code = String(r[5] || '').trim();
        const name = String(r[6] || '').trim();
        const unit = String(r[7] || '').trim();
        const qty = r[8];
        const remark = String(r[9] || '').trim();
        const lineRemark = String(r[10] || '').trim();
        const rem = `${remark} ${lineRemark}`.trim();
        const deliv = String(r[11] || '').trim();
        const loc = String(r[15] || '').trim();
        if (!docNo || wh !== '综合仓' || deliv !== '是' || parseQty(qty) < 0) return;
        if (isCivilEngDept(dept) || r[10] === 'KP-J' || r[10] === 'BJ-J') return;
        if (isDeskAExcludedLoc(loc)) return;
        if (/自取|补单/.test(rem)) return;
        if (isFiveGasItem(name, code)) return;
        pushItem('ost', docNo, dt, dept, wh, code, name, qty, unit, loc, rem, resolveInbookCategory('ost', r), '', remark, lineRemark);
      });
      (buckets.ost.selfRows || []).forEach(rawRow => {
        const r = (Array.isArray(rawRow) && rawRow.length === 17) ? rawRow.slice(1) : rawRow;
        const dt = normIsoDateAny(r[1]);
        const qty = r[8];
        const name = String(r[6] || '').trim();
        const code = String(r[5] || '').trim();
        const loc = String(r[15] || '').trim();
        const remark = String(r[9] || '').trim();
        const lineRemark = String(r[10] || '').trim();
        if (parseQty(qty) < 0 || isFiveGasItem(name, code) || isDeskAExcludedLoc(loc)) return;
        if (dt) availDatesSet.add(dt);
        selfItems.push({
          src: 'ost', subComp: 'ost', date: dt,
          docNo: String(r[0] || '').trim(),
          wh: String(r[2] || '').trim(),
          dept: String(r[4] || '').trim(),
          code, name, qty,
          unit: String(r[7] || '').trim(),
          loc,
          rem: `${remark} ${lineRemark}`.trim(),
          remark,
          lineRemark
        });
      });
    } else {
      (buckets.kps.mainRows || []).forEach(r => {
        const docNo = String(r[0] || '').trim();
        const dt = normIsoDateAny(r[1]);
        const wh = String(r[2] || '').trim();
        const dept = String(r[4] || '').trim();
        const code = String(r[5] || '').trim();
        const name = String(r[6] || '').trim();
        const unit = String(r[7] || '').trim();
        const qty = r[8];
        const lineRemark = String(r[9] || '').trim();
        const remark = String(r[12] || '').trim();
        const rem = `${lineRemark} ${remark}`.trim();
        const deliv = String(r[10] || '').trim();
        const loc = String(r[13] || '').trim();
        if (!docNo || deliv !== '是' || parseQty(qty) < 0) return;
        if (wh === '自制材料仓' || isCivilEngDept(dept) || r[9] === 'KP-J' || r[9] === 'BJ-J') return;
        if (/自取|补单/.test(rem)) return;
        if (isFiveGasItem(name, code)) return;
        pushItem('kps', docNo, dt, dept, wh, code, name, qty, unit, loc, rem, resolveInbookCategory('kps', r), '', remark, lineRemark);
      });
      (buckets.kps.selfRows || []).forEach(r => {
        const dt = normIsoDateAny(r[1]);
        const qty = r[8];
        const name = String(r[6] || '').trim();
        const code = String(r[5] || '').trim();
        const lineRemark = String(r[9] || '').trim();
        const remark = String(r[12] || '').trim();
        if (parseQty(qty) < 0 || isFiveGasItem(name, code)) return;
        if (dt) availDatesSet.add(dt);
        selfItems.push({
          src: 'kps', subComp: 'kps', date: dt,
          docNo: String(r[0] || '').trim(),
          wh: String(r[2] || '').trim(),
          dept: String(r[4] || '').trim(),
          code, name, qty,
          unit: String(r[7] || '').trim(),
          loc: String(r[13] || '').trim(),
          rem: `${lineRemark} ${remark}`.trim(),
          remark,
          lineRemark
        });
      });
      feedHjf16Bucket('bjl');
      feedHjf16Bucket('ckm');
      feedHjf16Self('bjl');
      feedHjf16Self('ckm');
    }

    const targetOffGroup = isDeskB ? 'kps_bjl_ckm' : 'hjf_ost';
    getMergedOffbookRows().forEach(it => {
      if (it.group !== targetOffGroup || it.isGas) return;
      if (!isDeskB && isDeskAExcludedLoc(it.loc)) return;
      if (it.isoDate) availDatesSet.add(it.isoDate);
      if (it.qty !== '' && it.qty != null && parseQty(it.qty) < 0) return;
      if (isFiveGasItem(it.name, it.code)) return;
      const isSelf = Boolean(it.isSelfPickup) || isOffbookSelfPickup([it.remark, it.model, it.extra1, it.extra2, it.deptPerson, it.loc, it.name], '');
      const subComp = inferOffbookSubComp(it, isDeskB);
      const offRemark = String(it.remark || '').trim();
      if (isSelf || !it.isDelivery) {
        if (isSelf) {
          offSelfByDate.set(it.isoDate || '', (offSelfByDate.get(it.isoDate || '') || 0) + 1);
          selfItems.push({
            src: 'offbook', subComp, date: it.isoDate || '',
            docNo: '-', wh: '不在帐',
            dept: normalizeOffbookDeptKey(it.deptPerson),
            code: it.code || '', name: it.name || '', qty: it.qty ?? '',
            unit: it.unit || '', loc: it.loc || '', rem: offRemark || '自取',
            remark: offRemark || '自取', lineRemark: ''
          });
        }
        return;
      }
      const res = resolveOffbookCategory(it);
      const deptKey = normalizeOffbookDeptKey(it.deptPerson);
      const groupDocKey = `${it.isoDate}|${subComp}|${deptKey}|${res.catId}`;
      pushItem('offbook', groupDocKey, it.isoDate, deptKey, '不在帐', it.code, it.name, it.qty, it.unit, it.loc, offRemark, res, subComp, offRemark, '');
    });

    return { allDocMap, availDatesSet, offSelfByDate, stockHitByDate, selfItems };
  }

  function reconcilePrHolds(deskGroup) {
    const store = prState.byDesk[deskGroup];
    if (!store) return false;
    const { allDocMap } = collectRawDeliveryDocs(deskGroup);
    const lookup = buildPrLookup(deskGroup);
    let dirty = false;
    const makeBinding = pr => ({
      prKey: pr.prKey, src: pr.src, prId: pr.prId, prSig: pr.prSig,
      dept: pr.dept, code: pr.code, name: pr.name, prDate: pr.prDate, qty: pr.qty, unit: pr.unit
    });
    const ensureHeld = (docKey, doc, binding) => {
      const catId = doc.cats.size === 1 ? Array.from(doc.cats)[0] : '';
      let h = store.heldDocs[docKey];
      if (!h) {
        h = {
          docKey,
          src: doc.src,
          docNo: doc.docNo,
          origDate: doc.date,
          catId,
          catLabel: CAT_LABEL_MAP[catId] || catId,
          dept: doc.dept,
          items: doc.items.map(it => ({ ...it })),
          prBindings: [],
          heldDate: doc.date || getLocalTodayIso(),
          updatedAt: Date.now()
        };
        store.heldDocs[docKey] = h;
        dirty = true;
      } else {
        // 用实时单据刷新明细，保留原暂存日期
        h.items = doc.items.map(it => ({ ...it }));
        h.dept = doc.dept || h.dept;
        h.catId = catId || h.catId;
        h.catLabel = CAT_LABEL_MAP[h.catId] || h.catId;
      }
      if (!h.prBindings.some(x => x.prKey === binding.prKey || (binding.prSig && x.prSig === binding.prSig && x.src === binding.src))) {
        h.prBindings.push(binding);
        h.updatedAt = Date.now();
        dirty = true;
      }
    };

    // 1) 应用手动绑定
    Object.entries(store.manualBinds || {}).forEach(([prKey, ref]) => {
      if (!ref || !ref.src || !ref.docNo) return;
      const pr = lookup.byKey.get(prKey);
      if (!pr || pr.status !== 'pending') return;
      const dk = `${ref.src}|${ref.docNo}`;
      const doc = allDocMap.get(dk);
      if (doc) ensureHeld(dk, doc, makeBinding(pr));
    });

    // 2) 自动匹配 pending 请购到同公司同日期配送单据（未手动解绑）
    lookup.pendingList.forEach(pr => {
      if (store.manualUnbinds[pr.prKey] || store.manualBinds[pr.prKey]) return;
      allDocMap.forEach((doc, dk) => {
        if (doc.src !== pr.src) return;
        if (pr.prDate && doc.date && doc.date !== pr.prDate) return;
        if (doc.items.some(it => doesPrMatchItem(pr, it, doc.dept))) {
          ensureHeld(dk, doc, makeBinding(pr));
        }
      });
    });

    // 3) 若对应公司 PR 库已成功加载且某个绑定项已被彻底删除，则清理无效绑定
    const todayMs = Date.now();
    Object.entries(store.heldDocs).forEach(([dk, h]) => {
      if (!h || !Array.isArray(h.prBindings)) { delete store.heldDocs[dk]; dirty = true; return; }
      const beforeLen = h.prBindings.length;
      h.prBindings = h.prBindings.filter(b => {
        if (store.manualUnbinds[b.prKey]) return false;
        if (prState.loaded[b.src] && !resolvePrBinding(lookup, b)) return false;
        return true;
      });
      if (h.prBindings.length !== beforeLen) dirty = true;
      const ageDays = (todayMs - Number(h.updatedAt || todayMs)) / 86400000;
      if (!h.prBindings.length || ageDays > 45) {
        delete store.heldDocs[dk];
        dirty = true;
      }
    });

    if (dirty) persistPrHoldDesk(deskGroup);
    return dirty;
  }

  async function syncProcApprovals(silent = true, pullCloud = false) {
    await Promise.all([hydratePrHoldDesk('hjf_ost'), hydratePrHoldDesk('kps_bjl_ckm')]);
    await Promise.all(PR_SRC_CFG.map(async cfg => {
      const local = await readPrApprovalsFromIdb(cfg);
      let list = Array.isArray(local) ? local : [];
      if (pullCloud || list.length === 0) {
        try {
          const r = await fetch(`/api/data/${cfg.d1}`, { credentials: 'same-origin' });
          if (r.ok) {
            const j = await r.json();
            if (j && j.ok && j.exists && j.data && Array.isArray(j.data.procApprovals)) {
              list = mergePrLists(list, j.data.procApprovals);
            }
          }
        } catch {}
      }
      prState.items[cfg.src] = list;
      prState.loaded[cfg.src] = (local !== null) || list.length > 0;
    }));
    prState.lastSyncedAt = new Date().toTimeString().slice(0, 5);
    reconcilePrHolds('hjf_ost');
    reconcilePrHolds('kps_bjl_ckm');
    if (!silent) {
      const pCnt = PR_SRC_CFG.filter(c => c.desk === delivState.deskGroup)
        .reduce((s, c) => s + (prState.items[c.src] || []).filter(p => p && p.status === 'pending').length, 0);
      U.toast(`已同步请购审批：待回复 ${pCnt} 项`, 'success');
    }
  }

  async function quickResolvePrItem(src, prKey, newStatus, opts = {}) {
    const cfg = PR_SRC_CFG.find(c => c.src === src);
    if (!cfg) return;
    const todayIso = getLocalTodayIso();
    const resolvedIso = (opts && opts.resolvedDate && /^20\d{2}-\d{2}-\d{2}$/.test(String(opts.resolvedDate).trim()))
      ? String(opts.resolvedDate).trim()
      : todayIso;
    const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
    const rawId = prKey.slice(src.length + 1);
    const localList = (await readPrApprovalsFromIdb(cfg)) || prState.items[src] || [];
    const target = localList.find(p => p && (p.id === rawId || p.sig === rawId));
    if (!target) {
      U.toast('未找到对应请购记录', 'warn');
      return;
    }
    const prevStatus = target.status || 'pending';
    const prevResolvedDate = target.resolvedDate || '';
    const store = prState.byDesk[cfg.desk];
    let hitDocNo = '';
    if (store && store.heldDocs) {
      for (const h of Object.values(store.heldDocs)) {
        if (h && Array.isArray(h.prBindings) && h.prBindings.some(b => b && b.prKey === prKey)) {
          hitDocNo = h.docNo || '';
          break;
        }
      }
    }
    target.status = newStatus;
    target.preApproved = false;
    target.updatedAt = nowStr;
    target.updatedTs = Date.now();
    target.resolvedDate = resolvedIso;

    // 写回对应公司 IndexedDB（若同意，同步补入历史底表；拒绝则确保移出）
    let nextMaster = null;
    try {
      const db = await prOpenKv(cfg.db);
      const curMaster = await new Promise(resolve => {
        const tx = db.transaction('kv', 'readonly');
        const rq = tx.objectStore('kv').get(cfg.masterKey);
        rq.onsuccess = () => resolve(Array.isArray(rq.result) ? rq.result : []);
        rq.onerror = () => resolve([]);
      });
      nextMaster = curMaster.slice();
      if (newStatus === 'approved' && target.row) {
        const dup = nextMaster.some(m => m && (m._id && target.row._id ? m._id === target.row._id : (m.date === target.row.date && m.dept === target.row.dept && String(m.code || '').trim() === String(target.row.code || '').trim() && String(m.qty || '').trim() === String(target.row.qty || '').trim())));
        if (!dup) nextMaster.push({ ...target.row, _intakeDate: resolvedIso });
      } else if (newStatus === 'rejected' && target.row) {
        nextMaster = nextMaster.filter(m => !(m && (m._id && target.row._id ? m._id === target.row._id : (m.date === target.row.date && m.dept === target.row.dept && String(m.code || '').trim() === String(target.row.code || '').trim() && String(m.qty || '').trim() === String(target.row.qty || '').trim()))));
      }
      await new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readwrite');
        const st = tx.objectStore('kv');
        st.put(localList, cfg.key);
        st.put(nextMaster, cfg.masterKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      try { db.close(); } catch {}
    } catch (err) {
      U.toast('写入失败：' + (err && err.message || err), 'error');
      return;
    }

    prState.items[src] = localList;
    prState.loaded[src] = true;
    pushPrRecentAction(cfg.desk, {
      type: 'resolve',
      src,
      prKey,
      prevStatus,
      prevResolvedDate,
      nextStatus: newStatus,
      resolvedDate: resolvedIso,
      docNo: hitDocNo,
      name: (target.row && target.row.name) || '',
      ts: Date.now()
    });
    reconcilePrHolds(cfg.desk);
    // 同步通知已挂载的公司 iframe
    try {
      const iframe = document.getElementById(cfg.iframeId);
      if (iframe && iframe.contentWindow) iframe.contentWindow.postMessage({ type: 'wb-proc-reload' }, '*');
    } catch {}
    // 异步回写 D1（按时间戳合并远端请购列表，防止覆盖同时新增的请购记录）
    (async () => {
      try {
        const r = await fetch(`/api/data/${cfg.d1}`, { credentials: 'same-origin' });
        if (!r.ok) return;
        const j = await r.json();
        if (!j || !j.ok || !j.exists || !j.data) return;
        const mergedPr = mergePrLists(j.data.procApprovals, localList);
        const payload = { ...j.data, procApprovals: mergedPr, ...(nextMaster ? { masterRecords: nextMaster } : {}), updatedAt: new Date().toISOString() };
        await fetch(`/api/data/${cfg.d1}`, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      } catch {}
    })();
    U.toast(newStatus === 'approved' ? `已同意「${(target.row && target.row.name) || ''}」` : `已拒绝「${(target.row && target.row.name) || ''}」`, 'success');
  }

  async function revertPrItem(src, prKey) {
    const cfg = PR_SRC_CFG.find(c => c.src === src);
    if (!cfg) return;
    const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
    const rawId = prKey.slice(src.length + 1);
    const localList = (await readPrApprovalsFromIdb(cfg)) || prState.items[src] || [];
    const target = localList.find(p => p && (p.id === rawId || p.sig === rawId));
    if (!target) {
      U.toast('未找到对应请购记录', 'warn');
      return;
    }
    const nextStatus = (target.procDept && target.procDept.includes('未开单')) ? 'unopened' : 'pending';
    target.status = nextStatus;
    target.preApproved = false;
    target.resolvedDate = ''; // 显式置空，确保 mergePrLists 覆盖云端旧同意日期
    target.updatedAt = nowStr;
    target.updatedTs = Date.now();

    let nextMaster = null;
    try {
      const db = await prOpenKv(cfg.db);
      const curMaster = await new Promise(resolve => {
        const tx = db.transaction('kv', 'readonly');
        const rq = tx.objectStore('kv').get(cfg.masterKey);
        rq.onsuccess = () => resolve(Array.isArray(rq.result) ? rq.result : []);
        rq.onerror = () => resolve([]);
      });
      nextMaster = target.row
        ? curMaster.filter(m => !(m && (m._id && target.row._id ? m._id === target.row._id : (m.date === target.row.date && m.dept === target.row.dept && String(m.code || '').trim() === String(target.row.code || '').trim() && String(m.qty || '').trim() === String(target.row.qty || '').trim()))))
        : curMaster.slice();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readwrite');
        const st = tx.objectStore('kv');
        st.put(localList, cfg.key);
        st.put(nextMaster, cfg.masterKey);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
      try { db.close(); } catch {}
    } catch (err) {
      U.toast('撤回写入失败：' + (err && err.message || err), 'error');
      return;
    }

    prState.items[src] = localList;
    prState.loaded[src] = true;
    const store = prState.byDesk[cfg.desk];
    if (store) {
      delete store.manualUnbinds[prKey];
      store.recentActions = (store.recentActions || []).filter(x => x && x.prKey !== prKey);
      persistPrHoldDesk(cfg.desk);
    }
    reconcilePrHolds(cfg.desk);
    try {
      const iframe = document.getElementById(cfg.iframeId);
      if (iframe && iframe.contentWindow) iframe.contentWindow.postMessage({ type: 'wb-proc-reload' }, '*');
    } catch {}
    (async () => {
      try {
        const r = await fetch(`/api/data/${cfg.d1}`, { credentials: 'same-origin' });
        if (!r.ok) return;
        const j = await r.json();
        if (!j || !j.ok || !j.exists || !j.data) return;
        const mergedPr = mergePrLists(j.data.procApprovals, localList);
        const payload = { ...j.data, procApprovals: mergedPr, ...(nextMaster ? { masterRecords: nextMaster } : {}), updatedAt: new Date().toISOString() };
        await fetch(`/api/data/${cfg.d1}`, { method: 'PUT', credentials: 'same-origin', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
      } catch {}
    })();
    U.toast(`↩ 已撤回「${(target.row && target.row.name) || ''}」为${nextStatus === 'unopened' ? '未开单' : '待回复'}`, 'info');
  }

  function bindPrManual(deskGroup, prKey, docRef, skipLog = false) {
    const store = prState.byDesk[deskGroup];
    if (!store || !prKey || !docRef) return;
    const sep = docRef.indexOf('|');
    if (sep <= 0) return;
    const src = docRef.slice(0, sep);
    const docNo = docRef.slice(sep + 1);
    delete store.manualUnbinds[prKey];
    store.manualBinds[prKey] = { src, docNo };
    reconcilePrHolds(deskGroup);
    if (!skipLog) {
      const pr = buildPrLookup(deskGroup).byKey.get(prKey);
      pushPrRecentAction(deskGroup, {
        type: 'bind', src, prKey, docKey: docRef, docNo, name: (pr && pr.name) || '', ts: Date.now()
      });
    } else {
      persistPrHoldDesk(deskGroup);
    }
    U.toast(`已绑定单据 ${docNo}`, 'success');
  }

  function unbindPrManual(deskGroup, docKey, prKey, skipLog = false) {
    const store = prState.byDesk[deskGroup];
    if (!store) return;
    const h = store.heldDocs[docKey];
    const binding = (h && Array.isArray(h.prBindings)) ? h.prBindings.find(b => b && b.prKey === prKey) : null;
    const src = (binding && binding.src) || String(prKey || '').split('|')[0] || '';
    const docNo = (h && h.docNo) || String(docKey || '').split('|')[1] || '';
    delete store.manualBinds[prKey];
    store.manualUnbinds[prKey] = true;
    if (h && Array.isArray(h.prBindings)) {
      h.prBindings = h.prBindings.filter(b => b.prKey !== prKey);
      if (!h.prBindings.length) delete store.heldDocs[docKey];
    }
    if (!skipLog) {
      pushPrRecentAction(deskGroup, {
        type: 'unbind', src, prKey, docKey, docNo, name: (binding && binding.name) || '', ts: Date.now()
      });
    } else {
      persistPrHoldDesk(deskGroup);
    }
    U.toast('已解绑，单据已恢复正常计算', 'info');
  }

  async function undoRecentPrAction(deskGroup, prKey) {
    const store = prState.byDesk[deskGroup];
    if (!store) return;
    const entry = (store.recentActions || []).find(x => x && x.prKey === prKey);
    if (!entry) return;
    if (entry.type === 'resolve') {
      await revertPrItem(entry.src, entry.prKey);
      return;
    }
    if (entry.type === 'unbind') {
      delete store.manualUnbinds[prKey];
      const sep = String(entry.docKey || '').indexOf('|');
      if (sep > 0) {
        store.manualBinds[prKey] = { src: entry.docKey.slice(0, sep), docNo: entry.docKey.slice(sep + 1) };
      }
      store.recentActions = (store.recentActions || []).filter(x => x && x.prKey !== prKey);
      reconcilePrHolds(deskGroup);
      persistPrHoldDesk(deskGroup);
      U.toast(`↩ 已恢复绑定 ${entry.docNo || ''}`, 'info');
      return;
    }
    if (entry.type === 'bind') {
      unbindPrManual(deskGroup, entry.docKey, prKey, true);
      delete store.manualUnbinds[prKey];
      store.recentActions = (store.recentActions || []).filter(x => x && x.prKey !== prKey);
      reconcilePrHolds(deskGroup);
      persistPrHoldDesk(deskGroup);
      U.toast(`↩ 已撤回绑定 ${entry.docNo || ''}`, 'info');
    }
  }

  async function processStockLocExcel(file) {
    const parsed = await U.readSpreadsheet(file);
    const items = [];
    for (const sName of parsed.sheetNames) {
      const aoa = parsed.sheets[sName] || [];
      if (aoa.length < 2) continue;
      let hdrIdx = -1;
      for (let i = 0; i < Math.min(12, aoa.length); i++) {
        const s = (aoa[i] || []).map(v => U.cleanStr(v)).join(' ');
        if (/编码/.test(s) && /货位|库位|仓位/.test(s)) { hdrIdx = i; break; }
      }
      if (hdrIdx < 0) continue;
      const h = aoa[hdrIdx].map(v => U.cleanStr(v));
      const iCode = findCol(h, ['存货编码', '物料编码', '材料编码', '物资编码', '编码']);
      const iLoc = findCol(h, ['货位编码', '货位', '库位', '仓位', '存货位置']);
      if (iCode < 0 || iLoc < 0) continue;
      for (let i = hdrIdx + 1; i < aoa.length; i++) {
        const r = aoa[i];
        if (!r) continue;
        const code = U.formatCode(String(r[iCode] ?? '').replace(/^'+/, ''));
        const loc = U.cleanStr(r[iLoc]);
        if (!code || !loc || /合计|总计/.test(code)) continue;
        if (matchLocSteelOrOil(loc)) items.push({ code, loc });
      }
    }
    if (!items.length) throw new Error('未在表格中识别到包含 6104CD / 6105 / GD1-YZ 的「编码+货位」记录');
    stockLocState.manualItems = items;
    stockLocState.manualSource = file.name;
    rebuildStockLocIndex();
    WB.Store.save(STOCK_LOC_STORE_KEY, { items, sourceName: file.name, updatedAt: Date.now() });
    U.toast(`现存量货位已导入：6104CD ${stockLocState.steelCodes.size} 项 / 6105 ${stockLocState.oilCodes.size} 项`, 'success');
  }

  const P4_GENERIC_CODES = new Set(['P4', 'P2', 'P3', 'P7', '206', '207', '221', 'GD1', 'OST-J', 'HJF-J', 'KP-J', 'BJ-J', '无', 'NONE', 'N/A', 'NA']);
  const P4_GENERIC_NAMES = new Set(['螺丝', '螺母', '垫片', '垫圈', '螺栓', '手套', '口罩', '胶带', '电池', '毛巾', '抹布', '塑料盆', '水桶', '扫把', '垃圾袋', '拖把', '焊条', '切割片']);

  function normP4Token(v) {
    return String(v || '').trim().replace(/\s+/g, ' ').toUpperCase();
  }

  function normP4Compact(v) {
    return String(v || '').replace(/\s+/g, '').toUpperCase();
  }

  function isValidP4Code(code) {
    const c = normP4Compact(code);
    if (!c || c.length < 3 || P4_GENERIC_CODES.has(c)) return false;
    if (/^(?:无|暂无|待补|\/|-+|—+)$/.test(c)) return false;
    return true;
  }

  function isValidP4Name(name) {
    const n = normP4Token(name);
    if (!n || n.length < 2 || P4_GENERIC_NAMES.has(n)) return false;
    if (/^(?:合计|总计|无|暂无|\/|-+)$/.test(n)) return false;
    return true;
  }

  function rebuildP4RefSets() {
    const codes = new Set();
    const nameModels = new Set();
    const names = new Set();
    (Array.isArray(offState.p4RefItems) ? offState.p4RefItems : []).forEach(it => {
      if (!it) return;
      const c = normP4Compact(it.code);
      const n = normP4Token(it.name);
      const m = normP4Compact(it.model);
      if (isValidP4Code(c)) codes.add(c);
      if (n && m && n.length >= 2) nameModels.add(`${normP4Compact(n)}||${m}`);
      if (isValidP4Name(n)) names.add(n);
    });
    offState.p4RefSets = { codes, nameModels, names };
  }

  function isP4RefHit(item) {
    const sets = offState.p4RefSets;
    if (!sets || (!sets.codes.size && !sets.nameModels.size && !sets.names.size)) return false;
    const c = normP4Compact(item && item.code);
    const n = normP4Token(item && item.name);
    const m = normP4Compact(item && item.model);
    if (isValidP4Code(c) && sets.codes.has(c)) return true;
    if (n && m && sets.nameModels.has(`${normP4Compact(n)}||${m}`)) return true;
    if (isValidP4Name(n) && sets.names.has(n)) return true;
    return false;
  }

  function isExplicitP4Item(item) {
    const loc = String((item && item.loc) || '').toUpperCase().trim();
    const code = String((item && item.code) || '').toUpperCase().trim();
    const combined = `${loc} ${code}`;
    return loc === 'P4' || code === 'P4' || /(^|[\s\-_,/])P4($|[\s\-_,/]|仓)/.test(combined);
  }

  /** 导入「P4 不在帐对照库」Excel（适配 序号|物资名称|物料编码|仓库|分类|规格型号|货位|现存量|单位|照片数 等格式） */
  async function processP4RefExcel(file) {
    await hydrateOffbook(false);
    const parsed = await U.readSpreadsheet(file);
    const preferred = parsed.sheetNames.find(s => /P4|配件/i.test(s)) || parsed.sheetNames[0];
    const sheetOrder = [preferred, ...parsed.sheetNames.filter(s => s !== preferred)];
    const uniqueMap = new Map();
    let totalValid = 0;

    for (const sName of sheetOrder) {
      const aoa = parsed.sheets[sName] || [];
      if (aoa.length < 2) continue;
      let hdrIdx = -1;
      for (let i = 0; i < Math.min(10, aoa.length); i++) {
        const s = (aoa[i] || []).map(v => U.cleanStr(v)).join(' ');
        if (/名称|存货|物资|物料|材料/.test(s) && /编码|原序号|货位|型号|规格|单位|数量|现存量|仓库/.test(s)) {
          hdrIdx = i;
          break;
        }
      }
      if (hdrIdx < 0) continue;
      const h = aoa[hdrIdx].map(v => U.cleanStr(v));
      const iCode = findCol(h, ['物料编码', '材料编码', '物资编码', '存货编码', '编码', '原序号', '货号']);
      const iName = findCol(h, ['物资名称', '物料名称', '材料名称', '存货名称', '名称']);
      const iModel = findCol(h, ['规格型号', '规格', '型号']);
      const iLoc = findCol(h, ['货位编码', '货位', '存货位置', '库位', '位置']);
      const iWh = findCol(h, ['仓库']);
      if (iCode < 0 && iName < 0) continue;

      for (let i = hdrIdx + 1; i < aoa.length; i++) {
        const r = aoa[i];
        if (!r || r.every(v => !U.cleanStr(v))) continue;
        if (iWh >= 0) {
          const whVal = U.cleanStr(r[iWh]);
          if (whVal && !/P4|配件/i.test(whVal)) continue;
        }
        const code = iCode >= 0 ? U.formatCode(String(r[iCode] ?? '').replace(/^'+/, '')) : '';
        const name = iName >= 0 ? U.cleanStr(r[iName]) : '';
        const model = iModel >= 0 ? U.cleanStr(r[iModel]) : '';
        const loc = iLoc >= 0 ? U.cleanStr(r[iLoc]) : '';
        if (!code && !name) continue;
        if (/^(合计|总计)$/.test(name) || /^(合计|总计)$/.test(code)) continue;
        const key = `${normP4Compact(code)}||${normP4Compact(name)}||${normP4Compact(model)}`;
        if (!uniqueMap.has(key)) {
          uniqueMap.set(key, { code, name, model, loc });
          totalValid++;
        }
      }
      if (totalValid > 0 && /P4|配件/i.test(sName)) break;
    }

    if (!totalValid) throw new Error('未在表格中识别到有效的编码或名称列');
    offState.p4RefItems = Array.from(uniqueMap.values());
    offState.p4RefSource = file.name;
    rebuildP4RefSets();
    persistState('offbook');
    U.toast(`P4对照库已导入：${totalValid} 项（编码 ${offState.p4RefSets.codes.size} / 名称 ${offState.p4RefSets.names.size}）`, 'success');
  }

  /** 不在帐分类（纯货位 + P4对照库 + HJF现存量 6104CD/6105 反查，彻底去掉按字猜测钢材/油脂） */
  function resolveOffbookCategory(item) {
    const loc = String((item && item.loc) || '').toUpperCase().trim();
    const code = String((item && item.code) || '').toUpperCase().trim();
    const combined = `${loc} ${code}`;
    // 1) 辅料仓：货位/编码标注 辅料 / 207 / 206 / 221
    if (/辅料|221仓库|207仓|206仓/.test(combined) || /(^|[\s\-_,/])(206|207|221)($|[\s\-_,/]|仓)/.test(combined)) {
      return { catId: 'aux', source: '', matchedLoc: '' };
    }
    // 2) 配件仓(P4)：显式标注 P4 或 命中已导入的 P4 不在帐对照库
    if (isExplicitP4Item(item) || isP4RefHit(item)) {
      return { catId: 'parts', source: '', matchedLoc: '' };
    }
    // 3) 行内直接货位：6104CD=钢材(P3) / 6105 或 GD1-YZ=油脂(P7)
    const directHit = matchLocSteelOrOil(combined);
    if (directHit) {
      return { catId: directHit, source: '', matchedLoc: loc };
    }
    // 4) 自动反查 HJF 现存量货位（6104CD -> P3 钢材 / 6105 或 GD1-YZ -> P7 油脂）
    const stockHit = lookupStockLocCategory(code);
    if (stockHit) return stockHit;
    // 5) 通用/综合三类(P2)：不在帐的 P2
    if (loc === 'P2' || code === 'P2' || /(^|[\s\-_,/])P2($|[\s\-_,/]|仓)/.test(combined)) {
      return { catId: 'gen_3', source: '', matchedLoc: '' };
    }
    // 6) 其余不在帐物资
    return { catId: 'off_other', source: '', matchedLoc: '' };
  }

  /** 在账 HJF / OST 分类（直接货位 + 自动反查 HJF 现存量 6104CD/6105） */
  function resolveInbookCategory(source, row) {
    if (source === 'ost') {
      // OST 16列（无序号）: [单号, 日期, 仓库, 出库类别, 部门, 材料编码, 材料名称, 单位, 实发数量, 备注, 行备注, 是否配送, 黄单, 备注2, 欠请购, 货位]
      const r = (Array.isArray(row) && row.length === 17) ? row.slice(1) : row;
      const loc = String(r[15] || '').toUpperCase().trim();
      return { catId: loc.includes('110105') ? 'gen_1' : 'gen_3', source: '', matchedLoc: loc };
    }
    // KPS 14列: [单号, 日期, 仓库, 出入库类型, 领料部门, 物料编码, 物料名称, 单位, 实发数量, 行备注, 是否配送, 黄单, 备注, 货位]
    // HJF / OST(新) / BJL / CKM 16列: [组织, 单号, 日期, 仓库, 出入库类型, 领料部门, 物料编码, 物料名称, 单位, 实发数量, 备注, 行备注, 是否配送, 黄单, 欠请购, 货位]
    const isKps14 = source === 'kps';
    const wh = String(row[isKps14 ? 2 : 3] || '').trim();
    const loc = String(row[isKps14 ? 13 : 15] || '').toUpperCase().trim();
    const code = String(row[isKps14 ? 5 : 6] || '').trim();
    const name = String(row[isKps14 ? 6 : 7] || '').trim();
    const rem = isKps14 ? `${row[9] || ''} ${row[12] || ''}` : `${row[10] || ''} ${row[11] || ''}`;

    if (wh.includes('配件仓')) return { catId: 'parts', source: '', matchedLoc: loc };
    if (wh.includes('辅料仓')) return { catId: 'aux', source: '', matchedLoc: loc };
    if (wh.includes('通用仓') || wh.includes('综合仓')) {
      const directHit = matchLocSteelOrOil(loc);
      if (directHit) return { catId: directHit, source: '', matchedLoc: loc };
      const stockHit = lookupStockLocCategory(code);
      if (stockHit) return stockHit;
      return { catId: 'gen_3', source: '', matchedLoc: loc };
    }
    return resolveOffbookCategory({ loc, code, name, model: '', remark: rem });
  }

  function findCol(headers, candidates) {
    for (const c of candidates) {
      const idx = headers.findIndex(h => h === c);
      if (idx !== -1) return idx;
    }
    for (const c of candidates) {
      const idx = headers.findIndex(h => h.includes(c));
      if (idx !== -1) return idx;
    }
    return -1;
  }

  function detectCompanyGroup(companyRaw) {
    const c = String(companyRaw || '').toUpperCase().trim();
    if (c.includes('KPS') || c.includes('BJL') || c.includes('CKM') || c.includes('KARUNIA')) return 'kps_bjl_ckm';
    if (c.includes('HJF') || c.includes('OST') || c.includes('HALMAHERA')) return 'hjf_ost';
    return 'kps_bjl_ckm';
  }

  /** 导入「不在帐原始表」（图2 格式，自动分拆 HJF+OST 与 KPS+BJL+CKM） */
  async function processOffbookExcel(file) {
    await hydrateOffbook(false);
    const parsed = await U.readSpreadsheet(file);
    const sheetName = parsed.sheetNames[0];
    const aoa = parsed.sheets[sheetName] || [];
    if (aoa.length < 2) throw new Error('表格无有效数据行');

    let hdrIdx = 0;
    for (let i = 0; i < Math.min(10, aoa.length); i++) {
      const s = aoa[i].map(v => U.cleanStr(v)).join(' ');
      if ((s.includes('日期') || s.includes('领用日期')) && (s.includes('名称') || s.includes('物资')) && (s.includes('所属公司') || s.includes('公司') || s.includes('货位'))) {
        hdrIdx = i;
        break;
      }
    }
    const h = aoa[hdrIdx].map(v => U.cleanStr(v));
    const iDate = findCol(h, ['领用日期', '出库日期', '日期']);
    const iCode = findCol(h, ['物资编码', '物料编码', '材料编码', '编码']);
    const iName = findCol(h, ['名称', '物资名称', '物料名称', '材料名称']);
    const iModel = findCol(h, ['规格型号', '规格', '型号']);
    const iUnit = findCol(h, ['单位', '主单位']);
    const iQty = findCol(h, ['数量', '实发数量']);
    const iDept = findCol(h, ['领用部门', '领料部门', '领料人', '部门']);
    const iDeliv = findCol(h, ['是否配送']);
    const iYellow = findCol(h, ['黄单是否回收']);
    const iLoc = findCol(h, ['货位', '货位编码']);
    const iRem = findCol(h, ['备注']);
    const iComp = findCol(h, ['所属公司', '公司']);

    if (iName < 0) throw new Error('未识别到「名称」列');

    const rows = [];
    for (let i = hdrIdx + 1; i < aoa.length; i++) {
      const r = aoa[i];
      if (!r || r.every(v => !U.cleanStr(v))) continue;
      const name = U.cleanStr(r[iName]);
      if (!name || /^(合计|总计)$/.test(name)) continue;

      const isoDate = iDate >= 0 ? normIsoDateAny(r[iDate]) : '';
      const code = iCode >= 0 ? U.formatCode(String(r[iCode] ?? '').replace(/^'+/, '')) : '';
      const model = iModel >= 0 ? U.cleanStr(r[iModel]) : '';
      const unit = iUnit >= 0 ? U.cleanStr(r[iUnit]) : '';
      const qty = iQty >= 0 ? parseQty(r[iQty]) : '';
      const deptPerson = iDept >= 0 ? U.cleanStr(r[iDept]) : '';
      const delivRaw = iDeliv >= 0 ? U.cleanStr(r[iDeliv]) : '';
      const yellowRec = iYellow >= 0 ? U.cleanStr(r[iYellow]) : '';
      const loc = iLoc >= 0 ? U.cleanStr(r[iLoc]) : '';
      const remark = iRem >= 0 ? U.cleanStr(r[iRem]) : '';
      const company = iComp >= 0 ? U.cleanStr(r[iComp]) : 'HJF';
      const group = detectCompanyGroup(company);

      const isGas = isFiveGasItem(name, code);
      const isNegative = qty !== '' && qty != null && Number(qty) < 0;
      const isSelf = !isNegative && isOffbookSelfPickup([remark, model, deptPerson, loc, name], delivRaw);
      const isDelivery = !isGas && !isSelf && !isNegative && (delivRaw === '' || delivRaw === '是');
      const finalYellow = isNegative ? '回冲' : yellowRec;

      rows.push({
        id: `xl_${i}_${Date.now().toString(36)}`,
        origin: 'excel',
        isoDate,
        cnDate: fmtCnDate(isoDate),
        code,
        name,
        indo: '',
        model,
        unit,
        qty,
        deptPerson,
        loc,
        extra1: '',
        extra2: '',
        remark,
        company,
        group,
        isDelivery,
        isSelfPickup: isSelf,
        yellowRec: finalYellow,
        docKey: `OFF:${isoDate}|${normalizeOffbookDeptKey(deptPerson)}`,
        isGas
      });
    }

    offState.excelRows = rows;
    offState.sourceName = file.name;
    offState.page = 1;
    const xlDates = Array.from(new Set(rows.map(x => x.isoDate).filter(Boolean))).sort().reverse();
    const fnDateMatch = String(file.name || '').match(/(20\d{2})-(\d{2})-(\d{2})/);
    const fnDate = fnDateMatch ? `${fnDateMatch[1]}-${fnDateMatch[2]}-${fnDateMatch[3]}` : '';
    offState.dateFilter = xlDates.length === 1 ? xlDates[0] : (xlDates.length > 1 ? 'ALL' : (fnDate || 'ALL'));
    persistState('offbook');

    const ho = rows.filter(x => x.group === 'hjf_ost').length;
    const kb = rows.filter(x => x.group === 'kps_bjl_ckm').length;
    if (fnDate && xlDates.length > 0 && !xlDates.includes(fnDate)) {
      U.toast(`⚠️ 文件名为 ${fnDate}，但表内实际日期为 ${xlDates.join(' / ')}（已按表内日期筛选）`, 'warn');
    } else {
      U.toast(`不在帐导入完成：HJF/OST ${ho} 行 · KPS/BJL/CKM ${kb} 行`, 'success');
    }
  }

  const AUTO_YELLOW_KEY = 'wb_16col_auto_yellow_v1';
  const isAutoYellowOn = () => { try { return localStorage.getItem(AUTO_YELLOW_KEY) !== '0'; } catch { return true; } };

  function toYellowRow16(mode, r) {
    if (!Array.isArray(r)) return null;
    if (mode === 'ost') {
      const row = r.length === 17 ? r.slice(1) : r;
      return ['', row[0] ?? '', row[1] ?? '', row[2] ?? '', row[3] ?? '', row[4] ?? '', row[5] ?? '', row[6] ?? '', row[7] ?? '', row[8] ?? '', row[9] ?? '', row[10] ?? '', row[11] ?? '', row[12] ?? '', row[14] ?? '', row[15] ?? ''];
    }
    if (mode === 'kps') {
      return ['PT. KARUNIA PERMAI SENTOSA', r[0] ?? '', r[1] ?? '', r[2] ?? '', r[3] ?? '', r[4] ?? '', r[5] ?? '', r[6] ?? '', r[7] ?? '', r[8] ?? '', r[12] ?? '', r[9] ?? '', r[10] ?? '', r[11] ?? '', '', r[13] ?? ''];
    }
    const out = r.slice(0, 16);
    while (out.length < 16) out.push('');
    return out;
  }

  function makeYellowRowSig(r16) {
    return [
      U.cleanStr(r16[1]).toUpperCase(),
      U.cleanStr(r16[2]),
      U.cleanStr(r16[3]),
      U.cleanStr(r16[5]),
      U.cleanStr(r16[6]).replace(/^'+/, '').toUpperCase(),
      String(parseQty(r16[9]))
    ].join('|');
  }

  /** 将每天导入的 16 列增量累计到黄单回收底表（防重、永不覆盖已核销的「是」/「回冲」） */
  async function push16ColToYellowLedger(mode, rawRows, sourceName) {
    if (!Array.isArray(rawRows) || !rawRows.length) return { added: 0 };
    const storeKey = mode === 'kps' ? 'kps_yellow_slip_db' : (mode === 'bjl' ? 'bjl_yellow_slip_db' : (mode === 'ckm' ? 'ckm_yellow_slip_db' : (mode === 'ost_vnext' ? 'ost_vnext_yellow_slip_db' : 'mod_yellow_slip')));
    const isOstField = mode === 'ost';
    const fieldName = isOstField ? 'ostRows' : 'rows';
    const origField = isOstField ? 'origRecOst' : 'origRecHjf';
    const srcField = isOstField ? 'ostSourceName' : 'sourceName';

    const existing = (await WB.Store.load(storeKey)) || {};
    const prevRows = Array.isArray(existing[fieldName]) ? existing[fieldName].slice() : [];
    const prevOrig = Array.isArray(existing[origField]) ? existing[origField].slice() : prevRows.map(r => U.cleanStr(r[13]));

    // 按出现次数计数防重（兼容同单同编码多行，同时避免同一天重复导表产生重复行）
    const prevCounts = new Map();
    prevRows.forEach(r => {
      const k = makeYellowRowSig(r);
      prevCounts.set(k, (prevCounts.get(k) || 0) + 1);
    });
    const batchCounts = new Map();
    let added = 0;
    rawRows.forEach(r => {
      const r16 = toYellowRow16(mode, r);
      if (!r16 || !U.cleanStr(r16[1])) return;
      const k = makeYellowRowSig(r16);
      const nextOrd = (batchCounts.get(k) || 0) + 1;
      batchCounts.set(k, nextOrd);
      if (nextOrd <= (prevCounts.get(k) || 0)) return;
      prevRows.push(r16);
      prevOrig.push(U.cleanStr(r16[13]));
      added++;
    });

    if (added > 0) {
      const nextPayload = {
        ...existing,
        [fieldName]: prevRows,
        [origField]: prevOrig,
        [srcField]: existing[srcField] ? `累计底表(${prevRows.length}行 · 含${sourceName || mode.toUpperCase()})` : (sourceName || `16列累计(${mode.toUpperCase()})`)
      };
      await WB.Store.save(storeKey, nextPayload);
      if (WB.Bus && typeof WB.Bus.emit === 'function') {
        await WB.Bus.emit('yellow:ledger-updated', { storeKey, mode, added, total: prevRows.length });
      }
    }
    return { added, total: prevRows.length };
  }

  async function sync16ColDownstream(mode, rowsToSync, sourceName, force = false) {
    const notes = [];
    if (force || isAutoYellowOn()) {
      try {
        const yRes = await push16ColToYellowLedger(mode, rowsToSync, sourceName);
        if (yRes.added > 0) notes.push(`黄单底表 +${yRes.added} 行`);
      } catch (e) { console.warn('[16col->yellow]', e); }
    }
    return notes;
  }

  /** 导入 ERP 材料出库单（支持 HJF 16列 / OST 17列 / KPS 14列） */
  async function processExcelFile(file, mode) {
    if (mode === 'offbook') return processOffbookExcel(file);
    if (mode === 'delivery') {
      U.toast('请先切到 HJF / OST / KPS / 不在帐 页签再上传表格', 'warn');
      return;
    }

    const st = getState(mode);
    if (!st._loaded) await hydrateBucket(mode);

    const parsed = await U.readSpreadsheet(file);
    const sheetName = parsed.sheetNames.includes('材料出库单列表') ? '材料出库单列表' : parsed.sheetNames[0];
    const aoa = parsed.sheets[sheetName] || [];
    if (aoa.length < 2) throw new Error('表格无有效数据行');

    let hdrIdx = 0;
    for (let i = 0; i < Math.min(10, aoa.length); i++) {
      const rowStr = aoa[i].map(c => U.cleanStr(c)).join(' ');
      if ((rowStr.includes('单据号') || rowStr.includes('出库单号')) && (rowStr.includes('物料编码') || rowStr.includes('材料编码') || rowStr.includes('存货编码') || rowStr.includes('仓库'))) {
        hdrIdx = i;
        break;
      }
    }

    const rawHeaders = aoa[hdrIdx].map(h => U.cleanStr(h));
    let dataRows = aoa.slice(hdrIdx + 1);
    while (dataRows.length > 0) {
      const lastRow = dataRows[dataRows.length - 1];
      const firstCell = U.cleanStr(lastRow[0]);
      if (firstCell === '合计' || firstCell === '总计' || lastRow.every(v => !U.cleanStr(v))) dataRows.pop();
      else break;
    }

    const iOrg = findCol(rawHeaders, ['库存组织']);
    const iDoc = findCol(rawHeaders, ['出库单号', '单据号']);
    const iDate = findCol(rawHeaders, ['出库日期', '单据日期', '日期']);
    const iWh = findCol(rawHeaders, ['仓库', '仓库名称']);
    const iType = findCol(rawHeaders, ['出库类别', '出入库类型', '出库类型']);
    const iDept = findCol(rawHeaders, ['部门', '领料部门']);
    const iCode = findCol(rawHeaders, ['材料编码', '物料编码', '存货编码', '物资编码']);
    const iName = findCol(rawHeaders, ['材料名称', '物料名称', '存货名称', '物资名称']);
    const iUnit = findCol(rawHeaders, ['主计量单位', '单位', '主单位']);
    const iQty = findCol(rawHeaders, ['实发数量', '出库数量', '数量']);
    const iRem = findCol(rawHeaders, ['备注']);
    const iLrem = findCol(rawHeaders, ['表体备注', '行备注']);
    const iDeliv = findCol(rawHeaders, ['是否配送']);
    const iYellow = findCol(rawHeaders, ['黄单是否回收']);
    const iOwe = findCol(rawHeaders, ['欠请购单']);
    const iLoc = findCol(rawHeaders, ['货位编码', '货位']);

    const allParsedMain = [];
    const allParsedSelfFlags = [];
    const isKps = mode === 'kps';
    const isOst = mode === 'ost';
    const kpsOrgTarget = KPS_14COL_CONFIG.orgFilter.toUpperCase();

    for (const r of dataRows) {
      const firstCell = U.cleanStr(r[0]);
      if (firstCell === '合计' || firstCell === '总计' || r.every(v => !U.cleanStr(v))) continue;

      const org = iOrg >= 0 ? U.cleanStr(r[iOrg]) : '';
      if (isKps && iOrg >= 0 && org.toUpperCase() !== kpsOrgTarget) continue;

      const docNo = iDoc >= 0 ? U.cleanStr(r[iDoc]) : '';
      if (!docNo && iName >= 0 && !U.cleanStr(r[iName])) continue;

      const dt = iDate >= 0 ? normIsoDateAny(r[iDate]) : '';
      const wh = iWh >= 0 ? U.cleanStr(r[iWh]) : '';
      const ioType = iType >= 0 ? U.cleanStr(r[iType]) : '';
      const dept = iDept >= 0 ? U.cleanStr(r[iDept]) : '';
      const code = iCode >= 0 ? U.formatCode(String(r[iCode] ?? '').replace(/^'+/, '')) : '';
      const name = iName >= 0 ? U.cleanStr(r[iName]) : '';
      const unit = iUnit >= 0 ? U.cleanStr(r[iUnit]) : '';
      const qty = iQty >= 0 ? parseQty(r[iQty]) : 0;
      const rem = iRem >= 0 ? U.cleanStr(r[iRem]) : '';
      const lrem = iLrem >= 0 ? U.cleanStr(r[iLrem]) : '';
      const loc = iLoc >= 0 ? U.cleanStr(r[iLoc]) : '';
      const combined = `${rem} ${lrem}`;

      const isNegative = Number(qty) < 0;
      const isCivilEng = isCivilEngDept(dept);
      const isDeskAExLoc = DESK_A_MODES.includes(mode) && isDeskAExcludedLoc(loc);
      const forceNoDelivery = isNegative || isCivilEng || isDeskAExLoc || (lrem === 'KP-J') || (lrem === 'BJ-J');
      const isSelf = !isNegative && !isDeskAExLoc && (lrem !== 'KP-J') && (lrem !== 'BJ-J') && (
        isCivilEng || (
          (wh === '通用仓' || wh === '综合仓') && combined.includes('自取') && !combined.includes('补单')
          && !EXCLUDE_LOCS.has(loc) && !isExcludedGasOrOil(name)
        )
      );

      if (isOst) {
        // 以 HJF 为基准，保留 OST 16列（无序号）模板：负数不算配送且标「回冲」；仅 综合仓 且不含 自取/补单/施工管理部/KP-J/BJ-J 才配送
        const noDeliv = forceNoDelivery || (wh !== '综合仓') || combined.includes('自取') || combined.includes('补单');
        const delivery = noDeliv ? '' : '是';
        const yellow = isNegative ? '回冲' : '';
        const row16 = [docNo, dt, wh, ioType, dept, code, name, unit, qty, rem, lrem, delivery, yellow, '', '', loc];
        allParsedMain.push(row16);
        allParsedSelfFlags.push(isSelf);
      } else if (isKps) {
        const delivery = forceNoDelivery
          ? ''
          : (iDeliv >= 0 && U.cleanStr(r[iDeliv]) !== ''
            ? U.cleanStr(r[iDeliv])
            : (combined.includes('自取') || combined.includes('补单') ? '' : '是'));
        const yellow = isNegative ? '回冲' : ((iYellow >= 0 ? U.cleanStr(r[iYellow]) : '') || KPS_14COL_CONFIG.yellowSlipDefault);
        allParsedMain.push([docNo, dt, wh, ioType, dept, code, name, unit, qty, lrem, delivery, yellow, rem, loc]);
        allParsedSelfFlags.push(isSelf);
      } else {
        const delivery = forceNoDelivery
          ? ''
          : (iDeliv >= 0 && U.cleanStr(r[iDeliv]) !== ''
            ? U.cleanStr(r[iDeliv])
            : (combined.includes('自取') || combined.includes('补单') ? '' : '是'));
        const yellow = isNegative ? '回冲' : (iYellow >= 0 ? U.cleanStr(r[iYellow]) : '');
        const owe = iOwe >= 0 ? U.cleanStr(r[iOwe]) : '';
        const row16 = [org, docNo, dt, wh, ioType, dept, code, name, unit, qty, rem, lrem, delivery, yellow, owe, loc];
        allParsedMain.push(row16);
        allParsedSelfFlags.push(isSelf);
      }
    }

    const mainRows = [];
    const selfRows = [];
    let skipped = 0;
    const prevSeen = st.seenCounts || {};
    const hasPrevSeen = Object.keys(prevSeen).length > 0;

    if (st.dedupEnabled) {
      const skipBudget = {};
      if (hasPrevSeen) Object.keys(prevSeen).forEach(k => { skipBudget[k] = Number(prevSeen[k]) || 0; });
      const curCounts = {};
      for (let i = 0; i < allParsedMain.length; i++) {
        const row = allParsedMain[i];
        const sig = makeRowSig(row, mode);
        curCounts[sig] = (curCounts[sig] || 0) + 1;
        if (hasPrevSeen && skipBudget[sig] > 0) { skipBudget[sig]--; skipped++; continue; }
        mainRows.push(row);
        if (allParsedSelfFlags[i]) selfRows.push([...row]);
      }
      const nextSeen = { ...prevSeen };
      Object.keys(curCounts).forEach(k => { nextSeen[k] = Math.max(Number(nextSeen[k]) || 0, curCounts[k]); });
      st.seenCounts = nextSeen;
    } else {
      for (let i = 0; i < allParsedMain.length; i++) {
        mainRows.push(allParsedMain[i]);
        if (allParsedSelfFlags[i]) selfRows.push([...allParsedMain[i]]);
      }
    }

    st.mainRows = mainRows;
    st.selfRows = selfRows;
    if (isHjf16Mode(mode)) rebuildStockLocIndex();
    st.activeView = 'main';
    st.sourceName = file.name;
    st.lastTotalCount = allParsedMain.length;
    st.lastSkippedCount = skipped;
    st.page = 1;
    persistState(mode);
    await syncProcApprovals(true, false);
    reconcilePrHolds((mode === 'kps' || mode === 'bjl' || mode === 'ckm') ? 'kps_bjl_ckm' : 'hjf_ost');

    const syncNotes = await sync16ColDownstream(mode, allParsedMain, file.name, false);
    const syncSuffix = syncNotes.length ? ` ｜ 已自动同步：${syncNotes.join('、')}` : '';
    const label = mode === 'ost_vnext' ? 'OST(新)' : mode.toUpperCase();
    U.toast(
      (st.dedupEnabled && hasPrevSeen
        ? `${label} 新增 ${mainRows.length} 行（跳过重复 ${skipped} 行）`
        : `${label} 导入完成：共 ${mainRows.length} 行`) + syncSuffix,
      'success'
    );
  }

  function recomputeOffRowDerived(row) {
    if (!row) return;
    if (row.cnDate && !row.isoDate) row.isoDate = normIsoDateAny(row.cnDate);
    if (row.isoDate) row.cnDate = fmtCnDate(row.isoDate);
    row.isGas = isFiveGasItem(row.name, row.code);
    const isNeg = row.qty !== '' && row.qty != null && parseQty(row.qty) < 0;
    const isSelf = !isNeg && isOffbookSelfPickup([row.remark, row.model, row.extra1, row.extra2, row.deptPerson, row.loc, row.name], '');
    row.isSelfPickup = isSelf;
    row.isDelivery = !row.isGas && !isSelf && !isNeg;
    if (isNeg) row.yellowRec = '回冲';
    else if (row.yellowRec === '回冲') row.yellowRec = '';
    if (row.origin !== 'gas_borrow') {
      row.docKey = `OFF:${row.isoDate || ''}|${normalizeOffbookDeptKey(row.deptPerson)}`;
    }
  }

  function updateOffbookRowField(rowId, fieldKey, rawVal) {
    const val = String(rawVal ?? '').trim();
    const applyPatch = (target) => {
      if (fieldKey === 'cnDate') {
        const iso = normIsoDateAny(val);
        target.isoDate = iso;
        target.cnDate = fmtCnDate(iso);
      } else if (fieldKey === 'qty') {
        target.qty = val === '' ? '' : parseQty(val);
      } else {
        target[fieldKey] = val;
      }
      recomputeOffRowDerived(target);
    };

    const excelHit = offState.excelRows.find(r => r && r.id === rowId);
    if (excelHit) {
      applyPatch(excelHit);
      persistState('offbook');
      return true;
    }
    const linkedHit = offState.linkedRows.find(r => r && r.id === rowId);
    if (linkedHit) {
      const prev = offState.linkedOverrides[rowId] || {};
      const merged = { ...linkedHit, ...prev };
      applyPatch(merged);
      const nextOv = { ...prev };
      ['isoDate', 'cnDate', 'code', 'name', 'indo', 'model', 'unit', 'qty', 'deptPerson', 'loc', 'extra1', 'extra2', 'remark', 'isGas', 'isSelfPickup', 'isDelivery'].forEach(k => {
        nextOv[k] = merged[k];
      });
      offState.linkedOverrides[rowId] = nextOv;
      persistState('offbook');
      return true;
    }
    return false;
  }

  function deleteOffbookRow(rowId) {
    const idx = offState.excelRows.findIndex(r => r && r.id === rowId);
    if (idx >= 0) {
      const [removed] = offState.excelRows.splice(idx, 1);
      if (removed && WB.Trash) {
        WB.Trash.push({
          modId: 'mod_16col_yellow', modLabel: '出库整理与配送', company: '不在帐',
          category: 'offbook_row',
          title: `删除不在帐行：${removed.name || removed.code || rowId}`,
          summary: `${removed.cnDate || removed.isoDate || ''} · ${removed.deptPerson || ''} · ${removed.name || ''}${removed.qty ? '×' + removed.qty : ''}`,
          count: 1,
          restoreAction: 'm16_off_rows',
          locateHint: { companyMode: 'offbook', rowId },
          payload: { rows: [removed] }
        });
      }
      persistState('offbook');
      return true;
    }
    const linked = offState.linkedRows.find(r => r && r.id === rowId);
    if (linked) {
      const prevOv = offState.linkedOverrides[rowId] ? { ...offState.linkedOverrides[rowId] } : null;
      if (!offState.hiddenLinkedIds.includes(rowId)) offState.hiddenLinkedIds.push(rowId);
      delete offState.linkedOverrides[rowId];
      if (WB.Trash) {
        WB.Trash.push({
          modId: 'mod_16col_yellow', modLabel: '出库整理与配送', company: '不在帐',
          category: 'offbook_linked',
          title: `移除联动不在帐行：${linked.name || linked.code || rowId}`,
          summary: `${linked.cnDate || linked.isoDate || ''} · ${linked.deptPerson || ''} · ${linked.name || ''}`,
          count: 1,
          restoreAction: 'm16_unhide_linked',
          locateHint: { companyMode: 'offbook', rowId },
          payload: { rowId, override: prevOv }
        });
      }
      persistState('offbook');
      return true;
    }
    return false;
  }

  function addOffbookBlankRow() {
    const todayIso = (typeof U.localTodayStr === 'function')
      ? U.localTodayStr()
      : (() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      })();
    const isoDate = (offState.dateFilter && offState.dateFilter !== 'ALL') ? offState.dateFilter : todayIso;
    const isKpsGroup = offState.activeGroup === 'kps_bjl_ckm';
    const newRow = {
      id: `manual_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`,
      origin: 'excel',
      isoDate,
      cnDate: fmtCnDate(isoDate),
      code: '',
      name: '',
      indo: '',
      model: '',
      unit: '',
      qty: '',
      deptPerson: '',
      loc: offState.activeGroup === 'p4' ? 'P4' : '',
      extra1: '',
      extra2: '',
      remark: offState.activeGroup === 'self' ? '自取' : '',
      company: isKpsGroup ? 'KPS' : 'HJF',
      group: isKpsGroup ? 'kps_bjl_ckm' : 'hjf_ost',
      isDelivery: offState.activeGroup !== 'self',
      isSelfPickup: offState.activeGroup === 'self',
      yellowRec: '',
      docKey: `OFF:${isoDate}|未知部门`,
      isGas: false
    };
    offState.excelRows.push(newRow);
    persistState('offbook');
    return newRow;
  }

  function getMergedOffbookRows() {
    // 合并 Excel 导入/手动新增行 与 气体/不在帐总账联动行（应用非破坏性修改与隐藏）
    const hiddenSet = new Set(Array.isArray(offState.hiddenLinkedIds) ? offState.hiddenLinkedIds : []);
    const overrides = offState.linkedOverrides || {};
    const visibleLinked = (offState.linkedRows || [])
      .filter(r => r && !hiddenSet.has(r.id))
      .map(r => (overrides[r.id] ? { ...r, ...overrides[r.id] } : r));
    const all = [...offState.excelRows, ...visibleLinked];
    return all.sort((a, b) => {
      const da = a.isoDate || '', db = b.isoDate || '';
      if (da !== db) return db.localeCompare(da); // 最新日期置顶，避免旧日记录压在最前面
      const ga = a.isGas ? 0 : 1, gb = b.isGas ? 0 : 1;
      if (ga !== gb) return ga - gb;
      return String(a.deptPerson || '').localeCompare(String(b.deptPerson || ''), 'zh-CN');
    });
  }

  function classifyPrItemWhCat(pr, isDeskB = false) {
    if (!pr || !pr.raw || pr.status === 'unopened') return null;
    if (pr.status !== 'pending' && pr.status !== 'approved') return null;
    const row = pr.raw.row || {};
    const code = String(pr.code || row.code || '').trim();
    const name = String(pr.name || row.name || '').trim();
    const rawWh = String(row.warehouse || '').trim();
    const rawLoc = String(row.loc || '').trim();
    if (typeof isFiveGasItem === 'function' && isFiveGasItem(name, code)) return null;
    if (!isDeskB && typeof isPrExcludedForDeskA === 'function' && isPrExcludedForDeskA(code, rawWh, rawLoc)) return null;
    const baseWh = rawWh
      .replace(/\s*[（(][^（）()]*[）)]\s*$/g, '')
      .trim()
      .replace(/^GD1.*/i, 'GD1')
      .replace(/^P3.*/i, 'P3')
      .replace(/^P4.*/i, 'P4') || '未填仓库';
    let catId = 'gen_3';
    if (rawWh.includes('配件仓') || baseWh === 'P4') {
      catId = 'parts';
    } else if (rawWh.includes('辅料仓')) {
      catId = 'aux';
    } else if (rawWh.includes('通用仓') || rawWh.includes('综合仓') || baseWh === 'P3' || baseWh === 'GD1') {
      const directHit = typeof matchLocSteelOrOil === 'function' ? matchLocSteelOrOil(`${rawWh} ${rawLoc}`) : '';
      if (directHit) {
        catId = directHit;
      } else {
        const stockHit = typeof lookupStockLocCategory === 'function' ? lookupStockLocCategory(code) : null;
        catId = stockHit ? stockHit.catId : 'gen_3';
      }
    } else if (typeof resolveOffbookCategory === 'function') {
      catId = resolveOffbookCategory({ loc: `${rawWh} ${rawLoc}`, code, name, model: '', remark: '' }).catId;
    }
    return { baseWh, catId, catLabel: CAT_LABEL_MAP[catId] || catId };
  }

  function buildPrSlipGroups(deskGroup) {
    const isDeskB = deskGroup === 'kps_bjl_ckm';
    const store = prState.byDesk[deskGroup] || { splitSlips: {}, prOutDates: {} };
    const splitMap = (store && store.splitSlips && typeof store.splitSlips === 'object') ? store.splitSlips : {};
    const lookup = buildPrLookup(deskGroup);
    const slipMap = new Map();

    lookup.byKey.forEach(pr => {
      if (!pr || (pr.status !== 'pending' && pr.status !== 'approved')) return;
      const cls = classifyPrItemWhCat(pr, isDeskB);
      if (!cls) return;
      const dept = String(pr.dept || '').trim() || '未填部门';
      const deptKey = normPrDeptCore(dept) || dept;
      const outDate = getPrEffectiveOutDate(pr, store);
      const reqDate = pr.prDate || '';
      const slipKey = `${outDate}|${pr.src}|${deptKey}|${cls.baseWh}|${cls.catId}`;
      if (!slipMap.has(slipKey)) {
        slipMap.set(slipKey, {
          slipKey,
          src: pr.src,
          srcLabel: pr.label || String(pr.src || '').toUpperCase(),
          prDate: outDate,
          outDate,
          reqDate,
          dept,
          baseWh: cls.baseWh,
          catId: cls.catId,
          catLabel: cls.catLabel,
          items: []
        });
      }
      const grp = slipMap.get(slipKey);
      if (reqDate && (!grp.reqDate || reqDate < grp.reqDate)) grp.reqDate = reqDate;
      grp.items.push(pr);
    });

    const holdEvents = [];
    const carryEvents = [];
    const splitPendingSlips = [];
    const allDates = new Set();

    slipMap.forEach(s => {
      const pendingItems = s.items.filter(x => x.status === 'pending');
      const approvedItems = s.items.filter(x => x.status === 'approved');
      const isSplit = Boolean(splitMap[s.slipKey]);
      if (s.prDate) allDates.add(s.prDate);

      if (pendingItems.length > 0 && !isSplit) {
        holdEvents.push({
          ...s,
          status: 'held',
          isSplit: false,
          canSplit: approvedItems.length > 0,
          pendingItems,
          approvedItems,
          deferredToDate: ''
        });
        return;
      }

      if (pendingItems.length > 0 && isSplit) {
        splitPendingSlips.push({
          ...s,
          status: 'split_pending',
          isSplit: true,
          pendingItems,
          approvedItems
        });
        const laterByDate = new Map();
        approvedItems.forEach(it => {
          const rd = /^20\d{2}-\d{2}-\d{2}$/.test(it.resolvedDate || '') ? it.resolvedDate : s.prDate;
          if (rd && s.prDate && rd > s.prDate) {
            if (!laterByDate.has(rd)) laterByDate.set(rd, []);
            laterByDate.get(rd).push(it);
          }
        });
        laterByDate.forEach((its, rd) => {
          allDates.add(rd);
          carryEvents.push({
            ...s,
            slipKey: `${s.slipKey}::split::${rd}`,
            baseSlipKey: s.slipKey,
            effectiveDate: rd,
            carryFromDate: s.prDate,
            isSplitCarry: true,
            approvedItems: its,
            pendingItems: []
          });
        });
        return;
      }

      if (!approvedItems.length) return;
      if (isSplit) {
        const laterByDate = new Map();
        approvedItems.forEach(it => {
          const rd = /^20\d{2}-\d{2}-\d{2}$/.test(it.resolvedDate || '') ? it.resolvedDate : s.prDate;
          if (rd && s.prDate && rd > s.prDate) {
            if (!laterByDate.has(rd)) laterByDate.set(rd, []);
            laterByDate.get(rd).push(it);
          }
        });
        laterByDate.forEach((its, rd) => {
          allDates.add(rd);
          carryEvents.push({
            ...s,
            slipKey: `${s.slipKey}::split::${rd}`,
            baseSlipKey: s.slipKey,
            effectiveDate: rd,
            carryFromDate: s.prDate,
            isSplitCarry: true,
            approvedItems: its,
            pendingItems: []
          });
        });
        return;
      }

      const maxResolved = approvedItems
        .map(it => it.resolvedDate)
        .filter(d => /^20\d{2}-\d{2}-\d{2}$/.test(d || ''))
        .sort()
        .pop() || s.prDate;
      if (s.prDate && maxResolved && maxResolved > s.prDate) {
        allDates.add(maxResolved);
        holdEvents.push({
          ...s,
          status: 'deferred',
          isSplit: false,
          canSplit: false,
          pendingItems: [],
          approvedItems,
          deferredToDate: maxResolved
        });
        carryEvents.push({
          ...s,
          effectiveDate: maxResolved,
          carryFromDate: s.prDate,
          isSplitCarry: false,
          approvedItems,
          pendingItems: []
        });
      }
    });

    return { holdEvents, carryEvents, splitPendingSlips, allDates };
  }

  function setPrSlipOutDate(deskGroup, items, newDate, oldSlipKey = '') {
    const store = prState.byDesk[deskGroup];
    if (!store || !Array.isArray(items) || !items.length) return false;
    const clean = /^20\d{2}-\d{2}-\d{2}$/.test(String(newDate || '').trim()) ? String(newDate).trim() : '';
    if (!store.prOutDates || typeof store.prOutDates !== 'object') store.prOutDates = {};
    items.forEach(it => {
      if (!it || !it.prKey) return;
      if (clean) store.prOutDates[it.prKey] = clean;
      else delete store.prOutDates[it.prKey];
    });
    if (clean && oldSlipKey && store.splitSlips && store.splitSlips[oldSlipKey]) {
      const nextSlipKey = oldSlipKey.replace(/^[^|]*\|/, `${clean}|`);
      if (nextSlipKey !== oldSlipKey) {
        store.splitSlips[nextSlipKey] = true;
        delete store.splitSlips[oldSlipKey];
      }
    }
    persistPrHoldDesk(deskGroup);
    if (typeof U !== 'undefined' && U && typeof U.toast === 'function') {
      U.toast(clean ? `已调整出库配送日期为 ${clean}` : '已恢复默认出库日期', 'success');
    }
    return true;
  }

  function toggleSplitPrSlip(deskGroup, slipKey, splitOn) {
    const store = prState.byDesk[deskGroup];
    if (!store || !slipKey) return;
    if (!store.splitSlips || typeof store.splitSlips !== 'object') store.splitSlips = {};
    if (splitOn) {
      store.splitSlips[slipKey] = true;
      U.toast('已分开配送：已同意部分不扣原日期，待回复项通过后补送 +1', 'success');
    } else {
      delete store.splitSlips[slipKey];
      U.toast('已合并回整单暂扣', 'info');
    }
    persistPrHoldDesk(deskGroup);
  }

  async function resolvePrSlipAll(deskGroup, items, newStatus, opts = {}) {
    if (!Array.isArray(items) || !items.length) return;
    for (const it of items) {
      await quickResolvePrItem(it.src, it.prKey, newStatus, opts);
    }
  }

  /**
   * 整合计算 A岗（HJF+OST+OST(新)+不在帐）或 B岗（KPS+BJL+CKM+不在帐）的配送单据计数
   * - 严格按出库单号去重（同一单号只计 1 单）
   * - 请购扣减（方案B增强）：按「业务日期 + 来源 + 领用部门 + 基础仓 + 货位分类」合单（模仿 HJF 空行分单）
   * - 只要单上有任一物资未同意即整单 −1（除非手动点击「分开配送」）；跨日同意为 原日−1 / 同意日+1；未开单不计入
   */
  function computeDeliverySummary(dateFilter = 'ALL', deskGroup = 'hjf_ost') {
    const { allDocMap, availDatesSet, offSelfByDate, stockHitByDate, selfItems: rawSelfItems = [] } = collectRawDeliveryDocs(deskGroup);
    const { holdEvents, carryEvents, splitPendingSlips, allDates: prDates } = buildPrSlipGroups(deskGroup);
    prDates.forEach(d => { if (d) availDatesSet.add(d); });

    const isDeskB = deskGroup === 'kps_bjl_ckm';
    const isAllDates = isDateFilterAll(dateFilter);
    const upperDate = getDateFilterUpperBound(dateFilter);
    const SRC_KEYS = ['hjf', 'ost', 'ost_vnext', 'kps', 'bjl', 'ckm', 'offbook'];

    const stats = {};
    DELIV_CATS.forEach(c => {
      stats[c.id] = {
        hjf: 0, ost: 0, ost_vnext: 0, kps: 0, bjl: 0, ckm: 0, offbook: 0,
        rawBySrc: { hjf: 0, ost: 0, ost_vnext: 0, kps: 0, bjl: 0, ckm: 0, offbook: 0 },
        prHoldBySrc: { hjf: 0, ost: 0, ost_vnext: 0, kps: 0, bjl: 0, ckm: 0, offbook: 0 },
        offByComp: { hjf: 0, ost: 0, kps: 0, bjl: 0, ckm: 0 },
        carryBySrc: { hjf: 0, ost: 0, ost_vnext: 0, kps: 0, bjl: 0, ckm: 0, offbook: 0 },
        rawTotal: 0,
        prHold: 0,
        carryover: 0,
        carryDates: [],
        total: 0,
        docs: []
      };
    });
    const conflicts = [];
    const validDocs = [];
    const dateDocCounts = new Map();

    allDocMap.forEach(doc => {
      if (doc.date) dateDocCounts.set(doc.date, (dateDocCounts.get(doc.date) || 0) + 1);
      if (!isAllDates && !matchesDateFilter(doc.date, dateFilter)) return;
      if (doc.cats.size > 1) {
        conflicts.push({
          src: doc.src,
          subComp: doc.subComp || doc.src,
          docNo: doc.docNo,
          date: doc.date,
          dept: doc.dept,
          catLabels: Array.from(doc.cats).map(id => CAT_LABEL_MAP[id] || id),
          items: doc.items
        });
        return;
      }
      const catId = Array.from(doc.cats)[0];
      const bucket = stats[catId];
      if (!bucket) return;
      bucket.rawBySrc[doc.src] = (bucket.rawBySrc[doc.src] || 0) + 1;
      bucket.rawTotal++;
      if (doc.src === 'offbook') {
        const sc = doc.subComp || (isDeskB ? 'kps' : 'hjf');
        bucket.offByComp[sc] = (bucket.offByComp[sc] || 0) + 1;
      }
      const record = { ...doc, origDate: doc.date, isCarryover: false, carryFromDate: '', rejectedItems: [], subComp: doc.subComp || doc.src, catId, catLabel: CAT_LABEL_MAP[catId] || catId };
      bucket.docs.push(record);
      validDocs.push(record);
    });

    const prHeldSlips = [];
    const prOverduePendingSlips = [];
    holdEvents.forEach(h => {
      const hitCur = isAllDates || (h.prDate && matchesDateFilter(h.prDate, dateFilter));
      if (hitCur) {
        const bucket = stats[h.catId];
        if (bucket) {
          bucket.prHoldBySrc[h.src] = (bucket.prHoldBySrc[h.src] || 0) + 1;
          bucket.prHold++;
        }
        prHeldSlips.push(h);
      } else if (h.status === 'held' && !isAllDates && upperDate && h.prDate && h.prDate < upperDate) {
        prOverduePendingSlips.push(h);
      }
    });

    const prCarrySlips = [];
    carryEvents.forEach(ev => {
      const hitCur = isAllDates || (ev.effectiveDate && matchesDateFilter(ev.effectiveDate, dateFilter));
      if (!hitCur) return;
      const bucket = stats[ev.catId];
      if (bucket) {
        bucket.carryBySrc[ev.src] = (bucket.carryBySrc[ev.src] || 0) + 1;
        bucket.carryover++;
        if (ev.carryFromDate && !bucket.carryDates.includes(ev.carryFromDate)) {
          bucket.carryDates.push(ev.carryFromDate);
        }
      }
      prCarrySlips.push(ev);
    });

    // 净配送 = max(0, 原始总单 - 当日暂扣) + 往期今日补送
    DELIV_CATS.forEach(c => {
      const s = stats[c.id];
      let catNetTotal = 0;
      SRC_KEYS.forEach(k => {
        const raw = s.rawBySrc[k] || 0;
        const hold = s.prHoldBySrc[k] || 0;
        const carry = s.carryBySrc[k] || 0;
        s[k] = Math.max(0, raw - hold) + carry;
        catNetTotal += s[k];
      });
      s.total = catNetTotal;
    });

    const totals = DELIV_CATS.reduce((acc, c) => {
      const s = stats[c.id];
      SRC_KEYS.forEach(k => {
        acc[k] += (s[k] || 0);
        acc.rawBySrc[k] += (s.rawBySrc[k] || 0);
        acc.prHoldBySrc[k] += (s.prHoldBySrc[k] || 0);
        acc.carryBySrc[k] += (s.carryBySrc[k] || 0);
      });
      ['hjf', 'ost', 'kps', 'bjl', 'ckm'].forEach(k => {
        acc.offByComp[k] += (s.offByComp[k] || 0);
      });
      acc.rawTotal += s.rawTotal;
      acc.prHold += s.prHold;
      acc.carryover += s.carryover;
      acc.total += s.total;
      return acc;
    }, {
      hjf: 0, ost: 0, ost_vnext: 0, kps: 0, bjl: 0, ckm: 0, offbook: 0,
      rawBySrc: { hjf: 0, ost: 0, ost_vnext: 0, kps: 0, bjl: 0, ckm: 0, offbook: 0 },
      prHoldBySrc: { hjf: 0, ost: 0, ost_vnext: 0, kps: 0, bjl: 0, ckm: 0, offbook: 0 },
      offByComp: { hjf: 0, ost: 0, kps: 0, bjl: 0, ckm: 0 },
      carryBySrc: { hjf: 0, ost: 0, ost_vnext: 0, kps: 0, bjl: 0, ckm: 0, offbook: 0 },
      rawTotal: 0, prHold: 0, carryover: 0, total: 0
    });

    const offSelfCount = Array.from(offSelfByDate.entries())
      .reduce((s, [dt, n]) => s + (isAllDates || matchesDateFilter(dt, dateFilter) ? n : 0), 0);
    const stockHitCount = Array.from(stockHitByDate.entries())
      .reduce((s, [dt, n]) => s + (isAllDates || matchesDateFilter(dt, dateFilter) ? n : 0), 0);

    return {
      deskGroup,
      stats,
      totals,
      conflicts,
      validDocs,
      prHeldSlips: prHeldSlips.sort((a, b) => String(b.prDate || '').localeCompare(String(a.prDate || '')) || String(a.catId).localeCompare(String(b.catId))),
      prCarrySlips: prCarrySlips.sort((a, b) => String(b.effectiveDate || '').localeCompare(String(a.effectiveDate || ''))),
      prOverduePendingSlips: prOverduePendingSlips.sort((a, b) => String(a.prDate || '').localeCompare(String(b.prDate || ''))),
      prSplitPendingSlips: splitPendingSlips.sort((a, b) => String(b.prDate || '').localeCompare(String(a.prDate || ''))),
      heldDocs: prHeldSlips,
      allHeldCount: holdEvents.length,
      otherHeldCount: prOverduePendingSlips.length,
      rejectedDropped: [],
      unmatchedPendingPrs: [],
      offSelfCount,
      stockHitCount,
      selfItems: rawSelfItems
        .filter(x => isAllDates || matchesDateFilter(x.date, dateFilter))
        .sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')) || String(a.src || '').localeCompare(String(b.src || ''))),
      dateDocCounts,
      availDates: Array.from(availDatesSet).filter(Boolean).sort().reverse()
    };
  }

  function fmtRegPlusCarryText(total, carry) {
    return carry > 0 ? `${total - carry}+${carry}` : String(total);
  }

  function buildDeliveryReportText(sum, dateFilter) {
    const dtLabel = formatDateFilterLabel(dateFilter);
    const isDeskB = sum.deskGroup === 'kps_bjl_ckm';
    const deskLabel = isDeskB ? 'B岗·KPS+BJL+CKM' : 'A岗·HJF+OST';
    const lines = [`【配送单据汇总（${deskLabel}）· ${dtLabel}】`];
    const fmtSrc = (s, k) => {
      const base = fmtRegPlusCarryText(s[k] || 0, (s.carryBySrc && s.carryBySrc[k]) || 0);
      const h = (s.prHoldBySrc && s.prHoldBySrc[k]) || 0;
      return h > 0 ? `${base}(暂-${h})` : base;
    };
    const fmtOff = (s) => {
      if (!s.offbook) return '不在帐 0';
      const oc = s.offByComp || {};
      return isDeskB
        ? `不在帐 ${s.offbook}[KPS ${oc.kps || 0}/BJL ${oc.bjl || 0}/CKM ${oc.ckm || 0}]`
        : `不在帐 ${s.offbook}[HJF ${oc.hjf || 0}/OST ${oc.ost || 0}]`;
    };
    DELIV_CATS.forEach(c => {
      const s = sum.stats[c.id];
      const modParts = [];
      if (s.prHold > 0) modParts.push(`原${s.rawTotal}−暂${s.prHold}`);
      if (s.carryover > 0) modParts.push(`+补${s.carryover}${s.carryDates.length ? `:${s.carryDates.map(d => d.slice(5)).join('/')}` : ''}`);
      const modNote = modParts.length ? `${modParts.join(' ')} ｜ ` : '';
      if (isDeskB) {
        lines.push(`${c.label}：${s.total} 单（${modNote}KPS ${fmtSrc(s, 'kps')} / BJL ${fmtSrc(s, 'bjl')} / CKM ${fmtSrc(s, 'ckm')} / ${fmtOff(s)}）`);
      } else {
        lines.push(`${c.label}：${s.total} 单（${modNote}HJF ${fmtSrc(s, 'hjf')} / OST ${fmtSrc(s, 'ost')}${s.ost_vnext ? ` / OST(新) ${fmtSrc(s, 'ost_vnext')}` : ''} / ${fmtOff(s)}）`);
      }
    });
    const totParts = [];
    if (sum.totals.prHold > 0) totParts.push(`原${sum.totals.rawTotal} − 暂${sum.totals.prHold}`);
    if (sum.totals.carryover > 0) totParts.push(`补送+${sum.totals.carryover}`);
    const totNote = totParts.length ? `${totParts.join(' ｜ ')} ｜ ` : '';
    if (isDeskB) {
      lines.push(`合计：${sum.totals.total} 单（${totNote}KPS ${fmtSrc(sum.totals, 'kps')} / BJL ${fmtSrc(sum.totals, 'bjl')} / CKM ${fmtSrc(sum.totals, 'ckm')} / ${fmtOff(sum.totals)}）`);
    } else {
      lines.push(`合计：${sum.totals.total} 单（${totNote}HJF ${fmtSrc(sum.totals, 'hjf')} / OST ${fmtSrc(sum.totals, 'ost')}${sum.totals.ost_vnext ? ` / OST(新) ${fmtSrc(sum.totals, 'ost_vnext')}` : ''} / ${fmtOff(sum.totals)}）`);
    }
    const activeHolds = sum.prHeldSlips || sum.heldDocs || [];
    if (activeHolds.length > 0) {
      const byCat = {};
      activeHolds.forEach(h => {
        const lbl = h.catLabel || '未分类';
        byCat[lbl] = (byCat[lbl] || 0) + 1;
      });
      lines.push(`请购暂扣（不配送）：${activeHolds.length} 单（${Object.entries(byCat).map(([k, v]) => `${k} ${v}`).join(' / ')}）`);
    }
    if (sum.selfItems && sum.selfItems.length > 0) {
      const byLbl = {};
      sum.selfItems.forEach(x => {
        const lbl = formatDocSourceLabel(x);
        byLbl[lbl] = (byLbl[lbl] || 0) + 1;
      });
      lines.push(`自取：${sum.selfItems.length} 行（${Object.entries(byLbl).map(([k, v]) => `${k} ${v}`).join(' / ')}）`);
    } else if (sum.offSelfCount > 0) {
      lines.push(`不在帐自取：${sum.offSelfCount} 行（已排除）`);
    }
    if (sum.conflicts.length) {
      lines.push(`⚠️ 混类异常单据：${sum.conflicts.length} 单（未计入合计）`);
    }
    return lines.join('\n');
  }

  function exportOffbookWorkbook() {
    const allRaw = getMergedOffbookRows();
    const df = offState.dateFilter || 'ALL';
    const all = isDateFilterAll(df) ? allRaw : allRaw.filter(x => matchesDateFilter(x.isoDate, df));
    const to12 = arr => arr.map(x => [
      x.cnDate, x.code, x.name, x.indo, x.model, x.unit,
      x.qty, x.deptPerson, x.loc, x.extra1, x.extra2, x.remark
    ]);
    const ho = to12(all.filter(x => x.group === 'hjf_ost'));
    const kb = to12(all.filter(x => x.group === 'kps_bjl_ckm'));
    const suffix = isDateFilterAll(df) ? '' : `_${formatDateFilterFileTag(df)}`;
    const outName = `不在帐物资汇总（HJF+OST 与 KPS+BJL+CKM）${suffix}.xlsx`;
    U.exportWorkbook([
      { name: 'HJF+OST', headers: OFF_HEADERS_12, rows: ho, textCols: [0, 1, 8], numCols: [6], colWidths: OFF_COL_WIDTHS_12 },
      { name: 'KPS+BJL+CKM', headers: OFF_HEADERS_12, rows: kb, textCols: [0, 1, 8], numCols: [6], colWidths: OFF_COL_WIDTHS_12 }
    ], outName);
    U.toast('已导出：' + outName, 'success');
  }

  function exportDeliveryWorkbook(sum, dateFilter) {
    const isDeskB = sum.deskGroup === 'kps_bjl_ckm';
    const sumRows = DELIV_CATS.map(c => {
      const s = sum.stats[c.id];
      const oc = s.offByComp || {};
      return isDeskB
        ? [c.label, (s.kps || 0) - (s.carryBySrc.kps || 0), (s.bjl || 0) - (s.carryBySrc.bjl || 0), (s.ckm || 0) - (s.carryBySrc.ckm || 0), oc.kps || 0, oc.bjl || 0, oc.ckm || 0, s.rawTotal || 0, s.prHold || 0, s.carryover || 0, s.total]
        : [c.label, s.hjf - (s.carryBySrc.hjf || 0), s.ost - (s.carryBySrc.ost || 0), (s.ost_vnext || 0) - (s.carryBySrc.ost_vnext || 0), oc.hjf || 0, oc.ost || 0, s.rawTotal || 0, s.prHold || 0, s.carryover || 0, s.total];
    });
    const toc = sum.totals.offByComp || {};
    sumRows.push(isDeskB
      ? ['合计', (sum.totals.kps || 0) - (sum.totals.carryBySrc.kps || 0), (sum.totals.bjl || 0) - (sum.totals.carryBySrc.bjl || 0), (sum.totals.ckm || 0) - (sum.totals.carryBySrc.ckm || 0), toc.kps || 0, toc.bjl || 0, toc.ckm || 0, sum.totals.rawTotal || 0, sum.totals.prHold || 0, sum.totals.carryover || 0, sum.totals.total]
      : ['合计', sum.totals.hjf - (sum.totals.carryBySrc.hjf || 0), sum.totals.ost - (sum.totals.carryBySrc.ost || 0), (sum.totals.ost_vnext || 0) - (sum.totals.carryBySrc.ost_vnext || 0), toc.hjf || 0, toc.ost || 0, sum.totals.rawTotal || 0, sum.totals.prHold || 0, sum.totals.carryover || 0, sum.totals.total]);

    const uniqJoin = (arr, fn) => Array.from(new Set(arr.map(fn).map(v => String(v || '').trim()).filter(Boolean))).join(' / ');
    const detailRows = [];
    sum.validDocs.forEach(d => {
      const names = d.items.map(x => `${x.name || x.code}×${x.qty}${x.unit || ''}`).join('；');
      const locs = uniqJoin(d.items, x => x.loc);
      const remarks = uniqJoin(d.items, x => x.remark !== undefined ? x.remark : x.rem);
      const lineRemarks = uniqJoin(d.items, x => x.lineRemark);
      detailRows.push([d.date, formatDocSourceLabel(d), d.catLabel, d.docNo, d.dept, locs, d.items.length, names, remarks, lineRemarks]);
    });

    const conflictRows = [];
    sum.conflicts.forEach(cf => {
      cf.items.forEach(it => {
        conflictRows.push([cf.date, formatDocSourceLabel(cf), cf.docNo, cf.dept, cf.catLabels.join(' / '), it.catLabel, it.wh, it.code, it.name, it.loc]);
      });
    });

    const heldRows = (sum.prHeldSlips || []).map(h => [
      h.outDate || h.prDate,
      h.srcLabel || String(h.src || '').toUpperCase(),
      h.baseWh,
      h.catLabel,
      h.dept,
      h.status === 'deferred' ? `已延至${h.deferredToDate}` : '待同意(暂扣-1)',
      h.items.map(x => `${x.name || x.code}×${x.qty}${x.unit || ''}`).join('；')
    ]);

    const selfDetailRows = (sum.selfItems || []).map(x => [
      x.date, formatDocSourceLabel(x), x.docNo, x.wh, x.dept, x.code, x.name, x.qty, x.unit, x.loc, x.remark !== undefined ? x.remark : x.rem, x.lineRemark || ''
    ]);

    const tag = formatDateFilterFileTag(dateFilter);
    const outName = isDeskB
      ? `配送单据统计（KPS+BJL+CKM+不在帐）_${tag}.xlsx`
      : `配送单据统计（HJF+OST+不在帐）_${tag}.xlsx`;
    const sumHeaders = isDeskB
      ? ['分类', 'KPS', 'BJL', 'CKM', '不在帐-KPS', '不在帐-BJL', '不在帐-CKM', '原始总单', '请购暂扣(-)', '补送(+)', '净配送']
      : ['分类', 'HJF', 'OST', 'OST(新)', '不在帐-HJF', '不在帐-OST', '原始总单', '请购暂扣(-)', '补送(+)', '净配送'];
    const sheets = [
      { name: '配送汇总', headers: sumHeaders, rows: sumRows, numCols: isDeskB ? [1, 2, 3, 4, 5, 6, 7, 8, 9, 10] : [1, 2, 3, 4, 5, 6, 7, 8, 9], colWidths: isDeskB ? [22, 9, 9, 9, 12, 12, 12, 10, 11, 10, 10] : [22, 9, 9, 11, 12, 12, 10, 11, 10, 10] },
      { name: '配送明细', headers: ['日期', '来源', '分类', '单据号', '部门/领料人', '货位', '行数', '物资摘要', '备注', '行备注'], rows: detailRows, textCols: [0, 3], numCols: [6], colWidths: [12, 13, 12, 22, 20, 18, 8, 38, 24, 24] }
    ];
    if (selfDetailRows.length) {
      sheets.push({
        name: '自取明细',
        headers: ['日期', '来源', '单据号', '仓库', '部门/领料人', '编码', '物资名称', '数量', '单位', '货位', '备注', '行备注'],
        rows: selfDetailRows, textCols: [0, 2, 5], numCols: [7], colWidths: [12, 12, 20, 12, 18, 14, 24, 9, 7, 14, 22, 22]
      });
    }
    if (heldRows.length) {
      sheets.push({
        name: '请购暂扣(不配送)',
        headers: ['出库日期', '来源', '仓库', '分类', '领用部门', '状态', '物资明细'],
        rows: heldRows, textCols: [0], colWidths: [12, 12, 12, 10, 18, 16, 40]
      });
    }
    if (conflictRows.length) {
      sheets.push({
        name: '混类异常',
        headers: ['日期', '来源', '单据号', '部门', '冲突分类', '本行分类', '仓库', '编码', '名称', '货位'],
        rows: conflictRows, textCols: [0, 2, 7], colWidths: [12, 12, 22, 18, 28, 20, 12, 14, 24, 16]
      });
    }
    U.exportWorkbook(sheets, outName);
    U.toast('已导出：' + outName, 'success');
  }

  function collectRawSelfDocs(deskGroup) {
    rebuildStockLocIndex();
    const isDeskB = deskGroup === 'kps_bjl_ckm';
    const availDatesSet = new Set();
    const allDocMap = new Map();
    const stockHitByDate = new Map();

    const pushItem = (src, docNo, date, dept, wh, code, name, qty, unit, loc, rem, res, subComp = '', remark = '', lineRemark = '') => {
      if (date) availDatesSet.add(date);
      const catId = (res && typeof res === 'object') ? res.catId : res;
      const catSource = (res && typeof res === 'object') ? (res.source || '') : '';
      const matchedLoc = (res && typeof res === 'object') ? (res.matchedLoc || '') : '';
      if (catSource === '现存量') {
        stockHitByDate.set(date || '', (stockHitByDate.get(date || '') || 0) + 1);
      }
      const key = `${src}|${docNo}`;
      if (!allDocMap.has(key)) {
        allDocMap.set(key, { src, subComp: subComp || src, docNo, date, dept, cats: new Set(), items: [] });
      }
      const d = allDocMap.get(key);
      d.cats.add(catId);
      const rmk = String(remark || '').trim();
      const lrmk = String(lineRemark || '').trim();
      d.items.push({ catId, catLabel: CAT_LABEL_MAP[catId] || catId, catSource, matchedLoc, dept, wh, code, name, qty, unit, loc, rem, remark: rmk, lineRemark: lrmk });
    };

    const feedHjf16Self = (srcKey) => {
      (buckets[srcKey]?.selfRows || []).forEach((r, idx) => {
        const dt = normIsoDateAny(r[2]);
        const wh = String(r[3] || '').trim();
        const dept = String(r[5] || '').trim();
        const code = String(r[6] || '').trim();
        const name = String(r[7] || '').trim();
        const unit = String(r[8] || '').trim();
        const qty = r[9];
        const remark = String(r[10] || '').trim();
        const lineRemark = String(r[11] || '').trim();
        const rem = `${remark} ${lineRemark}`.trim();
        const loc = String(r[15] || '').trim();
        if (parseQty(qty) < 0 || isFiveGasItem(name, code)) return;
        if (!isDeskB && isDeskAExcludedLoc(loc)) return;
        const docNo = String(r[1] || '').trim() || `NO_DOC_${dt}_${dept}_${idx}`;
        pushItem(srcKey, docNo, dt, dept, wh, code, name, qty, unit, loc, rem, resolveInbookCategory(srcKey, r), '', remark, lineRemark);
      });
    };

    if (!isDeskB) {
      feedHjf16Self('hjf');
      feedHjf16Self('ost_vnext');
      (buckets.ost.selfRows || []).forEach((rawRow, idx) => {
        const r = (Array.isArray(rawRow) && rawRow.length === 17) ? rawRow.slice(1) : rawRow;
        const dt = normIsoDateAny(r[1]);
        const wh = String(r[2] || '').trim();
        const dept = String(r[4] || '').trim();
        const code = String(r[5] || '').trim();
        const name = String(r[6] || '').trim();
        const unit = String(r[7] || '').trim();
        const qty = r[8];
        const remark = String(r[9] || '').trim();
        const lineRemark = String(r[10] || '').trim();
        const rem = `${remark} ${lineRemark}`.trim();
        const loc = String(r[15] || '').trim();
        if (parseQty(qty) < 0 || isFiveGasItem(name, code) || isDeskAExcludedLoc(loc)) return;
        const docNo = String(r[0] || '').trim() || `NO_DOC_${dt}_${dept}_${idx}`;
        pushItem('ost', docNo, dt, dept, wh, code, name, qty, unit, loc, rem, resolveInbookCategory('ost', r), '', remark, lineRemark);
      });
    } else {
      (buckets.kps.selfRows || []).forEach((r, idx) => {
        const dt = normIsoDateAny(r[1]);
        const wh = String(r[2] || '').trim();
        const dept = String(r[4] || '').trim();
        const code = String(r[5] || '').trim();
        const name = String(r[6] || '').trim();
        const unit = String(r[7] || '').trim();
        const qty = r[8];
        const lineRemark = String(r[9] || '').trim();
        const remark = String(r[12] || '').trim();
        const rem = `${lineRemark} ${remark}`.trim();
        const loc = String(r[13] || '').trim();
        if (parseQty(qty) < 0 || isFiveGasItem(name, code)) return;
        const docNo = String(r[0] || '').trim() || `NO_DOC_${dt}_${dept}_${idx}`;
        pushItem('kps', docNo, dt, dept, wh, code, name, qty, unit, loc, rem, resolveInbookCategory('kps', r), '', remark, lineRemark);
      });
      feedHjf16Self('bjl');
      feedHjf16Self('ckm');
    }

    const targetOffGroup = isDeskB ? 'kps_bjl_ckm' : 'hjf_ost';
    getMergedOffbookRows().forEach(it => {
      if (it.group !== targetOffGroup || it.isGas) return;
      if (!isDeskB && isDeskAExcludedLoc(it.loc)) return;
      if (it.isoDate) availDatesSet.add(it.isoDate);
      if (it.qty !== '' && it.qty != null && parseQty(it.qty) < 0) return;
      if (isFiveGasItem(it.name, it.code)) return;
      const isSelf = Boolean(it.isSelfPickup) || isOffbookSelfPickup([it.remark, it.model, it.extra1, it.extra2, it.deptPerson, it.loc, it.name], '');
      if (!isSelf) return;
      const res = resolveOffbookCategory(it);
      const subComp = inferOffbookSubComp(it, isDeskB);
      const deptKey = normalizeOffbookDeptKey(it.deptPerson);
      const groupDocKey = `${it.isoDate}|${subComp}|${deptKey}|${res.catId}`;
      const offRemark = String(it.remark || '').trim() || '自取';
      pushItem('offbook', groupDocKey, it.isoDate, deptKey, '不在帐', it.code, it.name, it.qty, it.unit, it.loc, offRemark, res, subComp, offRemark, '');
    });

    return { allDocMap, availDatesSet, stockHitByDate };
  }

  function computeSelfSummary(dateFilter = 'ALL', deskGroup = 'hjf_ost') {
    const { allDocMap, availDatesSet, stockHitByDate } = collectRawSelfDocs(deskGroup);
    const isDeskB = deskGroup === 'kps_bjl_ckm';
    const isAllDates = isDateFilterAll(dateFilter);
    const stats = {};
    DELIV_CATS.forEach(c => {
      stats[c.id] = {
        hjf: 0, ost: 0, ost_vnext: 0, kps: 0, bjl: 0, ckm: 0, offbook: 0,
        offByComp: { hjf: 0, ost: 0, kps: 0, bjl: 0, ckm: 0 },
        total: 0,
        docs: []
      };
    });
    const conflicts = [];
    const validDocs = [];
    const dateDocCounts = new Map();
    let totalRows = 0;

    allDocMap.forEach(doc => {
      if (doc.date) dateDocCounts.set(doc.date, (dateDocCounts.get(doc.date) || 0) + 1);
      if (!isAllDates && !matchesDateFilter(doc.date, dateFilter)) return;
      if (doc.cats.size > 1) {
        conflicts.push({
          src: doc.src,
          subComp: doc.subComp || doc.src,
          docNo: doc.docNo,
          date: doc.date,
          dept: doc.dept,
          catLabels: Array.from(doc.cats).map(id => CAT_LABEL_MAP[id] || id),
          items: doc.items
        });
        return;
      }
      const catId = Array.from(doc.cats)[0];
      const bucket = stats[catId];
      if (!bucket) return;
      bucket[doc.src] = (bucket[doc.src] || 0) + 1;
      if (doc.src === 'offbook') {
        const sc = doc.subComp || (isDeskB ? 'kps' : 'hjf');
        bucket.offByComp[sc] = (bucket.offByComp[sc] || 0) + 1;
      }
      bucket.total++;
      totalRows += doc.items.length;
      const record = { ...doc, subComp: doc.subComp || doc.src, catId, catLabel: CAT_LABEL_MAP[catId] || catId };
      bucket.docs.push(record);
      validDocs.push(record);
    });

    const totals = DELIV_CATS.reduce((acc, c) => {
      const s = stats[c.id];
      acc.hjf += s.hjf; acc.ost += s.ost; acc.ost_vnext += s.ost_vnext;
      acc.kps += s.kps; acc.bjl += s.bjl; acc.ckm += s.ckm; acc.offbook += s.offbook;
      ['hjf', 'ost', 'kps', 'bjl', 'ckm'].forEach(k => { acc.offByComp[k] += (s.offByComp[k] || 0); });
      acc.total += s.total;
      return acc;
    }, { hjf: 0, ost: 0, ost_vnext: 0, kps: 0, bjl: 0, ckm: 0, offbook: 0, offByComp: { hjf: 0, ost: 0, kps: 0, bjl: 0, ckm: 0 }, total: 0 });

    const stockHitCount = Array.from(stockHitByDate.entries())
      .reduce((s, [dt, n]) => s + (isAllDates || matchesDateFilter(dt, dateFilter) ? n : 0), 0);

    return {
      deskGroup,
      stats,
      totals,
      totalRows,
      conflicts,
      validDocs,
      stockHitCount,
      dateDocCounts,
      availDates: Array.from(availDatesSet).filter(Boolean).sort().reverse()
    };
  }

  function buildSelfReportText(sum, dateFilter) {
    const dtLabel = formatDateFilterLabel(dateFilter);
    const isDeskB = sum.deskGroup === 'kps_bjl_ckm';
    const deskLabel = isDeskB ? 'B岗·KPS+BJL+CKM' : 'A岗·HJF+OST';
    const lines = [`【自取单据汇总（${deskLabel}）· ${dtLabel}】`];
    const fmtOff = (s) => {
      if (!s.offbook) return '不在帐 0';
      const oc = s.offByComp || {};
      return isDeskB
        ? `不在帐 ${s.offbook}[KPS ${oc.kps || 0}/BJL ${oc.bjl || 0}/CKM ${oc.ckm || 0}]`
        : `不在帐 ${s.offbook}[HJF ${oc.hjf || 0}/OST ${oc.ost || 0}]`;
    };
    DELIV_CATS.forEach(c => {
      const s = sum.stats[c.id];
      if (isDeskB) {
        lines.push(`${c.label}：${s.total} 单（KPS ${s.kps || 0} / BJL ${s.bjl || 0} / CKM ${s.ckm || 0} / ${fmtOff(s)}）`);
      } else {
        lines.push(`${c.label}：${s.total} 单（HJF ${s.hjf} / OST ${s.ost}${s.ost_vnext ? ` / OST(新) ${s.ost_vnext}` : ''} / ${fmtOff(s)}）`);
      }
    });
    if (isDeskB) {
      lines.push(`合计：${sum.totals.total} 单（共 ${sum.totalRows || 0} 行 ｜ KPS ${sum.totals.kps || 0} / BJL ${sum.totals.bjl || 0} / CKM ${sum.totals.ckm || 0} / ${fmtOff(sum.totals)}）`);
    } else {
      lines.push(`合计：${sum.totals.total} 单（共 ${sum.totalRows || 0} 行 ｜ HJF ${sum.totals.hjf} / OST ${sum.totals.ost}${sum.totals.ost_vnext ? ` / OST(新) ${sum.totals.ost_vnext}` : ''} / ${fmtOff(sum.totals)}）`);
    }
    if (sum.conflicts.length) {
      lines.push(`⚠️ 混类异常单据：${sum.conflicts.length} 单（未计入合计）`);
    }
    return lines.join('\n');
  }

  function exportSelfWorkbook(sum, dateFilter) {
    const isDeskB = sum.deskGroup === 'kps_bjl_ckm';
    const sumRows = DELIV_CATS.map(c => {
      const s = sum.stats[c.id];
      const oc = s.offByComp || {};
      return isDeskB
        ? [c.label, s.kps || 0, s.bjl || 0, s.ckm || 0, oc.kps || 0, oc.bjl || 0, oc.ckm || 0, s.total]
        : [c.label, s.hjf, s.ost, s.ost_vnext || 0, oc.hjf || 0, oc.ost || 0, s.total];
    });
    const toc = sum.totals.offByComp || {};
    sumRows.push(isDeskB
      ? ['合计', sum.totals.kps || 0, sum.totals.bjl || 0, sum.totals.ckm || 0, toc.kps || 0, toc.bjl || 0, toc.ckm || 0, sum.totals.total]
      : ['合计', sum.totals.hjf, sum.totals.ost, sum.totals.ost_vnext || 0, toc.hjf || 0, toc.ost || 0, sum.totals.total]);

    const uniqJoin = (arr, fn) => Array.from(new Set(arr.map(fn).map(v => String(v || '').trim()).filter(Boolean))).join(' / ');
    const detailRows = [];
    sum.validDocs.forEach(d => {
      const names = d.items.map(x => `${x.name || x.code}×${x.qty}${x.unit || ''}`).join('；');
      const locs = uniqJoin(d.items, x => x.loc);
      const remarks = uniqJoin(d.items, x => x.remark !== undefined ? x.remark : x.rem);
      const lineRemarks = uniqJoin(d.items, x => x.lineRemark);
      detailRows.push([d.date, formatDocSourceLabel(d), d.catLabel, d.docNo, d.dept, locs, d.items.length, names, remarks, lineRemarks]);
    });

    const conflictRows = [];
    sum.conflicts.forEach(cf => {
      cf.items.forEach(it => {
        conflictRows.push([cf.date, formatDocSourceLabel(cf), cf.docNo, cf.dept, cf.catLabels.join(' / '), it.catLabel, it.wh, it.code, it.name, it.loc]);
      });
    });

    const tag = formatDateFilterFileTag(dateFilter);
    const outName = isDeskB
      ? `自取单据统计（KPS+BJL+CKM+不在帐）_${tag}.xlsx`
      : `自取单据统计（HJF+OST+不在帐）_${tag}.xlsx`;
    const sumHeaders = isDeskB
      ? ['分类', 'KPS', 'BJL', 'CKM', '不在帐-KPS', '不在帐-BJL', '不在帐-CKM', '合计']
      : ['分类', 'HJF', 'OST', 'OST(新)', '不在帐-HJF', '不在帐-OST', '合计'];
    const sheets = [
      { name: '自取汇总', headers: sumHeaders, rows: sumRows, numCols: isDeskB ? [1, 2, 3, 4, 5, 6, 7] : [1, 2, 3, 4, 5, 6], colWidths: isDeskB ? [22, 9, 9, 9, 12, 12, 12, 10] : [22, 9, 9, 11, 12, 12, 10] },
      { name: '自取明细', headers: ['日期', '来源', '分类', '单据号', '部门/领料人', '货位', '行数', '物资摘要', '备注', '行备注'], rows: detailRows, textCols: [0, 3], numCols: [6], colWidths: [12, 13, 12, 22, 20, 18, 8, 38, 24, 24] }
    ];
    if (conflictRows.length) {
      sheets.push({
        name: '混类异常',
        headers: ['日期', '来源', '单据号', '部门', '冲突分类', '本行分类', '仓库', '编码', '名称', '货位'],
        rows: conflictRows, textCols: [0, 2, 7], colWidths: [12, 12, 22, 18, 28, 20, 12, 14, 24, 16]
      });
    }
    U.exportWorkbook(sheets, outName);
    U.toast('已导出：' + outName, 'success');
  }

  function renderNavTabs(root) {
    const switchDesk = async (nextDesk) => {
      if (activeDesk === nextDesk) return;
      activeDesk = nextDesk;
      try { localStorage.setItem(DESK_MODE_KEY, activeDesk); } catch {}
      const targetGroup = activeDesk === 'B' ? 'kps_bjl_ckm' : 'hjf_ost';
      delivState.deskGroup = targetGroup;
      delivState.activeCat = 'ALL';
      delivState.activeSrc = 'ALL';
      delivState.page = 1;
      selfPickState.deskGroup = targetGroup;
      selfPickState.activeCat = 'ALL';
      selfPickState.activeSrc = 'ALL';
      selfPickState.page = 1;
      try { localStorage.setItem(DELIV_DESK_LS_KEY, targetGroup); } catch {}
      if (offState.activeGroup === 'hjf_ost' || offState.activeGroup === 'kps_bjl_ckm') {
        offState.activeGroup = targetGroup;
        offState.page = 1;
      }
      if (activeDesk === 'B' && DESK_A_MODES.includes(companyMode)) {
        companyMode = 'kps';
        try { localStorage.setItem(MODE_KEY, companyMode); } catch {}
        if (!getState(companyMode)._loaded) await hydrateBucket(companyMode);
      } else if (activeDesk === 'A' && DESK_B_MODES.includes(companyMode)) {
        companyMode = 'hjf';
        try { localStorage.setItem(MODE_KEY, companyMode); } catch {}
        if (!getState(companyMode)._loaded) await hydrateBucket(companyMode);
      }
      renderModule(root);
    };
    const btnDeskA = root.querySelector('#m1-desk-a');
    const btnDeskB = root.querySelector('#m1-desk-b');
    if (btnDeskA) btnDeskA.onclick = () => switchDesk('A');
    if (btnDeskB) btnDeskB.onclick = () => switchDesk('B');

    const nav = root.querySelector('#m1-mode-tabs');
    if (!nav) return;
    nav.querySelectorAll('[data-tab]').forEach(btn => {
      btn.onclick = async () => {
        const next = btn.dataset.tab;
        if (companyMode === next) return;
        companyMode = next;
        try { localStorage.setItem(MODE_KEY, companyMode); } catch {}
        if (DESK_B_MODES.includes(companyMode)) activeDesk = 'B';
        else if (DESK_A_MODES.includes(companyMode)) activeDesk = 'A';
        try { localStorage.setItem(DESK_MODE_KEY, activeDesk); } catch {}
        if (['hjf', 'ost', 'ost_vnext', 'kps', 'bjl', 'ckm'].includes(companyMode) && !getState(companyMode)._loaded) {
          await hydrateBucket(companyMode);
        } else if (companyMode === 'offbook') {
          await hydrateOffbook(false);
        } else if (companyMode === 'delivery' || companyMode === 'selfpickup') {
          await Promise.all([hydrateBucket('hjf'), hydrateBucket('ost'), hydrateBucket('ost_vnext'), hydrateBucket('kps'), hydrateBucket('bjl'), hydrateBucket('ckm'), hydrateOffbook(false)]);
        }
        renderModule(root);
      };
    });
    if (typeof U.attachFlipTabs === 'function') {
      U.attachFlipTabs(nav, {
        storageKey: activeDesk === 'B' ? 'wb_16col_subtab_b_v1' : 'wb_16col_subtab_a_v1',
        activeId: companyMode,
        idAttr: 'data-tab'
      });
    }
  }

  function renderModule(root) {
    const isHjf = companyMode === 'hjf';
    const isOst = companyMode === 'ost';
    const isOstVn = companyMode === 'ost_vnext';
    const isKps = companyMode === 'kps';
    const isBjl = companyMode === 'bjl';
    const isCkm = companyMode === 'ckm';
    const isOff = companyMode === 'offbook';
    const isDeliv = companyMode === 'delivery';
    const isSelfTab = companyMode === 'selfpickup';
    if (DESK_B_MODES.includes(companyMode)) activeDesk = 'B';
    else if (DESK_A_MODES.includes(companyMode)) activeDesk = 'A';
    const isDeskBNav = activeDesk === 'B';

    if (WB.activeModId === 'mod_16col_yellow' && typeof WB.setFormatScope === 'function') {
      const scope = isKps ? 'kps' : (isBjl ? 'bjl' : (isCkm ? 'ckm' : (isOst ? 'ost' : (isOstVn ? 'ost_vnext' : (isOff ? 'off' : '')))));
      const label = isKps ? 'KPS 14列' : (isBjl ? 'BJL 16列' : (isCkm ? 'CKM 16列' : (isOst ? 'OST 16列' : (isOstVn ? 'OST(新) 16列' : (isOff ? '不在帐12列' : '')))));
      WB.setFormatScope(scope, label);
    }

    const tabsHtml = `
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <div style="display:inline-flex;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f1f5f9;" title="切换开单岗位：A岗(HJF+OST) ｜ B岗(KPS+BJL+CKM)">
          <button type="button" id="m1-desk-a" class="btn-sm" style="border:none;border-radius:0;padding:4px 9px;font-weight:700;${!isDeskBNav ? 'background:#1e293b;color:#fff;' : 'background:transparent;color:#475569;'}">A岗</button>
          <button type="button" id="m1-desk-b" class="btn-sm" style="border:none;border-radius:0;padding:4px 9px;font-weight:700;${isDeskBNav ? 'background:#0f766e;color:#fff;' : 'background:transparent;color:#475569;'}">B岗</button>
        </div>
        <div class="wb-flip-tabs" id="m1-mode-tabs">
          ${!isDeskBNav ? `
            <button type="button" class="btn-sm ${isHjf ? 'active' : ''}" data-tab="hjf" title="A岗 · HJF 16列">HJF</button>
            <button type="button" class="btn-sm ${isOst ? 'active' : ''}" data-tab="ost" title="A岗 · OST(旧) 16列">OST</button>
            <button type="button" class="btn-sm ${isOstVn ? 'active' : ''}" data-tab="ost_vnext" title="A岗 · OST(新) 按 HJF 16列">OST(新)</button>
          ` : `
            <button type="button" class="btn-sm ${isKps ? 'active' : ''}" data-tab="kps" title="B岗 · KPS 14列">KPS</button>
            <button type="button" class="btn-sm ${isBjl ? 'active' : ''}" data-tab="bjl" title="B岗 · BJL 16列（按 HJF 模板）">BJL</button>
            <button type="button" class="btn-sm ${isCkm ? 'active' : ''}" data-tab="ckm" title="B岗 · CKM 16列（按 HJF 模板）">CKM</button>
          `}
          <button type="button" class="btn-sm ${isOff ? 'active' : ''}" data-tab="offbook">不在帐</button>
          <button type="button" class="btn-sm ${isDeliv ? 'active' : ''}" data-tab="delivery">配送明细</button>
          <button type="button" class="btn-sm ${isSelfTab ? 'active' : ''}" data-tab="selfpickup">自取明细</button>
        </div>
      </div>
    `;

    // ==================== 视图 A：配送明细（A岗 HJF+OST ｜ B岗 KPS+BJL+CKM 双岗位同步） ====================
    if (isDeliv) {
      delivState.deskGroup = isDeskBNav ? 'kps_bjl_ckm' : 'hjf_ost';
      const isDeskB = isDeskBNav;
      const sum = computeDeliverySummary(delivState.dateFilter, delivState.deskGroup);
      const fmtRegPlusCarryHtml = (total, carry) => carry > 0
        ? `${total - carry}<span style="color:#d97706;font-weight:800;">+${carry}</span>`
        : String(total);
      const docMatchesSrc = (d, sKey) => {
        if (!sKey || sKey === 'ALL') return true;
        if (sKey === 'hjf_all') return d.src === 'hjf' || (d.src === 'offbook' && d.subComp === 'hjf');
        if (sKey === 'ost_all') return d.src === 'ost' || d.src === 'ost_vnext' || (d.src === 'offbook' && d.subComp === 'ost');
        if (sKey === 'kps_all') return d.src === 'kps' || (d.src === 'offbook' && d.subComp === 'kps');
        if (sKey === 'bjl_all') return d.src === 'bjl' || (d.src === 'offbook' && d.subComp === 'bjl');
        if (sKey === 'ckm_all') return d.src === 'ckm' || (d.src === 'offbook' && d.subComp === 'ckm');
        if (sKey === 'offbook') return d.src === 'offbook';
        return getDocSourceKey(d) === sKey;
      };
      const catDocsBase = delivState.activeCat === 'ALL'
        ? sum.validDocs
        : (sum.stats[delivState.activeCat] ? sum.stats[delivState.activeCat].docs : []);
      const srcPillDefs = isDeskB
        ? [
          { k: 'ALL', lbl: '全部' },
          { k: 'kps', lbl: 'KPS' },
          { k: 'bjl', lbl: 'BJL' },
          { k: 'ckm', lbl: 'CKM' },
          { k: 'off_kps', lbl: '不在帐-KPS' },
          { k: 'off_bjl', lbl: '不在帐-BJL' },
          { k: 'off_ckm', lbl: '不在帐-CKM' }
        ]
        : [
          { k: 'ALL', lbl: '全部' },
          { k: 'hjf', lbl: 'HJF' },
          { k: 'ost', lbl: 'OST' },
          { k: 'ost_vnext', lbl: 'OST(新)' },
          { k: 'off_hjf', lbl: '不在帐-HJF' },
          { k: 'off_ost', lbl: '不在帐-OST' }
        ];
      const qLower = (delivState.searchQ || '').trim().toLowerCase();
      const uniqJoin = (arr, fn) => Array.from(new Set(arr.map(fn).map(v => String(v || '').trim()).filter(Boolean))).join(' / ');
      const filteredDocs = catDocsBase
        .filter(d => docMatchesSrc(d, delivState.activeSrc))
        .filter(d => {
          if (!qLower) return true;
          return `${formatDocSourceLabel(d)} ${d.docNo} ${d.dept} ${d.catLabel} ${d.items.map(x => `${x.code} ${x.name} ${x.loc} ${x.remark || ''} ${x.lineRemark || ''}`).join(' ')}`.toLowerCase().includes(qLower);
        });
      const docRows = filteredDocs.map(d => [
        d.date,
        formatDocSourceLabel(d),
        d.catLabel,
        d.docNo,
        d.dept,
        uniqJoin(d.items, x => x.catSource === '现存量' ? `${x.loc || '-'}[现存量→${x.matchedLoc}]` : x.loc),
        d.items.length,
        d.items.map(x => `${x.name || x.code}×${x.qty}${x.unit || ''}`).join('；'),
        uniqJoin(d.items, x => x.remark !== undefined ? x.remark : x.rem),
        uniqJoin(d.items, x => x.lineRemark)
      ]);
      const fmtCellNet = (netVal, carryVal, holdVal) => {
        let h = fmtRegPlusCarryHtml(netVal || 0, carryVal || 0);
        if (holdVal > 0) h += `<span style="margin-left:3px;font-size:10.5px;color:#b45309;font-weight:700;">−${holdVal}</span>`;
        return h;
      };
      const prHeldSlips = sum.prHeldSlips || [];
      const prCarrySlips = sum.prCarrySlips || [];
      const prOverdueSlips = sum.prOverduePendingSlips || [];
      const prSplitSlips = sum.prSplitPendingSlips || [];
      const recentPrActions = ((prState.byDesk[delivState.deskGroup] || {}).recentActions || []).slice(0, 6);
      const showPrPanel = prHeldSlips.length || prCarrySlips.length || prOverdueSlips.length || prSplitSlips.length || recentPrActions.length;
      const cellActStyle = (catId, sKey) => (delivState.activeCat === catId && delivState.activeSrc === sKey)
        ? 'background:#dbeafe;font-weight:800;box-shadow:inset 0 0 0 1.5px #2563eb;'
        : '';
      const toc = sum.totals.offByComp || {};
      const activeSrcLabelMap = {
        hjf_all: 'HJF合计', ost_all: 'OST合计', kps_all: 'KPS合计', bjl_all: 'BJL合计', ckm_all: 'CKM合计', offbook: '不在帐合计'
      };
      const prSlipMapByKey = new Map();
      [...prHeldSlips, ...prOverdueSlips, ...prSplitSlips].forEach(s => { if (s && s.slipKey) prSlipMapByKey.set(s.slipKey, s); });
      const renderSlipItemChips = (items, showStatus = true) => items.map(it => {
        const isApp = it.status === 'approved';
        const bg = isApp ? '#ecfdf5' : '#fef3c7';
        const bd = isApp ? '#a7f3d0' : '#fcd34d';
        const fg = isApp ? '#065f46' : '#92400e';
        const tag = showStatus ? (isApp ? '已同意' : '待同意') : '';
        return `<div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;margin:2px 0;">
          ${tag ? `<span style="padding:0 5px;border-radius:4px;background:${bg};border:1px solid ${bd};color:${fg};font-size:10.5px;font-weight:700;">${tag}</span>` : ''}
          <span style="font-weight:600;">${U.escHtml(it.code || '')} ${U.escHtml(it.name || '')}</span>
          ${it.qty ? `<span style="color:#64748b;">×${U.escHtml(it.qty)}${U.escHtml(it.unit || '')}</span>` : ''}
          ${!isApp ? `<button type="button" class="btn btn-success d-pr-approve" data-src="${U.escHtml(it.src)}" data-prkey="${U.escHtml(it.prKey)}" style="font-size:10.5px;padding:0 6px;height:20px;">✔ 同意</button><button type="button" class="btn btn-danger d-pr-reject" data-src="${U.escHtml(it.src)}" data-prkey="${U.escHtml(it.prKey)}" style="font-size:10.5px;padding:0 6px;height:20px;">✕ 拒绝</button>` : ''}
        </div>`;
      }).join('');

      const renderPrOutDateCell = (h) => {
        const od = h.outDate || h.prDate || '';
        const rd = h.reqDate || '';
        const diffNote = (rd && rd !== od)
          ? `<div style="font-size:10px;color:#94a3b8;line-height:1.1;margin-top:2px;">领料 ${U.escHtml(rd.slice(5))}</div>`
          : '';
        return `<input type="date" class="d-pr-outdate" data-slip="${U.escHtml(h.slipKey)}" value="${U.escHtml(od)}" style="width:116px;height:22px;font-size:11px;font-family:monospace;border:1px solid #cbd5e1;border-radius:4px;padding:0 3px;background:#fff;" />${diffNote}`;
      };

      root.innerHTML = `
        <style>
          .m1-detail-tbl { overflow-x: auto; }
          .m1-detail-tbl table { width: 100%; font-size: 12px; table-layout: auto; }
          .m1-detail-tbl th, .m1-detail-tbl td { padding: 5px 7px; vertical-align: top; }
        </style>
        <div class="panel">
          <div class="panel-title">
            ${tabsHtml}
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              ${renderMultiDatePickerHtml('d-mdp', sum.availDates, sum.dateDocCounts, delivState.dateFilter)}
              <span class="pill pill-blue" style="font-size:11.5px;" title="6104CD(钢材/P3) / 6105(油脂/P7)">6104CD:${stockLocState.steelCodes.size} / 6105:${stockLocState.oilCodes.size}</span>
              <button class="btn" id="d-sync-pr" title="${U.escHtml(prState.lastSyncedAt ? `上次同步 ${prState.lastSyncedAt}` : '同步请购审批')}">🔄 请购</button>
              <button class="btn" id="d-sync-stock" title="同步 6104CD / 6105 货位">🔄 现存量</button>
              <button class="btn" id="d-stock-btn" title="${U.escHtml(stockLocState.manualSource || '导入现存量货位表')}">📂 货位表${stockLocState.manualItems.length ? ` (${stockLocState.manualItems.length})` : ''}</button>
              <input type="file" id="d-stock-in" accept=".xlsx,.xls,.csv" class="hidden-input" />
              <button class="btn" id="d-sync-gb">🔄 不在帐</button>
              <button class="btn" id="d-p4-btn" title="${U.escHtml(offState.p4RefSource || '导入P4库')}">📂 P4库${offState.p4RefItems.length ? ` (${offState.p4RefItems.length})` : ''}</button>
              <input type="file" id="d-p4-in" accept=".xlsx,.xls,.csv" class="hidden-input" />
              <button class="btn btn-success" id="d-copy-rep">📋 复制汇总</button>
              <button class="btn btn-primary" id="d-exp-xlsx">💾 导出</button>
            </div>
          </div>

          ${sum.conflicts.length ? `
            <div style="margin:8px 0;padding:10px 12px;background:#fef2f2;border:1.5px solid #ef4444;border-radius:10px;color:#991b1b;font-size:13px;">
              <b>🚨 报错：检测到 ${sum.conflicts.length} 张单据混装多类物资（已暂停计入正常分类）</b>
              <div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px;">
                ${sum.conflicts.map(c => `<span style="background:#fee2e2;border:1px solid #fca5a5;border-radius:6px;padding:2px 8px;font-size:12px;">[${U.escHtml(formatDocSourceLabel(c))}] <b>${U.escHtml(c.docNo)}</b>：${U.escHtml(c.catLabels.join(' + '))}</span>`).join('')}
              </div>
            </div>
          ` : ''}

          <div class="kpi-grid">
            <div class="kpi-card blue" data-dkpi-src="ALL" style="cursor:pointer;"><div class="kpi-label">${isDeskB ? 'B岗总配送单数' : 'A岗总配送单数'}</div><div class="kpi-val">${fmtRegPlusCarryHtml(sum.totals.total, sum.totals.carryover)}${sum.totals.prHold ? `<span style="font-size:11.5px;color:#b45309;font-weight:700;margin-left:6px;">原${sum.totals.rawTotal} −${sum.totals.prHold}</span>` : ''}</div></div>
            <div class="kpi-card" data-dkpi-src="${isDeskB ? 'kps_all' : 'hjf_all'}" style="cursor:pointer;${(delivState.activeSrc === (isDeskB ? 'kps_all' : 'hjf_all')) ? 'box-shadow:inset 0 0 0 2px #2563eb;' : ''}"><div class="kpi-label">${isDeskB ? 'KPS (在账 / 不在帐)' : 'HJF (在账 / 不在帐)'}</div><div class="kpi-val">${isDeskB ? `${fmtCellNet(sum.totals.kps, sum.totals.carryBySrc.kps, sum.totals.prHoldBySrc.kps)} / ${toc.kps || 0}` : `${fmtCellNet(sum.totals.hjf, sum.totals.carryBySrc.hjf, sum.totals.prHoldBySrc.hjf)} / ${toc.hjf || 0}`}</div></div>
            <div class="kpi-card green" data-dkpi-src="${isDeskB ? 'bjl_all' : 'ost_all'}" style="cursor:pointer;${(delivState.activeSrc === (isDeskB ? 'bjl_all' : 'ost_all')) ? 'box-shadow:inset 0 0 0 2px #16a34a;' : ''}"><div class="kpi-label">${isDeskB ? 'BJL / CKM (在账 / 不在帐)' : 'OST (在账 / 新 / 不在帐)'}</div><div class="kpi-val">${isDeskB ? `${(sum.totals.bjl || 0) + (sum.totals.ckm || 0)} / ${(toc.bjl || 0) + (toc.ckm || 0)}` : `${fmtRegPlusCarryHtml(sum.totals.ost, sum.totals.carryBySrc.ost || 0)} / ${fmtCellNet(sum.totals.ost_vnext, sum.totals.carryBySrc.ost_vnext, sum.totals.prHoldBySrc.ost_vnext)} / ${toc.ost || 0}`}</div></div>
            <div class="kpi-card ${sum.conflicts.length ? 'red' : ''}" data-dkpi-src="offbook" style="cursor:pointer;${delivState.activeSrc === 'offbook' ? 'box-shadow:inset 0 0 0 2px #d97706;' : ''}"><div class="kpi-label">不在帐单 / 自取</div><div class="kpi-val">${sum.totals.offbook} / <span id="d-jump-self" style="color:#0f766e;text-decoration:underline;cursor:pointer;">${(sum.selfItems || []).length}</span>${sum.conflicts.length ? ` ⚠️${sum.conflicts.length}` : ''}</div></div>
          </div>

          <div style="overflow-x:auto;">
            <table class="data-table" style="width:100%;font-size:13px;">
              <thead>
                <tr>
                  <th style="text-align:left;cursor:pointer;" data-dcat="ALL" data-dsrc="ALL">分类</th>
                  ${isDeskB ? `
                    <th style="width:86px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="kps">KPS</th>
                    <th style="width:72px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="bjl">BJL</th>
                    <th style="width:72px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="ckm">CKM</th>
                    <th style="width:92px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="off_kps">不在帐-KPS</th>
                    <th style="width:92px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="off_bjl">不在帐-BJL</th>
                    <th style="width:92px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="off_ckm">不在帐-CKM</th>
                  ` : `
                    <th style="width:92px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="hjf">HJF</th>
                    <th style="width:78px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="ost">OST</th>
                    <th style="width:92px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="ost_vnext">OST(新)</th>
                    <th style="width:94px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="off_hjf">不在帐-HJF</th>
                    <th style="width:94px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="off_ost">不在帐-OST</th>
                  `}
                  <th style="width:96px;text-align:center;cursor:pointer;" data-dcat="ALL" data-dsrc="ALL">合计</th>
                </tr>
              </thead>
              <tbody>
                ${DELIV_CATS.map(c => {
                  const s = sum.stats[c.id];
                  const oc = s.offByComp || {};
                  const active = delivState.activeCat === c.id && delivState.activeSrc === 'ALL';
                  return `<tr style="${active ? 'background:#eff6ff;font-weight:700;' : ''}">
                    <td data-dcat="${c.id}" data-dsrc="ALL" style="cursor:pointer;">${U.escHtml(c.label)}</td>
                    ${isDeskB ? `
                      <td data-dcat="${c.id}" data-dsrc="kps" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'kps')}">${fmtCellNet(s.kps, s.carryBySrc.kps, s.prHoldBySrc.kps)}</td>
                      <td data-dcat="${c.id}" data-dsrc="bjl" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'bjl')}">${fmtRegPlusCarryHtml(s.bjl || 0, s.carryBySrc.bjl || 0)}</td>
                      <td data-dcat="${c.id}" data-dsrc="ckm" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'ckm')}">${fmtRegPlusCarryHtml(s.ckm || 0, s.carryBySrc.ckm || 0)}</td>
                      <td data-dcat="${c.id}" data-dsrc="off_kps" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'off_kps')}">${oc.kps || 0}</td>
                      <td data-dcat="${c.id}" data-dsrc="off_bjl" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'off_bjl')}">${oc.bjl || 0}</td>
                      <td data-dcat="${c.id}" data-dsrc="off_ckm" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'off_ckm')}">${oc.ckm || 0}</td>
                    ` : `
                      <td data-dcat="${c.id}" data-dsrc="hjf" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'hjf')}">${fmtCellNet(s.hjf, s.carryBySrc.hjf, s.prHoldBySrc.hjf)}</td>
                      <td data-dcat="${c.id}" data-dsrc="ost" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'ost')}">${fmtRegPlusCarryHtml(s.ost, s.carryBySrc.ost || 0)}</td>
                      <td data-dcat="${c.id}" data-dsrc="ost_vnext" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'ost_vnext')}">${fmtCellNet(s.ost_vnext, s.carryBySrc.ost_vnext, s.prHoldBySrc.ost_vnext)}</td>
                      <td data-dcat="${c.id}" data-dsrc="off_hjf" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'off_hjf')}">${oc.hjf || 0}</td>
                      <td data-dcat="${c.id}" data-dsrc="off_ost" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'off_ost')}">${oc.ost || 0}</td>
                    `}
                    <td data-dcat="${c.id}" data-dsrc="ALL" style="text-align:center;font-weight:700;color:#1d4ed8;cursor:pointer;${cellActStyle(c.id, 'ALL')}">${fmtCellNet(s.total, s.carryover, s.prHold)}</td>
                  </tr>`;
                }).join('')}
                <tr style="background:#f8fafc;font-weight:800;">
                  <td data-dcat="ALL" data-dsrc="ALL" style="cursor:pointer;">合计（净配送）</td>
                  ${isDeskB ? `
                    <td data-dcat="ALL" data-dsrc="kps" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'kps')}">${fmtCellNet(sum.totals.kps, sum.totals.carryBySrc.kps, sum.totals.prHoldBySrc.kps)}</td>
                    <td data-dcat="ALL" data-dsrc="bjl" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'bjl')}">${fmtRegPlusCarryHtml(sum.totals.bjl || 0, sum.totals.carryBySrc.bjl || 0)}</td>
                    <td data-dcat="ALL" data-dsrc="ckm" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'ckm')}">${fmtRegPlusCarryHtml(sum.totals.ckm || 0, sum.totals.carryBySrc.ckm || 0)}</td>
                    <td data-dcat="ALL" data-dsrc="off_kps" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'off_kps')}">${toc.kps || 0}</td>
                    <td data-dcat="ALL" data-dsrc="off_bjl" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'off_bjl')}">${toc.bjl || 0}</td>
                    <td data-dcat="ALL" data-dsrc="off_ckm" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'off_ckm')}">${toc.ckm || 0}</td>
                  ` : `
                    <td data-dcat="ALL" data-dsrc="hjf" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'hjf')}">${fmtCellNet(sum.totals.hjf, sum.totals.carryBySrc.hjf, sum.totals.prHoldBySrc.hjf)}</td>
                    <td data-dcat="ALL" data-dsrc="ost" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'ost')}">${fmtRegPlusCarryHtml(sum.totals.ost, sum.totals.carryBySrc.ost || 0)}</td>
                    <td data-dcat="ALL" data-dsrc="ost_vnext" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'ost_vnext')}">${fmtCellNet(sum.totals.ost_vnext, sum.totals.carryBySrc.ost_vnext, sum.totals.prHoldBySrc.ost_vnext)}</td>
                    <td data-dcat="ALL" data-dsrc="off_hjf" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'off_hjf')}">${toc.hjf || 0}</td>
                    <td data-dcat="ALL" data-dsrc="off_ost" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'off_ost')}">${toc.ost || 0}</td>
                  `}
                  <td data-dcat="ALL" data-dsrc="ALL" style="text-align:center;color:#0f766e;cursor:pointer;${cellActStyle('ALL', 'ALL')}">${fmtCellNet(sum.totals.total, sum.totals.carryover, sum.totals.prHold)}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        ${showPrPanel ? `
          <div class="panel" style="border:1.5px solid #fcd34d;background:#fffbeb;">
            <div class="panel-title" style="color:#92400e;">
              <span>⏸️ 请购暂扣（仓+货位）· 当日 −${prHeldSlips.length}${prCarrySlips.length ? ` ｜ 补送 +${prCarrySlips.length}` : ''}</span>
              ${prOverdueSlips.length > 0 ? `<button type="button" class="btn" id="d-pr-show-all" style="font-size:11.5px;padding:2px 8px;">查看全部日期</button>` : ''}
            </div>
            ${prHeldSlips.length ? `
              <div style="overflow-x:auto;">
                <table class="data-table" style="width:100%;font-size:12px;background:#fff;">
                  <thead>
                    <tr>
                      <th style="width:126px;">出库日期</th>
                      <th style="width:72px;">来源</th>
                      <th style="width:118px;">仓库 · 分类</th>
                      <th style="width:112px;">领用部门</th>
                      <th style="text-align:left;">物资明细</th>
                      <th style="width:205px;">操作</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${prHeldSlips.map(h => {
                      const od = h.outDate || h.prDate || '';
                      const isCross = /^\d{4}-\d{2}-\d{2}$/.test(od) && od < getLocalTodayIso();
                      return `<tr>
                        <td style="text-align:center;vertical-align:middle;">${renderPrOutDateCell(h)}</td>
                        <td style="text-align:center;">${U.escHtml(h.srcLabel || h.src.toUpperCase())}</td>
                        <td style="text-align:center;font-weight:700;color:#1d4ed8;">${U.escHtml(`${h.baseWh} · ${h.catLabel}`)}</td>
                        <td style="font-weight:600;">${U.escHtml(h.dept)}</td>
                        <td>${renderSlipItemChips(h.items, true)}</td>
                        <td style="white-space:nowrap;">
                          ${h.status === 'deferred'
                            ? `<span style="padding:2px 6px;border-radius:5px;background:#fef3c7;color:#92400e;font-size:11px;font-weight:700;">已延至 ${U.escHtml((h.deferredToDate || '').slice(5))}</span> ${h.approvedItems.map(it => `<button type="button" class="btn d-pr-revert" data-src="${U.escHtml(it.src)}" data-prkey="${U.escHtml(it.prKey)}" style="font-size:10.5px;padding:0 6px;height:20px;">↩ 撤回</button>`).join('')}`
                            : `<div style="display:flex;gap:4px;flex-wrap:wrap;">
                                ${isCross ? `<button type="button" class="btn d-pr-approve-slip" data-slip="${U.escHtml(h.slipKey)}" data-rdate="${U.escHtml(od)}" style="font-size:10.5px;padding:0 6px;height:22px;background:#d97706;color:#fff;border-color:#d97706;">✔ 算${U.escHtml(od.slice(5))}</button>` : ''}
                                ${h.pendingItems.length > 1 ? `<button type="button" class="btn btn-success d-pr-approve-slip" data-slip="${U.escHtml(h.slipKey)}" style="font-size:10.5px;padding:0 6px;height:22px;">✔ 整单同意</button>` : ''}
                                ${h.canSplit ? `<button type="button" class="btn d-pr-split" data-slip="${U.escHtml(h.slipKey)}" style="font-size:10.5px;padding:0 6px;height:22px;border-color:#2563eb;color:#1d4ed8;">✂ 分开配送</button>` : ''}
                              </div>`}
                        </td>
                      </tr>`;
                    }).join('')}
                  </tbody>
                </table>
              </div>
            ` : ''}
            ${prCarrySlips.length ? `
              <div style="margin-top:8px;display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;">
                <span style="font-weight:700;color:#065f46;">当日补送 (+${prCarrySlips.length})：</span>
                ${prCarrySlips.map(ev => `<span style="display:inline-flex;align-items:center;gap:5px;padding:2px 8px;border-radius:6px;background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;">
                  <span>${U.escHtml(ev.srcLabel)} · ${U.escHtml(ev.baseWh)}·${U.escHtml(ev.catLabel)} · ${U.escHtml(ev.dept)} (${U.escHtml((ev.carryFromDate || '').slice(5))}→${U.escHtml((ev.effectiveDate || '').slice(5))})</span>
                  ${ev.approvedItems.slice(0, 1).map(it => `<button type="button" class="btn d-pr-revert" data-src="${U.escHtml(it.src)}" data-prkey="${U.escHtml(it.prKey)}" style="font-size:10.5px;padding:0 5px;height:19px;">↩ 撤回</button>`).join('')}
                </span>`).join('')}
              </div>
            ` : ''}
            ${prOverdueSlips.length ? `
              <div style="margin-top:8px;padding-top:8px;border-top:1px dashed #fcd34d;">
                <div style="font-weight:700;font-size:12px;color:#92400e;margin-bottom:4px;">往期未回复（不扣当前日期）· ${prOverdueSlips.length} 单</div>
                <div style="overflow-x:auto;">
                  <table class="data-table" style="width:100%;font-size:12px;background:#fff;">
                    <tbody>
                      ${prOverdueSlips.map(h => {
                        const od = h.outDate || h.prDate || '';
                        return `<tr>
                        <td style="width:126px;text-align:center;vertical-align:middle;">${renderPrOutDateCell(h)}</td>
                        <td style="width:72px;text-align:center;">${U.escHtml(h.srcLabel || h.src.toUpperCase())}</td>
                        <td style="width:118px;text-align:center;font-weight:700;color:#1d4ed8;">${U.escHtml(`${h.baseWh} · ${h.catLabel}`)}</td>
                        <td style="width:112px;font-weight:600;">${U.escHtml(h.dept)}</td>
                        <td>${renderSlipItemChips(h.items, true)}</td>
                        <td style="width:195px;white-space:nowrap;">
                          <div style="display:flex;gap:4px;flex-wrap:wrap;">
                            <button type="button" class="btn d-pr-approve-slip" data-slip="${U.escHtml(h.slipKey)}" data-rdate="${U.escHtml(od)}" style="font-size:10.5px;padding:0 6px;height:22px;background:#d97706;color:#fff;border-color:#d97706;">✔ 算${U.escHtml(od.slice(5))}</button>
                            <button type="button" class="btn btn-success d-pr-approve-slip" data-slip="${U.escHtml(h.slipKey)}" style="font-size:10.5px;padding:0 6px;height:22px;">✔ 今天同意</button>
                            ${h.canSplit ? `<button type="button" class="btn d-pr-split" data-slip="${U.escHtml(h.slipKey)}" style="font-size:10.5px;padding:0 6px;height:22px;border-color:#2563eb;color:#1d4ed8;">✂ 分开配送</button>` : ''}
                          </div>
                        </td>
                      </tr>`;
                      }).join('')}
                    </tbody>
                  </table>
                </div>
              </div>
            ` : ''}
            ${prSplitSlips.length ? `
              <div style="margin-top:8px;padding-top:8px;border-top:1px dashed #93c5fd;">
                <div style="font-weight:700;font-size:12px;color:#1e40af;margin-bottom:4px;">已分开配送（待回复项不扣原日期）· ${prSplitSlips.length} 单</div>
                <div style="overflow-x:auto;">
                  <table class="data-table" style="width:100%;font-size:12px;background:#fff;">
                    <tbody>
                      ${prSplitSlips.map(h => `<tr>
                        <td style="width:126px;text-align:center;vertical-align:middle;">${renderPrOutDateCell(h)}</td>
                        <td style="width:72px;text-align:center;">${U.escHtml(h.srcLabel || h.src.toUpperCase())}</td>
                        <td style="width:118px;text-align:center;font-weight:700;color:#1d4ed8;">${U.escHtml(`${h.baseWh} · ${h.catLabel}`)}</td>
                        <td style="width:112px;font-weight:600;">${U.escHtml(h.dept)}</td>
                        <td>${renderSlipItemChips(h.items, true)}</td>
                        <td style="width:120px;white-space:nowrap;">
                          <button type="button" class="btn d-pr-unsplit" data-slip="${U.escHtml(h.slipKey)}" style="font-size:10.5px;padding:0 6px;height:22px;">↩ 合并回暂扣</button>
                        </td>
                      </tr>`).join('')}
                    </tbody>
                  </table>
                </div>
              </div>
            ` : ''}
            ${recentPrActions.length ? `
              <div style="margin-top:8px;padding-top:8px;border-top:1px dashed #fcd34d;display:flex;flex-wrap:wrap;gap:6px;align-items:center;font-size:12px;">
                <span style="font-weight:700;color:#92400e;">最近操作：</span>
                ${recentPrActions.map(a => {
                  const tag = a.type === 'unbind' ? '已解绑' : (a.type === 'bind' ? '已绑定' : (a.nextStatus === 'rejected' ? '已拒绝' : `已同意${a.resolvedDate ? `(${a.resolvedDate.slice(5)})` : ''}`));
                  const bg = a.nextStatus === 'rejected' ? '#fef2f2' : (a.type === 'unbind' ? '#f1f5f9' : '#ecfdf5');
                  const bd = a.nextStatus === 'rejected' ? '#fecaca' : (a.type === 'unbind' ? '#cbd5e1' : '#a7f3d0');
                  const fg = a.nextStatus === 'rejected' ? '#991b1b' : (a.type === 'unbind' ? '#334155' : '#065f46');
                  return `<span style="display:inline-flex;align-items:center;gap:5px;padding:2px 7px;border-radius:6px;background:${bg};border:1px solid ${bd};color:${fg};">
                    <span>${U.escHtml(a.docNo || a.src.toUpperCase())} ${U.escHtml(a.name || '')} · <b>${U.escHtml(tag)}</b></span>
                    <button type="button" class="btn d-pr-undo" data-prkey="${U.escHtml(a.prKey)}" style="font-size:11px;padding:0 6px;height:20px;background:#fff;border-color:${bd};color:#1e293b;font-weight:700;">↩ 撤回</button>
                  </span>`;
                }).join('')}
                <button type="button" id="d-pr-clear-recent" class="btn" style="font-size:11px;padding:0 7px;height:22px;margin-left:auto;">清空记录</button>
              </div>
            ` : ''}
          </div>
        ` : ''}

        ${sum.conflicts.length ? `
          <div class="panel" style="border:1px solid #fca5a5;">
            <div class="panel-title" style="color:#991b1b;"><span>⚠️ 混类异常单据明细 (${sum.conflicts.length})</span></div>
            <div id="d-conflict-box"></div>
          </div>
        ` : ''}

        <div class="panel">
          <div class="toolbar" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span style="font-weight:700;font-size:13px;">${delivState.activeCat === 'ALL' ? '全部配送单据' : (CAT_LABEL_MAP[delivState.activeCat] || '')}${activeSrcLabelMap[delivState.activeSrc] ? ` · ${activeSrcLabelMap[delivState.activeSrc]}` : ''} (${docRows.length})${sum.stockHitCount ? ` <span class="pill pill-green" style="font-size:11px;margin-left:4px;">现存量筛查命中 ${sum.stockHitCount} 行</span>` : ''}</span>
              <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
                ${srcPillDefs.map(sp => {
                  const cnt = catDocsBase.filter(d => docMatchesSrc(d, sp.k)).length;
                  const act = delivState.activeSrc === sp.k;
                  return `<button type="button" class="btn ${act ? 'btn-primary' : ''}" data-dpill-src="${sp.k}" style="height:24px;padding:0 7px;font-size:11.5px;">${U.escHtml(sp.lbl)} ${cnt}</button>`;
                }).join('')}
              </div>
            </div>
            <input id="d-search" value="${U.escHtml(delivState.searchQ)}" placeholder="搜索单号/部门/名称/货位/备注..." style="height:28px;width:225px;border:1px solid #cbd5e1;border-radius:6px;padding:0 8px;font-size:12px;" />
          </div>
          <div id="d-table-box" class="m1-detail-tbl"></div>
        </div>
      `;

      renderNavTabs(root);
      wireMultiDatePicker(root, 'd-mdp', sum.availDates, delivState.dateFilter, (nextF) => {
        delivState.dateFilter = nextF;
        delivState.page = 1;
        renderModule(root);
      });
      root.querySelector('#d-sync-pr').onclick = async () => { await syncProcApprovals(false, true); renderModule(root); };
      root.querySelector('#d-sync-stock').onclick = async () => { await syncHjfStockLocIndex(false); renderModule(root); };
      const dStockIn = root.querySelector('#d-stock-in');
      root.querySelector('#d-stock-btn').onclick = () => dStockIn.click();
      dStockIn.onchange = async e => {
        if (!e.target.files[0]) return;
        try { await processStockLocExcel(e.target.files[0]); renderModule(root); }
        catch (err) { U.toast('货位表导入失败：' + err.message, 'error'); }
        e.target.value = '';
      };
      root.querySelector('#d-sync-gb').onclick = async () => { await syncGasBorrowLinkedRows(false); renderModule(root); };
      const dP4In = root.querySelector('#d-p4-in');
      root.querySelector('#d-p4-btn').onclick = () => dP4In.click();
      dP4In.onchange = async e => {
        if (!e.target.files[0]) return;
        try { await processP4RefExcel(e.target.files[0]); renderModule(root); }
        catch (err) { U.toast('P4库导入失败：' + err.message, 'error'); }
        e.target.value = '';
      };
      root.querySelector('#d-copy-rep').onclick = async (ev) => {
        const txt = buildDeliveryReportText(sum, delivState.dateFilter);
        try {
          await navigator.clipboard.writeText(txt);
          if (typeof U.popCopyBadge === 'function') U.popCopyBadge('已复制汇总');
          else U.toast('已复制汇总', 'success');
        } catch { U.toast('复制失败', 'warn'); }
      };
      root.querySelector('#d-exp-xlsx').onclick = () => exportDeliveryWorkbook(sum, delivState.dateFilter);
      root.querySelectorAll('[data-dkpi-src]').forEach(card => {
        card.onclick = () => {
          const sk = card.dataset.dkpiSrc;
          delivState.activeSrc = (sk !== 'ALL' && delivState.activeSrc === sk) ? 'ALL' : sk;
          if (sk === 'ALL') delivState.activeCat = 'ALL';
          delivState.page = 1;
          renderModule(root);
        };
      });
      root.querySelectorAll('[data-dcat]').forEach(el => {
        el.onclick = () => {
          delivState.activeCat = el.dataset.dcat;
          delivState.activeSrc = el.dataset.dsrc || 'ALL';
          delivState.page = 1;
          renderModule(root);
        };
      });
      root.querySelectorAll('[data-dpill-src]').forEach(btn => {
        btn.onclick = () => { delivState.activeSrc = btn.dataset.dpillSrc; delivState.page = 1; renderModule(root); };
      });
      root.querySelector('#d-search').oninput = e => { delivState.searchQ = e.target.value; delivState.page = 1; renderModule(root); };
      const dPrShowAll = root.querySelector('#d-pr-show-all');
      if (dPrShowAll) dPrShowAll.onclick = () => { delivState.dateFilter = { dates: [], start: '', end: '' }; delivState.page = 1; renderModule(root); };
      root.querySelectorAll('.d-pr-outdate').forEach(inp => {
        inp.onchange = () => {
          const slip = prSlipMapByKey.get(inp.dataset.slip);
          if (!slip || !Array.isArray(slip.items)) return;
          setPrSlipOutDate(delivState.deskGroup, slip.items, inp.value, slip.slipKey);
          renderModule(root);
        };
      });
      root.querySelectorAll('.d-pr-approve-slip').forEach(btn => {
        btn.onclick = async () => {
          const slip = prSlipMapByKey.get(btn.dataset.slip);
          if (!slip || !slip.pendingItems.length) return;
          btn.disabled = true;
          const opts = btn.dataset.rdate ? { resolvedDate: btn.dataset.rdate } : undefined;
          await resolvePrSlipAll(delivState.deskGroup, slip.pendingItems, 'approved', opts);
          renderModule(root);
        };
      });
      root.querySelectorAll('.d-pr-split').forEach(btn => {
        btn.onclick = () => {
          toggleSplitPrSlip(delivState.deskGroup, btn.dataset.slip, true);
          renderModule(root);
        };
      });
      root.querySelectorAll('.d-pr-unsplit').forEach(btn => {
        btn.onclick = () => {
          toggleSplitPrSlip(delivState.deskGroup, btn.dataset.slip, false);
          renderModule(root);
        };
      });
      root.querySelectorAll('.d-pr-approve').forEach(btn => {
        btn.onclick = async () => {
          btn.disabled = true;
          const opts = btn.dataset.rdate ? { resolvedDate: btn.dataset.rdate } : undefined;
          await quickResolvePrItem(btn.dataset.src, btn.dataset.prkey, 'approved', opts);
          renderModule(root);
        };
      });
      root.querySelectorAll('.d-pr-reject').forEach(btn => {
        btn.onclick = async () => {
          btn.disabled = true;
          await quickResolvePrItem(btn.dataset.src, btn.dataset.prkey, 'rejected');
          renderModule(root);
        };
      });
      root.querySelectorAll('.d-pr-revert').forEach(btn => {
        btn.onclick = async () => {
          btn.disabled = true;
          await revertPrItem(btn.dataset.src, btn.dataset.prkey);
          renderModule(root);
        };
      });
      root.querySelectorAll('.d-pr-undo').forEach(btn => {
        btn.onclick = async () => {
          btn.disabled = true;
          await undoRecentPrAction(delivState.deskGroup, btn.dataset.prkey);
          renderModule(root);
        };
      });
      const dPrClearRecent = root.querySelector('#d-pr-clear-recent');
      if (dPrClearRecent) {
        dPrClearRecent.onclick = () => {
          const store = prState.byDesk[delivState.deskGroup];
          if (store) {
            store.recentActions = [];
            persistPrHoldDesk(delivState.deskGroup);
          }
          renderModule(root);
        };
      }

      if (sum.conflicts.length) {
        const cRows = [];
        sum.conflicts.forEach(cf => cf.items.forEach(it => {
          const locDisp = it.catSource === '现存量' ? `${it.loc || '-'} [现存量→${it.matchedLoc}]` : it.loc;
          cRows.push([cf.date, cf.src.toUpperCase(), cf.docNo, cf.dept, cf.catLabels.join(' / '), it.catLabel, it.wh, it.code, it.name, locDisp]);
        }));
        U.renderPagedTable(root.querySelector('#d-conflict-box'), {
          headers: ['日期', '来源', '单据号', '部门', '冲突分类', '本行分类', '仓库', '编码', '名称', '货位'],
          rows: cRows,
          page: 1,
          pageSize: 50,
          onPageChange: () => {}
        });
      }
      U.renderPagedTable(root.querySelector('#d-table-box'), {
        headers: ['日期', '来源', '分类', '单据号', '部门/领料人', '货位', '行数', '物资摘要', '备注', '行备注'],
        rows: docRows,
        page: delivState.page,
        pageSize: 100,
        cellRenderFn: (val, _row, absIdx, origCIdx) => {
          const esc = U.escHtml(val);
          if (origCIdx === 7) return `<div style="max-width:260px;white-space:normal;word-break:break-word;line-height:1.35;">${esc}</div>`;
          if (origCIdx === 8 || origCIdx === 9) {
            return val ? `<div style="max-width:170px;white-space:normal;word-break:break-word;font-size:11px;line-height:1.3;color:#475569;">${esc}</div>` : '<span style="color:#cbd5e1;">-</span>';
          }
          if (origCIdx === 5) return `<div style="max-width:130px;white-space:normal;word-break:break-word;font-size:11px;">${esc}</div>`;
          return esc;
        },
        onPageChange: pg => { delivState.page = pg; renderModule(root); }
      });
      const dJumpSelf = root.querySelector('#d-jump-self');
      if (dJumpSelf) {
        dJumpSelf.onclick = ev => {
          ev.stopPropagation();
          companyMode = 'selfpickup';
          try { localStorage.setItem(MODE_KEY, companyMode); } catch {}
          selfPickState.deskGroup = delivState.deskGroup;
          selfPickState.dateFilter = normalizeDateFilterObj(delivState.dateFilter);
          selfPickState.page = 1;
          renderModule(root);
        };
      }
      return;
    }

    // ==================== 视图 A2：自取明细（与配送明细同构，A岗 HJF+OST ｜ B岗 KPS+BJL+CKM） ====================
    if (isSelfTab) {
      selfPickState.deskGroup = isDeskBNav ? 'kps_bjl_ckm' : 'hjf_ost';
      const isDeskB = isDeskBNav;
      const sum = computeSelfSummary(selfPickState.dateFilter, selfPickState.deskGroup);
      const docMatchesSrc = (d, sKey) => {
        if (!sKey || sKey === 'ALL') return true;
        if (sKey === 'hjf_all') return d.src === 'hjf' || (d.src === 'offbook' && d.subComp === 'hjf');
        if (sKey === 'ost_all') return d.src === 'ost' || d.src === 'ost_vnext' || (d.src === 'offbook' && d.subComp === 'ost');
        if (sKey === 'kps_all') return d.src === 'kps' || (d.src === 'offbook' && d.subComp === 'kps');
        if (sKey === 'bjl_all') return d.src === 'bjl' || (d.src === 'offbook' && d.subComp === 'bjl');
        if (sKey === 'ckm_all') return d.src === 'ckm' || (d.src === 'offbook' && d.subComp === 'ckm');
        if (sKey === 'offbook') return d.src === 'offbook';
        return getDocSourceKey(d) === sKey;
      };
      const catDocsBase = selfPickState.activeCat === 'ALL'
        ? sum.validDocs
        : (sum.stats[selfPickState.activeCat] ? sum.stats[selfPickState.activeCat].docs : []);
      const srcPillDefs = isDeskB
        ? [
          { k: 'ALL', lbl: '全部' },
          { k: 'kps', lbl: 'KPS' },
          { k: 'bjl', lbl: 'BJL' },
          { k: 'ckm', lbl: 'CKM' },
          { k: 'off_kps', lbl: '不在帐-KPS' },
          { k: 'off_bjl', lbl: '不在帐-BJL' },
          { k: 'off_ckm', lbl: '不在帐-CKM' }
        ]
        : [
          { k: 'ALL', lbl: '全部' },
          { k: 'hjf', lbl: 'HJF' },
          { k: 'ost', lbl: 'OST' },
          { k: 'ost_vnext', lbl: 'OST(新)' },
          { k: 'off_hjf', lbl: '不在帐-HJF' },
          { k: 'off_ost', lbl: '不在帐-OST' }
        ];
      const qLower = (selfPickState.searchQ || '').trim().toLowerCase();
      const uniqJoin = (arr, fn) => Array.from(new Set(arr.map(fn).map(v => String(v || '').trim()).filter(Boolean))).join(' / ');
      const filteredDocs = catDocsBase
        .filter(d => docMatchesSrc(d, selfPickState.activeSrc))
        .filter(d => {
          if (!qLower) return true;
          return `${formatDocSourceLabel(d)} ${d.docNo} ${d.dept} ${d.catLabel} ${d.items.map(x => `${x.code} ${x.name} ${x.loc} ${x.remark || ''} ${x.lineRemark || ''}`).join(' ')}`.toLowerCase().includes(qLower);
        });
      const docRows = filteredDocs.map(d => [
        d.date,
        formatDocSourceLabel(d),
        d.catLabel,
        d.docNo,
        d.dept,
        uniqJoin(d.items, x => x.catSource === '现存量' ? `${x.loc || '-'}[现存量→${x.matchedLoc}]` : x.loc),
        d.items.length,
        d.items.map(x => `${x.name || x.code}×${x.qty}${x.unit || ''}`).join('；'),
        uniqJoin(d.items, x => x.remark !== undefined ? x.remark : x.rem),
        uniqJoin(d.items, x => x.lineRemark)
      ]);
      const cellActStyle = (catId, sKey) => (selfPickState.activeCat === catId && selfPickState.activeSrc === sKey)
        ? 'background:#dbeafe;font-weight:800;box-shadow:inset 0 0 0 1.5px #2563eb;'
        : '';
      const toc = sum.totals.offByComp || {};
      const activeSrcLabelMap = {
        hjf_all: 'HJF合计', ost_all: 'OST合计', kps_all: 'KPS合计', bjl_all: 'BJL合计', ckm_all: 'CKM合计', offbook: '不在帐合计'
      };

      root.innerHTML = `
        <style>
          .m1-detail-tbl { overflow-x: auto; }
          .m1-detail-tbl table { width: 100%; font-size: 12px; table-layout: auto; }
          .m1-detail-tbl th, .m1-detail-tbl td { padding: 5px 7px; vertical-align: top; }
        </style>
        <div class="panel">
          <div class="panel-title">
            ${tabsHtml}
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              ${renderMultiDatePickerHtml('s-mdp', sum.availDates, sum.dateDocCounts, selfPickState.dateFilter)}
              <span class="pill pill-blue" style="font-size:11.5px;" title="6104CD(钢材/P3) / 6105(油脂/P7)">6104CD:${stockLocState.steelCodes.size} / 6105:${stockLocState.oilCodes.size}</span>
              <button class="btn" id="s-sync-stock" title="同步 6104CD / 6105 货位">🔄 现存量</button>
              <button class="btn" id="s-stock-btn" title="${U.escHtml(stockLocState.manualSource || '导入现存量货位表')}">📂 货位表${stockLocState.manualItems.length ? ` (${stockLocState.manualItems.length})` : ''}</button>
              <input type="file" id="s-stock-in" accept=".xlsx,.xls,.csv" class="hidden-input" />
              <button class="btn" id="s-sync-gb">🔄 不在帐</button>
              <button class="btn" id="s-p4-btn" title="${U.escHtml(offState.p4RefSource || '导入P4库')}">📂 P4库${offState.p4RefItems.length ? ` (${offState.p4RefItems.length})` : ''}</button>
              <input type="file" id="s-p4-in" accept=".xlsx,.xls,.csv" class="hidden-input" />
              <button class="btn btn-success" id="s-copy-rep">📋 复制汇总</button>
              <button class="btn btn-primary" id="s-exp-xlsx">💾 导出</button>
            </div>
          </div>

          ${sum.conflicts.length ? `
            <div style="margin:8px 0;padding:10px 12px;background:#fef2f2;border:1.5px solid #ef4444;border-radius:10px;color:#991b1b;font-size:13px;">
              <b>🚨 报错：检测到 ${sum.conflicts.length} 张单据混装多类物资（已暂停计入正常分类）</b>
              <div style="margin-top:6px;display:flex;flex-wrap:wrap;gap:6px;">
                ${sum.conflicts.map(c => `<span style="background:#fee2e2;border:1px solid #fca5a5;border-radius:6px;padding:2px 8px;font-size:12px;">[${U.escHtml(formatDocSourceLabel(c))}] <b>${U.escHtml(c.docNo)}</b>：${U.escHtml(c.catLabels.join(' + '))}</span>`).join('')}
              </div>
            </div>
          ` : ''}

          <div class="kpi-grid">
            <div class="kpi-card blue" data-skpi-src="ALL" style="cursor:pointer;"><div class="kpi-label">${isDeskB ? 'B岗总自取单数' : 'A岗总自取单数'}</div><div class="kpi-val">${sum.totals.total}<span style="font-size:12px;color:#64748b;font-weight:600;margin-left:6px;">共 ${sum.totalRows} 行</span></div></div>
            <div class="kpi-card" data-skpi-src="${isDeskB ? 'kps_all' : 'hjf_all'}" style="cursor:pointer;${(selfPickState.activeSrc === (isDeskB ? 'kps_all' : 'hjf_all')) ? 'box-shadow:inset 0 0 0 2px #2563eb;' : ''}"><div class="kpi-label">${isDeskB ? 'KPS (在账 / 不在帐)' : 'HJF (在账 / 不在帐)'}</div><div class="kpi-val">${isDeskB ? `${sum.totals.kps || 0} / ${toc.kps || 0}` : `${sum.totals.hjf} / ${toc.hjf || 0}`}</div></div>
            <div class="kpi-card green" data-skpi-src="${isDeskB ? 'bjl_all' : 'ost_all'}" style="cursor:pointer;${(selfPickState.activeSrc === (isDeskB ? 'bjl_all' : 'ost_all')) ? 'box-shadow:inset 0 0 0 2px #16a34a;' : ''}"><div class="kpi-label">${isDeskB ? 'BJL / CKM (在账 / 不在帐)' : 'OST (在账 / 新 / 不在帐)'}</div><div class="kpi-val">${isDeskB ? `${(sum.totals.bjl || 0) + (sum.totals.ckm || 0)} / ${(toc.bjl || 0) + (toc.ckm || 0)}` : `${sum.totals.ost} / ${sum.totals.ost_vnext || 0} / ${toc.ost || 0}`}</div></div>
            <div class="kpi-card ${sum.conflicts.length ? 'red' : ''}" data-skpi-src="offbook" style="cursor:pointer;${selfPickState.activeSrc === 'offbook' ? 'box-shadow:inset 0 0 0 2px #d97706;' : ''}"><div class="kpi-label">不在帐自取单</div><div class="kpi-val">${sum.totals.offbook}${sum.conflicts.length ? ` ⚠️${sum.conflicts.length}` : ''}</div></div>
          </div>

          <div style="overflow-x:auto;">
            <table class="data-table" style="width:100%;font-size:13px;">
              <thead>
                <tr>
                  <th style="text-align:left;cursor:pointer;" data-scat="ALL" data-ssrc="ALL">分类</th>
                  ${isDeskB ? `
                    <th style="width:76px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="kps">KPS</th>
                    <th style="width:76px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="bjl">BJL</th>
                    <th style="width:76px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="ckm">CKM</th>
                    <th style="width:94px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="off_kps">不在帐-KPS</th>
                    <th style="width:94px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="off_bjl">不在帐-BJL</th>
                    <th style="width:94px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="off_ckm">不在帐-CKM</th>
                  ` : `
                    <th style="width:82px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="hjf">HJF</th>
                    <th style="width:82px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="ost">OST</th>
                    <th style="width:86px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="ost_vnext">OST(新)</th>
                    <th style="width:96px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="off_hjf">不在帐-HJF</th>
                    <th style="width:96px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="off_ost">不在帐-OST</th>
                  `}
                  <th style="width:84px;text-align:center;cursor:pointer;" data-scat="ALL" data-ssrc="ALL">合计</th>
                </tr>
              </thead>
              <tbody>
                ${DELIV_CATS.map(c => {
                  const s = sum.stats[c.id];
                  const oc = s.offByComp || {};
                  const active = selfPickState.activeCat === c.id && selfPickState.activeSrc === 'ALL';
                  return `<tr style="${active ? 'background:#eff6ff;font-weight:700;' : ''}">
                    <td data-scat="${c.id}" data-ssrc="ALL" style="cursor:pointer;">${U.escHtml(c.label)}</td>
                    ${isDeskB ? `
                      <td data-scat="${c.id}" data-ssrc="kps" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'kps')}">${s.kps || 0}</td>
                      <td data-scat="${c.id}" data-ssrc="bjl" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'bjl')}">${s.bjl || 0}</td>
                      <td data-scat="${c.id}" data-ssrc="ckm" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'ckm')}">${s.ckm || 0}</td>
                      <td data-scat="${c.id}" data-ssrc="off_kps" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'off_kps')}">${oc.kps || 0}</td>
                      <td data-scat="${c.id}" data-ssrc="off_bjl" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'off_bjl')}">${oc.bjl || 0}</td>
                      <td data-scat="${c.id}" data-ssrc="off_ckm" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'off_ckm')}">${oc.ckm || 0}</td>
                    ` : `
                      <td data-scat="${c.id}" data-ssrc="hjf" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'hjf')}">${s.hjf}</td>
                      <td data-scat="${c.id}" data-ssrc="ost" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'ost')}">${s.ost}</td>
                      <td data-scat="${c.id}" data-ssrc="ost_vnext" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'ost_vnext')}">${s.ost_vnext || 0}</td>
                      <td data-scat="${c.id}" data-ssrc="off_hjf" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'off_hjf')}">${oc.hjf || 0}</td>
                      <td data-scat="${c.id}" data-ssrc="off_ost" style="text-align:center;cursor:pointer;${cellActStyle(c.id, 'off_ost')}">${oc.ost || 0}</td>
                    `}
                    <td data-scat="${c.id}" data-ssrc="ALL" style="text-align:center;font-weight:700;color:#1d4ed8;cursor:pointer;${cellActStyle(c.id, 'ALL')}">${s.total}</td>
                  </tr>`;
                }).join('')}
                <tr style="background:#f8fafc;font-weight:800;">
                  <td data-scat="ALL" data-ssrc="ALL" style="cursor:pointer;">合计（去重单据号）</td>
                  ${isDeskB ? `
                    <td data-scat="ALL" data-ssrc="kps" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'kps')}">${sum.totals.kps || 0}</td>
                    <td data-scat="ALL" data-ssrc="bjl" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'bjl')}">${sum.totals.bjl || 0}</td>
                    <td data-scat="ALL" data-ssrc="ckm" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'ckm')}">${sum.totals.ckm || 0}</td>
                    <td data-scat="ALL" data-ssrc="off_kps" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'off_kps')}">${toc.kps || 0}</td>
                    <td data-scat="ALL" data-ssrc="off_bjl" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'off_bjl')}">${toc.bjl || 0}</td>
                    <td data-scat="ALL" data-ssrc="off_ckm" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'off_ckm')}">${toc.ckm || 0}</td>
                  ` : `
                    <td data-scat="ALL" data-ssrc="hjf" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'hjf')}">${sum.totals.hjf}</td>
                    <td data-scat="ALL" data-ssrc="ost" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'ost')}">${sum.totals.ost}</td>
                    <td data-scat="ALL" data-ssrc="ost_vnext" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'ost_vnext')}">${sum.totals.ost_vnext || 0}</td>
                    <td data-scat="ALL" data-ssrc="off_hjf" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'off_hjf')}">${toc.hjf || 0}</td>
                    <td data-scat="ALL" data-ssrc="off_ost" style="text-align:center;cursor:pointer;${cellActStyle('ALL', 'off_ost')}">${toc.ost || 0}</td>
                  `}
                  <td data-scat="ALL" data-ssrc="ALL" style="text-align:center;color:#0f766e;cursor:pointer;${cellActStyle('ALL', 'ALL')}">${sum.totals.total}</td>
                </tr>
              </tbody>
            </table>
          </div>
        </div>

        ${sum.conflicts.length ? `
          <div class="panel" style="border:1px solid #fca5a5;">
            <div class="panel-title" style="color:#991b1b;"><span>⚠️ 混类异常单据明细 (${sum.conflicts.length})</span></div>
            <div id="s-conflict-box"></div>
          </div>
        ` : ''}

        <div class="panel">
          <div class="toolbar" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
            <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
              <span style="font-weight:700;font-size:13px;">${selfPickState.activeCat === 'ALL' ? '全部自取单据' : (CAT_LABEL_MAP[selfPickState.activeCat] || '')}${activeSrcLabelMap[selfPickState.activeSrc] ? ` · ${activeSrcLabelMap[selfPickState.activeSrc]}` : ''} (${docRows.length})${sum.stockHitCount ? ` <span class="pill pill-green" style="font-size:11px;margin-left:4px;">现存量筛查命中 ${sum.stockHitCount} 行</span>` : ''}</span>
              <div style="display:flex;gap:4px;flex-wrap:wrap;align-items:center;">
                ${srcPillDefs.map(sp => {
                  const cnt = catDocsBase.filter(d => docMatchesSrc(d, sp.k)).length;
                  const act = selfPickState.activeSrc === sp.k;
                  return `<button type="button" class="btn ${act ? 'btn-primary' : ''}" data-spill-src="${sp.k}" style="height:24px;padding:0 7px;font-size:11.5px;">${U.escHtml(sp.lbl)} ${cnt}</button>`;
                }).join('')}
              </div>
            </div>
            <input id="s-search" value="${U.escHtml(selfPickState.searchQ)}" placeholder="搜索单号/部门/名称/货位/备注..." style="height:28px;width:225px;border:1px solid #cbd5e1;border-radius:6px;padding:0 8px;font-size:12px;" />
          </div>
          <div id="s-table-box" class="m1-detail-tbl"></div>
        </div>
      `;

      renderNavTabs(root);
      wireMultiDatePicker(root, 's-mdp', sum.availDates, selfPickState.dateFilter, (nextF) => {
        selfPickState.dateFilter = nextF;
        selfPickState.page = 1;
        renderModule(root);
      });
      root.querySelector('#s-sync-stock').onclick = async () => { await syncHjfStockLocIndex(false); renderModule(root); };
      const sStockIn = root.querySelector('#s-stock-in');
      root.querySelector('#s-stock-btn').onclick = () => sStockIn.click();
      sStockIn.onchange = async e => {
        if (!e.target.files[0]) return;
        try { await processStockLocExcel(e.target.files[0]); renderModule(root); }
        catch (err) { U.toast('货位表导入失败：' + err.message, 'error'); }
        e.target.value = '';
      };
      root.querySelector('#s-sync-gb').onclick = async () => { await syncGasBorrowLinkedRows(false); renderModule(root); };
      const sP4In = root.querySelector('#s-p4-in');
      root.querySelector('#s-p4-btn').onclick = () => sP4In.click();
      sP4In.onchange = async e => {
        if (!e.target.files[0]) return;
        try { await processP4RefExcel(e.target.files[0]); renderModule(root); }
        catch (err) { U.toast('P4库导入失败：' + err.message, 'error'); }
        e.target.value = '';
      };
      root.querySelector('#s-copy-rep').onclick = async (ev) => {
        const txt = buildSelfReportText(sum, selfPickState.dateFilter);
        try {
          await navigator.clipboard.writeText(txt);
          if (typeof U.popCopyBadge === 'function') U.popCopyBadge('已复制汇总');
          else U.toast('已复制汇总', 'success');
        } catch { U.toast('复制失败', 'warn'); }
      };
      root.querySelector('#s-exp-xlsx').onclick = () => exportSelfWorkbook(sum, selfPickState.dateFilter);
      root.querySelectorAll('[data-skpi-src]').forEach(card => {
        card.onclick = () => {
          const sk = card.dataset.skpiSrc;
          selfPickState.activeSrc = (sk !== 'ALL' && selfPickState.activeSrc === sk) ? 'ALL' : sk;
          if (sk === 'ALL') selfPickState.activeCat = 'ALL';
          selfPickState.page = 1;
          renderModule(root);
        };
      });
      root.querySelectorAll('[data-scat]').forEach(el => {
        el.onclick = () => {
          selfPickState.activeCat = el.dataset.scat;
          selfPickState.activeSrc = el.dataset.ssrc || 'ALL';
          selfPickState.page = 1;
          renderModule(root);
        };
      });
      root.querySelectorAll('[data-spill-src]').forEach(btn => {
        btn.onclick = () => { selfPickState.activeSrc = btn.dataset.spillSrc; selfPickState.page = 1; renderModule(root); };
      });
      root.querySelector('#s-search').oninput = e => { selfPickState.searchQ = e.target.value; selfPickState.page = 1; renderModule(root); };

      if (sum.conflicts.length) {
        const cRows = [];
        sum.conflicts.forEach(cf => cf.items.forEach(it => {
          const locDisp = it.catSource === '现存量' ? `${it.loc || '-'} [现存量→${it.matchedLoc}]` : it.loc;
          cRows.push([cf.date, formatDocSourceLabel(cf), cf.docNo, cf.dept, cf.catLabels.join(' / '), it.catLabel, it.wh, it.code, it.name, locDisp]);
        }));
        U.renderPagedTable(root.querySelector('#s-conflict-box'), {
          headers: ['日期', '来源', '单据号', '部门', '冲突分类', '本行分类', '仓库', '编码', '名称', '货位'],
          rows: cRows,
          page: 1,
          pageSize: 50,
          onPageChange: () => {}
        });
      }
      U.renderPagedTable(root.querySelector('#s-table-box'), {
        headers: ['日期', '来源', '分类', '单据号', '部门/领料人', '货位', '行数', '物资摘要', '备注', '行备注'],
        rows: docRows,
        page: selfPickState.page,
        pageSize: 100,
        cellRenderFn: (val, _row, _absIdx, origCIdx) => {
          const esc = U.escHtml(val);
          if (origCIdx === 7) return `<div style="max-width:260px;white-space:normal;word-break:break-word;line-height:1.35;">${esc}</div>`;
          if (origCIdx === 8 || origCIdx === 9) {
            return val ? `<div style="max-width:170px;white-space:normal;word-break:break-word;font-size:11px;line-height:1.3;color:#475569;">${esc}</div>` : '<span style="color:#cbd5e1;">-</span>';
          }
          if (origCIdx === 5) return `<div style="max-width:130px;white-space:normal;word-break:break-word;font-size:11px;">${esc}</div>`;
          return esc;
        },
        onPageChange: pg => { selfPickState.page = pg; renderModule(root); }
      });
      return;
    }

    // ==================== 视图 B：不在帐（图2 导入 → 图3 12列模板，分 HJF+OST / KPS+BJL+CKM / P4 / 自取） ====================
    if (isOff) {
      const mergedAll = getMergedOffbookRows();
      const offDateCounts = new Map();
      mergedAll.forEach(x => { if (x.isoDate) offDateCounts.set(x.isoDate, (offDateCounts.get(x.isoDate) || 0) + 1); });
      const availDates = Array.from(offDateCounts.keys()).sort().reverse();
      if (typeof offState.dateFilter === 'string' && offState.dateFilter !== 'ALL' && availDates.length && !availDates.includes(offState.dateFilter)) {
        offState.dateFilter = 'ALL';
      }
      const curDateFilter = offState.dateFilter || 'ALL';
      const merged = isDateFilterAll(curDateFilter) ? mergedAll : mergedAll.filter(x => matchesDateFilter(x.isoDate, curDateFilter));
      const hoRows = merged.filter(x => x.group === 'hjf_ost');
      const kbRows = merged.filter(x => x.group === 'kps_bjl_ckm');
      const p4Rows = merged.filter(x => !x.isGas && (isExplicitP4Item(x) || isP4RefHit(x)));
      const selfRows = merged.filter(x => Boolean(x.isSelfPickup) || isOffbookSelfPickup([x.remark, x.model, x.extra1, x.extra2, x.deptPerson, x.loc, x.name], ''));
      const shown = offState.activeGroup === 'all'
        ? merged
        : (offState.activeGroup === 'kps_bjl_ckm'
          ? kbRows
          : (offState.activeGroup === 'p4' ? p4Rows : (offState.activeGroup === 'self' ? selfRows : hoRows)));
      const disp12 = shown.map(x => [x.cnDate, x.code, x.name, x.indo, x.model, x.unit, x.qty, x.deptPerson, x.loc, x.extra1, x.extra2, x.remark]);

      const pageSize = 100;
      const totalPages = Math.max(1, Math.ceil(shown.length / pageSize));
      if (offState._focusRowId) {
        const fIdx = shown.findIndex(x => x.id === offState._focusRowId);
        if (fIdx >= 0) offState.page = Math.floor(fIdx / pageSize) + 1;
      }
      if (offState.page > totalPages) offState.page = totalPages;
      if (offState.page < 1) offState.page = 1;
      const startIdx = (offState.page - 1) * pageSize;
      const pageItems = shown.slice(startIdx, startIdx + pageSize);
      const OFF_EDIT_FIELDS = ['cnDate', 'code', 'name', 'indo', 'model', 'unit', 'qty', 'deptPerson', 'loc', 'extra1', 'extra2', 'remark'];

      root.innerHTML = `
        <style>
          .m1-off-wrap { max-height: 62vh; overflow: auto; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; }
          .m1-off-tbl { width: 100%; min-width: 1160px; border-collapse: collapse; font-size: 12px; }
          .m1-off-tbl th, .m1-off-tbl td { border: 1px solid #e2e8f0; padding: 0; white-space: nowrap; }
          .m1-off-tbl th { background: #f8fafc; color: #334155; font-weight: 700; padding: 6px 6px; text-align: center; position: sticky; top: 0; z-index: 2; }
          .m1-off-tbl th.m1-off-name-hd { background: #fff2cc; }
          .m1-off-tbl td.m1-off-rn { background: #f8fafc; color: #64748b; text-align: center; font-size: 11px; padding: 0 5px; width: 34px; }
          .m1-off-tbl td.m1-off-name-td { background: #fffdf2; }
          .m1-off-tbl tr:hover td { background: #f8fafc; }
          .m1-off-inp { width: 100%; min-width: 44px; height: 29px; border: none; outline: none; padding: 0 6px; font-size: 12px; background: transparent; color: #0f172a; }
          .m1-off-inp[data-off-fk="cnDate"] { min-width: 124px; }
          .m1-off-inp:focus { background: #eff6ff; box-shadow: inset 0 0 0 1.5px #2563eb; }
          .m1-off-del { border: none; background: transparent; color: #e11d48; cursor: pointer; font-weight: 700; font-size: 14px; width: 28px; height: 28px; }
          .m1-off-del:hover { background: #fee2e2; border-radius: 4px; }
          .m1-off-pager { display: flex; justify-content: flex-end; align-items: center; gap: 8px; margin-top: 8px; font-size: 12px; color: #475569; }
        </style>
        <div class="panel">
          <div class="panel-title">
            ${tabsHtml}
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
              ${renderMultiDatePickerHtml('off-mdp', availDates, offDateCounts, curDateFilter)}
              <span class="pill pill-blue">${offState.sourceName ? U.escHtml(offState.sourceName) : '待导入不在帐表'}</span>
              ${offState.p4RefItems.length ? `<span class="pill pill-green" title="${U.escHtml(offState.p4RefSource)}">P4库：${offState.p4RefItems.length} 项</span>` : ''}
            </div>
          </div>
          <div class="kpi-grid">
            <div class="kpi-card blue"><div class="kpi-label">HJF + OST</div><div class="kpi-val">${hoRows.length}</div></div>
            <div class="kpi-card green"><div class="kpi-label">KPS + BJL + CKM</div><div class="kpi-val">${kbRows.length}</div></div>
            <div class="kpi-card"><div class="kpi-label">P4 命中</div><div class="kpi-val">${p4Rows.length}</div></div>
            <div class="kpi-card orange"><div class="kpi-label">自取</div><div class="kpi-val">${selfRows.length}</div></div>
          </div>
          <div class="toolbar" style="margin-bottom:0;flex-wrap:wrap;">
            <button class="btn btn-primary" id="off-up-btn">📂 导入不在帐</button>
            <input type="file" id="off-up-in" accept=".xlsx,.xls,.csv" class="hidden-input" />
            <button class="btn" id="off-add-btn">+ 新增</button>
            <button class="btn" id="off-p4-btn">📂 导入P4库${offState.p4RefItems.length ? ` (${offState.p4RefItems.length})` : ''}</button>
            <input type="file" id="off-p4-in" accept=".xlsx,.xls,.csv" class="hidden-input" />
            ${offState.p4RefItems.length ? `<button class="btn" id="off-p4-clr" style="color:#dc2626;">× 清空P4库</button>` : ''}
            <button class="btn" id="off-sync-btn">🔄 同步总账</button>
            <span style="flex:1"></span>
            <button class="btn btn-success" id="off-copy-btn" ${!disp12.length ? 'disabled' : ''}>📋 复制</button>
            <button class="btn" id="off-exp-btn" ${!merged.length ? 'disabled' : ''}>💾 导出</button>
            <button class="btn btn-danger" id="off-clr-btn" ${!offState.excelRows.length ? 'disabled' : ''}>🗑️ 清空导入</button>
          </div>
        </div>

        <div class="panel">
          <div class="toolbar" style="gap:6px;flex-wrap:wrap;">
            <button class="btn ${offState.activeGroup === 'hjf_ost' ? 'btn-primary' : ''}" id="off-g-ho">HJF + OST (${hoRows.length})</button>
            <button class="btn ${offState.activeGroup === 'kps_bjl_ckm' ? 'btn-primary' : ''}" id="off-g-kb">KPS + BJL + CKM (${kbRows.length})</button>
            <button class="btn ${offState.activeGroup === 'p4' ? 'btn-primary' : ''}" id="off-g-p4">P4命中 (${p4Rows.length})</button>
            <button class="btn ${offState.activeGroup === 'self' ? 'btn-primary' : ''}" id="off-g-self">自取 (${selfRows.length})</button>
            <button class="btn ${offState.activeGroup === 'all' ? 'btn-primary' : ''}" id="off-g-all">全部 (${merged.length})</button>
          </div>
          <div class="m1-off-wrap">
            <table class="m1-off-tbl">
              <thead>
                <tr>
                  <th>#</th>
                  <th style="width:132px;min-width:128px;">日期</th>
                  <th style="width:88px;">编码</th>
                  <th class="m1-off-name-hd" style="min-width:120px;">名称</th>
                  <th style="width:76px;">印尼语</th>
                  <th style="min-width:110px;">型号</th>
                  <th style="width:52px;">单位</th>
                  <th style="width:62px;">数量</th>
                  <th style="min-width:155px;">领料人</th>
                  <th style="min-width:118px;">货位</th>
                  <th style="width:62px;"></th>
                  <th style="width:62px;"></th>
                  <th style="min-width:170px;">备注</th>
                  <th style="width:34px;">删</th>
                </tr>
              </thead>
              <tbody>
                ${pageItems.length === 0 ? `
                  <tr><td colspan="14" style="text-align:center;color:#94a3b8;padding:28px;">暂无记录，点「+ 新增」或切换日期</td></tr>
                ` : pageItems.map((it, rIdx) => `
                  <tr data-off-row="${U.escHtml(it.id)}">
                    <td class="m1-off-rn">${startIdx + rIdx + 1}</td>
                    ${OFF_EDIT_FIELDS.map((fk, cIdx) => `
                      <td class="${fk === 'name' ? 'm1-off-name-td' : ''}">
                        <input class="m1-off-inp" data-off-id="${U.escHtml(it.id)}" data-off-fk="${fk}" data-off-r="${rIdx}" data-off-c="${cIdx}" value="${U.escHtml(String(it[fk] ?? ''))}" />
                      </td>
                    `).join('')}
                    <td style="text-align:center;"><button type="button" class="m1-off-del" data-off-del-id="${U.escHtml(it.id)}" title="删除此行">×</button></td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
          ${totalPages > 1 ? `
            <div class="m1-off-pager">
              <button class="btn-sm" id="off-pg-prev" ${offState.page <= 1 ? 'disabled' : ''}>上一页</button>
              <span>第 <b>${offState.page}</b> / ${totalPages} 页（共 ${shown.length} 行）</span>
              <button class="btn-sm" id="off-pg-next" ${offState.page >= totalPages ? 'disabled' : ''}>下一页</button>
            </div>
          ` : ''}
        </div>
      `;

      renderNavTabs(root);
      wireMultiDatePicker(root, 'off-mdp', availDates, curDateFilter, (nextF) => {
        offState.dateFilter = isDateFilterAll(nextF) ? 'ALL' : nextF;
        offState.page = 1;
        persistState('offbook');
        renderModule(root);
      });
      const offIn = root.querySelector('#off-up-in');
      root.querySelector('#off-up-btn').onclick = () => offIn.click();
      offIn.onchange = async e => {
        if (!e.target.files[0]) return;
        try { await processOffbookExcel(e.target.files[0]); renderModule(root); }
        catch (err) { U.toast('导入失败：' + err.message, 'error'); }
        e.target.value = '';
      };
      root.querySelector('#off-add-btn').onclick = () => {
        const added = addOffbookBlankRow();
        offState._focusRowId = added.id;
        renderModule(root);
      };
      const offP4In = root.querySelector('#off-p4-in');
      root.querySelector('#off-p4-btn').onclick = () => offP4In.click();
      offP4In.onchange = async e => {
        if (!e.target.files[0]) return;
        try { await processP4RefExcel(e.target.files[0]); renderModule(root); }
        catch (err) { U.toast('P4库导入失败：' + err.message, 'error'); }
        e.target.value = '';
      };
      const offP4Clr = root.querySelector('#off-p4-clr');
      if (offP4Clr) {
        offP4Clr.onclick = () => {
          if (offState.p4RefItems.length && WB.Trash) {
            WB.Trash.push({
              modId: 'mod_16col_yellow', modLabel: '出库整理与配送', company: 'P4',
              category: 'p4_ref_clear',
              title: `清空 P4 对照库（${offState.p4RefItems.length} 项）`,
              summary: offState.p4RefSource || offState.p4RefItems.slice(0, 4).map(x => x.name || x.code).join('、'),
              count: offState.p4RefItems.length,
              restoreAction: 'm16_p4_ref',
              locateHint: { companyMode: 'offbook' },
              payload: { p4RefItems: offState.p4RefItems, p4RefSource: offState.p4RefSource }
            });
          }
          offState.p4RefItems = [];
          offState.p4RefSource = '';
          rebuildP4RefSets();
          persistState('offbook');
          renderModule(root);
          U.toast('已清空P4对照库', 'success');
        };
      }
      root.querySelector('#off-sync-btn').onclick = async () => { await syncGasBorrowLinkedRows(false); renderModule(root); };
      root.querySelector('#off-copy-btn').onclick = async () => {
        const ok = await U.copyAsTSV(OFF_HEADERS_12, disp12, false);
        U.toast(ok ? `已复制 ${disp12.length} 行` : '复制失败', ok ? 'success' : 'error');
      };
      root.querySelector('#off-exp-btn').onclick = () => exportOffbookWorkbook();
      root.querySelector('#off-clr-btn').onclick = () => {
        if (offState.excelRows.length && WB.Trash) {
          WB.Trash.push({
            modId: 'mod_16col_yellow', modLabel: '出库整理与配送', company: '不在帐',
            category: 'offbook_clear',
            title: `清空不在帐导入表（${offState.excelRows.length} 行）`,
            summary: offState.sourceName || offState.excelRows.slice(0, 4).map(x => x.name || x.code).join('、'),
            count: offState.excelRows.length,
            restoreAction: 'm16_off_rows',
            locateHint: { companyMode: 'offbook' },
            payload: { rows: offState.excelRows, sourceName: offState.sourceName }
          });
        }
        offState.excelRows = [];
        offState.sourceName = '';
        persistState('offbook');
        renderModule(root);
      };
      root.querySelector('#off-g-ho').onclick = () => { offState.activeGroup = 'hjf_ost'; offState.page = 1; persistState('offbook'); renderModule(root); };
      root.querySelector('#off-g-kb').onclick = () => { offState.activeGroup = 'kps_bjl_ckm'; offState.page = 1; persistState('offbook'); renderModule(root); };
      root.querySelector('#off-g-p4').onclick = () => { offState.activeGroup = 'p4'; offState.page = 1; persistState('offbook'); renderModule(root); };
      root.querySelector('#off-g-self').onclick = () => { offState.activeGroup = 'self'; offState.page = 1; persistState('offbook'); renderModule(root); };
      root.querySelector('#off-g-all').onclick = () => { offState.activeGroup = 'all'; offState.page = 1; persistState('offbook'); renderModule(root); };

      const pgPrev = root.querySelector('#off-pg-prev');
      const pgNext = root.querySelector('#off-pg-next');
      if (pgPrev) pgPrev.onclick = () => { if (offState.page > 1) { offState.page--; renderModule(root); } };
      if (pgNext) pgNext.onclick = () => { if (offState.page < totalPages) { offState.page++; renderModule(root); } };

      root.querySelectorAll('.m1-off-inp').forEach(inp => {
        const rid = inp.dataset.offId;
        const fk = inp.dataset.offFk;
        const rIdx = Number(inp.dataset.offR);
        const cIdx = Number(inp.dataset.offC);
        inp.onchange = () => {
          updateOffbookRowField(rid, fk, inp.value);
          if (['cnDate', 'code', 'name', 'model', 'deptPerson', 'loc', 'extra1', 'extra2', 'remark'].includes(fk)) {
            renderModule(root);
          }
        };
        inp.addEventListener('keydown', ev => {
          if (ev.key === 'Enter' || ev.key === 'ArrowDown') {
            ev.preventDefault();
            inp.blur();
            const next = root.querySelector(`.m1-off-inp[data-off-r="${rIdx + 1}"][data-off-c="${cIdx}"]`);
            if (next) next.focus();
          } else if (ev.key === 'ArrowUp' && rIdx > 0) {
            ev.preventDefault();
            inp.blur();
            const prev = root.querySelector(`.m1-off-inp[data-off-r="${rIdx - 1}"][data-off-c="${cIdx}"]`);
            if (prev) prev.focus();
          }
        });
      });

      root.querySelectorAll('[data-off-del-id]').forEach(btn => {
        btn.onclick = () => {
          if (deleteOffbookRow(btn.dataset.offDelId)) {
            renderModule(root);
            U.toast('已删除', 'success');
          }
        };
      });

      if (offState._focusRowId) {
        const target = root.querySelector(`.m1-off-inp[data-off-id="${offState._focusRowId}"][data-off-fk="name"]`);
        offState._focusRowId = '';
        if (target) {
          target.focus();
          target.scrollIntoView?.({ block: 'center' });
        }
      }
      return;
    }

    // ==================== 视图 C：HJF / OST / KPS（统一以 HJF 为基准布局：4张KPI + 出库单/自取双子表 + 统一复制导出） ====================
    const st = getState(companyMode);
    if (!st.dateFilter) st.dateFilter = { dates: [], start: '', end: '' };
    const headers = isKps ? KPS_14COL_CONFIG.outputHeaders : (isOst ? OST_HEADERS_16 : HEADERS_16);
    const delivColIdx = isKps ? 10 : (isOst ? 11 : 12);
    const qtyColIdx = (isKps || isOst) ? 8 : 9;
    const docNoColIdx = (isKps || isOst) ? 0 : 1;
    const dateColIdx = (isKps || isOst) ? 1 : 2;
    const rawMainRows = isOst
      ? st.mainRows.map(r => (Array.isArray(r) && r.length === 17) ? r.slice(1) : r)
      : st.mainRows;
    const rawSelfRows = Array.isArray(st.selfRows) ? st.selfRows : [];
    const m1DateCounts = new Map();
    rawMainRows.forEach(r => {
      const dt = normIsoDateAny(r[dateColIdx]);
      if (dt) m1DateCounts.set(dt, (m1DateCounts.get(dt) || 0) + 1);
    });
    const m1AvailDates = Array.from(m1DateCounts.keys()).sort().reverse();
    const isM1AllDates = isDateFilterAll(st.dateFilter);
    const mainRows = isM1AllDates ? rawMainRows : rawMainRows.filter(r => matchesDateFilter(normIsoDateAny(r[dateColIdx]), st.dateFilter));
    const selfRows = isM1AllDates ? rawSelfRows : rawSelfRows.filter(r => {
      const rr = (isOst && Array.isArray(r) && r.length === 17) ? r.slice(1) : r;
      return matchesDateFilter(normIsoDateAny(rr[dateColIdx]), st.dateFilter);
    });
    const delivDocsCount = new Set(mainRows.filter(r => r[delivColIdx] === '是' && parseQty(r[qtyColIdx]) >= 0).map(r => r[docNoColIdx]).filter(Boolean)).size;
    const displayRows = st.activeView === 'self' ? selfRows : mainRows;
    const seenTotal = getSeenTotalCount(st);
    const modeTitle = isKps ? 'KPS' : (isBjl ? 'BJL' : (isCkm ? 'CKM' : (isOst ? 'OST' : (isOstVn ? 'OST(新)' : 'HJF'))));

    root.innerHTML = `
      ${isOst ? `
        <style>
          #m1-table-box.ost-tpl-preview table { border-collapse: collapse; font-family: "DengXian", "Microsoft YaHei", sans-serif; font-size: 12px; color: #000; }
          #m1-table-box.ost-tpl-preview thead th {
            background: #fff !important; color: #000080 !important;
            font-family: "SimSun", "宋体", serif; font-weight: 700; font-size: 12px;
            text-align: center; vertical-align: middle; line-height: 1.3;
            height: 52px; padding: 4px 6px; border: 1px solid #000 !important;
            white-space: normal;
          }
          #m1-table-box.ost-tpl-preview tbody td {
            height: 30px; padding: 3px 6px; vertical-align: middle;
            border: 1px solid #a6a6a6; white-space: normal; word-break: break-word; line-height: 1.25;
            background: #fff;
          }
          #m1-table-box.ost-tpl-preview tbody td:nth-child(9) { text-align: right; }
          #m1-table-box.ost-tpl-preview tbody td:nth-child(12),
          #m1-table-box.ost-tpl-preview tbody td:nth-child(13),
          #m1-table-box.ost-tpl-preview tbody td:nth-child(15) { text-align: center; }
          #m1-table-box.ost-tpl-preview tbody td:nth-child(14) { border-color: #000 !important; }
          #m1-table-box.ost-tpl-preview tbody td:nth-child(15) { background: #f0f5ff; }
        </style>
      ` : ''}
      <div class="panel">
        <div class="panel-title">
          ${tabsHtml}
          <span class="pill pill-blue">${st.sourceName ? U.escHtml(st.sourceName) : `待上传 ${modeTitle} 出库单`}</span>
        </div>
        <div class="kpi-grid">
          <div class="kpi-card blue"><div class="kpi-label">输出行数</div><div class="kpi-val">${mainRows.length}</div></div>
          <div class="kpi-card"><div class="kpi-label">需配送单数</div><div class="kpi-val">${delivDocsCount}</div></div>
          <div class="kpi-card green"><div class="kpi-label">自取行数</div><div class="kpi-val">${selfRows.length}</div></div>
          <div class="kpi-card ${st.lastSkippedCount ? 'orange' : ''}"><div class="kpi-label">防重跳过</div><div class="kpi-val">${st.lastSkippedCount}</div></div>
        </div>
        <div class="toolbar" style="margin-bottom:0;flex-wrap:wrap;gap:6px;">
          <button class="btn btn-primary" id="btn-up-xlsx">📂 上传</button>
          <input type="file" id="in-up-xlsx" accept=".xlsx,.xls,.csv" class="hidden-input" />
          ${renderMultiDatePickerHtml('m1-mdp', m1AvailDates, m1DateCounts, st.dateFilter)}
          <span class="pill ${st.dedupEnabled ? 'pill-green' : ''}" style="font-size:11.5px;">🛡️ ${modeTitle}防重：${st.dedupEnabled ? '开' : '关'}</span>
          <span style="flex:1"></span>
          <button class="btn btn-success" id="btn-copy-tsv" ${!displayRows.length ? 'disabled' : ''}>📋 复制</button>
          <button class="btn" id="btn-exp-xlsx" ${!mainRows.length ? 'disabled' : ''}>💾 导出</button>
          <button class="btn" id="m1-tools-btn">⚙️ 更多</button>
        </div>
        <div id="m1-tools-vault" style="display:none;">
          <button class="btn" id="btn-toggle-dedup" style="${st.dedupEnabled ? 'background:#0f766e;color:#fff;border-color:#0f766e;' : 'background:#f1f5f9;color:#475569;border-color:#cbd5e1;'}">
            🛡️ ${modeTitle}防重：${st.dedupEnabled ? '开' : '关'}
          </button>
          <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;color:#1e40af;cursor:pointer;padding:5px 9px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;" title="每天导入16列时自动增量累计入黄单回收底表">
            <input type="checkbox" id="m1-auto-yellow" ${isAutoYellowOn() ? 'checked' : ''} />
            <span>自动累计入黄单底表</span>
          </label>
          <button class="btn" id="btn-manual-sync-down" ${!rawMainRows.length ? 'disabled' : ''} title="将当前已加载的表格立即同步到黄单底表">➡️ 立即同步至黄单底表</button>
          <button class="btn" id="btn-clear-dedup" ${!seenTotal ? 'disabled' : ''}>🧹 重置防重 (${seenTotal})</button>
          <button class="btn btn-danger" id="btn-clear-table" ${!rawMainRows.length ? 'disabled' : ''}>🗑️ 清空</button>
        </div>
      </div>

      <div class="panel">
        <div class="toolbar" style="justify-content:space-between;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn ${st.activeView === 'main' ? 'btn-primary' : ''}" id="tab-main">出库单 (${mainRows.length})</button>
            <button class="btn ${st.activeView === 'self' ? 'btn-primary' : ''}" id="tab-self">自取 (${selfRows.length})</button>
          </div>
        </div>
        <div id="m1-table-box" class="${isOst ? 'ost-tpl-preview' : ''}"></div>
      </div>
    `;

    renderNavTabs(root);
    U.wireToolsTrigger(root, '#m1-tools-btn', '#m1-tools-vault', `${modeTitle} · 工具箱`, '');
    wireMultiDatePicker(root, 'm1-mdp', m1AvailDates, st.dateFilter, (nextF) => {
      st.dateFilter = nextF;
      st.page = 1;
      renderModule(root);
    });

    const inXlsx = root.querySelector('#in-up-xlsx');
    root.querySelector('#btn-up-xlsx').onclick = () => inXlsx.click();
    inXlsx.onchange = async e => {
      if (!e.target.files[0]) return;
      try { await processExcelFile(e.target.files[0], companyMode); renderModule(root); }
      catch (err) { U.toast('解析失败：' + err.message, 'error'); }
      e.target.value = '';
    };

    const chkAutoY = root.querySelector('#m1-auto-yellow');
    if (chkAutoY) {
      chkAutoY.onchange = e => {
        try { localStorage.setItem(AUTO_YELLOW_KEY, e.target.checked ? '1' : '0'); } catch (_) {}
        U.toast(e.target.checked ? '已开启：每日16列自动累计入黄单底表' : '已关闭自动累计入黄单', 'info');
      };
    }
    const btnManualSync = root.querySelector('#btn-manual-sync-down');
    if (btnManualSync) {
      btnManualSync.onclick = async () => {
        const notes = await sync16ColDownstream(companyMode, rawMainRows, st.sourceName || modeTitle, true);
        U.toast(notes.length ? `✅ 已同步：${notes.join('、')}` : '当前数据均已在黄单底表中（无需重复追加）', 'success');
      };
    }
    root.querySelector('#btn-toggle-dedup').onclick = () => {
      st.dedupEnabled = !st.dedupEnabled;
      persistState(companyMode);
      renderModule(root);
    };
    root.querySelector('#btn-clear-dedup').onclick = () => {
      if (seenTotal && WB.Trash) {
        WB.Trash.push({
          modId: 'mod_16col_yellow', modLabel: '出库整理与配送', company: modeTitle,
          category: 'dedup_reset',
          title: `重置 ${modeTitle} 防重指纹（${seenTotal} 条）`,
          summary: `${modeTitle} 历史防重记录`,
          count: seenTotal,
          restoreAction: 'm16_dedup',
          locateHint: { companyMode },
          payload: { companyMode, seenCounts: st.seenCounts }
        });
      }
      st.seenCounts = {};
      st.lastSkippedCount = 0;
      persistState(companyMode);
      renderModule(root);
      U.toast(`已重置 ${modeTitle} 防重`, 'success');
    };
    root.querySelector('#btn-clear-table').onclick = () => {
      if ((st.mainRows.length || st.selfRows.length) && WB.Trash) {
        WB.Trash.push({
          modId: 'mod_16col_yellow', modLabel: '出库整理与配送', company: modeTitle,
          category: 'table_clear',
          title: `清空 ${modeTitle} 出库单（主表 ${st.mainRows.length} 行 / 自取 ${st.selfRows.length} 行）`,
          summary: st.sourceName || st.mainRows.slice(0, 3).map(r => (r || []).slice(0, 5).filter(Boolean).join(' ')).join('；'),
          count: st.mainRows.length + st.selfRows.length,
          restoreAction: 'm16_table',
          locateHint: { companyMode },
          payload: { companyMode, mainRows: st.mainRows, selfRows: st.selfRows, sourceName: st.sourceName }
        });
      }
      st.mainRows = [];
      st.selfRows = [];
      st.sourceName = '';
      st.lastTotalCount = 0;
      st.lastSkippedCount = 0;
      st.page = 1;
      persistState(companyMode);
      renderModule(root);
    };

    root.querySelector('#btn-copy-tsv').onclick = async () => {
      const rowsToCopy = st.activeView === 'self' ? selfRows : mainRows;
      const ok = await U.copyAsTSV(headers, rowsToCopy, false);
      U.toast(ok ? `已复制 ${rowsToCopy.length} 行` : '复制失败', ok ? 'success' : 'error');
    };

    root.querySelector('#btn-exp-xlsx').onclick = () => {
      if (isKps) {
        U.exportWorkbook([
          { name: '材料出库单列表', headers: KPS_14COL_CONFIG.outputHeaders, rows: mainRows, textCols: [0, 1, 5, 13], numCols: [8], colWidths: KPS_14COL_CONFIG.colWidths },
          { name: '自取物资', headers: KPS_14COL_CONFIG.outputHeaders, rows: selfRows, textCols: [0, 1, 5, 13], numCols: [8], colWidths: KPS_14COL_CONFIG.colWidths }
        ], 'KPS材料出库单列表（14列精简与自取）.xlsx');
      } else if (isOst) {
        const ostStyle = {
          textCols: [0, 1, 5, 15],
          numCols: [8],
          colWidths: OST_COL_WIDTHS_16,
          preferExplicitStyle: true,
          headerHeight: 48,
          dataRowHeight: 24,
          headerBorderColor: 'FF000000',
          borderColor: 'FFA6A6A6',
          headerStyle: {
            font: { name: '宋体', size: 10, bold: true, color: { argb: 'FF000080' } },
            fill: { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFFFFF' } },
            alignment: { horizontal: 'center', vertical: 'middle', wrapText: true }
          },
          dataStyle: {
            font: { name: '等线', size: 9, color: { argb: 'FF000000' } },
            alignment: { vertical: 'middle' }
          },
          colAligns: OST_COL_ALIGNS_16,
          wrapCols: OST_WRAP_COLS_16,
          colFills: { 14: 'FFF0F5FF' },
          colBorders: { 13: 'FF000000' },
          autoFilter: true
        };
        U.exportWorkbook([
          { name: 'OST出库单列表', headers: OST_HEADERS_16, rows: mainRows, ...ostStyle },
          { name: '自取物资', headers: OST_HEADERS_16, rows: selfRows, ...ostStyle }
        ], 'OST材料出库单列表（16列与自取）.xlsx');
      } else {
        const expPrefix = isHjf ? '' : `${modeTitle}`;
        U.exportWorkbook([
          { name: '材料出库单列表', headers: HEADERS_16, rows: mainRows, textCols: [1, 2, 6, 15], numCols: [9], colWidths: COL_WIDTHS_16 },
          { name: '自取物资', headers: HEADERS_16, rows: selfRows, textCols: [1, 2, 6, 15], numCols: [9], colWidths: COL_WIDTHS_16 }
        ], `${expPrefix}材料出库单列表（16列精简与自取）.xlsx`);
      }
      U.toast('已导出 Excel', 'success');
    };

    root.querySelector('#tab-main').onclick = () => { st.activeView = 'main'; st.page = 1; renderModule(root); };
    root.querySelector('#tab-self').onclick = () => { st.activeView = 'self'; st.page = 1; renderModule(root); };

    U.renderPagedTable(root.querySelector('#m1-table-box'), {
      headers,
      rows: displayRows,
      page: st.page,
      pageSize: 100,
      onPageChange: pg => { st.page = pg; renderModule(root); }
    });
  }

  let _m16Root = null;
  if (WB.Trash) {
    WB.Trash.registerRestorer('mod_16col_yellow', async (item, opts = {}) => {
      const act = item.restoreAction;
      const p = item.payload || {};
      const hint = item.locateHint || {};
      if (act === 'm16_off_rows' && Array.isArray(p.rows)) {
        await hydrateOffbook(true);
        const existIds = new Set(offState.excelRows.map(r => r && r.id));
        const toAdd = p.rows.filter(r => r && (!r.id || !existIds.has(r.id)));
        offState.excelRows = [...toAdd, ...offState.excelRows];
        if (!offState.sourceName && p.sourceName) offState.sourceName = p.sourceName;
        persistState('offbook');
      } else if (act === 'm16_unhide_linked' && p.rowId) {
        await hydrateOffbook(true);
        offState.hiddenLinkedIds = offState.hiddenLinkedIds.filter(id => id !== p.rowId);
        if (p.override) offState.linkedOverrides[p.rowId] = p.override;
        persistState('offbook');
      } else if (act === 'm16_p4_ref' && Array.isArray(p.p4RefItems)) {
        await hydrateOffbook(true);
        offState.p4RefItems = p.p4RefItems;
        offState.p4RefSource = p.p4RefSource || '';
        rebuildP4RefSets();
        persistState('offbook');
      } else if (act === 'm16_table' && p.companyMode) {
        await hydrateBucket(p.companyMode);
        const st = getState(p.companyMode);
        st.mainRows = Array.isArray(p.mainRows) ? p.mainRows : [];
        st.selfRows = Array.isArray(p.selfRows) ? p.selfRows : [];
        if (p.sourceName) st.sourceName = p.sourceName;
        st.page = 1;
        persistState(p.companyMode);
      } else if (act === 'm16_dedup' && p.companyMode) {
        await hydrateBucket(p.companyMode);
        const st = getState(p.companyMode);
        st.seenCounts = { ...(st.seenCounts || {}), ...(p.seenCounts || {}) };
        persistState(p.companyMode);
      } else {
        return { ok: false, msg: '未知 16 列模块恢复类型' };
      }
      if (opts.jump && hint.companyMode) {
        companyMode = hint.companyMode;
        if (hint.companyMode === 'offbook') offState.activeGroup = 'all';
      }
      if (_m16Root) {
        renderModule(_m16Root);
        if (opts.jump && hint.rowId) {
          setTimeout(() => {
            const el = _m16Root.querySelector(`[data-off-id="${hint.rowId}"], [data-off-del-id="${hint.rowId}"]`);
            const tr = el && el.closest ? (el.closest('tr') || el) : null;
            if (tr) {
              tr.scrollIntoView?.({ behavior: 'smooth', block: 'center' });
              tr.style.outline = '2.5px solid #059669';
              tr.style.backgroundColor = '#bbf7d0';
              setTimeout(() => { tr.style.outline = ''; tr.style.backgroundColor = ''; }, 2800);
            }
          }, 120);
        }
      }
      return { ok: true, msg: item.title };
    });
  }

  WB.register({
    id: 'mod_16col_yellow',
    icon: '📦',
    title: '出库整理与配送',
    async mount(container) {
      this._root = container;
      _m16Root = container;
      renderModule(container);
      await Promise.all([hydrateBucket('hjf'), hydrateBucket('ost'), hydrateBucket('ost_vnext'), hydrateBucket('kps'), hydrateBucket('bjl'), hydrateBucket('ckm'), hydrateOffbook(true)]);
      await Promise.all([syncHjfStockLocIndex(true), syncProcApprovals(true, false)]);
      renderModule(container);
    },
    async handleIncomingFiles(files) {
      const excels = files.filter(f => /\.(xlsx?|csv)$/i.test(f.name));
      if (excels.length) await processExcelFile(excels[0], companyMode);
      if (this._root) renderModule(this._root);
    }
  });

  if (typeof window !== 'undefined' && !window.__m16PrMsgBound) {
    window.__m16PrMsgBound = true;
    window.addEventListener('message', async (e) => {
      if (!e || !e.data || e.data.type !== 'wb-pr-updated') return;
      await syncProcApprovals(true, false);
      if (_m16Root && WB.activeModId === 'mod_16col_yellow' && companyMode === 'delivery') {
        renderModule(_m16Root);
      }
    });
  }
})();
