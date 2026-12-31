/**
 * 独立模块：黄单回收核对（三路台账：HJF / OST / 不在帐，均支持导入原表自动回填「是」+ 独立清空 + Bradley/PaddleOCR 混合引擎）
 * 与【16列精简与自取】100% 物理隔离、独立存储，互不覆盖。
 */
(function () {
  'use strict';

  const U = WB.Utils;
  const COMPANY_MODE_KEY = 'wb_ys_company_mode_v1';
  const VALID_YS_MODES = ['hjf', 'ost_vnext', 'kps', 'bjl', 'ckm'];
  const _ysSavedMode = localStorage.getItem(COMPANY_MODE_KEY);
  let companyMode = VALID_YS_MODES.includes(_ysSavedMode) ? _ysSavedMode : 'hjf';
  const getYellowStoreKey = () => {
    if (companyMode === 'kps') return 'kps_yellow_slip_db';
    if (companyMode === 'bjl') return 'bjl_yellow_slip_db';
    if (companyMode === 'ckm') return 'ckm_yellow_slip_db';
    if (companyMode === 'ost_vnext') return 'ost_vnext_yellow_slip_db';
    return 'mod_yellow_slip';
  };
  const HEADERS_16 = [
    '库存组织', '单据号', '出库日期', '仓库', '出入库类型', '领料部门',
    '物料编码', '物料名称', '单位', '实发数量', '备注', '行备注',
    '是否配送', '黄单是否回收', '欠请购单', '货位编码'
  ];
  const KPS_HEADERS_14 = [
    '出库单号', '出库日期', '仓库', '出入库类型', '领料部门',
    '物料编码', '物料名称', '单位', '实发数量', '行备注',
    '是否配送', '黄单是否回收', '备注', '货位编码'
  ];
  const KPS_COL_WIDTHS_14 = [22, 12, 10, 26, 18, 14, 24, 8, 12, 30, 10, 14, 26, 18];
  const row16ToKps14 = r => [r[1], r[2], r[3], r[4], r[5], r[6], r[7], r[8], r[9], r[11], r[12], r[13], r[10], r[15]];
  const COL_WIDTHS = [24, 22, 12, 10, 26, 18, 14, 22, 8, 12, 26, 32, 10, 14, 12, 18];
  const OFF_HEADERS_10 = [
    '领用日期', '物资编码', '名称', '印尼语', '规格型号',
    '单位', '数量', '领用部门', '是否配送', '黄单是否回收'
  ];
  const OFF_COL_WIDTHS_10 = [15, 14, 22, 16, 26, 9, 10, 24, 10, 14];
  const QUICK_REASONS = ['物资已领取', '自取延迟', '配送延迟', '开单延迟'];
  const DOC_REGEX = /(?:CCHF|CCKP|CK)\d{10,22}(?![\-A-Z0-9])/gi;
  const PADDLE_MODE_KEY = 'wb_ys_paddle_mode_v1';
  const CROP_FOCUS_KEY = 'wb_ys_crop4_mode_v1';

  function normalizeDocKey(v) {
    return U.cleanStr(v)
      .replace(/[\u200B-\u200D\uFEFF]/g, '')
      .replace(/[\uFF01-\uFF5E]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/^['‘’`]+/, '')
      .replace(/[\r\n\t\s]+/g, '')
      .toUpperCase();
  }

  function isRecYesVal(v) {
    const s = U.cleanStr(v).toUpperCase();
    return s === '是' || s === '已回收' || s === 'Y' || s === 'YES';
  }

  let activeRoot = null;
  let ocrWorkers = null;
  let chiOcrWorker = null;
  let ocrIdleTimer = null;
  let paddleService = null;
  let paddleWorker = null;
  let paddleWorkerReqId = 0;
  const paddleWorkerReqs = new Map();
  let paddleLoadingPromise = null;
  let paddleFailedReason = '';
  let paddleIdleTimer = null;

  const MAX_IMG_CACHE = 5000;
  const unrecPreviewCache = new Map(); // id -> { thumbUrl, fullUrl }
  const docPreviewCache = new Map();   // doc or pageLabel -> { thumbUrl, fullUrl, pageLabel }
  const rawXlsxMeta = { hjf: null, ost: null, off: null }; // 原样无损回填导出所需的原 .xlsx 缓存

  // 本地独立 IndexedDB 照片预览缓存（不占 Cloudflare D1 额度，刷新页面不丢失原图预览）
  let _imgDbPromise = null;
  function openImgCacheDb() {
    if (_imgDbPromise) return _imgDbPromise;
    _imgDbPromise = new Promise(resolve => {
      try {
        const req = indexedDB.open('wb_yellow_img_cache_v1', 1);
        req.onupgradeneeded = e => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains('imgs')) db.createObjectStore('imgs');
        };
        req.onsuccess = e => resolve(e.target.result);
        req.onerror = () => resolve(null);
      } catch (_) { resolve(null); }
    });
    return _imgDbPromise;
  }
  function saveImgCacheToIdb(kind, key, val) {
    openImgCacheDb().then(db => {
      if (!db) return;
      try {
        const tx = db.transaction('imgs', 'readwrite');
        tx.objectStore('imgs').put({ kind, key, val, ts: Date.now() }, `${kind}::${key}`);
      } catch (_) {}
    });
  }
  function deleteImgCacheFromIdb(kind, key) {
    openImgCacheDb().then(db => {
      if (!db) return;
      try {
        const tx = db.transaction('imgs', 'readwrite');
        tx.objectStore('imgs').delete(`${kind}::${key}`);
      } catch (_) {}
    });
  }
  function clearImgCacheInIdb(kind = null) {
    openImgCacheDb().then(db => {
      if (!db) return;
      try {
        const tx = db.transaction('imgs', 'readwrite');
        const store = tx.objectStore('imgs');
        if (!kind) { store.clear(); return; }
        const curReq = store.openCursor();
        curReq.onsuccess = e => {
          const cur = e.target.result;
          if (!cur) return;
          if (cur.value && cur.value.kind === kind) cur.delete();
          cur.continue();
        };
      } catch (_) {}
    });
  }
  async function loadImgCacheFromIdb() {
    const db = await openImgCacheDb();
    if (!db) return;
    return new Promise(resolve => {
      try {
        const tx = db.transaction('imgs', 'readonly');
        const req = tx.objectStore('imgs').getAll();
        req.onsuccess = () => {
          // 按时间从新到旧加载，确保最新扫描的 PDF 原图永远优先恢复，不被历史旧图挤掉
          const all = (req.result || []).sort((a, b) => (b && b.ts || 0) - (a && a.ts || 0));
          for (const rec of all) {
            if (!rec || !rec.key || !rec.val) continue;
            if (rec.kind === 'doc' && !docPreviewCache.has(rec.key) && docPreviewCache.size < MAX_IMG_CACHE) {
              docPreviewCache.set(rec.key, rec.val);
            } else if (rec.kind === 'unrec' && !unrecPreviewCache.has(rec.key) && unrecPreviewCache.size < MAX_IMG_CACHE) {
              unrecPreviewCache.set(rec.key, rec.val);
            }
          }
          resolve();
        };
        req.onerror = () => resolve();
      } catch (_) { resolve(); }
    });
  }
  function setDocPreview(key, val) {
    if (!key || !val) return;
    if (docPreviewCache.size >= MAX_IMG_CACHE && !docPreviewCache.has(key)) {
      const oldestKey = docPreviewCache.keys().next().value;
      if (oldestKey !== undefined) {
        docPreviewCache.delete(oldestKey);
        deleteImgCacheFromIdb('doc', oldestKey);
      }
    }
    docPreviewCache.set(key, val);
    saveImgCacheToIdb('doc', key, val);
  }
  function setUnrecPreview(key, val) {
    if (!key || !val) return;
    if (unrecPreviewCache.size >= MAX_IMG_CACHE && !unrecPreviewCache.has(key)) {
      const oldestKey = unrecPreviewCache.keys().next().value;
      if (oldestKey !== undefined) {
        unrecPreviewCache.delete(oldestKey);
        deleteImgCacheFromIdb('unrec', oldestKey);
      }
    }
    unrecPreviewCache.set(key, val);
    saveImgCacheToIdb('unrec', key, val);
  }
  function getDocPreview(primaryKey, fallbackKey) {
    const pNorm = primaryKey ? normalizeDocKey(primaryKey) : '';
    const fNorm = fallbackKey ? normalizeDocKey(fallbackKey) : '';
    if (primaryKey && docPreviewCache.has(primaryKey)) return docPreviewCache.get(primaryKey);
    if (pNorm && docPreviewCache.has(pNorm)) return docPreviewCache.get(pNorm);
    if (fallbackKey && docPreviewCache.has(fallbackKey)) return docPreviewCache.get(fallbackKey);
    if (fNorm && docPreviewCache.has(fNorm)) return docPreviewCache.get(fNorm);
    const cloudMap = state && state.unmatchedThumbs;
    if (cloudMap) {
      if (primaryKey && cloudMap[primaryKey]) return cloudMap[primaryKey];
      if (pNorm && cloudMap[pNorm]) return cloudMap[pNorm];
      if (fallbackKey && cloudMap[fallbackKey]) return cloudMap[fallbackKey];
      if (fNorm && cloudMap[fNorm]) return cloudMap[fNorm];
    }
    return null;
  }
  function getUnrecPreview(id, pageLabel) {
    if (id && unrecPreviewCache.has(id)) return unrecPreviewCache.get(id);
    if (pageLabel && docPreviewCache.has(pageLabel)) return docPreviewCache.get(pageLabel);
    const cloudMap = state && state.unmatchedThumbs;
    if (cloudMap) {
      if (id && cloudMap[`unrec::${id}`]) return cloudMap[`unrec::${id}`];
      if (pageLabel && cloudMap[pageLabel]) return cloudMap[pageLabel];
    }
    return null;
  }

  function loadSavedPaddleMode() {
    try {
      const v = localStorage.getItem(PADDLE_MODE_KEY);
      if (v === 'auto' || v === 'off' || v === 'always') return v;
    } catch {}
    return 'auto';
  }

  function savePaddleMode(mode) {     try { localStorage.setItem(PADDLE_MODE_KEY, mode); } catch {}   }    function loadSavedCropFocusMode() {     try {       const v = localStorage.getItem(CROP_FOCUS_KEY);       if (v === '0' || v === 'false') return false;     } catch {}     return true;   }    function saveCropFocusMode(enabled) {     try { localStorage.setItem(CROP_FOCUS_KEY, enabled ? '1' : '0'); } catch {}   }

  function scheduleOcrWorkerCleanup() {
    clearTimeout(ocrIdleTimer);
    ocrIdleTimer = setTimeout(async () => {
      if (state.scanning) return;
      if (ocrWorkers && ocrWorkers.length) {
        const toKill = ocrWorkers;
        ocrWorkers = null;
        for (const w of toKill) {
          try { await w.terminate(); } catch (_) {}
        }
      }
      if (chiOcrWorker) {
        const cw = chiOcrWorker;
        chiOcrWorker = null;
        try { await cw.terminate(); } catch (_) {}
      }
    }, 90000);
  }

  function schedulePaddleCleanup() {
    clearTimeout(paddleIdleTimer);
    paddleIdleTimer = setTimeout(async () => {
      if (state.scanning) return;
      if (paddleWorker) {
        const pw = paddleWorker;
        paddleWorker = null;
        try { pw.terminate(); } catch (_) {}
      }
      if (paddleService) {
        const svc = paddleService;
        paddleService = null;
        try { if (typeof svc.destroy === 'function') await svc.destroy(); } catch (_) {}
      }
    }, 90000);
  }

  let state = {
    // ① HJF 台账（16列原序锁死）
    rows: [],
    origRecHjf: [],
    strikeHjf: [],
    hasHeaderInSource: false,
    sourceName: '',
    // ② OST 台账（16列原序锁死）
    ostRows: [],
    origRecOst: [],
    strikeOst: [],
    ostHasHeader: false,
    ostSourceName: '',
    // ③ 不在帐台账（100%保留原表全部列与原行序，自动定位单号/编码/日期/回收列并回填「是」）
    offTableHeaders: [],
    offTableRows: [],
    origRecOff: [],
    strikeOff: [],
    offTableMeta: { docCol: -1, codeCol: -1, dateCol: -1, deptCol: -1, nameCol: -1, delivCol: -1, recCol: -1, hasHeader: true },
    offTableSourceName: '',
    offManualRecRows: {}, // { rowIdx: true }
    offReasons: {},       // { rowKey: reasonText }

    // 当前子页签：'hjf' | 'ost' | 'off' | 'review'
    activeTab: 'hjf',

    // PDF 扫描产出（可一键单独清空）
    scannedPdfNames: [],
    recoveredSet: new Set(),
    ostRecoveredList: [],   // [{ doc, date, pageLabel, codes }]
    manualConfirmList: [],  // 需人工确认消歧队列
    offLedgerList: [],      // 不在帐扫描记录 [{ id, doc, date, dept, codes, pageLabel, note, source }]
    unrecognizedPages: [],  // [{ id, pageLabel, snippet, dateHint }]
    pdfDateInfo: { start: '', end: '', dates: [] },
    unmatchedThumbs: {},  // 轻量云端备份：未核对上 / 未识别照片缩略图（防换机/清缓存丢失）

    paddleMode: loadSavedPaddleMode(),
    cropFocusMode: loadSavedCropFocusMode(),
    syncPhotoOnScan: (() => { try { return localStorage.getItem('wb_ys_sync_photo_v1') !== '0'; } catch { return true; } })(),
    viewDateStart: '',
    viewDateEnd: '',
    tailSearch: '',
    unrecReasons: {},
    showFilledUnrec: false,
    filterMode: 'all',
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

  function buildCloudPreviewBackup() {
    const out = {};
    let count = 0;
    let usedBytes = 0;
    const MAX_CLOUD_THUMBS = 150;
    const MAX_CLOUD_BYTES = 750 * 1024;
    const put = (key, cache, includeFull = false) => {
      if (!key || !cache || !cache.thumbUrl || count >= MAX_CLOUD_THUMBS || out[key]) return;
      const entry = {
        thumbUrl: cache.thumbUrl,
        fullUrl: (includeFull && cache.fullUrl) ? cache.fullUrl : cache.thumbUrl,
        pageLabel: cache.pageLabel || ''
      };
      const estBytes = key.length + (entry.thumbUrl ? entry.thumbUrl.length : 0) + (entry.fullUrl ? entry.fullUrl.length : 0) + (entry.pageLabel ? entry.pageLabel.length : 0) + 48;
      if (usedBytes + estBytes > MAX_CLOUD_BYTES) {
        if (includeFull && entry.fullUrl !== entry.thumbUrl) {
          const fb = { thumbUrl: cache.thumbUrl, fullUrl: cache.thumbUrl, pageLabel: cache.pageLabel || '' };
          const fbBytes = key.length + (fb.thumbUrl.length * 2) + fb.pageLabel.length + 48;
          if (usedBytes + fbBytes <= MAX_CLOUD_BYTES) {
            out[key] = fb;
            usedBytes += fbBytes;
            count++;
          }
        }
        return;
      }
      out[key] = entry;
      usedBytes += estBytes;
      count++;
    };
    const hjfSet = new Set(state.rows.map(r => normalizeDocKey(r[1])).filter(Boolean));
    const ostSet = new Set(state.ostRows.map(r => normalizeDocKey(r[1])).filter(Boolean));

    // 1. OST 未核对上照片（保留高清原图，长期有效）
    for (const o of (state.ostRecoveredList || [])) {
      if (!o || !o.doc) continue;
      const d = normalizeDocKey(o.doc);
      if (!d || (ostSet.size > 0 && ostSet.has(d))) continue;
      const c = getDocPreview(d, o.pageLabel);
      if (c) put(d, c, true);
    }
    // 2. HJF 未核对上照片（保留高清原图）
    for (const rawD of state.recoveredSet) {
      const d = normalizeDocKey(rawD);
      if (!d || /^CK\d{10,22}$/.test(d)) continue;
      if (hjfSet.size > 0 && hjfSet.has(d)) continue;
      const c = getDocPreview(d, '');
      if (c) put(d, c, true);
    }
    // 3. 不在帐未核对上照片（保留高清原图）
    for (const o of (state.offLedgerList || [])) {
      if (!o || !o.pageLabel || Number(o._matchedCount || 0) > 0) continue;
      const c = getDocPreview(o.pageLabel, o.doc);
      if (c) put(o.pageLabel, c, true);
    }
    // 4. 未识别照片（保留高清原图）
    for (const u of (state.unrecognizedPages || [])) {
      if (!u || !u.id) continue;
      const c = getUnrecPreview(u.id, u.pageLabel);
      if (c) put(`unrec::${u.id}`, c, true);
    }
    // 5. OST 已核对照片（保留缩略图，防止换表/换端丢失）
    for (const o of (state.ostRecoveredList || [])) {
      if (!o || !o.doc) continue;
      const d = normalizeDocKey(o.doc);
      if (!d || out[d]) continue;
      const c = getDocPreview(d, o.pageLabel);
      if (c) put(d, c, false);
    }
    // 6. HJF / 不在帐已核对照片（利用剩余预算保留缩略图）
    for (const rawD of state.recoveredSet) {
      const d = normalizeDocKey(rawD);
      if (!d || /^CK\d{10,22}$/.test(d) || out[d]) continue;
      const c = getDocPreview(d, '');
      if (c) put(d, c, false);
    }
    for (const o of (state.offLedgerList || [])) {
      if (!o || !o.pageLabel || out[o.pageLabel]) continue;
      const c = getDocPreview(o.pageLabel, o.doc);
      if (c) put(o.pageLabel, c, false);
    }
    return out;
  }

  function resetStateForCompanySwitch() {
    state.rows = [];
    state.origRecHjf = [];
    state.strikeHjf = [];
    state.hasHeaderInSource = false;
    state.sourceName = '';
    state.ostRows = [];
    state.origRecOst = [];
    state.strikeOst = [];
    state.ostHasHeader = false;
    state.ostSourceName = '';
    state.offTableHeaders = [];
    state.offTableRows = [];
    state.origRecOff = [];
    state.strikeOff = [];
    state.offTableMeta = { docCol: -1, codeCol: -1, dateCol: -1, deptCol: -1, nameCol: -1, delivCol: -1, recCol: -1, hasHeader: true };
    state.offTableSourceName = '';
    state.offManualRecRows = {};
    state.offReasons = {};
    state.activeTab = 'hjf';
    state.scannedPdfNames = [];
    state.recoveredSet = new Set();
    state.ostRecoveredList = [];
    state.manualConfirmList = [];
    state.offLedgerList = [];
    state.unrecognizedPages = [];
    state.pdfDateInfo = { start: '', end: '', dates: [] };
    state.unmatchedThumbs = {};
    state.unrecReasons = {};
    state.viewDateStart = '';
    state.viewDateEnd = '';
    state.pdfLog = '';
    state.page = 1;
    state._hydrated = false;
  }

  function persistState() {
    state.unmatchedThumbs = buildCloudPreviewBackup();
    WB.Store.save(getYellowStoreKey(), {
      rows: state.rows,
      origRecHjf: state.origRecHjf,
      strikeHjf: state.strikeHjf,
      hasHeaderInSource: state.hasHeaderInSource,
      sourceName: state.sourceName,
      ostRows: state.ostRows,
      origRecOst: state.origRecOst,
      strikeOst: state.strikeOst,
      ostHasHeader: state.ostHasHeader,
      ostSourceName: state.ostSourceName,
      offTableHeaders: state.offTableHeaders,
      offTableRows: state.offTableRows,
      origRecOff: state.origRecOff,
      strikeOff: state.strikeOff,
      offTableMeta: state.offTableMeta,
      offTableSourceName: state.offTableSourceName,
      offManualRecRows: state.offManualRecRows,
      offReasons: state.offReasons,
      activeTab: state.activeTab,
      scannedPdfNames: state.scannedPdfNames,
      recoveredList: Array.from(state.recoveredSet),
      ostRecoveredList: state.ostRecoveredList,
      manualConfirmList: state.manualConfirmList,
      offLedgerList: state.offLedgerList,
      unrecognizedPages: state.unrecognizedPages.slice(0, 500),
      pdfDateInfo: state.pdfDateInfo,
      unmatchedThumbs: state.unmatchedThumbs,
      unrecReasons: state.unrecReasons,
      viewDateStart: state.viewDateStart,
      viewDateEnd: state.viewDateEnd,
      pdfLog: state.pdfLog
    });
  }

  async function hydrateState() {
    if (state.scanning || (state._hydrated && !(WB.Undo && WB.Undo.applying))) return;
    const saved = await WB.Store.load(getYellowStoreKey());
    if (saved && !state.scanning) {
      state.rows = saved.rows || [];
      state.origRecHjf = saved.origRecHjf || state.rows.map(r => U.cleanStr(r[13]));
      state.strikeHjf = Array.isArray(saved.strikeHjf) ? saved.strikeHjf : [];
      state.hasHeaderInSource = !!saved.hasHeaderInSource;
      state.sourceName = saved.sourceName || '';
      state.ostRows = saved.ostRows || [];
      state.origRecOst = saved.origRecOst || state.ostRows.map(r => U.cleanStr(r[13]));
      state.strikeOst = Array.isArray(saved.strikeOst) ? saved.strikeOst : [];
      state.ostHasHeader = !!saved.ostHasHeader;
      state.ostSourceName = saved.ostSourceName || '';
      state.offTableHeaders = saved.offTableHeaders || [];
      state.offTableRows = saved.offTableRows || [];
      state.origRecOff = saved.origRecOff || [];
      state.strikeOff = Array.isArray(saved.strikeOff) ? saved.strikeOff : [];
      state.offTableMeta = saved.offTableMeta || { docCol: -1, codeCol: -1, dateCol: -1, deptCol: -1, nameCol: -1, delivCol: -1, recCol: -1, hasHeader: true };
      state.offTableSourceName = saved.offTableSourceName || '';
      state.offManualRecRows = saved.offManualRecRows || {};
      state.offReasons = saved.offReasons || {};
      const validTabs = ['hjf', 'ost', 'off', 'review', 'photos'];
      state.activeTab = validTabs.includes(saved.activeTab) ? saved.activeTab : (saved.activeLedger === 'ost' ? 'ost' : 'hjf');
      state.scannedPdfNames = Array.isArray(saved.scannedPdfNames) ? saved.scannedPdfNames : [];
      state.recoveredSet = new Set(saved.recoveredList || []);
      state.ostRecoveredList = Array.isArray(saved.ostRecoveredList) ? saved.ostRecoveredList : [];
      state.manualConfirmList = Array.isArray(saved.manualConfirmList) ? saved.manualConfirmList : [];
      state.offLedgerList = Array.isArray(saved.offLedgerList) ? saved.offLedgerList : [];
      state.unrecognizedPages = Array.isArray(saved.unrecognizedPages) ? saved.unrecognizedPages : [];
      state.pdfDateInfo = saved.pdfDateInfo || { start: '', end: '', dates: [] };
      state.unmatchedThumbs = (saved.unmatchedThumbs && typeof saved.unmatchedThumbs === 'object') ? saved.unmatchedThumbs : {};
      state.unrecReasons = saved.unrecReasons || {};
      state.viewDateStart = saved.viewDateStart || '';
      state.viewDateEnd = saved.viewDateEnd || '';
      state.pdfLog = saved.pdfLog || '';
      applyYellowAndReasons();
    }
    await loadImgCacheFromIdb();
    // 云端缩略图兜底恢复（本地 IndexedDB 无图时补入并写回本地缓存，长期有效免重新导入 PDF）
    if (state.unmatchedThumbs && typeof state.unmatchedThumbs === 'object') {
      for (const [k, v] of Object.entries(state.unmatchedThumbs)) {
        if (!v || !v.thumbUrl) continue;
        if (k.startsWith('unrec::')) {
          const uid = k.slice(7);
          const existing = unrecPreviewCache.get(uid);
          const betterFull = v.fullUrl && v.fullUrl !== v.thumbUrl && (!existing || !existing.fullUrl || existing.fullUrl === existing.thumbUrl);
          if (!existing || betterFull) setUnrecPreview(uid, v);
        } else {
          const normKey = normalizeDocKey(k);
          const existing = docPreviewCache.get(k) || (normKey ? docPreviewCache.get(normKey) : null);
          const betterFull = v.fullUrl && v.fullUrl !== v.thumbUrl && (!existing || !existing.fullUrl || existing.fullUrl === existing.thumbUrl);
          if (!existing || betterFull) {
            setDocPreview(k, v);
            if (normKey && normKey !== k && !docPreviewCache.has(normKey)) {
              setDocPreview(normKey, v);
            }
          }
        }
      }
    }
    // 负数数量（回冲/退库）自动清空「是否配送」并标「回冲」；施工管理部全部为自取（不计配送）
    const markNegRows = (arr, qIdx, dIdx, yIdx, deptIdx = -1) => {
      if (!Array.isArray(arr) || qIdx < 0 || yIdx < 0) return;
      arr.forEach(r => {
        if (!r || typeof r !== 'object') return;
        const qv = r[qIdx];
        if (qv !== '' && qv != null && U.parseNum(qv) < 0) {
          if (dIdx >= 0) r[dIdx] = '';
          r[yIdx] = '回冲';
        } else if (deptIdx >= 0 && dIdx >= 0 && String(r[deptIdx] || '').includes('施工管理部')) {
          r[dIdx] = '';
        }
      });
    };
    markNegRows(state.rows, 9, 12, 13, 5);
    markNegRows(state.ostRows, 9, 12, 13, 5);
    if (state.offTableMeta && state.offTableMeta.qtyCol >= 0 && state.offTableMeta.recCol >= 0) {
      markNegRows(state.offTableRows, state.offTableMeta.qtyCol, state.offTableMeta.delivCol, state.offTableMeta.recCol, state.offTableMeta.deptCol ?? -1);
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
      if ((line.includes('单据号') || line.includes('出库单号')) && (line.includes('物料编码') || line.includes('材料编码') || line.includes('存货编码') || line.includes('仓库') || line.includes('黄单'))) {
        hdrIdx = i;
        break;
      }
    }
    const rawStrikeMap = (aoa && Array.isArray(aoa._strikeMap)) ? aoa._strikeMap : null;
    let dataRows = hdrIdx >= 0 ? aoa.slice(hdrIdx + 1) : aoa.slice(0);
    let dataStrikes = rawStrikeMap ? (hdrIdx >= 0 ? rawStrikeMap.slice(hdrIdx + 1) : rawStrikeMap.slice(0)) : null;
    while (dataRows.length > 0) {
      const last = dataRows[dataRows.length - 1];
      const firstCell = U.cleanStr(last[0]);
      if (firstCell === '合计' || firstCell === '总计' || last.every(v => !U.cleanStr(v))) {
        dataRows.pop();
        if (dataStrikes) dataStrikes.pop();
      } else break;
    }

    const packStrikeRow = (sRow, mapIndices) => {
      if (!sRow) return null;
      const out = mapIndices.map(srcIdx => (srcIdx >= 0 ? !!sRow[srcIdx] : false));
      return out.some(Boolean) ? out : null;
    };

    const rows16 = [];
    const strikeRows16 = [];
    const origRowIndices = [];
    let origRecCol = 14;
    const baseExcelRow = hdrIdx >= 0 ? hdrIdx + 2 : 1; // 1-indexed first data row in Excel
    if (hdrIdx >= 0) {
      const h = aoa[hdrIdx].map(v => U.cleanStr(v));
      const idxMap = [
        findCol(h, ['库存组织']),
        findCol(h, ['单据号', '出库单号']),
        findCol(h, ['出库日期', '单据日期', '日期']),
        findCol(h, ['仓库', '仓库名称']),
        findCol(h, ['出入库类型', '出库类型', '出库类别']),
        findCol(h, ['领料部门', '部门']),
        findCol(h, ['物料编码', '存货编码', '材料编码', '物资编码']),
        findCol(h, ['物料名称', '存货名称', '材料名称', '物资名称']),
        findCol(h, ['单位', '主单位']),
        findCol(h, ['实发数量', '出库数量']),
        findCol(h, ['备注']),
        findCol(h, ['行备注']),
        findCol(h, ['是否配送']),
        findCol(h, ['黄单是否回收']),
        findCol(h, ['欠请购单']),
        findCol(h, ['货位编码', '货位'])
      ];
      origRecCol = idxMap[13] >= 0 ? idxMap[13] + 1 : 14;
      for (let ri = 0; ri < dataRows.length; ri++) {
        const r = dataRows[ri];
        if (r.every(v => !U.cleanStr(v))) continue;
        origRowIndices.push(baseExcelRow + ri);
        strikeRows16.push(dataStrikes ? packStrikeRow(dataStrikes[ri], idxMap) : null);
        rows16.push([
          idxMap[0] >= 0 ? U.cleanStr(r[idxMap[0]]) : '',
          idxMap[1] >= 0 ? U.cleanStr(r[idxMap[1]]) : '',
          idxMap[2] >= 0 ? U.formatDate(r[idxMap[2]]) : '',
          idxMap[3] >= 0 ? U.cleanStr(r[idxMap[3]]) : '',
          idxMap[4] >= 0 ? U.cleanStr(r[idxMap[4]]) : '',
          idxMap[5] >= 0 ? U.cleanStr(r[idxMap[5]]) : '',
          idxMap[6] >= 0 ? U.formatCode(String(r[idxMap[6]] ?? '').replace(/^'+/, '')) : '',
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
      // 无表头直贴时自动判断：支持 KPS 14列（CCKP在0列，行备注在9列、备注在12列、货位在13列）与 OST 13列（CK在0列）
      let docAtCol0 = 0, docAtCol1 = 0, cckpAtCol0 = 0;
      for (const r of dataRows.slice(0, 30)) {
        const c0 = U.cleanStr(r[0]);
        if (/^(?:CK|CCHF|CCKP)\d{8,}/i.test(c0)) docAtCol0++;
        if (/^CCKP\d{8,}/i.test(c0)) cckpAtCol0++;
        if (/^(?:CK|CCHF|CCKP)\d{8,}/i.test(U.cleanStr(r[1]))) docAtCol1++;
      }
      const isKps14NoHdr = cckpAtCol0 > 0 || (companyMode === 'kps' && docAtCol0 > docAtCol1);
      const is13ColNoOrg = !isKps14NoHdr && docAtCol0 > docAtCol1;
      const kpsIdx = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 12, 9, 10, 11, -1, 13];
      const ostIdx = [-1, 0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, -1, -1];
      const defIdx = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15];
      if (isKps14NoHdr) origRecCol = 12;
      else if (is13ColNoOrg) origRecCol = 13;
      for (let ri = 0; ri < dataRows.length; ri++) {
        const r = dataRows[ri];
        if (r.every(v => !U.cleanStr(v))) continue;
        origRowIndices.push(baseExcelRow + ri);
        if (isKps14NoHdr) {
          strikeRows16.push(dataStrikes ? packStrikeRow(dataStrikes[ri], kpsIdx) : null);
          rows16.push([
            'PT. KARUNIA PERMAI SENTOSA', U.cleanStr(r[0]), U.formatDate(r[1]), U.cleanStr(r[2]),
            U.cleanStr(r[3]), U.cleanStr(r[4]), U.formatCode(String(r[5] ?? '').replace(/^'+/, '')), U.cleanStr(r[6]),
            U.cleanStr(r[7]), U.parseNum(r[8]), U.cleanStr(r[12]), U.cleanStr(r[9]),
            U.cleanStr(r[10]), U.cleanStr(r[11]), '', U.cleanStr(r[13])
          ]);
        } else if (is13ColNoOrg) {
          strikeRows16.push(dataStrikes ? packStrikeRow(dataStrikes[ri], ostIdx) : null);
          rows16.push([
            '', U.cleanStr(r[0]), U.formatDate(r[1]), U.cleanStr(r[2]),
            U.cleanStr(r[3]), U.cleanStr(r[4]), U.formatCode(String(r[5] ?? '').replace(/^'+/, '')), U.cleanStr(r[6]),
            U.cleanStr(r[7]), U.parseNum(r[8]), U.cleanStr(r[9]), U.cleanStr(r[10]),
            U.cleanStr(r[11]), U.cleanStr(r[12]), '', ''
          ]);
        } else {
          strikeRows16.push(dataStrikes ? packStrikeRow(dataStrikes[ri], defIdx) : null);
          rows16.push([
            U.cleanStr(r[0]), U.cleanStr(r[1]), U.formatDate(r[2]), U.cleanStr(r[3]),
            U.cleanStr(r[4]), U.cleanStr(r[5]), U.formatCode(String(r[6] ?? '').replace(/^'+/, '')), U.cleanStr(r[7]),
            U.cleanStr(r[8]), U.parseNum(r[9]), U.cleanStr(r[10]), U.cleanStr(r[11]),
            U.cleanStr(r[12]), U.cleanStr(r[13]), U.cleanStr(r[14]), U.cleanStr(r[15])
          ]);
        }
      }
    }
    return { rows16, strikeRows16, hasHeader: hdrIdx >= 0, origRowIndices, origRecCol, hdrRow1: hdrIdx >= 0 ? hdrIdx + 1 : 0 };
  }

  function detectTableSystem(aoa, fileName) {
    if (/不在[账帐]|借用|诊所/i.test(fileName || '')) return 'off';
    let cchfCnt = 0, ckPureCnt = 0, ckHyphenCnt = 0;
    for (let i = 0; i < Math.min(aoa.length, 80); i++) {
      for (const cell of (aoa[i] || [])) {
        const s = U.cleanStr(cell).toUpperCase();
        if (/^(?:CCHF|CCKP)\d{8,}/.test(s)) cchfCnt++;
        else if (/^CK20\d{6}-[A-Z0-9]{3,}/.test(s)) ckHyphenCnt++;
        else if (/^CK\d{10,}/.test(s)) ckPureCnt++;
      }
    }
    if (ckHyphenCnt > cchfCnt && ckHyphenCnt >= ckPureCnt) return 'off';
    if (ckPureCnt > cchfCnt) return 'ost';
    if (cchfCnt > ckPureCnt) return 'hjf';
    if (/OST/i.test(fileName || '')) return 'ost';
    return 'hjf';
  }

  function detectOffTableColumns(headers, dataRows, existingMeta = {}) {
    const maxCols = headers.length;
    let docCol = findCol(headers, ['单据号', '出库单号', '领用单号', '借用单号', '单号']);
    let codeCol = findCol(headers, ['物料编码', '存货编码', '物资编码', '编码', '货位编码', '货位', '编号', '代码']);
    let dateCol = findCol(headers, ['出库日期', '单据日期', '领用日期', '日期']);
    let deptCol = findCol(headers, ['领料部门', '领用部门', '领用单位', '申领部门', '申领车间', '使用部门', '部门', '车间', '班组']);
    let nameCol = findCol(headers, ['物料名称', '存货名称', '物资名称', '物品名称', '货品名称', '名称及规格', '品名规格', '品名', '物资', '物品', '名称', '规格型号', '规格']);
    let qtyCol = findCol(headers, ['实发数量', '出库数量', '领用数量', '数量']);
    let unitCol = findCol(headers, ['计量单位', '主单位', '单位']);
    let delivCol = findCol(headers, ['是否配送']);
    let recCol = existingMeta.recCol >= 0 ? existingMeta.recCol : findCol(headers, ['黄单是否回收', '是否回收', '黄单回收', '回收状态', '回收']);

    const sampleN = Math.min(dataRows.length, 60);
    if (docCol < 0) {
      for (let c = 0; c < maxCols; c++) {
        let hits = 0;
        for (let r = 0; r < sampleN; r++) {
          const v = U.cleanStr(dataRows[r][c]).toUpperCase();
          if (/^CK20\d{6}-/.test(v) || /^(CCHF|CCKP|CK)\d{8,}/.test(v)) hits++;
        }
        if (hits >= 1) { docCol = c; break; }
      }
    }
    if (codeCol < 0) {
      for (let c = 0; c < maxCols; c++) {
        if (c === docCol || c === recCol) continue;
        let hits = 0;
        for (let r = 0; r < sampleN; r++) {
          const v = U.cleanStr(dataRows[r][c]).toUpperCase();
          if (/^[A-Z]\d{5,6}$/.test(v) || /^0[1-9]\d{8,10}$/.test(v) || /^\d{4,6}$/.test(v)) hits++;
        }
        if (hits >= 2) { codeCol = c; break; }
      }
    }
    if (dateCol < 0) {
      for (let c = 0; c < maxCols; c++) {
        if (c === docCol || c === codeCol || c === recCol) continue;
        let hits = 0;
        for (let r = 0; r < sampleN; r++) {
          if (/^20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}/.test(U.formatDate(dataRows[r][c]))) hits++;
        }
        if (hits >= 2) { dateCol = c; break; }
      }
    }
    // 无表头或表头非标准时：按内容特征自动探测「车间/部门列」
    if (deptCol < 0) {
      const DEPT_RE = /车间|部门|部$|科$|处$|班$|组$|诊所|后勤|机修|电仪|设备|仓库|安全|行政|化验|保卫|食堂|宿舍|发电|水处理|印方|中方|印尼|电厂|施工|综合|生产|物流|总办|财务|人事|现场|信息/;
      let bestC = -1, bestScore = 0;
      for (let c = 0; c < maxCols; c++) {
        if (c === docCol || c === codeCol || c === dateCol || c === recCol) continue;
        let score = 0;
        for (let r = 0; r < sampleN; r++) {
          const v = U.cleanStr(dataRows[r][c]);
          if (v.length >= 2 && v.length <= 20 && DEPT_RE.test(v)) score++;
        }
        if (score > bestScore) { bestScore = score; bestC = c; }
      }
      if (bestScore >= 1) deptCol = bestC;
    }
    // 按内容特征自动探测「物资名称列」（中文/混合描述性文本最多，排除纯数字/单位/是/否）
    if (nameCol < 0) {
      const UNIT_RE = /^(个|只|卷|张|支|米|盒|包|袋|瓶|箱|块|把|副|双|套|根|条|片|台|桶|件|本|副|公斤|千克|吨|升|是|否|PCS|SET|BOX|KG|ROLL|UNIT)$/i;
      let bestC = -1, bestScore = 0;
      for (let c = 0; c < maxCols; c++) {
        if (c === docCol || c === codeCol || c === dateCol || c === deptCol || c === recCol) continue;
        let score = 0;
        for (let r = 0; r < sampleN; r++) {
          const v = U.cleanStr(dataRows[r][c]);
          if (!v || v.length < 2) continue;
          if (UNIT_RE.test(v) || /^\d+(\.\d+)?$/.test(v) || /^20\d{2}[-/.]/.test(v)) continue;
          if (/[\u4e00-\u9fa5]/.test(v) || /[A-Za-z]{2,}/.test(v)) score += (v.length >= 3 ? 2 : 1);
        }
        if (score > bestScore) { bestScore = score; bestC = c; }
      }
      if (bestScore >= 2) nameCol = bestC;
    }
    // 无表头或表头非标准时：从右往左按内容特征自动探测已有「回收列」（含「是/否/已回收/未回收」且非编码/日期/纯数字）
    if (recCol < 0) {
      const REC_VAL_RE = /^(是|否|已回收|未回收|Y|N|YES|NO)$/i;
      const NON_REC_RE = /^(\d+(\.\d+)?|20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}|[A-Z]\d{5,6}|0[1-9]\d{8,10})$/i;
      const scanN = Math.min(dataRows.length, 300);
      for (let c = maxCols - 1; c >= 0; c--) {
        if (c === docCol || c === codeCol || c === dateCol || c === deptCol || c === nameCol || c === qtyCol || c === unitCol || c === delivCol) continue;
        let yesNoHits = 0;
        let badHits = 0;
        for (let r = 0; r < scanN; r++) {
          const v = U.cleanStr(dataRows[r][c]);
          if (!v) continue;
          if (REC_VAL_RE.test(v)) yesNoHits++;
          else if (NON_REC_RE.test(v)) badHits++;
        }
        if (yesNoHits >= 1 && badHits === 0) {
          recCol = c;
          break;
        }
      }
    }
    return { docCol, codeCol, dateCol, deptCol, nameCol, qtyCol, unitCol, delivCol, recCol };
  }

  function ensureOffTableMeta() {
    if (!state.offTableRows.length) return;
    const m = state.offTableMeta || {};
    if (m.deptCol >= 0 && m.nameCol >= 0) return;
    const detected = detectOffTableColumns(state.offTableHeaders, state.offTableRows, m);
    state.offTableMeta = { ...m, ...detected };
  }

  /** 导入不在帐黄单 Excel（100% 保留原始全部列与行序，自动识别编码/名称/车间/日期/回收列并回填「是」） */
  async function loadOffLedgerTable(file, preParsed = null) {
    const parsed = preParsed || await U.readSpreadsheet(file);
    const sn = parsed.sheetNames[0];
    const aoa = parsed.sheets[sn] || [];
    if (!aoa.length) throw new Error('不在帐表格为空');

    // 判断前 5 行是否有表头（必须命中 >=2 个表头关键词，且不含真实日期值，绝不误把“机修车间”等数据行当表头吞掉）
    const HDR_KEYS = ['单据号', '单号', '物料', '物资', '编码', '名称', '品名', '领料部门', '领用部门', '部门', '日期', '回收', '数量', '单位', '规格', '备注'];
    let hdrIdx = -1;
    for (let i = 0; i < Math.min(5, aoa.length); i++) {
      const cells = (aoa[i] || []).map(v => U.cleanStr(v));
      if (cells.some(c => /^20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}/.test(U.formatDate(c)))) continue;
      const line = cells.join(' ');
      let kwHits = 0;
      for (const k of HDR_KEYS) { if (line.includes(k)) kwHits++; }
      if (kwHits >= 2) {
        hdrIdx = i;
        break;
      }
    }

    const rawStrikeMap = (aoa && Array.isArray(aoa._strikeMap)) ? aoa._strikeMap : null;
    const rawSlice = hdrIdx >= 0 ? aoa.slice(hdrIdx + 1) : aoa.slice(0);
    const rawStrikeSlice = rawStrikeMap ? (hdrIdx >= 0 ? rawStrikeMap.slice(hdrIdx + 1) : rawStrikeMap.slice(0)) : null;
    const baseExcelRow = hdrIdx >= 0 ? hdrIdx + 2 : 1;
    while (rawSlice.length > 0) {
      const last = rawSlice[rawSlice.length - 1];
      const firstCell = U.cleanStr(last[0]);
      if (firstCell === '合计' || firstCell === '总计' || last.every(v => !U.cleanStr(v))) {
        rawSlice.pop();
        if (rawStrikeSlice) rawStrikeSlice.pop();
      } else break;
    }
    const dataRows = [];
    const dataStrikes = [];
    const offOrigRowIndices = [];
    for (let ri = 0; ri < rawSlice.length; ri++) {
      if (rawSlice[ri].every(v => !U.cleanStr(v))) continue;
      dataRows.push(rawSlice[ri]);
      dataStrikes.push(rawStrikeSlice && rawStrikeSlice[ri] ? rawStrikeSlice[ri] : null);
      offOrigRowIndices.push(baseExcelRow + ri);
    }

    const maxCols = Math.max(
      hdrIdx >= 0 ? aoa[hdrIdx].length : 0,
      ...dataRows.slice(0, 50).map(r => r.length),
      1
    );
    let headers = hdrIdx >= 0
      ? Array.from({ length: maxCols }, (_, i) => U.cleanStr(aoa[hdrIdx][i]) || `列${i + 1}`)
      : (maxCols === 16
          ? [...HEADERS_16]
          : ((maxCols === 10 || maxCols === 9) ? OFF_HEADERS_10.slice(0, maxCols) : Array.from({ length: maxCols }, (_, i) => `列${i + 1}`)));

    const detected = detectOffTableColumns(headers, dataRows);
    let { docCol, codeCol, dateCol, deptCol, nameCol, qtyCol, unitCol, delivCol, recCol } = detected;
    // 若严格匹配 10 列模板表头，锁定各列精准索引
    const isStd10 = headers.length >= 9 && headers[0] === '领用日期' && headers[1] === '物资编码' && headers[2] === '名称';
    if (isStd10) {
      dateCol = 0; codeCol = 1; nameCol = 2; unitCol = 5; qtyCol = 6; deptCol = 7; delivCol = 8;
      if (headers.length >= 10) recCol = 9;
    }
    const recColAppended = recCol < 0;

    // 如果原表没有回收列，自动在末尾追加「黄单是否回收」列
    if (recCol < 0) {
      recCol = headers.length;
      headers.push('黄单是否回收');
    }

    const normRows = dataRows.map(r => {
      const arr = Array.from({ length: headers.length }, (_, i) => {
        if (i === dateCol) return U.formatDate(r[i]);
        if (i === codeCol) return U.formatCode(String(r[i] ?? '').replace(/^'+/, ''));
        return U.cleanStr(r[i]);
      });
      return arr;
    });
    const normStrikes = dataStrikes.map(sr => {
      if (!sr) return null;
      const arr = Array.from({ length: headers.length }, (_, i) => !!sr[i]);
      return arr.some(Boolean) ? arr : null;
    });

    if (file && /\.xlsx$/i.test(file.name)) {
      try {
        rawXlsxMeta.off = {
          buf: (await file.arrayBuffer()).slice(0),
          fileName: file.name,
          sheetName: sn,
          origRowIndices: offOrigRowIndices,
          origRecCol: recCol + 1,
          hdrRow1: hdrIdx >= 0 ? hdrIdx + 1 : 0,
          recColAppended
        };
      } catch (_) { rawXlsxMeta.off = null; }
    } else {
      rawXlsxMeta.off = null;
    }

    state.offTableHeaders = headers;
    state.offTableRows = normRows;
    state.origRecOff = normRows.map(r => U.cleanStr(r[recCol]));
    state.strikeOff = normStrikes;
    state.offTableMeta = { docCol, codeCol, dateCol, deptCol, nameCol, qtyCol, unitCol, delivCol, recCol, hasHeader: hdrIdx >= 0 };
    state.offTableSourceName = file.name;
    state.offManualRecRows = {};
    state.activeTab = 'off';
    state.page = 1;
    applyYellowAndReasons();
    persistState();
    const infoParts = [
      deptCol >= 0 ? `部门:${headers[deptCol]}` : '',
      nameCol >= 0 ? `物资:${headers[nameCol]}` : '',
      codeCol >= 0 ? `编码:${headers[codeCol]}` : '',
      `回收:${headers[recCol]}`
    ].filter(Boolean).join(' · ');
    U.toast(`不在帐表载入成功：${normRows.length} 行（${infoParts}）`, 'success');
  }

  /** 若 SheetJS 未返回删除线样式，使用 ExcelJS 从原 .xlsx 读取 cell.font.strike 挂到 aoa._strikeMap */
  async function attachExcelJsStrikeMap(file, sheetName, aoa) {
    if (!file || !/\.xlsx$/i.test(file.name || '') || !aoa || Array.isArray(aoa._strikeMap) || !window.ExcelJS) return;
    try {
      const buf = await file.arrayBuffer();
      const wb = new window.ExcelJS.Workbook();
      await wb.xlsx.load(buf);
      const ws = (sheetName && wb.getWorksheet(sheetName)) || wb.worksheets[0];
      if (!ws) return;
      const sMap = [];
      let anyStrike = false;
      ws.eachRow({ includeEmpty: false }, (row, rNum) => {
        const rr = rNum - 1;
        if (rr < 0 || rr >= aoa.length) return;
        row.eachCell({ includeEmpty: false }, (cell, cNum) => {
          if (cell && cell.font && cell.font.strike) {
            if (!sMap[rr]) sMap[rr] = [];
            sMap[rr][cNum - 1] = true;
            anyStrike = true;
          }
        });
      });
      if (anyStrike) {
        try { Object.defineProperty(aoa, '_strikeMap', { value: sMap, enumerable: false, configurable: true }); } catch (_) { aoa._strikeMap = sMap; }
      }
    } catch (_) {}
  }

  /** 支持分别或自动路由导入 HJF / OST / 不在帐三份黄单追踪表 */
  async function loadYellowTable(file, forcedTarget = 'auto') {
    const parsed = await U.readSpreadsheet(file);
    const sn = parsed.sheetNames[0];
    const aoa = parsed.sheets[sn] || [];
    if (aoa.length === 0) throw new Error('黄单追踪表为空');
    await attachExcelJsStrikeMap(file, sn, aoa);

    const target = forcedTarget === 'auto' ? detectTableSystem(aoa, file.name) : forcedTarget;
    if (target === 'off') {
      await loadOffLedgerTable(file, parsed);
      return;
    }

    const { rows16, strikeRows16, hasHeader, origRowIndices, origRecCol, hdrRow1 } = parseRows16FromAoa(aoa);
    let rawMeta = null;
    if (file && /\.xlsx$/i.test(file.name)) {
      try {
        rawMeta = {
          buf: (await file.arrayBuffer()).slice(0),
          fileName: file.name,
          sheetName: sn,
          origRowIndices,
          origRecCol,
          hdrRow1,
          recColAppended: false
        };
      } catch (_) {}
    }
    if (target === 'ost') {
      rawXlsxMeta.ost = rawMeta;
      state.ostRows = rows16;
      state.origRecOst = rows16.map(r => U.cleanStr(r[13]));
      state.strikeOst = strikeRows16 || [];
      state.ostHasHeader = hasHeader;
      state.ostSourceName = file.name;
      state.activeTab = 'ost';
    } else {
      rawXlsxMeta.hjf = rawMeta;
      state.rows = rows16;
      state.origRecHjf = rows16.map(r => U.cleanStr(r[13]));
      state.strikeHjf = strikeRows16 || [];
      state.hasHeaderInSource = hasHeader;
      state.sourceName = file.name;
      state.activeTab = 'hjf';
    }
    state.page = 1;
    applyYellowAndReasons();
    persistState();
    const label = target === 'ost' ? 'OST 黄单表 (CK)' : 'HJF 黄单表 (CCHF)';
    U.toast(`${label} 载入成功：共 ${rows16.length} 行（${hasHeader ? '带表头' : '无表头直读，零吞行'}）`, 'success');
  }

  /** 解析从 WPS 金山文档 / Excel 复制的 HTML 表格或 TSV 文本为二维数组（保留前导0、多行单元格及删除线标记 _strikeMap） */
  function parseClipboardTableToAoa(plainText, htmlText = '') {
    if (htmlText && /<table[\s>]/i.test(htmlText)) {
      try {
        const doc = new DOMParser().parseFromString(htmlText, 'text/html');
        // 解析 Excel/WPS <style> 中带 line-through 的类名（如 .xl65 { text-decoration: line-through; }）
        const strikeClasses = new Set();
        doc.querySelectorAll('style').forEach(st => {
          const css = st.textContent || '';
          const ruleRe = /([^{}]+)\{([^{}]*)\}/g;
          let m;
          while ((m = ruleRe.exec(css))) {
            const decl = m[2] || '';
            if (!/text-decoration(?:-line)?\s*:[^;]*line-through/i.test(decl)) continue;
            (m[1] || '').split(',').forEach(sel => {
              const clsMatches = sel.match(/\.([A-Za-z0-9_-]+)/g) || [];
              clsMatches.forEach(cm => strikeClasses.add(cm.slice(1)));
            });
          }
        });
        const hasElStrike = (el, fallback = false) => {
          if (!el) return fallback;
          const stAttr = (el.getAttribute && el.getAttribute('style')) || '';
          if (/text-decoration(?:-line)?\s*:[^;]*line-through/i.test(stAttr)) return true;
          if (/text-decoration(?:-line)?\s*:\s*none/i.test(stAttr)) return false;
          if (el.classList) {
            for (const cls of el.classList) {
              if (strikeClasses.has(cls)) return true;
            }
          }
          return fallback;
        };
        const trs = Array.from(doc.querySelectorAll('tr'));
        if (trs.length > 0) {
          const grid = [];
          const strikeGrid = [];
          let anyStrike = false;
          for (let r = 0; r < trs.length; r++) {
            if (!grid[r]) grid[r] = [];
            if (!strikeGrid[r]) strikeGrid[r] = [];
            const trStrike = hasElStrike(trs[r], false);
            let c = 0;
            const tds = Array.from(trs[r].querySelectorAll('td,th'));
            for (const td of tds) {
              while (grid[r][c] !== undefined) c++;
              const rs = Math.max(1, Math.min(200, parseInt(td.getAttribute('rowspan') || '1', 10) || 1));
              const cs = Math.max(1, Math.min(30, parseInt(td.getAttribute('colspan') || '1', 10) || 1));
              const txt = (td.textContent || '').replace(/\u00a0/g, ' ').trim();
              let isStruck = hasElStrike(td, trStrike);
              if (!isStruck && /[\u0334-\u0338\u20d2\u20d3\u20eb]/.test(txt)) isStruck = true;
              if (!isStruck && td.querySelector('s, del, strike, [style*="line-through"]')) isStruck = true;
              if (!isStruck && strikeClasses.size) {
                const desc = td.querySelectorAll('[class]');
                for (const d of desc) {
                  if (hasElStrike(d, false)) { isStruck = true; break; }
                }
              }
              if (isStruck) anyStrike = true;
              for (let dr = 0; dr < rs; dr++) {
                const rr = r + dr;
                if (!grid[rr]) grid[rr] = [];
                if (!strikeGrid[rr]) strikeGrid[rr] = [];
                for (let dc = 0; dc < cs; dc++) {
                  if (grid[rr][c + dc] === undefined) {
                    grid[rr][c + dc] = txt;
                    strikeGrid[rr][c + dc] = isStruck;
                  }
                }
              }
              c += cs;
            }
          }
          const aoa = [];
          const outStrike = [];
          for (let r = 0; r < grid.length; r++) {
            const cells = Array.from({ length: grid[r].length }, (_, idx) => (grid[r][idx] === undefined ? '' : grid[r][idx]));
            if (!cells.some(v => v !== '')) continue;
            aoa.push(cells);
            outStrike.push(Array.from({ length: cells.length }, (_, idx) => !!(strikeGrid[r] && strikeGrid[r][idx])));
          }
          if (aoa.length > 0) {
            if (anyStrike) {
              try { Object.defineProperty(aoa, '_strikeMap', { value: outStrike, enumerable: false, configurable: true }); } catch (_) { aoa._strikeMap = outStrike; }
            }
            return aoa;
          }
        }
      } catch (_) {}
    }
    const text = String(plainText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n');
    if (!text.trim()) return [];
    // 标准 TSV 解析器（兼容带双引号包裹的多行单元格）
    const rows = [];
    let row = [];
    let field = '';
    let inQuotes = false;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (inQuotes) {
        if (ch === '"') {
          if (text[i + 1] === '"') { field += '"'; i++; }
          else inQuotes = false;
        } else {
          field += ch;
        }
      } else {
        if (ch === '"' && field === '') {
          inQuotes = true;
        } else if (ch === '\t') {
          row.push(field.trim());
          field = '';
        } else if (ch === '\n') {
          row.push(field.trim());
          if (row.some(c => c !== '')) rows.push(row);
          row = [];
          field = '';
        } else {
          field += ch;
        }
      }
    }
    row.push(field.trim());
    if (row.some(c => c !== '')) rows.push(row);
    return rows;
  }

  async function loadYellowTableFromAoa(aoa, forcedTarget = 'auto', sourceName = '金山文档粘贴同步', mode = 'auto') {
    if (!aoa || aoa.length === 0) throw new Error('未检测到有效表格行，请先在金山文档或 Excel 复制后再按 Ctrl+V');
    const target = forcedTarget === 'auto' ? detectTableSystem(aoa, sourceName) : forcedTarget;
    if (target === 'off') {
      const fakeFile = { name: sourceName };
      await loadOffLedgerTable(fakeFile, { sheetNames: ['Sheet1'], sheets: { Sheet1: aoa } });
      return;
    }
    const { rows16, strikeRows16, hasHeader } = parseRows16FromAoa(aoa);
    if (!rows16.length) throw new Error('未解析到有效数据行');
    const stamp = new Date().toTimeString().slice(0, 5);
    const labelName = `${sourceName} (${stamp})`;
    const isOst = target === 'ost';
    const existingRows = isOst ? state.ostRows : state.rows;
    const existingOrig = isOst ? state.origRecOst : state.origRecHjf;
    const existingStrike = isOst ? (state.strikeOst || []) : (state.strikeHjf || []);
    const incomingStrike = Array.isArray(strikeRows16) ? strikeRows16 : [];

    // 智能判断：如果用户只复制了少量新增行（且大部分单号不在旧表里），自动增量追加并防重；整表复制则直接覆盖更新
    let useAppend = mode === 'append';
    if (mode === 'auto' && existingRows.length > 0 && rows16.length < existingRows.length * 0.6) {
      const oldDocSet = new Set(existingRows.map(r => normalizeDocKey(r[1])).filter(Boolean));
      const newDocs = rows16.map(r => normalizeDocKey(r[1])).filter(Boolean);
      const overlap = newDocs.filter(d => oldDocSet.has(d)).length;
      if (newDocs.length > 0 && overlap / newDocs.length < 0.35) useAppend = true;
    }

    let addedCnt = rows16.length;
    let skippedDup = 0;
    if (useAppend && existingRows.length > 0) {
      const rowKey = r => `${normalizeDocKey(r[1])}|${U.cleanStr(r[6]).toUpperCase()}|${U.parseNum(r[9])}|${U.cleanStr(r[15]).toUpperCase()}`;
      const existingCount = new Map();
      existingRows.forEach(r => { const k = rowKey(r); existingCount.set(k, (existingCount.get(k) || 0) + 1); });
      const incomingSeen = new Map();
      const toAdd = [];
      const toAddOrig = [];
      const toAddStrike = [];
      for (let i = 0; i < rows16.length; i++) {
        const r = rows16[i];
        const k = rowKey(r);
        const seen = (incomingSeen.get(k) || 0) + 1;
        incomingSeen.set(k, seen);
        if (seen <= (existingCount.get(k) || 0)) {
          skippedDup++;
          continue;
        }
        toAdd.push(r);
        toAddOrig.push(U.cleanStr(r[13]));
        toAddStrike.push(incomingStrike[i] || null);
      }
      addedCnt = toAdd.length;
      const paddedExistingStrike = Array.from({ length: existingRows.length }, (_, idx) => existingStrike[idx] || null);
      if (isOst) {
        state.ostRows = [...existingRows, ...toAdd];
        state.origRecOst = [...existingOrig, ...toAddOrig];
        state.strikeOst = [...paddedExistingStrike, ...toAddStrike];
        state.ostSourceName = labelName;
        state.activeTab = 'ost';
      } else {
        state.rows = [...existingRows, ...toAdd];
        state.origRecHjf = [...existingOrig, ...toAddOrig];
        state.strikeHjf = [...paddedExistingStrike, ...toAddStrike];
        state.sourceName = labelName;
        state.activeTab = 'hjf';
      }
    } else if (isOst) {
      state.ostRows = rows16;
      state.origRecOst = rows16.map(r => U.cleanStr(r[13]));
      state.strikeOst = incomingStrike;
      state.ostHasHeader = hasHeader;
      state.ostSourceName = labelName;
      state.activeTab = 'ost';
    } else {
      state.rows = rows16;
      state.origRecHjf = rows16.map(r => U.cleanStr(r[13]));
      state.strikeHjf = incomingStrike;
      state.hasHeaderInSource = hasHeader;
      state.sourceName = labelName;
      state.activeTab = 'hjf';
    }
    state.page = 1;
    applyYellowAndReasons();
    persistState();
    const label = isOst ? 'OST 台账' : 'HJF 台账';
    if (useAppend && existingRows.length > 0) {
      U.toast(`✅ 已追加到【${label}】：新增 ${addedCnt} 行${skippedDup ? `（跳过重复 ${skippedDup} 行）` : ''}，现共 ${(isOst ? state.ostRows : state.rows).length} 行`, 'success');
    } else {
      U.toast(`✅ 已同步【${label}】共 ${rows16.length} 行（已自动保留并重算黄单回收）`, 'success');
    }
  }

  // 记录本次 OCR 容错（如 5↔6、6↔8、8↔0）唯一命中映射：ocrDoc -> tableDoc
  const fuzzyResolvedMap = new Map();

  function classifyOcrCharPair(a, b) {
    if (a === b) return 'eq';
    const p = a < b ? (a + b) : (b + a);
    if (p === '56') return '56';
    if (p === '68' || p === '08' || p === '38' || p === '89' || p === '35' || p === '17' || p === '27' || p === '49' || p === '09' || p === '06') {
      return 'ocr';
    }
    return 'other';
  }

  /** 查找与 OCR 扫出单号最相近的表内候选单号（专治 5↔6 / 6↔8 / 单字误读） */
  function findFuzzyDocCandidates(ocrDoc, tableDocSet, maxResults = 3, strictOnly = false) {
    const r = normalizeDocKey(ocrDoc);
    if (!r || r.length < 10 || !tableDocSet || !tableDocSet.size) return [];
    const rPref = (r.match(/^(?:CCHF|CCKP|CK)/) || [''])[0];
    const cands = [];
    for (const t of tableDocSet) {
      if (!t || t.length !== r.length) continue;
      if (rPref && !t.startsWith(rPref)) continue;
      let diffCnt = 0;
      let pair56Cnt = 0;
      let pairOcrCnt = 0;
      let otherDiffCnt = 0;
      for (let i = rPref.length; i < r.length; i++) {
        if (r[i] !== t[i]) {
          diffCnt++;
          const kind = classifyOcrCharPair(r[i], t[i]);
          if (kind === '56') pair56Cnt++;
          else if (kind === 'ocr') pairOcrCnt++;
          else otherDiffCnt++;
          if (diffCnt > 3) break;
        }
      }
      if (diffCnt === 0 || diffCnt > 3) continue;
      const isStrictAuto =
        (otherDiffCnt === 0 && pairOcrCnt === 0 && pair56Cnt >= 1 && pair56Cnt <= 3) || // 纯 5↔6 误读（最多3位）
        (diffCnt === 1) || // 任意单字符 1 位 OCR 误读
        (diffCnt === 2 && otherDiffCnt === 0 && pair56Cnt >= 1); // 2 位均为常见 OCR 混淆且含 5↔6
      if (strictOnly && !isStrictAuto) continue;
      // 距离分越小越相近：5↔6 权重极低(0.5)，普通混淆(1)，其他数字(2)
      const distScore = pair56Cnt * 0.5 + pairOcrCnt * 1 + otherDiffCnt * 2;
      cands.push({ doc: t, diffCnt, pair56Cnt, isStrictAuto, distScore });
    }
    cands.sort((a, b) => a.distScore - b.distScore || a.diffCnt - b.diffCnt || a.doc.localeCompare(b.doc));
    return cands.slice(0, maxResults);
  }

  function applyYellowToRowList(rowList, origRecList) {
    if (!Array.isArray(rowList)) return;
    const recoveredNormSet = new Set();
    if (state.recoveredSet && typeof state.recoveredSet.forEach === 'function') {
      state.recoveredSet.forEach(d => {
        const k = normalizeDocKey(d);
        if (k) recoveredNormSet.add(k);
      });
    }
    const reasonNormMap = new Map();
    if (state.unrecReasons && typeof state.unrecReasons === 'object') {
      Object.keys(state.unrecReasons).forEach(rawDoc => {
        const k = normalizeDocKey(rawDoc);
        const v = state.unrecReasons[rawDoc];
        if (k && v !== undefined && v !== '') reasonNormMap.set(k, v);
      });
    }
    // Pass 1: collect all table docs + docs already marked '是' in origRecList
    const tableDocSet = new Set();
    const allRecoveredDocs = new Set(recoveredNormSet);
    for (let i = 0; i < rowList.length; i++) {
      const row = rowList[i];
      if (!row || typeof row !== 'object') continue;
      const isNeg = row[9] !== '' && row[9] != null && U.parseNum(row[9]) < 0;
      const doc = normalizeDocKey(row[1]);
      if (!doc) continue;
      tableDocSet.add(doc);
      if (isNeg) continue;
      const orig = origRecList && origRecList[i] !== undefined ? U.cleanStr(origRecList[i]) : U.cleanStr(row[13]);
      if (isRecYesVal(orig)) allRecoveredDocs.add(doc);
    }
    // Pass 1.5: 针对 OCR 把 5 看成 6（或单字混淆）导致未精确命中的扫出单号，若在表内存在唯一高置信匹配则自动回填「是」
    if (tableDocSet.size > 0) {
      for (const rDoc of recoveredNormSet) {
        if (tableDocSet.has(rDoc)) continue;
        const strictHits = findFuzzyDocCandidates(rDoc, tableDocSet, 2, true);
        if (strictHits.length === 1) {
          const targetDoc = strictHits[0].doc;
          allRecoveredDocs.add(targetDoc);
          fuzzyResolvedMap.set(rDoc, targetDoc);
          const prevImg = docPreviewCache.get(rDoc);
          if (prevImg && !docPreviewCache.has(targetDoc)) {
            docPreviewCache.set(targetDoc, prevImg);
          }
        }
      }
    }
    // Pass 2: apply whole-doc status uniformly across every row of the same slip (negative qty = 回冲, non-delivery)
    for (let i = 0; i < rowList.length; i++) {
      const row = rowList[i];
      if (!row || typeof row !== 'object') continue;
      if (row[9] !== '' && row[9] != null && U.parseNum(row[9]) < 0) {
        row[12] = '';
        row[13] = '回冲';
        continue;
      }
      const doc = normalizeDocKey(row[1]);
      const orig = origRecList && origRecList[i] !== undefined ? U.cleanStr(origRecList[i]) : U.cleanStr(row[13]);
      if (!doc) {
        if (isRecYesVal(orig)) row[13] = '是';
        else if (orig !== undefined) row[13] = orig;
        continue;
      }
      if (allRecoveredDocs.has(doc) || isRecYesVal(orig)) {
        row[13] = '是';
      } else if (reasonNormMap.has(doc)) {
        row[13] = reasonNormMap.get(doc);
      } else {
        row[13] = orig;
      }
    }
  }

  function normOffMatchText(s) {
    return String(s || '')
      .toUpperCase()
      .replace(/[\s\-_.,，。、/|\\()（）\[\]【】:：;；"'`~·*+]+/g, '');
  }

  function extractMeaningfulTokens(s) {
    const raw = String(s || '').toUpperCase();
    const tokens = new Set();
    // 中文词块（>=2字，若>=4字额外切2字核心词提高抗OCR误字率）
    const cnChunks = raw.match(/[\u4e00-\u9fa5]{2,}/g) || [];
    for (const ch of cnChunks) {
      if (['领料', '领用', '部门', '车间', '仓库', '名称', '规格', '型号', '单位', '数量', '备注', '物资', '物料', '材料'].includes(ch)) continue;
      tokens.add(ch);
      if (ch.length >= 4) {
        for (let i = 0; i <= ch.length - 2; i += 2) {
          tokens.add(ch.slice(i, i + 2));
        }
      }
    }
    // 英文/型号数字词块（>=2字符，如 A4, M10, PVC, DN50, A030401）
    const enChunks = raw.match(/[A-Z0-9]{2,}/g) || [];
    for (const en of enChunks) {
      if (/^(PCS|SET|BOX|KG|MM|CM|NO|DATE|QTY|UNIT|NAME|CODE|DEPT)$/.test(en)) continue;
      if (en.length >= 2) tokens.add(en);
    }
    return Array.from(tokens);
  }

  function isOffDateCompatible(d1, d2) {
    if (!d1 || !d2) return true;
    const f1 = U.formatDate(d1);
    const f2 = U.formatDate(d2);
    const m1 = String(f1).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const m2 = String(f2).match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m1 || !m2) return true;
    const t1 = Date.UTC(+m1[1], +m1[2] - 1, +m1[3]);
    const t2 = Date.UTC(+m2[1], +m2[2] - 1, +m2[3]);
    return Math.abs(t1 - t2) <= 2 * 86400000; // 允许 ±2 天误差（领用单日期与台账记账日期常差1天）
  }

  function offCodeHit(rCode, slipCodes, slipTextNorm) {
    const rc = String(rCode || '').trim().toUpperCase();
    if (!rc || rc.length < 2) return false;
    if (slipCodes.includes(rc)) return true;
    // 2~4位短编码（如 P2、P224、0B21、0284）要求在 slipCodes 精确命中，或 3~4 位在原文中独立出现
    if (rc.length < 5) {
      if (rc.length >= 3 && slipTextNorm && slipTextNorm.includes(rc)) return true;
      return false;
    }
    if (slipTextNorm && slipTextNorm.includes(rc)) return true;
    // 1位 OCR 容错（如 A030401 vs A03040I / 050001329671）
    for (const sc of slipCodes) {
      if (sc.length === rc.length && rc.length >= 6) {
        let diff = 0;
        for (let i = 0; i < rc.length; i++) {
          if (sc[i] !== rc[i]) { diff++; if (diff > 1) break; }
        }
        if (diff <= 1) return true;
      }
    }
    return false;
  }

  function offDeptHit(rDept, slipDept, slipTextNorm) {
    const rd = normOffMatchText(rDept);
    if (!rd || rd.length < 2) return false;
    const sd = normOffMatchText(slipDept);
    if (sd && (sd.includes(rd) || rd.includes(sd))) return true;
    if (slipTextNorm && slipTextNorm.includes(rd)) return true;
    // 部门拆核心词（如 印方后勤维修 -> 后勤、维修；现场信息管理部 -> 信息）
    const cn = String(rDept || '').match(/[\u4e00-\u9fa5]{2,}/g) || [];
    for (const part of cn) {
      const cleaned = part.replace(/^(印方|中方|印尼|现场)/, '').replace(/(车间|部门|部|组|班|科|处)$/, '');
      if (cleaned.length >= 2 && ((sd && sd.includes(cleaned)) || (slipTextNorm && slipTextNorm.includes(cleaned)))) {
        return true;
      }
    }
    return false;
  }

  /**
   * 不在帐黄单自动匹配回填「是」：
   * 严禁按单号匹配！严格按「物资编码（含2~4位短码）+ 物资名称 + 车间/部门（+日期校验）」综合识别回填「是」。
   */
  function applyOffLedgerTableMatches() {
    if (!Array.isArray(state.offTableRows) || !state.offTableRows.length) return;
    ensureOffTableMeta();
    const { docCol, codeCol, dateCol, deptCol, nameCol, qtyCol, delivCol, recCol } = state.offTableMeta;
    if (recCol < 0) return;

    // 预编译每条扫描不在帐记录的匹配特征，并统计每张扫描单回填了多少行
    const compiledSlips = state.offLedgerList.map(o => {
      o._matchedCount = 0;
      const codes = Array.from(new Set((o.codes || []).map(c => String(c).trim().toUpperCase()).filter(Boolean)));
      const textNorm = normOffMatchText([o.rawText || '', o.dept || '', o.note || '', o.spec || '', codes.join(' ')].join(' '));
      return { o, codes, textNorm, date: o.date || '', dept: o.dept || '' };
    });

    const rowMatched = new Array(state.offTableRows.length).fill(false);
    const matchedDocs = new Set();
    for (let i = 0; i < state.offTableRows.length; i++) {
      const row = state.offTableRows[i];
      if (!row || typeof row !== 'object') continue;
      const orig = state.origRecOff && state.origRecOff[i] !== undefined ? U.cleanStr(state.origRecOff[i]) : U.cleanStr(row[recCol]);
      const rDoc = docCol >= 0 ? normalizeDocKey(row[docCol]) : '';

      // 收集本行所有候选物资编码（兼容 P2 / P224 / 0B21 / 0284 / E010203 / 05000026754）
      const rowCodes = new Set();
      if (codeCol >= 0) {
        const c = U.cleanStr(row[codeCol]).toUpperCase();
        if (c && c.length >= 2) rowCodes.add(c);
      }
      row.forEach((cell, cIdx) => {
        if (cIdx === recCol || cIdx === dateCol) return;
        const s = U.cleanStr(cell).toUpperCase();
        if (/^[A-Z]\d{5,6}$/.test(s) || /^0[1-9]\d{8,10}$/.test(s)) rowCodes.add(s);
      });
      const rowCodeArr = Array.from(rowCodes);
      const rName = nameCol >= 0 ? U.cleanStr(row[nameCol]) : '';
      const rNameNorm = normOffMatchText(rName);
      const rNameTokens = extractMeaningfulTokens(rName);
      const rDept = deptCol >= 0 ? U.cleanStr(row[deptCol]) : '';
      const rDate = dateCol >= 0 ? U.cleanStr(row[dateCol]) : '';

      let matched = !!state.offManualRecRows[i] || isRecYesVal(orig);
      if (!matched && compiledSlips.length > 0) {
        for (const sl of compiledSlips) {
          if (!isOffDateCompatible(rDate, sl.date)) continue;

          // 1) 物资编码直接命中（最强信号）
          let codeMatched = false;
          for (const rc of rowCodeArr) {
            if (offCodeHit(rc, sl.codes, sl.textNorm)) { codeMatched = true; break; }
          }
          if (codeMatched) {
            matched = true;
            sl.o._matchedCount++;
            break;
          }

          // 2) 车间/部门命中判定
          const deptMatched = offDeptHit(rDept, sl.dept, sl.textNorm);

          // 3) 物资名称命中判定
          let nameExact = rNameNorm.length >= 2 && sl.textNorm.includes(rNameNorm);
          let tokenHits = 0;
          if (!nameExact && rNameTokens.length > 0) {
            for (const tk of rNameTokens) {
              if (sl.textNorm.includes(tk)) tokenHits++;
            }
          }
          const sameExactDate = !!(rDate && sl.date && rDate === sl.date);

          if (nameExact && (rNameNorm.length >= 3 || deptMatched || sameExactDate)) {
            matched = true;
            sl.o._matchedCount++;
            break;
          }
          if (rNameTokens.length >= 2 && tokenHits >= Math.ceil(rNameTokens.length * 0.6) && (deptMatched || sameExactDate || tokenHits >= 2)) {
            matched = true;
            sl.o._matchedCount++;
            break;
          }
          // 4) 车间/部门 + 物资名称部分词联合命中
          if (deptMatched && tokenHits >= 1) {
            matched = true;
            sl.o._matchedCount++;
            break;
          }
        }
      }

      if (matched) {
        rowMatched[i] = true;
        if (rDoc) matchedDocs.add(rDoc);
      }
    }
    // Same-doc propagation: if any row of a slip matched/marked '是', fill all rows of that slip (negative qty = 回冲)
    for (let i = 0; i < state.offTableRows.length; i++) {
      const row = state.offTableRows[i];
      if (!row || typeof row !== 'object') continue;
      if (qtyCol >= 0 && row[qtyCol] !== '' && row[qtyCol] != null && U.parseNum(row[qtyCol]) < 0) {
        if (delivCol >= 0) row[delivCol] = '';
        row[recCol] = '回冲';
        continue;
      }
      const orig = state.origRecOff && state.origRecOff[i] !== undefined ? U.cleanStr(state.origRecOff[i]) : U.cleanStr(row[recCol]);
      const rDoc = docCol >= 0 ? normalizeDocKey(row[docCol]) : '';
      const rowKey = rDoc || `ROW_${i}`;
      if (rowMatched[i] || (rDoc && matchedDocs.has(rDoc))) {
        row[recCol] = '是';
      } else if (state.offReasons[rowKey] !== undefined && state.offReasons[rowKey] !== '') {
        row[recCol] = state.offReasons[rowKey];
      } else {
        row[recCol] = orig;
      }
    }
  }

  /** 三表联动回填：HJF + OST + 不在帐全部自动回填「是」 */
  function applyYellowAndReasons() {
    fuzzyResolvedMap.clear();
    applyYellowToRowList(state.rows, state.origRecHjf);
    applyYellowToRowList(state.ostRows, state.origRecOst);
    applyOffLedgerTableMatches();
    recomputePdfDateInfoFromSlips();
  }

  // ===== 独立清空功能（支持清空任意单表 / 仅清空 PDF / 全部清空，全部自动进 30 天垃圾桶）=====
  function pushYellowTrash(title, summary, count, restoreAction, payload) {
    if (!WB.Trash) return;
    WB.Trash.push({
      modId: 'mod_yellow_slip',
      modLabel: '黄单回收核对',
      company: (typeof getPrimaryBrand === 'function' ? getPrimaryBrand() : (companyMode || 'HJF')).toUpperCase(),
      category: restoreAction,
      title,
      summary,
      count,
      restoreAction,
      locateHint: { companyMode: typeof companyMode !== 'undefined' ? companyMode : 'hjf' },
      payload: { companyMode: typeof companyMode !== 'undefined' ? companyMode : 'hjf', ...payload }
    });
  }

  function clearHjfTable() {
    if (state.rows.length) {
      pushYellowTrash(
        `清空黄单主表（${state.rows.length} 行）`,
        state.sourceName || `共 ${state.rows.length} 行出库黄单记录`,
        state.rows.length,
        'ys_hjf_table',
        { rows: state.rows, origRecHjf: state.origRecHjf, strikeHjf: state.strikeHjf, sourceName: state.sourceName, hasHeaderInSource: state.hasHeaderInSource }
      );
    }
    rawXlsxMeta.hjf = null;
    state.rows = [];
    state.origRecHjf = [];
    state.strikeHjf = [];
    state.sourceName = '';
    state.hasHeaderInSource = false;
    state.page = 1;
    persistState();
    U.toast('已清空 HJF 黄单表', 'info');
  }

  function clearOstTable() {
    if (state.ostRows.length) {
      pushYellowTrash(
        `清空 OST 黄单表（${state.ostRows.length} 行）`,
        state.ostSourceName || `共 ${state.ostRows.length} 行`,
        state.ostRows.length,
        'ys_ost_table',
        { ostRows: state.ostRows, origRecOst: state.origRecOst, strikeOst: state.strikeOst, ostSourceName: state.ostSourceName, ostHasHeader: state.ostHasHeader }
      );
    }
    rawXlsxMeta.ost = null;
    state.ostRows = [];
    state.origRecOst = [];
    state.strikeOst = [];
    state.ostSourceName = '';
    state.ostHasHeader = false;
    state.page = 1;
    persistState();
    U.toast('已清空 OST 黄单表', 'info');
  }

  function clearOffTable() {
    if (state.offTableRows.length) {
      pushYellowTrash(
        `清空不在帐黄单表（${state.offTableRows.length} 行）`,
        state.offTableSourceName || `共 ${state.offTableRows.length} 行`,
        state.offTableRows.length,
        'ys_off_table',
        { offTableHeaders: state.offTableHeaders, offTableRows: state.offTableRows, origRecOff: state.origRecOff, strikeOff: state.strikeOff, offTableSourceName: state.offTableSourceName, offManualRecRows: state.offManualRecRows, offReasons: state.offReasons }
      );
    }
    rawXlsxMeta.off = null;
    state.offTableHeaders = [];
    state.offTableRows = [];
    state.origRecOff = [];
    state.strikeOff = [];
    state.offTableSourceName = '';
    state.offManualRecRows = {};
    state.offReasons = {};
    state.page = 1;
    persistState();
    U.toast('已清空不在帐黄单表', 'info');
  }

  function clearPdfResults() {
    if (state.scanning) return U.toast('后台正在扫描 PDF，请稍候完成后再清空', 'warn');
    if (state.scannedPdfNames.length || state.recoveredSet.size || state.offLedgerList.length) {
      pushYellowTrash(
        `清空黄单 PDF 扫描结果（${state.recoveredSet.size + state.offLedgerList.length} 单）`,
        state.scannedPdfNames.join('、') || 'PDF 回收扫描结果',
        Math.max(1, state.recoveredSet.size + state.offLedgerList.length),
        'ys_pdf_results',
        {
          scannedPdfNames: state.scannedPdfNames,
          recoveredArr: Array.from(state.recoveredSet),
          ostRecoveredList: state.ostRecoveredList,
          offLedgerList: state.offLedgerList,
          manualConfirmList: state.manualConfirmList,
          pdfDateInfo: state.pdfDateInfo
        }
      );
    }
    state.scannedPdfNames = [];
    state.recoveredSet = new Set();
    state.ostRecoveredList = [];
    state.offLedgerList = [];
    state.manualConfirmList = [];
    state.unrecognizedPages = [];
    state.pdfDateInfo = { start: '', end: '', dates: [] };
    state.unmatchedThumbs = {};
    state.pdfLog = '';
    unrecPreviewCache.clear();
    docPreviewCache.clear();
    clearImgCacheInIdb();
    // 恢复三张表各自的原始回收列状态（不丢失原表里本就有的「是」或说明）
    applyYellowAndReasons();
    persistState();
    U.toast('已清空全部 PDF 扫描记录，各表格已恢复原始状态', 'info');
  }

  function clearEverything() {
    if (state.scanning) return U.toast('后台正在扫描 PDF，请稍候完成后再清空', 'warn');
    const totalCnt = state.rows.length + state.ostRows.length + state.offTableRows.length + state.recoveredSet.size;
    if (totalCnt > 0) {
      pushYellowTrash(
        `清空全部黄单表与 PDF 记录（共 ${totalCnt} 项）`,
        [state.sourceName, state.ostSourceName, state.offTableSourceName].filter(Boolean).join(' / ') || '全部黄单台账',
        totalCnt,
        'ys_all',
        {
          rows: state.rows, origRecHjf: state.origRecHjf, strikeHjf: state.strikeHjf, sourceName: state.sourceName, hasHeaderInSource: state.hasHeaderInSource,
          ostRows: state.ostRows, origRecOst: state.origRecOst, strikeOst: state.strikeOst, ostSourceName: state.ostSourceName, ostHasHeader: state.ostHasHeader,
          offTableHeaders: state.offTableHeaders, offTableRows: state.offTableRows, origRecOff: state.origRecOff, strikeOff: state.strikeOff, offTableSourceName: state.offTableSourceName,
          offManualRecRows: state.offManualRecRows, offReasons: state.offReasons,
          scannedPdfNames: state.scannedPdfNames, recoveredArr: Array.from(state.recoveredSet),
          ostRecoveredList: state.ostRecoveredList, offLedgerList: state.offLedgerList,
          manualConfirmList: state.manualConfirmList, pdfDateInfo: state.pdfDateInfo
        }
      );
    }
    rawXlsxMeta.hjf = null; rawXlsxMeta.ost = null; rawXlsxMeta.off = null;
    state.rows = []; state.origRecHjf = []; state.strikeHjf = []; state.sourceName = '';
    state.ostRows = []; state.origRecOst = []; state.strikeOst = []; state.ostSourceName = '';
    state.offTableHeaders = []; state.offTableRows = []; state.origRecOff = []; state.strikeOff = []; state.offTableSourceName = '';
    state.offManualRecRows = {}; state.offReasons = {};
    state.scannedPdfNames = [];
    state.recoveredSet = new Set();
    state.ostRecoveredList = [];
    state.offLedgerList = [];
    state.manualConfirmList = [];
    state.unrecognizedPages = [];
    state.pdfDateInfo = { start: '', end: '', dates: [] };
    state.unmatchedThumbs = {};
    state.unrecReasons = {};
    state.pdfLog = '';
    state.tailSearch = '';
    state.page = 1;
    unrecPreviewCache.clear();
    docPreviewCache.clear();
    clearImgCacheInIdb();
    persistState();
    U.toast('已清空所有导入表格与 PDF 扫描数据', 'info');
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

  function extractCkBorrowDocs(rawText) {
    const out = new Set();
    const curYear = new Date().getFullYear();
    const fixYear = d => (curYear <= 2026
      ? d.replace(/^CK(2006|2016|2028)/, 'CK2026')
      : d.replace(/^CK(2006|2016)/, 'CK2026'));
    const text = String(rawText || '').toUpperCase();
    // 兼容 CK20261214-10341844 / CK20261214-3002 / CK20261214 - 0378 / CK20261214_50084 等不在帐手工领用单号
    const re = /C[KHX]\s*20\d{6}\s*[-_—–~·]\s*[0-9A-Z]{3,12}/g;
    (text.match(re) || []).forEach(m => {
      const cleaned = m.replace(/^C[KHX]/, 'CK').replace(/\s+/g, '').replace(/[_—–~·]/g, '-');
      out.add(fixYear(cleaned));
    });
    return Array.from(out);
  }

  /** 判断是否为《物资领用单 Equipment (Materials) Borrow List》不在帐手工单版式（绝不可归入 OST ERP） */
  function isOffBookBorrowLayout(rawText) {
    const t = String(rawText || '');
    if (!t) return false;
    if (/物资领用单|领料借用单|Equipment\s*\(?\s*Materials?\)?\s*Borrow|Borrow\s*List|领料部门\s*Borrowin|Borrowin\s*[:：]|Material\s*coding|印尼语|存货位置/i.test(t)) {
      return true;
    }
    const engCols = [/\bDescription\b/i, /\bIndonesia\b/i, /\bModel\b/i, /\bSerial\b/i].filter(re => re.test(t)).length;
    if (engCols >= 2) return true;
    if (extractCkBorrowDocs(t).length > 0) return true;
    return false;
  }

  /** 真实 OST ERP 单号严格为 CK + 8位日期 + 0开头的7~10位流水号（总长17~20位），拦截去横杠后的不在帐短号/非0号 */
  function isLikelyOstErpDoc(doc) {
    const up = String(doc || '').trim().toUpperCase();
    return /^CK20\d{6}0\d{6,9}$/.test(up);
  }

  function extractFullDocsFromText(rawText) {
    const out = new Set();
    const curYear = new Date().getFullYear();
    const fixYear = d => (curYear <= 2026
      ? d.replace(/^(CCHF|CCKP|CK)(2006|2016|2028)/, '$12026')
      : d.replace(/^(CCHF|CCKP|CK)(2006|2016)/, '$12026'));
    const isOffLayout = isOffBookBorrowLayout(rawText);
    const nonDateText = String(rawText || '')
      // 先屏蔽带连字符的 CK20261214-xxxx 不在帐借用单号，彻底杜绝去横杠后误拼成 OST 单号
      .replace(/C[KHX]\s*20\d{6}\s*[-_—–~·]\s*[0-9A-Z]{3,12}/gi, '\n')
      .replace(/(?:20\d{2}[-/.年]\s*\d{1,2}[-/.月]\s*\d{1,2}日?|\d{1,2}[/-]\d{1,2}[/-]20\d{2})/g, '\n')
      .replace(/\s+(?=(?:0[1-9]\d{8,9}|[356789]00\d{7})\b)/g, '\n');
    for (const ln of nonDateText.split(/[\r\n]+/)) {
      const compact = ln.replace(/[\t _-]+/g, '');
      (compact.match(DOC_REGEX) || []).forEach(m => {
        const fixed = fixYear(m.toUpperCase());
        if (fixed.startsWith('CK')) {
          if (isOffLayout || !isLikelyOstErpDoc(fixed)) return;
        }
        out.add(fixed);
      });

      const fuzzy = ln.match(/(?:[CGOQ0]{2}(?:[HNM][FEP]|[KX][PF])|C[KHX])[\s\-_]*[0-9OQDIlLSBGZ|]{4,12}[\s\-_]*[0-9OQDIlLSBGZ|]{4,14}/gi) || [];
      fuzzy.forEach(m => {
        const s = m.replace(/[\s\-_]+/g, '').toUpperCase();
        const extractBody = body => {
          const realDigits = (body.match(/[0-9]/g) || []).length;
          if (realDigits < Math.ceil(body.length * 0.6)) return '';
          return normOcrDigits(body);
        };
        if (s.length >= 14 && /^[CGOQ0]{2}[KX][PF]/.test(s)) {
          const digits = extractBody(s.slice(4));
          if (/^\d{10,22}$/.test(digits)) out.add(fixYear('CCKP' + digits));
        } else if (s.length >= 14 && /^[CGOQ0]{2}[HNM][FEP]/.test(s)) {
          const digits = extractBody(s.slice(4));
          if (/^\d{10,22}$/.test(digits)) out.add(fixYear('CCHF' + digits));
        } else if (s.length >= 12 && /^C[KHX]/.test(s)) {
          const digits = extractBody(s.slice(2));
          if (/^\d{10,22}$/.test(digits)) {
            const fixed = fixYear('CK' + digits);
            if (!isOffLayout && isLikelyOstErpDoc(fixed)) out.add(fixed);
          }
        }
      });
    }
    return Array.from(out);
  }

  function splitDocsBySystem(docs) {
    const hjfDocs = [];
    const ostDocs = [];
    for (const d of (docs || [])) {
      const up = String(d || '').trim().toUpperCase();
      if (/^(?:CCHF|CCKP)\d{10,22}$/.test(up)) hjfDocs.push(up);
      else if (isLikelyOstErpDoc(up)) ostDocs.push(up);
    }
    return { hjfDocs, ostDocs };
  }

  function normalizeValidYearDate(yStr, mStr, dStr) {
    let y = Number(yStr);
    const m = Number(mStr);
    const d = Number(dStr);
    if (!Number.isFinite(y) || !Number.isFinite(m) || !Number.isFinite(d)) return '';
    if (m < 1 || m > 12 || d < 1 || d > 31) return '';
    const curY = new Date().getFullYear();
    if (y === 2006 || y === 2016 || (curY <= 2026 && y === 2028)) y = 2026;
    if (y < 2025 || y > 2027) return '';
    const dt = new Date(y, m - 1, d);
    if (dt.getFullYear() !== y || dt.getMonth() !== m - 1 || dt.getDate() !== d) return '';
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  }

  function extractTextDates(rawText) {
    const out = new Set();
    const text = String(rawText || '');
    const ymdRe = /(20\d{2})[-/.年\s]+(\d{1,2})[-/.月\s]+(\d{1,2})[日号]?/g;
    let m;
    while ((m = ymdRe.exec(text)) !== null) {
      const valid = normalizeValidYearDate(m[1], m[2], m[3]);
      if (valid) out.add(valid);
    }
    const mdyRe = /(?<!\d)(\d{1,2})[/-](\d{1,2})[/-](20\d{2})(?!\d)/g;
    while ((m = mdyRe.exec(text)) !== null) {
      const n1 = Number(m[1]), n2 = Number(m[2]);
      if (n2 > 12) {
        const valid = normalizeValidYearDate(m[3], m[1], m[2]);
        if (valid) out.add(valid);
      } else if (n1 > 12) {
        const valid = normalizeValidYearDate(m[3], m[2], m[1]);
        if (valid) out.add(valid);
      } else {
        const valid = normalizeValidYearDate(m[3], m[1], m[2]);
        if (valid) out.add(valid);
        const validAlt = normalizeValidYearDate(m[3], m[2], m[1]);
        if (validAlt) out.add(validAlt);
      }
    }
    return Array.from(out).sort();
  }

  function extractDatesFromTextAndDocs(rawText, docs) {
    const docDates = new Set();
    (docs || []).forEach(doc => {
      const m = String(doc || '').match(/(?:CCHF|CCKP|CK)(20\d{2})(\d{2})(\d{2})/);
      if (m) {
        const valid = normalizeValidYearDate(m[1], m[2], m[3]);
        if (valid) docDates.add(valid);
      }
    });
    // 若已从单据号（CCHF/CK）拿到 100% 精准日期，绝不再去抓 OCR 文本里的打印日期/模糊误读数字！
    if (docDates.size > 0) return Array.from(docDates).sort();
    return extractTextDates(rawText);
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
      const mdRange = String(fn).match(/(\d{1,2})[.\-月](\d{1,2})\s*[-~至到]\s*(\d{1,2})[.\-月](\d{1,2})/);
      if (mdRange) {
        const d1 = normalizeValidYearDate(curYear, mdRange[1], mdRange[2]);
        const d2 = normalizeValidYearDate(curYear, mdRange[3], mdRange[4]);
        if (d1) out.add(d1);
        if (d2) out.add(d2);
      } else {
        // 仅识别明确带「月」字的单日期（如 11月25日），绝不把文件名序号 _11_3 / -11-3 误当成 11月3日
        const cnMd = String(fn).match(/(\d{1,2})月(\d{1,2})日?/);
        if (cnMd) {
          const d1 = normalizeValidYearDate(curYear, cnMd[1], cnMd[2]);
          if (d1) out.add(d1);
        }
      }
    }
    return Array.from(out).sort();
  }

  /** 按已识别真实单据（HJF/OST/不在帐）反推每个日期及其对应单据明细，彻底剔除 OCR 杂音日期 */
  function collectSlipDateBreakdown() {
    const byDate = new Map(); // date -> [{ doc, source }]
    const add = (dt, doc, source) => {
      if (!/^20\d{2}-\d{2}-\d{2}$/.test(dt || '')) return;
      if (!byDate.has(dt)) byDate.set(dt, []);
      const list = byDate.get(dt);
      if (!list.some(x => x.doc === doc && x.source === source)) list.push({ doc, source });
    };
    const dateFromDoc = d => {
      const m = String(d || '').match(/(?:CCHF|CCKP|CK)(20\d{2})(\d{2})(\d{2})/);
      return m ? normalizeValidYearDate(m[1], m[2], m[3]) : '';
    };
    const rowDateMap = new Map();
    for (const r of (state.rows || [])) {
      const d = normalizeDocKey(r[1]);
      const dt = U.formatDate(r[2]);
      if (d && /^20\d{2}-\d{2}-\d{2}$/.test(dt)) rowDateMap.set(d, dt);
    }
    for (const r of (state.ostRows || [])) {
      const d = normalizeDocKey(r[1]);
      const dt = U.formatDate(r[2]);
      if (d && /^20\d{2}-\d{2}-\d{2}$/.test(dt)) rowDateMap.set(d, dt);
    }
    for (const d of (state.recoveredSet || [])) {
      const dt = dateFromDoc(d) || rowDateMap.get(String(d).toUpperCase()) || '';
      if (dt) add(dt, d, 'HJF/CK');
    }
    for (const o of (state.ostRecoveredList || [])) {
      const dt = dateFromDoc(o.doc) || o.date || '';
      if (dt) add(dt, o.doc || o.pageLabel || 'OST单', 'OST');
    }
    for (const o of (state.offLedgerList || [])) {
      const dt = dateFromDoc(o.doc) || o.date || '';
      if (dt) add(dt, o.doc || o.dept || o.pageLabel || '不在帐', '不在帐');
    }
    return byDate;
  }

  function recomputePdfDateInfoFromSlips() {
    const byDate = collectSlipDateBreakdown();
    const dates = Array.from(byDate.keys()).sort();
    if (dates.length > 0) {
      state.pdfDateInfo = { start: dates[0], end: dates[dates.length - 1], dates };
    }
  }

  function extractOffLedgerBinCodes(rawText) {
    const out = new Set();
    const text = String(rawText || '').toUpperCase();
    // 1) 严格 A030401 / D020303 等 1字母+5~6位数字货位/物资短编码，兼容 OCR 把 0/1 误读为 O/I/L
    const matches = text.match(/(?<![A-Z0-9])[A-Z][0-9OILQD]{5,6}(?![A-Z0-9])/g) || [];
    matches.forEach(c => {
      const fixed = c[0] + c.slice(1).replace(/[OQD]/g, '0').replace(/[IL]/g, '1');
      if (/^[A-Z]\d{5,6}$/.test(fixed)) out.add(fixed);
    });
    // 2) 不在帐《物资领用单 Borrow List》专属 4 位前导0短编码（如 0415 / 0343 / 0021）及 P224/0B21 短码
    if (isOffBookBorrowLayout(text)) {
      const cleaned = text.replace(/C[KHX]\s*20\d{6}\s*[-_—–~·]\s*[0-9A-Z]{3,12}/g, ' ');
      (cleaned.match(/(?<![A-Z0-9:-])0\d{3}(?![A-Z0-9:-])/g) || []).forEach(c => {
        if (!/^0000$/.test(c)) out.add(c);
      });
    }
    return Array.from(out);
  }

  /** 从不在帐单据 OCR 文本中提取领料部门/车间（优先匹配当前不在帐表里出现过的部门名） */
  function extractOffLedgerDeptFromText(rawText) {
    const txt = String(rawText || '');
    const norm = normOffMatchText(txt);
    // 1) 优先匹配不在帐台账里已有的部门列表
    if (state.offTableRows.length && state.offTableMeta.deptCol >= 0) {
      const dc = state.offTableMeta.deptCol;
      const depts = new Set();
      state.offTableRows.forEach(r => { const d = U.cleanStr(r[dc]); if (d.length >= 2) depts.add(d); });
      for (const d of depts) {
        if (offDeptHit(d, '', norm)) return d;
      }
    }
    // 2) 从常见标签提取（如 领料部门：诊所 / 部门: 机修车间）
    const m = txt.match(/(?:领[料用]?部门|使用部门|申请部门|部门|车间)\s*[:：]?\s*([\u4e00-\u9fa5A-Za-z0-9]{2,14})/);
    if (m && m[1] && !/日期|编号|单号|名称|规格/.test(m[1])) return m[1].trim();
    return '';
  }

  function recordOstSlip({ doc, date = '', pageLabel = '', codes = [] }) {
    const cleanDoc = normalizeDocKey(doc);
    if (!/^CK\d{10,22}$/.test(cleanDoc)) return false;
    state.recoveredSet.add(cleanDoc);
    const existing = state.ostRecoveredList.find(x => normalizeDocKey(x.doc) === cleanDoc);
    if (existing) {
      existing.doc = cleanDoc;
      if (!existing.date && date) existing.date = date;
      if (!existing.pageLabel && pageLabel) existing.pageLabel = pageLabel;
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

  function recordOffLedgerSlip({ date = '', dept = '', codes = [], rawText = '', pageLabel = '', note = '', source = 'pdf' }) {
    const cleanDate = String(date || '').trim();
    const cleanCodes = Array.from(new Set((codes || []).map(c => String(c).trim().toUpperCase()).filter(Boolean)));
    const cleanRaw = String(rawText || '').replace(/\s+/g, ' ').trim().slice(0, 700);
    const cleanDept = String(dept || '').trim() || extractOffLedgerDeptFromText(cleanRaw);
    if (!cleanCodes.length && !cleanRaw && !cleanDept && !note && source === 'pdf') return false;

    const dup = state.offLedgerList.find(x => pageLabel && source === 'pdf' && x.pageLabel === pageLabel);
    if (dup) {
      // 如果二次中文精扫补充了更完整的 rawText/codes/dept，就地升级该页记录
      if (cleanRaw.length > (dup.rawText || '').length) dup.rawText = cleanRaw;
      if (cleanCodes.length) dup.codes = Array.from(new Set([...(dup.codes || []), ...cleanCodes]));
      if (cleanDept && (!dup.dept || dup.dept === '不在帐领用单')) dup.dept = cleanDept;
      if (cleanDate && !dup.date) dup.date = cleanDate;
      return false;
    }

    // 提炼一行简短中文物资摘要供界面展示
    const cnSummary = (cleanRaw.match(/[\u4e00-\u9fa5]{2,12}/g) || [])
      .filter(w => !/物资领用单|领料单|领用部门|领料部门|出库日期|物料编码|物料名称|实发数量|单位|备注|签字|审批|仓库|合计/.test(w))
      .slice(0, 5)
      .join('、');

    state.offLedgerList.unshift({
      id: 'off_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
      date: cleanDate,
      dept: cleanDept || (source === 'pdf' ? '不在帐领用' : ''),
      codes: cleanCodes,
      rawText: cleanRaw,
      pageLabel,
      note: String(note || '').trim() || cnSummary || (cleanCodes.length ? `编码: ${cleanCodes.join(', ')}` : '不在帐领用单'),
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
    if (thumbUrl) {
      setUnrecPreview(id, { thumbUrl, fullUrl: fullUrl || thumbUrl, pageLabel });
    }
  }

  function extractTail5FromHeaderText(rawText) {
    const out = new Set();
    const lines = String(rawText || '').split(/[\r\n]+/);
    for (const line of lines) {
      const hasDocPrefix = /(?:CCHF|CK|单号|NO)/i.test(line);
      const cleaned = line
        .replace(/(20\d{2})[-/.年\s]+\d{1,2}[-/.月\s]+\d{1,2}[日号]?/g, ' ')
        .replace(/\d{1,2}[/-]\d{1,2}[/-]20\d{2}/g, ' ')
        .replace(/\b20\d{6}\b/g, ' ')
        .replace(/(?<!\d)(?:0[1-9]\d{8,9}|[356789]00\d{7})(?!\d)/g, ' ');
      const toks = cleaned.match(/[0-9OQDIlLSBGZ|]{5,22}/g) || [];
      for (const tok of toks) {
        const n = normOcrDigits(tok);
        if (/^20\d{6}$/.test(n) || /^0[1-9]\d{8,9}$/.test(n) || /^[356789]00\d{7}$/.test(n)) continue;
        if (!hasDocPrefix && n.length === 5 && /0000$/.test(n)) continue;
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
      const stripped = line.replace(/(?:[CGOQ0]{2}[HN][FEP]|C[KH])[\s\-_]*[0-9OIL]{8,22}/gi, ' ');
      const solid = stripped.match(/[0-9OQDIlLSBGZ|]{10,12}/g) || [];
      for (const tok of solid) {
        if ((tok.match(/[0-9]/g) || []).length < 7) continue;
        const n = normOcrDigits(tok);
        if (/^0[1-9]\d{8,9}$/.test(n)) out.add(n);
        else if (/^[356789]00\d{7}$/.test(n)) out.add('0' + n);
      }
      const split = stripped.match(/[0OQ356789][0-9OQDIlLSBGZ|]{2,6}[\s\-]+[0-9OQDIlLSBGZ|]{4,8}/g) || [];
      for (const tok of split) {
        const compactTok = tok.replace(/[\s\-]+/g, '');
        if ((compactTok.match(/[0-9]/g) || []).length < 7) continue;
        const n = normOcrDigits(compactTok);
        if (/^0[1-9]\d{8,9}$/.test(n)) out.add(n);
        else if (/^[356789]00\d{7}$/.test(n)) out.add('0' + n);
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
        for (let i = 0; i < tLen; i++) { if (pc[i] !== tCode[i]) { diff++; if (diff > 1) break; } }
        if (diff === 1) return 6;
      }
      if (tTail6 && pc.length >= 9 && pc.slice(-6) === tTail6 && pc[0] === tCode[0]) return 6;
    }
    return 0;
  }

  function buildYellowDocIndex() {
    const docMap = new Map();
    const tail5Map = new Map();
    const indexRowList = (rowList, sys) => {
      rowList.forEach(row => {
        const doc = normalizeDocKey(row[1]);
        if (!doc) return;
        if (!docMap.has(doc)) {
          const tail5 = doc.length >= 5 ? doc.slice(-5) : doc;
          docMap.set(doc, {
            doc, sys, tail5,
            date: U.cleanStr(row[2]),
            normDate: U.formatDate(row[2]),
            wh: U.cleanStr(row[3]) || '未知仓',
            dept: U.cleanStr(row[5]) || '未知车间',
            codes: new Set(),
            namesNorm: new Set(),
            nameTokens: new Set(),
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
        const nameRaw = U.cleanStr(row[7]);
        const nameNorm = normOffMatchText(nameRaw);
        if (nameNorm.length >= 2) rec.namesNorm.add(nameNorm);
        extractMeaningfulTokens(nameRaw).forEach(tk => rec.nameTokens.add(tk));
        if (rec.samples.length < 4) rec.samples.push(`${row[7]}(${row[9]}${row[8]})`);
      });
    };
    indexRowList(state.rows, 'hjf');
    indexRowList(state.ostRows, 'ost');
    return { docMap, tail5Map };
  }

  function isSlipDateCompatible(recDate, pageDates) {
    const rd = U.formatDate(recDate);
    const pList = Array.isArray(pageDates) ? pageDates : (pageDates ? [pageDates] : []);
    const validP = pList.map(d => U.formatDate(d)).filter(d => /^20\d{2}-\d{2}-\d{2}$/.test(d));
    if (!/^20\d{2}-\d{2}-\d{2}$/.test(rd) || validP.length === 0) {
      return { compatible: true, bonus: 0, exact: false };
    }
    const rm = rd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    const rt = Date.UTC(+rm[1], +rm[2] - 1, +rm[3]);
    let minDiff = Infinity;
    for (const pd of validP) {
      const pm = pd.match(/^(\d{4})-(\d{2})-(\d{2})$/);
      const pt = Date.UTC(+pm[1], +pm[2] - 1, +pm[3]);
      const diffDays = Math.abs(rt - pt) / 86400000;
      if (diffDays < minDiff) minDiff = diffDays;
    }
    if (minDiff <= 0.5) return { compatible: true, bonus: 8, exact: true };
    if (minDiff <= 2.5) return { compatible: true, bonus: 2, exact: false };
    if (minDiff <= 5.5) return { compatible: true, bonus: 0, exact: false };
    return { compatible: false, bonus: -99, exact: false };
  }

  function scoreRecNameMatch(rec, pageTextNorm) {
    if (!pageTextNorm || !rec) return { exactHits: 0, tokenHits: 0, nameScore: 0 };
    let exactHits = 0;
    if (rec.namesNorm) {
      rec.namesNorm.forEach(nm => {
        if (nm.length >= 2 && pageTextNorm.includes(nm)) exactHits++;
      });
    }
    let tokenHits = 0;
    if (rec.nameTokens) {
      rec.nameTokens.forEach(tk => {
        if (pageTextNorm.includes(tk)) tokenHits++;
      });
    }
    return { exactHits, tokenHits, nameScore: exactHits * 8 + tokenHits * 2 };
  }

  function resolveYellowPageMatch(pageLabel, fullDocs, tail5s, pageCodes, docIndex, pageDatesOrStr = '', pageRawText = '', opts = {}) {
    const { docMap, tail5Map } = docIndex;
    let newlyRecovered = 0, newlyOst = 0, newlyAmbiguous = 0, matchedAny = false, exactMatch = false;
    const matchedDocs = [];

    const rawDateList = Array.isArray(pageDatesOrStr) ? pageDatesOrStr : (pageDatesOrStr ? [pageDatesOrStr] : []);
    const pageDates = Array.from(new Set([
      ...rawDateList.map(d => U.formatDate(d)).filter(d => /^20\d{2}-\d{2}-\d{2}$/.test(d)),
      ...extractDatesFromTextAndDocs(pageRawText, fullDocs)
    ])).sort();
    const pageDate = pageDates[0] || (typeof pageDatesOrStr === 'string' ? pageDatesOrStr : '');
    const pageTextNorm = normOffMatchText(pageRawText);

    const addRecovered = (doc) => {
      const up = normalizeDocKey(doc);
      if (!up) return;
      if (up.startsWith('CK') && /^CK\d{10,22}$/.test(up)) {
        if (recordOstSlip({ doc: up, date: pageDate, pageLabel, codes: pageCodes })) newlyOst++;
      }
      if (!state.recoveredSet.has(up)) {
        state.recoveredSet.add(up);
        newlyRecovered++;
      }
      if (!matchedDocs.includes(up)) matchedDocs.push(up);
      state.manualConfirmList = state.manualConfirmList.filter(item => !item.candidates.some(c => c.doc === up));
      matchedAny = true;
    };

    const addAmbiguous = (tail5, matchedCodes, scoredCandidates) => {
      const sig = `${tail5 || 'CODE'}||${scoredCandidates.map(c => c.rec.doc).sort().join(',')}`;
      if (state.manualConfirmList.some(x => x.sig === sig)) { matchedAny = true; return; }
      state.manualConfirmList.push({
        id: 'amb_' + Date.now() + '_' + Math.random().toString(36).slice(2, 6),
        sig, pageLabel, tail5: tail5 || '',
        matchedCodes: Array.from(new Set(matchedCodes)).slice(0, 6),
        candidates: scoredCandidates.map(c => ({
          doc: c.rec.doc, dept: c.rec.dept, wh: c.rec.wh, date: c.rec.date,
          hitCount: c.hitCount || c.codeHits || 0, totalItems: c.rec.rowCount, samples: c.rec.samples
        }))
      });
      newlyAmbiguous++;
      matchedAny = true;
    };

    const { hjfDocs, ostDocs } = splitDocsBySystem(fullDocs);
    const isOffLayoutPage = isOffBookBorrowLayout(pageRawText);

    ostDocs.forEach(d => {
      const up = normalizeDocKey(d);
      if (!up) return;
      if (isOffLayoutPage && !docMap.has(up)) return;
      const wasNew = recordOstSlip({ doc: up, date: pageDate, pageLabel, codes: pageCodes });
      if (wasNew) newlyOst++;
      if (!matchedDocs.includes(up)) matchedDocs.push(up);
      if (docMap.size === 0 || docMap.has(up)) {
        if (wasNew) newlyRecovered++;
        if (docMap.has(up) || docMap.size === 0) exactMatch = true;
      }
      matchedAny = true;
    });

    hjfDocs.forEach(d => {
      if (docMap.size === 0 || docMap.has(d)) {
        addRecovered(d);
        exactMatch = true;
      }
    });
    if (matchedAny || docMap.size === 0 || (opts && opts.skipNonExact)) {
      return { newlyRecovered, newlyOst, newlyAmbiguous, matchedAny, matchedDocs, exactMatch };
    }

    for (const d of (fullDocs || [])) {
      const up = d.toUpperCase();
      const fuzzyHits = [];
      docMap.forEach((rec, docKey) => {
        if (Math.abs(docKey.length - up.length) > 1 || docKey.slice(0, 2) !== up.slice(0, 2)) return;
        const minL = Math.min(docKey.length, up.length);
        let diff = Math.abs(docKey.length - up.length);
        for (let i = 0; i < minL; i++) { if (docKey[i] !== up[i]) { diff++; if (diff > 2) break; } }
        if (diff <= 2) {
          const dateCompat = isSlipDateCompatible(rec.normDate || rec.date, pageDates);
          if (!dateCompat.compatible) return;
          let codeHits = 0;
          rec.codes.forEach(c => { if (codeMatchScore(c, pageCodes) > 0) codeHits++; });
          const nameInfo = scoreRecNameMatch(rec, pageTextNorm);
          const totalScore = codeHits * 10 + nameInfo.nameScore + dateCompat.bonus - diff * 4;
          fuzzyHits.push({ rec, diff, codeHits, nameInfo, dateCompat, hitCount: codeHits + nameInfo.exactHits, totalScore });
        }
      });
      const valid = fuzzyHits.filter(x =>
        x.diff <= 1
          ? (x.codeHits >= 1 || x.nameInfo.nameScore >= 3 || x.dateCompat.exact || (x.rec.codes.size === 0 && !pageTextNorm))
          : (x.codeHits >= 1 || x.nameInfo.nameScore >= 6)
      ).sort((a, b) => b.totalScore - a.totalScore || a.diff - b.diff);
      if (valid.length === 1) {
        addRecovered(valid[0].rec.doc);
      } else if (valid.length >= 2) {
        if (valid[0].totalScore >= valid[1].totalScore + 6 && (valid[0].codeHits >= 1 || valid[0].nameInfo.nameScore >= 6)) {
          addRecovered(valid[0].rec.doc);
        } else {
          addAmbiguous(up.slice(-5), [], valid.slice(0, 3));
        }
      }
    }
    if (matchedAny) return { newlyRecovered, newlyOst, newlyAmbiguous, matchedAny, matchedDocs, exactMatch };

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

      const scored = candDocs.map(doc => {
        const rec = docMap.get(doc);
        const dateCompat = isSlipDateCompatible(rec.normDate || rec.date, pageDates);
        if (!dateCompat.compatible) return null;
        const hitCodes = [];
        rec.codes.forEach(c => { if (codeMatchScore(c, pageCodes) > 0) hitCodes.push(c); });
        const nameInfo = scoreRecNameMatch(rec, pageTextNorm);
        const totalScore = hitCodes.length * 10 + nameInfo.nameScore + dateCompat.bonus;
        return { rec, hitCount: hitCodes.length, hitCodes, nameInfo, dateCompat, totalScore };
      }).filter(Boolean).sort((a, b) => b.totalScore - a.totalScore || b.hitCount - a.hitCount);
      if (!scored.length) continue;

      if (candDocs.length === 1 && !fuzzyTail && scored.length === 1) {
        const top = scored[0];
        if (state.recoveredSet.has(top.rec.doc)) { matchedAny = true; continue; }
        if (top.hitCount >= 1 || top.nameInfo.nameScore >= 3 || (top.dateCompat.exact && (!pageCodes || !pageCodes.length) && !pageTextNorm)) {
          addRecovered(top.rec.doc);
        }
      } else {
        const corroborated = scored.filter(x => x.hitCount >= 1 || x.nameInfo.nameScore >= 3);
        if (corroborated.length === 1) {
          addRecovered(corroborated[0].rec.doc);
        } else if (corroborated.length >= 2) {
          if (corroborated[0].totalScore >= corroborated[1].totalScore + 6) addRecovered(corroborated[0].rec.doc);
          else addAmbiguous(t5, corroborated.flatMap(x => x.hitCodes), corroborated.slice(0, 3));
        }
      }
    }
    if (matchedAny) return { newlyRecovered, newlyOst, newlyAmbiguous, matchedAny, matchedDocs, exactMatch };

    if (!matchedAny && ((pageCodes && pageCodes.length >= 1) || pageTextNorm.length >= 4)) {
      const scored = [];
      docMap.forEach(rec => {
        if (state.recoveredSet.has(rec.doc)) return;
        const dateCompat = isSlipDateCompatible(rec.normDate || rec.date, pageDates);
        if (!dateCompat.compatible) return;
        const hitCodes = [];
        rec.codes.forEach(c => { if (codeMatchScore(c, pageCodes) > 0) hitCodes.push(c); });
        const nameInfo = scoreRecNameMatch(rec, pageTextNorm);
        if (hitCodes.length === 0 && !(nameInfo.exactHits >= 1 && dateCompat.exact)) return;
        const totalScore = hitCodes.length * 10 + nameInfo.exactHits * 8 + nameInfo.tokenHits * 2 + dateCompat.bonus;
        scored.push({ rec, hitCount: hitCodes.length, codeHits: hitCodes.length, hitCodes, nameInfo, dateCompat, totalScore });
      });
      scored.sort((a, b) => b.totalScore - a.totalScore || b.codeHits - a.codeHits);
      if (scored.length > 0) {
        const top = scored[0];
        const second = scored[1];
        const len = scored.length;
        const clearLead = len === 1 || top.totalScore >= second.totalScore + 6;
        const uniqueWin =
          (top.codeHits >= 2 && clearLead) ||
          (top.codeHits === 1 && (top.rec.codes.size === 1 || top.nameInfo.exactHits >= 1 || top.nameInfo.tokenHits >= 2) && clearLead) ||
          (top.codeHits === 0 && top.nameInfo.exactHits >= 1 && top.dateCompat.exact && len === 1 && top.rec.namesNorm && top.rec.namesNorm.size === 1);
        if (uniqueWin) {
          addRecovered(top.rec.doc);
        } else if (top.codeHits >= 1 || top.nameInfo.exactHits >= 1) {
          addAmbiguous('', scored.flatMap(x => x.hitCodes), scored.slice(0, 3));
        }
      }
    }

    return { newlyRecovered, newlyOst, newlyAmbiguous, matchedAny, matchedDocs, exactMatch };
  }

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
      const w = c.width, h = c.height;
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
          const g = (d[p] * 90 + d[p + 1] * 140 + d[p + 2] * 26) >> 8;
          gray[idx] = g;
          rowSum += g;
          integral[idx] = rowSum + (y > 0 ? integral[idx - w] : 0);
        }
      }

      const radius = Math.max(12, Math.min(52, Math.round(Math.min(w, h) / 26)));
      const tFactor = 0.89;
      const minDiff = 11;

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
          const out = ((g < localMean * tFactor) && ((localMean - g) >= minDiff)) ? 0 : 255;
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
    return preprocessScanCanvas(cropRawCanvas(src, rect, scaleUp), 0);
  }

  function makeThumbDataUrl(srcCanvas, maxW = 360, quality = 0.48) {
    try {
      const ratio = Math.min(1, maxW / Math.max(1, srcCanvas.width));
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(srcCanvas.width * ratio));
      c.height = Math.max(1, Math.round(srcCanvas.height * ratio));
      c.getContext('2d').drawImage(srcCanvas, 0, 0, c.width, c.height);
      return c.toDataURL('image/jpeg', quality);
    } catch { return ''; }
  }

  let scanAbortRequested = false;

  function getLocalTesseractBase() {
    if (typeof location !== 'undefined' && location.origin && location.origin !== 'null') {
      return `${location.origin}${location.pathname.replace(/[^/]*$/, '')}vendor/tesseract`;
    }
    return './vendor/tesseract';
  }

  async function createSingleTesseractWorker(lang, params, onProgress, isWarmup = false) {
    const localBase = getLocalTesseractBase();
    const localTimeout = isWarmup ? 90000 : 35000;
    const routes = lang === 'eng'
      ? [
          {
            label: '本地引擎A',
            timeoutMs: localTimeout,
            opts: {
              workerPath: `${localBase}/worker.min.js`,
              corePath: localBase,
              langPath: localBase,
              gzip: true,
              cacheMethod: 'none',
              workerBlobURL: true
            }
          },
          {
            label: '本地引擎B',
            timeoutMs: 45000,
            opts: {
              workerPath: `${localBase}/worker.min.js`,
              corePath: localBase,
              langPath: localBase,
              gzip: true,
              cacheMethod: 'none',
              workerBlobURL: false
            }
          },
          {
            label: 'CDN备用',
            timeoutMs: 25000,
            opts: {
              workerPath: `${localBase}/worker.min.js`,
              corePath: localBase,
              langPath: 'https://cdn.jsdelivr.net/npm/@tesseract.js-data/eng/4.0.0_best_int',
              gzip: true,
              cacheMethod: 'none',
              workerBlobURL: true
            }
          }
        ]
      : [
          { label: '本地中英', timeoutMs: 45000, opts: { workerPath: `${localBase}/worker.min.js`, corePath: localBase, cacheMethod: 'none', workerBlobURL: true } },
          { label: '默认线路', timeoutMs: 30000, opts: undefined }
        ];

    const routeErrors = [];
    for (let i = 0; i < routes.length; i++) {
      const rt = routes[i];
      let w = null;
      let lastPct = -1;
      try {
        w = await new Promise((resolve, reject) => {
          let settled = false;
          const finish = (ok, val) => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            if (ok) resolve(val);
            else reject(val);
          };
          const timer = setTimeout(() => {
            finish(false, new Error(`超时(${Math.round(rt.timeoutMs / 1000)}s)`));
          }, rt.timeoutMs);

          const optsWithLog = rt.opts ? {
            ...rt.opts,
            errorHandler: (err) => {
              const msg = (err && (err.message || err.type)) ? String(err.message || err.type) : String(err || 'Worker错误');
              finish(false, new Error(msg));
            },
            logger: (m) => {
              if (!onProgress || !m || !m.status) return;
              const pct = Math.round((Number(m.progress) || 0) * 100);
              if (isWarmup && (pct >= lastPct + 15 || pct === 100 || lastPct < 0)) {
                lastPct = pct;
                const stageMap = {
                  'loading tesseract core': '下载 OCR 核心',
                  'initializing tesseract': '初始化核心',
                  'loading language traineddata': '下载字库',
                  'initializing api': '启动识别引擎'
                };
                const stLabel = stageMap[m.status] || m.status;
                onProgress(`加载${rt.label}（${stLabel} ${pct}%）...`);
              }
            }
          } : undefined;

          const pCreate = optsWithLog ? Tesseract.createWorker(lang, 1, optsWithLog) : Tesseract.createWorker(lang);
          pCreate.then(worker => finish(true, worker), err => finish(false, err));
        });
        if (params && w && typeof w.setParameters === 'function') {
          await w.setParameters(params);
        }
        return w;
      } catch (err) {
        const msg = (err && err.message) ? err.message : String(err || '未知错误');
        routeErrors.push(`${rt.label}:${msg}`);
        if (w) { try { await w.terminate(); } catch (_) {} }
        if (onProgress && i < routes.length - 1) {
          onProgress(`OCR ${rt.label} 失败(${msg})，自动切换 ${routes[i + 1].label}...`);
        }
      }
    }
    throw new Error(`OCR引擎加载失败（${routeErrors.join(' | ')}）`);
  }

  async function recognizeSafe(worker, canvas, timeoutMs = 20000) {
    const task = worker
      ? worker.recognize(canvas)
      : Tesseract.recognize(canvas, 'eng');
    try {
      return await Promise.race([
        task,
        new Promise((_, rej) => setTimeout(() => rej(new Error('单页OCR超时')), timeoutMs))
      ]);
    } catch (_) {
      return { data: { text: '' } };
    }
  }

  async function getOcrWorkerPool(onProgress, pageCount = 0) {
    if (!window.Tesseract || typeof Tesseract.createWorker !== 'function') return null;
    if (ocrWorkers && ocrWorkers.length) return ocrWorkers;
    const cores = navigator.hardwareConcurrency || 4;
    const maxConc = pageCount >= 10 ? Math.min(4, Math.max(2, cores >= 6 ? 4 : (cores >= 4 ? 3 : 2))) : Math.min(2, cores);
    const params = {
      tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-./: ',
      tessedit_pageseg_mode: '11'
    };
    // 关键优化：先单独启动第 1 核（只下载 1 次 6.7MB 并写入浏览器永久缓存，避免 4 核同时抢带宽导致超时）
    if (onProgress) onProgress(`正在启动本地 OCR 引擎 (1/${maxConc} 核)...`);
    const firstWorker = await createSingleTesseractWorker('eng', params, onProgress, true);
    const pool = [firstWorker];
    // 第 1 核就绪后，其余核心直接从本地缓存秒级并行启动
    if (maxConc > 1 && !scanAbortRequested) {
      if (onProgress) onProgress(`本地 OCR 引擎已缓存，并行启动其余 ${maxConc - 1} 核...`);
      const extra = await Promise.allSettled(
        Array.from({ length: maxConc - 1 }, () => createSingleTesseractWorker('eng', params, null, false))
      );
      extra.forEach(r => { if (r.status === 'fulfilled' && r.value) pool.push(r.value); });
    }
    if (onProgress) onProgress(`本地 OCR 引擎已就绪 (${pool.length}/${maxConc} 核)...`);
    ocrWorkers = pool;
    return pool;
  }

  function createPaddleModuleWorker() {
    const workerCode = `
      let svc = null;
      const CACHE_NAME = 'wb-ocr-models-v1';
      if (typeof self !== 'undefined' && typeof self.fetch === 'function' && typeof caches !== 'undefined') {
        const origFetch = self.fetch.bind(self);
        self.fetch = async (input, init) => {
          const url = typeof input === 'string' ? input : (input && input.url) || '';
          const method = (init && init.method) || (typeof input !== 'string' && input && input.method) || 'GET';
          const cacheable = method === 'GET' && /\\.(?:onnx|wasm|txt|json|mjs|js)(?:\\?|$)|onnxruntime|paddle|ppocr/i.test(url);
          if (!cacheable) return origFetch(input, init);
          try {
            const cache = await caches.open(CACHE_NAME);
            const hit = await cache.match(url);
            if (hit && hit.ok) return hit.clone();
            const resp = await origFetch(input, init);
            if (resp && resp.ok) {
              try { await cache.put(url, resp.clone()); } catch (_) {}
            }
            return resp;
          } catch (_) {
            return origFetch(input, init);
          }
        };
      }
      const URLS = [
        'https://esm.sh/ppu-paddle-ocr@6/web',
        'https://cdn.jsdelivr.net/npm/ppu-paddle-ocr@6/web/+esm'
      ];
      async function initEngine() {
        if (svc) return;
        let lastErr = null;
        for (const url of URLS) {
          try {
            const mod = await import(url);
            const ServiceClass = mod && (mod.PaddleOcrService || mod.default?.PaddleOcrService);
            if (!ServiceClass) throw new Error('No PaddleOcrService export');
            const opts = { debugging: { debug: false, verbose: false } };
            if (typeof navigator !== 'undefined' && navigator.gpu) {
              opts.session = { executionProviders: ['webgpu', 'wasm'] };
            }
            const inst = new ServiceClass(opts);
            await inst.initialize();
            svc = inst;
            return;
          } catch (e) { lastErr = e; }
        }
        throw (lastErr || new Error('PaddleOCR Worker CDN unreachable'));
      }
      self.onmessage = async (e) => {
        const msg = e.data || {};
        if (msg.type === 'init') {
          try {
            await initEngine();
            self.postMessage({ type: 'init-ok' });
          } catch (err) {
            self.postMessage({ type: 'init-err', error: String(err && err.message || err) });
          }
          return;
        }
        if (msg.type === 'ocr') {
          try {
            await initEngine();
            const res = await svc.recognize(msg.buf);
            let text = '';
            if (res && typeof res.text === 'string') text = res.text;
            else if (res && Array.isArray(res.lines)) text = res.lines.map(l => l.text || '').join('\\n');
            self.postMessage({ type: 'ocr-ok', id: msg.id, text });
          } catch (err) {
            self.postMessage({ type: 'ocr-err', id: msg.id, error: String(err && err.message || err) });
          }
        }
      };
    `;
    const blob = new Blob([workerCode], { type: 'application/javascript' });
    const blobUrl = URL.createObjectURL(blob);
    const w = new Worker(blobUrl, { type: 'module' });
    URL.revokeObjectURL(blobUrl);
    return w;
  }

  async function getPaddleOcrService(onStatus) {
    if (paddleWorker) return { kind: 'worker', worker: paddleWorker };
    if (paddleService) return { kind: 'main', svc: paddleService };
    if (paddleFailedReason) return null;
    if (paddleLoadingPromise) return paddleLoadingPromise;

    paddleLoadingPromise = (async () => {
      // 1) 优先在独立 Web Worker 后台线程启动 PaddleOCR ONNX（完全不卡主线程 UI）
      if (typeof Worker !== 'undefined') {
        try {
          if (onStatus) onStatus('正在后台线程启动 PaddleOCR ONNX（零卡顿模式，首次约 6MB）...');
          const w = createPaddleModuleWorker();
          await new Promise((resolve, reject) => {
            const timer = setTimeout(() => { try { w.terminate(); } catch {} reject(new Error('Worker初始化超时')); }, 45000);
            const onMsg = e => {
              const d = e.data || {};
              if (d.type === 'init-ok') {
                clearTimeout(timer);
                w.removeEventListener('message', onMsg);
                w.removeEventListener('error', onErr);
                resolve();
              } else if (d.type === 'init-err') {
                clearTimeout(timer);
                w.removeEventListener('message', onMsg);
                w.removeEventListener('error', onErr);
                try { w.terminate(); } catch {}
                reject(new Error(d.error || 'Worker init failed'));
              }
            };
            const onErr = err => {
              clearTimeout(timer);
              w.removeEventListener('message', onMsg);
              w.removeEventListener('error', onErr);
              try { w.terminate(); } catch {}
              reject(new Error(err?.message || 'Worker error'));
            };
            w.addEventListener('message', onMsg);
            w.addEventListener('error', onErr);
            w.postMessage({ type: 'init' });
          });

          w.addEventListener('message', e => {
            const d = e.data || {};
            if (d.type === 'ocr-ok' || d.type === 'ocr-err') {
              const pending = paddleWorkerReqs.get(d.id);
              if (pending) {
                paddleWorkerReqs.delete(d.id);
                pending.resolve(d.type === 'ocr-ok' ? (d.text || '') : '');
              }
            }
          });
          paddleWorker = w;
          return { kind: 'worker', worker: w };
        } catch {
          // 若浏览器限制 Module Worker，自动无感退回主线程
        }
      }

      // 2) 主线程兜底
      const urls = [
        'https://esm.sh/ppu-paddle-ocr@6/web',
        'https://cdn.jsdelivr.net/npm/ppu-paddle-ocr@6/web/+esm'
      ];
      let lastErr = null;
      for (const url of urls) {
        try {
          if (onStatus) onStatus('正在加载深度补刀引擎 PaddleOCR ONNX（首次约 6MB，后续本地缓存）...');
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
          return { kind: 'main', svc };
        } catch (err) { lastErr = err; }
      }
      paddleFailedReason = lastErr ? lastErr.message : 'CDN/WASM 不可用';
      return null;
    })();

    try { return await paddleLoadingPromise; } finally { paddleLoadingPromise = null; }
  }

  async function renderPdfPageAdaptive(pdfPage, maxSideTarget = 2200, minScale = 1.35, maxScale = 2.6) {
    const baseVp = pdfPage.getViewport({ scale: 1.0 });
    const baseMax = Math.max(1, baseVp.width, baseVp.height);
    const scale = Math.max(minScale, Math.min(maxScale, maxSideTarget / baseMax));
    const viewport = pdfPage.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(viewport.width));
    canvas.height = Math.max(1, Math.round(viewport.height));
    await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
    return canvas;
  }

  async function runPaddleOnCanvas(handle, canvas) {
    if (!handle || !canvas) return '';
    try {
      let target = canvas;
      const maxSide = Math.max(canvas.width, canvas.height);
      if (maxSide > 1800) {
        const ratio = 1800 / maxSide;
        target = document.createElement('canvas');
        target.width = Math.round(canvas.width * ratio);
        target.height = Math.round(canvas.height * ratio);
        target.getContext('2d').drawImage(canvas, 0, 0, target.width, target.height);
      }

      if (handle.kind === 'worker' && handle.worker) {
        const blob = await new Promise(res => target.toBlob(res, 'image/jpeg', 0.88));
        if (!blob) return '';
        const buf = await blob.arrayBuffer();
        const id = ++paddleWorkerReqId;
        return await new Promise(resolve => {
          const timer = setTimeout(() => { paddleWorkerReqs.delete(id); resolve(''); }, 25000);
          paddleWorkerReqs.set(id, {
            resolve: txt => { clearTimeout(timer); resolve(txt); }
          });
          handle.worker.postMessage({ type: 'ocr', id, buf }, [buf]);
        });
      }

      const svc = handle.svc || handle;
      const res = await svc.recognize(target);
      if (!res) return '';
      if (typeof res.text === 'string') return res.text;
      if (Array.isArray(res.lines)) return res.lines.map(l => l.text || '').join('\n');
      return '';
    } catch { return ''; }
  }

  async function getChiOcrWorker(onStatus) {
    if (!window.Tesseract || typeof Tesseract.createWorker !== 'function') return null;
    if (chiOcrWorker) return chiOcrWorker;
    if (onStatus) onStatus('正在初始化中英文 OCR 引擎（用于不在帐物资名称/车间识别）...');
    const w = await Tesseract.createWorker('chi_sim+eng');
    await w.setParameters({ tessedit_pageseg_mode: '6' });
    chiOcrWorker = w;
    return w;
  }

  /**
   * 专攻不在帐黄单的中英文+编码识别（提取：物资编码 + 物资名称 + 车间部门 + 日期，绝不依赖单号）：
   * 优先使用 PaddleOCR ONNX（原生中文+编码最强），若关闭或网络不可用则自动降级为 Tesseract chi_sim+eng。
   */
  async function ocrOffLedgerPage(canvas, onStatus) {
    let text = '';
    if (state.paddleMode !== 'off') {
      const svc = await getPaddleOcrService(onStatus);
      if (svc) {
        text = await runPaddleOnCanvas(svc, canvas);
      }
    }
    if (!text || text.trim().length < 6) {
      try {
        const cw = await getChiOcrWorker(onStatus);
        if (cw) {
          const enh = preprocessScanCanvas(canvas, 0);
          const r = await cw.recognize(enh);
          text = (text ? text + '\n' : '') + (r.data.text || '');
        }
      } catch { /* ignore */ }
    }
    const binCodes = extractOffLedgerBinCodes(text);
    const stdCodes = extractCodesFromText(text);
    const allCodes = Array.from(new Set([...binCodes, ...stdCodes]));
    const dates = extractDatesFromTextAndDocs(text, extractCkBorrowDocs(text));
    const dept = extractOffLedgerDeptFromText(text);
    return { rawText: text, codes: allCodes, date: dates[0] || '', dept };
  }

  function normIsoYmd(v) {
    const t = String(v ?? '').trim();
    if (!t) return '';
    const m4 = t.match(/(\d{4})[.\-\/年](\d{1,2})[.\-\/月](\d{1,2})/);
    if (m4) return `${m4[1]}-${String(m4[2]).padStart(2, '0')}-${String(m4[3]).padStart(2, '0')}`;
    const f = U.formatDate ? U.formatDate(t) : '';
    const mf = String(f || '').match(/(\d{4})[.\-\/](\d{1,2})[.\-\/](\d{1,2})/);
    return mf ? `${mf[1]}-${String(mf[2]).padStart(2, '0')}-${String(mf[3]).padStart(2, '0')}` : '';
  }

  function extractShortSlipNos(text) {
    const out = new Set();
    const raw = String(text || '').toUpperCase().replace(/[—–_]/g, '-');
    const re = /\b((?:NB|QT)\d{6})-?(\d{2,3})\b/g;
    let m;
    while ((m = re.exec(raw)) !== null) {
      out.add(`${m[1]}-${m[2]}`);
    }
    return Array.from(out);
  }

  function isRowInViewDateRange(rawDate) {
    if (!state.viewDateStart && !state.viewDateEnd) return true;
    const d = normIsoYmd(rawDate);
    if (!d) return true;
    if (state.viewDateStart && d < state.viewDateStart) return false;
    if (state.viewDateEnd && d > state.viewDateEnd) return false;
    return true;
  }

  /** 上传 PDF 完成后：自动筛选「底表最早日期（或PDF最早日期）→ 当天今日」，哪怕照片最后只到昨天也延伸到今天 */
  function autoLockViewDateRangeToToday() {
    const today = U.localTodayStr();
    const ledgerDates = [];
    const pushDt = v => { const d = normIsoYmd(v); if (d) ledgerDates.push(d); };
    (state.rows || []).forEach(r => pushDt(r && r[2]));
    (state.ostRows || []).forEach(r => pushDt(r && r[2]));
    const offDateCol = state.offTableMeta && state.offTableMeta.dateCol >= 0 ? state.offTableMeta.dateCol : 0;
    (state.offTableRows || []).forEach(r => pushDt(r && r[offDateCol]));
    ledgerDates.sort();
    const earliestLedger = ledgerDates[0] || '';
    const pdfStart = (state.pdfDateInfo && state.pdfDateInfo.start) ? normIsoYmd(state.pdfDateInfo.start) : '';
    const pdfEnd = (state.pdfDateInfo && state.pdfDateInfo.end) ? normIsoYmd(state.pdfDateInfo.end) : '';
    let start = earliestLedger || pdfStart || today;
    if (earliestLedger && pdfStart && pdfStart < earliestLedger) start = pdfStart;
    const end = (pdfEnd && pdfEnd > today) ? pdfEnd : today;
    state.viewDateStart = start;
    state.viewDateEnd = end;
  }

  async function dispatchPhotoAuditSync(fileNames, photoAuditPages) {
    if (!state.syncPhotoOnScan || !Array.isArray(photoAuditPages) || !photoAuditPages.length) return null;
    const payload = {
      companyMode,
      fileNames: (fileNames || []).slice(0, 20),
      pages: photoAuditPages.slice(0, 300),
      dateStart: (state.pdfDateInfo && state.pdfDateInfo.start) || '',
      dateEnd: (state.pdfDateInfo && state.pdfDateInfo.end) || '',
      ts: Date.now()
    };
    try {
      const lite = {
        ...payload,
        pages: payload.pages.map(p => ({
          pageLabel: p.pageLabel,
          docs: (p.docs || []).slice(0, 6),
          codes: (p.codes || []).slice(0, 25),
          dates: (p.dates || []).slice(0, 4),
          rawText: String(p.rawText || '').slice(0, 450)
        }))
      };
      localStorage.setItem('wb_photo_sync_inbox_v1', JSON.stringify(lite));
    } catch (_) {}
    if (WB.Bus && typeof WB.Bus.emit === 'function') {
      const results = await WB.Bus.emit('yellow:pdf-scanned', payload);
      const hit = (results || []).find(x => x && typeof x.newlyAuto === 'number');
      if (hit) {
        try { localStorage.removeItem('wb_photo_sync_inbox_v1'); } catch (_) {}
        return hit;
      }
    }
    return null;
  }

  function startBackgroundPdfScan(pdfFiles) {
    const files = Array.from(pdfFiles || []);
    if (!files.length) return;
    if (state.scanning) return U.toast('后台正在识别上一批 PDF，请稍候完成后再追加', 'warn');

    state.scanning = true;
    scanAbortRequested = false;
    const releaseBgKeepAlive = typeof U.acquireBgKeepAlive === 'function' ? U.acquireBgKeepAlive('yellow_pdf') : () => {};
    paddleFailedReason = '';
    files.forEach(f => {
      if (!state.scannedPdfNames.includes(f.name)) state.scannedPdfNames.push(f.name);
    });
    const modeLabel = state.paddleMode === 'off' ? '极速本地' : (state.paddleMode === 'always' ? '全程深度精扫' : '极速+失败页深度补刀');
    state.pdfLog = `⏳ 后台已启动（${modeLabel}）：正在解析 ${files.length} 个 PDF...`;
    setGlobalBgPill(`⏳ 黄单PDF后台识别启动中...`, true, false);
    refreshIfVisible();
    U.toast(`黄单 PDF 已转入后台识别（${modeLabel}）！`, 'info');

    (async () => {
      let totalPages = 0, donePages = 0, newlyFound = 0, newlyOst = 0, newlyAmbiguous = 0, newlyOffLedger = 0, paddleRescued = 0, shortCodeHits = 0;
      const photoAuditPages = [];
      const shortSlipMap = new Map();
      try {
        const gbSaved = await WB.Store.load('mod_gas_borrow');
        const gbRecs = (gbSaved && Array.isArray(gbSaved.records)) ? gbSaved.records : [];
        gbRecs.forEach(rec => {
          const sn = String((rec && rec.slipNo) || '').trim().toUpperCase();
          if (sn) shortSlipMap.set(sn, rec);
        });
      } catch (_) {}
      const docIndex = buildYellowDocIndex();
      const pdfDatesSet = new Set([...(state.pdfDateInfo.dates || []), ...extractDatesFromPdfFileNames(files.map(f => f.name))]);

      const updateDateInfo = () => {
        const sorted = Array.from(pdfDatesSet).filter(d => /^20\d{2}-\d{2}-\d{2}$/.test(d)).sort();
        state.pdfDateInfo = sorted.length ? { start: sorted[0], end: sorted[sorted.length - 1], dates: sorted } : { start: '', end: '', dates: [] };
      };
      updateDateInfo();

      const formatDateRangeLabel = () => {
        if (!state.pdfDateInfo.start) return '';
        return state.pdfDateInfo.start === state.pdfDateInfo.end ? state.pdfDateInfo.start : `${state.pdfDateInfo.start} 至 ${state.pdfDateInfo.end}`;
      };

      const updateProgress = (msg) => {
        const dTxt = formatDateRangeLabel();
        state.pdfLog = `⏳ ${msg}${dTxt ? ` ｜ 📅 PDF日期：${dTxt}` : ''}（可自由切换其他标签页）`;
        setGlobalBgPill(`⏳ 黄单 ${donePages}/${totalPages || '?'}页 · 已扫 ${state.recoveredSet.size + state.offLedgerList.length}单`, true, false);
        const stEl = activeRoot && activeRoot.isConnected ? activeRoot.querySelector('#y-pdf-status') : null;
        if (stEl) stEl.textContent = state.pdfLog;
      };

      let lastFlushAt = 0;
      let flushTimer = null;
      const scheduleThrottledFlush = () => {
        const now = Date.now();
        if (now - lastFlushAt >= 3500) {
          lastFlushAt = now;
          clearTimeout(flushTimer);
          flushTimer = null;
          applyYellowAndReasons();
          persistState();
          refreshIfVisible();
        } else if (!flushTimer) {
          flushTimer = setTimeout(() => {
            lastFlushAt = Date.now();
            flushTimer = null;
            applyYellowAndReasons();
            persistState();
            refreshIfVisible();
          }, 3500 - (now - lastFlushAt));
        }
      };

      const pdfBlobUrls = [];
      const loadedPdfs = [];
      try {
        for (const f of files) {
          let pdf = null;
          if (typeof URL !== 'undefined' && typeof URL.createObjectURL === 'function') {
            const blobUrl = URL.createObjectURL(f);
            pdfBlobUrls.push(blobUrl);
            pdf = await pdfjsLib.getDocument({ url: blobUrl, disableAutoFetch: true, disableStream: true }).promise;
          } else {
            const buf = await f.arrayBuffer();
            pdf = await pdfjsLib.getDocument({ data: buf }).promise;
          }
          totalPages += pdf.numPages;
          loadedPdfs.push({ name: f.name, pdf, isOffPdf: /不在[账帐]?|借用|诊所/i.test(f.name) });
        }

        const ocrQueue = [];
        const offLedgerQueue = [];   // 专走中英文+编码识别（提取物资编码/物资名称/车间部门，不靠单号）
        const paddleRetryQueue = [];

        const cachePdfPagePreview = async (pdfPage, keys, pageLabel) => {
          try {
            const vp = pdfPage.getViewport({ scale: 1.2 });
            const c = document.createElement('canvas');
            c.width = vp.width;
            c.height = vp.height;
            await pdfPage.render({ canvasContext: c.getContext('2d'), viewport: vp }).promise;
            const thumbUrl = makeThumbDataUrl(c, 300, 0.40);
            const fullUrl = makeThumbDataUrl(c, 900, 0.62);
            c.width = 0; c.height = 0;
            const entry = { thumbUrl, fullUrl, pageLabel };
            (keys || []).forEach(k => { if (k) setDocPreview(k, entry); });
            if (pageLabel) setDocPreview(pageLabel, entry);
          } catch (_) {}
        };

        for (const item of loadedPdfs) {
          let emptyTextStreak = 0;
          for (let p = 1; p <= item.pdf.numPages; p++) {
            if (scanAbortRequested) break;
            // 纯扫描照片大 PDF（前 3 页均无任何文本层）：直接跳过剩余页文本层提取，零等待送入多核 OCR 队列！
            if (!item.isOffPdf && emptyTextStreak >= 3) {
              ocrQueue.push({ name: item.name, p, pdf: item.pdf });
              continue;
            }
            const page = await item.pdf.getPage(p);
            const pageLabel = `${item.name} 第${p}页`;
            const textContent = await page.getTextContent();
            const pageText = textContent.items.map(it => it.str).join(' ');
            if (!pageText.trim()) emptyTextStreak++;
            else emptyTextStreak = 0;

            // 文件名明确是不在帐 PDF 时，直接走不在帐中英文+编码通道（不靠单号）
            if (item.isOffPdf) {
              const allOffCodes = Array.from(new Set([...extractOffLedgerBinCodes(pageText), ...extractCodesFromText(pageText)]));
              const pDates = extractDatesFromTextAndDocs(pageText, extractCkBorrowDocs(pageText));
              pDates.forEach(d => pdfDatesSet.add(d));
              updateDateInfo();
              if (allOffCodes.length > 0 || /[\u4e00-\u9fa5]{4,}/.test(pageText)) {
                if (recordOffLedgerSlip({
                  date: pDates[0] || state.pdfDateInfo.start || '',
                  codes: allOffCodes,
                  rawText: pageText,
                  pageLabel,
                  source: 'pdf'
                })) newlyOffLedger++;
                await cachePdfPagePreview(page, [pageLabel], pageLabel);
                donePages++;
                scheduleThrottledFlush();
                updateProgress(`不在帐文本层扫描 ${donePages}/${totalPages} 页...`);
              } else {
                offLedgerQueue.push({ name: item.name, p, pdf: item.pdf, pageLabel, initCodes: allOffCodes, initDate: pDates[0] || '' });
              }
              try { page.cleanup(); } catch (_) {}
              if (p % 20 === 0 && typeof U.bgSleep === 'function') await U.bgSleep(0);
              continue;
            }

            const fullDocs = extractFullDocsFromText(pageText);
            const ckDocs = extractCkBorrowDocs(pageText);
            const pageCodes = extractCodesFromText(pageText);
            const offCodes = extractOffLedgerBinCodes(pageText);
            const tail5s = extractTail5FromHeaderText(pageText);
            const pDates = extractDatesFromTextAndDocs(pageText, [...fullDocs, ...ckDocs]);
            const isOffLayout = isOffBookBorrowLayout(pageText);
            const hasHjfKpsDoc = fullDocs.some(d => /^(?:CCHF|CCKP)/i.test(d));
            pDates.forEach(d => pdfDatesSet.add(d));
            updateDateInfo();

            if ((isOffLayout || ckDocs.length > 0) && !hasHjfKpsDoc) {
              if (recordOffLedgerSlip({
                date: pDates[0] || state.pdfDateInfo.start || '',
                codes: Array.from(new Set([...offCodes, ...pageCodes])),
                rawText: pageText,
                pageLabel,
                note: ckDocs[0] ? `单号: ${ckDocs[0]}` : '',
                source: 'pdf'
              })) newlyOffLedger++;
              await cachePdfPagePreview(page, [pageLabel], pageLabel);
              donePages++;
              scheduleThrottledFlush();
              updateProgress(`不在帐领用单分流 ${donePages}/${totalPages} 页...`);
              try { page.cleanup(); } catch (_) {}
              if (p % 20 === 0 && typeof U.bgSleep === 'function') await U.bgSleep(0);
              continue;
            }

            if (fullDocs.length > 0 || pageCodes.length > 0 || ckDocs.length > 0 || offCodes.length > 0) {
              const res = resolveYellowPageMatch(pageLabel, fullDocs, tail5s, pageCodes, docIndex, pDates, pageText);
              newlyFound += res.newlyRecovered;
              newlyOst += res.newlyOst;
              newlyAmbiguous += res.newlyAmbiguous;
              if (!res.matchedAny && (ckDocs.length > 0 || (offCodes.length > 0 && fullDocs.length === 0))) {
                if (recordOffLedgerSlip({
                  date: pDates[0] || state.pdfDateInfo.start || '',
                  codes: Array.from(new Set([...offCodes, ...pageCodes])),
                  rawText: pageText,
                  pageLabel,
                  source: 'pdf'
                })) newlyOffLedger++;
              }
              await cachePdfPagePreview(page, res.matchedDocs || [], pageLabel);
              donePages++;
              if (res.newlyRecovered > 0 || res.newlyOst > 0 || res.newlyAmbiguous > 0 || newlyOffLedger > 0) {
                scheduleThrottledFlush();
              }
              updateProgress(`高速文本层扫描 ${donePages}/${totalPages} 页...`);
            } else {
              ocrQueue.push({ name: item.name, p, pdf: item.pdf });
            }
            try { page.cleanup(); } catch (_) {}
            if (p % 20 === 0 && typeof U.bgSleep === 'function') await U.bgSleep(0);
          }
        }

        // ====== 一级：HJF/OST 极速扫描 ======
        if (!scanAbortRequested && ocrQueue.length > 0 && window.Tesseract && state.paddleMode !== 'always') {
          updateProgress(`一级扫描（Bradley去阴影 + PSM11）准备处理 ${ocrQueue.length} 页...`);
          const pool = await getOcrWorkerPool(msg => updateProgress(msg), ocrQueue.length);
          let qIdx = 0;

          async function runWorker(worker) {
            while (qIdx < ocrQueue.length && !scanAbortRequested) {
              const job = ocrQueue[qIdx++];
              const pdfPage = job.page || await job.pdf.getPage(job.p);
              const canvas = await renderPdfPageAdaptive(pdfPage, state.cropFocusMode ? 1400 : 1650, state.cropFocusMode ? 1.1 : 1.3, 1.8);
              try { pdfPage.cleanup(); } catch (_) {}
              let fullDocs = [], tail5s = [], ckDocs = [], pageCodes = [], offCodes = [];
              let headerTxtAll = '';

              if (state.cropFocusMode) {
                // 极速通道 A：先扫中上部表头单号带（y=14%~54%，精准覆盖 CamScanner 留白后的单据号与日期行）；命中明确单号直接结束！
                const hdrCanvas = cropAndEnhanceCanvas(canvas, { x: 0.0, y: 0.14, w: 1.0, h: 0.40 }, 1.0);
                const rHdr = await recognizeSafe(worker, hdrCanvas, 15000);
                hdrCanvas.width = 0; hdrCanvas.height = 0;
                headerTxtAll = rHdr.data.text || '';
                fullDocs = extractFullDocsFromText(headerTxtAll);
                tail5s = extractTail5FromHeaderText(headerTxtAll);
                ckDocs = extractCkBorrowDocs(headerTxtAll);
                pageCodes = extractCodesFromText(headerTxtAll);
                offCodes = extractOffLedgerBinCodes(headerTxtAll);

                // 通道 B：表头带未命中单号（如倒置/旋转/不在帐领用单），自动回退全页去阴影识别（零准确率损失）
                if (fullDocs.length === 0 && ckDocs.length === 0 && tail5s.length === 0) {
                  const enh = preprocessScanCanvas(canvas, 0);
                  const rFull = await recognizeSafe(worker, enh, 20000);
                  enh.width = 0; enh.height = 0;
                  const tFull = rFull.data.text || '';
                  headerTxtAll += '\n' + tFull;
                  fullDocs = Array.from(new Set([...fullDocs, ...extractFullDocsFromText(tFull)]));
                  tail5s = Array.from(new Set([...tail5s, ...extractTail5FromHeaderText(tFull)]));
                  ckDocs = Array.from(new Set([...ckDocs, ...extractCkBorrowDocs(tFull)]));
                  pageCodes = Array.from(new Set([...pageCodes, ...extractCodesFromText(tFull)]));
                  offCodes = Array.from(new Set([...offCodes, ...extractOffLedgerBinCodes(tFull)]));
                }
                if (fullDocs.length === 0 && tail5s.length === 0 && pageCodes.length === 0 && ckDocs.length === 0 && offCodes.length === 0) {
                  const rot90 = preprocessScanCanvas(canvas, 90);
                  const rRot = await recognizeSafe(worker, rot90, 20000);
                  rot90.width = 0; rot90.height = 0;
                  const tRot = rRot.data.text || '';
                  headerTxtAll += '\n' + tRot;
                  fullDocs = extractFullDocsFromText(headerTxtAll);
                  tail5s = extractTail5FromHeaderText(headerTxtAll);
                  ckDocs = extractCkBorrowDocs(headerTxtAll);
                  pageCodes = extractCodesFromText(headerTxtAll);
                  offCodes = extractOffLedgerBinCodes(headerTxtAll);
                }
              } else {
                const docCanvas = cropAndEnhanceCanvas(canvas, { x: 0.02, y: 0.06, w: 0.58, h: 0.36 }, 2.1);
                const rDoc = await recognizeSafe(worker, docCanvas, 25000);
                docCanvas.width = 0; docCanvas.height = 0;
                const docTxt = rDoc.data.text || '';
                fullDocs = extractFullDocsFromText(docTxt);
                tail5s = extractTail5FromHeaderText(docTxt);
                ckDocs = extractCkBorrowDocs(docTxt);
                headerTxtAll = docTxt;

                const exactDocHitRoi = (docIndex.docMap.size > 0 && fullDocs.some(d => docIndex.docMap.has(normalizeDocKey(d))))
                  || fullDocs.some(d => /^CK\d{10,22}$/.test(d.toUpperCase()));
                if (!exactDocHitRoi) {
                  const rightHdrCanvas = cropAndEnhanceCanvas(canvas, { x: 0.50, y: 0.05, w: 0.48, h: 0.26 }, 2.0);
                  const rRight = await recognizeSafe(worker, rightHdrCanvas, 25000);
                  rightHdrCanvas.width = 0; rightHdrCanvas.height = 0;
                  const rightTxt = rRight.data.text || '';
                  headerTxtAll += '\n' + rightTxt;
                  fullDocs = Array.from(new Set([...fullDocs, ...extractFullDocsFromText(rightTxt)]));
                  tail5s = Array.from(new Set([...tail5s, ...extractTail5FromHeaderText(rightTxt)]));
                  ckDocs = Array.from(new Set([...ckDocs, ...extractCkBorrowDocs(rightTxt)]));

                  const codeCanvas = cropAndEnhanceCanvas(canvas, { x: 0.03, y: 0.22, w: 0.28, h: 0.68 }, 2.2);
                  const rCode = await recognizeSafe(worker, codeCanvas, 25000);
                  codeCanvas.width = 0; codeCanvas.height = 0;
                  const codeTxt = rCode.data.text || '';
                  pageCodes = extractCodesFromText(codeTxt);
                  offCodes = extractOffLedgerBinCodes(codeTxt);
                }
                if (fullDocs.length === 0 && tail5s.length === 0 && pageCodes.length === 0 && ckDocs.length === 0 && offCodes.length === 0) {
                  const enh = preprocessScanCanvas(canvas, 0);
                  const rFull = await recognizeSafe(worker, enh, 25000);
                  enh.width = 0; enh.height = 0;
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
                  const rRot = await recognizeSafe(worker, rot90, 25000);
                  rot90.width = 0; rot90.height = 0;
                  const tRot = rRot.data.text || '';
                  headerTxtAll += '\n' + tRot;
                  fullDocs = extractFullDocsFromText(tRot);
                  tail5s = extractTail5FromHeaderText(tRot);
                  ckDocs = extractCkBorrowDocs(tRot);
                  pageCodes = extractCodesFromText(tRot);
                  offCodes = extractOffLedgerBinCodes(tRot);
                }
              }

              const pageDates = extractDatesFromTextAndDocs(headerTxtAll, [...fullDocs, ...ckDocs]);
              const allTextDates = Array.from(new Set([...pageDates, ...extractTextDates(headerTxtAll)]));
              pageDates.forEach(d => pdfDatesSet.add(d));
              updateDateInfo();

              const pageLabel = `${job.name} 第${job.p}页`;
              const isOffLayout = isOffBookBorrowLayout(headerTxtAll);
              const hasHjfKpsDoc = fullDocs.some(d => /^(?:CCHF|CCKP)/i.test(d));
              const isOffCandidate = ((isOffLayout || ckDocs.length > 0) && !hasHjfKpsDoc) || (offCodes.length > 0 && fullDocs.length === 0);
              const exactDocHit = !isOffCandidate && (
                (docIndex.docMap.size > 0 && fullDocs.some(d => docIndex.docMap.has(normalizeDocKey(d))))
                || (docIndex.docMap.size === 0 && fullDocs.length > 0)
                || fullDocs.some(d => isLikelyOstErpDoc(d))
              );
              const needCropPaddleRescue = state.cropFocusMode && state.paddleMode === 'auto' && !exactDocHit && !isOffCandidate;
              if (state.cropFocusMode && state.paddleMode === 'off' && !exactDocHit && !isOffCandidate && (pageCodes.length > 0 || tail5s.length > 0 || state.offTableRows.length > 0)) {
                try {
                  const cw = await getChiOcrWorker(msg => updateProgress(msg));
                  if (cw) {
                    const chiEnh = preprocessScanCanvas(canvas, 0);
                    const rChi = await cw.recognize(chiEnh);
                    chiEnh.width = 0; chiEnh.height = 0;
                    if (rChi && rChi.data && rChi.data.text) {
                      headerTxtAll += '\n' + rChi.data.text;
                      fullDocs = Array.from(new Set([...fullDocs, ...extractFullDocsFromText(headerTxtAll)]));
                      tail5s = Array.from(new Set([...tail5s, ...extractTail5FromHeaderText(headerTxtAll)]));
                      ckDocs = Array.from(new Set([...ckDocs, ...extractCkBorrowDocs(headerTxtAll)]));
                      pageCodes = Array.from(new Set([...pageCodes, ...extractCodesFromText(headerTxtAll)]));
                      offCodes = Array.from(new Set([...offCodes, ...extractOffLedgerBinCodes(headerTxtAll)]));
                      extractDatesFromTextAndDocs(headerTxtAll, [...fullDocs, ...ckDocs]).forEach(d => pdfDatesSet.add(d));
                      extractTextDates(headerTxtAll).forEach(d => { if (!allTextDates.includes(d)) allTextDates.push(d); });
                      updateDateInfo();
                    }
                  }
                } catch (_) {}
              }

              const finalIsOff = ((isOffBookBorrowLayout(headerTxtAll) || ckDocs.length > 0) && !fullDocs.some(d => /^(?:CCHF|CCKP)/i.test(d)));
              let res = { newlyRecovered: 0, newlyOst: 0, newlyAmbiguous: 0, matchedAny: false, matchedDocs: [], exactMatch: false };
              if (!finalIsOff) {
                res = resolveYellowPageMatch(
                  pageLabel, fullDocs, tail5s, pageCodes, docIndex,
                  allTextDates.length ? allTextDates : pageDates,
                  headerTxtAll,
                  needCropPaddleRescue ? { skipNonExact: true } : {}
                );
              }
              newlyFound += res.newlyRecovered;
              newlyOst += res.newlyOst;
              newlyAmbiguous += res.newlyAmbiguous;
              if (res.matchedDocs && res.matchedDocs.length) {
                const thumbUrl = makeThumbDataUrl(canvas, 340, 0.45);
                const fullUrl = makeThumbDataUrl(canvas, 1100, 0.72);
                res.matchedDocs.forEach(d => {
                  setDocPreview(d, { thumbUrl, fullUrl, pageLabel });
                });
                if (pageLabel) setDocPreview(pageLabel, { thumbUrl, fullUrl, pageLabel });
              }

              photoAuditPages.push({
                pageLabel,
                docs: fullDocs.slice(0, 6),
                codes: Array.from(new Set([...pageCodes, ...offCodes])).slice(0, 25),
                dates: (allTextDates.length ? allTextDates : pageDates).slice(0, 4),
                rawText: String(headerTxtAll || '').slice(0, 500)
              });
              let pageHandled = res.matchedAny;
              if (!pageHandled && shortSlipMap.size > 0) {
                const shortNos = extractShortSlipNos(headerTxtAll);
                for (const sn of shortNos) {
                  const gbRec = shortSlipMap.get(sn);
                  if (!gbRec) continue;
                  const gbCodes = (gbRec.items || []).map(it => U.cleanStr(it && it.code)).filter(Boolean);
                  const gbItems = (gbRec.items || []).filter(it => it && !it._isPersonRow && !it._isCcRow && !it._isGasNoteRow && (it.name || it.code)).map(it => ({
                    code: U.cleanStr(it.code),
                    name: U.cleanStr(it.name),
                    spec: U.cleanStr(it.model || ''),
                    qty: String(it.qty ?? ''),
                    unit: U.cleanStr(it.unit || ''),
                    loc: U.cleanStr(it.loc || '')
                  }));
                  if (!state.offLedgerList.some(x => x.doc === sn)) {
                    state.offLedgerList.push({
                      id: `sc_${sn}_${Date.now()}`,
                      doc: sn,
                      date: gbRec.date || pageDates[0] || '',
                      dept: `${gbRec.dept || ''} ${gbRec.person || ''}`.trim(),
                      codes: gbCodes,
                      items: gbItems,
                      pageLabel,
                      note: `短编码直配 (${sn})`,
                      source: 'shortcode'
                    });
                    newlyOffLedger++;
                    shortCodeHits++;
                  }
                  const thumbUrl = makeThumbDataUrl(canvas, 340, 0.45);
                  const fullUrl = makeThumbDataUrl(canvas, 1100, 0.72);
                  setDocPreview(sn, { thumbUrl, fullUrl, pageLabel });
                  if (pageLabel) setDocPreview(pageLabel, { thumbUrl, fullUrl, pageLabel });
                  pageHandled = true;
                }
              }
              if (!pageHandled && (finalIsOff || ckDocs.length > 0 || (offCodes.length > 0 && fullDocs.length === 0))) {
                // 混合 PDF 里发现的不在帐页：送入不在帐中英文精扫队列，提取物资名称 + 车间 + 编码！
                offLedgerQueue.push({
                  name: job.name, p: job.p, pdf: job.pdf, pageLabel,
                  initCodes: Array.from(new Set([...offCodes, ...pageCodes])),
                  initDate: pageDates[0] || '',
                  initNote: ckDocs[0] ? `单号: ${ckDocs[0]}` : ''
                });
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

              canvas.width = 0; canvas.height = 0;
              donePages++;
              if (res.newlyRecovered > 0 || res.newlyOst > 0 || res.newlyAmbiguous > 0) {
                scheduleThrottledFlush();
              }
              updateProgress(`一级扫描 ${donePages}/${totalPages} 页（HJF/台账+${newlyFound} · OST+${newlyOst}${offLedgerQueue.length ? ` · 不在帐待精扫 ${offLedgerQueue.length}页` : ''}${paddleRetryQueue.length ? ` · 待补刀 ${paddleRetryQueue.length}页` : ''}）`);
              if (typeof U.bgSleep === 'function') await U.bgSleep(0);
            }
          }

          if (pool && pool.length) await Promise.all(pool.map(w => runWorker(w)));
          else await runWorker(null);
        } else if (!scanAbortRequested && ocrQueue.length > 0 && state.paddleMode === 'always') {
          for (const job of ocrQueue) {
            paddleRetryQueue.push({ job, pageLabel: `${job.name} 第${job.p}页`, snippet: '', dateHint: '', thumbUrl: '', fullUrl: '' });
          }
        }

        // ====== 专属通道：不在帐中英文+物资编码+车间部门精准识别（绝不依赖单号） ======
        if (!scanAbortRequested && offLedgerQueue.length > 0) {
          let oDone = 0;
          for (const item of offLedgerQueue) {
            if (scanAbortRequested) break;
            oDone++;
            updateProgress(`🟪 不在帐物资名称/编码/车间识别 ${oDone}/${offLedgerQueue.length} 页...`);
            const pdfPage = item.page || await item.pdf.getPage(item.p);
            const viewport = pdfPage.getViewport({ scale: 1.9 });
            const canvas = document.createElement('canvas');
            canvas.width = viewport.width;
            canvas.height = viewport.height;
            await pdfPage.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;
            try { pdfPage.cleanup(); } catch (_) {}

            const offRes = await ocrOffLedgerPage(canvas, msg => updateProgress(msg));
            const mergedCodes = Array.from(new Set([...(item.initCodes || []), ...(offRes.codes || [])]));
            const finalDate = offRes.date || item.initDate || state.pdfDateInfo.start || '';
            if (finalDate) { pdfDatesSet.add(finalDate); updateDateInfo(); }

            if (recordOffLedgerSlip({
              date: finalDate,
              dept: offRes.dept || '',
              codes: mergedCodes,
              rawText: offRes.rawText || '',
              pageLabel: item.pageLabel,
              note: item.initNote || '',
              source: 'pdf'
            })) newlyOffLedger++;
            if (item.pageLabel) {
              const thumbUrl = makeThumbDataUrl(canvas, 340, 0.45);
              const fullUrl = makeThumbDataUrl(canvas, 1100, 0.72);
              setDocPreview(item.pageLabel, { thumbUrl, fullUrl, pageLabel: item.pageLabel });
            }

            if (item.name && /不在[账帐]?|借用|诊所/i.test(item.name)) donePages++;
            canvas.width = 0; canvas.height = 0;
            scheduleThrottledFlush();
            if (typeof U.bgSleep === 'function') await U.bgSleep(0);
          }
        }

        // ====== 二级：PaddleOCR 深度学习补刀（Web Worker 后台隔离 + ROI 精准裁切） ======
        if (!scanAbortRequested && paddleRetryQueue.length > 0 && state.paddleMode !== 'off') {
          const svc = await getPaddleOcrService(msg => updateProgress(msg));
          if (!svc) {
            for (const item of paddleRetryQueue) {
              recordUnrecognizedPage(item.pageLabel, item.snippet, item.dateHint, item.thumbUrl, item.fullUrl);
            }
          } else {
            let pDone = 0;
            for (const item of paddleRetryQueue) {
              if (scanAbortRequested) break;
              pDone++;
              updateProgress(`🧠 后台线程 PaddleOCR 补刀 ${pDone}/${paddleRetryQueue.length} 页（已救回 +${paddleRescued} 页）...`);
              const pdfPage = item.job.page || await item.job.pdf.getPage(item.job.p);
              const canvas = await renderPdfPageAdaptive(pdfPage, 2100, 1.35, 2.4);
              try { pdfPage.cleanup(); } catch (_) {}
              let tAll = item.snippet || '';
              let fullDocs = [], tail5s = [], ckDocs = [], pageCodes = [], offCodes = [];

              if (state.cropFocusMode) {
                const tFull = await runPaddleOnCanvas(svc, canvas);
                tAll = tFull + '\n' + tAll;
                fullDocs = extractFullDocsFromText(tAll);
                tail5s = extractTail5FromHeaderText(tAll);
                ckDocs = extractCkBorrowDocs(tAll);
                pageCodes = extractCodesFromText(tAll);
                offCodes = extractOffLedgerBinCodes(tAll);

                if (fullDocs.length === 0 && pageCodes.length === 0 && tail5s.length === 0) {
                  const enh0 = preprocessScanCanvas(canvas, 0);
                  const tEnh = await runPaddleOnCanvas(svc, enh0);
                  enh0.width = 0; enh0.height = 0;
                  tAll += '\n' + tEnh;
                  fullDocs = extractFullDocsFromText(tAll);
                  tail5s = extractTail5FromHeaderText(tAll);
                  ckDocs = extractCkBorrowDocs(tAll);
                  pageCodes = extractCodesFromText(tAll);
                  offCodes = extractOffLedgerBinCodes(tAll);
                }
                if (fullDocs.length === 0 && pageCodes.length === 0 && tail5s.length === 0) {
                  const enh90 = preprocessScanCanvas(canvas, 90);
                  const tRot = await runPaddleOnCanvas(svc, enh90);
                  enh90.width = 0; enh90.height = 0;
                  tAll += '\n' + tRot;
                  fullDocs = extractFullDocsFromText(tAll);
                  tail5s = extractTail5FromHeaderText(tAll);
                  ckDocs = extractCkBorrowDocs(tAll);
                  pageCodes = extractCodesFromText(tAll);
                  offCodes = extractOffLedgerBinCodes(tAll);
                }
              } else {
                // ROI 精准裁切①：顶部 38% 表头区（单号/日期）
                const hdrRaw = cropRawCanvas(canvas, { x: 0.0, y: 0.02, w: 1.0, h: 0.38 }, 1.2);
                const tHdr = await runPaddleOnCanvas(svc, hdrRaw);
                hdrRaw.width = 0; hdrRaw.height = 0;
                tAll = tHdr + '\n' + (item.snippet || '');
                fullDocs = extractFullDocsFromText(tAll);
                tail5s = extractTail5FromHeaderText(tAll);
                ckDocs = extractCkBorrowDocs(tAll);
                pageCodes = extractCodesFromText(tAll);
                offCodes = extractOffLedgerBinCodes(tAll);

                // ROI 精准裁切②：表头未直接命中完整单号时，只扫左侧 30% 编码列（面积仅1/4，速度快3倍）
                if (fullDocs.length === 0) {
                  const codeRaw = cropRawCanvas(canvas, { x: 0.02, y: 0.22, w: 0.30, h: 0.68 }, 1.25);
                  const tCode = await runPaddleOnCanvas(svc, codeRaw);
                  codeRaw.width = 0; codeRaw.height = 0;
                  tAll += '\n' + tCode;
                  fullDocs = extractFullDocsFromText(tAll);
                  tail5s = extractTail5FromHeaderText(tAll);
                  ckDocs = extractCkBorrowDocs(tAll);
                  pageCodes = extractCodesFromText(tAll);
                  offCodes = extractOffLedgerBinCodes(tAll);
                }

                // 仍无有效单号和编码时，才全页兜底
                if (fullDocs.length === 0 && pageCodes.length === 0 && tail5s.length === 0) {
                  const tFull = await runPaddleOnCanvas(svc, canvas);
                  tAll += '\n' + tFull;
                  fullDocs = extractFullDocsFromText(tAll);
                  tail5s = extractTail5FromHeaderText(tAll);
                  ckDocs = extractCkBorrowDocs(tAll);
                  pageCodes = extractCodesFromText(tAll);
                  offCodes = extractOffLedgerBinCodes(tAll);
                }
              }

              const pageDates = extractDatesFromTextAndDocs(tAll, [...fullDocs, ...ckDocs]);
              const allTextDates = Array.from(new Set([...pageDates, ...extractTextDates(tAll)]));
              pageDates.forEach(d => pdfDatesSet.add(d));
              updateDateInfo();

              const paddleIsOff = (isOffBookBorrowLayout(tAll) || ckDocs.length > 0) && !fullDocs.some(d => /^(?:CCHF|CCKP)/i.test(d));
              let res = { newlyRecovered: 0, newlyOst: 0, newlyAmbiguous: 0, matchedAny: false, matchedDocs: [], exactMatch: false };
              if (!paddleIsOff) {
                res = resolveYellowPageMatch(
                  item.pageLabel, fullDocs, tail5s, pageCodes, docIndex,
                  allTextDates.length ? allTextDates : (item.dateHint ? [item.dateHint] : []),
                  tAll
                );
              }
              newlyFound += res.newlyRecovered;
              newlyOst += res.newlyOst;
              newlyAmbiguous += res.newlyAmbiguous;
              if (res.matchedDocs && res.matchedDocs.length) {
                const thumbUrl = item.thumbUrl || makeThumbDataUrl(canvas, 340, 0.45);
                const fullUrl = item.fullUrl || makeThumbDataUrl(canvas, 1100, 0.72);
                res.matchedDocs.forEach(d => {
                  setDocPreview(d, { thumbUrl, fullUrl, pageLabel: item.pageLabel });
                });
                if (item.pageLabel) setDocPreview(item.pageLabel, { thumbUrl, fullUrl, pageLabel: item.pageLabel });
              }

              let handled = res.matchedAny;
              if (!handled && (paddleIsOff || ckDocs.length > 0 || (offCodes.length > 0 && fullDocs.length === 0) || (state.offTableRows.length > 0 && /[\u4e00-\u9fa5]{3,}/.test(tAll)))) {
                if (recordOffLedgerSlip({
                  date: pageDates[0] || item.dateHint || state.pdfDateInfo.start || '',
                  dept: extractOffLedgerDeptFromText(tAll),
                  codes: Array.from(new Set([...offCodes, ...pageCodes])),
                  rawText: tAll,
                  pageLabel: item.pageLabel,
                  note: ckDocs[0] ? `单号: ${ckDocs[0]}` : '',
                  source: 'pdf'
                })) newlyOffLedger++;
                if (item.pageLabel) {
                  const thumbUrl = item.thumbUrl || makeThumbDataUrl(canvas, 340, 0.45);
                  const fullUrl = item.fullUrl || makeThumbDataUrl(canvas, 1100, 0.72);
                  setDocPreview(item.pageLabel, { thumbUrl, fullUrl, pageLabel: item.pageLabel });
                }
                handled = true;
              }

              if (handled) {
                paddleRescued++;
                scheduleThrottledFlush();
              } else {
                const thumbUrl = item.thumbUrl || makeThumbDataUrl(canvas, 340, 0.38);
                const fullUrl = item.fullUrl || makeThumbDataUrl(canvas, 1100, 0.72);
                recordUnrecognizedPage(item.pageLabel, tAll, pageDates[0] || item.dateHint, thumbUrl, fullUrl);
              }

              if (state.paddleMode === 'always') donePages++;
              canvas.width = 0; canvas.height = 0;
            }
          }
        }

        clearTimeout(flushTimer);
        applyYellowAndReasons();
        updateDateInfo();
        autoLockViewDateRangeToToday();
        const photoSyncRes = await dispatchPhotoAuditSync(files.map(f => f.name), photoAuditPages);
        const photoSyncNote = (photoSyncRes && photoSyncRes.newlyAuto >= 0) ? ` · 📷 同步照片核销 +${photoSyncRes.newlyAuto}单` : '';
        const scNote = shortCodeHits > 0 ? ` · 🏷️ 短编码直配 ${shortCodeHits}张` : '';
        const dRangeTxt = formatDateRangeLabel();
        const dateNote = dRangeTxt ? `📅 ${dRangeTxt}（${state.pdfDateInfo.dates.length}天）｜ ` : '';
        const paddleNote = paddleRescued > 0 ? ` · 🧠 补刀救回 ${paddleRescued}页` : (paddleFailedReason ? ` · ⚠️ 深度引擎未连通` : '');
        state.pdfLog = `✅ 完成：${dateNote}共 ${files.length} 个 PDF（${totalPages} 页），HJF/台账 +${newlyFound} · OST(CK) +${newlyOst} · 不在帐 +${newlyOffLedger}${scNote}${paddleNote}${photoSyncNote}${state.unrecognizedPages.length ? ` · 未识别 ${state.unrecognizedPages.length}页` : ''}`;
        persistState();
        setGlobalBgPill(`✅ 黄单完成 (在帐+${newlyFound}/OST+${newlyOst}/不在帐+${newlyOffLedger})`, true, true);
        setTimeout(() => { if (!state.scanning) setGlobalBgPill('', false); }, 10000);
        U.toast(`黄单 PDF 完成！HJF/台账 +${newlyFound} · OST +${newlyOst} · 不在帐 +${newlyOffLedger}`, 'success');
      } catch (err) {
        state.pdfLog = `❌ PDF 识别异常：${err.message}`;
        setGlobalBgPill('', false);
        U.toast('PDF 识别异常：' + err.message, 'error');
      } finally {
        state.scanning = false;
        loadedPdfs.forEach(x => { try { x.pdf && x.pdf.destroy && x.pdf.destroy(); } catch (_) {} });
        pdfBlobUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} });
        try { releaseBgKeepAlive(); } catch (_) {}
        scheduleOcrWorkerCleanup();
        schedulePaddleCleanup();
        refreshIfVisible();
      }
    })();
  }

  function getUnrecoveredGroups(rows) {
    const dayDeptWh = new Map();
    rows.forEach(row => {
      const date = U.cleanStr(row[2]);
      const dept = U.cleanStr(row[5]) || '未知车间';
      const wh = U.cleanStr(row[3]) || '未知仓';
      const doc = normalizeDocKey(row[1]);
      if (!doc) return;
      const isDeliv = U.cleanStr(row[12]) === '是';
      const isRec = state.recoveredSet.has(doc) || isRecYesVal(row[13]);

      const ddKey = `${date}||${dept}`;
      if (!dayDeptWh.has(ddKey)) dayDeptWh.set(ddKey, new Map());
      const whMap = dayDeptWh.get(ddKey);
      if (!whMap.has(wh)) whMap.set(wh, { hasRec: false, hasUnrec: false });
      const st = whMap.get(wh);
      if (isRec) st.hasRec = true;
      else st.hasUnrec = true;
    });

    const map = new Map();
    rows.forEach((row, idx) => {
      const doc = normalizeDocKey(row[1]);
      const isDeliv = U.cleanStr(row[12]) === '是';
      const nText = U.cleanStr(row[13]);
      const isRec = state.recoveredSet.has(doc) || isRecYesVal(nText);
      if (!doc || isRec) return;
      if (!map.has(doc)) {
        map.set(doc, {
          doc,
          shortDoc: doc,
          dept: U.cleanStr(row[5]) || '未知车间',
          wh: U.cleanStr(row[3]) || '未知仓',
          date: U.cleanStr(row[2]),
          isPickup: !isDeliv,
          existingText: '',
          rowIndices: [],
          samples: [],
          headerNotes: [],
          rowNotes: []
        });
      }
      const g = map.get(doc);
      if (isDeliv) g.isPickup = false;
      if (nText && !g.existingText) g.existingText = nText;
      g.rowIndices.push(idx + 1);
      const hNote = U.cleanStr(row[10]);
      const rNote = U.cleanStr(row[11]);
      if (hNote && !g.headerNotes.includes(hNote)) g.headerNotes.push(hNote);
      if (rNote && !g.rowNotes.includes(rNote)) g.rowNotes.push(rNote);
      const itemTxt = `${U.cleanStr(row[7])}(${row[9]}${U.cleanStr(row[8])})${rNote ? `[${rNote}]` : ''}`;
      g.samples.push(itemTxt);
    });

    const list = Array.from(map.values());
    list.forEach(g => {
      g.isFilled = !!(U.cleanStr(state.unrecReasons[g.doc]) || g.existingText);
      const whMap = dayDeptWh.get(`${g.date}||${g.dept}`) || new Map();
      const recWhs = [], unrecWhs = [];
      for (const [wh, st] of whMap.entries()) {
        if (st.hasUnrec) unrecWhs.push(wh);
        else if (st.hasRec) recWhs.push(wh);
      }
      const otherRecWhs = recWhs.filter(w => w !== g.wh);
      const otherUnrecWhs = unrecWhs.filter(w => w !== g.wh);

      if (otherRecWhs.length > 0 && otherUnrecWhs.length === 0) {
        g.whHint = `${otherRecWhs.join('、')}已回收（仅本仓未回收）`; g.whTone = 'pill-green';
      } else if (otherRecWhs.length > 0 && otherUnrecWhs.length > 0) {
        g.whHint = `${otherRecWhs.join('、')}已回收；本仓及${otherUnrecWhs.join('、')}未回收`; g.whTone = 'pill-orange';
      } else if (otherUnrecWhs.length > 0) {
        g.whHint = `当日该车间全部仓库均未回收（${unrecWhs.join('、')}）`; g.whTone = 'pill-red';
      } else {
        g.whHint = `当日该车间仅此仓（未回收）`; g.whTone = 'pill-red';
      }
    });
    return list;
  }

  function getOffTableUnrecItems() {
    ensureOffTableMeta();
    const { docCol, codeCol, dateCol, deptCol, nameCol, qtyCol, unitCol, delivCol, recCol } = state.offTableMeta;
    if (!state.offTableRows.length || recCol < 0) return [];
    const out = [];
    state.offTableRows.forEach((row, idx) => {
      if (delivCol >= 0 && U.cleanStr(row[delivCol]) && U.cleanStr(row[delivCol]) !== '是') return;
      const nText = U.cleanStr(row[recCol]);
      if (nText === '是') return;
      const rDoc = docCol >= 0 ? U.cleanStr(row[docCol]).toUpperCase() : '';
      const rowKey = rDoc || `ROW_${idx}`;
      const dept = deptCol >= 0 ? U.cleanStr(row[deptCol]) : '';
      const name = nameCol >= 0 ? U.cleanStr(row[nameCol]) : '';
      const code = codeCol >= 0 ? U.cleanStr(row[codeCol]) : '';
      const date = dateCol >= 0 ? U.cleanStr(row[dateCol]) : '';
      const qty = qtyCol >= 0 ? U.cleanStr(row[qtyCol]) : '';
      const unit = unitCol >= 0 ? U.cleanStr(row[unitCol]) : '';

      // 收集本行所有其余非空关键列作为完整摘要，确保卡片永远清清楚楚不会空白
      const skipIdx = new Set([recCol, dateCol, codeCol, deptCol, nameCol, docCol, delivCol].filter(i => i >= 0));
      const extras = [];
      row.forEach((cell, cIdx) => {
        if (skipIdx.has(cIdx)) return;
        const v = U.cleanStr(cell);
        if (!v || v === '是' || v === '否') return;
        const hdr = state.offTableHeaders[cIdx] || '';
        extras.push(hdr && !/^列\d+$/.test(hdr) ? `${hdr}:${v}` : v);
      });

      const qtySuffix = qty ? `（${qty}${unit}）` : '';
      const materialLine = name
        ? `${name}${qtySuffix}${extras.length ? ` ｜ ${extras.slice(0, 4).join(' · ')}` : ''}`
        : extras.join(' · ');

      out.push({
        idx,
        rowKey,
        doc: rDoc,
        date,
        dept,
        code,
        name: materialLine,
        existingText: nText,
        isFilled: !!(U.cleanStr(state.offReasons[rowKey]) || nText)
      });
    });
    return out;
  }

  let photoGalleryFilter = 'all'; // 'all' | 'matched' | 'unmatched' | 'problem'

  /** 根据输入的尾号/完整单号就地核销填「是」（无需翻回顶部快填栏） */
  function quickMarkByTailInput(rawVal, removeOcrKey = '') {
    const clean = normalizeDocKey(rawVal);
    if (!clean || clean.length < 3) {
      U.toast('请至少输入单号后 3~6 位数字（如 5659）', 'warn');
      return false;
    }
    const pool = [];
    const collect = (rowList) => {
      const seen = new Set();
      for (const r of (rowList || [])) {
        const d = normalizeDocKey(r[1]);
        if (!d || seen.has(d)) continue;
        seen.add(d);
        pool.push({ doc: d, dept: U.cleanStr(r[5]), wh: U.cleanStr(r[3]), rec: isRecYesVal(r[13]) });
      }
    };
    if (state.activeTab === 'ost') collect(state.ostRows);
    else { collect(state.rows); collect(state.ostRows); }

    const unrecPool = pool.filter(x => !x.rec);
    let hits = unrecPool.filter(x => x.doc === clean || x.doc.endsWith(clean));
    if (!hits.length) hits = unrecPool.filter(x => x.doc.includes(clean));
    if (!hits.length) {
      const anyHit = pool.find(x => x.doc === clean || x.doc.endsWith(clean));
      if (anyHit && anyHit.rec) {
        if (removeOcrKey && normalizeDocKey(removeOcrKey) !== anyHit.doc) {
          state.recoveredSet.delete(removeOcrKey);
          state.recoveredSet.delete(normalizeDocKey(removeOcrKey));
          applyYellowAndReasons(); persistState(); refreshIfVisible();
        }
        U.toast(`ℹ️ ${anyHit.doc} 已是「是」`, 'info');
        return true;
      }
      U.toast(`未找到尾号含「${clean}」的未回收单据`, 'warn');
      return false;
    }
    if (hits.length > 1) {
      U.toast(`尾号「${clean}」命中 ${hits.length} 张单（${hits.slice(0, 3).map(h => h.doc.slice(-6)).join(' / ')}），请多输 1~2 位`, 'warn');
      return false;
    }
    const target = hits[0].doc;
    state.recoveredSet.add(target);
    if (removeOcrKey && normalizeDocKey(removeOcrKey) !== target) {
      const prevImg = getDocPreview(removeOcrKey, '');
      if (prevImg && !docPreviewCache.has(target)) setDocPreview(target, prevImg);
      state.recoveredSet.delete(removeOcrKey);
      state.recoveredSet.delete(normalizeDocKey(removeOcrKey));
    }
    if (/^CK\d{10,22}$/.test(target)) recordOstSlip({ doc: target, pageLabel: '看图就地核销' });
    state.manualConfirmList = state.manualConfirmList.filter(it => !it.candidates.some(c => c.doc === target));
    applyYellowAndReasons();
    persistState();
    refreshIfVisible();
    U.toast(`✅ 已就地整单填「是」：${target}（${hits[0].dept || ''}·${hits[0].wh || ''}）`, 'success');
    return true;
  }

  function formatDateCn(d) {
    const f = U.formatDate(d);
    const m = String(f || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    return m ? `${m[1]}年${Number(m[2])}月${Number(m[3])}日` : U.cleanStr(d);
  }

  /** 将不在帐扫描/登记记录按标准 10 列模板展开输出 */
  function offSlipTo10ColRows(list) {
    const out = [];
    for (const o of (list || [])) {
      const dtCn = formatDateCn(o.date || '');
      const deptStr = U.cleanStr(o.dept);
      const delivStr = U.cleanStr(o.deliv || '');
      if (Array.isArray(o.items) && o.items.length > 0) {
        for (const it of o.items) {
          out.push([
            dtCn,
            U.cleanStr(it.code),
            U.cleanStr(it.name),
            U.cleanStr(it.idName || ''),
            U.cleanStr(it.spec || ''),
            U.cleanStr(it.unit || ''),
            it.qty !== undefined && it.qty !== '' ? it.qty : '',
            deptStr,
            delivStr,
            '是'
          ]);
        }
      } else {
        out.push([
          dtCn,
          (o.codes || []).join(', '),
          U.cleanStr(o.note || ''),
          '',
          U.cleanStr(o.spec || ''),
          U.cleanStr(o.unit || ''),
          o.qty !== undefined && o.qty !== '' ? o.qty : '',
          deptStr,
          delivStr,
          '是'
        ]);
      }
    }
    return out;
  }

  /** 不在帐照片卡片内联关键词就地核销（输编码/名称/部门回车直接把 J 列填「是」） */
  function quickMarkOffByKeyword(rawKw) {
    const kw = U.cleanStr(rawKw).toUpperCase();
    if (!kw || kw.length < 2) {
      U.toast('请输入物资编码、名称或领用部门关键词（至少2字）', 'warn');
      return false;
    }
    ensureOffTableMeta();
    const { codeCol, nameCol, deptCol, recCol } = state.offTableMeta;
    if (!state.offTableRows.length || recCol < 0) {
      U.toast('请先导入不在帐台账表', 'warn');
      return false;
    }
    const hits = [];
    state.offTableRows.forEach((r, idx) => {
      if (isRecYesVal(r[recCol])) return;
      const hay = [
        codeCol >= 0 ? r[codeCol] : '',
        nameCol >= 0 ? r[nameCol] : '',
        deptCol >= 0 ? r[deptCol] : ''
      ].map(v => U.cleanStr(v).toUpperCase()).join(' ');
      if (hay.includes(kw)) hits.push(idx);
    });
    if (!hits.length) {
      U.toast(`不在帐未回收行中未找到「${rawKw}」`, 'warn');
      return false;
    }
    if (hits.length > 5) {
      U.toast(`命中 ${hits.length} 行，请输入更精准的编码或品名`, 'warn');
      return false;
    }
    hits.forEach(idx => { state.offManualRecRows[idx] = true; });
    applyYellowAndReasons();
    persistState();
    refreshIfVisible();
    U.toast(`✅ 已将不在帐表 ${hits.length} 行「黄单是否回收」填为「是」`, 'success');
    return true;
  }

  /** 云端 AI 按 10 列模板精扫不在帐照片（提取 领用日期/物资编码/名称/规格型号/单位/数量/领用部门 并自动回填 J 列「是」） */
  async function runAiRescanOffLedgerPhotos() {
    if (state.scanning) return U.toast('后台正在扫描中，请稍候完成', 'warn');
    const targets = (state.offLedgerList || []).filter(o => {
      const c = getDocPreview(o.pageLabel, o.doc);
      return !!(c && (c.fullUrl || c.thumbUrl));
    });
    if (!targets.length) return U.toast('当前没有可识别原图的不在帐照片', 'info');

    state.scanning = true;
    const releaseBgKeepAlive = typeof U.acquireBgKeepAlive === 'function' ? U.acquireBgKeepAlive('yellow_ai') : () => {};
    let done = 0;
    let okCnt = 0;
    let aborted = '';
    setGlobalBgPill(`✨ AI识别不在帐照片 0/${targets.length}`, true, false);
    refreshIfVisible();

    const sleepMs = ms => (typeof U.bgSleep === 'function' ? U.bgSleep(ms) : new Promise(r => setTimeout(r, ms)));
    let idx = 0;
    const worker = async () => {
      while (idx < targets.length && !aborted) {
        const o = targets[idx++];
        const cache = getDocPreview(o.pageLabel, o.doc);
        const imgUrl = cache && (cache.fullUrl || cache.thumbUrl);
        if (!imgUrl) { done++; continue; }
        let aiData = null;
        for (let attempt = 0; attempt < 3; attempt++) {
          try {
            const resp = await fetch('/api/ocr-shot', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                imageBase64: imgUrl,
                mimeType: 'image/jpeg',
                module: companyMode,
                mode: 'slip'
              })
            });
            const j = await resp.json().catch(() => null);
            if (resp.ok && j && j.ok) { aiData = j.data || {}; break; }
            if (j && j.configured === false) { aborted = '未配置云端 AI Key'; break; }
            const errTxt = (j && j.error) ? String(j.error) : `HTTP ${resp.status}`;
            const retryable = resp.status === 429 || resp.status >= 500 || !!(j && j.retryable) || /429|500|502|503|504|timeout|RESOURCE_EXHAUSTED|暂不可用/i.test(errTxt);
            if (retryable && attempt < 2) { await sleepMs(attempt === 0 ? 1200 : 2800); continue; }
            break;
          } catch (_) {
            if (attempt < 2) { await sleepMs(1500); continue; }
          }
        }
        if (aborted) break;
        if (aiData) {
          const d = aiData;
          const meta = d.meta || {};
          const rows = Array.isArray(d.rows) ? d.rows : [];
          if (meta.date) o.date = meta.date;
          const deptParts = [meta.dept, meta.person].filter(Boolean);
          if (deptParts.length) o.dept = deptParts.join(' ');
          const codes = [];
          const names = [];
          const specs = [];
          const items = [];
          for (const r of rows) {
            const c = U.formatCode(String(r.code || '').replace(/^'+/, ''));
            if (c) codes.push(c.toUpperCase());
            if (r.name) names.push(r.name);
            if (r.spec) specs.push(r.spec);
            items.push({
              code: c,
              name: U.cleanStr(r.name),
              idName: '',
              spec: U.cleanStr(r.spec),
              unit: U.cleanStr(r.unit),
              qty: U.cleanStr(r.qty)
            });
          }
          if (codes.length) o.codes = Array.from(new Set(codes));
          if (items.length) o.items = items;
          if (names.length) o.note = names.slice(0, 4).join('、');
          if (specs.length) o.spec = specs.slice(0, 3).join(' / ');
          o.rawText = [o.dept, meta.remark || '', ...codes, ...names, ...specs].filter(Boolean).join(' ');
          if (codes.length || names.length || deptParts.length) okCnt++;
        }
        done++;
        setGlobalBgPill(`✨ AI识别不在帐照片 ${done}/${targets.length}`, true, false);
      }
    };

    try {
      await Promise.all(Array.from({ length: Math.min(3, targets.length) }, () => worker()));
      applyYellowAndReasons();
      persistState();
      const matchedTotal = state.offLedgerList.reduce((acc, x) => acc + (Number(x._matchedCount || 0) > 0 ? 1 : 0), 0);
      setGlobalBgPill(`✅ 不在帐AI识别完成 · 命中${matchedTotal}张`, true, true);
      setTimeout(() => { if (!state.scanning) setGlobalBgPill('', false); }, 10000);
      U.toast(aborted ? `AI 识别未启用：${aborted}` : `✨ 已按 10 列模板识别 ${okCnt}/${targets.length} 张不在帐照片，自动核上 ${matchedTotal} 张！`, aborted ? 'warn' : 'success');
    } finally {
      state.scanning = false;
      try { releaseBgKeepAlive(); } catch (_) {}
      refreshIfVisible();
    }
  }

  function showImageModal(title, imgUrl, galleryList = null, startIdx = 0) {
    const old = document.getElementById('y-img-modal');
    if (old) old.remove();
    const list = Array.isArray(galleryList) && galleryList.length
      ? galleryList
      : [{ title, imgUrl }];
    let idx = Math.max(0, Math.min(startIdx || 0, list.length - 1));
    const wrap = document.createElement('div');
    wrap.id = 'y-img-modal';
    wrap.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.82);z-index:10050;display:flex;align-items:center;justify-content:center;padding:16px;';
    wrap.innerHTML = `
      <div style="background:#fff;border-radius:12px;max-width:94vw;max-height:94vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 20px 50px rgba(0,0,0,.4);">
        <div style="padding:10px 14px;background:#0f172a;color:#fff;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <b id="y-img-title"></b>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <input id="y-img-quick-tail" type="text" placeholder="输单号后4位回车填「是」" style="width:175px;height:28px;padding:0 8px;border-radius:6px;border:1px solid #475569;background:#1e293b;color:#fff;font-size:12px;" />
            <button id="y-img-quick-ok" class="btn-sm" style="background:#16a34a;color:#fff;border-color:#15803d;font-weight:700;">✔ 填是</button>
            ${list.length > 1 ? `
              <button id="y-img-prev" class="btn-sm" style="background:#1e293b;color:#fff;border-color:#475569;">⬅ 上一张</button>
              <span id="y-img-counter" style="font-size:12px;color:#cbd5e1;"></span>
              <button id="y-img-next" class="btn-sm" style="background:#1e293b;color:#fff;border-color:#475569;">下一张 ➡</button>
            ` : ''}
            <button id="y-img-close" class="btn-sm" style="background:#334155;color:#fff;border-color:#475569;">✕ 关闭 (ESC)</button>
          </div>
        </div>
        <div style="overflow:auto;padding:12px;background:#f8fafc;text-align:center;">
          <img id="y-img-el" src="" style="max-width:100%;max-height:80vh;border-radius:6px;border:1px solid #cbd5e1;" />
        </div>
      </div>
    `;
    const renderImg = () => {
      const cur = list[idx];
      wrap.querySelector('#y-img-title').textContent = '🖼️ ' + (cur.title || '照片原图');
      wrap.querySelector('#y-img-el').src = cur.imgUrl || '';
      const ctr = wrap.querySelector('#y-img-counter');
      if (ctr) ctr.textContent = `${idx + 1} / ${list.length}`;
      const pBtn = wrap.querySelector('#y-img-prev');
      const nBtn = wrap.querySelector('#y-img-next');
      if (pBtn) pBtn.disabled = idx <= 0;
      if (nBtn) nBtn.disabled = idx >= list.length - 1;
    };
    const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); };
    const tailInp = wrap.querySelector('#y-img-quick-tail');
    const doQuickMark = () => {
      const cur = list[idx] || {};
      const ocrKey = (String(cur.title || '').match(/(?:CCHF|CCKP|CK)\d{10,22}/i) || [''])[0];
      if (quickMarkByTailInput(tailInp.value, ocrKey)) {
        tailInp.value = '';
        if (idx < list.length - 1) { idx++; renderImg(); }
      }
    };
    wrap.querySelector('#y-img-quick-ok').onclick = doQuickMark;
    tailInp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); doQuickMark(); }
    });
    const onKey = e => {
      if (e.key === 'Escape') close();
      else if (document.activeElement === tailInp) return;
      else if (e.key === 'ArrowLeft' && idx > 0) { idx--; renderImg(); }
      else if (e.key === 'ArrowRight' && idx < list.length - 1) { idx++; renderImg(); }
    };
    wrap.onclick = e => { if (e.target === wrap) close(); };
    wrap.querySelector('#y-img-close').onclick = close;
    const pBtn = wrap.querySelector('#y-img-prev');
    const nBtn = wrap.querySelector('#y-img-next');
    if (pBtn) pBtn.onclick = () => { if (idx > 0) { idx--; renderImg(); } };
    if (nBtn) nBtn.onclick = () => { if (idx < list.length - 1) { idx++; renderImg(); } };
    renderImg();
    document.addEventListener('keydown', onKey);
    document.body.appendChild(wrap);
  }

  // 未识别页看图补录工作台（替代原生 prompt 弹窗，边放大看原图边录单号/尾号实时联想）
  function openUnrecAssignModal(startId, root) {
    const old = document.getElementById('y-unrec-assign-modal');
    if (old) old.remove();
    if (!state.unrecognizedPages.length) return;
    let idx = Math.max(0, state.unrecognizedPages.findIndex(u => u.id === startId));
    let scale = 1;
    let tx = 0;
    let ty = 0;
    let rot = 0;
    let dragging = false;
    let dragX = 0;
    let dragY = 0;
    let dragTx = 0;
    let dragTy = 0;

    const wrap = document.createElement('div');
    wrap.id = 'y-unrec-assign-modal';
    wrap.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.86);z-index:10050;display:flex;align-items:center;justify-content:center;padding:12px;';
    wrap.innerHTML = `
      <div style="background:#0f172a;border:1px solid #334155;border-radius:12px;width:96vw;height:92vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(0,0,0,.55);">
        <div style="padding:8px 12px;background:#0f172a;color:#fff;border-bottom:1px solid #334155;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <b id="y-ua-title" style="font-size:13px;color:#f8fafc;max-width:240px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"></b>
          <span id="y-ua-counter" style="font-size:12px;color:#94a3b8;white-space:nowrap;"></span>
          <input id="y-ua-inp" type="text" autocomplete="off" spellcheck="false" placeholder="单号 / 后5位" style="flex:1;min-width:170px;max-width:300px;height:32px;padding:0 10px;border-radius:6px;border:1px solid #60a5fa;background:#1e293b;color:#fff;font-size:13px;font-family:monospace;" />
          <button type="button" id="y-ua-submit" class="btn-sm" style="height:32px;background:#16a34a;color:#fff;border-color:#15803d;font-weight:700;">✔ 录入</button>
          <button type="button" id="y-ua-off" class="btn-sm" style="height:32px;background:#6d28d9;color:#fff;border-color:#5b21b6;font-weight:700;">📦 归不在帐</button>
          <div style="display:flex;gap:4px;align-items:center;margin-left:auto;">
            <button type="button" id="y-ua-zoom-out" class="btn-sm" style="background:#1e293b;color:#fff;border-color:#475569;min-width:30px;">－</button>
            <span id="y-ua-zoom-lbl" style="font-size:12px;color:#cbd5e1;min-width:42px;text-align:center;">100%</span>
            <button type="button" id="y-ua-zoom-in" class="btn-sm" style="background:#1e293b;color:#fff;border-color:#475569;min-width:30px;">＋</button>
            <button type="button" id="y-ua-zoom-reset" class="btn-sm" style="background:#1e293b;color:#fff;border-color:#475569;">适应</button>
            <button type="button" id="y-ua-rotate" class="btn-sm" style="background:#1e293b;color:#fff;border-color:#475569;">↻</button>
            <button type="button" id="y-ua-prev" class="btn-sm" style="background:#1e293b;color:#fff;border-color:#475569;">⬅</button>
            <button type="button" id="y-ua-next" class="btn-sm" style="background:#1e293b;color:#fff;border-color:#475569;">➡</button>
            <button type="button" id="y-ua-close" class="btn-sm" style="background:#334155;color:#fff;border-color:#475569;">✕ ESC</button>
          </div>
        </div>
        <div id="y-ua-cands" style="display:none;padding:6px 12px;background:#1e293b;border-bottom:1px solid #334155;gap:6px;flex-wrap:wrap;align-items:center;"></div>
        <div id="y-ua-stage" style="flex:1;position:relative;overflow:hidden;background:#020617;display:flex;align-items:center;justify-content:center;cursor:grab;user-select:none;touch-action:none;">
          <img id="y-ua-img" src="" draggable="false" style="max-width:100%;max-height:100%;object-fit:contain;transform-origin:center center;transition:transform 0.06s linear;border-radius:4px;background:#fff;" />
          <div id="y-ua-noimg" style="display:none;max-width:560px;padding:18px 22px;border-radius:10px;background:#1e293b;color:#cbd5e1;font-size:13px;line-height:1.7;user-select:text;"></div>
        </div>
        <div id="y-ua-snip" style="display:none;padding:5px 12px;background:#0f172a;border-top:1px solid #1e293b;color:#94a3b8;font-size:11.5px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;user-select:text;"></div>
      </div>
    `;

    const titleEl = wrap.querySelector('#y-ua-title');
    const ctrEl = wrap.querySelector('#y-ua-counter');
    const inp = wrap.querySelector('#y-ua-inp');
    const candsEl = wrap.querySelector('#y-ua-cands');
    const stageEl = wrap.querySelector('#y-ua-stage');
    const imgEl = wrap.querySelector('#y-ua-img');
    const noImgEl = wrap.querySelector('#y-ua-noimg');
    const snipEl = wrap.querySelector('#y-ua-snip');
    const zoomLbl = wrap.querySelector('#y-ua-zoom-lbl');
    const prevBtn = wrap.querySelector('#y-ua-prev');
    const nextBtn = wrap.querySelector('#y-ua-next');

    const applyTransform = () => {
      imgEl.style.transform = `translate(${tx}px, ${ty}px) scale(${scale}) rotate(${rot}deg)`;
      zoomLbl.textContent = `${Math.round(scale * 100)}%`;
      stageEl.style.cursor = dragging ? 'grabbing' : (scale > 1.01 ? 'grab' : 'zoom-in');
    };

    const resetView = () => {
      scale = 1;
      tx = 0;
      ty = 0;
      rot = 0;
      applyTransform();
    };

    const findCandidates = (raw) => {
      const kw = String(raw || '').trim().toUpperCase().replace(/[^A-Z0-9-]/g, '');
      if (!kw || kw.length < 3) return [];
      const out = [];
      const seen = new Set();
      const scan = (rowList, tag) => {
        const docMap = new Map();
        (rowList || []).forEach(r => {
          const doc = normalizeDocKey(r[1]);
          if (!doc || !doc.includes(kw)) return;
          if (!docMap.has(doc)) {
            docMap.set(doc, {
              tag,
              doc,
              date: U.cleanStr(r[2]),
              dept: U.cleanStr(r[5]),
              isRec: state.recoveredSet.has(doc) || isRecYesVal(r[13]),
              items: []
            });
          }
          const rec = docMap.get(doc);
          if (rec.items.length < 2 && r[7]) rec.items.push(U.cleanStr(r[7]));
        });
        docMap.forEach(v => {
          if (seen.has(v.doc)) return;
          seen.add(v.doc);
          out.push(v);
        });
      };
      scan(state.rows, 'HJF');
      scan(state.ostRows, 'OST');
      // 尾号精确命中优先排在前面
      out.sort((a, b) => Number(b.doc.endsWith(kw)) - Number(a.doc.endsWith(kw)));
      return out.slice(0, 8);
    };

    const getCur = () => state.unrecognizedPages[idx] || null;

    const close = () => {
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('pointermove', onPointerMove);
      window.removeEventListener('pointerup', onPointerUp);
      wrap.remove();
    };

    const commitItem = (item, fulls, borrows) => {
      const prevImg = getUnrecPreview(item.id, item.pageLabel);
      const imgEntry = prevImg ? { thumbUrl: prevImg.thumbUrl, fullUrl: prevImg.fullUrl || prevImg.thumbUrl, pageLabel: item.pageLabel } : null;
      fulls.forEach(d => {
        state.recoveredSet.add(d);
        if (/^CK\d{10,22}$/.test(d)) recordOstSlip({ doc: d, date: item.dateHint, pageLabel: item.pageLabel });
        if (imgEntry) setDocPreview(d, imgEntry);
      });
      borrows.forEach(b => {
        recordOffLedgerSlip({ doc: b, date: item.dateHint, pageLabel: item.pageLabel, source: 'manual' });
        if (imgEntry) setDocPreview(b, imgEntry);
      });
      if (imgEntry && item.pageLabel) setDocPreview(item.pageLabel, imgEntry);
      state.unrecognizedPages = state.unrecognizedPages.filter(u => u.id !== item.id);
      unrecPreviewCache.delete(item.id);
      deleteImgCacheFromIdb('unrec', item.id);
      applyYellowAndReasons();
      persistState();
      renderModule(root);
      const labels = [...fulls, ...borrows].join('、');
      U.toast(`✅ 已录入 ${labels}`, 'success');
      if (!state.unrecognizedPages.length) {
        close();
        return;
      }
      if (idx >= state.unrecognizedPages.length) idx = state.unrecognizedPages.length - 1;
      renderCur();
    };

    const renderCands = () => {
      const hits = findCandidates(inp.value);
      if (!hits.length) {
        candsEl.style.display = 'none';
        candsEl.innerHTML = '';
        return;
      }
      candsEl.style.display = 'flex';
      candsEl.innerHTML = hits.map(h => `
        <button type="button" class="btn-sm y-ua-cand" data-doc="${U.escHtml(h.doc)}" style="background:${h.isRec ? '#14532d' : '#0f172a'};color:#f8fafc;border-color:${h.isRec ? '#22c55e' : '#60a5fa'};font-family:monospace;font-size:11.5px;padding:3px 8px;">
          [${U.escHtml(h.tag)}] ${U.escHtml(h.doc)} · ${U.escHtml(h.dept || '-')}${h.date ? ` · ${U.escHtml(h.date.slice(5))}` : ''}${h.items.length ? ` · ${U.escHtml(h.items.join('/'))}` : ''}${h.isRec ? ' ✓' : ''}
        </button>
      `).join('');
      candsEl.querySelectorAll('.y-ua-cand').forEach(btn => {
        btn.onclick = () => {
          const item = getCur();
          if (!item) return;
          commitItem(item, [btn.dataset.doc], []);
        };
      });
    };

    const renderCur = () => {
      const item = getCur();
      if (!item) return close();
      titleEl.textContent = item.pageLabel || '未识别页';
      titleEl.title = item.pageLabel || '';
      ctrEl.textContent = `${idx + 1} / ${state.unrecognizedPages.length}`;
      prevBtn.disabled = idx <= 0;
      nextBtn.disabled = idx >= state.unrecognizedPages.length - 1;
      const cache = getUnrecPreview(item.id, item.pageLabel);
      const url = cache ? (cache.fullUrl || cache.thumbUrl) : '';
      if (url) {
        imgEl.src = url;
        imgEl.style.display = 'block';
        noImgEl.style.display = 'none';
      } else {
        imgEl.src = '';
        imgEl.style.display = 'none';
        noImgEl.style.display = 'block';
        noImgEl.textContent = item.snippet || '无缓存图片';
      }
      if (item.snippet) {
        snipEl.style.display = 'block';
        snipEl.textContent = item.snippet;
      } else {
        snipEl.style.display = 'none';
      }
      inp.value = '';
      candsEl.style.display = 'none';
      candsEl.innerHTML = '';
      resetView();
      setTimeout(() => { try { inp.focus(); } catch (_) {} }, 20);
    };

    const submitInput = () => {
      const item = getCur();
      if (!item) return;
      const clean = String(inp.value || '').trim().toUpperCase();
      if (!clean) return inp.focus();
      const fulls = extractFullDocsFromText(clean);
      const borrows = extractCkBorrowDocs(clean);
      if (fulls.length || borrows.length) {
        commitItem(item, fulls, borrows);
        return;
      }
      const hits = findCandidates(clean);
      if (hits.length === 1) {
        commitItem(item, [hits[0].doc], []);
        return;
      }
      if (hits.length > 1) {
        renderCands();
        U.toast(`匹配到 ${hits.length} 张单据，请点击上方对应单号`, 'warn');
        return;
      }
      state.tailSearch = clean;
      close();
      renderModule(root);
      U.toast(`未找到 "${clean}"，已转入尾号搜索`, 'warn');
    };

    const moveToOff = () => {
      const item = getCur();
      if (!item) return;
      const prevImg = getUnrecPreview(item.id, item.pageLabel);
      if (prevImg && item.pageLabel) {
        setDocPreview(item.pageLabel, { thumbUrl: prevImg.thumbUrl, fullUrl: prevImg.fullUrl || prevImg.thumbUrl, pageLabel: item.pageLabel });
      }
      recordOffLedgerSlip({ doc: '', date: item.dateHint || state.pdfDateInfo?.start || '', dept: '不在帐(人工归类)', codes: [], pageLabel: item.pageLabel, note: item.snippet?.slice(0, 40) || '', source: 'manual' });
      state.unrecognizedPages = state.unrecognizedPages.filter(u => u.id !== item.id);
      unrecPreviewCache.delete(item.id);
      deleteImgCacheFromIdb('unrec', item.id);
      applyYellowAndReasons();
      persistState();
      renderModule(root);
      U.toast('已归入不在帐', 'success');
      if (!state.unrecognizedPages.length) {
        close();
        return;
      }
      if (idx >= state.unrecognizedPages.length) idx = state.unrecognizedPages.length - 1;
      renderCur();
    };

    const onPointerMove = e => {
      if (!dragging) return;
      tx = dragTx + (e.clientX - dragX);
      ty = dragTy + (e.clientY - dragY);
      applyTransform();
    };
    const onPointerUp = () => {
      if (!dragging) return;
      dragging = false;
      applyTransform();
    };
    stageEl.addEventListener('pointerdown', e => {
      if (e.target !== imgEl && e.target !== stageEl) return;
      dragging = true;
      dragX = e.clientX;
      dragY = e.clientY;
      dragTx = tx;
      dragTy = ty;
      applyTransform();
    });
    stageEl.addEventListener('wheel', e => {
      e.preventDefault();
      const delta = e.deltaY < 0 ? 0.25 : -0.25;
      scale = Math.max(0.5, Math.min(5, Number((scale + delta).toFixed(2))));
      if (scale <= 1) { tx = 0; ty = 0; }
      applyTransform();
    }, { passive: false });
    imgEl.addEventListener('dblclick', () => {
      if (scale > 1.2) { scale = 1; tx = 0; ty = 0; }
      else { scale = 2.2; }
      applyTransform();
    });

    wrap.querySelector('#y-ua-zoom-in').onclick = () => { scale = Math.min(5, Number((scale + 0.35).toFixed(2))); applyTransform(); };
    wrap.querySelector('#y-ua-zoom-out').onclick = () => { scale = Math.max(0.5, Number((scale - 0.35).toFixed(2))); if (scale <= 1) { tx = 0; ty = 0; } applyTransform(); };
    wrap.querySelector('#y-ua-zoom-reset').onclick = resetView;
    wrap.querySelector('#y-ua-rotate').onclick = () => { rot = (rot + 90) % 360; applyTransform(); };
    wrap.querySelector('#y-ua-submit').onclick = submitInput;
    wrap.querySelector('#y-ua-off').onclick = moveToOff;
    wrap.querySelector('#y-ua-close').onclick = close;
    prevBtn.onclick = () => { if (idx > 0) { idx--; renderCur(); } };
    nextBtn.onclick = () => { if (idx < state.unrecognizedPages.length - 1) { idx++; renderCur(); } };

    inp.addEventListener('input', renderCands);
    inp.addEventListener('keydown', e => {
      if (e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); submitInput(); }
      else if (e.key === 'ArrowLeft' && e.altKey && idx > 0) { e.preventDefault(); idx--; renderCur(); }
      else if (e.key === 'ArrowRight' && e.altKey && idx < state.unrecognizedPages.length - 1) { e.preventDefault(); idx++; renderCur(); }
    });
    const onKey = e => {
      if (e.key === 'Escape') close();
      else if (document.activeElement === inp && inp.value) return;
      else if (e.key === 'ArrowLeft' && idx > 0) { idx--; renderCur(); }
      else if (e.key === 'ArrowRight' && idx < state.unrecognizedPages.length - 1) { idx++; renderCur(); }
    };
    wrap.onclick = e => { if (e.target === wrap) close(); };

    window.addEventListener('pointermove', onPointerMove);
    window.addEventListener('pointerup', onPointerUp);
    document.addEventListener('keydown', onKey);
    document.body.appendChild(wrap);
    renderCur();
  }

  function renderUnrecBoxHtml(titleLabel, unrecGroups, activeRows) {
    const blankGroups = unrecGroups.filter(g => !g.isFilled);
    const filledCount = unrecGroups.length - blankGroups.length;
    const visibleGroups = state.showFilledUnrec ? unrecGroups : blankGroups;
    if (!visibleGroups.length && !filledCount) return '';

    return `
      <div class="unrec-box">
        <div class="panel-title" style="margin-bottom:4px;">
          <span>⚠️ ${titleLabel}未回收快填栏：当前 <b>${blankGroups.length}</b> 张空白待填${filledCount > 0 ? `（已自动隐藏原表已有文字的 ${filledCount} 张）` : ''}</span>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            ${filledCount > 0 ? `<button class="btn-sm" id="y-toggle-filled-unrec">${state.showFilledUnrec ? '🙈 隐藏已有文字' : `👁️ 查看已有文字 (${filledCount}张)`}</button>` : ''}
            <span class="pill pill-orange">剩余 ${blankGroups.length} 张待填</span>
          </div>
        </div>
        ${visibleGroups.length > 0 ? `
        <div class="unrec-list" data-scroll-id="unrec-list">
          ${visibleGroups.map((g, idx) => {
            const curVal = state.unrecReasons[g.doc] ?? (activeRows[g.rowIndices[0] - 1][13] || '');
            const rowSpan = g.rowIndices.length === 1
              ? `第 ${g.rowIndices[0]} 行`
              : `第 ${g.rowIndices[0]}~${g.rowIndices[g.rowIndices.length - 1]} 行（共 ${g.rowIndices.length} 行）`;
            return `<div class="unrec-item" data-doc="${g.doc}">
              <div class="unrec-meta">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                  <b style="font-size:13.5px;color:#0f172a;">${idx + 1}. ${U.escHtml(g.dept)}</b>
                  <span class="pill pill-blue">${U.escHtml(g.wh)}</span>
                  ${g.isPickup ? `<span class="pill pill-orange">自取/非配送</span>` : ''}
                  <span class="pill ${g.whTone}">${U.escHtml(g.whHint)}</span>
                  <span style="color:#0f172a;font-size:12px;font-family:monospace;font-weight:700;background:#f1f5f9;padding:1px 6px;border-radius:4px;user-select:all;" title="完整单据号">${U.escHtml(g.doc)}</span>
                  <span style="color:#64748b;font-size:11.5px;">${g.date || ''} · ${rowSpan}</span>
                </div>
                ${(g.rowNotes && g.rowNotes.length) || (g.headerNotes && g.headerNotes.length) ? `
                  <div style="font-size:12px;color:#92400e;background:#fef3c7;border:1px solid #fde68a;border-radius:5px;padding:3px 8px;margin-top:4px;display:flex;flex-wrap:wrap;gap:8px;">
                    ${g.rowNotes && g.rowNotes.length ? `<span><b>📝 行备注：</b>${U.escHtml(g.rowNotes.join(' ｜ '))}</span>` : ''}
                    ${g.headerNotes && g.headerNotes.length ? `<span><b>📌 备注：</b>${U.escHtml(g.headerNotes.join(' ｜ '))}</span>` : ''}
                  </div>
                ` : ''}
                <div style="font-size:12px;color:#1e293b;font-weight:600;margin-top:4px;line-height:1.5;">物品（${g.samples.length}项）：${U.escHtml(g.samples.join('、'))}</div>
              </div>
              <div class="unrec-actions">
                <button class="chip-btn y-mark-rec-btn" data-doc="${g.doc}" style="background:#dcfce7;border-color:#86efac;color:#166534;font-weight:700;">✔ 已回收</button>
                ${QUICK_REASONS.map(r => `<button class="chip-btn" data-doc="${g.doc}" data-reason="${r}">${r}</button>`).join('')}
                <input type="text" class="unrec-input" data-doc="${g.doc}" value="${U.escHtml(curVal)}" placeholder="输入原因，自动填回原表N列..." />
              </div>
            </div>`;
          }).join('')}
        </div>` : `<div style="font-size:12px;color:#166534;padding:6px 2px;">✅ 所有空白未回收配送单均已处理完毕（另有 ${filledCount} 张原表已有文字已自动隐藏）。</div>`}
      </div>
    `;
  }

  const SUB_FMT_LABELS = { hjf: 'HJF 台账', ost: 'OST 台账', off: '不在帐台账' };

  function syncActiveFormatScope() {
    if (WB.activeModId !== 'mod_yellow_slip' || typeof WB.setFormatScope !== 'function') return;
    const rawSub = SUB_FMT_LABELS[state.activeTab] ? state.activeTab : '';
    if (companyMode !== 'hjf') {
      const brand = companyMode === 'ost_vnext' ? 'OST(新)' : companyMode.toUpperCase();
      const sub = rawSub ? `${companyMode}_${rawSub}` : companyMode;
      const label = rawSub === 'hjf' ? `${brand} 台账` : (rawSub ? `${brand}·${SUB_FMT_LABELS[rawSub]}` : `${brand} 黄单`);
      WB.setFormatScope(sub, label);
    } else {
      WB.setFormatScope(rawSub, rawSub ? SUB_FMT_LABELS[rawSub] : '');
    }
  }

  function getSubFmtKey(subKey) {
    const prefix = companyMode === 'hjf' ? '' : `${companyMode}_`;
    return SUB_FMT_LABELS[subKey] ? `mod_yellow_slip::${prefix}${subKey}` : (companyMode === 'hjf' ? 'mod_yellow_slip' : `mod_yellow_slip::${companyMode}`);
  }

  function getSubFmtInfo(subKey) {
    const fmt = WB.Format ? WB.Format.get(getSubFmtKey(subKey)) : null;
    if (!fmt || !fmt.enabled) return { fmt: null, label: '默认' };
    if (Array.isArray(fmt.colStyles) && fmt.colStyles.length >= 2) {
      return { fmt, label: `逐列(${fmt.colStyles.length}列)` };
    }
    return { fmt, label: `${fmt.fontName || '宋体'} ${fmt.fontSize || 11}pt` };
  }

  function applyPanelFontToBox(tblBox, subKey) {
    if (!tblBox) return;
    const { fmt } = getSubFmtInfo(subKey);
    const tbl = tblBox.querySelector('table');
    if (!tbl) return;
    if (fmt && fmt.enabled && fmt.fontName) {
      const ff = `'${fmt.fontName}', 'Microsoft YaHei', sans-serif`;
      const fs = fmt.fontSize ? `${Math.max(11, Math.min(18, Math.round(Number(fmt.fontSize) * 1.15)))}px` : '';
      tbl.style.fontFamily = ff;
      if (fs) tbl.style.fontSize = fs;
    } else {
      tbl.style.fontFamily = '';
      tbl.style.fontSize = '';
    }
  }

  function renderModule(root) {
    syncActiveFormatScope();
    const prevWinY = window.scrollY || 0;
    const prevScrollMap = new Map();
    root.querySelectorAll('[data-scroll-id]').forEach(el => {
      const sid = el.getAttribute('data-scroll-id');
      if (sid) prevScrollMap.set(sid, { top: el.scrollTop || 0, left: el.scrollLeft || 0 });
    });
    const prevUnrecList = root.querySelector('.unrec-list');
    const prevUnrecScroll = prevUnrecList ? prevUnrecList.scrollTop : 0;
    const prevTableWrap = root.querySelector('.table-wrap');
    const prevTableScrollTop = prevTableWrap ? prevTableWrap.scrollTop : 0;
    const prevTableScrollLeft = prevTableWrap ? prevTableWrap.scrollLeft : 0;

    const hjfUnrec = getUnrecoveredGroups(state.rows);
    const hjfBlankCnt = hjfUnrec.filter(g => !g.isFilled).length;
    const hjfRecRows = state.rows.filter(r => r[13] === '是').length;

    const ostUnrec = getUnrecoveredGroups(state.ostRows);
    const ostBlankCnt = ostUnrec.filter(g => !g.isFilled).length;
    const ostRecRows = state.ostRows.filter(r => r[13] === '是').length;
    const ostDocSetInTable = new Set(state.ostRows.map(r => normalizeDocKey(r[1])).filter(Boolean));

    const offUnrecAll = getOffTableUnrecItems();
    const offBlankItems = offUnrecAll.filter(x => !x.isFilled);
    const offFilledCnt = offUnrecAll.length - offBlankItems.length;
    const offRecRows = state.offTableMeta.recCol >= 0
      ? state.offTableRows.filter(r => U.cleanStr(r[state.offTableMeta.recCol]) === '是').length : 0;

    const reviewCount = state.manualConfirmList.length + state.unrecognizedPages.length;
    const hasPdfData = state.scannedPdfNames.length > 0 || state.recoveredSet.size > 0 || state.ostRecoveredList.length > 0 || state.offLedgerList.length > 0 || state.unrecognizedPages.length > 0;
    const hasAnyData = state.rows.length > 0 || state.ostRows.length > 0 || state.offTableRows.length > 0 || hasPdfData;

    // 跨三表快速尾号/单号/编码搜索
    const kw = String(state.tailSearch || '').trim().toUpperCase();
    const quickSearchHits = (() => {
      if (!kw) return [];
      const hits = [];
      const scan16 = (rowList, tag) => {
        const docMap = new Map();
        rowList.forEach(r => {
          const doc = normalizeDocKey(r[1]);
          if (!doc) return;
          if (!docMap.has(doc)) {
            docMap.set(doc, {
              type: '16col', tag, doc, date: U.cleanStr(r[2]), wh: U.cleanStr(r[3]), dept: U.cleanStr(r[5]),
              isRec: state.recoveredSet.has(doc) || isRecYesVal(r[13]), items: [], matched: false
            });
          }
          const rec = docMap.get(doc);
          rec.items.push(`${r[7]}(${r[9]}${r[8]})`);
          if (doc.includes(kw) || U.cleanStr(r[6]).toUpperCase().includes(kw) || U.cleanStr(r[7]).toUpperCase().includes(kw) || rec.dept.toUpperCase().includes(kw)) {
            rec.matched = true;
          }
        });
        docMap.forEach(v => { if (v.matched) hits.push(v); });
      };
      scan16(state.rows, 'HJF');
      scan16(state.ostRows, 'OST');
      if (state.offTableRows.length) {
        const { docCol, codeCol, dateCol, deptCol, nameCol, recCol } = state.offTableMeta;
        state.offTableRows.forEach((r, idx) => {
          const joined = r.map(v => String(v || '').toUpperCase()).join(' ');
          if (joined.includes(kw)) {
            hits.push({
              type: 'off', tag: '不在帐', rowIdx: idx,
              doc: (docCol >= 0 && U.cleanStr(r[docCol])) ? U.cleanStr(r[docCol]) : `第${idx + 1}行(无单号)`,
              date: dateCol >= 0 ? U.cleanStr(r[dateCol]) : '',
              wh: '不在帐',
              dept: deptCol >= 0 ? U.cleanStr(r[deptCol]) : '',
              isRec: recCol >= 0 && U.cleanStr(r[recCol]) === '是',
              items: [codeCol >= 0 ? r[codeCol] : '', nameCol >= 0 ? r[nameCol] : ''].filter(Boolean)
            });
          }
        });
      }
      return hits.slice(0, 8);
    })();

    // 构建当前子页签内容
    let tabBodyHtml = '';
    if (state.activeTab === 'hjf' || state.activeTab === 'ost') {
      const isOst = state.activeTab === 'ost';
      const activeRows = isOst ? state.ostRows : state.rows;
      const unrecGroups = isOst ? ostUnrec : hjfUnrec;
      const label = isOst ? 'OST' : 'HJF';

      const hjfDocDateMap = new Map();
      const hjfDocSetInTable = new Set();
      state.rows.forEach(r => {
        const d = normalizeDocKey(r[1]);
        if (!d) return;
        hjfDocSetInTable.add(d);
        if (!hjfDocDateMap.has(d)) {
          const dt = U.formatDate(r[2]);
          if (dt) hjfDocDateMap.set(d, dt);
        }
      });
      const extractDateFromDocNo = (doc) => {
        const m = String(doc || '').match(/(20\d{2})(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/);
        return m ? `${m[1]}-${m[2]}-${m[3]}` : '';
      };
      const hjfScannedList = isOst ? [] : Array.from(state.recoveredSet)
        .filter(d => !/^CK/i.test(d))
        .map(d => {
          const normD = normalizeDocKey(d);
          const fuzzyTarget = fuzzyResolvedMap.get(normD) || '';
          return {
            doc: d,
            fuzzyTarget,
            date: hjfDocDateMap.get(fuzzyTarget || normD) || extractDateFromDocNo(fuzzyTarget || d) || '',
            hit: hjfDocSetInTable.has(normD) || Boolean(fuzzyTarget && hjfDocSetInTable.has(fuzzyTarget))
          };
        })
        .sort((a, b) => (b.date || '').localeCompare(a.date || '') || a.doc.localeCompare(b.doc));
      const hjfDateCounts = {};
      hjfScannedList.forEach(x => { if (x.date) hjfDateCounts[x.date] = (hjfDateCounts[x.date] || 0) + 1; });
      const hjfDateSummaryHtml = Object.keys(hjfDateCounts).sort().map(dt =>
        `<span style="padding:1px 6px;border-radius:999px;background:#dbeafe;color:#1d4ed8;font-size:11px;font-weight:600;">${dt} (${hjfDateCounts[dt]}单)</span>`
      ).join(' ');

      const unrecGroupByDoc = new Map(unrecGroups.map(g => [g.doc, g]));
      const unrecDocSet = new Set(unrecGroups.filter(g => !g.isFilled).map(g => g.doc));

      const renderUnmatchedPhotoPanel = (panelTitle, items) => {
        if (!items || !items.length) return '';
        const badOstCount = isOst ? items.filter(it => !isLikelyOstErpDoc(it.cacheKey)).length : 0;
        return `
          <div class="panel" style="border-color:#fca5a5;background:#fef2f2;">
            <div class="panel-title" style="margin-bottom:8px;">
              <span style="color:#991b1b;">🔴 ${panelTitle}（${items.length}）</span>
              ${isOst && badOstCount > 0 ? `<button type="button" class="btn-sm" id="y-ost-move-bad-off" style="background:#7c3aed;border-color:#6d28d9;color:#fff;font-weight:700;" title="将非 OST ERP 格式的领用单（如去横杠短号/借用单）一键移入不在帐">🧹 移至不在帐 (${badOstCount})</button>` : ''}
            </div>
            <div data-scroll-id="unmatched-photos" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(235px,1fr));gap:10px;max-height:460px;overflow-y:auto;">
              ${items.map(it => {
                const cache = getDocPreview(it.cacheKey, it.sub);
                const cands = findFuzzyDocCandidates(it.cacheKey, unrecDocSet, 2, false);
                return `<div style="background:#fff;border:1px solid #fecaca;border-radius:8px;padding:8px;display:flex;flex-direction:column;gap:5px;font-size:12px;">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;flex-wrap:wrap;">
                    <b style="color:#7f1d1d;font-family:monospace;">${U.escHtml(it.title)}</b>
                    ${it.date ? `<span style="color:#2563eb;font-size:11px;font-weight:700;">${U.escHtml(it.date)}</span>` : ''}
                  </div>
                  ${it.sub ? `<div style="color:#475569;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${U.escHtml(it.sub)}">${U.escHtml(it.sub)}</div>` : ''}
                  ${cache && cache.thumbUrl
                    ? `<img src="${cache.thumbUrl}" class="y-doc-thumb" data-key="${U.escHtml(it.cacheKey)}" data-fallback="${U.escHtml(it.sub || '')}" data-title="${U.escHtml(it.title + (it.date ? ' · ' + it.date : ''))}" style="width:100%;height:130px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;cursor:zoom-in;" title="点击放大查看照片原图（支持大图内直接输尾号填「是」）" />`
                    : `<div style="height:48px;display:flex;align-items:center;justify-content:center;background:#f8fafc;border-radius:6px;color:#94a3b8;font-size:11px;">重新导入 PDF 可看原图</div>`}
                  ${cache && cache.pageLabel && cache.pageLabel !== it.sub ? `<div style="color:#64748b;font-size:10.5px;">${U.escHtml(cache.pageLabel)}</div>` : ''}
                  ${cands.length > 0 ? `<div style="display:flex;flex-direction:column;gap:3px;margin-top:2px;">
                    ${cands.map(c => {
                      const cg = unrecGroupByDoc.get(c.doc);
                      const hint = cg ? `${cg.dept}·${cg.wh}` : '';
                      return `<button type="button" class="btn-sm y-mark-rec-btn" data-doc="${U.escHtml(c.doc)}" data-remove-ocr="${U.escHtml(it.cacheKey)}" style="background:#dcfce7;border-color:#86efac;color:#166534;font-weight:700;text-align:left;padding:3px 6px;font-size:11px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;" title="点击直接将 ${U.escHtml(c.doc)} 标为已回收(是)">✔ 核销 ...${U.escHtml(c.doc.slice(-6))}${hint ? ' · ' + U.escHtml(hint) : ''}</button>`;
                    }).join('')}
                  </div>` : ''}
                  <div style="display:flex;gap:4px;align-items:center;margin-top:2px;">
                    <input type="text" class="y-photo-tail-inp" data-remove-ocr="${U.escHtml(it.cacheKey)}" placeholder="输单号后4位回车填「是」" style="flex:1;min-width:0;height:26px;padding:0 6px;font-size:11.5px;border:1px solid #cbd5e1;border-radius:5px;" />
                    <button type="button" class="btn-sm y-photo-tail-ok" data-remove-ocr="${U.escHtml(it.cacheKey)}" style="background:#16a34a;border-color:#15803d;color:#fff;padding:2px 7px;font-size:11px;font-weight:700;">✔是</button>
                    ${isOst ? `<button type="button" class="btn-sm y-ost-to-off" data-doc="${U.escHtml(it.cacheKey)}" style="background:#f5f3ff;border-color:#c4b5fd;color:#6d28d9;padding:2px 6px;font-size:11px;font-weight:700;" title="移入「不在帐」单据列表">↪不在帐</button>` : ''}
                  </div>
                </div>`;
              }).join('')}
            </div>
          </div>
        `;
      };

      const hjfUnmatchedItems = (!isOst && state.rows.length > 0)
        ? hjfScannedList.filter(o => !o.hit).map(o => ({ title: o.doc, date: o.date, sub: '', cacheKey: o.doc }))
        : [];
      const ostUnmatchedItems = (isOst && state.ostRows.length > 0)
        ? state.ostRecoveredList.filter(o => {
            const normD = normalizeDocKey(o.doc);
            const ft = fuzzyResolvedMap.get(normD);
            return !ostDocSetInTable.has(normD) && !(ft && ostDocSetInTable.has(ft));
          }).map(o => ({ title: o.doc, date: o.date, sub: o.pageLabel || '', cacheKey: o.doc }))
        : [];

      tabBodyHtml = `
        ${isOst ? `
          <div class="panel" style="border-color:#7dd3fc;background:#f0f9ff;">
            <div class="panel-title" style="margin-bottom:6px;">
              <span style="color:#0369a1;">🟦 OST (CK) 单号（共 <b>${state.ostRecoveredList.length}</b> 单）</span>
              <div style="display:flex;gap:6px;">
                <button class="btn-sm" id="y-copy-ost-docs" ${!state.ostRecoveredList.length ? 'disabled' : ''}>📋 复制全部 CK 单号</button>
                <button class="btn-sm" id="y-clear-ost-docs" ${!state.ostRecoveredList.length ? 'disabled' : ''}>🗑️ 清空</button>
              </div>
            </div>
            ${state.ostRecoveredList.length === 0
              ? `<div style="font-size:12px;color:#64748b;">暂无 OST 单号</div>`
              : `<div data-scroll-id="scanned-docs" style="display:flex;flex-wrap:wrap;gap:6px;max-height:150px;overflow-y:auto;">
                  ${state.ostRecoveredList.map(o => {
                    const normD = normalizeDocKey(o.doc);
                    const ft = fuzzyResolvedMap.get(normD) || '';
                    const hit = ostDocSetInTable.has(normD) || Boolean(ft && ostDocSetInTable.has(ft));
                    const hasImg = Boolean(getDocPreview(o.doc, o.pageLabel));
                    return `<span style="display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:6px;background:#fff;border:1px solid ${hit ? '#86efac' : '#fca5a5'};font-size:12px;">
                      <b style="color:#0c4a6e;">${U.escHtml(o.doc)}</b>
                      ${hit ? `<span style="color:#16a34a;font-weight:700;">✔已填是${ft ? `(${ft.slice(-4)})` : ''}</span>` : (state.ostRows.length ? `<span style="color:#dc2626;font-weight:700;">未核上</span>` : '')}
                      <span style="color:#2563eb;font-size:11px;">${U.escHtml(o.date || '')}</span>
                      ${hasImg ? `<button class="y-doc-thumb" data-key="${U.escHtml(o.doc)}" data-fallback="${U.escHtml(o.pageLabel || '')}" data-title="${U.escHtml(o.doc + (o.date ? ' · ' + o.date : ''))}" style="border:none;background:none;cursor:pointer;padding:0 2px;" title="查看照片">🖼️</button>` : ''}
                      <button class="y-del-ost" data-doc="${U.escHtml(o.doc)}" style="border:none;background:none;color:#94a3b8;cursor:pointer;padding:0 2px;">×</button>
                    </span>`;
                  }).join('')}
                </div>`}
          </div>
          ${renderUnmatchedPhotoPanel('OST 照片未核对上', ostUnmatchedItems)}
        ` : (hjfScannedList.length > 0 ? `
          <div class="panel" style="border-color:#86efac;background:#f0fdf4;">
            <div class="panel-title" style="margin-bottom:6px;">
              <span style="color:#166534;">🟩 HJF 扫出单号（共 <b>${hjfScannedList.length}</b> 单）</span>
              <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
                <button class="btn-sm" id="y-copy-hjf-docs">📋 复制全部单号</button>
              </div>
            </div>
            ${hjfDateSummaryHtml ? `<div style="display:flex;flex-wrap:wrap;gap:5px;margin-bottom:6px;">${hjfDateSummaryHtml}</div>` : ''}
            <div data-scroll-id="scanned-docs" style="display:flex;flex-wrap:wrap;gap:6px;max-height:160px;overflow-y:auto;">
              ${hjfScannedList.map(o => {
                const hasImg = Boolean(getDocPreview(o.doc, ''));
                return `<span style="display:inline-flex;align-items:center;gap:5px;padding:3px 8px;border-radius:6px;background:#fff;border:1px solid ${o.hit ? '#86efac' : (state.rows.length ? '#fca5a5' : '#cbd5e1')};font-size:12px;">
                  <b style="color:#0f172a;">${U.escHtml(o.doc)}</b>
                  ${o.hit ? `<span style="color:#16a34a;font-weight:700;">✔已填是${o.fuzzyTarget ? `(5↔6→${o.fuzzyTarget.slice(-4)})` : ''}</span>` : (state.rows.length ? `<span style="color:#dc2626;font-weight:700;">未核上</span>` : '')}
                  ${o.date ? `<span style="color:#2563eb;font-size:11px;font-weight:600;">${U.escHtml(o.date)}</span>` : ''}
                  ${hasImg ? `<button class="y-doc-thumb" data-key="${U.escHtml(o.doc)}" data-title="${U.escHtml(o.doc + (o.date ? ' · ' + o.date : ''))}" style="border:none;background:none;cursor:pointer;padding:0 2px;" title="查看照片">🖼️</button>` : ''}
                  <button class="y-del-hjf" data-doc="${U.escHtml(o.doc)}" style="border:none;background:none;color:#94a3b8;cursor:pointer;padding:0 2px;">×</button>
                </span>`;
              }).join('')}
            </div>
          </div>
          ${renderUnmatchedPhotoPanel('HJF 照片未核对上', hjfUnmatchedItems)}
        ` : '')}

        ${renderUnrecBoxHtml(label, unrecGroups, activeRows)}

        <div class="panel">
          <div class="toolbar" style="justify-content:space-between;">
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <select id="y-filter">
                <option value="all" ${state.filterMode === 'all' ? 'selected' : ''}>显示：全部行 (${activeRows.length})</option>
                <option value="unrec" ${state.filterMode === 'unrec' ? 'selected' : ''}>仅看：未回收 (M=是 且 N≠是)</option>
                <option value="rec" ${state.filterMode === 'rec' ? 'selected' : ''}>仅看：已回收 (N=是)</option>
                <option value="delivery" ${state.filterMode === 'delivery' ? 'selected' : ''}>仅看：需配送 (M=是)</option>
              </select>
              <input type="date" id="y-date-start" value="${U.escHtml(state.viewDateStart)}" title="起始日期（上传PDF自动从最早日期筛到今日）" style="padding:3px 6px;font-size:12px;" />
              <span style="font-size:12px;color:#64748b;">~</span>
              <input type="date" id="y-date-end" value="${U.escHtml(state.viewDateEnd)}" title="截止日期（默认延伸至今日）" style="padding:3px 6px;font-size:12px;" />
              ${(state.viewDateStart || state.viewDateEnd) ? `<button type="button" class="btn-sm" id="y-date-reset" title="清除日期筛选，显示全部日期">全部日期</button>` : ''}
              <span style="font-size:12px;color:#16a34a;font-weight:600;">已回填「是」：${isOst ? ostRecRows : hjfRecRows} 行</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <button class="btn" id="y-panel-font-btn" style="${getSubFmtInfo(state.activeTab).fmt ? 'background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;font-weight:700;' : ''}" title="仅配置当前【${label}台账】独立字体与格式，不影响另外两张表">🎨 ${label}字体：${U.escHtml(getSubFmtInfo(state.activeTab).label)}</button>
              <button class="btn" id="y-copy-col" ${!activeRows.length ? 'disabled' : ''}>📋 仅复制 ${label} N 列</button>
              <button class="btn btn-success" id="y-copy-all" ${!activeRows.length ? 'disabled' : ''}>📋 复制 ${label} 整表</button>
              <button class="btn" id="y-exp" ${!hasAnyData ? 'disabled' : ''}>💾 导出全部结果 (.xlsx)</button>
            </div>
          </div>
          <div id="y-table-box"></div>
        </div>
      `;
    } else if (state.activeTab === 'off') {
      const visibleOffUnrec = state.showFilledUnrec ? offUnrecAll : offBlankItems;
      const offUnmatchedList = state.offLedgerList.filter(o => Number(o._matchedCount || 0) === 0);

      tabBodyHtml = `
        <div class="panel" style="border-color:#c4b5fd;background:#faf5ff;">
          <div class="panel-title" style="margin-bottom:6px;">
            <span style="color:#5b21b6;">🟪 不在帐黄单（共 <b>${state.offLedgerList.length}</b> 张 · 标准10列模板）</span>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${state.offLedgerList.length > 0 ? `<button class="btn-sm" id="y-off-ai-rescan" ${state.scanning ? 'disabled' : ''} style="background:#7c3aed;border-color:#7c3aed;color:#fff;font-weight:700;" title="调用云端 AI 按10列模板精准识别不在帐照片并自动回填 J 列「是」">✨ AI识别照片 (${state.offLedgerList.length})</button>` : ''}
              <button class="btn-sm" id="y-copy-off" ${!state.offLedgerList.length ? 'disabled' : ''}>📋 复制10列清单</button>
              <button class="btn-sm" id="y-clear-off" ${!state.offLedgerList.length ? 'disabled' : ''}>🗑️ 清空</button>
            </div>
          </div>
          <div class="toolbar" style="margin-bottom:${state.offLedgerList.length ? '8px' : '0'};gap:5px;flex-wrap:wrap;">
            <input type="date" id="y-off-date" value="${U.escHtml(state.pdfDateInfo?.start || '')}" style="width:128px;" title="A列：领用日期" />
            <input type="text" id="y-off-codes" placeholder="B列 物资编码（如 P224/0B21/E010203）" style="width:170px;" />
            <input type="text" id="y-off-doc" placeholder="C列 名称（如 安全绳/PVC电线管）" style="width:155px;" />
            <input type="text" id="y-off-spec" placeholder="E列 规格型号" style="width:115px;" />
            <input type="text" id="y-off-unit" placeholder="F列 单位" style="width:68px;" />
            <input type="text" id="y-off-qty" placeholder="G列 数量" style="width:72px;" />
            <input type="text" id="y-off-dept" placeholder="H列 领用部门（如 后勤服务 Stevaldo）" style="width:175px;" />
            <button class="btn btn-primary" id="y-off-add" style="background:#7c3aed;border-color:#7c3aed;padding:5px 11px;font-size:12px;">✔ 登记并匹配</button>
          </div>
          ${state.offLedgerList.length > 0 ? `
            <div data-scroll-id="off-list" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(235px,1fr));gap:10px;max-height:480px;overflow-y:auto;">
              ${state.offLedgerList.map(o => {
                const hitCnt = Number(o._matchedCount || 0);
                const codeLabel = (o.codes && o.codes.length) ? o.codes.slice(0, 4).join(', ') : '';
                const nameLabel = o.note && !String(o.note).startsWith('编码:') ? o.note : '';
                const cache = getDocPreview(o.pageLabel, o.doc);
                const cardTitle = `${o.dept || '不在帐'}${codeLabel ? ' · ' + codeLabel : ''}${o.date ? ' · ' + formatDateCn(o.date) : ''}`;
                return `<div style="background:#fff;border:1.5px solid ${hitCnt > 0 ? '#86efac' : '#ddd6fe'};border-radius:8px;padding:8px;display:flex;flex-direction:column;gap:5px;font-size:12px;">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
                    <b style="color:#4c1d95;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${U.escHtml(o.dept || '不在帐')}">${U.escHtml(o.dept || '不在帐')}</b>
                    <div style="display:flex;align-items:center;gap:4px;flex-shrink:0;">
                      ${o.date ? `<span style="color:#2563eb;font-size:11px;font-weight:700;">${U.escHtml(formatDateCn(o.date))}</span>` : ''}
                      ${hitCnt > 0 ? `<span style="color:#16a34a;background:#dcfce7;padding:1px 5px;border-radius:4px;font-size:10.5px;font-weight:700;">✔是(${hitCnt})</span>` : ''}
                      <button type="button" class="y-del-off" data-id="${U.escHtml(o.id)}" title="删除此条" style="border:none;background:none;color:#94a3b8;cursor:pointer;padding:0 2px;font-size:14px;line-height:1;">×</button>
                    </div>
                  </div>
                  ${(codeLabel || nameLabel) ? `<div style="display:flex;align-items:center;gap:4px;flex-wrap:wrap;">
                    ${codeLabel ? `<span style="color:#166534;background:#dcfce7;padding:1px 5px;border-radius:4px;font-size:10.5px;font-weight:700;font-family:monospace;">${U.escHtml(codeLabel)}</span>` : ''}
                    ${nameLabel ? `<span style="color:#334155;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;flex:1;min-width:0;" title="${U.escHtml(o.rawText || nameLabel)}">${U.escHtml(nameLabel)}</span>` : ''}
                  </div>` : ''}
                  ${cache && cache.thumbUrl
                    ? `<img src="${cache.thumbUrl}" class="y-doc-thumb" data-key="${U.escHtml(o.pageLabel || '')}" data-fallback="${U.escHtml(o.doc || '')}" data-title="${U.escHtml(cardTitle)}" style="width:100%;height:130px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;cursor:zoom-in;" title="点击放大查看照片原图" />`
                    : `<div style="height:48px;display:flex;align-items:center;justify-content:center;background:#f8fafc;border-radius:6px;color:#94a3b8;font-size:11px;">重新导入 PDF 可看原图</div>`}
                  ${o.pageLabel ? `<div style="color:#64748b;font-size:10.5px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${U.escHtml(o.pageLabel)}">${U.escHtml(o.pageLabel)}</div>` : ''}
                </div>`;
              }).join('')}
            </div>
          ` : ''}
        </div>

        ${(state.offTableRows.length > 0 && offUnmatchedList.length > 0) ? `
        <div class="panel" style="border-color:#fca5a5;background:#fef2f2;">
          <div class="panel-title" style="margin-bottom:8px;">
            <span style="color:#991b1b;">🔴 不在帐照片未核对上（${offUnmatchedList.length}）</span>
          </div>
          <div data-scroll-id="off-unmatched" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(235px,1fr));gap:10px;max-height:460px;overflow-y:auto;">
            ${offUnmatchedList.map(o => {
              const cache = getDocPreview(o.pageLabel, o.doc);
              const lbl = `${o.dept || '不在帐'}${o.codes && o.codes.length ? ' · ' + o.codes.slice(0, 2).join(',') : ''}`;
              return `<div style="background:#fff;border:1px solid #fecaca;border-radius:8px;padding:8px;display:flex;flex-direction:column;gap:5px;font-size:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;flex-wrap:wrap;">
                  <b style="color:#7f1d1d;">${U.escHtml(lbl)}</b>
                  ${o.date ? `<span style="color:#2563eb;font-size:11px;font-weight:700;">${U.escHtml(formatDateCn(o.date))}</span>` : ''}
                </div>
                ${o.note ? `<div style="color:#475569;font-size:11px;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;" title="${U.escHtml(o.rawText || o.note)}">${U.escHtml(o.note)}</div>` : ''}
                ${cache && cache.thumbUrl
                  ? `<img src="${cache.thumbUrl}" class="y-doc-thumb" data-key="${U.escHtml(o.pageLabel || '')}" data-fallback="${U.escHtml(o.doc || '')}" data-title="${U.escHtml(lbl + (o.date ? ' · ' + formatDateCn(o.date) : ''))}" style="width:100%;height:130px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;cursor:zoom-in;" title="点击放大查看照片原图" />`
                  : `<div style="height:48px;display:flex;align-items:center;justify-content:center;background:#f8fafc;border-radius:6px;color:#94a3b8;font-size:11px;">重新导入 PDF 可看原图</div>`}
                ${o.pageLabel ? `<div style="color:#64748b;font-size:10.5px;">${U.escHtml(o.pageLabel)}</div>` : ''}
                <div style="display:flex;gap:4px;align-items:center;margin-top:2px;">
                  <input type="text" class="y-off-photo-mark-inp" placeholder="输编码/品名/部门回车填「是」" style="flex:1;min-width:0;height:26px;padding:0 6px;font-size:11.5px;border:1px solid #cbd5e1;border-radius:5px;" />
                  <button type="button" class="btn-sm y-off-photo-mark-ok" style="background:#16a34a;border-color:#15803d;color:#fff;padding:2px 7px;font-size:11px;font-weight:700;">✔是</button>
                </div>
              </div>`;
            }).join('')}
          </div>
        </div>` : ''}

        ${(visibleOffUnrec.length > 0 || offFilledCnt > 0) ? `
        <div class="unrec-box">
          <div class="panel-title" style="margin-bottom:4px;">
            <span>⚠️ 不在帐表未回收快填栏：当前 <b>${offBlankItems.length}</b> 行空白待填${offFilledCnt > 0 ? `（已自动隐藏已有文字的 ${offFilledCnt} 行）` : ''}</span>
            <div style="display:flex;gap:6px;align-items:center;">
              ${offFilledCnt > 0 ? `<button class="btn-sm" id="y-toggle-filled-unrec">${state.showFilledUnrec ? '🙈 隐藏已有文字' : `👁️ 查看已有文字 (${offFilledCnt}行)`}</button>` : ''}
            </div>
          </div>
          ${visibleOffUnrec.length > 0 ? `
          <div class="unrec-list" data-scroll-id="off-unrec-list">
            ${visibleOffUnrec.map((it, i) => `
              <div class="unrec-item">
                <div class="unrec-meta">
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                    <b style="font-size:13.5px;color:#0f172a;">${i + 1}. ${U.escHtml(it.dept || '未注明车间')}</b>
                    ${it.code ? `<span class="pill" style="background:#f3e8ff;color:#6b21a8;">编码: ${U.escHtml(it.code)}</span>` : ''}
                    ${it.date ? `<span class="pill" style="background:#e2e8f0;color:#334155;">${U.escHtml(it.date)}</span>` : ''}
                    ${it.doc ? `<span style="color:#64748b;font-size:11.5px;">${U.escHtml(it.doc)}</span>` : ''}
                    <span style="color:#64748b;font-size:11.5px;">第 ${it.idx + 1} 行</span>
                  </div>
                  ${it.name ? `<div style="font-size:12.5px;color:#1e293b;font-weight:600;margin-top:3px;">物资：${U.escHtml(it.name)}</div>` : ''}
                </div>
                <div class="unrec-actions">
                  <button class="chip-btn y-off-mark-rec" data-idx="${it.idx}" style="background:#dcfce7;border-color:#86efac;color:#166534;font-weight:700;">✔ 填「是」已回收</button>
                  ${QUICK_REASONS.map(r => `<button class="chip-btn y-off-reason-chip" data-key="${U.escHtml(it.rowKey)}" data-reason="${r}">${r}</button>`).join('')}
                  <input type="text" class="unrec-input y-off-reason-inp" data-key="${U.escHtml(it.rowKey)}" value="${U.escHtml(state.offReasons[it.rowKey] ?? it.existingText)}" placeholder="输入原因，自动填回不在帐表回收列..." />
                </div>
              </div>
            `).join('')}
          </div>` : `<div style="font-size:12px;color:#166534;padding:6px 2px;">✅ 不在帐表空白待填项已全部处理完毕。</div>`}
        </div>` : ''}

        <div class="panel">
          <div class="toolbar" style="justify-content:space-between;">
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <select id="y-filter">
                <option value="all" ${state.filterMode === 'all' ? 'selected' : ''}>显示：全部行 (${state.offTableRows.length})</option>
                <option value="unrec" ${state.filterMode === 'unrec' ? 'selected' : ''}>仅看：未回收 (回收列≠是)</option>
                <option value="rec" ${state.filterMode === 'rec' ? 'selected' : ''}>仅看：已回收 (回收列=是)</option>
              </select>
              <input type="date" id="y-date-start" value="${U.escHtml(state.viewDateStart)}" title="起始日期" style="padding:3px 6px;font-size:12px;" />
              <span style="font-size:12px;color:#64748b;">~</span>
              <input type="date" id="y-date-end" value="${U.escHtml(state.viewDateEnd)}" title="截止日期（默认延伸至今日）" style="padding:3px 6px;font-size:12px;" />
              ${(state.viewDateStart || state.viewDateEnd) ? `<button type="button" class="btn-sm" id="y-date-reset" title="清除日期筛选">全部日期</button>` : ''}
              <span style="font-size:12px;color:#16a34a;font-weight:600;">已回填「是」：${offRecRows} 行</span>
            </div>
            <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
              <button class="btn" id="y-panel-font-btn" style="${getSubFmtInfo('off').fmt ? 'background:#f5f3ff;border-color:#c4b5fd;color:#5b21b6;font-weight:700;' : ''}" title="仅配置当前【不在帐台账】独立字体与格式，不影响 HJF 和 OST">🎨 不在帐字体：${U.escHtml(getSubFmtInfo('off').label)}</button>
              <button class="btn" id="y-copy-off-col" ${!state.offTableRows.length ? 'disabled' : ''}>📋 仅复制不在帐回收列</button>
              <button class="btn btn-success" id="y-copy-off-all" ${!state.offTableRows.length ? 'disabled' : ''}>📋 复制不在帐整表</button>
              <button class="btn" id="y-exp" ${!hasAnyData ? 'disabled' : ''}>💾 导出全部结果 (.xlsx)</button>
            </div>
          </div>
          <div id="y-table-box"></div>
        </div>
      `;
    } else {
      // review tab: 人工确认 + 未识别页清单
      tabBodyHtml = `
        ${state.manualConfirmList.length > 0 ? `
        <div class="panel" style="border-color:#f59e0b;background:#fffbeb;">
          <div class="panel-title" style="margin-bottom:8px;">
            <span style="color:#92400e;">⚠️ 需人工确认（${state.manualConfirmList.length} 处）</span>
            <button class="btn-sm" id="y-clear-amb">清空待确认</button>
          </div>
          <div style="display:flex;flex-direction:column;gap:8px;">
            ${state.manualConfirmList.map(item => `
              <div style="background:#fff;border:1px solid #fcd34d;border-radius:8px;padding:10px 12px;font-size:12px;">
                <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;margin-bottom:6px;">
                  <span><b>📄 ${U.escHtml(item.pageLabel)}</b>${item.tail5 ? ` · <span class="pill pill-orange">尾号 …${U.escHtml(item.tail5)}</span>` : ''}</span>
                  <button class="btn-sm y-dismiss-amb" data-id="${U.escHtml(item.id)}">✕ 忽略</button>
                </div>
                <div style="display:flex;flex-direction:column;gap:5px;">
                  ${item.candidates.map(c => `
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 8px;border-radius:6px;background:#f8fafc;border:1px solid #e2e8f0;">
                      <div><b>${U.escHtml(c.doc)}</b> <span class="pill pill-blue">${U.escHtml(c.dept)}</span>${c.date ? `<span style="color:#0369a1;margin-left:4px;">📅 ${U.escHtml(c.date)}</span>` : ''} <span class="pill pill-orange">命中 ${c.hitCount}/${c.totalItems}</span><div style="color:#475569;margin-top:2px;">${U.escHtml((c.samples || []).join('、'))}</div></div>
                      <button class="btn btn-success y-confirm-amb" data-id="${U.escHtml(item.id)}" data-doc="${U.escHtml(c.doc)}" style="padding:4px 10px;font-size:12px;">✔ 确认回收</button>
                    </div>
                  `).join('')}
                </div>
              </div>
            `).join('')}
          </div>
        </div>` : ''}

        <div class="panel" style="border-color:#fca5a5;background:#fef2f2;">
          <div class="panel-title" style="margin-bottom:8px;">
            <span style="color:#991b1b;">🔍 未识别页（共 <b>${state.unrecognizedPages.length}</b> 页）</span>
            <button class="btn-sm" id="y-clear-unrec-pages" ${!state.unrecognizedPages.length ? 'disabled' : ''}>🗑️ 清空</button>
          </div>
          ${state.unrecognizedPages.length === 0
            ? `<div style="font-size:12px;color:#166534;">✅ 无未识别页</div>`
            : `<div style="display:grid;grid-template-columns:repeat(auto-fill,minmax(230px,1fr));gap:10px;max-height:460px;overflow-y:auto;">
                ${state.unrecognizedPages.map(u => {
                  const cache = getUnrecPreview(u.id, u.pageLabel);
                  return `<div style="background:#fff;border:1px solid #fecaca;border-radius:8px;padding:8px;display:flex;flex-direction:column;gap:6px;font-size:12px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;">
                      <b style="color:#7f1d1d;">${U.escHtml(u.pageLabel)}</b>
                      <button class="btn-sm y-dismiss-unrec-page" data-id="${U.escHtml(u.id)}">✕</button>
                    </div>
                    ${cache && cache.thumbUrl
                      ? `<img src="${cache.thumbUrl}" class="y-unrec-thumb" data-id="${U.escHtml(u.id)}" data-page="${U.escHtml(u.pageLabel || '')}" data-title="${U.escHtml(u.pageLabel)}" style="width:100%;height:120px;object-fit:cover;border-radius:6px;border:1px solid #e2e8f0;cursor:zoom-in;" />`
                      : `<div style="height:54px;display:flex;align-items:center;justify-content:center;background:#f8fafc;border-radius:6px;color:#94a3b8;font-size:11px;">刷新后缩略图已释放</div>`}
                    ${u.snippet ? `<div style="color:#64748b;font-size:11px;max-height:30px;overflow:hidden;">${U.escHtml(u.snippet)}</div>` : ''}
                    <div style="display:flex;gap:4px;">
                      <button class="btn-sm y-unrec-to-doc" data-id="${U.escHtml(u.id)}" style="background:#eff6ff;border-color:#93c5fd;color:#1d4ed8;">✍️ 补录单号</button>
                      <button class="btn-sm y-unrec-to-off" data-id="${U.escHtml(u.id)}" style="background:#f5f3ff;border-color:#c4b5fd;color:#5b21b6;">📦 归不在帐</button>
                    </div>
                  </div>`;
                }).join('')}
              </div>`}
        </div>
      `;
    }

    // 汇总全部已上传照片（覆盖：核对成功 / 未核对成功 / 有问题未识别）
    const hjfDocSetAll = new Set();
    state.rows.forEach(r => { const d = normalizeDocKey(r[1]); if (d) hjfDocSetAll.add(d); });
    const ostDocSetAll = new Set();
    state.ostRows.forEach(r => { const d = normalizeDocKey(r[1]); if (d) ostDocSetAll.add(d); });

    const allUploadedPhotos = [];
    const seenPhotoKeys = new Set();
    const pushPhotoItem = item => {
      const k = `${item.group}|${item.title}|${item.pageLabel || ''}`;
      if (seenPhotoKeys.has(k)) return;
      seenPhotoKeys.add(k);
      allUploadedPhotos.push(item);
    };

    const parseDocDateSafe = doc => {
      const m = String(doc || '').match(/20\d{2}(0[1-9]|1[0-2])(0[1-9]|[12]\d|3[01])/);
      return m ? `${m[0].slice(0, 4)}-${m[0].slice(4, 6)}-${m[0].slice(6, 8)}` : '';
    };

    Array.from(state.recoveredSet).forEach(d => {
      if (/^CK\d{10,22}$/.test(d)) return; // OST 单独归类
      const hit = hjfDocSetAll.has(d);
      const cache = getDocPreview(d, '');
      const dt = parseDocDateSafe(d) || '';
      pushPhotoItem({
        group: 'HJF',
        title: d,
        date: dt,
        pageLabel: cache?.pageLabel || '',
        thumbUrl: cache?.thumbUrl || '',
        fullUrl: cache?.fullUrl || cache?.thumbUrl || '',
        status: hit ? 'matched' : (state.rows.length > 0 ? 'unmatched' : 'matched'),
        statusText: hit ? '✅ 已核对成功' : (state.rows.length > 0 ? '❌ 未核对成功（不在当前HJF表）' : '📷 已识别（待导HJF表）'),
        reason: hit ? '' : (state.rows.length > 0 ? '当前 HJF 台账未查到此单号' : '')
      });
    });

    (state.ostRecoveredList || []).forEach(o => {
      const hit = ostDocSetAll.has(o.doc);
      const cache = getDocPreview(o.doc, o.pageLabel);
      pushPhotoItem({
        group: 'OST',
        title: o.doc,
        date: o.date || '',
        pageLabel: o.pageLabel || cache?.pageLabel || '',
        thumbUrl: cache?.thumbUrl || '',
        fullUrl: cache?.fullUrl || cache?.thumbUrl || '',
        status: hit ? 'matched' : (state.ostRows.length > 0 ? 'unmatched' : 'matched'),
        statusText: hit ? '✅ 已核对成功' : (state.ostRows.length > 0 ? '❌ 未核对成功（不在当前OST表）' : '📷 已识别（待导OST表）'),
        reason: hit ? '' : (state.ostRows.length > 0 ? '当前 OST 台账未查到此单号' : '')
      });
    });

    (state.offLedgerList || []).forEach(o => {
      const hit = (o._matchedCount || 0) > 0;
      const cache = getDocPreview(o.pageLabel, o.doc);
      pushPhotoItem({
        group: '不在帐',
        title: o.doc || o.dept || o.pageLabel || '不在帐单据',
        date: o.date || '',
        pageLabel: o.pageLabel || '',
        thumbUrl: cache?.thumbUrl || '',
        fullUrl: cache?.fullUrl || cache?.thumbUrl || '',
        status: hit ? 'matched' : (state.offTableRows.length > 0 ? 'unmatched' : 'matched'),
        statusText: hit ? `✅ 已核对成功 (${o._matchedCount}行)` : (state.offTableRows.length > 0 ? '❌ 未核对成功（不在当前不在帐表）' : '📷 已扫出不在帐'),
        reason: o.note || ''
      });
    });

    (state.unrecognizedPages || []).forEach(u => {
      const cache = getUnrecPreview(u.id, u.pageLabel);
      pushPhotoItem({
        group: '未识别',
        title: u.pageLabel || '未识别页',
        date: u.dateHint || '',
        pageLabel: u.pageLabel || '',
        thumbUrl: cache?.thumbUrl || '',
        fullUrl: cache?.fullUrl || cache?.thumbUrl || '',
        status: 'problem',
        statusText: '⚠️ 有问题：未识别出有效单号',
        reason: u.snippet ? u.snippet.slice(0, 48) : '清晰度不足或无标准单号'
      });
    });

    const photoMatchedCnt = allUploadedPhotos.filter(p => p.status === 'matched').length;
    const photoUnmatchedCnt = allUploadedPhotos.filter(p => p.status === 'unmatched').length;
    const photoProblemCnt = allUploadedPhotos.filter(p => p.status === 'problem').length;

    if (state.activeTab === 'photos') {
      const shownPhotos = photoGalleryFilter === 'all'
        ? allUploadedPhotos
        : allUploadedPhotos.filter(p => p.status === photoGalleryFilter);
      const pfBtn = (k, label, bg) => `<button class="btn-sm y-photo-filter" data-pf="${k}" style="${photoGalleryFilter === k ? `background:${bg};color:#fff;border-color:${bg};font-weight:700;` : 'background:#fff;color:#334155;border-color:#cbd5e1;'}">${label}</button>`;
      tabBodyHtml = `
        <div class="panel">
          <div class="panel-title" style="margin-bottom:10px;flex-wrap:wrap;gap:8px;">
            <span>📷 黄单照片总览</span>
            <div style="display:flex;gap:6px;flex-wrap:wrap;">
              ${pfBtn('all', `📷 全部已上传 (${allUploadedPhotos.length})`, '#1e40af')}
              ${pfBtn('matched', `✅ 核对成功 (${photoMatchedCnt})`, '#16a34a')}
              ${pfBtn('unmatched', `❌ 未核对成功 (${photoUnmatchedCnt})`, '#dc2626')}
              ${pfBtn('problem', `⚠️ 有问题 / 未识别 (${photoProblemCnt})`, '#d97706')}
            </div>
          </div>
          ${shownPhotos.length === 0
            ? `<div class="empty-cell">${allUploadedPhotos.length === 0 ? '暂无照片' : '当前分类下暂无照片'}</div>`
            : `<div data-scroll-id="photo-gallery" style="display:grid;grid-template-columns:repeat(auto-fill,minmax(225px,1fr));gap:10px;max-height:620px;overflow-y:auto;">
                ${shownPhotos.map((p, i) => {
                  const borderC = p.status === 'matched' ? '#86efac' : (p.status === 'unmatched' ? '#fca5a5' : '#fcd34d');
                  const bgC = p.status === 'matched' ? '#f0fdf4' : (p.status === 'unmatched' ? '#fef2f2' : '#fffbeb');
                  const badgeC = p.status === 'matched' ? '#166534' : (p.status === 'unmatched' ? '#991b1b' : '#92400e');
                  const ocrKey = (String(p.title || '').match(/(?:CCHF|CCKP|CK)\d{10,22}/i) || [''])[0];
                  return `<div style="background:${bgC};border:1px solid ${borderC};border-radius:9px;padding:8px;display:flex;flex-direction:column;gap:5px;font-size:12px;">
                    <div style="display:flex;justify-content:space-between;align-items:center;gap:4px;">
                      <span class="pill" style="background:#fff;border:1px solid ${borderC};color:${badgeC};font-size:10.5px;">${U.escHtml(p.group)}</span>
                      <span style="font-size:11px;font-weight:700;color:${badgeC};">${U.escHtml(p.statusText)}</span>
                    </div>
                    <div style="font-weight:700;color:#0f172a;word-break:break-all;">${U.escHtml(p.title)} ${p.date ? `<span style="color:#2563eb;font-size:11px;margin-left:4px;">${U.escHtml(p.date)}</span>` : ''}</div>
                    ${p.thumbUrl
                      ? `<img src="${p.thumbUrl}" class="y-gallery-thumb" data-gidx="${i}" style="width:100%;height:140px;object-fit:cover;border-radius:6px;border:1px solid #cbd5e1;cursor:zoom-in;background:#fff;" title="点击放大查看原图（支持左右键切换 + 大图内输尾号填「是」）" />`
                      : `<div style="height:64px;display:flex;align-items:center;justify-content:center;background:#fff;border:1px dashed #cbd5e1;border-radius:6px;color:#94a3b8;font-size:11px;text-align:center;padding:4px;">本次刷新后原图已释放<br/>重新导入 PDF 即可看高清图</div>`}
                    ${p.pageLabel ? `<div style="color:#64748b;font-size:10.5px;">来源：${U.escHtml(p.pageLabel)}</div>` : ''}
                    ${p.reason ? `<div style="color:${badgeC};font-size:11px;background:rgba(255,255,255,.75);padding:3px 6px;border-radius:4px;">${U.escHtml(p.reason)}</div>` : ''}
                    ${p.status !== 'matched' ? `<div style="display:flex;gap:4px;align-items:center;margin-top:2px;">
                      <input type="text" class="y-photo-tail-inp" data-remove-ocr="${U.escHtml(ocrKey)}" placeholder="输后4位回车填「是」" style="flex:1;min-width:0;height:26px;padding:0 6px;font-size:11.5px;border:1px solid #cbd5e1;border-radius:5px;background:#fff;" />
                      <button type="button" class="btn-sm y-photo-tail-ok" data-remove-ocr="${U.escHtml(ocrKey)}" style="background:#16a34a;border-color:#15803d;color:#fff;padding:2px 7px;font-size:11px;font-weight:700;">✔是</button>
                    </div>` : ''}
                  </div>`;
                }).join('')}
              </div>`}
        </div>
      `;
    }

    const tabBtnStyle = (id, activeBg) => state.activeTab === id
      ? `background:${activeBg};color:#fff;border-color:${activeBg};font-weight:700;`
      : `background:#fff;color:#334155;border-color:#cbd5e1;`;

    const isHjfMode = companyMode === 'hjf';
    const isKpsMode = companyMode === 'kps';
    const isBjlMode = companyMode === 'bjl';
    const isCkmMode = companyMode === 'ckm';
    const isOstVnMode = companyMode === 'ost_vnext';
    const isDeskB = isKpsMode || isBjlMode || isCkmMode;
    const primaryBrand = isOstVnMode ? 'OST(新)' : companyMode.toUpperCase();

    root.innerHTML = `
      <div class="panel" style="margin-bottom:10px;">
        <div class="panel-title" style="margin-bottom:8px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>📄 黄单回收核对</span>
            <div style="display:inline-flex;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f1f5f9;" title="切换开单岗位：A岗(HJF+OST) ｜ B岗(KPS+BJL+CKM)">
              <button type="button" id="y-desk-a" class="btn-sm" style="border:none;border-radius:0;padding:4px 9px;font-weight:700;${!isDeskB ? 'background:#1e293b;color:#fff;' : 'background:transparent;color:#475569;'}">A岗</button>
              <button type="button" id="y-desk-b" class="btn-sm" style="border:none;border-radius:0;padding:4px 9px;font-weight:700;${isDeskB ? 'background:#0f766e;color:#fff;' : 'background:transparent;color:#475569;'}">B岗</button>
            </div>
            <div class="wb-seg-toggle" style="display:inline-flex;align-items:center;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f8fafc;">
              ${!isDeskB ? `
                <button type="button" id="y-mode-hjf" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isHjfMode ? 'background:#1d4ed8;color:#fff;' : 'background:transparent;color:#475569;'}">HJF</button>
                <button type="button" id="y-mode-ost-vn" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isOstVnMode ? 'background:#d97706;color:#fff;' : 'background:transparent;color:#475569;'}" title="A岗 · OST(新)（按 HJF 16列）">OST(新)</button>
              ` : `
                <button type="button" id="y-mode-kps" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isKpsMode ? 'background:#0f766e;color:#fff;' : 'background:transparent;color:#475569;'}">KPS</button>
                <button type="button" id="y-mode-bjl" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isBjlMode ? 'background:#0284c7;color:#fff;' : 'background:transparent;color:#475569;'}" title="B岗 · BJL（按 HJF 16列）">BJL</button>
                <button type="button" id="y-mode-ckm" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isCkmMode ? 'background:#db2777;color:#fff;' : 'background:transparent;color:#475569;'}" title="B岗 · CKM（按 HJF 16列）">CKM</button>
              `}
            </div>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            ${state.rows.length ? `<span class="pill pill-blue" style="display:inline-flex;align-items:center;gap:4px;">${primaryBrand}：${U.escHtml(state.sourceName)} (${state.rows.length}行) <button id="y-clr-hjf" style="border:none;background:none;color:#1d4ed8;cursor:pointer;font-weight:700;padding:0 2px;" title="清空 ${primaryBrand} 表">×</button></span>` : ''}
            ${state.ostRows.length ? `<span class="pill" style="background:#e0f2fe;color:#0369a1;display:inline-flex;align-items:center;gap:4px;">OST：${U.escHtml(state.ostSourceName)} (${state.ostRows.length}行) <button id="y-clr-ost" style="border:none;background:none;color:#0369a1;cursor:pointer;font-weight:700;padding:0 2px;" title="清空 OST 表">×</button></span>` : ''}
            ${state.offTableRows.length ? `<span class="pill" style="background:#f3e8ff;color:#6b21a8;display:inline-flex;align-items:center;gap:4px;">不在帐：${U.escHtml(state.offTableSourceName)} (${state.offTableRows.length}行) <button id="y-clr-offtbl" style="border:none;background:none;color:#6b21a8;cursor:pointer;font-weight:700;padding:0 2px;" title="清空不在帐表">×</button></span>` : ''}
            ${hasPdfData ? `<span class="pill pill-orange" style="display:inline-flex;align-items:center;gap:4px;">PDF：${state.scannedPdfNames.length || 1}份 (已扫${state.recoveredSet.size + state.offLedgerList.length}单) <button id="y-clr-pdf" style="border:none;background:none;color:#9a3412;cursor:pointer;font-weight:700;padding:0 2px;" title="清空全部 PDF 扫描记录">×</button></span>` : ''}
          </div>
        </div>

        <div class="toolbar" style="margin-bottom:10px;">
          <button class="btn btn-primary" id="y-up-xlsx" title="导入 ${primaryBrand} ${isKpsMode ? '14列表' : '16列表'}">📂 导入${primaryBrand}</button>
          <input type="file" id="y-in-xlsx" accept=".xlsx,.xls,.csv" class="hidden-input" />
          <button class="btn" id="y-up-ost-xlsx" title="导入 OST 台账表">📂 导入OST</button>
          <input type="file" id="y-in-ost-xlsx" accept=".xlsx,.xls,.csv" class="hidden-input" />
          <button class="btn" id="y-up-off-xlsx" title="导入不在帐台账表">📂 导入不在帐</button>
          <input type="file" id="y-in-off-xlsx" accept=".xlsx,.xls,.csv" class="hidden-input" />
          <button class="btn btn-warning" id="y-up-pdf" title="导入黄单扫描 PDF">📄 导入PDF</button>
          <input type="file" id="y-in-pdf" accept=".pdf" multiple class="hidden-input" />
          <button class="btn btn-success" id="y-paste-table" title="在 WPS 金山文档按 Ctrl+A → Ctrl+C 后点此直接粘贴更新台账（或直接按 Ctrl+V）">📋 粘贴表格</button>
          <span style="flex:1"></span>
          <button class="btn" id="y-tools-btn" title="识别引擎、手动补录单号与清空数据">⚙️ 更多</button>
        </div>
        <div id="y-tools-vault" style="display:none;">
          <label style="font-size:12px;font-weight:600;color:#475569;">识别引擎：</label>
          <select id="y-paddle-mode" title="皱纸黄单识别引擎">
            <option value="auto" ${state.paddleMode === 'auto' ? 'selected' : ''}>🧠 混合补刀（推荐）</option>
            <option value="off" ${state.paddleMode === 'off' ? 'selected' : ''}>⚡ 极速纯本地</option>
            <option value="always" ${state.paddleMode === 'always' ? 'selected' : ''}>🔥 全程深度精扫</option>
          </select>
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;color:#0f766e;cursor:pointer;" title="PDF 已放大并裁切为【单据号 + 物资编码 + 物资名称 + 日期】四要素时开启：优先整图识别、自适应分辨率，并与品名/日期联合防错">
            <input type="checkbox" id="y-crop4-mode" ${state.cropFocusMode ? 'checked' : ''} />
            <span>🎯 四要素放大裁切</span>
          </label>
          <label style="display:inline-flex;align-items:center;gap:4px;font-size:12px;font-weight:600;color:#1d4ed8;cursor:pointer;" title="上传黄单 PDF 扫描完成后，后台自动同步推送结果给【出库照片核对】核销，无需把 80MB PDF 传两遍">
            <input type="checkbox" id="y-sync-photo-mode" ${state.syncPhotoOnScan ? 'checked' : ''} />
            <span>📷 扫PDF同步核对出库照片</span>
          </label>
          <button class="btn" id="y-paste-docs">📋 手动粘贴单号补录</button>
          <button class="btn" id="y-clr-ocr-cache" title="清理本机持久化的中文离线 OCR 模型缓存（通常无需清理）">🧹 清OCR缓存</button>
          <button class="btn btn-danger" id="y-clr-all" ${!hasAnyData ? 'disabled' : ''} title="一键清空 HJF/OST/不在帐表格与 PDF 记录">🗑️ 清空全部数据</button>
        </div>

        ${(state.rows.length || state.ostRows.length || state.offTableRows.length) ? `
        <div class="toolbar" style="margin-bottom:8px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:8px 12px;">
          <span style="font-weight:700;color:#1e40af;font-size:12px;">🔍 跨表快查：</span>
          <input type="text" id="y-tail-search" value="${U.escHtml(state.tailSearch)}" placeholder="单号后5位 / 编码 / 物资名..." style="width:260px;max-width:100%;" />
          ${kw ? `<button class="btn-sm" id="y-tail-clear">清空</button><span style="font-size:12px;color:#475569;">命中 <b>${quickSearchHits.length}</b> 条</span>` : ''}
        </div>
        ${kw ? `
          <div style="margin-bottom:6px;display:flex;flex-direction:column;gap:5px;">
            ${quickSearchHits.length === 0 ? `<div style="font-size:12px;color:#94a3b8;padding:4px 8px;">未查到「${U.escHtml(kw)}」</div>` :
              quickSearchHits.map(h => `
                <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 10px;border-radius:7px;border:1px solid ${h.isRec ? '#86efac' : '#93c5fd'};background:${h.isRec ? '#f0fdf4' : '#eff6ff'};font-size:12px;">
                  <div>
                    <span class="pill" style="background:#e2e8f0;color:#0f172a;">${h.tag}</span>
                    <b>${U.escHtml(h.doc)}</b>
                    ${h.dept ? `<span class="pill pill-blue">${U.escHtml(h.dept)}</span>` : ''}
                    <span style="color:#475569;">${U.escHtml(h.date || '')} · ${U.escHtml((h.items || []).slice(0, 4).join('、'))}</span>
                  </div>
                  ${h.isRec
                    ? `<span class="pill pill-green">✅ 已填是</span>`
                    : (h.type === 'off'
                        ? `<button class="btn btn-success y-off-mark-rec" data-idx="${h.rowIdx}" style="padding:4px 9px;font-size:12px;">✔ 填「是」</button>`
                        : `<button class="btn btn-success y-mark-rec-btn" data-doc="${U.escHtml(h.doc)}" style="padding:4px 9px;font-size:12px;">✔ 整单填「是」</button>`)}
                </div>
              `).join('')}
          </div>
        ` : ''}
        ` : ''}

        ${state.pdfLog || (state.pdfDateInfo && state.pdfDateInfo.start) ? `
          <div style="display:flex;flex-wrap:wrap;align-items:center;justify-content:space-between;gap:8px;padding:6px 10px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:7px;font-size:12px;color:#1e3a8a;">
            <span id="y-pdf-status">${U.escHtml(state.pdfLog)}</span>
            <span style="display:inline-flex;align-items:center;gap:6px;flex-wrap:wrap;">
              ${state.scanning ? `<button type="button" id="y-stop-scan" class="btn-sm btn-danger" style="padding:2px 9px;font-size:11.5px;">⏹️ 停止</button>` : ''}
              ${state.pdfDateInfo && state.pdfDateInfo.start ? `<span id="y-date-breakdown-pill" class="pill pill-blue" style="cursor:pointer;" title="点击查看每个日期对应的具体单据号明细">📅 PDF日期：${state.pdfDateInfo.start === state.pdfDateInfo.end ? state.pdfDateInfo.start : `${state.pdfDateInfo.start} 至 ${state.pdfDateInfo.end}`} (${(state.pdfDateInfo.dates || []).length}天) ▾</span>` : ''}
            </span>
          </div>
        ` : `<div id="y-pdf-status" style="display:none;"></div>`}
      </div>

      <!-- 5 页签切换栏（精简清晰标签，支持左右拖拽换序） -->
      <div id="y-subtab-bar" class="toolbar wb-flip-tabs" style="margin-bottom:12px;gap:8px;">
        <button class="btn y-subtab" data-tab="hjf" style="${tabBtnStyle('hjf', '#2563eb')}" title="${primaryBrand} 台账：共${state.rows.length}行 · 已是${hjfRecRows} · 待填${hjfBlankCnt}">🟦 ${primaryBrand} (${state.rows.length} · 待${hjfBlankCnt})</button>
        <button class="btn y-subtab" data-tab="ost" style="${tabBtnStyle('ost', '#0284c7')}" title="OST 台账：共${state.ostRows.length}行 · 分离${state.ostRecoveredList.length}单 · 待填${ostBlankCnt}">🟩 OST (${state.ostRows.length} · 待${ostBlankCnt})</button>
        <button class="btn y-subtab" data-tab="off" style="${tabBtnStyle('off', '#7c3aed')}" title="不在帐台账：共${state.offTableRows.length}行 · 扫出${state.offLedgerList.length}张 · 待填${offBlankItems.length}">🟪 不在帐 (${state.offTableRows.length} · 待${offBlankItems.length})</button>
        <button class="btn y-subtab" data-tab="photos" style="${tabBtnStyle('photos', '#0f766e')}" title="照片总览：全${allUploadedPhotos.length} · 成${photoMatchedCnt} · 未核${photoUnmatchedCnt} · 异常${photoProblemCnt}">📷 照片 (${allUploadedPhotos.length}${photoProblemCnt ? ` · 异常${photoProblemCnt}` : ''})</button>
        <button class="btn y-subtab" data-tab="review" style="${tabBtnStyle('review', reviewCount > 0 ? '#dc2626' : '#475569')}" title="未识别 / 人工确认">🔍 待确认 (${reviewCount})</button>
      </div>

      ${tabBodyHtml}
    `;

    // ===== 事件绑定 =====
    const stopBtn = root.querySelector('#y-stop-scan');
    if (stopBtn) {
      stopBtn.onclick = () => {
        scanAbortRequested = true;
        U.toast('⏹️ 正在安全停止扫描，已扫结果将自动保留...', 'info');
      };
    }
    const datePill = root.querySelector('#y-date-breakdown-pill');
    if (datePill) {
      datePill.onclick = () => {
        const byDate = collectSlipDateBreakdown();
        const dates = Array.from(byDate.keys()).sort();
        const old = document.getElementById('y-date-breakdown-modal');
        if (old) old.remove();
        const overlay = document.createElement('div');
        overlay.id = 'y-date-breakdown-modal';
        overlay.className = 'modal-overlay';
        overlay.style.zIndex = '10025';
        const rowsHtml = dates.length ? dates.map(dt => {
          const items = byDate.get(dt) || [];
          const samples = items.slice(0, 8).map(x => `<span class="pill" style="background:#f1f5f9;color:#334155;font-family:monospace;font-size:11px;">${U.escHtml(x.doc)}</span>`).join(' ');
          const more = items.length > 8 ? `<span style="font-size:11px;color:#64748b;">…等共 ${items.length} 单</span>` : '';
          return `<div style="padding:7px 10px;border:1px solid #e2e8f0;border-radius:7px;margin-bottom:6px;background:#fff;">
            <div style="display:flex;justify-content:space-between;font-weight:700;font-size:12.5px;margin-bottom:4px;">
              <span>📅 ${dt}</span><span style="color:#2563eb;">${items.length} 单</span>
            </div>
            <div style="display:flex;flex-wrap:wrap;gap:4px;align-items:center;">${samples} ${more}</div>
          </div>`;
        }).join('') : `<div style="color:#64748b;padding:12px;">暂无已识别单据日期明细</div>`;
        overlay.innerHTML = `<div class="modal-box" style="max-width:600px;width:92vw;max-height:80vh;display:flex;flex-direction:column;">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:8px;">
            <h3 style="margin:0;font-size:15px;">📅 已识别黄单日期明细（共 ${dates.length} 天）</h3>
            <button type="button" id="y-db-close" class="btn-sm">✕</button>
          </div>
          
          <div style="overflow:auto;flex:1;">${rowsHtml}</div>
        </div>`;
        document.body.appendChild(overlay);
        overlay.querySelector('#y-db-close').onclick = () => overlay.remove();
        overlay.onclick = e => { if (e.target === overlay) overlay.remove(); };
      };
    }
    root.querySelectorAll('.y-subtab').forEach(btn => {
      btn.onclick = () => {
        state.activeTab = btn.dataset.tab;
        state.page = 1;
        persistState();
        renderModule(root);
      };
    });
    if (U.attachFlipTabs) {
      U.attachFlipTabs(root.querySelector('#y-subtab-bar'), { storageKey: 'wb_ys_subtab_order_v1', activeId: state.activeTab });
    }
    root.querySelectorAll('.y-photo-filter').forEach(btn => {
      btn.onclick = () => {
        photoGalleryFilter = btn.dataset.pf || 'all';
        renderModule(root);
      };
    });
    if (state.activeTab === 'photos') {
      const shownPhotos = photoGalleryFilter === 'all'
        ? allUploadedPhotos
        : allUploadedPhotos.filter(p => p.status === photoGalleryFilter);
      const galleryItems = shownPhotos
        .filter(p => p.fullUrl || p.thumbUrl)
        .map(p => ({
          title: `[${p.group}] ${p.title}${p.date ? ' · ' + p.date : ''} · ${p.statusText}`,
          imgUrl: p.fullUrl || p.thumbUrl
        }));
      root.querySelectorAll('.y-gallery-thumb').forEach(img => {
        img.onclick = () => {
          const item = shownPhotos[Number(img.dataset.gidx)];
          if (!item) return;
          const url = item.fullUrl || item.thumbUrl;
          const gIdx = galleryItems.findIndex(g => g.imgUrl === url);
          showImageModal(item.title, url, galleryItems, gIdx >= 0 ? gIdx : 0);
        };
      });
    }

    // 独立清空按钮
    const bindClear = (sel, fn) => { const el = root.querySelector(sel); if (el) el.onclick = () => { fn(); renderModule(root); }; };
    bindClear('#y-clr-hjf', clearHjfTable);
    bindClear('#y-clr-ost', clearOstTable);
    bindClear('#y-clr-offtbl', clearOffTable);
    bindClear('#y-clr-pdf', clearPdfResults);
    const btnClrAll = root.querySelector('#y-clr-all');
    if (btnClrAll) {
      btnClrAll.onclick = () => {
        if (confirm('确定清空全部已导入的 HJF / OST / 不在帐表格以及 PDF 扫描结果吗？')) {
          clearEverything();
          renderModule(root);
        }
      };
    }

    const paddleSel = root.querySelector('#y-paddle-mode');
    if (paddleSel) {
      paddleSel.onchange = e => {
        state.paddleMode = e.target.value;
        savePaddleMode(state.paddleMode);
        U.toast(`识别引擎已切换：${paddleSel.options[paddleSel.selectedIndex].text}`, 'info');
      };
    }

    const crop4Chk = root.querySelector('#y-crop4-mode');
    if (crop4Chk) {
      crop4Chk.onchange = e => {
        state.cropFocusMode = !!e.target.checked;
        saveCropFocusMode(state.cropFocusMode);
        U.toast(state.cropFocusMode ? '🎯 已开启【四要素放大裁切】整图识别与联合防错' : '已切换为全单常规分区扫描', 'info');
      };
    }
    const btnClrOcrCache = root.querySelector('#y-clr-ocr-cache');
    if (btnClrOcrCache) {
      btnClrOcrCache.onclick = async () => {
        try {
          if (typeof caches !== 'undefined') await caches.delete('wb-ocr-models-v1');
          U.toast('🧹 已清理离线 OCR 模型缓存，下次扫描将重新下载并缓存', 'info');
        } catch (err) {
          U.toast('清理失败：' + err.message, 'warn');
        }
      };
    }
    const syncPhotoChk = root.querySelector('#y-sync-photo-mode');
    if (syncPhotoChk) {
      syncPhotoChk.onchange = e => {
        state.syncPhotoOnScan = !!e.target.checked;
        try { localStorage.setItem('wb_ys_sync_photo_v1', state.syncPhotoOnScan ? '1' : '0'); } catch (_) {}
        U.toast(state.syncPhotoOnScan ? '📷 已开启：扫 PDF 时后台同步核对出库照片' : '已关闭同步核对出库照片', 'info');
      };
    }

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

    // 上传三张表 & PDF
    const bindUpload = (btnId, inpId, target) => {
      const inp = root.querySelector(inpId);
      const btn = root.querySelector(btnId);
      if (!inp || !btn) return;
      btn.onclick = () => inp.click();
      inp.onchange = async e => {
        if (!e.target.files[0]) return;
        try {
          await loadYellowTable(e.target.files[0], target);
          renderModule(root);
        } catch (err) { U.toast('表格解析失败：' + err.message, 'error'); }
        e.target.value = '';
      };
    };
    U.wireToolsTrigger(root, '#y-tools-btn', '#y-tools-vault', '黄单回收核对 · 工具箱', '');
    bindUpload('#y-up-xlsx', '#y-in-xlsx', 'hjf');
    bindUpload('#y-up-ost-xlsx', '#y-in-ost-xlsx', 'ost');
    bindUpload('#y-up-off-xlsx', '#y-in-off-xlsx', 'off');

    const inPdf = root.querySelector('#y-in-pdf');
    root.querySelector('#y-up-pdf').onclick = () => inPdf.click();
    inPdf.onchange = e => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (files.length) startBackgroundPdfScan(files);
    };

    root.querySelector('#y-paste-table').onclick = () => {
      const old = document.getElementById('y-paste-table-modal');
      if (old) old.remove();
      const defaultTarget = (state.activeTab === 'hjf' || state.activeTab === 'ost' || state.activeTab === 'off') ? state.activeTab : 'auto';
      const wrap = document.createElement('div');
      wrap.id = 'y-paste-table-modal';
      wrap.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.62);z-index:10050;display:flex;align-items:center;justify-content:center;padding:16px;';
      wrap.innerHTML = `
        <div style="background:#fff;border-radius:12px;width:94%;max-width:560px;padding:18px 20px;box-shadow:0 20px 50px rgba(0,0,0,.35);">
          <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
            <b style="font-size:15px;color:#0f172a;">📋 粘贴同步台账</b>
            <button id="y-pt-close" class="btn-sm">✕ ESC</button>
          </div>
          <div style="display:flex;gap:8px;align-items:center;margin-bottom:10px;flex-wrap:wrap;">
            <label style="font-size:12px;font-weight:600;color:#334155;">同步目标台账：</label>
            <select id="y-pt-target" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;">
              <option value="auto" ${defaultTarget === 'auto' ? 'selected' : ''}>🤖 自动识别</option>
              <option value="hjf" ${defaultTarget === 'hjf' ? 'selected' : ''}>🟦 HJF 台账</option>
              <option value="ost" ${defaultTarget === 'ost' ? 'selected' : ''}>🟩 OST 台账</option>
              <option value="off" ${defaultTarget === 'off' ? 'selected' : ''}>🟪 不在帐台账</option>
            </select>
            <select id="y-pt-mode" style="padding:5px 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;">
              <option value="auto" selected>🤖 智能模式</option>
              <option value="append">➕ 增量追加</option>
              <option value="overwrite">🔄 覆盖更新整表</option>
            </select>
            <button id="y-pt-read-clip" class="btn btn-success" style="margin-left:auto;padding:5px 12px;font-size:12px;">⚡ 一键读取剪贴板同步</button>
          </div>
          <textarea id="y-pt-area" rows="5" placeholder="也可以直接点击这里按 Ctrl + V 粘贴（粘贴后自动识别同步）..." style="width:100%;box-sizing:border-box;padding:8px 10px;border:1.5px dashed #3b82f6;border-radius:8px;font-size:12px;resize:vertical;background:#f8fafc;"></textarea>
          <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:10px;">
            <button id="y-pt-cancel" class="btn">取消</button>
            <button id="y-pt-confirm" class="btn btn-primary">✅ 确认同步</button>
          </div>
        </div>
      `;
      const close = () => { wrap.remove(); document.removeEventListener('keydown', onEsc); };
      const onEsc = e => { if (e.key === 'Escape') close(); };
      const doSync = async (plain, html) => {
        try {
          const target = wrap.querySelector('#y-pt-target').value || 'auto';
          const mode = wrap.querySelector('#y-pt-mode').value || 'auto';
          const aoa = parseClipboardTableToAoa(plain, html);
          await loadYellowTableFromAoa(aoa, target, '金山文档粘贴同步', mode);
          close();
          renderModule(root);
        } catch (err) {
          U.toast('同步失败：' + err.message, 'error');
        }
      };
      wrap.onclick = e => { if (e.target === wrap) close(); };
      wrap.querySelector('#y-pt-close').onclick = close;
      wrap.querySelector('#y-pt-cancel').onclick = close;
      const ta = wrap.querySelector('#y-pt-area');
      ta.addEventListener('paste', e => {
        e.preventDefault();
        const plain = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
        const html = e.clipboardData ? e.clipboardData.getData('text/html') : '';
        doSync(plain, html);
      });
      wrap.querySelector('#y-pt-confirm').onclick = () => doSync(ta.value, '');
      wrap.querySelector('#y-pt-read-clip').onclick = async () => {
        try {
          if (navigator.clipboard && navigator.clipboard.read) {
            try {
              const items = await navigator.clipboard.read();
              let plain = '', html = '';
              for (const item of items) {
                if (item.types.includes('text/html')) html = await (await item.getType('text/html')).text();
                if (item.types.includes('text/plain')) plain = await (await item.getType('text/plain')).text();
              }
              if (plain || html) return doSync(plain, html);
            } catch (_) {}
          }
          if (navigator.clipboard && navigator.clipboard.readText) {
            const plain = await navigator.clipboard.readText();
            return doSync(plain, '');
          }
          U.toast('浏览器未开放自动读取剪贴板，请直接点击下方输入框按 Ctrl+V 粘贴', 'warn');
          ta.focus();
        } catch (err) {
          U.toast('请直接点击下方输入框按 Ctrl+V 粘贴即可', 'warn');
          ta.focus();
        }
      };
      document.addEventListener('keydown', onEsc);
      document.body.appendChild(wrap);
      ta.focus();
    };

    root.querySelector('#y-paste-docs').onclick = () => {
      const raw = prompt('请粘贴已回收黄单单号（自动识别 HJF CCHF / OST CK / 不在帐 CK...-XXXX）：');
      if (!raw) return;
      const fulls = extractFullDocsFromText(raw);
      const borrows = extractCkBorrowDocs(raw);
      if (!fulls.length && !borrows.length) return U.toast('未检测到有效单据号', 'warn');
      const { hjfDocs, ostDocs } = splitDocsBySystem(fulls);
      hjfDocs.forEach(m => state.recoveredSet.add(m));
      ostDocs.forEach(m => recordOstSlip({ doc: m, pageLabel: '手动粘贴' }));
      borrows.forEach(b => recordOffLedgerSlip({ doc: b, date: extractDatesFromTextAndDocs('', [b])[0] || '', pageLabel: '手动粘贴', source: 'manual' }));
      applyYellowAndReasons();
      persistState();
      U.toast(`已回填「是」：HJF ${hjfDocs.length} / OST ${ostDocs.length} / 不在帐 ${borrows.length}`, 'success');
      renderModule(root);
    };

    // 标记回收（HJF/OST 16列表，含照片卡片就地 1 键核销）
    root.querySelectorAll('.y-mark-rec-btn').forEach(btn => {
      btn.onclick = () => {
        const doc = normalizeDocKey(btn.dataset.doc);
        if (!doc) return;
        const removeOcr = btn.dataset.removeOcr || '';
        state.recoveredSet.add(doc);
        if (removeOcr && normalizeDocKey(removeOcr) !== doc) {
          const prevImg = getDocPreview(removeOcr, '');
          if (prevImg && !docPreviewCache.has(doc)) setDocPreview(doc, prevImg);
          state.recoveredSet.delete(removeOcr);
          state.recoveredSet.delete(normalizeDocKey(removeOcr));
        }
        if (/^CK\d{10,22}$/.test(doc)) recordOstSlip({ doc, pageLabel: '人工标记' });
        state.manualConfirmList = state.manualConfirmList.filter(it => !it.candidates.some(c => c.doc === doc));
        applyYellowAndReasons();
        persistState();
        renderModule(root);
        U.toast(`✅ 已整单填「是」：${doc}`, 'success');
      };
    });

    // 照片卡片内联尾号快填（看完照片直接输后4位回车填「是」，不跳回顶部、不重置滚动条）
    root.querySelectorAll('.y-photo-tail-ok').forEach(btn => {
      btn.onclick = () => {
        const inp = btn.parentElement && btn.parentElement.querySelector('.y-photo-tail-inp');
        if (!inp) return;
        if (quickMarkByTailInput(inp.value, btn.dataset.removeOcr || '')) inp.value = '';
      };
    });
    root.querySelectorAll('.y-photo-tail-inp').forEach(inp => {
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (quickMarkByTailInput(inp.value, inp.dataset.removeOcr || '')) inp.value = '';
        }
      });
    });

    const moveOstDocToOff = (docKey) => {
      const k = normalizeDocKey(docKey);
      const item = state.ostRecoveredList.find(o => normalizeDocKey(o.doc) === k);
      if (!item) return false;
      state.ostRecoveredList = state.ostRecoveredList.filter(o => normalizeDocKey(o.doc) !== k);
      state.recoveredSet.delete(k);
      const cache = getDocPreview(item.doc, item.pageLabel);
      const pLabel = item.pageLabel || `移入_${item.doc}`;
      if (cache && pLabel) setDocPreview(pLabel, { ...cache, pageLabel: pLabel });
      recordOffLedgerSlip({
        date: item.date || '',
        dept: '',
        codes: item.codes || [],
        rawText: '',
        pageLabel: pLabel,
        note: `原单号: ${item.doc}`,
        source: 'pdf'
      });
      return true;
    };
    root.querySelectorAll('.y-ost-to-off').forEach(btn => {
      btn.onclick = () => {
        if (!moveOstDocToOff(btn.dataset.doc || '')) return;
        applyYellowAndReasons();
        persistState();
        renderModule(root);
        U.toast('已将该单移至「不在帐」页签', 'success');
      };
    });
    const btnMoveBadOst = root.querySelector('#y-ost-move-bad-off');
    if (btnMoveBadOst) {
      btnMoveBadOst.onclick = () => {
        const badDocs = state.ostRecoveredList.filter(o => !isLikelyOstErpDoc(o.doc)).map(o => o.doc);
        let moved = 0;
        badDocs.forEach(d => { if (moveOstDocToOff(d)) moved++; });
        if (moved > 0) {
          applyYellowAndReasons();
          persistState();
          renderModule(root);
          U.toast(`已一键将 ${moved} 张非 OST 单据移至「不在帐」`, 'success');
        }
      };
    }

    // 标记回收（不在帐表）
    root.querySelectorAll('.y-off-mark-rec').forEach(btn => {
      btn.onclick = () => {
        const idx = Number(btn.dataset.idx);
        if (!Number.isFinite(idx)) return;
        state.offManualRecRows[idx] = true;
        applyYellowAndReasons();
        persistState();
        renderModule(root);
        U.toast(`✅ 不在帐第 ${idx + 1} 行已填「是」`, 'success');
      };
    });
    root.querySelectorAll('.y-off-reason-chip').forEach(btn => {
      btn.onclick = () => {
        state.offReasons[btn.dataset.key] = btn.dataset.reason;
        applyYellowAndReasons();
        persistState();
        renderModule(root);
      };
    });
    root.querySelectorAll('.y-off-reason-inp').forEach(inp => {
      inp.onchange = () => {
        state.offReasons[inp.dataset.key] = inp.value.trim();
        applyYellowAndReasons();
        persistState();
        renderModule(root);
      };
    });

    // 人工确认 & 未识别页
    root.querySelectorAll('.y-confirm-amb').forEach(btn => {
      btn.onclick = () => {
        const doc = normalizeDocKey(btn.dataset.doc);
        if (doc) {
          state.recoveredSet.add(doc);
          if (/^CK\d{10,22}$/.test(doc)) recordOstSlip({ doc, pageLabel: '人工确认' });
        }
        state.manualConfirmList = state.manualConfirmList.filter(it => it.id !== btn.dataset.id);
        applyYellowAndReasons(); persistState(); renderModule(root);
      };
    });
    root.querySelectorAll('.y-dismiss-amb').forEach(btn => {
      btn.onclick = () => { state.manualConfirmList = state.manualConfirmList.filter(it => it.id !== btn.dataset.id); persistState(); renderModule(root); };
    });
    const btnClrAmb = root.querySelector('#y-clear-amb');
    if (btnClrAmb) btnClrAmb.onclick = () => { state.manualConfirmList = []; persistState(); renderModule(root); };

    // OST 分离池操作
    const btnCopyOst = root.querySelector('#y-copy-ost-docs');
    if (btnCopyOst) btnCopyOst.onclick = async () => {
      const ok = await U.copyText(state.ostRecoveredList.map(o => o.doc).join('\n'));
      U.toast(ok ? `✅ 已复制 ${state.ostRecoveredList.length} 个 OST (CK) 单号` : '复制失败', ok ? 'success' : 'error');
    };
    const btnClearOst = root.querySelector('#y-clear-ost-docs');
    if (btnClearOst) btnClearOst.onclick = () => { state.ostRecoveredList = []; persistState(); renderModule(root); };
    root.querySelectorAll('.y-del-ost').forEach(btn => {
      btn.onclick = () => { state.ostRecoveredList = state.ostRecoveredList.filter(o => o.doc !== btn.dataset.doc); persistState(); renderModule(root); };
    });

    // HJF 扫出单号池操作
    const btnCopyHjf = root.querySelector('#y-copy-hjf-docs');
    if (btnCopyHjf) btnCopyHjf.onclick = async () => {
      const docs = Array.from(state.recoveredSet).filter(d => !/^CK/i.test(d));
      const ok = await U.copyText(docs.join('\n'));
      U.toast(ok ? `✅ 已复制 ${docs.length} 个 HJF 单号` : '复制失败', ok ? 'success' : 'error');
    };
    root.querySelectorAll('.y-del-hjf').forEach(btn => {
      btn.onclick = () => {
        state.recoveredSet.delete(normalizeDocKey(btn.dataset.doc)); state.recoveredSet.delete(btn.dataset.doc);
        applyYellowAndReasons();
        persistState();
        renderModule(root);
      };
    });

    // 不在帐扫描池操作
    const btnOffAdd = root.querySelector('#y-off-add');
    if (btnOffAdd) {
      btnOffAdd.onclick = () => {
        const date = (root.querySelector('#y-off-date')?.value || '').trim();
        const dept = (root.querySelector('#y-off-dept')?.value || '').trim();
        const codesRaw = (root.querySelector('#y-off-codes')?.value || '').trim();
        const nameRaw = (root.querySelector('#y-off-doc')?.value || '').trim();
        const specRaw = (root.querySelector('#y-off-spec')?.value || '').trim();
        const unitRaw = (root.querySelector('#y-off-unit')?.value || '').trim();
        const qtyRaw = (root.querySelector('#y-off-qty')?.value || '').trim();
        if (!dept && !codesRaw && !nameRaw) return U.toast('请至少填写物资编码、名称或领用部门中的一项', 'warn');
        const codes = Array.from(new Set([...extractOffLedgerBinCodes(codesRaw), ...extractCodesFromText(codesRaw)]));
        const normCode = codes.length ? codes[0] : (codesRaw ? codesRaw.toUpperCase() : '');
        recordOffLedgerSlip({
          date,
          dept: dept || '不在帐领用',
          codes: codes.length ? codes : (codesRaw ? [codesRaw.toUpperCase()] : []),
          spec: specRaw,
          unit: unitRaw,
          qty: qtyRaw,
          items: [{ code: normCode, name: nameRaw, idName: '', spec: specRaw, unit: unitRaw, qty: qtyRaw }],
          rawText: [dept, codesRaw, nameRaw, specRaw].filter(Boolean).join(' '),
          pageLabel: '人工登记',
          note: nameRaw || codesRaw,
          source: 'manual'
        });
        applyYellowAndReasons(); persistState(); renderModule(root);
        U.toast('✅ 已按10列模板登记不在帐并自动匹配回填「是」', 'success');
      };
    }
    const btnOffAiRescan = root.querySelector('#y-off-ai-rescan');
    if (btnOffAiRescan) btnOffAiRescan.onclick = () => runAiRescanOffLedgerPhotos();
    root.querySelectorAll('.y-off-photo-mark-ok').forEach(btn => {
      btn.onclick = () => {
        const inp = btn.parentElement && btn.parentElement.querySelector('.y-off-photo-mark-inp');
        if (inp && quickMarkOffByKeyword(inp.value)) inp.value = '';
      };
    });
    root.querySelectorAll('.y-off-photo-mark-inp').forEach(inp => {
      inp.addEventListener('keydown', e => {
        if (e.key === 'Enter') {
          e.preventDefault();
          if (quickMarkOffByKeyword(inp.value)) inp.value = '';
        }
      });
    });
    root.querySelectorAll('.y-del-off').forEach(btn => {
      btn.onclick = () => { state.offLedgerList = state.offLedgerList.filter(o => o.id !== btn.dataset.id); applyYellowAndReasons(); persistState(); renderModule(root); };
    });
    const btnClearOff = root.querySelector('#y-clear-off');
    if (btnClearOff) btnClearOff.onclick = () => { state.offLedgerList = []; applyYellowAndReasons(); persistState(); renderModule(root); };
    const btnCopyOff = root.querySelector('#y-copy-off');
    if (btnCopyOff) btnCopyOff.onclick = async () => {
      const offRows = offSlipTo10ColRows(state.offLedgerList);
      const ok = await U.copyAsTSV(OFF_HEADERS_10, offRows, true);
      U.toast(ok ? `✅ 已按标准10列模板复制 ${offRows.length} 条不在帐记录` : '复制失败', ok ? 'success' : 'error');
    };

    // 未识别页操作
    const btnClrUnrecPages = root.querySelector('#y-clear-unrec-pages');
    if (btnClrUnrecPages) btnClrUnrecPages.onclick = () => { state.unrecognizedPages = []; unrecPreviewCache.clear(); clearImgCacheInIdb('unrec'); persistState(); renderModule(root); };
    root.querySelectorAll('.y-dismiss-unrec-page').forEach(btn => {
      btn.onclick = () => { state.unrecognizedPages = state.unrecognizedPages.filter(u => u.id !== btn.dataset.id); unrecPreviewCache.delete(btn.dataset.id); deleteImgCacheFromIdb('unrec', btn.dataset.id); persistState(); renderModule(root); };
    });
    root.querySelectorAll('.y-unrec-thumb').forEach(img => {
      img.onclick = () => openUnrecAssignModal(img.dataset.id, root);
    });
    root.querySelectorAll('.y-doc-thumb').forEach(el => {
      el.onclick = () => { const c = getDocPreview(el.dataset.key, el.dataset.fallback); if (c) showImageModal(el.dataset.title || '照片原图', c.fullUrl || c.thumbUrl); };
    });
    root.querySelectorAll('.y-unrec-to-off').forEach(btn => {
      btn.onclick = () => {
        const item = state.unrecognizedPages.find(u => u.id === btn.dataset.id);
        if (!item) return;
        const prevImg = getUnrecPreview(item.id, item.pageLabel);
        if (prevImg && item.pageLabel) {
          setDocPreview(item.pageLabel, { thumbUrl: prevImg.thumbUrl, fullUrl: prevImg.fullUrl || prevImg.thumbUrl, pageLabel: item.pageLabel });
        }
        recordOffLedgerSlip({ doc: '', date: item.dateHint || state.pdfDateInfo?.start || '', dept: '不在帐(人工归类)', codes: [], pageLabel: item.pageLabel, note: item.snippet?.slice(0, 40) || '', source: 'manual' });
        state.unrecognizedPages = state.unrecognizedPages.filter(u => u.id !== btn.dataset.id);
        unrecPreviewCache.delete(btn.dataset.id);
        deleteImgCacheFromIdb('unrec', btn.dataset.id);
        applyYellowAndReasons(); persistState(); renderModule(root);
      };
    });
    root.querySelectorAll('.y-unrec-to-doc').forEach(btn => {
      btn.onclick = () => openUnrecAssignModal(btn.dataset.id, root);
    });

    // 切换显示/隐藏已有文字
    const btnToggleFilled = root.querySelector('#y-toggle-filled-unrec');
    if (btnToggleFilled) btnToggleFilled.onclick = () => { state.showFilledUnrec = !state.showFilledUnrec; renderModule(root); };

    // 16列表未回收原因快填
    root.querySelectorAll('.chip-btn[data-reason]').forEach(btn => {
      btn.onclick = () => {
        state.unrecReasons[btn.dataset.doc] = btn.dataset.reason;
        applyYellowAndReasons(); persistState(); renderModule(root);
        U.toast(`已同步 [${btn.dataset.doc}] -> "${btn.dataset.reason}"`, 'success');
      };
    });
    root.querySelectorAll('.unrec-input:not(.y-off-reason-inp)').forEach(inp => {
      inp.onchange = () => {
        state.unrecReasons[inp.dataset.doc] = inp.value.trim();
        applyYellowAndReasons(); persistState(); renderModule(root);
      };
    });

    // 本表独立字体按钮（HJF / OST / 不在帐三表各自独立字体与格式）
    const btnPanelFont = root.querySelector('#y-panel-font-btn');
    if (btnPanelFont) {
      btnPanelFont.onclick = () => {
        syncActiveFormatScope();
        if (typeof WB.openFormatModal === 'function') WB.openFormatModal();
      };
    }

    // [HJF | KPS] 独立切换与数据隔离加载
    const switchYellowCompany = async nextMode => {
      if (state.scanning) return U.toast('正在扫描 PDF，请稍后再切换', 'warn');
      if (companyMode === nextMode) return;
      companyMode = nextMode;
      try { localStorage.setItem(COMPANY_MODE_KEY, companyMode); } catch {}
      resetStateForCompanySwitch();
      renderModule(root);
      await hydrateState();
      renderModule(root);
      const modeDesc = companyMode === 'kps' ? 'KPS (14列)' : (companyMode === 'ost_vnext' ? 'OST(新) (16列)' : `${companyMode.toUpperCase()} (16列)`);
      U.toast(`已切换至 ${modeDesc} 黄单回收台账`, 'info');
    };
    const btnDeskA = root.querySelector('#y-desk-a');
    const btnDeskB = root.querySelector('#y-desk-b');
    if (btnDeskA) btnDeskA.onclick = () => switchYellowCompany('hjf');
    if (btnDeskB) btnDeskB.onclick = () => switchYellowCompany('kps');
    const btnModeHjf = root.querySelector('#y-mode-hjf');
    const btnModeOstVn = root.querySelector('#y-mode-ost-vn');
    const btnModeKps = root.querySelector('#y-mode-kps');
    const btnModeBjl = root.querySelector('#y-mode-bjl');
    const btnModeCkm = root.querySelector('#y-mode-ckm');
    if (btnModeHjf) btnModeHjf.onclick = () => switchYellowCompany('hjf');
    if (btnModeOstVn) btnModeOstVn.onclick = () => switchYellowCompany('ost_vnext');
    if (btnModeKps) btnModeKps.onclick = () => switchYellowCompany('kps');
    if (btnModeBjl) btnModeBjl.onclick = () => switchYellowCompany('bjl');
    if (btnModeCkm) btnModeCkm.onclick = () => switchYellowCompany('ckm');

    // 复制与导出
    const OST_HEADERS_13 = ['出库单号', '出库日期', '仓库', '出库类别', '部门', '材料编码', '材料名称', '单位', '实发数量', '备注', '行备注', '是否配送', '黄单是否回收'];
    const isOst13Layout = rows => rows.length > 0 && rows.every(r => !U.cleanStr(r[0]) && !U.cleanStr(r[14]) && !U.cleanStr(r[15]));
    const useKps14Main = companyMode === 'kps' && state.activeTab === 'hjf';

    const mapStrikeRowKps14 = sr => sr ? [sr[1], sr[2], sr[3], sr[4], sr[5], sr[6], sr[7], sr[8], sr[9], sr[11], sr[12], sr[13], sr[10], sr[15]] : null;
    const btnCopyCol = root.querySelector('#y-copy-col');
    if (btnCopyCol) {
      btnCopyCol.onclick = async () => {
        const isOstTab = state.activeTab === 'ost';
        const activeRows = isOstTab ? state.ostRows : state.rows;
        const activeStrike = isOstTab ? (state.strikeOst || []) : (state.strikeHjf || []);
        const colIdx = useKps14Main ? 11 : ((isOstTab && isOst13Layout(activeRows)) ? 12 : 13);
        const singleColRows = activeRows.map(r => [String(r[13] ?? '').replace(/[\t\r\n]+/g, ' ')]);
        const singleStrike = activeStrike.some(Boolean) ? activeRows.map((_, i) => [!!(activeStrike[i] && activeStrike[i][13])]) : null;
        const ok = await U.copyAsTSV(null, singleColRows, false, colIdx, getSubFmtKey(state.activeTab), singleStrike);
        const fInfo = getSubFmtInfo(state.activeTab);
        U.toast(ok ? `✅ 已复制回收列（共 ${singleColRows.length} 行${fInfo.fmt ? ` · ${fInfo.label}` : ''}，1:1 对齐原行序）` : '复制失败', ok ? 'success' : 'error');
      };
    }

    const btnCopyAll = root.querySelector('#y-copy-all');
    if (btnCopyAll) {
      btnCopyAll.onclick = async () => {
        const isOstTab = state.activeTab === 'ost';
        const activeRows = isOstTab ? state.ostRows : state.rows;
        const activeStrike = isOstTab ? (state.strikeOst || []) : (state.strikeHjf || []);
        const hasStrike = activeStrike.some(Boolean);
        const fKey = getSubFmtKey(state.activeTab);
        if (useKps14Main) {
          const rows14 = activeRows.map(row16ToKps14);
          const s14 = hasStrike ? activeRows.map((_, i) => mapStrikeRowKps14(activeStrike[i])) : null;
          const ok = await U.copyAsTSV(KPS_HEADERS_14, rows14, false, 0, fKey, s14);
          U.toast(ok ? `✅ 已按 KPS 14 列顺序复制 ${rows14.length} 行` : '复制失败', ok ? 'success' : 'error');
        } else if (isOstTab && isOst13Layout(activeRows)) {
          const rows13 = activeRows.map(r => r.slice(1, 14));
          const s13 = hasStrike ? activeRows.map((_, i) => activeStrike[i] ? activeStrike[i].slice(1, 14) : null) : null;
          const ok = await U.copyAsTSV(OST_HEADERS_13, rows13, false, 0, fKey, s13);
          U.toast(ok ? `✅ 已按 OST 原表 13 列（A~M）复制 ${rows13.length} 行，粘贴回原表零错位` : '复制失败', ok ? 'success' : 'error');
        } else {
          const ok = await U.copyAsTSV(HEADERS_16, activeRows, false, 0, fKey, hasStrike ? activeStrike : null);
          U.toast(ok ? `✅ 已复制 ${activeRows.length} 行原序数据` : '复制失败', ok ? 'success' : 'error');
        }
      };
    }
    const btnCopyOffCol = root.querySelector('#y-copy-off-col');
    if (btnCopyOffCol) {
      btnCopyOffCol.onclick = async () => {
        const rc = state.offTableMeta.recCol;
        const singleColRows = state.offTableRows.map(r => [String(r[rc] ?? '').replace(/[\t\r\n]+/g, ' ')]);
        const offS = state.strikeOff || [];
        const singleStrike = offS.some(Boolean) ? state.offTableRows.map((_, i) => [!!(offS[i] && offS[i][rc])]) : null;
        const ok = await U.copyAsTSV(null, singleColRows, false, Math.max(0, rc), getSubFmtKey('off'), singleStrike);
        const fInfo = getSubFmtInfo('off');
        U.toast(ok ? `✅ 已复制不在帐回收列（共 ${singleColRows.length} 行${fInfo.fmt ? ` · ${fInfo.label}` : ''}，1:1 对齐原行序）` : '复制失败', ok ? 'success' : 'error');
      };
    }
    const btnCopyOffAll = root.querySelector('#y-copy-off-all');
    if (btnCopyOffAll) {
      btnCopyOffAll.onclick = async () => {
        const offS = state.strikeOff || [];
        const ok = await U.copyAsTSV(state.offTableHeaders, state.offTableRows, state.offTableMeta.hasHeader, 0, getSubFmtKey('off'), offS.some(Boolean) ? offS : null);
        U.toast(ok ? `✅ 已复制不在帐整表（${state.offTableRows.length} 行）` : '复制失败', ok ? 'success' : 'error');
      };
    }

    const btnExp = root.querySelector('#y-exp');
    if (btnExp) {
      btnExp.onclick = async () => {
        const activeMeta = rawXlsxMeta[state.activeTab];
        const activeRows = state.activeTab === 'ost' ? state.ostRows : (state.activeTab === 'off' ? state.offTableRows : state.rows);
        const activeRecIdx = state.activeTab === 'off' ? state.offTableMeta.recCol : 13;

        // 优先原表 100% 无损回填：直接加载用户上传的原 .xlsx，仅改写「黄单是否回收」列单元格，保留原表头/合并/列宽/公式/配色/打印设置
        if (window.ExcelJS && activeMeta && activeMeta.buf && activeRows.length && activeRows.length === activeMeta.origRowIndices.length) {
          try {
            const wb = new window.ExcelJS.Workbook();
            await wb.xlsx.load(activeMeta.buf.slice(0));
            const ws = wb.getWorksheet(activeMeta.sheetName) || wb.worksheets[0];
            if (ws && activeRecIdx >= 0 && Number.isFinite(Number(activeMeta.origRecCol)) && Number(activeMeta.origRecCol) >= 1) {
          const col1 = Number(activeMeta.origRecCol);
          if (activeMeta.recColAppended && activeMeta.hdrRow1 > 0) {
            const hdrRow = ws.getRow(activeMeta.hdrRow1);
            const hdrCell = hdrRow.getCell(col1);
            hdrCell.value = '黄单是否回收';
            if (col1 > 1) {
              const prevHdr = hdrRow.getCell(col1 - 1);
              try { if (prevHdr.style) hdrCell.style = JSON.parse(JSON.stringify(prevHdr.style)); } catch {}
            }
            const colObj = ws.getColumn(col1);
            if (!colObj.width || colObj.width < 14) colObj.width = 14;
          }
          let patched = 0;
          for (let i = 0; i < activeRows.length; i++) {
            const excelRowNum = Number(activeMeta.origRowIndices[i]);
            if (!Number.isFinite(excelRowNum) || excelRowNum < 1) continue;
            const newVal = U.cleanStr(activeRows[i][activeRecIdx]);
            const rowObj = ws.getRow(excelRowNum);
            const cell = rowObj.getCell(col1);
            const targetCell = (cell.isMerged && cell.master) ? cell.master : cell;
            const rawOld = targetCell.value;
            let oldVal = '';
            if (rawOld !== null && rawOld !== undefined) {
              if (typeof rawOld === 'object') {
                if (Array.isArray(rawOld.richText)) oldVal = U.cleanStr(rawOld.richText.map(t => t.text || '').join(''));
                else if (rawOld.result !== undefined) oldVal = U.cleanStr(rawOld.result);
                else if (rawOld.text !== undefined) oldVal = U.cleanStr(rawOld.text);
                else oldVal = U.cleanStr(rawOld);
              } else {
                oldVal = U.cleanStr(rawOld);
              }
            }
            if ((newVal && newVal !== oldVal) || (!targetCell.isMerged && (newVal !== oldVal || activeMeta.recColAppended))) {
              targetCell.value = newVal || null;
              if (activeMeta.recColAppended && col1 > 1) {
                const prev = rowObj.getCell(col1 - 1);
                try { if (prev.style) targetCell.style = JSON.parse(JSON.stringify(prev.style)); } catch {}
              }
              patched++;
            }
          }
              const outBuf = await wb.xlsx.writeBuffer();
              const baseName = String(activeMeta.fileName || '黄单表').replace(/\.xlsx$/i, '');
              const outName = `${baseName}_黄单核对结果.xlsx`;
              const blob = new Blob([outBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
              const a = document.createElement('a');
              a.href = URL.createObjectURL(blob);
              a.download = outName;
              document.body.appendChild(a);
              a.click();
              setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
              U.toast(`✅ 已在原表无损回填 ${patched} 处并导出：${outName}`, 'success');
              return;
            }
          } catch (err) {
            console.warn('[mod_yellow_slip] 原表无损回填失败，自动回退标准导出:', err);
          }
        }

        const sheets = [];
        if (state.rows.length) {
          if (companyMode === 'kps') {
            sheets.push({ name: 'KPS黄单核对结果', fmtKey: getSubFmtKey('hjf'), headers: KPS_HEADERS_14, rows: state.rows.map(row16ToKps14), textCols: [0, 1, 5, 13], numCols: [8], colWidths: KPS_COL_WIDTHS_14 });
          } else {
            const shBrand = companyMode === 'ost_vnext' ? 'OST(新)' : companyMode.toUpperCase();
            sheets.push({ name: `${shBrand}黄单核对结果`, fmtKey: getSubFmtKey('hjf'), headers: HEADERS_16, rows: state.rows, textCols: [1, 2, 6, 15], numCols: [9], colWidths: COL_WIDTHS });
          }
        }
        if (state.ostRows.length) {
          if (isOst13Layout(state.ostRows)) {
            sheets.push({ name: 'OST黄单核对结果', fmtKey: getSubFmtKey('ost'), headers: OST_HEADERS_13, rows: state.ostRows.map(r => r.slice(1, 14)), textCols: [0, 1, 5], numCols: [8], colWidths: COL_WIDTHS.slice(1, 14) });
          } else {
            sheets.push({ name: 'OST黄单核对结果', fmtKey: getSubFmtKey('ost'), headers: HEADERS_16, rows: state.ostRows, textCols: [1, 2, 6, 15], numCols: [9], colWidths: COL_WIDTHS });
          }
        }
        if (state.offTableRows.length) {
          const isStd10 = state.offTableHeaders.length === 10 && state.offTableHeaders[0] === '领用日期';
          sheets.push({
            name: '不在帐黄单核对结果',
            fmtKey: getSubFmtKey('off'),
            headers: state.offTableHeaders,
            rows: state.offTableRows,
            textCols: [state.offTableMeta.docCol, state.offTableMeta.codeCol, state.offTableMeta.dateCol].filter(i => i >= 0),
            numCols: state.offTableMeta.qtyCol >= 0 ? [state.offTableMeta.qtyCol] : [],
            colWidths: isStd10 ? OFF_COL_WIDTHS_10 : undefined
          });
        }
        if (state.ostRecoveredList.length) sheets.push({ name: 'OST_CK分离单号', fmtKey: getSubFmtKey('ost'), headers: ['OST单据号(CK)', '识别日期', '来源页', '状态'], rows: state.ostRecoveredList.map(o => [o.doc, o.date || '', o.pageLabel || '', '是']), textCols: [0, 1], colWidths: [24, 14, 28, 10] });
        if (state.offLedgerList.length) sheets.push({ name: '不在帐扫出清单', fmtKey: getSubFmtKey('off'), headers: OFF_HEADERS_10, rows: offSlipTo10ColRows(state.offLedgerList), textCols: [0, 1], numCols: [6], colWidths: OFF_COL_WIDTHS_10 });
        if (!sheets.length) return;
        const outName = companyMode === 'hjf' ? '黄单回收核对结果.xlsx' : `${companyMode === 'ost_vnext' ? 'OST(新)' : companyMode.toUpperCase()}黄单回收核对结果.xlsx`;
        U.exportWorkbook(sheets, outName);
        U.toast(`已导出：${outName}`, 'success');
      };
    }

    const fltSel = root.querySelector('#y-filter');
    if (fltSel) fltSel.onchange = e => { state.filterMode = e.target.value; state.page = 1; renderModule(root); };
    const dtStartInp = root.querySelector('#y-date-start');
    const dtEndInp = root.querySelector('#y-date-end');
    const dtResetBtn = root.querySelector('#y-date-reset');
    if (dtStartInp) dtStartInp.onchange = e => { state.viewDateStart = e.target.value || ''; state.page = 1; persistState(); renderModule(root); };
    if (dtEndInp) dtEndInp.onchange = e => { state.viewDateEnd = e.target.value || ''; state.page = 1; persistState(); renderModule(root); };
    if (dtResetBtn) dtResetBtn.onclick = () => { state.viewDateStart = ''; state.viewDateEnd = ''; state.page = 1; persistState(); renderModule(root); };

    // 渲染当前页签表格
    const tblBox = root.querySelector('#y-table-box');
    if (tblBox) {
      if (state.activeTab === 'hjf' || state.activeTab === 'ost') {
        const isOstTab = state.activeTab === 'ost';
        const activeRows = isOstTab ? state.ostRows : state.rows;
        const activeStrike = isOstTab ? (state.strikeOst || []) : (state.strikeHjf || []);
        const useOst13 = isOstTab && isOst13Layout(activeRows);
        const displayIndices = [];
        for (let i = 0; i < activeRows.length; i++) {
          const r = activeRows[i];
          if (!isRowInViewDateRange(r[2])) continue;
          if (state.filterMode === 'delivery' && r[12] !== '是') continue;
          if (state.filterMode === 'rec' && !isRecYesVal(r[13])) continue;
          if (state.filterMode === 'unrec' && isRecYesVal(r[13])) continue;
          displayIndices.push(i);
        }
        const displayRows = displayIndices.map(i => activeRows[i]);

        const recColIdx = useKps14Main ? 11 : (useOst13 ? 12 : 13);
        const delivColIdx = useKps14Main ? 10 : (useOst13 ? 11 : 12);
        const renderHeaders = useKps14Main ? KPS_HEADERS_14 : (useOst13 ? OST_HEADERS_13 : HEADERS_16);
        const renderRows = useKps14Main ? displayRows.map(row16ToKps14) : (useOst13 ? displayRows.map(r => r.slice(1, 14)) : displayRows);
        const renderStrikes = displayIndices.map(i => {
          const sr = activeStrike[i];
          if (!sr) return null;
          if (useKps14Main) return mapStrikeRowKps14(sr);
          if (useOst13) return sr.slice(1, 14);
          return sr;
        });
        U.renderPagedTable(tblBox, {
          headers: renderHeaders,
          rows: renderRows,
          page: state.page,
          pageSize: 100,
          rowClassFn: row => (isRecYesVal(row[recColIdx]) ? 'row-ok' : (!U.cleanStr(row[recColIdx]) ? 'row-warn' : '')),
          cellRenderFn: (val, row, absIdx, cIdx) => {
            let html;
            if (cIdx === recColIdx && isRecYesVal(val)) html = `<span class="pill pill-green">是</span>`;
            else if (cIdx === recColIdx && val) html = `<span class="pill pill-orange">${U.escHtml(val)}</span>`;
            else if (cIdx === recColIdx && !val) html = `<span style="color:#dc2626;font-weight:600;">待回收${row[delivColIdx] === '是' ? '' : '(自取)'}</span>`;
            else html = U.escHtml(val);
            return (renderStrikes[absIdx] && renderStrikes[absIdx][cIdx]) ? `<s>${html}</s>` : html;
          },
          onPageChange: pg => { state.page = pg; renderModule(root); }
        });
        applyPanelFontToBox(tblBox, state.activeTab);
      } else if (state.activeTab === 'off') {
        const rc = state.offTableMeta.recCol;
        const dc = state.offTableMeta.delivCol;
        const offDc = state.offTableMeta && state.offTableMeta.dateCol >= 0 ? state.offTableMeta.dateCol : 0;
        const offS = state.strikeOff || [];
        const displayIndices = [];
        for (let i = 0; i < state.offTableRows.length; i++) {
          const r = state.offTableRows[i];
          if (!isRowInViewDateRange(r[offDc])) continue;
          if (rc >= 0 && state.filterMode === 'rec' && !isRecYesVal(r[rc])) continue;
          if (rc >= 0 && state.filterMode === 'unrec' && isRecYesVal(r[rc])) continue;
          displayIndices.push(i);
        }
        const displayRows = displayIndices.map(i => state.offTableRows[i]);

        U.renderPagedTable(tblBox, {
          headers: state.offTableHeaders.length ? state.offTableHeaders : OFF_HEADERS_10,
          rows: state.offTableRows.length ? displayRows : [['暂无数据', '', '', '', '', '', '', '', '', '']],
          page: state.page,
          pageSize: 100,
          rowClassFn: row => (rc >= 0 && isRecYesVal(row[rc]) ? 'row-ok' : (rc >= 0 && !U.cleanStr(row[rc]) ? 'row-warn' : '')),
          cellRenderFn: (val, row, absIdx, cIdx) => {
            let html;
            if (cIdx === rc && isRecYesVal(val)) html = `<span class="pill pill-green">是</span>`;
            else if (cIdx === rc && val) html = `<span class="pill pill-orange">${U.escHtml(val)}</span>`;
            else if (cIdx === rc && !val && state.offTableRows.length) html = `<span style="color:#dc2626;font-weight:600;">待回收${dc >= 0 && U.cleanStr(row[dc]) === '是' ? '' : '(自取)'}</span>`;
            else html = U.escHtml(val);
            const origIdx = displayIndices[absIdx];
            return (state.offTableRows.length && offS[origIdx] && offS[origIdx][cIdx]) ? `<s>${html}</s>` : html;
          },
          onPageChange: pg => { state.page = pg; renderModule(root); }
        });
        applyPanelFontToBox(tblBox, 'off');
      }
    }

    // 恢复滚动位置（含所有照片列表、未回收快填栏、表格与主窗口，彻底防止填写后滑动条重置）
    const restoreScroll = () => {
      prevScrollMap.forEach((pos, sid) => {
        const el = root.querySelector(`[data-scroll-id="${sid}"]`);
        if (!el) return;
        if (pos.top > 0) el.scrollTop = pos.top;
        if (pos.left > 0) el.scrollLeft = pos.left;
      });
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

  // 支持在「黄单回收核对」页面空白处直接按 Ctrl + V 粘贴 WPS/金山文档/Excel 表格（自动识别整表覆盖或新行追加，不用每次导文件）
  if (typeof document !== 'undefined' && !window.__wbYellowDirectPasteBound) {
    window.__wbYellowDirectPasteBound = true;
    document.addEventListener('paste', async e => {
      if (WB.activeModId !== 'mod_yellow_slip') return;
      const hasVisibleModal = Array.from(document.querySelectorAll('.modal-overlay, #y-paste-modal, #y-img-modal')).some(el => {
        const st = getComputedStyle(el);
        return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
      });
      if (hasVisibleModal) return;
      const ae = document.activeElement;
      const tag = (ae && ae.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (ae && ae.isContentEditable)) return;
      const plain = e.clipboardData ? e.clipboardData.getData('text/plain') : '';
      const html = e.clipboardData ? e.clipboardData.getData('text/html') : '';
      // 仅当剪贴板是表格数据（含制表符或多列 HTML 表格）时拦截接管
      const looksLikeTable = (plain && plain.includes('\t')) || (html && /<table[\s>]/i.test(html));
      if (!looksLikeTable) return;
      e.preventDefault();
      try {
        const aoa = parseClipboardTableToAoa(plain, html);
        if (!aoa.length || (aoa[0] && aoa[0].length < 3)) return;
        await loadYellowTableFromAoa(aoa, 'auto', 'Ctrl+V直贴同步', 'auto');
        refreshIfVisible();
      } catch (err) {
        U.toast('直贴同步失败：' + err.message, 'error');
      }
    });
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
      window.addEventListener('wb-fmt-changed', e => {
        const key = e && e.detail && e.detail.key || '';
        if (key.startsWith('mod_yellow_slip')) refreshIfVisible();
      });
    }
  }

  if (WB.Bus && typeof WB.Bus.on === 'function') {
    WB.Bus.on('yellow:ledger-updated', async payload => {
      if (!payload || payload.storeKey !== getYellowStoreKey()) return;
      if (state.scanning) return;
      state._hydrated = false;
      await hydrateState();
      applyYellowAndReasons();
      refreshIfVisible();
    });
  }

  if (WB.Trash) {
    WB.Trash.registerRestorer('mod_yellow_slip', async (item, opts = {}) => {
      const p = item.payload || {};
      const act = item.restoreAction;
      const targetCo = p.companyMode || 'hjf';
      const prevCo = companyMode;
      if (targetCo !== companyMode) {
        companyMode = targetCo;
        state._hydrated = false;
      }
      await hydrateState();
      if (act === 'ys_hjf_table' || act === 'ys_all') {
        state.rows = Array.isArray(p.rows) ? p.rows : [];
        state.origRecHjf = Array.isArray(p.origRecHjf) ? p.origRecHjf : [];
        state.strikeHjf = Array.isArray(p.strikeHjf) ? p.strikeHjf : [];
        state.sourceName = p.sourceName || '';
        state.hasHeaderInSource = !!p.hasHeaderInSource;
      }
      if (act === 'ys_ost_table' || act === 'ys_all') {
        state.ostRows = Array.isArray(p.ostRows) ? p.ostRows : [];
        state.origRecOst = Array.isArray(p.origRecOst) ? p.origRecOst : [];
        state.strikeOst = Array.isArray(p.strikeOst) ? p.strikeOst : [];
        state.ostSourceName = p.ostSourceName || '';
        state.ostHasHeader = !!p.ostHasHeader;
      }
      if (act === 'ys_off_table' || act === 'ys_all') {
        state.offTableHeaders = Array.isArray(p.offTableHeaders) ? p.offTableHeaders : [];
        state.offTableRows = Array.isArray(p.offTableRows) ? p.offTableRows : [];
        state.origRecOff = Array.isArray(p.origRecOff) ? p.origRecOff : [];
        state.strikeOff = Array.isArray(p.strikeOff) ? p.strikeOff : [];
        state.offTableSourceName = p.offTableSourceName || '';
        state.offManualRecRows = p.offManualRecRows || {};
        state.offReasons = p.offReasons || {};
      }
      if (act === 'ys_pdf_results' || act === 'ys_all') {
        state.scannedPdfNames = Array.isArray(p.scannedPdfNames) ? p.scannedPdfNames : [];
        state.recoveredSet = new Set(Array.isArray(p.recoveredArr) ? p.recoveredArr : []);
        state.ostRecoveredList = Array.isArray(p.ostRecoveredList) ? p.ostRecoveredList : [];
        state.offLedgerList = Array.isArray(p.offLedgerList) ? p.offLedgerList : [];
        state.manualConfirmList = Array.isArray(p.manualConfirmList) ? p.manualConfirmList : [];
        if (p.pdfDateInfo) state.pdfDateInfo = p.pdfDateInfo;
      }
      applyYellowAndReasons();
      persistState();
      if (!opts.jump && prevCo !== companyMode) {
        companyMode = prevCo;
        state._hydrated = false;
        await hydrateState();
      }
      if (activeRoot && activeRoot.isConnected) renderModule(activeRoot);
      return { ok: true, msg: item.title };
    });
  }

  WB.register({
    id: 'mod_yellow_slip',
    icon: '📄',
    title: '黄单回收核对',
    onShow() {
      syncActiveFormatScope();
    },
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
