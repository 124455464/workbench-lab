/**
 * 独立模块：黄单回收核对（专攻无表头/有表头 16 列黄单追踪表 + 扫描 PDF/单号提取 + N 列原位回填）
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
  const DOC_REGEX = /(?:CCHF|CK)\d{10,22}/gi;

  let activeRoot = null;
  let ocrWorkers = null;
  let ocrIdleTimer = null;

  function scheduleOcrWorkerCleanup() {
    clearTimeout(ocrIdleTimer);
    ocrIdleTimer = setTimeout(async () => {
      if (state.scanning || !ocrWorkers || !ocrWorkers.length) return;
      const toKill = ocrWorkers;
      ocrWorkers = null;
      for (const w of toKill) {
        try { await w.terminate(); } catch (_) {}
      }
    }, 90000); // 识别全部结束空闲 90 秒后自动释放 ~400MB WASM 内存
  }

  let state = {
    rows: [],           // 16列黄单追踪表（原行序100%锁死）
    hasHeaderInSource: false,
    recoveredSet: new Set(),
    manualConfirmList: [], // [{ id, pageLabel, tail5, matchedCodes, candidates: [{ doc, dept, wh, date, hitCount, totalItems, samples }] }]
    offLedgerList: [],     // 不在帐黄单回收记录 [{ id, doc, date, dept, codes, pageLabel, note, source }]
    pdfDateInfo: { start: '', end: '', dates: [] }, // 本次扫描 PDF 识别出的日期范围
    tailSearch: '',        // 尾号/编码快速筛选关键词（如后5位 14855）
    unrecReasons: {},   // { docNo: reasonText }
    filterMode: 'all',  // 'all' | 'delivery' | 'unrec' | 'rec'
    page: 1,
    pdfLog: '',
    scanning: false,
    sourceName: '',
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
      recoveredList: Array.from(state.recoveredSet),
      manualConfirmList: state.manualConfirmList,
      offLedgerList: state.offLedgerList,
      pdfDateInfo: state.pdfDateInfo,
      unrecReasons: state.unrecReasons,
      pdfLog: state.pdfLog,
      sourceName: state.sourceName
    });
  }

  async function hydrateState() {
    // 后台扫描运行中或已完成内存水合时，绝不用旧缓存覆写当前内存进度
    if (state.scanning || state._hydrated) return;
    const saved = await WB.Store.load('mod_yellow_slip');
    if (saved && !state.scanning) {
      state.rows = saved.rows || [];
      state.hasHeaderInSource = !!saved.hasHeaderInSource;
      state.recoveredSet = new Set(saved.recoveredList || []);
      state.manualConfirmList = Array.isArray(saved.manualConfirmList) ? saved.manualConfirmList : [];
      state.offLedgerList = Array.isArray(saved.offLedgerList) ? saved.offLedgerList : [];
      state.pdfDateInfo = saved.pdfDateInfo || { start: '', end: '', dates: [] };
      state.unrecReasons = saved.unrecReasons || {};
      state.pdfLog = saved.pdfLog || '';
      state.sourceName = saved.sourceName || '';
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

  /** 支持《黄单.xlsx》无表头 16 列切片，也兼容带表头的 16 列台账 */
  async function loadYellowTable(file) {
    const parsed = await U.readSpreadsheet(file);
    const sn = parsed.sheetNames[0];
    const aoa = parsed.sheets[sn] || [];
    if (aoa.length === 0) throw new Error('黄单追踪表为空');

    // 判断前 5 行是否有表头行，还是 R1 直接是数据行（如 CCHF... 单据号）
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
      // 无表头 16 列黄单追踪表（如 黄单.xlsx）：按列 0~15 严格原位映射，绝不吞第 1 行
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
          U.cleanStr(r[12]), // M列：是否配送（原样保留）
          U.cleanStr(r[13]), // N列：黄单是否回收（原样保留）
          U.cleanStr(r[14]), // O列：欠请购单（原样保留）
          U.cleanStr(r[15])  // P列：货位编码
        ]);
      }
    }

    state.rows = rows16;
    state.hasHeaderInSource = hdrIdx >= 0;
    state.sourceName = file.name;
    state.page = 1;
    // 同步当前表内已经标为“是”的单号
    applyYellowAndReasons();
    persistState();
    U.toast(`黄单追踪表载入成功：共 ${rows16.length} 行（${hdrIdx >= 0 ? '带表头' : '无表头直读，零吞行'}）`, 'success');
  }

  /** 仅回填 N 列（索引 13「黄单是否回收」），严禁改动 M 列（是否配送）或 O 列（欠请购单） */
  function applyYellowAndReasons() {
    for (let i = 0; i < state.rows.length; i++) {
      const row = state.rows[i];
      const doc = U.cleanStr(row[1]).toUpperCase();
      if (!doc) continue;
      if (state.recoveredSet.has(doc)) {
        row[13] = '是';
      } else if (state.unrecReasons[doc] !== undefined && row[13] !== '是') {
        row[13] = state.unrecReasons[doc];
      }
    }
  }

  function normOcrDigits(s) {
    return String(s || '')
      .replace(/[OQD]/gi, '0')
      .replace(/[IlL|]/g, '1')
      .replace(/S/gi, '5')
      .replace(/B/g, '8')
      .replace(/G/g, '6')
      .replace(/Z/gi, '2');
  }

  function extractFullDocsFromText(rawText) {
    const out = new Set();
    const fixYear = d => d.replace(/^(CCHF|CK)(2006|2016)/, '$12026');
    const compact = String(rawText || '').replace(/[\r\n\t ]+/g, '');
    (compact.match(DOC_REGEX) || []).forEach(m => out.add(fixYear(m.toUpperCase())));
    const fuzzy = String(rawText || '').match(/(?:[CGOQ0]{2}[HN][FEP]|C[KH])\s*[0-9OIL]{10,22}/gi) || [];
    fuzzy.forEach(m => {
      const s = m.replace(/\s+/g, '').toUpperCase();
      if (s.length >= 14 && /^[CGOQ0]{2}[HN][FEP]/.test(s)) {
        const digits = s.slice(4).replace(/[OQ]/g, '0').replace(/[IL]/g, '1');
        if (/^\d{10,22}$/.test(digits)) out.add(fixYear('CCHF' + digits));
      } else if (s.length >= 12 && /^CK/.test(s)) {
        const digits = s.slice(2).replace(/[OQ]/g, '0').replace(/[IL]/g, '1');
        if (/^\d{10,22}$/.test(digits)) out.add(fixYear('CK' + digits));
      }
    });
    return Array.from(out);
  }

  /** 校验并规范化日期（只保留 2025~2027 真实合法日历日期；自动修正 OCR 把 2026 误读为 2006/2016 的情况，彻底杜绝 2026-26-29 等非法月份） */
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

  /** 提取页面内所有合法日期（CCHF/CK单号内日期 + 2026-12-01 / 2026.12.01 / 2026/12/01） */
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

  /** 从 PDF 文件名提取日期范围兜底（如 11.28-12.01.pdf / 12.01.pdf / 2026-11-30.pdf） */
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

  /** 仅提取不在帐《物资领用单》借用单号（带连字符后缀如 CK20261201-E983BD01），绝不误抓 OST 正式出库单 CK2026... */
  function extractCkBorrowDocs(rawText) {
    const out = new Set();
    const compact = String(rawText || '').replace(/\s+/g, '').toUpperCase();
    (compact.match(/CK20\d{6}-[A-Z0-9]{4,12}/g) || []).forEach(m => out.add(m));
    return Array.from(out);
  }

  function extractOffLedgerBinCodes(rawText) {
    const out = new Set();
    const matches = String(rawText || '').toUpperCase().match(/(?<![A-Z0-9])[A-Z]\d{5,6}(?![A-Z0-9])/g) || [];
    matches.forEach(c => out.add(c));
    return Array.from(out);
  }

  function recordOffLedgerSlip({ doc = '', date = '', dept = '', codes = [], pageLabel = '', note = '', source = 'pdf' }) {
    const cleanDoc = String(doc || '').trim().toUpperCase();
    const cleanDate = String(date || '').trim();
    const cleanCodes = Array.from(new Set((codes || []).map(c => String(c).trim().toUpperCase()).filter(Boolean)));
    if (!cleanDoc && !cleanCodes.length && source === 'pdf') return false;

    const dup = state.offLedgerList.find(x =>
      (cleanDoc && x.doc === cleanDoc) ||
      (!cleanDoc && cleanDate && cleanCodes.length && x.date === cleanDate && x.codes.join(',') === cleanCodes.join(',')) ||
      (pageLabel && x.pageLabel === pageLabel)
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

  /** 从表头区提取褶皱残缺单据号的后 5 位数字候选（如 CCHF2026...14855 -> 14855） */
  function extractTail5FromHeaderText(rawText) {
    const out = new Set();
    const lines = String(rawText || '').split(/[\r\n]+/);
    for (const line of lines) {
      // 去掉明显是 10~11 位物料编码（05000.../07000...）的片段，避免误当成单据尾号
      const cleaned = line.replace(/(?<!\d)0[1-9]\d{8,9}(?!\d)/g, ' ');
      const toks = cleaned.match(/[0-9OQDIlLSBGZ|]{5,22}/g) || [];
      for (const tok of toks) {
        const n = normOcrDigits(tok);
        // 排除日期 20261130 等 8 位纯日期，以及 11 位物料编码
        if (/^20\d{6}$/.test(n) || /^0[1-9]\d{8,9}$/.test(n)) continue;
        if (n.length >= 5) out.add(n.slice(-5));
      }
    }
    return Array.from(out);
  }

  /** 抗噪 10~11 位物料编码提取（与出库 PDF 核对同款，不粘连右侧数量） */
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

  /** 为当前 16 列黄单台账建立「完整单据号 + 后5位尾号 + 单内全部物料编码」高速索引 */
  function buildYellowDocIndex() {
    const docMap = new Map();
    const tail5Map = new Map();
    state.rows.forEach(row => {
      const doc = U.cleanStr(row[1]).toUpperCase();
      if (!doc) return;
      if (!docMap.has(doc)) {
        const tail5 = doc.length >= 5 ? doc.slice(-5) : doc;
        docMap.set(doc, {
          doc,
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
    return { docMap, tail5Map };
  }

  /**
   * 褶皱黄单三级精准裁决引擎：
   * 1) 完整单据号直接命中 -> 整单已回收；
   * 2) 仅识别到后 5 位尾号 -> 取出该尾号对应的 1~2 张候选单据，再用页内扫出的物料编码交叉验证：
   *    - 仅 1 张候选单据命中物资（哪怕 10 项里只扫到 1~2 项） -> 该单据整单自动标记已回收；
   *    - 若扫到的物资同时出现在 ≥2 张同尾号候选单据中 -> 绝不误判，写入 manualConfirmList 标注「需人工确认」；
   * 3) 若单据号因严重褶皱完全没扫出，但 ≥2 个物料编码唯一命中 1 张单据 -> 整单自动标记已回收（命中多单则标注需人工确认）。
   */
  function resolveYellowPageMatch(pageLabel, fullDocs, tail5s, pageCodes, docIndex) {
    const { docMap, tail5Map } = docIndex;
    let newlyRecovered = 0;
    let newlyAmbiguous = 0;
    let resolvedAny = false;

    const addRecovered = (doc) => {
      if (!state.recoveredSet.has(doc)) {
        state.recoveredSet.add(doc);
        newlyRecovered++;
      }
      // 一旦确认回收，从人工确认队列移除该单
      state.manualConfirmList = state.manualConfirmList.filter(item =>
        !item.candidates.some(c => c.doc === doc)
      );
      resolvedAny = true;
    };

    const addAmbiguous = (tail5, matchedCodes, scoredCandidates) => {
      const sig = `${tail5 || 'CODE'}||${scoredCandidates.map(c => c.doc).sort().join(',')}`;
      if (state.manualConfirmList.some(x => x.sig === sig)) return;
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
    };

    // Tier 1: 完整单据号直接命中
    (fullDocs || []).forEach(d => {
      const up = d.toUpperCase();
      if (docMap.size === 0 || docMap.has(up)) {
        addRecovered(up);
      }
    });
    if (resolvedAny || docMap.size === 0) return { newlyRecovered, newlyAmbiguous };

    // Tier 1.5: 完整单据号 1~2 位 OCR 容错匹配（如 CCHF2026112900014856 -> ...14855）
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
    if (resolvedAny) return { newlyRecovered, newlyAmbiguous };

    // Tier 2: 单据后 5 位尾号 + 物料编码联合筛选（无编码时只要尾号唯一也直接回收）
    for (const t5 of (tail5s || [])) {
      let candDocs = tail5Map.get(t5) || [];
      // 若精确 5 位未命中，尝试 1 位尾号容错（如 14856 -> 14855）且必须有物料编码交叉确认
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
        if (state.recoveredSet.has(rec.doc)) { resolvedAny = true; continue; }
        let hits = 0;
        rec.codes.forEach(c => { if (codeMatchScore(c, pageCodes) > 0) hits++; });
        // 尾号在台账中唯一：只要命中≥1个编码，或者该页没扫出任何编码（仅扫出尾号）也直接回收
        if (hits >= 1 || rec.codes.size === 0 || !pageCodes || pageCodes.length === 0) {
          addRecovered(rec.doc);
        }
      } else {
        // 同后 5 位存在 ≥2 张单据（如两张各 10 项共 20 个物资）-> 按页内扫到的物料编码消歧
        const scored = candDocs.map(doc => {
          const rec = docMap.get(doc);
          const hitCodes = [];
          rec.codes.forEach(c => {
            if (codeMatchScore(c, pageCodes) > 0) hitCodes.push(c);
          });
          return { rec, hitCount: hitCodes.length, hitCodes };
        }).filter(x => x.hitCount > 0).sort((a, b) => b.hitCount - a.hitCount);

        if (scored.length === 1) {
          // 扫到的物资只属于其中 1 张单据 -> 该单据整单自动标记已回收！
          addRecovered(scored[0].rec.doc);
        } else if (scored.length >= 2) {
          if (scored[0].hitCount >= scored[1].hitCount + 2) {
            addRecovered(scored[0].rec.doc);
          } else {
            // 扫到的物资同时出现在 ≥2 张同尾号单据中 -> 标注「需要人工确认」
            const allHitCodes = scored.flatMap(x => x.hitCodes);
            addAmbiguous(t5, allHitCodes, scored);
            resolvedAny = true;
          }
        }
      }
    }

    // Tier 3: 单据号完全褶皱未识出，但页内物料编码唯一命中台账中某一张未回收单据
    if (!resolvedAny && pageCodes && pageCodes.length >= 1) {
      const codeScored = [];
      docMap.forEach(rec => {
        if (state.recoveredSet.has(rec.doc)) return;
        const hitCodes = [];
        rec.codes.forEach(c => {
          if (codeMatchScore(c, pageCodes) > 0) hitCodes.push(c);
        });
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

    return { newlyRecovered, newlyAmbiguous };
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
      const imgData = ctx.getImageData(0, 0, c.width, c.height);
      const d = imgData.data;
      const hist = new Uint32Array(256);
      for (let i = 0; i < d.length; i += 16) hist[(d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8]++;
      const totalSamples = (d.length >> 4) || 1;
      let acc = 0, lo = 0, hi = 255;
      for (let v = 0; v < 256; v++) { acc += hist[v]; if (acc >= totalSamples * 0.04) { lo = v; break; } }
      acc = 0;
      for (let v = 255; v >= 0; v--) { acc += hist[v]; if (acc >= totalSamples * 0.06) { hi = v; break; } }
      const scale = 255 / Math.max(32, hi - lo);
      for (let i = 0; i < d.length; i += 4) {
        let v = (((d[i] * 77 + d[i + 1] * 150 + d[i + 2] * 29) >> 8) - lo) * scale;
        v = v < 155 ? v * 0.78 : Math.min(255, v * 1.12);
        const out = v < 0 ? 0 : (v > 255 ? 255 : v);
        d[i] = d[i + 1] = d[i + 2] = out;
      }
      ctx.putImageData(imgData, 0, 0);
    } catch { /* ignore */ }
    return c;
  }

  function cropAndEnhanceCanvas(src, rect, scaleUp = 2.4) {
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
    return preprocessScanCanvas(tmp, 0);
  }

  async function getOcrWorkerPool() {
    if (!window.Tesseract || typeof Tesseract.createWorker !== 'function') return null;
    if (ocrWorkers && ocrWorkers.length) return ocrWorkers;
    const pool = [];
    const concurrency = Math.min(3, (navigator.hardwareConcurrency || 4) >= 4 ? 3 : 2);
    for (let i = 0; i < concurrency; i++) {
      const w = await Tesseract.createWorker('eng');
      await w.setParameters({ tessedit_char_whitelist: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789-./: ' });
      pool.push(w);
    }
    ocrWorkers = pool;
    return pool;
  }

  /** 后台常驻扫描 PDF：专裁放大「单据号区 + 左侧物料编码列 + 右上不在帐单据日期区」，自动提示几号到几号 */
  function startBackgroundPdfScan(pdfFiles) {
    const files = Array.from(pdfFiles || []);
    if (!files.length) return;
    if (state.scanning) {
      U.toast('后台正在识别上一批 PDF，请稍候完成后再追加', 'warn');
      return;
    }

    state.scanning = true;
    state.pdfLog = `⏳ 后台已启动：正在解析 ${files.length} 个 PDF（识别单据号、日期范围与不在帐黄单）...`;
    setGlobalBgPill(`⏳ 黄单PDF后台识别启动中...`, true, false);
    refreshIfVisible();
    U.toast('黄单 PDF 已转入后台放大识别（自动提示几号到几号 + 支持不在帐黄单）！', 'info');

    (async () => {
      let totalPages = 0;
      let donePages = 0;
      let ocrPages = 0;
      let newlyFound = 0;
      let newlyAmbiguous = 0;
      let newlyOffLedger = 0;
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
        setGlobalBgPill(`⏳ 黄单PDF ${donePages}/${totalPages || '?'}页 · 累计 ${state.recoveredSet.size} 单`, true, false);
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
            extractDatesFromTextAndDocs(pageText, [...fullDocs, ...ckDocs]).forEach(d => pdfDatesSet.add(d));
            updateDateInfo();

            if (fullDocs.length > 0 || pageCodes.length > 0 || ckDocs.length > 0 || offCodes.length > 0) {
              const pageLabel = `${item.name} 第${p}页`;
              const res = resolveYellowPageMatch(pageLabel, fullDocs, tail5s, pageCodes, docIndex);
              newlyFound += res.newlyRecovered;
              newlyAmbiguous += res.newlyAmbiguous;
              // 无 ERP CCHF 单据命中时，若识别到不在帐 CK 单号或货位短编码（如 A030401），自动记入不在帐回收
              if (res.newlyRecovered === 0 && res.newlyAmbiguous === 0 && (ckDocs.length > 0 || (offCodes.length > 0 && fullDocs.length === 0))) {
                const pDates = extractDatesFromTextAndDocs(pageText, ckDocs);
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
              if (res.newlyRecovered > 0 || res.newlyAmbiguous > 0 || newlyOffLedger > 0) {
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

        if (ocrQueue.length > 0 && window.Tesseract) {
          updateProgress(`文本层完成，正在启动「单据号+编码列+不在帐区放大」多核 OCR 处理 ${ocrQueue.length} 页黄单...`);
          const pool = await getOcrWorkerPool();
          let qIdx = 0;

          async function runWorker(worker) {
            while (qIdx < ocrQueue.length) {
              const job = ocrQueue[qIdx++];
              ocrPages++;
              const viewport = job.page.getViewport({ scale: 2.1 });
              const canvas = document.createElement('canvas');
              canvas.width = viewport.width;
              canvas.height = viewport.height;
              await job.page.render({ canvasContext: canvas.getContext('2d'), viewport }).promise;

              // 1) 专裁左上表头单据号区（放大裁剪范围兼容倾斜拍照，2.2x 放大抓 CCHF/CK 单号及褶皱残缺后 5 位尾号）
              const docCanvas = cropAndEnhanceCanvas(canvas, { x: 0.02, y: 0.08, w: 0.56, h: 0.36 }, 2.2);
              const rDoc = worker ? await worker.recognize(docCanvas) : await Tesseract.recognize(docCanvas, 'eng');
              const docTxt = rDoc.data.text || '';
              let fullDocs = extractFullDocsFromText(docTxt);
              let tail5s = extractTail5FromHeaderText(docTxt);
              let ckDocs = extractCkBorrowDocs(docTxt);
              let headerTxtAll = docTxt;

              // 2) 只要表头未直接精确命中台账单据（包括单号有1~2位OCR误差或完全褶皱），就必须扫描左侧编码列用于交叉核对与消歧！
              const exactDocHit = docIndex.docMap.size > 0 && fullDocs.some(d => docIndex.docMap.has(d.toUpperCase()));
              let pageCodes = [];
              let offCodes = [];
              if (!exactDocHit) {
                const rightHdrCanvas = cropAndEnhanceCanvas(canvas, { x: 0.54, y: 0.06, w: 0.44, h: 0.24 }, 2.0);
                const rRight = worker ? await worker.recognize(rightHdrCanvas) : await Tesseract.recognize(rightHdrCanvas, 'eng');
                const rightTxt = rRight.data.text || '';
                headerTxtAll += '\n' + rightTxt;
                ckDocs = Array.from(new Set([...ckDocs, ...extractCkBorrowDocs(rightTxt)]));

                const codeCanvas = cropAndEnhanceCanvas(canvas, { x: 0.035, y: 0.22, w: 0.24, h: 0.68 }, 2.3);
                const rCode = worker ? await worker.recognize(codeCanvas) : await Tesseract.recognize(codeCanvas, 'eng');
                const codeTxt = rCode.data.text || '';
                pageCodes = extractCodesFromText(codeTxt);
                offCodes = extractOffLedgerBinCodes(codeTxt);
              }

              // 3) 兜底：若正向未抓到任何有效线索，跑整页 + 90°旋转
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
              const res = resolveYellowPageMatch(pageLabel, fullDocs, tail5s, pageCodes, docIndex);
              newlyFound += res.newlyRecovered;
              newlyAmbiguous += res.newlyAmbiguous;

              if (res.newlyRecovered === 0 && res.newlyAmbiguous === 0 && (ckDocs.length > 0 || (offCodes.length > 0 && fullDocs.length === 0))) {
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
              }

              donePages++;
              if (res.newlyRecovered > 0 || res.newlyAmbiguous > 0 || newlyOffLedger > 0) {
                applyYellowAndReasons();
                persistState();
                refreshIfVisible();
              }
              updateProgress(`后台放大 OCR 核对中 ${donePages}/${totalPages} 页（在帐 +${newlyFound} · 不在帐 +${newlyOffLedger}${newlyAmbiguous ? ` · 人工确认 ${newlyAmbiguous}` : ''}）`);
            }
          }

          if (pool && pool.length) await Promise.all(pool.map(w => runWorker(w)));
          else await runWorker(null);
        }

        applyYellowAndReasons();
        updateDateInfo();
        const dRangeTxt = formatDateRangeLabel();
        const dateNote = dRangeTxt ? `📅 PDF日期范围：${dRangeTxt}（共 ${state.pdfDateInfo.dates.length} 天）｜ ` : '';
        state.pdfLog = `✅ 后台识别完成：${dateNote}共扫描 ${files.length} 个 PDF（${totalPages} 页，其中 OCR ${ocrPages} 页），本次新增在帐回收 ${newlyFound} 单、不在帐回收 ${newlyOffLedger} 单${newlyAmbiguous ? `，另有 ${newlyAmbiguous} 处需人工确认` : ''}，累计在帐已回收 ${state.recoveredSet.size} 单。`;
        persistState();
        setGlobalBgPill(`✅ 黄单PDF已完成 (+${newlyFound}单)`, true, true);
        setTimeout(() => { if (!state.scanning) setGlobalBgPill('', false); }, 10000);
        U.toast(`黄单 PDF 完成！${dRangeTxt ? `日期 ${dRangeTxt} · ` : ''}在帐 +${newlyFound} 单 · 不在帐 +${newlyOffLedger} 单`, 'success');
      } catch (err) {
        state.pdfLog = `❌ PDF 识别异常：${err.message}`;
        setGlobalBgPill('', false);
        U.toast('PDF 识别异常：' + err.message, 'error');
      } finally {
        state.scanning = false;
        scheduleOcrWorkerCleanup();
        refreshIfVisible();
      }
    })();
  }

  /** 统计未回收配送单据，并交叉核对「同一天 + 同一车间」其他仓库是否已回收 */
  function getUnrecoveredGroups() {
    // 1. 先按「日期||车间」统计每个仓库的回收情况
    const dayDeptWh = new Map(); // "date||dept" -> Map(wh -> { hasRec, hasUnrec })
    state.rows.forEach(row => {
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

    // 2. 按未回收单据号聚合
    const map = new Map();
    state.rows.forEach((row, idx) => {
      const doc = U.cleanStr(row[1]).toUpperCase();
      const isDeliv = U.cleanStr(row[12]) === '是';
      const isRec = state.recoveredSet.has(doc) || U.cleanStr(row[13]) === '是';
      if (!doc || !isDeliv || isRec) return;
      if (!map.has(doc)) {
        map.set(doc, {
          doc,
          shortDoc: doc.length > 8 ? `…${doc.slice(-6)}` : doc,
          dept: U.cleanStr(row[5]) || '未知车间',
          wh: U.cleanStr(row[3]) || '未知仓',
          date: U.cleanStr(row[2]),
          rowIndices: [],
          samples: []
        });
      }
      const g = map.get(doc);
      g.rowIndices.push(idx + 1);
      if (g.samples.length < 4) g.samples.push(`${row[7]}(${row[9]}${row[8]})`);
    });

    // 3. 附加上同日同车间各仓库的交叉核对结论
    const list = Array.from(map.values());
    list.forEach(g => {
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

  function renderModule(root) {
    const rows = state.rows;
    const delivRows = rows.filter(r => r[12] === '是');
    const recRows = rows.filter(r => r[13] === '是');
    const unrecGroups = getUnrecoveredGroups();
    const pendingExplain = unrecGroups.filter(g => !U.cleanStr(state.unrecReasons[g.doc]) && !U.cleanStr(rows[g.rowIndices[0] - 1][13])).length;

    let displayRows = rows;
    if (state.filterMode === 'delivery') displayRows = rows.filter(r => r[12] === '是');
    else if (state.filterMode === 'rec') displayRows = rows.filter(r => r[13] === '是');
    else if (state.filterMode === 'unrec') displayRows = rows.filter(r => r[12] === '是' && r[13] !== '是');

    const kw = String(state.tailSearch || '').trim().toUpperCase();
    const quickSearchHits = (() => {
      if (!kw || !rows.length) return [];
      const docMap = new Map();
      rows.forEach(r => {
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
          <span>📄 黄单回收追踪核对（独立模块 · 褶皱残缺后5位尾号+物料编码联合消歧 · 仅回填 N 列）</span>
          <span class="pill pill-blue">${state.sourceName ? '当前黄单表：' + U.escHtml(state.sourceName) : '等待上传黄单追踪表 (.xlsx)'}</span>
        </div>
        <div class="kpi-grid">
          <div class="kpi-card blue"><div class="kpi-label">黄单表总行数（100%对齐）</div><div class="kpi-val">${rows.length}</div></div>
          <div class="kpi-card"><div class="kpi-label">需配送行数 (M列=是)</div><div class="kpi-val">${delivRows.length}</div></div>
          <div class="kpi-card green"><div class="kpi-label">已回收行数 (N列=是)</div><div class="kpi-val">${recRows.length}</div></div>
          <div class="kpi-card ${state.manualConfirmList.length ? 'red' : (unrecGroups.length ? 'orange' : 'green')}"><div class="kpi-label">未回收单据 / 需人工确认</div><div class="kpi-val">${unrecGroups.length} / ${state.manualConfirmList.length}</div></div>
        </div>
        <div class="toolbar">
          <button class="btn btn-primary" id="y-up-xlsx">📂 1. 上传黄单追踪表 (.xlsx)</button>
          <input type="file" id="y-in-xlsx" accept=".xlsx,.xls,.csv" class="hidden-input" />
          <button class="btn btn-warning" id="y-up-pdf">📄 2. 导入手机扫描黄单 PDF</button>
          <input type="file" id="y-in-pdf" accept=".pdf" multiple class="hidden-input" />
          <button class="btn" id="y-paste-docs">📋 手动粘贴已回收单号</button>
          <span style="flex:1"></span>
          <button class="btn" id="y-copy-col" ${!rows.length ? 'disabled' : ''} title="仅复制 N 列（黄单是否回收），按原行序 1:1 贴回原表，绝不动 M/O 列">📋 仅复制 N 列</button>
          <button class="btn btn-success" id="y-copy-all" ${!rows.length ? 'disabled' : ''}>📋 复制整表（无表头原序）</button>
          <button class="btn" id="y-exp" ${!rows.length ? 'disabled' : ''}>💾 导出黄单核对结果 (.xlsx)</button>
        </div>
        ${rows.length > 0 ? `
        <div class="toolbar" style="margin-bottom:6px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;padding:7px 10px;">
          <span style="font-weight:700;color:#1e40af;font-size:12.5px;">🔍 残缺单号后5位 / 编码 / 物资快查：</span>
          <input type="text" id="y-tail-search" value="${U.escHtml(state.tailSearch)}" placeholder="输入单据号最后5位（如 14855）或物料编码/名称，立刻定位 1~2 张单据..." style="width:320px;max-width:100%;" />
          ${kw ? `<button class="btn-sm" id="y-tail-clear">清空</button><span style="font-size:12px;color:#475569;">命中 <b>${quickSearchHits.length}</b> 张单据</span>` : '<span style="font-size:11.5px;color:#64748b;">黄单褶皱看不清全单号时，敲最后 5 位即可核对物资并一键标已回收</span>'}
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

      <!-- 📦 不在帐黄单回收（无 ERP 单据号，如 诊所/辅料仓 CK 单 / A030401 等） -->
      <div class="panel" style="border-color:#c4b5fd;background:#faf5ff;">
        <div class="panel-title" style="margin-bottom:8px;">
          <span style="color:#5b21b6;">📦 不在帐黄单回收（共 <b>${state.offLedgerList.length}</b> 张 · 无 ERP 单据号，如 <code>CK...</code> 借用单 / <code>A030401</code> 诊所领用单）</span>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn-sm" id="y-copy-off" ${!state.offLedgerList.length ? 'disabled' : ''}>📋 复制不在帐回收清单</button>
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
                <button class="btn-sm y-del-off" data-id="${U.escHtml(o.id)}" title="移除此条不在帐记录">×</button>
              </div>
            `).join('')}
          </div>
        ` : ''}
      </div>

      ${state.manualConfirmList.length > 0 ? `
      <div class="panel" style="border-color:#f59e0b;background:#fffbeb;">
        <div class="panel-title" style="margin-bottom:8px;">
          <span style="color:#92400e;">⚠️ 需人工确认（${state.manualConfirmList.length} 处）：扫描到的尾号与物资同时出现在多张候选单据中，请人工点选确认已回收</span>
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

      ${unrecGroups.length > 0 ? `
      <div class="unrec-box">
        <div class="panel-title" style="margin-bottom:4px;">
          <span>⚠️ 未回收快填栏：共 <b>${unrecGroups.length}</b> 张配送单（M=是）尚未回收黄单（填一次自动同步 N 列，原顺序 100% 锁定）</span>
          <span class="pill pill-orange">剩余 ${pendingExplain} 张未填说明</span>
        </div>
        <div class="unrec-list">
          ${unrecGroups.map((g, idx) => {
            const curVal = state.unrecReasons[g.doc] ?? (rows[g.rowIndices[0] - 1][13] || '');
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
        </div>
      </div>` : ''}

      <div class="panel">
        <div class="toolbar" style="justify-content:space-between;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <select id="y-filter">
              <option value="all" ${state.filterMode === 'all' ? 'selected' : ''}>显示：全部行 (${rows.length})</option>
              <option value="unrec" ${state.filterMode === 'unrec' ? 'selected' : ''}>仅看：未回收配送单 (M=是 且 N≠是)</option>
              <option value="rec" ${state.filterMode === 'rec' ? 'selected' : ''}>仅看：已回收 (N=是)</option>
              <option value="delivery" ${state.filterMode === 'delivery' ? 'selected' : ''}>仅看：需配送 (M=是)</option>
            </select>
          </div>
          <span style="font-size:11.5px;color:#64748b;">铁律：仅回填 N 列（第14列「黄单是否回收」），严禁改动 M 列（是否配送）与 O 列（欠请购单）</span>
        </div>
        <div id="y-table-box"></div>
      </div>
    `;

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
    if (tailClr) {
      tailClr.onclick = () => { state.tailSearch = ''; renderModule(root); };
    }
    root.querySelectorAll('.y-mark-rec-btn').forEach(btn => {
      btn.onclick = () => {
        const doc = String(btn.dataset.doc || '').toUpperCase();
        if (!doc) return;
        state.recoveredSet.add(doc);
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
        if (doc) state.recoveredSet.add(doc);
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
    if (btnClrAmb) {
      btnClrAmb.onclick = () => {
        state.manualConfirmList = [];
        persistState();
        renderModule(root);
      };
    }

    const inXlsx = root.querySelector('#y-in-xlsx');
    root.querySelector('#y-up-xlsx').onclick = () => inXlsx.click();
    inXlsx.onchange = async e => {
      if (!e.target.files[0]) return;
      try {
        await loadYellowTable(e.target.files[0]);
        renderModule(root);
      } catch (err) {
        U.toast('黄单表解析失败：' + err.message, 'error');
      }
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
      const raw = prompt('请粘贴已回收黄单的单据号（任意文本均可，自动提取 CCHF/CK 单号）：');
      if (!raw) return;
      const matches = raw.match(DOC_REGEX) || [];
      if (!matches.length) {
        U.toast('未检测到有效的 CCHF/CK 单据号', 'warn');
        return;
      }
      const uniqueDocs = Array.from(new Set(matches.map(m => m.toUpperCase())));
      uniqueDocs.forEach(m => state.recoveredSet.add(m));
      applyYellowAndReasons();
      state.pdfLog = `✅ 手动导入 ${uniqueDocs.length} 个去重已回收单号，累计 ${state.recoveredSet.size} 个。`;
      persistState();
      U.toast(`已回填 ${uniqueDocs.length} 个已回收单号到 N 列`, 'success');
      renderModule(root);
    };

    const btnOffAdd = root.querySelector('#y-off-add');
    if (btnOffAdd) {
      btnOffAdd.onclick = () => {
        const date = (root.querySelector('#y-off-date')?.value || '').trim();
        const dept = (root.querySelector('#y-off-dept')?.value || '').trim();
        const codesRaw = (root.querySelector('#y-off-codes')?.value || '').trim();
        const docRaw = (root.querySelector('#y-off-doc')?.value || '').trim();
        if (!dept && !codesRaw && !docRaw) {
          return U.toast('请至少填写领料部门、编码/物资或单号中的一项', 'warn');
        }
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
    if (btnClearOff) {
      btnClearOff.onclick = () => {
        state.offLedgerList = [];
        persistState();
        renderModule(root);
        U.toast('已清空不在帐回收记录', 'info');
      };
    }
    const btnCopyOff = root.querySelector('#y-copy-off');
    if (btnCopyOff) {
      btnCopyOff.onclick = async () => {
        const headers = ['单号/标记', '日期', '领料部门', '编码/物资', '来源页/备注'];
        const offRows = state.offLedgerList.map(o => [
          o.doc || '无单据号(不在帐)',
          o.date || '',
          o.dept || '',
          (o.codes || []).join(', '),
          [o.note, o.pageLabel].filter(Boolean).join(' · ')
        ]);
        const ok = await U.copyAsTSV(headers, offRows, true);
        U.toast(ok ? `✅ 已复制 ${offRows.length} 条不在帐黄单回收记录` : '复制失败', ok ? 'success' : 'error');
      };
    }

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
      const lines = state.rows.map(r => String(r[13] ?? '').replace(/[\t\r\n]+/g, ' '));
      const ok = await U.copyText(lines.join('\n'));
      U.toast(ok ? `✅ 已复制 N 列（共 ${lines.length} 行，1:1 对齐原行序，可直接贴回原黄单表 N 列）` : '复制失败', ok ? 'success' : 'error');
    };

    root.querySelector('#y-copy-all').onclick = async () => {
      const ok = await U.copyAsTSV(HEADERS_16, state.rows, false);
      U.toast(ok ? `✅ 已复制 ${state.rows.length} 行完整原顺序黄单数据` : '复制失败', ok ? 'success' : 'error');
    };

    root.querySelector('#y-exp').onclick = () => {
      const sheets = [
        { name: '黄单核对结果', headers: HEADERS_16, rows: state.rows, textCols: [1, 2, 6, 15], numCols: [9], colWidths: COL_WIDTHS }
      ];
      if (state.offLedgerList.length) {
        sheets.push({
          name: '不在帐回收',
          headers: ['单号/标记', '日期', '领料部门', '编码/物资', '来源页/备注', '状态'],
          rows: state.offLedgerList.map(o => [
            o.doc || '无单据号(不在帐)',
            o.date || '',
            o.dept || '',
            (o.codes || []).join(', '),
            [o.note, o.pageLabel].filter(Boolean).join(' · '),
            '不在帐已回收'
          ]),
          textCols: [0, 1, 3],
          colWidths: [24, 14, 16, 28, 32, 14]
        });
      }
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
      if (excels.length) await loadYellowTable(excels[0]);
      if (pdfs.length) startBackgroundPdfScan(pdfs);
      refreshIfVisible();
    }
  });
})();
