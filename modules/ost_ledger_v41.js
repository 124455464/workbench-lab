// =========================================================================
// modules/ost_ledger_v41.js — OST P9 永久领料总账与自动补单核对引擎（v4.2 持续更新版）
// 核心工作流：
//   1. 与「🔍 OST P9 核对」深度联动：P9 核对出箱件清单后，一键记入永久总账：
//      - 有现存量（在账）→ 记为【系统出库单】（可当场填 CK 单号，或留空记【待填单号】后续补填/自动回填）
//      - 无现存量（未入库/无编码）→ 记为【手工单】
//   2. 总账永久留存并同步云端（WB.Store 'mod_ost_ledger'，支持 D1 + IndexedDB 自动双保险），
//      随时按文件批量填单号、单行编辑单号/领料人、追加历史领料单/整文件夹、删错单。
//   3. 后续补单时，直接放入 ERP《材料出库单》明细表，自动增量更新现有总账：
//      - 幂等防重扣：已记入总账的 (CK单号+编码) 自动扣减，重复导入月度累计数绝不串单！
//      - Pass 1：自动回填【待填单号】的系统单 CK 单号与领料人
//      - Pass 2：自动为【手工单 / 部分出库】补写系统单与 CK 单号，跨日自动标黄【手工单已补单(日期)】
//      - 自动重算【同一唛头部分出库】（P列浅橙）与【按文件汇总】严密钩稽闭环
//   4. 原生 ExcelJS 6 色 .xlsx 导出（文件间 8pt 浅灰空行 + 全列 @ 锁前导 0）
// =========================================================================
(function () {
  'use strict';
  const U = WB.Utils;
  const STORE_KEY = 'mod_ost_ledger';
  const LEGACY_STORE_KEY = 'ost_ledger_v41';

  const HEADERS = {
    details: [
      '序号', '领用时间', '领用单位', '领料人', '单据状态', '出库单号',
      '物料编码', '物料名称', '规格型号', '单位', '领用数量', '系统出库数',
      '手工/未出数', '箱号/唛头', '用途', '备注', '问题/异常标注'
    ],
    fileSummary: [
      '序号', '统一领用时间', '文件标注日期', '领用单位', '领料人', '整单状态',
      '出库单号', '领料单号', '领料单格式', '明细行数', '系统正常行', '跨日补单行',
      '手工未出行', '来源文件', '问题/异常标注'
    ],
    errors: ['文件名', 'Sheet名称', '报错原因', '前3行内容预览']
  };

  const COL_WIDTHS_EXCEL = {
    details: [7, 13, 18, 11, 24, 20, 17, 26, 24, 8, 10, 11, 12, 22, 18, 20, 36],
    fileSummary: [7, 14, 14, 18, 12, 16, 24, 22, 18, 10, 11, 11, 11, 32, 36],
    errors: [30, 14, 42, 48]
  };

  const TAB_TITLES = {
    details: '总账明细',
    fileSummary: '按文件汇总',
    errors: '格式报错清单'
  };

  const COLOR_MAP = {
    green:  { fill: 'FFDCFCE7', font: 'FF166534', bg: '#dcfce7', fg: '#166534' },
    teal:   { fill: 'FFE0F2FE', font: 'FF0369A1', bg: '#e0f2fe', fg: '#0369a1' },
    yellow: { fill: 'FFFEF9C3', font: 'FF854D0E', bg: '#fef9c3', fg: '#854d0e' },
    blue:   { fill: 'FFDBEAFE', font: 'FF1E40AF', bg: '#dbeafe', fg: '#1e40af' },
    orange: { fill: 'FFFFEDD5', font: 'FF9A3412', bg: '#ffedd5', fg: '#9a3412' },
    red:    { fill: 'FFFEE2E2', font: 'FF991B1B', bg: '#fee2e2', fg: '#991b1b' },
    purple: { fill: 'FFF3E8FF', font: 'FF6B21A8', bg: '#f3e8ff', fg: '#6b21a8' }
  };

  let activeTab = 'details';
  let natureFilter = 'ALL';
  let searchQuery = '';
  let strictMode = true;
  let alertsExpanded = false;
  let curPage = 1;
  let hydrated = false;
  let hydratePromise = null;
  let lastMountContainer = null;

  const state = {
    docs: [],              // 持久化规范化单据数组（单一真相源）
    errors: [],            // 最近一次批量导入的格式报错清单
    details: [],           // 派生：总账明细行（含文件间空行与 6 色 meta）
    fileSummary: [],       // 派生：按文件汇总行
    realDetailCount: 0,
    sysNormalRows: 0,
    pendingCkRows: 0,
    suppRows: 0,
    partialRows: 0,
    manualRows: 0,
    accessoryRows: 0,
    noCodeRows: 0,
    issueRows: 0,
    lastSyncSummary: '',   // 最近一次材料出库单自动补单结果提示
    lastUpdatedAt: 0
  };

  function isAccessoryItem(it) {
    return Boolean(it && (it.itemKind === 'accessory' || it.statusTag === '配件'));
  }

  // =========================================================================
  // 1. 通用工具
  // =========================================================================
  function cleanStr(val) {
    if (val === null || val === undefined) return '';
    return String(val).replace(/\u00a0/g, ' ').replace(/\u3000/g, ' ').trim();
  }

  function collapseWs(val) {
    return cleanStr(val).replace(/\s+/g, ' ').trim();
  }

  function normalizeCode(val) {
    let s = cleanStr(val);
    if (!s) return '';
    if (/^\d+\.0+$/.test(s)) s = s.split('.')[0];
    return s.replace(/\s+/g, '').toUpperCase();
  }

  function normalizeBoxMark(val) {
    let s = cleanStr(val).toUpperCase();
    if (!s) return '';
    s = s.replace(/[—一–－]/g, '-');
    s = s.replace(/\b0S[T1]-/g, 'OST-');
    const m = s.match(/OST-[A-Z0-9]+-[A-Z0-9]+-[0-9~]+\/[0-9A-Z]+/);
    if (m) return m[0];
    return s.replace(/\s+/g, '');
  }

  function parseNumber(val) {
    if (val === null || val === undefined) return null;
    if (typeof val === 'number' && !Number.isNaN(val)) return val;
    let s = cleanStr(val)
      .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/[．。·]/g, '.')
      .replace(/[，、]/g, ',')
      .replace(/\s+/g, '');
    if (!s) return null;
    if (s.includes('.') && s.includes(',')) {
      s = s.lastIndexOf('.') > s.lastIndexOf(',') ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(/,/g, '.');
    } else if (s.includes(',')) {
      if (/^[+-]?[1-9]\d{0,2}(,\d{3}){2,}$/.test(s)) {
        s = s.replace(/,/g, '');
      } else {
        const m = s.match(/^([+-]?\d+),(\d+)$/);
        if (m) {
          const ip = m[1].replace(/^[+-]/, '');
          s = (m[2].length !== 3 || ip === '0' || ip.length >= 4) ? `${m[1]}.${m[2]}` : `${m[1]}${m[2]}`;
        } else {
          s = s.replace(/,/g, '');
        }
      }
    } else if (/^[+-]?\d{1,3}(\.\d{3}){2,}$/.test(s)) {
      s = s.replace(/\./g, '');
    }
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function fmtNum(val) {
    const n = Number(val) || 0;
    if (Math.abs(n - Math.round(n)) < 1e-9) return String(Math.round(n));
    return n.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  }

  function excelSerialToDate(serial, is1904 = false) {
    if (serial < 20000 || serial > 80000) return '';
    const baseMs = is1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    const d = new Date(baseMs + Math.round(serial) * 86400000);
    if (Number.isNaN(d.getTime())) return '';
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }

  function parseDateStr(val) {
    if (val === null || val === undefined) return '';
    if (val instanceof Date && !Number.isNaN(val.getTime())) {
      const adj = (val.getHours() === 23 && val.getMinutes() >= 55)
        ? new Date(val.getTime() + 10 * 60 * 1000)
        : val;
      return `${adj.getFullYear()}-${String(adj.getMonth() + 1).padStart(2, '0')}-${String(adj.getDate()).padStart(2, '0')}`;
    }
    if (typeof val === 'number') return excelSerialToDate(val);
    const s = cleanStr(val).replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
    if (!s) return '';
    if (/^\d{5}(?:\.\d+)?$/.test(s)) {
      const d = excelSerialToDate(Number(s));
      if (d) return d;
    }
    const m = s.match(/(20\d{2})\D{1,24}(\d{1,2})\D{1,24}(\d{1,2})/);
    if (m) {
      const y = Number(m[1]), mo = Number(m[2]), da = Number(m[3]);
      if (mo >= 1 && mo <= 12 && da >= 1 && da <= 31) {
        return `${y}-${String(mo).padStart(2, '0')}-${String(da).padStart(2, '0')}`;
      }
    }
    return '';
  }

  function dateDiffDays(d1, d2) {
    if (!d1 || !d2) return null;
    const t1 = Date.parse(d1 + 'T00:00:00Z');
    const t2 = Date.parse(d2 + 'T00:00:00Z');
    if (Number.isNaN(t1) || Number.isNaN(t2)) return null;
    return Math.round((t2 - t1) / 86400000);
  }

  function fileStem(name) {
    const base = String(name || '').split(/[\\/]/).pop() || String(name || '');
    return base.replace(/\.[^.]+$/, '');
  }

  function fileExt(name) {
    const m = String(name || '').toLowerCase().match(/(\.[^.\\/]+)$/);
    return m ? m[1] : '';
  }

  function shortenDepartment(dept) {
    const s = collapseWs(dept);
    for (const p of ['都市环保', '浙江能源', '江西电建', '印尼富东']) {
      if (s.startsWith(p)) return p;
    }
    return s;
  }

  function extractRequesterFromSysRemark(remark) {
    const s = collapseWs(remark);
    if (!s) return '未填';
    let cleaned = s.replace(/P*OWERPLANT|JETTY|WAREHOUSE|LOGISTIK|电厂|补单|自取/gi, ' ');
    cleaned = cleaned.replace(/CK\d+/g, ' ');
    cleaned = cleaned.replace(/OST-[A-Za-z0-9\-/]+/gi, ' ');
    const excludes = ['都市环保', '上海亿基', '川光', '艾加', '船', '钢结构'];
    const matches = cleaned.match(/[\u4e00-\u9fff]{2,4}/g) || [];
    for (const cand of matches) {
      if (excludes.some(ex => cand.includes(ex))) continue;
      return cand;
    }
    return '未填';
  }

  function stripLeadingZerosIfNumeric(code) {
    if (!code || !/^\d{6,}$/.test(code)) return '';
    return code.replace(/^0+/, '') || '0';
  }

  function makeDocId(sourceFile, sheetName, reqNo) {
    return `${cleanStr(sourceFile)}::${cleanStr(sheetName)}::${cleanStr(reqNo)}`;
  }

  function makeUid() {
    return 'it_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 8);
  }

  function parseCkList(raw) {
    return String(raw || '')
      .split(/[,，、;\s/]+/)
      .map(s => s.trim().toUpperCase())
      .filter(s => s && s !== '手工单' && s !== '待填单号');
  }

  // =========================================================================
  // 2. 持久化（IndexedDB + Cloudflare D1 自动云同步）
  // =========================================================================
  function notifyLedgerUpdated() {
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      const alerts = state.healthAlerts || [];
      const errorCount = alerts.filter(a => a.level === 'error').length + (state.errors || []).length;
      const warnCount = alerts.filter(a => a.level === 'warn').length;
      try {
        window.dispatchEvent(new CustomEvent('wb-ost-ledger-updated', {
          detail: {
            docCount: (state.docs || []).length,
            detailCount: state.realDetailCount || 0,
            pendingCkRows: state.pendingCkRows || 0,
            manualRows: state.manualRows || 0,
            restockedRows: state.restockedRows || 0,
            restockedDocCount: state.restockedDocCount || 0,
            issueRows: state.issueRows || 0,
            errorCount,
            warnCount
          }
        }));
      } catch (_) {}
    }
  }

  function persistLedger() {
    state.lastUpdatedAt = Date.now();
    // 仅持久化单一真相源 docs[] 与轻量摘要，details/fileSummary 由 rebuildViews() 实时毫秒级派生，体积减少 ~70%
    WB.Store.save(STORE_KEY, {
      docs: state.docs,
      errors: state.errors,
      realDetailCount: state.realDetailCount,
      sysNormalRows: state.sysNormalRows,
      pendingCkRows: state.pendingCkRows,
      suppRows: state.suppRows,
      partialRows: state.partialRows,
      manualRows: state.manualRows,
      issueRows: state.issueRows,
      lastSyncSummary: state.lastSyncSummary,
      strictMode,
      lastUpdatedAt: state.lastUpdatedAt
    });
    notifyLedgerUpdated();
  }

  function migrateLegacyFlatToDocs(details, fileSummary) {
    const groups = [];
    let cur = [];
    for (const r of (details || [])) {
      const m = r && r.meta;
      if (m && m.isSep) {
        if (cur.length) { groups.push(cur); cur = []; }
        continue;
      }
      const c = Array.isArray(r) ? r : (r && r.cells);
      if (c && c.length) cur.push(c);
    }
    if (cur.length) groups.push(cur);
    const docs = [];
    groups.forEach((grp, idx) => {
      const fs = fileSummary && fileSummary[idx];
      const fsc = fs ? (Array.isArray(fs) ? fs : fs.cells) : null;
      const srcRaw = (fsc && fsc[13]) || `历史导入单_${idx + 1}`;
      const mSrc = String(srcRaw).match(/^(.+?)\s*\[(.+?)\]$/);
      const sourceFile = mSrc ? mSrc[1].trim() : String(srcRaw);
      const sheetName = mSrc ? mSrc[2].trim() : 'Sheet1';
      const reqNo = (fsc && fsc[7]) || fileStem(sourceFile);
      const reqDate = (fsc && fsc[2]) || (grp[0] && grp[0][1]) || '';
      const department = (fsc && fsc[3]) || (grp[0] && grp[0][2]) || '';
      const requesters = (fsc && fsc[4]) || (grp[0] && grp[0][3]) || '未填';
      const docType = (fsc && fsc[8]) || 'OST领料单';
      docs.push({
        id: makeDocId(sourceFile, sheetName, reqNo),
        sourceFile, sheetName, docType, reqNo, reqDate, department, requesters,
        ignoredNotes: '由 v4.1 缓存自动升级为可编辑总账',
        sourceKind: 'migrated',
        addedAt: Date.now(),
        items: grp.map(c => {
          const qty = parseNumber(c[10]) || 0;
          const alloc = parseNumber(c[11]) || 0;
          const cks = parseCkList(c[5]);
          const stStr = String(c[4] || '');
          const mLater = stStr.match(/(\d{4}-\d{2}-\d{2})/g);
          const dates = mLater && mLater.length ? mLater : (alloc > 0 && c[1] ? [c[1]] : []);
          return {
            uid: makeUid(),
            seq: String(c[0] || ''),
            materialCode: normalizeCode(c[6]),
            materialName: collapseWs(c[7]),
            spec: collapseWs(c[8]),
            unit: collapseWs(c[9]),
            qty,
            purpose: collapseWs(c[14]),
            boxMark: collapseWs(c[13]),
            normBox: normalizeBoxMark(c[13]),
            hasStockOnScreen: alloc > 0,
            allocated: Math.max(0, Math.min(qty, alloc)),
            ckNos: cks,
            sysDates: dates,
            requester: collapseWs(c[3]) || '未填',
            manualOverride: false
          };
        })
      });
    });
    return docs;
  }

  function mergeDocsById(incomingDocs) {
    if (!Array.isArray(incomingDocs) || !incomingDocs.length) return false;
    const byId = new Map();
    for (const d of (state.docs || [])) {
      if (d && d.id) byId.set(d.id, d);
    }
    let changed = false;
    for (const inc of incomingDocs) {
      if (!inc || !inc.id) continue;
      const prev = byId.get(inc.id);
      if (!prev) {
        byId.set(inc.id, inc);
        changed = true;
      } else if ((Number(inc.addedAt) || 0) > (Number(prev.addedAt) || 0)) {
        byId.set(inc.id, inc);
        changed = true;
      }
    }
    if (changed) state.docs = Array.from(byId.values());
    return changed;
  }

  async function ensureHydrated() {
    if (hydrated) return;
    if (hydratePromise) return hydratePromise;
    hydratePromise = (async () => {
      try {
        let saved = await WB.Store.load(STORE_KEY);
        if (!saved) {
          const legacy = await WB.Store.load(LEGACY_STORE_KEY);
          if (legacy) saved = legacy;
        }
        if (saved) {
          if (typeof saved.strictMode === 'boolean') strictMode = saved.strictMode;
          if (!state.errors.length && Array.isArray(saved.errors)) state.errors = saved.errors;
          if (!state.lastSyncSummary && saved.lastSyncSummary) state.lastSyncSummary = saved.lastSyncSummary;
          const savedTs = Number(saved.lastUpdatedAt) || 0;
          if (savedTs > state.lastUpdatedAt) state.lastUpdatedAt = savedTs;
          if (Array.isArray(saved.docs) && saved.docs.length) {
            if (!state.docs.length) {
              state.docs = saved.docs;
            } else {
              mergeDocsById(saved.docs);
            }
            rebuildViews();
          } else if (Array.isArray(saved.details) && saved.details.length) {
            // 自动将旧版平铺缓存升级为可自由编辑的结构化 docs[]
            const migrated = migrateLegacyFlatToDocs(saved.details, saved.fileSummary || []);
            if (!state.docs.length) state.docs = migrated;
            else mergeDocsById(migrated);
            rebuildViews();
            persistLedger();
          }
        }
        hydrated = true;
      } finally {
        hydratePromise = null;
      }
    })();
    return hydratePromise;
  }

  // 后台 D1 增量同步到达更新数据时自动无感合并并刷新视图
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('wb-store-updated', ev => {
      const detail = ev && ev.detail;
      if (!detail || detail.modId !== STORE_KEY || !detail.data) return;
      const remote = detail.data;
      if (Array.isArray(remote.docs) && remote.docs.length) {
        const changed = mergeDocsById(remote.docs);
        if (changed) {
          rebuildViews();
          notifyLedgerUpdated();
          if (lastMountContainer && lastMountContainer.isConnected) {
            renderPanel(lastMountContainer);
          }
        }
      }
    });
  }

  // =========================================================================
  // 3. 规范化 docs[] → 实时派生 17 列《总账明细》+ 15 列《按文件汇总》+ 6 色元数据
  // =========================================================================
  function extractDateFromCkList(ckList) {
    const dates = [];
    for (const ck of (ckList || [])) {
      const m = String(ck || '').toUpperCase().match(/(?:CCHF|CCKP|CK)(20\d{2})(\d{2})(\d{2})/);
      if (m) {
        const mo = Number(m[2]), d = Number(m[3]);
        if (mo >= 1 && mo <= 12 && d >= 1 && d <= 31) {
          dates.push(`${m[1]}-${m[2]}-${m[3]}`);
        }
      }
    }
    return dates.sort()[0] || '';
  }

  function rebuildViews() {
    const docs = state.docs || [];
    const bundles = docs.map((doc, docOrderIdx) => {
      const allSysDatesSet = new Set();
      const docSysRequesters = [];
      for (const it of (doc.items || [])) {
        // 自动校准：P9 实时联动写入的 CK 单号若内含真实出库日期（如 CK20261215... -> 2026-12-15），优先按 CK 日期定位，不被旧申请表日期埋到前几个月
        if (doc.sourceKind === 'p9_audit' && it.ckNos && it.ckNos.length) {
          const ckDt = extractDateFromCkList(it.ckNos);
          if (ckDt && (!it.sysDates || !it.sysDates.length || (it.sysDates.length === 1 && it.sysDates[0] === doc.reqDate && ckDt !== doc.reqDate))) {
            it.sysDates = [ckDt];
          }
        }
        for (const dt of (it.sysDates || [])) {
          if (dt) allSysDatesSet.add(dt);
        }
        if (it.requester && it.requester !== '未填') {
          for (const rp of String(it.requester).split('、')) {
            if (rp && rp !== '未填' && !docSysRequesters.includes(rp)) docSysRequesters.push(rp);
          }
        }
      }
      const allSysDates = Array.from(allSysDatesSet).sort();
      const hasSysDate = allSysDates.length > 0;
      // 规则：有系统出库日期按最早系统出库日统一整单领用时间；否则按文件标注日期
      const unifiedDate = hasSysDate ? allSysDates[0] : (doc.reqDate || '');
      const isLegacyDoc =
        (doc.reqDate && doc.reqDate < '2026-01-01') ||
        /电炉|汽修/.test(doc.department || '') ||
        /电炉|汽修/.test(doc.sheetName || '');
      const hasSwappedFix = (doc.ignoredNotes || '').includes('填反');
      return { doc, docOrderIdx, allSysDates, unifiedDate, docSysRequesters, isLegacyDoc, hasSwappedFix };
    });

    bundles.sort((a, b) => {
      const da = a.unifiedDate || '9999-99-99';
      const db = b.unifiedDate || '9999-99-99';
      if (da !== db) return da < db ? -1 : 1;
      if (a.doc.sourceFile !== b.doc.sourceFile) return a.doc.sourceFile < b.doc.sourceFile ? -1 : 1;
      if (a.doc.sheetName !== b.doc.sheetName) return a.doc.sheetName < b.doc.sheetName ? -1 : 1;
      return a.docOrderIdx - b.docOrderIdx;
    });

    // 统计「部分出库（同一唛头混合箱）」：同一有效唛头号下既有系统出库/在账（含待填单号系统单），又有手工/未出
    const isRealBoxMark = nb => Boolean(nb && (/OST-/.test(nb) || /[A-Z0-9]+-[A-Z0-9]/.test(nb) || /\d+\/\d+/.test(nb)));
    const boxStatusMap = new Map();
    for (const { doc } of bundles) {
      for (const it of (doc.items || [])) {
        if (isAccessoryItem(it)) continue;
        const nb = it.normBox || normalizeBoxMark(it.boxMark);
        if (!isRealBoxMark(nb)) continue;
        const alloc = Number(it.allocated) || 0;
        const qty = Number(it.qty) || 0;
        const unissued = Math.max(0, qty - alloc);
        const hasSys = Boolean(it.materialCode) && (alloc > 1e-9 || Boolean(it.hasStockOnScreen));
        const hasManual = !it.materialCode || unissued > 1e-6;
        if (!boxStatusMap.has(nb)) boxStatusMap.set(nb, { hasSys: false, hasManual: false, rawLabel: it.boxMark || nb });
        const bs = boxStatusMap.get(nb);
        if (hasSys) bs.hasSys = true;
        if (hasManual) bs.hasManual = true;
      }
    }
    const partialBoxSet = new Set();
    const partialBoxLabelMap = new Map();
    for (const [nb, bs] of boxStatusMap.entries()) {
      if (bs.hasSys && bs.hasManual) {
        partialBoxSet.add(nb);
        partialBoxLabelMap.set(nb, bs.rawLabel || nb);
      }
    }

    const detailRows = [];
    const fileSummaryRows = [];
    const restockedItems = [];
    const restockedDocIds = new Set();
    let detailSeq = 1;
    let sysNormalRows = 0, pendingCkRows = 0, suppRows = 0, partialRows = 0, partialBoxRows = 0, manualRows = 0, accessoryRows = 0, restockedRows = 0, noCodeRows = 0, issueRows = 0;
    const liveStockMap = (typeof window !== 'undefined' && window.__wbOstStockMap instanceof Map) ? window.__wbOstStockMap : null;

    bundles.forEach((bundle, bIdx) => {
      const { doc, unifiedDate, docSysRequesters, isLegacyDoc, hasSwappedFix } = bundle;
      const items = doc.items || [];
      const sourceLabel = doc.sheetName && doc.sheetName !== 'CSV' ? `${doc.sourceFile} [${doc.sheetName}]` : doc.sourceFile;

      if (bIdx > 0 && items.length > 0) {
        detailRows.push({
          cells: new Array(HEADERS.details.length).fill(''),
          meta: { isSep: true, docId: doc.id, itemUid: '', statusColor: '', remarkColor: '', issueColor: '', dateColor: '', isLegacyDoc: false, hasIssue: false, isPartialBox: false, isPendingCk: false, isRestocked: false, isNoCode: false, isAccessory: false }
        });
      }

      let docSysNormal = 0, docPendingCk = 0, docSupp = 0, docPartial = 0, docManual = 0, docAcc = 0, docRestocked = 0, docNoCode = 0;
      let docHasPartialBox = false;
      const docPartialBoxes = new Set();
      const docEarlierDates = [], docLaterDates = [], docCks = [], docFinalRequesters = [];

      for (const it of items) {
        const qty = Number(it.qty) || 0;
        const allocated = Math.max(0, Math.min(qty, Number(it.allocated) || 0));
        const unissued = Math.max(0, Math.round((qty - allocated) * 1e6) / 1e6);
        const ckNos = Array.isArray(it.ckNos) ? it.ckNos.filter(Boolean) : [];
        const sysDates = Array.isArray(it.sysDates) ? [...new Set(it.sysDates.filter(Boolean))].sort() : [];

        const isAcc = isAccessoryItem(it);
        const isManual = !isAcc && (!it.materialCode || allocated <= 1e-9);
        const isPendingCk = !isAcc && !isManual && ckNos.length === 0;
        const isPartial = !isAcc && !isManual && unissued > 1e-6;
        const laterDates = sysDates.filter(d => unifiedDate && d > unifiedDate);
        const earlierThanFile = doc.reqDate ? sysDates.filter(d => d < doc.reqDate) : [];
        const liveCode = String(it.materialCode || '').trim();
        let liveStockQty = 0;
        let p9StockQty = 0;
        let p9Locs = '';
        let allWhLocs = '';
        const needsBackfill = !isAcc && Boolean(liveCode && unissued > 1e-6 && ((isManual && !ckNos.length) || isPartial));
        if (needsBackfill && liveStockMap) {
          const stkHits = liveStockMap.get(liveCode) || [];
          liveStockQty = Math.round(stkHits.reduce((s, h) => s + (Number(h.qty) || 0), 0) * 1e6) / 1e6;
          if (liveStockQty > 0) {
            const p9Hits = stkHits.filter(h => (Number(h.qty) || 0) > 0 && /P9|2105/i.test(`${h.wh || ''} ${h.loc || ''} ${h.locName || ''}`));
            p9StockQty = Math.round(p9Hits.reduce((s, h) => s + (Number(h.qty) || 0), 0) * 1e6) / 1e6;
            p9Locs = [...new Set(p9Hits.map(h => h.loc || h.locName || h.wh).filter(Boolean))].join(' / ');
            allWhLocs = [...new Set(stkHits.filter(h => (Number(h.qty) || 0) > 0).map(h => `${h.wh || ''}${h.loc ? `:${h.loc}` : ''}(${fmtNum(h.qty)})`).filter(Boolean))].join('；');
          }
        }
        const isRestocked = needsBackfill && liveStockQty > 0;
        const canFullBackfill = isRestocked && (liveStockQty + 1e-9 >= unissued);

        const finalRequester =
          (it.requester && it.requester !== '未填')
            ? it.requester
            : ((doc.requesters && doc.requesters !== '未填')
                ? doc.requesters
                : (docSysRequesters.length ? docSysRequesters.join('、') : '未填'));

        if (finalRequester && finalRequester !== '未填') {
          for (const rp of String(finalRequester).split('、')) {
            if (rp && rp !== '未填' && !docFinalRequesters.includes(rp)) docFinalRequesters.push(rp);
          }
        }
        for (const ck of ckNos) { if (!docCks.includes(ck)) docCks.push(ck); }
        for (const d of earlierThanFile) { if (!docEarlierDates.includes(d)) docEarlierDates.push(d); }
        for (const d of laterDates) { if (!docLaterDates.includes(d)) docLaterDates.push(d); }

        if (isRestocked) {
          docRestocked++;
          restockedRows++;
          restockedDocIds.add(doc.id);
          restockedItems.push({
            docId: doc.id,
            itemUid: it.uid,
            sourceFile: sourceLabel,
            reqDate: unifiedDate || doc.reqDate || '',
            department: (it.departmentOverride && String(it.departmentOverride).trim()) ? String(it.departmentOverride).trim() : (doc.department || ''),
            requester: finalRequester,
            kind: isManual ? '手工单' : '部分出库',
            code: liveCode,
            name: it.materialName || '',
            spec: it.spec || '',
            unit: it.unit || '',
            qty,
            allocated,
            unissued,
            liveStockQty,
            p9StockQty,
            p9Locs,
            allWhLocs,
            canFullBackfill,
            boxMark: it.boxMark || '',
            purpose: it.purpose || ''
          });
        }

        let statusText, statusColor;
        if (isAcc) {
          statusText = '配件';
          statusColor = 'purple'; docAcc++; accessoryRows++;
        } else if (isManual) {
          statusText = isRestocked
            ? `手工单·${canFullBackfill ? '可全补' : '可部分补'}(现存${fmtNum(liveStockQty)})`
            : (it.statusTag === '入库部分出库开手工单' ? '入库部分出库开手工单' : '手工单');
          statusColor = it.statusTag === '入库部分出库开手工单' ? 'orange' : 'red'; docManual++; manualRows++;
        } else if (laterDates.length > 0) {
          statusText = isPartial
            ? `手工单已补单(部分)(${laterDates.join('/')})`
            : `手工单已补单(${laterDates.join('/')})`;
          statusColor = 'yellow'; docSupp++; suppRows++;
          if (isPartial) { docPartial++; partialRows++; }
        } else if (isPartial) {
          statusText = isPendingCk ? '部分出库(待填单号)' : (isRestocked ? `部分出库·可补余量(现存${fmtNum(liveStockQty)})` : '部分出库');
          statusColor = 'orange'; docSysNormal++; docPartial++; partialRows++;
          if (isPendingCk) { docPendingCk++; pendingCkRows++; }
        } else if (isPendingCk) {
          statusText = '系统出库单(待填单号)';
          statusColor = 'teal'; docSysNormal++; sysNormalRows++; docPendingCk++; pendingCkRows++;
        } else {
          statusText = '系统出库单';
          statusColor = 'green'; docSysNormal++; sysNormalRows++;
        }

        const issues = [];
        let issueColor = '';
        const setIssueColor = c => { if (!issueColor) issueColor = c; };
        if (isRestocked) {
          issues.push(canFullBackfill
            ? `💡现存${fmtNum(liveStockQty)}可全额补单(待补${fmtNum(unissued)})`
            : `💡现存${fmtNum(liveStockQty)}可部分补单(待补${fmtNum(unissued)})`);
          setIssueColor('blue');
        }
        if (earlierThanFile.length > 0) {
          issues.push(`出库早于文件日期(文件:${doc.reqDate},出库:${earlierThanFile.join('/')})`);
          setIssueColor('blue');
        }
        if (laterDates.length > 0) {
          issues.push(`手工单已补单(${laterDates.join('/')})`);
          setIssueColor('yellow');
        }
        if (isPartial) {
          issues.push(`部分出库(差${fmtNum(unissued)})`);
          setIssueColor('orange');
        }
        if (isLegacyDoc) {
          issues.push('历史旧页(非2026/非OST)');
          setIssueColor('purple');
        }
        if (!isAcc && !it.materialCode) {
          issues.push('无物料编码');
          setIssueColor('purple');
          docNoCode++;
          noCodeRows++;
        } else if (it.materialCode && /[\u4e00-\u9fa5]/.test(it.materialCode)) {
          issues.push('编码含中文疑似填反');
          setIssueColor('red');
        }
        if (!isAcc && !(qty > 0)) {
          issues.push('领用数量异常(≤0)');
          setIssueColor('red');
        }
        if (!isAcc && Number(it.stockShortage) > 1e-9 && (!ckNos.length || unissued > 1e-9)) {
          issues.push(`现存量不足(缺${fmtNum(it.stockShortage)})`);
          setIssueColor('red');
        }
        if (hasSwappedFix) {
          issues.push('单位数量填反已修正');
          setIssueColor('purple');
        }

        if (it.customIssue && String(it.customIssue).trim()) {
          issues.push(String(it.customIssue).trim());
          setIssueColor('purple');
        }
        const outNoDisplay = isAcc ? '配件' : (isManual ? '手工单' : (ckNos.length ? ckNos.join('、') : '待填单号'));
        const nb = it.normBox || normalizeBoxMark(it.boxMark);
        const isPartialBox = !isAcc && Boolean(nb && partialBoxSet.has(nb));
        if (isPartialBox) {
          docHasPartialBox = true;
          partialBoxRows++;
          docPartialBoxes.add(partialBoxLabelMap.get(nb) || it.boxMark || nb);
          if (!isPartial) {
            issues.push('部分出库(混合箱)');
            setIssueColor('orange');
          }
        }
        if (issues.length > 0) issueRows++;
        const remarkText = (it.customRemark !== undefined && it.customRemark !== null && it.customRemark !== '')
          ? String(it.customRemark)
          : (isPartialBox ? '部分出库（同一唛头混合箱）' : '');
        const rowDept = (it.departmentOverride && String(it.departmentOverride).trim()) ? String(it.departmentOverride).trim() : (doc.department || '');

        detailRows.push({
          cells: [
            String(detailSeq++), unifiedDate, rowDept, finalRequester, statusText, outNoDisplay,
            it.materialCode || '', it.materialName || '', it.spec || '', it.unit || '',
            fmtNum(qty), fmtNum(allocated), isAcc ? '0' : fmtNum(unissued),
            it.boxMark || '', it.purpose || '', remarkText, issues.join('；')
          ],
          meta: {
            isSep: false, docId: doc.id, itemUid: it.uid,
            statusColor, remarkColor: (isPartialBox || remarkText.includes('部分出库')) ? 'orange' : '', issueColor,
            dateColor: earlierThanFile.length > 0 ? 'blue' : '',
            isLegacyDoc, hasIssue: issues.length > 0, isPartialBox, isPendingCk, isRestocked, isNoCode: !isAcc && !it.materialCode, isAccessory: isAcc, liveStockQty
          }
        });
      }

      let docStatusText, docStatusColor;
      const activeCount = items.length - docAcc;
      if (items.length > 0 && activeCount === 0) {
        docStatusText = '配件';
        docStatusColor = 'purple';
      } else if (docSysNormal === activeCount && docPartial === 0 && activeCount > 0) {
        docStatusText = docPendingCk > 0 ? `待填单号(${docPendingCk}行)` : '系统出库单';
        docStatusColor = docPendingCk > 0 ? 'teal' : 'green';
      } else if (docSysNormal === 0 && docSupp === 0) {
        docStatusText = docRestocked > 0 ? `手工单(可补${docRestocked}项)` : '手工单';
        docStatusColor = 'red';
      } else if (docSupp > 0) {
        docStatusText = docHasPartialBox ? '部分出库·含跨日补单' : '含跨日补单'; docStatusColor = 'yellow';
      } else if (docPendingCk > 0) {
        docStatusText = docHasPartialBox ? `部分出库(待填单号${docPendingCk}行)` : `部分出库/混合(待填单号${docPendingCk}行)`;
        docStatusColor = docHasPartialBox ? 'orange' : 'teal';
      } else {
        docStatusText = '部分出库/混合'; docStatusColor = 'orange';
      }

      const docIssues = [];
      let docIssueColor = '';
      const setDocIssueColor = c => { if (!docIssueColor) docIssueColor = c; };
      if (docHasPartialBox) {
        const boxList = Array.from(docPartialBoxes);
        docIssues.push(`部分出库(混合箱:${boxList.slice(0, 3).join('、')}${boxList.length > 3 ? '等' : ''})`);
        setDocIssueColor('orange');
      }
      if (docRestocked > 0) { docIssues.push(`💡可补系统单(${docRestocked}项)`); setDocIssueColor('blue'); }
      if (docEarlierDates.length > 0) { docIssues.push(`出库早于文件日期(文件:${doc.reqDate},出库:${docEarlierDates.join('/')})`); setDocIssueColor('blue'); }
      if (docLaterDates.length > 0) { docIssues.push(`手工单已补单(${docLaterDates.join('/')})`); setDocIssueColor('yellow'); }
      if (docPartial > 0) { docIssues.push(`部分出库(${docPartial}行)`); setDocIssueColor('orange'); }
      if (isLegacyDoc) { docIssues.push('历史旧页(非2026/非OST)'); setDocIssueColor('purple'); }
      if (docNoCode > 0) { docIssues.push(`无物料编码(${docNoCode}行)`); setDocIssueColor('purple'); }
      if (hasSwappedFix) { docIssues.push('单位数量填反已修正'); setDocIssueColor('purple'); }

      const docRequesterStr =
        docFinalRequesters.length
          ? docFinalRequesters.join('、')
          : ((doc.requesters && doc.requesters !== '未填') ? doc.requesters : '未填');

      fileSummaryRows.push({
        cells: [
          String(bIdx + 1), unifiedDate, doc.reqDate || '', doc.department || '', docRequesterStr, docStatusText,
          docCks.length ? docCks.join('、') : (docSysNormal > 0 ? '待填单号' : (activeCount === 0 && docAcc > 0 ? '配件' : '手工单')),
          doc.reqNo || '', doc.docType || '',
          String(items.length), String(docSysNormal), String(docSupp), String(docManual),
          sourceLabel, docIssues.join('；')
        ],
        meta: {
          isSep: false, docId: doc.id,
          statusColor: docStatusColor, issueColor: docIssueColor,
          dateColor: docEarlierDates.length > 0 ? 'blue' : '',
          isLegacyDoc, hasIssue: docIssues.length > 0, isPartialBox: docHasPartialBox, isPendingCk: docPendingCk > 0, isRestocked: docRestocked > 0, isNoCode: docNoCode > 0, isAccessory: activeCount === 0 && docAcc > 0, noCodeCount: docNoCode
        }
      });
    });

    state.details = detailRows;
    state.fileSummary = fileSummaryRows;
    state.realDetailCount = detailSeq - 1;
    state.sysNormalRows = sysNormalRows;
    state.pendingCkRows = pendingCkRows;
    state.suppRows = suppRows;
    state.partialRows = partialRows;
    state.partialBoxRows = partialBoxRows;
    state.partialBoxCount = partialBoxSet.size;
    state.partialBoxLabels = Array.from(partialBoxLabelMap.values());
    state.manualRows = manualRows;
    state.accessoryRows = accessoryRows;
    state.restockedRows = restockedRows;
    state.restockedDocCount = restockedDocIds.size;
    state.restockedItems = restockedItems;
    state.noCodeRows = noCodeRows;
    state.issueRows = issueRows;
    state.healthAlerts = runLedgerHealthAudit();
  }

  function runLedgerHealthAudit() {
    const alerts = [];
    const docs = state.docs || [];
    if (!docs.length) return alerts;

    const badQtyList = [];
    const overAllocList = [];
    const badCodeList = [];
    const noCodeList = [];
    const shortageList = [];
    const noDateDocs = [];
    const dupMap = new Map();
    const dupHits = [];

    for (const doc of docs) {
      if (!doc.reqDate) noDateDocs.push(doc.sourceFile || doc.reqNo || '未命名');
      for (const it of (doc.items || [])) {
        if (isAccessoryItem(it)) continue;
        const qty = Number(it.qty) || 0;
        const alloc = Number(it.allocated) || 0;
        const cks = (it.ckNos || []).filter(Boolean);
        const code = String(it.materialCode || '').trim();
        const tag = code || it.materialName || '未命名';

        if (!(qty > 0)) badQtyList.push(`${tag}(${fmtNum(qty)})`);
        if (alloc > qty + 1e-9 || (cks.length > 0 && alloc <= 1e-9)) overAllocList.push(`${tag}(领${fmtNum(qty)}/出${fmtNum(alloc)})`);
        if (!code) noCodeList.push(it.materialName || doc.sourceFile || '无编码');
        else if (/[\u4e00-\u9fa5]/.test(code)) badCodeList.push(`${code}`);
        if (Number(it.stockShortage) > 1e-9 && (!cks.length || alloc < qty - 1e-9)) {
          shortageList.push(`${tag}(缺${fmtNum(it.stockShortage)})`);
        }

        // 疑似重复入账检测（同日期 + 同编码 + 同数量 + 同箱号）
        if (code && qty > 0) {
          const dt = (it.sysDates && it.sysDates[0]) || doc.reqDate || '';
          const nb = it.normBox || normalizeBoxMark(it.boxMark) || '';
          const sig = `${dt}|${code}|${fmtNum(qty)}|${nb}`;
          if (dupMap.has(sig)) {
            dupHits.push(`${code}${nb ? `[${nb}]` : ''}(${doc.sourceFile})`);
          } else {
            dupMap.set(sig, doc.sourceFile);
          }
        }
      }
    }

    const restockedList = Array.isArray(state.restockedItems) ? state.restockedItems : [];
    if (restockedList.length) {
      const fullCnt = restockedList.filter(x => x.canFullBackfill).length;
      const partCnt = restockedList.length - fullCnt;
      const docCnt = state.restockedDocCount || new Set(restockedList.map(x => x.docId)).size;
      const preview = restockedList.slice(0, 5).map(x => `${x.code}(待补${fmtNum(x.unissued)}/现存${fmtNum(x.liveStockQty)})`).join('、');
      alerts.push({
        level: 'warn', code: 'RESTOCKED_MANUAL', count: restockedList.length,
        title: `💡 P9 现存量补单提示：${restockedList.length} 项历史未出库物资已有库存可补单（${docCnt} 份单据 · 全额${fullCnt}/部分${partCnt}）`,
        detail: `${preview}${restockedList.length > 5 ? ' 等' : ''}`,
        filter: 'RESTOCKED', action: 'copy_restocked'
      });
    }
    if (badQtyList.length) {
      alerts.push({
        level: 'error', code: 'BAD_QTY', count: badQtyList.length,
        title: `领用数量异常（≤0）共 ${badQtyList.length} 行`,
        detail: `涉及：${badQtyList.slice(0, 5).join('、')}${badQtyList.length > 5 ? ' 等' : ''}，请双击「领用数量」列修正。`,
        filter: 'ISSUE'
      });
    }
    if (overAllocList.length) {
      alerts.push({
        level: 'error', code: 'OVER_ALLOC', count: overAllocList.length,
        title: `出库数与单号逻辑冲突共 ${overAllocList.length} 行`,
        detail: `系统出库数大于领用数或已填 CK 但出库数为 0：${overAllocList.slice(0, 4).join('、')}${overAllocList.length > 4 ? ' 等' : ''}。`,
        filter: 'ISSUE'
      });
    }
    if (badCodeList.length) {
      alerts.push({
        level: 'error', code: 'BAD_CODE', count: badCodeList.length,
        title: `物料编码含中文疑似填反共 ${badCodeList.length} 行`,
        detail: `涉及：${badCodeList.slice(0, 5).join('、')}${badCodeList.length > 5 ? ' 等' : ''}，请检查编码与名称是否错列。`,
        filter: 'ISSUE'
      });
    }
    if (shortageList.length) {
      alerts.push({
        level: 'error', code: 'SHORTAGE', count: shortageList.length,
        title: `P9 现存量不足预警共 ${shortageList.length} 行`,
        detail: `领用数大于现存量，开系统单易超发/部分出库：${shortageList.slice(0, 5).join('、')}${shortageList.length > 5 ? ' 等' : ''}。`,
        filter: 'ISSUE'
      });
    }
    if (state.pendingCkRows > 0) {
      alerts.push({
        level: 'warn', code: 'PENDING_CK', count: state.pendingCkRows,
        title: `有 ${state.pendingCkRows} 行系统单「待填 CK 单号」`,
        detail: '有现存量已自动记为系统单，开完单请点右侧「✏️ 立即填单号」或拖入《材料出库单》自动回填。',
        filter: 'PENDING_CK', action: 'fill_ck'
      });
    }
    if (state.partialBoxCount > 0) {
      const boxPreview = (state.partialBoxLabels || []).slice(0, 4).join('、') + ((state.partialBoxLabels || []).length > 4 ? ' 等' : '');
      alerts.push({
        level: 'warn', code: 'PARTIAL_BOX', count: state.partialBoxRows || state.partialBoxCount,
        title: `部分出库混合箱共 ${state.partialBoxCount} 个（涉及 ${state.partialBoxRows || 0} 行，已标注「部分出库」）`,
        detail: `同箱内既有在账系统单又有未入库手工单：${boxPreview || '详见筛选结果'}，点击可一键筛选核查。`,
        filter: 'PARTIAL_BOX'
      });
    }
    if (noCodeList.length) {
      alerts.push({
        level: 'warn', code: 'NO_CODE', count: noCodeList.length,
        title: `有 ${noCodeList.length} 行缺少物料编码`,
        detail: `${noCodeList.slice(0, 4).join('、')}${noCodeList.length > 4 ? ' 等' : ''}`,
        filter: 'NO_CODE', action: 'fill_code'
      });
    }
    if (noDateDocs.length) {
      alerts.push({
        level: 'warn', code: 'NO_DATE', count: noDateDocs.length,
        title: `有 ${noDateDocs.length} 份单据缺少领用日期`,
        detail: `涉及文件：${noDateDocs.slice(0, 3).join('、')}${noDateDocs.length > 3 ? ' 等' : ''}，建议补齐日期以便按日排序与补单追踪。`,
        filter: 'ALL'
      });
    }
    return alerts;
  }

  // =========================================================================
  // 4. 多格式文件读取 + 三模板白名单 + 系统材料出库单解析（100% 保留 v4.1 边界规则）
  // =========================================================================
  function decodeTextAuto(arrayBuffer) {
    const bytes = new Uint8Array(arrayBuffer);
    let txt = new TextDecoder('utf-8', { fatal: false }).decode(bytes);
    if ((txt.match(/\uFFFD/g) || []).length >= 3) {
      try { txt = new TextDecoder('gb18030', { fatal: false }).decode(bytes); } catch (_) {}
    }
    return txt;
  }

  function parseCsvText(text) {
    if (text.charCodeAt(0) === 0xfeff) text = text.slice(1);
    const rows = [];
    let row = [], field = '', inQuotes = false;
    const len = text.length;
    for (let i = 0; i < len; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (i + 1 < len && text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else field += ch;
      } else {
        if (ch === '"') inQuotes = true;
        else if (ch === ',') { row.push(cleanStr(field)); field = ''; }
        else if (ch === '\r') {
          if (i + 1 < len && text[i + 1] === '\n') i++;
          row.push(cleanStr(field)); rows.push(row); row = []; field = '';
        } else if (ch === '\n') {
          row.push(cleanStr(field)); rows.push(row); row = []; field = '';
        } else field += ch;
      }
    }
    if (field !== '' || row.length > 0) { row.push(cleanStr(field)); rows.push(row); }
    return rows;
  }

  function parseHtmlOrXmlTableText(text) {
    const trimmed = text.trim();
    const parser = new DOMParser();
    if (/<\s*Workbook\b/i.test(trimmed)) {
      const xmlDoc = parser.parseFromString(trimmed, 'application/xml');
      const wsNodes = Array.from(xmlDoc.getElementsByTagName('*')).filter(n => n.localName === 'Worksheet');
      if (wsNodes.length) {
        return wsNodes.map((ws, idx) => {
          const sheetName = ws.getAttribute('ss:Name') || ws.getAttribute('Name') || `Sheet${idx + 1}`;
          const rowNodes = Array.from(ws.getElementsByTagName('*')).filter(n => n.localName === 'Row');
          const grid = [];
          for (const rn of rowNodes) {
            const cells = Array.from(rn.children).filter(c => c.localName === 'Cell');
            const outRow = [];
            let colIdx = 0;
            for (const cell of cells) {
              const idxAttr = cell.getAttribute('ss:Index') || cell.getAttribute('Index');
              if (idxAttr) colIdx = Math.max(0, parseInt(idxAttr, 10) - 1);
              while (outRow.length < colIdx) outRow.push('');
              const dataNode = Array.from(cell.children).find(c => c.localName === 'Data');
              outRow[colIdx] = cleanStr(dataNode ? dataNode.textContent : cell.textContent);
              colIdx++;
            }
            grid.push(outRow);
          }
          return { sheetName, grid };
        });
      }
    }
    if (/<\s*table\b/i.test(trimmed) || /<\s*tr\b/i.test(trimmed)) {
      const htmlDoc = parser.parseFromString(trimmed, 'text/html');
      const tables = Array.from(htmlDoc.querySelectorAll('table'));
      if (tables.length) {
        return tables.map((tbl, idx) => {
          const grid = [];
          for (const tr of Array.from(tbl.querySelectorAll('tr'))) {
            const row = [];
            for (const td of Array.from(tr.querySelectorAll('th,td'))) {
              const span = Math.max(1, parseInt(td.getAttribute('colspan') || '1', 10) || 1);
              row.push(cleanStr(td.textContent));
              for (let k = 1; k < span; k++) row.push('');
            }
            grid.push(row);
          }
          return { sheetName: tables.length === 1 ? 'Sheet1' : `Table${idx + 1}`, grid };
        });
      }
    }
    return [{ sheetName: 'Sheet1', grid: parseCsvText(trimmed) }];
  }

  async function readTableFile(file) {
    const ext = fileExt(file.name);
    const ab = await file.arrayBuffer();
    if (ext === '.csv') return [{ sheetName: 'CSV', grid: parseCsvText(decodeTextAuto(ab)) }];
    if (ext !== '.xlsx' && ext !== '.xls') throw new Error(`不允许的文件扩展名：${ext || '无扩展名'}`);
    const headText = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(ab.slice(0, 2048))).toLowerCase();
    if (headText.includes('<html') || headText.includes('<table') || headText.includes('<workbook')) {
      return parseHtmlOrXmlTableText(decodeTextAuto(ab));
    }
    if (typeof window.XLSX === 'undefined') throw new Error('SheetJS 解析库尚未加载完成，请稍后重试');
    let wb = null;
    try {
      wb = window.XLSX.read(new Uint8Array(ab), { type: 'array', raw: false, cellDates: false });
    } catch (xlsxErr) {
      if (window.WB && window.WB.Utils && typeof window.WB.Utils.readSpreadsheet === 'function') {
        const parsed = await window.WB.Utils.readSpreadsheet(file);
        if (parsed && Array.isArray(parsed.sheetNames) && parsed.sheetNames.length) {
          return parsed.sheetNames.map(sheetName => ({
            sheetName,
            grid: (parsed.sheets && parsed.sheets[sheetName]) || []
          }));
        }
      }
      throw xlsxErr;
    }
    return wb.SheetNames.map(sheetName => {
      const ws = wb.Sheets[sheetName];
      if (ws && ws['!ref']) {
        const orig = window.XLSX.utils.decode_range(ws['!ref']);
        if ((orig.e.r - orig.s.r) > 8000 || (orig.e.c - orig.s.c) > 100) {
          let minR = Infinity, maxR = -1, minC = Infinity, maxC = -1;
          for (const k of Object.keys(ws)) {
            if (k.charCodeAt(0) === 33) continue;
            const cell = ws[k];
            if (!cell || (cell.v === undefined && cell.w === undefined && cell.f === undefined)) continue;
            const pos = window.XLSX.utils.decode_cell(k);
            if (pos.r < minR) minR = pos.r;
            if (pos.r > maxR) maxR = pos.r;
            if (pos.c < minC) minC = pos.c;
            if (pos.c > maxC) maxC = pos.c;
          }
          if (maxR >= minR && maxC >= minC) {
            ws['!ref'] = window.XLSX.utils.encode_range({ s: { r: minR, c: minC }, e: { r: maxR, c: maxC } });
          }
        }
      }
      const aoa = window.XLSX.utils.sheet_to_json(ws, { header: 1, raw: false, defval: '' });
      return { sheetName, grid: aoa.map(row => row.map(cell => cleanStr(cell))) };
    });
  }

  function isEmptyGrid(grid) { return !grid.length || grid.every(row => row.every(c => c === '')); }
  function gridPreview(grid) {
    const lines = [];
    for (const row of grid) {
      const nonEmpty = row.map(collapseWs).filter(Boolean);
      if (nonEmpty.length > 0) { lines.push(nonEmpty.slice(0, 6).join(' | ')); if (lines.length >= 3) break; }
    }
    return lines.join(' // ').slice(0, 240);
  }
  function getCell(row, idx) { return (idx === undefined || idx === null || idx < 0 || idx >= row.length) ? '' : cleanStr(row[idx]); }

  function isAuxiliaryStaffSheet(grid) {
    const topText = grid.slice(0, 6).map(r => r.join(' ')).join(' ').replace(/\s+/g, '');
    if (!topText) return false;
    const hasStaffHint = topText.includes('维修车间增加人员') || topText.includes('增加人员');
    const hasMaterialCols = topText.includes('物资编码') || topText.includes('存货编码') || topText.includes('领用单') || topText.includes('申报单') || topText.includes('数量');
    return hasStaffHint && !hasMaterialCols;
  }

  function findOst380Headers(grid) {
    const headers = [];
    for (let r = 0; r < grid.length; r++) {
      const row = grid[r], colMap = {};
      for (let c = 0; c < row.length; c++) {
        const txt = collapseWs(row[c]), low = txt.toLowerCase();
        if ((txt.includes('序号') || low.includes('serial')) && colMap.seq === undefined) colMap.seq = c;
        else if ((txt.includes('物资编码') || low.includes('kode bahan')) && colMap.code === undefined) colMap.code = c;
        else if ((txt.includes('物资名称') || low.includes('material nama')) && colMap.name === undefined) colMap.name = c;
        else if ((txt.includes('规格型号') || low.includes('spesifikasi')) && colMap.spec === undefined) colMap.spec = c;
        else if ((txt.includes('单位') || low.includes('unit')) && colMap.unit === undefined) colMap.unit = c;
        else if ((txt === '数量' || txt.includes('数量')) && colMap.qty === undefined) colMap.qty = c;
        else if ((txt.includes('用途') || low.includes('menggunakan')) && colMap.purpose === undefined) colMap.purpose = c;
        else if ((txt.includes('是否在账') || low.includes('akun')) && colMap.in_account === undefined) colMap.in_account = c;
        else if ((txt.includes('备注') || low.includes('komentar')) && colMap.remark === undefined) colMap.remark = c;
      }
      if (colMap.seq !== undefined && colMap.code !== undefined && colMap.name !== undefined && colMap.qty !== undefined) {
        headers.push({ rowIdx: r, colMap });
      }
    }
    return headers;
  }

  function findOst150Header(grid) {
    for (let r = 0; r < Math.min(15, grid.length); r++) {
      const row = grid[r], colMap = {};
      for (let c = 0; c < row.length; c++) {
        const txt = collapseWs(row[c]);
        if (txt === '序号' && colMap.seq === undefined) colMap.seq = c;
        else if (txt.includes('领料人') && colMap.requester === undefined) colMap.requester = c;
        else if (txt.includes('存货编码') && colMap.code === undefined) colMap.code = c;
        else if (txt.includes('存货名称') && colMap.name === undefined) colMap.name = c;
        else if ((txt.includes('唛头') || txt.includes('箱号')) && colMap.box_mark === undefined) colMap.box_mark = c;
        else if (txt.includes('规格型号') && colMap.spec === undefined) colMap.spec = c;
        else if ((txt.includes('计量单位') || txt === '单位') && colMap.unit === undefined) colMap.unit = c;
        else if ((txt.includes('申请领用数量') || txt.includes('领用数量') || txt === '数量') && colMap.qty === undefined) colMap.qty = c;
        else if (txt.includes('用途') && colMap.purpose === undefined) colMap.purpose = c;
      }
      if (colMap.seq !== undefined && colMap.requester !== undefined && colMap.code !== undefined && colMap.name !== undefined && colMap.qty !== undefined) {
        return { rowIdx: r, colMap };
      }
    }
    return null;
  }

  function findManualBorrowHeaders(grid) {
    const headers = [];
    for (let r = 0; r < grid.length; r++) {
      const row = grid[r], colMap = {};
      for (let c = 0; c < row.length; c++) {
        const txt = collapseWs(row[c]), low = txt.toLowerCase();
        if ((txt.includes('序号') || low.includes('serial')) && colMap.seq === undefined) colMap.seq = c;
        else if ((txt.includes('存货编码') || low.includes('material coding')) && colMap.code1 === undefined) colMap.code1 = c;
        else if (txt === '编码' && colMap.code2 === undefined) colMap.code2 = c;
        else if ((txt.includes('存货名称') || low.includes('nama barang')) && colMap.name === undefined) colMap.name = c;
        else if ((txt.includes('规格型号') || low.includes('model')) && colMap.spec === undefined) colMap.spec = c;
        else if ((txt.includes('单位') || low.includes('satuan')) && colMap.unit === undefined) colMap.unit = c;
        else if ((txt.includes('数量') || low.includes('jumlah')) && colMap.qty === undefined) colMap.qty = c;
        else if (txt.includes('存货位置') && colMap.location === undefined) colMap.location = c;
        else if (txt.includes('备注') && colMap.remark === undefined) colMap.remark = c;
      }
      if (colMap.seq !== undefined && colMap.name !== undefined && colMap.qty !== undefined && (colMap.code1 !== undefined || colMap.code2 !== undefined)) {
        headers.push({ rowIdx: r, colMap });
      }
    }
    return headers;
  }

  function detectTemplateStrict(grid) {
    const titleText = grid.slice(0, 4).map(r => r.join(' ')).join('\n');
    const titleCompact = titleText.replace(/\s+/g, '');
    const titleUpper = titleCompact.toUpperCase();
    if (titleCompact.includes('材料出库单') && (titleCompact.includes('出库单号') || grid.slice(0, 6).map(r => r.join('')).join('').includes('出库单号'))) {
      return { tmpl: null, reason: '检测到《材料出库单》系统导出表，已自动按系统出库单处理' };
    }
    if (titleCompact.includes('出库单号') && titleCompact.includes('明细行数') && !titleCompact.includes('材料编码')) {
      return { tmpl: null, reason: '检测到《系统出库单索引表》，不属于领料单格式' };
    }
    const hasEquipBorrowTitle =
      titleCompact.includes('设备（物资）领用单') ||
      titleCompact.includes('设备(物资)领用单') ||
      (titleUpper.includes('OST380') && (titleCompact.includes('领用单') || titleUpper.includes('BORROWLIST')));
    if (hasEquipBorrowTitle) {
      if (!findOst380Headers(grid).length) return { tmpl: null, reason: '标题符合《设备（物资）领用单》，但未找到合法表头' };
      return { tmpl: 'OST380', reason: '' };
    }
    const hasManualBorrowTitle =
      titleCompact.includes('物资领用单') &&
      (titleUpper.includes('BORROWLIST') || titleUpper.includes('EQUIPMENT') || titleUpper.includes('BORROWIN'));
    if (hasManualBorrowTitle) {
      if (!findManualBorrowHeaders(grid).length) return { tmpl: null, reason: '标题符合《物资领用单（手工单）》，但未找到合法表头' };
      return { tmpl: 'MANUAL_BORROW', reason: '' };
    }
    const hasOst150Title =
      titleCompact.includes('物资领料申报单') ||
      titleCompact.includes('领料申报单') ||
      (/OST1[X×*]150/.test(titleUpper) && titleCompact.includes('申报'));
    if (hasOst150Title) {
      if (!findOst150Header(grid)) return { tmpl: null, reason: '标题符合《OST1x150物资领料申报单》，但未找到合法表头' };
      return { tmpl: 'OST150', reason: '' };
    }
    return { tmpl: null, reason: '未知表格格式：既非【设备(物资)领用单】、【OST1x150申报单】，也非【物资领用单（手工单）】' };
  }

  function parseOst380Sheet(grid, sourceFile, sheetName) {
    const headers = findOst380Headers(grid);
    const firstHeaderRow = headers[0].rowIdx;
    let reqNo = '', department = '', reqDate = '';
    for (let r = 0; r < Math.min(firstHeaderRow, grid.length); r++) {
      const row = grid[r];
      for (let c = 0; c < row.length; c++) {
        const cell = row[c];
        if (!cell) continue;
        if (!reqNo) {
          const mNo = cell.match(/(?:编号\s*\/?\s*NO|NO)\s*[:：]\s*([A-Za-z0-9\-_]+)/i);
          if (mNo) reqNo = mNo[1].trim();
        }
        if (!department && (cell.includes('领用单位') || cell.toLowerCase().includes('borrowing unit'))) {
          const mDept = cell.match(/(?:领用单位|Borrowing\s*unit)\s*[:：]\s*(.+)$/i);
          if (mDept && cleanStr(mDept[1])) department = collapseWs(mDept[1]);
          else {
            for (let k = c + 1; k < row.length; k++) {
              const nt = collapseWs(row[k]);
              if (nt && !nt.includes('日期') && !nt.toLowerCase().includes('date')) { department = nt; break; }
            }
          }
        }
        if (!reqDate && (cell.includes('日期') || cell.toLowerCase().includes('date'))) {
          const d = parseDateStr(cell);
          if (d) reqDate = d;
          else {
            for (let k = c + 1; k < row.length; k++) {
              const d2 = parseDateStr(row[k]);
              if (d2) { reqDate = d2; break; }
            }
          }
        }
      }
    }

    let requester = '';
    const signLabels = ['开单员', '领料人', '领料单位负责人', '仓管员', '仓储主管'];
    for (let r = 0; r < grid.length && !requester; r++) {
      const row = grid[r];
      for (let c = 0; c < row.length; c++) {
        const cell = row[c];
        if (cell.includes('领料人') && !cell.includes('领料单位负责人')) {
          const mReq = cell.match(/领料人\s*[:：]\s*(.+)$/);
          if (mReq && cleanStr(mReq[1])) {
            const cand = collapseWs(mReq[1]);
            if (!signLabels.some(lbl => cand.includes(lbl))) requester = cand;
          }
          if (!requester && c + 1 < row.length) {
            const nxt = collapseWs(row[c + 1]);
            if (nxt && !signLabels.some(lbl => nxt.includes(lbl))) requester = nxt;
          }
          if (!requester && r + 1 < grid.length) {
            const below = getCell(grid[r + 1], c);
            if (below && !signLabels.some(lbl => below.includes(lbl)) && !below.includes('附箱件清单')) requester = collapseWs(below);
          }
          break;
        }
      }
    }
    if (!requester) requester = '未填';

    let attachMarkerRow = -1;
    for (let r = 0; r < grid.length; r++) {
      const joined = grid[r].join('');
      if (joined.includes('附箱件清单') || joined.includes('箱件清单')) { attachMarkerRow = r; break; }
    }

    const finalReqNo = reqNo || (sheetName === 'CSV' ? fileStem(sourceFile) : `${fileStem(sourceFile)}-${sheetName}`);
    const titleUpperCheck = grid.slice(0, 3).map(r => r.join('')).join('').toUpperCase();
    const docTypeLabel = titleUpperCheck.includes('OST150') ? 'OST150设备领用单' : 'OST380领用单';
    const finalDept = department || (titleUpperCheck.includes('OST150') ? 'OST电厂1X150' : 'OST4×380电厂');
    let swappedUnitQtyCount = 0;

    function extractBlock(startRow, endRow, colMap) {
      const list = [];
      for (let r = startRow; r < endRow; r++) {
        const row = grid[r];
        const joined = row.join('');
        if (!joined) continue;
        if (joined.includes('以下空白') || joined.includes('开单员') || joined.includes('仓储主管') || joined.includes('附箱件清单')) break;
        const seq = getCell(row, colMap.seq);
        const code = normalizeCode(getCell(row, colMap.code));
        const name = collapseWs(getCell(row, colMap.name));
        const spec = collapseWs(getCell(row, colMap.spec));
        let unit = collapseWs(getCell(row, colMap.unit));
        const qtyRawStr = collapseWs(getCell(row, colMap.qty));
        let qty = parseNumber(qtyRawStr);
        const purpose = collapseWs(getCell(row, colMap.purpose));
        const inAccount = collapseWs(getCell(row, colMap.in_account));
        const boxMark = collapseWs(getCell(row, colMap.remark));
        if (!name && !code) continue;
        if (qty === null) {
          const altQty = parseNumber(unit);
          if (altQty !== null && qtyRawStr && !/\d/.test(qtyRawStr)) {
            qty = altQty; unit = qtyRawStr; swappedUnitQtyCount++;
          }
        }
        if (qty === null) continue;
        const hasStockHint = inAccount === '有';
        list.push({
          uid: makeUid(), seq, materialCode: code, materialName: name, spec, unit, qty,
          purpose, boxMark, normBox: normalizeBoxMark(boxMark),
          hasStockOnScreen: hasStockHint,
          allocated: hasStockHint ? qty : 0,
          ckNos: [],
          sysDates: [],
          requester,
          manualOverride: false
        });
      }
      return list;
    }

    const mainHdr = headers[0];
    let attachHdr = null;
    if (headers.length >= 2) {
      for (let i = 1; i < headers.length; i++) {
        if (attachMarkerRow < 0 || headers[i].rowIdx >= attachMarkerRow) { attachHdr = headers[i]; break; }
      }
    }
    const mainEnd = attachMarkerRow >= 0 ? attachMarkerRow : (attachHdr ? attachHdr.rowIdx : grid.length);
    const mainItems = extractBlock(mainHdr.rowIdx + 1, mainEnd, mainHdr.colMap);
    const attachItems = attachHdr ? extractBlock(attachHdr.rowIdx + 1, grid.length, attachHdr.colMap) : [];
    const finalItems = attachItems.length > 0 ? attachItems : mainItems;
    let ignoredNotes = attachItems.length > 0 ? `已按附箱件清单展开（忽略上方箱件汇总${mainItems.length}箱）` : '';
    if (swappedUnitQtyCount > 0) {
      ignoredNotes = ignoredNotes
        ? `${ignoredNotes}；自动修正单位与数量列填反(${swappedUnitQtyCount}行)`
        : `自动修正单位与数量列填反(${swappedUnitQtyCount}行)`;
    }

    return [{
      id: makeDocId(sourceFile, sheetName, finalReqNo),
      sourceFile, sheetName, docType: docTypeLabel, reqNo: finalReqNo, reqDate,
      department: finalDept, requesters: requester, ignoredNotes,
      sourceKind: 'batch_import', addedAt: Date.now(), items: finalItems
    }];
  }

  function parseOst150Sheet(grid, sourceFile, sheetName) {
    const hdr = findOst150Header(grid);
    const { rowIdx: headerRow, colMap } = hdr;
    let department = '', reqDate = '';
    for (let r = 0; r < Math.min(headerRow, grid.length); r++) {
      const row = grid[r];
      for (let c = 0; c < row.length; c++) {
        const cell = row[c];
        if (!cell) continue;
        if (!department && cell.includes('领料部门')) {
          const mDept = cell.match(/领料部门\s*[:：]\s*([^\s\r\n]+)/);
          if (mDept) department = collapseWs(mDept[1]);
          else {
            for (let k = c + 1; k < row.length; k++) {
              const nt = collapseWs(row[k]);
              if (nt && !nt.includes('日期')) { department = nt; break; }
            }
          }
        }
        if (!reqDate && cell.includes('日期')) {
          const mDt = cell.match(/日期\s*[:：]\s*([^\r\n]+)/);
          if (mDt) { const d = parseDateStr(mDt[1]); if (d) reqDate = d; }
          if (!reqDate) {
            for (let k = c + 1; k < row.length; k++) {
              const d2 = parseDateStr(row[k]);
              if (d2) { reqDate = d2; break; }
            }
          }
        }
      }
    }
    const sheetTag = sheetName === 'CSV' ? '' : `-${sheetName}`;
    const reqNoDoc = reqDate ? `OST150-${reqDate.replace(/-/g, '')}-${fileStem(sourceFile)}${sheetTag}` : `${fileStem(sourceFile)}${sheetTag}`;
    const finalDept = department || 'OST1x150电厂';
    const items = [], requestersSeen = [];
    let lastRequester = '', ignoredExtra = 0;

    for (let r = headerRow + 1; r < grid.length; r++) {
      const row = grid[r];
      if (row.every(c => c === '')) continue;
      const seq = getCell(row, colMap.seq);
      let reqPerson = collapseWs(getCell(row, colMap.requester));
      const code = normalizeCode(getCell(row, colMap.code));
      const name = collapseWs(getCell(row, colMap.name));
      const boxMark = collapseWs(getCell(row, colMap.box_mark));
      const spec = collapseWs(getCell(row, colMap.spec));
      const unit = collapseWs(getCell(row, colMap.unit));
      const qty = parseNumber(getCell(row, colMap.qty));
      const purpose = collapseWs(getCell(row, colMap.purpose));
      if (row.join('').includes('以下空白')) break;
      if (!seq && (code === '序号' || name.includes('增加人员') || name.includes('人员')) && qty === null) {
        ignoredExtra += grid.length - r; break;
      }
      if ((!code && !name) || qty === null) { ignoredExtra++; continue; }
      if (reqPerson) lastRequester = reqPerson;
      else if (lastRequester) reqPerson = lastRequester;
      if (reqPerson && !requestersSeen.includes(reqPerson)) requestersSeen.push(reqPerson);
      items.push({
        uid: makeUid(), seq, materialCode: code, materialName: name, spec, unit, qty,
        purpose, boxMark, normBox: normalizeBoxMark(boxMark),
        hasStockOnScreen: false, allocated: 0, ckNos: [], sysDates: [],
        requester: reqPerson || '未填', manualOverride: false
      });
    }
    return [{
      id: makeDocId(sourceFile, sheetName, reqNoDoc),
      sourceFile, sheetName, docType: 'OST150领料申报单', reqNo: reqNoDoc, reqDate,
      department: finalDept, requesters: requestersSeen.length ? requestersSeen.join('、') : '未填',
      ignoredNotes: ignoredExtra > 0 ? `已过滤底部无关杂行${ignoredExtra}行` : '',
      sourceKind: 'batch_import', addedAt: Date.now(), items
    }];
  }

  function parseManualBorrowSheet(grid, sourceFile, sheetName) {
    const headers = findManualBorrowHeaders(grid);
    const docs = [], seenSignatures = new Map();
    for (let b = 0; b < headers.length; b++) {
      const hRow = headers[b].rowIdx, colMap = headers[b].colMap;
      const prevEnd = b > 0 ? headers[b - 1].rowIdx + 1 : 0;
      const nextHeaderRow = b + 1 < headers.length ? headers[b + 1].rowIdx : grid.length;
      let department = '', reqDate = '';
      for (let r = Math.max(prevEnd, hRow - 3); r < hRow; r++) {
        const row = grid[r];
        for (let c = 0; c < row.length; c++) {
          const cell = row[c];
          if (!cell) continue;
          if (!department && (cell.includes('领料部门') || cell.toLowerCase().includes('borrowin'))) {
            const mDept = cell.match(/(?:领料部门|Borrowin[g]?)\s*[^:：]*[:：]\s*(.+?)(?=\s*日期|\s*Date|$)/i);
            if (mDept && cleanStr(mDept[1])) department = collapseWs(mDept[1]);
            else {
              for (let k = c + 1; k < row.length; k++) {
                const nt = collapseWs(row[k]);
                if (nt && !nt.includes('日期') && !nt.toLowerCase().includes('date')) { department = nt; break; }
              }
            }
          }
          if (!reqDate && (cell.includes('日期') || cell.toLowerCase().includes('date'))) {
            const mDt = cell.match(/(?:日期|Date)\s*[^:：]*[:：]\s*([^\r\n]+)/i);
            if (mDt) { const d = parseDateStr(mDt[1]); if (d) reqDate = d; }
            if (!reqDate) {
              for (let k = c + 1; k < row.length; k++) {
                const d2 = parseDateStr(row[k]);
                if (d2) { reqDate = d2; break; }
              }
            }
          }
        }
      }
      const rawItems = [];
      let requester = '', stopRow = nextHeaderRow;
      for (let r = hRow + 1; r < nextHeaderRow; r++) {
        const row = grid[r], joined = row.join('');
        if (!joined) continue;
        if (joined.includes('物资领用单') || joined.includes('※备注') || joined.includes('以下空白') || joined.includes('仓库员') || joined.includes('仓储领导')) {
          stopRow = r; break;
        }
        const seq = getCell(row, colMap.seq);
        const code1 = normalizeCode(getCell(row, colMap.code1));
        const code2 = normalizeCode(getCell(row, colMap.code2));
        const name = collapseWs(getCell(row, colMap.name));
        const spec = collapseWs(getCell(row, colMap.spec));
        const unit = collapseWs(getCell(row, colMap.unit));
        const qty = parseNumber(getCell(row, colMap.qty));
        const remark = collapseWs(getCell(row, colMap.remark));
        if (!name || qty === null) continue;
        rawItems.push({ seq, finalCode: code2 || code1, name, spec, unit, qty, remark });
      }
      const signLabels = ['仓库员', '领料人', '仓储领导', '仓管员'];
      for (let r = stopRow; r < Math.min(nextHeaderRow, stopRow + 8) && !requester; r++) {
        const row = grid[r];
        for (let c = 0; c < row.length; c++) {
          const cell = row[c];
          if (cell.includes('领料人')) {
            const mReq = cell.match(/领料人\s*[:：]\s*([^\s]+)/);
            if (mReq && !signLabels.some(lbl => mReq[1].includes(lbl))) { requester = collapseWs(mReq[1]); break; }
          }
        }
      }
      if (!requester) requester = '未填';
      if (!rawItems.length) continue;
      const sig = `${department}|${reqDate}|` + rawItems.map(x => `${x.finalCode}|${x.name}|${x.spec}|${fmtNum(x.qty)}|${x.remark}`).join(';');
      if (seenSignatures.has(sig)) {
        const prevDoc = docs[seenSignatures.get(sig)];
        prevDoc.ignoredNotes = prevDoc.ignoredNotes ? prevDoc.ignoredNotes + '；已自动去重打印副联' : '已自动去重打印副联';
        continue;
      }
      const sheetTag = sheetName === 'CSV' ? '' : `-${sheetName}`;
      const blockTag = docs.length > 0 ? `-单${docs.length + 1}` : '';
      const reqNoDoc = reqDate
        ? `手工单-${reqDate.replace(/-/g, '')}-${fileStem(sourceFile)}${sheetTag}${blockTag}`
        : `手工单-${fileStem(sourceFile)}${sheetTag}${blockTag}`;
      seenSignatures.set(sig, docs.length);
      docs.push({
        id: makeDocId(sourceFile, sheetName, reqNoDoc),
        sourceFile, sheetName, docType: '物资领用单(手工单)', reqNo: reqNoDoc, reqDate,
        department: department || '未填部门', requesters: requester, ignoredNotes: '',
        sourceKind: 'batch_import', addedAt: Date.now(),
        items: rawItems.map(x => ({
          uid: makeUid(), seq: x.seq, materialCode: x.finalCode, materialName: x.name,
          spec: x.spec, unit: x.unit, qty: x.qty, purpose: x.remark,
          boxMark: x.remark, normBox: normalizeBoxMark(x.remark),
          hasStockOnScreen: false, allocated: 0, ckNos: [], sysDates: [],
          requester, manualOverride: false
        }))
      });
    }
    return docs;
  }

  function parseSystemOutGrid(grid) {
    let headerIdx = -1, colMap = {};
    for (let r = 0; r < Math.min(20, grid.length); r++) {
      const row = grid[r], cmap = {};
      for (let c = 0; c < row.length; c++) {
        const t = cleanStr(row[c]).replace(/\s+/g, '');
        if (!t) continue;
        if (['出库单号', '单据号', '出库单编号', '出库编号'].includes(t) && cmap.ck_no === undefined) cmap.ck_no = c;
        else if (['出库日期', '单据日期', '出库时间', '日期'].includes(t) && cmap.ck_date === undefined) cmap.ck_date = c;
        else if (t === '仓库' && cmap.warehouse === undefined) cmap.warehouse = c;
        else if (['出库类别', '发料类别'].includes(t) && cmap.out_category === undefined) cmap.out_category = c;
        else if (['部门', '领料部门', '领用部门', '部门名称'].includes(t) && cmap.department === undefined) cmap.department = c;
        else if (['材料编码', '存货编码', '物料编码', '物资编码'].includes(t) && cmap.material_code === undefined) cmap.material_code = c;
        else if (['材料名称', '存货名称', '物料名称', '物资名称'].includes(t) && cmap.material_name === undefined) cmap.material_name = c;
        else if (['主计量单位', '计量单位', '单位'].includes(t) && cmap.unit === undefined) cmap.unit = c;
        else if (['数量', '实发数量', '出库数量', '主数量', '发料数量'].includes(t) && cmap.qty === undefined) cmap.qty = c;
        else if (['备注', '表头备注'].includes(t) && cmap.header_remark === undefined) cmap.header_remark = c;
        else if (['表体备注', '行备注'].includes(t) && cmap.body_remark === undefined) cmap.body_remark = c;
        else if (t === '审核人' && cmap.auditor === undefined) cmap.auditor = c;
      }
      const ok = cmap.ck_no !== undefined && cmap.material_code !== undefined && cmap.qty !== undefined &&
        (cleanStr(row[cmap.ck_no]).includes('出库') || cmap.out_category !== undefined || cmap.warehouse !== undefined || (cmap.ck_date !== undefined && cleanStr(row[cmap.ck_date]).includes('出库')));
      if (ok) { headerIdx = r; colMap = cmap; break; }
    }
    if (headerIdx < 0) return [];
    const rows = [];
    let lastCkNo = '', lastCkDate = '', lastDept = '', lastHeaderRemark = '';
    for (let r = headerIdx + 1; r < grid.length; r++) {
      const row = grid[r];
      const rawCkNo = collapseWs(getCell(row, colMap.ck_no));
      const code = normalizeCode(getCell(row, colMap.material_code));
      const matName = collapseWs(getCell(row, colMap.material_name));
      const qty = parseNumber(getCell(row, colMap.qty));
      if (rawCkNo === '合计' || rawCkNo === '总计' || code === '合计' || code === '总计') continue;
      if (!code || qty === null) continue;
      let ckNo = rawCkNo.toUpperCase();
      let ckDate = parseDateStr(getCell(row, colMap.ck_date));
      let dept = shortenDepartment(getCell(row, colMap.department));
      let headerRemark = collapseWs(getCell(row, colMap.header_remark));
      if (ckNo) { lastCkNo = ckNo; lastCkDate = ckDate; lastDept = dept; lastHeaderRemark = headerRemark; }
      else if (lastCkNo && matName) {
        ckNo = lastCkNo;
        if (!ckDate) ckDate = lastCkDate;
        if (!dept) dept = lastDept;
        if (!headerRemark) headerRemark = lastHeaderRemark;
      } else continue;
      const bodyRemark = collapseWs(getCell(row, colMap.body_remark));
      rows.push({
        ckNo, ckDate, department: dept, materialCode: code, materialName: matName,
        qty, headerRemark, bodyRemark,
        requester: extractRequesterFromSysRemark(headerRemark),
        normBox: normalizeBoxMark(bodyRemark) || normalizeBoxMark(headerRemark)
      });
    }
    return rows;
  }

  // =========================================================================
  // 5. 核心增量更新引擎：导入《材料出库单》自动回填待填单号 & 补单升级手工单（幂等防重扣！）
  // =========================================================================
  function applySystemOutboundToLedger(sysRows) {
    if (!sysRows || !sysRows.length) {
      return { filledPending: 0, upgradedManual: 0, partialFilled: 0, skippedSys: 0 };
    }

    // 1) 构建可用正数池，并先扣除总账中已经填好/匹配过的 (ckNo + materialCode) 数量，防止重复导入月度累计表时误二次消耗！
    const sysRemaining = sysRows.map(r => (r.qty > 0 ? r.qty : 0));
    const alreadyUsedByCkCode = new Map(); // `${ckNo}::${code}` -> qty
    for (const doc of state.docs) {
      for (const it of (doc.items || [])) {
        const cks = (it.ckNos || []).filter(Boolean);
        if (!cks.length || !it.materialCode || (Number(it.allocated) || 0) <= 0) continue;
        // 若一条明细已记了某 CK 号，按该 CK 号扣除对应数量
        const perCkQty = (Number(it.allocated) || 0) / cks.length;
        for (const ck of cks) {
          const k1 = `${ck.toUpperCase()}::${it.materialCode}`;
          alreadyUsedByCkCode.set(k1, (alreadyUsedByCkCode.get(k1) || 0) + perCkQty);
          const nz = stripLeadingZerosIfNumeric(it.materialCode);
          if (nz) {
            const k2 = `${ck.toUpperCase()}::NZ::${nz}`;
            alreadyUsedByCkCode.set(k2, (alreadyUsedByCkCode.get(k2) || 0) + perCkQty);
          }
        }
      }
    }
    sysRows.forEach((sr, i) => {
      if (sysRemaining[i] <= 0) return;
      const k1 = `${sr.ckNo.toUpperCase()}::${sr.materialCode}`;
      let used = alreadyUsedByCkCode.get(k1) || 0;
      if (used > 0) {
        const dec = Math.min(sysRemaining[i], used);
        sysRemaining[i] -= dec;
        alreadyUsedByCkCode.set(k1, used - dec);
      } else {
        const nz = stripLeadingZerosIfNumeric(sr.materialCode);
        if (nz) {
          const k2 = `${sr.ckNo.toUpperCase()}::NZ::${nz}`;
          used = alreadyUsedByCkCode.get(k2) || 0;
          if (used > 0) {
            const dec = Math.min(sysRemaining[i], used);
            sysRemaining[i] -= dec;
            alreadyUsedByCkCode.set(k2, used - dec);
          }
        }
      }
    });

    const byCode = new Map();
    const byCodeNoZero = new Map();
    sysRows.forEach((r, i) => {
      if (sysRemaining[i] > 1e-9 && r.materialCode) {
        if (!byCode.has(r.materialCode)) byCode.set(r.materialCode, []);
        byCode.get(r.materialCode).push(i);
        const nz = stripLeadingZerosIfNumeric(r.materialCode);
        if (nz) {
          if (!byCodeNoZero.has(nz)) byCodeNoZero.set(nz, []);
          byCodeNoZero.get(nz).push(i);
        }
      }
    });

    function pickCandidates(reqDate, normBox, code, needQty) {
      let rawPool = code ? (byCode.get(code) || []) : [];
      if (!rawPool.length && code) {
        const nz = stripLeadingZerosIfNumeric(code);
        if (nz) rawPool = byCodeNoZero.get(nz) || [];
      }
      const pool = rawPool.filter(sIdx => sysRemaining[sIdx] > 1e-9);
      pool.sort((a, b) => {
        const score = sIdx => {
          const sr = sysRows[sIdx];
          const boxMatch = normBox && sr.normBox && (normBox === sr.normBox || normBox.includes(sr.normBox) || sr.normBox.includes(normBox));
          const boxRank = boxMatch ? 0 : 1;
          const diff = dateDiffDays(reqDate, sr.ckDate);
          const dateRank = diff !== null ? (diff >= -3 ? Math.abs(diff) : 10000 + Math.abs(diff)) : 5000;
          const qtyRank = Math.abs(sysRemaining[sIdx] - needQty) < 1e-6 ? 0 : 1;
          return [boxRank, dateRank, qtyRank];
        };
        const sa = score(a), sb = score(b);
        if (sa[0] !== sb[0]) return sa[0] - sb[0];
        if (sa[1] !== sb[1]) return sa[1] - sb[1];
        return sa[2] - sb[2];
      });
      return pool;
    }

    // 按单据日期升序处理，确保早单优先匹配早出库
    const sortedDocs = [...state.docs].sort((a, b) => (a.reqDate || '9999-99-99').localeCompare(b.reqDate || '9999-99-99'));
    let filledPending = 0, upgradedManual = 0, partialFilled = 0;

    // Pass 1：优先为「有现存量但待填单号（allocated > 0 && ckNos.length === 0）」的系统单行自动回填 CK 单号
    for (const doc of sortedDocs) {
      for (const it of (doc.items || [])) {
        if (isAccessoryItem(it) || !it.materialCode) continue;
        const cks = it.ckNos || [];
        const qty = Number(it.qty) || 0;
        if ((Number(it.allocated) || 0) > 1e-9 && cks.length === 0) {
          const pool = pickCandidates(doc.reqDate, it.normBox || normalizeBoxMark(it.boxMark), it.materialCode, qty);
          let need = qty, got = 0;
          const newCks = [], newDates = [], newReqs = [];
          for (const sIdx of pool) {
            if (need <= 1e-9) break;
            const take = Math.min(need, sysRemaining[sIdx]);
            if (take > 1e-9) {
              sysRemaining[sIdx] -= take;
              got += take;
              need -= take;
              const sr = sysRows[sIdx];
              if (!newCks.includes(sr.ckNo)) newCks.push(sr.ckNo);
              if (sr.ckDate && !newDates.includes(sr.ckDate)) newDates.push(sr.ckDate);
              if (sr.requester && sr.requester !== '未填' && !newReqs.includes(sr.requester)) newReqs.push(sr.requester);
            }
          }
          if (got > 1e-9) {
            it.ckNos = newCks;
            it.sysDates = newDates.sort();
            it.allocated = got;
            if ((!it.requester || it.requester === '未填') && newReqs.length) it.requester = newReqs.join('、');
            filledPending++;
          }
        }
      }
    }

    // Pass 2：为「手工单 / 部分出库（qty - allocated > 0）」自动补单，写入新 CK 单号与补单日期
    for (const doc of sortedDocs) {
      for (const it of (doc.items || [])) {
        if (isAccessoryItem(it) || !it.materialCode) continue;
        const qty = Number(it.qty) || 0;
        const prevAlloc = Number(it.allocated) || 0;
        const unissued = Math.max(0, qty - prevAlloc);
        if (unissued <= 1e-6) continue;
        const pool = pickCandidates(doc.reqDate, it.normBox || normalizeBoxMark(it.boxMark), it.materialCode, unissued);
        let need = unissued, got = 0;
        const cks = Array.isArray(it.ckNos) ? [...it.ckNos] : [];
        const dates = Array.isArray(it.sysDates) ? [...it.sysDates] : [];
        const newReqs = [];
        for (const sIdx of pool) {
          if (need <= 1e-9) break;
          const take = Math.min(need, sysRemaining[sIdx]);
          if (take > 1e-9) {
            sysRemaining[sIdx] -= take;
            got += take;
            need -= take;
            const sr = sysRows[sIdx];
            if (!cks.includes(sr.ckNo)) cks.push(sr.ckNo);
            if (sr.ckDate && !dates.includes(sr.ckDate)) dates.push(sr.ckDate);
            if (sr.requester && sr.requester !== '未填' && !newReqs.includes(sr.requester)) newReqs.push(sr.requester);
          }
        }
        if (got > 1e-9) {
          it.allocated = Math.min(qty, prevAlloc + got);
          it.ckNos = cks;
          it.sysDates = dates.sort();
          if ((!it.requester || it.requester === '未填') && newReqs.length) it.requester = newReqs.join('、');
          if (prevAlloc <= 1e-9 && it.allocated >= qty - 1e-6) upgradedManual++;
          else if (it.allocated >= qty - 1e-6) upgradedManual++;
          else partialFilled++;
        }
      }
    }

    let skippedSys = 0;
    sysRows.forEach((sr, i) => { if (sr.qty > 0 && sysRemaining[i] > 1e-9) skippedSys++; });
    rebuildViews();
    persistLedger();
    return { filledPending, upgradedManual, partialFilled, skippedSys };
  }

  // =========================================================================
  // 6. 与 P9 筛选无缝联动：将 P9 核对结果记入永久总账 + 填单号弹窗
  // =========================================================================
  function upsertDocument(newDoc, opts = {}) {
    const existingIdx = state.docs.findIndex(d => d.id === newDoc.id);
    if (existingIdx < 0) {
      state.docs.push(newDoc);
      rebuildViews();
      persistLedger();
      return { action: 'added', doc: newDoc, upgradedCnt: 0, downgradedCnt: 0 };
    }
    // 已存在同文件同单号：智能合并保留已填 CK 单号、已补单记录与手改字段
    const oldDoc = state.docs[existingIdx];
    const oldBySig = new Map();
    for (const oi of (oldDoc.items || [])) {
      const k = `${oi.seq}|${oi.materialCode}|${oi.materialName}`;
      oldBySig.set(k, oi);
    }
    let upgradedCnt = 0;
    let downgradedCnt = 0;
    const mergedItems = (newDoc.items || []).map(ni => {
      const k = `${ni.seq}|${ni.materialCode}|${ni.materialName}`;
      const prev = oldBySig.get(k);
      if (!prev) return ni;
      const prevCks = (prev.ckNos || []).filter(Boolean);
      const newCks = (ni.ckNos || []).filter(Boolean);
      const mergedCks = newCks.length ? [...new Set([...prevCks, ...newCks])] : prevCks;
      const mergedDates = (ni.sysDates && ni.sysDates.length) ? [...new Set([...(prev.sysDates || []), ...ni.sysDates])].sort() : (prev.sysDates || []);

      // 若之前未填单号且未被用户手改过，允许按最新现存量实时升级或回退待填单号状态
      let mergedAlloc;
      if (opts.liveStockSync && !prevCks.length && !prev.manualOverride) {
        mergedAlloc = Number(ni.allocated) || 0;
        const prevAlloc = Number(prev.allocated) || 0;
        if (prevAlloc <= 1e-9 && mergedAlloc > 1e-9) upgradedCnt++;
        else if (prevAlloc > 1e-9 && mergedAlloc <= 1e-9) downgradedCnt++;
      } else {
        mergedAlloc = Math.max(Number(prev.allocated) || 0, Number(ni.allocated) || 0);
      }

      return {
        ...ni,
        uid: prev.uid || ni.uid,
        itemKind: ni.manualOverride ? (ni.itemKind || '') : (prev.itemKind || ni.itemKind || ''),
        statusTag: ni.manualOverride ? (ni.statusTag || '') : (prev.statusTag || ni.statusTag || ''),
        allocated: Math.min(ni.qty, mergedAlloc),
        ckNos: mergedCks,
        sysDates: mergedAlloc > 1e-9 ? mergedDates : [],
        requester: (prev.manualOverride && prev.requester && prev.requester !== '未填')
          ? prev.requester
          : ((ni.requester && ni.requester !== '未填') ? ni.requester : prev.requester),
        departmentOverride: prev.departmentOverride || ni.departmentOverride || '',
        customRemark: ni.manualOverride ? (ni.customRemark || prev.customRemark || '') : (prev.customRemark !== undefined ? prev.customRemark : (ni.customRemark || '')),
        customIssue: prev.customIssue !== undefined ? prev.customIssue : (ni.customIssue || ''),
        manualOverride: prev.manualOverride || ni.manualOverride
      };
    });
    const updated = {
      ...oldDoc,
      reqDate: newDoc.reqDate || oldDoc.reqDate,
      department: newDoc.department || oldDoc.department,
      requesters: (newDoc.requesters && newDoc.requesters !== '未填') ? newDoc.requesters : oldDoc.requesters,
      items: mergedItems,
      addedAt: Date.now()
    };
    state.docs[existingIdx] = updated;
    rebuildViews();
    persistLedger();
    return { action: 'updated', doc: updated, upgradedCnt, downgradedCnt };
  }

  function findDocInLedger(sourceFile, sheetName, reqNo) {
    const id = makeDocId(sourceFile, sheetName || '横版', reqNo || fileStem(sourceFile));
    return state.docs.find(d => d.id === id)
      || state.docs.find(d => d.sourceFile === sourceFile && (!sheetName || d.sheetName === sheetName))
      || null;
  }

  function hasDocInLedger(sourceFile, sheetName, reqNo) {
    return Boolean(findDocInLedger(sourceFile, sheetName, reqNo));
  }

  async function getDocStatus(sourceFile, sheetName, reqNo) {
    await ensureHydrated();
    const doc = findDocInLedger(sourceFile, sheetName, reqNo);
    if (!doc) return { synced: false };
    const items = doc.items || [];
    let sysCnt = 0, filledCkCnt = 0, pendingCkCnt = 0, manualCnt = 0, accCnt = 0, shortageCnt = 0;
    const ckSet = new Set();
    for (const it of items) {
      if (isAccessoryItem(it)) { accCnt++; continue; }
      const alloc = Number(it.allocated) || 0;
      const cks = (it.ckNos || []).filter(Boolean);
      cks.forEach(c => ckSet.add(c));
      if (alloc > 1e-9) {
        sysCnt++;
        if (cks.length) filledCkCnt++;
        else pendingCkCnt++;
      } else {
        manualCnt++;
      }
      if (Number(it.stockShortage) > 1e-9 && (!cks.length || alloc < (Number(it.qty) || 0) - 1e-9)) shortageCnt++;
    }
    return {
      synced: true,
      docId: doc.id,
      sourceFile: doc.sourceFile,
      reqDate: doc.reqDate || '',
      totalItems: items.length,
      sysCnt, filledCkCnt, pendingCkCnt, manualCnt, accCnt, shortageCnt,
      ckNos: Array.from(ckSet),
      addedAt: doc.addedAt || 0
    };
  }

  async function syncP9PayloadAuto(p9Payload) {
    await ensureHydrated();
    const items = (p9Payload && p9Payload.items) || [];
    if (!items.length) return null;

    const docReqNo = p9Payload.reqNo || fileStem(p9Payload.sourceFile);
    const dt = parseDateStr(p9Payload.reqDate) || '';
    const dept = collapseWs(p9Payload.department) || 'OST4×380电厂';
    const person = collapseWs(p9Payload.requester) || '未填';

    const docObj = {
      id: makeDocId(p9Payload.sourceFile, p9Payload.sheetName || '横版', docReqNo),
      sourceFile: p9Payload.sourceFile,
      sheetName: p9Payload.sheetName || '横版',
      docType: p9Payload.docType || 'OST380领用单',
      reqNo: docReqNo,
      reqDate: dt,
      department: dept,
      requesters: person,
      ignoredNotes: p9Payload.ignoredNotes || '来自 P9 确认入总账',
      sourceKind: 'p9_audit',
      addedAt: Date.now(),
      items: items.map(it => {
        const isAcc = isAccessoryItem(it);
        const explicitCks = Array.isArray(it.ckNos) ? it.ckNos.map(c => cleanStr(c).toUpperCase()).filter(Boolean) : [];
        const isSys = !isAcc && (explicitCks.length > 0 || Boolean(it.hasStockOnScreen && it.materialCode));
        const qty = Number(it.qty) || 0;
        const alloc = isAcc ? 0 : (it.allocated !== undefined && it.allocated !== null
          ? Math.max(0, Math.min(qty, Number(it.allocated) || 0))
          : (isSys ? qty : 0));
        const totalStock = it.totalStock !== undefined ? (Number(it.totalStock) || 0) : undefined;
        const stockShortage = isAcc ? 0 : (it.stockShortage !== undefined ? (Number(it.stockShortage) || 0) : 0);
        const ckDt = extractDateFromCkList(explicitCks);
        const sysDates = alloc > 1e-9 ? ((ckDt || dt) ? [ckDt || dt] : []) : [];
        const statusTag = cleanStr(it.statusTag || '');
        const customRemark = it.customRemark !== undefined
          ? collapseWs(it.customRemark)
          : (statusTag === '入库部分出库开手工单' ? '入库部分出库开手工单' : '');
        return {
          uid: makeUid(),
          seq: String(it.seq || ''),
          materialCode: normalizeCode(it.materialCode),
          materialName: collapseWs(it.materialName),
          spec: collapseWs(it.spec),
          unit: collapseWs(it.unit),
          qty,
          totalStock,
          stockShortage,
          purpose: collapseWs(it.purpose),
          boxMark: collapseWs(it.boxMark),
          normBox: normalizeBoxMark(it.boxMark),
          itemKind: isAcc ? 'accessory' : (cleanStr(it.itemKind || '')),
          statusTag,
          hasStockOnScreen: isSys,
          allocated: alloc,
          ckNos: isAcc ? [] : explicitCks,
          sysDates,
          requester: collapseWs(it.requester) || person,
          customRemark,
          manualOverride: Boolean(it.manualOverride || isAcc || statusTag === '入库部分出库开手工单' || explicitCks.length > 0)
        };
      })
    };

    // 检查是否存在跨文件疑似重复物料（不同文件但同日期+同编码+同数量+同箱号）
    const crossDupHits = [];
    for (const other of state.docs) {
      if (other.id === docObj.id) continue;
      for (const oi of (other.items || [])) {
        if (!oi.materialCode) continue;
        for (const ni of docObj.items) {
          if (!ni.materialCode || ni.materialCode !== oi.materialCode) continue;
          const sameQty = Math.abs((Number(ni.qty) || 0) - (Number(oi.qty) || 0)) < 1e-6;
          const sameBox = Boolean(ni.normBox && oi.normBox && ni.normBox === oi.normBox);
          const sameDate = Boolean(docObj.reqDate && other.reqDate && docObj.reqDate === other.reqDate);
          if (sameQty && (sameBox || sameDate)) {
            crossDupHits.push(`${ni.materialCode}(与《${other.sourceFile}》重复)`);
            break;
          }
        }
      }
    }

    const res = upsertDocument(docObj, { liveStockSync: true });
    const status = await getDocStatus(docObj.sourceFile, docObj.sheetName, docObj.reqNo);
    const actText = res.action === 'added' ? '新增入账' : '增量更新';
    state.lastSyncSummary = `⚡ P9 已${actText}《${docObj.sourceFile}》（共 ${status.totalItems} 项：系统单 ${status.sysCnt}［已填${status.filledCkCnt}/待填${status.pendingCkCnt}］ · 手工单 ${status.manualCnt}${status.accCnt ? ` · 配件 ${status.accCnt}` : ''}${res.upgradedCnt ? ` · 转在账 +${res.upgradedCnt}` : ''}${res.downgradedCnt ? ` · 转手工 ${res.downgradedCnt}` : ''}）`;
    persistLedger();
    if (lastMountContainer && lastMountContainer.isConnected) {
      renderPanel(lastMountContainer);
    }
    return {
      action: res.action,
      upgradedCnt: res.upgradedCnt || 0,
      downgradedCnt: res.downgradedCnt || 0,
      crossDupHits: [...new Set(crossDupHits)],
      status
    };
  }

  function focusDoc(queryText) {
    activeTab = 'details';
    natureFilter = 'ALL';
    searchQuery = String(queryText || '').trim();
    curPage = 1;
    if (lastMountContainer && lastMountContainer.isConnected) {
      renderPanel(lastMountContainer);
    }
  }

  function focusRestocked(container) {
    activeTab = 'details';
    natureFilter = 'RESTOCKED';
    searchQuery = '';
    curPage = 1;
    const box = container || lastMountContainer;
    if (box && box.isConnected) {
      renderPanel(box);
    }
  }

  function buildRestockSummary() {
    const items = Array.isArray(state.restockedItems) ? state.restockedItems : [];
    const fullCount = items.filter(x => x.canFullBackfill).length;
    const partialCount = items.length - fullCount;
    const docCount = state.restockedDocCount || new Set(items.map(x => x.docId)).size;
    return {
      count: items.length,
      fullCount,
      partialCount,
      docCount,
      items: items.map(x => ({ ...x }))
    };
  }

  async function getRestockSummary() {
    await ensureHydrated();
    rebuildViews();
    return buildRestockSummary();
  }

  async function copyRestockedTsv(customItems) {
    const list = Array.isArray(customItems) ? customItems : (state.restockedItems || []);
    if (!list.length) {
      U.toast('当前没有可补单的 P9 现存量物资', 'info');
      return false;
    }
    const headers = ['原领用日期', '类型', '来源文件', '部门', '领料人', '物料编码', '物资名称', '规格型号', '单位', '待补数量', '现存量总计', 'P9现存量', 'P9货位', '全部仓库货位', '补单建议', '2105'];
    const rows = list.map(x => [
      x.reqDate || '',
      x.kind || '',
      x.sourceFile || '',
      x.department || '',
      x.requester || '',
      x.code || '',
      x.name || '',
      x.spec || '',
      x.unit || '',
      fmtNum(x.unissued),
      fmtNum(x.liveStockQty),
      fmtNum(x.p9StockQty),
      x.p9Locs || '',
      x.allWhLocs || '',
      x.canFullBackfill ? '全额可补' : `部分可补(可先补${fmtNum(x.liveStockQty)})`,
      '2105'
    ]);
    const ok = await U.copyAsTSV(headers, rows, true);
    if (ok) U.toast(`✅ 已复制 ${rows.length} 条 P9 可补单明细（含2105列）`, 'success');
    return ok;
  }

  async function refreshHealthWithStock() {
    await ensureHydrated();
    if (!state.docs.length) {
      state.restockedRows = 0;
      state.restockedDocCount = 0;
      state.restockedItems = [];
      notifyLedgerUpdated();
      return [];
    }
    rebuildViews();
    notifyLedgerUpdated();
    if (lastMountContainer && lastMountContainer.isConnected) {
      renderPanel(lastMountContainer);
    }
    return state.healthAlerts;
  }

  async function updateDocCkRealtime(p9Payload, ckRaw, optDate, optRequester) {
    await ensureHydrated();
    if (!p9Payload || !p9Payload.sourceFile) return { ok: false, error: '当前没有可同步的 P9 清单' };
    const cleanRaw = String(ckRaw || '').trim();
    if (cleanRaw && /[\u4e00-\u9fa5]/.test(cleanRaw) && cleanRaw !== '手工单' && cleanRaw !== '待填单号') {
      return { ok: false, error: '出库单号不能包含中文，请填写正确的 CK 单号（如 CK261207001）' };
    }
    const ckList = parseCkList(cleanRaw);
    const ckDate = extractDateFromCkList(ckList);
    const reqDt = parseDateStr(optDate) || parseDateStr(p9Payload.reqDate) || U.localTodayStr();
    const sysDt = ckDate || reqDt;
    const reqPerson = collapseWs(optRequester);

    // 若总账里尚未有此单，先自动实时写入再补填单号
    let doc = findDocInLedger(p9Payload.sourceFile, p9Payload.sheetName, p9Payload.reqNo);
    if (!doc) {
      await syncP9PayloadAuto(p9Payload);
      doc = findDocInLedger(p9Payload.sourceFile, p9Payload.sheetName, p9Payload.reqNo);
    }
    if (!doc) return { ok: false, error: '未能在总账中定位该 P9 单据' };

    let updatedRows = 0;
    for (const it of (doc.items || [])) {
      const isSys = Boolean(it.hasStockOnScreen || (Number(it.allocated) || 0) > 1e-9);
      if (!isSys) continue;
      if (ckList.length > 0) {
        it.ckNos = [...ckList];
        if ((Number(it.allocated) || 0) <= 1e-9) it.allocated = Number(it.qty) || 0;
        it.sysDates = [sysDt];
        if (reqPerson) it.requester = reqPerson;
        updatedRows++;
      } else if (!cleanRaw || cleanRaw === '待填单号') {
        it.ckNos = [];
        updatedRows++;
      }
    }
    if (optDate && parseDateStr(optDate)) doc.reqDate = parseDateStr(optDate);
    if (reqPerson) doc.requesters = reqPerson;
    doc.addedAt = Date.now();

    rebuildViews();
    const status = await getDocStatus(doc.sourceFile, doc.sheetName, doc.reqNo);
    state.lastSyncSummary = ckList.length
      ? `✅ P9 填单实时更新《${doc.sourceFile}》：已回填 ${ckList.join('、')}（统一领用日 ${sysDt}）至 ${updatedRows} 行系统出库单`
      : `ℹ️ 已清空《${doc.sourceFile}》系统单号，当前 ${status.pendingCkCnt} 行恢复为「待填单号」`;
    persistLedger();
    if (lastMountContainer && lastMountContainer.isConnected) {
      renderPanel(lastMountContainer);
    }
    return { ok: true, updatedRows, ckList, effectiveDate: sysDt, status };
  }

  async function openP9SaveModal(p9Payload, onDone) {
    await ensureHydrated();
    const old = document.getElementById('ost-p9-save-ledger-modal');
    if (old) old.remove();

    const items = p9Payload.items || [];
    if (!items.length) {
      U.toast('当前 P9 清单没有可记入总账的箱件清单明细', 'warn');
      return;
    }
    const sysCnt = items.filter(it => it.hasStockOnScreen).length;
    const manualCnt = items.length - sysCnt;
    const alreadyExists = hasDocInLedger(p9Payload.sourceFile, p9Payload.sheetName, p9Payload.reqNo);
    const defaultDate = p9Payload.reqDate || U.localTodayStr();

    const overlay = document.createElement('div');
    overlay.id = 'ost-p9-save-ledger-modal';
    overlay.className = 'modal-overlay';
    overlay.style.zIndex = '10045';
    overlay.innerHTML = `
      <div class="modal-box" style="max-width:560px;width:94vw;padding:0;overflow:hidden;">
        <div style="padding:13px 16px;background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#fff;display:flex;justify-content:space-between;align-items:center;">
          <div>
            <h3 style="margin:0;font-size:15px;color:#fff;">📥 记入 P9 永久领料总账</h3>
            <div style="font-size:11.5px;color:#cbd5e1;margin-top:2px;">有现存量自动标为【系统出库单】，无现存量标为【手工单】，之后可随时补单更新</div>
          </div>
          <button type="button" id="op9-close" class="btn-sm" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3);">✕</button>
        </div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;">
          <div style="padding:9px 12px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;line-height:1.6;">
            <div><b>来源文件：</b>${U.escHtml(p9Payload.sourceFile)} [${U.escHtml(p9Payload.sheetName || '横版')}]</div>
            <div><b>箱件清单明细：</b>共 <b>${items.length}</b> 项 — <span style="color:#15803d;font-weight:700;">有现存量(系统单) ${sysCnt} 项</span> / <span style="color:#b91c1c;font-weight:700;">无现存量(手工单) ${manualCnt} 项</span></div>
            ${alreadyExists ? `<div style="color:#b45309;font-weight:600;margin-top:2px;">ℹ️ 总账中已有此文件，提交后将智能合并更新（保留已填单号与历史补单记录）</div>` : ''}
          </div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span style="font-weight:700;color:#1e293b;">系统出库单号 (CK...) <span style="font-weight:400;color:#64748b;">(做完单后填，可先留空)</span></span>
              <input id="op9-ck" type="text" placeholder="如 CK261207001（多单逗号隔开）" style="height:34px;padding:0 10px;border:1.5px solid #3b82f6;border-radius:7px;font-family:monospace;font-size:13px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span style="font-weight:700;color:#1e293b;">领用 / 出库日期</span>
              <input id="op9-date" type="text" value="${U.escHtml(defaultDate)}" placeholder="YYYY-MM-DD" style="height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;font-size:13px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span style="font-weight:700;color:#1e293b;">领用单位</span>
              <input id="op9-dept" type="text" value="${U.escHtml(p9Payload.department || 'OST4×380电厂')}" style="height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;font-size:13px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span style="font-weight:700;color:#1e293b;">领料人</span>
              <input id="op9-req" type="text" value="${U.escHtml(p9Payload.requester && p9Payload.requester !== '未填' ? p9Payload.requester : '')}" placeholder="选填" style="height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;font-size:13px;" />
            </label>
          </div>
        </div>
        <div style="padding:11px 16px;background:#f8fafc;border-top:1px solid #e2e8f0;display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" id="op9-cancel" class="btn">取消</button>
          <button type="button" id="op9-submit" class="btn btn-primary" style="font-weight:700;">✅ 确认记入永久总账</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const close = () => overlay.remove();
    overlay.querySelector('#op9-close').onclick = close;
    overlay.querySelector('#op9-cancel').onclick = close;
    overlay.onclick = e => { if (e.target === overlay) close(); };
    setTimeout(() => overlay.querySelector('#op9-ck').focus(), 40);

    overlay.querySelector('#op9-submit').onclick = () => {
      const ckList = parseCkList(overlay.querySelector('#op9-ck').value);
      const dt = parseDateStr(overlay.querySelector('#op9-date').value) || defaultDate;
      const dept = collapseWs(overlay.querySelector('#op9-dept').value) || 'OST4×380电厂';
      const person = collapseWs(overlay.querySelector('#op9-req').value) || '未填';

      const docReqNo = p9Payload.reqNo || fileStem(p9Payload.sourceFile);
      const docObj = {
        id: makeDocId(p9Payload.sourceFile, p9Payload.sheetName || '横版', docReqNo),
        sourceFile: p9Payload.sourceFile,
        sheetName: p9Payload.sheetName || '横版',
        docType: p9Payload.docType || 'OST380领用单',
        reqNo: docReqNo,
        reqDate: p9Payload.reqDate || dt,
        department: dept,
        requesters: person,
        ignoredNotes: p9Payload.ignoredNotes || '来自 P9 现存量核对',
        sourceKind: 'p9_audit',
        addedAt: Date.now(),
        items: items.map(it => {
          const isSys = Boolean(it.hasStockOnScreen && it.materialCode);
          return {
            uid: makeUid(),
            seq: String(it.seq || ''),
            materialCode: normalizeCode(it.materialCode),
            materialName: collapseWs(it.materialName),
            spec: collapseWs(it.spec),
            unit: collapseWs(it.unit),
            qty: Number(it.qty) || 0,
            purpose: collapseWs(it.purpose),
            boxMark: collapseWs(it.boxMark),
            normBox: normalizeBoxMark(it.boxMark),
            hasStockOnScreen: isSys,
            allocated: isSys ? (Number(it.qty) || 0) : 0,
            ckNos: isSys ? [...ckList] : [],
            sysDates: isSys && dt ? [dt] : [],
            requester: person,
            manualOverride: ckList.length > 0
          };
        })
      };

      const res = upsertDocument(docObj);
      close();
      U.toast(
        `✅ 已${res.action === 'updated' ? '更新' : '记入'}永久领料总账：${items.length} 项（系统单 ${sysCnt} 项${ckList.length ? ` · 单号 ${ckList.join('、')}` : ' · 待填单号'} / 手工单 ${manualCnt} 项）`,
        'success'
      );
      if (typeof onDone === 'function') onDone(res);
    };
  }

  // =========================================================================
  // 7. 按文件批量填单号弹窗 & 单行编辑单号/状态弹窗
  // =========================================================================
  function openFillDocCkModal(preselectDocId, container) {
    const old = document.getElementById('ost-fill-ck-modal');
    if (old) old.remove();
    if (!state.docs.length) {
      U.toast('永久总账暂无单据，请先从「🔍 OST P9 核对」记入或批量导入领料单', 'info');
      return;
    }

    // 默认选中指定文件或最新一个含待填单号的文件
    let targetId = preselectDocId;
    if (!targetId) {
      const pendingDoc = [...state.docs].reverse().find(d => (d.items || []).some(it => it.materialCode && (Number(it.allocated) || 0) > 0 && !(it.ckNos && it.ckNos.length)));
      targetId = pendingDoc ? pendingDoc.id : state.docs[state.docs.length - 1].id;
    }

    const overlay = document.createElement('div');
    overlay.id = 'ost-fill-ck-modal';
    overlay.className = 'modal-overlay';
    overlay.style.zIndex = '10046';
    overlay.innerHTML = `
      <div class="modal-box" style="max-width:560px;width:94vw;padding:0;overflow:hidden;">
        <div style="padding:12px 16px;background:linear-gradient(135deg,#0f172a,#0369a1);color:#fff;display:flex;justify-content:space-between;align-items:center;">
          <h3 style="margin:0;font-size:15px;color:#fff;">✏️ 按文件批量填写系统出库单号</h3>
          <button type="button" id="ofc-close" class="btn-sm" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3);">✕</button>
        </div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;">
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span style="font-weight:700;color:#1e293b;">选择领料单文件</span>
            <select id="ofc-doc" style="height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;font-size:12.5px;background:#fff;">
              ${state.docs.map(d => {
                const pCnt = (d.items || []).filter(it => it.materialCode && (Number(it.allocated) || 0) > 0 && !(it.ckNos && it.ckNos.length)).length;
                const sCnt = (d.items || []).filter(it => it.materialCode && (Number(it.allocated) || 0) > 0).length;
                return `<option value="${U.escHtml(d.id)}" ${d.id === targetId ? 'selected' : ''}>${U.escHtml(d.reqDate || '无日期')} · ${U.escHtml(d.sourceFile)}（系统单${sCnt}项${pCnt ? ` · 待填${pCnt}项` : ''}）</option>`;
              }).join('')}
            </select>
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:10px;">
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span style="font-weight:700;color:#1e293b;">系统出库单号 (CK...) *</span>
              <input id="ofc-ck" type="text" placeholder="如 CK261207001" style="height:34px;padding:0 10px;border:1.5px solid #2563eb;border-radius:7px;font-family:monospace;font-size:13px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;">
              <span style="font-weight:700;color:#1e293b;">出库日期</span>
              <input id="ofc-date" type="text" placeholder="YYYY-MM-DD（留空沿用原日期）" style="height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;font-size:13px;" />
            </label>
          </div>
          <label style="display:flex;flex-direction:column;gap:4px;">
            <span style="font-weight:700;color:#1e293b;">领料人</span>
            <input id="ofc-req" type="text" placeholder="如 张素根" style="height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;font-size:13px;" />
          </label>
          <label style="display:inline-flex;align-items:center;gap:6px;cursor:pointer;color:#334155;">
            <input type="checkbox" id="ofc-overwrite" />
            <span>覆盖已填单号</span>
          </label>
        </div>
        <div style="padding:11px 16px;background:#f8fafc;border-top:1px solid #e2e8f0;display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" id="ofc-cancel" class="btn">取消</button>
          <button type="button" id="ofc-save" class="btn btn-primary" style="font-weight:700;">✅ 写入单号并保存总账</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('#ofc-close').onclick = close;
    overlay.querySelector('#ofc-cancel').onclick = close;
    overlay.onclick = e => { if (e.target === overlay) close(); };

    const docSel = overlay.querySelector('#ofc-doc');
    const dtIn = overlay.querySelector('#ofc-date');
    const syncDefaults = () => {
      const d = state.docs.find(x => x.id === docSel.value);
      if (d) dtIn.value = d.reqDate || '';
    };
    syncDefaults();
    docSel.onchange = syncDefaults;
    setTimeout(() => overlay.querySelector('#ofc-ck').focus(), 40);

    overlay.querySelector('#ofc-save').onclick = () => {
      const d = state.docs.find(x => x.id === docSel.value);
      if (!d) return;
      const cks = parseCkList(overlay.querySelector('#ofc-ck').value);
      const dt = parseDateStr(dtIn.value);
      const person = collapseWs(overlay.querySelector('#ofc-req').value);
      const overwrite = !!overlay.querySelector('#ofc-overwrite').checked;
      if (!cks.length && !person) {
        U.toast('请填写系统出库单号 (CK...) 或领料人', 'warn');
        return;
      }
      let touched = 0;
      for (const it of (d.items || [])) {
        if (person && (!it.requester || it.requester === '未填')) it.requester = person;
        if (!cks.length) continue;
        const isSys = Boolean(it.materialCode && (Number(it.allocated) || 0) > 1e-9);
        if (!isSys) continue;
        if (!overwrite && it.ckNos && it.ckNos.length > 0) continue;
        it.ckNos = [...cks];
        if (dt) it.sysDates = [dt];
        else if (!it.sysDates || !it.sysDates.length) it.sysDates = d.reqDate ? [d.reqDate] : [];
        it.manualOverride = true;
        touched++;
      }
      if (person && (!d.requesters || d.requesters === '未填')) d.requesters = person;
      rebuildViews();
      persistLedger();
      close();
      if (container) renderPanel(container);
      U.toast(`✅ 已为《${d.sourceFile}》更新 ${touched} 条系统出库单号${cks.length ? `（${cks.join('、')}）` : ''}`, 'success');
    };
  }

  function deleteItemRow(docId, itemUid, container) {
    const doc = state.docs.find(d => d.id === docId);
    if (!doc) return;
    const it = (doc.items || []).find(x => x.uid === itemUid);
    if (!it) return;
    if (!confirm(`确定删除总账中「${it.materialCode || '无编码'} ${it.materialName}」这一行吗？`)) return;
    doc.items = (doc.items || []).filter(x => x.uid !== itemUid);
    if (!doc.items.length) {
      state.docs = state.docs.filter(d => d.id !== docId);
    }
    rebuildViews();
    persistLedger();
    if (container) renderPanel(container);
    U.toast(`🗑️ 已删除：${it.materialCode || ''} ${it.materialName}`, 'info');
  }

  function applyInlineCellEdit(docId, itemUid, colIdx, rawNewVal, container) {
    const doc = state.docs.find(d => d.id === docId);
    const it = doc && (doc.items || []).find(x => x.uid === itemUid);
    if (!doc || !it) return;
    const val = collapseWs(rawNewVal);
    let warnMsg = '';
    switch (colIdx) {
      case 1: { // 领用时间
        const dt = parseDateStr(val);
        if (!dt) {
          if (container) renderPanel(container);
          U.toast(`⚠️ 日期格式不正确「${val}」，请填写如 2026-12-07`, 'error');
          return;
        }
        if ((Number(it.allocated) || 0) > 0) it.sysDates = [dt];
        else doc.reqDate = dt;
        break;
      }
      case 2: // 领用单位
        it.departmentOverride = val;
        break;
      case 3: // 领料人
        it.requester = val || '未填';
        break;
      case 4: { // 单据状态
        if (/手工单$/.test(val) && !/补单/.test(val)) {
          it.allocated = 0; it.ckNos = []; it.sysDates = []; it.hasStockOnScreen = false;
        } else if (/系统|在账/.test(val)) {
          it.allocated = Number(it.qty) || 0;
          it.hasStockOnScreen = true;
          if (!it.sysDates || !it.sysDates.length) it.sysDates = doc.reqDate ? [doc.reqDate] : [U.localTodayStr()];
        } else if (/补单/.test(val)) {
          const m = val.match(/20\d{2}-\d{2}-\d{2}/g);
          it.allocated = Number(it.qty) || 0;
          it.sysDates = m && m.length ? m : [U.localTodayStr()];
        } else {
          if (container) renderPanel(container);
          U.toast('⚠️ 单据状态请填「系统出库单 / 手工单 / 补单(YYYY-MM-DD)」', 'warn');
          return;
        }
        break;
      }
      case 5: { // 出库单号
        if (!val || val === '手工单') {
          it.ckNos = []; it.allocated = 0; it.sysDates = []; it.hasStockOnScreen = false;
        } else if (val === '待填单号') {
          it.ckNos = []; it.allocated = Number(it.qty) || 0; it.hasStockOnScreen = true;
        } else {
          if (/[\u4e00-\u9fa5]/.test(val)) {
            if (container) renderPanel(container);
            U.toast(`⚠️ 出库单号不能含中文「${val}」，请填写 CK 单号或「手工单 / 待填单号」`, 'error');
            return;
          }
          const cks = parseCkList(val);
          it.ckNos = cks;
          if (cks.length > 0 && (Number(it.allocated) || 0) <= 0) {
            it.allocated = Number(it.qty) || 0;
            it.hasStockOnScreen = true;
          }
          if (cks.length > 0 && (!it.sysDates || !it.sysDates.length)) {
            it.sysDates = [doc.reqDate || U.localTodayStr()];
          }
        }
        break;
      }
      case 6: // 物料编码
        if (/[\u4e00-\u9fa5]/.test(val)) warnMsg = '⚠️ 提醒：物料编码含中文，请检查是否与物料名称填反！';
        it.materialCode = normalizeCode(val);
        break;
      case 7: // 物料名称
        it.materialName = val;
        break;
      case 8: // 规格型号
        it.spec = val;
        break;
      case 9: // 单位
        it.unit = val;
        break;
      case 10: { // 领用数量
        const n = parseNumber(val);
        if (n === null || n < 0) {
          if (container) renderPanel(container);
          U.toast(`⚠️ 领用数量必须为非负数字，输入「${val}」无效`, 'error');
          return;
        }
        it.qty = n;
        if (n === 0) warnMsg = '⚠️ 提醒：领用数量已设为 0，总账体检将标红提示！';
        if ((Number(it.allocated) || 0) > n) {
          it.allocated = n;
          warnMsg = `⚠️ 领用数已改为 ${fmtNum(n)}，系统出库数已同步下调为 ${fmtNum(n)}`;
        }
        break;
      }
      case 11: { // 系统出库数
        const n = parseNumber(val);
        if (n === null || n < 0) {
          if (container) renderPanel(container);
          U.toast(`⚠️ 系统出库数必须为非负数字，输入「${val}」无效`, 'error');
          return;
        }
        const curQty = Number(it.qty) || 0;
        if (n > curQty + 1e-9) {
          warnMsg = `⚠️ 系统出库数 (${fmtNum(n)}) 不能大于领用数量 (${fmtNum(curQty)})，已自动上限截断为 ${fmtNum(curQty)}`;
        }
        it.allocated = Math.min(curQty || n, n);
        if (it.allocated <= 0) { it.ckNos = []; it.sysDates = []; }
        else if (!it.sysDates || !it.sysDates.length) it.sysDates = [doc.reqDate || U.localTodayStr()];
        break;
      }
      case 12: { // 手工/未出数
        const n = parseNumber(val);
        const curQty = Number(it.qty) || 0;
        if (n === null || n < 0 || n > curQty + 1e-9) {
          if (container) renderPanel(container);
          U.toast(`⚠️ 手工/未出数必须在 0 ~ ${fmtNum(curQty)} 之间`, 'error');
          return;
        }
        it.allocated = Math.max(0, curQty - n);
        if (it.allocated <= 0) { it.ckNos = []; it.sysDates = []; }
        break;
      }
      case 13: // 箱号/唛头
        it.boxMark = val;
        it.normBox = normalizeBoxMark(val);
        break;
      case 14: // 用途
        it.purpose = val;
        break;
      case 15: // 备注
        it.customRemark = val;
        break;
      case 16: // 问题/异常标注
        it.customIssue = val;
        break;
      default:
        return;
    }
    it.manualOverride = true;
    rebuildViews();
    persistLedger();
    if (container) renderPanel(container);
    U.toast(warnMsg || `✅ 已修改「${HEADERS.details[colIdx]}」并自动保存`, warnMsg ? 'warn' : 'success');
  }

  // =========================================================================
  // 8b. 缺失物料编码智能匹配引擎（从已载入的 ERP 现存量索引匹配候选并一键填入）
  // =========================================================================
  function normMatchText(s) {
    return cleanStr(s)
      .replace(/[\[【(（]\s*停用\s*[\]】)）]/g, '')
      .toLowerCase()
      .replace(/[×✕*]/g, 'x')
      .replace(/[Φφ⌀]/g, 'f')
      .replace(/[\\/,，、；;：:。！？!?（）()\[\]{}·—–－\-\s]+/g, '');
  }

  function extractMatchTokens(s) {
    const raw = cleanStr(s)
      .replace(/[\[【(（]\s*停用\s*[\]】)）]/g, '')
      .toLowerCase()
      .replace(/[×✕]/g, 'x')
      .replace(/[Φφ⌀]/g, 'f');
    const toks = raw.match(/[\u4e00-\u9fa5]{2,}|[a-z0-9]{2,}(?:x[a-z0-9]+)*/g) || [];
    return [...new Set(toks.filter(t => t.length >= 2))];
  }

  function buildStockSearchIndex(stockMapOverride) {
    const sMap = stockMapOverride instanceof Map
      ? stockMapOverride
      : ((typeof window !== 'undefined' && window.__wbOstStockMap instanceof Map) ? window.__wbOstStockMap : null);
    if (!sMap || !sMap.size) return [];
    const list = [];
    for (const [rawCode, hits] of sMap.entries()) {
      const code = normalizeCode(rawCode);
      if (!code || !Array.isArray(hits) || !hits.length) continue;
      const sample = hits.find(h => h && (h.name || h.spec)) || hits[0] || {};
      const name = cleanStr(sample.name || '');
      const spec = cleanStr(sample.spec || '');
      const totalQty = Math.round(hits.reduce((s, h) => s + Math.max(0, Number(h && h.qty) || 0), 0) * 1e6) / 1e6;
      const p9Qty = Math.round(hits.filter(h => /P9|2105/i.test(`${(h && h.wh) || ''} ${(h && h.loc) || ''} ${(h && h.locName) || ''}`)).reduce((s, h) => s + Math.max(0, Number(h && h.qty) || 0), 0) * 1e6) / 1e6;
      const normName = normMatchText(name);
      const normSpec = normMatchText(spec);
      const normFull = normMatchText(`${name} ${spec}`);
      list.push({
        code, name, spec, normName, normSpec, normFull,
        tokens: new Set(extractMatchTokens(`${name} ${spec}`)),
        totalQty, p9Qty
      });
    }
    return list;
  }

  function matchStockCandidates(item, stockIndex) {
    if (!item || !Array.isArray(stockIndex) || !stockIndex.length) return [];
    const name = cleanStr(item.materialName || item.name || '');
    const spec = cleanStr(item.spec || '');
    const nName = normMatchText(name);
    const nSpec = normMatchText(spec);
    const nFull = normMatchText(`${name} ${spec}`);
    if (!nName && !nSpec) return [];
    const reqTokens = extractMatchTokens(`${name} ${spec}`);
    const scored = [];
    for (const entry of stockIndex) {
      let score = 0;
      let level = '';
      if (nName && entry.normName && nName === entry.normName) {
        if ((nSpec && entry.normSpec && nSpec === entry.normSpec) || (!nSpec && !entry.normSpec)) {
          score = 100; level = 'exact';
        } else if (nSpec && entry.normSpec && (entry.normSpec.includes(nSpec) || nSpec.includes(entry.normSpec))) {
          score = 85; level = 'spec_sub';
        } else {
          score = 70; level = 'name_only';
        }
      } else if (nFull.length >= 3 && entry.normFull && nFull === entry.normFull) {
        score = 100; level = 'exact';
      } else if (nName.length >= 2 && entry.normName && (entry.normName.includes(nName) || nName.includes(entry.normName))) {
        score = 50; level = 'fuzzy';
      } else if (reqTokens.length >= 2) {
        let overlap = 0;
        for (const t of reqTokens) { if (entry.tokens.has(t)) overlap++; }
        if (overlap >= 2) { score = 40 + Math.min(20, overlap * 5); level = 'fuzzy'; }
      }
      if (score > 0) scored.push({ entry, score, level });
    }
    scored.sort((a, b) => {
      if (b.score !== a.score) return b.score - a.score;
      if ((b.entry.p9Qty > 0 ? 1 : 0) !== (a.entry.p9Qty > 0 ? 1 : 0)) return (b.entry.p9Qty > 0 ? 1 : 0) - (a.entry.p9Qty > 0 ? 1 : 0);
      if (b.entry.totalQty !== a.entry.totalQty) return b.entry.totalQty - a.entry.totalQty;
      return a.entry.code.localeCompare(b.entry.code);
    });
    return scored.slice(0, 5);
  }

  function openStockCodePicker(stockIndex, initQuery, onPick) {
    const old = document.getElementById('ost-stock-picker-modal');
    if (old) old.remove();
    const ov = document.createElement('div');
    ov.id = 'ost-stock-picker-modal';
    ov.className = 'modal-overlay';
    ov.style.zIndex = '10060';
    ov.innerHTML = `
      <div class="modal-box" style="max-width:740px;width:94vw;padding:0;overflow:hidden;">
        <div style="padding:11px 16px;background:#0f172a;color:#fff;display:flex;justify-content:space-between;align-items:center;">
          <h3 style="margin:0;font-size:14px;color:#fff;">🔎 查库存选编码</h3>
          <button type="button" id="osp-close" class="btn-sm" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3);">✕</button>
        </div>
        <div style="padding:12px 14px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;">
          <input id="osp-q" type="text" value="${U.escHtml(initQuery || '')}" placeholder="输入编码 / 名称 / 规格" style="height:34px;padding:0 10px;border:1.5px solid #2563eb;border-radius:8px;width:100%;" />
          <div id="osp-list" style="max-height:54vh;overflow:auto;border:1px solid #e2e8f0;border-radius:8px;"></div>
        </div>
      </div>
    `;
    document.body.appendChild(ov);
    const close = () => ov.remove();
    ov.querySelector('#osp-close').onclick = close;
    ov.onclick = e => { if (e.target === ov) close(); };
    const qIn = ov.querySelector('#osp-q');
    const listEl = ov.querySelector('#osp-list');

    const renderList = () => {
      const qRaw = cleanStr(qIn.value).toLowerCase();
      const qNorm = normMatchText(qRaw);
      const hits = !qRaw
        ? stockIndex.slice(0, 60)
        : stockIndex.filter(e => e.code.toLowerCase().includes(qRaw) || e.name.toLowerCase().includes(qRaw) || e.spec.toLowerCase().includes(qRaw) || (qNorm && e.normFull.includes(qNorm))).slice(0, 80);
      if (!hits.length) {
        listEl.innerHTML = `<div style="padding:24px;text-align:center;color:#94a3b8;">无匹配记录</div>`;
        return;
      }
      listEl.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead><tr style="background:#f8fafc;position:sticky;top:0;text-align:left;border-bottom:1px solid #e2e8f0;">
          <th style="padding:7px 9px;">编码</th><th style="padding:7px 9px;">名称</th><th style="padding:7px 9px;">规格</th><th style="padding:7px 9px;text-align:right;">现存量</th><th style="padding:7px 9px;width:62px;"></th>
        </tr></thead>
        <tbody>${hits.map((e, i) => `<tr style="border-bottom:1px solid #f1f5f9;">
          <td style="padding:6px 9px;font-family:monospace;font-weight:700;color:#1d4ed8;">${U.escHtml(e.code)}</td>
          <td style="padding:6px 9px;">${U.escHtml(e.name)}</td>
          <td style="padding:6px 9px;color:#475569;">${U.escHtml(e.spec)}</td>
          <td style="padding:6px 9px;text-align:right;font-family:monospace;color:${e.totalQty > 0 ? '#166534' : '#94a3b8'};">${fmtNum(e.totalQty)}${e.p9Qty > 0 ? ` <span style="font-size:10.5px;color:#0369a1;">(P9:${fmtNum(e.p9Qty)})</span>` : ''}</td>
          <td style="padding:6px 9px;text-align:center;"><button type="button" class="btn-sm btn-primary osp-pick" data-i="${i}">选用</button></td>
        </tr>`).join('')}</tbody>
      </table>`;
      listEl.querySelectorAll('.osp-pick').forEach(btn => {
        btn.onclick = () => {
          const entry = hits[Number(btn.dataset.i)];
          close();
          if (entry && typeof onPick === 'function') onPick(entry);
        };
      });
    };
    qIn.oninput = renderList;
    renderList();
    setTimeout(() => { qIn.focus(); qIn.select(); }, 30);
  }

  function openAutoCodeModal(container, docIdFilter = '') {
    const stockIndex = buildStockSearchIndex();
    if (!stockIndex.length) {
      U.toast('请先导入 OST 现存量表', 'warn');
      return;
    }
    const old = document.getElementById('ost-auto-code-modal');
    if (old) old.remove();

    const rowsData = [];
    const byCode = new Map(stockIndex.map(e => [e.code, e]));
    for (const doc of state.docs) {
      for (const it of (doc.items || [])) {
        if (isAccessoryItem(it) || it.materialCode) continue;
        const cands = matchStockCandidates(it, stockIndex);
        const top = cands[0] || null;
        const isUniqueHigh = Boolean(top && (top.score === 100 || (top.score === 85 && (cands.length === 1 || cands[1].score < 85))));
        rowsData.push({
          docId: doc.id,
          itemUid: it.uid,
          sourceFile: doc.sourceFile || '',
          reqDate: doc.reqDate || '',
          name: it.materialName || '',
          spec: it.spec || '',
          unit: it.unit || '',
          qty: Number(it.qty) || 0,
          cands,
          chosenCode: top ? top.entry.code : '',
          level: top ? top.level : 'none',
          score: top ? top.score : 0,
          stockQty: top ? top.entry.totalQty : 0,
          p9Qty: top ? top.entry.p9Qty : 0,
          checked: isUniqueHigh,
          setSys: Boolean(top && top.entry.totalQty > 0)
        });
      }
    }
    if (!rowsData.length) {
      U.toast('当前没有缺编码行', 'info');
      return;
    }

    let filterMode = 'ALL'; // ALL | HIGH | MATCHED | NONE
    let selDocId = docIdFilter || '';
    let modalQ = '';
    const docOpts = [...new Map(rowsData.map(r => [r.docId, r.sourceFile])).entries()];

    const ov = document.createElement('div');
    ov.id = 'ost-auto-code-modal';
    ov.className = 'modal-overlay';
    ov.style.zIndex = '10050';
    ov.innerHTML = `
      <div class="modal-box" style="max-width:1080px;width:96vw;padding:0;overflow:hidden;display:flex;flex-direction:column;max-height:88vh;">
        <div style="padding:12px 16px;background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#fff;display:flex;justify-content:space-between;align-items:center;">
          <h3 style="margin:0;font-size:14.5px;color:#fff;">🔎 匹配物料编码</h3>
          <button type="button" id="oac-close" class="btn-sm" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3);">✕</button>
        </div>
        <div style="padding:10px 14px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px;">
          <select id="oac-doc" style="height:30px;max-width:240px;">
            <option value="">全部文件 (${rowsData.length} 行)</option>
            ${docOpts.map(([did, fn]) => `<option value="${U.escHtml(did)}" ${did === selDocId ? 'selected' : ''}>${U.escHtml(fn)}</option>`).join('')}
          </select>
          <div id="oac-filters" style="display:flex;gap:4px;flex-wrap:wrap;"></div>
          <input id="oac-q" type="text" placeholder="搜物资 / 规格 / 编码" style="height:30px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;flex:1;min-width:160px;max-width:240px;" />
          <button type="button" id="oac-chk-high" class="btn-sm">勾选精确/推荐</button>
          <button type="button" id="oac-chk-none" class="btn-sm">全不选</button>
        </div>
        <div id="oac-body" style="flex:1;overflow:auto;padding:0;"></div>
        <div style="padding:11px 16px;background:#f8fafc;border-top:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <span id="oac-stat" style="font-size:12.5px;color:#334155;font-weight:600;"></span>
          <div style="display:flex;gap:8px;">
            <button type="button" id="oac-cancel" class="btn">取消</button>
            <button type="button" id="oac-apply" class="btn btn-primary" style="font-weight:700;"></button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(ov);
    const close = () => ov.remove();
    ov.querySelector('#oac-close').onclick = close;
    ov.querySelector('#oac-cancel').onclick = close;
    ov.onclick = e => { if (e.target === ov) close(); };

    const getVisible = () => {
      const q = cleanStr(modalQ).toLowerCase();
      return rowsData.filter(r => {
        if (selDocId && r.docId !== selDocId) return false;
        if (filterMode === 'HIGH' && r.score < 85) return false;
        if (filterMode === 'MATCHED' && !r.cands.length) return false;
        if (filterMode === 'NONE' && r.cands.length > 0) return false;
        if (q && !`${r.name} ${r.spec} ${r.chosenCode} ${r.sourceFile}`.toLowerCase().includes(q)) return false;
        return true;
      });
    };

    const badgeFor = r => {
      if (r.score === 100) return `<span style="padding:1px 6px;border-radius:4px;background:#dcfce7;color:#166534;font-weight:700;font-size:11px;">精确</span>`;
      if (r.score >= 85) return `<span style="padding:1px 6px;border-radius:4px;background:#dbeafe;color:#1e40af;font-weight:700;font-size:11px;">推荐</span>`;
      if (r.score >= 70) return `<span style="padding:1px 6px;border-radius:4px;background:#fef9c3;color:#854d0e;font-weight:700;font-size:11px;">同名</span>`;
      if (r.cands.length) return `<span style="padding:1px 6px;border-radius:4px;background:#f1f5f9;color:#475569;font-weight:700;font-size:11px;">候选</span>`;
      return `<span style="padding:1px 6px;border-radius:4px;background:#f8fafc;color:#94a3b8;font-size:11px;">未匹配</span>`;
    };

    const updateFooter = () => {
      const checkedRows = rowsData.filter(r => r.checked && normalizeCode(r.chosenCode));
      const sysCnt = checkedRows.filter(r => r.setSys && r.stockQty > 0).length;
      ov.querySelector('#oac-stat').textContent = `无编码 ${rowsData.length} 行 · 库存库 ${stockIndex.length} 编码 · 已选 ${checkedRows.length} 行${sysCnt ? `（转系统单 ${sysCnt}）` : ''}`;
      const apBtn = ov.querySelector('#oac-apply');
      apBtn.textContent = `✅ 一键填入 (${checkedRows.length})`;
      apBtn.disabled = !checkedRows.length;
    };

    const renderBody = () => {
      const scoped = rowsData.filter(r => !selDocId || r.docId === selDocId);
      const highCnt = scoped.filter(r => r.score >= 85).length;
      const matCnt = scoped.filter(r => r.cands.length > 0).length;
      const noneCnt = scoped.length - matCnt;
      const fBar = ov.querySelector('#oac-filters');
      const fBtn = (k, lbl) => `<button type="button" class="btn-sm oac-f" data-f="${k}" style="border-radius:999px;${filterMode === k ? 'background:#1d4ed8;color:#fff;border-color:#1d4ed8;font-weight:700;' : ''}">${lbl}</button>`;
      fBar.innerHTML = [
        fBtn('ALL', `全部 ${scoped.length}`),
        fBtn('HIGH', `精确/推荐 ${highCnt}`),
        fBtn('MATCHED', `有候选 ${matCnt}`),
        fBtn('NONE', `未匹配 ${noneCnt}`)
      ].join('');
      fBar.querySelectorAll('.oac-f').forEach(b => { b.onclick = () => { filterMode = b.dataset.f; renderBody(); }; });

      const visible = getVisible();
      const body = ov.querySelector('#oac-body');
      if (!visible.length) {
        body.innerHTML = `<div style="padding:36px;text-align:center;color:#94a3b8;">无匹配记录</div>`;
        updateFooter();
        return;
      }
      const cap = visible.slice(0, 260);
      body.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead><tr style="background:#f1f5f9;position:sticky;top:0;z-index:2;border-bottom:1px solid #cbd5e1;text-align:left;">
          <th style="padding:7px 8px;width:32px;text-align:center;">选</th>
          <th style="padding:7px 8px;width:140px;">来源 / 日期</th>
          <th style="padding:7px 8px;">清单物资</th>
          <th style="padding:7px 8px;width:270px;">填入编码</th>
          <th style="padding:7px 8px;width:128px;">匹配 / 库存</th>
          <th style="padding:7px 8px;width:66px;text-align:center;">转系统单</th>
        </tr></thead>
        <tbody>${cap.map(r => {
          const gIdx = rowsData.indexOf(r);
          return `<tr style="border-bottom:1px solid #eef2f7;${r.checked ? 'background:#f0fdf4;' : ''}">
            <td style="padding:6px 8px;text-align:center;"><input type="checkbox" class="oac-chk" data-gi="${gIdx}" ${r.checked ? 'checked' : ''} /></td>
            <td style="padding:6px 8px;color:#475569;font-size:11.5px;max-width:140px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${U.escHtml(r.sourceFile)}">${U.escHtml(r.reqDate || '-')}<br/><span style="color:#64748b;">${U.escHtml(r.sourceFile)}</span></td>
            <td style="padding:6px 8px;"><b>${U.escHtml(r.name)}</b>${r.spec ? `<div style="color:#475569;font-size:11px;">${U.escHtml(r.spec)}</div>` : ''}<div style="color:#64748b;font-size:11px;">${fmtNum(r.qty)} ${U.escHtml(r.unit)}</div></td>
            <td style="padding:6px 8px;">
              <div style="display:flex;gap:4px;align-items:center;">
                <input type="text" class="oac-code" data-gi="${gIdx}" value="${U.escHtml(r.chosenCode)}" placeholder="输入编码" style="flex:1;min-width:120px;height:28px;padding:0 7px;border:1px solid #cbd5e1;border-radius:6px;font-family:monospace;font-size:12px;" />
                <button type="button" class="btn-sm oac-pick" data-gi="${gIdx}" title="查库选码" style="height:28px;padding:0 7px;">🔎</button>
              </div>
              ${r.cands.length > 1 ? `<select class="oac-cand-sel" data-gi="${gIdx}" style="margin-top:3px;width:100%;height:24px;font-size:11px;border:1px solid #e2e8f0;border-radius:5px;">
                ${r.cands.map(c => `<option value="${U.escHtml(c.entry.code)}" ${c.entry.code === r.chosenCode ? 'selected' : ''}>${U.escHtml(c.entry.code)} | ${U.escHtml(c.entry.name)} ${U.escHtml(c.entry.spec)} (${fmtNum(c.entry.totalQty)})</option>`).join('')}
              </select>` : (r.cands.length === 1 ? `<div style="font-size:10.5px;color:#64748b;margin-top:2px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="${U.escHtml(r.cands[0].entry.name + ' ' + r.cands[0].entry.spec)}">${U.escHtml(r.cands[0].entry.name)} ${U.escHtml(r.cands[0].entry.spec)}</div>` : '')}
            </td>
            <td style="padding:6px 8px;white-space:nowrap;">${badgeFor(r)}<div style="font-size:11px;font-family:monospace;color:${r.stockQty > 0 ? '#166534' : '#94a3b8'};margin-top:2px;">存 ${fmtNum(r.stockQty)}${r.p9Qty > 0 ? ` · P9:${fmtNum(r.p9Qty)}` : ''}</div></td>
            <td style="padding:6px 8px;text-align:center;"><input type="checkbox" class="oac-sys" data-gi="${gIdx}" ${r.setSys ? 'checked' : ''} ${r.stockQty > 0 ? '' : 'disabled'} /></td>
          </tr>`;
        }).join('')}</tbody>
      </table>${visible.length > cap.length ? `<div style="padding:8px;text-align:center;color:#64748b;font-size:11.5px;">已显示前 ${cap.length} / ${visible.length} 行</div>` : ''}`;

      body.querySelectorAll('.oac-chk').forEach(cb => {
        cb.onchange = () => {
          const r = rowsData[Number(cb.dataset.gi)];
          r.checked = Boolean(cb.checked);
          cb.closest('tr').style.background = r.checked ? '#f0fdf4' : '';
          updateFooter();
        };
      });
      body.querySelectorAll('.oac-sys').forEach(cb => {
        cb.onchange = () => { rowsData[Number(cb.dataset.gi)].setSys = Boolean(cb.checked); updateFooter(); };
      });
      const syncCodeMeta = (r, rawCode) => {
        const nc = normalizeCode(rawCode);
        r.chosenCode = nc;
        const hit = nc ? byCode.get(nc) : null;
        r.stockQty = hit ? hit.totalQty : 0;
        r.p9Qty = hit ? hit.p9Qty : 0;
        r.setSys = Boolean(hit && hit.totalQty > 0);
        if (nc) r.checked = true;
      };
      body.querySelectorAll('.oac-code').forEach(inp => {
        inp.onchange = () => {
          const r = rowsData[Number(inp.dataset.gi)];
          syncCodeMeta(r, inp.value);
          renderBody();
        };
      });
      body.querySelectorAll('.oac-cand-sel').forEach(sel => {
        sel.onchange = () => {
          const r = rowsData[Number(sel.dataset.gi)];
          syncCodeMeta(r, sel.value);
          renderBody();
        };
      });
      body.querySelectorAll('.oac-pick').forEach(btn => {
        btn.onclick = () => {
          const r = rowsData[Number(btn.dataset.gi)];
          openStockCodePicker(stockIndex, r.name || r.spec, entry => {
            syncCodeMeta(r, entry.code);
            renderBody();
          });
        };
      });
      updateFooter();
    };

    ov.querySelector('#oac-doc').onchange = e => { selDocId = e.target.value; renderBody(); };
    ov.querySelector('#oac-q').oninput = e => { modalQ = e.target.value; renderBody(); };
    ov.querySelector('#oac-chk-high').onclick = () => {
      getVisible().forEach(r => { if (r.score >= 85 && normalizeCode(r.chosenCode)) r.checked = true; });
      renderBody();
    };
    ov.querySelector('#oac-chk-none').onclick = () => {
      getVisible().forEach(r => { r.checked = false; });
      renderBody();
    };
    ov.querySelector('#oac-apply').onclick = () => {
      const picked = rowsData.filter(r => r.checked && normalizeCode(r.chosenCode));
      if (!picked.length) return;
      let filled = 0, upgraded = 0;
      for (const r of picked) {
        const doc = state.docs.find(d => d.id === r.docId);
        const it = doc && (doc.items || []).find(x => x.uid === r.itemUid);
        if (!doc || !it) continue;
        it.materialCode = normalizeCode(r.chosenCode);
        if (r.setSys && r.stockQty > 0 && (Number(it.allocated) || 0) <= 0) {
          it.allocated = Number(it.qty) || 0;
          it.hasStockOnScreen = true;
          if (!Array.isArray(it.sysDates) || !it.sysDates.length) it.sysDates = [doc.reqDate || U.localTodayStr()];
          upgraded++;
        }
        it.manualOverride = true;
        filled++;
      }
      rebuildViews();
      persistLedger();
      close();
      if (container) renderPanel(container);
      U.toast(`✅ 已填入 ${filled} 条编码${upgraded ? `（转系统单 ${upgraded} 条）` : ''}`, 'success');
    };

    renderBody();
  }

  function openEditRowModal(docId, itemUid, container) {
    const doc = state.docs.find(d => d.id === docId);
    const it = doc && (doc.items || []).find(x => x.uid === itemUid);
    if (!doc || !it) return;
    const old = document.getElementById('ost-edit-row-modal');
    if (old) old.remove();

    const overlay = document.createElement('div');
    overlay.id = 'ost-edit-row-modal';
    overlay.className = 'modal-overlay';
    overlay.style.zIndex = '10047';
    overlay.innerHTML = `
      <div class="modal-box" style="max-width:660px;width:95vw;padding:0;overflow:hidden;">
        <div style="padding:12px 16px;background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#fff;display:flex;justify-content:space-between;align-items:center;">
          <h3 style="margin:0;font-size:14.5px;color:#fff;">✏️ 编辑明细行</h3>
          <button type="button" id="oer-close" class="btn-sm" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3);">✕</button>
        </div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;max-height:72vh;overflow:auto;">
          <div style="font-size:11.5px;color:#64748b;">所属文件：<b>${U.escHtml(doc.sourceFile)}</b> [${U.escHtml(doc.sheetName || '')}]</div>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:9px;">
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">出库单号 (CK...，留空为待填/手工)</span>
              <input id="oer-ck" type="text" value="${U.escHtml((it.ckNos || []).join('、'))}" placeholder="如 CK261207001" style="height:33px;padding:0 9px;border:1.5px solid #2563eb;border-radius:7px;font-family:monospace;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">系统出库日期</span>
              <input id="oer-dates" type="text" value="${U.escHtml((it.sysDates || []).join('/'))}" placeholder="YYYY-MM-DD" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">物料编码</span>
              <div style="display:flex;gap:5px;align-items:center;">
                <input id="oer-code" type="text" value="${U.escHtml(it.materialCode || '')}" style="flex:1;height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;font-family:monospace;" />
                <button type="button" id="oer-pick-code" class="btn-sm" title="查库选码" style="height:33px;padding:0 9px;">🔎</button>
              </div>
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">物料名称</span>
              <input id="oer-name" type="text" value="${U.escHtml(it.materialName || '')}" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">规格型号</span>
              <input id="oer-spec" type="text" value="${U.escHtml(it.spec || '')}" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">箱号/唛头</span>
              <input id="oer-box" type="text" value="${U.escHtml(it.boxMark || '')}" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">单位 / 领用数量 / 系统出库数</span>
              <div style="display:grid;grid-template-columns:64px 1fr 1fr;gap:6px;">
                <input id="oer-unit" type="text" value="${U.escHtml(it.unit || '')}" placeholder="单位" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;" />
                <input id="oer-qty" type="number" step="any" min="0" value="${fmtNum(it.qty)}" placeholder="领用数" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;" />
                <input id="oer-alloc" type="number" step="any" min="0" value="${fmtNum(it.allocated)}" placeholder="系统出库" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;" />
              </div>
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">领用单位 / 领料人</span>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
                <input id="oer-dept" type="text" value="${U.escHtml(it.departmentOverride || doc.department || '')}" placeholder="领用单位" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;" />
                <input id="oer-req" type="text" value="${U.escHtml(it.requester === '未填' ? '' : it.requester)}" placeholder="领料人" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;" />
              </div>
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">用途</span>
              <input id="oer-purpose" type="text" value="${U.escHtml(it.purpose || '')}" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">备注</span>
              <input id="oer-rem" type="text" value="${U.escHtml(it.customRemark || '')}" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;" />
            </label>
          </div>
          <label style="display:flex;flex-direction:column;gap:3px;">
            <span style="font-weight:700;">附加问题/异常标注（选填）</span>
            <input id="oer-issue" type="text" value="${U.escHtml(it.customIssue || '')}" placeholder="如：待财务复核 / 紧急借用" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;" />
          </label>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <button type="button" id="oer-set-sys" class="btn-sm" style="background:#dcfce7;color:#166534;border-color:#86efac;">设为全额系统出库</button>
            <button type="button" id="oer-set-manual" class="btn-sm" style="background:#fee2e2;color:#991b1b;border-color:#fca5a5;">设为手工单 (0)</button>
            <button type="button" id="oer-set-acc" class="btn-sm" style="background:#f3e8ff;color:#6b21a8;border-color:#d8b4fe;${isAccessoryItem(it) ? 'font-weight:800;box-shadow:inset 0 0 0 1.5px #7e22ce;' : ''}">🟣 设为配件</button>
          </div>
        </div>
        <div style="padding:11px 16px;background:#f8fafc;border-top:1px solid #e2e8f0;display:flex;justify-content:space-between;align-items:center;gap:8px;">
          <button type="button" id="oer-del" class="btn" style="background:#fef2f2;color:#b91c1c;border-color:#fecaca;">🗑️ 删除此行</button>
          <div style="display:flex;gap:8px;">
            <button type="button" id="oer-cancel" class="btn">取消</button>
            <button type="button" id="oer-save" class="btn btn-primary" style="font-weight:700;">✅ 保存修改</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('#oer-close').onclick = close;
    overlay.querySelector('#oer-cancel').onclick = close;
    overlay.onclick = e => { if (e.target === overlay) close(); };
    const ckIn = overlay.querySelector('#oer-ck');
    const dtIn = overlay.querySelector('#oer-dates');
    const qtyIn = overlay.querySelector('#oer-qty');
    const allocIn = overlay.querySelector('#oer-alloc');
    const accBtn = overlay.querySelector('#oer-set-acc');
    let draftAcc = isAccessoryItem(it);
    const syncAccVisual = () => {
      accBtn.style.fontWeight = draftAcc ? '800' : '';
      accBtn.style.boxShadow = draftAcc ? 'inset 0 0 0 1.5px #7e22ce' : '';
    };

    overlay.querySelector('#oer-set-sys').onclick = () => {
      draftAcc = false; syncAccVisual();
      allocIn.value = qtyIn.value || fmtNum(it.qty);
      if (!dtIn.value.trim()) dtIn.value = doc.reqDate || U.localTodayStr();
    };
    overlay.querySelector('#oer-set-manual').onclick = () => {
      draftAcc = false; syncAccVisual();
      allocIn.value = '0'; ckIn.value = ''; dtIn.value = '';
    };
    accBtn.onclick = () => {
      draftAcc = true; syncAccVisual();
      allocIn.value = '0'; ckIn.value = ''; dtIn.value = '';
    };
    overlay.querySelector('#oer-pick-code').onclick = () => {
      const idx = buildStockSearchIndex();
      if (!idx.length) return U.toast('请先导入 OST 现存量表', 'warn');
      const nameVal = overlay.querySelector('#oer-name').value || overlay.querySelector('#oer-spec').value;
      openStockCodePicker(idx, nameVal, entry => {
        overlay.querySelector('#oer-code').value = entry.code;
        if (!overlay.querySelector('#oer-name').value.trim() && entry.name) overlay.querySelector('#oer-name').value = entry.name;
        if (!overlay.querySelector('#oer-spec').value.trim() && entry.spec) overlay.querySelector('#oer-spec').value = entry.spec;
        if (entry.totalQty > 0 && !(parseNumber(allocIn.value) > 0)) {
          draftAcc = false; syncAccVisual();
          allocIn.value = qtyIn.value || fmtNum(it.qty);
          if (!dtIn.value.trim()) dtIn.value = doc.reqDate || U.localTodayStr();
        }
      });
    };
    overlay.querySelector('#oer-del').onclick = () => {
      close();
      deleteItemRow(docId, itemUid, container);
    };
    setTimeout(() => ckIn.focus(), 40);

    overlay.querySelector('#oer-save').onclick = () => {
      const cks = parseCkList(ckIn.value);
      const dates = dtIn.value.split(/[/,，、\s]+/).map(parseDateStr).filter(Boolean);
      const newQty = parseNumber(qtyIn.value);
      if (newQty !== null && newQty >= 0) it.qty = newQty;
      let alloc = parseNumber(allocIn.value);
      if (alloc === null) alloc = cks.length ? it.qty : 0;
      if (cks.length > 0 && alloc <= 0) { alloc = it.qty; draftAcc = false; }
      it.materialCode = normalizeCode(overlay.querySelector('#oer-code').value);
      it.materialName = collapseWs(overlay.querySelector('#oer-name').value);
      it.spec = collapseWs(overlay.querySelector('#oer-spec').value);
      it.unit = collapseWs(overlay.querySelector('#oer-unit').value);
      it.boxMark = collapseWs(overlay.querySelector('#oer-box').value);
      it.normBox = normalizeBoxMark(it.boxMark);
      it.purpose = collapseWs(overlay.querySelector('#oer-purpose').value);
      it.departmentOverride = collapseWs(overlay.querySelector('#oer-dept').value);
      it.customRemark = collapseWs(overlay.querySelector('#oer-rem').value);
      it.customIssue = collapseWs(overlay.querySelector('#oer-issue').value);
      it.itemKind = draftAcc ? 'accessory' : '';
      it.statusTag = draftAcc ? '配件' : (it.statusTag === '配件' ? '' : (it.statusTag || ''));
      it.ckNos = draftAcc ? [] : cks;
      it.allocated = draftAcc ? 0 : Math.max(0, Math.min(it.qty, alloc));
      it.hasStockOnScreen = !draftAcc && it.allocated > 0;
      it.sysDates = (!draftAcc && it.allocated > 0) ? (dates.length ? dates : (doc.reqDate ? [doc.reqDate] : [])) : [];
      it.requester = collapseWs(overlay.querySelector('#oer-req').value) || '未填';
      it.manualOverride = true;
      rebuildViews();
      persistLedger();
      close();
      if (container) renderPanel(container);
      U.toast(`✅ 已更新 ${it.materialCode || it.materialName} 总账记录`, 'success');
    };
  }

  function openAddRowModal(container) {
    const old = document.getElementById('ost-add-row-modal');
    if (old) old.remove();
    const today = U.localTodayStr();
    const overlay = document.createElement('div');
    overlay.id = 'ost-add-row-modal';
    overlay.className = 'modal-overlay';
    overlay.style.zIndex = '10047';
    overlay.innerHTML = `
      <div class="modal-box" style="max-width:600px;width:94vw;padding:0;overflow:hidden;">
        <div style="padding:12px 16px;background:linear-gradient(135deg,#0f172a,#059669);color:#fff;display:flex;justify-content:space-between;align-items:center;">
          <h3 style="margin:0;font-size:14.5px;color:#fff;">➕ 手工新增总账物资行</h3>
          <button type="button" id="oar-close" class="btn-sm" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3);">✕</button>
        </div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:9px;font-size:12.5px;">
          <label style="display:flex;flex-direction:column;gap:3px;">
            <span style="font-weight:700;">归属领料单文件</span>
            <select id="oar-doc" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;">
              <option value="__NEW__">➕ 新建手工补录单据（${today}）</option>
              ${state.docs.map(d => `<option value="${U.escHtml(d.id)}">${U.escHtml(d.reqDate || '无日期')} · ${U.escHtml(d.sourceFile)}</option>`).join('')}
            </select>
          </label>
          <div style="display:grid;grid-template-columns:1fr 1fr;gap:9px;">
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">物料编码</span>
              <input id="oar-code" type="text" placeholder="如 1001P21103313" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;font-family:monospace;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">物料名称 *</span>
              <input id="oar-name" type="text" placeholder="必填" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">规格型号</span>
              <input id="oar-spec" type="text" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">单位 / 领用数量</span>
              <div style="display:grid;grid-template-columns:72px 1fr;gap:6px;">
                <input id="oar-unit" type="text" value="个" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;" />
                <input id="oar-qty" type="number" step="any" min="0" value="1" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;" />
              </div>
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">出库单号 (CK...，留空则记为手工单)</span>
              <input id="oar-ck" type="text" placeholder="选填，填了即归系统单" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;font-family:monospace;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">日期 / 领料人</span>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
                <input id="oar-date" type="text" value="${today}" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;" />
                <input id="oar-req" type="text" placeholder="领料人" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;" />
              </div>
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">箱号/唛头</span>
              <input id="oar-box" type="text" placeholder="如 OST-SHHB-336-1/1" style="height:33px;padding:0 9px;border:1px solid #cbd5e1;border-radius:7px;" />
            </label>
            <label style="display:flex;flex-direction:column;gap:3px;">
              <span style="font-weight:700;">领用单位 / 用途</span>
              <div style="display:grid;grid-template-columns:1fr 1fr;gap:6px;">
                <input id="oar-dept" type="text" value="OST4×380电厂" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;" />
                <input id="oar-purpose" type="text" placeholder="用途" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;" />
              </div>
            </label>
          </div>
        </div>
        <div style="padding:11px 16px;background:#f8fafc;border-top:1px solid #e2e8f0;display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" id="oar-cancel" class="btn">取消</button>
          <button type="button" id="oar-save" class="btn btn-primary" style="font-weight:700;">✅ 添加到永久总账</button>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);
    const close = () => overlay.remove();
    overlay.querySelector('#oar-close').onclick = close;
    overlay.querySelector('#oar-cancel').onclick = close;
    overlay.onclick = e => { if (e.target === overlay) close(); };
    setTimeout(() => overlay.querySelector('#oar-code').focus(), 40);

    overlay.querySelector('#oar-save').onclick = () => {
      const name = collapseWs(overlay.querySelector('#oar-name').value);
      const code = normalizeCode(overlay.querySelector('#oar-code').value);
      if (!name && !code) return U.toast('请至少填写物料名称或物料编码', 'warn');
      const qty = parseNumber(overlay.querySelector('#oar-qty').value) || 0;
      const cks = parseCkList(overlay.querySelector('#oar-ck').value);
      const dt = parseDateStr(overlay.querySelector('#oar-date').value) || today;
      const req = collapseWs(overlay.querySelector('#oar-req').value) || '未填';
      const dept = collapseWs(overlay.querySelector('#oar-dept').value) || 'OST4×380电厂';
      const box = collapseWs(overlay.querySelector('#oar-box').value);
      const newItem = {
        uid: makeUid(),
        seq: '',
        materialCode: code,
        materialName: name,
        spec: collapseWs(overlay.querySelector('#oar-spec').value),
        unit: collapseWs(overlay.querySelector('#oar-unit').value),
        qty,
        purpose: collapseWs(overlay.querySelector('#oar-purpose').value),
        boxMark: box,
        normBox: normalizeBoxMark(box),
        hasStockOnScreen: cks.length > 0,
        allocated: cks.length > 0 ? qty : 0,
        ckNos: cks,
        sysDates: cks.length > 0 ? [dt] : [],
        requester: req,
        manualOverride: true
      };
      const targetDocId = overlay.querySelector('#oar-doc').value;
      if (targetDocId === '__NEW__') {
        const fname = `手工新增_${dt}`;
        state.docs.push({
          id: makeDocId(fname, '手工', `ADD-${Date.now()}`),
          sourceFile: fname, sheetName: '手工', docType: '手工补录单', reqNo: `ADD-${dt.replace(/-/g, '')}`,
          reqDate: dt, department: dept, requesters: req, ignoredNotes: '',
          sourceKind: 'manual_add', addedAt: Date.now(), items: [newItem]
        });
      } else {
        const d = state.docs.find(x => x.id === targetDocId);
        if (d) { d.items = d.items || []; d.items.push(newItem); }
      }
      rebuildViews();
      persistLedger();
      close();
      if (container) renderPanel(container);
      U.toast(`✅ 已新增「${code || name}」到永久总账`, 'success');
    };
  }

  // =========================================================================
  // 8. 批量导入历史领料单 / 单独导入《材料出库单》自动补单
  // =========================================================================
  async function ingestFilesIntoLedger(files, mode, container) {
    // mode: 'auto' | 'req_append' | 'sys_backfill'
    if (!files || !files.length) return;
    await ensureHydrated();

    const errors = [];
    const newDocs = [];
    const sysRows = [];
    const autoSysNames = [];
    const loadedSysKeys = new Set();

    for (const f of files) {
      const relPath = f._relPath || f.webkitRelativePath || f.name;
      if (f.name.startsWith('~$') || f.name.startsWith('OST核对输出_') || f.name.startsWith('OST领料总账') || f.name.startsWith('OST领料_')) continue;
      const ext = fileExt(f.name);
      if (!['.xlsx', '.xls', '.csv'].includes(ext)) {
        errors.push([relPath, '-', `不允许的文件类型：${ext || '无扩展名'}`, '']);
        continue;
      }
      let sheets;
      try { sheets = await readTableFile(f); }
      catch (err) { errors.push([relPath, '-', `文件读取失败：${err.message || err}`, '']); continue; }

      if (mode === 'sys_backfill') {
        let got = 0, looksLikeIndex = false, preview = '';
        for (const { grid } of sheets) {
          if (isEmptyGrid(grid)) continue;
          if (!preview) preview = gridPreview(grid);
          const headStr = grid.slice(0, 3).map(r => r.join('')).join('');
          if (headStr.includes('出库单号') && headStr.includes('明细行数') && !headStr.includes('材料编码')) looksLikeIndex = true;
          const parsed = parseSystemOutGrid(grid);
          for (const row of parsed) sysRows.push(row);
          got += parsed.length;
        }
        if (got === 0) {
          errors.push([relPath, '-', looksLikeIndex
            ? '这是按单号汇总的《系统出库单索引表》（无物料编码和数量）。请导入原始《材料出库单》明细表！'
            : '系统材料出库单未识别到有效明细（需含 出库单号/材料编码/数量 列）', preview]);
        }
        continue;
      }

      // 领料单批量追加（若混入系统《材料出库单》自动分流去重）
      const fKey = `${f.name}:${f.size}`;
      let nonEmptyFound = false, validDocsInBook = 0, autoSysInBook = 0;
      const pendingAuxErrors = [];

      for (const { sheetName, grid } of sheets) {
        if (isEmptyGrid(grid)) continue;
        nonEmptyFound = true;
        const { tmpl, reason } = detectTemplateStrict(grid);
        if (!tmpl) {
          const maybeSys = parseSystemOutGrid(grid);
          if (maybeSys.length > 0 && !loadedSysKeys.has(fKey)) {
            for (const row of maybeSys) sysRows.push(row);
            autoSysInBook += maybeSys.length;
            continue;
          }
          if (isAuxiliaryStaffSheet(grid)) pendingAuxErrors.push([relPath, sheetName, reason, gridPreview(grid)]);
          else errors.push([relPath, sheetName, reason, gridPreview(grid)]);
          continue;
        }
        let parsedList;
        if (tmpl === 'OST380') parsedList = parseOst380Sheet(grid, relPath, sheetName);
        else if (tmpl === 'OST150') parsedList = parseOst150Sheet(grid, relPath, sheetName);
        else parsedList = parseManualBorrowSheet(grid, relPath, sheetName);

        const nonZero = parsedList.filter(d => d.items && d.items.length > 0);
        if (!nonZero.length) {
          errors.push([relPath, sheetName, `识别为 ${tmpl}，但未提取到有效物料明细行`, gridPreview(grid)]);
          continue;
        }
        validDocsInBook += nonZero.length;
        for (const d of nonZero) newDocs.push(d);
      }
      if (autoSysInBook > 0) { loadedSysKeys.add(fKey); autoSysNames.push(`${relPath}(${autoSysInBook}行)`); }
      if (validDocsInBook === 0 && autoSysInBook === 0 && pendingAuxErrors.length > 0) {
        for (const pe of pendingAuxErrors) errors.push(pe);
      }
      if (!nonEmptyFound) errors.push([relPath, '-', '空文件（所有工作表均无内容）', '']);
    }

    let addedDocs = 0, updatedDocs = 0;
    for (const d of newDocs) {
      const r = upsertDocument(d);
      if (r.action === 'added') addedDocs++;
      else updatedDocs++;
    }

    let syncMsg = '';
    if (sysRows.length > 0) {
      const res = applySystemOutboundToLedger(sysRows);
      syncMsg = `🔄 材料出库单自动补单完成（读入 ${sysRows.length} 行${autoSysNames.length ? `，含自动分流 ${autoSysNames.join('、')}` : ''}）：回填待填单号 ${res.filledPending} 条 ｜ 手工单补单升级 ${res.upgradedManual} 条 ｜ 部分补单 ${res.partialFilled} 条 ｜ 跳过无关/已用 ${res.skippedSys} 行`;
      state.lastSyncSummary = syncMsg;
    } else if (newDocs.length > 0) {
      syncMsg = `📂 已追加领料单：新增 ${addedDocs} 份${updatedDocs ? ` / 合并更新 ${updatedDocs} 份` : ''}（当前永久总账共 ${state.docs.length} 份文件 / ${state.realDetailCount} 行明细）`;
      state.lastSyncSummary = syncMsg;
    }

    state.errors = errors;
    rebuildViews();
    persistLedger();

    if (errors.length > 0) {
      activeTab = 'errors';
      U.toast(`⚠️ 处理完成，但发现 ${errors.length} 处格式报错，请查看「格式报错」页签`, 'warn');
    } else if (syncMsg) {
      U.toast(syncMsg, 'success');
    }
    if (container) renderPanel(container);
  }

  // =========================================================================
  // 9. 导出 6 色原生 ExcelJS (.xlsx) + CSV
  // =========================================================================
  function rowCells(r) { return Array.isArray(r) ? r : r.cells; }
  function rowMeta(r) { return Array.isArray(r) ? null : r.meta; }

  function getCellColorKey(tabKey, colIdx, val, meta) {
    if (!meta || meta.isSep) return '';
    if (tabKey === 'details') {
      if (colIdx === 1 && meta.dateColor) return meta.dateColor;
      if (colIdx === 4 && meta.statusColor) return meta.statusColor;
      if (colIdx === 5) {
        if (val === '配件') return 'purple';
        if (val === '手工单') return 'red';
        if (val === '待填单号') return 'teal';
        if (meta.statusColor === 'yellow') return 'yellow';
      }
      if (colIdx === 15 && meta.remarkColor) return meta.remarkColor;
      if (colIdx === 16 && meta.issueColor) return meta.issueColor;
    } else if (tabKey === 'fileSummary') {
      if (colIdx === 1 && meta.dateColor) return meta.dateColor;
      if (colIdx === 5 && meta.statusColor) return meta.statusColor;
      if (colIdx === 6 && val === '配件') return 'purple';
      if (colIdx === 6 && val === '手工单') return 'red';
      if (colIdx === 6 && val === '待填单号') return 'teal';
      if (colIdx === 14 && meta.issueColor) return meta.issueColor;
    }
    return '';
  }

  async function exportLedgerXlsx() {
    if (!state.docs.length) return;
    if (strictMode && state.errors.length > 0) {
      U.toast('严格模式下存在格式报错，请先处理报错或取消勾选“严格模式”', 'warn');
      return;
    }
    const sheetsCfg = [
      { tabKey: 'details', title: TAB_TITLES.details, headers: HEADERS.details, widths: COL_WIDTHS_EXCEL.details, rows: state.details },
      { tabKey: 'fileSummary', title: TAB_TITLES.fileSummary, headers: HEADERS.fileSummary, widths: COL_WIDTHS_EXCEL.fileSummary, rows: state.fileSummary }
    ];
    if (state.errors.length) {
      sheetsCfg.push({ tabKey: 'errors', title: TAB_TITLES.errors, headers: HEADERS.errors, widths: COL_WIDTHS_EXCEL.errors, rows: state.errors });
    }
    const todayTag = U.localTodayStr();
    const outName = `OST领料总账_${todayTag}.xlsx`;

    if (window.ExcelJS) {
      try {
        const wb = new window.ExcelJS.Workbook();
        const thinB = {
          top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
          right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
        };
        for (const sc of sheetsCfg) {
          const ws = wb.addWorksheet(sc.title.slice(0, 31));
          ws.columns = sc.widths.map(w => ({ width: w }));
          const hr = ws.addRow(sc.headers);
          hr.height = 22;
          hr.eachCell({ includeEmpty: true }, c => {
            c.font = { name: '微软雅黑', size: 10, bold: true, color: { argb: 'FF1E293B' } };
            c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFD9E1F2' } };
            c.alignment = { horizontal: 'left', vertical: 'middle' };
            c.border = thinB;
            c.numFmt = '@';
          });
          for (const r of sc.rows) {
            const cells = rowCells(r);
            const meta = rowMeta(r);
            if (meta && meta.isSep) {
              const sr = ws.addRow(cells.map(() => ''));
              sr.height = 8;
              sr.eachCell({ includeEmpty: true }, c => {
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE2E8F0' } };
              });
              continue;
            }
            const er = ws.addRow(cells.map(v => String(v ?? '')));
            er.height = 19;
            er.eachCell({ includeEmpty: true }, (c, colNo) => {
              const colIdx = colNo - 1;
              const val = String(cells[colIdx] ?? '');
              const ck = getCellColorKey(sc.tabKey, colIdx, val, meta);
              const cm = ck ? COLOR_MAP[ck] : null;
              c.font = { name: '微软雅黑', size: 10, bold: Boolean(cm), color: { argb: cm ? cm.font : 'FF1E293B' } };
              if (cm) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: cm.fill } };
              c.alignment = { horizontal: 'left', vertical: 'middle', wrapText: false };
              c.border = thinB;
              c.numFmt = '@';
            });
          }
          ws.views = [{ state: 'frozen', ySplit: 1 }];
        }
        const buf = await wb.xlsx.writeBuffer();
        const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url; a.download = outName;
        document.body.appendChild(a); a.click();
        setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
        U.toast(`✅ 已导出《${outName}》（${state.docs.length} 份文件 / ${state.realDetailCount} 行明细 · 6色标注 + 全列文本锁前导0）`, 'success');
        return;
      } catch (err) {
        console.warn('[OST Ledger ExcelJS fallback]', err);
      }
    }
    U.exportWorkbook(
      sheetsCfg.map(sc => ({ name: sc.title, headers: sc.headers, rows: sc.rows.map(r => rowCells(r)), textCols: sc.headers.map((_, i) => i) })),
      outName
    );
    U.toast(`✅ 已导出《${outName}》`, 'success');
  }

  function exportCsv(filename, headers, rows) {
    const csvEsc = v => { const s = String(v ?? ''); return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s; };
    const lines = [headers.map(csvEsc).join(',')];
    for (const r of rows) lines.push(rowCells(r).map(csvEsc).join(','));
    const blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url; a.download = filename;
    document.body.appendChild(a); a.click();
    setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1200);
  }

  async function collectDroppedFiles(dataTransfer) {
    const items = dataTransfer && dataTransfer.items;
    if (!items || !items.length || !items[0].webkitGetAsEntry) return Array.from((dataTransfer && dataTransfer.files) || []);
    const collected = [];
    async function traverse(entry, pathPrefix) {
      if (entry.isFile) {
        const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
        if (pathPrefix) file._relPath = pathPrefix + file.name;
        collected.push(file);
      } else if (entry.isDirectory) {
        const reader = entry.createReader();
        while (true) {
          const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
          if (!batch.length) break;
          for (const child of batch) await traverse(child, pathPrefix + entry.name + '/');
        }
      }
    }
    for (let i = 0; i < items.length; i++) {
      const entry = items[i].webkitGetAsEntry();
      if (entry) await traverse(entry, '');
    }
    return collected;
  }

  // =========================================================================
  // 10. 持续更新型永久总账 UI 渲染
  // =========================================================================
  function getFilteredRows(tabKey) {
    const q = searchQuery.trim().toLowerCase();
    let rows = state[tabKey] || [];
    const hasFilter = (tabKey !== 'errors' && natureFilter !== 'ALL') || Boolean(q);
    if (!hasFilter) return rows;
    return rows.filter(r => {
      const meta = rowMeta(r);
      if (meta && meta.isSep) return false;
      if (tabKey !== 'errors' && natureFilter !== 'ALL') {
        if (natureFilter === 'GREEN' && (!meta || meta.statusColor !== 'green')) return false;
        if (natureFilter === 'PENDING_CK' && (!meta || !meta.isPendingCk)) return false;
        if (natureFilter === 'YELLOW' && (!meta || meta.statusColor !== 'yellow')) return false;
        if (natureFilter === 'ORANGE' && (!meta || meta.statusColor !== 'orange')) return false;
        if (natureFilter === 'RED' && (!meta || meta.statusColor !== 'red')) return false;
        if (natureFilter === 'ACCESSORY' && (!meta || !meta.isAccessory)) return false;
        if (natureFilter === 'RESTOCKED' && (!meta || !meta.isRestocked)) return false;
        if (natureFilter === 'NO_CODE' && (!meta || !meta.isNoCode)) return false;
        if (natureFilter === 'PARTIAL_BOX' && (!meta || !meta.isPartialBox)) return false;
        if (natureFilter === 'ISSUE' && (!meta || !meta.hasIssue)) return false;
      }
      if (q) return rowCells(r).some(cell => String(cell).toLowerCase().includes(q));
      return true;
    });
  }

  function renderPanel(container) {
    if (!container) return;
    lastMountContainer = container;
    const filtered = getFilteredRows(activeTab);
    const dataCount = filtered.filter(r => !(rowMeta(r) && rowMeta(r).isSep)).length;
    const blocked = strictMode && state.errors.length > 0;
    const hasData = state.docs.length > 0;

    const segChip = (key, label, count, dotColor = '', accent = '') => {
      const active = natureFilter === key;
      const numStr = count === null || count === undefined ? '' : ` <b style="font-variant-numeric:tabular-nums;">${count}</b>`;
      const baseStyle = active
        ? 'background:#1e293b;color:#fff;border-color:#1e293b;font-weight:700;'
        : (accent === 'blue' && count > 0
            ? 'background:#eff6ff;color:#1d4ed8;border-color:#93c5fd;font-weight:600;'
            : (accent === 'amber' && count > 0
                ? 'background:#fffbeb;color:#92400e;border-color:#fcd34d;font-weight:600;'
                : 'background:#fff;color:#334155;border-color:#e2e8f0;'));
      const dot = dotColor ? `<i style="display:inline-block;width:7px;height:7px;border-radius:999px;background:${active ? '#fff' : dotColor};"></i>` : '';
      return `<button type="button" class="ol-seg-chip ol-filter-pill" data-filter="${key}" style="${baseStyle}">${dot}<span>${label}</span>${numStr}</button>`;
    };

    const alerts = state.healthAlerts || [];
    const errAlerts = alerts.filter(a => a.level === 'error');
    const warnAlerts = alerts.filter(a => a.level === 'warn');

    container.innerHTML = `
      <style>
        #ol-main-panel { padding: 12px 14px !important; }
        .ol-head-row { display:flex; align-items:center; justify-content:space-between; gap:10px; flex-wrap:wrap; padding-bottom:10px; border-bottom:1px solid #e2e8f0; }
        .ol-nav-row { display:flex; align-items:center; gap:8px; flex-wrap:wrap; margin-top:10px; }
        .ol-strip { display:flex; align-items:center; gap:5px; flex-wrap:wrap; margin:8px 0 10px; padding:6px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:9px; }
        .ol-seg-chip { display:inline-flex; align-items:center; gap:5px; height:27px; padding:0 10px; border-radius:7px; border:1px solid #e2e8f0; font-size:12px; cursor:pointer; white-space:nowrap; transition:background .12s,border-color .12s; }
        .ol-seg-chip:hover { border-color:#94a3b8; }
        .ol-row-acts { display:inline-flex; align-items:center; gap:3px; }
        .ol-row-acts button { opacity:.68; border:1px solid #cbd5e1; background:#fff; border-radius:4px; padding:0 3px; font-size:10.5px; cursor:pointer; line-height:1.35; }
        #ol-table-box tr:hover .ol-row-acts button { opacity:1; }
        .ol-nocode-pill { display:inline-block; padding:1px 7px; border-radius:4px; border:1px dashed #f59e0b; background:#fffbeb; color:#b45309; font-size:11px; font-weight:600; }
      </style>
      <div class="panel" id="ol-main-panel">
        <!-- 第 1 行：标题 + 单行核心操作栏 -->
        <div class="ol-head-row">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="font-size:15px;font-weight:800;color:#0f172a;">📒 OST 永久总账</span>
            <span class="pill pill-blue" style="font-size:11.5px;">${state.docs.length} 单 · ${state.realDetailCount} 行</span>
          </div>
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn-sm" id="ol-pick-req-files">📂 导入清单</button>
            <button type="button" class="btn-sm" id="ol-pick-sys-files">🔄 导入出库单</button>
            <button type="button" class="btn-sm" id="ol-auto-code" ${!hasData ? 'disabled' : ''} style="${state.noCodeRows ? 'background:#fffbeb;color:#92400e;border-color:#f59e0b;font-weight:700;' : ''}">🔎 补编码${state.noCodeRows ? ` (${state.noCodeRows})` : ''}</button>
            <button type="button" class="btn-sm" id="ol-fill-ck" ${!hasData ? 'disabled' : ''} style="${state.pendingCkRows ? 'background:#2563eb;color:#fff;border-color:#2563eb;font-weight:700;' : ''}">✏️ 填单号${state.pendingCkRows ? ` (${state.pendingCkRows})` : ''}</button>
            <button type="button" class="btn-sm btn-success" id="ol-exp-xlsx" ${!hasData || blocked ? 'disabled' : ''}>💾 导出</button>
            <button type="button" class="btn-sm" id="ol-tools-btn">⚙️ 更多</button>
            <input type="file" id="ol-in-sys-files" multiple accept=".xlsx,.xls,.csv" class="hidden-input" />
            <input type="file" id="ol-in-req-files" multiple accept=".xlsx,.xls,.csv" class="hidden-input" />
            <input type="file" id="ol-in-req-folder" webkitdirectory directory multiple class="hidden-input" />
          </div>
        </div>

        <!-- ⚙️ 更多工具箱 -->
        <div id="ol-tools-vault" style="display:none;flex-direction:column;gap:10px;width:100%;">
          <div style="display:flex;flex-wrap:wrap;gap:8px;align-items:center;">
            <button type="button" class="btn" id="ol-pick-req-folder">📁 追加文件夹</button>
            <button type="button" class="btn" id="ol-add-row" style="background:#f0fdf4;color:#047857;border-color:#86efac;font-weight:700;">➕ 新增一行</button>
            ${state.restockedRows ? `<button type="button" class="btn ol-alert-copy-restocked" style="background:#eff6ff;color:#1d4ed8;border-color:#93c5fd;font-weight:700;">📋 复制可补清单 (${state.restockedRows})</button>` : ''}
            <button type="button" class="btn" id="ol-copy-cur" ${!dataCount ? 'disabled' : ''}>📋 复制表格</button>
            <button type="button" class="btn" id="ol-exp-csv" ${!dataCount ? 'disabled' : ''}>📄 导出 CSV</button>
            <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;color:#475569;cursor:pointer;padding:6px 10px;border:1px solid #cbd5e1;border-radius:8px;background:#f8fafc;">
              <input type="checkbox" id="ol-strict" ${strictMode ? 'checked' : ''} />
              <span>严格校验</span>
            </label>
            ${hasData ? `<button type="button" class="btn btn-danger" id="ol-clear-all" style="margin-left:auto;">🗑️ 清空总账</button>` : ''}
          </div>
          <div style="display:flex;gap:10px;flex-wrap:wrap;align-items:center;padding:8px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:11.5px;color:#475569;">
            <b>图例：</b>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#dcfce7;border:1px solid #86efac;margin-right:3px;"></i>系统出库单</span>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#e0f2fe;border:1px solid #7dd3fc;margin-right:3px;"></i>待填单号</span>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#fef9c3;border:1px solid #fde047;margin-right:3px;"></i>手工单已补单</span>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#dbeafe;border:1px solid #93c5fd;margin-right:3px;"></i>可补系统单</span>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#ffedd5;border:1px solid #fdba74;margin-right:3px;"></i>部分出库</span>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#fee2e2;border:1px solid #fca5a5;margin-right:3px;"></i>手工单</span>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#f3e8ff;border:1px solid #d8b4fe;margin-right:3px;"></i>异常标注</span>
          </div>
        </div>

        ${state.lastSyncSummary ? `
          <div style="margin-top:8px;padding:6px 10px;border-radius:7px;border:1px solid #bbf7d0;background:#ecfdf5;color:#065f46;font-size:12px;font-weight:600;display:flex;justify-content:space-between;align-items:center;gap:8px;">
            <span>${U.escHtml(state.lastSyncSummary)}</span>
            <button type="button" id="ol-dismiss-sync" style="border:none;background:none;color:#065f46;font-weight:800;cursor:pointer;padding:0 4px;">×</button>
          </div>
        ` : ''}

        ${state.errors.length > 0 ? `
          <div style="margin-top:8px;padding:6px 10px;border-radius:7px;border:1px solid #fca5a5;background:#fee2e2;color:#991b1b;font-size:12px;font-weight:600;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <span>${blocked ? `⛔ 格式报错 ${state.errors.length} 处` : `⚠️ 格式报错 ${state.errors.length} 处`}</span>
            <div style="display:flex;gap:6px;">
              <button type="button" class="btn-sm" id="ol-jump-err" style="background:#dc2626;color:#fff;border-color:#dc2626;">查看报错</button>
              <button type="button" class="btn-sm" id="ol-clr-err">清空</button>
            </div>
          </div>
        ` : ''}

        <!-- 第 2 行：视图切换 + 搜索 + 折叠待办入口 -->
        <div class="ol-nav-row">
          <div id="ol-view-tabs" class="wb-flip-tabs" style="display:inline-flex;gap:4px;flex-wrap:wrap;">
            <button type="button" class="btn-sm ${activeTab === 'details' ? 'btn-primary' : ''}" id="ol-tab-details" data-tab="details">总账明细</button>
            <button type="button" class="btn-sm ${activeTab === 'fileSummary' ? 'btn-primary' : ''}" id="ol-tab-summary" data-tab="fileSummary">按文件汇总 (${state.docs.length})</button>
            ${state.errors.length ? `<button type="button" class="btn-sm ${activeTab === 'errors' ? 'btn-primary' : ''}" id="ol-tab-errors" data-tab="errors" style="${activeTab !== 'errors' ? 'background:#fee2e2;color:#991b1b;border-color:#fca5a5;' : ''}">报错 (${state.errors.length})</button>` : ''}
          </div>
          <input type="text" id="ol-search" value="${U.escHtml(searchQuery)}" placeholder="搜日期 / 单位 / 领料人 / 单号 / 编码" style="height:30px;padding:0 10px;min-width:200px;flex:1;max-width:340px;border:1px solid #cbd5e1;border-radius:7px;font-size:12.5px;" />
          <div style="margin-left:auto;display:inline-flex;align-items:center;gap:8px;font-size:12px;color:#64748b;">
            <span>共 <b>${dataCount}</b> 条</span>
            ${hasData && alerts.length > 0 ? `<button type="button" class="btn-sm" id="ol-alerts-toggle" style="height:26px;padding:0 9px;border-color:${errAlerts.length ? '#fca5a5' : '#fcd34d'};background:${errAlerts.length ? '#fef2f2' : '#fffbeb'};color:${errAlerts.length ? '#991b1b' : '#92400e'};font-weight:700;">⚠️ 待办 ${alerts.length}${alertsExpanded ? ' ▴' : ' ▾'}</button>` : ''}
          </div>
        </div>

        ${hasData && alerts.length > 0 && alertsExpanded ? (() => {
          const borderCol = errAlerts.length ? '#fca5a5' : (warnAlerts.length ? '#fcd34d' : '#93c5fd');
          const bgCol = errAlerts.length ? '#fef2f2' : (warnAlerts.length ? '#fffbeb' : '#eff6ff');
          return `<div style="margin-top:8px;padding:8px 10px;border-radius:8px;border:1px solid ${borderCol};background:${bgCol};display:flex;flex-direction:column;gap:6px;font-size:12px;">
            ${alerts.map((a, idx) => {
              const icon = a.level === 'error' ? '🔴' : (a.level === 'warn' ? '🟠' : '🔵');
              const txtCol = a.level === 'error' ? '#991b1b' : (a.level === 'warn' ? '#92400e' : '#1e40af');
              return `<div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:5px 9px;border-radius:6px;background:rgba(255,255,255,.92);border:1px solid rgba(148,163,184,.25);">
                <div style="flex:1;min-width:200px;line-height:1.4;">
                  <b style="color:${txtCol};">${icon} ${U.escHtml(a.title)}</b>
                  <span style="color:#475569;margin-left:6px;">${U.escHtml(a.detail)}</span>
                </div>
                <div style="display:flex;gap:5px;flex-shrink:0;">
                  ${a.action === 'fill_code' ? `<button type="button" class="btn-sm ol-alert-fill-code" style="background:#d97706;color:#fff;border-color:#d97706;font-weight:700;">补编码</button>` : ''}
                  ${a.action === 'fill_ck' ? `<button type="button" class="btn-sm ol-alert-fill-ck" style="background:#2563eb;color:#fff;border-color:#2563eb;font-weight:700;">填单号</button>` : ''}
                  ${a.action === 'copy_restocked' ? `<button type="button" class="btn-sm ol-alert-copy-restocked" style="background:#0f766e;color:#fff;border-color:#0f766e;font-weight:700;">复制清单</button>` : ''}
                  <button type="button" class="btn-sm ol-alert-locate" data-idx="${idx}" style="background:#fff;color:#1e293b;border-color:#cbd5e1;">筛选</button>
                </div>
              </div>`;
            }).join('')}
          </div>`;
        })() : ''}

        <!-- 第 3 行：合并后的单行统计 + 状态筛选条（每个数字仅出现 1 次） -->
        ${activeTab !== 'errors' ? `
          <div class="ol-strip">
            ${segChip('ALL', '全部', state.realDetailCount)}
            ${segChip('GREEN', '系统单', state.sysNormalRows, '#16a34a')}
            ${segChip('PENDING_CK', '待填单号', state.pendingCkRows, '#0284c7', state.pendingCkRows ? 'blue' : '')}
            ${segChip('YELLOW', '已补单', state.suppRows, '#ca8a04')}
            ${segChip('ORANGE', '部分出库', state.partialRows, '#ea580c')}
            ${segChip('RED', '手工单', state.manualRows, '#dc2626')}
            ${segChip('ACCESSORY', '配件', state.accessoryRows || 0, '#9333ea')}
            ${segChip('RESTOCKED', '可补', state.restockedRows || 0, '#2563eb', 'blue')}
            ${segChip('NO_CODE', '无编码', state.noCodeRows || 0, '#d97706', 'amber')}
            ${segChip('PARTIAL_BOX', '混合箱', state.partialBoxRows || 0, '#f97316')}
            ${segChip('ISSUE', '异常', state.issueRows || 0, '#9333ea')}
          </div>
        ` : '<div style="height:8px;"></div>'}

        <div id="ol-table-box"></div>
      </div>
    `;

    U.wireToolsTrigger(container, '#ol-tools-btn', '#ol-tools-vault', 'OST 永久总账 · 工具箱', '');

    const inSys = container.querySelector('#ol-in-sys-files');
    const inReq = container.querySelector('#ol-in-req-files');
    const inFolder = container.querySelector('#ol-in-req-folder');
    const mainPanel = container.querySelector('#ol-main-panel');

    container.querySelector('#ol-pick-sys-files').onclick = e => { e.stopPropagation(); inSys.click(); };
    container.querySelector('#ol-auto-code').onclick = e => { e.stopPropagation(); openAutoCodeModal(container, ''); };
    container.querySelector('#ol-fill-ck').onclick = e => { e.stopPropagation(); openFillDocCkModal('', container); };
    container.querySelector('#ol-pick-req-files').onclick = e => { e.stopPropagation(); inReq.click(); };
    container.querySelector('#ol-pick-req-folder').onclick = e => { e.stopPropagation(); inFolder.click(); };

    inSys.onchange = async () => {
      const files = Array.from(inSys.files || []);
      inSys.value = '';
      if (files.length) await ingestFilesIntoLedger(files, 'sys_backfill', container);
    };
    inReq.onchange = async () => {
      const files = Array.from(inReq.files || []);
      inReq.value = '';
      if (files.length) await ingestFilesIntoLedger(files, 'req_append', container);
    };
    inFolder.onchange = async () => {
      const files = Array.from(inFolder.files || []);
      inFolder.value = '';
      if (files.length) await ingestFilesIntoLedger(files, 'req_append', container);
    };

    if (mainPanel) {
      mainPanel.addEventListener('dragover', e => { e.preventDefault(); mainPanel.style.outline = '2px dashed #2563eb'; });
      mainPanel.addEventListener('dragleave', e => { if (!mainPanel.contains(e.relatedTarget)) mainPanel.style.outline = ''; });
      mainPanel.addEventListener('drop', async e => {
        e.preventDefault(); e.stopPropagation();
        mainPanel.style.outline = '';
        const files = await collectDroppedFiles(e.dataTransfer);
        if (files.length) await ingestFilesIntoLedger(files, 'req_append', container);
      });
    }

    const btnAlertsToggle = container.querySelector('#ol-alerts-toggle');
    if (btnAlertsToggle) btnAlertsToggle.onclick = () => { alertsExpanded = !alertsExpanded; renderPanel(container); };

    const btnDismiss = container.querySelector('#ol-dismiss-sync');
    if (btnDismiss) btnDismiss.onclick = () => { state.lastSyncSummary = ''; persistLedger(); renderPanel(container); };

    const btnClrErr = container.querySelector('#ol-clr-err');
    if (btnClrErr) btnClrErr.onclick = () => { state.errors = []; if (activeTab === 'errors') activeTab = 'details'; persistLedger(); renderPanel(container); };

    const btnJumpErr = container.querySelector('#ol-jump-err');
    if (btnJumpErr) btnJumpErr.onclick = () => { activeTab = 'errors'; curPage = 1; renderPanel(container); };

    container.querySelectorAll('.ol-alert-fill-code').forEach(btn => {
      btn.onclick = () => openAutoCodeModal(container, '');
    });
    container.querySelectorAll('.ol-alert-fill-ck').forEach(btn => {
      btn.onclick = () => openFillDocCkModal('', container);
    });
    container.querySelectorAll('.ol-alert-copy-restocked').forEach(btn => {
      btn.onclick = () => copyRestockedTsv();
    });
    container.querySelectorAll('.ol-alert-locate').forEach(btn => {
      btn.onclick = () => {
        const a = (state.healthAlerts || [])[Number(btn.dataset.idx)];
        if (!a) return;
        activeTab = 'details';
        natureFilter = a.filter || 'ALL';
        searchQuery = a.searchTerm || '';
        curPage = 1;
        renderPanel(container);
      };
    });

    const btnClrAll = container.querySelector('#ol-clear-all');
    if (btnClrAll) btnClrAll.onclick = () => {
      if (!confirm(`确定要清空永久总账中的全部 ${state.docs.length} 份文件（${state.realDetailCount} 行）吗？`)) return;
      state.docs = []; state.errors = []; state.lastSyncSummary = '';
      rebuildViews();
      persistLedger();
      renderPanel(container);
      U.toast('🗑️ 已清空永久领料总账', 'info');
    };

    container.querySelector('#ol-strict').onchange = e => { strictMode = !!e.target.checked; persistLedger(); renderPanel(container); };
    container.querySelector('#ol-tab-details').onclick = () => { activeTab = 'details'; curPage = 1; renderPanel(container); };
    container.querySelector('#ol-tab-summary').onclick = () => { activeTab = 'fileSummary'; curPage = 1; renderPanel(container); };
    if (U.attachFlipTabs) {
      U.attachFlipTabs(container.querySelector('#ol-view-tabs'), { storageKey: 'wb_ol_view_tabs_v1', activeId: activeTab });
    }
    const tabErr = container.querySelector('#ol-tab-errors');
    if (tabErr) tabErr.onclick = () => { activeTab = 'errors'; curPage = 1; renderPanel(container); };

    const searchIn = container.querySelector('#ol-search');
    let searchTmr = null;
    searchIn.oninput = e => {
      searchQuery = e.target.value; curPage = 1;
      clearTimeout(searchTmr);
      searchTmr = setTimeout(() => renderTableInto(container.querySelector('#ol-table-box'), container), 140);
    };

    container.querySelectorAll('.ol-filter-pill').forEach(btn => {
      btn.onclick = () => { natureFilter = btn.dataset.filter; curPage = 1; renderPanel(container); };
    });

    container.querySelector('#ol-add-row').onclick = () => openAddRowModal(container);
    container.querySelector('#ol-copy-cur').onclick = async () => {
      const rows = getFilteredRows(activeTab).filter(r => !(rowMeta(r) && rowMeta(r).isSep));
      if (!rows.length) return;
      await U.copyAsTSV(HEADERS[activeTab], rows.map(r => rowCells(r)), true);
      U.toast(`📋 已复制当前【${TAB_TITLES[activeTab]}】${rows.length} 行（可直接粘贴到 Excel）`, 'success');
    };
    container.querySelector('#ol-exp-xlsx').onclick = () => exportLedgerXlsx();
    container.querySelector('#ol-exp-csv').onclick = () => {
      const rows = getFilteredRows(activeTab);
      exportCsv(`OST领料_${TAB_TITLES[activeTab]}.csv`, HEADERS[activeTab], rows);
      U.toast(`✅ 已导出 ${TAB_TITLES[activeTab]} CSV`, 'success');
    };

    renderTableInto(container.querySelector('#ol-table-box'), container);
  }

  function renderTableInto(box, container) {
    if (!box) return;
    if (activeTab !== 'errors' && !state.docs.length) {
      box.innerHTML = `<div style="padding:36px 16px;text-align:center;color:#94a3b8;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:10px;font-size:12.5px;">暂无记录</div>`;
      return;
    }
    const headers = HEADERS[activeTab];
    const filtered = getFilteredRows(activeTab);
    const plainRows = filtered.map(r => rowCells(r));
    const tabSnap = activeTab;

    U.renderPagedTable(box, {
      headers,
      rows: plainRows,
      page: curPage,
      pageSize: 150,
      rowClassFn: (_row, absIdx) => {
        const meta = rowMeta(filtered[absIdx]);
        return (meta && meta.isSep) ? 'ost-lg-sep-row' : '';
      },
      canEditCell: (absIdx, colIdx) => {
        const meta = rowMeta(filtered[absIdx]);
        return tabSnap === 'details' && colIdx >= 1 && Boolean(meta && !meta.isSep && meta.docId && meta.itemUid);
      },
      onCellEdit: (absIdx, colIdx, newVal) => {
        const meta = rowMeta(filtered[absIdx]);
        if (meta && meta.docId && meta.itemUid) {
          applyInlineCellEdit(meta.docId, meta.itemUid, colIdx, newVal, container);
        }
      },
      cellRenderFn: (val, _row, absIdx, colIdx) => {
        const meta = rowMeta(filtered[absIdx]);
        if (meta && meta.isSep) return '';
        const text = U.escHtml(val);
        const ck = getCellColorKey(tabSnap, colIdx, String(val), meta);
        const badgeHtml = (ck && COLOR_MAP[ck])
          ? `<span style="display:inline-block;padding:1px 7px;border-radius:4px;font-size:11.5px;font-weight:700;background:${COLOR_MAP[ck].bg};color:${COLOR_MAP[ck].fg};">${text}</span>`
          : text;

        // 明细表仅在行首「序号」列保留 1 组 ✏️ 编整行 / 🗑️ 删行（去掉「出库单号」列重复的 ✏️ 图标）
        if (tabSnap === 'details' && colIdx === 0 && meta && meta.docId && meta.itemUid) {
          return `<span class="ol-row-acts"><span>${text}</span><button type="button" class="ol-edit-row-btn" data-doc="${U.escHtml(meta.docId)}" data-uid="${U.escHtml(meta.itemUid)}" title="编辑本行">✏️</button><button type="button" class="ol-del-row-btn" data-doc="${U.escHtml(meta.docId)}" data-uid="${U.escHtml(meta.itemUid)}" title="删除此行" style="border-color:#fecaca;background:#fef2f2;color:#b91c1c;">🗑️</button></span>`;
        }
        // 明细表空物料编码直观标记为「待补」
        if (tabSnap === 'details' && colIdx === 6 && !String(val || '').trim()) {
          return `<span class="ol-nocode-pill">待补</span>`;
        }
        // 按文件汇总「来源文件」列附带 🔎补码（若有无编码）+ ✏️填单号 + 🗑️删单
        if (tabSnap === 'fileSummary' && colIdx === 13 && meta && meta.docId) {
          return `<span style="display:inline-flex;align-items:center;gap:4px;"><span>${text}</span>${meta.noCodeCount > 0 ? `<button type="button" class="ol-doc-code-btn" data-doc="${U.escHtml(meta.docId)}" title="匹配本单编码" style="border:1px solid #fcd34d;background:#fffbeb;color:#92400e;border-radius:4px;padding:0 5px;font-size:11px;cursor:pointer;">🔎补码</button>` : ''}<button type="button" class="ol-doc-ck-btn" data-doc="${U.escHtml(meta.docId)}" title="填写本单 CK 单号" style="border:1px solid #93c5fd;background:#eff6ff;color:#1d4ed8;border-radius:4px;padding:0 5px;font-size:11px;cursor:pointer;">✏️单号</button><button type="button" class="ol-doc-del-btn" data-doc="${U.escHtml(meta.docId)}" title="移除此文件" style="border:1px solid #fecaca;background:#fef2f2;color:#b91c1c;border-radius:4px;padding:0 5px;font-size:11px;cursor:pointer;">🗑️</button></span>`;
        }
        return badgeHtml;
      },
      onPageChange: pg => { curPage = pg; renderTableInto(box, container); }
    });

    box.onclick = e => {
      const editBtn = e.target.closest('.ol-edit-row-btn');
      if (editBtn) {
        e.stopPropagation();
        openEditRowModal(editBtn.dataset.doc, editBtn.dataset.uid, container);
        return;
      }
      const delBtn = e.target.closest('.ol-del-row-btn');
      if (delBtn) {
        e.stopPropagation();
        deleteItemRow(delBtn.dataset.doc, delBtn.dataset.uid, container);
        return;
      }
      const docCodeBtn = e.target.closest('.ol-doc-code-btn');
      if (docCodeBtn) {
        e.stopPropagation();
        openAutoCodeModal(container, docCodeBtn.dataset.doc);
        return;
      }
      const docCkBtn = e.target.closest('.ol-doc-ck-btn');
      if (docCkBtn) {
        e.stopPropagation();
        openFillDocCkModal(docCkBtn.dataset.doc, container);
        return;
      }
      const docDelBtn = e.target.closest('.ol-doc-del-btn');
      if (docDelBtn) {
        e.stopPropagation();
        const d = state.docs.find(x => x.id === docDelBtn.dataset.doc);
        if (!d) return;
        if (!confirm(`确定要从永久总账中删除《${d.sourceFile}》（${(d.items || []).length} 行）吗？`)) return;
        state.docs = state.docs.filter(x => x.id !== d.id);
        rebuildViews();
        persistLedger();
        renderPanel(container);
        U.toast(`🗑️ 已从总账移除《${d.sourceFile}》`, 'info');
      }
    };
  }

  window.OstLedgerV41 = {
    async mount(container) {
      await ensureHydrated();
      rebuildViews();
      renderPanel(container);
    },
    async addDroppedFiles(files, container) {
      await ensureHydrated();
      const targetBox = container || lastMountContainer;
      const allSys = files.every(f => /材料出库单|出库单列表/i.test(f.name || ''));
      await ingestFilesIntoLedger(files, allSys ? 'sys_backfill' : 'req_append', targetBox);
    },
    openP9SaveModal,
    openAutoCodeModal,
    openStockCodePicker,
    buildStockSearchIndex,
    matchStockCandidates,
    syncP9PayloadAuto,
    updateDocCkRealtime,
    getDocStatus,
    focusDoc,
    focusRestocked,
    getRestockSummary,
    copyRestockedTsv,
    refreshHealthWithStock,
    hasDocInLedger,
    async getStats() {
      await ensureHydrated();
      rebuildViews();
      const alerts = state.healthAlerts || [];
      return {
        docCount: state.docs.length,
        detailCount: state.realDetailCount,
        pendingCkRows: state.pendingCkRows,
        manualRows: state.manualRows,
        accessoryRows: state.accessoryRows || 0,
        noCodeRows: state.noCodeRows || 0,
        restockedRows: state.restockedRows || 0,
        restockedDocCount: state.restockedDocCount || 0,
        issueRows: state.issueRows,
        errorCount: alerts.filter(a => a.level === 'error').length + (state.errors || []).length,
        warnCount: alerts.filter(a => a.level === 'warn').length
      };
    },
    getSearchableRows() {
      return (state.details || []).filter(r => !(rowMeta(r) && rowMeta(r).isSep)).map(r => rowCells(r));
    }
  };
})();
