/**
 * 模块：辅料仓出库（归属「1. 日常开单」，支持 HJF / KPS 双公司）
 * 规则：
 * - 固定 21 项生产辅材目录（17 项蓝色按月 / 4 项黄色按周），黄沙编码补前导 0 -> 05000013201。
 * - 脱模剂包装系数按公司区分：HJF 1.2 吨/包，KPS 1.3 吨/包。
 * - 生产领用（7 项默认，可逐项切换）：1 份拆 4 炉（HJF 电炉一 1~4 / 电炉二 5~8；KPS 电炉三 9~12 / 电炉四 13~16 / 电炉五 17~20），
 *   使用位置「大宗物资出库」，收支项目留空，项目号与 HJF/KPS 主出库规则一致；备注格式：X号炉生产使用 X包 共XX包 周/月用量 YYYY-MM-DD。
 * - 长期资产（11 项）与普通辅料（3 项）：默认 1 行，收支项目留空；包装单位存在时写 X包/捆，单位为 个/把/纯吨 时不写包数。
 * - 除不尽总包数默认均衡整数自动分配（如 84->21/21/21/21，75->19/19/19/18，25->7/6/6/6），且支持逐炉手改实时重算。
 * - 入账直接写入 HJF_Ledger_DB_v292 / KPS_Ledger_DB_v1 主总账并自动扣减实时现存量（支持批次回滚与 30 天回收站）。
 * - 隔离边界：不改动 hjf_lab_embed.html / kps_lab_embed.html 既有导入核算规则；仅同步读取其现存量与回写总账。
 */
(function () {
  'use strict';

  const U = WB.Utils;
  const STORE_KEY = 'aux_outbound_v1';

  const HEADERS_14 = [
    '车间', '领料人', '仓库', '物料编码', '物资名称', '数量', '单位',
    '实际项目号', '生产线', '使用位置', '收支项目', '备注', '自取/补单', '特殊情况'
  ];

  const COMPANY_CFG = {
    hjf: {
      id: 'hjf',
      label: 'HJF',
      project: 'HF999999999NT9999',
      defaultLine: '镍铁冶炼共用',
      dbName: 'HJF_Ledger_DB_v292',
      masterKey: 'hjf_master_records_v292',
      stockKey: 'hjf_stock_base_v1',
      d1Key: 'hjf_ledger_db',
      iframeId: 'wb-hjf-iframe',
      workshops: [
        { id: 'f1', dept: '电炉一车间', shortLabel: '电炉一 (1~4)', prefix: 'FURNACE 1', person: '李广', furnaces: [1, 2, 3, 4] },
        { id: 'f2', dept: '电炉二车间', shortLabel: '电炉二 (5~8)', prefix: 'FURNACE 2', person: '葛继伟', furnaces: [5, 6, 7, 8] }
      ]
    },
    kps: {
      id: 'kps',
      label: 'KPS',
      project: 'KP999999999NT9999',
      defaultLine: '公用',
      dbName: 'KPS_Ledger_DB_v1',
      masterKey: 'kps_master_records_v1',
      stockKey: 'kps_stock_base_v1',
      d1Key: 'kps_ledger_db',
      iframeId: 'wb-kps-iframe',
      workshops: [
        { id: 'f3', dept: '电炉三车间', shortLabel: '电炉三 (9~12)', prefix: '电炉三车间 FURNACE 3', person: '徐开通', furnaces: [9, 10, 11, 12] },
        { id: 'f4', dept: '电炉四车间', shortLabel: '电炉四 (13~16)', prefix: '电炉四车间 FURNACE 4', person: '王文杰', furnaces: [13, 14, 15, 16] },
        { id: 'f5', dept: '电炉五车间', shortLabel: '电炉五 (17~20)', prefix: '电炉五车间 FURNACE 5', person: '孙元涛', furnaces: [17, 18, 19, 20] }
      ]
    }
  };

  // 默认 21 项辅料仓物资目录（源自生产辅材常用物资配送表）
  const DEFAULT_CATALOG = [
    { seq: 1,  code: '05000013586', name: '铁口钻头Φ36',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 140,  f2: 100,   f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' },
    { seq: 2,  code: '05000099795', name: '铁口钻头Φ42',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 100,  f2: 200,   f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' },
    { seq: 3,  code: '05000013590', name: '渣口钻头Φ52',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 0,    f2: 0,     f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' },
    { seq: 4,  code: '05000013589', name: '渣口钻头Φ60',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 10,   f2: 6,     f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' },
    { seq: 5,  code: '05000013588', name: '渣口钻头Φ70',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 0,    f2: 0,     f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' },
    { seq: 6,  code: '05000099793', name: '渣口钻头Φ80',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 20,   f2: 0,     f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' },
    { seq: 7,  code: '05000090788', name: '渣口钻头Φ90',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 100,  f2: 200,   f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' },
    { seq: 8,  code: '09000019678', name: '铁口钻杆',       unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 24,   f2: 16,    f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' },
    { seq: 9,  code: '05000112675', name: '渣口钻杆',       unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 56,   f2: 80,    f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' },
    { seq: 10, code: '03000003120', name: '电极糊',         unit: '吨', cycle: 'weekly',  cat: 'prod',   split4: true,  packUnit: '包', factor: { hjf: 1,    kps: 1    }, defQty: { f1: 75,   f2: 84,    f3: 0, f4: 0, f5: 0 }, specNote: '1吨/包',                 special: 'P8' },
    { seq: 11, code: '03000003121', name: '脱模剂',         unit: '吨', cycle: 'weekly',  cat: 'prod',   split4: true,  packUnit: '包', factor: { hjf: 1.2,  kps: 1.3  }, defQty: { f1: 50,   f2: 60,    f3: 0, f4: 0, f5: 0 }, specNote: 'HJF:1.2吨/包 KPS:1.3吨/包', special: '' },
    { seq: 12, code: '03000003150', name: '铁沟料',         unit: '吨', cycle: 'monthly', cat: 'prod',   split4: true,  packUnit: '包', factor: { hjf: 1.1,  kps: 1.1  }, defQty: { f1: 11,   f2: 0,     f3: 0, f4: 0, f5: 0 }, specNote: '1.1吨/包',               special: '' },
    { seq: 13, code: '05000123242', name: '吹氧管Φ16',     unit: '米', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '捆', factor: { hjf: 2520, kps: 2520 }, defQty: { f1: 8,    f2: 2,     f3: 0, f4: 0, f5: 0 }, specNote: '2520米/捆',              special: '一捆2.44吨2520米' },
    { seq: 14, code: '05000046870', name: '圆钢Φ20',       unit: '吨', cycle: 'monthly', cat: 'normal', split4: false, packUnit: '捆', factor: { hjf: 3.02, kps: 3.02 }, defQty: { f1: 8,    f2: 2,     f3: 0, f4: 0, f5: 0 }, specNote: '3.02吨/捆',              special: '' },
    { seq: 15, code: '03000003126', name: '铸铁模',         unit: '个', cycle: 'monthly', cat: 'prod',   split4: true,  packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 90,   f2: 100,   f3: 0, f4: 0, f5: 0 }, specNote: '每框架/5T/48个',         special: '' },
    { seq: 16, code: '03000003149', name: '镁质炮泥',       unit: '吨', cycle: 'weekly',  cat: 'prod',   split4: true,  packUnit: '包', factor: { hjf: 1,    kps: 1    }, defQty: { f1: 30,   f2: 27,    f3: 0, f4: 0, f5: 0 }, specNote: '1吨/包',                 special: '' },
    { seq: 17, code: '03000003118', name: '绿泥',           unit: '吨', cycle: 'monthly', cat: 'prod',   split4: true,  packUnit: '托', factor: { hjf: 1.2,  kps: 1.2  }, defQty: { f1: 4,    f2: 4,     f3: 0, f4: 0, f5: 0 }, specNote: '1.2吨/托',               special: '' },
    { seq: 18, code: '03000003161', name: '保温碳化稻壳',   unit: '吨', cycle: 'weekly',  cat: 'prod',   split4: true,  packUnit: '包', factor: { hjf: 0.4,  kps: 0.4  }, defQty: { f1: 2,    f2: 1,     f3: 0, f4: 0, f5: 0 }, specNote: '0.4吨/包',               special: '' },
    { seq: 19, code: '05000013201', name: '黄沙',           unit: '吨', cycle: 'monthly', cat: 'normal', split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 220,  f2: 181.3, f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' },
    { seq: 20, code: '05000126897', name: '快速测温热电偶', unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 2200, f2: 2400,  f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' },
    { seq: 21, code: '05000043557', name: '铁锹方头',       unit: '把', cycle: 'monthly', cat: 'normal', split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 48,   f2: 48,    f3: 0, f4: 0, f5: 0 }, specNote: '',                       special: '' }
  ];

  const CAT_WH_MAP = {
    prod: '辅料仓生产领用',
    long: '辅料仓长期资产领用',
    normal: '辅料仓'
  };
  const CAT_LABEL_MAP = {
    prod: '生产领用',
    long: '长期资产',
    normal: '常规辅料'
  };

  function cloneDefaultCatalog() {
    return DEFAULT_CATALOG.map(it => ({
      ...it,
      factor: { ...it.factor },
      defQty: { ...it.defQty }
    }));
  }

  function round6(n) {
    const x = Number(n);
    if (!Number.isFinite(x)) return 0;
    return Math.round(x * 1e6) / 1e6;
  }

  function fmtQty(n) {
    const r = round6(n);
    return String(r);
  }

  function normCode(raw) {
    const s = String(raw ?? '').trim().replace(/^'+/, '').replace(/\s+/g, '');
    if (/^[1-9]\d{9}$/.test(s)) return '0' + s;
    return s;
  }

  function parseQtySafe(v) {
    if (typeof U.parseNum === 'function') return U.parseNum(v);
    const n = Number(v);
    return Number.isFinite(n) ? n : 0;
  }

  /**
   * 均衡自动拆分为 4 份：
   * - 整数：84->[21,21,21,21]，75->[19,19,19,18]，50->[13,13,12,12]，25->[7,6,6,6]，1->[1,0,0,0]
   * - 小数：前 3 份按两位小数四舍五入，第 4 份兜底保证总和严格等于 total
   */
  function splitIntoFour(total) {
    const n = round6(parseQtySafe(total));
    if (n <= 0) return [0, 0, 0, 0];
    if (Math.abs(n - Math.round(n)) < 1e-9) {
      const iv = Math.round(n);
      const base = Math.floor(iv / 4);
      const rem = iv - base * 4;
      return [
        base + (rem > 0 ? 1 : 0),
        base + (rem > 1 ? 1 : 0),
        base + (rem > 2 ? 1 : 0),
        base
      ];
    }
    const q = Math.round((n / 4) * 100) / 100;
    const last = round6(n - q * 3);
    return [q, q, q, last];
  }

  function getItemFactor(item, compId) {
    const f = item && item.factor && item.factor[compId];
    const n = Number(f);
    return Number.isFinite(n) && n > 0 ? n : 1;
  }

  function getWsObj(compId, wsId) {
    const cfg = COMPANY_CFG[compId] || COMPANY_CFG.hjf;
    return cfg.workshops.find(w => w.id === wsId) || cfg.workshops[0];
  }

  function getPersonText(ws, customName) {
    const name = String(customName !== undefined ? customName : (ws.person || '')).trim();
    if (!name) return ws.prefix || '';
    if (!ws.prefix) return name;
    if (name.toUpperCase().includes(ws.prefix.toUpperCase())) return name;
    return `${ws.prefix} ${name}`.trim();
  }

  function buildItemRemark(item, opts) {
    const { ws, furnaceNo, allocQty, totalQty, date } = opts;
    const cycleLabel = item.cycle === 'weekly' ? '周用量' : '月用量';
    const hasPack = Boolean(String(item.packUnit || '').trim());
    const datePart = String(date || '').trim();
    const parts = [];
    if (furnaceNo != null) {
      parts.push(`${furnaceNo}号炉生产使用`);
      if (hasPack) {
        parts.push(`${fmtQty(allocQty)}${item.packUnit}`, `共${fmtQty(totalQty)}${item.packUnit}`);
      }
    } else {
      parts.push(`${ws.furnaces.join('.')}号炉生产使用`);
      if (hasPack) {
        parts.push(`${fmtQty(totalQty)}${item.packUnit}`);
      }
    }
    parts.push(cycleLabel);
    if (datePart) parts.push(datePart);
    return parts.join(' ');
  }

  function buildItemSpecial(item, compId) {
    if (item.special) return item.special;
    if (item.code === '03000003121') {
      return compId === 'kps' ? 'KPS:1.3吨/包' : 'HJF:1.2吨/包';
    }
    return '';
  }

  /** 按当前勾选、数量与每炉覆盖生成 14 列标准出库行 */
  function buildDraftRows(cfg) {
    const { compId, ws, date, personName, catalog, selections, qtyMap, allocOverrides } = cfg;
    const comp = COMPANY_CFG[compId] || COMPANY_CFG.hjf;
    const rows = [];
    const person = getPersonText(ws, personName);
    const useDate = String(date || '').trim();

    (catalog || []).forEach(item => {
      const code = normCode(item.code);
      if (!selections[code]) return;
      const factor = getItemFactor(item, compId);
      const hasPack = Boolean(String(item.packUnit || '').trim());
      const warehouse = CAT_WH_MAP[item.cat] || '辅料仓';
      const special = buildItemSpecial(item, compId);

      if (item.split4) {
        const rawTotal = round6(parseQtySafe(qtyMap[code] ?? item.defQty[ws.id] ?? 0));
        const ov = allocOverrides[code];
        const allocs = (Array.isArray(ov) && ov.length === 4)
          ? ov.map(v => round6(parseQtySafe(v)))
          : splitIntoFour(rawTotal);
        const totalPacks = round6(allocs.reduce((s, x) => s + x, 0));
        if (totalPacks <= 0) return;

        ws.furnaces.forEach((fNo, idx) => {
          const a = allocs[idx] || 0;
          if (a <= 0) return;
          const realQty = hasPack ? round6(a * factor) : round6(a);
          rows.push({
            date: useDate,
            dept: ws.dept,
            person,
            warehouse,
            code,
            name: item.name,
            qty: fmtQty(realQty),
            unit: item.unit,
            project: comp.project,
            line: `冶炼${fNo}号炉`,
            usage: '大宗物资出库',
            subject: '', // 按规则收支项目留空
            remark: buildItemRemark(item, { ws, furnaceNo: fNo, allocQty: a, totalQty: totalPacks, date: useDate }),
            pickup: '',
            special
          });
        });
      } else {
        const rawTotal = round6(parseQtySafe(qtyMap[code] ?? item.defQty[ws.id] ?? 0));
        if (rawTotal <= 0) return;
        const realQty = hasPack ? round6(rawTotal * factor) : round6(rawTotal);
        rows.push({
          date: useDate,
          dept: ws.dept,
          person,
          warehouse,
          code,
          name: item.name,
          qty: fmtQty(realQty),
          unit: item.unit,
          project: comp.project,
          line: comp.defaultLine,
          usage: '其他综合物资',
          subject: '', // 按规则收支项目留空
          remark: buildItemRemark(item, { ws, furnaceNo: null, allocQty: rawTotal, totalQty: rawTotal, date: useDate }),
          pickup: '',
          special
        });
      }
    });
    return rows;
  }

  function rowObjTo14(r) {
    return [
      r.dept, r.person, r.warehouse, r.code, r.name, r.qty, r.unit,
      r.project, r.line, r.usage, r.subject, r.remark, r.pickup, r.special
    ];
  }

  // ==================== 状态与持久化 ====================
  const state = {
    _loaded: false,
    activeTab: 'config',
    compId: 'hjf',
    wsByComp: { hjf: 'f1', kps: 'f3' },
    date: U.localTodayStr(),
    personByWs: {},
    cycleFilter: 'all',
    onlySelected: false,
    catalog: cloneDefaultCatalog(),
    selectedByWs: {},      // wsKey(`${compId}:${wsId}`) -> { [code]: boolean }
    qtyByWs: {},           // wsKey -> { [code]: number }
    allocByWs: {},         // wsKey -> { [code]: [a1, a2, a3, a4] }
    batches: [],           // [{ id, createdAt, compId, wsId, dept, date, person, rowsCount, totalSummary, rows }]
    previewPage: 1,
    historyPage: 1,
    stockCache: { hjf: { map: new Map(), loaded: false }, kps: { map: new Map(), loaded: false } },
    masterCount: { hjf: 0, kps: 0 }
  };

  let _auxRoot = null;

  function wsKey(compId = state.compId, wsId = state.wsByComp[compId]) {
    return `${compId}:${wsId}`;
  }

  function ensureWsMaps(compId, wsId) {
    const k = wsKey(compId, wsId);
    if (!state.selectedByWs[k]) state.selectedByWs[k] = {};
    if (!state.qtyByWs[k]) state.qtyByWs[k] = {};
    if (!state.allocByWs[k]) state.allocByWs[k] = {};
    return { sel: state.selectedByWs[k], qty: state.qtyByWs[k], alloc: state.allocByWs[k] };
  }

  function serializeState() {
    return {
      compId: state.compId,
      wsByComp: state.wsByComp,
      date: state.date,
      personByWs: state.personByWs,
      cycleFilter: state.cycleFilter,
      catalog: state.catalog,
      selectedByWs: state.selectedByWs,
      qtyByWs: state.qtyByWs,
      allocByWs: state.allocByWs,
      batches: state.batches
    };
  }

  function persistState() {
    WB.Store.save(STORE_KEY, serializeState());
  }

  function pushUndoSnapshot() {
    if (WB.Undo && typeof WB.Undo.record === 'function') {
      WB.Undo.record('mod_aux_outbound', serializeState());
    }
  }

  function applyUndoSnapshot(obj) {
    if (!obj || typeof obj !== 'object') return;
    Object.assign(state, {
      compId: obj.compId && COMPANY_CFG[obj.compId] ? obj.compId : state.compId,
      wsByComp: obj.wsByComp || state.wsByComp,
      date: obj.date || state.date,
      personByWs: obj.personByWs || {},
      cycleFilter: obj.cycleFilter || 'all',
      catalog: Array.isArray(obj.catalog) && obj.catalog.length ? obj.catalog : cloneDefaultCatalog(),
      selectedByWs: obj.selectedByWs || {},
      qtyByWs: obj.qtyByWs || {},
      allocByWs: obj.allocByWs || {},
      batches: Array.isArray(obj.batches) ? obj.batches : []
    });
    WB.Store.save(STORE_KEY, serializeState());
    if (_auxRoot) renderModule(_auxRoot);
  }

  async function hydrateState() {
    if (state._loaded) return;
    const saved = await WB.Store.load(STORE_KEY);
    if (saved && typeof saved === 'object') {
      if (saved.compId && COMPANY_CFG[saved.compId]) state.compId = saved.compId;
      if (saved.wsByComp && typeof saved.wsByComp === 'object') state.wsByComp = { hjf: 'f1', kps: 'f3', ...saved.wsByComp };
      if (/^\d{4}-\d{2}-\d{2}$/.test(saved.date || '')) state.date = saved.date;
      if (saved.personByWs && typeof saved.personByWs === 'object') state.personByWs = saved.personByWs;
      if (['all', 'weekly', 'monthly'].includes(saved.cycleFilter)) state.cycleFilter = saved.cycleFilter;
      if (Array.isArray(saved.catalog) && saved.catalog.length) {
        state.catalog = saved.catalog.map(it => ({ ...it, code: normCode(it.code) }));
      }
      if (saved.selectedByWs && typeof saved.selectedByWs === 'object') state.selectedByWs = saved.selectedByWs;
      if (saved.qtyByWs && typeof saved.qtyByWs === 'object') state.qtyByWs = saved.qtyByWs;
      if (saved.allocByWs && typeof saved.allocByWs === 'object') state.allocByWs = saved.allocByWs;
      if (Array.isArray(saved.batches)) state.batches = saved.batches;
    }
    state._loaded = true;
    if (WB.Undo && typeof WB.Undo.register === 'function') {
      WB.Undo.register('mod_aux_outbound', applyUndoSnapshot);
      if (typeof WB.Undo.seed === 'function') WB.Undo.seed('mod_aux_outbound', serializeState());
    }
  }

  // ==================== HJF / KPS IndexedDB 与 D1 总账桥接 ====================
  function openLedgerIdb(dbName) {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(dbName, 1);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(dbName, key, fallback) {
    let db;
    try {
      db = await openLedgerIdb(dbName);
      return await new Promise((resolve) => {
        const tx = db.transaction('kv', 'readonly');
        const rq = tx.objectStore('kv').get(key);
        rq.onsuccess = () => resolve(rq.result !== undefined ? rq.result : fallback);
        rq.onerror = () => resolve(fallback);
      });
    } catch {
      return fallback;
    } finally {
      if (db) db.close();
    }
  }

  async function idbSet(dbName, key, val) {
    const db = await openLedgerIdb(dbName);
    try {
      await new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } finally {
      db.close();
    }
  }

  async function refreshLiveStock(compId = state.compId, silent = true) {
    const cfg = COMPANY_CFG[compId] || COMPANY_CFG.hjf;
    const [stockBase, masterList] = await Promise.all([
      idbGet(cfg.dbName, cfg.stockKey, []),
      idbGet(cfg.dbName, cfg.masterKey, [])
    ]);
    const safeStock = Array.isArray(stockBase) ? stockBase : [];
    const safeMaster = Array.isArray(masterList) ? masterList : [];
    const usedMap = new Map();
    safeMaster.forEach(r => {
      if (!r || r._isBlank) return;
      const c = normCode(r.code);
      if (!c) return;
      usedMap.set(c, round6((usedMap.get(c) || 0) + parseQtySafe(r.qty)));
    });
    const map = new Map();
    safeStock.forEach(it => {
      const c = normCode(it && it.code);
      if (!c) return;
      const baseQty = round6(parseQtySafe(it.baseQty));
      const usedQty = round6(usedMap.get(c) || 0);
      map.set(c, {
        code: c,
        baseQty,
        usedQty,
        liveQty: round6(baseQty - usedQty),
        name: it.name || '',
        unit: it.unit || '',
        warehouses: it.warehouses || ''
      });
    });
    state.stockCache[compId] = { map, loaded: true };
    state.masterCount[compId] = safeMaster.filter(r => r && !r._isBlank).length;
    if (!silent) {
      U.toast(`${cfg.label} 现存量已刷新：${map.size} 项 / 总账 ${state.masterCount[compId]} 行`, 'success');
    }
    return map;
  }

  async function notifyLedgerAndCloud(cfg, nextMaster) {
    const ifr = document.getElementById(cfg.iframeId);
    if (ifr && ifr.contentWindow && (!ifr.contentDocument || ifr.contentDocument.readyState === 'complete')) {
      try {
        ifr.contentWindow.postMessage({ type: 'wb-aux-ledger-reload', pushCloud: true }, '*');
        return;
      } catch {}
    }
    // iframe 未挂载或未就绪时安全合并远端 D1 现有完整对象，绝不覆盖其他字段
    try {
      const res = await fetch(`/api/data/${cfg.d1Key}`, { credentials: 'same-origin' });
      if (!res.ok) return;
      const j = await res.json();
      if (!j || !j.ok || !j.data || typeof j.data !== 'object') return;
      const merged = { ...j.data, masterRecords: nextMaster, updatedAt: new Date().toISOString() };
      await fetch(`/api/data/${cfg.d1Key}`, {
        method: 'PUT',
        credentials: 'same-origin',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(merged)
      });
    } catch {}
  }

  function makeBatchSig(compId, wsId, date, rows) {
    const body = (rows || [])
      .map(r => `${r.code}|${r.line}|${r.qty}|${r.warehouse}|${r.remark}`)
      .sort()
      .join('||');
    return `${compId}|${wsId}|${date}|${body}`;
  }

  let _auxCommitting = false;
  async function commitCurrentDraft() {
    if (_auxCommitting) return;
    const compId = state.compId;
    const cfg = COMPANY_CFG[compId];
    const ws = getWsObj(compId, state.wsByComp[compId]);
    const k = wsKey(compId, ws.id);
    const { sel, qty, alloc } = ensureWsMaps(compId, ws.id);
    const rows = buildDraftRows({
      compId,
      ws,
      date: state.date,
      personName: state.personByWs[k],
      catalog: state.catalog,
      selections: sel,
      qtyMap: qty,
      allocOverrides: alloc
    });
    if (!rows.length) {
      U.toast('请先勾选数量大于 0 的物资', 'warn');
      return;
    }
    if (!/^\d{4}-\d{2}-\d{2}$/.test(state.date || '')) {
      U.toast('请填写有效使用日期', 'warn');
      return;
    }
    const batchSig = makeBatchSig(compId, ws.id, state.date, rows);
    const dupBatch = state.batches.find(b => (b.sig || makeBatchSig(b.compId, b.wsId, b.date, b.rows)) === batchSig);
    if (dupBatch) {
      U.toast(`该批次已于 ${dupBatch.createdAt} 入账（如需重开请先在出库记录撤回）`, 'warn');
      return;
    }

    _auxCommitting = true;
    try {
      const batchId = `aux_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const today = U.localTodayStr();
      const curMaster = await idbGet(cfg.dbName, cfg.masterKey, []);
      const nextMaster = Array.isArray(curMaster) ? curMaster.slice() : [];
      const addedRecords = rows.map((r, i) => ({
        _id: `${batchId}_${i}`,
        _intakeDate: today,
        _auxBatchId: batchId,
        _auxSource: 'mod_aux_outbound',
        _auxCompany: compId,
        _auxWs: ws.id,
        ...r
      }));
      nextMaster.push(...addedRecords);
      await idbSet(cfg.dbName, cfg.masterKey, nextMaster);
      await notifyLedgerAndCloud(cfg, nextMaster);

      const itemCount = new Set(rows.map(r => r.code)).size;
      const batch = {
        id: batchId,
        sig: batchSig,
        createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
        compId,
        wsId: ws.id,
        dept: ws.dept,
        date: state.date,
        person: rows[0].person,
        itemCount,
        rowsCount: rows.length,
        totalSummary: Array.from(rows.reduce((m, r) => {
          const key = `${r.name}(${r.unit})`;
          m.set(key, round6((m.get(key) || 0) + parseQtySafe(r.qty)));
          return m;
        }, new Map()).entries()).map(([nm, q]) => `${nm} ${fmtQty(q)}`).join('；'),
        rows: addedRecords
      };
      pushUndoSnapshot();
      state.batches.unshift(batch);
      persistState();
      await refreshLiveStock(compId, true);
      state.activeTab = 'history';
      state.historyPage = 1;
      U.toast(`已加入 ${cfg.label} 总账并核扣：${rows.length} 行（${itemCount} 项）`, 'success');
      if (_auxRoot) renderModule(_auxRoot);
    } finally {
      _auxCommitting = false;
    }
  }

  async function rollbackBatch(batchId, pushToTrash = true) {
    const idx = state.batches.findIndex(b => b.id === batchId);
    if (idx < 0) return { ok: false, msg: '批次不存在' };
    const batch = state.batches[idx];
    const cfg = COMPANY_CFG[batch.compId] || COMPANY_CFG.hjf;
    const curMaster = await idbGet(cfg.dbName, cfg.masterKey, []);
    const safeCur = Array.isArray(curMaster) ? curMaster : [];
    const nextMaster = safeCur.filter(r => !r || r._auxBatchId !== batchId);
    await idbSet(cfg.dbName, cfg.masterKey, nextMaster);
    await notifyLedgerAndCloud(cfg, nextMaster);
    state.batches.splice(idx, 1);
    persistState();
    if (pushToTrash && WB.Trash && typeof WB.Trash.push === 'function') {
      WB.Trash.push({
        modId: 'mod_aux_outbound',
        modLabel: '辅料仓出库',
        title: `${cfg.label} ${batch.dept} ${batch.date} (${batch.rowsCount}行)`,
        payload: { batch },
        hint: { batchId }
      });
    }
    await refreshLiveStock(batch.compId, true);
    U.toast(`已撤回 ${cfg.label} 批次并回滚库存：${batch.rowsCount} 行`, 'success');
    if (_auxRoot) renderModule(_auxRoot);
    return { ok: true };
  }

  async function restoreBatchFromTrash(item, opts = {}) {
    const batch = item && item.payload && item.payload.batch;
    if (!batch || !Array.isArray(batch.rows)) return { ok: false, msg: '辅料仓恢复数据缺失' };
    const cfg = COMPANY_CFG[batch.compId] || COMPANY_CFG.hjf;
    const curMaster = await idbGet(cfg.dbName, cfg.masterKey, []);
    const safeCur = Array.isArray(curMaster) ? curMaster : [];
    const kept = safeCur.filter(r => !r || r._auxBatchId !== batch.id);
    const nextMaster = [...kept, ...batch.rows];
    await idbSet(cfg.dbName, cfg.masterKey, nextMaster);
    await notifyLedgerAndCloud(cfg, nextMaster);
    if (!state.batches.some(b => b.id === batch.id)) {
      state.batches.unshift(batch);
      persistState();
    }
    await refreshLiveStock(batch.compId, true);
    if (opts.jump) {
      state.compId = batch.compId;
      state.activeTab = 'history';
    }
    if (_auxRoot) renderModule(_auxRoot);
    return { ok: true, msg: item.title };
  }

  function exportRowsExcel(rows, fileName) {
    const aoaRows = rows.map(rowObjTo14);
    U.exportWorkbook([
      {
        name: '辅料仓出库14列',
        headers: HEADERS_14,
        rows: aoaRows,
        textCols: [3, 7, 10],
        numCols: [5],
        colWidths: [14, 22, 18, 15, 16, 10, 7, 20, 14, 15, 10, 38, 10, 18]
      }
    ], fileName);
    U.toast('已导出：' + fileName, 'success');
  }

  async function copyRowsTsv(rows, ev) {
    if (!rows.length) { U.toast('无数据可复制', 'warn'); return; }
    const aoa = [HEADERS_14, ...rows.map(rowObjTo14)];
    const tsv = aoa.map(r => r.map(v => String(v ?? '').replace(/[\r\n\t]+/g, ' ')).join('\t')).join('\n');
    try {
      await navigator.clipboard.writeText(tsv);
      if (typeof U.popCopyBadge === 'function') U.popCopyBadge(ev, `已复制 ${rows.length} 行`);
      else U.toast(`已复制 ${rows.length} 行`, 'success');
    } catch {
      if (typeof U.copyAsTSV === 'function') U.copyAsTSV(HEADERS_14, rows.map(rowObjTo14));
      else U.toast('复制失败', 'warn');
    }
  }

  function openAddItemModal(root) {
    const overlay = document.createElement('div');
    overlay.className = 'wb-modal-overlay';
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9999;display:flex;align-items:center;justify-content:center;';
    overlay.innerHTML = `
      <div class="modal-box" style="width:460px;max-width:94vw;background:#fff;border-radius:12px;padding:16px 18px;box-shadow:0 20px 50px rgba(15,23,42,.25);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:12px;">
          <b style="font-size:15px;">新增辅料仓物资</b>
          <button type="button" class="btn-sm" id="aux-add-x">✕</button>
        </div>
        <div style="display:grid;grid-template-columns:1fr 1fr;gap:8px;font-size:12.5px;">
          <label>编码<input id="aux-n-code" class="wb-inp" style="width:100%;margin-top:3px;" /></label>
          <label>名称<input id="aux-n-name" class="wb-inp" style="width:100%;margin-top:3px;" /></label>
          <label>主单位<input id="aux-n-unit" value="吨" class="wb-inp" style="width:100%;margin-top:3px;" /></label>
          <label>包装词<input id="aux-n-pack" placeholder="包/托/捆/留空" class="wb-inp" style="width:100%;margin-top:3px;" /></label>
          <label>HJF 系数<input id="aux-n-fh" type="number" step="0.01" value="1" class="wb-inp" style="width:100%;margin-top:3px;" /></label>
          <label>KPS 系数<input id="aux-n-fk" type="number" step="0.01" value="1" class="wb-inp" style="width:100%;margin-top:3px;" /></label>
          <label>周期
            <select id="aux-n-cyc" class="wb-inp" style="width:100%;margin-top:3px;">
              <option value="weekly">按周</option>
              <option value="monthly">按月</option>
            </select>
          </label>
          <label>类别
            <select id="aux-n-cat" class="wb-inp" style="width:100%;margin-top:3px;">
              <option value="prod">生产领用（拆4炉）</option>
              <option value="long">长期资产</option>
              <option value="normal">常规辅料</option>
            </select>
          </label>
        </div>
        <div style="display:flex;justify-content:flex-end;gap:8px;margin-top:14px;">
          <button type="button" class="btn" id="aux-add-cancel">取消</button>
          <button type="button" class="btn btn-primary" id="aux-add-ok">保存</button>
        </div>
      </div>
    `;
    const close = () => overlay.remove();
    overlay.onclick = e => { if (e.target === overlay) close(); };
    document.body.appendChild(overlay);
    overlay.querySelector('#aux-add-x').onclick = close;
    overlay.querySelector('#aux-add-cancel').onclick = close;
    overlay.querySelector('#aux-add-ok').onclick = () => {
      const code = normCode(overlay.querySelector('#aux-n-code').value);
      const name = String(overlay.querySelector('#aux-n-name').value || '').trim();
      if (!code || !name) { U.toast('编码和名称必填', 'warn'); return; }
      if (state.catalog.some(x => normCode(x.code) === code)) { U.toast('该编码已存在', 'warn'); return; }
      const cat = overlay.querySelector('#aux-n-cat').value;
      const fh = parseQtySafe(overlay.querySelector('#aux-n-fh').value) || 1;
      const fk = parseQtySafe(overlay.querySelector('#aux-n-fk').value) || fh;
      pushUndoSnapshot();
      state.catalog.push({
        seq: state.catalog.length + 1,
        code,
        name,
        unit: String(overlay.querySelector('#aux-n-unit').value || '个').trim(),
        cycle: overlay.querySelector('#aux-n-cyc').value,
        cat,
        split4: cat === 'prod',
        packUnit: String(overlay.querySelector('#aux-n-pack').value || '').trim(),
        factor: { hjf: fh, kps: fk },
        defQty: { f1: 0, f2: 0, f3: 0, f4: 0, f5: 0 },
        specNote: '',
        special: ''
      });
      persistState();
      close();
      U.toast(`已新增：${name}`, 'success');
      renderModule(root);
    };
  }

  // ==================== 渲染视图 ====================
  function renderModule(root) {
    _auxRoot = root;
    const compId = state.compId;
    const cfg = COMPANY_CFG[compId] || COMPANY_CFG.hjf;
    const ws = getWsObj(compId, state.wsByComp[compId]);
    const k = wsKey(compId, ws.id);
    const { sel, qty, alloc } = ensureWsMaps(compId, ws.id);
    const personVal = state.personByWs[k] !== undefined ? state.personByWs[k] : ws.person;
    const stockMap = state.stockCache[compId].map;

    if (WB.activeModId === 'mod_aux_outbound' && typeof WB.setFormatScope === 'function') {
      WB.setFormatScope(`aux_${compId}`, `${cfg.label} 辅料仓14列`);
    }

    const draftRows = buildDraftRows({
      compId, ws, date: state.date, personName: personVal,
      catalog: state.catalog, selections: sel, qtyMap: qty, allocOverrides: alloc
    });

    // 计算每项预计扣减总量与库存缺口
    const plannedByCode = new Map();
    draftRows.forEach(r => plannedByCode.set(r.code, round6((plannedByCode.get(r.code) || 0) + parseQtySafe(r.qty))));
    let shortageCount = 0;
    plannedByCode.forEach((pQty, code) => {
      const sInfo = stockMap.get(code);
      if (sInfo && round6(sInfo.liveQty - pQty) < 0) shortageCount++;
    });

    const visibleItems = state.catalog.filter(it => {
      if (state.cycleFilter !== 'all' && it.cycle !== state.cycleFilter) return false;
      if (state.onlySelected && !sel[normCode(it.code)]) return false;
      return true;
    });

    const tabsHtml = `
      <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
        <div style="display:inline-flex;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f1f5f9;">
          <button type="button" class="btn-sm" data-aux-comp="hjf" style="border:none;border-radius:0;padding:4px 10px;font-weight:700;${compId === 'hjf' ? 'background:#1e293b;color:#fff;' : 'background:transparent;color:#475569;'}">HJF</button>
          <button type="button" class="btn-sm" data-aux-comp="kps" style="border:none;border-radius:0;padding:4px 10px;font-weight:700;${compId === 'kps' ? 'background:#0f766e;color:#fff;' : 'background:transparent;color:#475569;'}">KPS</button>
        </div>
        <div class="wb-flip-tabs" id="aux-mode-tabs">
          <button type="button" class="btn-sm ${state.activeTab === 'config' ? 'active' : ''}" data-tab="config">配额开单</button>
          <button type="button" class="btn-sm ${state.activeTab === 'preview' ? 'active' : ''}" data-tab="preview">出库预览 (${draftRows.length})</button>
          <button type="button" class="btn-sm ${state.activeTab === 'history' ? 'active' : ''}" data-tab="history">出库记录 (${state.batches.length})</button>
        </div>
      </div>
    `;

    const wsBtnsHtml = cfg.workshops.map(w => `
      <button type="button" class="btn-sm ${w.id === ws.id ? 'btn-primary' : ''}" data-aux-ws="${w.id}">${U.escHtml(w.shortLabel)}</button>
    `).join('');

    const weeklyCnt = state.catalog.filter(x => x.cycle === 'weekly').length;
    const monthlyCnt = state.catalog.filter(x => x.cycle === 'monthly').length;

    let bodyHtml = '';
    if (state.activeTab === 'config') {
      bodyHtml = `
        <div class="toolbar" style="justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
          <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;">
            ${wsBtnsHtml}
            <span class="pill pill-blue" style="font-size:11.5px;">${U.escHtml(cfg.project)}</span>
            <input type="date" id="aux-date" value="${U.escHtml(state.date)}" style="height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 6px;font-size:12px;" />
            <input type="text" id="aux-person" value="${U.escHtml(personVal)}" placeholder="领料人" style="height:28px;width:96px;border:1px solid #cbd5e1;border-radius:6px;padding:0 7px;font-size:12px;" />
          </div>
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            <button type="button" class="btn-sm ${state.cycleFilter === 'all' ? 'btn-primary' : ''}" data-aux-cyc="all">全部 ${state.catalog.length}</button>
            <button type="button" class="btn-sm ${state.cycleFilter === 'weekly' ? 'btn-warning' : ''}" data-aux-cyc="weekly">按周 ${weeklyCnt}</button>
            <button type="button" class="btn-sm ${state.cycleFilter === 'monthly' ? 'btn-primary' : ''}" data-aux-cyc="monthly">按月 ${monthlyCnt}</button>
            <button type="button" class="btn-sm ${state.onlySelected ? 'btn-success' : ''}" id="aux-only-sel">仅已选</button>
            <button type="button" class="btn-sm" id="aux-sel-visible">全选当前</button>
          </div>
        </div>
        <div style="overflow-x:auto;max-height:calc(100vh - 340px);">
          <table class="data-table" style="width:100%;font-size:12px;">
            <thead style="position:sticky;top:0;z-index:2;background:#f8fafc;">
              <tr>
                <th style="width:34px;text-align:center;">选</th>
                <th style="width:36px;text-align:center;">#</th>
                <th style="width:52px;text-align:center;">周期</th>
                <th style="width:108px;">物料编码</th>
                <th style="min-width:112px;">物资名称</th>
                <th style="width:74px;text-align:center;">分类</th>
                <th style="width:56px;text-align:center;">拆4炉</th>
                <th style="width:78px;text-align:center;">换算</th>
                <th style="width:88px;text-align:center;">数量</th>
                ${ws.furnaces.map(f => `<th style="width:58px;text-align:center;">${f}#</th>`).join('')}
                <th style="width:84px;text-align:right;">实发总量</th>
                <th style="width:80px;text-align:right;">现存量</th>
                <th style="width:80px;text-align:right;">扣后</th>
              </tr>
            </thead>
            <tbody>
              ${visibleItems.map((it, vIdx) => {
                const code = normCode(it.code);
                const checked = Boolean(sel[code]);
                const factor = getItemFactor(it, compId);
                const hasPack = Boolean(String(it.packUnit || '').trim());
                const rawQty = round6(parseQtySafe(qty[code] !== undefined ? qty[code] : (it.defQty[ws.id] || 0)));
                const ov = alloc[code];
                const allocs = (it.split4 && Array.isArray(ov) && ov.length === 4) ? ov : splitIntoFour(rawQty);
                const effPacks = it.split4 ? round6(allocs.reduce((s, x) => s + parseQtySafe(x), 0)) : rawQty;
                const realQty = hasPack ? round6(effPacks * factor) : round6(effPacks);
                const sInfo = stockMap.get(code);
                const liveStr = sInfo ? fmtQty(sInfo.liveQty) : '-';
                const afterVal = sInfo ? round6(sInfo.liveQty - (checked ? realQty : 0)) : null;
                const afterStr = afterVal !== null ? fmtQty(afterVal) : '-';
                const rowBg = it.cycle === 'weekly' ? '#fef9c3' : '#eff6ff';
                return `<tr style="${checked ? 'background:#f0fdf4;' : ''}">
                  <td style="text-align:center;"><input type="checkbox" data-aux-chk="${U.escHtml(code)}" ${checked ? 'checked' : ''} /></td>
                  <td style="text-align:center;color:#64748b;">${it.seq || (vIdx + 1)}</td>
                  <td style="text-align:center;background:${rowBg};font-weight:700;color:${it.cycle === 'weekly' ? '#854d0e' : '#1d4ed8'};">${it.cycle === 'weekly' ? '按周' : '按月'}</td>
                  <td style="font-family:monospace;">${U.escHtml(code)}</td>
                  <td style="font-weight:600;">${U.escHtml(it.name)}</td>
                  <td style="text-align:center;">
                    <select data-aux-cat="${U.escHtml(code)}" style="height:24px;font-size:11px;border:1px solid #cbd5e1;border-radius:4px;">
                      <option value="prod" ${it.cat === 'prod' ? 'selected' : ''}>生产</option>
                      <option value="long" ${it.cat === 'long' ? 'selected' : ''}>长期</option>
                      <option value="normal" ${it.cat === 'normal' ? 'selected' : ''}>常规</option>
                    </select>
                  </td>
                  <td style="text-align:center;"><input type="checkbox" data-aux-sp4="${U.escHtml(code)}" ${it.split4 ? 'checked' : ''} /></td>
                  <td style="text-align:center;color:#475569;white-space:nowrap;">${hasPack ? `${fmtQty(factor)}${U.escHtml(it.unit)}/${U.escHtml(it.packUnit)}` : U.escHtml(it.unit)}</td>
                  <td style="text-align:center;white-space:nowrap;">
                    <input type="number" step="any" min="0" data-aux-qty="${U.escHtml(code)}" value="${fmtQty(effPacks)}" style="width:58px;height:24px;text-align:right;border:1px solid #cbd5e1;border-radius:4px;padding:0 4px;font-size:12px;" />
                    <span style="font-size:11px;color:#64748b;">${U.escHtml(hasPack ? it.packUnit : it.unit)}</span>
                  </td>
                  ${ws.furnaces.map((f, fIdx) => `
                    <td style="text-align:center;">
                      ${it.split4
                        ? `<input type="number" step="any" min="0" data-aux-alloc="${U.escHtml(code)}" data-fidx="${fIdx}" value="${fmtQty(allocs[fIdx])}" style="width:48px;height:24px;text-align:center;border:1px solid #cbd5e1;border-radius:4px;padding:0 2px;font-size:11.5px;background:#fff;" />`
                        : '<span style="color:#cbd5e1;">-</span>'}
                    </td>
                  `).join('')}
                  <td style="text-align:right;font-weight:700;white-space:nowrap;" data-aux-real="${U.escHtml(code)}">${fmtQty(realQty)} ${U.escHtml(it.unit)}</td>
                  <td style="text-align:right;color:${sInfo ? '#0f172a' : '#94a3b8'};">${liveStr}</td>
                  <td style="text-align:right;font-weight:700;color:${afterVal !== null && afterVal < 0 ? '#dc2626' : '#059669'};" data-aux-after="${U.escHtml(code)}">${afterStr}</td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      `;
    } else if (state.activeTab === 'preview') {
      bodyHtml = `
        <div class="toolbar" style="justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <span style="font-weight:700;font-size:13px;">${cfg.label} · ${U.escHtml(ws.dept)} · ${U.escHtml(state.date)}</span>
            <span class="pill pill-blue">${draftRows.length} 行</span>
            <span class="pill pill-green">收支项目已留空</span>
          </div>
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button type="button" class="btn" id="aux-p-copy">📋 复制14列</button>
            <button type="button" class="btn" id="aux-p-exp">💾 导出Excel</button>
            <button type="button" class="btn btn-success" id="aux-p-commit">✅ 加入总账并核扣</button>
          </div>
        </div>
        <div id="aux-preview-box"></div>
      `;
    } else {
      bodyHtml = `
        <div class="toolbar" style="justify-content:space-between;flex-wrap:wrap;gap:6px;margin-bottom:8px;">
          <span style="font-weight:700;font-size:13px;">已入总账批次 (${state.batches.length})</span>
          <button type="button" class="btn-sm" id="aux-h-refresh">🔄 刷新现存量</button>
        </div>
        <div id="aux-history-box"></div>
      `;
    }

    root.innerHTML = `
      <div class="panel">
        <div class="panel-title">
          ${tabsHtml}
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
            <button type="button" class="btn" id="aux-btn-stock">🔄 现存量</button>
            <button type="button" class="btn" id="aux-btn-copy">📋 复制14列</button>
            <button type="button" class="btn" id="aux-btn-exp">💾 导出</button>
            <button type="button" class="btn btn-success" id="aux-btn-commit">✅ 加入总账并核扣</button>
            <button type="button" class="btn" id="aux-btn-more">⚙️ 更多</button>
          </div>
        </div>

        <div class="kpi-grid">
          <div class="kpi-card blue"><div class="kpi-label">已选物资项</div><div class="kpi-val">${plannedByCode.size}</div></div>
          <div class="kpi-card"><div class="kpi-label">预计出库行数</div><div class="kpi-val">${draftRows.length}</div></div>
          <div class="kpi-card green"><div class="kpi-label">${cfg.label} 总账 / 现存量</div><div class="kpi-val">${state.masterCount[compId]} / ${stockMap.size}</div></div>
          <div class="kpi-card ${shortageCount ? 'red' : ''}"><div class="kpi-label">库存不足项</div><div class="kpi-val">${shortageCount}</div></div>
        </div>

        ${bodyHtml}
        <div id="aux-tools-vault" style="display:none;">
          <button type="button" class="btn btn-primary" id="aux-t-add">+ 新增物资</button>
          <button type="button" class="btn" id="aux-t-savedef">设为默认配额</button>
          <button type="button" class="btn" id="aux-t-copy-f1">载入HJF电炉一</button>
          <button type="button" class="btn" id="aux-t-copy-f2">载入HJF电炉二</button>
          <button type="button" class="btn btn-warning" id="aux-t-clearsel">清空当前勾选</button>
          <button type="button" class="btn btn-danger" id="aux-t-reset">恢复默认21项</button>
        </div>
      </div>
    `;

    // 绑定顶栏切公司/子页签/更多工具
    root.querySelectorAll('[data-aux-comp]').forEach(btn => {
      btn.onclick = async () => {
        const next = btn.dataset.auxComp;
        if (state.compId === next) return;
        state.compId = next;
        persistState();
        if (!state.stockCache[next].loaded) await refreshLiveStock(next, true);
        renderModule(root);
      };
    });
    const nav = root.querySelector('#aux-mode-tabs');
    if (nav) {
      nav.querySelectorAll('[data-tab]').forEach(btn => {
        btn.onclick = () => {
          state.activeTab = btn.dataset.tab;
          renderModule(root);
        };
      });
      if (typeof U.attachFlipTabs === 'function') {
        U.attachFlipTabs(nav, { storageKey: 'wb_aux_subtab_v1', activeId: state.activeTab, idAttr: 'data-tab' });
      }
    }
    root.querySelector('#aux-btn-stock').onclick = async () => { await refreshLiveStock(compId, false); renderModule(root); };
    root.querySelector('#aux-btn-copy').onclick = ev => copyRowsTsv(draftRows, ev);
    root.querySelector('#aux-btn-exp').onclick = () => {
      if (!draftRows.length) { U.toast('无数据可导出', 'warn'); return; }
      exportRowsExcel(draftRows, `${cfg.label}_辅料仓出库_${ws.dept}_${state.date}.xlsx`);
    };
    root.querySelector('#aux-btn-commit').onclick = () => commitCurrentDraft();

    const closeToolsModal = () => {
      const m = document.getElementById('wb-mod-tools-modal');
      if (m && typeof m._restoreVault === 'function') m._restoreVault();
    };
    const copyHjfQuota = (srcWsId, label) => {
      closeToolsModal();
      pushUndoSnapshot();
      state.catalog.forEach(it => {
        const code = normCode(it.code);
        qty[code] = it.defQty[srcWsId] || 0;
        delete alloc[code];
      });
      persistState();
      U.toast(`已载入 HJF ${label} 配额`, 'success');
      renderModule(root);
    };
    root.querySelector('#aux-t-add').onclick = () => { closeToolsModal(); openAddItemModal(root); };
    root.querySelector('#aux-t-savedef').onclick = () => {
      closeToolsModal();
      pushUndoSnapshot();
      state.catalog.forEach(it => {
        const code = normCode(it.code);
        if (qty[code] !== undefined) it.defQty[ws.id] = round6(parseQtySafe(qty[code]));
      });
      persistState();
      U.toast(`已保存 ${ws.dept} 默认配额`, 'success');
    };
    root.querySelector('#aux-t-copy-f1').onclick = () => copyHjfQuota('f1', '电炉一');
    root.querySelector('#aux-t-copy-f2').onclick = () => copyHjfQuota('f2', '电炉二');
    root.querySelector('#aux-t-clearsel').onclick = () => {
      closeToolsModal();
      pushUndoSnapshot();
      state.selectedByWs[k] = {};
      persistState();
      renderModule(root);
    };
    root.querySelector('#aux-t-reset').onclick = () => {
      closeToolsModal();
      pushUndoSnapshot();
      state.catalog = cloneDefaultCatalog();
      state.qtyByWs[k] = {};
      state.allocByWs[k] = {};
      persistState();
      U.toast('已恢复默认 21 项', 'success');
      renderModule(root);
    };
    if (typeof U.wireToolsTrigger === 'function') {
      U.wireToolsTrigger(root, '#aux-btn-more', '#aux-tools-vault', '辅料仓工具', '');
    }

    if (state.activeTab === 'config') {
      root.querySelectorAll('[data-aux-ws]').forEach(btn => {
        btn.onclick = () => {
          state.wsByComp[compId] = btn.dataset.auxWs;
          persistState();
          renderModule(root);
        };
      });
      root.querySelector('#aux-date').onchange = e => { state.date = e.target.value || U.localTodayStr(); persistState(); };
      root.querySelector('#aux-person').oninput = e => { state.personByWs[k] = e.target.value; persistState(); };
      root.querySelectorAll('[data-aux-cyc]').forEach(btn => {
        btn.onclick = () => { state.cycleFilter = btn.dataset.auxCyc; persistState(); renderModule(root); };
      });
      root.querySelector('#aux-only-sel').onclick = () => { state.onlySelected = !state.onlySelected; renderModule(root); };
      root.querySelector('#aux-sel-visible').onclick = () => {
        pushUndoSnapshot();
        const allChecked = visibleItems.every(it => sel[normCode(it.code)]);
        visibleItems.forEach(it => { sel[normCode(it.code)] = !allChecked; });
        persistState();
        renderModule(root);
      };
      root.querySelectorAll('[data-aux-chk]').forEach(el => {
        el.onchange = () => {
          sel[el.dataset.auxChk] = el.checked;
          persistState();
          renderModule(root);
        };
      });
      root.querySelectorAll('[data-aux-cat]').forEach(el => {
        el.onchange = () => {
          const it = state.catalog.find(x => normCode(x.code) === el.dataset.auxCat);
          if (!it) return;
          pushUndoSnapshot();
          it.cat = el.value;
          if (el.value === 'prod') it.split4 = true;
          else if (el.value !== 'prod') it.split4 = false;
          persistState();
          renderModule(root);
        };
      });
      root.querySelectorAll('[data-aux-sp4]').forEach(el => {
        el.onchange = () => {
          const it = state.catalog.find(x => normCode(x.code) === el.dataset.auxSp4);
          if (!it) return;
          pushUndoSnapshot();
          it.split4 = el.checked;
          delete alloc[el.dataset.auxSp4];
          persistState();
          renderModule(root);
        };
      });
      root.querySelectorAll('[data-aux-qty]').forEach(inp => {
        inp.onchange = () => {
          const c = inp.dataset.auxQty;
          const v = Math.max(0, round6(parseQtySafe(inp.value)));
          qty[c] = v;
          delete alloc[c];
          if (v > 0 && sel[c] === undefined) sel[c] = true;
          persistState();
          renderModule(root);
        };
      });
      root.querySelectorAll('[data-aux-alloc]').forEach(inp => {
        inp.onchange = () => {
          const c = inp.dataset.auxAlloc;
          const fIdx = Number(inp.dataset.fidx);
          const it = state.catalog.find(x => normCode(x.code) === c);
          if (!it) return;
          const curQty = round6(parseQtySafe(qty[c] !== undefined ? qty[c] : (it.defQty[ws.id] || 0)));
          const arr = (Array.isArray(alloc[c]) && alloc[c].length === 4) ? alloc[c].slice() : splitIntoFour(curQty);
          arr[fIdx] = Math.max(0, round6(parseQtySafe(inp.value)));
          alloc[c] = arr;
          qty[c] = round6(arr.reduce((s, x) => s + x, 0));
          persistState();
          renderModule(root);
        };
      });
    } else if (state.activeTab === 'preview') {
      root.querySelector('#aux-p-copy').onclick = ev => copyRowsTsv(draftRows, ev);
      root.querySelector('#aux-p-exp').onclick = () => {
        if (!draftRows.length) { U.toast('无数据可导出', 'warn'); return; }
        exportRowsExcel(draftRows, `${cfg.label}_辅料仓出库_${ws.dept}_${state.date}.xlsx`);
      };
      root.querySelector('#aux-p-commit').onclick = () => commitCurrentDraft();
      U.renderPagedTable(root.querySelector('#aux-preview-box'), {
        headers: HEADERS_14,
        rows: draftRows.map(rowObjTo14),
        page: state.previewPage,
        pageSize: 100,
        onPageChange: pg => { state.previewPage = pg; renderModule(root); }
      });
    } else {
      root.querySelector('#aux-h-refresh').onclick = async () => { await refreshLiveStock(compId, false); renderModule(root); };
      const hRows = state.batches.map(b => [
        b.date,
        COMPANY_CFG[b.compId]?.label || b.compId.toUpperCase(),
        b.dept,
        b.person,
        b.itemCount,
        b.rowsCount,
        b.totalSummary,
        b.createdAt,
        b.id
      ]);
      U.renderPagedTable(root.querySelector('#aux-history-box'), {
        headers: ['使用日期', '公司', '车间', '领料人', '项数', '行数', '汇总摘要', '入账时间', '操作'],
        rows: hRows,
        page: state.historyPage,
        pageSize: 50,
        cellRenderFn: (val, _row, absIdx, origCIdx) => {
          if (origCIdx === 8) {
            const b = state.batches[absIdx];
            if (!b) return '';
            return `<div style="display:flex;gap:4px;white-space:nowrap;">
              <button type="button" class="btn-sm" data-aux-bcopy="${U.escHtml(b.id)}">复制</button>
              <button type="button" class="btn-sm" data-aux-bexp="${U.escHtml(b.id)}">导出</button>
              <button type="button" class="btn-sm btn-danger" data-aux-bdel="${U.escHtml(b.id)}">撤回</button>
            </div>`;
          }
          return U.escHtml(val);
        },
        onPageChange: pg => { state.historyPage = pg; renderModule(root); }
      });
      root.querySelectorAll('[data-aux-bcopy]').forEach(btn => {
        btn.onclick = ev => {
          const b = state.batches.find(x => x.id === btn.dataset.auxBcopy);
          if (b) copyRowsTsv(b.rows, ev);
        };
      });
      root.querySelectorAll('[data-aux-bexp]').forEach(btn => {
        btn.onclick = () => {
          const b = state.batches.find(x => x.id === btn.dataset.auxBexp);
          if (b) exportRowsExcel(b.rows, `${(COMPANY_CFG[b.compId]?.label || b.compId)}_辅料仓出库_${b.dept}_${b.date}.xlsx`);
        };
      });
      root.querySelectorAll('[data-aux-bdel]').forEach(btn => {
        btn.onclick = () => rollbackBatch(btn.dataset.auxBdel, true);
      });
    }
  }

  if (WB.Trash && typeof WB.Trash.registerRestorer === 'function') {
    WB.Trash.registerRestorer('mod_aux_outbound', restoreBatchFromTrash);
  }

  WB.register({
    id: 'mod_aux_outbound',
    icon: '🧱',
    title: '辅料仓出库',
    async mount(container) {
      await hydrateState();
      renderModule(container);
      await Promise.all([refreshLiveStock('hjf', true), refreshLiveStock('kps', true)]);
      renderModule(container);
    }
  });
})();
