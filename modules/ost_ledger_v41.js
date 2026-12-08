// =========================================================================
// modules/ost_ledger_v41.js — OST 领料总账与系统出库核对引擎（v4.1 集成版）
// 严格对齐《OST领料总账v4.1_移交需求与逻辑说明.md》全部规则：
//   - 严格 LEFT JOIN（仅记录领料单物资，系统多余项跳过）
//   - 三模板白名单严格识别（OST380/150横版、OST1x150申报单、手工领用单双联去重）
//   - 附箱件清单优先、单位数量填反修正、历史旧页紫标保留、人员辅助页静默忽略
//   - 统一领用时间、跨日补单黄标、早于文件日期蓝标、同一唛头部分出库橙标
//   - 文件间浅灰空行隔开、6 色原生 ExcelJS .xlsx 导出（全列 @ 锁前导 0）
// =========================================================================
(function () {
  'use strict';
  const U = WB.Utils;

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
    details: [7, 13, 18, 11, 22, 20, 17, 26, 24, 8, 10, 11, 12, 22, 18, 20, 36],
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
    yellow: { fill: 'FFFEF9C3', font: 'FF854D0E', bg: '#fef9c3', fg: '#854d0e' },
    blue:   { fill: 'FFDBEAFE', font: 'FF1E40AF', bg: '#dbeafe', fg: '#1e40af' },
    orange: { fill: 'FFFFEDD5', font: 'FF9A3412', bg: '#ffedd5', fg: '#9a3412' },
    red:    { fill: 'FFFEE2E2', font: 'FF991B1B', bg: '#fee2e2', fg: '#991b1b' },
    purple: { fill: 'FFF3E8FF', font: 'FF6B21A8', bg: '#f3e8ff', fg: '#6b21a8' }
  };

  let reqFiles = [];
  let sysFiles = [];
  let activeTab = 'details';
  let natureFilter = 'ALL';
  let searchQuery = '';
  let strictMode = true;
  let curPage = 1;
  let hydrated = false;

  const state = {
    details: [],
    fileSummary: [],
    errors: [],
    realDetailCount: 0,
    sysNormalRows: 0,
    suppRows: 0,
    partialRows: 0,
    manualRows: 0,
    issueRows: 0,
    sysRowCount: 0,
    sysDocCount: 0,
    sysSkippedCount: 0,
    autoSysNames: [],
    reqFileNames: [],
    sysFileNames: [],
    hasRun: false,
    blockedByStrict: false
  };

  function persistLedger() {
    WB.Store.save('ost_ledger_v41', {
      details: state.details,
      fileSummary: state.fileSummary,
      errors: state.errors,
      realDetailCount: state.realDetailCount,
      sysNormalRows: state.sysNormalRows,
      suppRows: state.suppRows,
      partialRows: state.partialRows,
      manualRows: state.manualRows,
      issueRows: state.issueRows,
      sysRowCount: state.sysRowCount,
      sysDocCount: state.sysDocCount,
      sysSkippedCount: state.sysSkippedCount,
      autoSysNames: state.autoSysNames,
      reqFileNames: state.reqFileNames,
      sysFileNames: state.sysFileNames,
      hasRun: state.hasRun,
      blockedByStrict: state.blockedByStrict,
      strictMode
    });
  }

  async function ensureHydrated() {
    if (hydrated) return;
    hydrated = true;
    const saved = await WB.Store.load('ost_ledger_v41');
    if (saved && saved.hasRun) {
      state.details = saved.details || [];
      state.fileSummary = saved.fileSummary || [];
      state.errors = saved.errors || [];
      state.realDetailCount = Number(saved.realDetailCount) || 0;
      state.sysNormalRows = Number(saved.sysNormalRows) || 0;
      state.suppRows = Number(saved.suppRows) || 0;
      state.partialRows = Number(saved.partialRows) || 0;
      state.manualRows = Number(saved.manualRows) || 0;
      state.issueRows = Number(saved.issueRows) || 0;
      state.sysRowCount = Number(saved.sysRowCount) || 0;
      state.sysDocCount = Number(saved.sysDocCount) || 0;
      state.sysSkippedCount = Number(saved.sysSkippedCount) || 0;
      state.autoSysNames = saved.autoSysNames || [];
      state.reqFileNames = saved.reqFileNames || [];
      state.sysFileNames = saved.sysFileNames || [];
      state.hasRun = !!saved.hasRun;
      if (typeof saved.strictMode === 'boolean') strictMode = saved.strictMode;
      state.blockedByStrict = strictMode && state.errors.length > 0;
    }
  }

  // =========================================================================
  // 1. 通用文本、数字、日期与箱号处理工具（100% 对齐 v4.1 规范）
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
    const s = cleanStr(val).replace(/,/g, '');
    if (!s) return null;
    if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(s)) return null;
    const n = Number(s);
    return Number.isFinite(n) ? n : null;
  }

  function fmtNum(val) {
    if (Math.abs(val - Math.round(val)) < 1e-9) return String(Math.round(val));
    return val.toFixed(4).replace(/0+$/, '').replace(/\.$/, '');
  }

  function excelSerialToDate(serial, is1904 = false) {
    if (serial < 20000 || serial > 80000) return '';
    const baseMs = is1904 ? Date.UTC(1904, 0, 1) : Date.UTC(1899, 11, 30);
    const d = new Date(baseMs + Math.round(serial) * 86400000);
    if (Number.isNaN(d.getTime())) return '';
    const y = d.getUTCFullYear();
    const m = String(d.getUTCMonth() + 1).padStart(2, '0');
    const day = String(d.getUTCDate()).padStart(2, '0');
    return `${y}-${m}-${day}`;
  }

  function parseDateStr(val) {
    if (val === null || val === undefined) return '';
    if (val instanceof Date && !Number.isNaN(val.getTime())) {
      const y = val.getFullYear();
      const m = String(val.getMonth() + 1).padStart(2, '0');
      const d = String(val.getDate()).padStart(2, '0');
      return `${y}-${m}-${d}`;
    }
    if (typeof val === 'number') return excelSerialToDate(val);
    const s = cleanStr(val);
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

  // =========================================================================
  // 2. 多格式文件读取（支持 .xlsx / .xls / .csv / HTML & XML 伪 .xls）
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
    let row = [];
    let field = '';
    let inQuotes = false;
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
    if (field !== '' || row.length > 0) {
      row.push(cleanStr(field));
      rows.push(row);
    }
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
          const trs = Array.from(tbl.querySelectorAll('tr'));
          for (const tr of trs) {
            const row = [];
            const tds = Array.from(tr.querySelectorAll('th,td'));
            for (const td of tds) {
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
    if (ext === '.csv') {
      return [{ sheetName: 'CSV', grid: parseCsvText(decodeTextAuto(ab)) }];
    }
    if (ext !== '.xlsx' && ext !== '.xls') {
      throw new Error(`不允许的文件扩展名：${ext || '无扩展名'}`);
    }
    // 检查 HTML / Excel XML 伪装的 .xls（如 ERP 导出表）
    const headText = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(ab.slice(0, 2048))).toLowerCase();
    if (headText.includes('<html') || headText.includes('<table') || headText.includes('<workbook')) {
      return parseHtmlOrXmlTableText(decodeTextAuto(ab));
    }
    if (typeof window.XLSX === 'undefined') {
      throw new Error('SheetJS 解析库尚未加载完成，请稍后重试');
    }
    const wb = window.XLSX.read(new Uint8Array(ab), { type: 'array', raw: false, cellDates: false });
    return wb.SheetNames.map(sheetName => {
      const ws = wb.Sheets[sheetName];
      // 防 WPS 虚胖 !ref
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

  function isEmptyGrid(grid) {
    return !grid.length || grid.every(row => row.every(c => c === ''));
  }

  function gridPreview(grid) {
    const lines = [];
    for (const row of grid) {
      const nonEmpty = row.map(collapseWs).filter(Boolean);
      if (nonEmpty.length > 0) {
        lines.push(nonEmpty.slice(0, 6).join(' | '));
        if (lines.length >= 3) break;
      }
    }
    return lines.join(' // ').slice(0, 240);
  }

  function getCell(row, idx) {
    if (idx === undefined || idx === null || idx < 0 || idx >= row.length) return '';
    return cleanStr(row[idx]);
  }

  // =========================================================================
  // 3. 严格三模板白名单识别与解析（+ 辅助人员名单 Sheet 识别）
  // =========================================================================
  function isAuxiliaryStaffSheet(grid) {
    const topText = grid.slice(0, 6).map(r => r.join(' ')).join(' ').replace(/\s+/g, '');
    if (!topText) return false;
    const hasStaffHint = topText.includes('维修车间增加人员') || topText.includes('增加人员');
    const hasMaterialCols =
      topText.includes('物资编码') || topText.includes('存货编码') ||
      topText.includes('领用单') || topText.includes('申报单') || topText.includes('数量');
    return hasStaffHint && !hasMaterialCols;
  }

  function findOst380Headers(grid) {
    const headers = [];
    for (let r = 0; r < grid.length; r++) {
      const row = grid[r];
      const colMap = {};
      for (let c = 0; c < row.length; c++) {
        const txt = collapseWs(row[c]);
        const low = txt.toLowerCase();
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
    const limit = Math.min(15, grid.length);
    for (let r = 0; r < limit; r++) {
      const row = grid[r];
      const colMap = {};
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
      const row = grid[r];
      const colMap = {};
      for (let c = 0; c < row.length; c++) {
        const txt = collapseWs(row[c]);
        const low = txt.toLowerCase();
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
      return { tmpl: null, reason: '检测到《材料出库单》系统导出表，不属于领料单格式（请放入右侧【系统材料出库单】框）' };
    }
    if (titleCompact.includes('出库单号') && titleCompact.includes('明细行数') && !titleCompact.includes('材料编码')) {
      return { tmpl: null, reason: '检测到《系统出库单索引表》，不属于领料单格式，请勿放进领料单列表' };
    }

    const hasEquipBorrowTitle =
      titleCompact.includes('设备（物资）领用单') ||
      titleCompact.includes('设备(物资)领用单') ||
      (titleUpper.includes('OST380') && (titleCompact.includes('领用单') || titleUpper.includes('BORROWLIST')));

    if (hasEquipBorrowTitle) {
      if (!findOst380Headers(grid).length) {
        return { tmpl: null, reason: '标题符合《设备（物资）领用单》，但未找到合法表头（缺少 序号/物资编码/物资名称/数量 列）' };
      }
      return { tmpl: 'OST380', reason: '' };
    }

    const hasManualBorrowTitle =
      titleCompact.includes('物资领用单') &&
      (titleUpper.includes('BORROWLIST') || titleUpper.includes('EQUIPMENT') || titleUpper.includes('BORROWIN'));

    if (hasManualBorrowTitle) {
      if (!findManualBorrowHeaders(grid).length) {
        return { tmpl: null, reason: '标题符合《物资领用单（手工单）》，但未找到合法表头（缺少 序号/编码/存货名称/数量 列）' };
      }
      return { tmpl: 'MANUAL_BORROW', reason: '' };
    }

    const hasOst150Title =
      titleCompact.includes('物资领料申报单') ||
      titleCompact.includes('领料申报单') ||
      (/OST1[X×*]150/.test(titleUpper) && titleCompact.includes('申报'));

    if (hasOst150Title) {
      if (!findOst150Header(grid)) {
        return { tmpl: null, reason: '标题符合《OST1x150物资领料申报单》，但未找到合法表头（缺少 序号/领料人/存货编码/存货名称/申请领用数量 列）' };
      }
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
            if (below && !signLabels.some(lbl => below.includes(lbl)) && !below.includes('附箱件清单')) {
              requester = collapseWs(below);
            }
          }
          break;
        }
      }
    }
    if (!requester) requester = '未填';

    let attachMarkerRow = -1;
    for (let r = 0; r < grid.length; r++) {
      const joined = grid[r].join('');
      if (joined.includes('附箱件清单') || joined.includes('箱件清单')) {
        attachMarkerRow = r;
        break;
      }
    }

    const finalReqNo = reqNo || (sheetName === 'CSV' ? fileStem(sourceFile) : `${fileStem(sourceFile)}-${sheetName}`);
    const titleUpperCheck = grid.slice(0, 3).map(r => r.join('')).join('').toUpperCase();
    const docTypeLabel = titleUpperCheck.includes('OST150') ? 'OST150设备领用单' : 'OST380领用单';
    const finalDept = department || (titleUpperCheck.includes('OST150') ? 'OST电厂1X150' : 'OST4×380电厂');
    let swappedUnitQtyCount = 0;

    function extractBlock(startRow, endRow, colMap, section) {
      const list = [];
      for (let r = startRow; r < endRow; r++) {
        const row = grid[r];
        const joined = row.join('');
        if (!joined) continue;
        if (joined.includes('以下空白') || joined.includes('开单员') || joined.includes('仓储主管') || joined.includes('附箱件清单')) {
          break;
        }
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
            qty = altQty;
            unit = qtyRawStr;
            swappedUnitQtyCount++;
          }
        }
        if (qty === null) continue;

        list.push({
          sourceFile, sheetName, docType: docTypeLabel, reqNo: finalReqNo, reqDate,
          department: finalDept, requester, seq, materialCode: code, materialName: name,
          spec, unit, qty, purpose, inAccount, boxMark, section, normBox: normalizeBoxMark(boxMark)
        });
      }
      return list;
    }

    const mainHdr = headers[0];
    let attachHdr = null;
    if (headers.length >= 2) {
      for (let i = 1; i < headers.length; i++) {
        if (attachMarkerRow < 0 || headers[i].rowIdx >= attachMarkerRow) {
          attachHdr = headers[i];
          break;
        }
      }
    }

    const mainEnd = attachMarkerRow >= 0 ? attachMarkerRow : (attachHdr ? attachHdr.rowIdx : grid.length);
    const mainItems = extractBlock(mainHdr.rowIdx + 1, mainEnd, mainHdr.colMap, '主表');
    const attachItems = attachHdr ? extractBlock(attachHdr.rowIdx + 1, grid.length, attachHdr.colMap, '附箱件清单') : [];

    let finalItems;
    let ignoredNotes = '';
    if (attachItems.length > 0) {
      finalItems = attachItems;
      ignoredNotes = `已按附箱件清单展开（忽略上方箱件汇总${mainItems.length}箱）`;
    } else {
      finalItems = mainItems;
    }
    if (swappedUnitQtyCount > 0) {
      ignoredNotes = ignoredNotes
        ? `${ignoredNotes}；自动修正单位与数量列填反(${swappedUnitQtyCount}行)`
        : `自动修正单位与数量列填反(${swappedUnitQtyCount}行)`;
    }

    return [{
      summary: {
        sourceFile, sheetName, docType: docTypeLabel, reqNo: finalReqNo, reqDate,
        department: finalDept, requesters: requester, itemCount: finalItems.length, ignoredNotes
      },
      items: finalItems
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
    const reqNoDoc = reqDate
      ? `OST150-${reqDate.replace(/-/g, '')}-${fileStem(sourceFile)}${sheetTag}`
      : `${fileStem(sourceFile)}${sheetTag}`;
    const finalDept = department || 'OST1x150电厂';

    const items = [];
    const requestersSeen = [];
    let lastRequester = '';
    let ignoredExtra = 0;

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

      const joined = row.join('');
      if (joined.includes('以下空白')) break;
      if (!seq && (code === '序号' || name.includes('增加人员') || name.includes('人员')) && qty === null) {
        ignoredExtra += grid.length - r;
        break;
      }
      if ((!code && !name) || qty === null) { ignoredExtra++; continue; }

      if (reqPerson) lastRequester = reqPerson;
      else if (lastRequester) reqPerson = lastRequester;
      if (reqPerson && !requestersSeen.includes(reqPerson)) requestersSeen.push(reqPerson);

      items.push({
        sourceFile, sheetName, docType: 'OST150领料申报单', reqNo: reqNoDoc, reqDate,
        department: finalDept, requester: reqPerson || '未填', seq, materialCode: code,
        materialName: name, spec, unit, qty, purpose, inAccount: '', boxMark,
        section: '明细', normBox: normalizeBoxMark(boxMark)
      });
    }

    return [{
      summary: {
        sourceFile, sheetName, docType: 'OST150领料申报单', reqNo: reqNoDoc, reqDate,
        department: finalDept, requesters: requestersSeen.length ? requestersSeen.join('、') : '未填',
        itemCount: items.length, ignoredNotes: ignoredExtra > 0 ? `已过滤底部无关杂行${ignoredExtra}行` : ''
      },
      items
    }];
  }

  function parseManualBorrowSheet(grid, sourceFile, sheetName) {
    const headers = findManualBorrowHeaders(grid);
    const docs = [];
    const seenSignatures = new Map();

    for (let b = 0; b < headers.length; b++) {
      const hRow = headers[b].rowIdx;
      const colMap = headers[b].colMap;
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
      let requester = '';
      let stopRow = nextHeaderRow;
      for (let r = hRow + 1; r < nextHeaderRow; r++) {
        const row = grid[r];
        const joined = row.join('');
        if (!joined) continue;
        if (joined.includes('物资领用单') || joined.includes('※备注') || joined.includes('以下空白') || joined.includes('仓库员') || joined.includes('仓储领导')) {
          stopRow = r;
          break;
        }
        const seq = getCell(row, colMap.seq);
        const code1 = normalizeCode(getCell(row, colMap.code1));
        const code2 = normalizeCode(getCell(row, colMap.code2));
        const name = collapseWs(getCell(row, colMap.name));
        const spec = collapseWs(getCell(row, colMap.spec));
        const unit = collapseWs(getCell(row, colMap.unit));
        const qty = parseNumber(getCell(row, colMap.qty));
        const loc = collapseWs(getCell(row, colMap.location));
        const remark = collapseWs(getCell(row, colMap.remark));

        if (!name || qty === null) continue;
        const finalCode = code2 || code1;
        rawItems.push({ seq, finalCode, name, spec, unit, qty, loc, remark });
      }

      const signLabels = ['仓库员', '领料人', '仓储领导', '仓管员'];
      for (let r = stopRow; r < Math.min(nextHeaderRow, stopRow + 8) && !requester; r++) {
        const row = grid[r];
        for (let c = 0; c < row.length; c++) {
          const cell = row[c];
          if (cell.includes('领料人')) {
            const mReq = cell.match(/领料人\s*[:：]\s*([^\s]+)/);
            if (mReq && !signLabels.some(lbl => mReq[1].includes(lbl))) {
              requester = collapseWs(mReq[1]);
              break;
            }
          }
        }
      }
      if (!requester) requester = '未填';
      if (!rawItems.length) continue;

      const sig = `${department}|${reqDate}|` + rawItems.map(x => `${x.finalCode}|${x.name}|${x.spec}|${fmtNum(x.qty)}|${x.remark}`).join(';');
      if (seenSignatures.has(sig)) {
        const prevDoc = docs[seenSignatures.get(sig)];
        prevDoc.summary.ignoredNotes = prevDoc.summary.ignoredNotes
          ? prevDoc.summary.ignoredNotes + '；已自动去重打印副联'
          : '已自动去重打印副联';
        continue;
      }

      const sheetTag = sheetName === 'CSV' ? '' : `-${sheetName}`;
      const blockTag = docs.length > 0 ? `-单${docs.length + 1}` : '';
      const reqNoDoc = reqDate
        ? `手工单-${reqDate.replace(/-/g, '')}-${fileStem(sourceFile)}${sheetTag}${blockTag}`
        : `手工单-${fileStem(sourceFile)}${sheetTag}${blockTag}`;

      const items = rawItems.map(x => ({
        sourceFile, sheetName, docType: '物资领用单(手工单)', reqNo: reqNoDoc, reqDate,
        department: department || '未填部门', requester, seq: x.seq, materialCode: x.finalCode,
        materialName: x.name, spec: x.spec, unit: x.unit, qty: x.qty, purpose: x.remark,
        inAccount: x.loc, boxMark: x.remark, section: '手工单明细', normBox: normalizeBoxMark(x.remark)
      }));

      seenSignatures.set(sig, docs.length);
      docs.push({
        summary: {
          sourceFile, sheetName, docType: '物资领用单(手工单)', reqNo: reqNoDoc, reqDate,
          department: department || '未填部门', requesters: requester,
          itemCount: items.length, ignoredNotes: ''
        },
        items
      });
    }
    return docs;
  }

  // =========================================================================
  // 4. 系统《材料出库单》解析
  // =========================================================================
  function parseSystemOutGrid(grid) {
    let headerIdx = -1;
    let colMap = {};
    const limit = Math.min(20, grid.length);
    for (let r = 0; r < limit; r++) {
      const row = grid[r];
      const cmap = {};
      for (let c = 0; c < row.length; c++) {
        const t = cleanStr(row[c]).replace(/\s+/g, '');
        if (!t) continue;
        if (t === '序号' && cmap.row_seq === undefined) cmap.row_seq = c;
        else if (['出库单号', '单据号', '出库单编号', '出库编号'].includes(t) && cmap.ck_no === undefined) cmap.ck_no = c;
        else if (['出库日期', '单据日期', '出库时间', '日期'].includes(t) && cmap.ck_date === undefined) cmap.ck_date = c;
        else if (t === '仓库' && cmap.warehouse === undefined) cmap.warehouse = c;
        else if (['出库类别', '发料类别'].includes(t) && cmap.out_category === undefined) cmap.out_category = c;
        else if (['部门', '领料部门', '领用部门', '部门名称'].includes(t) && cmap.department === undefined) cmap.department = c;
        else if (t === '部门编码' && cmap.dept_code === undefined) cmap.dept_code = c;
        else if (['材料编码', '存货编码', '物料编码', '物资编码'].includes(t) && cmap.material_code === undefined) cmap.material_code = c;
        else if (['材料名称', '存货名称', '物料名称', '物资名称'].includes(t) && cmap.material_name === undefined) cmap.material_name = c;
        else if (['主计量单位', '计量单位', '单位'].includes(t) && cmap.unit === undefined) cmap.unit = c;
        else if (['数量', '实发数量', '出库数量', '主数量', '发料数量'].includes(t) && cmap.qty === undefined) cmap.qty = c;
        else if (['备注', '表头备注'].includes(t) && cmap.header_remark === undefined) cmap.header_remark = c;
        else if (['表体备注', '行备注'].includes(t) && cmap.body_remark === undefined) cmap.body_remark = c;
        else if (['货位编码', '货位'].includes(t) && cmap.bin_code === undefined) cmap.bin_code = c;
        else if (t === '制单人' && cmap.maker === undefined) cmap.maker = c;
        else if (t === '审核人' && cmap.auditor === undefined) cmap.auditor = c;
        else if (['规格型号', '规格'].includes(t) && cmap.spec === undefined) cmap.spec = c;
      }
      const isSysOutHeader =
        cmap.ck_no !== undefined &&
        cmap.material_code !== undefined &&
        cmap.qty !== undefined &&
        (cleanStr(row[cmap.ck_no]).includes('出库') || cmap.out_category !== undefined || cmap.warehouse !== undefined || (cmap.ck_date !== undefined && cleanStr(row[cmap.ck_date]).includes('出库')));
      if (isSysOutHeader) { headerIdx = r; colMap = cmap; break; }
    }
    if (headerIdx < 0) return [];

    const rows = [];
    let lastCkNo = '', lastCkDate = '', lastDept = '', lastDeptCode = '';
    let lastHeaderRemark = '', lastOutCategory = '', lastMaker = '', lastAuditor = '';

    for (let r = headerIdx + 1; r < grid.length; r++) {
      const row = grid[r];
      const rawCkNo = collapseWs(getCell(row, colMap.ck_no));
      const code = normalizeCode(getCell(row, colMap.material_code));
      const matName = collapseWs(getCell(row, colMap.material_name));
      const qty = parseNumber(getCell(row, colMap.qty));

      if (rawCkNo === '合计' || rawCkNo === '总计' || code === '合计' || code === '总计') continue;
      if (!code || qty === null) continue;

      let ckNo = rawCkNo;
      let ckDate = parseDateStr(getCell(row, colMap.ck_date));
      let dept = shortenDepartment(getCell(row, colMap.department));
      let deptCode = normalizeCode(getCell(row, colMap.dept_code));
      let headerRemark = collapseWs(getCell(row, colMap.header_remark));
      let outCategory = collapseWs(getCell(row, colMap.out_category));
      let maker = collapseWs(getCell(row, colMap.maker));
      let auditor = collapseWs(getCell(row, colMap.auditor));

      if (ckNo) {
        lastCkNo = ckNo; lastCkDate = ckDate; lastDept = dept; lastDeptCode = deptCode;
        lastHeaderRemark = headerRemark; lastOutCategory = outCategory; lastMaker = maker; lastAuditor = auditor;
      } else if (lastCkNo && matName) {
        ckNo = lastCkNo;
        if (!ckDate) ckDate = lastCkDate;
        if (!dept) dept = lastDept;
        if (!deptCode) deptCode = lastDeptCode;
        if (!headerRemark) headerRemark = lastHeaderRemark;
        if (!outCategory) outCategory = lastOutCategory;
        if (!maker) maker = lastMaker;
        if (!auditor) auditor = lastAuditor;
      } else continue;

      const bodyRemark = collapseWs(getCell(row, colMap.body_remark));
      let status = '正常';
      if (qty < 0) status = '红字退库';
      else if (!auditor) status = '未审核';
      else if (headerRemark.includes('补单')) status = '补单';
      else if (headerRemark.includes('自取')) status = '自取';

      rows.push({
        ckNo, ckDate, outCategory, department: dept, deptCode,
        materialCode: code, materialName: matName,
        unit: collapseWs(getCell(row, colMap.unit)),
        qty, headerRemark, bodyRemark, maker,
        spec: collapseWs(getCell(row, colMap.spec)),
        requester: extractRequesterFromSysRemark(headerRemark),
        status,
        normBox: normalizeBoxMark(bodyRemark) || normalizeBoxMark(headerRemark)
      });
    }
    return rows;
  }

  // =========================================================================
  // 5. 核心核对引擎（LEFT JOIN + 统一领用时间 + 跨日补单 + 同一唛头部分出库 + 6 色元数据）
  // =========================================================================
  function stripLeadingZerosIfNumeric(code) {
    if (!code || !/^\d{6,}$/.test(code)) return '';
    return code.replace(/^0+/, '') || '0';
  }

  function reconcile(docSummaries, reqItems, sysRows) {
    const sysRemaining = sysRows.map(r => (r.qty > 0 ? r.qty : 0));
    const byCode = new Map();
    const byCodeNoZero = new Map();
    sysRows.forEach((r, i) => {
      if (r.qty > 0 && r.materialCode) {
        if (!byCode.has(r.materialCode)) byCode.set(r.materialCode, []);
        byCode.get(r.materialCode).push(i);
        const nz = stripLeadingZerosIfNumeric(r.materialCode);
        if (nz) {
          if (!byCodeNoZero.has(nz)) byCodeNoZero.set(nz, []);
          byCodeNoZero.get(nz).push(i);
        }
      }
    });

    function candidateScore(req, sIdx) {
      const sr = sysRows[sIdx];
      const boxMatch =
        req.normBox && sr.normBox &&
        (req.normBox === sr.normBox || req.normBox.includes(sr.normBox) || sr.normBox.includes(req.normBox));
      const boxRank = boxMatch ? 0 : 1;
      const diff = dateDiffDays(req.reqDate, sr.ckDate);
      let dateRank = 5000;
      if (diff !== null) dateRank = diff >= -3 ? Math.abs(diff) : 10000 + Math.abs(diff);
      const qtyRank = Math.abs(sysRemaining[sIdx] - req.qty) < 1e-6 ? 0 : 1;
      return [boxRank, dateRank, qtyRank];
    }

    const indexedReqs = reqItems.map((req, idx) => ({ idx, req }));
    indexedReqs.sort((a, b) => {
      const da = a.req.reqDate || '9999-99-99';
      const db = b.req.reqDate || '9999-99-99';
      if (da !== db) return da < db ? -1 : 1;
      return a.idx - b.idx;
    });

    const matchResults = new Array(reqItems.length);
    for (const { idx, req } of indexedReqs) {
      let rawPool = req.materialCode ? (byCode.get(req.materialCode) || []) : [];
      if (!rawPool.length && req.materialCode) {
        const nz = stripLeadingZerosIfNumeric(req.materialCode);
        if (nz) rawPool = byCodeNoZero.get(nz) || [];
      }
      const pool = rawPool.filter(sIdx => sysRemaining[sIdx] > 1e-9);
      pool.sort((a, b) => {
        const sa = candidateScore(req, a);
        const sb = candidateScore(req, b);
        if (sa[0] !== sb[0]) return sa[0] - sb[0];
        if (sa[1] !== sb[1]) return sa[1] - sb[1];
        return sa[2] - sb[2];
      });

      let need = req.qty;
      let allocated = 0;
      const matchedCks = [];
      const matchedDates = [];
      const matchedSysRequesters = [];

      for (const sIdx of pool) {
        if (need <= 1e-9) break;
        const take = Math.min(need, sysRemaining[sIdx]);
        if (take > 1e-9) {
          sysRemaining[sIdx] -= take;
          allocated += take;
          need -= take;
          const ck = sysRows[sIdx].ckNo;
          const dt = sysRows[sIdx].ckDate;
          const sReq = sysRows[sIdx].requester;
          if (!matchedCks.includes(ck)) matchedCks.push(ck);
          if (dt && !matchedDates.includes(dt)) matchedDates.push(dt);
          if (sReq && sReq !== '未填' && !matchedSysRequesters.includes(sReq)) matchedSysRequesters.push(sReq);
        }
      }
      matchedDates.sort();
      matchResults[idx] = { allocated, matchedCks, matchedDates, matchedSysRequesters };
    }

    const itemsByDoc = new Map();
    reqItems.forEach((req, idx) => {
      const dkey = `${req.sourceFile}\u0000${req.sheetName}\u0000${req.reqNo}`;
      if (!itemsByDoc.has(dkey)) itemsByDoc.set(dkey, []);
      itemsByDoc.get(dkey).push({ req, res: matchResults[idx] });
    });

    const docBundles = docSummaries.map((ds, docOrderIdx) => {
      const dkey = `${ds.sourceFile}\u0000${ds.sheetName}\u0000${ds.reqNo}`;
      const entries = itemsByDoc.get(dkey) || [];
      const allSysDatesSet = new Set();
      const docSysRequesters = [];
      for (const { res } of entries) {
        for (const dt of res.matchedDates) allSysDatesSet.add(dt);
        for (const sr of res.matchedSysRequesters) {
          if (sr && sr !== '未填' && !docSysRequesters.includes(sr)) docSysRequesters.push(sr);
        }
      }
      const allSysDates = Array.from(allSysDatesSet).sort();
      const hasSysOut = allSysDates.length > 0;
      const unifiedDate = hasSysOut ? allSysDates[0] : (ds.reqDate || '');
      const isLegacyDoc =
        (ds.reqDate && ds.reqDate < '2026-01-01') ||
        /电炉|汽修/.test(ds.department || '') ||
        /电炉|汽修/.test(ds.sheetName || '');
      const hasSwappedFix = (ds.ignoredNotes || '').includes('填反');
      return { ds, docOrderIdx, entries, allSysDates, hasSysOut, unifiedDate, docSysRequesters, isLegacyDoc, hasSwappedFix };
    });

    docBundles.sort((a, b) => {
      const da = a.unifiedDate || '9999-99-99';
      const db = b.unifiedDate || '9999-99-99';
      if (da !== db) return da < db ? -1 : 1;
      if (a.ds.sourceFile !== b.ds.sourceFile) return a.ds.sourceFile < b.ds.sourceFile ? -1 : 1;
      if (a.ds.sheetName !== b.ds.sheetName) return a.ds.sheetName < b.ds.sheetName ? -1 : 1;
      return a.docOrderIdx - b.docOrderIdx;
    });

    const isRealBoxMark = nb => Boolean(nb && (/OST-/.test(nb) || /[A-Z0-9]+-[A-Z0-9]/.test(nb) || /\d+\/\d+/.test(nb)));
    const boxStatusMap = new Map();
    reqItems.forEach((req, idx) => {
      const nb = req.normBox;
      if (!isRealBoxMark(nb)) return;
      const res = matchResults[idx];
      const unissued = Math.max(0, req.qty - res.allocated);
      const hasSys = Boolean(req.materialCode) && res.allocated > 1e-9;
      const hasManual = !req.materialCode || unissued > 1e-6;
      if (!boxStatusMap.has(nb)) boxStatusMap.set(nb, { hasSys: false, hasManual: false });
      const bs = boxStatusMap.get(nb);
      if (hasSys) bs.hasSys = true;
      if (hasManual) bs.hasManual = true;
    });
    const partialBoxSet = new Set();
    for (const [nb, bs] of boxStatusMap.entries()) {
      if (bs.hasSys && bs.hasManual) partialBoxSet.add(nb);
    }

    const detailRows = [];
    const fileSummaryRows = [];
    let detailSeq = 1;
    let sysNormalRows = 0, suppRows = 0, partialRows = 0, manualRows = 0, issueRows = 0;

    docBundles.forEach((bundle, bIdx) => {
      const { ds, entries, unifiedDate, docSysRequesters, isLegacyDoc, hasSwappedFix } = bundle;
      const sourceLabel = ds.sheetName && ds.sheetName !== 'CSV' ? `${ds.sourceFile} [${ds.sheetName}]` : ds.sourceFile;

      if (bIdx > 0 && entries.length > 0) {
        detailRows.push({
          cells: new Array(HEADERS.details.length).fill(''),
          meta: { isSep: true, statusColor: '', remarkColor: '', issueColor: '', dateColor: '', isLegacyDoc: false, hasIssue: false, isPartialBox: false }
        });
      }

      let docSysNormal = 0, docSupp = 0, docPartial = 0, docManual = 0, docNoCode = 0;
      let docHasPartialBox = false;
      const docEarlierDates = [], docLaterDates = [], docCks = [], docFinalRequesters = [];

      for (const { req, res } of entries) {
        const unissued = Math.max(0, req.qty - res.allocated);
        const isManual = !req.materialCode || res.allocated <= 1e-9;
        const isPartial = !isManual && unissued > 1e-6;
        const laterDates = res.matchedDates.filter(d => unifiedDate && d > unifiedDate);
        const earlierThanFile = ds.reqDate ? res.matchedDates.filter(d => d < ds.reqDate) : [];

        const finalRequester =
          (req.requester && req.requester !== '未填')
            ? req.requester
            : (res.matchedSysRequesters.length
                ? res.matchedSysRequesters.join('、')
                : (docSysRequesters.length ? docSysRequesters.join('、') : '未填'));

        if (finalRequester && finalRequester !== '未填') {
          for (const rp of finalRequester.split('、')) {
            if (rp && rp !== '未填' && !docFinalRequesters.includes(rp)) docFinalRequesters.push(rp);
          }
        }
        for (const ck of res.matchedCks) { if (!docCks.includes(ck)) docCks.push(ck); }
        for (const d of earlierThanFile) { if (!docEarlierDates.includes(d)) docEarlierDates.push(d); }
        for (const d of laterDates) { if (!docLaterDates.includes(d)) docLaterDates.push(d); }

        let statusText, statusColor;
        if (isManual) {
          statusText = '手工单'; statusColor = 'red'; docManual++; manualRows++;
        } else if (laterDates.length > 0) {
          statusText = isPartial
            ? `手工单已补单(部分)(${laterDates.join('/')})`
            : `手工单已补单(${laterDates.join('/')})`;
          statusColor = 'yellow'; docSupp++; suppRows++;
          if (isPartial) { docPartial++; partialRows++; }
        } else if (isPartial) {
          statusText = '部分出库'; statusColor = 'orange'; docSysNormal++; docPartial++; partialRows++;
        } else {
          statusText = '系统出库单'; statusColor = 'green'; docSysNormal++; sysNormalRows++;
        }

        const issues = [];
        let issueColor = '';
        const setIssueColor = c => { if (!issueColor) issueColor = c; };
        if (earlierThanFile.length > 0) {
          issues.push(`出库早于文件日期(文件:${ds.reqDate},出库:${earlierThanFile.join('/')})`);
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
        if (!req.materialCode) {
          issues.push('无物料编码');
          setIssueColor('purple');
          docNoCode++;
        }
        if (hasSwappedFix) {
          issues.push('单位数量填反已修正');
          setIssueColor('purple');
        }

        if (issues.length > 0) issueRows++;
        const outNoDisplay = res.matchedCks.length ? res.matchedCks.join('、') : '手工单';
        const isPartialBox = Boolean(req.normBox && partialBoxSet.has(req.normBox));
        if (isPartialBox) docHasPartialBox = true;
        const remarkText = isPartialBox ? '同一唛头部分出库' : '';

        detailRows.push({
          cells: [
            String(detailSeq++), unifiedDate, req.department, finalRequester, statusText, outNoDisplay,
            req.materialCode, req.materialName, req.spec, req.unit,
            fmtNum(req.qty), fmtNum(res.allocated), fmtNum(unissued),
            req.boxMark, req.purpose, remarkText, issues.join('；')
          ],
          meta: {
            isSep: false, statusColor, remarkColor: isPartialBox ? 'orange' : '', issueColor,
            dateColor: earlierThanFile.length > 0 ? 'blue' : '',
            isLegacyDoc, hasIssue: issues.length > 0, isPartialBox
          }
        });
      }

      let docStatusText, docStatusColor;
      if (docSysNormal === ds.itemCount && docPartial === 0 && ds.itemCount > 0) {
        docStatusText = '系统出库单'; docStatusColor = 'green';
      } else if (docSysNormal === 0 && docSupp === 0) {
        docStatusText = '手工单'; docStatusColor = 'red';
      } else if (docSupp > 0) {
        docStatusText = '含跨日补单'; docStatusColor = 'yellow';
      } else {
        docStatusText = '部分出库/混合'; docStatusColor = 'orange';
      }

      const docIssues = [];
      let docIssueColor = '';
      const setDocIssueColor = c => { if (!docIssueColor) docIssueColor = c; };
      if (docEarlierDates.length > 0) { docIssues.push(`出库早于文件日期(文件:${ds.reqDate},出库:${docEarlierDates.join('/')})`); setDocIssueColor('blue'); }
      if (docLaterDates.length > 0) { docIssues.push(`手工单已补单(${docLaterDates.join('/')})`); setDocIssueColor('yellow'); }
      if (docPartial > 0) { docIssues.push(`部分出库(${docPartial}行)`); setDocIssueColor('orange'); }
      if (isLegacyDoc) { docIssues.push('历史旧页(非2026/非OST)'); setDocIssueColor('purple'); }
      if (docNoCode > 0) { docIssues.push(`无物料编码(${docNoCode}行)`); setDocIssueColor('purple'); }
      if (hasSwappedFix) { docIssues.push('单位数量填反已修正'); setDocIssueColor('purple'); }

      const docRequesterStr =
        (ds.requesters && ds.requesters !== '未填')
          ? ds.requesters
          : (docFinalRequesters.length ? docFinalRequesters.join('、') : '未填');

      fileSummaryRows.push({
        cells: [
          String(bIdx + 1), unifiedDate, ds.reqDate, ds.department, docRequesterStr, docStatusText,
          docCks.length ? docCks.join('、') : '手工单', ds.reqNo, ds.docType,
          String(ds.itemCount), String(docSysNormal), String(docSupp), String(docManual),
          sourceLabel, docIssues.join('；')
        ],
        meta: {
          isSep: false, statusColor: docStatusColor, issueColor: docIssueColor,
          dateColor: docEarlierDates.length > 0 ? 'blue' : '',
          isLegacyDoc, hasIssue: docIssues.length > 0, isPartialBox: docHasPartialBox
        }
      });
    });

    let sysSkippedCount = 0;
    sysRows.forEach((sr, i) => {
      if (sr.qty > 0 && sysRemaining[i] > 1e-9) sysSkippedCount++;
    });

    return {
      detailRows, fileSummaryRows, realDetailCount: detailSeq - 1,
      sysNormalRows, suppRows, partialRows, manualRows, issueRows, sysSkippedCount
    };
  }

  // =========================================================================
  // 6. 6 色原生 ExcelJS (.xlsx) 导出 + CSV 导出 + 文件夹递归拖放
  // =========================================================================
  function rowCells(r) { return Array.isArray(r) ? r : r.cells; }
  function rowMeta(r) { return Array.isArray(r) ? null : r.meta; }

  function getCellColorKey(tabKey, colIdx, val, meta) {
    if (!meta || meta.isSep) return '';
    if (tabKey === 'details') {
      if (colIdx === 1 && meta.dateColor) return meta.dateColor;
      if (colIdx === 4 && meta.statusColor) return meta.statusColor;
      if (colIdx === 5) {
        if (val === '手工单') return 'red';
        if (meta.statusColor === 'yellow') return 'yellow';
      }
      if (colIdx === 15 && meta.remarkColor) return meta.remarkColor;
      if (colIdx === 16 && meta.issueColor) return meta.issueColor;
    } else if (tabKey === 'fileSummary') {
      if (colIdx === 1 && meta.dateColor) return meta.dateColor;
      if (colIdx === 5 && meta.statusColor) return meta.statusColor;
      if (colIdx === 6 && val === '手工单') return 'red';
      if (colIdx === 14 && meta.issueColor) return meta.issueColor;
    }
    return '';
  }

  async function exportLedgerXlsx() {
    if (!state.hasRun || state.blockedByStrict) return;
    const sheetsCfg = [
      { tabKey: 'details', title: TAB_TITLES.details, headers: HEADERS.details, widths: COL_WIDTHS_EXCEL.details, rows: state.details },
      { tabKey: 'fileSummary', title: TAB_TITLES.fileSummary, headers: HEADERS.fileSummary, widths: COL_WIDTHS_EXCEL.fileSummary, rows: state.fileSummary }
    ];
    if (state.errors.length) {
      sheetsCfg.push({ tabKey: 'errors', title: TAB_TITLES.errors, headers: HEADERS.errors, widths: COL_WIDTHS_EXCEL.errors, rows: state.errors });
    }
    const todayTag = new Date().toISOString().slice(0, 10);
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
        a.href = url;
        a.download = outName;
        document.body.appendChild(a);
        a.click();
        setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
        U.toast(`✅ 已导出《${outName}》（6 色标注 + 文件空行 + 全列文本锁前导 0）`, 'success');
        return;
      } catch (err) {
        console.warn('[OST Ledger ExcelJS fallback]', err);
      }
    }
    // 兜底导出
    U.exportWorkbook(
      sheetsCfg.map(sc => ({
        name: sc.title,
        headers: sc.headers,
        rows: sc.rows.map(r => rowCells(r)),
        textCols: sc.headers.map((_, i) => i)
      })),
      outName
    );
    U.toast(`✅ 已导出《${outName}》`, 'success');
  }

  function exportCsv(filename, headers, rows) {
    const csvEsc = v => {
      const s = String(v ?? '');
      return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    };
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
    if (!items || !items.length || !items[0].webkitGetAsEntry) {
      return Array.from((dataTransfer && dataTransfer.files) || []);
    }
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

  function mergeFiles(existing, incoming) {
    const map = new Map();
    for (const f of existing) map.set((f._relPath || f.webkitRelativePath || f.name) + ':' + f.size, f);
    for (const f of incoming) map.set((f._relPath || f.webkitRelativePath || f.name) + ':' + f.size, f);
    return Array.from(map.values());
  }

  // =========================================================================
  // 7. 批量执行入口
  // =========================================================================
  async function runBatch(root) {
    if (!reqFiles.length) {
      U.toast('请先在左侧选择领料单文件（总账严格以领料单为准）', 'warn');
      return;
    }
    const btnRun = root.querySelector('#ol-run');
    if (btnRun) { btnRun.disabled = true; btnRun.textContent = '⏳ 正在解析校验...'; }

    try {
      const errors = [];
      const docSummaries = [];
      const reqItems = [];
      const sysRows = [];
      const autoSysNames = [];
      const loadedSysFileKeys = new Set();

      // 1. 解析右侧明确导入的系统《材料出库单》
      for (const sf of sysFiles) {
        const fKey = `${sf.name}:${sf.size}`;
        loadedSysFileKeys.add(fKey);
        try {
          const sheets = await readTableFile(sf);
          let got = 0, looksLikeIndex = false, preview = '';
          for (const { grid } of sheets) {
            if (isEmptyGrid(grid)) continue;
            if (!preview) preview = gridPreview(grid);
            const headStr = grid.slice(0, 3).map(r => r.join('')).join('');
            if (headStr.includes('出库单号') && headStr.includes('明细行数') && !headStr.includes('材料编码')) {
              looksLikeIndex = true;
            }
            const parsedSys = parseSystemOutGrid(grid);
            for (const row of parsedSys) sysRows.push(row);
            got += parsedSys.length;
          }
          if (got === 0) {
            if (looksLikeIndex) {
              errors.push([sf.name, '-', '这是按单号汇总的《系统出库单索引表》（无物料编码和数量明细）。请在右侧放入原始《材料出库单》明细表（如 材料出库单列表.XLS）！', preview]);
            } else {
              errors.push([sf.name, '-', '系统材料出库单未识别到有效表头或有效出库明细（需包含 出库单号/材料编码/数量 列）', preview]);
            }
          }
        } catch (err) {
          errors.push([sf.name, '-', `系统出库单读取失败：${err.message || err}`, '']);
        }
      }

      // 2. 解析左侧领料单（自动分流混入的系统《材料出库单》）
      for (const f of reqFiles) {
        const relPath = f._relPath || f.webkitRelativePath || f.name;
        if (f.name.startsWith('~$') || f.name.startsWith('OST核对输出_') || f.name.startsWith('OST领料总账') || f.name.startsWith('OST领料_')) continue;
        const fKey = `${f.name}:${f.size}`;
        if (loadedSysFileKeys.has(fKey)) continue;

        const ext = fileExt(f.name);
        if (!['.xlsx', '.xls', '.csv'].includes(ext)) {
          errors.push([relPath, '-', `不允许的文件类型（仅允许 .xlsx/.xls/.csv 的指定领料单），发现：${ext || '无扩展名'}`, '']);
          continue;
        }

        let sheets;
        try { sheets = await readTableFile(f); }
        catch (err) { errors.push([relPath, '-', `文件读取失败：${err.message || err}`, '']); continue; }

        let nonEmptyFound = false, validDocsInBook = 0, autoSysInBook = 0;
        const pendingAuxErrors = [];

        for (const { sheetName, grid } of sheets) {
          if (isEmptyGrid(grid)) continue;
          nonEmptyFound = true;
          const { tmpl, reason } = detectTemplateStrict(grid);
          if (!tmpl) {
            const maybeSys = parseSystemOutGrid(grid);
            if (maybeSys.length > 0) {
              for (const row of maybeSys) sysRows.push(row);
              autoSysInBook += maybeSys.length;
              loadedSysFileKeys.add(fKey);
              continue;
            }
            if (isAuxiliaryStaffSheet(grid)) {
              pendingAuxErrors.push([relPath, sheetName, reason, gridPreview(grid)]);
            } else {
              errors.push([relPath, sheetName, reason, gridPreview(grid)]);
            }
            continue;
          }

          let parsedList;
          if (tmpl === 'OST380') parsedList = parseOst380Sheet(grid, relPath, sheetName);
          else if (tmpl === 'OST150') parsedList = parseOst150Sheet(grid, relPath, sheetName);
          else parsedList = parseManualBorrowSheet(grid, relPath, sheetName);

          const nonZeroDocs = parsedList.filter(d => d.summary.itemCount > 0);
          if (!nonZeroDocs.length) {
            errors.push([relPath, sheetName, `识别为 ${tmpl}，但未提取到任何有效物料明细行`, gridPreview(grid)]);
            continue;
          }
          validDocsInBook += nonZeroDocs.length;
          for (const d of nonZeroDocs) {
            docSummaries.push(d.summary);
            for (const it of d.items) reqItems.push(it);
          }
        }

        if (autoSysInBook > 0) autoSysNames.push(`${relPath}（${autoSysInBook}行）`);
        if (validDocsInBook === 0 && autoSysInBook === 0 && pendingAuxErrors.length > 0) {
          for (const pe of pendingAuxErrors) errors.push(pe);
        }
        if (!nonEmptyFound) {
          errors.push([relPath, '-', '空文件（所有工作表均无内容）', '']);
        }
      }

      // 3. 执行总账核对
      const rec = reconcile(docSummaries, reqItems, sysRows);
      const sysDocSet = new Set(sysRows.map(r => r.ckNo));

      state.errors = errors;
      state.details = rec.detailRows;
      state.fileSummary = rec.fileSummaryRows;
      state.realDetailCount = rec.realDetailCount;
      state.sysNormalRows = rec.sysNormalRows;
      state.suppRows = rec.suppRows;
      state.partialRows = rec.partialRows;
      state.manualRows = rec.manualRows;
      state.issueRows = rec.issueRows;
      state.sysRowCount = sysRows.length;
      state.sysDocCount = sysDocSet.size;
      state.sysSkippedCount = rec.sysSkippedCount;
      state.autoSysNames = autoSysNames;
      state.reqFileNames = reqFiles.map(f => f._relPath || f.webkitRelativePath || f.name);
      state.sysFileNames = sysFiles.map(f => f.name);
      state.hasRun = true;
      state.blockedByStrict = strictMode && errors.length > 0;
      activeTab = errors.length > 0 ? 'errors' : 'details';
      curPage = 1;
      persistLedger();

      U.toast(
        `✅ 领料总账已生成：${state.fileSummary.length} 份文件 / ${state.realDetailCount} 行明细（正常 ${state.sysNormalRows} | 补单 ${state.suppRows} | 手工 ${state.manualRows}${errors.length ? ` | 报错 ${errors.length}` : ''}）`,
        errors.length ? 'warn' : 'success'
      );
      renderPanel(root);
    } catch (err) {
      U.toast('领料总账生成失败：' + (err.message || err), 'error');
      renderPanel(root);
    }
  }

  // =========================================================================
  // 8. 筛选与 UI 渲染（复用工作台可点单元格 / 框选 / 边界自动滚屏 / 列宽拖拽）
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
        if (natureFilter === 'YELLOW' && (!meta || meta.statusColor !== 'yellow')) return false;
        if (natureFilter === 'ORANGE' && (!meta || meta.statusColor !== 'orange')) return false;
        if (natureFilter === 'RED' && (!meta || meta.statusColor !== 'red')) return false;
        if (natureFilter === 'PARTIAL_BOX' && (!meta || !meta.isPartialBox)) return false;
        if (natureFilter === 'ISSUE' && (!meta || !meta.hasIssue)) return false;
      }
      if (q) {
        return rowCells(r).some(cell => String(cell).toLowerCase().includes(q));
      }
      return true;
    });
  }

  function renderFileSummaryText(files, savedNames, emptyText) {
    if (files.length) {
      const names = files.slice(0, 5).map(f => f._relPath || f.webkitRelativePath || f.name).join('；');
      const more = files.length > 5 ? ` 等共 ${files.length} 个文件` : `（共 ${files.length} 个文件）`;
      return `<b>已选 ${files.length} 个文件：</b>${U.escHtml(names)}${more}`;
    }
    if (savedNames && savedNames.length) {
      const names = savedNames.slice(0, 4).join('；');
      return `<span style="color:#475569;">上次已核对 ${savedNames.length} 个文件（${U.escHtml(names)}${savedNames.length > 4 ? ' 等' : ''}）· 如需重新核对请再次拖入</span>`;
    }
    return emptyText;
  }

  function renderPanel(container) {
    if (!container) return;
    const filtered = state.hasRun ? getFilteredRows(activeTab) : [];
    const dataCount = filtered.filter(r => !(rowMeta(r) && rowMeta(r).isSep)).length;
    const canExport = state.hasRun && !state.blockedByStrict;
    const canExportCur = state.hasRun && (!state.blockedByStrict || activeTab === 'errors');

    const pillBtn = (key, label) => {
      const active = natureFilter === key;
      return `<button type="button" class="btn-sm ol-filter-pill" data-filter="${key}" style="border-radius:999px;${active ? 'background:#1d4ed8;color:#fff;border-color:#1d4ed8;font-weight:700;' : 'background:#fff;color:#334155;border-color:#cbd5e1;'}">${label}</button>`;
    };

    container.innerHTML = `
      <div class="panel">
        <div class="panel-title">
          <span>📒 OST 领料总账与系统出库核对（v4.1）</span>
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <span class="pill pill-blue">严格 LEFT JOIN · 附箱件清单优先 · 6 色标注</span>
            ${state.hasRun ? `<button type="button" class="btn-sm" id="ol-clear-all" style="color:#b91c1c;border-color:#fecaca;background:#fef2f2;">🗑️ 清空总账</button>` : ''}
          </div>
        </div>

        <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(320px,1fr));gap:12px;margin-bottom:12px;">
          <!-- 左：批量领料单/手工单 -->
          <div id="ol-drop-req" style="border:2px dashed #93c5fd;border-radius:10px;padding:12px 14px;background:#f8fafc;cursor:pointer;transition:all .15s;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
              <b style="font-size:13px;color:#0f172a;">1. 领料单 / 手工单（支持多文件 & 整文件夹拖入）</b>
              <button type="button" class="btn-sm" id="ol-clr-req" ${!reqFiles.length ? 'disabled' : ''}>清空</button>
            </div>
            <div style="font-size:11.5px;color:#64748b;margin-bottom:8px;">支持 OST380/150横版（自动展开附箱件清单）｜OST1x150申报单｜物资领用单手工单（双联去重）；混入系统出库单自动分流</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <button type="button" class="btn btn-primary" id="ol-pick-req-files">📂 框选多个领料单</button>
              <button type="button" class="btn" id="ol-pick-req-folder">📁 选择整个文件夹（含子目录）</button>
            </div>
            <input type="file" id="ol-in-req-files" multiple accept=".xlsx,.xls,.csv" class="hidden-input" />
            <input type="file" id="ol-in-req-folder" webkitdirectory directory multiple class="hidden-input" />
            <div id="ol-req-status" style="font-size:11.5px;color:#475569;background:#fff;border:1px solid #e2e8f0;border-radius:6px;padding:6px 9px;max-height:58px;overflow:auto;">
              ${renderFileSummaryText(reqFiles, state.reqFileNames, '尚未选择领料单文件（可直接将文件或文件夹拖到此框）')}
            </div>
          </div>

          <!-- 右：系统材料出库单 -->
          <div id="ol-drop-sys" style="border:2px dashed #6ee7b7;border-radius:10px;padding:12px 14px;background:#f0fdf4;cursor:pointer;transition:all .15s;">
            <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;margin-bottom:6px;">
              <b style="font-size:13px;color:#065f46;">2. 系统《材料出库单》明细表（核对底库）</b>
              <button type="button" class="btn-sm" id="ol-clr-sys" ${!sysFiles.length ? 'disabled' : ''}>清空</button>
            </div>
            <div style="font-size:11.5px;color:#047857;margin-bottom:8px;">匹配到的标【系统出库单】并带出 CK 单号，未匹配归【手工单】，系统单多出来的自动跳过不进总账</div>
            <div style="display:flex;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
              <button type="button" class="btn" id="ol-pick-sys-files" style="background:#059669;color:#fff;border-color:#059669;">📥 选择原始《材料出库单》明细表</button>
            </div>
            <input type="file" id="ol-in-sys-files" multiple accept=".xlsx,.xls,.csv" class="hidden-input" />
            <div id="ol-sys-status" style="font-size:11.5px;color:#065f46;background:#fff;border:1px solid #bbf7d0;border-radius:6px;padding:6px 9px;max-height:58px;overflow:auto;">
              ${renderFileSummaryText(sysFiles, state.sysFileNames, '未选择系统出库单（如不选，所有领料单暂记为手工单）')}
            </div>
          </div>
        </div>

        <div class="toolbar" style="margin-bottom:10px;">
          <button type="button" class="btn btn-primary" id="ol-run" style="font-weight:700;">⚡ 生成总账（严格校验 + 挑选出库单）</button>
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;font-weight:600;color:#334155;cursor:pointer;">
            <input type="checkbox" id="ol-strict" ${strictMode ? 'checked' : ''} />
            <span>严格模式（遇非允许格式拦截导出）</span>
          </label>
          <span style="flex:1"></span>
          <button type="button" class="btn" id="ol-copy-cur" ${!canExportCur || !dataCount ? 'disabled' : ''}>📋 复制当前表</button>
          <button type="button" class="btn btn-success" id="ol-exp-xlsx" ${!canExport ? 'disabled' : ''}>💾 导出《OST领料总账.xlsx》(6色)</button>
          <button type="button" class="btn" id="ol-exp-csv" ${!canExportCur ? 'disabled' : ''}>📄 当前页 CSV</button>
          ${state.errors.length ? `<button type="button" class="btn" id="ol-exp-err" style="background:#fee2e2;color:#991b1b;border-color:#fca5a5;">⚠️ 报错清单 CSV (${state.errors.length})</button>` : ''}
        </div>

        ${state.errors.length > 0 ? `
          <div style="margin-bottom:10px;padding:10px 14px;border-radius:8px;border:1px solid #fca5a5;background:#fee2e2;color:#991b1b;font-size:12.5px;font-weight:600;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
            <span>${state.blockedByStrict
              ? `⛔【严格校验拦截】发现 ${state.errors.length} 处非允许格式或异常文件！已禁止导出总账，请清理异常文件或取消勾选“严格模式”。`
              : `⚠️【格式报错提醒】发现 ${state.errors.length} 处非允许格式或异常文件（当前已跳过异常，仅生成合规单总账）。`}</span>
            <button type="button" class="btn-sm" id="ol-jump-err" style="background:#dc2626;color:#fff;border-color:#dc2626;">查看报错清单</button>
          </div>
        ` : ''}

        ${state.hasRun && state.sysRowCount === 0 ? `
          <div style="margin-bottom:10px;padding:10px 14px;border-radius:8px;border:1px solid #fde68a;background:#fef3c7;color:#92400e;font-size:12.5px;font-weight:600;">
            ⚠️【未读入系统《材料出库单》明细】当前无系统出库数据可供比对，所有领料单暂标为“手工单”。请将原始《材料出库单》明细表（如 材料出库单列表.XLS，不是索引汇总表）拖入右侧框后再点生成总账！
          </div>
        ` : (state.hasRun && state.autoSysNames.length > 0 ? `
          <div style="margin-bottom:10px;padding:9px 14px;border-radius:8px;border:1px solid #bbf7d0;background:#dcfce7;color:#166534;font-size:12.5px;font-weight:600;">
            ✅【已自动识别系统《材料出库单》】从左侧文件夹自动分流：${U.escHtml(state.autoSysNames.join('、'))}，已用于按物料编码核对出库单号。
          </div>
        ` : '')}

        <div class="kpi-grid" style="grid-template-columns:repeat(auto-fit,minmax(160px,1fr));margin-bottom:12px;">
          <div class="kpi-card blue"><div class="kpi-label">总账文件 / 明细行</div><div class="kpi-val">${state.fileSummary.length} / ${state.realDetailCount}</div></div>
          <div class="kpi-card green"><div class="kpi-label">系统正常出库行</div><div class="kpi-val">${state.sysNormalRows}</div></div>
          <div class="kpi-card orange"><div class="kpi-label">跨日补单 / 部分出库</div><div class="kpi-val">${state.suppRows} / ${state.partialRows}</div></div>
          <div class="kpi-card red"><div class="kpi-label">手工单行（未出库）</div><div class="kpi-val">${state.manualRows}</div></div>
          <div class="kpi-card ${state.errors.length ? 'red' : 'blue'}"><div class="kpi-label">异常标注 / 格式报错</div><div class="kpi-val">${state.issueRows} / ${state.errors.length}</div></div>
          <div class="kpi-card"><div class="kpi-label">系统原单（已跳过多余）</div><div class="kpi-val" style="font-size:15px;">${state.sysDocCount}单/${state.sysRowCount}行 (跳${state.sysSkippedCount})</div></div>
        </div>

        <!-- 子视图切换 + 6 色图例 -->
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:8px;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn ${activeTab === 'details' ? 'btn-primary' : ''}" id="ol-tab-details">📋 总账明细 (${state.realDetailCount})</button>
            <button type="button" class="btn ${activeTab === 'fileSummary' ? 'btn-primary' : ''}" id="ol-tab-summary">📁 按文件汇总 (${state.fileSummary.length})</button>
            <button type="button" class="btn ${activeTab === 'errors' ? 'btn-primary' : ''}" id="ol-tab-errors" style="${state.errors.length && activeTab !== 'errors' ? 'background:#fee2e2;color:#991b1b;border-color:#fca5a5;' : ''}">⚠️ 格式报错 (${state.errors.length})</button>
          </div>
          <div style="display:flex;gap:8px;flex-wrap:wrap;font-size:11.5px;color:#475569;align-items:center;">
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#dcfce7;border:1px solid #86efac;margin-right:3px;"></i>系统出库单</span>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#fef9c3;border:1px solid #fde047;margin-right:3px;"></i>跨日补单</span>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#dbeafe;border:1px solid #93c5fd;margin-right:3px;"></i>早于文件日</span>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#ffedd5;border:1px solid #fdba74;margin-right:3px;"></i>部分/同唛头部分</span>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#fee2e2;border:1px solid #fca5a5;margin-right:3px;"></i>手工单</span>
            <span><i style="display:inline-block;width:10px;height:10px;border-radius:2px;background:#f3e8ff;border:1px solid #d8b4fe;margin-right:3px;"></i>旧页/无编码/填反</span>
          </div>
        </div>

        <div class="toolbar" style="margin-bottom:8px;">
          <input type="text" id="ol-search" value="${U.escHtml(searchQuery)}" placeholder="🔍 搜日期 / 单位 / 领料人 / 出库单号 / 编码 / 唛头 / 异常..." style="min-width:260px;flex:1;max-width:360px;" />
          ${activeTab !== 'errors' ? `
            <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
              ${pillBtn('ALL', '全部')}
              ${pillBtn('GREEN', '系统出库单')}
              ${pillBtn('YELLOW', '手工单已补单')}
              ${pillBtn('ORANGE', '部分出库')}
              ${pillBtn('RED', '手工单')}
              ${pillBtn('PARTIAL_BOX', '同一唛头部分出库')}
              ${pillBtn('ISSUE', '仅看有异常标注')}
            </div>
          ` : ''}
          <span style="font-size:12px;color:#64748b;margin-left:auto;">命中 <b>${dataCount}</b> 条</span>
        </div>

        <div id="ol-table-box"></div>
      </div>
    `;

    // 绑定上传 & 拖拽事件
    const inReqFiles = container.querySelector('#ol-in-req-files');
    const inReqFolder = container.querySelector('#ol-in-req-folder');
    const inSysFiles = container.querySelector('#ol-in-sys-files');
    const dropReq = container.querySelector('#ol-drop-req');
    const dropSys = container.querySelector('#ol-drop-sys');

    container.querySelector('#ol-pick-req-files').onclick = e => { e.stopPropagation(); inReqFiles.click(); };
    container.querySelector('#ol-pick-req-folder').onclick = e => { e.stopPropagation(); inReqFolder.click(); };
    dropReq.onclick = e => { if (!e.target.closest('button')) inReqFiles.click(); };
    container.querySelector('#ol-pick-sys-files').onclick = e => { e.stopPropagation(); inSysFiles.click(); };
    dropSys.onclick = e => { if (!e.target.closest('button')) inSysFiles.click(); };

    inReqFiles.onchange = () => {
      reqFiles = mergeFiles(reqFiles, Array.from(inReqFiles.files || []));
      inReqFiles.value = '';
      renderPanel(container);
    };
    inReqFolder.onchange = () => {
      reqFiles = mergeFiles(reqFiles, Array.from(inReqFolder.files || []));
      inReqFolder.value = '';
      renderPanel(container);
    };
    inSysFiles.onchange = () => {
      sysFiles = mergeFiles(sysFiles, Array.from(inSysFiles.files || []));
      inSysFiles.value = '';
      renderPanel(container);
    };

    const bindDrop = (el, onFiles) => {
      el.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); el.style.borderColor = '#1d4ed8'; el.style.background = '#eff6ff'; });
      el.addEventListener('dragleave', () => { el.style.borderColor = ''; el.style.background = ''; });
      el.addEventListener('drop', async e => {
        e.preventDefault(); e.stopPropagation();
        el.style.borderColor = ''; el.style.background = '';
        const files = await collectDroppedFiles(e.dataTransfer);
        if (files.length) onFiles(files);
      });
    };
    bindDrop(dropReq, files => { reqFiles = mergeFiles(reqFiles, files); renderPanel(container); U.toast(`📂 已添加 ${files.length} 个领料单文件（当前共 ${reqFiles.length} 个）`, 'info'); });
    bindDrop(dropSys, files => { sysFiles = mergeFiles(sysFiles, files); renderPanel(container); U.toast(`📥 已添加 ${files.length} 个系统出库单文件`, 'info'); });

    container.querySelector('#ol-clr-req').onclick = e => { e.stopPropagation(); reqFiles = []; renderPanel(container); };
    container.querySelector('#ol-clr-sys').onclick = e => { e.stopPropagation(); sysFiles = []; renderPanel(container); };
    const btnClrAll = container.querySelector('#ol-clear-all');
    if (btnClrAll) btnClrAll.onclick = () => {
      reqFiles = []; sysFiles = [];
      Object.assign(state, {
        details: [], fileSummary: [], errors: [], realDetailCount: 0, sysNormalRows: 0,
        suppRows: 0, partialRows: 0, manualRows: 0, issueRows: 0, sysRowCount: 0,
        sysDocCount: 0, sysSkippedCount: 0, autoSysNames: [], reqFileNames: [], sysFileNames: [],
        hasRun: false, blockedByStrict: false
      });
      persistLedger();
      renderPanel(container);
      U.toast('🗑️ 已清空 OST 领料总账', 'info');
    };

    container.querySelector('#ol-run').onclick = () => runBatch(container);
    container.querySelector('#ol-strict').onchange = e => {
      strictMode = !!e.target.checked;
      state.blockedByStrict = strictMode && state.errors.length > 0;
      persistLedger();
      renderPanel(container);
    };

    const btnJumpErr = container.querySelector('#ol-jump-err');
    if (btnJumpErr) btnJumpErr.onclick = () => { activeTab = 'errors'; curPage = 1; renderPanel(container); };

    container.querySelector('#ol-tab-details').onclick = () => { activeTab = 'details'; curPage = 1; renderPanel(container); };
    container.querySelector('#ol-tab-summary').onclick = () => { activeTab = 'fileSummary'; curPage = 1; renderPanel(container); };
    container.querySelector('#ol-tab-errors').onclick = () => { activeTab = 'errors'; curPage = 1; renderPanel(container); };

    const searchIn = container.querySelector('#ol-search');
    let searchTmr = null;
    searchIn.oninput = e => {
      searchQuery = e.target.value;
      curPage = 1;
      clearTimeout(searchTmr);
      searchTmr = setTimeout(() => renderTableInto(container.querySelector('#ol-table-box')), 140);
    };

    container.querySelectorAll('.ol-filter-pill').forEach(btn => {
      btn.onclick = () => {
        natureFilter = btn.dataset.filter;
        curPage = 1;
        renderPanel(container);
      };
    });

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
    const btnExpErr = container.querySelector('#ol-exp-err');
    if (btnExpErr) btnExpErr.onclick = () => {
      exportCsv('OST核对输出_格式报错清单.csv', HEADERS.errors, state.errors);
      U.toast('✅ 已导出格式报错清单 CSV', 'success');
    };

    renderTableInto(container.querySelector('#ol-table-box'));
  }

  function renderTableInto(box) {
    if (!box) return;
    if (!state.hasRun) {
      box.innerHTML = `<div style="padding:36px 16px;text-align:center;color:#64748b;background:#f8fafc;border:1px dashed #cbd5e1;border-radius:10px;font-size:12.5px;">
        暂无总账数据。请将大批领料单（或整个文件夹）拖入左侧，将系统原始《材料出库单》明细表拖入右侧，点击「⚡ 生成总账」即可自动建账并按 6 色标注。
      </div>`;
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
        if (meta && meta.isSep) return 'ost-lg-sep-row';
        return '';
      },
      cellRenderFn: (val, _row, absIdx, colIdx) => {
        const meta = rowMeta(filtered[absIdx]);
        if (meta && meta.isSep) return '';
        const text = U.escHtml(val);
        if (!val) return '';
        const ck = getCellColorKey(tabSnap, colIdx, String(val), meta);
        if (ck && COLOR_MAP[ck]) {
          const cm = COLOR_MAP[ck];
          return `<span style="display:inline-block;padding:1px 7px;border-radius:4px;font-size:11.5px;font-weight:700;background:${cm.bg};color:${cm.fg};">${text}</span>`;
        }
        return text;
      },
      onPageChange: pg => { curPage = pg; renderTableInto(box); }
    });
  }

  window.OstLedgerV41 = {
    async mount(container) {
      await ensureHydrated();
      renderPanel(container);
    },
    addDroppedFiles(files, container) {
      const toSys = [];
      const toReq = [];
      for (const f of files) {
        if (/材料出库单|出库单列表/i.test(f.name || '')) toSys.push(f);
        else toReq.push(f);
      }
      if (toSys.length) sysFiles = mergeFiles(sysFiles, toSys);
      if (toReq.length) reqFiles = mergeFiles(reqFiles, toReq);
      if (container) renderPanel(container);
      U.toast(`📂 已载入领料单 ${toReq.length} 份${toSys.length ? ` / 系统出库单 ${toSys.length} 份` : ''}，点「⚡ 生成总账」即可开始核对`, 'info');
    },
    // 供全站全局搜索 (Ctrl+K) 检索已生成的领料总账
    getSearchableRows() {
      return (state.details || []).filter(r => !(rowMeta(r) && rowMeta(r).isSep)).map(r => rowCells(r));
    }
  };
})();
