/**
 * 模块 3：呆滞品多轮出库核扣（分页防卡死 + 三级回溯 + 红字退库冲减）
 * 独立隔离模块：与现有生产工具完全隔离。
 */
(function () {
  'use strict';
  const U = WB.Utils;

  const SCHEMA_VER = 2;

  function deepCloneSheets(obj) {
    return JSON.parse(JSON.stringify(obj || {}));
  }

  function parseChineseNum(str) {
    const s = String(str || '').trim();
    if (/^\d+$/.test(s)) return parseInt(s, 10);
    const map = { '零': 0, '一': 1, '二': 2, '两': 2, '三': 3, '四': 4, '五': 5, '六': 6, '七': 7, '八': 8, '九': 9 };
    if (s === '十') return 10;
    if (s.includes('十')) {
      const [l, r] = s.split('十');
      const tens = l ? (map[l] || 0) : 1;
      const ones = r ? (map[r] || 0) : 0;
      return tens * 10 + ones;
    }
    return map[s] || 0;
  }

  function toChineseNum(n) {
    const d = ['零', '一', '二', '三', '四', '五', '六', '七', '八', '九'];
    if (n <= 0) return String(n);
    if (n < 10) return d[n];
    if (n === 10) return '十';
    if (n < 20) return '十' + d[n % 10];
    if (n < 100) {
      const t = Math.floor(n / 10);
      const o = n % 10;
      return d[t] + '十' + (o ? d[o] : '');
    }
    return String(n);
  }

  /** 自动读取留存底表的最大出库轮次，严格顺延生成下一轮列名（如 第十次出库数量 -> 第十一次出库数量） */
  function detectNextRoundTitle(sheetsObj) {
    let maxRound = 0;
    let hasPlainFirst = false;
    Object.entries(sheetsObj || {}).forEach(([sn, sh]) => {
      if (sn.includes('消耗') || sn.includes('统计')) return;
      (sh.headers || []).forEach(h => {
        const s = U.cleanStr(h);
        const m = s.match(/第([一二三四五六七八九十两\d]+)次出库/);
        if (m) {
          const num = parseChineseNum(m[1]);
          if (num > maxRound) maxRound = num;
        } else if (s === '出库数量') {
          hasPlainFirst = true;
        }
      });
    });
    const next = maxRound > 0 ? maxRound + 1 : (hasPlainFirst ? 2 : 1);
    return `第${toChineseNum(next)}次出库数量`;
  }

  const AMOUNT_FACTOR = 1; // 直接显示原金额（数量 × 单价）
  const COMPANY_MODE_KEY = 'wb_stagnant_company_mode_v1';
  const VALID_STAG_MODES = ['hjf', 'ost_vnext', 'kps', 'bjl', 'ckm'];
  const _savedStagCo = (() => { try { return localStorage.getItem(COMPANY_MODE_KEY) || ''; } catch { return ''; } })();
  let companyMode = VALID_STAG_MODES.includes(_savedStagCo) ? _savedStagCo : 'hjf';
  const getStagnantStoreKey = (mode = companyMode) => {
    if (mode === 'kps') return 'kps_stagnant_db';
    if (mode === 'bjl') return 'bjl_stagnant_db';
    if (mode === 'ckm') return 'ckm_stagnant_db';
    if (mode === 'ost_vnext') return 'ost_vnext_stagnant_db';
    return 'mod_stagnant';
  };
  const getStagnantInboxKey = (mode = companyMode) => (mode === 'hjf' ? 'wb_stagnant_daily_inbox_v1' : `wb_stagnant_daily_inbox_${mode}_v1`);
  const getCompanyTag = (mode = companyMode) => (mode === 'ost_vnext' ? 'OST' : String(mode || 'hjf').toUpperCase());
  const getCompanyDisplay = (mode = companyMode) => (mode === 'ost_vnext' ? 'OST(新)' : String(mode || 'hjf').toUpperCase());
  // 固定每周循环锚点：周五 -> 下周四（2026-12-25 周五 ~ 2026-12-31 周四 = 第十六次）
  const DEFAULT_WEEK_ANCHOR = { roundNo: 16, startDate: '2026-12-25' };

  function parseUtcDayMs(iso) {
    const m = String(iso || '').trim().match(/^(\d{4})-(\d{1,2})-(\d{1,2})/);
    if (!m) return NaN;
    return Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  }
  function fmtUtcDay(ms) {
    const d = new Date(ms);
    return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
  }
  function getCycleForDate(isoDate, anchorInput) {
    const anc = (anchorInput && anchorInput.startDate && Number(anchorInput.roundNo) > 0)
      ? anchorInput : DEFAULT_WEEK_ANCHOR;
    const baseMs = parseUtcDayMs(anc.startDate);
    const targetMs = parseUtcDayMs(isoDate || U.localTodayStr());
    if (isNaN(baseMs) || isNaN(targetMs)) {
      return { roundNo: anc.roundNo || 16, start: anc.startDate || '2026-12-25', end: '2026-12-31', shortLabel: `第${toChineseNum(anc.roundNo || 16)}次 (12-25~12-31)`, colTitle: `第${toChineseNum(anc.roundNo || 16)}次出库数量`, key: `${anc.roundNo || 16}|${anc.startDate}|2026-12-31` };
    }
    const offsetWeeks = Math.floor((targetMs - baseMs) / (7 * 86400000));
    const roundNo = Math.max(1, Number(anc.roundNo) + offsetWeeks);
    const startMs = baseMs + offsetWeeks * 7 * 86400000;
    const endMs = startMs + 6 * 86400000;
    const start = fmtUtcDay(startMs);
    const end = fmtUtcDay(endMs);
    return {
      roundNo,
      start,
      end,
      shortLabel: `第${toChineseNum(roundNo)}次 (${start.slice(5)}~${end.slice(5)})`,
      colTitle: `第${toChineseNum(roundNo)}次出库数量`,
      key: `${roundNo}|${start}|${end}`
    };
  }
  function getCycleForRound(roundNo, anchorInput) {
    const rn = Math.max(1, parseInt(roundNo, 10) || 1);
    const anc = (anchorInput && anchorInput.startDate && Number(anchorInput.roundNo) > 0)
      ? anchorInput : DEFAULT_WEEK_ANCHOR;
    const baseMs = parseUtcDayMs(anc.startDate);
    if (isNaN(baseMs)) {
      return { roundNo: rn, start: '', end: '', dateRange: '', label: `第${toChineseNum(rn)}次` };
    }
    const offsetWeeks = rn - Number(anc.roundNo);
    const startMs = baseMs + offsetWeeks * 7 * 86400000;
    const endMs = startMs + 6 * 86400000;
    const start = fmtUtcDay(startMs);
    const end = fmtUtcDay(endMs);
    return {
      roundNo: rn,
      start,
      end,
      dateRange: `${start.slice(5)}~${end.slice(5)}`,
      label: `第${toChineseNum(rn)}次`
    };
  }
  function getAvailableWeeklyCycles() {
    const anc = state.weekAnchor || DEFAULT_WEEK_ANCHOR;
    const map = new Map();
    const cur = getCycleForDate(U.localTodayStr(), anc);
    map.set(cur.key, { ...cur, count: 0 });
    const prev = getCycleForDate(fmtUtcDay(parseUtcDayMs(cur.start) - 86400000), anc);
    map.set(prev.key, { ...prev, count: 0 });
    (state.dailyFlowPool || []).forEach(it => {
      if (!it || !it.date) return;
      const c = getCycleForDate(it.date, anc);
      if (!map.has(c.key)) map.set(c.key, { ...c, count: 0 });
      map.get(c.key).count++;
    });
    return Array.from(map.values()).sort((a, b) => b.roundNo - a.roundNo);
  }

  function makeFreshState() {
    return {
      viewMode: 'daily',       // 'daily'（每日出库+金额对比） | 'weekly'（每周核扣顺延） | 'history'（历周汇总）
      dailyDate: '',           // '' = 全部日期，否则 YYYY-MM-DD
      dailyQuery: '',
      historyRoundNo: '',      // '' = 全部周次，否则数字轮次号
      historyWh: '',           // '' = 全部仓库，否则仓库 sheet 名
      historyQuery: '',
      priceByCode: {},         // code -> { code, name, unit, price }
      priceByName: {},         // normName -> { code, name, unit, price }
      priceFileName: '',
      priceCount: 0,
      savedBaseSheets: {},
      savedSheetNames: [],
      savedBaseLabel: '',
      autoSaveOnExport: true,
      baseSheets: {},          // { sheetName: { headers, rows } }
      sheetNames: [],
      activeSheet: '',
      hasPendingRun: false,
      flowFileName: '',
      flowCount: 0,
      matchedCount: 0,
      periodLabel: '',
      page: 1,
      consumeLog: [],
      matchedFlows: [],        // [{ date, wh, code, name, unit, qty, baseUnit }]
      dailyFlowPool: [],       // 每日从 16 列或手动导入累计的出库流水池
      weekAnchor: { ...DEFAULT_WEEK_ANCHOR },
      selectedCycleKey: ''
    };
  }

  let state = makeFreshState();

  // 原表无损回填导出所需的原 .xlsx 二进制及各 Sheet 原始行列基线
  let rawBaseXlsxBuf = null;
  let rawBaseColCounts = {};
  let rawBaseRowCounts = {};

  function persistState() {
    WB.Store.save(getStagnantStoreKey(), {
      schemaVer: SCHEMA_VER,
      viewMode: state.viewMode,
      dailyDate: state.dailyDate,
      priceByCode: state.priceByCode,
      priceByName: state.priceByName,
      priceFileName: state.priceFileName,
      priceCount: state.priceCount,
      savedBaseSheets: state.savedBaseSheets,
      savedSheetNames: state.savedSheetNames,
      savedBaseLabel: state.savedBaseLabel,
      autoSaveOnExport: state.autoSaveOnExport,
      baseSheets: state.baseSheets,
      sheetNames: state.sheetNames,
      activeSheet: state.activeSheet,
      hasPendingRun: state.hasPendingRun,
      flowFileName: state.flowFileName,
      flowCount: state.flowCount,
      matchedCount: state.matchedCount,
      periodLabel: state.periodLabel,
      consumeLog: state.consumeLog,
      matchedFlows: state.matchedFlows,
      dailyFlowPool: state.dailyFlowPool,
      weekAnchor: state.weekAnchor,
      selectedCycleKey: state.selectedCycleKey
    });
  }

  async function hydrateState() {
    state = makeFreshState();
    rawBaseXlsxBuf = null;
    rawBaseColCounts = {};
    rawBaseRowCounts = {};
    const saved = await WB.Store.load(getStagnantStoreKey());
    // 严格校验 schemaVer=2，自动丢弃旧版未分层的脏缓存（防止旧版重复的“本期出库数量”污染留存底表）
    if (saved && saved.schemaVer === SCHEMA_VER) {
      state.viewMode = (saved.viewMode === 'weekly' || saved.viewMode === 'history') ? saved.viewMode : 'daily';
      state.dailyDate = saved.dailyDate || '';
      state.priceByCode = saved.priceByCode && typeof saved.priceByCode === 'object' ? saved.priceByCode : {};
      state.priceByName = saved.priceByName && typeof saved.priceByName === 'object' ? saved.priceByName : {};
      state.priceFileName = saved.priceFileName || '';
      state.priceCount = Number(saved.priceCount) || Object.keys(state.priceByCode).length;
      state.savedBaseSheets = saved.savedBaseSheets || {};
      state.savedSheetNames = saved.savedSheetNames || [];
      state.savedBaseLabel = saved.savedBaseLabel || (state.savedSheetNames.length ? '上次留存底表' : '');
      state.autoSaveOnExport = saved.autoSaveOnExport !== undefined ? !!saved.autoSaveOnExport : true;
      state.baseSheets = saved.baseSheets || deepCloneSheets(state.savedBaseSheets);
      state.sheetNames = saved.sheetNames || [...state.savedSheetNames];
      state.activeSheet = saved.activeSheet || state.sheetNames[0] || '';
      state.hasPendingRun = !!saved.hasPendingRun;
      state.flowFileName = saved.flowFileName || '';
      state.flowCount = saved.flowCount || 0;
      state.matchedCount = saved.matchedCount || 0;
      state.periodLabel = saved.periodLabel || (state.savedSheetNames.length ? detectNextRoundTitle(state.savedBaseSheets) : '');
      state.consumeLog = saved.consumeLog || [];
      state.matchedFlows = Array.isArray(saved.matchedFlows) ? saved.matchedFlows : [];
      state.dailyFlowPool = Array.isArray(saved.dailyFlowPool) ? saved.dailyFlowPool : [];
      state.weekAnchor = (saved.weekAnchor && saved.weekAnchor.startDate && Number(saved.weekAnchor.roundNo) > 0)
        ? saved.weekAnchor : { ...DEFAULT_WEEK_ANCHOR };
      state.selectedCycleKey = saved.selectedCycleKey || '';
      if (state.priceCount > 0) refreshAmountsAfterPriceLoad();
    }
    drainStagnantDailyInbox(true);
  }

  function normPriceName(name) {
    return U.cleanStr(name)
      .replace(/^[\[【(（]\s*停用\s*[\]】)）]\s*/g, '')
      .replace(/\s+/g, '')
      .toUpperCase();
  }

  /** 解析结存单价表（自动兼容单行表头与「结存 -> 数量 / 单价」双行合并表头） */
  async function loadPriceFile(file) {
    const parsed = await U.readSpreadsheet(file);
    const byCode = {};
    const byName = {};
    let totalValid = 0;

    parsed.sheetNames.forEach(sn => {
      const aoa = parsed.sheets[sn] || [];
      if (aoa.length < 2) return;
      // 探测表头行（可能为第 1~5 行，且可能存在两行合并表头如「结存 / 单价」）
      let hdrRow = -1;
      let subHdrRow = -1;
      for (let r = 0; r < Math.min(6, aoa.length); r++) {
        const joined = (aoa[r] || []).map(v => U.cleanStr(v)).join(' ');
        if (/物料编码|存货编码|物资编码/.test(joined)) {
          hdrRow = r;
          const nextJoined = (aoa[r + 1] || []).map(v => U.cleanStr(v)).join(' ');
          if (/单价|数量/.test(nextJoined) && !/^\d{5,}/.test(U.cleanStr((aoa[r + 1] || [])[0]))) {
            subHdrRow = r + 1;
          }
          break;
        }
      }
      if (hdrRow < 0) return;

      const row1 = aoa[hdrRow] || [];
      const row2 = subHdrRow >= 0 ? (aoa[subHdrRow] || []) : [];
      const maxC = Math.max(row1.length, row2.length);
      const mergedHeaders = [];
      for (let c = 0; c < maxC; c++) {
        const h1 = U.cleanStr(row1[c]);
        const h2 = U.cleanStr(row2[c]);
        mergedHeaders.push(h2 && h2 !== h1 ? `${h1} ${h2}`.trim() : h1);
      }

      const iCode = mergedHeaders.findIndex(h => /物料编码|存货编码|物资编码/.test(h));
      const iName = mergedHeaders.findIndex(h => /物料名称|存货名称|物资名称/.test(h));
      const iUnit = mergedHeaders.findIndex(h => /^(主单位|主计量单位|计量单位|单位)$/.test(h) || /主单位/.test(h));
      // 优先精确匹配「单价」列（避免误匹配「数量」或「金额」）
      let iPrice = -1;
      for (let c = 0; c < maxC; c++) {
        const h2 = U.cleanStr(row2[c]);
        const h1 = U.cleanStr(row1[c]);
        if (h2 === '单价' || h1 === '单价' || /结存.*单价|含税单价|无税单价|单价/.test(mergedHeaders[c])) {
          iPrice = c;
          break;
        }
      }
      if (iCode < 0 && iName < 0) return;
      if (iPrice < 0) return;

      const startRow = (subHdrRow >= 0 ? subHdrRow : hdrRow) + 1;
      for (let r = startRow; r < aoa.length; r++) {
        const row = aoa[r] || [];
        const code = iCode >= 0 ? U.formatCode(row[iCode], true) : '';
        const name = iName >= 0 ? U.cleanStr(row[iName]) : '';
        if (!code && !name) continue;
        if (/合计|总计|小计/.test(code) || /合计|总计|小计/.test(name)) continue;
        const unit = iUnit >= 0 ? U.cleanStr(row[iUnit]) : '';
        const rawPrice = U.cleanStr(row[iPrice]);
        const priceNum = rawPrice !== '' ? U.parseNum(rawPrice) : NaN;
        const hasPrice = rawPrice !== '' && !isNaN(priceNum) && priceNum > 0;
        const rec = { code, name, unit, price: hasPrice ? priceNum : null };
        if (code) {
          if (!byCode[code] || (hasPrice && byCode[code].price == null)) {
            byCode[code] = rec;
            totalValid++;
          }
        }
        const nn = normPriceName(name);
        if (nn) {
          if (!byName[nn] || (hasPrice && byName[nn].price == null)) {
            byName[nn] = rec;
          }
        }
      }
    });

    const codeCount = Object.keys(byCode).length;
    const pricedCount = Object.values(byCode).filter(x => x.price != null).length;
    if (!codeCount && !Object.keys(byName).length) {
      throw new Error('未在表格中识别到「物料编码/物料名称」与「单价」列，请检查表头');
    }
    state.priceByCode = byCode;
    state.priceByName = byName;
    state.priceFileName = file.name;
    state.priceCount = codeCount || Object.keys(byName).length;
    refreshAmountsAfterPriceLoad();
    persistState();
    U.toast(`💰 已导入单价表：${file.name}（共 ${state.priceCount} 项，其中含有效单价 ${pricedCount} 项，直接显示原金额）`, 'success');
  }

  /** 导入/更新单价表后，即时重算「消耗量统计表」与「各仓库呆滞表」的金额列（无需重导流水） */
  function refreshAmountsAfterPriceLoad() {
    // 1. 刷新 consumeLog 第 10 列（金额）与单位
    if (Array.isArray(state.consumeLog) && state.consumeLog.length) {
      state.consumeLog = state.consumeLog.map(r => {
        const row = [...r];
        while (row.length < 10) row.push('');
        const code = U.formatCode(row[4], true);
        const name = U.cleanStr(row[5]);
        const qty = U.parseNum(row[7]);
        const info = lookupPriceAndUnit(code, name);
        if (!U.cleanStr(row[6]) && info.unit) row[6] = info.unit;
        row[9] = info.price != null ? roundMoney(qty * info.price * AMOUNT_FACTOR).toFixed(2) : '';
        return row;
      });
    }
    // 2. 刷新底表内「呆滞物资消耗量统计」末尾新增行的金额列
    const statSn = state.sheetNames.find(sn => sn.includes('消耗') || sn.includes('统计'));
    if (statSn && state.baseSheets[statSn]) {
      const shStat = state.baseSheets[statSn];
      if (!shStat.headers.some(h => h.includes('金额'))) {
        shStat.headers.push('金额');
      }
      const amtCol = shStat.headers.findIndex(h => h.includes('金额'));
      shStat.rows.forEach(r => {
        while (r.length < shStat.headers.length) r.push('');
      });
      if (state.consumeLog.length && amtCol >= 0) {
        const startIdx = Math.max(0, shStat.rows.length - state.consumeLog.length);
        for (let i = 0; i < state.consumeLog.length; i++) {
          const targetRow = shStat.rows[startIdx + i];
          if (targetRow) {
            targetRow[amtCol] = state.consumeLog[i][9] || '';
            if (!U.cleanStr(targetRow[6]) && state.consumeLog[i][6]) targetRow[6] = state.consumeLog[i][6];
          }
        }
      }
    }
    // 3. 刷新各仓库呆滞表本轮新增的金额列
    state.sheetNames.forEach(sn => {
      if (sn.includes('消耗') || sn.includes('统计')) return;
      const sh = state.baseSheets[sn];
      if (!sh || !sh.headers || sh.headers.length < 2) return;
      const lastH = U.cleanStr(sh.headers[sh.headers.length - 1]);
      const prevH = U.cleanStr(sh.headers[sh.headers.length - 2]);
      if (!lastH.includes('金额') || !prevH.includes('出库数量')) return;
      const { codeCol } = detectCols(sh.headers);
      const nameCol = sh.headers.findIndex(h => /物料名称|存货名称|物资名称/.test(h));
      const qtyColIdx = sh.headers.length - 2;
      const amtColIdx = sh.headers.length - 1;
      sh.rows.forEach(row => {
        const txt = U.cleanStr(row[qtyColIdx]);
        if (!txt) return;
        const m = txt.match(/出库\s*([+-]?\d+(?:\.\d+)?)/);
        if (!m) return;
        const q = parseFloat(m[1]);
        if (isNaN(q) || Math.abs(q) < 1e-9) return;
        const code = U.formatCode(row[codeCol], true);
        const name = nameCol >= 0 ? U.cleanStr(row[nameCol]) : '';
        const info = lookupPriceAndUnit(code, name);
        row[amtColIdx] = info.price != null ? roundMoney(q * info.price * AMOUNT_FACTOR).toFixed(2) : '';
      });
    });
  }

  function lookupPriceAndUnit(code, name) {
    const c = U.formatCode(code, true);
    if (c && state.priceByCode[c]) {
      const rec = state.priceByCode[c];
      return { price: rec.price, unit: rec.unit || '', matchTag: rec.price != null ? '编码命中' : '编码命中(无单价)' };
    }
    const nn = normPriceName(name);
    if (nn && state.priceByName[nn]) {
      const rec = state.priceByName[nn];
      return { price: rec.price, unit: rec.unit || '', matchTag: rec.price != null ? '名称命中' : '名称命中(无单价)' };
    }
    return { price: null, unit: '', matchTag: '未匹配单价' };
  }

  function roundMoney(n) {
    return Math.round(n * 100) / 100;
  }

  function buildDailyReport() {
    const allFlows = state.matchedFlows || [];
    const dateSet = new Set();
    allFlows.forEach(f => { if (f.date) dateSet.add(f.date); });
    const availDates = Array.from(dateSet).sort().reverse();
    const targetDate = state.dailyDate && availDates.includes(state.dailyDate) ? state.dailyDate : '';
    const kw = U.cleanStr(state.dailyQuery).toUpperCase();

    const filtered = allFlows.filter(f => {
      if (targetDate && f.date !== targetDate) return false;
      if (kw) {
        const hay = `${f.code} ${f.name} ${f.wh} ${f.unit} ${f.date}`.toUpperCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    let totalQty = 0;
    let totalRawAmt = 0;
    let totalCalcAmt = 0;
    let pricedCnt = 0;

    const rows = filtered.map((f, idx) => {
      const info = lookupPriceAndUnit(f.code, f.name);
      const unit = f.unit || info.unit || f.baseUnit || '';
      const qty = Math.round(Number(f.qty || 0) * 1e6) / 1e6;
      const price = info.price;
      const rawAmt = price != null ? roundMoney(qty * price * AMOUNT_FACTOR) : null;
      totalQty += qty;
      if (price != null) {
        pricedCnt++;
        totalRawAmt += rawAmt;
        totalCalcAmt += rawAmt;
      }
      return [
        idx + 1,
        f.date || '',
        f.wh || '',
        f.code || '',
        f.name || '',
        unit,
        qty,
        price != null ? Number(price.toFixed(6)) : '',
        rawAmt != null ? rawAmt.toFixed(2) : '',
        info.matchTag
      ];
    });

    return {
      availDates,
      targetDate,
      rows,
      totalQty: Math.round(totalQty * 1e6) / 1e6,
      totalRawAmt: roundMoney(totalRawAmt),
      totalCalcAmt: roundMoney(totalCalcAmt),
      pricedCnt
    };
  }

  function parseRemaining(val) {
    const s = U.cleanStr(val);
    if (!s || s === '0' || s === '0.0') return null;
    if (s.includes('全部出库')) return 0;
    const m = s.match(/剩余\s*([+-]?\d+(?:\.\d+)?)/);
    return m ? parseFloat(m[1]) : null;
  }

  function detectCols(headers) {
    let codeCol = headers.findIndex(h => /物料编码|存货编码|物资编码/.test(h));
    let baseCol = headers.findIndex(h => /结存主数量|结存数量/.test(h));
    const histCols = [];
    headers.forEach((h, i) => {
      if (h.includes('出库数量') && !h.includes('总数量')) histCols.push(i);
    });
    if (codeCol < 0) codeCol = 3;
    if (baseCol < 0) baseCol = 6;
    return { codeCol, baseCol, histCols };
  }

  function getBacktrackedBase(row, baseCol, histCols) {
    for (let i = histCols.length - 1; i >= 0; i--) {
      const rem = parseRemaining(row[histCols[i]]);
      if (rem !== null) return { qty: rem, hasHistory: true };
    }
    return { qty: U.parseNum(row[baseCol]), hasHistory: false };
  }

  /** 解析呆滞品出库列单元格的实际出库数量（兼容「出库5，剩余10」「出库3，全部出库」「出库-2，剩余12」「出库1,50，剩余2」「退库2」及纯数字） */
  function parseOutboundQty(val) {
    const s = U.cleanStr(val).replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0));
    if (!s || s === '0' || s === '0.0' || s === '0.00') return null;
    const mOut = s.match(/出库\s*([+-]?\d+(?:[.,]\d+)?)/);
    if (mOut) {
      const q = U.parseNum(mOut[1]);
      return Math.abs(q) > 1e-9 ? Math.round(q * 1e6) / 1e6 : null;
    }
    const mRet = s.match(/退库\s*([+-]?\d+(?:[.,]\d+)?)/);
    if (mRet) {
      const q = -Math.abs(U.parseNum(mRet[1]));
      return Math.abs(q) > 1e-9 ? Math.round(q * 1e6) / 1e6 : null;
    }
    if (s.includes('剩余') || s.includes('全部出库')) return null;
    if (/^[+-]?\d[\d.,]*$/.test(s)) {
      const q = U.parseNum(s);
      return Math.abs(q) > 1e-9 ? Math.round(q * 1e6) / 1e6 : null;
    }
    return null;
  }

  /** 探测仓库呆滞表中的所有历史轮次出库列及配对金额列 */
  function extractRoundCols(headers) {
    const hdrs = (headers || []).map(h => U.cleanStr(h));
    const amtByRound = new Map();
    let plainAmtCol = -1;
    hdrs.forEach((h, i) => {
      if (!h.includes('金额')) return;
      const m = h.match(/第([一二三四五六七八九十百两\d]+)次/);
      if (m) {
        const rn = parseChineseNum(m[1]);
        if (rn > 0 && !amtByRound.has(rn)) amtByRound.set(rn, i);
      } else if (h.includes('出库金额') && plainAmtCol < 0) {
        plainAmtCol = i;
      }
    });

    const cols = [];
    const seenRounds = new Set();
    hdrs.forEach((h, i) => {
      if (!h || h.includes('金额') || h.includes('总数量') || h.includes('结存')) return;
      const m = h.match(/第([一二三四五六七八九十百两\d]+)次.*出库/);
      if (m) {
        const rn = parseChineseNum(m[1]);
        if (rn > 0) {
          let amtCol = amtByRound.has(rn) ? amtByRound.get(rn) : -1;
          if (amtCol < 0 && i + 1 < hdrs.length && hdrs[i + 1].includes('金额') && !/第([一二三四五六七八九十百两\d]+)次/.test(hdrs[i + 1])) {
            amtCol = i + 1;
          }
          cols.push({ roundNo: rn, qtyCol: i, amtCol, header: h });
          seenRounds.add(rn);
        }
      }
    });
    hdrs.forEach((h, i) => {
      if (h === '出库数量' && !seenRounds.has(1)) {
        let amtCol = amtByRound.has(1) ? amtByRound.get(1) : plainAmtCol;
        if (amtCol < 0 && i + 1 < hdrs.length && hdrs[i + 1].includes('金额')) amtCol = i + 1;
        cols.push({ roundNo: 1, qtyCol: i, amtCol, header: h });
        seenRounds.add(1);
      }
    });
    cols.sort((a, b) => a.roundNo - b.roundNo);
    return cols;
  }

  /** 汇总历周呆滞品出库物资项次数、数量与原金额（支持仓库底表各轮次列 + 消耗表/流水池兜底） */
  function buildWeeklyHistoryReport(opts = {}) {
    const sheets = state.sheetNames.length ? state.baseSheets : state.savedBaseSheets;
    const names = state.sheetNames.length ? state.sheetNames : state.savedSheetNames;
    const anc = state.weekAnchor || DEFAULT_WEEK_ANCHOR;
    const filterWh = opts.wh !== undefined ? opts.wh : (state.historyWh || '');
    const kw = U.cleanStr(opts.query !== undefined ? opts.query : (state.historyQuery || '')).toUpperCase();

    // 从消耗量统计表建立备用单价索引（当单价表未导入且底表无金额列时，从历史消耗表金额/数量反推单价）
    const statPriceByCode = new Map();
    const statSn = names.find(sn => sn.includes('消耗') || sn.includes('统计'));
    if (statSn && sheets[statSn]) {
      const shStat = sheets[statSn];
      const shHdr = (shStat.headers || []).map(h => U.cleanStr(h));
      const iCode = shHdr.findIndex(h => /物资编码|物料编码|存货编码|编码/.test(h));
      const iQty = shHdr.findIndex(h => /消耗数量|出库数量|数量/.test(h));
      const iAmt = shHdr.findIndex(h => /金额/.test(h));
      if (iCode >= 0 && iQty >= 0 && iAmt >= 0) {
        (shStat.rows || []).forEach(r => {
          const code = U.formatCode(r[iCode], true);
          const q = U.parseNum(r[iQty]);
          const a = U.parseNum(r[iAmt]);
          if (code && Math.abs(q) > 1e-9 && Math.abs(a) > 1e-9 && !statPriceByCode.has(code)) {
            statPriceByCode.set(code, Math.abs(a / q));
          }
        });
      }
    }

    const roundMap = new Map();
    const availWhs = [];
    const ensureRound = (rn, overrideDateRange = '') => {
      if (!roundMap.has(rn)) {
        const cyc = getCycleForRound(rn, anc);
        roundMap.set(rn, {
          roundNo: rn,
          label: cyc.label,
          dateRange: overrideDateRange || cyc.dateRange,
          start: cyc.start,
          end: cyc.end,
          itemCount: 0,
          skuSet: new Set(),
          totalQty: 0,
          pricedCount: 0,
          totalAmt: 0,
          whMap: new Map(),
          details: []
        });
      }
      return roundMap.get(rn);
    };

    let foundRoundCols = 0;
    names.forEach(sn => {
      if (sn.includes('消耗') || sn.includes('统计')) return;
      const sh = sheets[sn];
      if (!sh || !Array.isArray(sh.headers)) return;
      availWhs.push(sn);
      if (filterWh && sn !== filterWh) return;
      const roundCols = extractRoundCols(sh.headers);
      if (!roundCols.length) return;
      foundRoundCols += roundCols.length;
      const { codeCol } = detectCols(sh.headers);
      const nameCol = sh.headers.findIndex(h => /物料名称|存货名称|物资名称/.test(h));
      const unitCol = sh.headers.findIndex(h => /主单位|单位/.test(h));
      const inlinePriceCol = sh.headers.findIndex(h => /单价/.test(h) && !/金额/.test(h));

      roundCols.forEach(rc => ensureRound(rc.roundNo));

      (sh.rows || []).forEach(row => {
        const rawCode = U.cleanStr(row[codeCol]);
        const name = nameCol >= 0 ? U.cleanStr(row[nameCol]) : '';
        if (!rawCode && !name) return;
        if (/合计|总计|小计/.test(rawCode) || /合计|总计|小计/.test(name)) return;
        const code = rawCode ? U.formatCode(rawCode, true) : '';
        const unit = unitCol >= 0 ? U.cleanStr(row[unitCol]) : '';
        const inlinePrice = inlinePriceCol >= 0 ? U.parseNum(row[inlinePriceCol]) : 0;

        roundCols.forEach(rc => {
          const rawCell = U.cleanStr(row[rc.qtyCol]);
          const qty = parseOutboundQty(rawCell);
          if (qty === null || Math.abs(qty) < 1e-9) return;
          const bucket = ensureRound(rc.roundNo);

          let price = null;
          let amt = null;
          let priceSource = '未匹配单价';
          if (rc.amtCol >= 0) {
            const rawAmtStr = U.cleanStr(row[rc.amtCol]);
            if (rawAmtStr !== '') {
              const parsedAmt = U.parseNum(rawAmtStr);
              if (Math.abs(parsedAmt) > 1e-9) {
                amt = roundMoney(parsedAmt);
                price = Math.abs(qty) > 1e-9 ? Math.abs(amt / qty) : null;
                priceSource = '表内金额';
              }
            }
          }
          if (amt === null) {
            const pInfo = lookupPriceAndUnit(code, name);
            if (pInfo.price != null) {
              price = pInfo.price;
              amt = roundMoney(qty * price * AMOUNT_FACTOR);
              priceSource = pInfo.matchTag;
            } else if (inlinePrice > 0) {
              price = inlinePrice;
              amt = roundMoney(qty * price * AMOUNT_FACTOR);
              priceSource = '底表单价';
            } else if (code && statPriceByCode.has(code)) {
              price = statPriceByCode.get(code);
              amt = roundMoney(qty * price * AMOUNT_FACTOR);
              priceSource = '消耗表反推';
            }
          }

          bucket.itemCount += 1;
          bucket.skuSet.add(code || name);
          bucket.totalQty = Math.round((bucket.totalQty + qty) * 1e6) / 1e6;
          if (amt !== null) {
            bucket.pricedCount += 1;
            bucket.totalAmt = roundMoney(bucket.totalAmt + amt);
          }
          if (!bucket.whMap.has(sn)) bucket.whMap.set(sn, { count: 0, amt: 0 });
          const ws = bucket.whMap.get(sn);
          ws.count += 1;
          ws.amt = roundMoney(ws.amt + (amt || 0));

          bucket.details.push({
            roundNo: rc.roundNo,
            roundLabel: bucket.label,
            dateRange: bucket.dateRange,
            wh: sn,
            code,
            name,
            unit: unit || lookupPriceAndUnit(code, name).unit || '',
            qty,
            price,
            amt,
            priceSource,
            rawCell
          });
        });
      });
    });

    // 兜底：若底表暂无任何「第X次出库数量」列，则从消耗量统计表或每日流水池按周五~下周四自动归周
    let sourceKind = 'base_rounds';
    if (foundRoundCols === 0) {
      if (statSn && sheets[statSn] && (sheets[statSn].rows || []).length) {
        sourceKind = 'consume_sheet';
        const shStat = sheets[statSn];
        const shHdr = (shStat.headers || []).map(h => U.cleanStr(h));
        const iDate = shHdr.findIndex(h => /日期/.test(h));
        const iCode = shHdr.findIndex(h => /物资编码|物料编码|存货编码|编码/.test(h));
        const iName = shHdr.findIndex(h => /物资名称|物料名称|存货名称|名称/.test(h));
        const iUnit = shHdr.findIndex(h => /单位/.test(h));
        const iQty = shHdr.findIndex(h => /消耗数量|出库数量|数量/.test(h));
        const iAmt = shHdr.findIndex(h => /金额/.test(h));
        if (iDate >= 0 && iQty >= 0) {
          (shStat.rows || []).forEach(r => {
            const dStr = U.formatDate ? U.formatDate(r[iDate]) : U.cleanStr(r[iDate]);
            const qty = U.parseNum(r[iQty]);
            if (!dStr || Math.abs(qty) < 1e-9) return;
            const cyc = getCycleForDate(dStr, anc);
            const bucket = ensureRound(cyc.roundNo, `${cyc.start.slice(5)}~${cyc.end.slice(5)}`);
            const code = iCode >= 0 ? U.formatCode(r[iCode], true) : '';
            const name = iName >= 0 ? U.cleanStr(r[iName]) : '';
            const unit = iUnit >= 0 ? U.cleanStr(r[iUnit]) : '';
            let amt = null;
            let price = null;
            let priceSource = '未匹配单价';
            if (iAmt >= 0 && U.cleanStr(r[iAmt]) !== '') {
              const a = U.parseNum(r[iAmt]);
              if (Math.abs(a) > 1e-9) {
                amt = roundMoney(a);
                price = Math.abs(amt / qty);
                priceSource = '消耗表金额';
              }
            }
            if (amt === null) {
              const pInfo = lookupPriceAndUnit(code, name);
              if (pInfo.price != null) {
                price = pInfo.price;
                amt = roundMoney(qty * price * AMOUNT_FACTOR);
                priceSource = pInfo.matchTag;
              }
            }
            bucket.itemCount += 1;
            bucket.skuSet.add(code || name);
            bucket.totalQty = Math.round((bucket.totalQty + qty) * 1e6) / 1e6;
            if (amt !== null) {
              bucket.pricedCount += 1;
              bucket.totalAmt = roundMoney(bucket.totalAmt + amt);
            }
            const whTag = statSn;
            if (!bucket.whMap.has(whTag)) bucket.whMap.set(whTag, { count: 0, amt: 0 });
            bucket.whMap.get(whTag).count += 1;
            bucket.whMap.get(whTag).amt = roundMoney(bucket.whMap.get(whTag).amt + (amt || 0));
            bucket.details.push({
              roundNo: cyc.roundNo,
              roundLabel: bucket.label,
              dateRange: bucket.dateRange,
              wh: whTag,
              code,
              name,
              unit,
              qty,
              price,
              amt,
              priceSource,
              rawCell: dStr
            });
          });
        }
      } else if ((state.dailyFlowPool || []).length) {
        sourceKind = 'daily_pool';
        const matched = names.length ? matchEntriesAgainstBaseOnly(state.dailyFlowPool) : state.dailyFlowPool;
        matched.forEach(e => {
          if (!e.date || Math.abs(Number(e.qty || 0)) < 1e-9) return;
          if (filterWh && e.wh && !filterWh.includes(e.wh) && !e.wh.includes(filterWh)) return;
          const cyc = getCycleForDate(e.date, anc);
          const bucket = ensureRound(cyc.roundNo, `${cyc.start.slice(5)}~${cyc.end.slice(5)}`);
          const pInfo = lookupPriceAndUnit(e.code, e.name);
          const qty = Math.round(Number(e.qty) * 1e6) / 1e6;
          const price = pInfo.price;
          const amt = price != null ? roundMoney(qty * price * AMOUNT_FACTOR) : null;
          bucket.itemCount += 1;
          bucket.skuSet.add(e.code || e.name);
          bucket.totalQty = Math.round((bucket.totalQty + qty) * 1e6) / 1e6;
          if (amt !== null) {
            bucket.pricedCount += 1;
            bucket.totalAmt = roundMoney(bucket.totalAmt + amt);
          }
          const whTag = e.wh || '未分仓';
          if (!bucket.whMap.has(whTag)) bucket.whMap.set(whTag, { count: 0, amt: 0 });
          bucket.whMap.get(whTag).count += 1;
          bucket.whMap.get(whTag).amt = roundMoney(bucket.whMap.get(whTag).amt + (amt || 0));
          bucket.details.push({
            roundNo: cyc.roundNo,
            roundLabel: bucket.label,
            dateRange: bucket.dateRange,
            wh: whTag,
            code: e.code || '',
            name: e.name || '',
            unit: e.unit || pInfo.unit || '',
            qty,
            price,
            amt,
            priceSource: pInfo.matchTag,
            rawCell: e.date
          });
        });
      }
    }

    const allSkuSet = new Set();
    let totalItems = 0;
    let totalQty = 0;
    let totalPriced = 0;
    let totalAmt = 0;
    let maxItems = 0;
    let maxAmt = 0;

    const weeks = Array.from(roundMap.values())
      .sort((a, b) => b.roundNo - a.roundNo)
      .map(w => {
        w.skuSet.forEach(s => allSkuSet.add(s));
        totalItems += w.itemCount;
        totalQty = Math.round((totalQty + w.totalQty) * 1e6) / 1e6;
        totalPriced += w.pricedCount;
        totalAmt = roundMoney(totalAmt + w.totalAmt);
        if (w.itemCount > maxItems) maxItems = w.itemCount;
        if (Math.abs(w.totalAmt) > maxAmt) maxAmt = Math.abs(w.totalAmt);
        const whBreakdown = Array.from(w.whMap.entries())
          .sort((a, b) => b[1].count - a[1].count)
          .map(([whName, st]) => `${whName.replace(/呆滞.*/, '') || whName} ${st.count}项`)
          .join(' / ');
        return {
          roundNo: w.roundNo,
          label: w.label,
          dateRange: w.dateRange,
          itemCount: w.itemCount,
          skuCount: w.skuSet.size,
          totalQty: w.totalQty,
          pricedCount: w.pricedCount,
          totalAmt: w.totalAmt,
          whBreakdown: whBreakdown || '-',
          details: w.details
        };
      });

    const selectedRoundNo = opts.roundNo !== undefined ? String(opts.roundNo) : String(state.historyRoundNo || '');
    const allDetails = weeks.flatMap(w => w.details);
    const filteredDetails = allDetails.filter(d => {
      if (selectedRoundNo && String(d.roundNo) !== selectedRoundNo) return false;
      if (kw) {
        const hay = `${d.roundLabel} 第${d.roundNo}次 ${d.dateRange} ${d.wh} ${d.code} ${d.name} ${d.rawCell}`.toUpperCase();
        if (!hay.includes(kw)) return false;
      }
      return true;
    });

    const summaryRows = weeks.map(w => [
      w.label,
      w.dateRange,
      w.itemCount,
      w.skuCount,
      w.totalQty,
      w.whBreakdown,
      `${w.pricedCount}/${w.itemCount}`,
      w.totalAmt.toFixed(2)
    ]);
    const detailRows = filteredDetails.map(d => [
      d.roundLabel,
      d.dateRange,
      d.wh,
      d.code,
      d.name,
      d.unit,
      d.qty,
      d.price != null ? Number(d.price.toFixed(6)) : '',
      d.amt != null ? d.amt.toFixed(2) : '',
      d.priceSource,
      d.rawCell
    ]);

    return {
      sourceKind,
      availWhs,
      weeks,
      totalItems,
      totalSkuCount: allSkuSet.size,
      totalQty,
      totalPriced,
      totalAmt,
      maxItems,
      maxAmt,
      selectedRoundNo,
      allDetails,
      filteredDetails,
      summaryRows,
      detailRows
    };
  }

  async function loadBaseFile(file) {
    const parsed = await U.readSpreadsheet(file);
    const sheets = {};
    const names = [];
    parsed.sheetNames.forEach(sn => {
      if (sn === '本期消耗量统计') return; // 跳过临时单期统计页
      const aoa = parsed.sheets[sn] || [];
      if (aoa.length < 2) return;
      if (/Sheet\d+/i.test(sn) && aoa.length <= 2) return;
      names.push(sn);
      sheets[sn] = {
        headers: aoa[0].map(h => U.cleanStr(h)),
        rows: aoa.slice(1).map(r => r.map(v => U.cleanStr(v)))
      };
    });
    if (file && /\.xlsx$/i.test(file.name)) {
      try {
        rawBaseXlsxBuf = (await file.arrayBuffer()).slice(0);
        rawBaseColCounts = {};
        rawBaseRowCounts = {};
        names.forEach(sn => {
          rawBaseColCounts[sn] = sheets[sn].headers.length;
          rawBaseRowCounts[sn] = sheets[sn].rows.length;
        });
      } catch (_) {
        rawBaseXlsxBuf = null;
        rawBaseColCounts = {};
        rawBaseRowCounts = {};
      }
    } else {
      rawBaseXlsxBuf = null;
      rawBaseColCounts = {};
      rawBaseRowCounts = {};
    }

    // 同时设为留存默认基线 + 当前工作表，并自动推算下一轮列名（如 第十一次出库数量）
    state.savedBaseSheets = deepCloneSheets(sheets);
    state.savedSheetNames = [...names];
    state.savedBaseLabel = file.name;
    state.baseSheets = sheets;
    state.sheetNames = names;
    state.activeSheet = names[0] || '';
    state.hasPendingRun = false;
    state.flowFileName = '';
    state.flowCount = 0;
    state.matchedCount = 0;
    state.consumeLog = [];
    state.periodLabel = detectNextRoundTitle(sheets);
    state.page = 1;
    persistState();
    U.toast(`已留存默认底表：${file.name}（下一轮自动顺延为【${state.periodLabel}】）`, 'success');
  }

  function resetToSavedBase() {
    if (!state.savedSheetNames.length) return;
    state.baseSheets = deepCloneSheets(state.savedBaseSheets);
    state.sheetNames = [...state.savedSheetNames];
    state.activeSheet = state.sheetNames[0] || '';
    state.hasPendingRun = false;
    state.flowFileName = '';
    state.flowCount = 0;
    state.matchedCount = 0;
    state.consumeLog = [];
    state.periodLabel = detectNextRoundTitle(state.savedBaseSheets);
    state.page = 1;
    persistState();
  }

  function clearSavedBase() {
    rawBaseXlsxBuf = null;
    rawBaseColCounts = {};
    rawBaseRowCounts = {};
    state.savedBaseSheets = {};
    state.savedSheetNames = [];
    state.savedBaseLabel = '';
    state.baseSheets = {};
    state.sheetNames = [];
    state.activeSheet = '';
    state.hasPendingRun = false;
    state.flowFileName = '';
    state.flowCount = 0;
    state.matchedCount = 0;
    state.consumeLog = [];
    state.periodLabel = '';
    state.page = 1;
    persistState();
  }

  function mergeIntoDailyFlowPool(entries) {
    if (!Array.isArray(entries) || !entries.length) return 0;
    if (!Array.isArray(state.dailyFlowPool)) state.dailyFlowPool = [];
    const seen = new Set(state.dailyFlowPool.map(x => x.sig));
    let added = 0;
    entries.forEach((e, idx) => {
      const code = U.formatCode(e.code, true);
      const qty = Number(e.qty || 0);
      if (!code || Math.abs(qty) < 1e-9) return;
      const date = U.formatDate ? U.formatDate(e.date || '') : String(e.date || '').trim();
      const wh = U.cleanStr(e.wh || '');
      const docNo = U.cleanStr(e.docNo || '');
      const sig = docNo ? `${docNo}|${date}|${wh}|${code}|${qty}` : `M|${date}|${wh}|${code}|${qty}|${e.seq || idx}`;
      if (seen.has(sig)) return;
      seen.add(sig);
      state.dailyFlowPool.push({
        sig,
        docNo,
        date,
        wh,
        code,
        name: U.cleanStr(e.name || ''),
        unit: U.cleanStr(e.unit || ''),
        qty: Math.round(qty * 1e6) / 1e6
      });
      added++;
    });
    if (state.dailyFlowPool.length > 20000) {
      state.dailyFlowPool = state.dailyFlowPool.slice(-20000);
    }
    return added;
  }

  function matchEntriesAgainstBaseOnly(entries) {
    const sheets = state.savedSheetNames.length ? state.savedBaseSheets : state.baseSheets;
    const names = state.savedSheetNames.length ? state.savedSheetNames : state.sheetNames;
    if (!names.length) return [];
    const whCodeIndex = [];
    const baseUnitByCode = new Map();
    names.forEach(sn => {
      if (sn.includes('消耗') || sn.includes('统计')) return;
      const sh = sheets[sn];
      if (!sh || !sh.headers) return;
      const { codeCol } = detectCols(sh.headers);
      const unitCol = sh.headers.findIndex(h => /主单位|单位/.test(h));
      const cleanSn = sn.replace(/呆滞.*/, '').trim();
      const codes = new Set();
      (sh.rows || []).forEach(row => {
        const c = U.formatCode(U.cleanStr(row[codeCol]), true);
        if (!c || /合计|总计/.test(c)) return;
        codes.add(c);
        if (unitCol >= 0 && U.cleanStr(row[unitCol]) && !baseUnitByCode.has(c)) {
          baseUnitByCode.set(c, U.cleanStr(row[unitCol]));
        }
      });
      whCodeIndex.push({ sn, cleanSn, codes });
    });
    const out = [];
    (entries || []).forEach(e => {
      const hit = whCodeIndex.some(info => info.codes.has(e.code) && (!e.wh || info.sn.includes(e.wh) || (info.cleanSn && e.wh.includes(info.cleanSn))));
      if (!hit) return;
      const pInfo = lookupPriceAndUnit(e.code, e.name);
      const baseUnit = baseUnitByCode.get(e.code) || '';
      out.push({
        date: e.date || '',
        wh: e.wh || '',
        code: e.code,
        name: e.name || '',
        unit: e.unit || pInfo.unit || baseUnit || '',
        baseUnit,
        qty: Math.round(Number(e.qty || 0) * 1e6) / 1e6
      });
    });
    return out;
  }

  function ingestDailyFlowsFromExternal(entries, sourceLabel, silent = false) {
    const added = mergeIntoDailyFlowPool(entries);
    if (!added && silent) return 0;
    if (state.savedSheetNames.length || state.sheetNames.length) {
      const matched = matchEntriesAgainstBaseOnly(state.dailyFlowPool);
      if (matched.length || state.dailyFlowPool.length) {
        state.matchedFlows = matched;
      }
    }
    persistState();
    if (!silent && added > 0) {
      U.toast(`🧱 呆滞品每日流水已累计 +${added} 笔（来自 ${sourceLabel || '16列'}）`, 'success');
    }
    return added;
  }

  function drainStagnantDailyInbox(silent = true) {
    try {
      const inboxKey = getStagnantInboxKey();
      const raw = localStorage.getItem(inboxKey);
      if (!raw) return 0;
      const list = JSON.parse(raw);
      localStorage.removeItem(inboxKey);
      if (Array.isArray(list) && list.length) {
        return ingestDailyFlowsFromExternal(list, `${getCompanyDisplay()} 16列出库单`, silent);
      }
    } catch (_) {}
    return 0;
  }

  async function applyFlowFile(file) {
    const parsed = await U.readSpreadsheet(file);
    const aoa = parsed.sheets[parsed.sheetNames[0]] || [];
    let hdrIdx = 0;
    for (let i = 0; i < Math.min(10, aoa.length); i++) {
      if (aoa[i].join(' ').includes('编码')) { hdrIdx = i; break; }
    }
    const fh = aoa[hdrIdx].map(v => U.cleanStr(v));
    const iDoc = fh.findIndex(h => /单据号|出库单号/.test(h));
    const iWh = fh.findIndex(h => h.includes('仓库'));
    const iCode = fh.findIndex(h => /物料编码|存货编码|材料编码|物资编码/.test(h));
    const iQty = fh.findIndex(h => /实发数量|出库主数量|出库数量|数量/.test(h));
    const iDate = fh.findIndex(h => /日期/.test(h));
    const iName = fh.findIndex(h => /物料名称|存货名称|材料名称|物资名称/.test(h)) >= 0
      ? fh.findIndex(h => /物料名称|存货名称|材料名称|物资名称/.test(h))
      : fh.findIndex(h => /名称/.test(h) && !/仓库|部门|组织/.test(h));
    const iUnit = fh.findIndex(h => /^(主单位|主计量单位|计量单位|单位)$/.test(h)) >= 0
      ? fh.findIndex(h => /^(主单位|主计量单位|计量单位|单位)$/.test(h))
      : fh.findIndex(h => /单位/.test(h) && !/领用单位|组织/.test(h));
    if (iCode < 0 || iQty < 0) throw new Error('流水账未找到物料编码或数量列');

    const rawFlowEntries = [];
    for (let i = hdrIdx + 1; i < aoa.length; i++) {
      const r = aoa[i];
      const code = U.formatCode(r[iCode], true);
      const qty = U.parseNum(r[iQty]);
      if (!code || /合计|总计/.test(code) || Math.abs(qty) < 1e-9) continue;
      const wh = iWh >= 0 ? U.cleanStr(r[iWh]) : '';
      rawFlowEntries.push({
        key: `${wh}||${code}`,
        docNo: iDoc >= 0 ? U.cleanStr(r[iDoc]) : '',
        date: iDate >= 0 ? U.formatDate(r[iDate]) : '',
        wh,
        code,
        name: iName >= 0 ? U.cleanStr(r[iName]) : '',
        unit: iUnit >= 0 ? U.cleanStr(r[iUnit]) : '',
        qty,
        seq: i
      });
    }
    mergeIntoDailyFlowPool(rawFlowEntries);
    return applyRawFlowEntries(rawFlowEntries, file.name, '');
  }

  function applyRawFlowEntries(rawFlowEntriesInput, sourceLabel, forcedColTitle = '') {
    if (!state.savedSheetNames.length && !state.sheetNames.length) {
      U.toast('尚无留存底表，请先导入一次呆滞品底表', 'warn');
      return;
    }
    // 铁律：每次核扣都从「留存默认底表」干净克隆重算，可无限次重复筛选绝不扣重！
    if (state.savedSheetNames.length) {
      state.baseSheets = deepCloneSheets(state.savedBaseSheets);
      state.sheetNames = [...state.savedSheetNames];
    } else {
      state.savedBaseSheets = deepCloneSheets(state.baseSheets);
      state.savedSheetNames = [...state.sheetNames];
    }

    const autoNext = detectNextRoundTitle(state.savedBaseSheets);
    const colTitle = (forcedColTitle || '').trim() || (state.periodLabel || '').trim() || autoNext;
    state.periodLabel = colTitle;
    const flowByWhCode = new Map();
    let flowCount = 0;
    const rawFlowEntries = [];

    (rawFlowEntriesInput || []).forEach(e => {
      const code = U.formatCode(e.code, true);
      const qty = Number(e.qty || 0);
      if (!code || Math.abs(qty) < 1e-9) return;
      flowCount++;
      const wh = U.cleanStr(e.wh || '');
      const key = `${wh}||${code}`;
      flowByWhCode.set(key, (flowByWhCode.get(key) || 0) + qty);
      rawFlowEntries.push({
        key,
        date: e.date || '',
        wh,
        code,
        name: U.cleanStr(e.name || ''),
        unit: U.cleanStr(e.unit || ''),
        qty
      });
    });

    // 收集底表同编码的默认主单位（流水缺少单位时自动兜底补全）
    const baseUnitByCode = new Map();
    let matched = 0;
    const matchedFlowKeys = new Set();
    const amtColTitle = colTitle.includes('出库数量') ? colTitle.replace(/出库数量$/, '出库金额') : `${colTitle}金额`;
    state.sheetNames.forEach(sn => {
      if (sn.includes('消耗') || sn.includes('统计')) return;
      const sh = state.baseSheets[sn];
      const { codeCol, baseCol, histCols } = detectCols(sh.headers);
      const nameCol = sh.headers.findIndex(h => /物料名称|存货名称|物资名称/.test(h));
      const unitCol = sh.headers.findIndex(h => /主单位|单位/.test(h));
      sh.headers.push(colTitle, amtColTitle);
      const newColIdx = sh.headers.length - 2;
      const amtColIdx = sh.headers.length - 1;

      // 按编码分组，优先扣减前轮有活动记录的行，退库直接按负数冲减
      const groups = new Map();
      sh.rows.forEach((row, rIdx) => {
        while (row.length < sh.headers.length) row.push('');
        const rawCode = U.cleanStr(row[codeCol]);
        if (!rawCode || /合计|总计/.test(rawCode)) return;
        const code = U.formatCode(rawCode, true);
        row[codeCol] = code;
        if (!code) return;
        if (unitCol >= 0 && U.cleanStr(row[unitCol]) && !baseUnitByCode.has(code)) {
          baseUnitByCode.set(code, U.cleanStr(row[unitCol]));
        }
        if (!groups.has(code)) groups.set(code, []);
        groups.get(code).push(rIdx);
      });

      const cleanSn = sn.replace(/呆滞.*/, '').trim();
      groups.forEach((rIndices, code) => {
        // 匹配同仓库或无仓库标识的全局流水（避免 cleanSn 为空时跨仓误匹配）
        let delta = 0;
        for (const [k, v] of flowByWhCode.entries()) {
          const [fWh, fCode] = k.split('||');
          const whMatch = !fWh || sn.includes(fWh) || (cleanSn && fWh.includes(cleanSn));
          if (fCode === code && whMatch) {
            delta += v;
            matchedFlowKeys.add(k);
          }
        }
        if (Math.abs(delta) < 1e-9) return;
        matched++;

        // 排序：前轮有记录的行优先
        const sorted = [...rIndices].sort((a, b) => {
          const ha = getBacktrackedBase(sh.rows[a], baseCol, histCols).hasHistory ? 0 : 1;
          const hb = getBacktrackedBase(sh.rows[b], baseCol, histCols).hasHistory ? 0 : 1;
          return ha - hb;
        });

        let remainDelta = delta;
        for (const rIdx of sorted) {
          if (Math.abs(remainDelta) < 1e-9) break;
          const { qty: baseRem } = getBacktrackedBase(sh.rows[rIdx], baseCol, histCols);
          const rowName = nameCol >= 0 ? U.cleanStr(sh.rows[rIdx][nameCol]) : '';
          const pInfo = lookupPriceAndUnit(code, rowName);
          if (remainDelta > 0) {
            if (baseRem <= 0) continue;
            const take = Math.min(baseRem, remainDelta);
            const after = baseRem - take;
            sh.rows[rIdx][newColIdx] = after <= 1e-9 ? `出库${U.fmtNum(take)}，全部出库` : `出库${U.fmtNum(take)}，剩余${U.fmtNum(after)}`;
            sh.rows[rIdx][amtColIdx] = pInfo.price != null ? roundMoney(take * pInfo.price * AMOUNT_FACTOR).toFixed(2) : '';
            remainDelta -= take;
          } else {
            // 红字退库冲减：直接写出负数，不另写退库记录
            const refund = Math.abs(remainDelta);
            const after = baseRem + refund;
            sh.rows[rIdx][newColIdx] = `出库-${U.fmtNum(refund)}，剩余${U.fmtNum(after)}`;
            sh.rows[rIdx][amtColIdx] = pInfo.price != null ? roundMoney(-refund * pInfo.price * AMOUNT_FACTOR).toFixed(2) : '';
            remainDelta = 0;
          }
        }
      });
    });

    // 探测原「呆滞物资消耗量统计」表末尾最大序号与默认姓名（如图中 266 / 刘凯）
    let nextSeq = 1;
    let defaultPerson = '刘凯';
    const statSn = state.sheetNames.find(sn => sn.includes('消耗') || sn.includes('统计'));
    if (statSn && state.baseSheets[statSn]) {
      const statRows = state.baseSheets[statSn].rows || [];
      for (let i = statRows.length - 1; i >= 0; i--) {
        const seqNum = parseInt(U.cleanStr(statRows[i][0]), 10);
        if (!isNaN(seqNum) && seqNum >= nextSeq) {
          nextSeq = seqNum + 1;
          if (U.cleanStr(statRows[i][2])) defaultPerson = U.cleanStr(statRows[i][2]);
          break;
        }
      }
    }

    // 严格按标准 10 列格式生成消耗量统计（原 9 列末尾直接追加 1 列「金额」）：
    // 序号 | 日期 | 姓名 | 公司(固定HJF) | 物资编码 | 物资名称 | 单位 | 消耗数量(退库为负数) | 备注 | 金额
    const matchedRawEntries = rawFlowEntries.filter(e => matchedFlowKeys.has(e.key));
    const matchedFlows = matchedRawEntries.map(e => {
      const pInfo = lookupPriceAndUnit(e.code, e.name);
      return {
        date: e.date,
        wh: e.wh,
        code: e.code,
        name: e.name,
        unit: e.unit || pInfo.unit || baseUnitByCode.get(e.code) || '',
        baseUnit: baseUnitByCode.get(e.code) || '',
        qty: Math.round(e.qty * 1e6) / 1e6
      };
    });

    const consumeLog = matchedFlows.map(e => {
      const pInfo = lookupPriceAndUnit(e.code, e.name);
      const calcAmt = pInfo.price != null ? roundMoney(e.qty * pInfo.price * AMOUNT_FACTOR).toFixed(2) : '';
      return [
        nextSeq++,
        e.date,
        defaultPerson,
        getCompanyTag(),
        e.code,
        e.name,
        e.unit,
        e.qty,
        '',
        calcAmt
      ];
    });

    // 若底表存在「呆滞物资消耗量统计」，自动确保表头末尾带「金额」列，并顺延追加到该表末尾
    if (statSn && state.baseSheets[statSn] && consumeLog.length) {
      const shStat = state.baseSheets[statSn];
      if (!shStat.headers.some(h => h.includes('金额'))) {
        shStat.headers.push('金额');
      }
      shStat.rows.forEach(r => { while (r.length < shStat.headers.length) r.push(''); });
      consumeLog.forEach(r => {
        const padded = r.map(v => (v === null || v === undefined ? '' : String(v)));
        while (padded.length < shStat.headers.length) padded.push('');
        shStat.rows.push(padded);
      });
    }

    state.hasPendingRun = true;
    state.flowFileName = sourceLabel || '每日累计流水';
    state.flowCount = flowCount;
    state.matchedCount = matched;
    state.consumeLog = consumeLog;
    state.matchedFlows = matchedFlows;
    // 每日模式下若当前选定日期不在新流水日期里，自动切到全部日期（或单日自动锁定）
    const uniqDates = Array.from(new Set(matchedFlows.map(x => x.date).filter(Boolean))).sort().reverse();
    if (state.dailyDate && !uniqDates.includes(state.dailyDate)) {
      state.dailyDate = uniqDates.length === 1 ? uniqDates[0] : '';
    }
    persistState();
    U.toast(`核扣完成：流水 ${flowCount} 笔，命中呆滞品 ${matched} 项（明细 ${matchedFlows.length} 笔）`, 'success');
  }

  const CONSUME_HEADERS_10 = ['序号', '日期', '姓名', '公司', '物资编码', '物资名称', '单位', '消耗数量', '备注', '金额'];
  const DAILY_HEADERS_10 = ['序号', '日期', '仓库', '物资编码', '物资名称', '单位', '出库数量', '单价', '金额', '匹配方式'];
  const HIST_SUMMARY_HEADERS = ['轮次', '周期', '出库项次', '涉及编码', '出库数量', '仓库分布', '已配单价', '出库金额'];
  const HIST_DETAIL_HEADERS = ['轮次', '周期', '仓库', '物资编码', '物资名称', '单位', '出库数量', '单价', '金额', '单价来源', '原记录'];

  function renderModule(root) {
    const isDailyMode = state.viewMode === 'daily';
    const isHistoryMode = state.viewMode === 'history';
    const isWeeklyMode = !isDailyMode && !isHistoryMode;
    const isConsumeView = state.activeSheet === '__CONSUME__';
    const isKpsMode = companyMode === 'kps';
    const isBjlMode = companyMode === 'bjl';
    const isCkmMode = companyMode === 'ckm';
    const isOstVnMode = companyMode === 'ost_vnext';
    const isHjfMode = companyMode === 'hjf';
    const brand = getCompanyDisplay();
    if (typeof WB.setFormatScope === 'function') {
      WB.setFormatScope(
        isHjfMode ? '' : companyMode,
        `${brand} 呆滞品`
      );
    }
    const cur = isConsumeView
      ? { headers: CONSUME_HEADERS_10, rows: state.consumeLog }
      : state.baseSheets[state.activeSheet];
    const hasSavedBase = state.savedSheetNames.length > 0;
    const hasPrice = state.priceCount > 0;
    const dailyRpt = isHistoryMode ? null : buildDailyReport();
    const histRpt = isHistoryMode ? buildWeeklyHistoryReport() : null;
    const weeklyCycles = isWeeklyMode ? getAvailableWeeklyCycles() : [];
    const activeCycle = isWeeklyMode
      ? (weeklyCycles.find(c => c.key === state.selectedCycleKey) || weeklyCycles[0] || getCycleForDate(U.localTodayStr(), state.weekAnchor))
      : null;
    const fmtMoney = n => Number(n || 0).toLocaleString('zh-CN', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

    const isDeskB = isKpsMode || isBjlMode || isCkmMode;
    root.innerHTML = `
      <div class="panel">
        <div class="panel-title">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span>🧱 ${brand} 呆滞品出库统计</span>
            <div style="display:inline-flex;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f1f5f9;" title="切换开单岗位：A岗(HJF+OST) ｜ B岗(KPS+BJL+CKM)">
              <button type="button" id="s-desk-a" class="btn-sm" style="border:none;border-radius:0;padding:4px 9px;font-weight:700;${!isDeskB ? 'background:#1e293b;color:#fff;' : 'background:transparent;color:#475569;'}">A岗</button>
              <button type="button" id="s-desk-b" class="btn-sm" style="border:none;border-radius:0;padding:4px 9px;font-weight:700;${isDeskB ? 'background:#0f766e;color:#fff;' : 'background:transparent;color:#475569;'}">B岗</button>
            </div>
            <div style="display:inline-flex;align-items:center;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f8fafc;">
              ${!isDeskB ? `
                <button type="button" id="s-co-hjf" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isHjfMode ? 'background:#2563eb;color:#fff;' : 'background:transparent;color:#475569;'}">HJF</button>
                <button type="button" id="s-co-ost-vn" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isOstVnMode ? 'background:#d97706;color:#fff;' : 'background:transparent;color:#475569;'}" title="A岗 · OST(新) 呆滞品">OST(新)</button>
              ` : `
                <button type="button" id="s-co-kps" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isKpsMode ? 'background:#0f766e;color:#fff;' : 'background:transparent;color:#475569;'}" title="B岗 · KPS 呆滞品">KPS</button>
                <button type="button" id="s-co-bjl" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isBjlMode ? 'background:#7c3aed;color:#fff;' : 'background:transparent;color:#475569;'}" title="B岗 · BJL 呆滞品">BJL</button>
                <button type="button" id="s-co-ckm" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isCkmMode ? 'background:#db2777;color:#fff;' : 'background:transparent;color:#475569;'}" title="B岗 · CKM 呆滞品">CKM</button>
              `}
            </div>
            <div style="display:inline-flex;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f8fafc;">
              <button type="button" id="s-mode-daily" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isDailyMode ? 'background:#2563eb;color:#fff;' : 'background:transparent;color:#475569;'}" title="按天查看呆滞品出库物资、数量与金额">📅 每日</button>
              <button type="button" id="s-mode-weekly" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isWeeklyMode ? 'background:#0f766e;color:#fff;' : 'background:transparent;color:#475569;'}" title="每周顺延轮次核扣底表与原表无损导出">📦 每周</button>
              <button type="button" id="s-mode-history" class="btn-sm" style="border:none;border-radius:0;padding:4px 11px;font-weight:700;${isHistoryMode ? 'background:#7c3aed;color:#fff;' : 'background:transparent;color:#475569;'}" title="查看历周呆滞品出库物资项次数、数量与原金额">📊 历周汇总</button>
            </div>
          </div>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <span class="pill ${hasSavedBase ? 'pill-green' : 'pill-orange'}">
              底表：${hasSavedBase ? `${U.escHtml(state.savedBaseLabel || '已留存')}` : '未留存'}
            </span>
            <span class="pill ${hasPrice ? 'pill-green' : 'pill-orange'}">
              单价表：${hasPrice ? `${state.priceCount} 项` : '未导入'}
            </span>
            <span class="pill pill-blue">${state.hasPendingRun ? `${U.escHtml(state.flowFileName)}` : (hasSavedBase ? '就绪' : '待导入底表')}</span>
          </div>
        </div>
        ${isDailyMode ? `
          <div class="kpi-grid">
            <div class="kpi-card blue"><div class="kpi-label">命中明细笔数</div><div class="kpi-val">${dailyRpt.rows.length}</div></div>
            <div class="kpi-card green"><div class="kpi-label">出库总数量</div><div class="kpi-val">${U.fmtNum(dailyRpt.totalQty)}</div></div>
            <div class="kpi-card"><div class="kpi-label">已匹配单价</div><div class="kpi-val">${dailyRpt.pricedCnt}/${dailyRpt.rows.length}</div></div>
            <div class="kpi-card orange"><div class="kpi-label">出库总金额</div><div class="kpi-val">${fmtMoney(dailyRpt.totalCalcAmt)}</div></div>
          </div>
        ` : isHistoryMode ? `
          <div class="kpi-grid">
            <div class="kpi-card blue"><div class="kpi-label">统计周数</div><div class="kpi-val">${histRpt.weeks.length}</div></div>
            <div class="kpi-card green"><div class="kpi-label">累计出库项次</div><div class="kpi-val">${histRpt.totalItems}</div></div>
            <div class="kpi-card"><div class="kpi-label">累计出库数量</div><div class="kpi-val">${U.fmtNum(histRpt.totalQty)}</div></div>
            <div class="kpi-card orange"><div class="kpi-label">累计出库金额</div><div class="kpi-val">${fmtMoney(histRpt.totalAmt)}</div></div>
          </div>
        ` : `
          <div class="kpi-grid">
            <div class="kpi-card blue"><div class="kpi-label">当前表行数</div><div class="kpi-val">${cur ? cur.rows.length : 0}</div></div>
            <div class="kpi-card"><div class="kpi-label">导入流水</div><div class="kpi-val">${state.flowCount}</div></div>
            <div class="kpi-card green"><div class="kpi-label">命中核扣</div><div class="kpi-val">${state.matchedCount}</div></div>
            <div class="kpi-card orange"><div class="kpi-label">出库总金额</div><div class="kpi-val">${fmtMoney(dailyRpt.totalCalcAmt)}</div></div>
          </div>
        `}
        <div class="toolbar" style="margin-bottom:0;">
          ${!hasSavedBase ? `<button class="btn btn-primary" id="s-up-base" title="导入初始呆滞品底表 (.xlsx)">📂 导入底表</button>` : ''}
          ${isWeeklyMode ? `
            <select id="s-week-cycle" title="固定每周循环：周五至下周四" style="max-width:230px;">
              ${weeklyCycles.map(c => `<option value="${U.escHtml(c.key)}" ${c.key === activeCycle.key ? 'selected' : ''}>${U.escHtml(c.shortLabel)} · ${c.count}笔</option>`).join('')}
            </select>
            ${activeCycle.count > 0 ? `<button class="btn btn-primary" id="s-run-week-cycle" title="用本周期累计流水一键核扣">⚡ 本周核扣</button>` : ''}
            <input type="text" id="s-period" value="${U.escHtml(state.periodLabel || activeCycle.colTitle)}" placeholder="轮次名称" style="width:140px;" />
          ` : ''}
          <button class="btn ${hasSavedBase && !isHistoryMode ? 'btn-primary' : ''}" id="s-up-flow" title="导入材料出库单">📥 导入出库单</button>
          <input type="file" id="s-in-flow" accept=".xlsx,.xls,.csv" class="hidden-input" />
          <button class="btn" id="s-up-price" style="background:#fefce8;color:#854d0e;border-color:#fde047;font-weight:700;" title="导入结存单价表">💰 ${hasPrice ? '更新单价表' : '导入单价表'}</button>
          <input type="file" id="s-in-price" accept=".xlsx,.xls,.csv" class="hidden-input" />
          ${isDailyMode ? `
            <select id="s-daily-date" title="按自然日筛选呆滞品出库">
              <option value="">全部日期 (${state.matchedFlows.length}笔)</option>
              ${dailyRpt.availDates.map(d => `<option value="${d}" ${d === dailyRpt.targetDate ? 'selected' : ''}>${d}</option>`).join('')}
            </select>
            <input type="text" id="s-daily-q" value="${U.escHtml(state.dailyQuery)}" placeholder="🔍 搜编码/名称/仓库..." style="width:165px;" />
          ` : isHistoryMode ? `
            <select id="s-hist-wh" title="按仓库筛选历周统计">
              <option value="">全部仓库 (${histRpt.availWhs.length})</option>
              ${histRpt.availWhs.map(w => `<option value="${U.escHtml(w)}" ${w === state.historyWh ? 'selected' : ''}>${U.escHtml(w)}</option>`).join('')}
            </select>
            <input type="text" id="s-hist-q" value="${U.escHtml(state.historyQuery)}" placeholder="🔍 搜轮次/编码/名称..." style="width:165px;" />
          ` : ''}
          <span style="flex:1"></span>
          ${isDailyMode ? `
            <button class="btn" id="s-copy-daily" ${!dailyRpt.rows.length ? 'disabled' : ''} title="复制当前每日呆滞品出库与金额明细">📋 复制明细</button>
            <button class="btn btn-success" id="s-exp-daily" ${!dailyRpt.rows.length ? 'disabled' : ''} title="导出每日呆滞品出库与金额对比 (.xlsx)">💾 导出每日</button>
          ` : isHistoryMode ? `
            <button class="btn" id="s-copy-hist-sum" ${!histRpt.weeks.length ? 'disabled' : ''} title="复制每周出库项次与金额汇总">📋 复制汇总</button>
            <button class="btn" id="s-copy-hist-dtl" ${!histRpt.detailRows.length ? 'disabled' : ''} title="复制当前历周出库明细">📋 复制明细</button>
            <button class="btn btn-success" id="s-exp-hist" ${!histRpt.weeks.length ? 'disabled' : ''} title="导出历周出库汇总与明细 (.xlsx)">💾 导出历周</button>
          ` : `
            <button class="btn" id="s-copy-consume" ${!state.consumeLog.length ? 'disabled' : ''} title="复制本期消耗量统计">📋 复制消耗量</button>
            <button class="btn btn-success" id="s-exp" ${!state.sheetNames.length ? 'disabled' : ''} title="导出呆滞品核扣总表 (.xlsx)">💾 导出</button>
          `}
          <button class="btn" id="s-tools-btn" title="更换底表、还原底表与清空设置">⚙️ 更多</button>
        </div>
        <div id="s-tools-vault" style="display:none;">
          ${hasSavedBase ? `<button class="btn" id="s-up-base">📂 更换呆滞品底表 (.xlsx)</button>` : ''}
          <input type="file" id="s-in-base" accept=".xlsx,.xls" class="hidden-input" />
          ${state.hasPendingRun ? `<button class="btn btn-warning" id="s-reset-base">↩️ 还原到留存底表</button>` : ''}
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:#0369a1;cursor:pointer;padding:6px 10px;background:#f0f9ff;border:1px solid #bae6fd;border-radius:8px;">
            <input type="checkbox" id="s-autosave-exp" ${state.autoSaveOnExport ? 'checked' : ''} />
            导出后自动更新默认底表
          </label>
          ${hasPrice ? `<button class="btn btn-danger" id="s-clear-price">🗑️ 清空单价表 (${U.escHtml(state.priceFileName || state.priceCount + '项')})</button>` : ''}
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 10px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;font-size:12px;">
            <span style="font-weight:700;color:#334155;">📅 周循环锚点(周五~下周四)：</span>
            <span>第</span>
            <input type="number" id="s-anc-round" min="1" max="999" value="${Number((state.weekAnchor && state.weekAnchor.roundNo) || 16)}" style="width:62px;padding:3px 6px;" />
            <span>次起</span>
            <input type="date" id="s-anc-start" value="${U.escHtml((state.weekAnchor && state.weekAnchor.startDate) || '2026-12-25')}" style="padding:3px 6px;" />
            <button type="button" class="btn-sm" id="s-anc-save">保存</button>
          </div>
          ${(state.dailyFlowPool && state.dailyFlowPool.length) ? `<button class="btn btn-danger" id="s-clear-pool">🗑️ 清空每日流水池 (${state.dailyFlowPool.length}笔)</button>` : ''}
          ${hasSavedBase ? `<button class="btn btn-danger" id="s-clear-base">🗑️ 清空留存底表</button>` : ''}
        </div>
      </div>

      ${isDailyMode ? `
        <div class="panel">
          <div class="panel-title">
            <span>📅 ${brand} 每日呆滞品出库与金额对比${dailyRpt.targetDate ? ` · ${dailyRpt.targetDate}` : ' · 全部日期'}</span>
            <span style="font-size:12px;color:#475569;">
              金额合计：<b style="color:#b45309;">${fmtMoney(dailyRpt.totalRawAmt)}</b>
            </span>
          </div>
          <div id="s-table-box"></div>
        </div>
      ` : isHistoryMode ? `
        <div class="panel">
          <div class="panel-title">
            <span>📊 ${brand} 每周出库项次与金额汇总</span>
            <span style="font-size:12px;color:#475569;">
              共 <b>${histRpt.weeks.length}</b> 周 · <b style="color:#0f766e;">${histRpt.totalItems}</b> 项次 · 金额 <b style="color:#b45309;">${fmtMoney(histRpt.totalAmt)}</b>
            </span>
          </div>
          <div id="s-hist-sum-box"></div>
        </div>
        ${histRpt.weeks.length ? `
          <div class="panel">
            <div class="panel-title">
              <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
                <span>📋 出库明细</span>
                <select id="s-hist-round" style="padding:3px 8px;font-size:12.5px;">
                  <option value="">全部周次 (${histRpt.allDetails.length}项)</option>
                  ${histRpt.weeks.map(w => `<option value="${w.roundNo}" ${String(w.roundNo) === histRpt.selectedRoundNo ? 'selected' : ''}>${U.escHtml(w.label)} ${U.escHtml(w.dateRange)} · ${w.itemCount}项 · ${fmtMoney(w.totalAmt)}</option>`).join('')}
                </select>
              </div>
              <span style="font-size:12px;color:#475569;">
                当前 <b>${histRpt.detailRows.length}</b> 项
              </span>
            </div>
            <div id="s-table-box"></div>
          </div>
        ` : ''}
      ` : `
        <div class="panel">
          <div class="toolbar">
            ${state.sheetNames.map(sn => `<button class="btn ${sn === state.activeSheet ? 'btn-primary' : ''}" data-sn="${U.escHtml(sn)}">${U.escHtml(sn)}</button>`).join('')}
            ${state.consumeLog.length ? `<button class="btn ${isConsumeView ? 'btn-primary' : ''}" data-sn="__CONSUME__" title="本期消耗量统计">📊 消耗 (${state.consumeLog.length})</button>` : ''}
          </div>
          <div id="s-table-box"></div>
        </div>
      `}
    `;

    U.wireToolsTrigger(root, '#s-tools-btn', '#s-tools-vault', `${brand} 呆滞品 · 工具箱`, '');
    const switchStagnantCompany = async (nextMode) => {
      if (companyMode === nextMode) return;
      companyMode = nextMode;
      try { localStorage.setItem(COMPANY_MODE_KEY, companyMode); } catch (_) {}
      await hydrateState();
      renderModule(root);
      U.toast(`已切换至 ${getCompanyDisplay()} 呆滞品核扣`, 'info');
    };
    const btnDeskA = root.querySelector('#s-desk-a');
    const btnDeskB = root.querySelector('#s-desk-b');
    if (btnDeskA) btnDeskA.onclick = () => switchStagnantCompany('hjf');
    if (btnDeskB) btnDeskB.onclick = () => switchStagnantCompany('kps');
    const btnCoHjf = root.querySelector('#s-co-hjf');
    const btnCoOstVn = root.querySelector('#s-co-ost-vn');
    const btnCoKps = root.querySelector('#s-co-kps');
    const btnCoBjl = root.querySelector('#s-co-bjl');
    const btnCoCkm = root.querySelector('#s-co-ckm');
    if (btnCoHjf) btnCoHjf.onclick = () => switchStagnantCompany('hjf');
    if (btnCoOstVn) btnCoOstVn.onclick = () => switchStagnantCompany('ost_vnext');
    if (btnCoKps) btnCoKps.onclick = () => switchStagnantCompany('kps');
    if (btnCoBjl) btnCoBjl.onclick = () => switchStagnantCompany('bjl');
    if (btnCoCkm) btnCoCkm.onclick = () => switchStagnantCompany('ckm');

    root.querySelector('#s-mode-daily').onclick = () => { state.viewMode = 'daily'; state.page = 1; persistState(); renderModule(root); };
    root.querySelector('#s-mode-weekly').onclick = () => { state.viewMode = 'weekly'; state.page = 1; persistState(); renderModule(root); };
    root.querySelector('#s-mode-history').onclick = () => { state.viewMode = 'history'; state.page = 1; persistState(); renderModule(root); };

    const periodInp = root.querySelector('#s-period');
    if (periodInp) periodInp.oninput = e => { state.periodLabel = e.target.value; };
    const selCycle = root.querySelector('#s-week-cycle');
    if (selCycle) {
      selCycle.onchange = e => {
        state.selectedCycleKey = e.target.value;
        const chosen = weeklyCycles.find(c => c.key === state.selectedCycleKey);
        if (chosen) state.periodLabel = chosen.colTitle;
        persistState();
        renderModule(root);
      };
    }
    const btnRunWeek = root.querySelector('#s-run-week-cycle');
    if (btnRunWeek) {
      btnRunWeek.onclick = () => {
        try {
          const slice = (state.dailyFlowPool || []).filter(x => x.date && x.date >= activeCycle.start && x.date <= activeCycle.end);
          if (!slice.length) return U.toast(`周期 ${activeCycle.start} ~ ${activeCycle.end} 内暂无累计流水`, 'warn');
          applyRawFlowEntries(slice, `${activeCycle.shortLabel} 累计流水`, activeCycle.colTitle);
          renderModule(root);
        } catch (err) {
          U.toast('周循环核扣失败：' + err.message, 'error');
        }
      };
    }
    const btnAncSave = root.querySelector('#s-anc-save');
    if (btnAncSave) {
      btnAncSave.onclick = () => {
        const rn = parseInt(root.querySelector('#s-anc-round')?.value || '16', 10);
        const sd = U.cleanStr(root.querySelector('#s-anc-start')?.value || '2026-12-25');
        if (!(rn > 0) || !/^\d{4}-\d{2}-\d{2}$/.test(sd)) return U.toast('请输入有效轮次号与起始周五日期', 'warn');
        state.weekAnchor = { roundNo: rn, startDate: sd };
        const curC = getCycleForDate(U.localTodayStr(), state.weekAnchor);
        state.selectedCycleKey = curC.key;
        state.periodLabel = curC.colTitle;
        persistState();
        renderModule(root);
        U.toast(`已更新周循环锚点：第${toChineseNum(rn)}次起于 ${sd}（当前：${curC.shortLabel}）`, 'success');
      };
    }
    const btnClearPool = root.querySelector('#s-clear-pool');
    if (btnClearPool) {
      btnClearPool.onclick = () => {
        if (state.dailyFlowPool && state.dailyFlowPool.length && WB.Trash) {
          WB.Trash.push({
            modId: 'mod_stagnant', modLabel: '呆滞品核扣', company: getCompanyDisplay(),
            category: 'stag_pool',
            title: `清空 ${getCompanyDisplay()} 呆滞品每日流水池（${state.dailyFlowPool.length} 笔）`,
            summary: state.dailyFlowPool.slice(0, 4).map(x => `${x.date || ''} ${x.name || x.code || ''}`).join('、'),
            count: state.dailyFlowPool.length,
            restoreAction: 'stag_pool',
            locateHint: { companyMode },
            payload: { companyMode, items: state.dailyFlowPool }
          });
        }
        state.dailyFlowPool = [];
        persistState();
        renderModule(root);
        U.toast('已清空每日流水累计池', 'info');
      };
    }
    root.querySelector('#s-autosave-exp').onchange = e => {
      state.autoSaveOnExport = e.target.checked;
      persistState();
    };
    const btnReset = root.querySelector('#s-reset-base');
    if (btnReset) {
      btnReset.onclick = () => {
        resetToSavedBase();
        state.matchedFlows = [];
        state.dailyDate = '';
        persistState();
        renderModule(root);
        U.toast('已还原到上次留存的默认底表', 'info');
      };
    }
    const btnClearPrice = root.querySelector('#s-clear-price');
    if (btnClearPrice) {
      btnClearPrice.onclick = () => {
        if (state.priceCount && WB.Trash) {
          WB.Trash.push({
            modId: 'mod_stagnant', modLabel: '呆滞品核扣', company: getCompanyDisplay(),
            category: 'stag_price',
            title: `清空 ${getCompanyDisplay()} 呆滞品单价表（${state.priceCount} 项）`,
            summary: state.priceFileName || `${state.priceCount} 条单价映射`,
            count: state.priceCount,
            restoreAction: 'stag_price',
            locateHint: { companyMode },
            payload: { companyMode, priceByCode: state.priceByCode, priceByName: state.priceByName, priceFileName: state.priceFileName, priceCount: state.priceCount }
          });
        }
        state.priceByCode = {};
        state.priceByName = {};
        state.priceFileName = '';
        state.priceCount = 0;
        persistState();
        renderModule(root);
        U.toast('已清空单价表缓存', 'info');
      };
    }
    const btnClear = root.querySelector('#s-clear-base');
    if (btnClear) {
      btnClear.onclick = () => {
        if ((state.savedSheetNames.length || state.sheetNames.length) && WB.Trash) {
          WB.Trash.push({
            modId: 'mod_stagnant', modLabel: '呆滞品核扣', company: getCompanyDisplay(),
            category: 'stag_base',
            title: `清空 ${getCompanyDisplay()} 呆滞品留存底表`,
            summary: state.savedBaseLabel || state.flowFileName || '呆滞品底表',
            count: Math.max(1, state.savedSheetNames.length || state.sheetNames.length),
            restoreAction: 'stag_base',
            locateHint: { companyMode },
            payload: {
              companyMode,
              savedBaseSheets: state.savedBaseSheets,
              savedSheetNames: state.savedSheetNames,
              savedBaseLabel: state.savedBaseLabel,
              baseSheets: state.baseSheets,
              sheetNames: state.sheetNames,
              activeSheet: state.activeSheet,
              periodLabel: state.periodLabel
            }
          });
        }
        clearSavedBase();
        state.matchedFlows = [];
        state.dailyDate = '';
        persistState();
        renderModule(root);
        U.toast('已清空留存底表，请重新拖入干净底表', 'info');
      };
    }

    const inBase = root.querySelector('#s-in-base');
    const btnUpBase = root.querySelector('#s-up-base');
    if (btnUpBase && inBase) btnUpBase.onclick = () => inBase.click();
    if (inBase) inBase.onchange = async e => { if (e.target.files[0]) { await loadBaseFile(e.target.files[0]); state.matchedFlows = []; state.dailyDate = ''; persistState(); renderModule(root); } e.target.value = ''; };

    const inFlow = root.querySelector('#s-in-flow');
    root.querySelector('#s-up-flow').onclick = () => inFlow.click();
    inFlow.onchange = async e => {
      if (e.target.files[0]) {
        try { await applyFlowFile(e.target.files[0]); renderModule(root); }
        catch (err) { U.toast('核扣异常：' + err.message, 'error'); }
      }
      e.target.value = '';
    };

    const inPrice = root.querySelector('#s-in-price');
    root.querySelector('#s-up-price').onclick = () => inPrice.click();
    inPrice.onchange = async e => {
      if (e.target.files[0]) {
        try { await loadPriceFile(e.target.files[0]); renderModule(root); }
        catch (err) { U.toast('单价表解析失败：' + err.message, 'error'); }
      }
      e.target.value = '';
    };

    if (isHistoryMode) {
      const selWh = root.querySelector('#s-hist-wh');
      if (selWh) selWh.onchange = e => { state.historyWh = e.target.value; state.page = 1; renderModule(root); };
      const qHist = root.querySelector('#s-hist-q');
      if (qHist) {
        qHist.oninput = e => {
          state.historyQuery = e.target.value;
          state.page = 1;
          renderModule(root);
          const nextQ = root.querySelector('#s-hist-q');
          if (nextQ) { nextQ.focus(); nextQ.setSelectionRange(nextQ.value.length, nextQ.value.length); }
        };
      }
      const selRound = root.querySelector('#s-hist-round');
      if (selRound) selRound.onchange = e => { state.historyRoundNo = e.target.value; state.page = 1; renderModule(root); };

      const btnCopySum = root.querySelector('#s-copy-hist-sum');
      if (btnCopySum) {
        btnCopySum.onclick = async () => {
          const out = [
            ...histRpt.summaryRows,
            ['合计', `共${histRpt.weeks.length}周`, histRpt.totalItems, histRpt.totalSkuCount, histRpt.totalQty, '', `${histRpt.totalPriced}/${histRpt.totalItems}`, histRpt.totalAmt.toFixed(2)]
          ];
          const ok = await U.copyAsTSV(HIST_SUMMARY_HEADERS, out, true);
          U.toast(ok ? `已复制 ${histRpt.weeks.length} 周出库汇总（累计 ${histRpt.totalItems} 项次 / ${fmtMoney(histRpt.totalAmt)}）` : '复制失败', ok ? 'success' : 'error');
        };
      }
      const btnCopyDtl = root.querySelector('#s-copy-hist-dtl');
      if (btnCopyDtl) {
        btnCopyDtl.onclick = async () => {
          const ok = await U.copyAsTSV(HIST_DETAIL_HEADERS, histRpt.detailRows, true);
          U.toast(ok ? `已复制 ${histRpt.detailRows.length} 行历周出库明细` : '复制失败', ok ? 'success' : 'error');
        };
      }
      const btnExpHist = root.querySelector('#s-exp-hist');
      if (btnExpHist) {
        btnExpHist.onclick = () => {
          const sumOut = [
            ...histRpt.summaryRows,
            ['合计', `共${histRpt.weeks.length}周`, histRpt.totalItems, histRpt.totalSkuCount, histRpt.totalQty, '', `${histRpt.totalPriced}/${histRpt.totalItems}`, histRpt.totalAmt.toFixed(2)]
          ];
          const outName = `${brand}_呆滞品历周出库汇总.xlsx`;
          U.exportWorkbook([
            {
              name: '每周出库汇总',
              headers: HIST_SUMMARY_HEADERS,
              rows: sumOut,
              textCols: [0, 1, 5, 6],
              numCols: [2, 3, 4, 7],
              colWidths: [10, 14, 11, 11, 12, 28, 12, 16]
            },
            {
              name: '每周出库明细',
              headers: HIST_DETAIL_HEADERS,
              rows: histRpt.detailRows,
              textCols: [0, 1, 3, 10],
              numCols: [6, 7, 8],
              colWidths: [10, 14, 14, 16, 28, 8, 12, 14, 16, 14, 22]
            }
          ], outName);
          U.toast(`✅ 已导出 ${outName}（${histRpt.weeks.length} 周 / ${histRpt.totalItems} 项次 / ${fmtMoney(histRpt.totalAmt)}）`, 'success');
        };
      }

      const sumBox = root.querySelector('#s-hist-sum-box');
      if (sumBox) {
        if (!histRpt.weeks.length) {
          sumBox.innerHTML = `<div class="empty-cell">暂无数据</div>`;
        } else {
          sumBox.innerHTML = `
            <div class="table-wrap" style="max-height:380px;overflow:auto;">
              <table>
                <thead>
                  <tr>
                    <th>轮次</th>
                    <th>周期</th>
                    <th style="text-align:right;">出库项次</th>
                    <th style="text-align:right;">涉及编码</th>
                    <th style="text-align:right;">出库数量</th>
                    <th>仓库分布</th>
                    <th style="text-align:center;">已配单价</th>
                    <th style="text-align:right;">出库金额</th>
                    <th style="text-align:center;">明细</th>
                  </tr>
                </thead>
                <tbody>
                  ${histRpt.weeks.map(w => {
                    const isSel = String(w.roundNo) === histRpt.selectedRoundNo;
                    const itemPct = histRpt.maxItems > 0 ? Math.min(100, Math.round((w.itemCount / histRpt.maxItems) * 100)) : 0;
                    const amtPct = histRpt.maxAmt > 0 ? Math.min(100, Math.round((Math.abs(w.totalAmt) / histRpt.maxAmt) * 100)) : 0;
                    const unpriced = w.itemCount > 0 && w.pricedCount < w.itemCount;
                    return `
                      <tr data-hround="${w.roundNo}" style="cursor:pointer;${isSel ? 'background:#eff6ff;font-weight:700;' : ''}">
                        <td style="font-weight:700;color:#1e293b;white-space:nowrap;">${U.escHtml(w.label)}</td>
                        <td style="color:#475569;white-space:nowrap;">${U.escHtml(w.dateRange || '-')}</td>
                        <td style="text-align:right;white-space:nowrap;">
                          <div style="display:inline-flex;align-items:center;gap:6px;justify-content:flex-end;">
                            <span style="display:inline-block;width:44px;height:6px;background:#e2e8f0;border-radius:999px;overflow:hidden;"><span style="display:block;height:100%;width:${itemPct}%;background:#0f766e;"></span></span>
                            <b style="color:#0f766e;">${w.itemCount}</b>
                          </div>
                        </td>
                        <td style="text-align:right;color:#334155;">${w.skuCount}</td>
                        <td style="text-align:right;color:#334155;">${U.fmtNum(w.totalQty)}</td>
                        <td style="color:#475569;font-size:12px;">${U.escHtml(w.whBreakdown)}</td>
                        <td style="text-align:center;white-space:nowrap;${unpriced ? 'color:#b45309;font-weight:700;' : 'color:#047857;'}">${w.pricedCount}/${w.itemCount}</td>
                        <td style="text-align:right;white-space:nowrap;">
                          <div style="display:inline-flex;align-items:center;gap:6px;justify-content:flex-end;">
                            <span style="display:inline-block;width:54px;height:6px;background:#fef3c7;border-radius:999px;overflow:hidden;"><span style="display:block;height:100%;width:${amtPct}%;background:#d97706;"></span></span>
                            <b style="color:${w.totalAmt < 0 ? '#dc2626' : '#b45309'};">${fmtMoney(w.totalAmt)}</b>
                          </div>
                        </td>
                        <td style="text-align:center;white-space:nowrap;">
                          <button type="button" class="btn-sm" data-hpick="${w.roundNo}" style="${isSel ? 'background:#2563eb;color:#fff;border-color:#2563eb;' : ''}">${isSel ? '已选' : '查看'}</button>
                        </td>
                      </tr>
                    `;
                  }).join('')}
                </tbody>
                <tfoot>
                  <tr style="background:#f8fafc;font-weight:800;border-top:2px solid #cbd5e1;">
                    <td>合计</td>
                    <td>${histRpt.weeks.length} 周</td>
                    <td style="text-align:right;color:#0f766e;">${histRpt.totalItems}</td>
                    <td style="text-align:right;">${histRpt.totalSkuCount}</td>
                    <td style="text-align:right;">${U.fmtNum(histRpt.totalQty)}</td>
                    <td></td>
                    <td style="text-align:center;">${histRpt.totalPriced}/${histRpt.totalItems}</td>
                    <td style="text-align:right;color:#b45309;">${fmtMoney(histRpt.totalAmt)}</td>
                    <td style="text-align:center;">${histRpt.selectedRoundNo ? `<button type="button" class="btn-sm" id="s-hist-all-btn">全部</button>` : ''}</td>
                  </tr>
                </tfoot>
              </table>
            </div>
          `;
          sumBox.querySelectorAll('tr[data-hround]').forEach(tr => {
            tr.onclick = () => {
              const rn = tr.getAttribute('data-hround') || '';
              state.historyRoundNo = (String(state.historyRoundNo) === rn) ? '' : rn;
              state.page = 1;
              renderModule(root);
            };
          });
          const btnAll = sumBox.querySelector('#s-hist-all-btn');
          if (btnAll) {
            btnAll.onclick = e => {
              e.stopPropagation();
              state.historyRoundNo = '';
              state.page = 1;
              renderModule(root);
            };
          }
        }
      }

      const dtlBox = root.querySelector('#s-table-box');
      if (dtlBox) {
        if (histRpt.detailRows.length) {
          U.renderPagedTable(dtlBox, {
            headers: HIST_DETAIL_HEADERS,
            rows: histRpt.detailRows,
            page: state.page,
            pageSize: 100,
            rowClassFn: r => {
              if (Number(r[6]) < 0) return 'row-err';
              if (String(r[9] || '').includes('未匹配')) return 'row-warn';
              return '';
            },
            onPageChange: pg => { state.page = pg; renderModule(root); }
          });
        } else {
          dtlBox.innerHTML = `<div class="empty-cell">暂无数据</div>`;
        }
      }
      return;
    }

    if (isDailyMode) {
      const selDate = root.querySelector('#s-daily-date');
      if (selDate) selDate.onchange = e => { state.dailyDate = e.target.value; state.page = 1; persistState(); renderModule(root); };
      const qInp = root.querySelector('#s-daily-q');
      if (qInp) {
        qInp.oninput = e => {
          state.dailyQuery = e.target.value;
          state.page = 1;
          renderModule(root);
          const nextQ = root.querySelector('#s-daily-q');
          if (nextQ) { nextQ.focus(); nextQ.setSelectionRange(nextQ.value.length, nextQ.value.length); }
        };
      }
      const btnCopyDaily = root.querySelector('#s-copy-daily');
      if (btnCopyDaily) {
        btnCopyDaily.onclick = async () => {
          const rpt = buildDailyReport();
          const ok = await U.copyAsTSV(DAILY_HEADERS_10, rpt.rows, true);
          U.toast(ok ? `已复制 ${rpt.rows.length} 行每日呆滞品明细（金额合计 ${rpt.totalRawAmt.toFixed(2)}）` : '复制失败', ok ? 'success' : 'error');
        };
      }
      const btnExpDaily = root.querySelector('#s-exp-daily');
      if (btnExpDaily) {
        btnExpDaily.onclick = () => {
          const rpt = buildDailyReport();
          const tag = rpt.targetDate || '全部日期';
          const outRows = [
            ...rpt.rows,
            ['合计', tag, '', '', `共 ${rpt.rows.length} 笔（已匹配单价 ${rpt.pricedCnt} 笔）`, '', rpt.totalQty, '', rpt.totalRawAmt.toFixed(2), '']
          ];
          U.exportWorkbook([{
            name: `呆滞品出库_${tag}`,
            headers: DAILY_HEADERS_10,
            rows: outRows,
            textCols: [1, 3],
            numCols: [0, 6, 7, 8],
            colWidths: [8, 12, 12, 16, 26, 8, 12, 14, 16, 14]
          }], `呆滞品每日出库金额_${tag}.xlsx`);
          U.toast(`✅ 已导出 呆滞品每日出库金额_${tag}.xlsx（总金额 ${rpt.totalRawAmt.toFixed(2)}）`, 'success');
        };
      }

      if (dailyRpt.rows.length) {
        U.renderPagedTable(root.querySelector('#s-table-box'), {
          headers: DAILY_HEADERS_10,
          rows: dailyRpt.rows,
          page: state.page,
          pageSize: 100,
          rowClassFn: r => {
            if (Number(r[6]) < 0) return 'row-err';
            if (String(r[9] || '').includes('未匹配')) return 'row-warn';
            return '';
          },
          onPageChange: pg => { state.page = pg; renderModule(root); }
        });
      } else {
        root.querySelector('#s-table-box').innerHTML = `<div class="empty-cell">暂无数据</div>`;
      }
      return;
    }

    root.querySelectorAll('button[data-sn]').forEach(btn => {
      btn.onclick = () => { state.activeSheet = btn.dataset.sn; state.page = 1; renderModule(root); };
    });

    root.querySelector('#s-copy-consume').onclick = async () => {
      const ok = await U.copyAsTSV(CONSUME_HEADERS_10, state.consumeLog, false);
      U.toast(ok ? `已复制 ${state.consumeLog.length} 行 10 列消耗量（含单位、固定HJF、退库负数、金额）` : '复制失败', ok ? 'success' : 'error');
    };

    root.querySelector('#s-exp').onclick = async () => {
      const tag = state.periodLabel.trim() || detectNextRoundTitle(state.savedBaseSheets);
      const outName = `呆滞品核扣结果_${tag}.xlsx`;
      let exportedInPlace = false;
      let nextRawBuf = null;

      // 优先原表 100% 无损回填：直接加载原呆滞品底表 .xlsx，仅顺延追加本轮新列（含金额列）与新消耗行（末尾带金额列），所有字体统一强制为黑色（FF000000），杜绝从上一行继承蓝色字体
      const forceBlackFont = cell => {
        const baseFont = (cell.font && typeof cell.font === 'object') ? { ...cell.font } : {};
        baseFont.color = { argb: 'FF000000' };
        cell.font = baseFont;
      };
      if (window.ExcelJS && rawBaseXlsxBuf && state.sheetNames.length) {
        try {
          const wb = new window.ExcelJS.Workbook();
          await wb.xlsx.load(rawBaseXlsxBuf.slice(0));
          for (const sn of state.sheetNames) {
            const ws = wb.getWorksheet(sn);
            const sh = state.baseSheets[sn];
            if (!ws || !sh) continue;
            if (sn.includes('消耗') || sn.includes('统计')) {
              const origCols = rawBaseColCounts[sn] || sh.headers.length;
              // 若原消耗统计表未带「金额」列，补齐表头样式与列宽
              for (let cIdx = origCols; cIdx < sh.headers.length; cIdx++) {
                const col1 = cIdx + 1;
                const hdrRow = ws.getRow(1);
                const hdrCell = hdrRow.getCell(col1);
                hdrCell.value = sh.headers[cIdx];
                if (col1 > 1) {
                  const prevHdr = hdrRow.getCell(col1 - 1);
                  if (prevHdr.style) hdrCell.style = JSON.parse(JSON.stringify(prevHdr.style));
                }
                forceBlackFont(hdrCell);
                ws.getColumn(col1).width = 15;
              }
              const origRows = rawBaseRowCounts[sn] || 0;
              for (let rIdx = origRows; rIdx < sh.rows.length; rIdx++) {
                const excelRowNum = rIdx + 2;
                const rowObj = ws.getRow(excelRowNum);
                const prevRow = excelRowNum > 2 ? ws.getRow(excelRowNum - 1) : null;
                if (prevRow && prevRow.height) rowObj.height = prevRow.height;
                const rowVals = sh.rows[rIdx] || [];
                for (let cIdx = 0; cIdx < sh.headers.length; cIdx++) {
                  const cell = rowObj.getCell(cIdx + 1);
                  const raw = rowVals[cIdx];
                  const isAmtCol = (sh.headers[cIdx] || '').includes('金额');
                  if (cIdx === 0 || cIdx === 7 || isAmtCol) {
                    const num = Number(raw);
                    cell.value = (raw !== '' && raw != null && !isNaN(num)) ? num : (raw ?? null);
                  } else {
                    cell.value = raw !== '' && raw != null ? String(raw) : null;
                    if (cIdx === 1 || cIdx === 4) cell.numFmt = '@';
                  }
                  if (prevRow) {
                    const prevCell = prevRow.getCell(Math.min(cIdx + 1, origCols));
                    if (prevCell.style) cell.style = JSON.parse(JSON.stringify(prevCell.style));
                    if (cIdx === 1 || cIdx === 4) cell.numFmt = '@';
                    if (isAmtCol) cell.numFmt = '0.00';
                  }
                  forceBlackFont(cell);
                }
              }
              // 统一将消耗统计表内已有数据行（含原本被标蓝的行）全部改为纯黑色字体
              const totalRows = Math.min(Math.max(ws.rowCount, sh.rows.length + 1), sh.rows.length + 5);
              for (let rn = 2; rn <= totalRows; rn++) {
                const rObj = ws.getRow(rn);
                for (let cIdx = 0; cIdx < sh.headers.length; cIdx++) {
                  forceBlackFont(rObj.getCell(cIdx + 1));
                }
              }
            } else {
              const origCols = rawBaseColCounts[sn] || sh.headers.length;
              for (let cIdx = origCols; cIdx < sh.headers.length; cIdx++) {
                const col1 = cIdx + 1;
                const hdrRow = ws.getRow(1);
                const hdrCell = hdrRow.getCell(col1);
                const isAmtCol = (sh.headers[cIdx] || '').includes('金额');
                hdrCell.value = sh.headers[cIdx];
                if (col1 > 1) {
                  const prevHdr = hdrRow.getCell(col1 - 1);
                  if (prevHdr.style) hdrCell.style = JSON.parse(JSON.stringify(prevHdr.style));
                }
                forceBlackFont(hdrCell);
                const prevColW = col1 > 1 ? ws.getColumn(col1 - 1).width : 20;
                ws.getColumn(col1).width = isAmtCol ? 16 : Math.max(20, prevColW || 20);
                for (let rIdx = 0; rIdx < sh.rows.length; rIdx++) {
                  const rowObj = ws.getRow(rIdx + 2);
                  const cell = rowObj.getCell(col1);
                  const val = U.cleanStr((sh.rows[rIdx] || [])[cIdx]);
                  if (isAmtCol && val !== '' && !isNaN(Number(val))) {
                    cell.value = Number(val);
                  } else {
                    cell.value = val || null;
                  }
                  if (col1 > 1) {
                    const prevCell = rowObj.getCell(col1 - 1);
                    if (prevCell.style) cell.style = JSON.parse(JSON.stringify(prevCell.style));
                  }
                  forceBlackFont(cell);
                  if (isAmtCol) cell.numFmt = '0.00';
                }
              }
            }
          }
          if (state.consumeLog.length) {
            const oldTmp = wb.getWorksheet('本期消耗量统计');
            if (oldTmp) wb.removeWorksheet(oldTmp.id);
            const cws = wb.addWorksheet('本期消耗量统计');
            const thin = { style: 'thin', color: { argb: 'FFD1D5DB' } };
            const border = { top: thin, left: thin, bottom: thin, right: thin };
            const hdrRow = cws.addRow(CONSUME_HEADERS_10);
            hdrRow.height = 24;
            hdrRow.eachCell(cell => {
              cell.font = { name: '微软雅黑', size: 10, bold: true, color: { argb: 'FF000000' } };
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE8F0FE' } };
              cell.alignment = { vertical: 'middle', horizontal: 'center' };
              cell.border = border;
            });
            state.consumeLog.forEach(r => {
              const rowOut = [...r];
              while (rowOut.length < 10) rowOut.push('');
              if (rowOut[9] !== '' && !isNaN(Number(rowOut[9]))) rowOut[9] = Number(rowOut[9]);
              const dr = cws.addRow(rowOut);
              dr.height = 20;
              dr.eachCell({ includeEmpty: true }, (cell, colNumber) => {
                cell.font = { name: '微软雅黑', size: 10, color: { argb: 'FF000000' } };
                cell.border = border;
                if (colNumber === 2 || colNumber === 5) cell.numFmt = '@';
                if (colNumber === 10) cell.numFmt = '0.00';
              });
            });
            [8, 12, 10, 8, 15, 28, 8, 12, 16, 15].forEach((w, i) => { cws.getColumn(i + 1).width = w; });
          }
          const outBuf = await wb.xlsx.writeBuffer();
          nextRawBuf = outBuf;
          const blob = new Blob([outBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
          const a = document.createElement('a');
          a.href = URL.createObjectURL(blob);
          a.download = outName;
          document.body.appendChild(a);
          a.click();
          setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 1500);
          exportedInPlace = true;
        } catch (err) {
          console.warn('[mod_stagnant] 原表无损回填失败，自动回退标准导出:', err);
        }
      }

      if (!exportedInPlace) {
        const cfgs = state.sheetNames.map(sn => {
          const sh = state.baseSheets[sn];
          if (sn.includes('消耗') || sn.includes('统计')) {
            const amtIdx = sh.headers.findIndex(h => h.includes('金额'));
            return { name: sn, headers: sh.headers, rows: sh.rows, textCols: [1, 4], numCols: amtIdx >= 0 ? [0, 7, amtIdx] : [0, 7] };
          }
          const { codeCol } = detectCols(sh.headers);
          const amtCols = sh.headers.map((h, i) => (h.includes('金额') ? i : -1)).filter(i => i >= 0);
          return { name: sn, headers: sh.headers, rows: sh.rows, textCols: [codeCol], numCols: amtCols };
        });
        if (state.consumeLog.length) {
          cfgs.push({
            name: '本期消耗量统计',
            headers: CONSUME_HEADERS_10,
            rows: state.consumeLog,
            textCols: [1, 4],
            numCols: [0, 7, 9],
            colWidths: [8, 12, 10, 8, 15, 28, 8, 12, 16, 15]
          });
        }
        U.exportWorkbook(cfgs, outName);
      }

      // 导出后自动将本次定稿结果留存为下一次的默认底表，并自动顺延下一轮名称！
      if (state.autoSaveOnExport && state.hasPendingRun) {
        state.savedBaseSheets = deepCloneSheets(state.baseSheets);
        state.savedSheetNames = [...state.sheetNames];
        if (exportedInPlace && nextRawBuf) {
          rawBaseXlsxBuf = nextRawBuf.slice(0);
          state.sheetNames.forEach(sn => {
            rawBaseColCounts[sn] = state.baseSheets[sn].headers.length;
            rawBaseRowCounts[sn] = state.baseSheets[sn].rows.length;
          });
        }
        const ts = new Date().toTimeString().slice(0, 5);
        state.savedBaseLabel = `上次导出留存（${tag} · ${ts}）`;
        state.hasPendingRun = false;
        state.periodLabel = detectNextRoundTitle(state.savedBaseSheets);
        persistState();
        renderModule(root);
        U.toast(`✅ 已${exportedInPlace ? '在原表无损顺延' : ''}导出并留存为默认底表！下轮已自动顺延为【${state.periodLabel}】`, 'success');
      } else {
        U.toast(`✅ 已${exportedInPlace ? '在原表无损顺延' : ''}导出 ${outName}`, 'success');
      }
    };

    if (cur) {
      U.renderPagedTable(root.querySelector('#s-table-box'), {
        headers: cur.headers,
        rows: cur.rows,
        page: state.page,
        pageSize: 100,
        rowClassFn: r => {
          if (isConsumeView) return Number(r[7]) < 0 ? 'row-err' : '';
          const last = String(r[r.length - 1] || '');
          if (last.includes('全部出库')) return 'row-ok';
          if (last.includes('剩余') || last.includes('出库-')) return 'row-warn';
          return '';
        },
        onPageChange: pg => { state.page = pg; renderModule(root); }
      });
    } else {
      root.querySelector('#s-table-box').innerHTML = `<div class="empty-cell">暂无数据</div>`;
    }
  }

  if (WB.Bus && typeof WB.Bus.on === 'function') {
    WB.Bus.on('16col:daily-flows', async payload => {
      if (!payload || !Array.isArray(payload.entries) || !payload.entries.length) return false;
      const targetMode = VALID_STAG_MODES.includes(payload.companyMode) ? payload.companyMode : 'hjf';
      if (targetMode !== companyMode) {
        // 非当前打开的公司：留在对应公司的 localStorage inbox，切换公司时自动消费，绝不串库
        return false;
      }
      if (!state.savedSheetNames.length && !state.sheetNames.length) {
        await hydrateState();
      }
      ingestDailyFlowsFromExternal(payload.entries, payload.sourceLabel || `${getCompanyDisplay()} 16列出库单`, true);
      if (WB.activeModId === 'mod_stagnant' && WB.modules.mod_stagnant && WB.modules.mod_stagnant._root) {
        renderModule(WB.modules.mod_stagnant._root);
      }
      return true;
    });
  }

  if (WB.Trash) {
    WB.Trash.registerRestorer('mod_stagnant', async (item, opts = {}) => {
      const p = item.payload || {};
      const act = item.restoreAction;
      const targetCo = p.companyMode || 'hjf';
      const prevCo = companyMode;
      if (targetCo !== companyMode) companyMode = targetCo;
      await hydrateState();
      if (act === 'stag_pool' && Array.isArray(p.items)) {
        state.dailyFlowPool = [...(state.dailyFlowPool || []), ...p.items];
      } else if (act === 'stag_price') {
        state.priceByCode = p.priceByCode || {};
        state.priceByName = p.priceByName || {};
        state.priceFileName = p.priceFileName || '';
        state.priceCount = Number(p.priceCount) || Object.keys(state.priceByCode).length;
      } else if (act === 'stag_base') {
        state.savedBaseSheets = p.savedBaseSheets || p.savedSheets || {};
        state.savedSheetNames = Array.isArray(p.savedSheetNames) ? p.savedSheetNames : [];
        state.savedBaseLabel = p.savedBaseLabel || p.savedFileName || '恢复的底表';
        state.baseSheets = p.baseSheets || p.sheets || deepCloneSheets(state.savedBaseSheets);
        state.sheetNames = Array.isArray(p.sheetNames) ? p.sheetNames : [...state.savedSheetNames];
        state.activeSheet = p.activeSheet || state.sheetNames[0] || '';
        state.periodLabel = p.periodLabel || detectNextRoundTitle(state.savedBaseSheets);
      } else {
        return { ok: false, msg: '未知呆滞品恢复类型' };
      }
      persistState();
      if (!opts.jump && prevCo !== companyMode) {
        companyMode = prevCo;
        await hydrateState();
      }
      if (WB.modules.mod_stagnant && WB.modules.mod_stagnant._root) {
        renderModule(WB.modules.mod_stagnant._root);
      }
      return { ok: true, msg: item.title };
    });
  }

  WB.register({
    id: 'mod_stagnant',
    icon: '🧱',
    title: '呆滞品核扣',
    async mount(container) {
      this._root = container;
      renderModule(container);
      await hydrateState();
      renderModule(container);
    },
    async handleIncomingFiles(files) {
      for (const f of files) {
        let kind = /单价|结存.*金额|金额表/i.test(f.name) ? 'price' : (/流水|出库单/i.test(f.name) ? 'flow' : '');
        if (!kind) {
          try {
            const p = await U.readSpreadsheet(f);
            const aoa = p.sheets[p.sheetNames[0]] || [];
            const hdr = aoa.slice(0, 6).flat().map(v => U.cleanStr(v)).join(' ');
            if ((hdr.includes('出入库类型') || hdr.includes('实发数量') || hdr.includes('出库主数量')) && !hdr.includes('结存主数量')) {
              kind = 'flow';
            } else if (hdr.includes('单价') && /物料编码|存货编码|物资编码/.test(hdr) && !hdr.includes('出库数量')) {
              kind = 'price';
            } else {
              kind = 'base';
            }
          } catch (_) {
            kind = 'base';
          }
        }
        if (kind === 'price') await loadPriceFile(f);
        else if (kind === 'flow') await applyFlowFile(f);
        else await loadBaseFile(f);
      }
      if (this._root) renderModule(this._root);
    }
  });
})();
