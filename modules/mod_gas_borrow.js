/**
 * 模块：气体/不在帐领用单（HJF A4 上下两联打印 + 12 列统一总账）
 * 遵循 workbench-ui-standards：极简控件、FLIP 拖拽子页签、.panel 直挂支持调整模式、parseNum 本地化解析。
 */
(function () {
  const U = WB.Utils;
  const MOD_ID = 'mod_gas_borrow';
  const INBOX_KEY = 'wb_gas_borrow_inbox_v1';
  const EXTRA_INBOX_KEYS = [
    { key: 'wb_ost_gas_borrow_inbox_v1', defaultSource: 'ost', defaultCompany: 'OST' },
    { key: 'wb_kps_gas_borrow_inbox_v1', defaultSource: 'kps', defaultCompany: 'KPS' }
  ];

  const GAS_DEFAULTS = {
    '氧气': { name: '氧气', loc: 'kps氧气站', unit: '瓶', litersPerBottle: 40 },
    '二氧化碳': { name: '二氧化碳', loc: 'P7', unit: '瓶', litersPerBottle: 40 },
    '乙炔': { name: '乙炔', loc: '综合仓', unit: '瓶', litersPerBottle: 40 },
    '氮气': { name: '氮气', loc: 'kps氧气站', unit: '瓶', litersPerBottle: 40 },
    '氩气': { name: '氩气', loc: '综合仓', unit: '瓶', litersPerBottle: 40 }
  };

  const NOTE_LINES = [
    '※备注：1.此 领用单除签字外，不得手写及涂改。',
    '2.此领用单为系统未入库，需紧急领用物资时所用。',
    '3.此领用单名称、规格为到站清单数据，实际系统出库以系统入库单名称、规格数据为准。',
    '4.此领用单所对应物资，为系统入库后，转成系统出库单的依据，一经签字，确认有效。'
  ];

  const OFF_COLS = ['code', 'name', 'indo', 'model', 'unit', 'qty', 'loc', 'extra1', 'extra2', 'remark'];
  const AUTO_COLS = ['date', 'code', 'name', 'indo', 'model', 'unit', 'qty', 'deptPerson', 'loc', 'extra1', 'extra2', 'remark'];
  const GAS_NAMES = ['氧气', '二氧化碳', '乙炔', '氮气', '氩气'];
  const GAS_ACCESSORY_RE = /回火|减压|压力表|流量表|割枪|焊枪|割嘴|焊嘴|胶管|软管|气管|报警|瓶帽|推车|手推车|气瓶架|接头|阀门|开关|密封|垫片/;

  const HJF_DEPT_DEFAULTS = [
    { std: '电炉一车间', prefix: 'FURNACE 1', persons: ['李广'], keys: ['电炉一', '1#电炉', '2#电炉', '3#电炉', '4#电炉'] },
    { std: '电炉二车间', prefix: 'FURNACE 2', persons: ['葛继伟'], keys: ['电炉二', '5#电炉', '6#电炉', '7#电炉', '8#电炉', '电路二车间'] },
    { std: '回转窑一车间', prefix: 'ROTARY KILN 1', persons: ['卫豪'], keys: ['回转窑一', '窑一', 'KILN 1'] },
    { std: '回转窑二车间', prefix: 'ROTARY KILN 2', persons: ['蒋洪建'], keys: ['回转窑二', '窑二', 'KILN 2'] },
    { std: '机修车间', prefix: 'FABRIKASI', persons: ['席国梁'], keys: ['机修', '检修车间'] },
    { std: '维修车间', prefix: 'MAINTENANCE', persons: ['荣统和'], keys: ['综合维修', '维修部'] },
    { std: '煤气站一车间', prefix: 'GAS STATION 1', persons: ['孙向阳'], keys: ['煤气站一', '煤气一'] },
    { std: '煤气站二车间', prefix: 'GAS STATION 2', persons: ['李勋世'], keys: ['煤气站二', '煤气二'] },
    { std: '原料一车间', prefix: 'RAW MATRIAL 1', persons: ['陈宝州'], keys: ['原料一', 'RAW MATERIAL 1'] },
    { std: '原料二车间', prefix: 'RAW MATEIAL 2', persons: ['赵鹏辉'], keys: ['原料二', 'RAW MATERIAL 2'] },
    { std: '施工管理部', prefix: 'CIVIL ENGINEERING', persons: [], keys: ['土建'] },
    { std: '质检部', prefix: 'LABOLATORIUM', persons: ['赵丽红'], keys: ['化验室', '质检中心', '检化验', '实验室', 'LABORATORIUM', 'LABORATORY'] },
    { std: '火法码头', prefix: 'JETTY HJF', persons: ['李国胜'], keys: ['码头运营中心', '码头', 'JETTY'] },
    { std: '设备部', prefix: 'EQUIPMENT', persons: [], keys: ['设备科'] },
    { std: '氧气站', prefix: 'OXYGEN STATION', persons: [], keys: ['空压站', '制氧站', '制氧车间', '制氧', 'OXYGEN'] },
    { std: '电仪部', prefix: 'ELEKTRIK', persons: ['刘善森'], keys: ['电力服务中心', '变电站', '供电车间', '电气车间', '电仪', 'ELEKTRIX', 'ELECTRICAL'] },
    { std: '调度中心', prefix: 'DISPATCH', persons: ['李留震'], keys: ['技术调度室', '调度室', '调度'] },
    { std: '汽修厂', prefix: 'WORKSHOP', persons: ['王龙'], keys: ['P2汽修', '运输汽修部', '汽修车间', '汽修班', '汽修'] },
    { std: '电厂', prefix: 'POWERPLANT', persons: ['王冲'], keys: ['发电厂', '动力', 'POWER PLANT'] },
    { std: '水系统', prefix: 'POMPA AIR', persons: ['卢亚楠'], keys: ['水泵房', '水处理车间', '水处理', '循环水', '净水站'] },
    { std: '安全部', prefix: 'SAFETY', persons: ['SIRILA', '陈薇'], keys: ['安全科'] },
    { std: '环境部', prefix: 'ENVIRONMENT', persons: ['Susi', 'Kasamu', '苏西'], keys: ['环保部'] },
    { std: '仓储物流部', prefix: '', persons: ['郑发友', '周磊', '苏效军', '亓文星', '韩延伟'], keys: ['仓储物流', '仓储部', '物流部', '仓库'] },
    { std: '诊所', prefix: 'KLINIK', persons: ['Sugianto'], keys: ['医务室', '卫生所', '医疗'] },
    { std: '中方食堂', prefix: 'HJF KITCHEN', persons: ['阳国友', 'SUFYANTI'], keys: ['食堂', 'KITCHEN'] },
    { std: '生产部', prefix: 'PRODUKSI', persons: ['Dandy'], keys: ['生产部公共'] },
    { std: '中方行政', prefix: 'ADM TKA', persons: ['张流', '沙海红'], keys: ['现场人事行政', '行政部'] },
    { std: '印方后勤服务', prefix: 'GA SERVICE TKI', persons: ['Tiwin', 'Prasetiyo'], keys: ['后勤服务部', '后勤服务'] },
    { std: '印方后勤维修', prefix: 'GA MTC TKI', persons: ['Stevaldo'], keys: ['后勤维修部', '后勤维修'] },
    { std: '后勤运输', prefix: 'GA Transport', persons: ['Nurlina'], keys: ['后勤运输部', '运输部'] },
    { std: '印方人事', prefix: 'HR TKI', persons: ['Ryan'], keys: ['人事部', '人事'] },
    { std: '印方财务', prefix: 'FINANCE TKI', persons: [], keys: ['财务部', '财务'] },
    { std: '消防队', prefix: 'diantar ke fire station P2', persons: [], keys: ['消防', 'fire station'] },
    { std: '4*380电厂', prefix: 'OST 4*380Powerplant 电厂', persons: [], keys: ['4*380电厂', '4*380Powerplant'] },
    { std: 'IT', prefix: 'IT', persons: [], keys: ['IT部门', '信息部', '信息管理'] }
  ];

  const COMPANY_OPTIONS = ['HJF', 'OST', 'KPS', 'BJL', 'CKM'];
  function normCompany(c) {
    const up = String(c || '').trim().toUpperCase();
    return COMPANY_OPTIONS.includes(up) ? up : 'HJF';
  }

  // 不在帐出库单「领料部门Borrowin」严格白名单（未列出的部门如中方食堂、生产调度室、印尼建工等一律留空不写）
  const OFFBOOK_SLIP_DEPT_LABELS = [
    { std: '电炉一车间', out: '电炉一车间 FURNACE 1', aliases: ['FURNACE 1'] },
    { std: '电炉二车间', out: '电炉二车间 FURNACE 2', aliases: ['FURNACE 2'] },
    { std: '回转窑一车间', out: '回转窑一车间 ROTARY KILN 1', aliases: ['ROTARY KILN 1'] },
    { std: '回转窑二车间', out: '回转窑二车间 ROTARY KILN 2', aliases: ['ROTARY KILN 2'] },
    { std: '机修车间', out: '机修车间 FABRIKASI', aliases: ['FABRIKASI'] },
    { std: '维修车间', out: '维修车间 MAINTENANCE', aliases: ['MAINTENANCE'] },
    { std: '煤气站一车间', out: '煤气站一车间 GAS STATION 1', aliases: ['GAS STATION 1'] },
    { std: '煤气站二车间', out: '煤气站二车间 GAS STATION 2', aliases: ['GAS STATION 2'] },
    { std: '原料一车间', out: '原料一车间 RAW MATRIAL 1', aliases: ['RAW MATRIAL 1', 'RAW MATERIAL 1'] },
    { std: '原料二车间', out: '原料二车间 RAW MATEIAL 2', aliases: ['RAW MATEIAL 2', 'RAW MATERIAL 2'] },
    { std: '施工管理部', out: '施工管理部 CIVIL ENGINEERING', aliases: ['CIVIL ENGINEERING'] },
    { std: '质检部', out: '质检部 LABOLATORIUM', aliases: ['LABOLATORIUM', 'LABORATORIUM'] },
    { std: '火法码头', out: '火法码头 JETTY HJF', aliases: ['JETTY HJF'] },
    { std: '设备部', out: '设备部 EQUIPMENT', aliases: ['EQUIPMENT'] },
    { std: '氧气站', out: '氧气站 OXYGEN STATION', aliases: ['OXYGEN STATION'] },
    { std: '电仪部', out: '电仪部 ELEKTRIK', aliases: ['ELEKTRIK'] },
    { std: '调度中心', out: '调度中心 DISPATCH', aliases: ['DISPATCH'] },
    { std: '汽修厂', out: '汽修厂 WORKSHOP', aliases: ['WORKSHOP'] },
    { std: '电厂', out: '电厂 POWERPLANT', aliases: ['POWERPLANT'] },
    { std: '生产部', out: '生产部 PRODUKSI', aliases: ['PRODUKSI'] },
    { std: '中方行政', out: '中方行政 ADM TKA', aliases: ['ADM TKA'] },
    { std: '水系统', out: '水系统 POMPA AIR', aliases: ['POMPA AIR'] },
    { std: '环境部', out: '环境部 ENVIRONMENT', aliases: ['ENVIRONMENT'] },
    { std: '诊所', out: '诊所 KLINIK', aliases: ['KLINIK'] },
    { std: 'IT', out: 'IT', aliases: ['IT'] },
    { std: '印方财务', out: '印方财务 FINANCE TKI', aliases: ['FINANCE TKI'] },
    { std: '印方后勤服务', out: '印方后勤服务 GA SERVICE TKI', aliases: ['GA SERVICE TKI'] },
    { std: '印方后勤维修', out: '印方后勤维修 GA MTC TKI', aliases: ['GA MTC TKI'] },
    { std: '印方人事', out: '印方人事 HR TKI', aliases: ['HR TKI'] },
    { std: '安全部', out: '安全部 SAFETY', aliases: ['SAFETY'] },
    { std: '后勤运输', out: '后勤运输 GA Transport', aliases: ['GA Transport'] },
    { std: '消防队', out: '消防队 diantar ke fire station P2', aliases: ['diantar ke fire station P2'] },
    { std: '安环部', out: 'OST HSE (SAFETY)', aliases: ['HSE (SAFETY)', 'OST HSE (SAFETY)'] },
    { std: '4*380电厂', out: 'OST 4*380Powerplant 电厂', aliases: ['OST 4*380Powerplant 电厂', '4*380Powerplant'] }
  ];

  // OST 与 HJF 车间一致，唯独安环为 安环部 / HSE (SAFETY)；领料人独立缓存
  const OST_DEPT_DEFAULTS = HJF_DEPT_DEFAULTS.map(d => (
    d.std === '安全部'
      ? { std: '安环部', prefix: 'HSE (SAFETY)', persons: [], keys: ['安全部', '安全科', '安环', 'HSE(SAFETY)', 'HSE', 'SAFETY'] }
      : { std: d.std, prefix: d.prefix, persons: [], keys: d.keys.slice() }
  ));

  const OST_PERSON_LS_KEY = 'wb_ost_dept_persons_v1';
  const OST_PERSON_D1_KEY = 'ost_dept_persons_v1';

  const KPS_DEPT_DEFAULTS = [
    { std: '电炉三车间', prefix: 'FURNACE 3', persons: ['徐开通'], keys: ['电炉3', 'FURNACE 3'] },
    { std: '电炉四车间', prefix: 'FURNACE 4', persons: ['王文杰'], keys: ['电炉4', 'FURNACE 4'] },
    { std: '电炉五车间', prefix: 'FURNACE 5', persons: ['孙元涛'], keys: ['电炉5', 'FURNACE 5'] },
    { std: '回转窑三车间', prefix: 'ROTARY KILN 3', persons: ['王健'], keys: ['回转窑3', 'ROTARY KILN 3'] },
    { std: '回转窑四车间', prefix: 'ROTARY KILN 4', persons: ['聂燚'], keys: ['回转窑4', 'ROTARY KILN 4'] },
    { std: '回转窑五车间', prefix: 'ROTARY KILN 5', persons: ['肖浩然'], keys: ['回转窑5', 'ROTARY KILN 5'] },
    { std: '煤气站三车间', prefix: 'GAS STATION 3', persons: ['李娟'], keys: ['煤气站3', 'GAS STATION 3'] },
    { std: '煤气站四车间', prefix: 'GAS STATION 4', persons: ['王昊杰'], keys: ['煤气站4', 'GAS STATION 4'] },
    { std: '煤气站五车间', prefix: 'GAS STATION 5', persons: ['张昊'], keys: ['煤气站5', 'GAS STATION 5'] },
    { std: '原料三车间', prefix: 'RAW MATERIAL 3', persons: ['刘峰'], keys: ['原料3', 'RAW MATERIAL 3'] },
    { std: '原料四车间', prefix: 'RAW MATERIAL 4', persons: ['陈磊'], keys: ['原料4', 'RAW MATERIAL 4'] },
    { std: '原料五车间', prefix: 'RAW MATERIAL 5', persons: ['李强'], keys: ['原料5', 'RAW MATERIAL 5'] },
    ...HJF_DEPT_DEFAULTS.map(d => ({ std: d.std, prefix: d.prefix, persons: [], keys: d.keys.slice() }))
  ];

  let hjfCustomPersonMaps = [];
  let kpsCustomPersonMaps = [];
  let ostDynamicPersons = [];
  let historyModalOpen = false;
  let historyQuery = '';

  function getHjfLogoSrc() {
    if (typeof window !== 'undefined' && window.WB_HJF_LOGO_B64) {
      return 'data:image/png;base64,' + window.WB_HJF_LOGO_B64;
    }
    return './vendor/hjf_logo.png';
  }

  function makeBlankOffRow() {
    return { code: '', name: '', indo: '', model: '', unit: '', qty: '', loc: '', extra1: '', extra2: '', remark: '' };
  }

  function makeBlankAutoRow() {
    return { date: '', code: '', name: '', indo: '', model: '', unit: '', qty: '', deptPerson: '', loc: '', extra1: '', extra2: '', remark: '', kind: 'offbook', company: 'HJF', addCC: true };
  }

  function parseQty(val) {
    if (typeof U.parseNum === 'function') return U.parseNum(val);
    const n = Number(val);
    return Number.isFinite(n) ? n : 0;
  }

  let state = {
    activeTab: 'gas', // 'gas' | 'offbook' | 'auto' | 'ledger' | 'queue'
    records: [],
    selectedRecordId: '',
    checkedIds: [],
    filterKind: 'all', // 'all' | 'gas' | 'offbook'
    filterCompany: 'ALL', // 'ALL' | 'HJF' | 'OST' | 'KPS'
    filterDateStart: '',
    filterDateEnd: '',
    filterQuery: '',
    deptPersonOverrides: {}, // { 'HJF::电炉一车间': '李广', 'OST::安环部': 'Budi' }
    autoRows: [],
    gasForm: {
      company: 'HJF',
      dept: '',
      date: todayStr(),
      person: '',
      gasType: '氧气',
      inputQty: 1,
      inputUnit: '瓶',
      loc: 'kps氧气站',
      remark: '空瓶换满瓶1瓶',
      code: '',
      indo: '',
      editingLedgerId: ''
    },
    offForm: {
      company: 'HJF',
      dept: '',
      date: todayStr(),
      person: '',
      addCC: true, // true = 不在帐（名字下方加CC）, false = 在账（不加CC）
      items: [makeBlankOffRow(), makeBlankOffRow(), makeBlankOffRow()],
      editingLedgerId: ''
    },
    printShortCode: (() => { try { return localStorage.getItem('wb_gb_print_shortcode_v1') !== '0'; } catch { return true; } })(),
    _hydrated: false
  };

  function allocateSlipNo(kind, isoDate) {
    const dt = normIsoDate(isoDate) || todayStr();
    const ymd = dt.replace(/-/g, '').slice(2); // YYMMDD e.g. 261226
    const pfx = kind === 'gas' ? 'QT' : 'NB';
    const re = new RegExp(`^${pfx}${ymd}-(\\d{2,3})$`, 'i');
    let maxSeq = 0;
    (state.records || []).forEach(r => {
      const m = String((r && r.slipNo) || '').trim().match(re);
      if (m) {
        const n = parseInt(m[1], 10);
        if (n > maxSeq) maxSeq = n;
      }
    });
    return `${pfx}${ymd}-${String(maxSeq + 1).padStart(2, '0')}`;
  }

  let activeRoot = null;

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function offsetDaysStr(deltaDays) {
    const d = new Date();
    d.setDate(d.getDate() + deltaDays);
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
  }

  function monthStartStr() {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`;
  }

  function fmtDotDate(dStr) {
    const s = String(dStr || '').trim();
    if (!s) return todayStr().replace(/-/g, '.');
    const m = s.match(/(\d{4})[.\-\/年](\d{1,2})[.\-\/月](\d{1,2})/);
    if (!m) return s;
    return `${m[1]}.${String(m[2]).padStart(2, '0')}.${String(m[3]).padStart(2, '0')}`;
  }

  function fmtCnDate(dStr) {
    const iso = normIsoDate(dStr);
    const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})$/);
    if (!m) return iso;
    return `${m[1]}年${Number(m[2])}月${Number(m[3])}日`;
  }

  function normIsoDate(dStr, fallback = '') {
    const s = String(dStr ?? '').trim();
    if (!s) return fallback || todayStr();
    const m = s.match(/(\d{4})[.\-\/年](\d{1,2})[.\-\/月](\d{1,2})/);
    if (m) return `${m[1]}-${String(m[2]).padStart(2, '0')}-${String(m[3]).padStart(2, '0')}`;
    if (/^\d{5}(?:\.\d+)?$/.test(s)) {
      const serial = Number(s);
      if (serial > 30000 && serial < 80000) {
        const dt = new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86400000);
        return `${dt.getUTCFullYear()}-${String(dt.getUTCMonth() + 1).padStart(2, '0')}-${String(dt.getUTCDate()).padStart(2, '0')}`;
      }
    }
    return fallback || todayStr();
  }

  function isDateLikeText(s) {
    const t = String(s || '').trim();
    if (!t) return false;
    if (/^\d{4}[.\-\/年]\d{1,2}[.\-\/月]\d{1,2}日?$/.test(t)) return true;
    if (/^\d{5}(?:\.\d+)?$/.test(t)) {
      const n = Number(t);
      return n > 40000 && n < 60000;
    }
    return false;
  }

  function detectGasType(name) {
    const s = String(name || '').trim();
    if (!s || GAS_ACCESSORY_RE.test(s)) return '';
    for (const g of GAS_NAMES) {
      if (s === g || (s.includes(g) && s.length <= g.length + 6)) return g;
    }
    return '';
  }

  function getDeptCatalog(company) {
    if (company === 'OST') return OST_DEPT_DEFAULTS;
    if (company === 'KPS' || company === 'BJL' || company === 'CKM') return KPS_DEPT_DEFAULTS;
    return HJF_DEPT_DEFAULTS;
  }

  function matchDeptEntry(company, rawDept) {
    const s = String(rawDept || '').trim();
    if (!s) return null;
    const up = s.toUpperCase();
    const list = getDeptCatalog(company);
    let best = null, bestLen = 0;
    for (const d of list) {
      const cands = [d.std, d.prefix, ...(d.keys || [])].filter(Boolean);
      for (const k of cands) {
        const ku = k.toUpperCase();
        if ((up === ku || up.includes(ku)) && ku.length > bestLen) {
          best = d;
          bestLen = ku.length;
        }
      }
    }
    return best;
  }

  function stripDeptPrefix(rawPerson, company, rawDept = '') {
    let s = String(rawPerson || '').trim();
    if (!s) return '';
    // 先剥离可能夹带的中文部门名（如 "调度中心 沈志聪"）
    const dStr = String(rawDept || '').trim();
    if (dStr && s.startsWith(dStr + ' ')) s = s.slice(dStr.length).trim();
    // 剥离公司前缀（如 "OST HSE (SAFETY) Budi"）
    s = s.replace(/^(?:HJF|OST|KPS|BJL|CKM)\s+/i, '').trim();
    const prefixes = [];
    getDeptCatalog(company).forEach(d => { if (d.prefix) prefixes.push(d.prefix); if (d.std) prefixes.push(d.std); });
    if (typeof OFFBOOK_SLIP_DEPT_LABELS !== 'undefined') {
      OFFBOOK_SLIP_DEPT_LABELS.forEach(item => {
        if (item.out) prefixes.push(item.out);
        if (item.std) prefixes.push(item.std);
        (item.aliases || []).forEach(a => { if (a) prefixes.push(a); });
      });
    }
    prefixes.push('HSE (SAFETY)', 'HSE(SAFETY)', 'SAFETY', 'ELEKTRIK', 'ELEKTRIX', 'DISPATCH');
    const uniq = Array.from(new Set(prefixes.filter(Boolean))).sort((a, b) => b.length - a.length);
    let changed = true;
    while (changed) {
      changed = false;
      const up = s.toUpperCase();
      for (const pf of uniq) {
        if (up.startsWith(pf.toUpperCase() + ' ')) {
          s = s.slice(pf.length).trim();
          changed = true;
          break;
        }
      }
    }
    return s;
  }

  function resolveCachedPersons(company, rawDept) {
    const comp = normCompany(company);
    const dStr = String(rawDept || '').trim();
    const entry = matchDeptEntry(comp, dStr);
    const std = entry ? entry.std : dStr;
    if (!std) return [];
    const seen = new Set();
    const out = [];
    const push = (p) => {
      const v = stripDeptPrefix(p, comp);
      if (!v) return;
      const k = v.toUpperCase();
      if (!seen.has(k)) { seen.add(k); out.push(v); }
    };

    // 1. 本模块用户手动修改学习到的最新缓存（最高优先级）
    const ovKey = `${comp}::${std}`;
    if (state.deptPersonOverrides && state.deptPersonOverrides[ovKey]) {
      push(state.deptPersonOverrides[ovKey]);
    }
    if (dStr && dStr !== std && state.deptPersonOverrides && state.deptPersonOverrides[`${comp}::${dStr}`]) {
      push(state.deptPersonOverrides[`${comp}::${dStr}`]);
    }

    // 2. 跨模块动态缓存（HJF / KPS / OST 严格分司独立）
    if (comp === 'OST') {
      ostDynamicPersons.forEach(m => {
        if (!m || !m.person) return;
        const mEntry = matchDeptEntry('OST', m.std || m.prefix || '');
        if ((mEntry ? mEntry.std : m.std) === std) push(m.person);
      });
    } else if (comp === 'KPS') {
      kpsCustomPersonMaps.forEach(m => {
        if (!m || !m.person) return;
        const mEntry = matchDeptEntry('KPS', m.std || m.prefix || '');
        if ((mEntry ? mEntry.std : m.std) === std) push(m.person);
      });
      if (entry && Array.isArray(entry.persons)) entry.persons.forEach(push);
    } else {
      hjfCustomPersonMaps.forEach(m => {
        if (!m || !m.person) return;
        const mEntry = matchDeptEntry('HJF', m.std || m.prefix || '');
        if ((mEntry ? mEntry.std : m.std) === std) push(m.person);
      });
      if (entry && Array.isArray(entry.persons)) entry.persons.forEach(push);
    }
    return out;
  }

  function learnDeptPersonOverride(company, rawDept, rawPerson) {
    const comp = normCompany(company);
    const dStr = String(rawDept || '').trim();
    const pStr = stripDeptPrefix(rawPerson, comp);
    if (!dStr || !pStr) return;
    const entry = matchDeptEntry(comp, dStr);
    const std = entry ? entry.std : dStr;
    if (!state.deptPersonOverrides || typeof state.deptPersonOverrides !== 'object') {
      state.deptPersonOverrides = {};
    }
    const key = `${comp}::${std}`;
    const changed = state.deptPersonOverrides[key] !== pStr;
    state.deptPersonOverrides[key] = pStr;
    if (changed && typeof window !== 'undefined' && window.WB && window.WB.Memory && typeof window.WB.Memory.observeEdit === 'function') {
      try { window.WB.Memory.observeEdit({ field: 'dept_person', fromVal: `${comp}:${std}`, toVal: pStr, modId: MOD_ID }); } catch (_) {}
    }
    if (comp === 'OST' && typeof window !== 'undefined' && window.WB && window.WB.OstDeptPersons && typeof window.WB.OstDeptPersons.upsert === 'function') {
      try { window.WB.OstDeptPersons.upsert(pStr, std, entry ? entry.prefix : '', 'manual'); } catch (_) {}
    } else if (comp === 'OST' && changed) {
      const idx = ostDynamicPersons.findIndex(x => x && x.person && x.person.toUpperCase() === pStr.toUpperCase());
      const item = { person: pStr, std, prefix: entry ? entry.prefix : '', source: 'manual', updatedAt: Date.now() };
      if (idx >= 0) ostDynamicPersons[idx] = item;
      else ostDynamicPersons.unshift(item);
      try { localStorage.setItem(OST_PERSON_LS_KEY, JSON.stringify(ostDynamicPersons)); } catch (_) {}
    }
  }

  function splitDeptPersonSmart(raw, hintCompany = '') {
    const s = String(raw || '').trim();
    if (!s) return { dept: '', person: '', company: hintCompany || 'HJF' };
    let comp = hintCompany || (/HSE\s*\(?\s*SAFETY\s*\)?/i.test(s) ? 'OST' : 'HJF');

    // 先按已知前缀/车间名最长匹配剥离
    const catalog = getDeptCatalog(comp);
    const tokens = [];
    catalog.forEach(d => {
      if (d.prefix) tokens.push({ tok: d.prefix, std: d.std });
      if (d.std) tokens.push({ tok: d.std, std: d.std });
    });
    if (comp !== 'OST') {
      tokens.push({ tok: 'HSE (SAFETY)', std: '安环部', forceComp: 'OST' });
      tokens.push({ tok: 'HSE(SAFETY)', std: '安环部', forceComp: 'OST' });
    }
    tokens.sort((a, b) => b.tok.length - a.tok.length);
    const up = s.toUpperCase();
    for (const t of tokens) {
      const tu = t.tok.toUpperCase();
      if (up.startsWith(tu)) {
        const rest = s.slice(t.tok.length).trim();
        if (t.forceComp) comp = t.forceComp;
        return { dept: t.std, person: rest, company: comp };
      }
    }

    // 按空格拆为 部门 + 领料人
    const parts = s.split(/\s+/);
    if (parts.length >= 2) {
      const last = parts[parts.length - 1];
      const head = parts.slice(0, -1).join(' ');
      const mHead = matchDeptEntry(comp, head);
      return { dept: mHead ? mHead.std : head, person: last, company: comp };
    }

    // 单一姓名匹配已知默认领料人（如仓储物流部郑发友）
    const pHit = HJF_DEPT_DEFAULTS.find(d => (d.persons || []).some(p => p.toUpperCase() === up));
    if (pHit) return { dept: pHit.std, person: s, company: comp };
    return { dept: '', person: s, company: comp };
  }

  function uid() {
    return 'gb_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function esc(s) {
    return U.escHtml ? U.escHtml(String(s ?? '')) : String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  }

  function combineDeptPerson(dept, person) {
    const d = String(dept || '').trim();
    const p = String(person || '').trim();
    if (d && p) return p.includes(d) ? p : `${d} ${p}`;
    return p || d;
  }

  function calcGasBottles(qty, unit, remark, gasType) {
    const rm = String(remark || '');
    const mEx = rm.match(/空瓶换满瓶\s*(\d+(?:\.\d+)?)\s*瓶/);
    if (mEx) return Math.max(1, Math.round(parseQty(mEx[1])));
    const mBot = rm.match(/(\d+(?:\.\d+)?)\s*瓶/);
    const num = parseQty(qty);
    const u = String(unit || '').trim().toLowerCase();
    if (u === '升' || u === 'l' || u === '公升' || u === 'liter') {
      if (num > 0) return Math.max(1, Math.round(num / 40));
      if (mBot) return Math.max(1, Math.round(parseQty(mBot[1])));
      return 1;
    }
    if (u === '瓶' || u === '个' || u === 'ea' || u === 'pcs' || u === '罐') {
      return num > 0 ? Math.round(num * 100) / 100 : (mBot ? parseQty(mBot[1]) : 1);
    }
    if (gasType === '二氧化碳' && num >= 40 && num % 40 === 0) {
      return Math.round(num / 40);
    }
    if (mBot && num <= 0) return Math.max(1, Math.round(parseQty(mBot[1])));
    return num > 0 ? Math.round(num * 100) / 100 : 1;
  }

  function buildGasRecord(opts) {
    const gasType = GAS_DEFAULTS[opts.gasType] ? opts.gasType : (detectGasType(opts.name) || (String(opts.name || '').includes('二氧化碳') ? '二氧化碳' : '氧气'));
    const cfg = GAS_DEFAULTS[gasType] || GAS_DEFAULTS['氧气'];
    const bottles = opts.bottles != null
      ? Math.max(0.01, parseQty(opts.bottles) || 1)
      : calcGasBottles(opts.qty, opts.unit, opts.remark, gasType);
    const loc = String(opts.loc || '').trim() || cfg.loc;
    const dept = String(opts.dept || '').trim();
    const company = normCompany(opts.company);
    const person = stripDeptPrefix(opts.person, company, dept);
    const remark = String(opts.remark || '').trim() || `空瓶换满瓶${bottles}瓶`;
    const date = normIsoDate(opts.date);
    const code = String(opts.code || '').trim();
    const indo = String(opts.indo || '').trim();

    const items = [
      { code, name: gasType, indo, model: String(opts.model || '').trim(), unit: '瓶', qty: bottles, loc, extra1: String(opts.extra1 || '').trim(), extra2: String(opts.extra2 || '').trim(), remark },
      { code: '', name: '', indo: '', model: remark, unit: '', qty: '', loc: person, extra1: '', extra2: '', remark: '', _isGasNoteRow: true }
    ];

    const rec = {
      id: opts.id || uid(),
      slipNo: String(opts.slipNo || '').trim() || allocateSlipNo('gas', date),
      kind: 'gas',
      company,
      gasType,
      dept,
      date,
      person,
      loc,
      bottles,
      remark,
      items,
      inLedger: Boolean(opts.inLedger),
      printedAt: opts.printedAt || '',
      createdAt: opts.createdAt || Date.now(),
      ledgerSeq: opts.ledgerSeq || Date.now(),
      source: opts.source || 'manual'
    };
    if (opts.deptPersonOverride != null && opts.deptPersonOverride !== '') rec.deptPersonOverride = opts.deptPersonOverride;
    return rec;
  }

  function buildOffbookRecords(opts) {
    const dept = String(opts.dept || '').trim();
    const date = normIsoDate(opts.date);
    const company = normCompany(opts.company);
    const person = stripDeptPrefix(opts.person, company, dept);
    const rawItems = Array.isArray(opts.items) ? opts.items : [];
    const cleaned = rawItems
      .filter(it => it && (it.name || it.code || it.model || it.qty || it.loc || it.remark))
      .map(it => ({
        code: String(it.code || '').trim(),
        name: String(it.name || '').trim(),
        indo: String(it.indo || '').trim(),
        model: String(it.model || '').trim(),
        unit: String(it.unit || '').trim(),
        qty: it.qty === '' || it.qty == null ? '' : String(it.qty).trim(),
        loc: String(it.loc || '').trim(),
        extra1: String(it.extra1 || '').trim(),
        extra2: String(it.extra2 || '').trim(),
        remark: String(it.remark || '').trim()
      }));
    if (!cleaned.length) return [];

    const addCC = opts.addCC !== false;
    const out = [];
    const maxPerSlip = person ? 10 : 11;
    const baseTs = opts.createdAt || Date.now();
    for (let i = 0; i < cleaned.length; i += maxPerSlip) {
      const chunk = cleaned.slice(i, i + maxPerSlip).map(x => ({ ...x }));
      const rec = {
        id: (i === 0 && opts.id) ? opts.id : uid(),
        slipNo: (i === 0 && opts.slipNo) ? String(opts.slipNo).trim() : allocateSlipNo('offbook', date),
        kind: 'offbook',
        company,
        addCC,
        gasType: '',
        dept,
        date,
        person,
        loc: chunk[0] ? chunk[0].loc : '',
        bottles: 0,
        remark: chunk[0] ? (chunk[0].remark || chunk[0].model) : '',
        items: chunk,
        inLedger: Boolean(opts.inLedger),
        printedAt: opts.printedAt || '',
        createdAt: baseTs + i,
        ledgerSeq: baseTs + i,
        source: opts.source || 'manual'
      };
      if (opts.deptPersonOverride != null && opts.deptPersonOverride !== '') rec.deptPersonOverride = opts.deptPersonOverride;
      out.push(rec);
    }
    return out;
  }

  function persistState() {
    WB.Store.save(MOD_ID, {
      activeTab: state.activeTab,
      records: state.records.slice(0, 1500),
      selectedRecordId: state.selectedRecordId,
      filterKind: state.filterKind,
      filterCompany: state.filterCompany || 'ALL',
      filterDateStart: state.filterDateStart,
      filterDateEnd: state.filterDateEnd,
      deptPersonOverrides: state.deptPersonOverrides || {},
      autoRows: Array.isArray(state.autoRows) ? state.autoRows.slice(0, 500) : [],
      gasForm: state.gasForm,
      offForm: state.offForm
    });
  }

  async function refreshExternalDeptCaches() {
    // 1. OST 部门→领料人缓存（优先实时内存 store，次选 localStorage，最后 D1）
    try {
      const localRaw = typeof localStorage !== 'undefined' ? localStorage.getItem(OST_PERSON_LS_KEY) : '';
      const localArr = localRaw ? JSON.parse(localRaw) : [];
      if (Array.isArray(localArr)) ostDynamicPersons = localArr.slice();
    } catch (_) {}
    try {
      if (typeof window !== 'undefined' && window.WB && window.WB.OstDeptPersons) {
        if (typeof window.WB.OstDeptPersons.load === 'function') {
          const loaded = await window.WB.OstDeptPersons.load(false);
          if (Array.isArray(loaded) && loaded.length) ostDynamicPersons = loaded.slice();
        } else if (typeof window.WB.OstDeptPersons.list === 'function') {
          const list = window.WB.OstDeptPersons.list();
          if (Array.isArray(list) && list.length) ostDynamicPersons = list.slice();
        }
      } else if (WB.Store && typeof WB.Store.load === 'function') {
        const remote = await WB.Store.load(OST_PERSON_D1_KEY);
        const arr = remote && Array.isArray(remote.items) ? remote.items : (Array.isArray(remote) ? remote : []);
        if (arr.length) ostDynamicPersons = arr.slice();
      }
    } catch (_) {}

    // 2. HJF / KPS / OST(新) 自定义领料人映射
    try {
      if (WB.Store && typeof WB.Store.load === 'function') {
        const [hjfSaved, kpsSaved, ostVnSaved] = await Promise.all([
          WB.Store.load('hjf_ledger_db').catch(() => null),
          WB.Store.load('kps_ledger_db').catch(() => null),
          WB.Store.load('ost_vnext_ledger_db').catch(() => null)
        ]);
        if (hjfSaved && Array.isArray(hjfSaved.customPersonMaps)) {
          hjfCustomPersonMaps = hjfSaved.customPersonMaps.slice();
        }
        if (kpsSaved && Array.isArray(kpsSaved.customPersonMaps)) {
          kpsCustomPersonMaps = kpsSaved.customPersonMaps.slice();
        }
        if (ostVnSaved && Array.isArray(ostVnSaved.customPersonMaps) && ostVnSaved.customPersonMaps.length) {
          const seenP = new Set(ostDynamicPersons.map(x => `${x?.std || ''}|${x?.person || ''}`));
          ostVnSaved.customPersonMaps.forEach(m => {
            if (!m || !m.person) return;
            const k = `${m.std || ''}|${m.person}`;
            if (!seenP.has(k)) { seenP.add(k); ostDynamicPersons.push(m); }
          });
        }
      }
    } catch (_) {}
  }

  async function hydrateState() {
    if (state._hydrated) {
      await refreshExternalDeptCaches();
      return;
    }
    const saved = await WB.Store.load(MOD_ID);
    if (saved && typeof saved === 'object') {
      if (Array.isArray(saved.records)) {
        state.records = saved.records.map(r => ({
          ...r,
          inLedger: r.inLedger != null ? Boolean(r.inLedger) : Boolean(r.printedAt),
          ledgerSeq: r.ledgerSeq || r.createdAt || Date.now()
        }));
      }
      if (['gas', 'offbook', 'auto', 'ledger', 'queue'].includes(saved.activeTab)) state.activeTab = saved.activeTab;
      if (saved.selectedRecordId) state.selectedRecordId = saved.selectedRecordId;
      if (saved.filterKind) state.filterKind = saved.filterKind;
      if (saved.filterCompany) state.filterCompany = saved.filterCompany;
      if (typeof saved.filterDateStart === 'string') state.filterDateStart = saved.filterDateStart;
      if (typeof saved.filterDateEnd === 'string') state.filterDateEnd = saved.filterDateEnd;
      if (saved.deptPersonOverrides && typeof saved.deptPersonOverrides === 'object') {
        state.deptPersonOverrides = { ...saved.deptPersonOverrides };
      }
      if (Array.isArray(saved.autoRows)) {
        state.autoRows = saved.autoRows.map(x => ({ ...makeBlankAutoRow(), ...x }));
      }
      const today = todayStr();
      if (saved.gasForm && typeof saved.gasForm === 'object') {
        const gasEditId = saved.gasForm.editingLedgerId && state.records.some(r => r && r.id === saved.gasForm.editingLedgerId && r.inLedger && r.kind === 'gas')
          ? saved.gasForm.editingLedgerId
          : '';
        state.gasForm = {
          company: 'HJF',
          ...state.gasForm,
          ...saved.gasForm,
          editingLedgerId: gasEditId,
          date: gasEditId && saved.gasForm.date ? normIsoDate(saved.gasForm.date) : today
        };
      } else {
        state.gasForm.date = today;
        state.gasForm.editingLedgerId = '';
      }
      if (saved.offForm && typeof saved.offForm === 'object') {
        const offEditId = saved.offForm.editingLedgerId && state.records.some(r => r && r.id === saved.offForm.editingLedgerId && r.inLedger && r.kind !== 'gas')
          ? saved.offForm.editingLedgerId
          : '';
        state.offForm = {
          company: 'HJF',
          ...state.offForm,
          ...saved.offForm,
          date: offEditId && saved.offForm.date ? normIsoDate(saved.offForm.date) : today,
          editingLedgerId: offEditId,
          items: Array.isArray(saved.offForm.items) && saved.offForm.items.length
            ? saved.offForm.items.map(x => ({ ...makeBlankOffRow(), ...x }))
            : [makeBlankOffRow(), makeBlankOffRow(), makeBlankOffRow()]
        };
        delete state.offForm.sourceQueueIds;
      } else {
        state.offForm.date = today;
        state.offForm.editingLedgerId = '';
      }
    } else {
      const today = todayStr();
      state.gasForm.date = today;
      state.offForm.date = today;
    }
    await refreshExternalDeptCaches();
    if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window.__gbOstListenerBound) {
      window.__gbOstListenerBound = true;
      window.addEventListener('wb-ost-persons-updated', ev => {
        if (ev && ev.detail && Array.isArray(ev.detail.items)) ostDynamicPersons = ev.detail.items.slice();
      });
    }
    // 历史缓存自愈：剥离领料人里误带的车间英文前缀（如 "DISPATCH 沈志聪" → "沈志聪"），英文名仅保留在「领料部门」后
    if (Array.isArray(state.records)) {
      let cleanedAny = false;
      state.records.forEach(r => {
        if (!r || typeof r !== 'object') return;
        const comp = inferRecordCompany(r);
        const pure = stripDeptPrefix(r.person, comp, r.dept);
        if (pure !== String(r.person || '').trim()) {
          r.person = pure;
          cleanedAny = true;
        }
        if (Array.isArray(r.items)) {
          r.items.forEach(it => {
            if (it && (it._isPersonRow || it._isGasNoteRow) && it.loc) {
              const pLoc = stripDeptPrefix(it.loc, comp, r.dept);
              if (pLoc !== String(it.loc || '').trim()) {
                it.loc = pLoc;
                cleanedAny = true;
              }
            }
          });
        }
      });
      if (cleanedAny) persistState();
    }
    state._hydrated = true;
    consumeInboxIfAny(true);
  }

  function consumeInboxIfAny(silent = false) {
    let total = 0;
    const allSources = [
      { key: INBOX_KEY, defaultSource: 'hjf', defaultCompany: 'HJF' },
      ...EXTRA_INBOX_KEYS
    ];
    for (const src of allSources) {
      try {
        const raw = localStorage.getItem(src.key);
        if (!raw) continue;
        localStorage.removeItem(src.key);
        const arr = JSON.parse(raw);
        if (Array.isArray(arr) && arr.length) {
          const tagged = arr.map(it => it ? ({
            ...it,
            source: it.source || src.defaultSource,
            company: it.company || src.defaultCompany
          }) : it);
          total += ingestIncomingItems(tagged, silent);
        }
      } catch (_) {}
    }
    return total;
  }

  function ingestIncomingItems(items, silent = false) {
    if (!Array.isArray(items) || !items.length) return 0;
    const gasItems = [];
    const offItems = [];
    for (const it of items) {
      if (!it) continue;
      if (it.kind === 'offbook') offItems.push(it);
      else gasItems.push(it);
    }

    const newRecs = [];
    const nowBase = Date.now();
    gasItems.forEach((g, idx) => {
      const comp = (g.source === 'ost' || g.source === 'ost_vnext') ? 'OST' : (g.source === 'kps' ? 'KPS' : normCompany(g.company || 'HJF'));
      const purePerson = stripDeptPrefix(g.person, comp, g.dept);
      newRecs.push(buildGasRecord({
        company: comp,
        gasType: g.gasType || g.name,
        dept: g.dept,
        date: g.date,
        person: purePerson,
        bottles: g.bottles,
        qty: g.qty,
        unit: g.unit,
        loc: g.loc,
        remark: g.remark,
        code: g.code || '',
        indo: g.indo || '',
        inLedger: false,
        createdAt: nowBase + idx,
        source: g.source || 'hjf'
      }));
    });

    if (offItems.length) {
      const groups = new Map();
      for (const o of offItems) {
        const comp = (o.source === 'ost' || o.source === 'ost_vnext') ? 'OST' : (o.source === 'kps' ? 'KPS' : normCompany(o.company || 'HJF'));
        const purePerson = stripDeptPrefix(o.person, comp, o.dept);
        const key = `${comp}||${String(o.dept || '').trim()}||${purePerson}||${normIsoDate(o.date)}`;
        if (!groups.has(key)) {
          groups.set(key, { company: comp, dept: o.dept || '', person: purePerson, date: normIsoDate(o.date), source: o.source || 'hjf', items: [] });
        }
        groups.get(key).items.push({
          code: o.code || '', name: o.name || '', indo: o.indo || '', model: o.model || '',
          unit: o.unit || '', qty: o.qty ?? '', loc: o.loc || '',
          extra1: o.extra1 || '', extra2: o.extra2 || '', remark: o.remark || ''
        });
      }
      let offset = 100;
      for (const grp of groups.values()) {
        const built = buildOffbookRecords({ ...grp, inLedger: false, createdAt: nowBase + offset });
        offset += built.length + 1;
        newRecs.push(...built);
      }
    }

    if (newRecs.length) {
      newRecs.forEach(r => state.records.push(r));
      state.activeTab = 'queue';
      state.selectedRecordId = newRecs[0].id;
      state.checkedIds = newRecs.map(r => r.id);
      persistState();
      if (!silent) U.toast(`已载入 ${newRecs.length} 张待打联单`, 'success');
      if (activeRoot && activeRoot.isConnected) renderModule(activeRoot);
    }
    return newRecs.length;
  }

  function getActivePreviewRecord() {
    if (state.selectedRecordId) {
      const found = state.records.find(r => r.id === state.selectedRecordId);
      if (found) return found;
    }
    if (state.activeTab === 'offbook') {
      const editRec = getActiveEditingLedgerRecord('offbook');
      const built = buildOffbookRecords({
        id: '__preview__',
        slipNo: editRec ? editRec.slipNo : '',
        company: state.offForm.company || 'HJF',
        dept: state.offForm.dept,
        date: state.offForm.date,
        person: state.offForm.person,
        addCC: state.offForm.addCC !== false,
        items: state.offForm.items
      });
      return built[0] || {
        id: '__preview__', slipNo: editRec ? editRec.slipNo : '', kind: 'offbook', company: state.offForm.company || 'HJF', addCC: state.offForm.addCC !== false,
        dept: state.offForm.dept, date: state.offForm.date, person: state.offForm.person, items: []
      };
    }
    const f = state.gasForm;
    const editRec = getActiveEditingLedgerRecord('gas');
    const bottles = f.inputUnit === '升'
      ? Math.max(1, Math.round(parseQty(f.inputQty) / 40))
      : (parseQty(f.inputQty) || 1);
    return buildGasRecord({
      id: '__preview__',
      slipNo: editRec ? editRec.slipNo : '',
      company: f.company || 'HJF',
      gasType: f.gasType, dept: f.dept, date: f.date, person: f.person,
      bottles, loc: f.loc, remark: f.remark || `空瓶换满瓶${bottles}瓶`,
      code: f.code, indo: f.indo
    });
  }

  /** 12 列统一总账：日期升序 → 同日内气体组(新加往下) → 不在帐/在账组(新加往下) */
  function buildSortedLedgerRows(applyFilters = true) {
    const q = applyFilters ? (state.filterQuery || '').trim().toLowerCase() : '';
    const ds = applyFilters ? (state.filterDateStart || '').trim() : '';
    const de = applyFilters ? (state.filterDateEnd || '').trim() : '';
    const fk = applyFilters ? state.filterKind : 'all';
    const fc = applyFilters ? (state.filterCompany || 'ALL') : 'ALL';

    const ledgerRecs = state.records
      .filter(r => r && r.inLedger)
      .slice()
      .sort((a, b) => {
        const da = normIsoDate(a.date), db = normIsoDate(b.date);
        if (da !== db) return da.localeCompare(db);
        const ka = a.kind === 'gas' ? 0 : 1, kb = b.kind === 'gas' ? 0 : 1;
        if (ka !== kb) return ka - kb;
        return (a.ledgerSeq || a.createdAt || 0) - (b.ledgerSeq || b.createdAt || 0);
      });

    const rows = [];
    for (const r of ledgerRecs) {
      if (fk !== 'all' && r.kind !== fk) continue;
      if (fc === 'DESK_A') { const rc = inferRecordCompany(r); if (rc !== 'HJF' && rc !== 'OST') continue; }
      else if (fc === 'DESK_B') { const rc = inferRecordCompany(r); if (rc !== 'KPS' && rc !== 'BJL' && rc !== 'CKM') continue; }
      else if (fc !== 'ALL' && inferRecordCompany(r) !== fc) continue;
      const isoDate = normIsoDate(r.date);
      if (ds && isoDate < ds) continue;
      if (de && isoDate > de) continue;

      const cnDate = fmtCnDate(isoDate);
      const deptPerson = r.deptPersonOverride != null ? r.deptPersonOverride : combineDeptPerson(r.dept, r.person);

      if (r.kind === 'gas') {
        const first = (r.items && r.items[0]) || {};
        const rowObj = {
          recId: r.id,
          itemIdx: 0,
          kind: 'gas',
          isoDate,
          cols: [
            cnDate, first.code || '', r.gasType || first.name || '氧气', first.indo || '', first.model || '',
            first.unit || '瓶', parseQty(r.bottles || first.qty), deptPerson,
            r.loc || first.loc || '', first.extra1 || '', first.extra2 || '', r.remark || `空瓶换满瓶${r.bottles || first.qty || 1}瓶`
          ]
        };
        if (!q || rowObj.cols.join(' ').toLowerCase().includes(q)) rows.push(rowObj);
      } else {
        const indexedItems = [];
        (r.items || []).forEach((it, idx) => {
          if (it && !it._isPersonRow && !it._isCcRow && (it.name || it.code || it.model || it.qty || it.remark)) {
            indexedItems.push({ it, idx });
          }
        });
        if (!indexedItems.length) {
          if (!Array.isArray(r.items) || !r.items.length) r.items = [makeBlankOffRow()];
          indexedItems.push({ it: r.items[0], idx: 0 });
        }
        indexedItems.forEach(({ it, idx }) => {
          const hasNum = it.qty !== '' && it.qty != null && !Number.isNaN(parseQty(it.qty));
          const rowObj = {
            recId: r.id,
            itemIdx: idx,
            kind: 'offbook',
            isoDate,
            cols: [
              cnDate, it.code || '', it.name || '', it.indo || '', it.model || '',
              it.unit || '', hasNum ? parseQty(it.qty) : (it.qty ?? ''), deptPerson,
              it.loc || '', it.extra1 || '', it.extra2 || '', it.remark || ''
            ]
          };
          if (!q || rowObj.cols.join(' ').toLowerCase().includes(q)) rows.push(rowObj);
        });
      }
    }
    return rows;
  }

  function getQueueRecords() {
    return state.records
      .filter(r => !r.inLedger)
      .sort((a, b) => {
        const da = normIsoDate(a.date), db = normIsoDate(b.date);
        if (da !== db) return da.localeCompare(db);
        const ka = a.kind === 'gas' ? 0 : 1, kb = b.kind === 'gas' ? 0 : 1;
        if (ka !== kb) return ka - kb;
        return (a.createdAt || 0) - (b.createdAt || 0);
      });
  }

  function formatSlipDeptLabel(rec) {
    const raw = String((rec && rec.dept) || '').trim();
    if (!raw) return '';
    // 气体单保持原样；不在帐出库优先按公司部门中英文映射，用户手动输入的自定义部门也原样显示不吞字
    if (!rec || rec.kind !== 'offbook') return raw;

    let comp = normCompany(rec.company);
    let deptClean = raw;
    // 若用户已在部门前手输了公司名（如 "KPS 诊所" / "OST 诊所"），自动拆出公司前缀
    const mComp = deptClean.match(/^(HJF|OST|KPS|BJL|CKM)\s+(.+)$/i);
    if (mComp) {
      comp = mComp[1].toUpperCase();
      deptClean = mComp[2].trim();
    }

    const up = deptClean.toUpperCase();
    const hit = OFFBOOK_SLIP_DEPT_LABELS.find(item => {
      if (item.std.toUpperCase() === up) return true;
      if (item.out.toUpperCase() === up) return true;
      if (Array.isArray(item.aliases) && item.aliases.some(a => a.toUpperCase() === up)) return true;
      return false;
    });

    if (hit) {
      const baseOut = hit.out;
      // HJF 正常写；OST/KPS/BJL/CKM 在前面加分公司前缀（若白名单输出已自带公司前缀则不重复加）
      if (comp === 'HJF') return baseOut;
      if (/^(HJF|OST|KPS|BJL|CKM)\s+/i.test(baseOut)) return baseOut;
      return `${comp} ${baseOut}`;
    }

    // 自动推送过来的非公司外部单位保持留空；用户手动填写或预览的部门始终原样展示
    const isManualOrPreview = rec.id === '__preview__' || rec.source === 'manual' || !rec.source;
    if (!isManualOrPreview && /^(?:中方食堂|生产调度室|印尼建工|仓储物流部)$/.test(deptClean)) {
      return '';
    }
    return comp === 'HJF' ? deptClean : `${comp} ${deptClean}`;
  }

  /** 生成打印与导出用的行数组：
   *  - 每行物资的规格型号(model)严格一一对应本行，允许为空，绝不拿备注(remark)顶替
   *  - 不在帐单据将「备注」紧排在最后一个物资/规格型号正下方一格（规格型号列）
   *  - 不在帐单据将「领料人」紧贴在最后一个「存货位置」正下方一格，其下紧接「CC」或「在账」 */
  function buildSlipRenderRows(rec) {
    const raw = Array.isArray(rec && rec.items) ? rec.items : [];
    if (!rec || rec.kind !== 'offbook') {
      return raw.slice(0, 12).map(r => ({ ...r }));
    }
    const rows = raw
      .filter(it => it && !it._isPersonRow && !it._isCcRow)
      .slice(0, 12)
      .map(it => ({ ...it }));

    if (rows.length === 0) {
      rows.push({ code: '', name: '', indo: '', model: '', unit: '', qty: '', loc: '', remark: '' });
    }

    // 1. 提取物资备注（去重保序，跳过已单独存在于空物资行 model 的同文备注），紧排在规格型号列下方一格
    const remarkTags = [];
    const seenRemarks = new Set();
    rows.forEach(it => {
      const rm = String(it.remark || '').trim();
      if (!rm || seenRemarks.has(rm)) return;
      const alreadyNoteRow = rows.some(x => !String(x.code || '').trim() && !String(x.name || '').trim() && String(x.model || '').trim() === rm);
      if (alreadyNoteRow) return;
      seenRemarks.add(rm);
      remarkTags.push(rm);
    });
    if (remarkTags.length) {
      let lastItemOrModelIdx = -1;
      for (let i = rows.length - 1; i >= 0; i--) {
        const it = rows[i];
        if (String(it.code || '').trim() || String(it.name || '').trim() || String(it.indo || '').trim() || String(it.model || '').trim() || String(it.unit || '').trim() || String(it.qty || '').trim()) {
          lastItemOrModelIdx = i;
          break;
        }
      }
      let remarkCursor = lastItemOrModelIdx >= 0 ? (lastItemOrModelIdx + 1) : rows.length;
      for (const rm of remarkTags) {
        while (remarkCursor < rows.length && String(rows[remarkCursor].model || '').trim()) remarkCursor++;
        if (remarkCursor < rows.length) {
          rows[remarkCursor].model = rm;
        } else {
          rows.push({ code: '', name: '', indo: '', model: rm, unit: '', qty: '', loc: '', remark: '' });
        }
        remarkCursor++;
      }
    }

    // 2. 兼容旧数据：若 rec.person 为空但旧 items 里曾存过 _isPersonRow，自动拾回
    let person = stripDeptPrefix(rec.person, normCompany(rec.company), rec.dept);
    if (!person) {
      const legacyP = raw.find(it => it && it._isPersonRow && it.loc);
      if (legacyP) person = stripDeptPrefix(legacyP.loc, normCompany(rec.company), rec.dept);
    }

    let lastLocIdx = -1;
    for (let i = rows.length - 1; i >= 0; i--) {
      if (String(rows[i].loc || '').trim()) { lastLocIdx = i; break; }
    }
    let cursor = lastLocIdx >= 0 ? (lastLocIdx + 1) : rows.length;

    const locTags = [];
    if (person) locTags.push(person);
    locTags.push(rec.addCC === false ? '在账' : 'CC');

    for (const tag of locTags) {
      while (cursor < rows.length && String(rows[cursor].loc || '').trim()) cursor++;
      if (cursor < rows.length) {
        rows[cursor].loc = tag;
      } else {
        rows.push({ code: '', name: '', indo: '', model: '', unit: '', qty: '', loc: tag, remark: '' });
      }
      cursor++;
    }
    return rows.slice(0, 14);
  }

  function renderSingleSlipHtml(rec) {
    const rows = buildSlipRenderRows(rec);
    const totalRows = Math.max(6, rows.length);
    // 动态行高：6行时 10.6mm（两联共占 A4 纸约 85% 高度）；不在帐超出6行时自动按比例压缩行高，保持整体上下饱满一致
    const rowHeightMm = Math.max(6.2, Math.round((64 / totalRows) * 10) / 10);
    const bodyTrs = [];
    for (let i = 0; i < totalRows; i++) {
      const r = rows[i] || {};
      const slipModel = r.model || '';
      bodyTrs.push(`
        <tr style="height:${rowHeightMm}mm;">
          <td class="gb-c">${i + 1}</td>
          <td class="gb-c">${esc(r.code || '')}</td>
          <td class="gb-c">${esc(r.name || '')}</td>
          <td class="gb-c">${esc(r.indo || '')}</td>
          <td class="gb-l">${esc(slipModel)}</td>
          <td class="gb-c">${esc(r.unit || '')}</td>
          <td class="gb-c">${esc(r.qty ?? '')}</td>
          <td class="gb-c">${esc(r.loc || '')}</td>
        </tr>
      `);
    }
    return `
      <div class="gb-slip">
        <div class="gb-top-box">
          <div class="gb-logo-wrap"><img src="${getHjfLogoSrc()}" alt="HJF" class="gb-logo-img"/></div>
          <div class="gb-title">物资领用单Equipment (Materials) Borrow List</div>
        </div>
        <div class="gb-meta-bar">
          <span>领料部门Borrowin：<b>${esc(formatSlipDeptLabel(rec))}</b></span>
          <span style="margin-left:28px;">日期Date：<b>${esc(fmtDotDate(rec.date))}</b></span>
        </div>
        <table class="gb-tbl">
          <colgroup>
            <col style="width:5.5%"/><col style="width:11%"/><col style="width:13.5%"/><col style="width:17%"/>
            <col style="width:24%"/><col style="width:7%"/><col style="width:7.5%"/><col style="width:14.5%"/>
          </colgroup>
          <thead>
            <tr>
              <th>序号</th><th>编码</th><th>存货名称<br/>Description</th><th>印尼语Indonesia</th>
              <th>规格型号<br/>Model</th><th>单位</th><th>数量</th><th>存货位置</th>
            </tr>
          </thead>
          <tbody>${bodyTrs.join('')}</tbody>
        </table>
        <div class="gb-notes">${NOTE_LINES.map(l => `<div>${esc(l)}</div>`).join('')}</div>
        <div class="gb-sign-row">
          <span>仓库员pihak warehouse</span>
          <span>领料人penerima</span>
          <span>仓储领导pimpinan warehouse</span>
        </div>
      </div>
    `;
  }

  function renderPageCornerCodeHtml(rec) {
    if (state.printShortCode === false || !rec || !rec.slipNo) return '';
    return `<div class="gb-page-code">${esc(rec.slipNo)}</div>`;
  }

  function buildPrintStyles() {
    return `
      @page { size: A4 portrait; margin: 0; }
      * { box-sizing: border-box; }
      html, body { width: 100%; margin: 0; padding: 0; font-family: "SimSun", "Songti SC", "Microsoft YaHei", serif; color: #000; background: #fff; }
      .gb-a4-page {
        position: relative;
        width: 210mm;
        height: 296mm;
        padding: 8mm 11mm;
        margin: 0 auto;
        overflow: hidden;
        display: flex;
        flex-direction: column;
        justify-content: center;
        align-items: center;
        gap: 12mm;
        page-break-after: always;
      }
      .gb-a4-page:last-child { page-break-after: auto; }
      .gb-slip { width: 100%; max-width: 188mm; margin: 0 auto; }
      .gb-top-box { border: 1px solid #000; border-bottom: none; display: flex; align-items: center; padding: 6px 10px; min-height: 54px; }
      .gb-logo-wrap { flex: 0 0 134px; display: flex; align-items: center; }
      .gb-logo-img { max-width: 128px; max-height: 44px; width: auto; height: auto; display: block; object-fit: contain; }
      .gb-title { flex: 1; text-align: center; font-size: 16.5px; font-weight: 900; letter-spacing: 0.4px; padding-right: 26px; font-family: "SimHei", "Microsoft YaHei", serif; }
      .gb-meta-bar { border: 1px solid #000; border-bottom: none; padding: 6px 8px; font-size: 12px; line-height: 1.45; }
      .gb-tbl { width: 100%; border-collapse: collapse; table-layout: fixed; font-size: 11.5px; }
      .gb-tbl th, .gb-tbl td { border: 1px solid #000; padding: 3px 4px; vertical-align: middle; word-break: break-all; }
      .gb-tbl th { font-weight: 700; text-align: center; line-height: 1.3; height: 9.5mm; background: #fff; }
      .gb-c { text-align: center; }
      .gb-l { text-align: left; }
      .gb-notes { border: 1px solid #000; border-top: none; padding: 6px 8px; font-size: 9.8px; line-height: 1.5; color: #555; }
      .gb-sign-row { display: flex; justify-content: space-between; padding: 7px 42px 0 4px; font-size: 11.5px; font-weight: 600; }
      .gb-page-code {
        position: absolute;
        left: 3.5mm;
        bottom: 3mm;
        font-family: Consolas, 'Courier New', monospace;
        font-size: 6pt;
        line-height: 1;
        color: #94a3b8;
        letter-spacing: 0.2px;
      }
    `;
  }

  let _persistTimer = 0;
  function schedulePersist() {
    if (_persistTimer) clearTimeout(_persistTimer);
    _persistTimer = setTimeout(() => { _persistTimer = 0; persistState(); }, 220);
  }

  function getActiveEditingLedgerRecord(kind) {
    const form = kind === 'gas' ? state.gasForm : state.offForm;
    const id = form && form.editingLedgerId;
    if (!id) return null;
    const hit = state.records.find(r => r && r.id === id && r.inLedger && (kind === 'gas' ? r.kind === 'gas' : r.kind !== 'gas'));
    if (!hit) {
      form.editingLedgerId = '';
      return null;
    }
    return hit;
  }

  function syncEditingLedgerFromForm(kind, doPersist = false) {
    const rec = getActiveEditingLedgerRecord(kind);
    if (!rec) return null;
    if (kind === 'offbook') {
      const comp = normCompany(state.offForm.company);
      const dept = String(state.offForm.dept || '').trim();
      const date = normIsoDate(state.offForm.date) || todayStr();
      const person = stripDeptPrefix(state.offForm.person, comp, dept);
      const cleaned = (Array.isArray(state.offForm.items) ? state.offForm.items : [])
        .filter(it => it && (it.name || it.code || it.model || it.qty || it.loc || it.remark))
        .map(it => ({
          code: String(it.code || '').trim(),
          name: String(it.name || '').trim(),
          indo: String(it.indo || '').trim(),
          model: String(it.model || '').trim(),
          unit: String(it.unit || '').trim(),
          qty: it.qty === '' || it.qty == null ? '' : String(it.qty).trim(),
          loc: String(it.loc || '').trim(),
          extra1: String(it.extra1 || '').trim(),
          extra2: String(it.extra2 || '').trim(),
          remark: String(it.remark || '').trim()
        }));
      rec.company = comp;
      rec.dept = dept;
      rec.date = date;
      rec.person = person;
      rec.addCC = state.offForm.addCC !== false;
      rec.items = cleaned.length ? cleaned : [makeBlankOffRow()];
      rec.loc = cleaned[0] ? cleaned[0].loc : '';
      rec.remark = cleaned[0] ? (cleaned[0].remark || cleaned[0].model) : '';
      rec.deptPersonOverride = null;
    } else {
      const f = state.gasForm;
      const comp = normCompany(f.company);
      const dept = String(f.dept || '').trim();
      const date = normIsoDate(f.date) || todayStr();
      const person = stripDeptPrefix(f.person, comp, dept);
      const gasType = GAS_DEFAULTS[f.gasType] ? f.gasType : '氧气';
      const cfg = GAS_DEFAULTS[gasType] || GAS_DEFAULTS['氧气'];
      const bottles = f.inputUnit === '升' ? Math.max(1, Math.round(parseQty(f.inputQty) / 40)) : (parseQty(f.inputQty) || 1);
      const loc = String(f.loc || '').trim() || cfg.loc;
      const remark = String(f.remark || '').trim() || `空瓶换满瓶${bottles}瓶`;
      rec.company = comp;
      rec.gasType = gasType;
      rec.dept = dept;
      rec.date = date;
      rec.person = person;
      rec.bottles = bottles;
      rec.loc = loc;
      rec.remark = remark;
      rec.items = [
        { code: String(f.code || '').trim(), name: gasType, indo: String(f.indo || '').trim(), model: '', unit: '瓶', qty: bottles, loc, extra1: '', extra2: '', remark },
        { code: '', name: '', indo: '', model: remark, unit: '', qty: '', loc: person, extra1: '', extra2: '', remark: '', _isGasNoteRow: true }
      ];
      rec.deptPersonOverride = null;
    }
    if (doPersist) persistState();
    else schedulePersist();
    return rec;
  }

  /** 直接将当前「气体」或「不在帐」表单记入总账（若已关联总账单则原位更新防重） */
  function commitCurrentFormToLedger(root) {
    const nowTs = Date.now();
    if (state.activeTab === 'offbook') {
      const comp = normCompany(state.offForm.company);
      learnDeptPersonOverride(comp, state.offForm.dept, state.offForm.person);
      const editingRec = getActiveEditingLedgerRecord('offbook');
      if (editingRec) {
        const hasAny = (state.offForm.items || []).some(it => it && (it.name || it.code || it.model || it.qty || it.loc || it.remark));
        if (!hasAny) return U.toast('请先填写物资', 'warn');
        syncEditingLedgerFromForm('offbook', true);
        if (root) renderModule(root);
        U.toast(`已更新总账单 ${editingRec.slipNo || ''}（${editingRec.items.length} 行物资）`, 'success');
        return [editingRec];
      }
      const createdList = buildOffbookRecords({
        company: comp,
        dept: state.offForm.dept,
        date: state.offForm.date,
        person: state.offForm.person,
        addCC: state.offForm.addCC !== false,
        items: state.offForm.items,
        inLedger: true,
        printedAt: '',
        createdAt: nowTs,
        source: 'manual'
      });
      if (!createdList.length) return U.toast('请先填写物资', 'warn');
      createdList.forEach(c => state.records.push(c));
      if (createdList[0]) state.selectedRecordId = createdList[0].id;
      persistState();
      if (root) renderModule(root);
      const itemCnt = createdList.reduce((s, r) => s + (Array.isArray(r.items) ? r.items.length : 0), 0);
      U.toast(`已加入总账（${itemCnt} 行物资）`, 'success');
      return createdList;
    }
    const f = state.gasForm;
    const comp = normCompany(f.company);
    learnDeptPersonOverride(comp, f.dept, f.person);
    const editingGas = getActiveEditingLedgerRecord('gas');
    if (editingGas) {
      syncEditingLedgerFromForm('gas', true);
      if (root) renderModule(root);
      U.toast(`已更新总账单 ${editingGas.slipNo || ''}（${editingGas.gasType} ${editingGas.bottles}瓶）`, 'success');
      return [editingGas];
    }
    const bottles = f.inputUnit === '升' ? Math.max(1, Math.round(parseQty(f.inputQty) / 40)) : (parseQty(f.inputQty) || 1);
    const created = buildGasRecord({
      company: comp,
      gasType: f.gasType,
      dept: f.dept,
      date: f.date,
      person: f.person,
      bottles,
      loc: f.loc,
      remark: f.remark || `空瓶换满瓶${bottles}瓶`,
      inLedger: true,
      printedAt: '',
      ledgerSeq: nowTs,
      source: 'manual'
    });
    state.records.push(created);
    state.selectedRecordId = created.id;
    persistState();
    if (root) renderModule(root);
    U.toast(`已加入总账（${created.gasType || f.gasType} ${bottles}瓶）`, 'success');
    return [created];
  }

  /** 统一打印入口：打印即自动记入总账（防重复） */
  function printRecordsAndRecordLedger(recs) {
    const rawList = (Array.isArray(recs) ? recs : [recs]).filter(Boolean);
    if (!rawList.length) return U.toast('无可打印单据', 'warn');

    const nowTs = Date.now();
    const nowStr = new Date().toLocaleString('zh-CN', { hour12: false });
    const finalPrintList = [];
    let newlyAdded = 0;

    rawList.forEach((r, idx) => {
      if (r.id === '__preview__') {
        if (state.activeTab === 'offbook') {
          const comp = normCompany(state.offForm.company);
          learnDeptPersonOverride(comp, state.offForm.dept, state.offForm.person);
          const editingRec = getActiveEditingLedgerRecord('offbook');
          if (editingRec) {
            const hasAny = (state.offForm.items || []).some(it => it && (it.name || it.code || it.model || it.qty || it.loc || it.remark));
            if (!hasAny) return;
            syncEditingLedgerFromForm('offbook', false);
            if (!editingRec.slipNo) editingRec.slipNo = allocateSlipNo(editingRec.kind, editingRec.date);
            editingRec.printedAt = nowStr;
            finalPrintList.push(editingRec);
            return;
          }
          const createdList = buildOffbookRecords({
            company: comp,
            dept: state.offForm.dept, date: state.offForm.date, person: state.offForm.person,
            addCC: state.offForm.addCC !== false,
            items: state.offForm.items, inLedger: true, printedAt: nowStr, createdAt: nowTs + idx, source: 'manual'
          });
          createdList.forEach(c => { state.records.push(c); finalPrintList.push(c); newlyAdded++; });
          if (createdList[0]) state.selectedRecordId = createdList[0].id;
        } else {
          const f = state.gasForm;
          const comp = normCompany(f.company);
          learnDeptPersonOverride(comp, f.dept, f.person);
          const editingGas = getActiveEditingLedgerRecord('gas');
          if (editingGas) {
            syncEditingLedgerFromForm('gas', false);
            if (!editingGas.slipNo) editingGas.slipNo = allocateSlipNo(editingGas.kind, editingGas.date);
            editingGas.printedAt = nowStr;
            finalPrintList.push(editingGas);
            return;
          }
          const bottles = f.inputUnit === '升' ? Math.max(1, Math.round(parseQty(f.inputQty) / 40)) : (parseQty(f.inputQty) || 1);
          const created = buildGasRecord({
            company: comp,
            gasType: f.gasType, dept: f.dept, date: f.date, person: f.person,
            bottles, loc: f.loc, remark: f.remark || `空瓶换满瓶${bottles}瓶`,
            inLedger: true, printedAt: nowStr, ledgerSeq: nowTs + idx, source: 'manual'
          });
          state.records.push(created);
          state.selectedRecordId = created.id;
          finalPrintList.push(created);
          newlyAdded++;
        }
      } else {
        const hit = state.records.find(x => x.id === r.id);
        if (hit) {
          if (!hit.slipNo) hit.slipNo = allocateSlipNo(hit.kind, hit.date);
          if (!hit.inLedger) { hit.inLedger = true; hit.ledgerSeq = nowTs + idx; newlyAdded++; }
          hit.printedAt = nowStr;
          finalPrintList.push(hit);
        } else {
          finalPrintList.push(r);
        }
      }
    });

    if (!finalPrintList.length) return U.toast('请先填写物资', 'warn');

    const pagesHtml = finalPrintList.map(rec => `
      <div class="gb-a4-page">
        ${renderSingleSlipHtml(rec)}
        ${renderSingleSlipHtml(rec)}
        ${renderPageCornerCodeHtml(rec)}
      </div>
    `).join('');

    const htmlDoc = `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"/><title>HJF 物资领用单</title><style>${buildPrintStyles()}</style></head><body>${pagesHtml}</body></html>`;

    // 直接在当前页面通过隐藏 iframe 调起打印，不弹新浏览器窗口、无需手动关闭、不被弹窗拦截
    const oldFrame = document.getElementById('gb-silent-print-frame');
    if (oldFrame) oldFrame.remove();
    const iframe = document.createElement('iframe');
    iframe.id = 'gb-silent-print-frame';
    iframe.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0;opacity:0;pointer-events:none;';
    document.body.appendChild(iframe);

    const idoc = iframe.contentDocument || (iframe.contentWindow && iframe.contentWindow.document);
    if (!idoc || !iframe.contentWindow) {
      iframe.remove();
      return U.toast('打印初始化失败，请重试', 'warn');
    }
    idoc.open();
    idoc.write(htmlDoc);
    idoc.close();

    const cleanup = () => { setTimeout(() => { try { iframe.remove(); } catch (_) {} }, 1000); };
    try { iframe.contentWindow.addEventListener('afterprint', cleanup, { once: true }); } catch (_) {}
    setTimeout(() => {
      try {
        iframe.contentWindow.focus();
        iframe.contentWindow.print();
      } catch (_) {}
      setTimeout(() => { try { iframe.remove(); } catch (_) {} }, 60000);
    }, 180);

    persistState();
    if (newlyAdded > 0) U.toast(`已打印并入总账 ${newlyAdded} 单`, 'success');
    if (activeRoot && activeRoot.isConnected) renderModule(activeRoot);
  }

  function writeOneSlipToExcelSheet(ws, rec, startRow, logoImageId) {
    const thin = { style: 'thin', color: { argb: 'FF000000' } };
    const allBorder = { top: thin, left: thin, bottom: thin, right: thin };

    const rTitle = startRow;
    ws.mergeCells(rTitle, 1, rTitle, 2);
    ws.mergeCells(rTitle, 3, rTitle, 8);
    ws.getRow(rTitle).height = 42;
    if (logoImageId != null) {
      ws.addImage(logoImageId, { tl: { col: 0.12, row: rTitle - 0.88 }, ext: { width: 122, height: 38 } });
    } else {
      const cLogo = ws.getCell(rTitle, 1);
      cLogo.value = 'HJF\nPT. HALMAHERA JAYA FERONIKEL';
      cLogo.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FF991B1B' } };
      cLogo.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    }
    const cTitle = ws.getCell(rTitle, 3);
    cTitle.value = '物资领用单Equipment (Materials) Borrow List';
    cTitle.font = { name: 'SimHei', size: 14, bold: true };
    cTitle.alignment = { horizontal: 'center', vertical: 'middle' };
    for (let c = 1; c <= 8; c++) {
      ws.getCell(rTitle, c).border = { top: thin, left: c === 1 ? thin : undefined, right: c === 8 ? thin : undefined, bottom: thin };
    }

    const rMeta = startRow + 1;
    ws.mergeCells(rMeta, 1, rMeta, 8);
    ws.getRow(rMeta).height = 22;
    const cMeta = ws.getCell(rMeta, 1);
    cMeta.value = `领料部门Borrowin: ${formatSlipDeptLabel(rec)}     日期Date: ${fmtDotDate(rec.date)}`;
    cMeta.font = { name: 'SimSun', size: 10, bold: true };
    cMeta.alignment = { horizontal: 'left', vertical: 'middle' };
    for (let c = 1; c <= 8; c++) ws.getCell(rMeta, c).border = allBorder;

    const rHdr = startRow + 2;
    ws.getRow(rHdr).height = 28;
    ['序号', '编码', '存货名称\nDescription', '印尼语Indonesia', '规格型号\nModel', '单位', '数量', '存货位置'].forEach((h, idx) => {
      const cell = ws.getCell(rHdr, idx + 1);
      cell.value = h;
      cell.font = { name: 'SimSun', size: 10, bold: true };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = allBorder;
    });

    const items = buildSlipRenderRows(rec);
    const totalRows = Math.max(6, items.length);
    const dynRowPt = Math.max(18, Math.round(180 / totalRows));
    for (let i = 0; i < totalRows; i++) {
      const rIdx = startRow + 3 + i;
      ws.getRow(rIdx).height = dynRowPt;
      const it = items[i] || {};
      const slipModel = it.model || '';
      [i + 1, it.code || '', it.name || '', it.indo || '', slipModel, it.unit || '', it.qty ?? '', it.loc || ''].forEach((v, cIdx) => {
        const cell = ws.getCell(rIdx, cIdx + 1);
        cell.value = v;
        cell.font = { name: 'SimSun', size: 10 };
        cell.alignment = { horizontal: cIdx === 4 ? 'left' : 'center', vertical: 'middle', wrapText: true };
        cell.border = allBorder;
      });
    }

    const rNote = startRow + 3 + totalRows;
    ws.mergeCells(rNote, 1, rNote, 8);
    ws.getRow(rNote).height = 54;
    const cNote = ws.getCell(rNote, 1);
    cNote.value = NOTE_LINES.join('\n');
    cNote.font = { name: 'SimSun', size: 8.5, color: { argb: 'FF555555' } };
    cNote.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
    for (let c = 1; c <= 8; c++) ws.getCell(rNote, c).border = allBorder;

    const rSign = rNote + 1;
    ws.getRow(rSign).height = 24;
    ws.mergeCells(rSign, 1, rSign, 3);
    ws.mergeCells(rSign, 4, rSign, 5);
    ws.mergeCells(rSign, 6, rSign, 8);
    const s1 = ws.getCell(rSign, 1); s1.value = '仓库员pihak warehouse'; s1.font = { name: 'SimSun', size: 10, bold: true }; s1.alignment = { horizontal: 'left', vertical: 'middle' };
    const s2 = ws.getCell(rSign, 4); s2.value = '领料人penerima'; s2.font = { name: 'SimSun', size: 10, bold: true }; s2.alignment = { horizontal: 'center', vertical: 'middle' };
    const s3 = ws.getCell(rSign, 6); s3.value = '仓储领导pimpinan warehouse'; s3.font = { name: 'SimSun', size: 10, bold: true }; s3.alignment = { horizontal: 'right', vertical: 'middle' };
    return rSign;
  }

  async function exportRecordsExcel(recs) {
    const list = (Array.isArray(recs) ? recs : [recs]).filter(Boolean);
    if (!list.length) return U.toast('无可导出单据', 'warn');
    if (window.ExcelJS) {
      const wb = new ExcelJS.Workbook();
      const logoImageId = window.WB_HJF_LOGO_B64 ? wb.addImage({ base64: window.WB_HJF_LOGO_B64, extension: 'png' }) : null;
      const usedNames = new Set();
      list.forEach((rec, idx) => {
        const baseName = `${rec.kind === 'gas' ? (rec.gasType || '气体') : '不在帐'}_${(rec.dept || '单').replace(/[\\/?*[\]:]/g, '').slice(0, 12)}_${idx + 1}`;
        let sName = baseName.slice(0, 31);
        let n = 2;
        while (usedNames.has(sName)) sName = `${baseName.slice(0, 27)}_${n++}`;
        usedNames.add(sName);

        const ws = wb.addWorksheet(sName, {
          pageSetup: {
            paperSize: 9, orientation: 'portrait', fitToPage: true, fitToWidth: 1, fitToHeight: 1,
            horizontalCentered: true, verticalCentered: true,
            margins: { left: 0.35, right: 0.35, top: 0.3, bottom: 0.3, header: 0.1, footer: 0.1 }
          }
        });
        ws.columns = [{ width: 6 }, { width: 13 }, { width: 15 }, { width: 17 }, { width: 25 }, { width: 7 }, { width: 8 }, { width: 15 }];
        const end1 = writeOneSlipToExcelSheet(ws, rec, 1, logoImageId);
        ws.getRow(end1 + 1).height = 20;
        ws.getRow(end1 + 2).height = 14;
        writeOneSlipToExcelSheet(ws, rec, end1 + 3, logoImageId);
      });
      const buf = await wb.xlsx.writeBuffer();
      const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = list.length === 1
        ? `HJF领用单_${list[0].kind === 'gas' ? list[0].gasType : '不在帐'}_${fmtDotDate(list[0].date)}.xlsx`
        : `HJF领用单_${list.length}张_${todayStr()}.xlsx`;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      U.toast(`已导出 ${list.length} 张联单`, 'success');
    }
  }

  async function exportGeneralLedgerExcel(ledgerRows) {
    if (!ledgerRows.length) return U.toast('暂无总账记录', 'warn');
    const headers12 = ['日期', '编码', '名称', '印尼语', '型号', '单位', '数量', '领料人', '货位', '', '', '备注'];
    const rangeTag = (state.filterDateStart || state.filterDateEnd)
      ? `${state.filterDateStart || '起'}_${state.filterDateEnd || '今'}`
      : todayStr();
    const fname = `气体与不在帐总账_${rangeTag}.xlsx`;

    if (window.ExcelJS) {
      const wb = new ExcelJS.Workbook();
      const thin = { style: 'thin', color: { argb: 'FF000000' } };
      const border = { top: thin, left: thin, bottom: thin, right: thin };
      const ws = wb.addWorksheet('总账');
      ws.addRow(headers12);
      ws.getRow(1).height = 24;
      ws.getRow(1).eachCell({ includeEmpty: true }, (c, colNumber) => {
        c.font = { name: 'SimSun', size: 10.5, bold: true };
        c.alignment = { horizontal: 'center', vertical: 'middle' };
        c.border = border;
        if (colNumber === 3) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
      });
      ledgerRows.forEach(rObj => {
        const row = ws.addRow(rObj.cols);
        row.height = 20;
        row.eachCell({ includeEmpty: true }, (c, colNumber) => {
          c.font = { name: 'SimSun', size: 10 };
          c.border = border;
          c.alignment = { horizontal: (colNumber === 12 ? 'left' : 'center'), vertical: 'middle' };
          if (colNumber === 3) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFF2CC' } };
        });
      });
      ws.columns = [
        { width: 14 }, { width: 12 }, { width: 22 }, { width: 14 }, { width: 18 }, { width: 7 },
        { width: 9 }, { width: 24 }, { width: 16 }, { width: 14 }, { width: 16 }, { width: 24 }
      ];
      const buf = await wb.xlsx.writeBuffer();
      const blob = new Blob([buf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = fname;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 5000);
      U.toast(`已导出总账 ${ledgerRows.length} 行`, 'success');
    }
  }

  function copyGeneralLedgerTsv(ledgerRows, ev) {
    if (!ledgerRows.length) return U.toast('暂无总账记录', 'warn');
    const tsv = ledgerRows.map(r => r.cols.map(v => String(v ?? '').replace(/\t|\r|\n/g, ' ')).join('\t')).join('\n');
    navigator.clipboard?.writeText(tsv).then(() => {
      if (typeof U.popCopyBadge === 'function') U.popCopyBadge(`已复制 ${ledgerRows.length} 行`);
      else U.toast(`已复制 ${ledgerRows.length} 行`, 'success');
    }).catch(() => U.toast('复制失败', 'warn'));
  }

  function inferRecordCompany(rec) {
    if (!rec) return 'HJF';
    if (COMPANY_OPTIONS.includes(String(rec.company || '').toUpperCase())) return String(rec.company).toUpperCase();
    if (rec.source === 'ost' || rec.source === 'ost_vnext') return 'OST';
    if (rec.source === 'kps') return 'KPS';
    const items = Array.isArray(rec.items) ? rec.items : [];
    if (items.some(it => it && /^OST-/i.test(String(it.code || '').trim()))) return 'OST';
    if (/HSE\s*\(?\s*SAFETY\s*\)?|4\*380/i.test(String(rec.deptPersonOverride || rec.dept || rec.person || ''))) return 'OST';
    return 'HJF';
  }

  function getOffbookItemSummary(rec) {
    const valid = (rec.items || []).filter(x => x && !x._isPersonRow && !x._isCcRow && (x.name || x.code || x.model));
    if (!valid.length) return '';
    const first = valid[0];
    const label = first.name || first.code || first.model || '';
    return valid.length > 1 ? `${label} 等${valid.length}项` : label;
  }

  function getRecentOffbookHistory(limit = 4, query = '') {
    const q = String(query || '').trim().toLowerCase();
    const list = state.records
      .filter(r => r && r.kind === 'offbook')
      .slice()
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
    const seen = new Set();
    const out = [];
    for (const r of list) {
      const valid = (r.items || []).filter(x => x && !x._isPersonRow && !x._isCcRow && (x.name || x.code || x.model || x.qty || x.remark));
      if (!valid.length) continue;
      const summary = getOffbookItemSummary(r);
      const searchStr = `${r.date} ${r.dept} ${r.person} ${r.deptPersonOverride || ''} ${summary} ${valid.map(x => `${x.code} ${x.name} ${x.model} ${x.loc} ${x.remark}`).join(' ')}`.toLowerCase();
      if (q && !searchStr.includes(q)) continue;
      if (limit <= 8) {
        const sig = `${r.dept}|${r.person}|${valid.map(x => `${x.code}:${x.name}:${x.qty}`).join(',')}`;
        if (seen.has(sig)) continue;
        seen.add(sig);
      }
      out.push(r);
      if (out.length >= limit) break;
    }
    return out;
  }

  function cloneRecordToForm(recId, root) {
    const rec = state.records.find(r => r.id === recId);
    if (!rec) return false;
    const comp = inferRecordCompany(rec);
    const fromQueue = !rec.inLedger;
    if (fromQueue) {
      if (!rec.slipNo) rec.slipNo = allocateSlipNo(rec.kind, rec.date);
      rec.inLedger = true;
      rec.ledgerSeq = Date.now();
      state.checkedIds = state.checkedIds.filter(id => id !== rec.id);
    }
    const targetDate = fromQueue ? (normIsoDate(rec.date) || todayStr()) : todayStr();
    const editId = fromQueue ? rec.id : '';
    if (rec.kind === 'gas') {
      const first = (rec.items && rec.items[0]) || {};
      const bottles = parseQty(rec.bottles || first.qty) || 1;
      state.gasForm = {
        ...state.gasForm,
        company: comp,
        dept: rec.dept || '',
        date: targetDate,
        person: rec.person || '',
        gasType: GAS_DEFAULTS[rec.gasType] ? rec.gasType : (detectGasType(first.name) || '氧气'),
        inputQty: bottles,
        inputUnit: '瓶',
        loc: rec.loc || first.loc || '',
        remark: rec.remark || first.remark || `空瓶换满瓶${bottles}瓶`,
        code: first.code || '',
        indo: first.indo || '',
        editingLedgerId: editId
      };
      state.activeTab = 'gas';
    } else {
      const items = (rec.items || [])
        .filter(x => x && !x._isPersonRow && !x._isCcRow && (x.name || x.code || x.model || x.qty || x.loc || x.remark))
        .map(x => ({
          code: x.code || '',
          name: x.name || '',
          indo: x.indo || '',
          model: x.model || '',
          unit: x.unit || '',
          qty: x.qty ?? '',
          loc: x.loc || '',
          extra1: x.extra1 || '',
          extra2: x.extra2 || '',
          remark: x.remark || ''
        }));
      while (items.length < 3) items.push(makeBlankOffRow());
      state.offForm = {
        company: comp,
        dept: rec.dept || '',
        date: targetDate,
        person: rec.person || '',
        addCC: rec.addCC !== false,
        items,
        editingLedgerId: editId
      };
      state.activeTab = 'offbook';
    }
    state.selectedRecordId = '';
    historyModalOpen = false;
    persistState();
    U.toast(fromQueue ? `已入总账并打开表单（${rec.slipNo || ''}），修改自动同步总账` : '已复制，改完直接打印', 'success');
    if (root) renderModule(root);
    return true;
  }

  /** 将「待打」勾选的多条不在帐/在账单据立即合并入总账并打开编辑，改完自动同步且打印仍算一张 */
  function mergeQueueRecordsToEditor(root) {
    const selSet = new Set(state.checkedIds);
    const selected = getQueueRecords().filter(r => r && selSet.has(r.id));
    if (selected.length < 2) {
      U.toast('请至少勾选 2 条待打单据', 'warn');
      return false;
    }
    if (selected.some(r => r.kind === 'gas')) {
      U.toast('气体单请单独打印，暂仅支持合并「不在帐 / 在账」单据', 'warn');
      return false;
    }
    const first = selected[0];
    const firstComp = normCompany(first.company);
    const firstDept = String(first.dept || '').trim();
    const firstDate = normIsoDate(first.date) || todayStr();
    const firstAddCC = first.addCC !== false;

    const diffs = [];
    if (new Set(selected.map(r => normCompany(r.company))).size > 1) diffs.push('公司');
    if (new Set(selected.map(r => String(r.dept || '').trim())).size > 1) diffs.push('部门');
    if (new Set(selected.map(r => normIsoDate(r.date) || todayStr())).size > 1) diffs.push('日期');
    if (new Set(selected.map(r => r.addCC !== false)).size > 1) diffs.push('账务');

    const items = [];
    selected.forEach(rec => {
      (rec.items || []).forEach(x => {
        if (!x || x._isPersonRow || x._isCcRow) return;
        if (!(x.name || x.code || x.model || x.qty || x.loc || x.remark)) return;
        items.push({
          code: x.code || '',
          name: x.name || '',
          indo: x.indo || '',
          model: x.model || '',
          unit: x.unit || '',
          qty: x.qty ?? '',
          loc: x.loc || '',
          extra1: x.extra1 || '',
          extra2: x.extra2 || '',
          remark: x.remark || ''
        });
      });
    });
    if (!items.length) {
      U.toast('所选单据暂无可合并物资', 'warn');
      return false;
    }
    const validCount = items.length;
    const person = selected.map(r => stripDeptPrefix(r.person, firstComp, firstDept)).find(Boolean) || '';
    const maxPerSlip = person ? 10 : 11;

    // 立即合并记入总账（移除原待打行，防重复计数）
    const rmSet = new Set(selected.map(r => r.id));
    state.records = state.records.filter(r => !rmSet.has(r.id));
    state.checkedIds = state.checkedIds.filter(id => !rmSet.has(id));
    const createdList = buildOffbookRecords({
      company: firstComp,
      dept: firstDept,
      date: firstDate,
      person,
      addCC: firstAddCC,
      items,
      inLedger: true,
      printedAt: '',
      createdAt: Date.now(),
      source: 'merged'
    });
    createdList.forEach(c => state.records.push(c));
    const linkedId = createdList.length === 1 ? createdList[0].id : '';
    const linkedSlip = createdList.length === 1 ? createdList[0].slipNo : '';

    const editorItems = items.slice();
    while (editorItems.length < 3) editorItems.push(makeBlankOffRow());
    state.offForm = {
      company: firstComp,
      dept: firstDept,
      date: firstDate,
      person,
      addCC: firstAddCC,
      items: editorItems,
      editingLedgerId: linkedId
    };
    state.activeTab = 'offbook';
    state.selectedRecordId = '';
    historyModalOpen = false;
    persistState();
    if (validCount > maxPerSlip) {
      U.toast(`已合并 ${selected.length} 条入总账（超单张上限 ${maxPerSlip} 行，已拆为 ${createdList.length} 张）`, 'warn');
    } else if (diffs.length) {
      U.toast(`已合并 ${selected.length} 条入总账 ${linkedSlip}（「${diffs.join('、')}」不一致，已按首条填入）`, 'warn');
    } else {
      U.toast(`已合并 ${selected.length} 条入总账 ${linkedSlip}（${validCount} 行），修改自动同步`, 'success');
    }
    if (root) renderModule(root);
    return true;
  }

  function isTemplateHeaderRow(cols) {
    const c0 = String(cols[0] || '').trim();
    const c1 = String(cols[1] || '').trim();
    const c2 = String(cols[2] || '').trim();
    const c7 = String(cols[7] || '').trim();
    return /^(?:日期|Date)$/i.test(c0) || (/编码/.test(c1) && /名称/.test(c2)) || (c0 === '' && /名称/.test(c2) && /领料人/.test(c7));
  }

  function parseAutoTemplateText(text) {
    const rawLines = String(text || '').replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    while (rawLines.length && !rawLines[rawLines.length - 1].trim()) rawLines.pop();
    const parsed = [];
    let lastDate = todayStr();
    rawLines.forEach(line => {
      if (!line.trim()) return;
      const cols = line.split('\t').map(v => v.trim());
      if (cols.every(v => !v)) return;
      if (isTemplateHeaderRow(cols)) return;
      const rawDate = cols[0] || '';
      const isoDate = rawDate ? normIsoDate(rawDate, lastDate) : lastDate;
      lastDate = isoDate;
      const code = cols[1] || '';
      const name = cols[2] || '';
      const indo = cols[3] || '';
      const model = cols[4] || '';
      const unit = cols[5] || '';
      const qty = cols[6] || '';
      const deptPerson = cols[7] || '';
      const loc = cols[8] || '';
      const extra1 = cols[9] || '';
      const extra2 = cols[10] || '';
      const remark = cols[11] || '';
      if (!code && !name && !model && !qty && !deptPerson && !loc && !remark) return;

      const gasType = detectGasType(name);
      const isOst = /^OST-/i.test(code) || /HSE\s*\(?\s*SAFETY\s*\)?/i.test(deptPerson);
      parsed.push({
        date: fmtCnDate(isoDate),
        code, name, indo, model, unit, qty, deptPerson, loc, extra1, extra2, remark,
        kind: gasType ? 'gas' : 'offbook',
        company: isOst ? 'OST' : 'HJF',
        addCC: true
      });
    });
    return parsed;
  }

  function getValidAutoRows() {
    return (Array.isArray(state.autoRows) ? state.autoRows : []).filter(r =>
      r && (r.name || r.code || r.model || r.qty || r.deptPerson || r.loc || r.remark)
    );
  }

  function buildRecordsFromAutoRows(inLedger = false) {
    const valid = getValidAutoRows();
    if (!valid.length) return [];
    const nowTs = Date.now();
    const nowStr = inLedger ? new Date().toLocaleString('zh-CN', { hour12: false }) : '';
    const gasRows = [];
    const offGroups = new Map();

    valid.forEach((r, idx) => {
      const isoDate = normIsoDate(r.date, todayStr());
      const sp = splitDeptPersonSmart(r.deptPerson, r.company === 'OST' ? 'OST' : (/^OST-/i.test(r.code || '') ? 'OST' : ''));
      const comp = r.company === 'OST' ? 'OST' : sp.company;
      const gType = r.kind === 'gas' ? (detectGasType(r.name) || GAS_DEFAULTS[r.name] ? r.name : '氧气') : '';
      if (r.kind === 'gas') {
        gasRows.push({
          row: r, isoDate, sp, comp, idx,
          gasType: GAS_DEFAULTS[r.name] ? r.name : (detectGasType(r.name) || gType || '氧气')
        });
      } else {
        const gKey = `${isoDate}||${comp}||${sp.dept}||${sp.person}||${r.addCC !== false ? '1' : '0'}`;
        if (!offGroups.has(gKey)) {
          offGroups.set(gKey, {
            isoDate, company: comp, dept: sp.dept, person: sp.person,
            deptPersonOverride: r.deptPerson || '',
            addCC: r.addCC !== false,
            firstIdx: idx,
            items: []
          });
        }
        offGroups.get(gKey).items.push({
          code: r.code || '', name: r.name || '', indo: r.indo || '', model: r.model || '',
          unit: r.unit || '', qty: r.qty ?? '', loc: r.loc || '',
          extra1: r.extra1 || '', extra2: r.extra2 || '', remark: r.remark || ''
        });
      }
    });

    const out = [];
    gasRows.forEach(g => {
      const bottles = calcGasBottles(g.row.qty, g.row.unit, g.row.remark, g.gasType);
      out.push(buildGasRecord({
        company: g.comp,
        gasType: g.gasType,
        dept: g.sp.dept,
        date: g.isoDate,
        person: g.sp.person,
        deptPersonOverride: g.row.deptPerson || '',
        code: g.row.code || '',
        indo: g.row.indo || '',
        model: g.row.model || '',
        extra1: g.row.extra1 || '',
        extra2: g.row.extra2 || '',
        bottles,
        loc: g.row.loc || '',
        remark: g.row.remark || `空瓶换满瓶${bottles}瓶`,
        inLedger,
        printedAt: nowStr,
        createdAt: nowTs + g.idx,
        ledgerSeq: nowTs + g.idx,
        source: 'auto_board'
      }));
    });

    for (const grp of offGroups.values()) {
      const built = buildOffbookRecords({
        company: grp.company,
        dept: grp.dept,
        date: grp.isoDate,
        person: grp.person,
        deptPersonOverride: grp.deptPersonOverride,
        addCC: grp.addCC,
        items: grp.items,
        inLedger,
        printedAt: nowStr,
        createdAt: nowTs + 100 + grp.firstIdx,
        source: 'auto_board'
      });
      out.push(...built);
    }
    return out;
  }

  function sendAutoRowsToOffbook(root) {
    const valid = getValidAutoRows();
    if (!valid.length) return U.toast('请先粘贴内容', 'warn');
    const first = valid[0];
    const sp = splitDeptPersonSmart(first.deptPerson, first.company === 'OST' ? 'OST' : '');
    const items = valid.map(r => ({
      code: r.code || '', name: r.name || '', indo: r.indo || '', model: r.model || '',
      unit: r.unit || '', qty: r.qty ?? '', loc: r.loc || '',
      extra1: r.extra1 || '', extra2: r.extra2 || '', remark: r.remark || ''
    }));
    while (items.length < 3) items.push(makeBlankOffRow());
    state.offForm = {
      company: first.company === 'OST' ? 'OST' : sp.company,
      dept: sp.dept,
      date: normIsoDate(first.date, todayStr()),
      person: sp.person,
      addCC: first.addCC !== false,
      items,
      editingLedgerId: ''
    };
    state.activeTab = 'offbook';
    state.selectedRecordId = '';
    persistState();
    U.toast(`已填入 ${valid.length} 行`, 'success');
    renderModule(root);
  }

  function commitAutoRowsToLedger(root) {
    const created = buildRecordsFromAutoRows(true);
    if (!created.length) return U.toast('请先粘贴内容', 'warn');
    created.forEach(r => state.records.push(r));
    state.autoRows = [];
    state.activeTab = 'ledger';
    persistState();
    U.toast(`已入总账 ${created.length} 单`, 'success');
    renderModule(root);
  }

  function printAutoRows(root) {
    const created = buildRecordsFromAutoRows(false);
    if (!created.length) return U.toast('请先粘贴内容', 'warn');
    created.forEach(r => state.records.push(r));
    state.autoRows = [];
    persistState();
    printRecordsAndRecordLedger(created);
    if (root && root.isConnected) renderModule(root);
  }

  function handleAutoBoardPaste(e, startRowIdx, startColIdx, root) {
    const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
    if (!text) return;
    const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    while (rawLines.length && !rawLines[rawLines.length - 1].trim()) rawLines.pop();
    if (!rawLines.length) return;
    if (startRowIdx >= 0 && rawLines.length === 1 && !rawLines[0].includes('\t')) return;

    e.preventDefault();
    if (startRowIdx < 0) {
      const parsed = parseAutoTemplateText(text);
      if (!parsed.length) return U.toast('未识别到有效行', 'warn');
      state.autoRows = parsed;
      persistState();
      U.toast(`已识别 ${parsed.length} 行`, 'success');
      renderModule(root);
      return;
    }

    let applied = 0;
    let lastDate = todayStr();
    rawLines.forEach(line => {
      const cols = line.split('\t').map(v => v.trim());
      if (cols.every(v => !v) || isTemplateHeaderRow(cols)) return;
      const targetIdx = startRowIdx + applied;
      while (state.autoRows.length <= targetIdx) state.autoRows.push(makeBlankAutoRow());
      const row = state.autoRows[targetIdx];
      if (startColIdx === 0 && cols.length >= 8) {
        const iso = cols[0] ? normIsoDate(cols[0], lastDate) : lastDate;
        lastDate = iso;
        row.date = fmtCnDate(iso);
        row.code = cols[1] || '';
        row.name = cols[2] || '';
        row.indo = cols[3] || '';
        row.model = cols[4] || '';
        row.unit = cols[5] || '';
        row.qty = cols[6] || '';
        row.deptPerson = cols[7] || '';
        row.loc = cols[8] || '';
        row.extra1 = cols[9] || '';
        row.extra2 = cols[10] || '';
        row.remark = cols[11] || '';
        row.kind = detectGasType(row.name) ? 'gas' : 'offbook';
        row.company = (/^OST-/i.test(row.code) || /HSE\s*\(?\s*SAFETY\s*\)?/i.test(row.deptPerson)) ? 'OST' : 'HJF';
      } else {
        for (let cOffset = 0; cOffset < cols.length; cOffset++) {
          const cIdx = startColIdx + cOffset;
          if (cIdx >= AUTO_COLS.length) break;
          row[AUTO_COLS[cIdx]] = cols[cOffset];
        }
        if (row.name) row.kind = detectGasType(row.name) ? 'gas' : 'offbook';
      }
      applied++;
    });
    if (applied > 0) {
      persistState();
      U.toast(`已识别 ${applied} 行`, 'success');
      renderModule(root);
    }
  }

  function handleOffExcelPaste(e, startRowIdx, startColIdx, root) {
    const text = (e.clipboardData && e.clipboardData.getData('text/plain')) || '';
    if (!text) return;
    const rawLines = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    while (rawLines.length && !rawLines[rawLines.length - 1].trim()) rawLines.pop();
    if (rawLines.length <= 1 && !rawLines[0].includes('\t')) return;

    e.preventDefault();
    let applied = 0;
    rawLines.forEach(line => {
      const cols = line.split('\t').map(v => v.trim());
      if (cols.every(v => !v)) return;
      if (isTemplateHeaderRow(cols)) return;
      const targetRowIdx = startRowIdx + applied;
      while (state.offForm.items.length <= targetRowIdx) state.offForm.items.push(makeBlankOffRow());
      const targetRow = state.offForm.items[targetRowIdx];
      // 优先识别新 12 列总账模板（A日期 B编码 C名称 D印尼语 E型号 F单位 G数量 H领料人 I货位 J说明1 K说明2 L备注）
      if (startColIdx === 0 && cols.length >= 8 && (isDateLikeText(cols[0]) || cols[0] === '')) {
        if (applied === 0 && cols[0]) state.offForm.date = normIsoDate(cols[0]);
        if (applied === 0 && cols[7]) {
          const sp = splitDeptPersonSmart(cols[7], /^OST-/i.test(cols[1] || '') ? 'OST' : '');
          state.offForm.company = sp.company;
          if (sp.dept) state.offForm.dept = sp.dept;
          if (sp.person) state.offForm.person = sp.person;
        }
        targetRow.code = cols[1] || '';
        targetRow.name = cols[2] || '';
        targetRow.indo = cols[3] || '';
        targetRow.model = cols[4] || '';
        targetRow.unit = cols[5] || '';
        targetRow.qty = cols[6] || '';
        targetRow.loc = cols[8] || '';
        targetRow.extra1 = cols[9] || '';
        targetRow.extra2 = cols[10] || '';
        targetRow.remark = cols[11] || '';
      } else if (cols.length >= 12 && startColIdx === 0) {
        if (applied === 0 && !state.offForm.dept && cols[0]) state.offForm.dept = cols[0];
        if (applied === 0 && !state.offForm.person && cols[1]) state.offForm.person = cols[1];
        targetRow.loc = cols[2] || '';
        targetRow.code = cols[3] || '';
        targetRow.name = cols[4] || '';
        targetRow.qty = cols[5] || '';
        targetRow.unit = cols[6] || '';
        targetRow.remark = cols[11] || '';
      } else {
        for (let cOffset = 0; cOffset < cols.length; cOffset++) {
          const cIdx = startColIdx + cOffset;
          if (cIdx >= OFF_COLS.length) break;
          targetRow[OFF_COLS[cIdx]] = cols[cOffset];
        }
      }
      applied++;
    });
    if (applied > 0) {
      state.selectedRecordId = '';
      U.toast(`已粘贴 ${applied} 行`, 'success');
      renderModule(root);
    }
  }

  function renderModule(root) {
    activeRoot = root;
    const previewRec = getActivePreviewRecord();
    const ledgerRows = buildSortedLedgerRows(true);
    const totalLedgerCount = state.records.filter(r => r.inLedger).length;
    const queueRecords = getQueueRecords();
    const checkedSet = new Set(state.checkedIds.filter(id => queueRecords.some(r => r.id === id)));
    const editingGasRec = getActiveEditingLedgerRecord('gas');
    const editingOffRec = getActiveEditingLedgerRecord('offbook');
    const filteredGasBottles = ledgerRows.filter(r => r.kind === 'gas').reduce((s, r) => s + parseQty(r.cols[6]), 0);
    const autoValidRows = getValidAutoRows();
    const autoDisplayRows = state.autoRows.length ? state.autoRows : Array.from({ length: 8 }, () => makeBlankAutoRow());
    const recentOffChips = getRecentOffbookHistory(4);
    const modalOffList = historyModalOpen ? getRecentOffbookHistory(60, historyQuery) : [];

    const gasComp = normCompany(state.gasForm.company);
    const offComp = normCompany(state.offForm.company);
    const gasPersonOptions = resolveCachedPersons(gasComp, state.gasForm.dept);
    const offPersonOptions = resolveCachedPersons(offComp, state.offForm.dept);
    const gasDeptListId = gasComp === 'OST' ? 'gb-dept-list-ost' : ((gasComp === 'KPS' || gasComp === 'BJL' || gasComp === 'CKM') ? 'gb-dept-list-kps' : 'gb-dept-list-hjf');
    const offDeptListId = 'gb-dept-list-off';

    root.innerHTML = `
      <style>
        .gb-scope, .gb-scope * { box-sizing: border-box; }
        .gb-bar { display:flex !important; flex-direction:row !important; flex-wrap:wrap; align-items:center !important; justify-content:space-between !important; gap:10px; padding:10px 14px !important; margin-bottom:12px !important; background:#fff; border:1px solid #e2e8f0; border-radius:12px; text-align:left !important; }
        .gb-bar .wb-flip-tabs { display:flex; flex-wrap:wrap; gap:6px; align-items:center; justify-content:flex-start !important; margin:0 !important; }
        .gb-actions { display:flex; flex-wrap:wrap; gap:8px; align-items:center; justify-content:flex-end; margin-left:auto; }
        .gb-btn-main { height:32px; padding:0 14px; border-radius:8px; border:none; background:#2563eb; color:#fff; font-weight:700; font-size:13px; cursor:pointer; display:inline-flex; align-items:center; gap:5px; box-shadow:0 1px 2px rgba(37,99,235,.25); }
        .gb-btn-main:hover { background:#1d4ed8; }
        .gb-btn-main:disabled { opacity:.45; cursor:not-allowed; }
        .gb-btn-sub { height:32px; padding:0 12px; border-radius:8px; border:1px solid #cbd5e1; background:#fff; color:#1e293b; font-weight:600; font-size:13px; cursor:pointer; display:inline-flex; align-items:center; gap:5px; }
        .gb-btn-sub:hover { background:#f8fafc; }
        .gb-btn-sub:disabled { opacity:.45; cursor:not-allowed; }
        .gb-split { display:grid; grid-template-columns: minmax(280px, var(--gb-left-pct, 50%)) 12px minmax(280px, 1fr); gap:0; align-items:start; }
        .gb-splitter { position:relative; width:12px; min-height:220px; align-self:stretch; cursor:col-resize; display:flex; align-items:center; justify-content:center; user-select:none; touch-action:none; }
        .gb-splitter::before { content:''; width:4px; height:52px; border-radius:999px; background:#cbd5e1; transition:background .15s ease, height .15s ease; }
        .gb-splitter:hover::before, .gb-splitter.dragging::before { background:#2563eb; height:84px; }
        @media (max-width: 880px) { .gb-split { grid-template-columns: 1fr; gap:12px; } .gb-splitter { display:none; } }
        .gb-card-box { background:#fff; border:1px solid #e2e8f0; border-radius:12px; padding:14px; box-shadow:0 1px 3px rgba(15,23,42,.05); min-width:0; }
        .gb-grid2 { display:grid; grid-template-columns: minmax(0, 1fr) minmax(0, 1fr); gap:10px; margin-bottom:10px; }
        .gb-f { min-width:0; }
        .gb-f label { display:block; font-size:12px; font-weight:700; color:#475569; margin-bottom:4px; }
        .gb-f input, .gb-f select { width:100%; min-width:0; height:34px; padding:0 10px; border:1px solid #cbd5e1; border-radius:8px; font-size:13px; background:#fff; color:#0f172a; }
        .gb-f input:focus, .gb-f select:focus { outline:none; border-color:#2563eb; box-shadow:0 0 0 2px rgba(37,99,235,.12); }
        .gb-dept-row { display:flex; gap:5px; }
        .gb-dept-row select { width:62px; flex:0 0 62px; padding:0 4px; font-weight:700; font-size:12px; }
        .gb-dept-row input { flex:1; }
        .gb-stage { background:#e2e8f0; border-radius:10px; padding:12px; overflow:auto; max-height:76vh; display:flex; justify-content:center; }
        .gb-sheet { position:relative; background:#fff; width:100%; max-width:650px; padding:16px 18px 20px; box-shadow:0 4px 18px rgba(15,23,42,.15); border-radius:4px; color:#000; font-family:"SimSun","Songti SC","Microsoft YaHei",serif; }
        .gb-sheet .gb-page-code { position:absolute; left:5px; bottom:3px; font-family:Consolas,'Courier New',monospace; font-size:8px; line-height:1; color:#94a3b8; letter-spacing:0.2px; }
        .gb-sheet .gb-slip { margin-bottom:18px; }
        .gb-sheet .gb-slip:last-child { margin-bottom:0; }
        .gb-sheet .gb-top-box { border:1px solid #000; border-bottom:none; display:flex; align-items:center; padding:4px 8px; min-height:44px; }
        .gb-sheet .gb-logo-wrap { flex:0 0 116px; display:flex; align-items:center; }
        .gb-sheet .gb-logo-img { max-width:110px; max-height:36px; width:auto; height:auto; display:block; object-fit:contain; }
        .gb-sheet .gb-title { flex:1; text-align:center; font-size:14px; font-weight:900; padding-right:10px; font-family:"SimHei","Microsoft YaHei",serif; }
        .gb-sheet .gb-meta-bar { border:1px solid #000; border-bottom:none; padding:4px 8px; font-size:11px; }
        .gb-sheet .gb-tbl { width:100%; border-collapse:collapse; table-layout:fixed; font-size:10.5px; }
        .gb-sheet .gb-tbl th, .gb-sheet .gb-tbl td { border:1px solid #000; padding:2.5px 3px; height:21px; text-align:center; word-break:break-all; }
        .gb-sheet .gb-tbl td.gb-l { text-align:left; }
        .gb-sheet .gb-notes { border:1px solid #000; border-top:none; padding:5px 7px; font-size:9px; line-height:1.45; color:#555; }
        .gb-sheet .gb-sign-row { display:flex; justify-content:space-between; padding:5px 22px 0 4px; font-size:10.5px; font-weight:600; }
        .gb-xl-wrap { border:1px solid #94a3b8; border-radius:6px; overflow:auto; max-height:340px; background:#fff; }
        .gb-xl-tbl { width:100%; min-width:660px; border-collapse:collapse; font-size:12px; }
        .gb-xl-tbl th { background:#f1f5f9; color:#334155; font-weight:700; border:1px solid #cbd5e1; padding:4px; text-align:center; position:sticky; top:0; z-index:2; white-space:nowrap; }
        .gb-xl-tbl td { border:1px solid #cbd5e1; padding:0; height:27px; background:#fff; }
        .gb-xl-tbl td.gb-rn { background:#f8fafc; color:#64748b; text-align:center; font-size:11px; width:24px; }
        .gb-xl-tbl td input { width:100%; height:27px; border:none; outline:none; padding:0 5px; font-size:12px; background:transparent; color:#0f172a; }
        .gb-xl-tbl td input:focus { background:#eff6ff; box-shadow:inset 0 0 0 1.5px #2563eb; }
        .gb-chips { display:flex; flex-wrap:wrap; gap:5px; margin-bottom:8px; }
        .gb-chip { border:1px solid #cbd5e1; background:#f8fafc; color:#334155; border-radius:999px; padding:2px 9px; font-size:11.5px; cursor:pointer; max-width:100%; overflow:hidden; text-overflow:ellipsis; white-space:nowrap; }
        .gb-chip:hover { border-color:#2563eb; color:#1d4ed8; background:#eff6ff; }
        .gb-auto-paste { display:flex; gap:8px; align-items:center; margin-bottom:10px; }
        .gb-auto-paste textarea { flex:1; height:38px; min-height:38px; max-height:120px; resize:vertical; border:1.5px dashed #60a5fa; background:#f8fbff; border-radius:8px; padding:7px 10px; font-size:12.5px; color:#0f172a; font-family:inherit; outline:none; }
        .gb-auto-paste textarea:focus { border-style:solid; border-color:#2563eb; background:#fff; }
        .gb-ltbl { width:100%; border-collapse:collapse; font-size:12px; }
        .gb-ltbl th, .gb-ltbl td { border:1px solid #e2e8f0; padding:6px 7px; text-align:center; white-space:nowrap; }
        .gb-ltbl th { background:#f8fafc; color:#334155; font-weight:700; position:sticky; top:0; z-index:2; }
        .gb-ltbl td.gb-nc { background:#fff7db; font-weight:600; color:#0f172a; }
        .gb-ltbl td.gb-l { text-align:left; }
        .gb-ltbl tr:hover { background:#f8fafc; }
        .gb-ltbl th.gb-sticky-r, .gb-ltbl td.gb-sticky-r { position:sticky; right:0; background:#fff; z-index:3; box-shadow:-3px 0 6px rgba(15,23,42,.06); }
        .gb-ltbl th.gb-sticky-r { background:#f8fafc; z-index:4; }
        .gb-ltbl tr:hover td.gb-sticky-r { background:#f8fafc; }
        .gb-qcell { width:100%; min-width:48px; height:28px; border:1px solid transparent; border-radius:4px; outline:none; padding:0 5px; font-size:12px; background:transparent; color:#0f172a; text-align:center; }
        .gb-qcell.gb-qc-left { text-align:left; }
        .gb-qcell.gb-qc-bold { font-weight:700; }
        .gb-qcell:hover { border-color:#cbd5e1; background:#fff; }
        .gb-qcell:focus { border-color:#2563eb; background:#eff6ff; box-shadow:0 0 0 1px rgba(37,99,235,.25); }
        .gb-qbtn { height:28px; padding:0 8px; font-size:12px; border:1px solid #cbd5e1; background:#fff; color:#334155; border-radius:6px; cursor:pointer; font-weight:600; }
        .gb-qbtn:hover { background:#f1f5f9; }
        .gb-kind-pill { border:none; border-radius:999px; padding:2px 7px; font-size:11px; font-weight:700; cursor:pointer; white-space:nowrap; }
        .gb-kind-gas { background:#dbeafe; color:#1d4ed8; }
        .gb-kind-off { background:#fef3c7; color:#92400e; }
        .gb-kind-in { background:#dcfce7; color:#166534; }
        .gb-modal-mask { position:fixed; inset:0; background:rgba(15,23,42,.42); z-index:9990; display:flex; align-items:center; justify-content:center; padding:16px; }
        .gb-modal { background:#fff; width:min(760px, 100%); max-height:80vh; border-radius:12px; box-shadow:0 20px 50px rgba(15,23,42,.28); display:flex; flex-direction:column; overflow:hidden; }
        .gb-modal-hd { display:flex; align-items:center; justify-content:space-between; gap:10px; padding:10px 14px; border-bottom:1px solid #e2e8f0; }
        .gb-modal-bd { overflow:auto; padding:10px 14px; }
      </style>

      <datalist id="gb-dept-list-hjf">
        ${HJF_DEPT_DEFAULTS.map(d => `<option value="${esc(d.std)}"></option>`).join('')}
      </datalist>
      <datalist id="gb-dept-list-ost">
        ${OST_DEPT_DEFAULTS.map(d => `<option value="${esc(d.std)}"></option>`).join('')}
      </datalist>
      <datalist id="gb-dept-list-kps">
        ${KPS_DEPT_DEFAULTS.map(d => `<option value="${esc(d.std)}"></option>`).join('')}
      </datalist>
      <datalist id="gb-dept-list-off">
        ${OFFBOOK_SLIP_DEPT_LABELS.map(d => `<option value="${esc(d.std)}">${esc(d.out)}</option>`).join('')}
      </datalist>
      <datalist id="gb-gas-person-list">
        ${gasPersonOptions.map(p => `<option value="${esc(p)}"></option>`).join('')}
      </datalist>
      <datalist id="gb-off-person-list">
        ${offPersonOptions.map(p => `<option value="${esc(p)}"></option>`).join('')}
      </datalist>

      <div class="panel gb-scope gb-bar" data-panel-key="gb_nav">
        <div class="wb-flip-tabs" id="gb-subtabs">
          <button class="btn-sm ${state.activeTab === 'gas' ? 'active' : ''}" data-tab="gas">⛽ 气体</button>
          <button class="btn-sm ${state.activeTab === 'offbook' ? 'active' : ''}" data-tab="offbook">📋 不在帐</button>
          <button class="btn-sm ${state.activeTab === 'auto' ? 'active' : ''}" data-tab="auto">📥 自动识别${autoValidRows.length ? ` (${autoValidRows.length})` : ''}</button>
          <button class="btn-sm ${state.activeTab === 'ledger' ? 'active' : ''}" data-tab="ledger">📒 总账 (${totalLedgerCount})</button>
          <button class="btn-sm ${state.activeTab === 'queue' ? 'active' : ''}" data-tab="queue">⏳ 待打 (${queueRecords.length})</button>
        </div>
        <div class="gb-actions">
          ${state.activeTab === 'ledger' ? `
            <button class="gb-btn-sub" id="gb-copy-ledger">📋 复制</button>
            <button class="gb-btn-main" id="gb-exp-ledger">📥 导出总账</button>
          ` : state.activeTab === 'auto' ? `
            <button class="gb-btn-sub" id="gb-auto-to-off" ${autoValidRows.length ? '' : 'disabled'}>→ 不在帐</button>
            <button class="gb-btn-sub" id="gb-auto-to-ledger" ${autoValidRows.length ? '' : 'disabled'}>📒 入总账</button>
            <button class="gb-btn-main" id="gb-auto-print" ${autoValidRows.length ? '' : 'disabled'}>🖨️ 打印</button>
            <button class="gb-btn-sub" id="gb-auto-clear" style="color:#e11d48;">清空</button>
          ` : state.activeTab === 'queue' ? `
            <button class="gb-btn-sub" id="gb-merge-edit-batch" ${checkedSet.size >= 2 ? '' : 'disabled'} title="将勾选单据合并为一张编辑修改">🧩 合并编辑 (${checkedSet.size})</button>
            <button class="gb-btn-sub" id="gb-ledger-batch" ${checkedSet.size ? '' : 'disabled'}>📒 入总账 (${checkedSet.size})</button>
            <button class="gb-btn-main" id="gb-print-batch" ${checkedSet.size ? '' : 'disabled'}>🖨️ 打印 (${checkedSet.size})</button>
            <button class="gb-btn-sub" id="gb-exp-batch" ${checkedSet.size ? '' : 'disabled'}>📥 导出 (${checkedSet.size})</button>
            <button class="gb-btn-sub" id="gb-del-checked" ${checkedSet.size ? '' : 'disabled'} style="color:#e11d48;">🗑️ 删除</button>
          ` : `
            <button class="gb-btn-sub" id="gb-add-ledger">📒 入总账</button>
            <button class="gb-btn-main" id="gb-print-cur">🖨️ 打印</button>
            <button class="gb-btn-sub" id="gb-exp-cur">📥 导出</button>
          `}
          <button class="gb-btn-sub" id="gb-tools-btn" title="打印极小短编码等设置">⚙️ 更多</button>
        </div>
        <div id="gb-tools-vault" style="display:none;">
          <label style="display:inline-flex;align-items:center;gap:6px;font-size:12.5px;color:#334155;cursor:pointer;padding:6px 10px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;" title="在打印联右下角附带 8pt 浅灰极小编号（如 No. NB261226-01），不显眼且扫描回填识别率 >95%">
            <input type="checkbox" id="gb-toggle-shortcode" ${state.printShortCode !== false ? 'checked' : ''} />
            <span>打印附带极小流水短编码 (NB/QT)</span>
          </label>
        </div>
      </div>

      ${(state.activeTab === 'gas' || state.activeTab === 'offbook') ? `
        <div class="panel gb-scope" data-panel-key="gb_editor" style="padding:0;background:transparent;border:none;box-shadow:none;">
          <div class="gb-split" id="gb-split" style="--gb-left-pct:${(() => { try { const v = Number(localStorage.getItem('gb_split_pct_v1')); return Number.isFinite(v) && v >= 28 && v <= 72 ? v : 50; } catch { return 50; } })()}%;">
            <div class="gb-card-box">
              ${state.activeTab === 'gas' ? `
                <div class="gb-grid2" data-wb-drag-group="gas_fields">
                  <div class="gb-f" data-wb-drag-item="gasType">
                    <label data-wb-label-key="gas_fields.gasType">气体</label>
                    <select id="gb-gas-type">
                      ${Object.keys(GAS_DEFAULTS).map(k => `<option value="${k}" ${state.gasForm.gasType === k ? 'selected' : ''}>${k}</option>`).join('')}
                    </select>
                  </div>
                  <div class="gb-f" data-wb-drag-item="loc">
                    <label data-wb-label-key="gas_fields.loc">货位</label>
                    <input id="gb-gas-loc" value="${esc(state.gasForm.loc)}"/>
                  </div>
                  <div class="gb-f" data-wb-drag-item="dept">
                    <label data-wb-label-key="gas_fields.dept">部门</label>
                    <div class="gb-dept-row">
                      <select id="gb-gas-company">
                        ${COMPANY_OPTIONS.map(c => `<option value="${c}" ${gasComp === c ? 'selected' : ''}>${c}</option>`).join('')}
                      </select>
                      <input id="gb-gas-dept" list="${gasDeptListId}" value="${esc(state.gasForm.dept)}" placeholder="选部门"/>
                    </div>
                  </div>
                  <div class="gb-f" data-wb-drag-item="date">
                    <label data-wb-label-key="gas_fields.date">日期</label>
                    <input type="date" id="gb-gas-date" value="${esc(normIsoDate(state.gasForm.date))}"/>
                  </div>
                  <div class="gb-f" data-wb-drag-item="person">
                    <label data-wb-label-key="gas_fields.person">领料人</label>
                    <input id="gb-gas-person" list="gb-gas-person-list" value="${esc(state.gasForm.person)}" placeholder="${gasPersonOptions[0] ? esc(gasPersonOptions[0]) : '姓名'}"/>
                  </div>
                  <div class="gb-f" data-wb-drag-item="qty">
                    <label data-wb-label-key="gas_fields.qty">数量</label>
                    <div style="display:flex;gap:5px;">
                      <input type="number" step="any" min="0" id="gb-gas-qty" value="${esc(state.gasForm.inputQty)}" style="flex:1;"/>
                      <select id="gb-gas-unit" style="width:66px;flex:0 0 66px;">
                        <option value="瓶" ${state.gasForm.inputUnit === '瓶' ? 'selected' : ''}>瓶</option>
                        <option value="升" ${state.gasForm.inputUnit === '升' ? 'selected' : ''}>升</option>
                      </select>
                    </div>
                  </div>
                  <div class="gb-f" data-wb-drag-item="remark" style="grid-column:1 / -1;">
                    <label data-wb-label-key="gas_fields.remark">备注</label>
                    <input id="gb-gas-remark" value="${esc(state.gasForm.remark)}"/>
                  </div>
                </div>
                ${editingGasRec ? `
                  <div style="display:flex;gap:6px;align-items:center;margin-top:8px;">
                    <span id="gb-gas-editing-badge" style="display:inline-flex;align-items:center;gap:4px;height:26px;padding:0 9px;border-radius:6px;background:#ecfdf5;border:1px solid #10b981;color:#065f46;font-size:12px;font-weight:700;">
                      已入总账 ${esc(editingGasRec.slipNo || '')}
                      <button type="button" id="gb-gas-detach-edit" title="解除关联（新建下一单）" style="border:none;background:none;color:#047857;cursor:pointer;font-weight:800;padding:0 2px;line-height:1;">×</button>
                    </span>
                  </div>
                ` : ''}
              ` : `
                <div class="gb-grid2" data-wb-drag-group="off_fields">
                  <div class="gb-f" data-wb-drag-item="dept">
                    <label data-wb-label-key="off_fields.dept">部门</label>
                    <div class="gb-dept-row">
                      <select id="gb-off-company">
                        ${COMPANY_OPTIONS.map(c => `<option value="${c}" ${offComp === c ? 'selected' : ''}>${c}</option>`).join('')}
                      </select>
                      <input id="gb-off-dept" list="${offDeptListId}" value="${esc(state.offForm.dept)}" placeholder="选部门"/>
                    </div>
                  </div>
                  <div class="gb-f" data-wb-drag-item="date">
                    <label data-wb-label-key="off_fields.date">日期</label>
                    <input type="date" id="gb-off-date" value="${esc(normIsoDate(state.offForm.date))}"/>
                  </div>
                  <div class="gb-f" data-wb-drag-item="person">
                    <label data-wb-label-key="off_fields.person">领料人</label>
                    <input id="gb-off-person" list="gb-off-person-list" value="${esc(state.offForm.person)}" placeholder="${offPersonOptions[0] ? esc(offPersonOptions[0]) : '姓名'}"/>
                  </div>
                  <div class="gb-f" data-wb-drag-item="cc">
                    <label data-wb-label-key="off_fields.cc">账务</label>
                    <select id="gb-off-cc">
                      <option value="1" ${state.offForm.addCC !== false ? 'selected' : ''}>不在帐 (+CC)</option>
                      <option value="0" ${state.offForm.addCC === false ? 'selected' : ''}>在账</option>
                    </select>
                  </div>
                </div>
                <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;margin-bottom:8px;">
                  <button class="gb-btn-sub" id="gb-off-history" style="height:28px;padding:0 10px;font-size:12px;">📂 历史</button>
                  <button class="gb-btn-sub" id="gb-off-addrow" style="height:28px;padding:0 10px;font-size:12px;">+ 加行</button>
                  <button class="gb-btn-sub" id="gb-off-clear" style="height:28px;padding:0 10px;font-size:12px;color:#e11d48;">清空</button>
                  ${editingOffRec ? `
                    <span id="gb-off-editing-badge" style="display:inline-flex;align-items:center;gap:4px;height:28px;padding:0 9px;border-radius:6px;background:#ecfdf5;border:1px solid #10b981;color:#065f46;font-size:12px;font-weight:700;">
                      已入总账 ${esc(editingOffRec.slipNo || '')}
                      <button type="button" id="gb-off-detach-edit" title="解除关联（新建下一单）" style="border:none;background:none;color:#047857;cursor:pointer;font-weight:800;padding:0 2px;line-height:1;">×</button>
                    </span>
                  ` : ''}
                </div>
                ${recentOffChips.length ? `
                  <div class="gb-chips">
                    ${recentOffChips.map(r => `
                      <button type="button" class="gb-chip" data-act-clone="${r.id}" title="一键复制到表单">${esc(r.dept || r.person || '单据')} · ${esc(getOffbookItemSummary(r))}</button>
                    `).join('')}
                  </div>
                ` : ''}
                <div class="gb-xl-wrap">
                  <table class="gb-xl-tbl">
                    <thead>
                      <tr>
                        <th>#</th><th style="width:64px;">编码</th><th style="min-width:90px;">名称</th>
                        <th style="width:54px;">印尼语</th><th style="min-width:80px;">型号</th>
                        <th style="width:42px;">单位</th><th style="width:48px;">数量</th>
                        <th style="width:70px;">货位</th><th style="width:70px;background:#fef3c7;">说明1</th>
                        <th style="width:76px;background:#fef3c7;">说明2</th><th style="min-width:82px;">备注</th><th></th>
                      </tr>
                    </thead>
                    <tbody>
                      ${state.offForm.items.map((it, idx) => `
                        <tr>
                          <td class="gb-rn">${idx + 1}</td>
                          ${OFF_COLS.map((ck, cIdx) => `
                            <td><input data-off-idx="${idx}" data-off-col="${cIdx}" data-off-k="${ck}" value="${esc(it[ck] ?? '')}"/></td>
                          `).join('')}
                          <td style="text-align:center;"><button type="button" data-off-del="${idx}" style="border:none;background:none;color:#e11d48;cursor:pointer;font-weight:700;width:22px;">×</button></td>
                        </tr>
                      `).join('')}
                    </tbody>
                  </table>
                </div>
              `}
            </div>

            <div class="gb-splitter" id="gb-splitter" title="左右拖动调整宽度比例（双击恢复对半分）"></div>

            <div class="gb-card-box" style="padding:10px;">
              <div class="gb-stage">
                <div class="gb-sheet">
                  ${renderSingleSlipHtml(previewRec)}
                  ${renderSingleSlipHtml(previewRec)}
                  ${renderPageCornerCodeHtml(previewRec)}
                </div>
              </div>
            </div>
          </div>
        </div>
      ` : state.activeTab === 'auto' ? `
        <div class="panel gb-scope" data-panel-key="gb_auto" style="padding:12px;">
          <div class="gb-auto-paste">
            <textarea id="gb-auto-paste" placeholder="Ctrl+V 粘贴总账行（日期 / 编码 / 名称 / 印尼语 / 型号 / 单位 / 数量 / 领料人 / 货位 / 空 / 空 / 备注）"></textarea>
            <button class="gb-btn-sub" id="gb-auto-parse" style="height:38px;">识别</button>
            <button class="gb-btn-sub" id="gb-auto-addrow" style="height:38px;">+ 加行</button>
          </div>
          <div style="max-height:64vh;overflow:auto;border:1px solid #cbd5e1;border-radius:8px;resize:vertical;">
            <table class="gb-xl-tbl" style="min-width:1080px;">
              <thead>
                <tr>
                  <th style="width:30px;">#</th>
                  <th style="width:108px;">日期</th>
                  <th style="width:76px;">编码</th>
                  <th style="background:#fff2cc;min-width:100px;">名称</th>
                  <th style="width:72px;">印尼语</th>
                  <th style="min-width:110px;">型号</th>
                  <th style="width:48px;">单位</th>
                  <th style="width:54px;">数量</th>
                  <th style="min-width:130px;">领料人</th>
                  <th style="width:94px;">货位</th>
                  <th style="width:62px;"></th>
                  <th style="width:68px;"></th>
                  <th style="min-width:120px;">备注</th>
                  <th style="width:78px;">类型</th>
                  <th style="width:26px;"></th>
                </tr>
              </thead>
              <tbody>
                ${autoDisplayRows.map((row, idx) => {
                  const isReal = state.autoRows.length > 0;
                  const pillCls = row.kind === 'gas' ? 'gb-kind-gas' : (row.addCC === false ? 'gb-kind-in' : 'gb-kind-off');
                  const pillTxt = row.kind === 'gas' ? '气体' : (row.addCC === false ? '在账' : '不在帐');
                  return `
                    <tr>
                      <td class="gb-rn">${idx + 1}</td>
                      ${AUTO_COLS.map((ck, cIdx) => `
                        <td${ck === 'name' ? ' style="background:#fffdf2;"' : ''}><input data-auto-idx="${idx}" data-auto-col="${cIdx}" data-auto-k="${ck}" value="${esc(row[ck] ?? '')}"/></td>
                      `).join('')}
                      <td style="text-align:center;">
                        ${isReal ? `<button type="button" class="gb-kind-pill ${pillCls}" data-auto-kind="${idx}" title="点击切换">${pillTxt}</button>` : ''}
                      </td>
                      <td style="text-align:center;">
                        ${isReal ? `<button type="button" data-auto-del="${idx}" style="border:none;background:none;color:#e11d48;cursor:pointer;font-weight:700;width:22px;">×</button>` : ''}
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : state.activeTab === 'ledger' ? `
        <div class="panel gb-scope" data-panel-key="gb_ledger" style="padding:12px;">
          <style>
            .gb-ltbl td.gb-ec { padding:0; }
            .gb-lcell { width:100%; min-width:44px; height:30px; border:1px solid transparent; outline:none; padding:0 6px; font-size:12px; background:transparent; color:#0f172a; text-align:center; }
            .gb-lcell.gb-lc-left { text-align:left; }
            .gb-lcell.gb-lc-bold { font-weight:700; }
            .gb-lcell:hover { border-color:#cbd5e1; background:#fff; }
            .gb-lcell:focus { background:#eff6ff; border-color:#2563eb; box-shadow:inset 0 0 0 1px #2563eb; }
          </style>
          <div style="display:flex;flex-wrap:wrap;justify-content:space-between;align-items:center;gap:8px;margin-bottom:10px;">
            <div style="display:flex;flex-wrap:wrap;gap:6px;align-items:center;">
              <select id="gb-filter-company" style="height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 8px;font-size:12px;font-weight:700;">
                <option value="ALL" ${(state.filterCompany || 'ALL') === 'ALL' ? 'selected' : ''}>全部公司</option>
                <option value="DESK_A" ${state.filterCompany === 'DESK_A' ? 'selected' : ''}>A岗 · HJF+OST</option>
                <option value="DESK_B" ${state.filterCompany === 'DESK_B' ? 'selected' : ''}>B岗 · KPS+BJL+CKM</option>
                <option value="HJF" ${state.filterCompany === 'HJF' ? 'selected' : ''}>HJF</option>
                <option value="OST" ${state.filterCompany === 'OST' ? 'selected' : ''}>OST</option>
                <option value="KPS" ${state.filterCompany === 'KPS' ? 'selected' : ''}>KPS</option>
                <option value="BJL" ${state.filterCompany === 'BJL' ? 'selected' : ''}>BJL</option>
                <option value="CKM" ${state.filterCompany === 'CKM' ? 'selected' : ''}>CKM</option>
              </select>
              <select id="gb-filter-kind" style="height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 8px;font-size:12px;">
                <option value="all" ${state.filterKind === 'all' ? 'selected' : ''}>全部</option>
                <option value="gas" ${state.filterKind === 'gas' ? 'selected' : ''}>气体</option>
                <option value="offbook" ${state.filterKind === 'offbook' ? 'selected' : ''}>不在帐</option>
              </select>
              <input type="date" id="gb-date-start" value="${esc(state.filterDateStart)}" style="height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 6px;font-size:12px;"/>
              <span>~</span>
              <input type="date" id="gb-date-end" value="${esc(state.filterDateEnd)}" style="height:28px;border:1px solid #cbd5e1;border-radius:6px;padding:0 6px;font-size:12px;"/>
              <button class="gb-qbtn" id="gb-q-today">今日</button>
              <button class="gb-qbtn" id="gb-q-7d">7天</button>
              <button class="gb-qbtn" id="gb-q-month">本月</button>
              <button class="gb-qbtn" id="gb-q-all">全部</button>
            </div>
            <div style="display:flex;gap:8px;align-items:center;">
              <span id="gb-ledger-stat" style="font-size:12px;color:#475569;">共 <b>${ledgerRows.length}</b> 行 · 气体 <b>${filteredGasBottles}</b> 瓶</span>
              <input id="gb-filter-q" value="${esc(state.filterQuery)}" placeholder="搜索..." style="height:28px;width:160px;border:1px solid #cbd5e1;border-radius:6px;padding:0 8px;font-size:12px;"/>
            </div>
          </div>
          <div id="gb-ledger-scroll" style="max-height:66vh;overflow:auto;border:1px solid #cbd5e1;border-radius:8px;resize:vertical;">
            <table class="gb-ltbl" style="min-width:1120px;">
              <thead>
                <tr>
                  <th style="width:34px;">#</th>
                  <th style="min-width:132px;width:132px;">日期</th><th style="width:92px;">编码</th><th style="background:#fff2cc;min-width:110px;">名称</th>
                  <th style="width:86px;">印尼语</th><th style="width:104px;">型号</th><th style="width:54px;">单位</th><th style="width:64px;">数量</th>
                  <th style="min-width:150px;">领料人</th><th style="width:104px;">货位</th><th style="width:76px;"></th><th style="width:92px;"></th>
                  <th style="min-width:150px;">备注</th><th class="gb-sticky-r" style="width:96px;">操作</th>
                </tr>
              </thead>
              <tbody id="gb-ledger-tbody">
                ${ledgerRows.length === 0 ? `
                  <tr><td colspan="14" style="color:#94a3b8;padding:28px;">暂无记录</td></tr>
                ` : ledgerRows.map((rowObj, idx) => `
                  <tr data-rec-id="${rowObj.recId}" data-kind="${rowObj.kind}">
                    <td class="gb-rn" style="color:#94a3b8;">${idx + 1}</td>
                    ${rowObj.cols.map((val, cIdx) => `
                      <td class="gb-ec${cIdx === 2 ? ' gb-nc' : ''}"><input class="gb-lcell${cIdx === 11 ? ' gb-lc-left' : ''}${cIdx === 2 || cIdx === 6 ? ' gb-lc-bold' : ''}" data-lrec="${rowObj.recId}" data-litem="${rowObj.itemIdx}" data-lcol="${cIdx}" value="${esc(val)}"/></td>
                    `).join('')}
                    <td class="gb-sticky-r">
                      <button class="btn-sm" data-act-clone="${rowObj.recId}" title="复制重开" style="padding:1px 5px;">📋</button>
                      <button class="btn-sm" data-act-print="${rowObj.recId}" title="补打" style="padding:1px 5px;">🖨️</button>
                      <button class="btn-sm" data-act-del="${rowObj.recId}" title="删除" style="padding:1px 5px;color:#e11d48;">🗑️</button>
                    </td>
                  </tr>
                `).join('')}
              </tbody>
            </table>
          </div>
        </div>
      ` : `
        <div class="panel" data-panel-key="gb_queue" style="padding:12px;">
          <div id="gb-queue-scroll" style="max-height:66vh;overflow:auto;border:1px solid #cbd5e1;border-radius:8px;resize:vertical;">
            <table class="gb-ltbl" style="min-width:980px;">
              <thead>
                <tr>
                  <th style="width:32px;"><input type="checkbox" id="gb-chk-all" ${queueRecords.length && queueRecords.every(r => checkedSet.has(r.id)) ? 'checked' : ''}/></th>
                  <th style="width:82px;">类型</th><th style="min-width:118px;">日期</th><th style="min-width:115px;">部门</th><th style="background:#fff2cc;min-width:140px;">物资</th><th style="width:74px;">数量</th><th style="width:105px;">货位</th><th style="width:105px;">领料人</th><th style="min-width:140px;">备注</th><th class="gb-sticky-r" style="width:154px;">操作</th>
                </tr>
              </thead>
              <tbody id="gb-queue-tbody">
                ${queueRecords.length === 0 ? `
                  <tr><td colspan="10" style="color:#94a3b8;padding:28px;">暂无待打单据</td></tr>
                ` : queueRecords.map(r => {
                  const firstIdx = Math.max(0, (r.items || []).findIndex(x => x && !x._isPersonRow && !x._isCcRow));
                  const first = (r.items && r.items[firstIdx]) || {};
                  const validCnt = (r.items || []).filter(x => x && !x._isPersonRow && !x._isCcRow && (x.name || x.code)).length;
                  const matVal = r.kind === 'gas' ? (r.gasType || first.name || '氧气') : (first.name || first.code || '');
                  const qtyVal = r.kind === 'gas' ? (r.bottles ?? first.qty ?? '') : (first.qty ?? '');
                  return `
                    <tr data-rec-id="${r.id}">
                      <td><input type="checkbox" class="gb-rec-chk" data-chk-id="${r.id}" ${checkedSet.has(r.id) ? 'checked' : ''}/></td>
                      <td>${r.kind === 'gas' ? '⛽ 气体' : (r.addCC === false ? '📘 在账' : '📋 不在帐')}</td>
                      <td style="padding:0;"><input type="date" class="gb-qcell" data-qrec="${r.id}" data-qfield="date" value="${esc(normIsoDate(r.date))}"/></td>
                      <td style="padding:0;"><input class="gb-qcell gb-qc-bold" data-qrec="${r.id}" data-qfield="dept" value="${esc(r.dept || '')}"/></td>
                      <td class="gb-nc" style="padding:0;"><div style="display:flex;align-items:center;"><input class="gb-qcell gb-qc-bold" data-qrec="${r.id}" data-qidx="${firstIdx}" data-qfield="name" value="${esc(matVal)}"/>${r.kind === 'offbook' && validCnt > 1 ? `<span style="font-size:10.5px;color:#92400e;padding-right:5px;white-space:nowrap;">+${validCnt - 1}项</span>` : ''}</div></td>
                      <td style="padding:0;"><input class="gb-qcell gb-qc-bold" data-qrec="${r.id}" data-qidx="${firstIdx}" data-qfield="qty" value="${esc(qtyVal)}"/></td>
                      <td style="padding:0;"><input class="gb-qcell" data-qrec="${r.id}" data-qidx="${firstIdx}" data-qfield="loc" value="${esc(r.loc || first.loc || '')}"/></td>
                      <td style="padding:0;"><input class="gb-qcell" data-qrec="${r.id}" data-qfield="person" value="${esc(r.person || '')}"/></td>
                      <td style="padding:0;"><input class="gb-qcell gb-qc-left" data-qrec="${r.id}" data-qidx="${firstIdx}" data-qfield="remark" value="${esc(r.remark || first.remark || '')}"/></td>
                      <td class="gb-sticky-r">
                        <button class="btn-sm" data-act-to-ledger="${r.id}" title="直接入总账" style="padding:1px 5px;color:#0f766e;">📒</button>
                        <button class="btn-sm" data-act-clone="${r.id}" title="打开表单" style="padding:1px 5px;">📋</button>
                        <button class="btn-sm btn-primary" data-act-print="${r.id}" title="打印" style="padding:1px 5px;">🖨️</button>
                        <button class="btn-sm" data-act-exp="${r.id}" title="导出" style="padding:1px 5px;">📥</button>
                        <button class="btn-sm" data-act-del="${r.id}" title="删除" style="padding:1px 5px;color:#e11d48;">🗑️</button>
                      </td>
                    </tr>
                  `;
                }).join('')}
              </tbody>
            </table>
          </div>
        </div>
      `}

      ${historyModalOpen ? `
        <div class="gb-modal-mask gb-scope" id="gb-hist-mask">
          <div class="gb-modal">
            <div class="gb-modal-hd">
              <b style="font-size:14px;">历史不在帐记录</b>
              <input id="gb-hist-q" value="${esc(historyQuery)}" placeholder="搜索部门 / 姓名 / 物资..." style="flex:1;max-width:300px;height:30px;border:1px solid #cbd5e1;border-radius:7px;padding:0 9px;font-size:12.5px;"/>
              <button class="gb-btn-sub" id="gb-hist-close" style="height:30px;">关闭</button>
            </div>
            <div class="gb-modal-bd">
              <table class="gb-ltbl">
                <thead>
                  <tr><th>日期</th><th>公司</th><th>部门</th><th>领料人</th><th>物资</th><th>账务</th><th style="width:68px;">操作</th></tr>
                </thead>
                <tbody>
                  ${modalOffList.length === 0 ? `
                    <tr><td colspan="7" style="color:#94a3b8;padding:24px;">暂无历史记录</td></tr>
                  ` : modalOffList.map(r => `
                    <tr>
                      <td>${esc(fmtCnDate(r.date))}</td>
                      <td>${inferRecordCompany(r)}</td>
                      <td><b>${esc(r.dept || '-')}</b></td>
                      <td>${esc(r.person || '-')}</td>
                      <td class="gb-nc gb-l">${esc(getOffbookItemSummary(r))}</td>
                      <td>${r.addCC === false ? '在账' : '不在帐'}</td>
                      <td><button class="gb-btn-main" data-act-clone="${r.id}" style="height:26px;padding:0 9px;font-size:12px;">复制</button></td>
                    </tr>
                  `).join('')}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ` : ''}
    `;

    // FLIP 页签拖拽与滑动指示条
    const tabNav = root.querySelector('#gb-subtabs');
    if (tabNav) {
      tabNav.querySelectorAll('[data-tab]').forEach(btn => {
        btn.onclick = () => {
          state.activeTab = btn.dataset.tab;
          state.selectedRecordId = '';
          renderModule(root);
        };
      });
      if (typeof U.attachFlipTabs === 'function') {
        U.attachFlipTabs(tabNav, {
          storageKey: 'wb_gas_borrow_subtab_order_v1',
          activeId: state.activeTab,
          idAttr: 'data-tab'
        });
      }
    }
    if (typeof U.wireToolsTrigger === 'function') {
      U.wireToolsTrigger(root, '#gb-tools-btn', '#gb-tools-vault', '气体 / 不在帐 · 设置', '');
    }
    const chkShort = root.querySelector('#gb-toggle-shortcode');
    if (chkShort) {
      chkShort.onchange = e => {
        state.printShortCode = !!e.target.checked;
        try { localStorage.setItem('wb_gb_print_shortcode_v1', state.printShortCode ? '1' : '0'); } catch (_) {}
        renderModule(root);
        U.toast(state.printShortCode ? '已开启打印极小短编码 (NB/QT)' : '已关闭打印短编码', 'info');
      };
    }

    // 左右对半分中缝拖拽调宽（双击恢复 50/50）
    const splitEl = root.querySelector('#gb-split');
    const splitterEl = root.querySelector('#gb-splitter');
    if (splitEl && splitterEl) {
      splitterEl.onpointerdown = e => {
        e.preventDefault();
        e.stopPropagation();
        splitterEl.classList.add('dragging');
        try { splitterEl.setPointerCapture(e.pointerId); } catch {}
        let lastPct = null;
        const onMove = ev => {
          const rect = splitEl.getBoundingClientRect();
          if (!rect.width) return;
          const pct = Math.max(28, Math.min(72, Math.round(((ev.clientX - rect.left) / rect.width) * 1000) / 10));
          lastPct = pct;
          splitEl.style.setProperty('--gb-left-pct', `${pct}%`);
        };
        const onUp = () => {
          splitterEl.classList.remove('dragging');
          splitterEl.onpointermove = null;
          splitterEl.onpointerup = null;
          splitterEl.onpointercancel = null;
          if (lastPct !== null) {
            try { localStorage.setItem('gb_split_pct_v1', String(lastPct)); } catch {}
          }
        };
        splitterEl.onpointermove = onMove;
        splitterEl.onpointerup = onUp;
        splitterEl.onpointercancel = onUp;
      };
      splitterEl.ondblclick = e => {
        e.preventDefault();
        splitEl.style.setProperty('--gb-left-pct', '50%');
        try { localStorage.setItem('gb_split_pct_v1', '50'); } catch {}
        if (typeof U.toast === 'function') U.toast('已恢复左右对半分 (50/50)', 'info');
      };
    }

    // 顶部统一操作
    const btnAddLedger = root.querySelector('#gb-add-ledger');
    if (btnAddLedger) btnAddLedger.onclick = () => commitCurrentFormToLedger(root);
    const btnPrintCur = root.querySelector('#gb-print-cur');
    if (btnPrintCur) btnPrintCur.onclick = () => printRecordsAndRecordLedger([getActivePreviewRecord()]);
    const btnExpCur = root.querySelector('#gb-exp-cur');
    if (btnExpCur) btnExpCur.onclick = () => exportRecordsExcel([getActivePreviewRecord()]);
    const updateGbCountsInPlace = () => {
      const ledgerCnt = state.records.filter(r => r && r.inLedger).length;
      const qRecs = getQueueRecords();
      const qIdSet = new Set(qRecs.map(r => r.id));
      state.checkedIds = state.checkedIds.filter(id => qIdSet.has(id));
      const cCnt = state.checkedIds.length;
      const tabL = root.querySelector('[data-tab="ledger"]');
      if (tabL) tabL.textContent = `📒 总账 (${ledgerCnt})`;
      const tabQ = root.querySelector('[data-tab="queue"]');
      if (tabQ) tabQ.textContent = `⏳ 待打 (${qRecs.length})`;
      const autoTab = root.querySelector('[data-tab="auto"]');
      if (autoTab) {
        const av = getValidAutoRows().length;
        autoTab.textContent = `📥 自动识别${av ? ` (${av})` : ''}`;
        ['#gb-auto-to-off', '#gb-auto-to-ledger', '#gb-auto-print'].forEach(sel => {
          const b = root.querySelector(sel);
          if (b) b.disabled = !av;
        });
      }
      const statEl = root.querySelector('#gb-ledger-stat');
      if (statEl) {
        const rows = buildSortedLedgerRows(true);
        const bottles = rows.filter(r => r.kind === 'gas').reduce((s, r) => s + parseQty(r.cols[6]), 0);
        statEl.innerHTML = `共 <b>${rows.length}</b> 行 · 气体 <b>${bottles}</b> 瓶`;
      }
      const bMrg = root.querySelector('#gb-merge-edit-batch');
      if (bMrg) { bMrg.textContent = `🧩 合并编辑 (${cCnt})`; bMrg.disabled = cCnt < 2; }
      const bLed = root.querySelector('#gb-ledger-batch');
      if (bLed) { bLed.textContent = `📒 入总账 (${cCnt})`; bLed.disabled = !cCnt; }
      const bPrt = root.querySelector('#gb-print-batch');
      if (bPrt) { bPrt.textContent = `🖨️ 打印 (${cCnt})`; bPrt.disabled = !cCnt; }
      const bExp = root.querySelector('#gb-exp-batch');
      if (bExp) { bExp.textContent = `📥 导出 (${cCnt})`; bExp.disabled = !cCnt; }
      const bDel = root.querySelector('#gb-del-checked');
      if (bDel) bDel.disabled = !cCnt;
      const chkAll = root.querySelector('#gb-chk-all');
      if (chkAll) chkAll.checked = qRecs.length > 0 && qRecs.every(r => state.checkedIds.includes(r.id));
    };
    const removeRecRowsInPlace = (idList, emptyColspan, emptyText) => {
      const tb = root.querySelector(state.activeTab === 'ledger' ? '#gb-ledger-tbody' : '#gb-queue-tbody');
      if (!tb) return;
      idList.forEach(id => {
        tb.querySelectorAll(`tr[data-rec-id="${id}"]`).forEach(tr => tr.remove());
      });
      if (state.activeTab === 'ledger') {
        tb.querySelectorAll('tr[data-rec-id]').forEach((tr, i) => {
          const rn = tr.querySelector('.gb-rn');
          if (rn) rn.textContent = String(i + 1);
        });
      }
      if (!tb.querySelector('tr[data-rec-id]')) {
        tb.innerHTML = `<tr><td colspan="${emptyColspan}" style="color:#94a3b8;padding:28px;">${emptyText}</td></tr>`;
      }
      updateGbCountsInPlace();
    };
    const pushQueueRecordsToLedgerInPlace = (ids) => {
      const nowTs = Date.now();
      const moved = [];
      ids.forEach((id, idx) => {
        const rec = state.records.find(r => r && r.id === id && !r.inLedger);
        if (!rec) return;
        if (!rec.slipNo) rec.slipNo = allocateSlipNo(rec.kind, rec.date);
        rec.inLedger = true;
        rec.ledgerSeq = nowTs + idx;
        moved.push(rec.id);
      });
      if (!moved.length) return;
      state.checkedIds = state.checkedIds.filter(x => !moved.includes(x));
      persistState();
      removeRecRowsInPlace(moved, 10, '暂无待打单据');
      U.toast(`已入总账 ${moved.length} 单`, 'success');
    };

    const btnMergeEditBatch = root.querySelector('#gb-merge-edit-batch');
    if (btnMergeEditBatch) btnMergeEditBatch.onclick = () => mergeQueueRecordsToEditor(root);
    const btnLedgerBatch = root.querySelector('#gb-ledger-batch');
    if (btnLedgerBatch) btnLedgerBatch.onclick = () => {
      const selSet = new Set(state.checkedIds);
      pushQueueRecordsToLedgerInPlace(getQueueRecords().filter(r => selSet.has(r.id)).map(r => r.id));
    };
    const btnPrintBatch = root.querySelector('#gb-print-batch');
    if (btnPrintBatch) btnPrintBatch.onclick = () => {
      const selSet = new Set(state.checkedIds);
      printRecordsAndRecordLedger(getQueueRecords().filter(r => selSet.has(r.id)));
    };
    const btnExpBatch = root.querySelector('#gb-exp-batch');
    if (btnExpBatch) btnExpBatch.onclick = () => {
      const selSet = new Set(state.checkedIds);
      exportRecordsExcel(getQueueRecords().filter(r => selSet.has(r.id)));
    };
    const btnExpLedger = root.querySelector('#gb-exp-ledger');
    if (btnExpLedger) btnExpLedger.onclick = () => exportGeneralLedgerExcel(buildSortedLedgerRows(true));
    const btnCopyLedger = root.querySelector('#gb-copy-ledger');
    if (btnCopyLedger) btnCopyLedger.onclick = (ev) => copyGeneralLedgerTsv(buildSortedLedgerRows(true), ev);

    const bindDeptAutoFill = (compSel, deptInp, personInp, personListEl, formObj, syncFn) => {
      const refreshPersonsList = (autoFillPerson) => {
        const comp = normCompany(formObj.company);
        const cands = resolveCachedPersons(comp, formObj.dept);
        if (personListEl) {
          personListEl.innerHTML = cands.map(p => `<option value="${esc(p)}"></option>`).join('');
        }
        if (personInp) {
          personInp.placeholder = cands[0] || '姓名';
          if (autoFillPerson && cands[0]) {
            formObj.person = cands[0];
            personInp.value = cands[0];
          }
        }
      };

      if (compSel) {
        compSel.onchange = () => {
          const prevComp = normCompany(formObj.company);
          const nextComp = normCompany(compSel.value);
          const prevCands = resolveCachedPersons(prevComp, formObj.dept);
          const wasAutoPerson = !formObj.person || prevCands.includes(formObj.person);
          formObj.company = nextComp;
          if (nextComp === 'OST' && formObj.dept === '安全部') formObj.dept = '安环部';
          else if (nextComp === 'HJF' && formObj.dept === '安环部') formObj.dept = '安全部';
          if (deptInp) {
            if (formObj !== state.offForm) {
              deptInp.setAttribute('list', nextComp === 'OST' ? 'gb-dept-list-ost' : ((nextComp === 'KPS' || nextComp === 'BJL' || nextComp === 'CKM') ? 'gb-dept-list-kps' : 'gb-dept-list-hjf'));
            }
            deptInp.value = formObj.dept;
          }
          if (wasAutoPerson) {
            const nextCands = resolveCachedPersons(nextComp, formObj.dept);
            formObj.person = nextCands[0] || '';
            if (personInp) personInp.value = formObj.person;
          }
          refreshPersonsList(false);
          syncFn();
        };
      }
      if (deptInp) {
        const handleDept = (isCommit) => {
          const prevCands = resolveCachedPersons(formObj.company, formObj.dept);
          const shouldAuto = !formObj.person || prevCands.includes(formObj.person) || isCommit;
          formObj.dept = deptInp.value.trim();
          const matched = matchDeptEntry(formObj.company, formObj.dept);
          refreshPersonsList(Boolean(matched && shouldAuto));
          syncFn();
        };
        deptInp.oninput = () => handleDept(false);
        deptInp.onchange = () => handleDept(true);
      }
      if (personInp) {
        personInp.oninput = () => { formObj.person = personInp.value; syncFn(); };
        personInp.onchange = () => {
          formObj.person = personInp.value.trim();
          if (formObj.dept && formObj.person) {
            learnDeptPersonOverride(formObj.company, formObj.dept, formObj.person);
            persistState();
          }
          syncFn();
        };
      }
    };

    if (state.activeTab === 'gas') {
      const syncPreview = () => {
        state.selectedRecordId = '';
        if (state.gasForm.editingLedgerId) syncEditingLedgerFromForm('gas', false);
        const el = root.querySelector('.gb-sheet');
        if (el) { const rec = getActivePreviewRecord(); el.innerHTML = renderSingleSlipHtml(rec) + renderSingleSlipHtml(rec) + renderPageCornerCodeHtml(rec); }
      };
      const gasDetachBtn = root.querySelector('#gb-gas-detach-edit');
      if (gasDetachBtn) {
        gasDetachBtn.onclick = () => {
          state.gasForm.editingLedgerId = '';
          persistState();
          U.toast('已解除关联，可继续新建气体单', 'info');
          renderModule(root);
        };
      }
      const gasTypeEl = root.querySelector('#gb-gas-type');
      const locEl = root.querySelector('#gb-gas-loc');
      const qtyEl = root.querySelector('#gb-gas-qty');
      const unitEl = root.querySelector('#gb-gas-unit');
      const remarkEl = root.querySelector('#gb-gas-remark');
      const updateAutoRemark = () => {
        const b = state.gasForm.inputUnit === '升' ? Math.max(1, Math.round(parseQty(state.gasForm.inputQty) / 40)) : (parseQty(state.gasForm.inputQty) || 1);
        state.gasForm.remark = `空瓶换满瓶${b}瓶`;
        if (remarkEl) remarkEl.value = state.gasForm.remark;
      };
      gasTypeEl.onchange = () => {
        state.gasForm.gasType = gasTypeEl.value;
        const cfg = GAS_DEFAULTS[state.gasForm.gasType];
        if (cfg) { state.gasForm.loc = cfg.loc; locEl.value = cfg.loc; }
        syncPreview();
      };
      locEl.oninput = () => { state.gasForm.loc = locEl.value; syncPreview(); };
      bindDeptAutoFill(
        root.querySelector('#gb-gas-company'),
        root.querySelector('#gb-gas-dept'),
        root.querySelector('#gb-gas-person'),
        root.querySelector('#gb-gas-person-list'),
        state.gasForm,
        syncPreview
      );
      root.querySelector('#gb-gas-date').onchange = e => { state.gasForm.date = e.target.value; syncPreview(); };
      qtyEl.oninput = () => { state.gasForm.inputQty = qtyEl.value; updateAutoRemark(); syncPreview(); };
      unitEl.onchange = () => { state.gasForm.inputUnit = unitEl.value; updateAutoRemark(); syncPreview(); };
      remarkEl.oninput = () => { state.gasForm.remark = remarkEl.value; syncPreview(); };
    } else if (state.activeTab === 'offbook') {
      const syncPreview = () => {
        state.selectedRecordId = '';
        if (state.offForm.editingLedgerId) syncEditingLedgerFromForm('offbook', false);
        const el = root.querySelector('.gb-sheet');
        if (el) { const rec = getActivePreviewRecord(); el.innerHTML = renderSingleSlipHtml(rec) + renderSingleSlipHtml(rec) + renderPageCornerCodeHtml(rec); }
      };
      bindDeptAutoFill(
        root.querySelector('#gb-off-company'),
        root.querySelector('#gb-off-dept'),
        root.querySelector('#gb-off-person'),
        root.querySelector('#gb-off-person-list'),
        state.offForm,
        syncPreview
      );
      root.querySelector('#gb-off-date').onchange = e => { state.offForm.date = e.target.value; syncPreview(); };
      const offCcEl = root.querySelector('#gb-off-cc');
      if (offCcEl) offCcEl.onchange = e => { state.offForm.addCC = e.target.value === '1'; syncPreview(); };
      root.querySelector('#gb-off-history').onclick = () => { historyModalOpen = true; historyQuery = ''; renderModule(root); };
      root.querySelector('#gb-off-addrow').onclick = () => { state.offForm.items.push(makeBlankOffRow()); renderModule(root); };
      root.querySelector('#gb-off-clear').onclick = () => {
        const nonEmpty = (state.offForm.items || []).filter(r => r && (r.name || r.code || r.model || r.qty));
        if (nonEmpty.length && WB.Trash) {
          WB.Trash.push({
            modId: MOD_ID, modLabel: '气体/不在帐', company: state.offForm.company || 'HJF',
            category: 'off_form_clear',
            title: `清空不在帐表单 ${nonEmpty.length} 行`,
            summary: nonEmpty.slice(0, 4).map(r => `${r.name || r.code}${r.qty ? '×' + r.qty : ''}`).join('、'),
            count: nonEmpty.length,
            restoreAction: 'gb_off_items',
            locateHint: { subTab: 'offbook' },
            payload: { items: nonEmpty }
          });
        }
        state.offForm.items = [makeBlankOffRow(), makeBlankOffRow(), makeBlankOffRow()];
        state.offForm.editingLedgerId = '';
        persistState();
        renderModule(root);
      };
      const detachEditBtn = root.querySelector('#gb-off-detach-edit');
      if (detachEditBtn) {
        detachEditBtn.onclick = () => {
          state.offForm.editingLedgerId = '';
          persistState();
          U.toast('已解除关联，可继续新建单据', 'info');
          renderModule(root);
        };
      }
      root.querySelectorAll('[data-off-idx]').forEach(inp => {
        const cIdx = Number(inp.dataset.offCol), k = inp.dataset.offK;
        inp.oninput = () => {
          const rIdx = Number(inp.dataset.offIdx);
          if (state.offForm.items[rIdx]) state.offForm.items[rIdx][k] = inp.value;
          syncPreview();
        };
        inp.addEventListener('paste', ev => handleOffExcelPaste(ev, Number(inp.dataset.offIdx), cIdx, root));
        inp.addEventListener('keydown', ev => {
          const rIdx = Number(inp.dataset.offIdx);
          if (ev.key === 'Enter' || ev.key === 'ArrowDown') {
            ev.preventDefault();
            if (rIdx + 1 >= state.offForm.items.length) { state.offForm.items.push(makeBlankOffRow()); renderModule(root); }
            const next = root.querySelector(`input[data-off-idx="${rIdx + 1}"][data-off-col="${cIdx}"]`);
            if (next) next.focus();
          } else if (ev.key === 'ArrowUp' && rIdx > 0) {
            ev.preventDefault();
            const prev = root.querySelector(`input[data-off-idx="${rIdx - 1}"][data-off-col="${cIdx}"]`);
            if (prev) prev.focus();
          }
        });
      });
      root.querySelectorAll('[data-off-del]').forEach(btn => {
        btn.onclick = () => {
          const idx = Number(btn.dataset.offDel);
          const [removed] = state.offForm.items.splice(idx, 1);
          if (removed && (removed.name || removed.code || removed.model || removed.qty) && WB.Trash) {
            WB.Trash.push({
              modId: MOD_ID, modLabel: '气体/不在帐', company: state.offForm.company || 'HJF',
              category: 'off_form_row',
              title: `删除不在帐表单行：${removed.name || removed.code || removed.model}`,
              summary: `${removed.code || ''} ${removed.name || ''} ${removed.qty ? '×' + removed.qty : ''}`.trim(),
              count: 1,
              restoreAction: 'gb_off_items',
              locateHint: { subTab: 'offbook' },
              payload: { items: [removed] }
            });
          }
          if (!state.offForm.items.length) {
            state.offForm.items.push(makeBlankOffRow());
            if (state.offForm.editingLedgerId) syncEditingLedgerFromForm('offbook', true);
            renderModule(root);
            return;
          }
          if (state.offForm.editingLedgerId) syncEditingLedgerFromForm('offbook', true);
          const tr = btn.closest('tr');
          const tbody = tr && tr.parentElement;
          if (tr) tr.remove();
          if (tbody) {
            tbody.querySelectorAll('tr').forEach((rowEl, rNew) => {
              const rn = rowEl.querySelector('.gb-rn');
              if (rn) rn.textContent = String(rNew + 1);
              rowEl.querySelectorAll('[data-off-idx]').forEach(el => { el.dataset.offIdx = String(rNew); });
              const dBtn = rowEl.querySelector('[data-off-del]');
              if (dBtn) dBtn.dataset.offDel = String(rNew);
            });
          }
          const sheetEl = root.querySelector('.gb-sheet');
          if (sheetEl) {
            const rec = getActivePreviewRecord();
            sheetEl.innerHTML = renderSingleSlipHtml(rec) + renderSingleSlipHtml(rec) + renderPageCornerCodeHtml(rec);
          }
        };
      });
    } else if (state.activeTab === 'auto') {
      const pasteBox = root.querySelector('#gb-auto-paste');
      if (pasteBox) {
        pasteBox.addEventListener('paste', ev => handleAutoBoardPaste(ev, -1, 0, root));
      }
      const btnParse = root.querySelector('#gb-auto-parse');
      if (btnParse) {
        btnParse.onclick = () => {
          const text = pasteBox ? pasteBox.value : '';
          const parsed = parseAutoTemplateText(text);
          if (!parsed.length) return U.toast('未识别到有效行', 'warn');
          state.autoRows = parsed;
          persistState();
          U.toast(`已识别 ${parsed.length} 行`, 'success');
          renderModule(root);
        };
      }
      const btnAutoAdd = root.querySelector('#gb-auto-addrow');
      if (btnAutoAdd) {
        btnAutoAdd.onclick = () => {
          if (!state.autoRows.length) state.autoRows = [makeBlankAutoRow()];
          else state.autoRows.push(makeBlankAutoRow());
          renderModule(root);
        };
      }
      const btnToOff = root.querySelector('#gb-auto-to-off');
      if (btnToOff) btnToOff.onclick = () => sendAutoRowsToOffbook(root);
      const btnToLedger = root.querySelector('#gb-auto-to-ledger');
      if (btnToLedger) btnToLedger.onclick = () => commitAutoRowsToLedger(root);
      const btnAutoPrint = root.querySelector('#gb-auto-print');
      if (btnAutoPrint) btnAutoPrint.onclick = () => printAutoRows(root);
      const btnAutoClear = root.querySelector('#gb-auto-clear');
      if (btnAutoClear) btnAutoClear.onclick = () => {
        const nonEmpty = (state.autoRows || []).filter(r => r && (r.name || r.code || r.deptPerson || r.qty));
        if (nonEmpty.length && WB.Trash) {
          WB.Trash.push({
            modId: MOD_ID, modLabel: '气体/不在帐', company: 'HJF',
            category: 'auto_board_clear',
            title: `清空空白识别板 ${nonEmpty.length} 行`,
            summary: nonEmpty.slice(0, 4).map(r => `${r.name || r.code}${r.qty ? '×' + r.qty : ''}`).join('、'),
            count: nonEmpty.length,
            restoreAction: 'gb_auto_rows',
            locateHint: { subTab: 'auto' },
            payload: { items: nonEmpty }
          });
        }
        state.autoRows = [];
        persistState();
        renderModule(root);
      };

      root.querySelectorAll('[data-auto-idx]').forEach(inp => {
        const cIdx = Number(inp.dataset.autoCol), k = inp.dataset.autoK;
        inp.addEventListener('paste', ev => handleAutoBoardPaste(ev, Number(inp.dataset.autoIdx), cIdx, root));
        inp.oninput = () => {
          const rIdx = Number(inp.dataset.autoIdx);
          while (state.autoRows.length <= rIdx) state.autoRows.push(makeBlankAutoRow());
          state.autoRows[rIdx][k] = inp.value;
          if (k === 'name') state.autoRows[rIdx].kind = detectGasType(inp.value) ? 'gas' : 'offbook';
          if (k === 'code' || k === 'deptPerson') {
            state.autoRows[rIdx].company = (/^OST-/i.test(state.autoRows[rIdx].code || '') || /HSE\s*\(?\s*SAFETY\s*\)?/i.test(state.autoRows[rIdx].deptPerson || '')) ? 'OST' : 'HJF';
          }
          persistState();
          updateGbCountsInPlace();
        };
        inp.addEventListener('keydown', ev => {
          const rIdx = Number(inp.dataset.autoIdx);
          if (ev.key === 'Enter' || ev.key === 'ArrowDown') {
            ev.preventDefault();
            if (rIdx + 1 >= (state.autoRows.length || autoDisplayRows.length)) {
              if (!state.autoRows.length) state.autoRows = autoDisplayRows.map(x => ({ ...x }));
              state.autoRows.push(makeBlankAutoRow());
              renderModule(root);
            }
            const next = root.querySelector(`input[data-auto-idx="${rIdx + 1}"][data-auto-col="${cIdx}"]`);
            if (next) next.focus();
          } else if (ev.key === 'ArrowUp' && rIdx > 0) {
            ev.preventDefault();
            const prev = root.querySelector(`input[data-auto-idx="${rIdx - 1}"][data-auto-col="${cIdx}"]`);
            if (prev) prev.focus();
          }
        });
      });
      root.querySelectorAll('[data-auto-kind]').forEach(btn => {
        btn.onclick = () => {
          const r = state.autoRows[Number(btn.dataset.autoKind)];
          if (!r) return;
          if (r.kind === 'gas') { r.kind = 'offbook'; r.addCC = true; }
          else if (r.addCC !== false) { r.addCC = false; }
          else { r.kind = 'gas'; r.addCC = true; }
          persistState();
          renderModule(root);
        };
      });
      root.querySelectorAll('[data-auto-del]').forEach(btn => {
        btn.onclick = () => {
          const [removed] = state.autoRows.splice(Number(btn.dataset.autoDel), 1);
          if (removed && (removed.name || removed.code || removed.deptPerson) && WB.Trash) {
            WB.Trash.push({
              modId: MOD_ID, modLabel: '气体/不在帐', company: removed.company || 'HJF',
              category: 'auto_board_row',
              title: `删除识别板行：${removed.name || removed.code || removed.deptPerson}`,
              summary: `${removed.deptPerson || ''} ${removed.name || ''} ${removed.qty ? '×' + removed.qty : ''}`.trim(),
              count: 1,
              restoreAction: 'gb_auto_rows',
              locateHint: { subTab: 'auto' },
              payload: { items: [removed] }
            });
          }
          persistState();
          if (!state.autoRows.length) {
            renderModule(root);
            return;
          }
          const tr = btn.closest('tr');
          const tbody = tr && tr.parentElement;
          if (tr) tr.remove();
          if (tbody) {
            tbody.querySelectorAll('tr').forEach((rowEl, rNew) => {
              const rn = rowEl.querySelector('.gb-rn');
              if (rn) rn.textContent = String(rNew + 1);
              rowEl.querySelectorAll('[data-auto-idx]').forEach(el => { el.dataset.autoIdx = String(rNew); });
              const kBtn = rowEl.querySelector('[data-auto-kind]');
              if (kBtn) kBtn.dataset.autoKind = String(rNew);
              const dBtn = rowEl.querySelector('[data-auto-del]');
              if (dBtn) dBtn.dataset.autoDel = String(rNew);
            });
          }
          updateGbCountsInPlace();
        };
      });
    } else if (state.activeTab === 'ledger') {
      const fcSel = root.querySelector('#gb-filter-company');
      if (fcSel) fcSel.onchange = e => { state.filterCompany = e.target.value; persistState(); renderModule(root); };
      root.querySelector('#gb-filter-kind').onchange = e => { state.filterKind = e.target.value; renderModule(root); };
      root.querySelector('#gb-date-start').onchange = e => { state.filterDateStart = e.target.value; renderModule(root); };
      root.querySelector('#gb-date-end').onchange = e => { state.filterDateEnd = e.target.value; renderModule(root); };
      root.querySelector('#gb-q-today').onclick = () => { state.filterDateStart = todayStr(); state.filterDateEnd = todayStr(); renderModule(root); };
      root.querySelector('#gb-q-7d').onclick = () => { state.filterDateStart = offsetDaysStr(-6); state.filterDateEnd = todayStr(); renderModule(root); };
      root.querySelector('#gb-q-month').onclick = () => { state.filterDateStart = monthStartStr(); state.filterDateEnd = todayStr(); renderModule(root); };
      root.querySelector('#gb-q-all').onclick = () => { state.filterDateStart = ''; state.filterDateEnd = ''; renderModule(root); };
      root.querySelector('#gb-filter-q').oninput = e => { state.filterQuery = e.target.value; renderModule(root); };
      root.querySelectorAll('.gb-lcell').forEach(inp => {
        const col = Number(inp.dataset.lcol);
        const applyLedgerEdit = (isBlur) => {
          const rec = state.records.find(r => r.id === inp.dataset.lrec);
          if (!rec) return;
          const iIdx = Number(inp.dataset.litem) || 0;
          const val = isBlur ? inp.value.trim() : inp.value;
          if (!Array.isArray(rec.items)) rec.items = [makeBlankOffRow()];
          if (!rec.items[iIdx]) rec.items[iIdx] = makeBlankOffRow();
          const it = rec.items[iIdx];
          if (col === 0) {
            if (!isBlur) return;
            const prevWrap = root.querySelector('#gb-ledger-scroll');
            const st = prevWrap ? prevWrap.scrollTop : 0;
            const sl = prevWrap ? prevWrap.scrollLeft : 0;
            const sh = prevWrap ? prevWrap.style.height : '';
            rec.date = normIsoDate(val);
            persistState();
            renderModule(root);
            const nextWrap = root.querySelector('#gb-ledger-scroll');
            if (nextWrap) {
              if (sh) nextWrap.style.height = sh;
              nextWrap.scrollTop = st;
              nextWrap.scrollLeft = sl;
            }
            return;
          } else if (col === 1) it.code = val;
          else if (col === 2) { it.name = val; if (rec.kind === 'gas') rec.gasType = val; }
          else if (col === 3) it.indo = val;
          else if (col === 4) it.model = val;
          else if (col === 5) it.unit = val;
          else if (col === 6) {
            const num = parseQty(val);
            it.qty = val === '' ? '' : (Number.isFinite(num) ? num : val);
            if (rec.kind === 'gas') rec.bottles = Number.isFinite(num) ? num : 0;
            updateGbCountsInPlace();
          } else if (col === 7) {
            rec.deptPersonOverride = val;
          } else if (col === 8) {
            it.loc = val;
            if (rec.kind === 'gas') rec.loc = val;
          } else if (col === 9) it.extra1 = val;
          else if (col === 10) it.extra2 = val;
          else if (col === 11) {
            it.remark = val;
            if (rec.kind === 'gas') {
              rec.remark = val;
              if (rec.items[1] && rec.items[1]._isGasNoteRow) rec.items[1].model = val;
            }
          }
          persistState();
        };
        if (col !== 0) inp.oninput = () => applyLedgerEdit(false);
        inp.onchange = () => applyLedgerEdit(true);
      });
    } else if (state.activeTab === 'queue') {
      root.querySelectorAll('.gb-qcell').forEach(inp => {
        const field = inp.dataset.qfield;
        const applyQueueEdit = (isBlur) => {
          const rec = state.records.find(r => r && r.id === inp.dataset.qrec);
          if (!rec) return;
          const iIdx = Number(inp.dataset.qidx) || 0;
          const val = isBlur ? inp.value.trim() : inp.value;
          if (!Array.isArray(rec.items)) rec.items = [rec.kind === 'gas' ? {} : makeBlankOffRow()];
          if (!rec.items[iIdx]) rec.items[iIdx] = rec.kind === 'gas' ? {} : makeBlankOffRow();
          const it = rec.items[iIdx];
          if (field === 'date') {
            if (!isBlur) return;
            rec.date = normIsoDate(val);
          } else if (field === 'dept') {
            rec.dept = val;
            rec.deptPersonOverride = null;
          } else if (field === 'name') {
            it.name = val;
            if (rec.kind === 'gas') rec.gasType = val;
          } else if (field === 'qty') {
            const num = parseQty(val);
            it.qty = val === '' ? '' : (Number.isFinite(num) ? num : val);
            if (rec.kind === 'gas') rec.bottles = Number.isFinite(num) ? num : 0;
          } else if (field === 'loc') {
            it.loc = val;
            rec.loc = val;
          } else if (field === 'person') {
            rec.person = val;
            rec.deptPersonOverride = null;
          } else if (field === 'remark') {
            it.remark = val;
            rec.remark = val;
            if (rec.kind === 'gas' && rec.items[1] && rec.items[1]._isGasNoteRow) rec.items[1].model = val;
          }
          persistState();
        };
        if (field !== 'date') inp.oninput = () => applyQueueEdit(false);
        inp.onchange = () => applyQueueEdit(true);
      });
      const chkAll = root.querySelector('#gb-chk-all');
      if (chkAll) {
        chkAll.onchange = () => {
          const cbs = Array.from(root.querySelectorAll('.gb-rec-chk'));
          cbs.forEach(cb => { cb.checked = chkAll.checked; });
          state.checkedIds = chkAll.checked ? cbs.map(cb => cb.dataset.chkId) : [];
          updateGbCountsInPlace();
        };
      }
      root.querySelectorAll('.gb-rec-chk').forEach(cb => {
        cb.onchange = () => {
          const id = cb.dataset.chkId;
          state.checkedIds = cb.checked ? Array.from(new Set([...state.checkedIds, id])) : state.checkedIds.filter(x => x !== id);
          updateGbCountsInPlace();
        };
      });
      const delCheckedBtn = root.querySelector('#gb-del-checked');
      if (delCheckedBtn) {
        delCheckedBtn.onclick = () => {
          const selSet = new Set(state.checkedIds);
          if (!selSet.size) return;
          const removed = state.records.filter(r => selSet.has(r.id));
          if (!removed.length) return;
          if (WB.Trash) {
            WB.Trash.push({
              modId: MOD_ID, modLabel: '气体/不在帐', company: removed[0]?.company || 'HJF',
              category: 'gb_records',
              title: `批量删除 ${removed.length} 张气体/不在帐单据`,
              summary: removed.slice(0, 4).map(r => `${r.dept || ''}:${r.gasType || (r.items?.[0]?.name) || r.kind}`).join('、'),
              count: removed.length,
              restoreAction: 'gb_records',
              locateHint: { subTab: state.activeTab || 'queue', rowIds: removed.map(r => r.id) },
              payload: { records: removed }
            });
          }
          const rmIds = removed.map(r => r.id);
          state.records = state.records.filter(r => !selSet.has(r.id));
          state.checkedIds = [];
          persistState();
          removeRecRowsInPlace(rmIds, 10, '暂无待打单据');
        };
      }
    }

    if (historyModalOpen) {
      const mask = root.querySelector('#gb-hist-mask');
      const closeBtn = root.querySelector('#gb-hist-close');
      const qInp = root.querySelector('#gb-hist-q');
      if (closeBtn) closeBtn.onclick = () => { historyModalOpen = false; renderModule(root); };
      if (mask) mask.onclick = (ev) => { if (ev.target === mask) { historyModalOpen = false; renderModule(root); } };
      if (qInp) {
        qInp.focus();
        qInp.setSelectionRange(qInp.value.length, qInp.value.length);
        qInp.oninput = () => { historyQuery = qInp.value; renderModule(root); };
      }
    }

    root.querySelectorAll('[data-act-to-ledger]').forEach(btn => {
      btn.onclick = () => pushQueueRecordsToLedgerInPlace([btn.dataset.actToLedger]);
    });
    root.querySelectorAll('[data-act-clone]').forEach(btn => {
      btn.onclick = () => cloneRecordToForm(btn.dataset.actClone, root);
    });
    root.querySelectorAll('[data-act-print]').forEach(btn => {
      btn.onclick = () => {
        const rec = state.records.find(r => r.id === btn.dataset.actPrint);
        if (rec) printRecordsAndRecordLedger([rec]);
      };
    });
    root.querySelectorAll('[data-act-exp]').forEach(btn => {
      btn.onclick = () => {
        const rec = state.records.find(r => r.id === btn.dataset.actExp);
        if (rec) exportRecordsExcel([rec]);
      };
    });
    root.querySelectorAll('[data-act-del]').forEach(btn => {
      btn.onclick = () => {
        const id = btn.dataset.actDel;
        const removed = state.records.find(r => r.id === id);
        if (removed && WB.Trash) {
          WB.Trash.push({
            modId: MOD_ID, modLabel: '气体/不在帐', company: removed.company || 'HJF',
            category: 'gb_record',
            title: `删除${removed.kind === 'gas' ? '气体' : '不在帐'}单据：${removed.dept || ''} ${removed.gasType || (removed.items?.[0]?.name) || ''}`.trim(),
            summary: `${removed.date || ''} · ${removed.dept || ''} ${removed.person || ''} · ${removed.kind === 'gas' ? `${removed.gasType || ''}×${removed.bottles || 0}瓶` : (removed.items || []).map(x => x.name).filter(Boolean).slice(0, 3).join('、')}`,
            count: 1,
            restoreAction: 'gb_records',
            locateHint: { subTab: removed.inLedger ? 'ledger' : 'queue', rowIds: [id] },
            payload: { records: [removed] }
          });
        }
        state.records = state.records.filter(r => r.id !== id);
        state.checkedIds = state.checkedIds.filter(x => x !== id);
        if (state.selectedRecordId === id) state.selectedRecordId = '';
        if (state.gasForm.editingLedgerId === id) state.gasForm.editingLedgerId = '';
        if (state.offForm.editingLedgerId === id) state.offForm.editingLedgerId = '';
        persistState();
        removeRecRowsInPlace([id], state.activeTab === 'ledger' ? 14 : 10, state.activeTab === 'ledger' ? '暂无记录' : '暂无待打单据');
      };
    });
  }

  let _gbMountedRoot = null;
  if (WB.Trash) {
    WB.Trash.registerRestorer(MOD_ID, async (item, opts = {}) => {
      await hydrateState();
      const act = item.restoreAction;
      const p = item.payload || {};
      const hint = item.locateHint || {};
      if (act === 'gb_records' && Array.isArray(p.records)) {
        const existIds = new Set(state.records.map(r => r.id));
        const toAdd = p.records.filter(r => r && !existIds.has(r.id));
        state.records = [...toAdd, ...state.records];
        persistState();
      } else if (act === 'gb_off_items' && Array.isArray(p.items)) {
        const curNonEmpty = (state.offForm.items || []).filter(r => r && (r.name || r.code || r.model || r.qty));
        state.offForm.items = [...curNonEmpty, ...p.items];
      } else if (act === 'gb_auto_rows' && Array.isArray(p.items)) {
        state.autoRows = [...(state.autoRows || []), ...p.items];
        persistState();
      } else {
        return { ok: false, msg: '未知气体/不在帐恢复类型' };
      }
      if (opts.jump) {
        state.activeTab = hint.subTab || (act === 'gb_off_items' ? 'offbook' : (act === 'gb_auto_rows' ? 'auto' : 'queue'));
        if (state.activeTab === 'ledger') {
          state.filterCompany = 'ALL';
          state.filterKind = 'all';
          state.filterDateStart = '';
          state.filterDateEnd = '';
          state.filterQuery = '';
        }
      }
      if (_gbMountedRoot) {
        renderModule(_gbMountedRoot);
        if (opts.jump && Array.isArray(hint.rowIds) && hint.rowIds.length) {
          setTimeout(() => {
            const rid = hint.rowIds[0];
            const el = _gbMountedRoot.querySelector(`[data-act-del="${rid}"], [data-chk-id="${rid}"], [data-lrec="${rid}"]`);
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
    id: MOD_ID,
    title: '气体/不在帐',
    icon: '⛽',
    desc: '气体/不在帐联单打印与12列总账',
    async mount(container) {
      _gbMountedRoot = container;
      await hydrateState();
      if (!getActiveEditingLedgerRecord('gas')) state.gasForm.date = todayStr();
      if (!getActiveEditingLedgerRecord('offbook')) state.offForm.date = todayStr();
      consumeInboxIfAny(false);
      renderModule(container);
    },
    onShow() {
      const today = todayStr();
      const hasGasEdit = Boolean(getActiveEditingLedgerRecord('gas'));
      const hasOffEdit = Boolean(getActiveEditingLedgerRecord('offbook'));
      const changed = (!hasGasEdit && normIsoDate(state.gasForm.date) !== today) || (!hasOffEdit && normIsoDate(state.offForm.date) !== today);
      if (!hasGasEdit) state.gasForm.date = today;
      if (!hasOffEdit) state.offForm.date = today;
      if (changed && _gbMountedRoot) renderModule(_gbMountedRoot);
    },
    async receiveGasItems(items) {
      await hydrateState();
      ingestIncomingItems(items, false);
    },
    async handleIncomingFiles(files) {
      await hydrateState();
      const imgs = Array.from(files || []).filter(f => f && ((f.type && f.type.startsWith('image/')) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name || '')));
      if (!imgs.length) return;
      const incoming = [];
      for (const f of imgs) {
        let aiData = f.__wbAiResult && f.__wbAiResult.ok && f.__wbAiResult.data ? f.__wbAiResult.data : null;
        if (!aiData && typeof window.wbAnalyzeImageWithAI === 'function') {
          const res = await window.wbAnalyzeImageWithAI(f, 'smart_route');
          if (res && res.ok && res.data) aiData = res.data;
        }
        if (!aiData || !Array.isArray(aiData.rows) || !aiData.rows.length) continue;
        const meta = aiData.meta || {};
        const routing = aiData.routing || {};
        const comp = normCompany(routing.company || 'HJF');
        for (const r of aiData.rows) {
          const name = String(r.name || '').trim();
          if (!name && !r.code) continue;
          const gasType = detectGasType(`${name} ${r.spec || ''}`);
          const qtyNum = Number(String(r.qty || '').replace(/[^\d.]/g, '')) || 0;
          if (gasType) {
            incoming.push({
              kind: 'gas',
              company: comp,
              gasType,
              name: name || gasType,
              dept: r.dept || meta.dept || '',
              date: meta.date || '',
              person: r.person || meta.person || '',
              bottles: /瓶|罐|缸/i.test(r.unit || '') ? (qtyNum || 1) : undefined,
              qty: qtyNum || r.qty || '',
              unit: r.unit || '',
              loc: r.warehouse || meta.warehouse || '',
              remark: r.remark || meta.remark || '',
              code: r.code || '',
              source: comp.toLowerCase()
            });
          } else {
            incoming.push({
              kind: 'offbook',
              company: comp,
              dept: r.dept || meta.dept || '',
              person: r.person || meta.person || '',
              date: meta.date || '',
              code: r.code || '',
              name,
              model: r.spec || '',
              unit: r.unit || '',
              qty: qtyNum || r.qty || '',
              loc: r.warehouse || meta.warehouse || '',
              remark: r.remark || meta.remark || '',
              source: comp.toLowerCase()
            });
          }
        }
      }
      if (incoming.length) {
        ingestIncomingItems(incoming, false);
      } else {
        U.toast('⚠️ 未从照片中识别出气体或不在帐物资行，请切到「新增/粘贴」手动补录', 'warn');
      }
    }
  });
})();
