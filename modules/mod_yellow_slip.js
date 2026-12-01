/**
 * 独立模块：黄单回收核对（三路隔离：HJF CCHF / OST CK / 不在帐领用单 + 双台账支持 + Bradley局部二值化 + PaddleOCR ONNX 混合补刀 + 未识别页缩略图抽屉）
 * 与【16列精简与自取】100% 物理隔离、独立存储，互不覆盖。
 */
(function () {
  'use strict';

  const U = WB.Utils;
  const HEADERS_16 = [
    '库存组织', '单据号', '出库日期', '仓库', '出入库类型', '领料部门',
    '物料编码', '物料名称', '单位', '实发数量', '备注', '行备注',
    '是否配送', '黄单是否回收', '欠请购单', '货位编码'
  ];
  const COL_WIDTHS = [24, 22, 12, 10, 26, 18, 14, 22, 8, 12, 26, 32, 10, 14, 12, 18];
  const QUICK_REASONS = ['物资已领取', '自取延迟', '配送延迟', '开单延迟'];
  const DOC_REGEX = /(?:CCHF|CK)\d{10,22}(?![\-A-Z0-9])/gi;
  const PADDLE_MODE_KEY = 'wb_ys_paddle_mode_v1';

  let activeRoot = null;
  let ocrWorkers = null;
  let ocrIdleTimer = null;
  let paddleService = null;
  let paddleLoadingPromise = null;
  let paddleFailedReason = '';
  let paddleIdleTimer = null;

  // 内存态未识别页高清预览图缓存（不写入 IndexedDB，防止存储膨胀）
  const unrecPreviewCache = new Map(); // id -> { thumbUrl, fullCanvasDataUrl }

  function loadSavedPaddleMode() {
    try {
      const v = localStorage.getItem(PADDLE_MODE_KEY);
      if (v === 'auto' || v === 'off' || v === 'always') return v;
    } catch {}
    return 'auto';
  }

  function savePaddleMode(mode) {
    try { localStorage.setItem(PADDLE_MODE_KEY, mode); } catch {}
  }

  function scheduleOcrWorkerCleanup() {
    clearTimeout(ocrIdleTimer);
    ocrIdleTimer = setTimeout(async () => {
      if (state.scanning || !ocrWorkers || !ocrWorkers.length) return;
      const toKill = ocrWorkers;
      ocrWorkers = null;
      for (const w of toKill) {
        try { await w.terminate(); } catch (_) {}
      }
    }, 90000);
  }

  function schedulePaddleCleanup() {
    clearTimeout(paddleIdleTimer);
    paddleIdleTimer = setTimeout(async () => {
      if (state.scanning || !paddleService) return;
      const svc = paddleService;
      paddleService = null;
      try { if (typeof svc.destroy === 'function') await svc.destroy(); } catch (_) {}
    }, 90000);
  }

  let state = {
    rows: [],              // HJF / 主 16列黄单追踪表（原行序 100% 锁死）
    hasHeaderInSource: false,
    sourceName: '',
    ostRows: [],           // OST 16列黄单追踪表（独立原行序 100% 锁死）
    ostHasHeader: false,
    ostSourceName: '',
    activeLedger: 'hjf',   // 'hjf' | 'ost'
    recoveredSet: new Set(),
    ostRecoveredList: [],  // 分离出的全部 OST (CK纯数字) 单据 [{ doc, date, pageLabel, codes }]
    manualConfirmList: [], // 需人工确认消歧队列
    offLedgerList: [],     // 不在帐黄单回收记录（CK20xxxxxx-XXXX 借用单 & 无单号短编码）
    unrecognizedPages: [], // 未识别页清单 [{ id, pageLabel, snippet, dateHint }]
    pdfDateInfo: { start: '', end: '', dates: [] },
    paddleMode: loadSavedPaddleMode(), // 'auto' | 'off' | 'always'
    tailSearch: '',
    unrecReasons: {},      // { docNo: reasonText }
    showFilledUnrec: false,// 默认隐藏 N 列已有文字说明的单据，仅展示空白待填项
    filterMode: 'all',     // 'all' | 'delivery' | 'unrec' | 'rec'
    page: 1,
    pdfLog: '',
    scanning: false,
    _hydrated: false
  };

  function setGlobalBgPill(text, show = true, done = false) {
    const el = document.getElementById('wb-bg-pill');
    if (!el) return;
    if (!show) { el.style.display = 'none'; return; }
    el.dataset.targetMod = 'mod_yellow_slip';
    el.style.display = 'inline-block';
    el.style.background = done ? '#15803d' : '#1d4ed8';
    el.style.color = done ? '#dcfce7' : '#dbeafe';
    el.textContent = text;
  }

  function refreshIfVisible() {
    if (activeRoot && activeRoot.isConnected) {
      renderModule(activeRoot);
    }
  }

  function persistState() {
    WB.Store.save('mod_yellow_slip', {
      rows: state.rows,
      hasHeaderInSource: state.hasHeaderInSource,
      sourceName: state.sourceName,
      ostRows: state.ostRows,
      ostHasHeader: state.ostHasHeader,
      ostSourceName: state.ostSourceName,
      activeLedger: state.activeLedger,
      recoveredList: Array.from(state.recoveredSet),
      ostRecoveredList: state.ostRecoveredList,
      manualConfirmList: state.manualConfirmList,
      offLedgerList: state.offLedgerList,
      unrecognizedPages: state.unrecognizedPages.slice(0, 150),
      pdfDateInfo: state.pdfDateInfo,
      unrecReasons: state.unrecReasons,
      pdfLog: state.pdfLog
    });
  }

  async function hydrateState() {
    if (state.scanning || state._hydrated) return;
    const saved = await WB.Store.load('mod_yellow_slip');
    if (saved && !state.scanning) {
      state.rows = saved.rows || [];
      state.hasHeaderInSource = !!saved.hasHeaderInSource;
      state.sourceName = saved.sourceName || '';
      state.ostRows = saved.ostRows || [];
      state.ostHasHeader = !!saved.ostHasHeader;
      state.ostSourceName = saved.ostSourceName || '';
      state.activeLedger = (saved.activeLedger === 'ost' && state.ostRows.length > 0) ? 'ost' : 'hjf';
      state.recoveredSet = new Set(saved.recoveredList || []);
      state.ostRecoveredList = Array.isArray(saved.ostRecoveredList) ? saved.ostRecoveredList : [];
      state.manualConfirmList = Array.isArray(saved.manualConfirmList) ? saved.manualConfirmList : [];
      state.offLedgerList = Array.isArray(saved.offLedgerList) ? saved.offLedgerList : [];
      state.unrecognizedPages = Array.isArray(saved.unrecognizedPages) ? saved.unrecognizedPages : [];
      state.pdfDateInfo = saved.pdfDateInfo || { start: '', end: '', dates: [] };
      state.unrecReasons = saved.unrecReasons || {};
      state.pdfLog = saved.pdfLog || '';
    }
    state._hydrated = true;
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

  function parseRows16FromAoa(aoa) {
    let hdrIdx = -1;
    for (let i = 0; i < Math.min(5, aoa.length); i++) {
      const line = aoa[i].map(v => U.cleanStr(v)).join(' ');
      if ((line.includes('单据号') || line.includes('出库单号')) && (line.includes('物料编码') || line.includes('仓库') || line.includes('黄单'))) {
        hdrIdx = i;
        break;
      }
    }

    let dataRows = hdrIdx >= 0 ? aoa.slice(hdrIdx + 1) : aoa.slice(0);
    while (dataRows.length > 0) {
      const last = dataRows[dataRows.length - 1];
      const firstCell = U.cleanStr(last[0]);
      if (firstCell === '合计' || firstCell === '总计' || last.every(v => !U.cleanStr(v))) {
        dataRows.pop();
      } else {
        break;
      }
    }

    const rows16 = [];
    if (hdrIdx >= 0) {
      const h = aoa[hdrIdx].map(v => U.cleanStr(v));
      const idxMap = [
        findCol(h, ['库存组织']),
        findCol(h, ['单据号', '出库单号']),
        findCol(h, ['出库日期', '单据日期', '日期']),
        findCol(h, ['仓库', '仓库名称']),
        findCol(h, ['出入库类型', '出库类型']),
        findCol(h, ['领料部门', '部门']),
        findCol(h, ['物料编码', '存货编码']),
        findCol(h, ['物料名称', '存货名称']),
        findCol(h, ['单位', '主单位']),
        findCol(h, ['实发数量', '出库数量']),
        findCol(h, ['备注']),
        findCol(h, ['行备注']),
        findCol(h, ['是否配送']),
        findCol(h, ['黄单是否回收']),
        findCol(h, ['欠请购单']),
        findCol(h, ['货位编码', '货位'])
      ];
      for (const r of dataRows) {
        if (r.every(v => !U.cleanStr(v))) continue;
        rows16.push([
          idxMap[0] >= 0 ? U.cleanStr(r[idxMap[0]]) : '',
          idxMap[1] >= 0 ? U.cleanStr(r[idxMap[1]]) : '',
          idxMap[2] >= 0 ? U.formatDate(r[idxMap[2]]) : '',
          idxMap[3] >= 0 ? U.cleanStr(r[idxMap[3]]) : '',
          idxMap[4] >= 0 ? U.cleanStr(r[idxMap[4]]) : '',
          idxMap[5] >= 0 ? U.cleanStr(r[idxMap[5]]) : '',
          idxMap[6] >= 0 ? U.formatCode(r[idxMap[6]]) : '',
          idxMap[7] >= 0 ? U.cleanStr(r[idxMap[7]]) : '',
          idxMap[8] >= 0 ? U.cleanStr(r[idxMap[8]]) : '',
          idxMap[9] >= 0 ? U.parseNum(r[idxMap[9]]) : 0,
          idxMap[10] >= 0 ? U.cleanStr(r[idxMap[10]]) : '',
          idxMap[11] >= 0 ? U.cleanStr(r[idxMap[11]]) : '',
          idxMap[12] >= 0 ? U.cleanStr(r[idxMap[12]]) : '',
          idxMap[13] >= 0 ? U.cleanStr(r[idxMap[13]]) : '',
          idxMap[14] >= 0 ? U.cleanStr(r[idxMap[14]]) : '',
          idxMap[15] >= 0 ? U.cleanStr(r[idxMap[15]]) : ''
        ]);
      }
    } else {
      for (const r of dataRows) {
        if (r.every(v => !U.cleanStr(v))) continue;
        rows16.push([
          U.cleanStr(r[0]),
          U.cleanStr(r[1]),
          U.formatDate(r[2]),
          U.cleanStr(r[3]),
          U.cleanStr(r[4]),
          U.cleanStr(r[5]),
          U.formatCode(r[6]),
          U.cleanStr(r[7]),
          U.cleanStr(r[8]),
          U.parseNum(r[9]),
          U.cleanStr(r[10]),
          U.cleanStr(r[11]),
          U.cleanStr(r[12]),
          U.cleanStr(r[13]),
          U.cleanStr(r[14]),
          U.cleanStr(r[15])
        ]);
      }
    }
    return { rows16, hasHeader: hdrIdx >= 0 };
  }

  /** 判断一张 16 列黄单表是 HJF(CCHF) 还是 OST(CK) */
  function detectTableSystem(rows16, fileName) {
    let cchfCnt = 0;
    let ckCnt = 0;
    for (let i = 0; i < Math.min(rows16.length, 80); i++) {
      const doc = U.cleanStr(rows16[i][1]).toUpperCase();
      if (doc.startsWith('CCHF')) cchfCnt++;
      else if (doc.startsWith('CK')) ckCnt++;
    }
    if (ckCnt > cchfCnt) return 'ost';
    if (cchfCnt > ckCnt) return 'hjf';
    if (/OST/i.test(fileName || '')) return 'ost';
    return 'hjf';
  }

  /** 支持同时或分别导入 HJF / OST 两份 16 列黄单追踪表，各自保持 1:1 原始行序 */
  async function loadYellowTable(file, forcedTarget = 'auto') {
    const parsed = await U.readSpreadsheet(file);
    const sn = parsed.sheetNames[0];
    const aoa = parsed.sheets[sn] || [];
    if (aoa.length === 0) throw new Error('黄单追踪表为空');

    const { rows16, hasHeader } = parseRows16FromAoa(aoa);
    const detected = forcedTarget === 'auto' ? detectTableSystem(rows16, file.name) : forcedTarget;

    if (detected === 'ost') {
      state.ostRows = rows16;
      state.ostHasHeader = hasHeader;
      state.ostSourceName = file.name;
      if (!state.rows.length) state.activeLedger = 'ost';
    } else {
      state.rows = rows16;
      state.hasHeaderInSource = hasHeader;
      state.sourceName = file.name;
      state.activeLedger = 'hjf';
    }
    state.page = 1;
    applyYellowAndReasons();
    persistState();
    const label = detected === 'ost' ? 'OST 黄单表 (CK)' : 'HJF 主黄单表 (CCHF)';
    U.toast(`${label} 载入成功：共 ${rows16.length} 行（${hasHeader ? '带表头' : '无表头直读，零吞行'}）`, 'success');
  }

  function applyYellowToRowList(rowList) {
    for (let i = 0; i < rowList.length; i++) {
      const row = rowList[i];
      const doc = U.cleanStr(row[1]).toUpperCase();
      if (!doc) continue;
      if (state.recoveredSet.has(doc)) {
        row[13] = '是';
      } else if (state.unrecReasons[doc] !== undefined && row[13] !== '是') {
        row[13] = state.unrecReasons[doc];
      }
    }
  }

  /** 仅回填 N 列（索引 13「黄单是否回收」），同时同步 HJF 与 OST 两份台账 */
  function applyYellowAndReasons() {
    applyYellowToRowList(state.rows);
    applyYellowToRowList(state.ostRows);
  }

  function normOcrDigits(s) {
    return String(s || '')
      .replace(/[OQD]/gi, '0')
      .replace(/[IlL|]/g, '1')
      .replace(/S/gi, '5')
      .replace(/B/g, '8')
      .replace(/G/g, '6')
      .replace(/Z/g, '2');
  }

  function extractFullDocsFromText(rawText) {
    const out = new Set();
    const fixYear = d => d.replace(/^(CCHF|CK)(2006|2016)/, '$12026');
    const compact = String(rawText || '').replace(/[\r\n\t ]+/g, '');
    (compact.match(DOC_REGEX) || []).forEach(m => out.add(fixYear(m.toUpperCase())));

    // 兼容表头褶皱导致前缀字符误识或中间断开（如 CCNF 20261130 00014855 / CK 20261130 00001234）
    const fuzzy = String(rawText || '').match(/(?:[CGOQ0]{2}[HNM][FEP]|C[KHX])\s*[0-9OILQD]{4,10}\s*[0-9OILQD]{4,14}/gi) || [];
    fuzzy.forEach(m => {
      const s = m.replace(/\s+/g, '').toUpperCase();
      if (s.length >= 14 && /^[CGOQ0]{2}[HNM][FEP]/.test(s)) {
        const digits = s.slice(4).replace(/[OQD]/g, '0').replace(/[IL]/g, '1');
        if (/^\d{10,22}$/.test(digits)) out.add(fixYear('CCHF' + digits));
      } else if (s.length >= 12 && /^C[KHX]/.test(s)) {
        const digits = s.slice(2).replace(/[OQD]/g, '0').replace(/[IL]/g, '1');
        if (/^\d{10,22}$/.test(digits)) out.add(fixYear('CK' + digits));
      }
    });
    return Array.from(out);
  }

  function splitDocsBySystem(docs) {
    const hjfDocs = [];
    const ostDocs = [];
    for (const d of (docs || [])) {
      const up = String(d || '').trim().toUpperCase();
      if (/^CCHF\d{10,22}$/.test(up)) hjfDocs.push(up);
      else if (/^CK\d{10,22}$/.test(up)) ostDocs.push(up);
    }
    return { hjfDocs, ostDocs };
  }

  /** 校验并规范化日期（只保留 2025~2027 真实合法日历日期；自动修正 OCR 把 2026 误读为 2006/2016） */
  function normalizeValidYearDate(yStr, mStr, dStr) {
    let y = Number(yStr);
    const m = Number(mStr);
    const d = Number(dStr);
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return '';
    if (m < 1 || m > 12 || d < 1 || d > 31) return '';
    if (y === 2006 || y === 2016) y = 2026;
    if (y < 2025 || y > 2027) return '';
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return '';
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function extractDatesFromTextAndDocs(rawText, docs) {
    const out = new Set();
    (docs || []).forEach(doc => {
      const m = String(doc || '').match(/(?:CCHF|CK)(20\d{2})(\d{2})(\d{2})/);
      if (m) {
        const valid = normalizeValidYearDate(m[1], m[2], m[3]);
        if (valid) out.add(valid);
      }
    });
    const textMatches = String(rawText || '').match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/g) || [];
    textMatches.forEach(s => {
      const m = s.match(/(20\d{2})[-/.](\d{1,2})[-/.](\d{1,2})/);
      if (m) {
        const valid = normalizeValidYearDate(m[1], m[2], m[3]);
        if (valid) out.add(valid);
      }
    });
    return Array.from(out).sort();
  }

  function extractDatesFromPdfFileNames(fileNames) {
    const out = new Set();
    const curYear = String(new Date().getFullYear());
    for (const fn of (fileNames || [])) {
      (String(fn).match(/(20\d{2})[.\-_](\d{1,2})[.\-_](\d{1,2})/g) || []).forEach(s => {
        const m = s.match(/(20\d{2})[.\-_](\d{1,2})[.\-_](\d{1,2})/);
        const d = m ? normalizeValidYearDate(m[1], m[2], m[3]) : '';
        if (d) out.add(d);
      });
      const mdRange = String(fn).match(/(\d{1,2})[.\-_月](\d{1,2})\s*[-~至到]\s*(\d{1,2})[.\-_月](\d{1,2})/);
      if (mdRange) {
        const d1 = normalizeValidYearDate(curYear, mdRange[1], mdRange[2]);
        const d2 = normalizeValidYearDate(curYear, mdRange[3], mdRange[4]);
        if (d1) out.add(d1);
        if (d2) out.add(d2);
      } else {
        const sameMRange = String(fn).match(/(\d{1,2})[.\-_月](\d{1,2})\s*[-~至到]\s*(\d{1,2})(?=[日号\D]|$)/);
        if (sameMRange) {
          const d1 = normalizeValidYearDate(curYear, sameMRange[1], sameMRange[2]);
          const d2 = normalizeValidYearDate(curYear, sameMRange[1], sameMRange[3]);
          if (d1) out.add(d1);
          if (d2) out.add(d2);
        } else {
          const singleMd = String(fn).match(/(?:^|[^\d])(\d{1,2})[.\-_月](\d{1,2})(?=[日号\D]|$)/);
          if (singleMd) {
            const d1 = normalizeValidYearDate(curYear, singleMd[1], singleMd[2]);
            if (d1) out.add(d1);
          }
        }
      }
    }
    return Array.from(out).sort();
  }

  /** 仅提取不在帐《物资领用单》借用单号（带连字符后缀如 CK20261201-E983BD01），绝不误抓 OST 正式出库单 */
  function extractCkBorrowDocs(rawText) {
    const out = new Set();
    const compact = String(rawText || '').replace(/\s+/g, '').toUpperCase();
    (compact.match(/CK20\d{6}-[A-Z0-9]{4,12}/g) || []).forEach(m => out.add(m.replace(/^CK(2006|2016)/, 'CK2026')));
    return Array.from(out);
  }

  function extractOffLedgerBinCodes(rawText) {
    const out = new Set();
    const matches = String(rawText || '').toUpperCase().match(/(?<![A-Z0-9])[A-Z]\d{5,6}(?![A-Z0-9])/g) || [];
    matches.forEach(c => out.add(c));
    return Array.from(out);
  }

  function recordOstSlip({ doc, date = '', pageLabel = '', codes = [] }) {
    const cleanDoc = String(doc || '').trim().toUpperCase();
    if (!/^CK\d{10,22}$/.test(cleanDoc)) return false;
    state.recoveredSet.add(cleanDoc);
    const existing = state.ostRecoveredList.find(x => x.doc === cleanDoc);
    if (existing) {
      if (!existing.date && date) existing.date = date;
      if (codes && codes.length) existing.codes = Array.from(new Set([...(existing.codes || []), ...codes]));
      return false;
    }
    state.ostRecoveredList.unshift({
      doc: cleanDoc,
      date: date || '',
      pageLabel: pageLabel || '',
      codes: Array.from(new Set(codes || []))
    });
    return true;
  }

  /**
   * 登记不在帐黄单回收：
   * 修复截断折叠 Bug：仅当 cleanDoc 是完整带连字符借用单号（CK20xxxxxx-XXXX）时按单号去重；
   * 若单号缺失或被褶皱截断，只按 pageLabel 去重，绝不把同一天多张不在帐领用单折叠成 1 张！
   */
  function recordOffLedgerSlip({ doc = '', date = '', dept = '', codes = [], pageLabel = '', note = '', source = 'pdf' }) {
    const cleanDoc = String(doc || '').trim().toUpperCase();
    const cleanDate = String(date || '').trim();
    const cleanCodes = Array.from(new Set((codes || []).map(c => String(c).trim().toUpperCase()).filter(Boolean)));
    if (!cleanDoc && !cleanCodes.length && source === 'pdf') return false;

    const isFullBorrowDoc = /^CK20\d{6}-[A-Z0-9]{4,12}$/.test(cleanDoc);
    const dup = state.offLedgerList.find(x =>
      (isFullBorrowDoc && x.doc === cleanDoc) ||
      (pageLabel && source === 'pdf' && x.pageLabel === pageLabel)
    );
    if (dup) return false;

    state.offLedgerList.unshift({
      id: 'off_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      doc: cleanDoc || '无单据号(不在帐)',
      date: cleanDate,
      dept: String(dept || '').trim() || (source === 'pdf' ? '不在帐领用单' : ''),
      codes: cleanCodes,
      pageLabel,
      note: String(note || '').trim(),
      source
    });
    return true;
  }

  function recordUnrecognizedPage(pageLabel, snippet, dateHint, thumbUrl, fullUrl) {
    if (state.unrecognizedPages.some(x => x.pageLabel === pageLabel)) return;
    const id = 'unrec_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6);
    state.unrecognizedPages.push({
      id,
      pageLabel,
      snippet: String(snippet || '').replace(/\s+/g, ' ').trim().slice(0, 140),
      dateHint: dateHint || ''
    });
    if (thumbUrl && unrecPreviewCache.size < 160) {
      unrecPreviewCache.set(id, { thumbUrl, fullUrl: fullUrl || thumbUrl });
    }
  }

  function extractTail5FromHeaderText(rawText) {
    const out = new Set();
    const lines = String(rawText || '').split(/[\r\n]+/);
    for (const line of lines) {
      const cleaned = line.replace(/(?<!\d)0[1-9]\d{8,9}(?!\d)/g, ' ');
      const toks = cleaned.match(/[0-9OQDIlLSBGZ|]{5,22}/g) || [];
      for (const tok of toks) {
        const n = normOcrDigits(tok);
        if (/^20\d{6}$/.test(n) || /^0[1-9]\d{8,9}$/.test(n)) continue;
        if (n.length >= 5) out.add(n.slice(-5));
      }
    }
    return Array.from(out);
  }

  function extractCodesFromText(rawText) {
    const out = new Set();
    const text = String(rawText || '');
    (text.match(/(?<!\d)0[1-9]\d{8,9}(?!\d)/g) || []).forEach(c => out.add(c));
    const lines = text.split(/[\r\n]+/);
    for (const line of lines) {
      const stripped = line.replace(/(?:[CGOQ0]{2}[HN][FEP]|C[KH])\s*[0-9OIL]{8,22}/gi, ' ');
      const solid = stripped.match(/[0-9OQDIlLSBGZ|]{10,12}/g) || [];
      for (const tok of solid) {
        const n = normOcrDigits(tok);
        if (/^0[1-9]\d{8,9}$/.test(n)) out.add(n);
        else if (/^[356789]00\d{7}$/.test(n)) out.add('0' + n);
      }
      const split = stripped.match(/[0OQ][1-9OQDIlLSBGZ|][0-9OQDIlLSBGZ|]{1,5}\s+[0-9OQDIlLSBGZ|]{4,8}/g) || [];
      for (const tok of split) {
        const n = normOcrDigits(tok).replace(/\s+/g, '');
        if (/^0[1-9]\d{8,9}$/.test(n)) out.add(n);
      }
    }
    return Array.from(out);
  }

  function codeMatchScore(tCode, pCodes) {
    if (!tCode || !pCodes || !pCodes.length) return 0;
    if (pCodes.includes(tCode)) return 10;
    const tLen = tCode.length;
    const tTail6 = tLen >= 8 ? tCode.slice(-6) : '';
    for (const pc of pCodes) {
      if (pc === tCode) return 10;
      if (pc.length === tLen && tLen >= 10) {
        let diff = 0;
        for (let i = 0; i < tLen; i++) {
          if (pc[i] !== tCode[i]) { diff++; if (diff > 1) break; }
        }
        if (diff === 1) return 6;
      }
      if (tTail6 && pc.length >= 9 && pc.slice(-6) === tTail6 && pc[0] === tCode[0]) return 6;
    }
    return 0;
  }

  /** 为当前已导入的全部台账（HJF + OST）建立统一的高速索引 */
  function buildYellowDocIndex() {
    const docMap = new Map();
    const tail5Map = new Map();
    const indexRowList = (rowList, sys) => {
      rowList.forEach(row => {
        const doc = U.cleanStr(row[1]).toUpperCase();
        if (!doc) return;
        if (!docMap.has(doc)) {
          const tail5 = doc.length >= 5 ? doc.slice(-5) : doc;
          docMap.set(doc, {
            doc,
            sys,
            tail5,
            date: U.cleanStr(row[2]),
            wh: U.cleanStr(row[3]) || '未知仓',
            dept: U.cleanStr(row[5]) || '未知车间',
            codes: new Set(),
            samples: [],
            rowCount: 0
          });
          if (tail5.length === 5) {
            if (!tail5Map.has(tail5)) tail5Map.set(tail5, []);
            tail5Map.get(tail5).push(doc);
          }
        }
        const rec = docMap.get(doc);
        rec.rowCount++;
        const code = U.formatCode(row[6]);
        if (/^0[1-9]\d{8,10}$/.test(code)) rec.codes.add(code);
        if (rec.samples.length < 4) rec.samples.push(`${row[7]}(${row[9]}${row[8]})`);
      });
    };
    indexRowList(state.rows, 'hjf');
    indexRowList(state.ostRows, 'ost');
    return { docMap, tail5Map };
  }

  /**
   * 褶皱黄单三路分离 + 三级精准裁决引擎：
   * 返回 { newlyRecovered, newlyOst, newlyAmbiguous, matchedAny }
   */
  function resolveYellowPageMatch(pageLabel, fullDocs, tail5s, pageCodes, docIndex, pageDate = '') {
    const { docMap, tail5Map } = docIndex;
    let newlyRecovered = 0;
    let newlyOst = 0;
    let newlyAmbiguous = 0;
    let matchedAny = false;

    const addRecovered = (doc) => {
      const up = String(doc || '').toUpperCase();
      if (!up) return;
      if (up.startsWith('CK') && /^CK\d{10,22}$/.test(up)) {
        if (recordOstSlip({ doc: up, date: pageDate, pageLabel, codes: pageCodes })) newlyOst++;
      }
      if (!state.recoveredSet.has(up)) {
        state.recoveredSet.add(up);
        newlyRecovered++;
      }
      state.manualConfirmList = state.manualConfirmList.filter(item =>
        !item.candidates.some(c => c.doc === up)
      );
      matchedAny = true;
    };

    const addAmbiguous = (tail5, matchedCodes, scoredCandidates) => {
      const sig = `${tail5 || 'CODE'}||${scoredCandidates.map(c => c.rec.doc).sort().join(',')}`;
      if (state.manualConfirmList.some(x => x.sig === sig)) { matchedAny = true; return; }
      state.manualConfirmList.push({
        id: 'amb_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        sig,
        pageLabel,
        tail5: tail5 || '',
        matchedCodes: Array.from(new Set(matchedCodes)).slice(0, 6),
        candidates: scoredCandidates.map(c => ({
          doc: c.rec.doc,
          dept: c.rec.dept,
          wh: c.rec.wh,
          date: c.rec.date,
          hitCount: c.hitCount,
          totalItems: c.rec.rowCount,
          samples: c.rec.samples
        }))
      });
      newlyAmbiguous++;
      matchedAny = true;
    };

    const { hjfDocs, ostDocs } = splitDocsBySystem(fullDocs);

    // 无论是否上传 OST 台账，只要扫出正规 OST 单号（CK+纯数字）都立即分离归档到 OST 独立池！
    ostDocs.forEach(d => {
      const wasNew = recordOstSlip({ doc: d, date: pageDate, pageLabel, codes: pageCodes });
      if (wasNew) newlyOst++;
      if (docMap.size === 0 || docMap.has(d)) {
        if (wasNew) newlyRecovered++;
      }
      matchedAny = true;
    });

    // Tier 1: HJF 完整单据号直接命中
    hjfDocs.forEach(d => {
      if (docMap.size === 0 || docMap.has(d)) {
        addRecovered(d);
      }
    });
    if (matchedAny || docMap.size === 0) return { newlyRecovered, newlyOst, newlyAmbiguous, matchedAny };

    // Tier 1.5: 完整单据号 1~2 位 OCR 容错匹配
    for (const d of (fullDocs || [])) {
      const up = d.toUpperCase();
      const fuzzyHits = [];
      docMap.forEach((rec, docKey) => {
        if (Math.abs(docKey.length - up.length) > 1) return;
        if (docKey.slice(0, 2) !== up.slice(0, 2)) return;
        const minL = Math.min(docKey.length, up.length);
        let diff = Math.abs(docKey.length - up.length);
        for (let i = 0; i < minL; i++) {
          if (docKey[i] !== up[i]) { diff++; if (diff > 2) break; }
        }
        if (diff <= 2) {
          let codeHits = 0;
          rec.codes.forEach(c => { if (codeMatchScore(c, pageCodes) > 0) codeHits++; });
          fuzzyHits.push({ rec, diff, codeHits });
        }
      });
      if (fuzzyHits.length === 1 && (fuzzyHits[0].diff <= 1 || fuzzyHits[0].codeHits >= 1)) {
        addRecovered(fuzzyHits[0].rec.doc);
      } else if (fuzzyHits.length >= 2) {
        const confirmed = fuzzyHits.filter(x => x.codeHits >= 1).sort((a, b) => b.codeHits - a.codeHits || a.diff - b.diff);
        if (confirmed.length === 1) addRecovered(confirmed[0].rec.doc);
      }
    }
    if (matchedAny) return { newlyRecovered, newlyOst, newlyAmbiguous, matchedAny };

    // Tier 2: 单据后 5 位尾号 + 物料编码联合消歧
    for (const t5 of (tail5s || [])) {
      let candDocs = tail5Map.get(t5) || [];
      let fuzzyTail = false;
      if (!candDocs.length && pageCodes && pageCodes.length > 0) {
        const near = [];
        tail5Map.forEach((docs, k5) => {
          let df = 0;
          for (let i = 0; i < 5; i++) if (k5[i] !== t5[i]) df++;
          if (df === 1) docs.forEach(doc => near.push(doc));
        });
        candDocs = near;
        fuzzyTail = true;
      }
      if (!candDocs.length) continue;

      if (candDocs.length === 1 && !fuzzyTail) {
        const rec = docMap.get(candDocs[0]);
        if (state.recoveredSet.has(rec.doc)) { matchedAny = true; continue; }
        let hits = 0;
        rec.codes.forEach(c => { if (codeMatchScore(c, pageCodes) > 0) hits++; });
        if (hits >= 1 || rec.codes.size === 0 || !pageCodes || pageCodes.length === 0) {
          addRecovered(rec.doc);
        }
      } else {
        const scored = candDocs.map(doc => {
          const rec = docMap.get(doc);
          const hitCodes = [];
          rec.codes.forEach(c => { if (codeMatchScore(c, pageCodes) > 0) hitCodes.push(c); });
          return { rec, hitCount: hitCodes.length, hitCodes };
        }).filter(x => x.hitCount > 0).sort((a, b) => b.hitCount - a.hitCount);

        if (scored.length === 1) {
          addRecovered(scored[0].rec.doc);
        } else if (scored.length >= 2) {
          if (scored[0].hitCount >= scored[1].hitCount + 2) {
            addRecovered(scored[0].rec.doc);
          } else {
            addAmbiguous(t5, scored.flatMap(x => x.hitCodes), scored);
          }
        }
      }
    }

    // Tier 3: 单据号完全褶皱未识出，但页内物料编码唯一命中台账中某一张未回收单据
    if (!matchedAny && pageCodes && pageCodes.length >= 1) {
      const codeScored = [];
      docMap.forEach(rec => {
        if (state.recoveredSet.has(rec.doc)) return;
        const hitCodes = [];
        rec.codes.forEach(c => { if (codeMatchScore(c, pageCodes) > 0) hitCodes.push(c); });
        if (hitCodes.length >= 2 || (hitCodes.length === 1 && rec.codes.size === 1)) {
          codeScored.push({ rec, hitCount: hitCodes.length, hitCodes });
        }
      });
      codeScored.sort((a, b) => b.hitCount - a.hitCount);
      if (codeScored.length === 1) {
        addRecovered(codeScored[0].rec.doc);
      } else if (codeScored.length >= 2 && codeScored[0].hitCount >= 2 && codeScored[0].hitCount === codeScored[1].hitCount) {
        addAmbiguous('', codeScored.flatMap(x => x.hitCodes), codeScored.slice(0, 3));
      } else if (codeScored.length >= 2 && codeScored[0].hitCount >= codeScored[1].hitCount + 2) {
        addRecovered(codeScored[0].rec.doc);
      }
    }

    return { newlyRecovered, newlyOst, newlyAmbiguous, matchedAny };
  }

  /**
   * Bradley 积分图局部自适应二值化（O(W*H)）：
   * 彻底消除褶皱黄纸上的明暗折痕阴影，把淡墨水字迹清晰抠白底黑字！
   */
  function preprocessScanCanvas(src, rotateDeg = 0) {
    const c = document.createElement('canvas');
    if (rotateDeg === 90 || rotateDeg === 270) { c.width = src.height; c.height = src.width; }
    else { c.width = src.width; c.height = src.height; }
    const ctx = c.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, c.width, c.height);
    if (rotateDeg === 90) { ctx.translate(c.width, 0); ctx.rotate(Math.PI / 2); }
    else if (rotateDeg === 270) { ctx.translate(0, c.height); ctx.rotate(-Math.PI / 2); }
    ctx.drawImage(src, 0, 0);
    ctx.setTransform(1, 0, 0, 1, 0, 0);

    try {
      const w = c.width;
      const h = c.height;
      const imgData = ctx.getImageData(0, 0, w, h);
      const d = imgData.data;
      const n = w * h;
      const gray = new Uint8Array(n);
      const integral = new Float64Array(n);

      for (let y = 0; y < h; y++) {
        let rowSum = 0;
        const rowOff = y * w;
        for (let x = 0; x < w; x++) {
          const idx = rowOff + x;
          const p = idx << 2;
          // 黄纸在蓝色通道里与墨水对比最弱，用 R+G 偏重权重压制黄底噪点
          const g = (d[p] * 90 + d[p + 1] * 140 + d[p + 2] * 26) >> 8;
          gray[idx] = g;
          rowSum += g;
          integral[idx] = rowSum + (y > 0 ? integral[idx - w] : 0);
        }
      }

      const radius = Math.max(12, Math.min(34, Math.round(Math.min(w, h) / 26)));
      const tFactor = 0.89; // 局部均值 89% 以下判为墨水
      const minDiff = 11;   // 防止空白纯色区被放大成噪点

      for (let y = 0; y < h; y++) {
        const y1 = Math.max(0, y - radius);
        const y2 = Math.min(h - 1, y + radius);
        const rowOff = y * w;
        for (let x = 0; x < w; x++) {
          const x1 = Math.max(0, x - radius);
          const x2 = Math.min(w - 1, x + radius);
          const count = (x2 - x1 + 1) * (y2 - y1 + 1);
          const sum = integral[y2 * w + x2]
            - (y1 > 0 ? integral[(y1 - 1) * w + x2] : 0)
            - (x1 > 0 ? integral[y2 * w + (x1 - 1)] : 0)
            + (y1 > 0 && x1 > 0 ? integral[(y1 - 1) * w + (x1 - 1)] : 0);
          const localMean = sum / count;
          const g = gray[rowOff + x];
          const isInk = (g < localMean * tFactor) && ((localMean - g) >= minDiff);
          const out = isInk ? 0 : 255;
          const p = (rowOff + x) << 2;
          d[p] = d[p + 1] = d[p + 2] = out;
        }
      }
      ctx.putImageData(imgData, 0, 0);
    } catch { /* ignore */ }
    return c;
  }

  function cropRawCanvas(src, rect, scaleUp = 2.0) {
    const sx = Math.max(0, Math.round(src.width * rect.x));
    const sy = Math.max(0, Math.round(src.height * rect.y));
    const sw = Math.max(20, Math.min(src.width - sx, Math.round(src.width * rect.w)));
    const sh = Math.max(20, Math.min(src.height - sy, Math.round(src.height * rect.h)));
    const tmp = document.createElement('canvas');
    tmp.width = Math.round(sw * scaleUp);
    tmp.height = Math.round(sh * scaleUp);
    const tctx = tmp.getContext('2d');
    tctx.fillStyle = '#ffffff';
    tctx.fillRect(0, 0, tmp.width, tmp.height);
    tctx.imageSmoothingEnabled = true;
    tctx.imageSmoothingQuality = 'high';
    tctx.drawImage(src, sx, sy, sw, sh, 0, 0, tmp.width, tmp.height);
    return tmp;
  }

  function cropAndEnhanceCanvas(src, rect, scaleUp = 2.4) {
    const raw = cropRawCanvas(src, rect, scaleUp);
    return preprocessScanCanvas(raw, 0);
  }

  function makeThumbDataUrl(srcCanvas, maxW = 360, quality = 0.48) {
    try {
      const ratio = Math.min(1, maxW / Math.max(1, srcCanvas.width));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(srcCanvas.width * ratio));
      c.height = Math.max(1, Math.round(srcCanvas.height * ratio));
      c.getContext('2d').drawImage(srcCanvas, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', quality);
    } catch {
      return '';
    }
  }

  async function getOcrWorkerPool() {
    if (!window.Tesseract || typeof Tesseract.createWorker !== 'function') return null;
    if (ocrWorkers && ocrWorkers.length) return ocrWorkers;
    const pool = [];
    const concurrency = Math.min(3, (navigator.hardwareConcurrency || 4) >= 4 ? 3 : 2);
    for (let i = 0; i < concurrency; i++) {
      const w = await Tesseract.createWorker('eng');
      await w.setParameters({
        tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-./: ',
        tessedit_pageseg_mode: '11'
      });
      pool.push(w);
    }
    ocrWorkers = pool;
    return pool;
  }

  /**
   * 懒加载浏览器端 PaddleOCR ONNX（ppu-paddle-ocr/web，PP-OCRv6 tiny ~6MB 自动本地缓存）
   * 任何网络/WASM异常都会安全捕获并自动退回 Tesseract+Bradley，绝不阻断流程。
   */
  async function getPaddleOcrService(onStatus) {
    if (paddleService) return paddleService;
    if (paddleFailedReason) return null;
    if (paddleLoadingPromise) return paddleLoadingPromise;

    paddleLoadingPromise = (async () => {
      const urls = [
        'https://esm.sh/ppu-paddle-ocr@6/web',
        'https://cdn.jsdelivr.net/npm/ppu-paddle-ocr@6/web/+esm'
      ];
      let lastErr = null;
      for (const url of urls) {
        try {
          if (onStatus) onStatus(`正在加载深度补刀引擎 PaddleOCR ONNX（首次约 6MB，后续本地缓存）...`);
          const mod = await Promise.race([
            import(url),
            new Promise((_, rej) => setTimeout(() => rej(new Error('加载超时(30s)')), 30000))
          ]);
          const ServiceClass = mod && (mod.PaddleOcrService || mod.default?.PaddleOcrService);
          if (!ServiceClass) throw new Error('未找到 PaddleOcrService 导出');
          const svc = new ServiceClass({ debugging: { debug: false, verbose: false } });
          await Promise.race([
            svc.initialize(),
            new Promise((_, rej) => setTimeout(() => rej(new Error('模型初始化超时(45s)')), 45000))
          ]);
          paddleService = svc;
          return svc;
        } catch (err) {
          lastErr = err;
        }
      }
      paddleFailedReason = lastErr ? lastErr.message : 'CDN/WASM 不可用';
      return null;
    })();

    try {
      return await paddleLoadingPromise;
    } finally {
      paddleLoadingPromise = null;
    }
  }

  async function runPaddleOnCanvas(svc, canvas) {
    if (!svc || !canvas) return '';
    try {
      // 深度学习模型在自然 RGB 图像上（长边 <= 1400px）效果最好
      let target = canvas;
      const maxSide = Math.max(canvas.width, canvas.height);
      if (maxSide > 1400) {
        const ratio = 1400 / maxSide;
        target = document.createElement('canvas');
        target.width = Math.round(canvas.width * ratio);
        target.height = Math.round(canvas.height * ratio);
        target.getContext('2d').drawImage(canvas, 0, 0, target.width, target.height);
      }
      const res = await svc.recognize(target);
      if (!res) return '';
      if (typeof res.text === 'string') return res.text;
      if (Array.isArray(res.lines)) return res.lines.map(l => l.text || '').join('\n');
      return '';
    } catch {
      return '';
    }
  }

  /** 后台常驻扫描 PDF：一级极速（Bradley局部二值化 + Tesseract PSM11）+ 二级深度学习补刀（PaddleOCR ONNX） */
  function startBackgroundPdfScan(pdfFiles) {
    const files = Array.from(pdfFiles || []);
    if (!files.length) return;
    if (state.scanning) {
      U.toast('后台正在识别上一批 PDF，请稍候完成后再追加', 'warn');
      return;
    }

    state.scanning = true;
    paddleFailedReason = '';
    const modeLabel = state.paddleMode === 'off' ? '极速本地' : (state.paddleMode === 'always' ? '全程深度精扫' : '极速+失败页深度补刀');
    state.pdfLog = `⏳ 后台已启动（${modeLabel}）：正在解析 ${files.length} 个 PDF...`;
    setGlobalBgPill(`⏳ 黄单PDF后台识别启动中...`, true, false);
    refreshIfVisible();
    U.toast(`黄单 PDF 已转入后台识别（${modeLabel} · 三路自动分离 HJF/OST/不在帐）！`, 'info');

    (async () => {
      let totalPages = 0;
      let donePages = 0;
      let ocrPages = 0;
      let newlyFound = 0;
      let newlyOst = 0;
      let newlyAmbiguous = 0;
      let newlyOffLedger = 0;
      let paddleRescued = 0;
      const docIndex = buildYellowDocIndex();
      const pdfDatesSet = new Set(extractDatesFromPdfFileNames(files.map(f => f.name)));

      const updateDateInfo = () => {
        const sorted = Array.from(pdfDatesSet).filter(d => /^20\d{2}-\d{2}-\d{2}$/.test(d)).sort();
        state.pdfDateInfo = sorted.length
          ? { start: sorted[0], end: sorted[sorted.length - 1], dates: sorted }
          : { start: '', end: '', dates: [] };
      };
      updateDateInfo();

      const formatDateRangeLabel = () => {
        if (!state.pdfDateInfo.start) return '';
        return state.pdfDateInfo.start === state.pdfDateInfo.end
          ? state.pdfDateInfo.start
          : `${state.pdfDateInfo.start} 至 ${state.pdfDateInfo.end}`;
      };

      const updateProgress = (msg) => {
        const dTxt = formatDateRangeLabel();
        state.pdfLog = `⏳ ${msg}${dTxt ? ` ｜ 📅 PDF日期：${dTxt}` : ''}（可自由切换其他标签页）`;
        setGlobalBgPill(`⏳ 黄单 ${donePages}/${totalPages || '?'}页 · HJF+OST ${state.recoveredSet.size}单`, true, false);
        const stEl = activeRoot && activeRoot.isConnected ? activeRoot.querySelector('#y-pdf-status') : null;
        if (stEl) stEl.textContent = state.pdfLog;
      };

      try {
        const loadedPdfs = [];
        for (const f of files) {
          const buf = await f.arrayBuffer();
          const pdf = await pdfjsLib.getDocument({ data: buf }).promise;
          totalPages += pdf.numPages;
          loadedPdfs.push({ name: f.name, pdf });
        }

        const ocrQueue = [];
        const paddleRetryQueue = []; // 第一级未命中的褶皱页 -> 送二级 PaddleOCR 深度补刀

        for (const item of loadedPdfs) {
          for (let p = 1; p <= item.pdf.numPages; p++) {
            const page = await item.pdf.getPage(p);
            const textContent = await page.getTextContent();
            const pageText = textContent.items.map(it => it.str).join(' ');
            const fullDocs = extractFullDocsFromText(pageText);
            const ckDocs = extractCkBorrowDocs(pageText);
            const pageCodes = extractCodesFromText(pageText);
            const offCodes = extractOffLedgerBinCodes(pageText);
            const tail5s = extractTail5FromHeaderText(pageText);
            const pDates = extractDatesFromTextAndDocs(pageText, [...fullDocs, ...ckDocs]);
            pDates.forEach(d => pdfDatesSet.add(d));
            updateDateInfo();

            if (fullDocs.length > 0 || pageCodes.length > 0 || ckDocs.length > 0 || offCodes.length > 0) {
              const pageLabel = `${item.name} 第${p}页`;
              const res = resolveYellowPageMatch(pageLabel, fullDocs, tail5s, pageCodes, docIndex, pDates[0] || '');
              newlyFound += res.newlyRecovered;
              newlyOst += res.newlyOst;
              newlyAmbiguous += res.newlyAmbiguous;
              if (!res.matchedAny && (ckDocs.length > 0 || (offCodes.length > 0 && fullDocs.length === 0))) {
                if (recordOffLedgerSlip({
                  doc: ckDocs[0] || '',
                  date: pDates[0] || state.pdfDateInfo.start || '',
                  codes: offCodes,
                  pageLabel,
                  note: offCodes.length ? `编码: ${offCodes.join(', ')}` : '不在帐领用单',
                  source: 'pdf'
                })) {
                  newlyOffLedger++;
                }
              }
              donePages++;
              if (res.newlyRecovered > 0 || res.newlyOst > 0 || res.newlyAmbiguous > 0 || newlyOffLedger > 0) {
                applyYellowAndReasons();
                persistState();
                refreshIfVisible();
              }
              updateProgress(`高速文本层扫描 ${donePages}/${totalPages} 页...`);
            } else {
              ocrQueue.push({ name: item.name, p, page });
            }
          }
        }

        // ====== 第一级：Bradley 局部自适应二值化 + Tesseract PSM 11 并发扫 ======
        if (ocrQueue.length > 0 && window.Tesseract && state.paddleMode !== 'always') {
          updateProgress(`文本层完成，正在启动「Bradley去褶皱阴影 + PSM11」多核 OCR 处理 ${ocrQueue.length} 页黄单...`);
          const pool = await getOcrWorkerPool();
          let qIdx = 0;

          async function runWorker(worker) {
            while (qIdx < ocrQueue.length) {
              const job = ocrQueue[qIdx++];
              ocrPages++;
              const viewport = job.page.getViewport({ scale: 2.0 });
              const canvas = document.createElement('canvas');
              canvas.width = viewport.width;
              canvas.height = viewport.height;
              await job.page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;

              const docCanvas = cropAndEnhanceCanvas(canvas, { x: 0.02, y: 0.06, w: 0.58, h: 0.36 }, 2.1);
              const rDoc = worker ? await worker.recognize(docCanvas) : await Tesseract.recognize(docCanvas, 'eng');
              const docTxt = rDoc.data.text || '';
              let fullDocs = extractFullDocsFromText(docTxt);
              let tail5s = extractTail5FromHeaderText(docTxt);
              let ckDocs = extractCkBorrowDocs(docTxt);
              let headerTxtAll = docTxt;

              const exactDocHit = (docIndex.docMap.size > 0 && fullDocs.some(d => docIndex.docMap.has(d.toUpperCase())))
                || fullDocs.some(d => /^CK\d{10,22}$/.test(d.toUpperCase()));
              let pageCodes = [];
              let offCodes = [];
              if (!exactDocHit) {
                const rightHdrCanvas = cropAndEnhanceCanvas(canvas, { x: 0.50, y: 0.05, w: 0.48, h: 0.26 }, 2.0);
                const rRight = worker ? await worker.recognize(rightHdrCanvas) : await Tesseract.recognize(rightHdrCanvas, 'eng');
                const rightTxt = rRight.data.text || '';
                headerTxtAll += '\n' + rightTxt;
                fullDocs = Array.from(new Set([...fullDocs, ...extractFullDocsFromText(rightTxt)]));
                tail5s = Array.from(new Set([...tail5s, ...extractTail5FromHeaderText(rightTxt)]));
                ckDocs = Array.from(new Set([...ckDocs, ...extractCkBorrowDocs(rightTxt)]));

                const codeCanvas = cropAndEnhanceCanvas(canvas, { x: 0.03, y: 0.22, w: 0.26, h: 0.68 }, 2.2);
                const rCode = worker ? await worker.recognize(codeCanvas) : await Tesseract.recognize(codeCanvas, 'eng');
                const codeTxt = rCode.data.text || '';
                pageCodes = extractCodesFromText(codeTxt);
                offCodes = extractOffLedgerBinCodes(codeTxt);
              }

              if (fullDocs.length === 0 && tail5s.length === 0 && pageCodes.length === 0 && ckDocs.length === 0 && offCodes.length === 0) {
                const enh = preprocessScanCanvas(canvas, 0);
                const rFull = worker ? await worker.recognize(enh) : await Tesseract.recognize(enh, 'eng');
                const tFull = rFull.data.text || '';
                headerTxtAll += '\n' + tFull;
                fullDocs = extractFullDocsFromText(tFull);
                tail5s = extractTail5FromHeaderText(tFull);
                ckDocs = extractCkBorrowDocs(tFull);
                pageCodes = extractCodesFromText(tFull);
                offCodes = extractOffLedgerBinCodes(tFull);
              }
              if (fullDocs.length === 0 && tail5s.length === 0 && pageCodes.length === 0 && ckDocs.length === 0 && offCodes.length === 0) {
                const rot90 = preprocessScanCanvas(canvas, 90);
                const rRot = worker ? await worker.recognize(rot90) : await Tesseract.recognize(rot90, 'eng');
                const tRot = rRot.data.text || '';
                headerTxtAll += '\n' + tRot;
                fullDocs = extractFullDocsFromText(tRot);
                tail5s = extractTail5FromHeaderText(tRot);
                ckDocs = extractCkBorrowDocs(tRot);
                pageCodes = extractCodesFromText(tRot);
                offCodes = extractOffLedgerBinCodes(tRot);
              }

              const pageDates = extractDatesFromTextAndDocs(headerTxtAll, [...fullDocs, ...ckDocs]);
              pageDates.forEach(d => pdfDatesSet.add(d));
              updateDateInfo();

              const pageLabel = `${job.name} 第${job.p}页`;
              const res = resolveYellowPageMatch(pageLabel, fullDocs, tail5s, pageCodes, docIndex, pageDates[0] || '');
              newlyFound += res.newlyRecovered;
              newlyOst += res.newlyOst;
              newlyAmbiguous += res.newlyAmbiguous;

              let pageHandled = res.matchedAny;
              if (!pageHandled && (ckDocs.length > 0 || (offCodes.length > 0 && fullDocs.length === 0))) {
                if (recordOffLedgerSlip({
                  doc: ckDocs[0] || '',
                  date: pageDates[0] || state.pdfDateInfo.start || '',
                  codes: offCodes,
                  pageLabel,
                  note: offCodes.length ? `编码: ${offCodes.join(', ')}` : '不在帐领用单',
                  source: 'pdf'
                })) {
                  newlyOffLedger++;
                }
                pageHandled = true;
              }

              if (!pageHandled) {
                const thumbUrl = makeThumbDataUrl(canvas, 340, 0.45);
                const fullUrl = makeThumbDataUrl(canvas, 1100, 0.72);
                if (state.paddleMode === 'auto') {
                  paddleRetryQueue.push({ job, pageLabel, snippet: headerTxtAll, dateHint: pageDates[0] || '', thumbUrl, fullUrl });
                } else {
                  recordUnrecognizedPage(pageLabel, headerTxtAll, pageDates[0] || '', thumbUrl, fullUrl);
                }
              }

              // 立即释放画布显存
              canvas.width = 0; canvas.height = 0;

              donePages++;
              if (res.newlyRecovered > 0 || res.newlyOst > 0 || res.newlyAmbiguous > 0 || newlyOffLedger > 0) {
                applyYellowAndReasons();
                persistState();
                refreshIfVisible();
              }
              updateProgress(`一级扫描 ${donePages}/${totalPages} 页（在帐+${newlyFound} · OST+${newlyOst} · 不在帐+${newlyOffLedger}${paddleRetryQueue.length ? ` · 待深度补刀 ${paddleRetryQueue.length}页` : ''}）`);
            }
          }

          if (pool && pool.length) await Promise.all(pool.map(w => runWorker(w)));
          else await runWorker(null);
        } else if (ocrQueue.length > 0 && state.paddleMode === 'always') {
          for (const job of ocrQueue) {
            paddleRetryQueue.push({ job, pageLabel: `${job.name} 第${job.p}页`, snippet: '', dateHint: '', thumbUrl: '', fullUrl: '' });
          }
        }

        // ====== 第二级：PaddleOCR ONNX 深度学习精准补刀（仅对未命中褶皱页或全程模式） ======
        if (paddleRetryQueue.length > 0 && state.paddleMode !== 'off') {
          const svc = await getPaddleOcrService(msg => updateProgress(msg));
          if (!svc) {
            updateProgress(`⚠️ 深度学习引擎暂不可用（${paddleFailedReason || '网络受限'}），已保留一级结果并归入未识别页清单`);
            for (const item of paddleRetryQueue) {
              recordUnrecognizedPage(item.pageLabel, item.snippet, item.dateHint, item.thumbUrl, item.fullUrl);
            }
          } else {
            let pDone = 0;
            for (const item of paddleRetryQueue) {
              pDone++;
              updateProgress(`🧠 PaddleOCR 深度补刀 ${pDone}/${paddleRetryQueue.length} 页（已救回 +${paddleRescued} 页）...`);
              const viewport = item.job.page.getViewport({ scale: 1.8 });
              const canvas = document.createElement('canvas');
              canvas.width = viewport.width;
              canvas.height = viewport.height;
              await item.job.page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;

              const hdrRaw = cropRawCanvas(canvas, { x: 0.0, y: 0.02, w: 1.0, h: 0.36 }, 1.2);
              const tHdr = await runPaddleOnCanvas(svc, hdrRaw);
              let tAll = tHdr + '\n' + (item.snippet || '');
              let fullDocs = extractFullDocsFromText(tAll);
              let tail5s = extractTail5FromHeaderText(tAll);
              let ckDocs = extractCkBorrowDocs(tAll);
              let pageCodes = extractCodesFromText(tAll);
              let offCodes = extractOffLedgerBinCodes(tAll);

              if (fullDocs.length === 0 && ckDocs.length === 0) {
                const tFull = await runPaddleOnCanvas(svc, canvas);
                tAll += '\n' + tFull;
                fullDocs = extractFullDocsFromText(tAll);
                tail5s = extractTail5FromHeaderText(tAll);
                ckDocs = extractCkBorrowDocs(tAll);
                pageCodes = extractCodesFromText(tAll);
                offCodes = extractOffLedgerBinCodes(tAll);
              }

              const pageDates = extractDatesFromTextAndDocs(tAll, [...fullDocs, ...ckDocs]);
              pageDates.forEach(d => pdfDatesSet.add(d));
              updateDateInfo();

              const res = resolveYellowPageMatch(item.pageLabel, fullDocs, tail5s, pageCodes, docIndex, pageDates[0] || item.dateHint);
              newlyFound += res.newlyRecovered;
              newlyOst += res.newlyOst;
              newlyAmbiguous += res.newlyAmbiguous;

              let handled = res.matchedAny;
              if (!handled && (ckDocs.length > 0 || (offCodes.length > 0 && fullDocs.length === 0))) {
                if (recordOffLedgerSlip({
                  doc: ckDocs[0] || '',
                  date: pageDates[0] || item.dateHint || state.pdfDateInfo.start || '',
                  codes: offCodes,
                  pageLabel: item.pageLabel,
                  note: offCodes.length ? `编码: ${offCodes.join(', ')}` : '不在帐领用单(深度识别)',
                  source: 'pdf'
                })) {
                  newlyOffLedger++;
                }
                handled = true;
              }

              if (handled) {
                paddleRescued++;
                applyYellowAndReasons();
                persistState();
                refreshIfVisible();
              } else {
                const thumbUrl = item.thumbUrl || makeThumbDataUrl(canvas, 340, 0.45);
                const fullUrl = item.fullUrl || makeThumbDataUrl(canvas, 1100, 0.72);
                recordUnrecognizedPage(item.pageLabel, tAll, pageDates[0] || item.dateHint, thumbUrl, fullUrl);
              }

              if (state.paddleMode === 'always') donePages++;
              canvas.width = 0; canvas.height = 0;
              hdrRaw.width = 0; hdrRaw.height = 0;
            }
          }
        }

        applyYellowAndReasons();
        updateDateInfo();
        const dRangeTxt = formatDateRangeLabel();
        const dateNote = dRangeTxt ? `📅 PDF日期：${dRangeTxt}（${state.pdfDateInfo.dates.length}天）｜ ` : '';
        const paddleNote = paddleRescued > 0 ? ` · 🧠 深度补刀救回 ${paddleRescued} 页` : (paddleFailedReason ? ` · ⚠️ 深度引擎未连通(${paddleFailedReason})` : '');
        state.pdfLog = `✅ 扫描完成：${dateNote}共 ${files.length} 个 PDF（${totalPages} 页），本次新增 HJF/台账 +${newlyFound} 单 · OST(CK) +${newlyOst} 单 · 不在帐 +${newlyOffLedger} 单${paddleNote}${newlyAmbiguous ? ` · 人工确认 ${newlyAmbiguous} 处` : ''}${state.unrecognizedPages.length ? ` · 未识别页 ${state.unrecognizedPages.length} 页` : ''}。`;
        persistState();
        setGlobalBgPill(`✅ 黄单已完成 (在帐+${newlyFound} / OST+${newlyOst})`, true, true);
        setTimeout(() => { if (!state.scanning) setGlobalBgPill('', false); }, 10000);
        U.toast(`黄单 PDF 完成！HJF/台账 +${newlyFound} · OST(CK) +${newlyOst} · 不在帐 +${newlyOffLedger}${paddleRescued ? ` · 深度救回 ${paddleRescued}页` : ''}`, 'success');
      } catch (err) {
        state.pdfLog = `❌ PDF 识别异常：${err.message}`;
        setGlobalBgPill('', false);
        U.toast('PDF 识别异常：' + err.message, 'error');
      } finally {
        state.scanning = false;
        scheduleOcrWorkerCleanup();
        schedulePaddleCleanup();
        refreshIfVisible();
      }
    })();
  }

  function getActiveRows() {
    return state.activeLedger === 'ost' ? state.ostRows : state.rows;
  }

  /** 统计当前视图台账的未回收配送单据 */
  function getUnrecoveredGroups(rows) {
    const dayDeptWh = new Map();
    rows.forEach(row => {
      const date = U.cleanStr(row[2]);
      const dept = U.cleanStr(row[5]) || '未知车间';
      const wh = U.cleanStr(row[3]) || '未知仓';
      const doc = U.cleanStr(row[1]).toUpperCase();
      if (!doc) return;
      const isDeliv = U.cleanStr(row[12]) === '是';
      const isRec = state.recoveredSet.has(doc) || U.cleanStr(row[13]) === '是';
      if (!isDeliv && !isRec) return;

      const ddKey = `${date}||${dept}`;
      if (!dayDeptWh.has(ddKey)) dayDeptWh.set(ddKey, new Map());
      const whMap = dayDeptWh.get(ddKey);
      if (!whMap.has(wh)) whMap.set(wh, { hasRec: false, hasUnrec: false });
      const st = whMap.get(wh);
      if (isRec) st.hasRec = true;
      else if (isDeliv) st.hasUnrec = true;
    });

    const map = new Map();
    rows.forEach((row, idx) => {
      const doc = U.cleanStr(row[1]).toUpperCase();
      const isDeliv = U.cleanStr(row[12]) === '是';
      const nText = U.cleanStr(row[13]);
      const isRec = state.recoveredSet.has(doc) || nText === '是';
      if (!doc || !isDeliv || isRec) return;
      if (!map.has(doc)) {
        map.set(doc, {
          doc,
          shortDoc: doc.length > 8 ? `…${doc.slice(-6)}` : doc,
          dept: U.cleanStr(row[5]) || '未知车间',
          wh: U.cleanStr(row[3]) || '未知仓',
          date: U.cleanStr(row[2]),
          existingText: '',
          rowIndices: [],
          samples: []
        });
      }
      const g = map.get(doc);
      if (nText && !g.existingText) g.existingText = nText;
      g.rowIndices.push(idx + 1);
      if (g.samples.length < 4) g.samples.push(`${row[7]}(${row[9]}${row[8]})`);
    });

    const list = Array.from(map.values());
    list.forEach(g => {
      g.isFilled = !!(U.cleanStr(state.unrecReasons[g.doc]) || g.existingText);
      const whMap = dayDeptWh.get(`${g.date}||${g.dept}`) || new Map();
      const recWhs = [];
      const unrecWhs = [];
      for (const [wh, st] of whMap.entries()) {
        if (st.hasUnrec) unrecWhs.push(wh);
        else if (st.hasRec) recWhs.push(wh);
      }
      const otherRecWhs = recWhs.filter(w => w !== g.wh);
      const otherUnrecWhs = unrecWhs.filter(w => w !== g.wh);

      if (otherRecWhs.length > 0 && otherUnrecWhs.length === 0) {
        g.whHint = `${otherRecWhs.join('、')}已回收（仅本仓未回收）`;
        g.whTone = 'pill-green';
      } else if (otherRecWhs.length > 0 && otherUnrecWhs.length > 0) {
        g.whHint = `${otherRecWhs.join('、')}已回收；本仓及${otherUnrecWhs.join('、')}未回收`;
        g.whTone = 'pill-orange';
      } else if (otherUnrecWhs.length > 0) {
        g.whHint = `当日该车间全部仓库均未回收（${unrecWhs.join('、')}）`;
        g.whTone = 'pill-red';
      } else {
        g.whHint = `当日该车间仅此仓（未回收）`;
        g.whTone = 'pill-red';
      }
    });
    return list;
  }

  function showImageModal(title, imgUrl) {
    const old = document.getElementById('y-img-modal');
    if (old) old.remove();
    const wrap = document.createElement('div');
    wrap.id = 'y-img-modal';
    wrap.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.75);z-index:10050;display:flex;align-items:center;justify-content:center;padding:16px;';
    wrap.innerHTML = `
      <div style="background:#fff;border-radius:12px;max-width:92vw;max-height:92vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,.35);">
        <div style="padding:10px 14px;background:#0f172a;color:#fff;display:flex;justify-content:space-between;align-items:center;gap:12px;">
          <b>🖼️ ${U.escHtml(title)}</b>
          <button id="y-img-close" class="btn-sm" style="background:#334155;color:#fff;border-color:#475569;">✕ 关闭 (ESC)</button>
        </div>
        <div style="overflow:auto;padding:12px;background:#f8fafc;text-align:center;">
          <img src="${imgUrl}" style="max-width:100%;max-height:80vh;border-radius:6px;border:1px solid #cbd5e1;" />
        </div>
      </div>
    `;
    const close = () => { wrap.remove(); document.removeEventListener('keydown', onEsc); };
    const onEsc = e => { if (e.key === 'Escape') close(); };
    wrap.onclick = e => { if (e.target === wrap) close(); };
    wrap.querySelector('#y-img-close').onclick = close;
    document.addEventListener('keydown', onEsc);
    document.body.appendChild(wrap);
  }

  function renderModule(root) {
    // 记住当前窗口与局部滚动条位置，避免每次填原因/点按钮后弹回最上方
    const prevWinY = window.scrollY || 0;
    const prevUnrecList = root.querySelector('.unrec-list');
    const prevUnrecScroll = prevUnrecList ? prevUnrecList.scrollTop : 0;
    const prevTableWrap = root.querySelector('.table-wrap');
    const prevTableScrollTop = prevTableWrap ? prevTableWrap.scrollTop : 0;
    const prevTableScrollLeft = prevTableWrap ? prevTableWrap.scrollLeft : 0;

    const activeRows = getActiveRows();
    const allRowsForSearch = [...state.rows, ...state.ostRows];
    const delivRows = activeRows.filter(r => r[12] === '是');
    const recRows = activeRows.filter(r => r[13] === '是');
    const unrecGroups = getUnrecoveredGroups(activeRows);
    const blankUnrecGroups = unrecGroups.filter(g => !g.isFilled);
    const filledUnrecCount = unrecGroups.length - blankUnrecGroups.length;
    const visibleUnrecGroups = state.showFilledUnrec ? unrecGroups : blankUnrecGroups;
    const pendingExplain = blankUnrecGroups.length;

    const ostDocSetInTable = new Set(state.ostRows.map(r => U.cleanStr(r[1]).toUpperCase()).filter(Boolean));

    let displayRows = activeRows;
    if (state.filterMode === 'delivery') displayRows = activeRows.filter(r => r[12] === '是');
    else if (state.filterMode === 'rec') displayRows = activeRows.filter(r => r[13] === '是');
    else if (state.filterMode === 'unrec') displayRows = activeRows.filter(r => r[12] === '是' && r[13] !== '是');

    const kw = String(state.tailSearch || '').trim().toUpperCase();
    const quickSearchHits = (() => {
      if (!kw || !allRowsForSearch.length) return [];
      const docMap = new Map();
      allRowsForSearch.forEach(r => {
        const doc = U.cleanStr(r[1]).toUpperCase();
        if (!doc) return;
        if (!docMap.has(doc)) {
          docMap.set(doc, {
            doc,
            date: U.cleanStr(r[2]),
            wh: U.cleanStr(r[3]),
            dept: U.cleanStr(r[5]),
            isRec: state.recoveredSet.has(doc) || U.cleanStr(r[13]) === '是',
            items: [],
            matched: false
          });
        }
        const rec = docMap.get(doc);
        const code = U.cleanStr(r[6]).toUpperCase();
        const name = U.cleanStr(r[7]).toUpperCase();
        rec.items.push(`${r[7]}(${r[9]}${r[8]})`);
        if (doc.includes(kw) || code.includes(kw) || name.includes(kw) || rec.dept.toUpperCase().includes(kw)) {
          rec.matched = true;
        }
      });
      return Array.from(docMap.values()).filter(x => x.matched).slice(0, 8);
    })();

    root.innerHTML = `
      <div class="panel">
        <div class="panel-title">
          <span>📄 黄单回收追踪核对（三路分离：HJF CCHF / OST CK / 不在帐 · 混合深度学习补刀）</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <span class="pill pill-blue">${state.sourceName ? 'HJF表：' + U.escHtml(state.sourceName) + ` (${state.rows.length}行)` : '未导 HJF 表'}</span>
            <span class="pill" style="background:#e0f2fe;color:#0369a1;">${state.ostSourceName ? 'OST表：' + U.escHtml(state.ostSourceName) + ` (${state.ostRows.length}行)` : '未导 OST 表（可选）'}</span>
          </div>
        </div>
        <div class="kpi-grid">
          <div class="kpi-card blue"><div class="kpi-label">${state.activeLedger === 'ost' ? 'OST' : 'HJF'} 台账总行数（100%对齐）</div><div class="kpi-val">${activeRows.length}</div></div>
          <div class="kpi-card green"><div class="kpi-label">已回收行数 (N列=是)</div><div class="kpi-val">${recRows.length} / ${delivRows.length}</div></div>
          <div class="kpi-card" style="border-color:#7dd3fc;"><div class="kpi-label">分离出 OST (CK单号) / 不在帐</div><div class="kpi-val" style="color:#0369a1;">${state.ostRecoveredList.length} / ${state.offLedgerList.length}</div></div>
          <div class="kpi-card ${state.unrecognizedPages.length || state.manualConfirmList.length ? 'red' : (unrecGroups.length ? 'orange' : 'green')}"><div class="kpi-label">未回收单 / 人工确认 / 未识别页</div><div class="kpi-val">${unrecGroups.length} / ${state.manualConfirmList.length} / ${state.unrecognizedPages.length}</div></div>
        </div>
        <div class="toolbar">
          <button class="btn btn-primary" id="y-up-xlsx">📂 1A. 上传 HJF 黄单表 (.xlsx)</button>
          <input type="file" id="y-in-xlsx" accept=".xlsx,.xls,.csv" class="hidden-input" />
          <button class="btn" id="y-up-ost-xlsx" style="border-color:#0284c7;color:#0369a1;background:#f0f9ff;">📂 1B. 上传 OST 黄单表 (.xlsx)</button>
          <input type="file" id="y-in-ost-xlsx" accept=".xlsx,.xls,.csv" class="hidden-input" />
          <button class="btn btn-warning" id="y-up-pdf">📄 2. 导入扫描黄单 PDF</button>
          <input type="file" id="y-in-pdf" accept=".pdf" multiple class="hidden-input" />
          <select id="y-paddle-mode" title="选择皱纸黄单识别引擎策略">
            <option value="auto" ${state.paddleMode === 'auto' ? 'selected' : ''}>🧠 混合引擎：极速 + 失败页深度补刀（推荐）</option>
            <option value="off" ${state.paddleMode === 'off' ? 'selected' : ''}>⚡ 极速纯本地（仅 Bradley + Tesseract）</option>
            <option value="always" ${state.paddleMode === 'always' ? 'selected' : ''}>🔥 全程深度学习精扫（PaddleOCR ONNX）</option>
          </select>
          <button class="btn" id="y-paste-docs">📋 手动粘贴单号</button>
          <span style="flex:1"></span>
          <button class="btn" id="y-copy-col" ${!activeRows.length ? 'disabled' : ''} title="仅复制当前台账的 N 列（黄单是否回收），按原行序 1:1 贴回原表">📋 仅复制 N 列</button>
          <button class="btn btn-success" id="y-copy-all" ${!activeRows.length ? 'disabled' : ''}>📋 复制整表（无表头原序）</button>
          <button class="btn" id="y-exp" ${(!state.rows.length && !state.ostRows.length && !state.ostRecoveredList.length && !state.offLedgerList.length) ? 'disabled' : ''}>💾 导出核对结果 (.xlsx)</button>
        </div>

        ${allRowsForSearch.length > 0 ? `
        <div class="toolbar" style="margin-bottom:6px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:7px 10px;">
          <span style="font-weight:700;color:#1e40af;font-size:12.5px;">🔍 残缺单号后5位 / 编码 / 物资快查（跨 HJF+OST 双表）：</span>
          <input type="text" id="y-tail-search" value="${U.escHtml(state.tailSearch)}" placeholder="输入单据号最后5位（如 14855）或物料编码/名称..." style="width:320px;max-width:100%;" />
          ${kw ? `<button class="btn-sm" id="y-tail-clear">清空</button><span style="font-size:12px;color:#475569;">命中 <b>${quickSearchHits.length}</b> 张单据</span>` : '<span style="font-size:11.5px;color:#64748b;">敲最后 5 位即可跨 HJF/OST 定位 1~2 张单据并一键标已回收</span>'}
        </div>
        ${kw ? `
          <div style="margin-bottom:8px;display:flex;flex-direction:column;gap:6px;">
            ${quickSearchHits.length === 0 ? `<div style="font-size:12px;color:#94a3b8;padding:6px 10px;">未查到包含「${U.escHtml(kw)}」的单据或物资</div>` :
              quickSearchHits.map(h => `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:8px 10px;border-radius:8px;border:1px solid ${h.isRec ? '#86efac' : '#93c5fd'};background:${h.isRec ? '#f0fdf4' : '#eff6ff'};font-size:12px;">
                  <div>
                    <b style="color:#0f172a;">${U.escHtml(h.doc)}</b>
                    <span class="pill pill-blue">${U.escHtml(h.dept || '未知部门')}</span>
                    <span class="pill" style="background:#e2e8f0;color:#334155;">${U.escHtml(h.wh || '')} · ${U.escHtml(h.date || '')} · 共${h.items.length}项</span>
                    <div style="color:#334155;margin-top:3px;">物资：${U.escHtml(h.items.slice(0, 6).join('、'))}${h.items.length > 6 ? ' ...' : ''}</div>
                  </div>
                  <div>
                    ${h.isRec
                      ? `<span class="pill pill-green">✅ 已回收</span>`
                      : `<button class="btn btn-success y-mark-rec-btn" data-doc="${U.escHtml(h.doc)}" style="padding:5px 10px;font-size:12px;">✔ 整单标记已回收</button>`}
                  </div>
                </div>
              `).join('')}
          </div>
        ` : ''}
        ` : ''}

        <div id="y-pdf-status" style="font-size:12px;color:#0369a1;margin-bottom:4px;">${U.escHtml(state.pdfLog)}</div>
        ${state.pdfDateInfo && state.pdfDateInfo.start ? `
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;margin-top:6px;padding:7px 10px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;font-size:12px;color:#1e3a8a;">
            <b>📅 本次上传 PDF 日期范围：</b>
            <span class="pill pill-blue" style="font-size:12px;">${state.pdfDateInfo.start === state.pdfDateInfo.end ? state.pdfDateInfo.start : `${state.pdfDateInfo.start} 至 ${state.pdfDateInfo.end}`}</span>
            <span style="color:#475569;">共识别 <b>${(state.pdfDateInfo.dates || []).length}</b> 天（${U.escHtml((state.pdfDateInfo.dates || []).map(d => d.slice(5)).join('、'))}）</span>
          </div>
        ` : ''}
      </div>

      <!-- 🟦 独立分离池：OST 出库黄单（CK 开头纯数字正规出库单，绝不与不在帐混在一起） -->
      <div class="panel" style="border-color:#7dd3fc;background:#f0f9ff;">
        <div class="panel-title" style="margin-bottom:8px;">
          <span style="color:#0369a1;">🟦 OST 出库黄单分离池（共 <b>${state.ostRecoveredList.length}</b> 单 · 自动分离全部 <code>CK</code> 纯数字正规单号）</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn-sm" id="y-copy-ost-docs" ${!state.ostRecoveredList.length ? 'disabled' : ''}>📋 一键复制全部 OST 单号</button>
            <button class="btn-sm" id="y-clear-ost-docs" ${!state.ostRecoveredList.length ? 'disabled' : ''}>🗑️ 清空 OST 分离池</button>
          </div>
        </div>
        ${state.ostRecoveredList.length === 0
          ? `<div style="font-size:12px;color:#64748b;">上传 PDF 后，所有 <code>CK2026...</code> 开头的 OST 正规出库单会自动独立分离到这里；如同时导入「1B. OST 黄单表」，还会自动回填 OST 表 N 列。</div>`
          : `<div style="display:flex;flex-direction:column;gap:5px;max-height:200px;overflow-y:auto;">
              ${state.ostRecoveredList.map(o => {
                const inOstTable = ostDocSetInTable.has(o.doc);
                return `
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;border-radius:7px;background:#fff;border:1px solid #bae6fd;font-size:12px;">
                    <div>
                      <b style="color:#0c4a6e;">${U.escHtml(o.doc)}</b>
                      ${o.date ? `<span class="pill pill-blue">${U.escHtml(o.date)}</span>` : ''}
                      ${inOstTable ? `<span class="pill pill-green">✅ 已回填 OST 表 N 列</span>` : (state.ostRows.length ? `<span class="pill pill-orange">不在当前 OST 表</span>` : `<span class="pill" style="background:#e0f2fe;color:#0369a1;">已分离</span>`)}
                      ${o.pageLabel ? `<span style="color:#64748b;font-size:11px;"> (${U.escHtml(o.pageLabel)})</span>` : ''}
                    </div>
                    <button class="btn-sm y-del-ost" data-doc="${U.escHtml(o.doc)}" title="移除">×</button>
                  </div>
                `;
              }).join('')}
            </div>`}
      </div>

      <!-- 📦 独立分离池：不在帐黄单回收（CK20xxxxxx-XXXX 借用单 / A030401 等无单号领用单） -->
      <div class="panel" style="border-color:#c4b5fd;background:#faf5ff;">
        <div class="panel-title" style="margin-bottom:8px;">
          <span style="color:#5b21b6;">📦 不在帐黄单回收（共 <b>${state.offLedgerList.length}</b> 张 · 仅 <code>CK...-XXXX</code> 借用单 / 无单号短编码，按页独立记账绝不折叠）</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn-sm" id="y-copy-off" ${!state.offLedgerList.length ? 'disabled' : ''}>📋 复制不在帐清单</button>
            <button class="btn-sm" id="y-clear-off" ${!state.offLedgerList.length ? 'disabled' : ''}>🗑️ 清空不在帐</button>
          </div>
        </div>
        <div class="toolbar" style="margin-bottom:${state.offLedgerList.length ? '8px' : '0'};">
          <input type="date" id="y-off-date" value="${U.escHtml(state.pdfDateInfo?.start || '')}" style="width:135px;" title="领用日期" />
          <input type="text" id="y-off-dept" placeholder="领料部门（如：诊所）" style="width:130px;" />
          <input type="text" id="y-off-codes" placeholder="编码/物资（如：A030401 收据本）" style="width:210px;" />
          <input type="text" id="y-off-doc" placeholder="单号/备注（如：CK20261201-...）" style="width:190px;" />
          <button class="btn btn-primary" id="y-off-add" style="background:#7c3aed;border-color:#7c3aed;padding:5px 11px;font-size:12px;">✔ 登记不在帐已回收</button>
        </div>
        ${state.offLedgerList.length > 0 ? `
          <div style="display:flex;flex-direction:column;gap:5px;max-height:220px;overflow-y:auto;">
            ${state.offLedgerList.map(o => `
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 10px;border-radius:7px;background:#fff;border:1px solid #ddd6fe;font-size:12px;">
                <div>
                  <b style="color:#4c1d95;">${U.escHtml(o.doc || '无单据号(不在帐)')}</b>
                  ${o.date ? `<span class="pill pill-blue">${U.escHtml(o.date)}</span>` : ''}
                  ${o.dept ? `<span class="pill" style="background:#f3e8ff;color:#6b21a8;">${U.escHtml(o.dept)}</span>` : ''}
                  ${o.codes && o.codes.length ? `<span class="pill" style="background:#dcfce7;color:#166534;">编码: ${U.escHtml(o.codes.join(', '))}</span>` : ''}
                  ${o.note && (!o.codes || !o.note.startsWith('编码:')) ? `<span style="color:#475569;"> · ${U.escHtml(o.note)}</span>` : ''}
                  ${o.pageLabel ? `<span style="color:#64748b;font-size:11px;"> (${U.escHtml(o.pageLabel)})</span>` : ''}
                </div>
                <button class="btn-sm y-del-off" data-id="${U.escHtml(o.id)}" title="移除">×</button>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>

      <!-- ⚠️ 未识别页清单（带缩略图预览 + 一键归类/查单） -->
      ${state.unrecognizedPages.length > 0 ? `
      <div class="panel" style="border-color:#fca5a5;background:#fef2f2;">
        <div class="panel-title" style="margin-bottom:8px;">
          <span style="color:#991b1b;">🔍 未识别页清单（共 <b>${state.unrecognizedPages.length}</b> 页 · 褶皱极重/手写/空白页集中于此，点图放大核对）</span>
          <button class="btn-sm" id="y-clear-unrec-pages">🗑️ 清空未识别页清单</button>
        </div>
        <div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(240px,1fr));gap:10px;max-height:360px;overflow-y:auto;padding-right:4px;">
          ${state.unrecognizedPages.map(u => {
            const cache = unrecPreviewCache.get(u.id);
            return `
              <div style="background:#fff;border:1px solid #fecaca;border-radius:8px;padding:8px;display:flex;flex-direction:column;gap:6px;font-size:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
                  <b style="color:#7f1d1d;">${U.escHtml(u.pageLabel)}</b>
                  <button class="btn-sm y-dismiss-unrec-page" data-id="${U.escHtml(u.id)}" title="忽略此页">✕</button>
                </div>
                ${cache && cache.thumbUrl
                  ? `<img src="${cache.thumbUrl}" class="y-unrec-thumb" data-id="${U.escHtml(u.id)}" data-title="${U.escHtml(u.pageLabel)}" style="width:100%;height:120px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;cursor:zoom-in;" title="点击放大查看原图" />`
                  : `<div style="height:56px;display:flex;align-items:center;justify-content:center;background:#f8fafc;border-radius:6px;color:#94a3b8;font-size:11px;">刷新后缩略图已释放（重新扫可恢复）</div>`}
                ${u.snippet ? `<div style="color:#64748b;font-size:11px;max-height:32px;overflow:hidden;text-overflow:ellipsis;">OCR片段：${U.escHtml(u.snippet)}</div>` : ''}
                <div style="display:flex;gap:4px;flex-wrap:wrap;">
                  <button class="btn-sm y-unrec-to-doc" data-id="${U.escHtml(u.id)}" style="background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;">✍️ 补录单号</button>
                  <button class="btn-sm y-unrec-to-off" data-id="${U.escHtml(u.id)}" style="background:#f5f3ff;border-color:#c4b5fd;color:#5b21b6;">📦 归不在帐</button>
                </div>
              </div>
            `;
          }).join('')}
        </div>
      </div>` : ''}

      ${state.manualConfirmList.length > 0 ? `
      <div class="panel" style="border-color:#f59e0b;background:#fffbeb;">
        <div class="panel-title" style="margin-bottom:8px;">
          <span style="color:#92400e;">⚠️ 需人工确认（${state.manualConfirmList.length} 处）：扫描到的尾号与物资同时出现在多张候选单据中</span>
          <button class="btn-sm" id="y-clear-amb">清空待确认提醒</button>
        </div>
        <div style="display:flex;flex-direction:column;gap:8px;">
          ${state.manualConfirmList.map(item => `
            <div style="background:#fff;border:1px solid #fcd34d;border-radius:8px;padding:10px 12px;font-size:12px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:6px;">
                <span>
                  <b>📄 ${U.escHtml(item.pageLabel)}</b>
                  ${item.tail5 ? ` · <span class="pill pill-orange">尾号 …${U.escHtml(item.tail5)}</span>` : ''}
                  ${item.matchedCodes && item.matchedCodes.length ? ` · 命中编码：<code>${U.escHtml(item.matchedCodes.join(', '))}</code>` : ''}
                </span>
                <button class="btn-sm y-dismiss-amb" data-id="${U.escHtml(item.id)}">✕ 忽略此条</button>
              </div>
              <div style="display:flex;flex-direction:column;gap:5px;">
                ${item.candidates.map(c => `
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;padding:6px 8px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;">
                    <div>
                      <b>${U.escHtml(c.doc)}</b>
                      <span class="pill pill-blue">${U.escHtml(c.dept)}</span>
                      <span class="pill" style="background:#e2e8f0;color:#334155;">${U.escHtml(c.wh)} · ${U.escHtml(c.date)}</span>
                      <span class="pill pill-orange">命中 ${c.hitCount}/${c.totalItems} 项</span>
                      <div style="color:#475569;margin-top:2px;">${U.escHtml((c.samples || []).join('、'))}</div>
                    </div>
                    <button class="btn btn-success y-confirm-amb" data-id="${U.escHtml(item.id)}" data-doc="${U.escHtml(c.doc)}" style="padding:4px 10px;font-size:12px;">✔ 确认此单已回收</button>
                  </div>
                `).join('')}
              </div>
            </div>
          `).join('')}
        </div>
      </div>` : ''}

      ${(visibleUnrecGroups.length > 0 || filledUnrecCount > 0) ? `
      <div class="unrec-box">
        <div class="panel-title" style="margin-bottom:4px;">
          <span>⚠️ 未回收快填栏（${state.activeLedger === 'ost' ? 'OST' : 'HJF'}）：当前 <b>${pendingExplain}</b> 张空白待填${filledUnrecCount > 0 ? `（已自动隐藏表格中已有文字的 ${filledUnrecCount} 张）` : ''}</span>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            ${filledUnrecCount > 0 ? `<button class="btn-sm" id="y-toggle-filled-unrec">${state.showFilledUnrec ? '🙈 隐藏已有文字' : `👁️ 查看已有文字 (${filledUnrecCount}张)`}</button>` : ''}
            <span class="pill pill-orange">剩余 ${pendingExplain} 张待填</span>
          </div>
        </div>
        ${visibleUnrecGroups.length > 0 ? `
        <div class="unrec-list">
          ${visibleUnrecGroups.map((g, idx) => {
            const curVal = state.unrecReasons[g.doc] ?? (activeRows[g.rowIndices[0] - 1][13] || '');
            const rowSpan = g.rowIndices.length === 1
              ? `第 ${g.rowIndices[0]} 行`
              : `第 ${g.rowIndices[0]}~${g.rowIndices[g.rowIndices.length - 1]} 行（共 ${g.rowIndices.length} 行）`;
            return `<div class="unrec-item" data-doc="${g.doc}">
              <div class="unrec-meta">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <b style="font-size:13.5px;color:#0f172a;">${idx + 1}. ${U.escHtml(g.dept)}</b>
                  <span class="pill pill-blue">${U.escHtml(g.wh)}</span>
                  <span class="pill ${g.whTone}">${U.escHtml(g.whHint)}</span>
                  <span style="color:#64748b;font-size:11.5px;" title="完整单据号：${g.doc}">${g.date || ''} · 单号${g.shortDoc} · ${rowSpan}</span>
                </div>
                <div style="font-size:12.5px;color:#1e293b;font-weight:600;margin-top:3px;">物品：${U.escHtml(g.samples.join('、'))}${g.rowIndices.length > 4 ? ' ...' : ''}</div>
              </div>
              <div class="unrec-actions">
                <button class="chip-btn y-mark-rec-btn" data-doc="${g.doc}" style="background:#dcfce7;border-color:#86efac;color:#166534;font-weight:700;">✔ 已回收</button>
                ${QUICK_REASONS.map(r => `<button class="chip-btn" data-doc="${g.doc}" data-reason="${r}">${r}</button>`).join('')}
                <input type="text" class="unrec-input" data-doc="${g.doc}" value="${U.escHtml(curVal)}" placeholder="输入原因，自动填回原表N列..." />
              </div>
            </div>`;
          }).join('')}
        </div>` : `<div style="font-size:12px;color:#166534;padding:6px 2px;">✅ 所有空白未回收配送单均已填写完毕（另有 ${filledUnrecCount} 张表格原已有文字说明已自动隐藏）。</div>`}
      </div>` : ''}

      <div class="panel">
        <div class="toolbar" style="justify-content:space-between;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            ${(state.rows.length > 0 || state.ostRows.length > 0) ? `
              <button class="btn-sm ${state.activeLedger === 'hjf' ? 'btn-primary' : ''}" id="y-tab-hjf" style="${state.activeLedger === 'hjf' ? 'background:#2563eb;color:#fff;border-color:#2563eb;' : ''}">HJF 台账 (${state.rows.length}行)</button>
              <button class="btn-sm ${state.activeLedger === 'ost' ? 'btn-primary' : ''}" id="y-tab-ost" style="${state.activeLedger === 'ost' ? 'background:#0284c7;color:#fff;border-color:#0284c7;' : ''}">OST 台账 (${state.ostRows.length}行)</button>
            ` : ''}
            <select id="y-filter">
              <option value="all" ${state.filterMode === 'all' ? 'selected' : ''}>显示：全部行 (${activeRows.length})</option>
              <option value="unrec" ${state.filterMode === 'unrec' ? 'selected' : ''}>仅看：未回收配送单 (M=是 且 N≠是)</option>
              <option value="rec" ${state.filterMode === 'rec' ? 'selected' : ''}>仅看：已回收 (N=是)</option>
              <option value="delivery" ${state.filterMode === 'delivery' ? 'selected' : ''}>仅看：需配送 (M=是)</option>
            </select>
          </div>
          <span style="font-size:11.5px;color:#64748b;">铁律：HJF / OST 两表各自 1:1 锁定原行序，仅回填 N 列（黄单是否回收）</span>
        </div>
        <div id="y-table-box"></div>
      </div>
    `;

    // 绑定事件
    const paddleSel = root.querySelector('#y-paddle-mode');
    if (paddleSel) {
      paddleSel.onchange = e => {
        state.paddleMode = e.target.value;
        savePaddleMode(state.paddleMode);
        const msg = state.paddleMode === 'auto' ? '已切换：混合引擎（极速 + 失败页 PaddleOCR 深度补刀）'
          : (state.paddleMode === 'always' ? '已切换：全程深度学习精扫（高召回，耗时稍长）' : '已切换：极速纯本地模式（不加载深度学习模型）');
        U.toast(msg, 'info');
      };
    }

    const tabHjf = root.querySelector('#y-tab-hjf');
    if (tabHjf) tabHjf.onclick = () => { state.activeLedger = 'hjf'; state.page = 1; persistState(); renderModule(root); };
    const tabOst = root.querySelector('#y-tab-ost');
    if (tabOst) tabOst.onclick = () => { state.activeLedger = 'ost'; state.page = 1; persistState(); renderModule(root); };

    const tailInp = root.querySelector('#y-tail-search');
    if (tailInp) {
      tailInp.oninput = e => {
        const pos = e.target.selectionStart;
        state.tailSearch = e.target.value;
        renderModule(root);
        const nextInp = root.querySelector('#y-tail-search');
        if (nextInp) { nextInp.focus(); try { nextInp.setSelectionRange(pos, pos); } catch {} }
      };
    }
    const tailClr = root.querySelector('#y-tail-clear');
    if (tailClr) tailClr.onclick = () => { state.tailSearch = ''; renderModule(root); };

    root.querySelectorAll('.y-mark-rec-btn').forEach(btn => {
      btn.onclick = () => {
        const doc = String(btn.dataset.doc || '').toUpperCase();
        if (!doc) return;
        state.recoveredSet.add(doc);
        if (/^CK\d{10,22}$/.test(doc)) recordOstSlip({ doc, pageLabel: '人工标记' });
        state.manualConfirmList = state.manualConfirmList.filter(it => !it.candidates.some(c => c.doc === doc));
        applyYellowAndReasons();
        persistState();
        renderModule(root);
        U.toast(`✅ 已整单标记回收并回填 N 列：${doc}`, 'success');
      };
    });

    root.querySelectorAll('.y-confirm-amb').forEach(btn => {
      btn.onclick = () => {
        const id = btn.dataset.id;
        const doc = String(btn.dataset.doc || '').toUpperCase();
        if (doc) {
          state.recoveredSet.add(doc);
          if (/^CK\d{10,22}$/.test(doc)) recordOstSlip({ doc, pageLabel: '人工确认' });
        }
        state.manualConfirmList = state.manualConfirmList.filter(it => it.id !== id);
        applyYellowAndReasons();
        persistState();
        renderModule(root);
        U.toast(`✅ 已人工确认整单回收：${doc}`, 'success');
      };
    });
    root.querySelectorAll('.y-dismiss-amb').forEach(btn => {
      btn.onclick = () => {
        state.manualConfirmList = state.manualConfirmList.filter(it => it.id !== btn.dataset.id);
        persistState();
        renderModule(root);
      };
    });
    const btnClrAmb = root.querySelector('#y-clear-amb');
    if (btnClrAmb) btnClrAmb.onclick = () => { state.manualConfirmList = []; persistState(); renderModule(root); };

    // 上传 HJF / OST 台账
    const inXlsx = root.querySelector('#y-in-xlsx');
    root.querySelector('#y-up-xlsx').onclick = () => inXlsx.click();
    inXlsx.onchange = async e => {
      if (!e.target.files[0]) return;
      try {
        await loadYellowTable(e.target.files[0], 'hjf');
        renderModule(root);
      } catch (err) { U.toast('HJF 黄单表解析失败：' + err.message, 'error'); }
      e.target.value = '';
    };

    const inOstXlsx = root.querySelector('#y-in-ost-xlsx');
    root.querySelector('#y-up-ost-xlsx').onclick = () => inOstXlsx.click();
    inOstXlsx.onchange = async e => {
      if (!e.target.files[0]) return;
      try {
        await loadYellowTable(e.target.files[0], 'ost');
        renderModule(root);
      } catch (err) { U.toast('OST 黄单表解析失败：' + err.message, 'error'); }
      e.target.value = '';
    };

    const inPdf = root.querySelector('#y-in-pdf');
    root.querySelector('#y-up-pdf').onclick = () => inPdf.click();
    inPdf.onchange = e => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (!files.length) return;
      startBackgroundPdfScan(files);
    };

    root.querySelector('#y-paste-docs').onclick = () => {
      const raw = prompt('请粘贴已回收黄单的单据号（任意文本均可，自动分离 HJF CCHF 与 OST CK 单号）：');
      if (!raw) return;
      const matches = extractFullDocsFromText(raw);
      if (!matches.length) return U.toast('未检测到有效的 CCHF/CK 单据号', 'warn');
      const { hjfDocs, ostDocs } = splitDocsBySystem(matches);
      hjfDocs.forEach(m => state.recoveredSet.add(m));
      ostDocs.forEach(m => recordOstSlip({ doc: m, pageLabel: '手动粘贴' }));
      applyYellowAndReasons();
      state.pdfLog = `✅ 手动导入 ${matches.length} 个去重单号（HJF ${hjfDocs.length} · OST ${ostDocs.length}）。`;
      persistState();
      U.toast(`已回填 ${matches.length} 个单号（HJF ${hjfDocs.length} / OST ${ostDocs.length}）`, 'success');
      renderModule(root);
    };

    // OST 分离池操作
    const btnCopyOst = root.querySelector('#y-copy-ost-docs');
    if (btnCopyOst) {
      btnCopyOst.onclick = async () => {
        const text = state.ostRecoveredList.map(o => o.doc).join('\n');
        const ok = await U.copyText(text);
        U.toast(ok ? `✅ 已复制全部 ${state.ostRecoveredList.length} 个 OST (CK) 单据号` : '复制失败', ok ? 'success' : 'error');
      };
    }
    const btnClearOst = root.querySelector('#y-clear-ost-docs');
    if (btnClearOst) {
      btnClearOst.onclick = () => {
        state.ostRecoveredList = [];
        persistState();
        renderModule(root);
        U.toast('已清空 OST 分离池', 'info');
      };
    }
    root.querySelectorAll('.y-del-ost').forEach(btn => {
      btn.onclick = () => {
        const doc = btn.dataset.doc;
        state.ostRecoveredList = state.ostRecoveredList.filter(o => o.doc !== doc);
        persistState();
        renderModule(root);
      };
    });

    // 不在帐操作
    const btnOffAdd = root.querySelector('#y-off-add');
    if (btnOffAdd) {
      btnOffAdd.onclick = () => {
        const date = (root.querySelector('#y-off-date')?.value || '').trim();
        const dept = (root.querySelector('#y-off-dept')?.value || '').trim();
        const codesRaw = (root.querySelector('#y-off-codes')?.value || '').trim();
        const docRaw = (root.querySelector('#y-off-doc')?.value || '').trim();
        if (!dept && !codesRaw && !docRaw) return U.toast('请至少填写领料部门、编码/物资或单号中的一项', 'warn');
        const codes = extractOffLedgerBinCodes(codesRaw);
        recordOffLedgerSlip({
          doc: docRaw,
          date,
          dept: dept || '不在帐领用',
          codes: codes.length ? codes : (codesRaw ? [codesRaw] : []),
          pageLabel: '人工登记',
          note: codesRaw && codes.length ? codesRaw : '',
          source: 'manual'
        });
        persistState();
        renderModule(root);
        U.toast('✅ 已登记不在帐黄单回收', 'success');
      };
    }
    root.querySelectorAll('.y-del-off').forEach(btn => {
      btn.onclick = () => {
        state.offLedgerList = state.offLedgerList.filter(o => o.id !== btn.dataset.id);
        persistState();
        renderModule(root);
      };
    });
    const btnClearOff = root.querySelector('#y-clear-off');
    if (btnClearOff) btnClearOff.onclick = () => { state.offLedgerList = []; persistState(); renderModule(root); U.toast('已清空不在帐记录', 'info'); };
    const btnCopyOff = root.querySelector('#y-copy-off');
    if (btnCopyOff) {
      btnCopyOff.onclick = async () => {
        const headers = ['单号/标记', '日期', '领料部门', '编码/物资', '来源页/备注'];
        const offRows = state.offLedgerList.map(o => [
          o.doc || '无单据号(不在帐)', o.date || '', o.dept || '',
          (o.codes || []).join(', '), [o.note, o.pageLabel].filter(Boolean).join(' · ')
        ]);
        const ok = await U.copyAsTSV(headers, offRows, true);
        U.toast(ok ? `✅ 已复制 ${offRows.length} 条不在帐黄单记录` : '复制失败', ok ? 'success' : 'error');
      };
    }

    // 未识别页抽屉操作
    const btnClrUnrecPages = root.querySelector('#y-clear-unrec-pages');
    if (btnClrUnrecPages) {
      btnClrUnrecPages.onclick = () => {
        state.unrecognizedPages = [];
        unrecPreviewCache.clear();
        persistState();
        renderModule(root);
      };
    }
    root.querySelectorAll('.y-dismiss-unrec-page').forEach(btn => {
      btn.onclick = () => {
        state.unrecognizedPages = state.unrecognizedPages.filter(u => u.id !== btn.dataset.id);
        unrecPreviewCache.delete(btn.dataset.id);
        persistState();
        renderModule(root);
      };
    });
    root.querySelectorAll('.y-unrec-thumb').forEach(img => {
      img.onclick = () => {
        const c = unrecPreviewCache.get(img.dataset.id);
        if (c) showImageModal(img.dataset.title || '黄单原图', c.fullUrl || c.thumbUrl);
      };
    });
    root.querySelectorAll('.y-unrec-to-off').forEach(btn => {
      btn.onclick = () => {
        const item = state.unrecognizedPages.find(u => u.id === btn.dataset.id);
        if (!item) return;
        recordOffLedgerSlip({
          doc: '',
          date: item.dateHint || state.pdfDateInfo?.start || '',
          dept: '不在帐领用(人工归类)',
          codes: [],
          pageLabel: item.pageLabel,
          note: item.snippet ? item.snippet.slice(0, 40) : '未识别页转不在帐',
          source: 'manual'
        });
        state.unrecognizedPages = state.unrecognizedPages.filter(u => u.id !== btn.dataset.id);
        unrecPreviewCache.delete(btn.dataset.id);
        persistState();
        renderModule(root);
        U.toast(`✅ 已将 ${item.pageLabel} 归入不在帐回收`, 'success');
      };
    });
    root.querySelectorAll('.y-unrec-to-doc').forEach(btn => {
      btn.onclick = () => {
        const item = state.unrecognizedPages.find(u => u.id === btn.dataset.id);
        if (!item) return;
        const val = prompt(`请输入 ${item.pageLabel} 的完整单号（CCHF.../CK...）或后 5 位尾号进行定位：`);
        if (!val || !val.trim()) return;
        const clean = val.trim().toUpperCase();
        const fulls = extractFullDocsFromText(clean);
        if (fulls.length) {
          fulls.forEach(d => {
            state.recoveredSet.add(d);
            if (/^CK\d{10,22}$/.test(d)) recordOstSlip({ doc: d, date: item.dateHint, pageLabel: item.pageLabel });
          });
          state.unrecognizedPages = state.unrecognizedPages.filter(u => u.id !== btn.dataset.id);
          unrecPreviewCache.delete(btn.dataset.id);
          applyYellowAndReasons();
          persistState();
          renderModule(root);
          U.toast(`✅ 已补录并标记回收：${fulls.join(', ')}`, 'success');
        } else {
          state.tailSearch = clean;
          renderModule(root);
          U.toast(`已把「${clean}」填入上方快查栏，请确认目标单据`, 'info');
        }
      };
    });

    // 切换显示/隐藏原表已有文字说明的单据
    const btnToggleFilled = root.querySelector('#y-toggle-filled-unrec');
    if (btnToggleFilled) {
      btnToggleFilled.onclick = () => {
        state.showFilledUnrec = !state.showFilledUnrec;
        renderModule(root);
      };
    }

    // 未回收原因快填
    root.querySelectorAll('.chip-btn[data-reason]').forEach(btn => {
      btn.onclick = () => {
        const doc = btn.dataset.doc;
        const reason = btn.dataset.reason;
        state.unrecReasons[doc] = reason;
        applyYellowAndReasons();
        persistState();
        renderModule(root);
        U.toast(`已同步 [${doc}] -> "${reason}" 至 N 列`, 'success');
      };
    });
    root.querySelectorAll('.unrec-input').forEach(inp => {
      inp.onchange = () => {
        const doc = inp.dataset.doc;
        state.unrecReasons[doc] = inp.value.trim();
        applyYellowAndReasons();
        persistState();
        renderModule(root);
      };
    });

    root.querySelector('#y-copy-col').onclick = async () => {
      const lines = activeRows.map(r => String(r[13] ?? '').replace(/[\t\r\n]+/g, ' '));
      const ok = await U.copyText(lines.join('\n'));
      U.toast(ok ? `✅ 已复制 ${state.activeLedger === 'ost' ? 'OST' : 'HJF'} 表 N 列（共 ${lines.length} 行，1:1 对齐原行序）` : '复制失败', ok ? 'success' : 'error');
    };

    root.querySelector('#y-copy-all').onclick = async () => {
      const ok = await U.copyAsTSV(HEADERS_16, activeRows, false);
      U.toast(ok ? `✅ 已复制 ${activeRows.length} 行完整原顺序数据` : '复制失败', ok ? 'success' : 'error');
    };

    root.querySelector('#y-exp').onclick = () => {
      const sheets = [];
      if (state.rows.length) {
        sheets.push({ name: 'HJF黄单核对结果', headers: HEADERS_16, rows: state.rows, textCols: [1, 2, 6, 15], numCols: [9], colWidths: COL_WIDTHS });
      }
      if (state.ostRows.length) {
        sheets.push({ name: 'OST黄单核对结果', headers: HEADERS_16, rows: state.ostRows, textCols: [1, 2, 6, 15], numCols: [9], colWidths: COL_WIDTHS });
      }
      if (state.ostRecoveredList.length) {
        sheets.push({
          name: 'OST_CK分离单号',
          headers: ['OST单据号(CK)', '识别日期', '来源页', '状态'],
          rows: state.ostRecoveredList.map(o => [o.doc, o.date || '', o.pageLabel || '', '已回收']),
          textCols: [0, 1],
          colWidths: [24, 14, 28, 12]
        });
      }
      if (state.offLedgerList.length) {
        sheets.push({
          name: '不在帐回收',
          headers: ['单号/标记', '日期', '领料部门', '编码/物资', '来源页/备注', '状态'],
          rows: state.offLedgerList.map(o => [
            o.doc || '无单据号(不在帐)', o.date || '', o.dept || '',
            (o.codes || []).join(', '), [o.note, o.pageLabel].filter(Boolean).join(' · '), '不在帐已回收'
          ]),
          textCols: [0, 1, 3],
          colWidths: [24, 14, 16, 28, 32, 14]
        });
      }
      if (!sheets.length) return;
      U.exportWorkbook(sheets, '黄单回收核对结果.xlsx');
      U.toast('已导出：黄单回收核对结果.xlsx', 'success');
    };

    root.querySelector('#y-filter').onchange = e => {
      state.filterMode = e.target.value;
      state.page = 1;
      renderModule(root);
    };

    U.renderPagedTable(root.querySelector('#y-table-box'), {
      headers: HEADERS_16,
      rows: displayRows,
      page: state.page,
      pageSize: 100,
      rowClassFn: row => {
        if (row[13] === '是') return 'row-ok';
        if (row[12] === '是' && !row[13]) return 'row-warn';
        return '';
      },
      cellRenderFn: (val, row, absIdx, cIdx) => {
        if (cIdx === 13 && val === '是') return `<span class="pill pill-green">是</span>`;
        if (cIdx === 13 && val) return `<span class="pill pill-orange">${U.escHtml(val)}</span>`;
        if (cIdx === 13 && row[12] === '是') return `<span style="color:#dc2626;font-weight:600;">待回收</span>`;
        return U.escHtml(val);
      },
      onPageChange: pg => { state.page = pg; renderModule(root); }
    });

    // 恢复窗口与局部列表滚动条位置，杜绝填写一次就弹回顶部
    const restoreScroll = () => {
      const nextUnrecList = root.querySelector('.unrec-list');
      if (nextUnrecList && prevUnrecScroll > 0) nextUnrecList.scrollTop = prevUnrecScroll;
      const nextTableWrap = root.querySelector('.table-wrap');
      if (nextTableWrap) {
        if (prevTableScrollTop > 0) nextTableWrap.scrollTop = prevTableScrollTop;
        if (prevTableScrollLeft > 0) nextTableWrap.scrollLeft = prevTableScrollLeft;
      }
      if (prevWinY > 0) window.scrollTo({ top: prevWinY, behavior: 'instant' });
    };
    restoreScroll();
    requestAnimationFrame(restoreScroll);
  }

  WB.register({
    id: 'mod_yellow_slip',
    icon: '📄',
    title: '黄单回收核对',
    async mount(container) {
      this._root = container;
      activeRoot = container;
      renderModule(container);
      await hydrateState();
      if (activeRoot === container && container.isConnected) {
        renderModule(container);
      }
    },
    async handleIncomingFiles(files) {
      const excels = files.filter(f => /\.(xlsx?|csv)$/i.test(f.name));
      const pdfs = files.filter(f => /\.pdf$/i.test(f.name));
      for (const f of excels) {
        await loadYellowTable(f, 'auto');
      }
      if (pdfs.length) startBackgroundPdfScan(pdfs);
      refreshIfVisible();
    }
  });
})();
