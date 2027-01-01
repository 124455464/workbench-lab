/**
 * 模块：辅料仓出库（HJF 出库面板风格 · 归属「1. 日常开单」，支持 HJF / KPS 双公司）
 * 设计与隔离边界：
 * - 面板完全对齐 HJF 出库核算：顶部蓝/青横幅 + 4 页签（1.工作台 / 2.今日 / 3.底表 / 4.配额库）+ 领料单导入/粘贴栏 + 14列可编辑深色表头网格。
 * - 默认预装第一张图 21 项辅料仓物资目录（17 项蓝色按月 / 4 项黄色按周），黄沙编码自动补前导 0 -> 05000013201。
 * - 脱模剂包装系数按公司区分：HJF 1.2 吨/包，KPS 1.3 吨/包；导入领料单时以单据实发数量为准，按炉号比例精准分配。
 * - 领料单智能解析（Excel / 粘贴文本均通吃）：兼容无表头 10 列格式（日期/领料人/仓库/编码/名称/长名称/单位/数量/备注/补充备注）与标准表头；
 *   自动识别精确炉号（如 1.2.4#炉 -> 3 炉拆分、3号炉 -> 单炉、1.2.3.4#炉 -> 4 炉）、包/袋/箱/托/捆数、两周/周/月用量、烘炉/大修物资，
 *   支持自动同步更新配额库默认数量及收录新物资。
 * - 生产领用拆炉行使用位置固定「大宗物资出库」、收支项目全部留空；常规/长期物资收支项目亦留空；项目号与 HJF/KPS 主出库一致。
 * - 加入总账直接写入 HJF_Ledger_DB_v292 / KPS_Ledger_DB_v1 主总账并实时核扣现存量，支持批次回滚、30 天回收站与 Ctrl+Z/Y 撤回重做。
 * - 严格隔离：不改动 hjf_lab_embed.html / kps_lab_embed.html 既有导入核算规则。
 */
(function () {
  'use strict';

  const U = WB.Utils;
  const STORE_KEY = 'aux_outbound_v1';

  const HEADERS_14 = [
    '车间', '领料人', '仓库', '物料编码', '物资名称', '数量', '单位',
    '实际项目号', '生产线', '使用位置', '收支项目', '备注', '自取/补单', '特殊情况'
  ];
  const ROW_KEYS_14 = [
    'dept', 'person', 'warehouse', 'code', 'name', 'qty', 'unit',
    'project', 'line', 'usage', 'subject', 'remark', 'pickup', 'special'
  ];
  const COL_MIN_W = [102, 128, 124, 108, 118, 68, 52, 146, 98, 108, 72, 230, 74, 120];

  const COMPANY_CFG = {
    hjf: {
      id: 'hjf',
      label: 'HJF',
      bannerBg: 'linear-gradient(90deg, #1e40af, #2563eb)',
      accent: '#1d4ed8',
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
      bannerBg: 'linear-gradient(90deg, #0f766e, #0d9488)',
      accent: '#0f766e',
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

  // 默认 21 项辅料仓物资目录（源自第一张图《生产辅材各车间常用物资每周配送表》）
  const DEFAULT_CATALOG = [
    { seq: 1,  code: '05000013586', name: '铁口钻头Φ36',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 140,  f2: 100,   f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' },
    { seq: 2,  code: '05000099795', name: '铁口钻头Φ42',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 100,  f2: 200,   f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' },
    { seq: 3,  code: '05000013590', name: '渣口钻头Φ52',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 0,    f2: 0,     f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' },
    { seq: 4,  code: '05000013589', name: '渣口钻头Φ60',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 10,   f2: 6,     f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' },
    { seq: 5,  code: '05000013588', name: '渣口钻头Φ70',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 0,    f2: 0,     f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' },
    { seq: 6,  code: '05000099793', name: '渣口钻头Φ80',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 20,   f2: 0,     f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' },
    { seq: 7,  code: '05000090788', name: '渣口钻头Φ90',   unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 100,  f2: 200,   f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' },
    { seq: 8,  code: '09000019678', name: '铁口钻杆',       unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 24,   f2: 16,    f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' },
    { seq: 9,  code: '05000112675', name: '渣口钻杆',       unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 56,   f2: 80,    f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' },
    { seq: 10, code: '03000003120', name: '电极糊',         unit: '吨', cycle: 'weekly',  cat: 'prod',   split4: true,  packUnit: '包', factor: { hjf: 1,    kps: 1    }, defQty: { f1: 75,   f2: 84,    f3: 0, f4: 0, f5: 0 }, specNote: '1吨/包',                   special: 'P8' },
    { seq: 11, code: '03000003121', name: '脱模剂',         unit: '吨', cycle: 'weekly',  cat: 'prod',   split4: true,  packUnit: '包', factor: { hjf: 1.2,  kps: 1.3  }, defQty: { f1: 50,   f2: 60,    f3: 0, f4: 0, f5: 0 }, specNote: 'HJF:1.2吨/包 KPS:1.3吨/包', special: '' },
    { seq: 12, code: '03000003150', name: '铁沟料',         unit: '吨', cycle: 'monthly', cat: 'prod',   split4: true,  packUnit: '包', factor: { hjf: 1.1,  kps: 1.1  }, defQty: { f1: 11,   f2: 0,     f3: 0, f4: 0, f5: 0 }, specNote: '1.1吨/包',                 special: '' },
    { seq: 13, code: '05000123242', name: '吹氧管Φ16',     unit: '米', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '捆', factor: { hjf: 2520, kps: 2520 }, defQty: { f1: 8,    f2: 2,     f3: 0, f4: 0, f5: 0 }, specNote: '2520米/捆',                special: '一捆2.44吨2520米' },
    { seq: 14, code: '05000046870', name: '圆钢Φ20',       unit: '吨', cycle: 'monthly', cat: 'normal', split4: false, packUnit: '捆', factor: { hjf: 3.02, kps: 3.02 }, defQty: { f1: 8,    f2: 2,     f3: 0, f4: 0, f5: 0 }, specNote: '3.02吨/捆',                special: '' },
    { seq: 15, code: '03000003126', name: '铸铁模',         unit: '个', cycle: 'monthly', cat: 'prod',   split4: true,  packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 90,   f2: 100,   f3: 0, f4: 0, f5: 0 }, specNote: '每框架/5T/48个',           special: '' },
    { seq: 16, code: '03000003149', name: '镁质炮泥',       unit: '吨', cycle: 'weekly',  cat: 'prod',   split4: true,  packUnit: '包', factor: { hjf: 1,    kps: 1    }, defQty: { f1: 30,   f2: 27,    f3: 0, f4: 0, f5: 0 }, specNote: '1吨/包',                   special: '' },
    { seq: 17, code: '03000003118', name: '绿泥',           unit: '吨', cycle: 'monthly', cat: 'prod',   split4: true,  packUnit: '托', factor: { hjf: 1.2,  kps: 1.2  }, defQty: { f1: 4,    f2: 4,     f3: 0, f4: 0, f5: 0 }, specNote: '1.2吨/托',                 special: '' },
    { seq: 18, code: '03000003161', name: '保温碳化稻壳',   unit: '吨', cycle: 'weekly',  cat: 'prod',   split4: true,  packUnit: '包', factor: { hjf: 0.4,  kps: 0.4  }, defQty: { f1: 2,    f2: 1,     f3: 0, f4: 0, f5: 0 }, specNote: '0.4吨/包',                 special: '' },
    { seq: 19, code: '05000013201', name: '黄沙',           unit: '吨', cycle: 'monthly', cat: 'normal', split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 220,  f2: 181.3, f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' },
    { seq: 20, code: '05000126897', name: '快速测温热电偶', unit: '个', cycle: 'monthly', cat: 'long',   split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 2200, f2: 2400,  f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' },
    { seq: 21, code: '05000043557', name: '铁锹方头',       unit: '把', cycle: 'monthly', cat: 'normal', split4: false, packUnit: '',   factor: { hjf: 1,    kps: 1    }, defQty: { f1: 48,   f2: 48,    f3: 0, f4: 0, f5: 0 }, specNote: '',                         special: '' }
  ];

  const CAT_WH_MAP = {
    prod: '辅料仓生产领用',
    long: '辅料仓长期资产领用',
    normal: '辅料仓'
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
    return String(round6(n));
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

  function normIsoDateLocal(raw, fallback) {
    const s = String(raw ?? '').trim();
    if (!s) return fallback || '';
    if (typeof U.parseDate === 'function') {
      const p = U.parseDate(raw);
      if (/^\d{4}-\d{2}-\d{2}$/.test(p || '')) return p;
    }
    const m = s.match(/(\d{4})[./年\-](\d{1,2})[./月\-](\d{1,2})/);
    if (m) {
      return `${m[1]}-${String(Number(m[2])).padStart(2, '0')}-${String(Number(m[3])).padStart(2, '0')}`;
    }
    if (/^\d{5}$/.test(s)) {
      const num = Number(s);
      if (num > 30000 && num < 80000) {
        const dt = new Date(Math.round((num - 25569) * 86400 * 1000) + 12 * 3600 * 1000);
        const y = dt.getUTCFullYear();
        const mo = String(dt.getUTCMonth() + 1).padStart(2, '0');
        const da = String(dt.getUTCDate()).padStart(2, '0');
        return `${y}-${mo}-${da}`;
      }
    }
    return fallback || '';
  }

  /**
   * 均衡自动拆分为 N 份（默认 4 炉，也支持如 1.2.4# 拆 3 炉）：
   * - 整数：84/4->[21,21,21,21]，75/4->[19,19,19,18]，75/3->[25,25,25]，50/3->[17,17,16]，25/4->[7,6,6,6]
   * - 小数：前 N-1 份按两位小数四舍五入，最后 1 份兜底确保总和严格等于 total
   */
  function splitIntoN(total, nParts = 4) {
    const k = Math.max(1, Math.floor(Number(nParts) || 4));
    const n = round6(parseQtySafe(total));
    if (n <= 0) return Array(k).fill(0);
    if (k === 1) return [n];
    if (Math.abs(n - Math.round(n)) < 1e-9) {
      const iv = Math.round(n);
      const base = Math.floor(iv / k);
      const rem = iv - base * k;
      return Array.from({ length: k }, (_, i) => base + (i < rem ? 1 : 0));
    }
    const q = Math.round((n / k) * 100) / 100;
    const arr = Array(k - 1).fill(q);
    arr.push(round6(n - q * (k - 1)));
    return arr;
  }

  function splitIntoFour(total) {
    return splitIntoN(total, 4);
  }

  /** 按各炉权重（如包数 [17,17,16]）把领料单实发总量（如 67.5 吨）精确分配，总和严格等于 totalReal */
  function allocateByWeights(totalReal, weights) {
    const total = round6(parseQtySafe(totalReal));
    if (!Array.isArray(weights) || !weights.length) return [];
    if (weights.length === 1) return [total];
    const wSum = weights.reduce((s, w) => s + Math.max(0, Number(w) || 0), 0);
    if (wSum <= 0) return splitIntoN(total, weights.length);
    const out = [];
    let acc = 0;
    for (let i = 0; i < weights.length - 1; i++) {
      const part = Math.round((total * (Math.max(0, Number(weights[i]) || 0) / wSum)) * 100) / 100;
      out.push(part);
      acc = round6(acc + part);
    }
    out.push(round6(total - acc));
    return out;
  }

  /** 从领料单备注精准提取炉号列表：1.2.4#炉 -> [1,2,4]，3号炉烘炉 -> [3]，1.2.3.4#炉 -> [1,2,3,4] */
  function parseFurnaceListFromRemark(text) {
    const s = String(text || '').replace(/[，、。．]/g, '.').replace(/\s+/g, '');
    if (!s) return [];
    const m = s.match(/(\d+(?:\.\d+)*)(?:#|号)炉/);
    if (m) {
      const nums = m[1].split('.').map(Number).filter(n => Number.isInteger(n) && n >= 1 && n <= 30);
      return Array.from(new Set(nums));
    }
    const rangeM = s.match(/(\d+)\s*[-~至]\s*(\d+)(?:#|号)炉/);
    if (rangeM) {
      const a = Number(rangeM[1]), b = Number(rangeM[2]);
      if (a >= 1 && b >= a && b - a <= 12) {
        const res = [];
        for (let i = a; i <= b; i++) res.push(i);
        return res;
      }
    }
    return [];
  }

  /** 从备注提取包装信息：（75包） / （60袋） / （44箱） / （8包骨料2包粉料）-> 汇总为 10包 并保留明细 */
  function parsePackInfoFromRemark(text) {
    const s = String(text || '');
    const re = /(\d+(?:\.\d+)?)\s*(包|袋|箱|托|捆)([^\d（）()、,，\s]{0,6})?/g;
    const matches = [];
    let m;
    while ((m = re.exec(s)) !== null) {
      matches.push({ qty: round6(parseQtySafe(m[1])), unit: m[2], label: (m[3] || '').trim(), raw: m[0].trim() });
    }
    if (!matches.length) return { packQty: 0, packUnit: '', detail: '' };
    const firstUnit = matches[0].unit;
    const sameUnit = matches.filter(x => x.unit === firstUnit);
    if (sameUnit.length > 1) {
      const total = round6(sameUnit.reduce((sum, x) => sum + x.qty, 0));
      const detail = sameUnit.map(x => `${fmtQty(x.qty)}${x.unit}${x.label}`).join('');
      return { packQty: total, packUnit: firstUnit, detail };
    }
    return { packQty: matches[0].qty, packUnit: firstUnit, detail: '' };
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

  function inferWorkshopByFurnaces(compId, furnaces, fallbackWs) {
    const cfg = COMPANY_CFG[compId] || COMPANY_CFG.hjf;
    if (Array.isArray(furnaces) && furnaces.length) {
      const f0 = furnaces[0];
      const hit = cfg.workshops.find(w => w.furnaces.includes(f0));
      if (hit) return hit;
    }
    return fallbackWs || cfg.workshops[0];
  }

  function getPersonText(ws, customName) {
    const name = String(customName !== undefined ? customName : (ws.person || '')).trim();
    if (!name) return ws.prefix || '';
    if (!ws.prefix) return name;
    if (name.toUpperCase().includes(ws.prefix.toUpperCase())) return name;
    return `${ws.prefix} ${name}`.trim();
  }

  function buildItemRemark(item, opts) {
    const { ws, furnaceNo, allocQty, totalQty, date, packUnitOverride, cycleOverride, extraTag } = opts;
    const packUnit = packUnitOverride !== undefined ? String(packUnitOverride || '').trim() : String(item.packUnit || '').trim();
    const cycleLabel = cycleOverride !== undefined
      ? String(cycleOverride || '').trim()
      : (item.cycle === 'weekly' ? '周用量' : '月用量');
    const hasPack = Boolean(packUnit);
    const datePart = String(date || '').trim();
    const parts = [];
    if (furnaceNo != null) {
      parts.push(`${furnaceNo}号炉生产使用`);
      if (hasPack && allocQty > 0) {
        parts.push(`${fmtQty(allocQty)}${packUnit}`, `共${fmtQty(totalQty)}${packUnit}`);
      }
    } else {
      const fList = (opts.furnaces && opts.furnaces.length) ? opts.furnaces : ws.furnaces;
      parts.push(`${fList.join('.')}号炉生产使用`);
      if (hasPack && totalQty > 0) {
        parts.push(`${fmtQty(totalQty)}${packUnit}`);
      }
    }
    if (extraTag) parts.push(String(extraTag).trim());
    if (cycleLabel) parts.push(cycleLabel);
    if (datePart) parts.push(datePart);
    return parts.join(' ');
  }

  function buildItemSpecial(item, compId) {
    if (item && item.special) return item.special;
    if (item && item.code === '03000003121') {
      return compId === 'kps' ? 'KPS:1.3吨/包' : 'HJF:1.2吨/包';
    }
    return '';
  }

  /** 按配额目录勾选生成 14 列标准出库行 */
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
            _id: `q_${code}_${fNo}_${Date.now().toString(36)}`,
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
            subject: '', // 收支项目留空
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
          _id: `q_${code}_all_${Date.now().toString(36)}`,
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
          subject: '', // 收支项目留空
          remark: buildItemRemark(item, { ws, furnaceNo: null, allocQty: rawTotal, totalQty: rawTotal, date: useDate }),
          pickup: '',
          special
        });
      }
    });
    return rows;
  }

  function findHeaderColIndex(headers, kws) {
    for (let i = 0; i < headers.length; i++) {
      const h = String(headers[i] || '').replace(/\s+/g, '');
      if (!h) continue;
      if (kws.some(k => h === k || h.includes(k))) return i;
    }
    return -1;
  }

  /**
   * 智能解析领料单矩阵（Excel 二维数组或粘贴 TSV）：
   * 支持：
   * 1) 无表头 10 列格式（如截图：日期 | 领料人 | 仓库 | 编码 | 名称 | 长名称规格 | 单位 | 数量 | 备注 | 补充备注）
   * 2) 带表头格式（自动识别前 8 行表头列映射）
   */
  function parseRequisitionMatrix(aoa, opts = {}) {
    const compId = opts.compId || 'hjf';
    const comp = COMPANY_CFG[compId] || COMPANY_CFG.hjf;
    const defaultWs = opts.ws || comp.workshops[0];
    const defaultDate = opts.date || U.localTodayStr();
    const catalog = Array.isArray(opts.catalog) ? opts.catalog : DEFAULT_CATALOG;
    const catByCode = new Map(catalog.map(it => [normCode(it.code), it]));

    const nonEmpty = (aoa || [])
      .map(r => (Array.isArray(r) ? r.map(v => String(v ?? '').trim()) : []))
      .filter(r => r.some(Boolean));
    if (!nonEmpty.length) return { rows: [], changes: [], newItems: [] };

    // 自动探测是否存在表头行
    let hdrIdx = -1;
    for (let i = 0; i < Math.min(8, nonEmpty.length); i++) {
      const joined = nonEmpty[i].join('|');
      if (/(物料编码|物资编码|编码)/.test(joined) && /(数量|实发|领用)/.test(joined)) {
        hdrIdx = i;
        break;
      }
    }

    let colMap = null;
    let startRow = 0;
    if (hdrIdx >= 0) {
      const h = nonEmpty[hdrIdx];
      colMap = {
        date: findHeaderColIndex(h, ['日期', 'date']),
        person: findHeaderColIndex(h, ['领料人', '领料员']),
        wh: findHeaderColIndex(h, ['仓库']),
        code: findHeaderColIndex(h, ['物料编码', '物资编码', '编码']),
        name: findHeaderColIndex(h, ['物资名称', '物料名称', '存货名称', '名称']),
        unit: findHeaderColIndex(h, ['主单位', '单位']),
        qty: findHeaderColIndex(h, ['实发数量', '领用数量', '数量']),
        rem1: findHeaderColIndex(h, ['行备注', '备注']),
        rem2: -1
      };
      for (let i = 0; i < h.length; i++) {
        if (i !== colMap.rem1 && /(备注|说明|补充)/.test(h[i])) { colMap.rem2 = i; break; }
      }
      startRow = hdrIdx + 1;
    }

    const outRows = [];
    const changes = [];
    const newItems = [];

    for (let rIdx = startRow; rIdx < nonEmpty.length; rIdx++) {
      const r = nonEmpty[rIdx];
      if (!r.length) continue;
      if (/^(合计|总计|序号)/.test(r[0] || '')) continue;

      let dtRaw = '', personRaw = '', whRaw = '', codeRaw = '', nameRaw = '', unitRaw = '', qtyRaw = '', rem1 = '', rem2 = '';
      if (colMap) {
        dtRaw = colMap.date >= 0 ? r[colMap.date] : '';
        personRaw = colMap.person >= 0 ? r[colMap.person] : '';
        whRaw = colMap.wh >= 0 ? r[colMap.wh] : '';
        codeRaw = colMap.code >= 0 ? r[colMap.code] : '';
        nameRaw = colMap.name >= 0 ? r[colMap.name] : '';
        unitRaw = colMap.unit >= 0 ? r[colMap.unit] : '';
        qtyRaw = colMap.qty >= 0 ? r[colMap.qty] : '';
        rem1 = colMap.rem1 >= 0 ? r[colMap.rem1] : '';
        rem2 = colMap.rem2 >= 0 ? r[colMap.rem2] : '';
      } else {
        // 无表头：自动定位物料编码列（10~11 位数字）兼容截图 10 列及省略日期/长名称的简版粘贴
        const codePos = r.findIndex(c => /^\d{10,11}$/.test(String(c).replace(/^'+/, '').trim()));
        if (codePos === 3) {
          // 截图标准 10 列：[日期, 领料人, 仓库, 编码, 名称, 长名称, 单位, 数量, 备注, 补充备注]
          dtRaw = r[0] || '';
          personRaw = r[1] || '';
          whRaw = r[2] || '';
          codeRaw = r[3] || '';
          nameRaw = r[4] || r[5] || '';
          if (r.length >= 9) {
            unitRaw = r[6] || '';
            qtyRaw = r[7] || '';
            rem1 = r[8] || '';
            rem2 = r[9] || '';
          } else {
            unitRaw = r[5] || '';
            qtyRaw = r[6] || '';
            rem1 = r[7] || '';
          }
        } else if (codePos >= 0) {
          codeRaw = r[codePos] || '';
          dtRaw = codePos > 0 && /\d{4}[./\-]\d{1,2}[./\-]\d{1,2}/.test(r[0]) ? r[0] : '';
          personRaw = codePos >= 2 ? r[1] : '';
          whRaw = codePos >= 3 ? r[2] : '';
          nameRaw = r[codePos + 1] || '';
          unitRaw = r[codePos + 3] || r[codePos + 2] || '';
          qtyRaw = r[codePos + 4] || r[codePos + 3] || '';
          rem1 = r[codePos + 5] || '';
          rem2 = r[codePos + 6] || '';
        } else {
          continue;
        }
      }

      const code = normCode(codeRaw);
      const qty = round6(parseQtySafe(qtyRaw));
      if (!code || qty <= 0) continue;

      const date = normIsoDateLocal(dtRaw, defaultDate);
      const remAll = `${rem1} ${rem2}`.trim();
      const catItem = catByCode.get(code) || null;
      const furnaces = parseFurnaceListFromRemark(remAll);
      const ws = inferWorkshopByFurnaces(compId, furnaces, defaultWs);
      const person = getPersonText(ws, personRaw || opts.personName || ws.person);
      const unit = unitRaw || (catItem ? catItem.unit : '');
      const name = nameRaw || (catItem ? catItem.name : '');
      const packInfo = parsePackInfoFromRemark(remAll);
      const hasMajorRepair = /烘炉|大修/.test(remAll);
      const isProdCat = catItem ? (catItem.cat === 'prod') : false;
      const shouldSplit = (isProdCat && !hasMajorRepair) || (hasMajorRepair && furnaces.length > 1);
      const singleFurnaceMode = !isProdCat && furnaces.length === 1 && !/1\.2\.3\.4|5\.6\.7\.8/.test(remAll);

      // 计算仓库分类（尊重既有辅料仓归类，不乱改非辅料仓明确标记）
      let warehouse = whRaw || (catItem ? CAT_WH_MAP[catItem.cat] : '辅料仓');
      if (!whRaw || whRaw === '辅料仓') {
        warehouse = catItem ? CAT_WH_MAP[catItem.cat] : '辅料仓';
      }

      const extraCycleMatch = remAll.match(/(两周使用量|双周用量|周用量|月用量|每周|每月)/);
      const extraTag = extraCycleMatch ? extraCycleMatch[1] : '';

      const effectivePackUnit = packInfo.packUnit || (catItem ? catItem.packUnit : '');
      const effectivePackQty = packInfo.packQty || (effectivePackUnit && catItem && catItem.factor && catItem.factor[compId] > 0 ? round6(qty / catItem.factor[compId]) : 0);

      if (catItem) {
        changes.push({
          code,
          name: catItem.name,
          wsId: ws.id,
          dept: ws.dept,
          oldQty: catItem.defQty[ws.id] || 0,
          newPackOrQty: effectivePackUnit && effectivePackQty > 0 ? effectivePackQty : qty,
          newRealQty: qty,
          unit,
          packUnit: effectivePackUnit,
          furnaces: furnaces.length ? furnaces : ws.furnaces
        });
      } else {
        newItems.push({
          code,
          name,
          unit,
          wsId: ws.id,
          qty,
          packQty: effectivePackQty,
          packUnit: effectivePackUnit,
          cycle: /周/.test(remAll) ? 'weekly' : 'monthly',
          cat: isProdCat ? 'prod' : 'normal',
          split4: shouldSplit,
          remark: remAll
        });
      }

      const special = catItem ? buildItemSpecial(catItem, compId) : '';

      if (shouldSplit) {
        const useFurnaces = furnaces.length ? furnaces : ws.furnaces;
        const canSplitPacks = Boolean(effectivePackUnit && effectivePackQty >= useFurnaces.length);
        const packAllocs = canSplitPacks
          ? splitIntoN(effectivePackQty, useFurnaces.length)
          : null;
        let realAllocs;
        if (packAllocs) {
          realAllocs = allocateByWeights(qty, packAllocs);
        } else if (useFurnaces.length > 1 && qty > 0 && qty < useFurnaces.length && Math.abs(qty - Math.round(qty)) < 1e-9) {
          const q = Math.round((qty / useFurnaces.length) * 100) / 100;
          realAllocs = Array(useFurnaces.length - 1).fill(q);
          realAllocs.push(round6(qty - q * (useFurnaces.length - 1)));
        } else {
          realAllocs = splitIntoN(qty, useFurnaces.length);
        }

        useFurnaces.forEach((fNo, idx) => {
          const rq = realAllocs[idx] || 0;
          if (rq <= 0) return;
          const pq = packAllocs ? packAllocs[idx] : 0;
          const parts = [`${fNo}号炉生产使用`];
          if (effectivePackUnit && pq > 0) {
            parts.push(`${fmtQty(pq)}${effectivePackUnit}`, `共${fmtQty(effectivePackQty)}${effectivePackUnit}${packInfo.detail ? `（${packInfo.detail}）` : ''}`);
          } else if (effectivePackUnit && effectivePackQty > 0) {
            parts.push(`共${fmtQty(effectivePackQty)}${effectivePackUnit}${packInfo.detail ? `（${packInfo.detail}）` : ''}`);
          }
          if (extraTag) parts.push(extraTag);
          else if (catItem && !remAll.includes('用量')) parts.push(catItem.cycle === 'weekly' ? '周用量' : '月用量');
          if (date) parts.push(date);
          outRows.push({
            _id: `imp_${code}_${fNo}_${rIdx}_${Date.now().toString(36)}`,
            date,
            dept: ws.dept,
            person,
            warehouse,
            code,
            name,
            qty: fmtQty(rq),
            unit,
            project: comp.project,
            line: `冶炼${fNo}号炉`,
            usage: '大宗物资出库',
            subject: '', // 收支项目留空
            remark: parts.join(' '),
            pickup: '',
            special
          });
        });
      } else if (singleFurnaceMode || hasMajorRepair) {
        // 单炉烘炉/大修（如 兰炭大料 3号炉烘炉使用（大修物资））
        const fNo = furnaces[0];
        const line = fNo ? `冶炼${fNo}号炉` : comp.defaultLine;
        const usage = fNo ? '大宗物资出库' : '其他综合物资';
        const remText = remAll
          ? `${remAll.replace(/[（(]\s*\d+(?:\.\d+)?\s*(?:包|袋|箱|托|捆)\s*[）)]/g, '').trim()}${effectivePackUnit && effectivePackQty > 0 ? ` ${fmtQty(effectivePackQty)}${effectivePackUnit}${packInfo.detail ? `（${packInfo.detail}）` : ''}` : ''} ${date}`.trim()
          : `${fNo ? `${fNo}号炉` : ws.furnaces.join('.') + '号炉'}生产使用 ${date}`;
        outRows.push({
          _id: `imp_${code}_s_${rIdx}_${Date.now().toString(36)}`,
          date,
          dept: ws.dept,
          person,
          warehouse,
          code,
          name,
          qty: fmtQty(qty),
          unit,
          project: comp.project,
          line,
          usage,
          subject: '', // 收支项目留空
          remark: remText.replace(/\s+/g, ' ').trim(),
          pickup: '',
          special
        });
      } else {
        // 常规/长期资产 1 行（保留领料单里如 44箱 / 8捆；无包装且单位为 个/把/纯吨 时不写包数）
        const fList = furnaces.length ? furnaces : ws.furnaces;
        const remParts = [`${fList.join('.')}号炉生产使用`];
        if (effectivePackUnit && effectivePackQty > 0) remParts.push(`${fmtQty(effectivePackQty)}${effectivePackUnit}${packInfo.detail ? `（${packInfo.detail}）` : ''}`);
        if (extraTag) remParts.push(extraTag);
        else if (catItem && !remAll.includes('用量')) remParts.push(catItem.cycle === 'weekly' ? '周用量' : '月用量');
        if (date) remParts.push(date);
        outRows.push({
          _id: `imp_${code}_1_${rIdx}_${Date.now().toString(36)}`,
          date,
          dept: ws.dept,
          person,
          warehouse,
          code,
          name,
          qty: fmtQty(qty),
          unit,
          project: comp.project,
          line: comp.defaultLine,
          usage: '其他综合物资',
          subject: '', // 收支项目留空
          remark: remParts.join(' '),
          pickup: '',
          special
        });
      }
    }

    return { rows: outRows, changes, newItems };
  }

  /** 判断剪贴板 TSV 是否为 9~11 列辅料仓领料单复制内容（与 14 列已核算成品表严格区分） */
  function looksLikeRequisitionTsv(tsvText) {
    const lines = String(tsvText || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n').filter(l => l.trim());
    if (!lines.length) return false;
    let hits = 0;
    for (const line of lines) {
      if (/HF9999|KP9999|OT9999/i.test(line)) return false;
      const cols = line.split('\t').map(c => String(c || '').trim());
      if (cols.length < 7 || cols.length > 12) continue;
      const hasCode = cols.some(c => /^\d{10,11}$/.test(c.replace(/^'+/, '')));
      const hasDate = /\d{4}[./年\-]\d{1,2}[./月\-]\d{1,2}/.test(cols[0] || '');
      const hasAuxOrFurnace = /辅料仓/.test(line) || /(?:#|号)炉/.test(line);
      if (hasCode && (hasDate || hasAuxOrFurnace)) hits++;
    }
    return hits > 0;
  }

  function rowObjTo14(r) {
    return ROW_KEYS_14.map(k => r[k] ?? '');
  }

  // ==================== 状态与持久化 ====================
  const state = {
    _loaded: false,
    activeTab: 'work', // 'work' | 'today' | 'history' | 'quota'
    compId: 'hjf',
    wsByComp: { hjf: 'f1', kps: 'f3' },
    selectedWsByComp: { hjf: ['f1'], kps: ['f3'] },
    date: U.localTodayStr(),
    personByWs: {},
    cycleFilter: 'all',
    syncQuotaOnImport: true,
    catalog: cloneDefaultCatalog(),
    selectedByWs: {},
    qtyByWs: {},
    allocByWs: {},
    workRowsByComp: { hjf: [], kps: [] }, // HJF 风格工作台 14 列行（可直接修改、粘贴、导入领料单、按周/月载入）
    lastImportNote: '',
    batches: [],
    todayPage: 1,
    historyPage: 1,
    stockCache: { hjf: { map: new Map(), loaded: false }, kps: { map: new Map(), loaded: false } },
    masterCount: { hjf: 0, kps: 0 },
    reqSheets: null,
    reqFileName: ''
  };

  let _auxRoot = null;

  function wsKey(compId = state.compId, wsId = state.wsByComp[compId]) {
    return `${compId}:${wsId}`;
  }

  function getSelectedWsIds(compId = state.compId) {
    const cfg = COMPANY_CFG[compId] || COMPANY_CFG.hjf;
    const valid = new Set(cfg.workshops.map(w => w.id));
    const raw = (state.selectedWsByComp && Array.isArray(state.selectedWsByComp[compId]))
      ? state.selectedWsByComp[compId].filter(id => valid.has(id))
      : [];
    if (raw.length) return raw;
    const fb = valid.has(state.wsByComp[compId]) ? state.wsByComp[compId] : cfg.workshops[0].id;
    return [fb];
  }

  function getSelectedWsList(compId = state.compId) {
    const cfg = COMPANY_CFG[compId] || COMPANY_CFG.hjf;
    const ids = new Set(getSelectedWsIds(compId));
    const list = cfg.workshops.filter(w => ids.has(w.id));
    return list.length ? list : [cfg.workshops[0]];
  }

  function toggleSelectedWs(compId, wsId) {
    const cfg = COMPANY_CFG[compId] || COMPANY_CFG.hjf;
    if (!cfg.workshops.some(w => w.id === wsId)) return;
    const cur = getSelectedWsIds(compId).slice();
    const idx = cur.indexOf(wsId);
    if (idx >= 0) {
      if (cur.length === 1) { U.toast('至少保留一个车间', 'warn'); return; }
      cur.splice(idx, 1);
    } else {
      cur.push(wsId);
    }
    if (!state.selectedWsByComp) state.selectedWsByComp = { hjf: ['f1'], kps: ['f3'] };
    state.selectedWsByComp[compId] = cfg.workshops.map(w => w.id).filter(id => cur.includes(id));
    if (!state.selectedWsByComp[compId].includes(state.wsByComp[compId])) {
      state.wsByComp[compId] = state.selectedWsByComp[compId][0];
    }
  }

  function getWeekRangeMonSun(dateStr) {
    const m = String(dateStr || '').match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return { mon: '', sun: '', dayOfWeek: -1, dayOfMonth: -1, monthKey: '' };
    const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
    const dt = new Date(y, mo - 1, d);
    const dow = dt.getDay(); // 0=周日, 1=周一
    const diffToMon = dow === 0 ? -6 : (1 - dow);
    const fmt = (x) => `${x.getFullYear()}-${String(x.getMonth() + 1).padStart(2, '0')}-${String(x.getDate()).padStart(2, '0')}`;
    const monDt = new Date(y, mo - 1, d + diffToMon);
    const sunDt = new Date(y, mo - 1, d + diffToMon + 6);
    return { mon: fmt(monDt), sun: fmt(sunDt), dayOfWeek: dow, dayOfMonth: d, monthKey: `${m[1]}-${m[2]}` };
  }

  function computeAuxCycleAlerts(dateStr, compId, batches, catalog) {
    const info = getWeekRangeMonSun(dateStr);
    const isEarlyMonth = info.dayOfMonth >= 1 && info.dayOfMonth <= 5;
    const isMonday = info.dayOfWeek === 1;
    const weeklyCodes = new Set();
    const monthlyCodes = new Set();
    (catalog || DEFAULT_CATALOG).forEach(it => {
      const c = normCode(it.code);
      if (!c) return;
      if (it.cycle === 'weekly') weeklyCodes.add(c);
      else monthlyCodes.add(c);
    });
    const compBatches = (batches || []).filter(b => b && b.compId === compId);
    let monthlyDone = false;
    let weeklyDone = false;
    for (const b of compBatches) {
      const bd = String(b.date || '');
      if (!/^\d{4}-\d{2}-\d{2}$/.test(bd)) continue;
      const rows = Array.isArray(b.rows) ? b.rows : [];
      if (info.monthKey && bd.startsWith(info.monthKey)) {
        if (rows.some(r => monthlyCodes.has(normCode(r.code)))) monthlyDone = true;
      }
      if (info.mon && info.sun && bd >= info.mon && bd <= info.sun) {
        if (rows.some(r => weeklyCodes.has(normCode(r.code)))) weeklyDone = true;
      }
      if (monthlyDone && weeklyDone) break;
    }
    const monthlyDuePending = isEarlyMonth && !monthlyDone;
    const weeklyDuePending = isMonday && !weeklyDone;
    let badgeText = '';
    let badgeLevel = '';
    if (monthlyDuePending && weeklyDuePending) { badgeText = '月初+周一'; badgeLevel = 'danger'; }
    else if (monthlyDuePending) { badgeText = '月初'; badgeLevel = 'danger'; }
    else if (weeklyDuePending) { badgeText = '周一'; badgeLevel = 'warn'; }
    return {
      dateStr: String(dateStr || ''),
      monthKey: info.monthKey,
      weekMon: info.mon,
      weekSun: info.sun,
      dayOfMonth: info.dayOfMonth,
      dayOfWeek: info.dayOfWeek,
      isEarlyMonth,
      isMonday,
      monthlyDone,
      weeklyDone,
      monthlyDuePending,
      weeklyDuePending,
      badgeText,
      badgeLevel
    };
  }

  function syncSidebarAuxBadge() {
    if (typeof WB === 'undefined' || typeof WB.setNavBadge !== 'function') return;
    const al = computeAuxCycleAlerts(state.date, state.compId, state.batches, state.catalog);
    WB.setNavBadge('mod_aux_outbound', al.badgeText, al.badgeLevel);
  }

  function ensureWsMaps(compId, wsId) {
    const k = wsKey(compId, wsId);
    if (!state.selectedByWs[k]) state.selectedByWs[k] = {};
    if (!state.qtyByWs[k]) state.qtyByWs[k] = {};
    if (!state.allocByWs[k]) state.allocByWs[k] = {};
    return { sel: state.selectedByWs[k], qty: state.qtyByWs[k], alloc: state.allocByWs[k] };
  }

  function getWorkRows(compId = state.compId) {
    if (!state.workRowsByComp) state.workRowsByComp = { hjf: [], kps: [] };
    if (!Array.isArray(state.workRowsByComp[compId])) state.workRowsByComp[compId] = [];
    return state.workRowsByComp[compId];
  }

  function serializeState() {
    return {
      compId: state.compId,
      wsByComp: state.wsByComp,
      selectedWsByComp: state.selectedWsByComp,
      date: state.date,
      personByWs: state.personByWs,
      cycleFilter: state.cycleFilter,
      syncQuotaOnImport: state.syncQuotaOnImport,
      catalog: state.catalog,
      selectedByWs: state.selectedByWs,
      qtyByWs: state.qtyByWs,
      allocByWs: state.allocByWs,
      workRowsByComp: state.workRowsByComp,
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
      selectedWsByComp: obj.selectedWsByComp || state.selectedWsByComp,
      date: obj.date || state.date,
      personByWs: obj.personByWs || {},
      cycleFilter: obj.cycleFilter || 'all',
      syncQuotaOnImport: obj.syncQuotaOnImport !== false,
      catalog: Array.isArray(obj.catalog) && obj.catalog.length ? obj.catalog : cloneDefaultCatalog(),
      selectedByWs: obj.selectedByWs || {},
      qtyByWs: obj.qtyByWs || {},
      allocByWs: obj.allocByWs || {},
      workRowsByComp: obj.workRowsByComp && typeof obj.workRowsByComp === 'object' ? obj.workRowsByComp : { hjf: [], kps: [] },
      batches: Array.isArray(obj.batches) ? obj.batches : []
    });
    WB.Store.save(STORE_KEY, serializeState());
    syncSidebarAuxBadge();
    if (_auxRoot) renderModule(_auxRoot);
  }

  async function hydrateState() {
    if (state._loaded) return;
    const saved = await WB.Store.load(STORE_KEY);
    if (saved && typeof saved === 'object') {
      if (saved.compId && COMPANY_CFG[saved.compId]) state.compId = saved.compId;
      if (saved.wsByComp && typeof saved.wsByComp === 'object') state.wsByComp = { hjf: 'f1', kps: 'f3', ...saved.wsByComp };
      if (saved.selectedWsByComp && typeof saved.selectedWsByComp === 'object') {
        state.selectedWsByComp = {
          hjf: Array.isArray(saved.selectedWsByComp.hjf) && saved.selectedWsByComp.hjf.length ? saved.selectedWsByComp.hjf : [state.wsByComp.hjf || 'f1'],
          kps: Array.isArray(saved.selectedWsByComp.kps) && saved.selectedWsByComp.kps.length ? saved.selectedWsByComp.kps : [state.wsByComp.kps || 'f3']
        };
      } else {
        state.selectedWsByComp = { hjf: [state.wsByComp.hjf || 'f1'], kps: [state.wsByComp.kps || 'f3'] };
      }
      if (/^\d{4}-\d{2}-\d{2}$/.test(saved.date || '')) state.date = saved.date;
      if (saved.personByWs && typeof saved.personByWs === 'object') state.personByWs = saved.personByWs;
      if (['all', 'weekly', 'monthly'].includes(saved.cycleFilter)) state.cycleFilter = saved.cycleFilter;
      if (typeof saved.syncQuotaOnImport === 'boolean') state.syncQuotaOnImport = saved.syncQuotaOnImport;
      if (Array.isArray(saved.catalog) && saved.catalog.length) {
        state.catalog = saved.catalog.map(it => ({ ...it, code: normCode(it.code) }));
      }
      if (saved.selectedByWs && typeof saved.selectedByWs === 'object') state.selectedByWs = saved.selectedByWs;
      if (saved.qtyByWs && typeof saved.qtyByWs === 'object') state.qtyByWs = saved.qtyByWs;
      if (saved.allocByWs && typeof saved.allocByWs === 'object') state.allocByWs = saved.allocByWs;
      if (saved.workRowsByComp && typeof saved.workRowsByComp === 'object') state.workRowsByComp = { hjf: [], kps: [], ...saved.workRowsByComp };
      if (Array.isArray(saved.batches)) state.batches = saved.batches;
    }
    // 首次打开工作台若为空，自动载入当前公司默认 21 项非 0 配额（开箱即用，也可直接导入领料单替换）
    const hjfW = getWorkRows('hjf');
    if (!hjfW.length && !state.batches.length) {
      const ws1 = COMPANY_CFG.hjf.workshops[0];
      const initSel = {};
      state.catalog.forEach(it => { if ((it.defQty[ws1.id] || 0) > 0) initSel[normCode(it.code)] = true; });
      state.workRowsByComp.hjf = buildDraftRows({
        compId: 'hjf', ws: ws1, date: state.date, personName: ws1.person,
        catalog: state.catalog, selections: initSel, qtyMap: {}, allocOverrides: {}
      });
    }
    state._loaded = true;
    syncSidebarAuxBadge();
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
        code: c, baseQty, usedQty,
        liveQty: round6(baseQty - usedQty),
        name: it.name || '', unit: it.unit || '', warehouses: it.warehouses || ''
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
    const rows = getWorkRows(compId).filter(r => r && normCode(r.code) && parseQtySafe(r.qty) > 0);
    if (!rows.length) {
      U.toast('工作台无有效出库行', 'warn');
      return;
    }
    const useDate = rows[0].date || state.date || U.localTodayStr();
    if (!/^\d{4}-\d{2}-\d{2}$/.test(useDate)) {
      U.toast('请填写有效业务日期', 'warn');
      return;
    }
    const batchSig = makeBatchSig(compId, ws.id, useDate, rows);
    const dupBatch = state.batches.find(b => (b.sig || makeBatchSig(b.compId, b.wsId, b.date, b.rows)) === batchSig);
    if (dupBatch) {
      U.toast(`该批次已于 ${dupBatch.createdAt} 入账（如需重开请先在底表撤回）`, 'warn');
      return;
    }

    _auxCommitting = true;
    try {
      const batchId = `aux_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
      const today = U.localTodayStr();
      const curMaster = await idbGet(cfg.dbName, cfg.masterKey, []);
      const nextMaster = Array.isArray(curMaster) ? curMaster.slice() : [];
      const addedRecords = rows.map((r, i) => {
        const rowWs = cfg.workshops.find(w => w.dept === r.dept) || ws;
        return {
          ...r,
          _id: `${batchId}_${i}`,
          _intakeDate: today,
          _auxBatchId: batchId,
          _auxSource: 'mod_aux_outbound',
          _auxCompany: compId,
          _auxWs: rowWs.id,
          date: r.date || useDate,
          code: normCode(r.code),
          subject: '' // 收支项目严格留空
        };
      });
      nextMaster.push(...addedRecords);
      await idbSet(cfg.dbName, cfg.masterKey, nextMaster);
      await notifyLedgerAndCloud(cfg, nextMaster);

      const itemCount = new Set(addedRecords.map(r => r.code)).size;
      const depts = Array.from(new Set(addedRecords.map(r => r.dept).filter(Boolean)));
      const wsIds = Array.from(new Set(addedRecords.map(r => r._auxWs).filter(Boolean)));
      const batch = {
        id: batchId,
        sig: batchSig,
        createdAt: new Date().toLocaleString('zh-CN', { hour12: false }),
        compId,
        wsId: wsIds[0] || ws.id,
        wsIds,
        dept: depts.join('+') || ws.dept,
        date: useDate,
        person: Array.from(new Set(addedRecords.map(r => r.person).filter(Boolean))).join(' / '),
        itemCount,
        rowsCount: addedRecords.length,
        totalSummary: Array.from(addedRecords.reduce((m, r) => {
          const key = `${r.name}(${r.unit})`;
          m.set(key, round6((m.get(key) || 0) + parseQtySafe(r.qty)));
          return m;
        }, new Map()).entries()).map(([nm, q]) => `${nm} ${fmtQty(q)}`).join('；'),
        rows: addedRecords
      };
      pushUndoSnapshot();
      state.batches.unshift(batch);
      persistState();
      syncSidebarAuxBadge();
      await refreshLiveStock(compId, true);
      state.activeTab = 'history';
      state.historyPage = 1;
      U.toast(`已加入 ${cfg.label} 总账并核扣：${addedRecords.length} 行（${itemCount} 项）`, 'success');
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
    syncSidebarAuxBadge();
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
    syncSidebarAuxBadge();
    await refreshLiveStock(batch.compId, true);
    if (opts.jump) {
      state.compId = batch.compId;
      state.activeTab = 'history';
    }
    if (_auxRoot) renderModule(_auxRoot);
    return { ok: true, msg: item.title };
  }

  function applyParsedRequisition(res, mode = 'replace') {
    if (!res || !res.rows.length) {
      U.toast('未识别到有效辅料仓领料行', 'warn');
      return;
    }
    pushUndoSnapshot();
    const cur = getWorkRows(state.compId);
    state.workRowsByComp[state.compId] = mode === 'append' ? [...cur, ...res.rows] : res.rows;
    if (mode !== 'append') clearSelection('work');
    if (res.rows[0].date) state.date = res.rows[0].date;

    let syncedCnt = 0;
    let addedCnt = 0;
    if (state.syncQuotaOnImport) {
      (res.changes || []).forEach(ch => {
        const it = state.catalog.find(x => normCode(x.code) === ch.code);
        if (it && ch.wsId) {
          it.defQty[ch.wsId] = ch.newPackOrQty;
          const { qty, alloc } = ensureWsMaps(state.compId, ch.wsId);
          qty[ch.code] = ch.newPackOrQty;
          delete alloc[ch.code];
          syncedCnt++;
        }
      });
      (res.newItems || []).forEach(ni => {
        if (state.catalog.some(x => normCode(x.code) === ni.code)) return;
        state.catalog.push({
          seq: state.catalog.length + 1,
          code: ni.code,
          name: ni.name,
          unit: ni.unit || '吨',
          cycle: ni.cycle || 'monthly',
          cat: ni.cat || 'normal',
          split4: Boolean(ni.split4),
          packUnit: ni.packUnit || '',
          factor: { hjf: 1, kps: 1 },
          defQty: { f1: 0, f2: 0, f3: 0, f4: 0, f5: 0, [ni.wsId]: ni.packUnit && ni.packQty > 0 ? ni.packQty : ni.qty },
          specNote: '',
          special: ''
        });
        addedCnt++;
      });
    }
    state.lastImportNote = `已导入 ${res.rows.length} 行（更新配额 ${syncedCnt} 项 / 新增物资 ${addedCnt} 项）`;
    state.activeTab = 'work';
    persistState();
    syncSidebarAuxBadge();
    U.toast(state.lastImportNote, 'success');
    if (_auxRoot) renderModule(_auxRoot);
  }

  function loadQuotaCycleToWork(cycleMode, append = false) {
    const compId = state.compId;
    const wsList = getSelectedWsList(compId);
    const allGenerated = [];
    const loadedNames = [];
    wsList.forEach(ws => {
      const k = wsKey(compId, ws.id);
      const { sel, qty, alloc } = ensureWsMaps(compId, ws.id);
      const tempSel = {};
      state.catalog.forEach(it => {
        const code = normCode(it.code);
        if (cycleMode === 'selected') {
          if (sel[code]) tempSel[code] = true;
        } else if (cycleMode === 'all' || it.cycle === cycleMode) {
          const q = parseQtySafe(qty[code] !== undefined ? qty[code] : (it.defQty[ws.id] || 0));
          if (q > 0) tempSel[code] = true;
        }
      });
      const rows = buildDraftRows({
        compId, ws, date: state.date, personName: state.personByWs[k] !== undefined ? state.personByWs[k] : ws.person,
        catalog: state.catalog, selections: tempSel, qtyMap: qty, allocOverrides: alloc
      });
      if (rows.length) {
        allGenerated.push(...rows);
        loadedNames.push(ws.dept);
      }
    });
    if (!allGenerated.length) { U.toast('所选车间当前无非 0 配额物资', 'warn'); return; }
    pushUndoSnapshot();
    state.workRowsByComp[compId] = append ? [...getWorkRows(compId), ...allGenerated] : allGenerated;
    if (!append) clearSelection('work');
    const modeLabel = cycleMode === 'weekly' ? '按周' : (cycleMode === 'monthly' ? '按月' : (cycleMode === 'selected' ? '已勾选' : '全部'));
    state.lastImportNote = `已载入 ${loadedNames.join('+')} ${modeLabel} ${allGenerated.length} 行`;
    state.activeTab = 'work';
    persistState();
    U.toast(state.lastImportNote, 'success');
    if (_auxRoot) renderModule(_auxRoot);
  }

  async function handleReqExcelFile(file) {
    if (!file) return;
    try {
      const wb = await U.readSpreadsheet(file);
      state.reqFileName = file.name || '';
      state.reqSheets = wb && Array.isArray(wb.sheets) ? wb.sheets : [];
      if (!state.reqSheets.length) { U.toast('表格无有效工作表', 'warn'); return; }
      const ws = getWsObj(state.compId, state.wsByComp[state.compId]);
      const k = wsKey(state.compId, ws.id);
      const parsed = parseRequisitionMatrix(state.reqSheets[0].aoa || [], {
        compId: state.compId,
        ws,
        date: state.date,
        personName: state.personByWs[k],
        catalog: state.catalog
      });
      applyParsedRequisition(parsed, 'replace');
    } catch (err) {
      U.toast('领料单解析失败：' + (err.message || err), 'error');
    }
  }

  function exportRowsExcel(rows, fileName) {
    U.exportWorkbook([
      {
        name: '辅料仓出库14列',
        headers: HEADERS_14,
        rows: rows.map(rowObjTo14),
        textCols: [3, 7, 10],
        numCols: [5],
        colWidths: [14, 22, 18, 15, 16, 10, 7, 20, 14, 15, 10, 38, 10, 18]
      }
    ], fileName);
    U.toast('已导出：' + fileName, 'success');
  }

  function buildAuxCopyPayload(matrix, colOffset = 0) {
    const plainText = (matrix || [])
      .map(r => r.map(v => String(v ?? '').replace(/[\r\n\t]+/g, ' ')).join('\t'))
      .join('\n');
    const esc = v => U.escHtml(String(v ?? ''));
    const bodyHtml = (matrix || []).map(row => {
      const tds = row.map((val, c) => {
        const absCol = c + colOffset;
        const isText = absCol === 3 || absCol === 7 || absCol === 10;
        const st = isText
          ? 'mso-number-format:"\\@";white-space:nowrap;'
          : (absCol === 5 ? 'text-align:right;white-space:nowrap;' : 'white-space:nowrap;');
        return `<td style="${st}">${esc(val)}</td>`;
      }).join('');
      return `<tr>${tds}</tr>`;
    }).join('');
    const htmlText = `<table><tbody>${bodyHtml}</tbody></table>`;
    return { plainText, htmlText };
  }

  async function copyMatrixWithExcelFormat(matrix, colOffset = 0, label = '', ev = null) {
    if (!matrix || !matrix.length) { U.toast('无数据可复制', 'warn'); return false; }
    const { plainText, htmlText } = buildAuxCopyPayload(matrix, colOffset);
    let ok = false;
    if (typeof ClipboardItem !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.write === 'function') {
      try {
        await navigator.clipboard.write([
          new ClipboardItem({
            'text/html': new Blob([htmlText], { type: 'text/html' }),
            'text/plain': new Blob([plainText], { type: 'text/plain' })
          })
        ]);
        ok = true;
      } catch {}
    }
    if (!ok && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
      try { await navigator.clipboard.writeText(plainText); ok = true; } catch {}
    }
    if (!ok) {
      const ta = document.createElement('textarea');
      ta.value = plainText;
      ta.setAttribute('readonly', '');
      ta.style.cssText = 'position:fixed;left:-9999px;top:0;opacity:0;';
      document.body.appendChild(ta);
      ta.select();
      try { ok = document.execCommand('copy'); } catch {}
      ta.remove();
    }
    const msg = label || `已复制 ${matrix.length} 行 × ${(matrix[0] || []).length} 列`;
    if (ok) {
      if (typeof U.popCopyBadge === 'function') U.popCopyBadge(msg);
      else U.toast(msg, 'success');
    } else {
      U.toast('复制失败', 'warn');
    }
    return ok;
  }

  async function copyRowsTsv(rows, ev) {
    if (!rows.length) { U.toast('无数据可复制', 'warn'); return; }
    const matrix = rows.map(rowObjTo14);
    await copyMatrixWithExcelFormat(matrix, 0, `已复制 ${rows.length} 行（14列）`, ev);
  }

  // ==================== HJF 同款多选格 / 拖选 / 粘贴 / 行内编辑引擎 ====================
  const selState = {
    work:  { active: false, dragging: false, r0: -1, c0: -1, r1: -1, c1: -1 },
    today: { active: false, dragging: false, r0: -1, c0: -1, r1: -1, c1: -1 }
  };
  let activeGrid = 'work';
  let _editingCell = null;

  function getActiveGridRows(grid) {
    if (grid === 'today') {
      const todayIso = U.localTodayStr();
      return state.batches
        .filter(b => b.compId === state.compId && (b.date === todayIso || b.date === state.date))
        .flatMap(b => b.rows || []);
    }
    return getWorkRows(state.compId);
  }

  function getSelBounds(grid) {
    const st = selState[grid];
    if (!st || !st.active || st.r0 < 0 || st.c0 < 0) return null;
    return {
      rMin: Math.min(st.r0, st.r1),
      rMax: Math.max(st.r0, st.r1),
      cMin: Math.min(st.c0, st.c1),
      cMax: Math.max(st.c0, st.c1)
    };
  }

  function getGridDom(grid) {
    if (!_auxRoot) return {};
    return {
      tbody: _auxRoot.querySelector(`#aux-${grid}-tbody`),
      bar: _auxRoot.querySelector(`#aux-${grid}-bulkbar`),
      info: _auxRoot.querySelector(`#aux-${grid}-selinfo`)
    };
  }

  function applySelectionStyles(grid) {
    const { tbody, bar, info } = getGridDom(grid);
    if (!tbody) return;
    tbody.querySelectorAll('td.excel-cell-selected, td.excel-cell-active, td.sel-top, td.sel-bottom, td.sel-left, td.sel-right').forEach(td => {
      td.classList.remove('excel-cell-selected', 'excel-cell-active', 'sel-top', 'sel-bottom', 'sel-left', 'sel-right');
    });
    const b = getSelBounds(grid);
    if (!b) {
      if (bar) bar.style.display = 'none';
      return;
    }
    const st = selState[grid];
    let count = 0;
    for (let r = b.rMin; r <= b.rMax; r++) {
      const tr = tbody.children[r];
      if (!tr) continue;
      for (let c = b.cMin; c <= b.cMax; c++) {
        const td = tr.children[c + 1];
        if (!td) continue;
        td.classList.add('excel-cell-selected');
        if (r === b.rMin) td.classList.add('sel-top');
        if (r === b.rMax) td.classList.add('sel-bottom');
        if (c === b.cMin) td.classList.add('sel-left');
        if (c === b.cMax) td.classList.add('sel-right');
        if (r === st.r0 && c === st.c0) td.classList.add('excel-cell-active');
        count++;
      }
    }
    if (bar && info) {
      bar.style.display = 'flex';
      info.textContent = `已选中 ${b.rMax - b.rMin + 1} 行 × ${b.cMax - b.cMin + 1} 列（共 ${count} 格）`;
    }
  }

  function clearSelection(grid) {
    selState[grid] = { active: false, dragging: false, r0: -1, c0: -1, r1: -1, c1: -1 };
    applySelectionStyles(grid);
  }

  function selectAllGrid(grid) {
    const rows = getActiveGridRows(grid);
    if (!rows.length) { U.toast('当前表格暂无数据', 'warn'); return; }
    activeGrid = grid;
    selState[grid] = { active: true, dragging: false, r0: 0, c0: 0, r1: rows.length - 1, c1: ROW_KEYS_14.length - 1 };
    applySelectionStyles(grid);
  }

  function getSelectionMatrix(grid) {
    const b = getSelBounds(grid);
    if (!b) return null;
    const rows = getActiveGridRows(grid);
    const matrix = [];
    for (let r = b.rMin; r <= b.rMax; r++) {
      const row = rows[r];
      if (!row) continue;
      const line = [];
      for (let c = b.cMin; c <= b.cMax; c++) {
        line.push(row[ROW_KEYS_14[c]] ?? '');
      }
      matrix.push(line);
    }
    return { matrix, b };
  }

  async function copySelectedRange(grid, ev = null) {
    const res = getSelectionMatrix(grid);
    if (!res || !res.matrix.length) { U.toast('请先点击或框选单元格', 'warn'); return; }
    const rowsN = res.b.rMax - res.b.rMin + 1;
    const colsN = res.b.cMax - res.b.cMin + 1;
    await copyMatrixWithExcelFormat(res.matrix, res.b.cMin, `已复制 ${rowsN} 行 × ${colsN} 列`, ev);
  }

  function startAuxCellEdit(grid, rIdx, cIdx) {
    if (grid !== 'work') return;
    const rows = getActiveGridRows('work');
    const row = rows[rIdx];
    const { tbody } = getGridDom('work');
    if (!row || !tbody || !tbody.children[rIdx]) return;
    const td = tbody.children[rIdx].children[cIdx + 1];
    if (!td || td.querySelector('input.aux-inline-editor')) return;
    const key = ROW_KEYS_14[cIdx];
    const oldVal = String(row[key] ?? '');
    const inp = document.createElement('input');
    inp.type = 'text';
    inp.className = 'aux-inline-editor';
    inp.value = oldVal;
    inp.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;border:2px solid #2563eb;background:#fff;padding:0 6px;font-size:12px;outline:none;z-index:20;box-sizing:border-box;';
    if (key === 'code') inp.style.fontFamily = 'monospace';
    if (key === 'qty') inp.style.textAlign = 'right';
    td.textContent = '';
    td.appendChild(inp);
    _editingCell = { grid, rIdx, cIdx, cancelled: false };
    inp.focus();
    inp.select();

    const finish = (commit, moveNext = '') => {
      if (!_editingCell) return;
      const curEdit = _editingCell;
      _editingCell = null;
      const newVal = commit ? (key === 'code' ? normCode(inp.value) : inp.value) : oldVal;
      if (commit && newVal !== oldVal) {
        pushUndoSnapshot();
        row[key] = newVal;
        persistState();
      }
      td.textContent = newVal;
      if (moveNext === 'down' && curEdit.rIdx < rows.length - 1) {
        selState.work = { active: true, dragging: false, r0: curEdit.rIdx + 1, c0: curEdit.cIdx, r1: curEdit.rIdx + 1, c1: curEdit.cIdx };
      } else if (moveNext === 'right' && curEdit.cIdx < ROW_KEYS_14.length - 1) {
        selState.work = { active: true, dragging: false, r0: curEdit.rIdx, c0: curEdit.cIdx + 1, r1: curEdit.rIdx, c1: curEdit.cIdx + 1 };
      }
      if (commit && newVal !== oldVal && (key === 'code' || key === 'qty') && _auxRoot) {
        renderModule(_auxRoot);
      } else {
        applySelectionStyles('work');
      }
    };

    inp.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true, 'down'); }
      else if (e.key === 'Tab') { e.preventDefault(); finish(true, 'right'); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    inp.onblur = () => finish(true);
  }

  function applyBulkFillAux() {
    const b = getSelBounds('work');
    const inp = _auxRoot && _auxRoot.querySelector('#aux-work-bulkinput');
    if (!b || !inp) return;
    const rows = getWorkRows(state.compId);
    const val = inp.value;
    pushUndoSnapshot();
    for (let r = b.rMin; r <= b.rMax; r++) {
      const row = rows[r];
      if (!row) continue;
      for (let c = b.cMin; c <= b.cMax; c++) {
        const key = ROW_KEYS_14[c];
        row[key] = key === 'code' ? normCode(val) : val;
      }
    }
    persistState();
    U.toast(`已填充 ${b.rMax - b.rMin + 1} 行 × ${b.cMax - b.cMin + 1} 列`, 'success');
    if (_auxRoot) renderModule(_auxRoot);
  }

  function clearSelectedAuxCells() {
    const b = getSelBounds('work');
    if (!b) return;
    const rows = getWorkRows(state.compId);
    pushUndoSnapshot();
    for (let r = b.rMin; r <= b.rMax; r++) {
      const row = rows[r];
      if (!row) continue;
      for (let c = b.cMin; c <= b.cMax; c++) row[ROW_KEYS_14[c]] = '';
    }
    persistState();
    if (_auxRoot) renderModule(_auxRoot);
    U.toast('已清空选中单元格', 'success');
  }

  function deleteSelectedAuxRows() {
    const b = getSelBounds('work');
    if (!b) { U.toast('请先框选或点击要删除的行', 'warn'); return; }
    const rows = getWorkRows(state.compId);
    pushUndoSnapshot();
    rows.splice(b.rMin, b.rMax - b.rMin + 1);
    clearSelection('work');
    persistState();
    if (_auxRoot) renderModule(_auxRoot);
  }

  function pasteMatrixToWorkGrid(tsvText) {
    const b = getSelBounds('work');
    if (!b || !tsvText) return false;
    const gridData = String(tsvText).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    while (gridData.length && gridData[gridData.length - 1] === '') gridData.pop();
    if (!gridData.length) return false;
    const matrix = gridData.map(line => line.split('\t'));
    const rows = getWorkRows(state.compId);
    const comp = COMPANY_CFG[state.compId] || COMPANY_CFG.hjf;
    const ws = getWsObj(state.compId, state.wsByComp[state.compId]);
    pushUndoSnapshot();
    matrix.forEach((pRow, dr) => {
      const rIdx = b.rMin + dr;
      while (rows.length <= rIdx) {
        rows.push({
          _id: `pst_${Date.now()}_${rIdx}`,
          date: state.date, dept: ws.dept, person: getPersonText(ws, state.personByWs[wsKey(state.compId, ws.id)]),
          warehouse: '辅料仓', code: '', name: '', qty: '', unit: '吨',
          project: comp.project, line: comp.defaultLine, usage: '其他综合物资',
          subject: '', remark: '', pickup: '', special: ''
        });
      }
      const target = rows[rIdx];
      pRow.forEach((val, dc) => {
        const cIdx = b.cMin + dc;
        if (cIdx >= ROW_KEYS_14.length) return;
        const key = ROW_KEYS_14[cIdx];
        target[key] = key === 'code' ? normCode(val) : String(val ?? '').trim();
      });
    });
    selState.work = {
      active: true, dragging: false,
      r0: b.rMin, c0: b.cMin,
      r1: Math.min(rows.length - 1, b.rMin + matrix.length - 1),
      c1: Math.min(ROW_KEYS_14.length - 1, b.cMin + Math.max(...matrix.map(x => x.length)) - 1)
    };
    persistState();
    if (_auxRoot) renderModule(_auxRoot);
    U.toast(`已粘贴 ${matrix.length} 行`, 'success');
    return true;
  }

  let _auxAutoScrollRaf = null;
  let _auxMoveRaf = 0;
  let _auxDragMode = null; // 'cell' | 'col' | 'row'
  let _auxDragGrid = null;
  let _auxDragTbl = null;
  let _auxDragWrap = null;
  let _auxDragRect = null;
  let _auxLastX = 0;
  let _auxLastY = 0;

  function stopAuxAutoScroll() {
    if (_auxAutoScrollRaf) {
      cancelAnimationFrame(_auxAutoScrollRaf);
      _auxAutoScrollRaf = null;
    }
    if (_auxMoveRaf) {
      cancelAnimationFrame(_auxMoveRaf);
      _auxMoveRaf = 0;
    }
  }

  function updateAuxSelectionByPoint(clientX, clientY) {
    if (!_auxDragMode || !_auxDragGrid || !_auxDragTbl || !_auxDragWrap) return;
    const rect = _auxDragRect || _auxDragWrap.getBoundingClientRect();
    const px = Math.max(rect.left + 8, Math.min(rect.right - 8, clientX));
    const py = Math.max(rect.top + 8, Math.min(rect.bottom - 8, clientY));
    const el = document.elementFromPoint(px, py);
    if (!el || !_auxDragTbl.contains(el)) return;
    const st = selState[_auxDragGrid];
    const rows = getActiveGridRows(_auxDragGrid);
    if (!st || !rows.length) return;
    if (_auxDragMode === 'cell') {
      const td = el.closest('td[data-r][data-c]');
      if (td) {
        const r = Number(td.dataset.r), c = Number(td.dataset.c);
        if (st.r1 !== r || st.c1 !== c) { st.r1 = r; st.c1 = c; applySelectionStyles(_auxDragGrid); }
      }
    } else if (_auxDragMode === 'row') {
      const rCell = el.closest('td[data-rowidx]') || el.closest('td[data-r]');
      if (rCell) {
        const r = Number(rCell.dataset.rowidx !== undefined ? rCell.dataset.rowidx : rCell.dataset.r);
        if (st.r1 !== r) { st.r1 = r; st.c1 = ROW_KEYS_14.length - 1; applySelectionStyles(_auxDragGrid); }
      }
    } else if (_auxDragMode === 'col') {
      const th = el.closest('th[data-col]') || el.closest('td[data-c]');
      if (th) {
        const c = Number(th.dataset.col !== undefined ? th.dataset.col : th.dataset.c);
        if (st.c1 !== c) { st.c1 = c; st.r1 = rows.length - 1; applySelectionStyles(_auxDragGrid); }
      }
    }
  }

  function runAuxAutoScroll() {
    if (!_auxDragMode || !_auxDragGrid || !_auxDragWrap) { stopAuxAutoScroll(); return; }
    const rect = _auxDragRect || _auxDragWrap.getBoundingClientRect();
    const edge = 44;
    let dx = 0, dy = 0;
    if (_auxLastX > rect.right - edge) dx = Math.min(28, Math.max(4, (_auxLastX - (rect.right - edge)) * 0.6));
    else if (_auxLastX < rect.left + edge + 36) dx = -Math.min(28, Math.max(4, ((rect.left + edge + 36) - _auxLastX) * 0.6));
    if (_auxLastY > rect.bottom - edge) dy = Math.min(24, Math.max(4, (_auxLastY - (rect.bottom - edge)) * 0.55));
    else if (_auxLastY < rect.top + edge + 28) dy = -Math.min(24, Math.max(4, ((rect.top + edge + 28) - _auxLastY) * 0.55));
    if (dx !== 0 || dy !== 0) {
      _auxDragWrap.scrollLeft += dx;
      _auxDragWrap.scrollTop += dy;
      updateAuxSelectionByPoint(_auxLastX, _auxLastY);
    }
    _auxAutoScrollRaf = requestAnimationFrame(runAuxAutoScroll);
  }

  function onAuxDragMouseMove(e) {
    if (!_auxDragMode) return;
    _auxLastX = e.clientX;
    _auxLastY = e.clientY;
    if (!_auxMoveRaf) {
      _auxMoveRaf = requestAnimationFrame(() => {
        _auxMoveRaf = 0;
        if (_auxDragMode) updateAuxSelectionByPoint(_auxLastX, _auxLastY);
      });
    }
  }

  function isAnyVisibleAuxModalOpen() {
    if (typeof document === 'undefined') return false;
    return Array.from(document.querySelectorAll('.modal-overlay, #wb-mod-tools-modal, [data-aux-modal="1"]')).some(el => {
      if (!el) return false;
      const st = getComputedStyle(el);
      return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
    });
  }

  function hasNativeNonAuxGridSelection() {
    if (typeof window === 'undefined' || !window.getSelection) return false;
    const sel = window.getSelection();
    if (!sel || !sel.toString().trim()) return false;
    const node = sel.anchorNode;
    const el = node && (node.nodeType === 1 ? node : node.parentElement);
    if (!el || !el.closest) return true;
    return !el.closest('#aux-work-table, #aux-today-table, #aux-work-tbody, #aux-today-tbody');
  }

  function getAuxCopyPayloadForEvent() {
    if (WB.activeModId !== 'mod_aux_outbound' || !_auxRoot || _editingCell) return null;
    if (state.activeTab !== 'work' && state.activeTab !== 'today') return null;
    if (isAnyVisibleAuxModalOpen() || hasNativeNonAuxGridSelection()) return null;
    const grid = state.activeTab === 'today' ? 'today' : 'work';
    const selRes = getSelectionMatrix(grid);
    if (selRes && selRes.matrix.length) {
      const { plainText, htmlText } = buildAuxCopyPayload(selRes.matrix, selRes.b.cMin);
      const rN = selRes.b.rMax - selRes.b.rMin + 1;
      const cN = selRes.b.cMax - selRes.b.cMin + 1;
      return { plainText, htmlText, label: `已复制选中的 ${rN} 行 × ${cN} 列区域` };
    }
    if (typeof window !== 'undefined' && window.getSelection && window.getSelection().toString().trim()) return null;
    const rows = getActiveGridRows(grid);
    if (!rows.length) return null;
    const matrix = rows.map(rowObjTo14);
    const { plainText, htmlText } = buildAuxCopyPayload(matrix, 0);
    return { plainText, htmlText, label: `已复制${grid === 'today' ? '今日汇总' : '工作台'}全部 ${rows.length} 行（14列）` };
  }

  function bindAuxGridGlobalEvents() {
    if (typeof window === 'undefined' || window.__auxGridGlobalBound) return;
    window.__auxGridGlobalBound = true;
    if (typeof U.registerCopyProvider === 'function') {
      U.registerCopyProvider('mod_aux_outbound', getAuxCopyPayloadForEvent);
    }
    document.addEventListener('mouseup', () => {
      if (_auxDragMode) {
        window.removeEventListener('mousemove', onAuxDragMouseMove);
      }
      _auxDragMode = null;
      _auxDragGrid = null;
      _auxDragTbl = null;
      _auxDragWrap = null;
      _auxDragRect = null;
      stopAuxAutoScroll();
      if (selState.work.dragging) selState.work.dragging = false;
      if (selState.today.dragging) selState.today.dragging = false;
    });
    document.addEventListener('keydown', e => {
      if (WB.activeModId !== 'mod_aux_outbound' || !_auxRoot || _editingCell) return;
      if (state.activeTab !== 'work' && state.activeTab !== 'today') return;
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (isAnyVisibleAuxModalOpen()) return;
      const grid = state.activeTab === 'today' ? 'today' : 'work';
      const st = selState[grid];
      const rows = getActiveGridRows(grid);
      const isMod = e.ctrlKey || e.metaKey;

      if (isMod && e.key.toLowerCase() === 'a') {
        e.preventDefault();
        selectAllGrid(grid);
        return;
      }
      if (!st.active || st.r0 < 0 || !rows.length) return;
      if (e.key === 'Escape') { clearSelection(grid); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && grid === 'work') {
        e.preventDefault();
        clearSelectedAuxCells();
        return;
      }
      if ((e.key === 'F2' || e.key === 'Enter') && grid === 'work') {
        e.preventDefault();
        startAuxCellEdit('work', st.r0, st.c0);
        return;
      }
      if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
        e.preventDefault();
        const dr = e.key === 'ArrowUp' ? -1 : (e.key === 'ArrowDown' ? 1 : 0);
        const dc = e.key === 'ArrowLeft' ? -1 : (e.key === 'ArrowRight' ? 1 : 0);
        if (e.shiftKey) {
          st.r1 = Math.max(0, Math.min(rows.length - 1, st.r1 + dr));
          st.c1 = Math.max(0, Math.min(ROW_KEYS_14.length - 1, st.c1 + dc));
        } else {
          const nr = Math.max(0, Math.min(rows.length - 1, st.r0 + dr));
          const nc = Math.max(0, Math.min(ROW_KEYS_14.length - 1, st.c0 + dc));
          st.r0 = nr; st.c0 = nc; st.r1 = nr; st.c1 = nc;
        }
        applySelectionStyles(grid);
      }
    });
    document.addEventListener('paste', e => {
      if (WB.activeModId !== 'mod_aux_outbound' || !_auxRoot || _editingCell) return;
      if (state.activeTab !== 'work') return;
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (isAnyVisibleAuxModalOpen()) return;
      const text = e.clipboardData && e.clipboardData.getData('text/plain');
      if (!text) return;
      // 优先智能识别领料单复制内容（9~11列含日期/辅料仓/编码），无需提前点选单元格
      if (looksLikeRequisitionTsv(text)) {
        const aoa = text.split(/\r?\n/).filter(l => l.trim()).map(l => l.split('\t'));
        const ws = getSelectedWsList(state.compId)[0];
        const k = wsKey(state.compId, ws.id);
        const res = parseRequisitionMatrix(aoa, {
          compId: state.compId, ws, date: state.date, personName: state.personByWs[k], catalog: state.catalog
        });
        if (res && res.rows.length) {
          e.preventDefault();
          applyParsedRequisition(res, 'replace');
          return;
        }
      }
      if (getSelBounds('work') && pasteMatrixToWorkGrid(text)) e.preventDefault();
    });
  }

  function wireAuxExcelGrid(root, grid) {
    const tbl = root.querySelector(`#aux-${grid}-table`);
    if (!tbl) return;
    const rows = getActiveGridRows(grid);
    const blurFocus = () => {
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) ae.blur();
    };
    const startDrag = (mode, ev) => {
      _auxDragMode = mode;
      _auxDragGrid = grid;
      _auxDragTbl = tbl;
      _auxDragWrap = tbl.closest ? tbl.closest('.aux-grid-wrap') : null;
      _auxDragRect = _auxDragWrap ? _auxDragWrap.getBoundingClientRect() : null;
      _auxLastX = ev.clientX;
      _auxLastY = ev.clientY;
      window.addEventListener('mousemove', onAuxDragMouseMove);
      stopAuxAutoScroll();
      _auxAutoScrollRaf = requestAnimationFrame(runAuxAutoScroll);
    };
    const corner = tbl.querySelector('thead th[data-corner]');
    if (corner) corner.onclick = () => { blurFocus(); selectAllGrid(grid); };
    tbl.querySelectorAll('thead th[data-col]').forEach(th => {
      th.addEventListener('mousedown', e => {
        if (e.button !== 0 || !rows.length || (U.isPanModeEnabled && U.isPanModeEnabled())) return;
        e.preventDefault();
        blurFocus();
        const c = Number(th.dataset.col);
        activeGrid = grid;
        if (e.shiftKey && selState[grid].active) {
          selState[grid] = { active: true, dragging: true, r0: 0, c0: selState[grid].c0, r1: rows.length - 1, c1: c };
        } else {
          selState[grid] = { active: true, dragging: true, r0: 0, c0: c, r1: rows.length - 1, c1: c };
        }
        applySelectionStyles(grid);
        startDrag('col', e);
      });
    });
    const tbody = tbl.querySelector('tbody');
    if (tbody) {
      tbody.addEventListener('mousedown', e => {
        if (e.button !== 0 || _editingCell || (U.isPanModeEnabled && U.isPanModeEnabled())) return;
        const rIdxCell = e.target.closest('td[data-rowidx]');
        if (rIdxCell) {
          e.preventDefault();
          blurFocus();
          const r = Number(rIdxCell.dataset.rowidx);
          activeGrid = grid;
          if (e.shiftKey && selState[grid].active) {
            selState[grid] = { active: true, dragging: true, r0: selState[grid].r0, c0: 0, r1: r, c1: ROW_KEYS_14.length - 1 };
          } else {
            selState[grid] = { active: true, dragging: true, r0: r, c0: 0, r1: r, c1: ROW_KEYS_14.length - 1 };
          }
          applySelectionStyles(grid);
          startDrag('row', e);
          return;
        }
        const td = e.target.closest('td[data-r][data-c]');
        if (!td) return;
        e.preventDefault();
        blurFocus();
        const r = Number(td.dataset.r);
        const c = Number(td.dataset.c);
        activeGrid = grid;
        if (e.shiftKey && selState[grid].active) {
          selState[grid].r1 = r;
          selState[grid].c1 = c;
          selState[grid].dragging = true;
        } else {
          selState[grid] = { active: true, dragging: true, r0: r, c0: c, r1: r, c1: c };
        }
        applySelectionStyles(grid);
        startDrag('cell', e);
      });
      if (grid === 'work') {
        tbody.addEventListener('dblclick', e => {
          const td = e.target.closest('td[data-r][data-c]');
          if (!td) return;
          startAuxCellEdit('work', Number(td.dataset.r), Number(td.dataset.c));
        });
      }
    }
    const btnFill = root.querySelector(`#aux-${grid}-bulkfill`);
    if (btnFill) btnFill.onclick = () => applyBulkFillAux();
    const btnClr = root.querySelector(`#aux-${grid}-clrsel`);
    if (btnClr) btnClr.onclick = () => clearSelectedAuxCells();
    const btnDel = root.querySelector(`#aux-${grid}-delselrow`);
    if (btnDel) btnDel.onclick = () => deleteSelectedAuxRows();
    const btnUndo = root.querySelector(`#aux-${grid}-undosel`);
    if (btnUndo) btnUndo.onclick = () => { if (WB.Undo && typeof WB.Undo.undo === 'function') WB.Undo.undo('mod_aux_outbound'); };
    const btnCancel = root.querySelector(`#aux-${grid}-cancelsel`);
    if (btnCancel) btnCancel.onclick = () => clearSelection(grid);
    applySelectionStyles(grid);
  }

  function openPasteModal(root) {
    const overlay = document.createElement('div');
    overlay.setAttribute('data-aux-modal', '1');
    overlay.style.cssText = 'position:fixed;inset:0;background:rgba(15,23,42,.45);z-index:9999;display:flex;align-items:center;justify-content:center;';
    overlay.innerHTML = `
      <div class="modal-box" style="width:680px;max-width:95vw;background:#fff;border-radius:12px;padding:16px 18px;box-shadow:0 20px 50px rgba(15,23,42,.25);">
        <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
          <b style="font-size:15px;">粘贴领料单明细</b>
          <button type="button" class="btn-sm" id="aux-pst-x">✕</button>
        </div>
        <textarea id="aux-pst-ta" rows="8" placeholder="直接 Ctrl+V 粘贴 Excel 领料单行" style="width:100%;border:1px solid #cbd5e1;border-radius:8px;padding:8px;font-family:monospace;font-size:12px;"></textarea>
        <div style="display:flex;justify-content:space-between;align-items:center;margin-top:10px;gap:8px;flex-wrap:wrap;">
          <label style="font-size:12px;display:inline-flex;align-items:center;gap:5px;cursor:pointer;">
            <input type="checkbox" id="aux-pst-sync" ${state.syncQuotaOnImport ? 'checked' : ''} />
            <span>同步更新配额库</span>
          </label>
          <div style="display:flex;gap:8px;">
            <button type="button" class="btn" id="aux-pst-append">追加到工作台</button>
            <button type="button" class="btn btn-primary" id="aux-pst-replace">替换工作台</button>
          </div>
        </div>
      </div>
    `;
    const close = () => overlay.remove();
    overlay.onclick = e => { if (e.target === overlay) close(); };
    document.body.appendChild(overlay);
    overlay.querySelector('#aux-pst-x').onclick = close;
    const run = (mode) => {
      const txt = overlay.querySelector('#aux-pst-ta').value || '';
      state.syncQuotaOnImport = overlay.querySelector('#aux-pst-sync').checked;
      const aoa = txt.split(/\r?\n/).filter(l => l.trim()).map(l => l.split('\t'));
      const ws = getSelectedWsList(state.compId)[0];
      const k = wsKey(state.compId, ws.id);
      const res = parseRequisitionMatrix(aoa, {
        compId: state.compId, ws, date: state.date, personName: state.personByWs[k], catalog: state.catalog
      });
      close();
      applyParsedRequisition(res, mode);
    };
    overlay.querySelector('#aux-pst-append').onclick = () => run('append');
    overlay.querySelector('#aux-pst-replace').onclick = () => run('replace');
  }

  function openAddItemModal(root) {
    const overlay = document.createElement('div');
    overlay.setAttribute('data-aux-modal', '1');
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
          <label>包装词<input id="aux-n-pack" placeholder="包/袋/箱/托/捆" class="wb-inp" style="width:100%;margin-top:3px;" /></label>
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
              <option value="prod">生产领用</option>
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
        code, name,
        unit: String(overlay.querySelector('#aux-n-unit').value || '个').trim(),
        cycle: overlay.querySelector('#aux-n-cyc').value,
        cat, split4: cat === 'prod',
        packUnit: String(overlay.querySelector('#aux-n-pack').value || '').trim(),
        factor: { hjf: fh, kps: fk },
        defQty: { f1: 0, f2: 0, f3: 0, f4: 0, f5: 0 },
        specNote: '', special: ''
      });
      persistState();
      close();
      U.toast(`已新增：${name}`, 'success');
      renderModule(root);
    };
  }

  // ==================== 渲染 HJF 出库风格面板 ====================
  function renderModule(root) {
    _auxRoot = root;
    bindAuxGridGlobalEvents();
    const compId = state.compId;
    const cfg = COMPANY_CFG[compId] || COMPANY_CFG.hjf;
    const ws = getWsObj(compId, state.wsByComp[compId]);
    const k = wsKey(compId, ws.id);
    const { sel, qty, alloc } = ensureWsMaps(compId, ws.id);
    const personVal = state.personByWs[k] !== undefined ? state.personByWs[k] : ws.person;
    const stockMap = state.stockCache[compId].map;
    const workRows = getWorkRows(compId);

    if (WB.activeModId === 'mod_aux_outbound' && typeof WB.setFormatScope === 'function') {
      WB.setFormatScope(`aux_${compId}`, `${cfg.label} 辅料仓14列`);
    }

    const plannedByCode = new Map();
    workRows.forEach(r => {
      const c = normCode(r.code);
      if (!c) return;
      plannedByCode.set(c, round6((plannedByCode.get(c) || 0) + parseQtySafe(r.qty)));
    });
    let shortageCount = 0;
    plannedByCode.forEach((pQty, c) => {
      const s = stockMap.get(c);
      if (s && round6(s.liveQty - pQty) < 0) shortageCount++;
    });

    const todayIso = U.localTodayStr();
    const todayRows = state.batches
      .filter(b => b.compId === compId && (b.date === todayIso || b.date === state.date))
      .flatMap(b => b.rows || []);
    const compBatches = state.batches.filter(b => b.compId === compId);

    const visibleItems = state.catalog.filter(it => state.cycleFilter === 'all' || it.cycle === state.cycleFilter);
    const weeklyCnt = state.catalog.filter(x => x.cycle === 'weekly').length;
    const monthlyCnt = state.catalog.filter(x => x.cycle === 'monthly').length;
    const selectedWsIds = getSelectedWsIds(compId);
    const selectedWsSet = new Set(selectedWsIds);
    const cycleAlert = computeAuxCycleAlerts(state.date, compId, state.batches, state.catalog);

    let alertStripHtml = '';
    if (cycleAlert.isEarlyMonth || cycleAlert.isMonday) {
      const pills = [];
      if (cycleAlert.isEarlyMonth) {
        if (cycleAlert.monthlyDuePending) {
          pills.push(`<div style="display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;background:#fef2f2;border:1px solid #fca5a5;color:#b91c1c;font-size:12px;font-weight:700;"><span>⚠ 月初月供待开（${cycleAlert.monthKey} · 第${cycleAlert.dayOfMonth}日）</span><button type="button" class="btn-sm btn-primary" id="aux-alert-load-m">载入按月 (${monthlyCnt})</button></div>`);
        } else {
          pills.push(`<span style="display:inline-flex;align-items:center;gap:4px;padding:5px 10px;border-radius:8px;background:#dcfce7;border:1px solid #86efac;color:#166534;font-size:12px;font-weight:700;">✅ 本月月供已入账</span>`);
        }
      }
      if (cycleAlert.isMonday) {
        if (cycleAlert.weeklyDuePending) {
          pills.push(`<div style="display:flex;align-items:center;gap:8px;padding:6px 10px;border-radius:8px;background:#fffbeb;border:1px solid #fcd34d;color:#92400e;font-size:12px;font-weight:700;"><span>⚠ 周一按周待开（${U.escHtml(cycleAlert.dateStr)}）</span><button type="button" class="btn-sm" id="aux-alert-load-w" style="background:#fef08a;border-color:#facc15;color:#854d0e;font-weight:700;">载入按周 (${weeklyCnt})</button></div>`);
        } else {
          pills.push(`<span style="display:inline-flex;align-items:center;gap:4px;padding:5px 10px;border-radius:8px;background:#dcfce7;border:1px solid #86efac;color:#166534;font-size:12px;font-weight:700;">✅ 本周周供已入账</span>`);
        }
      }
      alertStripHtml = `<div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">${pills.join('')}</div>`;
    }

    const renderMultiWsPills = (showAllBtn = true) => `
      <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
        ${cfg.workshops.map(w => {
          const on = selectedWsSet.has(w.id);
          return `<label style="display:inline-flex;align-items:center;gap:4px;height:30px;padding:0 9px;border-radius:8px;border:1px solid ${on ? '#2563eb' : '#cbd5e1'};background:${on ? '#eff6ff' : '#f8fafc'};color:${on ? '#1d4ed8' : '#475569'};font-size:12px;font-weight:${on ? '700' : '600'};cursor:pointer;white-space:nowrap;">
            <input type="checkbox" data-aux-mws="${w.id}" ${on ? 'checked' : ''} style="margin:0;" />
            <span>${U.escHtml(w.shortLabel)}</span>
          </label>`;
        }).join('')}
        ${showAllBtn && cfg.workshops.length > 1 ? `<button type="button" class="btn-sm" id="aux-mws-all" style="height:28px;">${selectedWsIds.length === cfg.workshops.length ? '仅首车间' : '全选车间'}</button>` : ''}
      </div>
    `;

    let bodyHtml = '';
    if (state.activeTab === 'work') {
      bodyHtml = `
        <div class="aux-ctrl-card">
          <div style="display:grid;grid-template-columns:minmax(150px,1.1fr) minmax(120px,.9fr) 136px minmax(230px,1.8fr) 116px;gap:8px;align-items:end;font-size:12px;">
            <label style="display:flex;flex-direction:column;gap:4px;font-weight:600;color:#475569;">
              <span>领料单</span>
              <div style="display:flex;gap:5px;align-items:center;">
                <button type="button" class="btn btn-primary" id="aux-pick-file" style="height:34px;flex:1;justify-content:center;">📂 选择领料单</button>
                <input type="file" id="aux-file-in" accept=".xlsx,.xls,.xlsm,.csv" style="display:none;" />
              </div>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;font-weight:600;color:#475569;">
              <span>工作表</span>
              <select id="aux-sheet-sel" style="height:34px;border:1px solid #cbd5e1;border-radius:8px;padding:0 8px;background:#f8fafc;">
                ${state.reqSheets && state.reqSheets.length
                  ? state.reqSheets.map((sh, i) => `<option value="${i}">${U.escHtml(sh.name)}</option>`).join('')
                  : '<option value="">-- 可选领料单 --</option>'}
              </select>
            </label>
            <label style="display:flex;flex-direction:column;gap:4px;font-weight:600;color:#475569;">
              <span>业务日期</span>
              <input type="date" id="aux-date" value="${U.escHtml(state.date)}" style="height:34px;border:1px solid #cbd5e1;border-radius:8px;padding:0 8px;background:#f8fafc;" />
            </label>
            <div style="display:flex;flex-direction:column;gap:4px;font-weight:600;color:#475569;">
              <span>目标车间</span>
              ${renderMultiWsPills(true)}
            </div>
            <button type="button" class="btn btn-primary" id="aux-run-req" style="height:34px;justify-content:center;font-weight:700;">▶ 核算/载入</button>
          </div>
        </div>

        ${state.lastImportNote ? `<div style="padding:7px 12px;background:#eff6ff;border:1px solid #bfdbfe;border-radius:8px;color:#1e40af;font-size:12px;font-weight:600;">${U.escHtml(state.lastImportNote)}</div>` : ''}

        <div class="toolbar" style="justify-content:space-between;flex-wrap:nowrap;overflow-x:auto;white-space:nowrap;gap:8px;background:#fff;border:1px solid #e2e8f0;border-radius:10px;padding:6px 10px;">
          <div style="display:flex;gap:5px;flex-wrap:nowrap;align-items:center;flex-shrink:0;">
            <button type="button" class="btn-sm" id="aux-load-week" style="background:#fef9c3;color:#854d0e;border-color:#fde047;font-weight:700;">按周 (${weeklyCnt})</button>
            <button type="button" class="btn-sm" id="aux-load-month" style="background:#dbeafe;color:#1d4ed8;border-color:#93c5fd;font-weight:700;">按月 (${monthlyCnt})</button>
            <button type="button" class="btn-sm" id="aux-load-all">载入全部</button>
            <button type="button" class="btn-sm" id="aux-paste-req">📋 粘贴领料单</button>
            <span style="color:#cbd5e1;">|</span>
            <button type="button" class="btn-sm btn-primary" id="aux-add-row">+ 新增行</button>
            <button type="button" class="btn-sm btn-danger" id="aux-del-rows">- 删除选中</button>
            <button type="button" class="btn-sm" id="aux-chk-all">全选</button>
          </div>
          <div style="display:flex;gap:5px;flex-wrap:nowrap;align-items:center;flex-shrink:0;">
            <button type="button" class="btn-sm" id="aux-w-exp">💾 导出</button>
            <button type="button" class="btn-sm btn-success" id="aux-w-commit">✅ 加入总账并核扣</button>
          </div>
        </div>

        <div id="aux-work-bulkbar" style="display:none;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;padding:6px 10px;background:#eff6ff;border:1px solid #93c5fd;border-radius:8px;font-size:12px;">
          <span id="aux-work-selinfo" style="font-weight:700;color:#1d4ed8;">已选中 0 格</span>
          <div style="display:flex;gap:5px;align-items:center;flex-wrap:wrap;">
            <input type="text" id="aux-work-bulkinput" placeholder="批量填充内容" style="height:26px;width:150px;border:1px solid #93c5fd;border-radius:6px;padding:0 8px;font-size:12px;background:#fff;" />
            <button type="button" class="btn-sm btn-primary" id="aux-work-bulkfill">批量填充</button>
            <button type="button" class="btn-sm" id="aux-work-clrsel">清空选格</button>
            <button type="button" class="btn-sm btn-danger" id="aux-work-delselrow">删选中行</button>
            <button type="button" class="btn-sm" id="aux-work-undosel">↩ 撤回</button>
            <button type="button" class="btn-sm" id="aux-work-cancelsel">取消</button>
          </div>
        </div>

        <div class="aux-grid-wrap" data-wb-pan-wrap="1">
          <table id="aux-work-table" class="aux-excel-grid">
            <thead>
              <tr>
                <th data-corner="1" style="width:38px;text-align:center;cursor:pointer;">#</th>
                ${HEADERS_14.map((h, i) => `<th data-col="${i}" style="min-width:${COL_MIN_W[i]}px;">${i + 1}.${h}</th>`).join('')}
                <th style="min-width:74px;text-align:right;">现存量</th>
              </tr>
            </thead>
            <tbody id="aux-work-tbody">
              ${workRows.length ? workRows.map((r, rIdx) => {
                const c = normCode(r.code);
                const sInfo = stockMap.get(c);
                const planned = plannedByCode.get(c) || 0;
                const after = sInfo ? round6(sInfo.liveQty - planned) : null;
                return `<tr>
                  <td data-rowidx="${rIdx}" class="row-idx-cell" style="text-align:center;color:#64748b;font-size:11px;">${rIdx + 1}</td>
                  ${ROW_KEYS_14.map((key, cIdx) => {
                    const isCode = key === 'code';
                    const isQty = key === 'qty';
                    const isBlankSubj = key === 'subject' && !r[key];
                    const cellStyle = `${isCode ? 'font-family:monospace;' : ''}${isQty ? 'text-align:right;font-weight:700;' : ''}${isBlankSubj ? 'background:#fafafa;' : ''}`;
                    return `<td data-r="${rIdx}" data-c="${cIdx}" style="${cellStyle}">${U.escHtml(r[key] ?? '')}</td>`;
                  }).join('')}
                  <td style="text-align:right;font-size:11.5px;white-space:nowrap;color:${after !== null && after < 0 ? '#dc2626' : (sInfo ? '#059669' : '#94a3b8')};font-weight:700;">
                    ${sInfo ? `${fmtQty(sInfo.liveQty)}` : '-'}
                  </td>
                </tr>`;
              }).join('') : `<tr><td colspan="16" style="text-align:center;padding:34px;color:#94a3b8;">暂无数据</td></tr>`}
            </tbody>
          </table>
        </div>
      `;
    } else if (state.activeTab === 'today') {
      bodyHtml = `
        <div class="toolbar" style="justify-content:space-between;flex-wrap:nowrap;overflow-x:auto;white-space:nowrap;gap:6px;">
          <span style="font-weight:700;font-size:13px;">${cfg.label} 今日汇总 (${todayRows.length})</span>
          <div style="display:flex;gap:6px;flex-shrink:0;">
            <button type="button" class="btn-sm" id="aux-td-exp">💾 导出</button>
          </div>
        </div>
        <div id="aux-today-bulkbar" style="display:none;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:6px;padding:6px 10px;background:#eff6ff;border:1px solid #93c5fd;border-radius:8px;font-size:12px;">
          <span id="aux-today-selinfo" style="font-weight:700;color:#1d4ed8;">已选中 0 格</span>
          <div style="display:flex;gap:5px;align-items:center;">
            <button type="button" class="btn-sm" id="aux-today-cancelsel">取消</button>
          </div>
        </div>
        <div class="aux-grid-wrap" data-wb-pan-wrap="1">
          <table id="aux-today-table" class="aux-excel-grid">
            <thead>
              <tr>
                <th data-corner="1" style="width:38px;text-align:center;cursor:pointer;">#</th>
                ${HEADERS_14.map((h, i) => `<th data-col="${i}" style="min-width:${COL_MIN_W[i]}px;">${i + 1}.${h}</th>`).join('')}
              </tr>
            </thead>
            <tbody id="aux-today-tbody">
              ${todayRows.length ? todayRows.map((r, rIdx) => `<tr>
                <td data-rowidx="${rIdx}" class="row-idx-cell" style="text-align:center;color:#64748b;font-size:11px;">${rIdx + 1}</td>
                ${ROW_KEYS_14.map((key, cIdx) => {
                  const isCode = key === 'code';
                  const isQty = key === 'qty';
                  const isBlankSubj = key === 'subject' && !r[key];
                  const cellStyle = `${isCode ? 'font-family:monospace;' : ''}${isQty ? 'text-align:right;font-weight:700;' : ''}${isBlankSubj ? 'background:#fafafa;' : ''}`;
                  return `<td data-r="${rIdx}" data-c="${cIdx}" style="${cellStyle}">${U.escHtml(r[key] ?? '')}</td>`;
                }).join('')}
              </tr>`).join('') : `<tr><td colspan="15" style="text-align:center;padding:34px;color:#94a3b8;">暂无数据</td></tr>`}
            </tbody>
          </table>
        </div>
      `;
    } else if (state.activeTab === 'history') {
      bodyHtml = `
        <div class="toolbar" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
          <span style="font-weight:700;font-size:13px;">${cfg.label} 已入总账批次 (${compBatches.length})</span>
          <button type="button" class="btn-sm" id="aux-h-refresh">🔄 刷新现存量</button>
        </div>
        <div id="aux-history-box"></div>
      `;
    } else {
      bodyHtml = `
        <div class="toolbar" style="justify-content:space-between;flex-wrap:wrap;gap:6px;">
          <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
            ${cfg.workshops.map(w => `<button type="button" class="btn-sm ${w.id === ws.id ? 'btn-primary' : ''}" data-aux-ws="${w.id}">${U.escHtml(w.shortLabel)}</button>`).join('')}
            <input type="text" id="aux-person" value="${U.escHtml(personVal)}" placeholder="领料人" style="height:26px;width:92px;border:1px solid #cbd5e1;border-radius:6px;padding:0 6px;font-size:12px;" />
            <button type="button" class="btn-sm ${state.cycleFilter === 'all' ? 'btn-primary' : ''}" data-aux-cyc="all">全部 ${state.catalog.length}</button>
            <button type="button" class="btn-sm ${state.cycleFilter === 'weekly' ? 'btn-warning' : ''}" data-aux-cyc="weekly">按周 ${weeklyCnt}</button>
            <button type="button" class="btn-sm ${state.cycleFilter === 'monthly' ? 'btn-primary' : ''}" data-aux-cyc="monthly">按月 ${monthlyCnt}</button>
          </div>
          <div style="display:flex;gap:5px;flex-wrap:wrap;align-items:center;">
            ${renderMultiWsPills(false)}
            <label style="font-size:11.5px;display:inline-flex;align-items:center;gap:4px;cursor:pointer;">
              <input type="checkbox" id="aux-sync-q" ${state.syncQuotaOnImport ? 'checked' : ''} />
              <span>导入同步更新</span>
            </label>
            <button type="button" class="btn-sm btn-primary" id="aux-q-push">推送所选车间 (${selectedWsIds.length})</button>
          </div>
        </div>
        <div id="aux-quota-wrap" data-wb-pan-wrap="1" style="overflow:auto;max-height:calc(100vh - 340px);border:1px solid #cbd5e1;border-radius:10px;background:#fff;">
          <table class="data-table" style="width:100%;font-size:12px;">
            <thead style="position:sticky;top:0;z-index:2;background:#1e293b;color:#fff;">
              <tr>
                <th style="width:34px;text-align:center;">选</th>
                <th style="width:36px;text-align:center;">#</th>
                <th style="width:52px;text-align:center;">周期</th>
                <th style="width:108px;">物料编码</th>
                <th style="min-width:116px;">物资名称</th>
                <th style="width:74px;text-align:center;">分类</th>
                <th style="width:54px;text-align:center;">拆4炉</th>
                <th style="width:86px;text-align:center;">换算</th>
                <th style="width:94px;text-align:center;">默认数量</th>
                ${ws.furnaces.map(f => `<th style="width:54px;text-align:center;">${f}#</th>`).join('')}
                <th style="width:84px;text-align:right;">实发总量</th>
                <th style="width:80px;text-align:right;">现存量</th>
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
                const rowBg = it.cycle === 'weekly' ? '#fef9c3' : '#eff6ff';
                return `<tr>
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
                        ? `<input type="number" step="any" min="0" data-aux-alloc="${U.escHtml(code)}" data-fidx="${fIdx}" value="${fmtQty(allocs[fIdx])}" style="width:46px;height:24px;text-align:center;border:1px solid #cbd5e1;border-radius:4px;padding:0 2px;font-size:11.5px;background:#fff;" />`
                        : '<span style="color:#cbd5e1;">-</span>'}
                    </td>
                  `).join('')}
                  <td style="text-align:right;font-weight:700;white-space:nowrap;">${fmtQty(realQty)} ${U.escHtml(it.unit)}</td>
                  <td style="text-align:right;color:${sInfo ? '#0f172a' : '#94a3b8'};">${sInfo ? fmtQty(sInfo.liveQty) : '-'}</td>
                </tr>`;
              }).join('')}
            </tbody>
          </table>
        </div>
      `;
    }

    root.innerHTML = `
      <style>
        .aux-banner { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; padding:8px 14px; border-radius:10px 10px 0 0; color:#fff; background:${cfg.bannerBg}; }
        .aux-tabbar { display:flex; align-items:center; justify-content:space-between; flex-wrap:wrap; gap:8px; padding:6px 12px 0; background:#f1f5f9; border-bottom:1px solid #cbd5e1; margin-bottom:10px; }
        .aux-tab-btn { border:1px solid transparent; border-bottom:none; border-radius:8px 8px 0 0; padding:6px 12px; font-size:12.5px; font-weight:700; background:transparent; color:#475569; cursor:pointer; }
        .aux-tab-btn.active { background:#fff; color:${cfg.accent}; border-color:#cbd5e1; margin-bottom:-1px; padding-bottom:7px; }
        .aux-ctrl-card { background:#fff; border:1px solid #e2e8f0; border-radius:10px; padding:10px 12px; }
        .aux-grid-wrap { border:1px solid #cbd5e1; border-radius:10px; overflow:auto; max-height:calc(100vh - 280px); background:#fff; contain:layout style; }
        .aux-excel-grid { width:100%; border-collapse:separate; border-spacing:0; font-size:12px; user-select:none; font-variant-numeric:tabular-nums; }
        .aux-excel-grid th, .aux-excel-grid td { border-right:1px solid #cbd5e1; border-bottom:1px solid #cbd5e1; white-space:nowrap; }
        .aux-excel-grid thead th { position:sticky; top:0; z-index:20; background:#1e293b; color:#fff; padding:7px 8px; border-right:1px solid #334155; border-bottom:1px solid #334155; font-weight:700; text-align:left; }
        .aux-excel-grid th:first-child, .aux-excel-grid td:first-child { position:sticky; left:0; z-index:15; border-right:1px solid #94a3b8; }
        .aux-excel-grid thead th:first-child { z-index:30; background:#1e293b; }
        .aux-excel-grid thead th[data-col] { cursor:pointer; }
        .aux-excel-grid thead th[data-col]:hover { background:#334155; }
        .aux-excel-grid td { padding:5px 8px; vertical-align:middle; background:#fff; }
        .aux-excel-grid td[data-r] { cursor:cell; position:relative; }
        .aux-excel-grid td.row-idx-cell { cursor:pointer; background:#f8fafc; }
        .aux-excel-grid td.row-idx-cell:hover { background:#e2e8f0; color:#1e293b; }
        .aux-excel-grid tbody tr:hover td { background:#f8fafc; }
        .aux-excel-grid tbody tr:hover td.row-idx-cell { background:#e2e8f0; }
        .aux-excel-grid td.excel-cell-selected,
        .aux-excel-grid tbody tr:hover td.excel-cell-selected { background-color:rgba(37,99,235,0.14) !important; }
        .aux-excel-grid td.excel-cell-active,
        .aux-excel-grid tbody tr:hover td.excel-cell-active { background-color:rgba(37,99,235,0.06) !important; box-shadow:inset 0 0 0 2px #1d4ed8; z-index:8; }
        .aux-excel-grid td.sel-top { border-top:2px solid #2563eb !important; }
        .aux-excel-grid td.sel-bottom { border-bottom:2px solid #2563eb !important; }
        .aux-excel-grid td.sel-left { border-left:2px solid #2563eb !important; }
        .aux-excel-grid td.sel-right { border-right:2px solid #2563eb !important; }
      </style>
      <div class="panel" style="padding:0;overflow:hidden;">
        <div class="aux-banner">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <b style="font-size:15px;">🧱 辅料仓出库核算（${cfg.label}）</b>
            <span style="font-size:11.5px;background:rgba(255,255,255,.18);padding:2px 9px;border-radius:999px;">现存量 ${stockMap.size} 项</span>
            <span style="font-size:11.5px;background:rgba(255,255,255,.18);padding:2px 9px;border-radius:999px;">总账 ${state.masterCount[compId]} 行</span>
            ${shortageCount ? `<span style="font-size:11.5px;background:#ef4444;padding:2px 9px;border-radius:999px;font-weight:700;">不足 ${shortageCount} 项</span>` : ''}
          </div>
          <div style="display:inline-flex;border:1px solid rgba(255,255,255,.35);border-radius:8px;overflow:hidden;background:rgba(15,23,42,.2);">
            <button type="button" data-aux-comp="hjf" style="border:none;padding:4px 11px;font-size:12px;font-weight:700;cursor:pointer;${compId === 'hjf' ? 'background:#fff;color:#1e40af;' : 'background:transparent;color:#fff;'}">HJF</button>
            <button type="button" data-aux-comp="kps" style="border:none;padding:4px 11px;font-size:12px;font-weight:700;cursor:pointer;${compId === 'kps' ? 'background:#fff;color:#0f766e;' : 'background:transparent;color:#fff;'}">KPS</button>
          </div>
        </div>

        <div class="aux-tabbar">
          <div class="wb-flip-tabs" id="aux-mode-tabs" style="display:flex;gap:4px;">
            <button type="button" class="aux-tab-btn ${state.activeTab === 'work' ? 'active' : ''}" data-tab="work">1. 工作台 (${workRows.length})</button>
            <button type="button" class="aux-tab-btn ${state.activeTab === 'today' ? 'active' : ''}" data-tab="today">2. 今日 (${todayRows.length})</button>
            <button type="button" class="aux-tab-btn ${state.activeTab === 'history' ? 'active' : ''}" data-tab="history">3. 底表 (${compBatches.length})</button>
            <button type="button" class="aux-tab-btn ${state.activeTab === 'quota' ? 'active' : ''}" data-tab="quota">4. 配额库 (${state.catalog.length})</button>
          </div>
          <div style="display:flex;gap:5px;padding-bottom:6px;flex-wrap:wrap;">
            <button type="button" class="btn-sm wb-pan-btn" id="aux-btn-pan">🖱️ 选格</button>
            <button type="button" class="btn-sm" id="aux-btn-stock">🔍 现存量</button>
            <button type="button" class="btn-sm" id="aux-btn-more">⚙️ 更多</button>
          </div>
        </div>

        <div style="padding:0 12px 12px;display:flex;flex-direction:column;gap:8px;">
          ${alertStripHtml}
          ${bodyHtml}
        </div>

        <div id="aux-tools-vault" style="display:none;">
          <button type="button" class="btn btn-primary" id="aux-t-add">+ 新增物资</button>
          <button type="button" class="btn" id="aux-t-savedef">设为默认配额</button>
          <button type="button" class="btn" id="aux-t-copy-f1">载入HJF电炉一</button>
          <button type="button" class="btn" id="aux-t-copy-f2">载入HJF电炉二</button>
          <button type="button" class="btn btn-warning" id="aux-t-clearw">清空工作台</button>
          <button type="button" class="btn btn-danger" id="aux-t-reset">恢复默认21项</button>
        </div>
      </div>
    `;

    // 顶栏公司切换 & 页签 & 工具箱
    root.querySelectorAll('[data-aux-comp]').forEach(btn => {
      btn.onclick = async () => {
        const next = btn.dataset.auxComp;
        if (state.compId === next) return;
        state.compId = next;
        clearSelection('work');
        clearSelection('today');
        persistState();
        syncSidebarAuxBadge();
        if (!state.stockCache[next].loaded) await refreshLiveStock(next, true);
        renderModule(root);
      };
    });
    const nav = root.querySelector('#aux-mode-tabs');
    if (nav) {
      nav.querySelectorAll('[data-tab]').forEach(btn => {
        btn.onclick = () => {
          state.activeTab = btn.dataset.tab;
          clearSelection('work');
          clearSelection('today');
          renderModule(root);
        };
      });
      if (typeof U.attachFlipTabs === 'function') {
        U.attachFlipTabs(nav, { storageKey: 'wb_aux_subtab_v2', activeId: state.activeTab, idAttr: 'data-tab' });
      }
    }
    const panBtn = root.querySelector('#aux-btn-pan');
    if (panBtn) panBtn.onclick = () => { if (typeof U.togglePanMode === 'function') U.togglePanMode(); };
    if (typeof U.syncPanModeButtons === 'function') U.syncPanModeButtons();
    syncSidebarAuxBadge();
    root.querySelector('#aux-btn-stock').onclick = async () => { await refreshLiveStock(compId, false); renderModule(root); };

    const alertLoadM = root.querySelector('#aux-alert-load-m');
    if (alertLoadM) alertLoadM.onclick = () => loadQuotaCycleToWork('monthly', false);
    const alertLoadW = root.querySelector('#aux-alert-load-w');
    if (alertLoadW) alertLoadW.onclick = () => loadQuotaCycleToWork('weekly', false);

    root.querySelectorAll('[data-aux-mws]').forEach(chk => {
      chk.onchange = () => {
        toggleSelectedWs(compId, chk.dataset.auxMws);
        persistState();
        renderModule(root);
      };
    });
    const mwsAllBtn = root.querySelector('#aux-mws-all');
    if (mwsAllBtn) {
      mwsAllBtn.onclick = () => {
        if (!state.selectedWsByComp) state.selectedWsByComp = { hjf: ['f1'], kps: ['f3'] };
        const allIds = cfg.workshops.map(w => w.id);
        state.selectedWsByComp[compId] = selectedWsIds.length === allIds.length ? [allIds[0]] : allIds;
        state.wsByComp[compId] = state.selectedWsByComp[compId][0];
        persistState();
        renderModule(root);
      };
    }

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
    root.querySelector('#aux-t-clearw').onclick = () => {
      closeToolsModal();
      pushUndoSnapshot();
      state.workRowsByComp[compId] = [];
      clearSelection('work');
      state.lastImportNote = '';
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

    if (state.activeTab === 'work') {
      const fIn = root.querySelector('#aux-file-in');
      root.querySelector('#aux-pick-file').onclick = () => fIn.click();
      fIn.onchange = async e => {
        const f = e.target.files && e.target.files[0];
        if (f) await handleReqExcelFile(f);
        e.target.value = '';
      };
      root.querySelector('#aux-date').onchange = e => {
        state.date = e.target.value || U.localTodayStr();
        persistState();
        syncSidebarAuxBadge();
        renderModule(root);
      };
      root.querySelector('#aux-run-req').onclick = () => {
        const shSel = root.querySelector('#aux-sheet-sel');
        if (state.reqSheets && state.reqSheets.length && shSel && shSel.value !== '') {
          const sh = state.reqSheets[Number(shSel.value)] || state.reqSheets[0];
          const fbWs = getSelectedWsList(compId)[0];
          const res = parseRequisitionMatrix(sh.aoa || [], {
            compId, ws: fbWs, date: state.date, personName: state.personByWs[wsKey(compId, fbWs.id)], catalog: state.catalog
          });
          applyParsedRequisition(res, 'replace');
        } else {
          loadQuotaCycleToWork('all', false);
        }
      };
      root.querySelector('#aux-load-week').onclick = () => loadQuotaCycleToWork('weekly', false);
      root.querySelector('#aux-load-month').onclick = () => loadQuotaCycleToWork('monthly', false);
      root.querySelector('#aux-load-all').onclick = () => loadQuotaCycleToWork('all', false);
      root.querySelector('#aux-paste-req').onclick = () => openPasteModal(root);
      root.querySelector('#aux-add-row').onclick = () => {
        pushUndoSnapshot();
        workRows.push({
          _id: `man_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          date: state.date,
          dept: ws.dept,
          person: getPersonText(ws, personVal),
          warehouse: '辅料仓',
          code: '', name: '', qty: '', unit: '吨',
          project: cfg.project,
          line: cfg.defaultLine,
          usage: '其他综合物资',
          subject: '', // 收支项目留空
          remark: '', pickup: '', special: ''
        });
        persistState();
        renderModule(root);
      };
      root.querySelector('#aux-del-rows').onclick = () => deleteSelectedAuxRows();
      root.querySelector('#aux-chk-all').onclick = () => selectAllGrid('work');
      root.querySelector('#aux-w-exp').onclick = () => {
        if (!workRows.length) { U.toast('无数据可导出', 'warn'); return; }
        exportRowsExcel(workRows, `${cfg.label}_辅料仓出库_${ws.dept}_${state.date}.xlsx`);
      };
      root.querySelector('#aux-w-commit').onclick = () => commitCurrentDraft();
      wireAuxExcelGrid(root, 'work');
    } else if (state.activeTab === 'today') {
      root.querySelector('#aux-td-exp').onclick = () => {
        if (!todayRows.length) { U.toast('无今日记录', 'warn'); return; }
        exportRowsExcel(todayRows, `${cfg.label}_辅料仓今日_${state.date}.xlsx`);
      };
      wireAuxExcelGrid(root, 'today');
    } else if (state.activeTab === 'history') {
      root.querySelector('#aux-h-refresh').onclick = async () => { await refreshLiveStock(compId, false); renderModule(root); };
      const hRows = compBatches.map(b => [
        b.date, b.dept, b.person, b.itemCount, b.rowsCount, b.totalSummary, b.createdAt, b.id
      ]);
      U.renderPagedTable(root.querySelector('#aux-history-box'), {
        headers: ['使用日期', '车间', '领料人', '项数', '行数', '汇总摘要', '入账时间', '操作'],
        rows: hRows,
        page: state.historyPage,
        pageSize: 50,
        cellRenderFn: (val, _row, absIdx, origCIdx) => {
          if (origCIdx === 7) {
            const b = compBatches[absIdx];
            if (!b) return '';
            return `<div style="display:flex;gap:4px;white-space:nowrap;">
              <button type="button" class="btn-sm" data-aux-bexp="${U.escHtml(b.id)}">导出</button>
              <button type="button" class="btn-sm btn-danger" data-aux-bdel="${U.escHtml(b.id)}">撤回</button>
            </div>`;
          }
          return U.escHtml(val);
        },
        onPageChange: pg => { state.historyPage = pg; renderModule(root); }
      });
      root.querySelectorAll('[data-aux-bexp]').forEach(btn => {
        btn.onclick = () => { const b = state.batches.find(x => x.id === btn.dataset.auxBexp); if (b) exportRowsExcel(b.rows, `${cfg.label}_辅料仓出库_${b.dept}_${b.date}.xlsx`); };
      });
      root.querySelectorAll('[data-aux-bdel]').forEach(btn => {
        btn.onclick = () => rollbackBatch(btn.dataset.auxBdel, true);
      });
    } else {
      root.querySelectorAll('[data-aux-ws]').forEach(btn => {
        btn.onclick = () => { state.wsByComp[compId] = btn.dataset.auxWs; persistState(); renderModule(root); };
      });
      root.querySelector('#aux-person').oninput = e => { state.personByWs[k] = e.target.value; persistState(); };
      root.querySelectorAll('[data-aux-cyc]').forEach(btn => {
        btn.onclick = () => { state.cycleFilter = btn.dataset.auxCyc; persistState(); renderModule(root); };
      });
      root.querySelector('#aux-sync-q').onchange = e => { state.syncQuotaOnImport = e.target.checked; persistState(); };
      root.querySelector('#aux-q-push').onclick = () => loadQuotaCycleToWork('selected', false);
      root.querySelectorAll('[data-aux-chk]').forEach(el => {
        el.onchange = () => { sel[el.dataset.auxChk] = el.checked; persistState(); };
      });
      root.querySelectorAll('[data-aux-cat]').forEach(el => {
        el.onchange = () => {
          const it = state.catalog.find(x => normCode(x.code) === el.dataset.auxCat);
          if (!it) return;
          pushUndoSnapshot();
          it.cat = el.value;
          it.split4 = el.value === 'prod';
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
          const it = state.catalog.find(x => normCode(x.code) === c);
          if (it) it.defQty[ws.id] = v;
          delete alloc[c];
          if (v > 0) sel[c] = true;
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
          it.defQty[ws.id] = qty[c];
          persistState();
          renderModule(root);
        };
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
    },
    async handleIncomingFiles(files) {
      const excel = Array.from(files || []).find(f => /\.(xlsx?|xlsm|csv)$/i.test(f.name || ''));
      if (excel) await handleReqExcelFile(excel);
    }
  });
})();
