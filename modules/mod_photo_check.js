/**
 * 模块 3：HJF 出库扫描 PDF 自动核对（直连 HJF「历史出库底表总账」· 按日期/日期区间精准锁定核对）
 * 核心口径：
 * 1. 彻底独立于【16列精简与自取】，直接对接【HJF 出库核算 -> 2. 历史出库底表（总账可编辑）】（自动直读同源 IndexedDB，亦支持手动导入《HJF物资出库总账.xlsx》）。
 * 2. 严格按日期区间锁定范围（支持单日如 27 号，或区间如 27~28 号；导入 PDF 时亦自动识别单据日期/文件名日期锁定范围，绝不串核其他日期）。
 * 3. 自动剔除含丁烷气罐在内的全部气体；平台后台双核 OCR 自动按物料编码/日期核销，人工只需复核「未检索到」的单据。
 */
(function () {
  'use strict';
  const U = WB.Utils;
  const SCHEMA_VER = 3;
  const COMPANY_MODE_KEY = 'wb_photo_company_mode_v1';
  const VALID_PHOTO_MODES = ['hjf', 'ost_vnext', 'kps', 'bjl', 'ckm'];
  const _pcSavedMode = localStorage.getItem(COMPANY_MODE_KEY);
  let companyMode = VALID_PHOTO_MODES.includes(_pcSavedMode) ? _pcSavedMode : 'hjf';
  const getPhotoStoreKey = () => {
    if (companyMode === 'kps') return 'kps_photo_check_db';
    if (companyMode === 'bjl') return 'bjl_photo_check_db';
    if (companyMode === 'ckm') return 'ckm_photo_check_db';
    if (companyMode === 'ost_vnext') return 'ost_vnext_photo_check_db';
    return 'mod_photo_check';
  };
  const getLedgerCfg = () => {
    if (companyMode === 'kps') return { dbName: 'KPS_Ledger_DB_v1', masterKey: 'kps_master_records_v1', fallback16Key: 'kps_14col_dedup_v1', brand: 'KPS' };
    if (companyMode === 'bjl') return { dbName: '', masterKey: '', fallback16Key: 'bjl_16col_dedup_v1', brand: 'BJL' };
    if (companyMode === 'ckm') return { dbName: '', masterKey: '', fallback16Key: 'ckm_16col_dedup_v1', brand: 'CKM' };
    if (companyMode === 'ost_vnext') return { dbName: 'OST_Ledger_DB_v1', masterKey: 'ost_vnext_master_records_v1', fallback16Key: 'ost_vnext_16col_dedup_v1', brand: 'OST(新)' };
    return { dbName: 'HJF_Ledger_DB_v292', masterKey: 'hjf_master_records_v292', fallback16Key: 'mod_16col_yellow', brand: 'HJF' };
  };

  const GAS_KEYWORDS = ['氧气', '乙炔', '二氧化碳', '氩气', '氮气', '丙烷', '液化气', '混合气', '丁烷气', '丁烷'];
  const DOC_REGEX = /(?:CCHF|CCKP|CK)\d{10,22}/gi;
  const FUZZY_DOC_REGEX = /(?:[CGOQ0]{2}(?:[HN][FEP]|[KX][PF])|C[KH])\s*[0-9OIL]{10,22}/gi;

  /** 合法物料编码判定：支持 10~11 位 ERP 编码（05000.../1001P...）与不在帐 3~7 位短编码（0415/E010203/P224/0B21） */
  function isValidMaterialCode(code) {
    const c = String(code || '').trim().toUpperCase();
    if (!c) return false;
    if (/^0[1-9]\d{8,10}$/.test(c) || /^1001?P\d{5,12}$/i.test(c)) return true;
    if (/^[A-Z]\d{5,6}$/.test(c)) return true;               // E010203 / D050301 / A030401
    if (/^0\d{3}$/.test(c) && c !== '0000') return true;     // 0415 / 0343 / 0021
    if (/^(?:[A-Z]\d{2,4}|0[A-Z]\d{2,4}|[A-Z]{2}\d{2,4})$/.test(c)) return true; // P224 / 0B21
    return false;
  }

  /** 判断 OCR 文本是否属于《物资领用单 / Borrow List》不在帐手工单版式 */
  function isBorrowListText(rawText) {
    const t = String(rawText || '');
    return /物资领用单|Borrow\s*List|Borrowin|Material\s*coding|印尼语|存货位置|CK20\d{6}\s*[-_—–·]/i.test(t)
      || (/\bDescription\b/i.test(t) && /\bIndonesia\b/i.test(t));
  }

  /** OCR 抗噪编码提取：同时抓取 10~11 位 ERP 编码 + 3~7 位不在帐短编码（0415/E010203/P224/0B21），绝不把右侧数量粘进编码 */
  function extractCodesFromText(rawText) {
    const out = new Set();
    const text = String(rawText || '');
    const upper = text.toUpperCase();
    const normChunk = s => String(s || '')
      .replace(/[OQD]/gi, '0')
      .replace(/[IlL|]/g, '1')
      .replace(/S/gi, '5')
      .replace(/B/gi, '8')
      .replace(/G/gi, '6')
      .replace(/Z/gi, '2');

    const stripEdgeBorders = s => String(s || '').replace(/^[|\[\](){}!_]+|[|\[\](){}!_]+$/g, '');

    // 1) 原文直接抓标准 10~11 位前导 0 编码 & 1001P 编码（兼容紧贴表格竖线 |05000102917|）
    (text.match(/(?<!\d)0[1-9]\d{8,9}(?!\d)/g) || []).forEach(c => out.add(c));
    (upper.match(/\b1001?P\d{5,12}\b/g) || []).forEach(c => out.add(c));

    // 2) 不在帐字母+数字短编码（E010203 / D050301 / A030401）
    (upper.match(/(?<![A-Z0-9])[A-Z][0-9OILQD]{5,6}(?![A-Z0-9])/g) || []).forEach(tok => {
      const fixed = tok[0] + tok.slice(1).replace(/[OQD]/g, '0').replace(/[IL]/g, '1');
      if (/^[A-Z]\d{5,6}$/.test(fixed)) out.add(fixed);
    });

    // 3) 不在帐《物资领用单 Borrow List》4 位前导 0 短编码（如 0415 / 0343 / 0021）
    if (isBorrowListText(text)) {
      const noBorrowDoc = upper.replace(/C[KHX]\s*20\d{6}\s*[-_—–~·]\s*[0-9A-Z]{3,12}/g, ' ');
      (noBorrowDoc.match(/(?<![A-Z0-9:-])0\d{3}(?![A-Z0-9:-])/g) || []).forEach(c => {
        if (c !== '0000') out.add(c);
      });
    }

    // 4) 逐行容错纠偏：先剥离表格竖线边框，再抓连续/拆断词元，绝不把右侧数量粘进编码
    const lines = text.split(/[\r\n]+/);
    for (const line of lines) {
      const stripped = line.replace(/(?:[CGOQ0]{2}(?:[HN][FEP]|[KX][PF])|C[KH])\s*[0-9OIL\-]{8,24}/gi, ' ');

      // 4a) 连续 10~14 位（允许左右紧贴表格竖线 | 或边框误读字符 !/l/I）
      const solidTokens = stripped.match(/[0-9OQDIlLSBGZ|!\[\]()]{10,14}/g) || [];
      for (const rawTok of solidTokens) {
        const tok = stripEdgeBorders(rawTok);
        if (!tok) continue;
        const n = normChunk(tok);
        if (/^0[1-9]\d{8,9}$/.test(n)) {
          out.add(n);
        } else if (/^[1-9]000\d{6}$/.test(n)) {
          // 11位 ERP 编码漏掉首位 0（如 5000102917 -> 05000102917, 1000123456 -> 01000123456）
          out.add('0' + n);
        } else if (/^[356789]00\d{7}$/.test(n)) {
          out.add('0' + n);
        } else {
          // 若紧贴竖线被识别成首/尾的 l/I/1（如 l05000102917 或 05000102917I），仅剥离有边框误读特征的一侧
          const trimL = /^[|!lI]/.test(tok) ? tok.slice(1) : tok;
          const trimR = /[|!lI]$/.test(trimL) ? trimL.slice(0, -1) : trimL;
          const nTrimL = normChunk(trimL);
          const nTrimR = normChunk(trimR);
          const nTrimLR = normChunk(trimL.replace(/[|!lI]$/, ''));
          if (/^0[1-9]\d{8,9}$/.test(nTrimL)) out.add(nTrimL);
          else if (/^0[1-9]\d{8,9}$/.test(nTrimR)) out.add(nTrimR);
          else if (/^0[1-9]\d{8,9}$/.test(nTrimLR)) out.add(nTrimLR);
        }
      }

      // 4b) 中间被 OCR 拆出 1~3 个空格或点/短横的 10~11 位编码（如 "07000 002102" / "05000  102917" / "05000.102917"）
      const splitTokens = stripped.match(/[0OQ][1-9OQDIlLSBGZ|][0-9OQDIlLSBGZ|]{1,5}[\s._-]{1,3}[0-9OQDIlLSBGZ|]{4,8}/g) || [];
      for (const tok of splitTokens) {
        const n = normChunk(tok.replace(/[\s._-]+/g, ''));
        if (/^0[1-9]\d{8,9}$/.test(n)) out.add(n);
      }
    }
    return Array.from(out);
  }

  /** 判断 OCR 识别到的编码与台账编码的匹配度：长码精确=10 / 1位误差或后6位=6；短码严格精确=10 */
  function codeMatchScore(tCode, pCodes) {
    if (!tCode || !pCodes || !pCodes.length) return 0;
    const tUp = String(tCode).trim().toUpperCase();
    if (pCodes.some(pc => String(pc || '').trim().toUpperCase() === tUp)) return 10;
    const tLen = tUp.length;
    if (tLen < 9) return 0; // 短编码（3~8位）严禁模糊匹配，防止 0415 误碰 0416
    const tTail6 = tUp.slice(-6);
    for (const pcRaw of pCodes) {
      const pc = String(pcRaw || '').trim().toUpperCase();
      if (pc === tUp) return 10;
      if (pc.length === tLen && tLen >= 10) {
        let diff = 0;
        for (let i = 0; i < tLen; i++) {
          if (pc[i] !== tUp[i]) {
            diff++;
            if (diff > 1) break;
          }
        }
        if (diff === 1) return 6;
      }
      if (tTail6 && pc.length >= 9 && pc.slice(-6) === tTail6 && pc[0] === tUp[0]) {
        return 6;
      }
    }
    return 0;
  }

  function extractDocsFromText(rawText) {
    const out = new Set();
    const compact = String(rawText || '').replace(/[\r\n\t ]+/g, '');
    (compact.match(DOC_REGEX) || []).forEach(m => out.add(m.toUpperCase()));
    (String(rawText || '').match(FUZZY_DOC_REGEX) || []).forEach(m => {
      const s = m.replace(/\s+/g, '').toUpperCase();
      if (s.length >= 14 && /^[CGOQ0]{2}[KX][PF]/.test(s)) {
        const digits = s.slice(4).replace(/O/g, '0').replace(/[IL]/g, '1');
        if (/^\d{10,22}$/.test(digits)) out.add('CCKP' + digits);
      } else if (s.length >= 14 && /^[CGOQ0]{2}[HN][FEP]/.test(s)) {
        const digits = s.slice(4).replace(/O/g, '0').replace(/[IL]/g, '1');
        if (/^\d{10,22}$/.test(digits)) out.add('CCHF' + digits);
      } else if (s.length >= 12 && /^CK/.test(s)) {
        const digits = s.slice(2).replace(/O/g, '0').replace(/[IL]/g, '1');
        if (/^\d{10,22}$/.test(digits)) out.add('CK' + digits);
      }
    });
    return Array.from(out);
  }

  function extractDatesFromPage(rawText, docs) {
    const out = new Set();
    // 1. 从 CCHF / CCKP / CK 单号提取精确日期
    (docs || []).forEach(d => {
      const m = d.match(/(?:CCHF|CCKP|CK)(20\d{2})(\d{2})(\d{2})/);
      if (m) out.add(`${m[1]}-${m[2]}-${m[3]}`);
    });
    // 2. 从正文提取 2026-11-27
    (String(rawText || '').match(/20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}/g) || []).forEach(s => {
      const norm = U.formatDate(s);
      if (/^20\d{2}-\d{2}-\d{2}$/.test(norm)) out.add(norm);
    });
    return Array.from(out).sort();
  }

  /** 从 PDF 文件名智能解析日期范围（如 "11.27.pdf" / "11.27-11.28.pdf" / "11.27-28.pdf" / "27-28日.pdf" / "27号.pdf" / "2026-11-27.pdf"） */
  function detectDateRangeFromFileNames(fileNames, availDates) {
    if (!availDates || !availDates.length) return null;
    const latestYear = availDates[0].slice(0, 4);
    const latestMonth = availDates[0].slice(5, 7);
    const hits = new Set();
    const tryAdd = (y, m, d) => {
      const cand = `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
      if (availDates.includes(cand)) hits.add(cand);
    };

    for (const fn of fileNames) {
      // 1. 匹配 YYYY-MM-DD / YYYY.MM.DD
      (fn.match(/20\d{2}[.\-_]\d{1,2}[.\-_]\d{1,2}/g) || []).forEach(s => {
        const d = U.formatDate(s);
        if (availDates.includes(d)) hits.add(d);
      });
      // 2. 匹配 MM.DD-DD 或 M月D-D日（同月区间）
      const sameMonthRange = fn.match(/(\d{1,2})[.\-_月](\d{1,2})\s*[-~至到]\s*(\d{1,2})(?=[日号\D]|$)/g) || [];
      sameMonthRange.forEach(tok => {
        const m = tok.match(/(\d{1,2})[.\-_月](\d{1,2})\s*[-~至到]\s*(\d{1,2})/);
        if (m) {
          tryAdd(latestYear, m[1], m[2]);
          tryAdd(latestYear, m[1], m[3]);
        }
      });
      // 3. 匹配 MM.DD / M月D日
      const mdMatches = fn.match(/(?:^|[^\d])(\d{1,2})[.\-_月](\d{1,2})(?=[日号\D]|$)/g) || [];
      mdMatches.forEach(tok => {
        const m = tok.match(/(\d{1,2})[.\-_月](\d{1,2})/);
        if (m) tryAdd(latestYear, m[1], m[2]);
      });
      // 4. 兜底：若前面未命中，匹配纯日区间如 "27-28日" / "27~28号" 或单日 "27号" / "27日"
      if (hits.size === 0) {
        const dRange = fn.match(/(?:^|[^\d])(\d{1,2})\s*[-~至到]\s*(\d{1,2})\s*[日号]/g) || [];
        dRange.forEach(tok => {
          const m = tok.match(/(\d{1,2})\s*[-~至到]\s*(\d{1,2})/);
          if (m) {
            tryAdd(latestYear, latestMonth, m[1]);
            tryAdd(latestYear, latestMonth, m[2]);
          }
        });
        const dSingle = fn.match(/(?:^|[^\d])(\d{1,2})\s*[日号]/g) || [];
        dSingle.forEach(tok => {
          const m = tok.match(/(\d{1,2})/);
          if (m) tryAdd(latestYear, latestMonth, m[1]);
        });
      }
    }
    const sorted = Array.from(hits).sort();
    if (!sorted.length) return null;
    return { start: sorted[0], end: sorted[sorted.length - 1] };
  }

  let activeRoot = null;
  let ocrWorkers = null;

  let state = {
    tickets: [],          // [{ id, key, date, dept, rec, wh, tag, items: [{code,name,qty,unit}], checked, matchType: ''|'auto'|'manual', matchedPage: 0, matchedDoc: '' }]
    availDates: [],       // 降序排列的 HJF 业务日期列表
    startDate: '',        // 核对起始日期（YYYY-MM-DD）
    endDate: '',          // 核对结束日期（YYYY-MM-DD）
    sourceLabel: '',      // 数据来源（直连 HJF 历史底表总账 / 手动导入总账文件）
    pdfNames: [],         // 已载入/同步的 PDF 文件名列表
    pdfPages: [],         // [{ pageNum, fileName, url, docs: [], codes: [], dates: [], matchedTicketIds: [] }]
    activePageIdx: 0,
    onlyUnmatchedPages: false,
    auditFilter: 'unmatched', // 'unmatched' | 'done' | 'all'
    scanning: false,
    scanLog: '',
    manualFileLoaded: false,
    _hydrated: false
  };

  function setGlobalBgPill(text, show = true, done = false) {
    const el = document.getElementById('wb-bg-pill');
    if (!el) return;
    if (!show) { el.style.display = 'none'; return; }
    el.dataset.targetMod = 'mod_photo_check';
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

  function resetStateForCompanySwitch() {
    state.tickets = [];
    state.availDates = [];
    state.startDate = '';
    state.endDate = '';
    state.sourceLabel = '';
    state.pdfNames = [];
    state.pdfPages = [];
    state.activePageIdx = 0;
    state.auditFilter = 'unmatched';
    state.scanLog = '';
    state.manualFileLoaded = false;
    state._hydrated = false;
  }

  const PHOTO_PAGES_IDB = 'WB_PhotoCheck_Pages_v1';
  const getPagesLocalKey = () => `${companyMode}_pages`;

  function openPhotoPagesDb() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'));
      const req = indexedDB.open(PHOTO_PAGES_IDB, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('pages')) req.result.createObjectStore('pages');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function savePdfPagesLocal() {
    try {
      const db = await openPhotoPagesDb();
      const snapshot = (state.pdfPages || []).map(p => ({
        pageNum: p.pageNum,
        fileName: p.fileName,
        url: p.url,
        docs: p.docs || [],
        codes: p.codes || [],
        dates: p.dates || [],
        aiMeta: p.aiMeta || null,
        matchReason: p.matchReason || '',
        matchedTicketIds: p.matchedTicketIds || []
      }));
      await new Promise((resolve, reject) => {
        const tx = db.transaction('pages', 'readwrite');
        tx.objectStore('pages').put(snapshot, getPagesLocalKey());
        tx.oncomplete = () => resolve(true);
        tx.onerror = () => reject(tx.error);
      });
    } catch (_) {}
  }

  async function loadPdfPagesLocal() {
    try {
      const db = await openPhotoPagesDb();
      const arr = await new Promise((resolve, reject) => {
        const tx = db.transaction('pages', 'readonly');
        const req = tx.objectStore('pages').get(getPagesLocalKey());
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => reject(req.error);
      });
      return arr;
    } catch (_) {
      return [];
    }
  }

  // 扫描中拦截误刷新，防止 OCR 进程被意外打断（已扫完的页会自动落盘到本地缓存）
  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function') {
    window.addEventListener('beforeunload', e => {
      if (state.scanning) {
        e.preventDefault();
        e.returnValue = '出库 PDF 正在后台 OCR 扫描中，刷新会中断当前扫描（已扫页面已自动保存）';
        return e.returnValue;
      }
    });
  }

  function persistState() {
    WB.Store.save(getPhotoStoreKey(), {
      schemaVer: SCHEMA_VER,
      tickets: state.tickets,
      availDates: state.availDates,
      startDate: state.startDate,
      endDate: state.endDate,
      sourceLabel: state.sourceLabel,
      auditFilter: state.auditFilter,
      scanLog: state.scanLog
    });
  }

  async function hydrateState() {
    if (state.scanning || (state._hydrated && !(WB.Undo && WB.Undo.applying))) return;
    const [saved, cachedPages] = await Promise.all([
      WB.Store.load(getPhotoStoreKey()),
      loadPdfPagesLocal()
    ]);
    if (saved && saved.schemaVer === SCHEMA_VER && !state.scanning) {
      state.tickets = saved.tickets || [];
      state.availDates = saved.availDates || [];
      state.startDate = saved.startDate || (state.availDates[0] || '');
      state.endDate = saved.endDate || state.startDate;
      state.sourceLabel = saved.sourceLabel || '';
      state.auditFilter = saved.auditFilter || 'unmatched';
      state.scanLog = saved.scanLog || '';
    }
    if (!state.scanning && Array.isArray(cachedPages) && cachedPages.length > 0) {
      state.pdfPages = cachedPages;
      state.activePageIdx = Math.min(state.activePageIdx || 0, cachedPages.length - 1);
      if (state.tickets.length > 0) runAutoMatchScoped();
    }
    state._hydrated = true;
  }

  /** 直接从同源 HJF / KPS / OST(新) 出库核算的 IndexedDB / localStorage 读取「历史出库底表」 */
  async function readHjfMasterRecordsFromBrowser() {
    const cfg = getLedgerCfg();
    if (!cfg.dbName || !cfg.masterKey) return [];
    try {
      const db = await new Promise((resolve, reject) => {
        const req = indexedDB.open(cfg.dbName, 1);
        req.onupgradeneeded = () => {
          if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error);
      });
      const rec = await new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readonly');
        const req = tx.objectStore('kv').get(cfg.masterKey);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
      if (Array.isArray(rec) && rec.length > 0) return rec;
    } catch {}

    try {
      const raw = localStorage.getItem(cfg.masterKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch {}
    return [];
  }

  /** 将 16列/14列精简出库单（如 BJL/CKM 材料出库单）转为按单据号分组的核对单据（保留已核状态、剔除气体） */
  function buildTicketsFrom16ColRows(rows, sourceLabel, isKps14 = false) {
    const prevCheckedByKey = new Map();
    state.tickets.forEach(t => {
      if (t.key && t.checked) {
        prevCheckedByKey.set(t.key, { checked: t.checked, matchType: t.matchType, matchedPage: t.matchedPage, matchedDoc: t.matchedDoc });
      }
    });
    const groups = new Map();
    const dateSet = new Set();
    for (const r of (rows || [])) {
      if (!Array.isArray(r) || r.length < 9) continue;
      const doc = U.cleanStr(isKps14 ? r[0] : r[1]).toUpperCase();
      const dateStr = U.formatDate(isKps14 ? r[1] : r[2]);
      const wh = U.cleanStr(isKps14 ? r[2] : r[3]);
      const dept = U.cleanStr(isKps14 ? r[4] : r[5]) || '未知部门';
      const code = U.formatCode(isKps14 ? r[5] : r[6]);
      const name = U.cleanStr(isKps14 ? r[6] : r[7]);
      const unit = U.cleanStr(isKps14 ? r[7] : r[8]);
      const qty = U.cleanStr(isKps14 ? r[8] : r[9]);
      const rec = U.cleanStr(isKps14 ? (r[12] || r[9] || '') : (r[10] || r[11] || ''));
      if (!doc && !name) continue;
      if (GAS_KEYWORDS.some(g => name.includes(g))) continue;
      if (dateStr) dateSet.add(dateStr);
      const gKey = doc || `16col_${dateStr}_${dept}_${wh}`;
      if (!groups.has(gKey)) {
        const prev = prevCheckedByKey.get(gKey);
        groups.set(gKey, {
          id: groups.size + 1,
          key: gKey,
          date: dateStr,
          dept,
          rec,
          wh,
          tag: doc ? `${wh} · ${doc}` : wh,
          items: [],
          checked: prev ? prev.checked : false,
          matchType: prev ? prev.matchType : '',
          matchedPage: prev ? prev.matchedPage : 0,
          matchedDoc: prev ? prev.matchedDoc : ''
        });
      }
      groups.get(gKey).items.push({ code, name, qty, unit });
    }
    const tickets = Array.from(groups.values()).filter(t => t.items.length > 0);
    const availDates = Array.from(dateSet).sort().reverse();
    state.tickets = tickets;
    state.availDates = availDates;
    if (!state.startDate || !availDates.includes(state.startDate)) {
      state.startDate = availDates[0] || '';
      state.endDate = availDates[0] || '';
    }
    if (!state.endDate || !availDates.includes(state.endDate)) {
      state.endDate = state.startDate;
    }
    state.sourceLabel = sourceLabel;
  }

  /** 将 HJF 历史底表记录数组转为按【日期+车间+领料人+仓库+自取/特殊】分组的独立单据（保留已核对状态） */
  function buildTicketsFromHjfRecords(records, sourceLabel) {
    // 记录旧的人工/自动核销状态（避免同步底表时冲掉已核对进度）
    const prevCheckedByKey = new Map();
    state.tickets.forEach(t => {
      if (t.key && t.checked) {
        prevCheckedByKey.set(t.key, { checked: t.checked, matchType: t.matchType, matchedPage: t.matchedPage, matchedDoc: t.matchedDoc });
      }
    });

    const groups = new Map();
    const dateSet = new Set();

    for (const r of records) {
      if (!r || r._isBlank) continue;
      const name = U.cleanStr(r.name);
      if (!name) continue;
      if (GAS_KEYWORDS.some(g => name.includes(g))) continue; // 铁律：剔除含丁烷气罐在内的全部气体

      const dateStr = U.formatDate(r.date || '');
      if (dateStr) dateSet.add(dateStr);
      const dept = U.cleanStr(r.dept) || '未知车间';
      const rec = U.cleanStr(r.person);
      const wh = U.cleanStr(r.warehouse).replace(/（.*）$/, '');
      const pickup = U.cleanStr(r.pickup);
      const special = U.cleanStr(r.special);
      const tag = (special || pickup) ? `${wh}（${special || pickup}）` : wh;
      const code = U.formatCode(r.code || '');
      const qty = U.cleanStr(r.qty);
      const unit = U.cleanStr(r.unit);
      const remark = U.cleanStr(r.remark || r.usage || '');

      const gKey = `${dateStr}||${dept}||${rec}||${wh}||${pickup}||${special}`;
      if (!groups.has(gKey)) {
        const prev = prevCheckedByKey.get(gKey);
        groups.set(gKey, {
          id: groups.size + 1,
          key: gKey,
          date: dateStr,
          dept,
          rec,
          wh,
          tag,
          items: [],
          checked: prev ? prev.checked : false,
          matchType: prev ? prev.matchType : '',
          matchedPage: prev ? prev.matchedPage : 0,
          matchedDoc: prev ? prev.matchedDoc : ''
        });
      }
      groups.get(gKey).items.push({ code, name, qty, unit, remark });
    }

    const tickets = [];
    groups.forEach(t => { if (t.items.length > 0) tickets.push(t); });
    const availDates = Array.from(dateSet).sort().reverse();

    state.tickets = tickets;
    state.availDates = availDates;
    // 若当前日期未设或不在新日期列表内，默认自动锁定 HJF 最新业务日期（单日）
    if (!state.startDate || !availDates.includes(state.startDate)) {
      state.startDate = availDates[0] || '';
      state.endDate = availDates[0] || '';
    }
    if (!state.endDate || !availDates.includes(state.endDate)) {
      state.endDate = state.startDate;
    }
    state.sourceLabel = sourceLabel;
  }

  /** 自动同步 HJF/KPS/OST(新) 历史底表，或 BJL/CKM 材料出库单(16列) */
  async function syncFromHjfLedger(silent = false) {
    const cfg = getLedgerCfg();
    const records = await readHjfMasterRecordsFromBrowser();
    if (records.length) {
      state.manualFileLoaded = false;
      buildTicketsFromHjfRecords(records, `直连 ${cfg.brand} 历史底表总账（${records.length} 条记录）`);
      if (state.pdfPages.length > 0) runAutoMatchScoped();
      persistState();
      if (!silent) {
        U.toast(`已同步 ${cfg.brand} 历史底表：共 ${state.tickets.length} 张非气体单据（覆盖 ${state.availDates.length} 个日期）`, 'success');
      }
      return true;
    }
    if (cfg.fallback16Key) {
      const saved16 = await WB.Store.load(cfg.fallback16Key).catch(() => null);
      const rows16 = saved16 && Array.isArray(saved16.mainRows) ? saved16.mainRows : [];
      if (rows16.length) {
        state.manualFileLoaded = false;
        buildTicketsFrom16ColRows(rows16, `直连 ${cfg.brand} 材料出库单（${rows16.length} 行）`, companyMode === 'kps');
        if (state.pdfPages.length > 0) runAutoMatchScoped();
        persistState();
        if (!silent) {
          U.toast(`已同步 ${cfg.brand} 材料出库单：共 ${state.tickets.length} 张非气体单据（覆盖 ${state.availDates.length} 个日期）`, 'success');
        }
        return true;
      }
    }
    if (!silent) U.toast(`当前未找到 ${cfg.brand} 出库底表或材料出库单，请先导入材料出库单或点「⚙️ 更多」手动导入 (.xlsx)`, 'warn');
    return false;
  }

  /** 手动导入《HJF/KPS物资出库总账.xlsx》或 KPS 14 列材料出库精简表 */
  async function loadHjfExcelFile(file) {
    const cfg = getLedgerCfg();
    const parsed = await U.readSpreadsheet(file);
    const ledgerSn = parsed.sheetNames.find(n => n.includes('历史出库底表') || n.includes('材料出库单列表')) || parsed.sheetNames[0];
    const aoa = parsed.sheets[ledgerSn] || [];
    if (aoa.length < 2) throw new Error(`${cfg.brand} 出库表无有效数据`);

    const firstCleaned = (aoa[0] || []).map(v => U.cleanStr(v));
    // 兼容 KPS 14 列材料出库单精简表（出库单号在第1列、行备注在第10列、备注在第13列、货位编码在第14列）
    const isKps14Export = (firstCleaned[0] === '出库单号' || firstCleaned[0] === '单据号')
      && (firstCleaned.includes('物料编码') || firstCleaned.includes('存货编码'));
    if (isKps14Export) {
      const idx = name => firstCleaned.findIndex(h => h === name || h.includes(name));
      const iDoc = 0;
      const iDate = idx('出库日期') >= 0 ? idx('出库日期') : 1;
      const iWh = idx('仓库') >= 0 ? idx('仓库') : 2;
      const iDept = idx('领料部门') >= 0 ? idx('领料部门') : 4;
      const iCode = idx('物料编码') >= 0 ? idx('物料编码') : 5;
      const iName = idx('物料名称') >= 0 ? idx('物料名称') : 6;
      const iUnit = idx('单位') >= 0 ? idx('单位') : 7;
      const iQty = idx('实发数量') >= 0 ? idx('实发数量') : 8;
      const iLrem = firstCleaned.indexOf('行备注') >= 0 ? firstCleaned.indexOf('行备注') : 9;
      const iRem = firstCleaned.indexOf('备注') >= 0 ? firstCleaned.indexOf('备注') : 12;

      const groups = new Map();
      const dateSet = new Set();
      for (let i = 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        const doc = U.cleanStr(r[iDoc]).toUpperCase();
        const name = U.cleanStr(r[iName]);
        if (!doc && !name) continue;
        if (GAS_KEYWORDS.some(g => name.includes(g))) continue;
        const dateStr = U.formatDate(r[iDate] || '');
        if (dateStr) dateSet.add(dateStr);
        const dept = U.cleanStr(r[iDept]) || '未知部门';
        const wh = U.cleanStr(r[iWh]);
        const code = U.formatCode(r[iCode] || '');
        const qty = U.cleanStr(r[iQty]);
        const unit = U.cleanStr(r[iUnit]);
        const rec = U.cleanStr(r[iRem] || r[iLrem] || '');
        const gKey = doc || `kps14_${dateStr}_${dept}_${wh}`;
        if (!groups.has(gKey)) {
          groups.set(gKey, {
            id: groups.size + 1,
            key: gKey,
            date: dateStr,
            dept,
            rec,
            wh,
            tag: doc ? `${wh} · ${doc}` : wh,
            items: [],
            checked: false,
            matchType: '',
            matchedPage: 0,
            matchedDoc: ''
          });
        }
        groups.get(gKey).items.push({ code, name, qty, unit });
      }
      const tickets = Array.from(groups.values()).filter(t => t.items.length > 0);
      const availDates = Array.from(dateSet).sort().reverse();
      state.tickets = tickets;
      state.availDates = availDates;
      state.startDate = availDates[0] || '';
      state.endDate = availDates[0] || '';
      state.sourceLabel = `导入 KPS 14列表：${file.name}`;
      state.manualFileLoaded = true;
      state.auditFilter = 'unmatched';
      if (state.pdfPages.length > 0) runAutoMatchScoped();
      persistState();
      U.toast(`已载入 KPS 14列出库表：共 ${tickets.length} 张非气体单据`, 'success');
      return;
    }

    const hasHeader = /^(业务日期|日期|车间|部门)$/.test(firstCleaned[0] || '') ||
      (firstCleaned.includes('车间') && firstCleaned.includes('仓库'));
    let hasDateCol = firstCleaned[0].includes('日期');
    if (!hasDateCol) {
      for (let i = hasHeader ? 1 : 0; i < Math.min(10, aoa.length); i++) {
        const c0 = U.cleanStr((aoa[i] || [])[0]);
        if (c0) { if (/^\d{4}[-/.]\d{1,2}[-/.]\d{1,2}/.test(c0)) hasDateCol = true; break; }
      }
    }
    const off = hasDateCol ? 1 : 0;

    // 按空行切块构建独立单据
    const rawBlocks = [];
    let cur = [];
    aoa.forEach((row, idx) => {
      const cleaned = row.map(v => U.cleanStr(v));
      if (idx === 0 && hasHeader) return;
      if (cleaned.every(v => v === '')) {
        if (cur.length) { rawBlocks.push(cur); cur = []; }
      } else {
        cur.push(cleaned);
      }
    });
    if (cur.length) rawBlocks.push(cur);

    const tickets = [];
    const dateSet = new Set();
    rawBlocks.forEach((rows, bIdx) => {
      const dateStr = hasDateCol ? U.formatDate(rows[0][0]) : '';
      if (dateStr) dateSet.add(dateStr);
      const dept = rows[0][off + 0] || '未知车间';
      const rec = rows[0][off + 1] || '';
      const wh = (rows[0][off + 2] || '').replace(/（.*）$/, '');
      const sp = rows[0][off + 13] || '';
      const zq = rows[0][off + 12] || '';
      const tag = (sp || zq) ? `${wh}（${sp || zq}）` : wh;

      const items = [];
      for (const r of rows) {
        const code = U.formatCode(r[off + 3] || '');
        const name = r[off + 4] || '';
        const qty = r[off + 5] || '';
        const unit = r[off + 6] || '';
        const remark = r[off + 11] || '';
        if (!name) continue;
        if (GAS_KEYWORDS.some(g => name.includes(g))) continue;
        items.push({ code, name, qty, unit, remark });
      }
      if (items.length > 0) {
        tickets.push({
          id: bIdx + 1,
          key: `file_${bIdx + 1}_${dateStr}_${dept}_${wh}`,
          date: dateStr,
          dept,
          rec,
          wh,
          tag,
          items,
          checked: false,
          matchType: '',
          matchedPage: 0,
          matchedDoc: ''
        });
      }
    });

    const availDates = Array.from(dateSet).sort().reverse();
    state.tickets = tickets;
    state.availDates = availDates;
    state.startDate = availDates[0] || '';
    state.endDate = availDates[0] || '';
    state.sourceLabel = `导入文件：${file.name} [${ledgerSn}]`;
    state.manualFileLoaded = true;
    state.auditFilter = 'unmatched';
    if (state.pdfPages.length > 0) runAutoMatchScoped();
    persistState();
    U.toast(`已载入 ${cfg.brand} 出库表：共 ${tickets.length} 张非气体单据（默认锁定最新日期 ${state.startDate || '全部'}）`, 'success');
  }

  /** 获取当前日期区间内需要核对的 HJF 单据（例如 27 号，或 27~28 号） */
  function getScopedTickets() {
    let s = state.startDate;
    let e = state.endDate;
    if (!s && !e) return state.tickets;
    if (s && !e) e = s;
    if (!s && e) s = e;
    if (s > e) [s, e] = [e, s];
    return state.tickets.filter(t => !t.date || (t.date >= s && t.date <= e));
  }

  function normMatchText(s) {
    return String(s || '')
      .toUpperCase()
      .replace(/[\[【]\s*停用\s*[\]】]/g, '')
      .replace(/（[^）]*）|\([^)]*\)/g, ' ')
      .replace(/[^\u4e00-\u9fa5A-Z0-9]+/g, '')
      .trim();
  }

  function deptStem(s) {
    return normMatchText(s).replace(/公共|车间公共|部公共|科公共|中心公共|车间|部门|部|组/g, '');
  }

  function parseQtyNum(v) {
    const s = String(v || '').replace(/,/g, '.').match(/\d+(?:\.\d+)?/);
    return s ? parseFloat(s[0]) : NaN;
  }

  /** 二次多维度交叉评分（部门 + 物资名称 + 领料人 + 备注 + 数量/合计数），专治编码淡/缺/未识别单据 */
  function secondaryMatchScore(ticket, page, sDate, eDate) {
    const meta = page && page.aiMeta;
    if (!meta) return { score: 0, reasons: [] };

    const pDept = normMatchText(meta.dept);
    const pDeptStem = deptStem(meta.dept);
    const pPerson = normMatchText(meta.person);
    const pNames = (meta.names || []).map(normMatchText).filter(s => s.length >= 2);
    const pRemarks = (meta.remarks || []).map(normMatchText).filter(s => s.length >= 2);
    const pQtys = (meta.qtys || []).map(parseQtyNum).filter(n => Number.isFinite(n) && n > 0);
    const pQtySum = pQtys.length > 1 ? pQtys.reduce((a, b) => a + b, 0) : 0;
    const pAllText = [pDept, pPerson, ...pNames, ...pRemarks].join(' ');
    if (!pAllText.trim()) return { score: 0, reasons: [] };

    let score = 0;
    const reasons = [];

    // 1. 部门/车间匹配 (+8)
    const tDept = normMatchText(ticket.dept);
    const tDeptStem = deptStem(ticket.dept);
    let deptHit = false;
    if (tDept && pDept && (tDept === pDept || tDept.includes(pDept) || pDept.includes(tDept))) {
      deptHit = true;
    } else if (tDeptStem && tDeptStem.length >= 2 && pDeptStem && pDeptStem.length >= 2 &&
      (tDeptStem.includes(pDeptStem) || pDeptStem.includes(tDeptStem))) {
      deptHit = true;
    }
    if (deptHit) { score += 8; reasons.push('部门'); }

    // 2. 领料人匹配 (+6，兼容 "FURNACE 1 李广" 拆字命中表头备注或领料人)
    const tPerson = normMatchText(ticket.rec);
    const tPersonTokens = Array.from(new Set([
      tPerson,
      ...((String(ticket.rec || '').match(/[\u4e00-\u9fa5]{2,4}|[A-Za-z]{4,}/g) || []).map(normMatchText))
    ])).filter(s => s.length >= 2);
    let personHit = false;
    if (tPersonTokens.length && (
      (pPerson && tPersonTokens.some(tk => pPerson.includes(tk) || tk.includes(pPerson))) ||
      pRemarks.some(rm => tPersonTokens.some(tk => rm.includes(tk)))
    )) {
      personHit = true;
      score += 6;
      reasons.push('领料人');
    }

    // 3. 物资名称匹配 (每命中1个品名 +10，上限 +25)
    let nameHits = 0;
    let qtyHit = false;
    let remarkHit = false;
    for (const it of (ticket.items || [])) {
      const tn = normMatchText(it.name);
      if (tn.length >= 2) {
        const hit = pNames.some(pn => {
          if (pn === tn || pn.includes(tn) || tn.includes(pn)) return true;
          if (tn.length >= 3 && pn.length >= 3) {
            for (let i = 0; i <= tn.length - 3; i++) {
              if (pn.includes(tn.slice(i, i + 3))) return true;
            }
          }
          return false;
        });
        if (hit) nameHits++;
      }
      const tq = parseQtyNum(it.qty);
      if (!qtyHit && Number.isFinite(tq) && tq > 0 && (
        pQtys.some(pq => Math.abs(pq - tq) < 1e-4) ||
        (pQtySum > 0 && Math.abs(pQtySum - tq) < 1e-3)
      )) {
        qtyHit = true;
      }
      const tr = normMatchText(it.remark);
      if (!remarkHit && tr.length >= 3 && pRemarks.some(pr => pr.includes(tr) || tr.includes(pr) || (tr.length >= 4 && pr.includes(tr.slice(0, 4))))) {
        remarkHit = true;
      }
    }
    if (nameHits > 0) {
      score += Math.min(25, nameHits * 10);
      reasons.push(`物资名×${nameHits}`);
    }
    if (remarkHit) { score += 6; reasons.push('备注'); }
    if (qtyHit) { score += 4; reasons.push('数量'); }

    // 4. 日期佐证 (+6 / +3)
    const sameDay = !!(ticket.date && page.dates && page.dates.includes(ticket.date));
    const inRange = !!(sDate && eDate && page.dates && page.dates.some(d => d >= sDate && d <= eDate));
    if (sameDay) score += 6;
    else if (inRange) score += 3;

    // 安全门槛：防误核（必须 >=18 分，且至少命中品名 或 部门+领料人/备注/数量）
    const qualified = score >= 18 && (nameHits > 0 || (deptHit && (personHit || remarkHit || qtyHit)));
    return qualified ? { score, reasons } : { score: 0, reasons: [] };
  }

  /** 严格只对「当前日期区间内」的 HJF/KPS 单据执行自动核对：
   *  Pass 1: 11位物料编码精确/1位容错匹配
   *  Pass 2: 未命中编码时，启用「部门 + 物资名称 + 领料人 + 备注 + 数量」二次多维度交叉匹配 */
  function runAutoMatchScoped() {
    const scoped = getScopedTickets();
    if (!scoped.length || !state.pdfPages.length) return 0;

    state.pdfPages.forEach(p => { p.matchedTicketIds = []; p.matchReason = ''; });
    let sDate = state.startDate;
    let eDate = state.endDate || sDate;
    if (sDate && eDate && sDate > eDate) [sDate, eDate] = [eDate, sDate];

    let newlyAuto = 0;

    // Pass 1: 主匹配（10~11位 ERP 编码 + 3~7位不在帐短编码）
    scoped.forEach(t => {
      if (t.matchType === 'manual' || t.matchType === 'not_issued') return;

      const tCodes = Array.from(new Set(
        t.items.map(it => U.formatCode(it.code)).filter(c => isValidMaterialCode(c))
      ));
      if (!tCodes.length) return;

      let bestPage = 0;
      let bestScore = 0;
      let bestDoc = '';
      const matchedPages = [];

      state.pdfPages.forEach((p, idx) => {
        if (!p.codes || !p.codes.length) return;
        let pageCodeScore = 0;
        let exactHits = 0;
        let fuzzyHits = 0;
        tCodes.forEach(c => {
          const sc = codeMatchScore(c, p.codes);
          if (sc >= 10) { exactHits++; pageCodeScore += 10; }
          else if (sc > 0) { fuzzyHits++; pageCodeScore += sc; }
        });
        if (exactHits === 0 && fuzzyHits === 0) return;

        // 同一天命中额外加分；若 OCR 没读出日期或读错 1 位，绝不直接抛弃已命中的 11 位物料编码
        const sameDay = !!(t.date && p.dates && p.dates.includes(t.date));
        const inRange = !!(sDate && eDate && p.dates && p.dates.some(d => d >= sDate && d <= eDate));
        const dateBonus = sameDay ? 15 : (inRange ? 5 : 0);
        const score = pageCodeScore + dateBonus;

        matchedPages.push(idx + 1);
        if (score > bestScore) {
          bestScore = score;
          bestPage = idx + 1;
          bestDoc = (p.docs && p.docs[0]) || '';
        }
      });

      if (bestPage > 0) {
        if (!t.checked) newlyAuto++;
        t.checked = true;
        t.matchType = 'auto';
        t.matchReason = '编码匹配';
        t.matchedPage = bestPage;
        t.matchedDoc = bestDoc;
        matchedPages.forEach(pNum => {
          const pageObj = state.pdfPages[pNum - 1];
          if (pageObj && !pageObj.matchedTicketIds.includes(t.id)) {
            pageObj.matchedTicketIds.push(t.id);
            if (!pageObj.matchReason) pageObj.matchReason = '编码匹配';
          }
        });
      }
    });

    // Pass 2: 二次多维度匹配（部门 + 物资名称 + 领料人 + 备注 + 数量）
    scoped.forEach(t => {
      if (t.checked || t.matchType === 'manual' || t.matchType === 'not_issued') return;
      let bestPage = 0;
      let bestScore = 0;
      let bestDoc = '';
      let bestReasons = [];

      state.pdfPages.forEach((p, idx) => {
        if (!p.aiMeta) return;
        const res = secondaryMatchScore(t, p, sDate, eDate);
        if (res.score > bestScore) {
          bestScore = res.score;
          bestPage = idx + 1;
          bestDoc = (p.docs && p.docs[0]) || '';
          bestReasons = res.reasons;
        }
      });

      if (bestPage > 0) {
        newlyAuto++;
        t.checked = true;
        t.matchType = 'auto';
        t.matchReason = '二次:' + bestReasons.join('+');
        t.matchedPage = bestPage;
        t.matchedDoc = bestDoc;
        const pageObj = state.pdfPages[bestPage - 1];
        if (pageObj && !pageObj.matchedTicketIds.includes(t.id)) {
          pageObj.matchedTicketIds.push(t.id);
          pageObj.matchReason = t.matchReason;
        }
      }
    });

    return newlyAuto;
  }

  /** Bradley 局部自适应二值化（去阴影、去针打底噪、抗表格竖线干扰） */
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

  function cropRawCanvas(src, rect, scaleUp = 2.4) {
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

  /** 快速擦除表格水平/垂直长实线（只抹掉长度远超字符笔画的边框线，绝不损伤数字） */
  function stripTableGridLines(canvas) {
    try {
      const ctx = canvas.getContext('2d', { willReadFrequently: true });
      const w = canvas.width, h = canvas.height;
      if (w < 60 || h < 60) return canvas;
      const imgData = ctx.getImageData(0, 0, w, h);
      const d = imgData.data;
      const minHRun = Math.max(90, Math.min(200, Math.round(w * 0.28)));
      const minVRun = Math.max(90, Math.min(160, Math.round(h * 0.16)));

      // 先标记水平长黑线（允许 1px 断墨容错）
      const clearMask = new Uint8Array(w * h);
      for (let y = 0; y < h; y++) {
        let run = 0;
        let gap = 0;
        let start = 0;
        const rowOff = y * w;
        for (let x = 0; x <= w; x++) {
          const isBlk = x < w && d[(rowOff + x) << 2] < 128;
          if (isBlk) {
            if (run === 0) start = x;
            run++;
            gap = 0;
          } else if (run > 0 && gap < 2 && x < w) {
            gap++;
            run++;
          } else {
            if (run >= minHRun) {
              const end = x - gap;
              for (let k = start; k < end; k++) {
                clearMask[rowOff + k] = 1;
                if (y > 0) clearMask[(y - 1) * w + k] = 1;
                if (y + 1 < h) clearMask[(y + 1) * w + k] = 1;
              }
            }
            run = 0;
            gap = 0;
          }
        }
      }

      // 再标记垂直长黑线（专治紧贴物料编码首位/末位的 | 竖线）
      for (let x = 0; x < w; x++) {
        let run = 0;
        let gap = 0;
        let start = 0;
        for (let y = 0; y <= h; y++) {
          const isBlk = y < h && d[(y * w + x) << 2] < 128;
          if (isBlk) {
            if (run === 0) start = y;
            run++;
            gap = 0;
          } else if (run > 0 && gap < 2 && y < h) {
            gap++;
            run++;
          } else {
            if (run >= minVRun) {
              const end = y - gap;
              for (let k = start; k < end; k++) {
                clearMask[k * w + x] = 1;
                if (x > 0) clearMask[k * w + (x - 1)] = 1;
                if (x + 1 < w) clearMask[k * w + (x + 1)] = 1;
              }
            }
            run = 0;
            gap = 0;
          }
        }
      }

      for (let i = 0; i < clearMask.length; i++) {
        if (clearMask[i]) {
          const p = i << 2;
          d[p] = d[p + 1] = d[p + 2] = 255;
        }
      }
      ctx.putImageData(imgData, 0, 0);
    } catch { /* ignore */ }
    return canvas;
  }

  /** 精准裁剪指定区域并放大 + Bradley 二值化 + 可选擦除表格框线 */
  function cropAndEnhanceCanvas(src, rect, scaleUp = 2.4, stripLines = false) {
    const out = preprocessScanCanvas(cropRawCanvas(src, rect, scaleUp), 0);
    return stripLines ? stripTableGridLines(out) : out;
  }

  function getLocalTesseractBase() {
    return (typeof location !== 'undefined' && location.origin && location.origin !== 'null')
      ? `${location.origin}${location.pathname.replace(/[^/]*$/, '')}vendor/tesseract`
      : './vendor/tesseract';
  }

  async function createSingleOcrWorker(onProgress, isFirst) {
    const localBase = getLocalTesseractBase();
    const logger = (m) => {
      if (!isFirst || !onProgress || !m) return;
      const pct = typeof m.progress === 'number' ? Math.round(m.progress * 100) : '';
      if (m.status === 'loading tesseract core') onProgress(`加载本地 OCR 引擎内核 ${pct}%...`);
      else if (m.status === 'loading language traineddata') onProgress(`加载本地英文识别模型 ${pct}%...`);
      else if (m.status === 'initializing api') onProgress(`初始化本地 OCR 引擎 ${pct}%...`);
    };
    const mkWorker = (opts, timeoutMs, label) => new Promise((resolve, reject) => {
      let settled = false;
      const timer = setTimeout(() => {
        if (!settled) { settled = true; reject(new Error(`${label}超时(${Math.round(timeoutMs / 1000)}s)`)); }
      }, timeoutMs);
      Tesseract.createWorker('eng', 1, {
        ...opts,
        logger,
        errorHandler: (err) => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            reject(err instanceof Error ? err : new Error(String(err || 'Worker error')));
          }
        }
      }).then((w) => {
        if (!settled) { settled = true; clearTimeout(timer); resolve(w); }
        else { try { w.terminate(); } catch (_) {} }
      }).catch((err) => {
        if (!settled) { settled = true; clearTimeout(timer); reject(err); }
      });
    });

    const baseOpts = {
      workerPath: `${localBase}/worker.min.js`,
      corePath: localBase,
      langPath: localBase,
      gzip: true,
      cacheMethod: 'none'
    };

    let w = null;
    try {
      w = await mkWorker({ ...baseOpts, workerBlobURL: true }, isFirst ? 90000 : 35000, '本地OCR(Blob)');
    } catch (_) {
      try {
        w = await mkWorker({ ...baseOpts, workerBlobURL: false }, 35000, '本地OCR(直连)');
      } catch (err2) {
        if (!isFirst) throw err2;
        if (onProgress) onProgress('本地引擎降级，切换备用 OCR 引擎...');
        w = await mkWorker({ cacheMethod: 'none' }, 60000, '备用OCR');
      }
    }
    await w.setParameters({
      tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-./: ',
      tessedit_pageseg_mode: '11'
    });
    return w;
  }

  async function recognizeSafe(worker, canvas, timeoutMs = 22000) {
    if (!canvas || !canvas.width || !canvas.height) return { data: { text: '' } };
    try {
      const task = worker ? worker.recognize(canvas) : Tesseract.recognize(canvas, 'eng');
      return await Promise.race([
        task,
        new Promise((_, rej) => setTimeout(() => rej(new Error('单页OCR超时')), timeoutMs))
      ]);
    } catch (_) {
      return { data: { text: '' } };
    }
  }

  async function getOcrWorkerPool(onProgress, pageCount) {
    if (!window.Tesseract || typeof Tesseract.createWorker !== 'function') return null;
    if (ocrWorkers && ocrWorkers.length) return ocrWorkers;
    const hw = navigator.hardwareConcurrency || 4;
    const maxWorkers = Math.min(4, Math.max(2, hw >= 6 ? 4 : hw >= 4 ? 3 : 2));
    const targetCount = Math.min(Math.max(1, pageCount || maxWorkers), maxWorkers);
    const pool = [];
    try {
      if (onProgress) onProgress('正在启动自托管多核 OCR 引擎 (1/' + targetCount + ')...');
      const first = await createSingleOcrWorker(onProgress, true);
      pool.push(first);
      if (targetCount > 1) {
        if (onProgress) onProgress(`正在并行启动其余 ${targetCount - 1} 个 OCR 核心...`);
        const rest = await Promise.allSettled(
          Array.from({ length: targetCount - 1 }, () => createSingleOcrWorker(null, false))
        );
        rest.forEach(r => { if (r.status === 'fulfilled' && r.value) pool.push(r.value); });
      }
    } catch (_) {}
    if (pool.length) ocrWorkers = pool;
    return pool.length ? pool : null;
  }

  function makePhotoPreviewUrl(srcCanvas, maxDim = 1400, quality = 0.78) {
    const sw = srcCanvas.width || 1, sh = srcCanvas.height || 1;
    const scale = Math.min(1, maxDim / Math.max(sw, sh));
    const c = document.createElement('canvas');
    c.width = Math.max(1, Math.round(sw * scale));
    c.height = Math.max(1, Math.round(sh * scale));
    c.getContext('2d').drawImage(srcCanvas, 0, 0, c.width, c.height);
    const url = c.toDataURL('image/jpeg', quality);
    c.width = 0; c.height = 0;
    return url;
  }

  async function renderPdfPageAdaptive(pdfPage, targetLongEdge = 2000) {
    const vp1 = pdfPage.getViewport({ scale: 1 });
    const longEdge = Math.max(vp1.width || 1, vp1.height || 1);
    const scale = Math.max(0.8, Math.min(2.2, targetLongEdge / longEdge));
    const vp = pdfPage.getViewport({ scale });
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(vp.width));
    canvas.height = Math.max(1, Math.round(vp.height));
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    await pdfPage.render({ canvasContext: ctx, viewport: vp }).promise;
    return canvas;
  }

  /** 后台自动核对出库扫描 PDF：自动识别文件名/页内日期范围 -> 只核对对应日期的 HJF 出库单 */
  function startBackgroundPdfAudit(files) {
    const pdfs = Array.from(files || []).filter(f => /\.pdf$/i.test(f.name));
    if (!pdfs.length) {
      U.toast('本模块为纯 PDF 核对，请拖入出库扫描 PDF (.pdf)', 'warn');
      return;
    }
    if (state.scanning) {
      U.toast('后台正在核对上一份出库 PDF，请稍候完成', 'warn');
      return;
    }

    state.scanning = true;
    const releaseBgKeepAlive = typeof U.acquireBgKeepAlive === 'function' ? U.acquireBgKeepAlive('photo_pdf') : () => {};
    state.pdfPages = [];
    state.activePageIdx = 0;
    state.scanLog = `⏳ 后台已启动：正在同步 HJF 底表并解析 ${pdfs.length} 份 PDF（可切去其他板块）...`;
    setGlobalBgPill('⏳ HJF出库PDF后台核对中...', true, false);
    refreshIfVisible();

    (async () => {
      let totalPages = 0;
      let donePages = 0;
      let ocrPages = 0;
      const pdfBlobUrls = [];
      const loaded = [];

      const updateStatus = (msg) => {
        const scoped = getScopedTickets();
        const autoCnt = scoped.filter(t => t.matchType === 'auto').length;
        const foundCodes = new Set(state.pdfPages.flatMap(p => p.codes || [])).size;
        state.scanLog = scoped.length
          ? `⏳ ${msg} ｜ 检出 ${foundCodes} 个物料编码 · 当前日期区间(${state.startDate}~${state.endDate})已自动核销 ${autoCnt}/${scoped.length} 张`
          : `⏳ ${msg} ｜ 检出 ${foundCodes} 个编码（当前日期区间无 HJF 记录，请调整日期或点同步 HJF 底表）`;
        setGlobalBgPill(`⏳ HJF出库PDF ${donePages}/${totalPages || '?'}页 · 已核${autoCnt}/${scoped.length}`, true, false);
        const stEl = activeRoot && activeRoot.isConnected ? activeRoot.querySelector('#p-scan-log') : null;
        if (stEl) stEl.textContent = state.scanLog;
      };

      try {
        // 开始前先静默同步一次最新的 HJF 历史底表（保证刚在 HJF 板块算完的新单立即可用，且不覆盖用户刚手动导入的 Excel）
        if (!state.manualFileLoaded) await syncFromHjfLedger(true);

        // 按 PDF 文件名自动锁定对应的 HJF 日期区间（如 11.27.pdf / 27号.pdf -> 只看 27 号；27-28日.pdf -> 只看 27~28 号）
        const fnRange = detectDateRangeFromFileNames(pdfs.map(f => f.name), state.availDates);
        if (fnRange) {
          state.startDate = fnRange.start;
          state.endDate = fnRange.end;
          U.toast(`已按 PDF 文件名自动锁定 HJF 核对日期：${fnRange.start}${fnRange.end !== fnRange.start ? ' ~ ' + fnRange.end : ''}`, 'info');
        }
        // 重置当前区间内旧的自动核销标记（保留人工确认及其他日期的历史记录）
        getScopedTickets().forEach(t => {
          if (t.matchType === 'auto') { t.checked = false; t.matchType = ''; t.matchedPage = 0; t.matchedDoc = ''; }
        });
        refreshIfVisible();

        for (const f of pdfs) {
          updateStatus(`零拷贝加载 ${f.name}...`);
          let pdf = null;
          try {
            const blobUrl = URL.createObjectURL(f);
            pdfBlobUrls.push(blobUrl);
            pdf = await pdfjsLib.getDocument({ url: blobUrl, disableAutoFetch: true, disableStream: false }).promise;
          } catch (_) {
            const buf = await f.arrayBuffer();
            pdf = await pdfjsLib.getDocument({ data: buf }).promise;
          }
          totalPages += pdf.numPages;
          loaded.push({ name: f.name, pdf });
        }

        const ocrQueue = [];
        let globalPageSeq = 0;

        for (const item of loaded) {
          let consecEmptyText = 0;
          let isPureScanPdf = false;
          for (let p = 1; p <= item.pdf.numPages; p++) {
            globalPageSeq++;
            let docs = [];
            let codes = [];
            let dates = [];
            let dataUrl = '';

            if (!isPureScanPdf) {
              const page = await item.pdf.getPage(p);
              const textContent = await page.getTextContent();
              const textStr = textContent.items.map(it => it.str).join(' ');
              if (!textStr.trim()) {
                consecEmptyText++;
                if (consecEmptyText >= 3) isPureScanPdf = true;
              } else {
                consecEmptyText = 0;
                docs = extractDocsFromText(textStr);
                codes = extractCodesFromText(textStr);
                dates = extractDatesFromPage(textStr, docs);
                if (codes.length > 0) {
                  const previewCanvas = await renderPdfPageAdaptive(page, 1200);
                  dataUrl = makePhotoPreviewUrl(previewCanvas, 1100, 0.68);
                  previewCanvas.width = 0; previewCanvas.height = 0;
                }
              }
              try { page.cleanup(); } catch (_) {}
            }

            const pageEntry = {
              pageNum: globalPageSeq,
              fileName: `${item.name} 第${p}页`,
              url: dataUrl,
              docs,
              codes,
              dates,
              matchedTicketIds: []
            };
            state.pdfPages.push(pageEntry);

            if (codes.length > 0) {
              donePages++;
              runAutoMatchScoped();
              updateStatus(`高速解析第 ${donePages}/${totalPages} 页`);
            } else {
              ocrQueue.push({ pageEntry, pdf: item.pdf, p });
            }
            if (globalPageSeq % 15 === 0) await U.bgSleep(0);
          }
        }

        savePdfPagesLocal();
        persistState();
        refreshIfVisible();

        if (ocrQueue.length > 0 && window.Tesseract) {
          updateStatus(`启动左列编码放大 + 多核 OCR 识别 ${ocrQueue.length} 页出库单...`);
          const pool = await getOcrWorkerPool((msg) => updateStatus(msg), ocrQueue.length);
          let qIdx = 0;

          const FULL_WHITELIST = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-./: ';
          const CODE_WHITELIST = '0123456789OQDILSBGZ-./ ';
          const scopedCodePool = Array.from(new Set(
            getScopedTickets().flatMap(t => (t.items || []).map(it => U.formatCode(it.code)).filter(c => isValidMaterialCode(c)))
          ));
          const hasScopedMatch = (codeSet) => {
            if (!codeSet || !codeSet.size) return false;
            if (!scopedCodePool.length) return true;
            const pArr = Array.from(codeSet);
            return scopedCodePool.some(tc => codeMatchScore(tc, pArr) >= 6);
          };
          const setWorkerWhitelist = async (w, list) => {
            if (!w || typeof w.setParameters !== 'function') return;
            try { await w.setParameters({ tessedit_char_whitelist: list }); } catch (_) {}
          };

          async function runWorker(worker) {
            while (qIdx < ocrQueue.length) {
              const job = ocrQueue[qIdx++];
              ocrPages++;
              let src = null;
              try {
                const pdfPage = await job.pdf.getPage(job.p);
                src = await renderPdfPageAdaptive(pdfPage, 2000);
                job.pageEntry.url = makePhotoPreviewUrl(src, 1400, 0.78);
                try { pdfPage.cleanup(); } catch (_) {}

                const codeSet = new Set();
                let combinedTxt = '';

                // 1) 主通道（高速且超清晰）：精准框选 ERP「物料 Code」列（避开左侧装订黑孔与右侧中文列名），去横竖框线 + 纯数字白名单
                await setWorkerWhitelist(worker, CODE_WHITELIST);
                const erpColCanvas = cropAndEnhanceCanvas(src, { x: 0.06, y: 0.16, w: 0.18, h: 0.78 }, 2.0, true);
                const rErpCol = await recognizeSafe(worker, erpColCanvas);
                erpColCanvas.width = 0; erpColCanvas.height = 0;
                const erpColTxt = rErpCol.data.text || '';
                combinedTxt += erpColTxt + '\n';
                extractCodesFromText(erpColTxt).forEach(c => codeSet.add(c));

                // 1b) 若窄列未命中当前底表任何有效编码（左移扫描件 / 助记码误干扰 / Borrow List 不在帐短码），扩宽至 x=1%~43% + 去框线复扫
                if (!hasScopedMatch(codeSet)) {
                  const codeColCanvas = cropAndEnhanceCanvas(src, { x: 0.01, y: 0.14, w: 0.42, h: 0.80 }, 1.9, true);
                  const rCodeCol = await recognizeSafe(worker, codeColCanvas);
                  codeColCanvas.width = 0; codeColCanvas.height = 0;
                  const codeColTxt = rCodeCol.data.text || '';
                  combinedTxt += codeColTxt + '\n';
                  extractCodesFromText(codeColTxt).forEach(c => codeSet.add(c));
                }

                // 1c) 若二值化仍未命中底表编码，对清晰原图左列直接放大识别一次（防细笔画黑字被二值化打断）
                if (!hasScopedMatch(codeSet)) {
                  const rawColCanvas = cropRawCanvas(src, { x: 0.01, y: 0.14, w: 0.42, h: 0.80 }, 1.9);
                  const rRawCol = await recognizeSafe(worker, rawColCanvas);
                  rawColCanvas.width = 0; rawColCanvas.height = 0;
                  const rawColTxt = rRawCol.data.text || '';
                  combinedTxt += rawColTxt + '\n';
                  extractCodesFromText(combinedTxt).forEach(c => codeSet.add(c));
                }

                // 2) 恢复全字符白名单，专扫表头单据号、版式与日期区（y=5%~45%）
                await setWorkerWhitelist(worker, FULL_WHITELIST);
                const hdrCanvas = cropAndEnhanceCanvas(src, { x: 0.02, y: 0.05, w: 0.96, h: 0.40 }, 1.4, true);
                const rHdr = await recognizeSafe(worker, hdrCanvas);
                hdrCanvas.width = 0; hdrCanvas.height = 0;
                const hdrTxt = rHdr.data.text || '';
                combinedTxt += hdrTxt + '\n';
                extractCodesFromText(combinedTxt).forEach(c => codeSet.add(c));

                // 3) 若仍未命中有效编码（非标准排版/手机歪拍/横拍），兜底跑去框线整页 + 90°旋转 OCR
                if (!hasScopedMatch(codeSet)) {
                  const enhanced = stripTableGridLines(preprocessScanCanvas(src, 0));
                  const rFull = await recognizeSafe(worker, enhanced);
                  enhanced.width = 0; enhanced.height = 0;
                  const fullTxt = rFull.data.text || '';
                  combinedTxt += fullTxt + '\n';
                  extractCodesFromText(combinedTxt).forEach(c => codeSet.add(c));
                }
                if (!hasScopedMatch(codeSet)) {
                  const rot90 = stripTableGridLines(preprocessScanCanvas(src, 90));
                  const rRot = await recognizeSafe(worker, rot90);
                  rot90.width = 0; rot90.height = 0;
                  const rotTxt = rRot.data.text || '';
                  combinedTxt += rotTxt + '\n';
                  extractCodesFromText(combinedTxt).forEach(c => codeSet.add(c));
                }

                const codes = Array.from(codeSet);
                const docs = Array.from(new Set([...(job.pageEntry.docs || []), ...extractDocsFromText(combinedTxt)]));
                const dates = Array.from(new Set([...(job.pageEntry.dates || []), ...extractDatesFromPage(combinedTxt, docs)])).sort();

                job.pageEntry.docs = docs;
                job.pageEntry.codes = codes;
                job.pageEntry.dates = dates;
                job.pageEntry.rawText = combinedTxt.slice(0, 1200);
              } catch (_) {
                // 单页异常不阻塞后续页
              } finally {
                await setWorkerWhitelist(worker, FULL_WHITELIST);
                if (src) { src.width = 0; src.height = 0; }
              }
              donePages++;

              const added = runAutoMatchScoped();
              if (added > 0 || donePages % 6 === 0 || donePages === totalPages) {
                savePdfPagesLocal();
                persistState();
                if (added > 0) refreshIfVisible();
              }
              updateStatus(`多核 OCR 核对 ${donePages}/${totalPages} 页`);
              await U.bgSleep(0);
            }
          }

          if (pool && pool.length) await Promise.all(pool.map(w => runWorker(w)));
          else await runWorker(null);
        }

        // 若文件名没写日期，尝试根据 PDF 页内识别出的实际日期自动对齐日期范围
        if (!fnRange && state.availDates.length) {
          const detectedInAvail = Array.from(new Set(
            state.pdfPages.flatMap(p => p.dates || []).filter(d => state.availDates.includes(d))
          )).sort();
          if (detectedInAvail.length > 0) {
            state.startDate = detectedInAvail[0];
            state.endDate = detectedInAvail[detectedInAvail.length - 1];
          }
        }

        runAutoMatchScoped();

        // 二次智能补扫：对本地 OCR 未检出编码或未核上的全部页面，自动调云端视觉提取 长/短编码+部门+品名+领料人+备注+数量
        const remainProblemPages = state.pdfPages.filter(p =>
          (!p.matchedTicketIds || !p.matchedTicketIds.length) && !p.aiScanned
        );
        let aiAutoSummary = '';
        if (remainProblemPages.length > 0) {
          const aiRes = await runAiRescanProblemPages(remainProblemPages, true);
          if (aiRes && aiRes.abortedReason) {
            aiAutoSummary = ` · AI补扫未启用(${aiRes.abortedReason})`;
          } else if (aiRes && aiRes.failCnt > 0) {
            aiAutoSummary = ` · AI补扫失败${aiRes.failCnt}页${aiRes.lastAiError ? `(${aiRes.lastAiError.slice(0, 40)})` : ''}`;
          } else if (aiRes && aiRes.recovered > 0) {
            aiAutoSummary = ` · AI补提${aiRes.recovered}页`;
          }
        }

        const scoped = getScopedTickets();
        const foundCodes = new Set(state.pdfPages.flatMap(p => p.codes || [])).size;
        const autoCnt = scoped.filter(t => t.matchType === 'auto').length;
        const remainCnt = scoped.filter(t => !t.checked).length;

        const rangeTxt = state.startDate === state.endDate
          ? (state.startDate || '全部')
          : `${state.startDate} ~ ${state.endDate}`;

        if (!scoped.length) {
          state.scanLog = `⚠️ 已扫完 ${totalPages} 页 PDF（检出 ${foundCodes} 个物料编码）${aiAutoSummary}，但当前选定日期 [${rangeTxt}] 在底表中无单据，请切换上方日期区间或先同步底表！`;
          setGlobalBgPill(`⚠️ 日期[${rangeTxt}]无底表单据`, true, true);
        } else {
          state.scanLog = `✅ 核对完成 [${rangeTxt}]：共 ${totalPages} 页 PDF（检出 ${foundCodes} 个编码）${aiAutoSummary}｜ 平台已核销 ${autoCnt}/${scoped.length} 张单据，仅剩 ${remainCnt} 张待人工核对！`;
          persistState();
          setGlobalBgPill(`✅ 核完[${rangeTxt}] · 剩${remainCnt}单`, true, true);
          setTimeout(() => { if (!state.scanning) setGlobalBgPill('', false); }, 12000);
          U.toast(`[${rangeTxt}] 自动核销 ${autoCnt} 张，仅剩 ${remainCnt} 张未检索到需人工复核！${aiAutoSummary}`, aiAutoSummary.includes('失败') || aiAutoSummary.includes('未启用') ? 'warn' : 'success');
        }
      } catch (err) {
        state.scanLog = `❌ 出库 PDF 核对异常：${err.message}`;
        setGlobalBgPill('', false);
        U.toast('PDF 核对异常：' + err.message, 'error');
      } finally {
        state.scanning = false;
        try { loaded.forEach(x => { try { x.pdf && x.pdf.destroy(); } catch (_) {} }); } catch (_) {}
        try { pdfBlobUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch (_) {} }); } catch (_) {}
        try { releaseBgKeepAlive(); } catch (_) {}
        savePdfPagesLocal();
        persistState();
        refreshIfVisible();
      }
    })();
  }

  /** 云端 AI 视觉二次精扫（专治针式复写联/淡字/不在帐领用单：带 429/5xx 指数退避重试，同时补提长短编码+单据号+部门+领料人+物资名称+备注+数量并触发二次匹配） */
  async function runAiRescanProblemPages(targetPages, isAutoFollowup = false) {
    const pages = Array.isArray(targetPages) && targetPages.length
      ? targetPages
      : state.pdfPages.filter(p => !p.matchedTicketIds || !p.matchedTicketIds.length);
    if (!pages.length) {
      if (!isAutoFollowup) U.toast('当前没有未核对上的页面需要 AI 精扫', 'info');
      return;
    }
    if (!isAutoFollowup && state.scanning) {
      U.toast('正在后台扫描中，请稍候完成', 'warn');
      return;
    }

    const ownLock = !isAutoFollowup;
    if (ownLock) state.scanning = true;
    const releaseBgKeepAlive = (ownLock && typeof U.acquireBgKeepAlive === 'function') ? U.acquireBgKeepAlive('photo_ai') : () => {};
    let done = 0;
    let recovered = 0;
    let failCnt = 0;
    let lastAiError = '';
    let abortedReason = '';
    const total = pages.length;

    const updateAiStatus = () => {
      const scoped = getScopedTickets();
      const autoCnt = scoped.filter(t => t.matchType === 'auto').length;
      state.scanLog = `✨ AI 二次精扫未核页 ${done}/${total}（已补提 ${recovered} 页 · 长短编码+部门+品名+备注）｜ 已核销 ${autoCnt}/${scoped.length} 张`;
      setGlobalBgPill(`✨ AI精扫 ${done}/${total}页`, true, false);
      const stEl = activeRoot && activeRoot.isConnected ? activeRoot.querySelector('#p-scan-log') : null;
      if (stEl) stEl.textContent = state.scanLog;
    };
    updateAiStatus();

    const sleepMs = ms => (typeof U.bgSleep === 'function' ? U.bgSleep(ms) : new Promise(r => setTimeout(r, ms)));
    const callOcrWithRetry = async (pg) => {
      const delays = [1200, 2600, 4500];
      let lastErr = '';
      for (let attempt = 0; attempt <= delays.length; attempt++) {
        try {
          const resp = await fetch('/api/ocr-shot', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              imageBase64: pg.url,
              mimeType: 'image/jpeg',
              module: companyMode,
              mode: 'slip'
            })
          });
          const j = await resp.json().catch(() => null);
          if (resp.ok && j && j.ok) return { ok: true, data: j.data || {} };
          if (j && j.configured === false) return { ok: false, fatal: '未配置云端 AI Key' };
          lastErr = (j && j.error) ? String(j.error) : `HTTP ${resp.status}`;
          const retryable = resp.status === 429 || resp.status >= 500 || resp.status === 408
            || !!(j && j.retryable)
            || /429|500|502|503|504|408|timeout|RESOURCE_EXHAUSTED|overloaded|暂不可用/i.test(lastErr);
          if (retryable && attempt < delays.length) {
            await sleepMs(delays[attempt]);
            continue;
          }
          return { ok: false, error: lastErr };
        } catch (err) {
          lastErr = err && err.message ? err.message : '网络异常';
          if (attempt < delays.length) {
            await sleepMs(delays[attempt]);
            continue;
          }
          return { ok: false, error: lastErr };
        }
      }
      return { ok: false, error: lastErr };
    };

    let idx = 0;
    const worker = async () => {
      while (idx < total && !abortedReason) {
        const pg = pages[idx++];
        try {
          const resAi = await callOcrWithRetry(pg);
          if (!resAi.ok) {
            if (resAi.fatal) {
              abortedReason = resAi.fatal;
              break;
            }
            failCnt++;
            if (resAi.error) lastAiError = resAi.error;
            done++;
            updateAiStatus();
            continue;
          }
          const d = resAi.data || {};
          const meta = d.meta || {};
          const rows = Array.isArray(d.rows) ? d.rows : [];

          const newCodes = new Set(pg.codes || []);
          const newDocs = new Set(pg.docs || []);
          const newDates = new Set(pg.dates || []);
          if (meta.docNo) {
            extractDocsFromText(meta.docNo).forEach(x => newDocs.add(x));
          }
          if (meta.date) newDates.add(meta.date);

          const names = [];
          const remarks = [];
          if (meta.remark) remarks.push(meta.remark);
          const qtys = [];
          for (const r of rows) {
            if (r.code) {
              const normC = U.formatCode(r.code).toUpperCase();
              if (isValidMaterialCode(normC)) newCodes.add(normC);
              else extractCodesFromText(r.code).forEach(x => newCodes.add(x));
            }
            if (r.name) names.push(r.name);
            if (r.remark) {
              remarks.push(r.remark);
              extractDocsFromText(r.remark).forEach(x => newDocs.add(x));
            }
            if (r.qty) qtys.push(r.qty);
          }

          pg.codes = Array.from(newCodes);
          pg.docs = Array.from(newDocs);
          pg.dates = Array.from(newDates).sort();
          pg.aiScanned = true;
          pg.aiMeta = {
            docNo: meta.docNo || '',
            dept: meta.dept || (rows.find(r => r.dept) || {}).dept || '',
            person: meta.person || (rows.find(r => r.person) || {}).person || '',
            warehouse: meta.warehouse || '',
            names: Array.from(new Set(names)).slice(0, 15),
            remarks: Array.from(new Set(remarks)).slice(0, 15),
            qtys: Array.from(new Set(qtys)).slice(0, 15)
          };
          if (pg.codes.length > 0 || pg.aiMeta.dept || pg.aiMeta.names.length > 0) recovered++;

          const added = runAutoMatchScoped();
          done++;
          if (added > 0 || done % 3 === 0 || done === total) {
            savePdfPagesLocal();
            persistState();
            if (added > 0) refreshIfVisible();
          }
          updateAiStatus();
        } catch (err) {
          failCnt++;
          if (err && err.message) lastAiError = err.message;
          done++;
          updateAiStatus();
        }
      }
    };

    try {
      const concurrency = Math.min(2, total);
      await Promise.all(Array.from({ length: concurrency }, () => worker()));
      runAutoMatchScoped();
      savePdfPagesLocal();
      persistState();
      if (ownLock) {
        const scoped = getScopedTickets();
        const autoCnt = scoped.filter(t => t.matchType === 'auto').length;
        const remainCnt = scoped.filter(t => !t.checked).length;
        const leftProb = state.pdfPages.filter(p => {
          if (p.matchedTicketIds && p.matchedTicketIds.length > 0) return false;
          const hasAiInfo = !!(p.aiMeta && (p.aiMeta.dept || (p.aiMeta.names && p.aiMeta.names.length > 0)));
          return (!p.codes || !p.codes.length) && !hasAiInfo;
        }).length;
        const errHint = (!abortedReason && failCnt > 0 && lastAiError) ? ` · 接口失败${failCnt}页(${lastAiError.slice(0, 60)})` : '';
        state.scanLog = abortedReason
          ? `⚠️ AI 二次精扫已跳过（${abortedReason}）`
          : `✅ AI 二次精扫完成：补扫 ${done} 页（有效识别 ${recovered} 页，剩余问题页 ${leftProb}${errHint}）｜ 当前已核销 ${autoCnt}/${scoped.length} 张，剩 ${remainCnt} 张待核`;
        setGlobalBgPill(`✅ AI精扫完成 · 剩${remainCnt}单`, true, true);
        setTimeout(() => { if (!state.scanning) setGlobalBgPill('', false); }, 10000);
        U.toast(abortedReason
          ? `AI 二次精扫未启用：${abortedReason}`
          : (recovered === 0 && failCnt > 0 && lastAiError
            ? `AI 精扫接口异常：${lastAiError.slice(0, 80)}`
            : `✨ AI 二次精扫完成：有效补提 ${recovered}/${done} 页，当前剩余 ${remainCnt} 张待核对`),
          (abortedReason || (recovered === 0 && failCnt > 0)) ? 'warn' : 'success');
      }
      return { done, recovered, failCnt, abortedReason, lastAiError };
    } finally {
      if (ownLock) {
        state.scanning = false;
        try { releaseBgKeepAlive(); } catch (_) {}
        refreshIfVisible();
      }
    }
  }

  function renderModule(root) {
    const scopedTickets = getScopedTickets();
    const total = scopedTickets.length;
    const autoDone = scopedTickets.filter(t => t.checked && t.matchType === 'auto').length;
    const manualDone = scopedTickets.filter(t => t.checked && t.matchType === 'manual').length;
    const notIssuedDone = scopedTickets.filter(t => t.checked && t.matchType === 'not_issued').length;
    const missing = scopedTickets.filter(t => !t.checked);

    let listToShow = scopedTickets;
    if (state.auditFilter === 'unmatched') listToShow = missing;
    else if (state.auditFilter === 'auto') listToShow = scopedTickets.filter(t => t.checked && t.matchType === 'auto');
    else if (state.auditFilter === 'manual') listToShow = scopedTickets.filter(t => t.checked && t.matchType === 'manual');
    else if (state.auditFilter === 'not_issued') listToShow = scopedTickets.filter(t => t.checked && t.matchType === 'not_issued');
    else if (state.auditFilter === 'done') listToShow = scopedTickets.filter(t => t.checked);

    const classifyPage = p => {
      if (p.matchedTicketIds && p.matchedTicketIds.length > 0) return 'matched';
      const hasAiInfo = !!(p.aiMeta && (p.aiMeta.dept || (p.aiMeta.names && p.aiMeta.names.length > 0)));
      if ((!p.codes || p.codes.length === 0) && !hasAiInfo) return 'problem';
      return 'unmatched';
    };
    const pageMatchedCnt = state.pdfPages.filter(p => classifyPage(p) === 'matched').length;
    const pageUnmatchedCnt = state.pdfPages.filter(p => classifyPage(p) === 'unmatched').length;
    const pageProblemCnt = state.pdfPages.filter(p => classifyPage(p) === 'problem').length;
    if (!state.pageFilter) state.pageFilter = state.onlyUnmatchedPages ? 'unmatched' : 'all';

    const visiblePages = state.pageFilter === 'all'
      ? state.pdfPages
      : state.pdfPages.filter(p => classifyPage(p) === state.pageFilter);
    if (state.activePageIdx >= visiblePages.length) state.activePageIdx = Math.max(0, visiblePages.length - 1);
    const curPage = visiblePages[state.activePageIdx];

    const rangeLabel = state.startDate && state.endDate
      ? (state.startDate === state.endDate ? state.startDate : `${state.startDate} ~ ${state.endDate}`)
      : '全部日期';

    const isHjfMode = companyMode === 'hjf';
    const isOstVnMode = companyMode === 'ost_vnext';
    const isKpsMode = companyMode === 'kps';
    const isBjlMode = companyMode === 'bjl';
    const isCkmMode = companyMode === 'ckm';
    const isDeskB = isKpsMode || isBjlMode || isCkmMode;
    const brand = isOstVnMode ? 'OST(新)' : companyMode.toUpperCase();

    root.innerHTML = `
      <div class="panel">
        <div class="panel-title">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>📑 ${brand} 出库 PDF 核对</span>
            <div style="display:inline-flex;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f1f5f9;" title="切换开单岗位：A岗(HJF+OST) ｜ B岗(KPS+BJL+CKM)">
              <button type="button" id="p-desk-a" class="btn-sm" style="border:none;border-radius:0;padding:4px 9px;font-weight:700;${!isDeskB ? 'background:#1e293b;color:#fff;' : 'background:transparent;color:#475569;'}">A岗</button>
              <button type="button" id="p-desk-b" class="btn-sm" style="border:none;border-radius:0;padding:4px 9px;font-weight:700;${isDeskB ? 'background:#0f766e;color:#fff;' : 'background:transparent;color:#475569;'}">B岗</button>
            </div>
            <div class="wb-seg-toggle" style="display:inline-flex;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f8fafc;">
              ${!isDeskB ? `
                <button type="button" id="p-mode-hjf" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isHjfMode ? 'background:#1d4ed8;color:#fff;' : 'background:transparent;color:#475569;'}">HJF</button>
                <button type="button" id="p-mode-ost-vn" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isOstVnMode ? 'background:#d97706;color:#fff;' : 'background:transparent;color:#475569;'}" title="A岗 · OST(新)（直连 OST_Ledger_DB_v1 / OST(新)16列）">OST(新)</button>
              ` : `
                <button type="button" id="p-mode-kps" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isKpsMode ? 'background:#0f766e;color:#fff;' : 'background:transparent;color:#475569;'}">KPS</button>
                <button type="button" id="p-mode-bjl" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isBjlMode ? 'background:#0284c7;color:#fff;' : 'background:transparent;color:#475569;'}" title="B岗 · BJL（直连 BJL 材料出库单 16 列）">BJL</button>
                <button type="button" id="p-mode-ckm" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isCkmMode ? 'background:#db2777;color:#fff;' : 'background:transparent;color:#475569;'}" title="B岗 · CKM（直连 CKM 材料出库单 16 列）">CKM</button>
              `}
            </div>
          </div>
          <span class="pill ${missing.length ? 'pill-red' : 'pill-green'}">${U.escHtml(rangeLabel)} ｜ 待核对：${missing.length} / ${total}</span>
        </div>
        <div class="kpi-grid">
          <div class="kpi-card blue" id="p-kpi-all" style="cursor:pointer;"><div class="kpi-label">独立单据</div><div class="kpi-val">${total}</div></div>
          <div class="kpi-card green" id="p-kpi-auto" style="cursor:pointer;"><div class="kpi-label">🤖 自动核销</div><div class="kpi-val">${autoDone}</div></div>
          <div class="kpi-card" id="p-kpi-manual" style="cursor:pointer;border-color:#c4b5fd;"><div class="kpi-label">👤 人工已核</div><div class="kpi-val" style="color:#6d28d9;">${manualDone}</div></div>
          <div class="kpi-card" id="p-kpi-notissued" style="cursor:pointer;border-color:#cbd5e1;"><div class="kpi-label">🚫 已标不开</div><div class="kpi-val" style="color:#475569;">${notIssuedDone}</div></div>
          <div class="kpi-card ${missing.length ? 'red' : 'green'}" id="p-kpi-unmatched" style="cursor:pointer;"><div class="kpi-label">🔴 待核对</div><div class="kpi-val">${missing.length}</div></div>
        </div>
        <div class="toolbar" style="margin-bottom:6px;">
          <button class="btn btn-primary" id="p-sync-hjf" title="同步 ${brand} 出库底表/材料出库单">🔄 同步${brand}</button>
          <button class="btn btn-warning" id="p-up-pdf" title="导入出库单扫描 PDF">📄 导入PDF</button>
          <input type="file" id="p-in-pdf" accept=".pdf" multiple class="hidden-input" />
          <select id="p-date-start" title="起始日期">
            <option value="">开始日期</option>
            ${state.availDates.map(d => `<option value="${d}" ${d === state.startDate ? 'selected' : ''}>${d}</option>`).join('')}
          </select>
          <span style="color:#64748b;">至</span>
          <select id="p-date-end" title="结束日期">
            <option value="">结束日期</option>
            ${state.availDates.map(d => `<option value="${d}" ${d === state.endDate ? 'selected' : ''}>${d}</option>`).join('')}
          </select>
          <span style="flex:1"></span>
          <button class="btn btn-success" id="p-copy-missing" ${!missing.length ? 'disabled' : ''} title="复制缺单催办清单">📋 复制缺单 (${missing.length})</button>
          <button class="btn" id="p-tools-btn" title="手动导入底表与清空数据">⚙️ 更多</button>
        </div>
        <div id="p-tools-vault" style="display:none;">
          <button class="btn" id="p-up-csv">📂 手动导入 ${brand} 总账 / 出库单 (.xlsx)</button>
          <input type="file" id="p-in-csv" accept=".csv,.xlsx,.xls" class="hidden-input" />
          <span class="pill pill-blue">${U.escHtml(state.sourceLabel || '待同步底表')}</span>
          <button class="btn btn-danger" id="p-clear-tickets" ${!state.tickets.length ? 'disabled' : ''} title="清空当前载入的底表单据">🗑️ 清空底表</button>
          <button class="btn btn-danger" id="p-clear-pdfs" ${!state.pdfPages.length ? 'disabled' : ''} title="清空全部已导入的出库 PDF">🗑️ 清空PDF</button>
        </div>
        <div id="p-scan-log" style="font-size:12px;color:#0369a1;margin-top:2px;">${U.escHtml(state.scanLog)}</div>
        ${state.pdfPages.length > 0 ? (() => {
          const pdfFileList = Array.from(new Set(state.pdfPages.map(p => p.fileName).filter(Boolean)));
          return `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-top:8px;padding:6px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:12px;">
            <span style="color:#64748b;font-weight:600;">已载入 PDF：</span>
            ${pdfFileList.map((fn, idx) => {
              const cnt = state.pdfPages.filter(p => p.fileName === fn).length;
              return `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px 2px 9px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;color:#334155;">
                <span>${U.escHtml(fn)} (${cnt}页)</span>
                <button type="button" class="p-del-pdf-file" data-idx="${idx}" title="移除" style="border:none;background:transparent;color:#94a3b8;cursor:pointer;font-weight:700;padding:0 3px;line-height:1;font-size:13px;" onmouseover="this.style.color='#dc2626'" onmouseout="this.style.color='#94a3b8'">×</button>
              </span>`;
            }).join('')}
          </div>`;
        })() : ''}
      </div>

      <style>.p-photo-split{grid-template-columns:minmax(0,1.25fr) minmax(0,1fr);}@media(max-width:960px){.p-photo-split{grid-template-columns:minmax(0,1fr);}}</style>
      <div class="split-grid p-photo-split" style="align-items:stretch;">
        <div class="panel" style="min-width:0;max-width:100%;overflow:hidden;">
          <div class="panel-title" style="flex-wrap:wrap;gap:6px;">
            <span>📄 上传照片 / PDF (${visiblePages.length ? `${state.activePageIdx + 1}/${visiblePages.length}` : '0'}页)</span>
            <div style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
              <button class="btn-sm p-page-filter ${state.pageFilter === 'all' ? 'btn-primary' : ''}" data-pf="all">📷 全部 (${state.pdfPages.length})</button>
              <button class="btn-sm p-page-filter ${state.pageFilter === 'matched' ? 'btn-primary' : ''}" data-pf="matched" style="${state.pageFilter === 'matched' ? 'background:#16a34a;border-color:#16a34a;color:#fff;' : ''}">✅ 核对成功 (${pageMatchedCnt})</button>
              <button class="btn-sm p-page-filter ${state.pageFilter === 'unmatched' ? 'btn-primary' : ''}" data-pf="unmatched" style="${state.pageFilter === 'unmatched' ? 'background:#dc2626;border-color:#dc2626;color:#fff;' : ''}">❌ 未核上 (${pageUnmatchedCnt})</button>
              <button class="btn-sm p-page-filter ${state.pageFilter === 'problem' ? 'btn-primary' : ''}" data-pf="problem" style="${state.pageFilter === 'problem' ? 'background:#d97706;border-color:#d97706;color:#fff;' : ''}">⚠️ 有问题 (${pageProblemCnt})</button>
              ${(pageProblemCnt + pageUnmatchedCnt) > 0 ? `<button class="btn-sm" id="p-ai-rescan" ${state.scanning ? 'disabled' : ''} style="background:#7c3aed;border-color:#7c3aed;color:#fff;font-weight:700;" title="调用云端AI从长短编码/部门/物资名称/备注二次精扫全部未核页并自动核销">✨ AI二次精扫 (${pageProblemCnt + pageUnmatchedCnt})</button>` : ''}
              <button class="btn-sm" id="m-prev" ${state.activePageIdx <= 0 ? 'disabled' : ''}>⬅</button>
              <button class="btn-sm" id="m-next" ${state.activePageIdx >= visiblePages.length - 1 ? 'disabled' : ''}>➡</button>
            </div>
          </div>
          ${visiblePages.length > 0 ? `
            <div style="display:flex;gap:5px;width:100%;max-width:100%;overflow-x:auto;padding:3px 2px 6px;margin-bottom:5px;border-bottom:1px solid #e2e8f0;box-sizing:border-box;">
              ${visiblePages.map((pg, i) => {
                const st = classifyPage(pg);
                const bd = i === state.activePageIdx ? '#2563eb' : (st === 'matched' ? '#86efac' : (st === 'problem' ? '#fcd34d' : '#fca5a5'));
                const tag = st === 'matched' ? '✅' : (st === 'problem' ? '⚠️' : '❌');
                return `<div class="p-thumb-item" data-pidx="${i}" style="flex:0 0 74px;cursor:pointer;border:2px solid ${bd};border-radius:6px;padding:2px;background:${i === state.activePageIdx ? '#eff6ff' : '#fff'};text-align:center;" title="${U.escHtml(pg.fileName + ' 第' + pg.pageNum + '页')}">
                  <img src="${pg.url}" style="width:100%;height:44px;object-fit:cover;border-radius:4px;display:block;" />
                  <div style="font-size:10px;color:#334155;margin-top:1px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;">${tag} P${pg.pageNum}</div>
                </div>`;
              }).join('')}
            </div>
          ` : ''}
          ${curPage ? (() => {
            const curSt = classifyPage(curPage);
            const reasonTxt = curPage.matchReason ? ` · ${curPage.matchReason}` : '';
            const aiSummary = curPage.aiMeta
              ? [curPage.aiMeta.dept, curPage.aiMeta.person, (curPage.aiMeta.names || []).slice(0, 2).join('/')].filter(Boolean).join(' · ')
              : '';
            const curBadge = curSt === 'matched'
              ? `<span class="pill pill-green">✅ 已核对成功 (${curPage.matchedTicketIds.length}单${U.escHtml(reasonTxt)})</span>`
              : (curSt === 'problem'
                  ? `<span class="pill pill-orange">⚠️ 有问题：未检出有效编码（可点上方 ✨ AI二次精扫）</span>`
                  : `<span class="pill pill-red">❌ 未核对成功（检出 ${curPage.codes.length} 码${aiSummary ? ' · ' + U.escHtml(aiSummary) : ''}，表内未匹配）</span>`);
            const canPrev = state.activePageIdx > 0;
            const canNext = state.activePageIdx < visiblePages.length - 1;
            return `
            <div style="display:flex;justify-content:space-between;align-items:center;font-size:12px;color:#475569;margin-bottom:5px;flex-wrap:wrap;gap:6px;">
              <span><b>第 ${curPage.pageNum} 页</b> · ${U.escHtml(curPage.fileName)}${aiSummary && curSt === 'matched' ? ` <span style="color:#6d28d9;">[${U.escHtml(aiSummary)}]</span>` : ''}</span>
              <span style="display:flex;gap:4px;align-items:center;flex-wrap:wrap;">
                ${curPage.dates && curPage.dates.length ? `<span class="pill pill-blue">${curPage.dates.join(', ')}</span>` : ''}
                ${curBadge}
              </span>
            </div>
            <div style="position:relative;height:clamp(520px,calc(100vh - 250px),860px);width:100%;display:flex;align-items:center;justify-content:center;background:#0f172a;border-radius:8px;padding:4px;box-sizing:border-box;overflow:hidden;user-select:none;">
              <button type="button" id="p-stage-prev" ${canPrev ? '' : 'disabled'} title="上一页" style="position:absolute;left:8px;top:50%;transform:translateY(-50%);width:36px;height:68px;border:none;border-radius:8px;background:rgba(15,23,42,.58);color:#fff;font-size:28px;font-weight:700;cursor:${canPrev ? 'pointer' : 'default'};opacity:${canPrev ? '0.82' : '0.18'};display:flex;align-items:center;justify-content:center;padding:0;z-index:3;transition:opacity .15s;" onmouseover="if(!this.disabled)this.style.opacity='1'" onmouseout="if(!this.disabled)this.style.opacity='0.82'">‹</button>
              <img id="p-cur-img" src="${curPage.url}" style="width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;border-radius:4px;cursor:zoom-in;display:block;position:relative;z-index:2;" title="点击照片全屏放大（左侧上一页 / 右侧下一页）" />
              <button type="button" id="p-stage-next" ${canNext ? '' : 'disabled'} title="下一页" style="position:absolute;right:8px;top:50%;transform:translateY(-50%);width:36px;height:68px;border:none;border-radius:8px;background:rgba(15,23,42,.58);color:#fff;font-size:28px;font-weight:700;cursor:${canNext ? 'pointer' : 'default'};opacity:${canNext ? '0.82' : '0.18'};display:flex;align-items:center;justify-content:center;padding:0;z-index:3;transition:opacity .15s;" onmouseover="if(!this.disabled)this.style.opacity='1'" onmouseout="if(!this.disabled)this.style.opacity='0.82'">›</button>
            </div>
          `; })() : (state.pdfPages.length > 0
            ? `<div class="empty-cell">当前分类下暂无照片，可点击上方切换「📷 全部」查看</div>`
            : `<div class="dropzone" id="p-media-drop">拖入出库扫描 PDF 或照片</div>`)}
        </div>

        <div class="panel">
          <div class="panel-title">
            <span>📑 ${brand} 单据核对 (${U.escHtml(rangeLabel)})</span>
            <div style="display:flex;gap:4px;flex-wrap:wrap;">
              <button class="btn-sm ${state.auditFilter === 'unmatched' ? 'btn-primary' : ''}" id="p-f-unmatched">🔴 未检出 (${missing.length})</button>
              <button class="btn-sm ${state.auditFilter === 'auto' ? 'btn-primary' : ''}" id="p-f-auto">🤖 自动 (${autoDone})</button>
              <button class="btn-sm ${state.auditFilter === 'manual' ? 'btn-primary' : ''}" id="p-f-manual">👤 人工 (${manualDone})</button>
              <button class="btn-sm ${state.auditFilter === 'not_issued' ? 'btn-primary' : ''}" id="p-f-notissued">🚫 不开 (${notIssuedDone})</button>
              <button class="btn-sm ${state.auditFilter === 'all' ? 'btn-primary' : ''}" id="p-f-all">全部 (${total})</button>
            </div>
          </div>
          <div style="max-height:clamp(520px,calc(100vh - 250px),860px);overflow-y:auto;padding-right:4px;">
            ${listToShow.length === 0 ? `<div class="empty-cell">${total === 0 ? `请点上方「🔄 同步${brand}」或在「⚙️ 更多」手动导入出库表 (.xlsx)` : (state.auditFilter === 'unmatched' ? `🎉 当前日期区间所有 ${brand} 单据均已核对完成！` : '当前分类下暂无单据')}</div>` :
              listToShow.map(t => {
                const isAuto = t.checked && t.matchType === 'auto';
                const isManual = t.checked && t.matchType === 'manual';
                const isNotIssued = t.checked && t.matchType === 'not_issued';
                const cardStyle = isNotIssued
                  ? 'cursor:default;background:#f1f5f9;border-color:#94a3b8;opacity:0.85;'
                  : (isManual
                    ? 'cursor:default;background:#f5f3ff;border-color:#c4b5fd;'
                    : 'cursor:default;');
                const icon = isNotIssued ? '🚫' : (isManual ? '👤' : (isAuto ? '✅' : '🔴'));
                const statusPill = isNotIssued
                  ? `<span class="pill" style="background:#e2e8f0;color:#334155;">🚫 已标不开</span>`
                  : (isManual
                    ? `<span class="pill" style="background:#ede9fe;color:#6d28d9;">👤 人工已核</span>`
                    : `<span class="pill pill-green">🤖 平台已核</span>`);
                return `
                <div class="photo-card ${t.checked ? 'checked' : 'missing'}" style="${cardStyle}">
                  <div style="display:flex;justify-content:space-between;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:5px;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
                      <b style="font-size:13px;${isNotIssued ? 'text-decoration:line-through;color:#64748b;' : ''}">${icon} ${U.escHtml(t.dept)}</b>
                      ${t.tag ? `<span class="pill pill-blue">${U.escHtml(t.tag)}</span>` : ''}
                      <span style="font-size:11.5px;color:#64748b;">${U.escHtml(t.date || '')}${t.rec ? ' · ' + U.escHtml(t.rec) : ''}</span>
                    </div>
                    <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
                      ${t.matchedPage ? `<button class="btn-sm p-jump-page" data-page="${t.matchedPage}" title="跳转到左侧 PDF 对应页复查">👁 第${t.matchedPage}页</button>` : ''}
                      ${t.checked
                        ? `${statusPill}
                           <button class="btn-sm p-toggle-one" data-tid="${t.id}">↩ 撤销</button>`
                        : `<button class="btn-sm btn-primary p-toggle-one" data-tid="${t.id}" style="background:#2563eb;color:#fff;border-color:#2563eb;">✔ 人工确认已发</button>
                           <button class="btn-sm p-mark-notissued" data-tid="${t.id}" style="background:#475569;color:#fff;border-color:#475569;" title="标记此单不开，不计入缺单催办">🚫 标注不开</button>`}
                    </div>
                  </div>
                  <div style="font-size:12px;color:${isNotIssued ? '#64748b' : '#1e293b'};line-height:1.55;${isNotIssued ? 'text-decoration:line-through;' : ''}">
                    ${t.items.map(it => `${it.code ? `<span style="font-family:monospace;color:#2563eb;font-size:11px;margin-right:2px;">[${U.escHtml(it.code)}]</span>` : ''}${U.escHtml(it.name)}(<b>${U.escHtml(it.qty)}${U.escHtml(it.unit)}</b>)`).join('、')}
                  </div>
                </div>
              `;
              }).join('')}
          </div>
        </div>
      </div>
    `;

    if (WB.activeModId === 'mod_photo_check' && typeof WB.setFormatScope === 'function') {
      const fScope = companyMode === 'hjf' ? '' : companyMode;
      const fLabel = companyMode === 'hjf' ? '' : `${brand} 照片核对`;
      WB.setFormatScope(fScope, fLabel);
    }

    const switchPhotoCompany = async nextMode => {
      if (state.scanning) return U.toast('正在扫描 PDF，请稍后再切换', 'warn');
      if (companyMode === nextMode) return;
      companyMode = nextMode;
      try { localStorage.setItem(COMPANY_MODE_KEY, companyMode); } catch {}
      resetStateForCompanySwitch();
      renderModule(root);
      await hydrateState();
      if (!state.manualFileLoaded && !state.tickets.length) await syncFromHjfLedger(true);
      renderModule(root);
      const nextBrand = companyMode === 'ost_vnext' ? 'OST(新)' : companyMode.toUpperCase();
      U.toast(`已切换至 ${nextBrand} 出库照片核对`, 'info');
    };
    const btnPDeskA = root.querySelector('#p-desk-a');
    const btnPDeskB = root.querySelector('#p-desk-b');
    if (btnPDeskA) btnPDeskA.onclick = () => switchPhotoCompany('hjf');
    if (btnPDeskB) btnPDeskB.onclick = () => switchPhotoCompany('kps');
    const btnPModeHjf = root.querySelector('#p-mode-hjf');
    const btnPModeOstVn = root.querySelector('#p-mode-ost-vn');
    const btnPModeKps = root.querySelector('#p-mode-kps');
    const btnPModeBjl = root.querySelector('#p-mode-bjl');
    const btnPModeCkm = root.querySelector('#p-mode-ckm');
    if (btnPModeHjf) btnPModeHjf.onclick = () => switchPhotoCompany('hjf');
    if (btnPModeOstVn) btnPModeOstVn.onclick = () => switchPhotoCompany('ost_vnext');
    if (btnPModeKps) btnPModeKps.onclick = () => switchPhotoCompany('kps');
    if (btnPModeBjl) btnPModeBjl.onclick = () => switchPhotoCompany('bjl');
    if (btnPModeCkm) btnPModeCkm.onclick = () => switchPhotoCompany('ckm');

    U.wireToolsTrigger(root, '#p-tools-btn', '#p-tools-vault', '出库 PDF 核对 · 工具箱', '手动导入总账与清空底表/PDF 记录');
    root.querySelector('#p-sync-hjf').onclick = async () => {
      await syncFromHjfLedger(false);
      renderModule(root);
    };

    const inCsv = root.querySelector('#p-in-csv');
    root.querySelector('#p-up-csv').onclick = () => inCsv.click();
    inCsv.onchange = async e => {
      if (!e.target.files[0]) return;
      try {
        await loadHjfExcelFile(e.target.files[0]);
        renderModule(root);
      } catch (err) {
        U.toast('HJF 出库表解析失败：' + err.message, 'error');
      }
      e.target.value = '';
    };

    const inPdf = root.querySelector('#p-in-pdf');
    root.querySelector('#p-up-pdf').onclick = () => inPdf.click();
    const drop = root.querySelector('#p-media-drop');
    if (drop) {
      drop.onclick = () => inPdf.click();
      drop.ondragover = e => { e.preventDefault(); drop.classList.add('dragover'); };
      drop.ondragleave = () => drop.classList.remove('dragover');
      drop.ondrop = e => {
        e.preventDefault();
        drop.classList.remove('dragover');
        startBackgroundPdfAudit(e.dataTransfer.files);
      };
    }
    inPdf.onchange = e => {
      const files = Array.from(e.target.files || []);
      e.target.value = '';
      if (files.length) startBackgroundPdfAudit(files);
    };

    root.querySelector('#p-date-start').onchange = e => {
      state.startDate = e.target.value;
      if (!state.endDate || (state.startDate && state.endDate < state.startDate)) {
        state.endDate = state.startDate;
      }
      if (state.pdfPages.length > 0) runAutoMatchScoped();
      persistState();
      renderModule(root);
    };
    root.querySelector('#p-date-end').onchange = e => {
      state.endDate = e.target.value;
      if (!state.startDate || (state.endDate && state.startDate > state.endDate)) {
        state.startDate = state.endDate;
      }
      if (state.pdfPages.length > 0) runAutoMatchScoped();
      persistState();
      renderModule(root);
    };

    root.querySelectorAll('.p-page-filter').forEach(btn => {
      btn.onclick = () => {
        state.pageFilter = btn.dataset.pf || 'all';
        state.onlyUnmatchedPages = state.pageFilter === 'unmatched';
        state.activePageIdx = 0;
        renderModule(root);
      };
    });
    const btnAiRescan = root.querySelector('#p-ai-rescan');
    if (btnAiRescan) {
      btnAiRescan.onclick = () => runAiRescanProblemPages(null, false);
    }
    root.querySelectorAll('.p-thumb-item').forEach(el => {
      el.onclick = () => {
        state.activePageIdx = Number(el.dataset.pidx) || 0;
        renderModule(root);
      };
    });
    const openZoomModalAt = (startIdx) => {
      if (!visiblePages.length) return;
      let zIdx = Math.max(0, Math.min(visiblePages.length - 1, startIdx));
      const old = document.getElementById('p-zoom-modal');
      if (old) old.remove();
      const wrap = document.createElement('div');
      wrap.id = 'p-zoom-modal';
      wrap.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.86);z-index:10050;display:flex;align-items:center;justify-content:center;padding:6px;';
      const renderZoom = () => {
        const pg = visiblePages[zIdx];
        if (!pg) return;
        const canP = zIdx > 0, canN = zIdx < visiblePages.length - 1;
        wrap.innerHTML = `<div style="background:#fff;border-radius:10px;width:98vw;height:96vh;max-width:98vw;max-height:96vh;display:flex;flex-direction:column;overflow:hidden;">
          <div style="padding:8px 14px;background:#0f172a;color:#fff;display:flex;justify-content:space-between;align-items:center;gap:10px;">
            <b>🖼️ ${U.escHtml(pg.fileName)} · 第 ${pg.pageNum} 页 (${zIdx + 1}/${visiblePages.length})</b>
            <div style="display:flex;gap:6px;align-items:center;">
              <button id="p-zoom-prev" class="btn-sm" ${canP ? '' : 'disabled'} style="background:#1e293b;color:#fff;border-color:#475569;">⬅ 上一页</button>
              <button id="p-zoom-next" class="btn-sm" ${canN ? '' : 'disabled'} style="background:#1e293b;color:#fff;border-color:#475569;">下一页 ➡</button>
              <button id="p-zoom-close" class="btn-sm" style="background:#334155;color:#fff;border-color:#475569;">✕ 关闭 (ESC)</button>
            </div>
          </div>
          <div style="flex:1;min-height:0;overflow:auto;padding:4px;background:#0f172a;display:flex;align-items:center;justify-content:center;">
            <button type="button" id="p-zoom-edge-prev" ${canP ? '' : 'disabled'} style="position:fixed;left:22px;top:50%;transform:translateY(-50%);width:42px;height:68px;border:none;border-radius:10px;background:rgba(15,23,42,.62);color:#fff;font-size:28px;cursor:${canP ? 'pointer' : 'default'};opacity:${canP ? '0.85' : '0.2'};">‹</button>
            <img src="${pg.url}" style="width:100%;height:100%;max-width:100%;max-height:100%;object-fit:contain;border-radius:4px;" />
            <button type="button" id="p-zoom-edge-next" ${canN ? '' : 'disabled'} style="position:fixed;right:22px;top:50%;transform:translateY(-50%);width:42px;height:68px;border:none;border-radius:10px;background:rgba(15,23,42,.62);color:#fff;font-size:28px;cursor:${canN ? 'pointer' : 'default'};opacity:${canN ? '0.85' : '0.2'};">›</button>
          </div>
        </div>`;
        wrap.querySelector('#p-zoom-close').onclick = close;
        const step = (d) => {
          const next = Math.max(0, Math.min(visiblePages.length - 1, zIdx + d));
          if (next === zIdx) return;
          zIdx = next;
          state.activePageIdx = zIdx;
          renderZoom();
        };
        wrap.querySelector('#p-zoom-prev').onclick = () => step(-1);
        wrap.querySelector('#p-zoom-next').onclick = () => step(1);
        wrap.querySelector('#p-zoom-edge-prev').onclick = () => step(-1);
        wrap.querySelector('#p-zoom-edge-next').onclick = () => step(1);
      };
      const close = () => { wrap.remove(); document.removeEventListener('keydown', onKey); renderModule(root); };
      const onKey = e => {
        if (e.key === 'Escape') close();
        else if (e.key === 'ArrowLeft' && zIdx > 0) { zIdx--; state.activePageIdx = zIdx; renderZoom(); }
        else if (e.key === 'ArrowRight' && zIdx < visiblePages.length - 1) { zIdx++; state.activePageIdx = zIdx; renderZoom(); }
      };
      wrap.onclick = e => { if (e.target === wrap) close(); };
      document.addEventListener('keydown', onKey);
      renderZoom();
      document.body.appendChild(wrap);
    };

    const curImgEl = root.querySelector('#p-cur-img');
    if (curImgEl && curPage) {
      curImgEl.onclick = () => openZoomModalAt(state.activePageIdx);
    }
    const goPrevPage = () => { if (state.activePageIdx > 0) { state.activePageIdx--; renderModule(root); } };
    const goNextPage = () => { if (state.activePageIdx < visiblePages.length - 1) { state.activePageIdx++; renderModule(root); } };
    const btnStagePrev = root.querySelector('#p-stage-prev');
    const btnStageNext = root.querySelector('#p-stage-next');
    if (btnStagePrev) btnStagePrev.onclick = goPrevPage;
    if (btnStageNext) btnStageNext.onclick = goNextPage;
    root.querySelector('#m-prev').onclick = goPrevPage;
    root.querySelector('#m-next').onclick = goNextPage;

    const setAuditFilter = (f) => { state.auditFilter = f; persistState(); renderModule(root); };
    root.querySelector('#p-f-unmatched').onclick = () => setAuditFilter('unmatched');
    root.querySelector('#p-f-auto').onclick = () => setAuditFilter('auto');
    root.querySelector('#p-f-manual').onclick = () => setAuditFilter('manual');
    root.querySelector('#p-f-notissued').onclick = () => setAuditFilter('not_issued');
    root.querySelector('#p-f-all').onclick = () => setAuditFilter('all');
    const kpiMap = { '#p-kpi-all': 'all', '#p-kpi-auto': 'auto', '#p-kpi-manual': 'manual', '#p-kpi-notissued': 'not_issued', '#p-kpi-unmatched': 'unmatched' };
    Object.entries(kpiMap).forEach(([sel, f]) => {
      const el = root.querySelector(sel);
      if (el) el.onclick = () => setAuditFilter(f);
    });

    const btnClrTickets = root.querySelector('#p-clear-tickets');
    if (btnClrTickets) btnClrTickets.onclick = () => {
      if (state.tickets.length && WB.Trash) {
        WB.Trash.push({
          modId: 'mod_photo_check', modLabel: '出库PDF核对', company: brand,
          category: 'pc_tickets',
          title: `清空 ${brand} 照片核对底表（${state.tickets.length} 单）`,
          summary: state.sourceLabel || `${state.startDate || ''} ~ ${state.endDate || ''}`,
          count: state.tickets.length,
          restoreAction: 'pc_tickets',
          locateHint: { companyMode },
          payload: { companyMode, tickets: state.tickets, availDates: state.availDates, startDate: state.startDate, endDate: state.endDate, sourceLabel: state.sourceLabel }
        });
      }
      state.tickets = [];
      state.availDates = [];
      state.startDate = '';
      state.endDate = '';
      state.sourceLabel = '';
      persistState();
      renderModule(root);
      U.toast('🗑️ 已清空出库 PDF 核对底表', 'info');
    };
    const btnClrPdfs = root.querySelector('#p-clear-pdfs');
    if (btnClrPdfs) btnClrPdfs.onclick = () => {
      if (state.pdfPages.length && WB.Trash) {
        WB.Trash.push({
          modId: 'mod_photo_check', modLabel: '出库PDF核对', company: brand,
          category: 'pc_pdfs',
          title: `清空 ${brand} 全部出库 PDF（${state.pdfPages.length} 页）`,
          summary: Array.from(new Set(state.pdfPages.map(p => p.fileName).filter(Boolean))).join('、'),
          count: state.pdfPages.length,
          restoreAction: 'pc_pdfs',
          locateHint: { companyMode },
          payload: { companyMode, pdfPages: state.pdfPages }
        });
      }
      state.pdfPages = [];
      state.activePageIdx = 0;
      state.scanLog = '';
      state.tickets.forEach(t => { if (t.matchType === 'auto') { t.checked = false; t.matchType = ''; t.matchedPages = []; } });
      savePdfPagesLocal();
      persistState();
      renderModule(root);
      U.toast('🗑️ 已清空全部已导入的出库 PDF', 'info');
    };

    const pdfFileNames = Array.from(new Set(state.pdfPages.map(p => p.fileName).filter(Boolean)));
    root.querySelectorAll('.p-del-pdf-file').forEach(btn => {
      btn.onclick = () => {
        const fn = pdfFileNames[Number(btn.dataset.idx)];
        if (!fn) return;
        const removedPages = state.pdfPages.filter(p => p.fileName === fn);
        if (removedPages.length && WB.Trash) {
          WB.Trash.push({
            modId: 'mod_photo_check', modLabel: '出库PDF核对', company: brand,
            category: 'pc_pdf_file',
            title: `移除出库 PDF：${fn}（${removedPages.length} 页）`,
            summary: fn,
            count: removedPages.length,
            restoreAction: 'pc_pdfs',
            locateHint: { companyMode },
            payload: { companyMode, pdfPages: removedPages, append: true }
          });
        }
        state.pdfPages = state.pdfPages.filter(p => p.fileName !== fn);
        state.pdfPages.forEach((p, i) => { p.pageNum = i + 1; });
        state.activePageIdx = 0;
        state.tickets.forEach(t => { if (t.matchType === 'auto') { t.checked = false; t.matchType = ''; t.matchedPages = []; } });
        if (state.pdfPages.length > 0) runAutoMatchScoped();
        savePdfPagesLocal();
        persistState();
        renderModule(root);
        U.toast(`已移除单个 PDF：${fn}`, 'info');
      };
    });

    root.querySelectorAll('.p-toggle-one').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        const tid = Number(btn.dataset.tid);
        const t = state.tickets.find(x => x.id === tid);
        if (!t) return;
        if (t.checked) { t.checked = false; t.matchType = ''; }
        else { t.checked = true; t.matchType = 'manual'; }
        persistState();
        renderModule(root);
      };
    });

    root.querySelectorAll('.p-mark-notissued').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        const tid = Number(btn.dataset.tid);
        const t = state.tickets.find(x => x.id === tid);
        if (!t) return;
        t.checked = true;
        t.matchType = 'not_issued';
        persistState();
        renderModule(root);
        U.toast(`已标注不开：${t.dept}（不再计入缺单催办）`, 'info');
      };
    });

    root.querySelectorAll('.p-jump-page').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        const targetPageNum = Number(btn.dataset.page);
        state.onlyUnmatchedPages = false;
        const idx = state.pdfPages.findIndex(p => p.pageNum === targetPageNum);
        if (idx >= 0) { state.activePageIdx = idx; renderModule(root); }
      };
    });

    root.querySelector('#p-copy-missing').onclick = async () => {
      const lines = missing.map(t => `${t.date || ''} | ${t.dept} | ${t.tag || t.wh} | ` + t.items.map(i => `${i.name}(${i.qty}${i.unit})`).join('、'));
      const ok = await U.copyText(lines.join('\n'));
      U.toast(ok ? `已复制 ${lines.length} 张未核对 ${brand} 缺单明细` : '复制失败，请检查剪贴板权限', ok ? 'success' : 'error');
    };
  }

  async function ingestYellowScannedBatch(payload, silent = false) {
    if (!payload || !Array.isArray(payload.pages) || !payload.pages.length) return { newlyAuto: 0 };
    if (payload.companyMode && payload.companyMode !== companyMode) {
      // 仅在相同公司模式下同步（避免 KPS/HJF/OST(新) 交叉污染）
      return null;
    }
    if (!state._hydrated) await hydrateState();
    if (!state.manualFileLoaded) await syncFromHjfLedger(true);

    // 同步文件记录与页面索引（按 pageLabel 去重）
    if (!Array.isArray(state.pdfNames)) state.pdfNames = [];
    (payload.fileNames || []).forEach(fn => {
      if (fn && !state.pdfNames.includes(fn)) state.pdfNames.push(fn);
    });
    const existLabels = new Set((state.pdfPages || []).map(p => p.pageLabel));
    let nextPageNum = (state.pdfPages || []).length + 1;
    payload.pages.forEach(p => {
      const label = U.cleanStr(p && p.pageLabel) || `黄单同步 第${nextPageNum}页`;
      if (existLabels.has(label)) return;
      existLabels.add(label);
      state.pdfPages.push({
        pageNum: nextPageNum++,
        pageLabel: label,
        fileName: (payload.fileNames && payload.fileNames[0]) || '黄单同步PDF',
        codes: Array.isArray(p.codes) ? p.codes.filter(Boolean) : [],
        docs: Array.isArray(p.docs) ? p.docs.filter(Boolean) : [],
        dates: Array.isArray(p.dates) ? p.dates.filter(Boolean) : [],
        rawText: String(p.rawText || ''),
        matchedTicketIds: [],
        matchReason: '',
        fromYellowSync: true
      });
    });

    if (payload.dateStart && state.availDates && state.availDates.length) {
      const todayIso = U.localTodayStr();
      const minAvail = state.availDates[state.availDates.length - 1] || payload.dateStart;
      state.startDate = payload.dateStart < minAvail ? minAvail : payload.dateStart;
      state.endDate = todayIso;
    }
    const newlyAuto = runAutoMatchScoped();
    state.scanLog = `📷 已从黄单同步 ${payload.pages.length} 页 PDF，自动核销 +${newlyAuto} 张`;
    persistState();
    refreshIfVisible();
    if (!silent && newlyAuto > 0) {
      U.toast(`📷 同步核对出库照片完成：自动核销 +${newlyAuto} 张`, 'success');
    }
    return { newlyAuto };
  }

  async function drainPhotoSyncInbox() {
    try {
      const raw = localStorage.getItem('wb_photo_sync_inbox_v1');
      if (!raw) return;
      const payload = JSON.parse(raw);
      if (!payload || (payload.companyMode && payload.companyMode !== companyMode)) return;
      localStorage.removeItem('wb_photo_sync_inbox_v1');
      await ingestYellowScannedBatch(payload, false);
    } catch (_) {}
  }

  if (WB.Bus && typeof WB.Bus.on === 'function') {
    WB.Bus.on('yellow:pdf-scanned', payload => ingestYellowScannedBatch(payload, true));
  }

  if (WB.Trash) {
    WB.Trash.registerRestorer('mod_photo_check', async (item, opts = {}) => {
      const p = item.payload || {};
      const act = item.restoreAction;
      const targetCo = p.companyMode || 'hjf';
      const prevCo = companyMode;
      if (targetCo !== companyMode) {
        companyMode = targetCo;
        state._hydrated = false;
      }
      await hydrateState();
      if (act === 'pc_tickets' && Array.isArray(p.tickets)) {
        state.tickets = p.tickets;
        state.availDates = Array.isArray(p.availDates) ? p.availDates : [];
        state.startDate = p.startDate || '';
        state.endDate = p.endDate || '';
        state.sourceLabel = p.sourceLabel || '';
      } else if (act === 'pc_pdfs' && Array.isArray(p.pdfPages)) {
        state.pdfPages = p.append ? [...(state.pdfPages || []), ...p.pdfPages] : p.pdfPages;
        state.pdfPages.forEach((pg, i) => { pg.pageNum = i + 1; });
        if (state.pdfPages.length > 0 && typeof runAutoMatchScoped === 'function') runAutoMatchScoped();
        if (typeof savePdfPagesLocal === 'function') savePdfPagesLocal();
      } else {
        return { ok: false, msg: '未知出库照片核对恢复类型' };
      }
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
    id: 'mod_photo_check',
    icon: '📑',
    title: '出库PDF核对',
    async mount(container) {
      this._root = container;
      activeRoot = container;
      renderModule(container);
      await hydrateState();
      // 每次切进本板块，自动静默从同源 HJF「2. 历史出库底表」拉取最新出库记录（不覆盖当次手动导入的总账文件）
      if (!state.manualFileLoaded) await syncFromHjfLedger(true);
      await drainPhotoSyncInbox();
      if (activeRoot === container && container.isConnected) {
        renderModule(container);
      }
    },
    async handleIncomingFiles(files) {
      const excels = files.filter(f => /\.(xlsx?|csv)$/i.test(f.name));
      const pdfs = files.filter(f => /\.pdf$/i.test(f.name));
      if (excels.length) await loadHjfExcelFile(excels[0]);
      if (pdfs.length) startBackgroundPdfAudit(pdfs);
      refreshIfVisible();
    }
  });
})();
