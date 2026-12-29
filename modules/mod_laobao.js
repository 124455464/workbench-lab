/**
 * 模块 5：劳保物资发放统计 & 中/印双花名册核对（极简免模板版 · SCHEMA_VER = 5）
 * 核心设计（杜绝阈值堆砌与模板冲突）：
 * 1. 人员与问题核对【完全免模板】：直接按全表「工号/ID特征」（如 F07235024 / T0525000381）定位所有人员栏位（单栏、双栏并排、三栏、无表头通吃），
 *    自动识别相邻姓名、文字休假（是/休息/休假/Cuti/请假/离职）与红色底纹休假，零冲突核对中/印双花名册。
 * 2. 纯劳保物资汇总【仅 2 条通用规则】：① 优先汇总人员行右侧/同行逐人劳保列（自动剔除纸巾）；② 若为纯花名册，自动提取上方「通用物资领料申报单」数量。
 * 3. 每份导入的车间表均可随时在界面【手动切换工作表】重算，彻底告别靠猜模板赌运气。
 * 4. 中/印双花名册真实持久化至本地 IndexedDB（刷新不丢、绝不假绿灯），导入/更新名单后自动重核已导入车间。
 */
(function () {
  'use strict';
  const U = WB.Utils;
  const SCHEMA_VER = 5;
  const ROSTER_IDB_NAME = 'WB_LaoBao_Rosters_v1';
  const ROSTER_IDB_KEY = 'rosters_v1';

  const EXCLUDE_TISSUE = ['纸巾', '抽纸', '卷纸', '卫生纸', '面巾纸', '擦手纸', '餐巾纸'];
  const SKIP_SHEET_RE = /纸巾|抽纸|卷纸|卫生纸|无ID信息|问题人员名单|车间物资明细|发放标准|领用标准|参考标准|模板|备份|副本|草稿|^(汇总|总汇总|总数量|总计|合计|统计|copy|template|draft|standar)/i;
  const META_COL_RE = /^(序号|no\.?|编号|岗位分类|岗位名称|岗位|职位|工种|jabatan|posisi|position|部门|departemen|department|bagian|divisi|车间|班组|单位|公司|姓名|中文名|印方姓名|领用人|领料人|人员|员工|name|nama|id卡号|id号|卡号|工号|id|nik|状态|是否休假|休假|请假|在岗|在职|status|备注|说明|keterangan|ket|正确id|照片|签字|签名|领用签字|领取签字|日期|时间|合计|总计|小计)$/i;
  const GENERIC_GROUP_RE = /^(劳保物资|劳保用品|领用物资|劳保明细|申领物资|发放物资|物资名称|物品)$/i;
  const LEAVE_TEXT_RE = /^(?:休|假|离|退)$|休假|请假|休息|公休|年休|病假|事假|产假|离职|回国|不在岗|调离|调走|旷工|停职|cuti|resign/i;

  /** 标准 11 类劳保用品（与线下各车间劳保总表列顺序 1:1 对齐） */
  const STANDARD_PPE_CATEGORIES = [
    '一次性口罩',
    '帆布手套',
    '焊工手套',
    '防护面罩',
    '3M防尘口罩',
    '线手套',
    '尼龙睛手套',
    '电工手套',
    '过滤棉',
    '胶片手套',
    '高温手套'
  ];

  /** 判定是否为非劳保的元数据/表头杂列（序号、编码、规格型号、纯数量、天数、电话、日期等），绝不计入劳保汇总与总表 */
  function isNonPpeMetaCol(rawName) {
    const raw = String(rawName || '').replace(/\s+/g, ' ').trim();
    if (!raw) return true;
    const stripped = raw.replace(/[（(][^）)]*[）)]/g, '').trim();
    if (!stripped || /^\d+$/.test(stripped)) return true;
    if (META_COL_RE.test(stripped) || GENERIC_GROUP_RE.test(stripped)) return true;
    if (/^(?:序号|编号|no\.?)(?:[\s/\\\-_.]+(?:序号|编号|no\.?))*$/i.test(stripped)) return true;
    if (/(?:^|\s)(?:no\.?\s*(?:序号|编号)|(?:序号|编号)\s*no\.?)(?:$|\s)/i.test(stripped)) return true;
    if (/^(?:规格型号|规格|型号|物料编码|存货编码|物资编码|商品编码|编码|代码|主计量单位|计量单位|单位|仓库名称|仓库|用途|班次|班组|考勤|出勤|在岗天数|出勤天数|工作天数|天数|人数|工龄|年龄|手机号?|电话|联系方式|身份证号?|护照号?|卡号|工号|入职日期|离职日期|日期|时间|月份|年份|领用人|领料人|签字|签名|备注|说明|合计|总计|小计|汇总)$/i.test(stripped)) return true;
    if (/^(?:申领|领用|发放|实发|应发|计划|实际|本次|本月|总)?(?:数量|总数|合计|人数|天数|金额|单价|总价|qty|quantity|total|jumlah)$/i.test(stripped)) return true;
    if (/(?:编码|规格型号|出勤天数|在岗天数|身份证|手机号|联系电话|签字|签名|日期|时间戳)/i.test(stripped)) return true;
    if (/^(?:shift|tim|team|group|line|section|area|divisi|bagian|roster|schedule|kode|code|size|ukuran|kategori|tipe|type|kelas|level|golongan|umur|age|phone|tel|hp|no\.?\s*hp|no\.?\s*telp|nik|id|nama|name|jabatan|posisi|departemen|department|status|ket|keterangan|排班|倒班|班别|组别|线别|区域|工段|尺码|码数|鞋码|衣码|裤码|身高|体重|类别|分类)$/i.test(stripped)) return true;
    if (/(?:group\s*\/\s*line|shift|排班|码数|尺码)/i.test(stripped)) return true;
    const isPpeWord = /手套|口罩|面罩|面屏|过滤棉|滤棉|安全帽|劳保鞋|安全鞋|护目镜|耳塞|耳罩|安全带|防护服|雨衣|雨鞋|水鞋|masker|glove|sarung|helmet|sepatu/i.test(stripped);
    if (!isPpeWord && /(?:岗位|职位|所在部门|部门名称|员工编号|工号|姓名|领料人|领用人|签字|签名|jabatan|posisi|position|departemen|department)/i.test(stripped)) return true;
    return false;
  }

  /** 过滤表头/元数据误读为领料人（如 工号、姓名、序号、领料人、ID、NIK、签字 等） */
  const INVALID_PERSON_RE = /^(?:工号|员工工号|姓名|名字|员工姓名|中文名|印方姓名|领料人|领用人|领料人姓名|领用人姓名|序号|编号|部门|车间|班组|岗位|职位|工种|单位|数量|备注|说明|状态|休假|签字|签名|领用签字|日期|时间|合计|总计|小计|汇总|物料编码|物资编码|存货编码|物资名称|存货名称|物料名称|规格型号|仓库|货位|id|id卡号|id号|卡号|nik|nama|name|no\.?|dept|department|departemen|jabatan|posisi|status|ket|keterangan|remark|total|jumlah)$/i;
  function sanitizePersonName(raw) {
    const s = U.cleanStr(raw);
    if (!s) return '';
    if (/^\d+$/.test(s)) return '';
    const stripped = s.replace(/[（(][^）)]*[）)]/g, '').trim();
    if (!stripped || INVALID_PERSON_RE.test(s) || INVALID_PERSON_RE.test(stripped) || isNonPpeMetaCol(s) || isNonPpeMetaCol(stripped)) return '';
    return s;
  }

  /** 将各种带[停用]/数量/中印文别名的劳保品名归并到标准分类（杂列返回空串自动剔除） */
  function normalizePpeCategory(rawName) {
    let s = String(rawName || '')
      .replace(/[\[【(（]\s*停用\s*[\]】)）]/g, '')
      .replace(/^\s*停用\s*/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (!s || isNonPpeMetaCol(s)) return '';
    // 去掉尾部「数量/总数/合计」及括号单位
    const cleaned = s
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/(?:申领|领用|发放)?(?:数量|总数|合计|明细)$/g, '')
      .trim();
    const target = cleaned || s;
    if (!target || isNonPpeMetaCol(target)) return '';

    if (/过滤棉|滤棉|滤毒盒|滤盒|filter/i.test(s)) return '过滤棉';
    if (/面罩|面屏|face\s*shield|respirator/i.test(s)) return '防护面罩';
    if (/3m|防尘口罩|n95|kn95|9001|8210|masker\s*debu/i.test(s)) return '3M防尘口罩';
    if (/一次性.*口罩|医用.*口罩|外科.*口罩|手术.*口罩|sensi\s*masker|masker\s*medis|disposable\s*mask|口罩|masker/i.test(s)) return '一次性口罩';
    if (/高温.*手套|隔热.*手套|防火.*手套|石棉.*手套|铝箔.*手套|耐热.*手套/i.test(s)) return '高温手套';
    if (/电工.*手套|绝缘.*手套|耐压.*手套/i.test(s)) return '电工手套';
    if (/焊工|电焊|焊接|长皮.*焊|welding\s*glove|sarung\s*tangan\s*las/i.test(s)) return '焊工手套';
    if (/帆布|kanvas/i.test(s)) return '帆布手套';
    if (/尼龙睛|尼龙.*手套|丁腈|浸胶|防滑.*手套|挂胶|点胶|胶浸|nitrile/i.test(s)) return '尼龙睛手套';
    if (/胶片.*手套|橡胶.*手套|乳胶.*手套|胶皮.*手套|耐酸碱.*手套|胶手套|film\s*glove|rubber\s*glove|latex\s*glove/i.test(s)) return '胶片手套';
    if (/线手套|棉线|纱线|棉纱|白线|sarung\s*tangan\s*(?:katun|benang)/i.test(s)) return '线手套';

    return target;
  }

  const MASK_BOX_PACK_RE = /^(?:盒|包|box|pack|pak|bag|kotak)$/i;
  function convertMaskQtyByUnit(catOrName, qty, rawUnit, rawQtyCell = '') {
    const cat = normalizePpeCategory(catOrName);
    const n = roundQty(qty);
    if (cat !== '一次性口罩' && cat !== '3M防尘口罩') {
      return { qty: n, unit: U.cleanStr(rawUnit), converted: false, origQty: n, origUnit: U.cleanStr(rawUnit), note: '' };
    }
    const uStr = U.cleanStr(rawUnit);
    const qStr = U.cleanStr(rawQtyCell);
    const uMatch = uStr.match(/(?:盒|包|box|pack|pak|bag|kotak)/i);
    const qMatch = qStr.match(/(?:盒|包|box|pack|pak|bag|kotak)$/i);
    const hitUnit = uMatch ? uMatch[0] : (qMatch ? qMatch[0] : '');
    if (!hitUnit) {
      return { qty: n, unit: '个', converted: false, origQty: n, origUnit: uStr, note: '' };
    }
    const mult = cat === '3M防尘口罩' ? 25 : 30;
    const newQty = roundQty(n * mult);
    return {
      qty: newQty,
      unit: '个',
      converted: true,
      origQty: n,
      origUnit: hitUnit,
      note: `原${U.fmtNum(n)}${hitUnit}→${U.fmtNum(newQty)}个`
    };
  }

  function migrateItemMapMaskUnits(itemMap, reqMetaMap) {
    if (!itemMap || typeof itemMap !== 'object') return false;
    let changed = false;
    Object.entries(itemMap).forEach(([k, info]) => {
      if (!info || typeof info !== 'object' || info._unitConverted) return;
      const cat = normalizePpeCategory(k);
      if (cat !== '一次性口罩' && cat !== '3M防尘口罩') {
        info._unitConverted = true;
        return;
      }
      const rawUnit = U.cleanStr(info.unit);
      if (rawUnit && (MASK_BOX_PACK_RE.test(rawUnit) || /(?:盒|包|box|pack|pak|bag|kotak)/i.test(rawUnit))) {
        const conv = convertMaskQtyByUnit(k, info.qty || 0, rawUnit);
        if (conv.converted) {
          info.qty = conv.qty;
          info.unit = '个';
          info.origQty = conv.origQty;
          info.origUnit = conv.origUnit;
          info.unitNote = conv.note;
          changed = true;
          if (reqMetaMap && typeof reqMetaMap === 'object') {
            if (!reqMetaMap[cat]) reqMetaMap[cat] = { code: '', unit: '', spec: '', person: '', remark: '', unitNote: '' };
            reqMetaMap[cat].unit = '个';
            reqMetaMap[cat].unitNote = conv.note;
          }
        }
      }
      info._unitConverted = true;
    });
    return changed;
  }

  function migrateWorkshopMaskUnits(w) {
    if (!w || typeof w !== 'object') return false;
    let changed = false;
    if (migrateItemMapMaskUnits(w.itemMap, w.reqMetaMap)) changed = true;
    if (w.externalReq && w.externalReq.items) {
      if (migrateItemMapMaskUnits(w.externalReq.items, w.externalReq.reqMetaMap)) changed = true;
    }
    if (Array.isArray(w.pureReqSheets)) {
      w.pureReqSheets.forEach(pr => {
        if (pr && pr.items && migrateItemMapMaskUnits(pr.items, null)) changed = true;
      });
    }
    if (w.sheetsData && typeof w.sheetsData === 'object') {
      Object.values(w.sheetsData).forEach(part => {
        if (!part || typeof part !== 'object') return;
        if (migrateItemMapMaskUnits(part.itemMap, part.reqMetaMap)) changed = true;
        if (part.externalReq && part.externalReq.items) {
          if (migrateItemMapMaskUnits(part.externalReq.items, part.externalReq.reqMetaMap)) changed = true;
        }
      });
    }
    if (changed && w.reqMetaMap && typeof w.reqMetaMap === 'object') {
      Object.entries(w.itemMap || {}).forEach(([k, info]) => {
        const cat = normalizePpeCategory(k);
        if ((cat === '一次性口罩' || cat === '3M防尘口罩') && info && info.unitNote) {
          if (!w.reqMetaMap[cat]) w.reqMetaMap[cat] = { code: '', unit: '', spec: '', person: '', remark: '', unitNote: '' };
          w.reqMetaMap[cat].unit = '个';
          w.reqMetaMap[cat].unitNote = info.unitNote;
        }
      });
    }
    return changed;
  }

  /** 从车间文件名提取简洁车间/部门名称 */
  function extractWorkshopLabel(fileName) {
    let s = String(fileName || '')
      .replace(/\.xlsx?\.?[0-9A-Fa-f]{6,}$/i, '')
      .replace(/\.[^.]+$/, '')
      .trim();
    s = s
      .replace(/^[\s._-]+/, '')
      .replace(/^\d{1,2}\s*[.\-_、]\s*/, '')
      .replace(/20\d{2}[.\-/年]\d{1,2}(?:[.\-/月]\d{1,2}日?|月份?)?/g, '')
      .replace(/20\d{2}年?/g, '')
      .replace(/(?:元|正|\d{1,2})月份?的?/g, '')
      .replace(/\(\d+\)|（\d+）/g, '')
      .replace(/领?劳保(?:用品|人员|领用|发放|物资)?(?:名单|申报单|申请单|领用单|统计表|领用表|清单)?/g, '')
      .replace(/物资申报单|领用名单|人员名单|申报单|申请单|领用单|名单|APD/gi, '')
      .replace(/^(?:HJF|OST|KPS|BJL|CKM)[\s\-_]+/i, '')
      .replace(/[\s\-_]+(?:HJF|OST|KPS|BJL|CKM)$/i, '')
      .replace(/^\s*(?:HJF|OST|KPS|BJL|CKM)(?=[\u4e00-\u9fa5])/i, '')
      .replace(/^[\s\-_.—–]+|[\s\-_.—–]+$/g, '')
      .replace(/的+$/g, '')
      .replace(/\s+/g, '');
    return s || String(fileName || '').replace(/\.[^.]+$/, '');
  }

  // 当前会话保留原始工作簿引用，支持用户在界面一键切换工作表即时重算
  const sessionWorkbooks = new Map(); // fileName -> parsed

  const COMPANY_MODE_KEY = 'wb_laobao_company_v1';
  const DESK_GROUP_KEY = 'wb_laobao_desk_group_v1';
  const VALID_LAOBAO_COS = ['HJF', 'OST', 'KPS', 'BJL', 'CKM'];
  const DESK_B_COS = new Set(['KPS', 'BJL', 'CKM']);
  const loadSavedCompany = () => {
    try {
      const v = localStorage.getItem(COMPANY_MODE_KEY);
      return VALID_LAOBAO_COS.includes(v) ? v : 'HJF';
    } catch { return 'HJF'; }
  };
  const loadSavedDeskGroup = () => {
    try {
      const v = localStorage.getItem(DESK_GROUP_KEY);
      return (v === 'A' || v === 'B') ? v : 'ALL';
    } catch { return 'ALL'; }
  };

  let state = {
    activeCompany: loadSavedCompany(), // 'HJF' | 'OST' | 'KPS' | 'BJL' | 'CKM'
    deskGroup: loadSavedDeskGroup(),   // 'ALL' | 'A'(HJF+OST) | 'B'(KPS+BJL+CKM)
    viewMode: 'items',       // 'items' | 'issues' | 'workshops' | 'detail'
    cnRosterCount: 0,
    cnRosterHjfCount: 0,
    cnRosterOstCount: 0,
    cnRosterKpsCount: 0,
    cnRosterBjlCount: 0,
    cnRosterCkmCount: 0,
    cnRosterOtherCount: 0,
    cnRosterFileName: '',
    cnById: {},
    cnByName: {},
    idRosterCount: 0,
    idRosterHjfCount: 0,
    idRosterOstCount: 0,
    idRosterKpsCount: 0,
    idRosterBjlCount: 0,
    idRosterCkmCount: 0,
    idRosterOtherCount: 0,
    idRosterFileName: '',
    idByNik: {},
    idResignCount: 0,
    idResignFileName: '',
    idResignByNik: {},
    idResignByName: {},
    workshops: [],           // [{ fileName, sheetName, availableSheets, selectedSheets, sheetsData, expectedCompany, activePeople, cnActive, idActive, leaveSkipped, groupCount, itemMap, people, issues, details }]
    workshopFilter: 'ALL',   // 'ALL' | 'MULTI' | <single fileName>
    selectedWorkshops: [],   // 多选筛选的车间表 fileName 列表（空数组 = 全部汇总）
    filesExpanded: false,    // 已载入文件标签区默认折叠，点击「已载入 N 份 ▾」展开
    sheetConfigFile: '',     // 当前展开子表(Sheet)多选栏的文件名
    deductEntries: [],       // [{ fileName, seq, dept, name, idRaw, side, reason, source }]
    deductManualKeys: [],    // 手动勾选 key 数组（格式：${fileName}||${normId(idRaw)}||${U.cleanStr(name)}）
    deductFileName: '',
    outOverrides: {          // 仅限劳保独立出库表的本地修改与回导覆盖，绝不影响其他出库板块
      codeByCat: {},         // `${co}||${cat}` -> 物料编码（同类物资全局同步）
      personByWs: {},        // `${co}||${label}` -> 领料人（同车间同步）
      qtyByKey: {},          // `${co}||${label}||${cat}` -> 实发数量（联动扣减后总表与纯劳保汇总）
      rowFields: {}          // `${co}||${label}||${cat}` -> { wh, unit, proj, line, usage, subject, remark, date, subItem, usageCode, locCode, delivery, yellowSlip }
    },
    outFilter: 'ALL',        // 'ALL' | 'missing_code' | 'missing_person' | 'low_stock'
    page: 1
  };

  function ensureOutOverrides() {
    if (!state.outOverrides || typeof state.outOverrides !== 'object') {
      state.outOverrides = { codeByCat: {}, personByWs: {}, qtyByKey: {}, rowFields: {} };
    }
    if (!state.outOverrides.codeByCat || typeof state.outOverrides.codeByCat !== 'object') state.outOverrides.codeByCat = {};
    if (!state.outOverrides.personByWs || typeof state.outOverrides.personByWs !== 'object') state.outOverrides.personByWs = {};
    if (!state.outOverrides.qtyByKey || typeof state.outOverrides.qtyByKey !== 'object') state.outOverrides.qtyByKey = {};
    if (!state.outOverrides.rowFields || typeof state.outOverrides.rowFields !== 'object') state.outOverrides.rowFields = {};
    return state.outOverrides;
  }

  /* ==================== HJF 同款 Excel 选格/拖拽填充/富文本复制引擎（用于 HJF/OST 劳保出库面板） ==================== */
  const outUndoStack = [];
  const outGridState = {
    viewKey: '',
    active: false,
    dragging: false,
    filling: false,
    editing: false,
    r0: -1, c0: -1, r1: -1, c1: -1,
    fillR: -1, fillC: -1,
    ctx: null, // 当前渲染帧上下文 { root, tbody, bar, info, bulkInput, headers, colDefs, gridItems, isOstView }
    globalBound: false
  };

  function pushOutUndo() {
    try {
      outUndoStack.push(JSON.stringify(ensureOutOverrides()));
      if (outUndoStack.length > 30) outUndoStack.shift();
    } catch (_) {}
  }

  function popOutUndo(root) {
    if (!outUndoStack.length) {
      U.toast('没有可撤回的出库表修改', 'info');
      return;
    }
    try {
      state.outOverrides = JSON.parse(outUndoStack.pop());
      persistState();
      renderModule(root);
      U.toast(`已撤回上一步出库表修改（剩余可撤回 ${outUndoStack.length} 步）`, 'info');
    } catch (_) {}
  }

  function ensureOutGridStyles() {
    if (typeof document === 'undefined' || document.getElementById('lb-excel-grid-style')) return;
    const style = document.createElement('style');
    style.id = 'lb-excel-grid-style';
    style.textContent = `
      .lb-excel-wrap { overflow: auto; max-height: 62vh; border: 1px solid #cbd5e1; border-radius: 8px; background: #fff; }
      .lb-excel-grid { border-collapse: separate; border-spacing: 0; width: 100%; font-size: 12.5px; color: #0f172a; }
      .lb-excel-grid th, .lb-excel-grid td { border-right: 1px solid #cbd5e1; border-bottom: 1px solid #cbd5e1; white-space: nowrap; padding: 5px 8px; }
      .lb-excel-grid thead th { position: sticky; top: 0; z-index: 20; background: #1e293b; color: #f8fafc; font-weight: 700; text-align: left; user-select: none; }
      .lb-excel-grid thead th[data-col] { cursor: pointer; }
      .lb-excel-grid thead th[data-col]:hover { background: #334155; }
      .lb-excel-grid th:first-child, .lb-excel-grid td:first-child { position: sticky; left: 0; z-index: 15; border-right: 1px solid #94a3b8; text-align: center; min-width: 38px; }
      .lb-excel-grid thead th:first-child { z-index: 30; background: #1e293b; cursor: pointer; }
      .lb-excel-grid td.row-idx-cell { cursor: pointer; background: #f8fafc; color: #64748b; font-size: 11.5px; font-weight: 600; user-select: none; }
      .lb-excel-grid td.row-idx-cell:hover { background: #e2e8f0; color: #1e293b; }
      .lb-excel-grid td[data-r] { cursor: cell; position: relative; user-select: none; -webkit-user-select: none; }
      .lb-excel-grid tbody tr:not(.blank-sep-row):hover td:not(.row-idx-cell) { background: #f8fafc; }
      .lb-excel-grid tr.blank-sep-row td { background: #f1f5f9 !important; height: 22px; padding: 0 8px; color: #94a3b8; font-size: 11px; }
      .lb-excel-grid td.lb-cell-warn-code { background: #fef2f2 !important; color: #b91c1c; }
      .lb-excel-grid td.lb-cell-warn-person { background: #fff7ed !important; color: #c2410c; }
      .lb-excel-grid td.lb-cell-warn-stock { background: #fee2e2 !important; color: #b91c1c; font-weight: 700; }
      .lb-excel-grid td.excel-cell-selected { background-color: rgba(37, 99, 235, 0.13) !important; }
      .lb-excel-grid td.excel-cell-active { background-color: rgba(37, 99, 235, 0.06) !important; box-shadow: inset 0 0 0 2px #1d4ed8; z-index: 8; }
      .lb-excel-grid td.sel-top { border-top: 2px solid #2563eb !important; }
      .lb-excel-grid td.sel-bottom { border-bottom: 2px solid #2563eb !important; }
      .lb-excel-grid td.sel-left { border-left: 2px solid #2563eb !important; }
      .lb-excel-grid td.sel-right { border-right: 2px solid #2563eb !important; }
      .lb-excel-grid td.fill-preview { background-color: rgba(16, 185, 129, 0.16) !important; outline: 1px dashed #059669; }
      .lb-excel-grid .excel-fill-handle {
        position: absolute; right: -4px; bottom: -4px; width: 9px; height: 9px;
        background: #1d4ed8; border: 1.5px solid #fff; border-radius: 1px;
        cursor: crosshair; z-index: 25; box-shadow: 0 1px 2px rgba(0,0,0,0.25);
      }
      .lb-excel-selbar {
        display: none; flex-wrap: wrap; align-items: center; gap: 6px;
        padding: 7px 10px; margin-bottom: 8px;
        background: #eff6ff; border: 1px solid #93c5fd; border-radius: 8px; font-size: 12px; color: #1e3a8a;
      }
      .lb-excel-selbar.show { display: flex; }
      .lb-excel-inline-inp {
        width: 100%; min-width: 72px; padding: 2px 5px; font-size: 12.5px;
        border: 2px solid #2563eb; border-radius: 3px; outline: none; background: #fff; color: #0f172a;
      }
    `;
    document.head.appendChild(style);
  }

  /** 默认备注：统一为下月劳保发放（如当前12月 -> 一月劳保发放） */
  function getNextMonthLaobaoRemark() {
    const CN_MONTHS = ['一', '二', '三', '四', '五', '六', '七', '八', '九', '十', '十一', '十二'];
    const nextIdx = (new Date().getMonth() + 1) % 12;
    return `${CN_MONTHS[nextIdx]}月劳保发放`;
  }

  /* ==================== 只读外部缓存：HJF领料人 & HJF/OST现存量编码/仓库/货位/库存 ==================== */
  const extCache = {
    loaded: false,
    hjfPersonMap: {},        // normDept -> person string
    hjfPersonCount: 0,
    hjfCodeByCat: {},        // cat -> code string (优先非[停用])
    hjfStockByCat: {},       // cat -> { code, wh, loc, qty }
    hjfStockByCode: {},      // code -> totalQty
    hjfCodeCount: 0,
    ostCodeByCat: {},        // cat -> code string (优先非[停用]，严格仅查OST现存量)
    ostStockByCat: {},       // cat -> { code, wh, loc, qty }
    ostStockByCode: {},      // code -> totalQty
    ostHitsByCode: {},       // code -> [{ code, name, spec, wh, loc, locName, catCode, catName, qty }]
    ostCodeCount: 0,
    ostPersonMap: {},        // dept -> OST 领料人（与 HJF 完全独立，与 mod_ost.js 双向共用）
    ostPersonCount: 0,
    ostVnextCodeByCat: {},   // OST(新) 14列 HJF模板现存量编码（直读 OST_Ledger_DB_v1）
    ostVnextStockByCat: {},
    ostVnextStockByCode: {},
    ostVnextCodeCount: 0,
    ostVnextPersonMap: {},   // OST(新) 领料人（合并 ost_dept_persons_v1 + ost_vnext_custom_person_maps_v1）
    ostVnextPersonCount: 0,
    kpsCodeByCat: {},        // KPS 14列 现存量编码（直读 KPS_Ledger_DB_v1）
    kpsStockByCat: {},
    kpsStockByCode: {},
    kpsCodeCount: 0,
    kpsPersonMap: {},        // KPS 领料人（直读 kps_custom_person_maps_v1 + KPS 预设）
    kpsPersonCount: 0
  };

  const KPS_DEPT_PRESETS = [
    { keys: ['电炉三车间', '电炉3', 'FURNACE 3'], person: '徐开通', std: '电炉三车间', prefix: 'FURNACE 3', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 10 },
    { keys: ['电炉四车间', '电炉4', 'FURNACE 4'], person: '王文杰', std: '电炉四车间', prefix: 'FURNACE 4', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 11 },
    { keys: ['电炉五车间', '电炉5', 'FURNACE 5'], person: '孙元涛', std: '电炉五车间', prefix: 'FURNACE 5', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 12 },
    { keys: ['回转窑三车间', '回转窑3', 'ROTARY KILN 3'], person: '王健', std: '回转窑三车间', prefix: 'ROTARY KILN 3', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 20 },
    { keys: ['回转窑四车间', '回转窑4', 'ROTARY KILN 4'], person: '聂燚', std: '回转窑四车间', prefix: 'ROTARY KILN 4', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 21 },
    { keys: ['回转窑五车间', '回转窑5', 'ROTARY KILN 5'], person: '肖浩然', std: '回转窑五车间', prefix: 'ROTARY KILN 5', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 22 },
    { keys: ['煤气站三车间', '煤气站3', 'GAS STATION 3'], person: '李娟', std: '煤气站三车间', prefix: 'GAS STATION 3', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 30 },
    { keys: ['煤气站四车间', '煤气站4', 'GAS STATION 4'], person: '王昊杰', std: '煤气站四车间', prefix: 'GAS STATION 4', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 31 },
    { keys: ['煤气站五车间', '煤气站5', 'GAS STATION 5'], person: '张昊', std: '煤气站五车间', prefix: 'GAS STATION 5', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 32 },
    { keys: ['原料三车间', '原料3', 'RAW MATERIAL 3'], person: '刘峰', std: '原料三车间', prefix: 'RAW MATERIAL 3', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 40 },
    { keys: ['原料四车间', '原料4', 'RAW MATERIAL 4'], person: '陈磊', std: '原料四车间', prefix: 'RAW MATERIAL 4', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 41 },
    { keys: ['原料五车间', '原料5', 'RAW MATERIAL 5'], person: '李强', std: '原料五车间', prefix: 'RAW MATERIAL 5', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 42 },
    { keys: ['生产部', 'PRODUKSI'], person: 'Dandy', std: '生产部公共', prefix: '', noPrefix: true, project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 50 },
    { keys: ['设备部', 'EQUIPMENT'], person: '薛维保', std: '设备部公共', prefix: 'EQUIPMENT', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 60 },
    { keys: ['水系统', 'POMPA AIR'], person: '郭强', std: '设备部公共', prefix: 'POMPA AIR', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 61 },
    { keys: ['氧气站', 'OXYGEN'], person: 'RIZA', std: '综合维修车间公共', prefix: 'OXYGEN STATION', project: 'KP999999999YQ9999', line: '公用', subject: '510129', rank: 62 },
    { keys: ['维修车间', '综合维修', 'MAINTENANCE'], person: '杜连杰', std: '综合维修车间公共', prefix: 'MAINTENANCE', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 63 },
    { keys: ['机修车间', 'FABRIKASI'], person: '郑巍巍', std: '机修车间公共', prefix: 'FABRIKASI', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 64 },
    { keys: ['电仪部', '电仪车间', 'ELEKTRIK'], person: '黄麦林', std: '电仪车间公共', prefix: 'ELEKTRIK', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 65 },
    { keys: ['汽修厂', '汽车机械维修', 'WORKSHOP'], person: '王磊', std: '汽车机械维修科公共', prefix: 'WORKSHOP', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 66 },
    { keys: ['质检部', '化验室', 'LABOLATORIUM'], person: '周淑芳', std: '质检部公共', prefix: 'LABOLATORIUM', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 70 },
    { keys: ['调度中心', '运输部', 'DISPATCH'], person: '李冬华', std: '调度中心公共', prefix: 'DISPATCH', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 71 },
    { keys: ['仓储物流部', '仓储'], person: '王明宏', std: '仓储物流部公共', prefix: '', noPrefix: true, project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 72 },
    { keys: ['码头', 'JETTY'], person: '刘俊飞', std: '码头运营中心公共', prefix: '', noPrefix: true, project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 73 },
    { keys: ['施工管理部', '土建', 'CIVIL'], person: '陈建明', std: '施工管理部公共', prefix: '', noPrefix: true, project: 'KPS99999999GG9999', line: '无', subject: '510129', rank: 80 },
    { keys: ['安全部', 'SAFETY'], person: 'Kintan', std: '现场管理安环部', prefix: 'SAFETY', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 90 },
    { keys: ['环境部', 'ENVIRONMENT'], person: 'Silvia', std: '现场管理安环部', prefix: 'ENVIRONMENT', project: 'KP999999999NT9999', line: '公用', subject: '510129', rank: 91 },
    { keys: ['诊所', 'KLINIK'], person: '', std: '现场管理安环部', prefix: 'KLINIK', project: 'KP99220067', line: 'K21', subject: '510129', rank: 92 },
    { keys: ['中方行政', '人事行政', 'ADM TKA'], person: '罗国君', std: '现场人事行政', prefix: 'ADM TKA', project: 'KP99220059', line: '无', subject: '660224', rank: 100 },
    { keys: ['中方食堂', '食堂'], person: '孔祥强', std: '现场人事行政', prefix: '中方食堂', project: 'KP99220059', line: '无', subject: '660224', rank: 104 },
    { keys: ['IT', '信息管理部'], person: '', std: '现场信息管理部', prefix: 'IT', project: 'KP99220075', line: 'K21', subject: '660224', rank: 110 }
  ];

  function matchKpsDeptPreset(label) {
    const clean = U.cleanStr(label);
    if (!clean) return null;
    const up = clean.toUpperCase();
    for (const p of KPS_DEPT_PRESETS) {
      if (p.keys.some(k => up.includes(k.toUpperCase()))) return p;
    }
    return null;
  }

  /** 与 hjf_lab_embed.html DEPT_MAPS 1:1 同步的 HJF 部门标准预设（项目号/产线/收支项目/英文前缀/默认领料人/排序） */
  const HJF_DEPT_PRESETS = [
    { keys: ['电炉一车间', '电炉一', '1#电炉', '2#电炉', '3#电炉', '4#电炉', 'FURNACE 1'], person: '李广', std: '电炉一车间', prefix: 'FURNACE 1', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 10 },
    { keys: ['电炉二车间', '电炉二', '5#电炉', '6#电炉', '7#电炉', '8#电炉', '电路二车间', 'FURNACE 2'], person: '葛继伟', std: '电炉二车间', prefix: 'FURNACE 2', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 20 },
    { keys: ['回转窑一车间', '回转窑一', '窑一', 'ROTARY KILN 1', 'KILN 1'], person: '卫豪', std: '回转窑一车间', prefix: 'ROTARY KILN 1', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 30 },
    { keys: ['回转窑二车间', '回转窑二', '窑二', 'ROTARY KILN 2', 'KILN 2'], person: '蒋洪建', std: '回转窑二车间', prefix: 'ROTARY KILN 2', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 40 },
    { keys: ['机修车间', '机修', '检修车间', 'FABRIKASI'], person: '席国梁', std: '机修车间', prefix: 'FABRIKASI', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 50 },
    { keys: ['维修车间', '综合维修', '维修部', 'MAINTENANCE'], person: '荣统和', std: '维修车间', prefix: 'MAINTENANCE', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 60 },
    { keys: ['煤气站一车间', '煤气站一', '煤气一', 'GAS STATION 1'], person: '孙向阳', std: '煤气站一车间', prefix: 'GAS STATION 1', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 70 },
    { keys: ['煤气站二车间', '煤气站二', '煤气二', 'GAS STATION 2'], person: '李勋世', std: '煤气站二车间', prefix: 'GAS STATION 2', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 80 },
    { keys: ['原料一车间', '原料一', 'RAW MATRIAL 1', 'RAW MATERIAL 1'], person: '陈宝州', std: '原料一车间', prefix: 'RAW MATRIAL 1', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 90 },
    { keys: ['原料二车间', '原料二', 'RAW MATEIAL 2', 'RAW MATERIAL 2'], person: '赵鹏辉', std: '原料二车间', prefix: 'RAW MATEIAL 2', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 100 },
    { keys: ['施工管理部', '土建', 'CIVIL ENGINEERING'], person: '', std: '施工管理部', prefix: 'CIVIL ENGINEERING', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 110 },
    { keys: ['质检部', '化验室', '质检中心', '检化验', '实验室', 'LABOLATORIUM', 'LABORATORIUM'], person: '赵丽红', std: '质检部', prefix: 'LABOLATORIUM', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 120 },
    { keys: ['火法码头', '码头运营中心', '码头', 'JETTY HJF', 'JETTY'], person: '李国胜', std: '火法码头', prefix: 'JETTY HJF', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 130 },
    { keys: ['设备部', '设备科', 'EQUIPMENT'], person: '', std: '设备部', prefix: 'EQUIPMENT', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 140 },
    { keys: ['氧气站', '空压站', '制氧站', '制氧车间', '制氧', 'OXYGEN STATION', 'OXYGEN'], person: '', std: '氧气站', prefix: 'OXYGEN STATION', project: 'HF999999999YQ9999', line: '镍铁冶炼共用', subject: '510129', rank: 150 },
    { keys: ['电仪部', '电力服务中心', '变电站', '供电车间', '电气车间', '电仪', 'ELEKTRIK', 'ELECTRICAL'], person: '刘善森', std: '电仪部', prefix: 'ELEKTRIK', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 160 },
    { keys: ['调度中心', '技术调度室', '调度室', '调度', 'DISPATCH'], person: '李留震', std: '调度中心', prefix: 'DISPATCH', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 170 },
    { keys: ['汽修厂', 'P2汽修', '运输汽修部', '汽修车间', '汽修班', '汽修', 'WORKSHOP'], person: '王龙', std: '汽修厂', prefix: 'WORKSHOP', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 180 },
    { keys: ['电厂', '发电厂', '动力', 'POWERPLANT', 'POWER PLANT'], person: '王冲', std: '电厂', prefix: 'POWERPLANT', project: 'HF999999999DC9999', line: '电厂共用', subject: '510129', rank: 190 },
    { keys: ['水系统', '水泵房', '水处理车间', '水处理', '循环水', '净水站', 'POMPA AIR'], person: '卢亚楠', std: '水系统', prefix: 'POMPA AIR', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 200 },
    { keys: ['安全部', '安全科', '安环', 'SAFETY'], person: 'SIRILA', std: '安全部', prefix: 'SAFETY', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 210 },
    { keys: ['环境部', '环保部', 'ENVIRONMENT'], person: 'Susi', std: '环境部', prefix: 'ENVIRONMENT', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 220 },
    { keys: ['仓储物流部', '仓储物流', '仓储部', '物流部', '物流', '仓储'], person: '郑发友', std: '仓储物流部', prefix: '', noPrefix: true, project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 230 },
    { keys: ['诊所', '医务室', '卫生所', '医疗', 'KLINIK'], person: 'Sugianto', std: '诊所', prefix: 'KLINIK', project: 'HF999999999NT9999', line: '镍铁冶炼共用', subject: '510129', rank: 240 },
    { keys: ['中方食堂', '食堂', 'HJF KITCHEN', 'KITCHEN'], person: '阳国友', std: '中方食堂', prefix: 'HJF KITCHEN', project: 'HF99999999999SSRS', line: '无生产线', subject: '660224', rank: 250 },
    { keys: ['生产部', '生产部公共', 'PRODUKSI'], person: 'Dandy', std: '生产部', prefix: 'PRODUKSI', project: 'HF99999999999SSRS', line: '无生产线', subject: '660224', rank: 260 },
    { keys: ['中方行政', '现场人事行政', '行政部', 'ADM TKA'], person: '张流', std: '中方行政', prefix: 'ADM TKA', project: 'HF99999999999SSRS', line: '无生产线', subject: '660224', rank: 270 },
    { keys: ['印方后勤服务', '后勤服务部', '后勤服务', 'GA SERVICE TKI'], person: 'Tiwin', std: '印方后勤服务', prefix: 'GA SERVICE TKI', project: 'HF99999999999SSRS', line: '无生产线', subject: '660224', rank: 280 },
    { keys: ['印方后勤维修', '后勤维修部', '后勤维修', 'GA MTC TKI'], person: 'Stevaldo', std: '印方后勤维修', prefix: 'GA MTC TKI', project: 'HF99999999999SSRS', line: '无生产线', subject: '660224', rank: 290 },
    { keys: ['后勤运输', '后勤运输部', '运输部', 'GA Transport'], person: 'Nurlina', std: '后勤运输', prefix: 'GA Transport', project: 'HF99999999999SSRS', line: '无生产线', subject: '660224', rank: 300 },
    { keys: ['印方人事', 'HR TKI', '人事部', '人事'], person: 'Ryan', std: '印方人事', prefix: 'HR TKI', project: 'HF99999999999SSRS', line: '无生产线', subject: '660224', rank: 310 },
    { keys: ['IT部门', '信息部', '信息管理', 'IT'], person: '', std: 'IT', prefix: 'IT', project: 'HF99999999999SSIG', line: '无生产线', subject: '660224', rank: 320 }
  ];

  function matchHjfDeptPreset(label) {
    const s = U.cleanStr(label);
    if (!s) return null;
    const up = s.toUpperCase();
    // 优先匹配更具体的关键字（如「后勤运输」优先于「后勤」、「电炉一车间」优先于「电炉」）
    let best = null;
    let bestLen = 0;
    for (const d of HJF_DEPT_PRESETS) {
      for (const k of d.keys) {
        const ku = k.toUpperCase();
        if (up.includes(ku) && ku.length > bestLen) {
          best = d;
          bestLen = ku.length;
        }
      }
    }
    return best;
  }

  function normDeptKey(s) {
    return U.cleanStr(s)
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/(?:公共|车间|部门|中心|科|部)$/g, '')
      .replace(/[\s\-_]+/g, '')
      .toUpperCase();
  }

  /** 缓存未命中领料人时，默认写入车间英文前缀（HJF 与 OST 车间一致，唯独 OST 安环为 HSE (SAFETY)） */
  function getWorkshopEnglishDefault(label, co = 'HJF') {
    const s = U.cleanStr(label);
    if (!s) return '';
    if (co === 'OST' && /安环|安全部|安全科|HSE|SAFETY/i.test(s)) {
      return 'HSE (SAFETY) ';
    }
    const preset = matchHjfDeptPreset(s);
    if (preset) return preset.noPrefix ? '' : (preset.prefix ? `${preset.prefix} ` : '');
    const extraRules = [
      [/电炉[三3]/i, 'FURNACE 3 '],
      [/电炉[四4]/i, 'FURNACE 4 '],
      [/电炉[五5]/i, 'FURNACE 5 '],
      [/回转窑[三3]/i, 'ROTARY KILN 3 '],
      [/回转窑[四4]/i, 'ROTARY KILN 4 '],
      [/煤气站[三3]/i, 'GAS STATION 3 '],
      [/原料[三3]/i, 'RAW MATERIAL 3 '],
      [/财务/i, 'FINANCE '],
      [/采购/i, 'PROCUREMENT '],
      [/精益/i, 'LEAN ']
    ];
    for (const [re, en] of extraRules) {
      if (re.test(s)) return en;
    }
    return '';
  }

  /** 为领料人补齐车间英文前缀（仓储物流部按规则保留纯中文姓名，不加英文前缀） */
  function formatPersonWithWorkshopEn(label, rawPerson, co = 'HJF') {
    const p = U.cleanStr(rawPerson);
    const isWarehouseDept = /仓储|物流/.test(label) || /^(?:郑发友|周磊|苏效军|亓文星|韩延伟)$/.test(p);
    if (isWarehouseDept) return p;
    const enPrefix = getWorkshopEnglishDefault(label, co);
    if (!p) return enPrefix;
    const enTrim = enPrefix.trim();
    if (enTrim && p.toUpperCase().startsWith(enTrim.toUpperCase())) return p;
    return enPrefix ? `${enPrefix}${p}` : p;
  }

  function readIdbKvKeys(dbName, keys) {
    return new Promise(resolve => {
      if (typeof indexedDB === 'undefined') return resolve({});
      try {
        const req = indexedDB.open(dbName, 1);
        req.onupgradeneeded = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('kv')) db.createObjectStore('kv');
        };
        req.onerror = () => resolve({});
        req.onsuccess = () => {
          const db = req.result;
          if (!db.objectStoreNames.contains('kv')) {
            try { db.close(); } catch (_) {}
            return resolve({});
          }
          const out = {};
          let done = 0;
          try {
            const tx = db.transaction('kv', 'readonly');
            const store = tx.objectStore('kv');
            keys.forEach(k => {
              const g = store.get(k);
              g.onsuccess = () => {
                out[k] = g.result;
                if (++done === keys.length) {
                  try { db.close(); } catch (_) {}
                  resolve(out);
                }
              };
              g.onerror = () => {
                if (++done === keys.length) {
                  try { db.close(); } catch (_) {}
                  resolve(out);
                }
              };
            });
          } catch (_) {
            try { db.close(); } catch (__) {}
            resolve({});
          }
        };
      } catch (_) {
        resolve({});
      }
    });
  }

  function indexPersonMaps(raw) {
    const map = {};
    let cnt = 0;
    const put = (dept, person) => {
      const d = U.cleanStr(dept);
      const p = U.cleanStr(person);
      if (!d || !p) return;
      map[d] = p;
      const nk = normDeptKey(d);
      if (nk && !map[nk]) map[nk] = p;
      cnt++;
    };
    if (!raw) return { map, cnt };
    if (Array.isArray(raw)) {
      raw.forEach(item => {
        if (!item) return;
        if (Array.isArray(item) && item.length >= 2) {
          put(item[0], item[1]);
        } else if (typeof item === 'object') {
          const dept = item.dept || item.workshop || item.department || item.key || item.k || '';
          const person = item.person || item.receiver || item.defaultPerson || item.name || item.val || item.v || '';
          put(dept, person);
        }
      });
    } else if (typeof raw === 'object') {
      Object.entries(raw).forEach(([k, v]) => {
        if (typeof v === 'string') {
          put(k, v);
        } else if (v && typeof v === 'object') {
          const person = v.person || v.receiver || v.defaultPerson || v.name || v.value || '';
          if (person) put(k, person);
        }
      });
    }
    return { map, cnt };
  }

  function buildStockCodeMap(items) {
    // 优先级：1) 非[停用] 2) 名称完全匹配 3) 正库存 4) 通用仓/现存量更高；同时累计每个编码总现存量
    const best = {}; // cat -> { code, wh, loc, qty, score }
    const stockByCode = {}; // code -> totalQty
    const consider = (rawCode, rawName, rawQty, rawWh, rawLoc) => {
      const code = U.cleanStr(rawCode);
      const name = U.cleanStr(rawName);
      if (!code) return;
      const qtyNum = Number(rawQty) || 0;
      if (qtyNum > 0) {
        stockByCode[code] = roundQty((stockByCode[code] || 0) + qtyNum);
      } else if (stockByCode[code] === undefined) {
        stockByCode[code] = 0;
      }
      if (!name) return;
      const cat = normalizePpeCategory(name);
      if (!cat) return;
      const isDisabled = /停用/.test(name);
      const cleanName = name.replace(/[\[【(（]\s*停用\s*[\]】)）]/g, '').trim();
      const exact = cleanName === cat;
      const wh = U.cleanStr(rawWh);
      const loc = U.cleanStr(rawLoc);
      const isGeneralWh = /通用仓/.test(wh);
      const score = (isDisabled ? 0 : 10000) + (exact ? 1000 : 0) + (qtyNum > 0 ? 200 : 0) + (isGeneralWh ? 50 : 0) + Math.min(49, Math.max(0, qtyNum) * 0.001);
      if (!best[cat] || score > best[cat].score) {
        best[cat] = { code, wh, loc, qty: qtyNum, score };
      }
    };
    (items || []).forEach(it => {
      if (!it || typeof it !== 'object') return;
      consider(
        it.code || it.matCode || it.materialCode,
        it.name || it.matName || it.materialName,
        it.baseQty ?? it.qty ?? it.stock ?? 0,
        it.wh || it.warehouse || it.whName || '',
        it.loc || it.locCode || it.bin || ''
      );
    });
    const codeByCat = {};
    const stockByCat = {};
    Object.entries(best).forEach(([cat, rec]) => {
      codeByCat[cat] = rec.code;
      stockByCat[cat] = {
        code: rec.code,
        wh: rec.wh,
        loc: rec.loc,
        qty: stockByCode[rec.code] ?? rec.qty
      };
    });
    return { codeByCat, stockByCat, stockByCode };
  }

  async function refreshExternalCaches(silent = true) {
    try {
      const hjfKv = await readIdbKvKeys('HJF_Ledger_DB_v292', [
        'hjf_custom_person_maps_v292',
        'hjf_stock_base_v1',
        'hjf_off_stock_total_v1'
      ]);
      let personRaw = hjfKv.hjf_custom_person_maps_v292;
      let hjfStockBase = Array.isArray(hjfKv.hjf_stock_base_v1) ? hjfKv.hjf_stock_base_v1 : [];
      let hjfOffStock = Array.isArray(hjfKv.hjf_off_stock_total_v1) ? hjfKv.hjf_off_stock_total_v1 : [];

      if ((!personRaw || (typeof personRaw === 'object' && Object.keys(personRaw).length === 0)) && hjfStockBase.length === 0) {
        try {
          if (WB.Store && typeof WB.Store.checkD1Available === 'function' && await WB.Store.checkD1Available()) {
            const r = await fetch('/api/data/hjf_ledger_db', { credentials: 'same-origin' });
            if (r.ok) {
              const j = await r.json();
              if (j && j.ok && j.exists && j.data) {
                if (!personRaw && j.data.customPersonMaps) personRaw = j.data.customPersonMaps;
                if (!personRaw && j.data.hjf_custom_person_maps_v292) personRaw = j.data.hjf_custom_person_maps_v292;
                if (!hjfStockBase.length && Array.isArray(j.data.hjfStockBase)) hjfStockBase = j.data.hjfStockBase;
                if (!hjfOffStock.length && Array.isArray(j.data.offStockItems)) hjfOffStock = j.data.offStockItems;
              }
            }
          }
        } catch (_) {}
      }

      const pm = indexPersonMaps(personRaw);
      extCache.hjfPersonMap = pm.map;
      extCache.hjfPersonCount = pm.cnt;

      const hjfRes = buildStockCodeMap([...hjfStockBase, ...hjfOffStock]);
      extCache.hjfCodeByCat = hjfRes.codeByCat;
      extCache.hjfStockByCat = hjfRes.stockByCat;
      extCache.hjfStockByCode = hjfRes.stockByCode;
      extCache.hjfCodeCount = Object.keys(hjfRes.codeByCat).length;

      // OST 现存量缓存：优先读内存实时 window.__wbOstStockMap，回退读 WB.Store('mod_ost')
      const ostItems = [];
      const ostHitsByCode = {};
      const pushOstHit = (codeKey, rec) => {
        if (!rec) return;
        const c = U.formatCode ? U.formatCode(rec.code || codeKey || '') : U.cleanStr(rec.code || codeKey || '');
        if (!c) return;
        const hit = {
          code: c,
          name: U.cleanStr(rec.name || ''),
          spec: U.cleanStr(rec.spec || ''),
          qty: Number(rec.qty ?? 0) || 0,
          wh: U.cleanStr(rec.wh || rec.warehouse || ''),
          loc: U.cleanStr(rec.loc || rec.locCode || ''),
          locName: U.cleanStr(rec.locName || ''),
          catCode: U.cleanStr(rec.catCode || ''),
          catName: U.cleanStr(rec.catName || '')
        };
        ostItems.push(hit);
        if (!ostHitsByCode[c]) ostHitsByCode[c] = [];
        ostHitsByCode[c].push(hit);
      };
      try {
        const liveMap = (typeof window !== 'undefined' && window.__wbOstStockMap instanceof Map && window.__wbOstStockMap.size > 0)
          ? window.__wbOstStockMap : null;
        if (liveMap) {
          liveMap.forEach((arr, codeKey) => {
            (arr || []).forEach(rec => pushOstHit(codeKey, rec));
          });
        } else {
          const mOst = await WB.Store.load('mod_ost');
          if (mOst && Array.isArray(mOst.stockEntries)) {
            mOst.stockEntries.forEach(([codeKey, arr]) => {
              (arr || []).forEach(rec => pushOstHit(codeKey, rec));
            });
          }
        }
      } catch (_) {}
      const ostRes = buildStockCodeMap(ostItems);
      extCache.ostCodeByCat = ostRes.codeByCat;
      extCache.ostStockByCat = ostRes.stockByCat;
      extCache.ostStockByCode = ostRes.stockByCode;
      extCache.ostHitsByCode = ostHitsByCode;
      extCache.ostCodeCount = Object.keys(ostHitsByCode).length || Object.keys(ostRes.codeByCat).length;

      // OST 领料人缓存（独立于 HJF，与 OST 面板「👥 领料人维护」实时共用）
      let ostPersonList = [];
      try {
        if (WB.OstDeptPersons && typeof WB.OstDeptPersons.load === 'function') {
          ostPersonList = await WB.OstDeptPersons.load(true);
        } else {
          const rawLs = localStorage.getItem('wb_ost_dept_persons_v1');
          const arrLs = rawLs ? JSON.parse(rawLs) : [];
          if (Array.isArray(arrLs)) ostPersonList = arrLs;
          const savedD1 = WB.Store && typeof WB.Store.load === 'function' ? await WB.Store.load('ost_dept_persons_v1') : null;
          if (savedD1 && Array.isArray(savedD1.items) && savedD1.items.length) {
            ostPersonList = savedD1.items;
          }
        }
      } catch (_) {}
      const ostPm = indexPersonMaps((ostPersonList || []).map(m => ({ dept: m.std || m.dept, person: m.person })));
      extCache.ostPersonMap = ostPm.map;
      extCache.ostPersonCount = (ostPersonList || []).length;

      // OST(新) 14列 HJF模板现存量与领料人缓存（独立读取 OST_Ledger_DB_v1，不与旧 OST 或 HJF 混淆）
      let ostVnPersonRaw = null;
      let ostVnStockBase = [];
      let ostVnOffStock = [];
      try {
        const ostVnKv = await readIdbKvKeys('OST_Ledger_DB_v1', [
          'ost_vnext_custom_person_maps_v1',
          'ost_vnext_stock_base_v1',
          'ost_vnext_off_stock_total_v1'
        ]);
        ostVnPersonRaw = ostVnKv.ost_vnext_custom_person_maps_v1;
        ostVnStockBase = Array.isArray(ostVnKv.ost_vnext_stock_base_v1) ? ostVnKv.ost_vnext_stock_base_v1 : [];
        ostVnOffStock = Array.isArray(ostVnKv.ost_vnext_off_stock_total_v1) ? ostVnKv.ost_vnext_off_stock_total_v1 : [];
        if ((!ostVnPersonRaw || (typeof ostVnPersonRaw === 'object' && Object.keys(ostVnPersonRaw).length === 0)) && ostVnStockBase.length === 0) {
          if (WB.Store && typeof WB.Store.checkD1Available === 'function' && await WB.Store.checkD1Available()) {
            const r = await fetch('/api/data/ost_vnext_ledger_db', { credentials: 'same-origin' });
            if (r.ok) {
              const j = await r.json();
              if (j && j.ok && j.exists && j.data) {
                if (!ostVnPersonRaw && j.data.customPersonMaps) ostVnPersonRaw = j.data.customPersonMaps;
                if (!ostVnStockBase.length && Array.isArray(j.data.hjfStockBase)) ostVnStockBase = j.data.hjfStockBase;
                if (!ostVnOffStock.length && Array.isArray(j.data.offStockItems)) ostVnOffStock = j.data.offStockItems;
              }
            }
          }
        }
      } catch (_) {}
      const ostVnRes = buildStockCodeMap([...ostVnStockBase, ...ostVnOffStock]);
      extCache.ostVnextCodeByCat = ostVnRes.codeByCat;
      extCache.ostVnextStockByCat = ostVnRes.stockByCat;
      extCache.ostVnextStockByCode = ostVnRes.stockByCode;
      extCache.ostVnextCodeCount = Object.keys(ostVnRes.codeByCat).length;
      const ostVnPm = indexPersonMaps(ostVnPersonRaw);
      extCache.ostVnextPersonMap = { ...extCache.ostPersonMap, ...ostVnPm.map };
      extCache.ostVnextPersonCount = Object.keys(extCache.ostVnextPersonMap).length;

      // KPS 14列现存量与领料人缓存（独立读取 KPS_Ledger_DB_v1 / /api/data/kps_ledger_db）
      let kpsPersonRaw = null;
      let kpsStockBase = [];
      try {
        const kpsKv = await readIdbKvKeys('KPS_Ledger_DB_v1', [
          'kps_custom_person_maps_v1',
          'kps_stock_base_v1'
        ]);
        kpsPersonRaw = kpsKv.kps_custom_person_maps_v1;
        kpsStockBase = Array.isArray(kpsKv.kps_stock_base_v1) ? kpsKv.kps_stock_base_v1 : [];
        if ((!kpsPersonRaw || (typeof kpsPersonRaw === 'object' && Object.keys(kpsPersonRaw).length === 0)) && kpsStockBase.length === 0) {
          if (WB.Store && typeof WB.Store.checkD1Available === 'function' && await WB.Store.checkD1Available()) {
            const r = await fetch('/api/data/kps_ledger_db', { credentials: 'same-origin' });
            if (r.ok) {
              const j = await r.json();
              if (j && j.ok && j.exists && j.data) {
                if (!kpsPersonRaw && j.data.customPersonMaps) kpsPersonRaw = j.data.customPersonMaps;
                if (!kpsStockBase.length && Array.isArray(j.data.hjfStockBase)) kpsStockBase = j.data.hjfStockBase;
              }
            }
          }
        }
      } catch (_) {}
      const kpsRes = buildStockCodeMap(kpsStockBase);
      extCache.kpsCodeByCat = kpsRes.codeByCat;
      extCache.kpsStockByCat = kpsRes.stockByCat;
      extCache.kpsStockByCode = kpsRes.stockByCode;
      extCache.kpsCodeCount = Object.keys(kpsRes.codeByCat).length;
      const kpsPm = indexPersonMaps(kpsPersonRaw);
      extCache.kpsPersonMap = kpsPm.map;
      extCache.kpsPersonCount = Object.keys(extCache.kpsPersonMap).length;
      extCache.loaded = true;

      if (!silent) {
        U.toast(`缓存已刷新：HJF编码 ${extCache.hjfCodeCount} / KPS编码 ${extCache.kpsCodeCount} / OST现存量 ${extCache.ostCodeCount} / OST(新)编码 ${extCache.ostVnextCodeCount}`, 'success');
      }
    } catch (err) {
      if (!silent) U.toast('刷新缓存失败：' + (err && err.message || err), 'warn');
    }
  }

  /** 与 mod_ost.js 1:1 一致的使用位置判定：0803/劳保 -> SC013 | 0804/办公 -> SC015 | 其他 -> SC016 */
  function classifyOstUsagePos(code, name, stockHits) {
    const c = U.formatCode ? U.formatCode(code) : U.cleanStr(code);
    const n = U.cleanStr(name);
    const catCodes = (stockHits || []).map(h => U.cleanStr(h.catCode)).filter(Boolean);
    const catNames = (stockHits || []).map(h => U.cleanStr(h.catName)).filter(Boolean).join(' ');
    if (c.startsWith('0803') || catCodes.some(k => k.startsWith('0803')) || /劳保|防护用品|worker\s*protective/i.test(catNames)) return 'SC013';
    if (c.startsWith('0804') || catCodes.some(k => k.startsWith('0804')) || /办公|office\s*appliances/i.test(catNames)) return 'SC015';
    if (catCodes.length > 0 || /^(?:1001P|100P|05|06|07|0806)/i.test(c)) {
      if (/劳保|防尘面具|防毒面具|安全帽|劳保鞋|安全鞋|焊工手套|电工手套|防尘口罩|过滤棉|手套|口罩|面罩/.test(n)) return 'SC013';
      return 'SC016';
    }
    if (/劳保|防尘面具|防毒面具|口罩|手套|安全帽|安全鞋|护目镜|耳塞|耳罩|安全带|防护服|过滤棉|面罩/.test(n)) return 'SC013';
    if (/打印纸|A4|中性笔|圆珠笔|白板笔|订书|笔记本|文件夹|档案盒|计算器|回形针|墨水|硒鼓|碳粉|便利贴|纸巾|抽纸/.test(n)) return 'SC015';
    return 'SC016';
  }

  /** 若 OST 面板刚刚导入了新的 window.__wbOstStockMap，即时同步进 extCache（严格仅查 OST 现存量） */
  function syncLiveOstStockIfNeeded() {
    const liveMap = (typeof window !== 'undefined' && window.__wbOstStockMap instanceof Map && window.__wbOstStockMap.size > 0)
      ? window.__wbOstStockMap : null;
    if (!liveMap || extCache.ostCodeCount === liveMap.size) return liveMap;
    const ostItems = [];
    const ostHitsByCode = {};
    liveMap.forEach((arr, codeKey) => {
      (arr || []).forEach(rec => {
        if (!rec) return;
        const c = U.formatCode ? U.formatCode(rec.code || codeKey || '') : U.cleanStr(rec.code || codeKey || '');
        if (!c) return;
        const hit = {
          code: c,
          name: U.cleanStr(rec.name || ''),
          spec: U.cleanStr(rec.spec || ''),
          qty: Number(rec.qty ?? 0) || 0,
          wh: U.cleanStr(rec.wh || rec.warehouse || ''),
          loc: U.cleanStr(rec.loc || rec.locCode || ''),
          locName: U.cleanStr(rec.locName || ''),
          catCode: U.cleanStr(rec.catCode || ''),
          catName: U.cleanStr(rec.catName || '')
        };
        ostItems.push(hit);
        if (!ostHitsByCode[c]) ostHitsByCode[c] = [];
        ostHitsByCode[c].push(hit);
      });
    });
    const ostRes = buildStockCodeMap(ostItems);
    extCache.ostCodeByCat = ostRes.codeByCat;
    extCache.ostStockByCat = ostRes.stockByCat;
    extCache.ostStockByCode = ostRes.stockByCode;
    extCache.ostHitsByCode = ostHitsByCode;
    extCache.ostCodeCount = liveMap.size;
    return liveMap;
  }

  /** 实时读取 OST 现存量（优先读内存 window.__wbOstStockMap，严格仅查 OST 现存量，绝不混查 HJF） */
  function resolveOstStockForRow(cat, code) {
    const liveMap = syncLiveOstStockIfNeeded();
    const fmtCode = U.formatCode ? U.formatCode(code) : U.cleanStr(code);
    let allHits = [];
    if (fmtCode) {
      if (liveMap && liveMap.has(fmtCode)) allHits = liveMap.get(fmtCode) || [];
      else if (extCache.ostHitsByCode[fmtCode]) allHits = extCache.ostHitsByCode[fmtCode];
    }
    if (!allHits.length && cat) {
      const catCode = extCache.ostCodeByCat[cat] || '';
      if (catCode) {
        if (liveMap && liveMap.has(catCode)) allHits = liveMap.get(catCode) || [];
        else if (extCache.ostHitsByCode[catCode]) allHits = extCache.ostHitsByCode[catCode];
      }
    }
    const posHits = allHits.filter(h => (Number(h.qty) || 0) > 0);
    const hits = posHits.length ? posHits : allHits;
    const seenPairs = new Set();
    const locCodes = [];
    const locNames = [];
    hits.forEach(h => {
      const lc = U.cleanStr(h.loc || h.locCode);
      const ln = U.cleanStr(h.locName);
      if (!lc && !ln) return;
      const pk = `${lc}||${ln}`;
      if (seenPairs.has(pk)) return;
      seenPairs.add(pk);
      if (lc) locCodes.push(lc);
      if (ln) locNames.push(ln);
    });
    const totalQty = allHits.length ? roundQty(allHits.reduce((s, h) => s + (Number(h.qty) || 0), 0)) : null;
    const wh = (hits[0] && U.cleanStr(hits[0].wh || hits[0].warehouse)) || '';
    const spec = (hits[0] && U.cleanStr(hits[0].spec)) || '';
    const stockWhHint = hits.map(h => U.cleanStr(h.wh || h.warehouse)).filter(Boolean).join(' ');
    return {
      wh,
      spec,
      locCode: locCodes.join(' / '),
      locName: locNames.join(' / '),
      projCat: '00',
      usagePos: classifyOstUsagePos(fmtCode || (hits[0] && hits[0].code) || '', cat, hits),
      stockQty: totalQty,
      stockWhHint,
      resolvedCode: fmtCode || (hits[0] && U.cleanStr(hits[0].code)) || ''
    };
  }

  function resolveCachedPerson(label, co = 'HJF') {
    const clean = U.cleanStr(label);
    if (!clean) return '';
    if (co === 'OST') {
      if (WB.OstDeptPersons && typeof WB.OstDeptPersons.resolveByDept === 'function') {
        const hitList = WB.OstDeptPersons.resolveByDept(clean);
        if (hitList && hitList.length) return hitList[0];
      }
      if (extCache.ostPersonMap[clean]) return extCache.ostPersonMap[clean];
      const nk = normDeptKey(clean);
      if (nk && extCache.ostPersonMap[nk]) return extCache.ostPersonMap[nk];
      return '';
    }
    if (co === 'OST_VN') {
      if (extCache.ostVnextPersonMap[clean]) return extCache.ostVnextPersonMap[clean];
      const nk = normDeptKey(clean);
      if (nk && extCache.ostVnextPersonMap[nk]) return extCache.ostVnextPersonMap[nk];
      if (WB.OstDeptPersons && typeof WB.OstDeptPersons.resolveByDept === 'function') {
        const hitList = WB.OstDeptPersons.resolveByDept(clean);
        if (hitList && hitList.length) return hitList[0];
      }
      return '';
    }
    if (co === 'KPS' || co === 'BJL' || co === 'CKM') {
      if (extCache.kpsPersonMap[clean]) return extCache.kpsPersonMap[clean];
      const nk = normDeptKey(clean);
      if (nk && extCache.kpsPersonMap[nk]) return extCache.kpsPersonMap[nk];
      const kp = matchKpsDeptPreset(clean);
      return (kp && kp.person) || '';
    }
    if (extCache.hjfPersonMap[clean]) return extCache.hjfPersonMap[clean];
    const nk = normDeptKey(clean);
    if (nk && extCache.hjfPersonMap[nk]) return extCache.hjfPersonMap[nk];
    if (nk.length >= 2) {
      const hits = [];
      Object.entries(extCache.hjfPersonMap).forEach(([k, v]) => {
        if (k.length >= 2 && (k.includes(nk) || nk.includes(k))) hits.push(v);
      });
      const uniq = Array.from(new Set(hits));
      if (uniq.length === 1) return uniq[0];
    }
    const preset = matchHjfDeptPreset(clean);
    return (preset && preset.person) || '';
  }

  function resolveCachedCode(co, cat) {
    if (co === 'OST') {
      syncLiveOstStockIfNeeded();
      return extCache.ostCodeByCat[cat] || '';
    }
    if (co === 'OST_VN') {
      return extCache.ostVnextCodeByCat[cat] || '';
    }
    if (co === 'KPS' || co === 'BJL' || co === 'CKM') {
      return extCache.kpsCodeByCat[cat] || extCache.hjfCodeByCat[cat] || '';
    }
    return extCache.hjfCodeByCat[cat] || '';
  }

  function resolveCachedStockInfo(co, cat, code) {
    if (co === 'OST') {
      const ostInfo = resolveOstStockForRow(cat, code);
      return {
        wh: ostInfo.wh,
        loc: ostInfo.locCode,
        locName: ostInfo.locName,
        spec: ostInfo.spec,
        projCat: ostInfo.projCat,
        usagePos: ostInfo.usagePos,
        stockWhHint: ostInfo.stockWhHint,
        stockQty: ostInfo.stockQty
      };
    }
    const isOstVn = co === 'OST_VN';
    const isDeskB = (co === 'KPS' || co === 'BJL' || co === 'CKM');
    const stockByCode = isDeskB ? extCache.kpsStockByCode : (isOstVn ? extCache.ostVnextStockByCode : extCache.hjfStockByCode);
    const stockByCat = isDeskB ? extCache.kpsStockByCat : (isOstVn ? extCache.ostVnextStockByCat : extCache.hjfStockByCat);
    const catRec = stockByCat[cat] || null;
    const hasCodeStock = Boolean(code && Object.prototype.hasOwnProperty.call(stockByCode, code));
    return {
      wh: (catRec && catRec.wh) || '',
      loc: (catRec && catRec.loc) || '',
      locName: '',
      spec: '',
      projCat: '',
      usagePos: '',
      stockWhHint: '',
      stockQty: hasCodeStock ? stockByCode[code] : (catRec ? catRec.qty : null)
    };
  }

  function syncWorkshopFilter() {
    const validNames = new Set(state.workshops.map(w => w.fileName));
    const uniq = [];
    const seen = new Set();
    (state.selectedWorkshops || []).forEach(fn => {
      if (validNames.has(fn) && !seen.has(fn)) {
        seen.add(fn);
        uniq.push(fn);
      }
    });
    state.selectedWorkshops = uniq;
    if (uniq.length === 0) state.workshopFilter = 'ALL';
    else if (uniq.length === 1) state.workshopFilter = uniq[0];
        else state.workshopFilter = 'MULTI';
  }

  function roundQty(n) {
    return Math.round((Number(n) || 0) * 1000) / 1000;
  }

  function makePersonDeductKey(fileName, idRaw, name) {
    return `${fileName || ''}||${normId(idRaw)}||${U.cleanStr(name)}`;
  }

  function normDeductName(name) {
    return U.cleanStr(name).replace(/\s+/g, ' ').trim().toUpperCase();
  }

  function normDeductLatinCompact(name) {
    return U.cleanStr(name).replace(/[\u4e00-\u9fa5\s.\-_()（）,，/\\]+/g, '').toUpperCase();
  }

  /* ==================== 本地 IndexedDB 花名册持久化 ==================== */
  function openRosterDb() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('no indexedDB'));
      const req = indexedDB.open(ROSTER_IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('kv')) req.result.createObjectStore('kv');
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  function recountCnRosters(byId, byName) {
    const seen = new Set();
    let hjfCnt = 0, ostCnt = 0, kpsCnt = 0, bjlCnt = 0, ckmCnt = 0, otherCnt = 0;
    const countRec = (rec) => {
      if (!rec) return;
      const co = String(rec.company || '未知').toUpperCase();
      const pk = `${co}|${rec.id || rec.name || ''}`;
      if (seen.has(pk)) return;
      seen.add(pk);
      if (co === 'HJF') hjfCnt++;
      else if (co === 'OST') ostCnt++;
      else if (co === 'KPS') kpsCnt++;
      else if (co === 'BJL') bjlCnt++;
      else if (co === 'CKM') ckmCnt++;
      else otherCnt++;
    };
    Object.values(byId || {}).forEach(countRec);
    Object.values(byName || {}).forEach(arr => {
      if (Array.isArray(arr)) arr.forEach(countRec);
    });
    return { hjfCnt, ostCnt, kpsCnt, bjlCnt, ckmCnt, otherCnt, total: hjfCnt + ostCnt + kpsCnt + bjlCnt + ckmCnt + otherCnt };
  }

  function recountIdRosters(byNik) {
    const seen = new Set();
    let hjfCnt = 0, ostCnt = 0, kpsCnt = 0, bjlCnt = 0, ckmCnt = 0, otherCnt = 0;
    Object.values(byNik || {}).forEach(rec => {
      if (!rec) return;
      const co = String(rec.company || 'HJF').toUpperCase();
      const pk = `${co}|${rec.nik || rec.name || ''}`;
      if (seen.has(pk)) return;
      seen.add(pk);
      if (co === 'HJF') hjfCnt++;
      else if (co === 'OST') ostCnt++;
      else if (co === 'KPS') kpsCnt++;
      else if (co === 'BJL') bjlCnt++;
      else if (co === 'CKM') ckmCnt++;
      else otherCnt++;
    });
    return { hjfCnt, ostCnt, kpsCnt, bjlCnt, ckmCnt, otherCnt, total: hjfCnt + ostCnt + kpsCnt + bjlCnt + ckmCnt + otherCnt };
  }

  async function saveLocalRosters() {
    try {
      const db = await openRosterDb();
      await new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readwrite');
        tx.objectStore('kv').put({
          cnById: state.cnById,
          cnByName: state.cnByName,
          cnRosterCount: state.cnRosterCount,
          cnRosterFileName: state.cnRosterFileName,
          cnRosterHjfCount: state.cnRosterHjfCount,
          cnRosterOstCount: state.cnRosterOstCount,
          cnRosterKpsCount: state.cnRosterKpsCount,
          cnRosterBjlCount: state.cnRosterBjlCount,
          cnRosterCkmCount: state.cnRosterCkmCount,
          cnRosterOtherCount: state.cnRosterOtherCount,
          idByNik: state.idByNik,
          idRosterCount: state.idRosterCount,
          idRosterHjfCount: state.idRosterHjfCount,
          idRosterOstCount: state.idRosterOstCount,
          idRosterKpsCount: state.idRosterKpsCount,
          idRosterBjlCount: state.idRosterBjlCount,
          idRosterCkmCount: state.idRosterCkmCount,
          idRosterOtherCount: state.idRosterOtherCount,
          idRosterFileName: state.idRosterFileName,
          idResignByNik: state.idResignByNik,
          idResignByName: state.idResignByName,
          idResignCount: state.idResignCount,
          idResignFileName: state.idResignFileName
        }, ROSTER_IDB_KEY);
        tx.oncomplete = resolve;
        tx.onerror = () => reject(tx.error);
      });
    } catch { /* ignore */ }
  }

  async function loadLocalRosters() {
    try {
      const db = await openRosterDb();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction('kv', 'readonly');
        const req = tx.objectStore('kv').get(ROSTER_IDB_KEY);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch { return null; }
  }

  function persistState() {
    syncWorkshopFilter();
    WB.Store.save('mod_laobao', {
      schemaVer: SCHEMA_VER,
      viewMode: state.viewMode,
      cnRosterHjfCount: state.cnRosterHjfCount,
      cnRosterOstCount: state.cnRosterOstCount,
      cnRosterKpsCount: state.cnRosterKpsCount,
      cnRosterBjlCount: state.cnRosterBjlCount,
      cnRosterCkmCount: state.cnRosterCkmCount,
      cnRosterOtherCount: state.cnRosterOtherCount,
      cnRosterCount: state.cnRosterCount,
      cnRosterFileName: state.cnRosterFileName,
      idRosterCount: state.idRosterCount,
      idRosterHjfCount: state.idRosterHjfCount,
      idRosterOstCount: state.idRosterOstCount,
      idRosterKpsCount: state.idRosterKpsCount,
      idRosterBjlCount: state.idRosterBjlCount,
      idRosterCkmCount: state.idRosterCkmCount,
      idRosterOtherCount: state.idRosterOtherCount,
      idRosterFileName: state.idRosterFileName,
      idResignCount: state.idResignCount,
      idResignFileName: state.idResignFileName,
      workshops: state.workshops,
      workshopFilter: state.workshopFilter,
      selectedWorkshops: state.selectedWorkshops,
      deductEntries: state.deductEntries,
      deductManualKeys: state.deductManualKeys,
      deductFileName: state.deductFileName,
      outOverrides: ensureOutOverrides()
    });
  }

  async function hydrateState() {
    const saved = await WB.Store.load('mod_laobao');
    // 严格校验 schemaVer，彻底清除旧版本所有错误残留缓存
    if (saved && saved.schemaVer === SCHEMA_VER) {
      state.viewMode = saved.viewMode || 'items';
      state.deductEntries = Array.isArray(saved.deductEntries) ? saved.deductEntries : [];
      state.deductManualKeys = Array.isArray(saved.deductManualKeys) ? saved.deductManualKeys : [];
      state.deductFileName = saved.deductFileName || '';
      state.outOverrides = (saved.outOverrides && typeof saved.outOverrides === 'object')
        ? {
            codeByCat: saved.outOverrides.codeByCat || {},
            personByWs: saved.outOverrides.personByWs || {},
            qtyByKey: saved.outOverrides.qtyByKey || {},
            rowFields: saved.outOverrides.rowFields || {}
          }
        : { codeByCat: {}, personByWs: {}, qtyByKey: {}, rowFields: {} };
      state.workshops = Array.isArray(saved.workshops) ? saved.workshops : [];
      if (Array.isArray(saved.selectedWorkshops)) {
        state.selectedWorkshops = saved.selectedWorkshops;
      } else if (saved.workshopFilter && saved.workshopFilter !== 'ALL' && saved.workshopFilter !== 'MULTI') {
        state.selectedWorkshops = [saved.workshopFilter];
      } else {
        state.selectedWorkshops = [];
      }
      let migrated = false;
      state.workshops.forEach(w => {
        if (migrateWorkshopMaskUnits(w)) {
          migrated = true;
          if (w.sheetsData && typeof w.sheetsData === 'object') applySelectedSheets(w);
        }
      });
      if (migrated) persistState();
      syncWorkshopFilter();
    } else {
      state.workshops = [];
      state.selectedWorkshops = [];
      state.workshopFilter = 'ALL';
      state.deductEntries = [];
      state.deductManualKeys = [];
      state.deductFileName = '';
      state.outOverrides = { codeByCat: {}, personByWs: {}, qtyByKey: {}, rowFields: {} };
      persistState();
    }

    const rosters = await loadLocalRosters();
    if (rosters) {
      state.cnById = rosters.cnById || {};
      state.cnByName = rosters.cnByName || {};
      const hasCnData = Object.keys(state.cnById).length > 0 || Object.keys(state.cnByName).length > 0;
      const cnCnts = hasCnData ? recountCnRosters(state.cnById, state.cnByName) : { hjfCnt: 0, ostCnt: 0, kpsCnt: 0, bjlCnt: 0, ckmCnt: 0, otherCnt: 0, total: 0 };
      state.cnRosterHjfCount = cnCnts.hjfCnt;
      state.cnRosterOstCount = cnCnts.ostCnt;
      state.cnRosterKpsCount = cnCnts.kpsCnt;
      state.cnRosterBjlCount = cnCnts.bjlCnt;
      state.cnRosterCkmCount = cnCnts.ckmCnt;
      state.cnRosterOtherCount = cnCnts.otherCnt;
      state.cnRosterCount = cnCnts.total;
      state.cnRosterFileName = cnCnts.total ? (rosters.cnRosterFileName || '') : '';

      state.idByNik = rosters.idByNik || {};
      const hasIdData = Object.keys(state.idByNik).length > 0;
      const idCnts = hasIdData ? recountIdRosters(state.idByNik) : { hjfCnt: 0, ostCnt: 0, kpsCnt: 0, bjlCnt: 0, ckmCnt: 0, otherCnt: 0, total: 0 };
      state.idRosterHjfCount = idCnts.hjfCnt;
      state.idRosterOstCount = idCnts.ostCnt;
      state.idRosterKpsCount = idCnts.kpsCnt;
      state.idRosterBjlCount = idCnts.bjlCnt;
      state.idRosterCkmCount = idCnts.ckmCnt;
      state.idRosterOtherCount = idCnts.otherCnt;
      state.idRosterCount = idCnts.total;
      state.idRosterFileName = idCnts.total ? (rosters.idRosterFileName || '') : '';

      state.idResignByNik = rosters.idResignByNik || {};
      state.idResignByName = rosters.idResignByName || {};
      state.idResignCount = (Object.keys(state.idResignByNik).length || Object.keys(state.idResignByName).length) ? (rosters.idResignCount || 0) : 0;
      state.idResignFileName = state.idResignCount ? (rosters.idResignFileName || '') : '';
    } else {
      const hasCnData = Object.keys(state.cnById).length > 0 || Object.keys(state.cnByName).length > 0;
      state.cnRosterCount = hasCnData ? state.cnRosterCount : 0;
      if (!state.cnRosterCount) { state.cnRosterHjfCount = 0; state.cnRosterOstCount = 0; state.cnRosterKpsCount = 0; state.cnRosterBjlCount = 0; state.cnRosterCkmCount = 0; state.cnRosterOtherCount = 0; }
      state.idRosterCount = Object.keys(state.idByNik).length ? state.idRosterCount : 0;
      if (!state.idRosterCount) { state.idRosterHjfCount = 0; state.idRosterOstCount = 0; state.idRosterKpsCount = 0; state.idRosterBjlCount = 0; state.idRosterCkmCount = 0; state.idRosterOtherCount = 0; }
      state.idResignCount = (Object.keys(state.idResignByNik).length || Object.keys(state.idResignByName).length) ? state.idResignCount : 0;
    }
  }

  /* ==================== 基础特征判定函数 ==================== */
  function normId(val) {
    return U.cleanStr(val).replace(/[\s\r\n]+/g, '').toUpperCase();
  }

  /** 4 级中/印身份判定：花名册真值 → 无歧义工号前缀 → 智能混写姓名（兼容印方中文绰号前置/无空格/单字母开头）→ 默认中方 */
  function detectIsChinese(name, idRaw) {
    const id = normId(idRaw);
    // 第 1 级：花名册真值最权威
    if (id) {
      if ((state.idByNik && state.idByNik[id]) || (state.idResignByNik && state.idResignByNik[id])) return false;
      if (state.cnById && state.cnById[id]) return true;
    }
    // 第 2 级：无歧义工号前缀
    if (id) {
      if (/^(?:FTHL|THL|HL)\d+/i.test(id) || /^T\d{8,}/i.test(id)) return false;
      if (/^SF\d+/i.test(id) || /^[1-9]\d{7,9}$/.test(id)) return true;
      if (/^F\d{8}$/i.test(id) && /[A-Za-z]{2,}/.test(String(name || ''))) return false;
    }
    // 第 3 级：智能混写姓名识别
    const s = U.cleanStr(name);
    if (!/[\u4e00-\u9fa5]/.test(s)) return false;
    const latinLetters = (s.match(/[A-Za-z]/g) || []).length;
    if (/^[A-Za-z]/.test(s) && latinLetters >= 2) return false;
    const pureCn = extractPureChineseName(s);
    if (latinLetters >= 4 && !(state.cnByName && (state.cnByName[s] || state.cnByName[pureCn]))) {
      const latinPart = s.replace(/[\u4e00-\u9fa5]+/g, ' ').trim();
      const words = latinPart.split(/[\s.]+/).filter(w => w.length >= 2);
      const nonPinyinWords = words.filter(w => {
        const lw = w.toLowerCase();
        if (/v|[bcdfghjklmpqrstwxyz]$/i.test(lw) && !/(?:ng|er)$/i.test(lw)) return true;
        if (/(?:br|pr|tr|dr|cr|fr|gr|bl|pl|cl|fl|gl|st|sp|sk|nd|nt|mp|rd|rt|lt|lm|rs|ry|ly|dy|ny|sy|tj|dj)/i.test(lw)) return true;
        return false;
      });
      if (latinPart.includes('.') || nonPinyinWords.length >= 2 || (words.length >= 1 && nonPinyinWords.length === words.length && words.join('').length >= 5)) {
        return false;
      }
    }
    return true;
  }

  function extractPureChineseName(name) {
    const m = String(name || '').match(/[\u4e00-\u9fa5]+/g);
    return m ? m.join('') : '';
  }

  function isTissueName(text) {
    const s = String(text || '');
    return EXCLUDE_TISSUE.some(k => s.includes(k));
  }

  function detectCompanyFromText(text, fallback = '') {
    const s = String(text || '').toUpperCase();
    if (/OST|OBI\s*SINAR\s*TIMUR|电厂[（(]O/.test(s)) return 'OST';
    if (/HJF|HALMAHERA|电厂[（(]H/.test(s)) return 'HJF';
    if (/KARUNIA\s*PERMAI/.test(s)) return 'KPS';
    const m = s.match(/(?:^|[^A-Z])(KPS|CKM|BJL|HJS|ONC|HPL|DPL)(?:[^A-Z]|$)/);
    if (m) return m[1];
    return fallback;
  }

  /** 判断单元格是否为真实员工工号/ID卡号（自动排除 0500/0800/1001P 物资编码与纯日期） */
  function isEmployeeIdLike(val) {
    const s = normId(val);
    if (!s || s.length < 7 || s.length > 18) return false;
    if (/^(?:0[1-9]\d{6,10}|1001P\d+|100P\d+)$/i.test(s)) return false;
    const compact = s.replace(/-/g, '');
    if (/^[A-Z]{1,5}\d{5,13}$/.test(compact)) return true;
    // 兼容中方纯数字工号（如 211203001 / 230703043 等 8~10 位非 0 开头工号，排除 8 位 YYYYMMDD 日期）
    if (/^[1-9]\d{7,9}$/.test(compact) && !/^20\d{2}(?:0[1-9]|1[0-2])(?:0[1-9]|[12]\d|3[01])$/.test(compact)) {
      return true;
    }
    return false;
  }

  const NON_PERSON_TEXT_RE = /^(?:注|说明|备注|提示|领用人|领料人|制表|审核|审批|签字|日期|部门|车间|公司)[:：\s]|红色为|标红|休假标|名单$|发放标准|领用标准|申报单$|^(?:是|否|yes|no|合计|总计|小计|汇总|人数|统计|综合仓|通用仓|劳保仓|工程物资仓)$/i;

  /** 判断单元格是否像人名（排除纯数字、空值、工号、常见状态/表头/说明词） */
  function isPersonNameLike(val) {
    const s = U.cleanStr(val);
    if (!s || s.length < 2 || s.length > 60) return false;
    if (/^\d+(\.\d+)?$/.test(s)) return false;
    if (isEmployeeIdLike(s)) return false;
    if (META_COL_RE.test(s) || NON_PERSON_TEXT_RE.test(s)) return false;
    return /[\u4e00-\u9fa5A-Za-z]{2,}/.test(s);
  }

  /** 检测单元格红色底纹（识别“红色为休假”，不误判黄/绿/蓝/白） */
  function isRedFillCell(ws, r, c) {
    if (!ws || r < 0 || c < 0 || typeof XLSX === 'undefined' || !XLSX.utils || !XLSX.utils.encode_cell) return false;
    const cell = ws[XLSX.utils.encode_cell({ r, c })];
    if (!cell || !cell.s || cell.s.patternType === 'none') return false;
    const rgbRaw = (cell.s.fgColor && cell.s.fgColor.rgb) || (cell.s.bgColor && cell.s.bgColor.rgb) || '';
    const hex = String(rgbRaw).replace(/^#/, '').toUpperCase();
    const rgb6 = hex.length === 8 ? hex.slice(2) : (hex.length === 6 ? hex : '');
    if (!/^[0-9A-F]{6}$/.test(rgb6)) return false;
    const R = parseInt(rgb6.slice(0, 2), 16);
    const G = parseInt(rgb6.slice(2, 4), 16);
    const B = parseInt(rgb6.slice(4, 6), 16);
    return R >= 170 && G <= 95 && B <= 95 && (R - G) >= 90 && (R - B) >= 90;
  }

  /* ==================== 近似人员（模糊姓名）检索索引 ==================== */
  const COMMON_ID_STOP_TOKENS = new Set(['BIN', 'BINTI', 'MUH', 'MOH', 'MUHAMMAD', 'MOHAMMAD', 'ABDUL', 'ANDI', 'SITI', 'PUTRA', 'PUTRI', 'AGUS', 'AHMAD', 'BUDI', 'DEDI', 'HADI', 'JOKO', 'RIKO', 'YUSUF']);
  let _idIndexRef = null;
  let _idUniqueList = [];
  let _idTokenMap = new Map();

  function extractLatinTokens(name) {
    // 剥离中文字符与标点（如 "EDIKA WAMI艾迪" -> ["EDIKA", "WAMI"]，"AGUSTIAN ALDRIN C." -> ["AGUSTIAN", "ALDRIN"]）
    const latin = String(name || '').replace(/[\u4e00-\u9fa5]+/g, ' ').toUpperCase().replace(/[^A-Z]+/g, ' ').trim();
    if (!latin) return [];
    return latin.split(/\s+/).filter(t => t.length >= 2);
  }

  function editDistance(a, b) {
    if (a === b) return 0;
    const m = a.length, n = b.length;
    if (Math.abs(m - n) > 2) return 99;
    let prev = new Array(n + 1);
    let curr = new Array(n + 1);
    for (let j = 0; j <= n; j++) prev[j] = j;
    for (let i = 1; i <= m; i++) {
      curr[0] = i;
      let minRow = curr[0];
      for (let j = 1; j <= n; j++) {
        const cost = a[i - 1] === b[j - 1] ? 0 : 1;
        curr[j] = Math.min(prev[j] + 1, curr[j - 1] + 1, prev[j - 1] + cost);
        if (curr[j] < minRow) minRow = curr[j];
      }
      if (minRow > 2) return 99;
      [prev, curr] = [curr, prev];
    }
    return prev[n];
  }

  function ensureIdFuzzyIndex() {
    if (_idIndexRef === state.idByNik) return;
    _idIndexRef = state.idByNik;
    const seen = new Set();
    const list = [];
    const tMap = new Map();

    Object.values(state.idByNik || {}).forEach(rec => {
      if (!rec || !rec.nik || seen.has(rec.nik)) return;
      seen.add(rec.nik);
      const tokens = extractLatinTokens(rec.name);
      const entry = { rec, tokens, flat: tokens.join(' ') };
      const idx = list.length;
      list.push(entry);
      tokens.forEach(t => {
        if (t.length < 3) return;
        if (!tMap.has(t)) tMap.set(t, []);
        tMap.get(t).push(idx);
      });
    });
    _idUniqueList = list;
    _idTokenMap = tMap;
  }

  /** 在印方花名册中查找近似姓名（支持简称如 WAMI -> EDIKA WAMI、中印混写如 EDIKA WAMI艾迪、拼写小错如 RIFLDO -> RIFALDO） */
  function findFuzzyIdMatches(name, idRaw) {
    ensureIdFuzzyIndex();
    if (!_idUniqueList.length) return [];
    const qTokens = extractLatinTokens(name).filter(t => t.length >= 3);
    if (!qTokens.length) return [];
    const qFlat = qTokens.join(' ');

    // 1. 优先用倒排索引收集候选（极快）；若倒排无命中且仅 1~3 词，兜底全表做编辑距离检索
    const candIdxSet = new Set();
    qTokens.forEach(t => {
      const arr = _idTokenMap.get(t);
      if (arr) arr.forEach(i => candIdxSet.add(i));
    });

    const pool = candIdxSet.size > 0
      ? Array.from(candIdxSet).map(i => _idUniqueList[i])
      : _idUniqueList;

    const scored = [];
    for (const entry of pool) {
      if (!entry.tokens.length) continue;
      let score = 0;

      if (entry.flat === qFlat) {
        score = 100;
      } else {
        let exactHits = 0;
        let fuzzyHits = 0;
        let rareHit = false;

        for (const qt of qTokens) {
          if (entry.tokens.includes(qt)) {
            exactHits++;
            if (!COMMON_ID_STOP_TOKENS.has(qt) && qt.length >= 4) rareHit = true;
          } else {
            // 允许单字拼写误差（如 RIFLDO vs RIFALDO）或前缀/后缀包含（长度>=4）
            const maxDist = qt.length >= 6 ? 2 : (qt.length >= 4 ? 1 : 0);
            const matchedFuzzy = entry.tokens.some(ct =>
              (ct.length >= 4 && qt.length >= 4 && (ct.includes(qt) || qt.includes(ct))) ||
              (maxDist > 0 && editDistance(qt, ct) <= maxDist)
            );
            if (matchedFuzzy) fuzzyHits++;
          }
        }

        const totalMatched = exactHits + fuzzyHits;
        if (qTokens.length === 1) {
          // 单词简称（如只写 "WAMI" 匹配 "EDIKA WAMI"）：精确命中非高频通用词即可判为近似
          const qt = qTokens[0];
          if (exactHits === 1 && (!COMMON_ID_STOP_TOKENS.has(qt) || entry.tokens.length <= 2)) {
            score = 88;
          } else if (fuzzyHits === 1 && qt.length >= 5) {
            score = 72;
          }
        } else {
          // 多词姓名：至少命中 2 词，或命中 1 个高区分度词且覆盖率 >= 50%
          if (exactHits === qTokens.length) score = 95;
          else if (totalMatched >= 2) score = 78 + exactHits * 5 + fuzzyHits * 2;
          else if (exactHits === 1 && rareHit && qTokens.length === 2) score = 70;
        }
      }

      if (score >= 70) {
        // 若工号也很接近（仅错 1~2 位或前 5 位一致），额外加分置顶
        if (idRaw && entry.rec.nik) {
          if (editDistance(idRaw, entry.rec.nik) <= 2) score += 15;
          else if (idRaw.slice(0, 5) === entry.rec.nik.slice(0, 5)) score += 8;
        }
        scored.push({ rec: entry.rec, score });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 3).map(x => x.rec);
  }

  /** 在中方花名册中查找近似姓名（支持去拼音、包含关系、3字姓名错1字） */
  function findFuzzyCnMatches(name, idRaw) {
    const pureCn = extractPureChineseName(name);
    if (!pureCn || pureCn.length < 2) return [];
    const exact = state.cnByName[name] || state.cnByName[pureCn];
    if (exact && exact.length) return exact.slice(0, 3);

    const scored = [];
    Object.entries(state.cnByName || {}).forEach(([cnName, recs]) => {
      const cPure = extractPureChineseName(cnName);
      if (!cPure || cPure.length < 2) return;
      let score = 0;
      if (cPure.includes(pureCn) || pureCn.includes(cPure)) {
        score = 88;
      } else if (cPure.length === pureCn.length && pureCn.length >= 3) {
        let same = 0;
        for (let i = 0; i < pureCn.length; i++) if (cPure[i] === pureCn[i]) same++;
        if (same >= pureCn.length - 1) score = 78;
      }
      if (score > 0 && recs && recs[0]) {
        if (idRaw && recs[0].id) {
          if (editDistance(idRaw, recs[0].id) <= 2) score += 15;
          else if (idRaw.slice(0, 5) === recs[0].id.slice(0, 5)) score += 8;
        }
        scored.push({ rec: recs[0], score });
      }
    });
    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 3).map(x => x.rec);
  }

  function formatCandidateList(cands) {
    return cands.map(c => {
      const code = c.nik || c.id || '无ID';
      const st = c.leftDate ? `离职:${c.leftDate}` : (c.status || '在职');
      return `${c.name}[${code}|${c.company}|${st}]`;
    }).join('；');
  }

  /** 核对「已命中ID」的人员姓名是否与花名册完全一致：仅完全一致直接通过，拼写错/简称/绰号/张冠李戴均写入问题人员 */
  function checkNameMismatch(workshopName, rosterName, isCn, idRaw) {
    const wClean = U.cleanStr(workshopName);
    const rClean = U.cleanStr(rosterName);
    if (!wClean || !rClean) return null;

    if (isCn) {
      const wCn = extractPureChineseName(wClean);
      const rCn = extractPureChineseName(rClean);
      if (wCn && rCn && wCn === rCn) return null; // 中文姓名完全一致，直接通过
      if (wClean.toUpperCase() === rClean.toUpperCase()) return null;
      // 判断是近似/错字还是完全不同人
      const isApprox = wCn && rCn && (
        wCn.includes(rCn) || rCn.includes(wCn) ||
        (wCn.length === rCn.length && [...wCn].filter((ch, i) => ch === rCn[i]).length >= wCn.length - 1)
      );
      return isApprox
        ? { type: '姓名拼写/近似不符', desc: `ID匹配，但车间填「${wClean}」，花名册原名「${rClean}」` }
        : { type: 'ID与姓名不符', desc: `ID ${idRaw} 在花名册对应「${rClean}」，与车间填「${wClean}」不符` };
    } else {
      // 印方：车间常在英文全名后加中文称呼（如 Ari Agung Santoso阿里 / La Dedin 的顶），剔除中文称呼后若英文全名一致直接通过
      const wTok = extractLatinTokens(wClean);
      const rTok = extractLatinTokens(rClean);
      const wFlat = wTok.join(' ');
      const rFlat = rTok.join(' ');
      if (wFlat && rFlat && wFlat === rFlat) return null; // 英文全名完全一致，直接通过
      const wCompact = wTok.join('');
      const rCompact = rTok.join('');
      if (wCompact && rCompact && wCompact === rCompact) return null;

      // 兼容车间将印方末段姓氏缩写为首字母（如 Muhammad Shony S vs Muhammad Shony Shofiyuddin / Harist Abdurrahman S vs Harist Abdurrahman Sofyan Syauri）
      if (wTok.length >= 2 && rTok.length >= wTok.length) {
        let allPrefixOk = true;
        let fullWordMatches = 0;
        for (let i = 0; i < wTok.length; i++) {
          const wt = wTok[i], rt = rTok[i];
          if (wt === rt) { fullWordMatches++; continue; }
          if (wt.length === 1 && rt.startsWith(wt)) continue;
          allPrefixOk = false;
          break;
        }
        if (allPrefixOk && fullWordMatches >= 2) return null;
      }

      // 判断是简称/绰号/拼写近似还是完全不同人（严格收紧短词编辑距离与子串占比，防张冠李戴误标为近似）
      const isWordApproxMatch = (wt, rt) => {
        if (wt === rt) return true;
        const maxLen = Math.max(wt.length, rt.length);
        const minLen = Math.min(wt.length, rt.length);
        if (minLen < 4) return false;
        if ((rt.includes(wt) || wt.includes(rt)) && minLen >= 5 && (minLen / maxLen) >= 0.7) {
          return true;
        }
        const maxDist = maxLen >= 6 ? 2 : 1;
        const dist = editDistance(wt, rt);
        return dist <= maxDist && (1 - dist / maxLen) >= 0.7;
      };
      let matchedCnt = 0;
      let rareMatch = false;
      for (const wt of wTok) {
        if (rTok.includes(wt)) {
          matchedCnt++;
          if (!COMMON_ID_STOP_TOKENS.has(wt) && wt.length >= 4) rareMatch = true;
        } else if (rTok.some(rt => isWordApproxMatch(wt, rt))) {
          matchedCnt++;
          if (!COMMON_ID_STOP_TOKENS.has(wt) && wt.length >= 4) rareMatch = true;
        }
      }
      const minTokLen = Math.min(wTok.length, rTok.length);
      const isApprox = (matchedCnt >= 2) || (matchedCnt >= 1 && (minTokLen <= 1 || (rareMatch && matchedCnt / minTokLen >= 0.5)));
      return isApprox
        ? { type: '姓名拼写/近似不符', desc: `ID匹配，但车间填「${wClean}」，花名册原名「${rClean}」` }
        : { type: 'ID与姓名不符', desc: `NIK ${idRaw} 在花名册对应「${rClean}」，与车间填「${wClean}」不符` };
    }
  }

  function normResignNameKey(name) {
    return String(name || '').replace(/[\u4e00-\u9fa5]/g, '').replace(/[^A-Za-z0-9]+/g, ' ').trim().toUpperCase();
  }

  function formatIdResignDesc(rec, byNameOnly = false) {
    const parts = [];
    if (byNameOnly && rec.nik) parts.push(`原NIK: ${rec.nik}`);
    if (rec.leftDate) parts.push(`离职日期: ${rec.leftDate}`);
    if (rec.dept) parts.push(rec.dept);
    if (rec.reason) parts.push(rec.reason);
    const detail = parts.length ? `（${parts.join('，')}）` : '';
    return byNameOnly ? `按姓名命中印方离职名单${detail}` : `在印方人员离职名单中${detail}`;
  }

  /* ==================== 中/印双花名册 + 印方离职名单核对 ==================== */
  function auditSinglePerson(p, fileName, expectedCompany) {
    const hasCnRoster = Object.keys(state.cnById).length > 0 || Object.keys(state.cnByName).length > 0;
    const hasIdRoster = Object.keys(state.idByNik).length > 0;
    const hasIdResignRoster = Object.keys(state.idResignByNik).length > 0 || Object.keys(state.idResignByName).length > 0;
    const { seq, dept, name, idRaw, rem } = p;
    const isCn = detectIsChinese(name, idRaw);
    const dispName = U.cleanStr(name) || '(缺姓名)';
    const noteSuffix = p.swappedNote ? `（${p.swappedNote}）` : '';

    let issueType = '';
    let issueDesc = '';

    // 优先核对「印方人员离职名单」：凡在离职名单中的人员（按 NIK 精确命中，或无在职匹配时按印方姓名命中）直接判为「印方已离职」
    if (hasIdResignRoster && idRaw && state.idResignByNik[idRaw]) {
      const rHit = state.idResignByNik[idRaw];
      return [fileName, seq, dept, dispName, idRaw, isCn ? '中方' : '印方', '印方已离职', formatIdResignDesc(rHit, false) + noteSuffix];
    }

    if (!idRaw) {
      if (!isCn && hasIdResignRoster) {
        const nk = normResignNameKey(name);
        const rNameHits = nk ? state.idResignByName[nk] : null;
        if (rNameHits && rNameHits.length) {
          return [fileName, seq, dept, dispName, idRaw, '印方', '印方已离职', formatIdResignDesc(rNameHits[0], true) + noteSuffix];
        }
      }
      const fuzzy = isCn ? findFuzzyCnMatches(name, '') : findFuzzyIdMatches(name, '');
      if (fuzzy.length) {
        issueType = '近似人员(缺ID)';
        issueDesc = `未填ID，疑似花名册：${formatCandidateList(fuzzy)}`;
      } else {
        issueType = '缺失ID卡号';
        issueDesc = rem || '未填写ID卡号/工号';
      }
    } else if (isCn) {
      if (hasCnRoster) {
        const hit = state.cnById[idRaw];
        if (hit) {
          if (hit.leftDate) {
            issueType = '中方已离职';
            issueDesc = `中方花名册已登记离职（离职日期: ${hit.leftDate}，${hit.dept}）`;
          } else if (hit.company !== '未知' && hit.company !== expectedCompany) {
            issueType = `串公司(${hit.company})`;
            issueDesc = `中方花名册归属 ${hit.company}（${hit.dept} / ${hit.workshop}）`;
          } else {
            let nm = null;
            if (!U.cleanStr(name)) { issueType = '缺失姓名'; issueDesc = p.swappedNote || '未识别到姓名或姓名列为空'; }
            else nm = checkNameMismatch(name, hit.name, true, idRaw);
            if (nm) { issueType = nm.type; issueDesc = nm.desc; }
          }
        } else {
          const idFallback = hasIdRoster ? state.idByNik[idRaw] : null;
          if (idFallback) {
            if (idFallback.company !== expectedCompany) {
              issueType = `串公司(${idFallback.company})`;
              issueDesc = `印方花名册归属 ${idFallback.company}（${idFallback.dept || '未知部门'}，状态:${idFallback.status}）`;
            } else if (idFallback.status && !/aktif|active|在职/i.test(idFallback.status)) {
              issueType = `印方非在职(${idFallback.status})`;
              issueDesc = `印方花名册状态为 ${idFallback.status}`;
            } else {
              let nm = null;
              if (!U.cleanStr(name)) { issueType = '缺失姓名'; issueDesc = p.swappedNote || '未识别到姓名或姓名列为空'; }
              else nm = checkNameMismatch(name, idFallback.name, false, idRaw);
              if (nm) { issueType = nm.type; issueDesc = nm.desc; }
            }
          } else {
            const pureCn = extractPureChineseName(name);
            const nameHits = state.cnByName[name] || (pureCn ? state.cnByName[pureCn] : null) || [];
            if (nameHits.length > 0) {
              const isNumericHrNo = /^[1-9]\d{7,9}$/.test(idRaw);
              const matchedCo = nameHits.find(h => !h.leftDate && (h.company === '未知' || h.company === expectedCompany));
              const activeAny = nameHits.find(h => !h.leftDate);
              const first = matchedCo || activeAny || nameHits[0];
              if (first.leftDate) {
                issueType = '中方已离职';
                issueDesc = `按姓名匹配已离职（离职日期: ${first.leftDate}，原ID: ${first.id || '无'}）`;
              } else if (isNumericHrNo && first.id && /^[A-Z]/i.test(first.id)) {
                // 车间填的是 HR 纯数字工号（如 221001060），而花名册存的是 F 开头 ID卡号（如 F0802200834）：按姓名核验归属公司，不误报 ID 不符
                if (first.company !== '未知' && first.company !== expectedCompany) {
                  issueType = `串公司(${first.company})`;
                  issueDesc = `按姓名匹配中方花名册归属 ${first.company}（${first.dept} / ${first.workshop}，ID: ${first.id}）`;
                }
              } else {
                issueType = '中方ID不符';
                issueDesc = `花名册同名人员ID为 ${first.id || '空'}（${first.dept}/${first.workshop}）`;
              }
            } else {
              const fuzzyCn = findFuzzyCnMatches(name, idRaw);
              const fuzzyId = !fuzzyCn.length && hasIdRoster ? findFuzzyIdMatches(name, idRaw) : [];
              const fuzzy = fuzzyCn.length ? fuzzyCn : fuzzyId;
              if (fuzzy.length) {
                issueType = '近似人员';
                issueDesc = `ID未匹配，疑似花名册：${formatCandidateList(fuzzy)}`;
              } else {
                issueType = '中方名单查无此人';
                issueDesc = '在中方人员ID卡信息表中未查到该ID与近似姓名';
              }
            }
          }
        }
      }
    } else {
      if (hasIdRoster) {
        const hit = state.idByNik[idRaw];
        if (hit) {
          if (hit.company !== expectedCompany) {
            issueType = `串公司(${hit.company})`;
            issueDesc = `印方花名册归属 ${hit.company}（${hit.dept || '未知部门'}，状态:${hit.status}）`;
          } else if (hit.status && !/aktif|active|在职/i.test(hit.status)) {
            issueType = `印方非在职(${hit.status})`;
            issueDesc = `印方花名册状态为 ${hit.status}`;
          } else {
            let nm = null;
            if (!U.cleanStr(name)) { issueType = '缺失姓名'; issueDesc = p.swappedNote || '未识别到姓名或姓名列为空'; }
            else nm = checkNameMismatch(name, hit.name, false, idRaw);
            if (nm) { issueType = nm.type; issueDesc = nm.desc; }
          }
        } else if (hasCnRoster && state.cnById[idRaw]) {
          // 拼音填写的中方员工（如 Yang Guo You / F1102201725）：通过中方花名册 ID 精准命中
          const cnHit = state.cnById[idRaw];
          if (cnHit.leftDate) {
            issueType = '中方已离职';
            issueDesc = `中方花名册已登记离职（离职日期: ${cnHit.leftDate}，${cnHit.dept}）`;
          } else if (cnHit.company !== '未知' && cnHit.company !== expectedCompany) {
            issueType = `串公司(${cnHit.company})`;
            issueDesc = `中方花名册归属 ${cnHit.company}（${cnHit.dept} / ${cnHit.workshop}）`;
          }
        } else {
          // 未在在职名单命中时，再按印方姓名核查是否已在离职名单
          const nk = hasIdResignRoster ? normResignNameKey(name) : '';
          const rNameHits = nk ? state.idResignByName[nk] : null;
          if (rNameHits && rNameHits.length) {
            issueType = '印方已离职';
            issueDesc = formatIdResignDesc(rNameHits[0], true);
          } else {
            const fuzzy = findFuzzyIdMatches(name, idRaw);
            if (fuzzy.length) {
              issueType = '近似人员';
              issueDesc = `NIK未匹配，疑似花名册：${formatCandidateList(fuzzy)}`;
            } else {
              issueType = '印方名单查无此ID';
              issueDesc = '在 MP HJF / MP OST 中均未匹配到该 NIK 或近似姓名（可能离职/工号错误）';
            }
          }
        }
      } else if (hasCnRoster && state.cnById[idRaw]) {
        const cnHit = state.cnById[idRaw];
        if (cnHit.leftDate) {
          issueType = '中方已离职';
          issueDesc = `中方花名册已登记离职（离职日期: ${cnHit.leftDate}，${cnHit.dept}）`;
        } else if (cnHit.company !== '未知' && cnHit.company !== expectedCompany) {
          issueType = `串公司(${cnHit.company})`;
          issueDesc = `中方花名册归属 ${cnHit.company}（${cnHit.dept} / ${cnHit.workshop}）`;
        }
      } else if (hasIdResignRoster) {
        // 即使未导入在职花名册，也可单独按印方离职名单筛出离职人员
        const nk = normResignNameKey(name);
        const rNameHits = nk ? state.idResignByName[nk] : null;
        if (rNameHits && rNameHits.length) {
          issueType = '印方已离职';
          issueDesc = formatIdResignDesc(rNameHits[0], true);
        }
      }
    }

    if (!issueType) return null;
    const finalDesc = (p.swappedNote && issueDesc !== p.swappedNote) ? `${issueDesc}（${p.swappedNote}）` : issueDesc;
    return [fileName, seq, dept, dispName, idRaw, isCn ? '中方' : '印方', issueType, finalDesc];
  }

  function reAuditAllWorkshops() {
    let totalIssues = 0;
    state.workshops.forEach(w => {
      if (w.sheetsData && typeof w.sheetsData === 'object') {
        Object.values(w.sheetsData).forEach(part => {
          if (!part || !Array.isArray(part.people)) return;
          const pIssues = [];
          part.people.forEach(p => {
            const row = auditSinglePerson(p, w.fileName, w.expectedCompany);
            if (row) pIssues.push(row);
          });
          part.issues = pIssues;
        });
        applySelectedSheets(w);
        totalIssues += (w.issues || []).length;
        return;
      }
      if (!Array.isArray(w.people)) return;
      const issues = [];
      w.people.forEach(p => {
        const row = auditSinglePerson(p, w.fileName, w.expectedCompany);
        if (row) issues.push(row);
      });
      w.issues = issues;
      totalIssues += issues.length;
    });
    return totalIssues;
  }

  async function loadCnRosterFile(file, forcedCompany = '') {
    const parsed = await U.readSpreadsheet(file);
    const newById = {};
    const newByName = {};
    const loadedCompanies = new Set();
    let newCount = 0;

    parsed.sheetNames.forEach(sn => {
      const aoa = parsed.sheets[sn] || [];
      if (aoa.length < 2) return;
      let hdrIdx = -1;
      for (let i = 0; i < Math.min(10, aoa.length); i++) {
        const line = aoa[i].map(v => U.cleanStr(v)).join(' ');
        if (/姓名/.test(line) && /ID卡号|工号|离职|部门|车间/i.test(line)) { hdrIdx = i; break; }
      }
      if (hdrIdx < 0) return;
      const h = aoa[hdrIdx].map(v => U.cleanStr(v));
      const iName = h.findIndex(x => /姓名/.test(x));
      const iCo = h.findIndex(x => /公司|company|perusahaan|^pt$/i.test(x));
      const iDept = h.findIndex(x => /^部门|所属部门/.test(x));
      const iWs = h.findIndex(x => /车间/.test(x));
      const iRole = h.findIndex(x => /岗位/.test(x));
      const iId = h.findIndex(x => /ID卡号|工号|^ID$/i.test(x));
      const iLeft = h.findIndex(x => /离职/.test(x));

      for (let i = hdrIdx + 1; i < aoa.length; i++) {
        const r = aoa[i];
        const name = iName >= 0 ? U.cleanStr(r[iName]) : '';
        const id = iId >= 0 ? normId(r[iId]) : '';
        if (!name && !id) continue;
        const coText = iCo >= 0 ? U.cleanStr(r[iCo]) : '';
        const dept = iDept >= 0 ? U.cleanStr(r[iDept]) : '';
        const workshop = iWs >= 0 ? U.cleanStr(r[iWs]) : '';
        const role = iRole >= 0 ? U.cleanStr(r[iRole]) : '';
        const leftDate = iLeft >= 0 ? U.cleanStr(r[iLeft]) : '';
        const detectedCo = detectCompanyFromText(`${coText} ${dept} ${workshop}`, '');
        const company = detectedCo || forcedCompany || '未知';
        const rec = { company, name, dept, workshop, role, id, leftDate };
        if (id) newById[id] = rec;
        if (name) {
          if (!newByName[name]) newByName[name] = [];
          newByName[name].push(rec);
        }
        loadedCompanies.add(company);
        newCount++;
      }
    });

    if (newCount === 0) throw new Error('未在中方名单中识别到【姓名 / ID卡号】列');

    const mergedById = {};
    Object.entries(state.cnById || {}).forEach(([k, rec]) => {
      if (rec && !loadedCompanies.has(rec.company)) mergedById[k] = rec;
    });
    Object.entries(newById).forEach(([k, rec]) => {
      mergedById[k] = rec;
    });

    const mergedByName = {};
    Object.entries(state.cnByName || {}).forEach(([nameKey, recs]) => {
      const kept = (recs || []).filter(rec => rec && !loadedCompanies.has(rec.company));
      if (kept.length) mergedByName[nameKey] = kept;
    });
    Object.entries(newByName).forEach(([nameKey, recs]) => {
      if (!mergedByName[nameKey]) mergedByName[nameKey] = [];
      mergedByName[nameKey].push(...recs);
    });

    const cnCnts = recountCnRosters(mergedById, mergedByName);
    state.cnById = mergedById;
    state.cnByName = mergedByName;
    state.cnRosterHjfCount = cnCnts.hjfCnt;
    state.cnRosterOstCount = cnCnts.ostCnt;
    state.cnRosterKpsCount = cnCnts.kpsCnt;
    state.cnRosterBjlCount = cnCnts.bjlCnt;
    state.cnRosterCkmCount = cnCnts.ckmCnt;
    state.cnRosterOtherCount = cnCnts.otherCnt;
    state.cnRosterCount = cnCnts.total;
    state.cnRosterFileName = file.name;
    const reCnt = state.workshops.length ? reAuditAllWorkshops() : 0;
    await saveLocalRosters();
    persistState();
    const coTag = Array.from(loadedCompanies).join('/') || forcedCompany || '中方';
    const extra = state.workshops.length ? `（已自动重核 ${state.workshops.length} 个车间，检出问题人员 ${reCnt} 人）` : '';
    const cnSummary = [
      cnCnts.hjfCnt ? `HJF ${cnCnts.hjfCnt}` : '',
      cnCnts.ostCnt ? `OST ${cnCnts.ostCnt}` : '',
      cnCnts.kpsCnt ? `KPS ${cnCnts.kpsCnt}` : '',
      cnCnts.bjlCnt ? `BJL ${cnCnts.bjlCnt}` : '',
      cnCnts.ckmCnt ? `CKM ${cnCnts.ckmCnt}` : '',
      cnCnts.otherCnt ? `其他 ${cnCnts.otherCnt}` : ''
    ].filter(Boolean).join(' / ');
    U.toast(`中方名单[${coTag}]载入成功：${cnSummary || '0 人'}（共 ${cnCnts.total} 人）${extra}`, 'success');
  }

  async function loadIdRosterFile(file, forcedCompany = '') {
    const parsed = await U.readSpreadsheet(file);
    const newEntries = {};
    const loadedCompanies = new Set();
    let newRowCnt = 0;

    const fileCompHint = forcedCompany || detectCompanyFromText(file.name, '');

    parsed.sheetNames.forEach(sn => {
      const aoa = parsed.sheets[sn] || [];
      if (aoa.length < 2) return;
      let hdrIdx = -1;
      for (let i = 0; i < Math.min(10, aoa.length); i++) {
        const line = aoa[i].map(v => U.cleanStr(v)).join(' ');
        if (/\bNIK\b/i.test(line) && /Nama|Name|姓名/i.test(line)) { hdrIdx = i; break; }
      }
      if (hdrIdx < 0) return;
      const h = aoa[hdrIdx].map(v => U.cleanStr(v));
      const iNik = h.findIndex(x => /^NIK$/i.test(x));
      const iOldNik = h.findIndex(x => /NIK\s*Sebelumnya/i.test(x));
      const iNama = h.findIndex(x => /^Nama$|姓名/i.test(x));
      const iStatus = h.findIndex(x => /^Status\b|Status\s*Bekerja|状态/i.test(x));
      const iComp = h.findIndex(x => /Perusahaan|公司/i.test(x));
      const iDept = h.findIndex(x => /^Department$|部门/i.test(x));

      const defaultComp = detectCompanyFromText(sn, fileCompHint || 'HJF');
      for (let i = hdrIdx + 1; i < aoa.length; i++) {
        const r = aoa[i];
        const nik = iNik >= 0 ? normId(r[iNik]) : '';
        const oldNik = iOldNik >= 0 ? normId(r[iOldNik]) : '';
        const nama = iNama >= 0 ? U.cleanStr(r[iNama]) : '';
        if (!nik && !oldNik) continue;
        const status = iStatus >= 0 ? U.cleanStr(r[iStatus]) : 'Aktif';
        const compRaw = iComp >= 0 ? U.cleanStr(r[iComp]) : '';
        const company = forcedCompany || detectCompanyFromText(compRaw, defaultComp);
        const dept = iDept >= 0 ? U.cleanStr(r[iDept]) : '';
        const rec = { company, name: nama, status, dept, nik: nik || oldNik };
        if (nik) newEntries[nik] = rec;
        if (oldNik && !newEntries[oldNik]) newEntries[oldNik] = rec;
        loadedCompanies.add(company);
        newRowCnt++;
      }
    });

    if (newRowCnt === 0) throw new Error('未在印方名单中识别到【NIK / Nama】列');

    // 按公司合并：导入任一公司印方表时保留其他 4 家公司已有索引
    const mergedByNik = {};
    Object.entries(state.idByNik || {}).forEach(([k, rec]) => {
      if (rec && !loadedCompanies.has(rec.company)) mergedByNik[k] = rec;
    });
    Object.entries(newEntries).forEach(([k, rec]) => {
      mergedByNik[k] = rec;
    });

    const idCnts = recountIdRosters(mergedByNik);
    state.idByNik = mergedByNik;
    state.idRosterHjfCount = idCnts.hjfCnt;
    state.idRosterOstCount = idCnts.ostCnt;
    state.idRosterKpsCount = idCnts.kpsCnt;
    state.idRosterBjlCount = idCnts.bjlCnt;
    state.idRosterCkmCount = idCnts.ckmCnt;
    state.idRosterOtherCount = idCnts.otherCnt;
    state.idRosterCount = idCnts.total;
    state.idRosterFileName = file.name;
    const reCnt = state.workshops.length ? reAuditAllWorkshops() : 0;
    await saveLocalRosters();
    persistState();
    const coTag = Array.from(loadedCompanies).join('/');
    const extra = state.workshops.length ? `（已自动重核 ${state.workshops.length} 个车间，检出问题人员 ${reCnt} 人）` : '';
    const idSummary = [
      idCnts.hjfCnt ? `HJF ${idCnts.hjfCnt}` : '',
      idCnts.ostCnt ? `OST ${idCnts.ostCnt}` : '',
      idCnts.kpsCnt ? `KPS ${idCnts.kpsCnt}` : '',
      idCnts.bjlCnt ? `BJL ${idCnts.bjlCnt}` : '',
      idCnts.ckmCnt ? `CKM ${idCnts.ckmCnt}` : '',
      idCnts.otherCnt ? `其他 ${idCnts.otherCnt}` : ''
    ].filter(Boolean).join(' / ');
    U.toast(`印方名单[${coTag}]载入成功：${idSummary || '0 人'}（共 ${idCnts.total} 人）${extra}`, 'success');
  }

  async function loadIdResignRosterFile(file) {
    const parsed = await U.readSpreadsheet(file);
    const byNik = {};
    const byName = {};
    let count = 0;

    const addRec = (nik, oldNik, nama, dept, company, leftDate, reason) => {
      if (!nik && !oldNik && !nama) return;
      const rec = { nik: nik || oldNik || '', name: nama, dept, company, leftDate, reason };
      if (nik) byNik[nik] = rec;
      if (oldNik && !byNik[oldNik]) byNik[oldNik] = rec;
      const nk = normResignNameKey(nama);
      if (nk) {
        if (!byName[nk]) byName[nk] = [];
        byName[nk].push(rec);
      }
      count++;
    };

    parsed.sheetNames.forEach(sn => {
      const aoa = parsed.sheets[sn] || [];
      if (aoa.length < 2) return;
      let hdrIdx = -1;
      for (let i = 0; i < Math.min(12, aoa.length); i++) {
        const line = (aoa[i] || []).map(v => U.cleanStr(v)).join(' ');
        if (/(?:\bNIK\b|ID卡号|ID号|工号|卡号)/i.test(line) || (/Nama|Name|姓名/i.test(line) && /Dept|Department|部门|Resign|离职|Status|状态|Tanggal|Tgl/i.test(line))) {
          hdrIdx = i;
          break;
        }
      }

      if (hdrIdx >= 0) {
        const h = (aoa[hdrIdx] || []).map(v => U.cleanStr(v));
        const iNik = h.findIndex(x => /^(NIK|ID卡号|ID号|工号|卡号|No\.?\s*ID)$/i.test(x) || /\bNIK\b/i.test(x));
        const iOldNik = h.findIndex(x => /NIK\s*Sebelumnya|旧ID|原工号/i.test(x));
        const iNama = h.findIndex(x => /^(Nama|Name|姓名|印方姓名|员工姓名)$/i.test(x) || /Nama|姓名/i.test(x));
        const iDept = h.findIndex(x => /Department|Dept|Divisi|Bagian|部门|车间/i.test(x));
        const iComp = h.findIndex(x => /Perusahaan|Company|公司/i.test(x));
        const iLeft = h.findIndex(x => /Tgl\s*(?:Resign|Keluar|Out|Non\s*Aktif)|Tanggal\s*(?:Resign|Keluar|Out)|离职日期|离职时间|Resign\s*Date/i.test(x));
        const iReason = h.findIndex(x => /Alasan|Keterangan|Ket|Status|离职原因|原因|备注|状态/i.test(x));

        for (let i = hdrIdx + 1; i < aoa.length; i++) {
          const r = aoa[i] || [];
          const nik = iNik >= 0 ? normId(r[iNik]) : '';
          const oldNik = iOldNik >= 0 ? normId(r[iOldNik]) : '';
          const nama = iNama >= 0 ? U.cleanStr(r[iNama]) : '';
          if (!nik && !oldNik && !nama) continue;
          if (/^(合计|总计|小计|total|jumlah)$/i.test(nama)) continue;
          const dept = iDept >= 0 ? U.cleanStr(r[iDept]) : '';
          const comp = iComp >= 0 ? detectCompanyFromText(U.cleanStr(r[iComp]), '') : '';
          const leftDate = iLeft >= 0 ? U.cleanStr(r[iLeft]) : '';
          const reason = iReason >= 0 ? U.cleanStr(r[iReason]) : '';
          addRec(nik, oldNik, nama, dept, comp, leftDate, reason);
        }
      } else {
        // 无表头或非常规表头兜底：直接按工号特征扫描
        const groups = detectPersonGroupsByData(aoa);
        groups.forEach(g => {
          for (let rIdx = g.firstRow; rIdx < aoa.length; rIdx++) {
            const row = aoa[rIdx] || [];
            if (!isEmployeeIdLike(row[g.iId])) continue;
            const nik = normId(row[g.iId]);
            const nama = g.iName >= 0 ? U.cleanStr(row[g.iName]) : '';
            const dept = g.iDept >= 0 ? U.cleanStr(row[g.iDept]) : '';
            addRec(nik, '', nama, dept, '', '', '');
          }
        });
      }
    });

    if (count === 0) throw new Error('未在印方离职名单中识别到有效人员（NIK / ID / Nama）');
    state.idResignByNik = byNik;
    state.idResignByName = byName;
    state.idResignCount = count;
    state.idResignFileName = file.name;
    const reCnt = state.workshops.length ? reAuditAllWorkshops() : 0;
    await saveLocalRosters();
    persistState();
    const extra = state.workshops.length ? `（已自动重核 ${state.workshops.length} 个车间，检出问题人员 ${reCnt} 人）` : '';
    U.toast(`印方离职名单载入成功：共 ${count} 人（表中人员将直接判为「印方已离职」）${extra}`, 'success');
  }

  async function clearIdResignRoster(root) {
    state.idResignByNik = {};
    state.idResignByName = {};
    state.idResignCount = 0;
    state.idResignFileName = '';
    if (state.workshops.length) reAuditAllWorkshops();
    await saveLocalRosters();
    persistState();
    if (root) renderModule(root);
        U.toast('已清空印方离职名单', 'info');
  }

  async function loadDeductFile(file) {
    const parsed = await U.readSpreadsheet(file);
    const existingKeys = new Set(
      (state.deductEntries || []).map(e =>
        `${String(e.fileName || '').toLowerCase()}||${normId(e.idRaw)}||${normDeductName(e.name)}`
      )
    );
    const nextList = Array.isArray(state.deductEntries) ? state.deductEntries.slice() : [];
    let added = 0;
    let totalSeen = 0;

    parsed.sheetNames.forEach(sn => {
      const aoa = parsed.sheets[sn] || [];
      if (aoa.length < 2) return;
      let hdrIdx = -1;
      let iFile = -1, iSeq = -1, iDept = -1, iName = -1, iId = -1, iSide = -1, iReason = -1, iDesc = -1;
      for (let i = 0; i < Math.min(12, aoa.length); i++) {
        const h = (aoa[i] || []).map(v => U.cleanStr(v));
        const fIdx = h.findIndex(x => /来源车间表|来源文件|车间表|^file$/i.test(x));
        const sIdx = h.findIndex(x => /^(?:序号|no\.?)$/i.test(x));
        const dIdx = h.findIndex(x => !/来源/i.test(x) && /岗位|部门|车间|班组|dept|departemen|jabatan/i.test(x));
        const nIdx = h.findIndex(x => /^(?:姓名|员工姓名|中文名|印方姓名|nama|name)$/i.test(x) || /(?:^|[\s/_\-])(?:姓名|nama|name)(?:$|[\s/_\-])/i.test(x));
        const idIdx = h.findIndex(x => /^(?:id卡号|id号|nik|工号|卡号|id)$/i.test(x) || /(?:id卡号|id号|nik|工号)/i.test(x));
        const sdIdx = h.findIndex(x => /中\/印|印方|中方|side/i.test(x));
        const rIdx = h.findIndex(x => /问题类型|扣减原因|原因|reason/i.test(x));
        const descIdx = h.findIndex(x => /核对说明|说明|备注|keterangan/i.test(x));
        if (idIdx >= 0 || nIdx >= 0) {
          hdrIdx = i;
          iFile = fIdx; iSeq = sIdx; iDept = dIdx; iName = nIdx; iId = idIdx; iSide = sdIdx; iReason = rIdx; iDesc = descIdx;
          break;
        }
      }
      if (hdrIdx < 0) return;

      for (let i = hdrIdx + 1; i < aoa.length; i++) {
        const r = aoa[i] || [];
        if (r.every(v => !U.cleanStr(v))) continue;
        const fileName = iFile >= 0 ? U.cleanStr(r[iFile]) : '';
        const seq = iSeq >= 0 ? U.cleanStr(r[iSeq]) : '';
        const dept = iDept >= 0 ? U.cleanStr(r[iDept]) : '';
        let name = iName >= 0 ? U.cleanStr(r[iName]) : '';
        if (name === '(缺姓名)') name = '';
        const idRaw = iId >= 0 ? normId(r[iId]) : '';
        const side = iSide >= 0 ? U.cleanStr(r[iSide]) : '';
        const reasonMain = iReason >= 0 ? U.cleanStr(r[iReason]) : '';
        const reasonDesc = iDesc >= 0 ? U.cleanStr(r[iDesc]) : '';
        const reason = reasonMain || reasonDesc || '导入扣减名单';

        if ([fileName, seq, dept, name].some(v => /^(?:合计|总计|小计|扣减合计|汇总)$/.test(v))) continue;
        if (!idRaw && !name) continue;
        totalSeen++;

        const dk = `${fileName.toLowerCase()}||${idRaw}||${normDeductName(name)}`;
        if (existingKeys.has(dk)) continue;
        existingKeys.add(dk);
        nextList.push({ fileName, seq, dept, name, idRaw, side, reason, source: '导入名单' });
        added++;
      }
    });

    if (totalSeen === 0) throw new Error('未在扣减名单中识别到有效人员（ID卡号 / NIK / 姓名）');
    state.deductEntries = nextList;
    state.deductFileName = file.name;
    persistState();
    U.toast(`已导入扣减名单 ${added} 人（当前共 ${state.deductEntries.length} 条）`, 'success');
  }

  function clearAllDeductions(root) {
    if ((state.deductEntries.length || state.deductManualKeys.length) && WB.Trash) {
      WB.Trash.push({
        modId: 'mod_laobao', modLabel: '劳保发放统计', company: '全公司',
        category: 'lb_deductions',
        title: `清空劳保扣减名单（${state.deductEntries.length + state.deductManualKeys.length} 条）`,
        summary: state.deductFileName || '扣减名单与手动勾选',
        count: state.deductEntries.length + state.deductManualKeys.length,
        restoreAction: 'lb_deductions',
        locateHint: { viewMode: 'deducted' },
        payload: { deductEntries: state.deductEntries, deductManualKeys: state.deductManualKeys, deductFileName: state.deductFileName }
      });
    }
    state.deductEntries = [];
    state.deductManualKeys = [];
    state.deductFileName = '';
    state.page = 1;
    persistState();
    if (root) renderModule(root);
    U.toast('已清空全部扣减名单与勾选记录', 'info');
  }

  /* ==================== 核心引擎：按工号/ID特征全表直扫（免模板） ==================== */

  /**
   * 在任意工作表中直接按「工号/ID特征」定位全部人员栏位（支持 1 栏、2 栏并排、3 栏、无表头）
   * 返回 [{ iId, iName, iSeq, iDept, iLeave, firstRow }]
   */
  const NAME_HDR_RE = /(?:^|[\s/\\_\-(（])(?:姓名|中文名|印方姓名|中方姓名|员工姓名|名字|领用人|领料人|name|nama)(?:$|[\s/\\_\-(（)）])/i;
  const ID_HDR_RE = /(?:^|[\s/\\_\-(（])(?:id卡号|id号|id|nik|工号|卡号|员工编号|no\.?\s*id|employee\s*id|emp\s*id)(?:$|[\s/\\_\-(（)）])/i;
  const NON_NAME_HDR_RE = /部门|车间|班组|班别|组别|工段|科室|职务|团队|区域|工位|岗位|职位|工种|单位|公司|备注|说明|状态|休假|请假|日期|时间|序号|编号|编码|物资|物料|存货|商品|码数|尺码|规格|型号|数量|合计|总计|小计|签字|签名|照片|departemen|department|bagian|divisi|jabatan|posisi|position|status|keterangan|ket|ukuran|size|jumlah|qty|quantity|tanggal|tgl|material|barang|shift|group|team|section|line|area|^no\.?$|^id$|^nik$/i;
  const EXCLUDE_NAME_HDR_RE = /(?:物资|物料|存货|商品|物品|产品|部门|车间|公司|岗位|职位|文件|表格?)\s*(?:名称|名)|nama\s*(?:material|barang|bagian|dept|departemen|jabatan|posisi)/i;

  function normHdrCell(val) {
    let s = U.cleanStr(val).replace(/\s+/g, ' ').trim();
    if (/^[\u4e00-\u9fa5](?:\s+[\u4e00-\u9fa5])+$/.test(s)) s = s.replace(/\s+/g, '');
    return s;
  }

  function isHeaderIdCell(txt) {
    const h = normHdrCell(txt);
    if (!h || h.length > 28) return false;
    if (/物资编码|物料编码|存货编码|商品编码|序号|^no\.?$/i.test(h)) return false;
    return ID_HDR_RE.test(h);
  }

  function isHeaderNameCell(txt) {
    const h = normHdrCell(txt);
    if (!h || h.length > 28) return false;
    return NAME_HDR_RE.test(h) && !NON_NAME_HDR_RE.test(h) && !EXCLUDE_NAME_HDR_RE.test(h);
  }

  function getColHdrAbove(aoa, firstRow, col) {
    for (let step = 1; step <= 3; step++) {
      const r = firstRow - step;
      if (r < 0) break;
      const h = normHdrCell((aoa[r] || [])[col]);
      if (!h || h.length > 35) continue;
      if (/发放标准|领用标准|合计|总计/.test(h)) continue;
      return h;
    }
    return '';
  }

  function looksLikeDeptOrRole(txt) {
    const s = U.cleanStr(txt);
    if (!s) return false;
    return /^\d+\s*[甲乙丙丁早中晚白夜]\s*班$|(?:班组?|车间|工段|部门|科室|中心|炉前工|中控工|浇铸工|卸料工|加糊工|巡检工|操作工|维修工|班长|副班长|主任|工程师|Supervisor|Foreman|Operator|Crew|Engineer)$/i.test(s);
  }

  function looksLikeNameInIdCol(rawTxt) {
    const s = U.cleanStr(rawTxt);
    if (!s || isEmployeeIdLike(s)) return false;
    if (/^(?:F|SF|T|FTHL|THL|HL)?\d{3,}$/i.test(s.replace(/[\s-]/g, ''))) return false;
    const latinCnt = (s.match(/[A-Za-z]/g) || []).length;
    const cnCnt = (s.match(/[\u4e00-\u9fa5]/g) || []).length;
    return latinCnt >= 4 || (latinCnt >= 2 && cnCnt >= 1);
  }

  function resolveRowIdAndName(row, g, ppeColSet) {
    const rawIdCell = U.cleanStr(row[g.iId]);
    const rawNameCell = g.iName >= 0 ? U.cleanStr(row[g.iName]) : '';
    let idRaw = normId(rawIdCell);
    let name = rawNameCell;
    let swappedNote = '';

    if (idRaw && !isEmployeeIdLike(idRaw)) {
      if (name && isEmployeeIdLike(normId(name))) {
        idRaw = normId(name);
        name = rawIdCell;
        swappedNote = '原表ID与姓名互换(已自动纠偏)';
      } else {
        let foundIdCol = -1;
        for (const off of [-1, 1, -2, 2]) {
          const c = g.iId + off;
          if (c < g.leftLimit || c > g.rightLimit || (ppeColSet && ppeColSet.has(c)) || c === g.iSeq) continue;
          if (isEmployeeIdLike(row[c])) { foundIdCol = c; break; }
        }
        if (foundIdCol >= 0) {
          idRaw = normId(row[foundIdCol]);
          if (looksLikeNameInIdCol(rawIdCell) && (!name || looksLikeDeptOrRole(name))) {
            name = rawIdCell;
          }
          swappedNote = '原行ID列错位(已自动纠偏)';
        } else if (looksLikeNameInIdCol(rawIdCell)) {
          if (!name || looksLikeDeptOrRole(name)) name = rawIdCell;
          idRaw = '';
          swappedNote = '原表ID列误填为姓名';
        }
      }
    }
    if (name && idRaw && normId(name) === idRaw) {
      name = '';
      if (!swappedNote) swappedNote = '未取到有效姓名';
    }
    return { idRaw, name, swappedNote };
  }

  function detectPersonGroupsByData(aoa) {
    const colHits = new Map(); // colIdx -> { count, firstRow }
    for (let r = 0; r < aoa.length; r++) {
      const row = aoa[r] || [];
      for (let c = 0; c < row.length; c++) {
        if (isEmployeeIdLike(row[c])) {
          const rec = colHits.get(c) || { count: 0, firstRow: r };
          rec.count++;
          colHits.set(c, rec);
        }
      }
    }

    // 保留所有至少出现 1 次真实工号的列（若存在出现>=2次的列，则过滤偶发噪声单格）
    const maxHit = Math.max(0, ...Array.from(colHits.values()).map(v => v.count));
    const minThreshold = maxHit >= 2 ? 2 : 1;
    const candCols = [];
    for (const [col, rec] of colHits.entries()) {
      if (rec.count < minThreshold) continue;
      let nameCount = 0;
      for (let r = rec.firstRow; r < Math.min(aoa.length, rec.firstRow + 60); r++) {
        const val = (aoa[r] || [])[col];
        if (!isEmployeeIdLike(val) && isPersonNameLike(val)) nameCount++;
      }
      const hdr = getColHdrAbove(aoa, rec.firstRow, col);
      const isIdHdr = isHeaderIdCell(hdr);
      const isNameHdr = isHeaderNameCell(hdr);
      const isNonNameHdr = Boolean(hdr && (NON_NAME_HDR_RE.test(hdr) || EXCLUDE_NAME_HDR_RE.test(hdr)) && !isIdHdr);
      if (isNameHdr && !isIdHdr) continue;
      if (isNonNameHdr && !isIdHdr) continue;
      candCols.push({ col, count: rec.count, firstRow: rec.firstRow, nameCount, isIdHdr });
    }
    candCols.sort((a, b) => a.col - b.col);

    const filteredCols = [];
    for (const item of candCols) {
      if (!filteredCols.length) {
        filteredCols.push(item);
        continue;
      }
      const prev = filteredCols[filteredCols.length - 1];
      const dist = item.col - prev.col;
      if (dist === 1) {
        const prevRatio = prev.count / Math.max(1, prev.count + prev.nameCount);
        const itemRatio = item.count / Math.max(1, item.count + item.nameCount);
                const bothIdHdr = prev.isIdHdr && item.isIdHdr;
        const itemWins = bothIdHdr
          ? (item.firstRow < prev.firstRow || (item.firstRow === prev.firstRow && item.count > prev.count))
          : ((item.isIdHdr !== prev.isIdHdr) ? item.isIdHdr :
             (item.count !== prev.count) ? (item.count > prev.count) :
             (itemRatio > prevRatio));
        const mergedFirstRow = Math.min(prev.firstRow, item.firstRow);
        if (itemWins) {
          filteredCols[filteredCols.length - 1] = { ...item, firstRow: mergedFirstRow };
        } else {
          filteredCols[filteredCols.length - 1] = { ...prev, firstRow: mergedFirstRow };
        }
        continue;
      }
      if (dist < 3) {
        if (!item.isIdHdr && item.count < Math.max(3, prev.count * 0.25)) continue;
        if (!prev.isIdHdr && prev.count < Math.max(3, item.count * 0.25)) {
          filteredCols[filteredCols.length - 1] = item;
          continue;
        }
      }
      filteredCols.push(item);
    }

    const idCols = filteredCols.map(x => [x.col, { count: x.count, firstRow: x.firstRow }]);
    if (!idCols.length) return [];

    // 第 1 步：先定位每个栏位的工号列、邻近姓名列，并向上回溯「首行缺工号」的漏网员工
    const rawGroups = [];
    for (let g = 0; g < idCols.length; g++) {
      const [iId, info] = idCols[g];
      const roughLeft = g === 0 ? 0 : idCols[g - 1][0] + 1;
      const roughRight = g === idCols.length - 1 ? 99 : idCols[g + 1][0] - 1;


      const maxScanLen = Math.max(0, ...aoa.slice(0, 60).map(r => (r || []).length));
      const scanRight = Math.min(roughRight, Math.max(roughLeft, maxScanLen - 1));
      let bestNameCol = -1;
      let bestNameScore = -Infinity;
      for (let nc = roughLeft; nc <= scanRight; nc++) {
        if (nc === iId) continue;
        const off = nc - iId;
        const hdr = getColHdrAbove(aoa, info.firstRow, nc);
        const isNameHdr = Boolean(hdr && NAME_HDR_RE.test(hdr) && !NON_NAME_HDR_RE.test(hdr) && !EXCLUDE_NAME_HDR_RE.test(hdr));
        const isNonNameHdr = Boolean(hdr && (NON_NAME_HDR_RE.test(hdr) || EXCLUDE_NAME_HDR_RE.test(hdr)));
        if (isNonNameHdr && !isNameHdr) continue;
        if (!isNameHdr && Math.abs(off) > 3) continue;

        let nameHits = 0;
        const uniqVals = new Set();
        for (let r = info.firstRow; r < Math.min(aoa.length, info.firstRow + 40); r++) {
          const row = aoa[r] || [];
          if (!isEmployeeIdLike(row[iId])) continue;
          if (!looksLikeDeptOrRole(row[nc]) && isPersonNameLike(row[nc])) {
            nameHits++;
            uniqVals.add(U.cleanStr(row[nc]).toUpperCase());
          }
        }
        if (nameHits === 0) continue;
        const uniqueRatio = uniqVals.size / nameHits;
        let score = nameHits * 10 + Math.round(uniqueRatio * 50) - Math.abs(off);
        if (isNameHdr) score += 100000;
        else if (uniqueRatio < 0.2 && nameHits >= 5) score -= 200;
        if (score > bestNameScore) {
          bestNameScore = score;
          bestNameCol = nc;
        }
      }

      // 若第 1 行员工刚好漏填工号，向上回溯最多 3 行（只要该行不是表头且姓名列是有效人名）
      let firstRow = info.firstRow;
      if (bestNameCol >= 0) {
        for (let step = 0; step < 3 && firstRow > 0; step++) {
          const prevRow = aoa[firstRow - 1] || [];
          const prevIdTxt = U.cleanStr(prevRow[iId]);
          const prevNameTxt = U.cleanStr(prevRow[bestNameCol]);
          const prevLine = prevRow.slice(roughLeft, Math.min(prevRow.length, roughRight + 1)).map(v => U.cleanStr(v)).join(' ');
          if (/姓名|工号|ID卡号|序号|岗位|状态|name|nama|\bnik\b/i.test(prevLine)) break;
          if (!prevIdTxt && isPersonNameLike(prevNameTxt)) {
            firstRow--;
          } else {
            break;
          }
        }
      }

      rawGroups.push({ iId, iName: bestNameCol, firstRow, roughLeft, roughRight });
    }

    // 第 2 步：切分相邻并排栏位的精准无重叠列边界（解决中印同表双栏/三栏各自带劳保列时互相串列的问题）
    const maxSheetCols = Math.max(1, ...aoa.slice(0, 60).map(r => (r || []).length));
    const groups = rawGroups.map((rg, idx) => {
      const hdrRow = rg.firstRow > 0 ? (aoa[rg.firstRow - 1] || []).map(v => U.cleanStr(v)) : [];
      const hdrRow2 = rg.firstRow > 1 ? (aoa[rg.firstRow - 2] || []).map(v => U.cleanStr(v)) : [];
      const coreLeft = rg.iName >= 0 ? Math.min(rg.iId, rg.iName) : rg.iId;
      // 检查核心列左侧 1~2 列是否为本栏序号列
      let seqHint = -1;
      for (let c = Math.max(0, coreLeft - 2); c < coreLeft; c++) {
        const hTxt = `${hdrRow2[c] || ''} ${hdrRow[c] || ''}`.trim();
        if (/^序号|^no\.?$/i.test(hTxt)) { seqHint = c; break; }
      }
      const ownStartHint = seqHint >= 0 ? seqHint : coreLeft;
      return { ...rg, hdrRow, hdrRow2, ownStartHint, leftLimit: 0, rightLimit: maxSheetCols - 1 };
    });

    for (let g = 0; g < groups.length - 1; g++) {
      const cur = groups[g];
      const nxt = groups[g + 1];
      let splitRight = nxt.ownStartHint - 1;
      // 若两栏之间存在整列空白分隔列，直接在空白列左侧切开
      for (let c = Math.max(cur.iId, cur.iName) + 1; c < nxt.ownStartHint; c++) {
        const hasHdr = Boolean(cur.hdrRow[c] || cur.hdrRow2[c]);
        if (hasHdr) continue;
        let hasData = false;
        for (let r = cur.firstRow; r < Math.min(aoa.length, cur.firstRow + 25); r++) {
          if (U.cleanStr((aoa[r] || [])[c])) { hasData = true; break; }
        }
        if (!hasData) { splitRight = c - 1; break; }
      }
      cur.rightLimit = Math.max(cur.iId, cur.iName >= 0 ? cur.iName : cur.iId, splitRight);
      nxt.leftLimit = cur.rightLimit + 1;
    }

    // 第 3 步：在各自干净的无重叠区间 [leftLimit, rightLimit] 内定位 序号 / 部门 / 状态列
    return groups.map(g => {
      const maxC = Math.min(g.rightLimit, Math.max(g.hdrRow.length, g.hdrRow2.length) - 1);
      const findNearHeader = (re) => {
        for (let c = g.leftLimit; c <= maxC; c++) {
          if (c === g.iId || c === g.iName) continue;
          const hTxt = `${g.hdrRow2[c] || ''} ${g.hdrRow[c] || ''}`.trim();
          if (re.test(hTxt)) return c;
        }
        return -1;
      };
      return {
        iId: g.iId,
        iName: g.iName,
        iSeq: findNearHeader(/^序号|^no\.?$/i),
        iDept: (() => {
          const d = findNearHeader(/部门|departemen|department|divisi|bagian|车间|班组/i);
          return d >= 0 ? d : findNearHeader(/岗位分类|岗位名称|岗位|jabatan/i);
        })(),
        iLeave: findNearHeader(/休假|状态|请假|在岗|^status$/i),
        firstRow: g.firstRow,
        leftLimit: g.leftLimit,
        rightLimit: g.rightLimit
      };
    });
  }

  const REQ_PURE_UNIT_RE = /^(?:双|个|只|盒|副|条|件|套|张|包|袋|箱|对|支|把|块|顶|pcs?|pasang|unit|box|pack|bh|buah|lsn|lusin)$/i;

  function parseReqQty(val) {
    if (typeof val === 'number') return Number.isFinite(val) ? roundQty(val) : 0;
    let s = U.cleanStr(val);
    if (!s) return 0;
    s = s.replace(/,/g, '').replace(/\s+/g, '');
    if (REQ_PURE_UNIT_RE.test(s)) return 0;
    const m = s.match(/^(-?\d+(?:\.\d+)?)(?:双|个|只|盒|副|条|件|套|张|包|袋|箱|对|支|把|块|顶|pcs?|pasang|unit|box|pack|bh|buah|lsn|lusin)?$/i);
    if (m) {
      const n = Number(m[1]);
      return Number.isFinite(n) ? roundQty(n) : 0;
    }
    const n = U.parseNum(val);
    return Number.isFinite(n) ? roundQty(n) : 0;
  }

  /** 规则 ②：从人员名单上方/下方/右侧「通用物资领料申报单」或独立申请表提取纯劳保汇总（兼容有编码+无编码混写、多表头别名、重复数量列及元数据） */
  function extractTopRequisitionItems(aoa, beforeRowIdx, startRowIdx = 0, minColIdx = 0, excludedCols = null) {
    const items = {};
    let excludedTissue = 0;
    const minRow = Math.max(0, startRowIdx || 0);
    const maxRow = beforeRowIdx > 0 ? Math.min(beforeRowIdx, aoa.length) : aoa.length;
    const minCol = Math.max(0, minColIdx || 0);
    if (minRow >= maxRow) return { items, excludedTissue, startCol: -1 };
    let sumHdrIdx = -1;
    let iSumCode = -1;
    let iSumName = -1;
    let iSumSpec = -1;
    let iSumUnit = -1;
    let iSumQty = -1;
    let iSumUser = -1;
    let iSumRemark = -1;
    const reqQtyColRe = /申请领用数量|领用数量|申领数量|申请数量|实发数量|应发数量|领料数量|发放数量|需求数量|计划数量|本月数量|数量|qty|quantity|jumlah/i;
    const isSkipCol = (c) => Boolean(excludedCols && excludedCols.has(c));
    const findColFrom = (row, re) => {
      for (let c = minCol; c < row.length; c++) {
        if (isSkipCol(c)) continue;
        if (re.test(row[c])) return c;
      }
      return -1;
    };

    for (let i = minRow; i < maxRow; i++) {
      const row = (aoa[i] || []).map(v => U.cleanStr(v));
      const idxName = findColFrom(row, /存货名称|物资名称|物料名称|劳保名称|物品名称|商品名称|品名|nama\s*barang|nama\s*material|^名称$|^物资$|^物料$/i);
      const qtyCandidates = [];
      for (let c = minCol; c < row.length; c++) {
        if (isSkipCol(c)) continue;
        if (c !== idxName && reqQtyColRe.test(row[c])) qtyCandidates.push(c);
      }
      if (idxName >= 0 && qtyCandidates.length > 0) {
        sumHdrIdx = i;
        iSumName = idxName;
        if (qtyCandidates.length === 1) {
          iSumQty = qtyCandidates[0];
        } else {
          let bestQc = qtyCandidates[qtyCandidates.length - 1];
          let bestScore = -1;
          let fallbackUnitCol = -1;
          for (const qc of qtyCandidates) {
            let numHits = 0;
            let unitHits = 0;
            for (let r = i + 1; r < Math.min(maxRow, i + 31); r++) {
              const rawCell = U.cleanStr((aoa[r] || [])[qc]);
              if (!rawCell) continue;
              if (REQ_PURE_UNIT_RE.test(rawCell)) { unitHits++; continue; }
              if (parseReqQty(rawCell) > 0) numHits++;
            }
            if (numHits === 0 && unitHits > 0 && fallbackUnitCol < 0) fallbackUnitCol = qc;
            if (numHits >= bestScore) {
              bestScore = numHits;
              bestQc = qc;
            }
          }
          iSumQty = bestQc;
          if (fallbackUnitCol >= 0 && fallbackUnitCol !== iSumQty) iSumUnit = fallbackUnitCol;
        }
        iSumCode = findColFrom(row, /物料编码|存货编码|物资编码|商品编码|编码|kode\s*barang|code/i);
        iSumSpec = findColFrom(row, /规格型号|规格|型号|spec/i);
        const explicitUnitCol = findColFrom(row, /计量单位|主计量单位|单位|satuan|unit/i);
        if (explicitUnitCol >= 0) iSumUnit = explicitUnitCol;
        iSumUser = findColFrom(row, /领用人|领料人|申领人|申请人/i);
        iSumRemark = findColFrom(row, /备注|说明|keterangan|ket/i);
        break;
      }
    }
    if (sumHdrIdx < 0) return { items, excludedTissue, startCol: -1 };

    const activeCols = [iSumCode, iSumName, iSumSpec, iSumUnit, iSumQty, iSumUser, iSumRemark].filter(c => c >= 0);
    const reqStartCol = activeCols.length ? Math.min(...activeCols) : minCol;

    for (let i = sumHdrIdx + 1; i < maxRow; i++) {
      const r = aoa[i] || [];
      if (minCol === 0) {
        if (/^(?:合计|总计|小计|汇总|total|jumlah)$/i.test(U.cleanStr(r[0])) || /^(?:合计|总计|小计|汇总|total|jumlah)$/i.test(U.cleanStr(r[1]))) continue;
      } else {
        const leftCheck = Math.max(minCol, reqStartCol - 1);
        if (/^(?:合计|总计|小计|汇总|total|jumlah)$/i.test(U.cleanStr(r[leftCheck]))) continue;
      }
      const rawName = U.cleanStr(r[iSumName]) || (iSumName + 1 < r.length && iSumName + 1 !== iSumCode && iSumName + 1 !== iSumSpec && iSumName + 1 !== iSumUnit && iSumName + 1 !== iSumQty && iSumName + 1 !== iSumUser && iSumName + 1 !== iSumRemark ? U.cleanStr(r[iSumName + 1]) : '');
      const spec = iSumSpec >= 0 ? U.cleanStr(r[iSumSpec]) : '';
      let name = rawName;
      if (!name && spec && normalizePpeCategory(spec)) {
        name = spec;
      }
      const rawQtyCell = U.cleanStr(r[iSumQty]);
      if (REQ_PURE_UNIT_RE.test(rawQtyCell)) continue;
      const qty = parseReqQty(r[iSumQty]);
      if (!name || qty <= 0) continue;
      if (/^(?:合计|总计|小计|汇总|total|jumlah|存货名称|物资名称|物料名称|品名|物品名称)$/i.test(name) || isNonPpeMetaCol(name)) continue;
      if (isTissueName(name)) { excludedTissue++; continue; }
      const code = iSumCode >= 0 ? U.cleanStr(r[iSumCode]) : '';
      const rawUnit = iSumUnit >= 0 ? U.cleanStr(r[iSumUnit]) : '';
      const conv = convertMaskQtyByUnit(name, qty, rawUnit, rawQtyCell);
      const unit = conv.unit || rawUnit;
      const person = iSumUser >= 0 ? sanitizePersonName(r[iSumUser]) : '';
      const remark = iSumRemark >= 0 ? U.cleanStr(r[iSumRemark]) : '';
      const cleanName = name.replace(/\s+/g, ' ').trim();
      if (!items[cleanName]) {
        items[cleanName] = { qty: 0, people: 0, code: '', spec: '', unit: '', person: '', remark: '', origQty: 0, origUnit: '', unitNote: '', _unitConverted: true };
      }
      items[cleanName].qty = roundQty(items[cleanName].qty + conv.qty);
      items[cleanName]._unitConverted = true;
      if (conv.converted) {
        items[cleanName].origQty = roundQty((items[cleanName].origQty || 0) + conv.origQty);
        if (!items[cleanName].origUnit) items[cleanName].origUnit = conv.origUnit;
        items[cleanName].unitNote = `原${U.fmtNum(items[cleanName].origQty)}${items[cleanName].origUnit}→${U.fmtNum(items[cleanName].qty)}个`;
      }
      if (code && !items[cleanName].code) items[cleanName].code = code;
      if (spec && !items[cleanName].spec) items[cleanName].spec = spec;
      if (unit && !items[cleanName].unit) items[cleanName].unit = unit;
      if (person && !items[cleanName].person) items[cleanName].person = person;
      if (remark && !items[cleanName].remark) items[cleanName].remark = remark;
    }
    return { items, excludedTissue, startCol: reqStartCol };
  }

  /** 解析指定工作表（100% 免模板：工号直扫 + 支持单栏/中印双栏并排/三栏逐人劳保列 + 顶部申报单兜底） */
  function parseWorkshopSheet(aoa, rawWs, sn, fileName, forcedCompany = '') {
    const groups = detectPersonGroupsByData(aoa);
    if (!groups.length) return null;

    const wsRange = rawWs && rawWs['!ref'] ? XLSX.utils.decode_range(rawWs['!ref']) : { s: { r: 0, c: 0 } };
    const minFirstRow = Math.min(...groups.map(g => g.firstRow));
    const topBannerText = aoa.slice(0, 8).flat().map(v => U.cleanStr(v)).filter(Boolean).join(' ');     const expectedCompany = forcedCompany || detectCompanyFromText(`${fileName} ${sn}`, detectCompanyFromText(topBannerText, state.activeCompany || 'HJF'));
    const defaultDeptName = fileName.replace(/\.[^.]+$/, '');

    // 预扫描上方「发放标准 / 领用标准 / 参考标准」标题合并格，防止任何栏位把右侧对照标准表误算入实发总数
    const stdExcludedCols = new Set();
    const merges = (rawWs && rawWs['!merges']) || [];
    for (let rTop = 0; rTop < minFirstRow; rTop++) {
      const topRow = aoa[rTop] || [];
      for (let c = 0; c < topRow.length; c++) {
        const txt = U.cleanStr(topRow[c]);
        if (txt && /发放标准|领用标准|劳保.*标准|参考标准/.test(txt)) {
          const absR = wsRange.s.r + rTop;
          const absC = wsRange.s.c + c;
          const mHit = merges.find(m => absR >= m.s.r && absR <= m.e.r && absC >= m.s.c && absC <= m.e.c);
          const endC = mHit ? (mHit.e.c - wsRange.s.c) : topRow.length - 1;
          for (let k = c; k <= endC; k++) stdExcludedCols.add(k);
        }
      }
    }

    // 规则 ①：逐栏检测每个人员栏位内 [g.leftLimit, g.rightLimit] 的逐人数值型劳保物资列（单栏、双栏并排、三栏全通吃）
    let excludedTissueCols = 0;
    let totalPpeColsFound = 0;
    groups.forEach((g, gIdx) => {
      g.ppeCols = [];
      if (g.firstRow <= 0) return;
      const usedSet = new Set([g.iId, g.iName, g.iSeq, g.iDept, g.iLeave].filter(x => x >= 0));
      const hRow1 = (aoa[g.firstRow - 1] || []).map(v => U.cleanStr(v).replace(/\s+/g, ' '));
      const hRow0 = g.firstRow >= 2 ? (aoa[g.firstRow - 2] || []).map(v => U.cleanStr(v).replace(/\s+/g, ' ')) : [];
      let endCol = Math.min(g.rightLimit, Math.max(hRow1.length, hRow0.length) - 1);

      // 截断最右侧栏位后面紧跟的「发放标准」对照副表（空白分隔列 + 岗位/种类/标准表头）
      if (gIdx === groups.length - 1) {
        for (const sc of stdExcludedCols) {
          if (sc > g.iId && sc - 1 < endCol) endCol = sc - 1;
        }
        const baseRightEdge = Math.max(...Array.from(usedSet));
        for (let c = baseRightEdge + 1; c <= endCol; c++) {
          if (hRow1[c] || hRow0[c]) continue;
          let dataNonEmpty = 0;
          for (let r = g.firstRow; r < Math.min(aoa.length, g.firstRow + 20); r++) {
            if (U.cleanStr((aoa[r] || [])[c])) { dataNonEmpty++; break; }
          }
          if (dataNonEmpty === 0) {
            const nextHdr = (hRow1[c + 1] || hRow0[c + 1] || '').replace(/（.*?）|\(.*?\)/g, '').trim();
            if (nextHdr && /^(岗位|职位|工种|序号|姓名|种类|标准|position|jabatan)/i.test(nextHdr)) {
              endCol = c - 1;
              break;
            }
          }
        }
      }

      for (let c = g.leftLimit; c <= endCol; c++) {
        if (usedSet.has(c) || stdExcludedCols.has(c)) continue;
        const t1 = hRow1[c] || '';
        const t0 = hRow0[c] || '';
        let colName = '';
        if (t0 && t1 && !GENERIC_GROUP_RE.test(t0) && t0 !== t1 && /^(手套|口罩|面罩|过滤棉|数量|双|个|只|盒|包|副|pasang|pcs|box|pack|pak|bag|kotak)$/i.test(t1)) {
          colName = `${t0}${t1}`;
        } else if (t1 && /^(双|个|只|盒|副|pasang|pcs|数量|qty)$/i.test(t1) && t0) {
          colName = t0;
        } else {
          colName = t1 || (!GENERIC_GROUP_RE.test(t0) ? t0 : '');
        }
        if (!colName) continue;
        if (isNonPpeMetaCol(colName)) continue;
        if (isTissueName(colName)) { excludedTissueCols++; continue; }

        let numHits = 0;
        let textOnlyHits = 0;
        const maxScanRow = Math.min(aoa.length, g.firstRow + 600);
        for (let r = g.firstRow; r < maxScanRow; r++) {
          const rRow = aoa[r] || [];
          const rRowPrefix = rRow.slice(0, Math.min(rRow.length, 10)).map(x => U.cleanStr(x));
          if (rRowPrefix.some(x => /(?:劳保|通用物资).*(?:申报单|领料单|申请单)|^领料(?:申报)?单$/i.test(x))) break;
          const seqTxt = g.iSeq >= 0 ? U.cleanStr(rRow[g.iSeq]) : '';
          const nameTxt = g.iName >= 0 ? U.cleanStr(rRow[g.iName]) : '';
          if (/^(?:合计|总计|小计|汇总|total|jumlah)$/i.test(seqTxt) || /^(?:合计|总计|小计|汇总|total|jumlah)$/i.test(nameTxt)) continue;
          const v = U.cleanStr(rRow[c]);
          if (!v) continue;
          if (/^[\-\/\\—–~]+$|^(无|空|nil|none|n\/a|na)$/i.test(v) || LEAVE_TEXT_RE.test(v)) continue;
          if (/^\d+(?:[.,]\d+)?/.test(v)) numHits++;
          else textOnlyHits++;
        }
        if (numHits > 0 && numHits >= textOnlyHits) {
          const cleanColName = colName.replace(/\n+/g, '');
          let colUnit = '';
          if (!/滤毒盒|滤盒/i.test(cleanColName)) {
            const um = cleanColName.match(/(?:盒|包|box|pack|pak|bag|kotak)/i);
            if (um) colUnit = um[0];
          }
          g.ppeCols.push({ idx: c, name: cleanColName, unit: colUnit });
        }
      }
      totalPpeColsFound += g.ppeCols.length;
    });

    const itemMap = {};
    const people = [];
    const issues = [];
    const details = [];
    let activePeople = 0;
    let cnActive = 0;
    let idActive = 0;
    let leaveSkipped = 0;
    let cnLeave = 0;
    let idLeave = 0;
    let lastPersonRow = -1;

    for (let r = minFirstRow; r < aoa.length; r++) {
      const row = aoa[r] || [];
      const wsRowIdx = wsRange.s.r + r;
      const rowTexts = row.map(v => U.cleanStr(v));
      const hasBottomReqBanner = rowTexts.slice(0, 10).some(v => /(?:劳保|通用物资).*(?:申报单|领料单|申请单)|^领料(?:申报)?单$/i.test(v));
      const hasBottomReqHdr = rowTexts.some(x => /存货名称|物资名称|物料名称|劳保名称|物品名称|商品名称|品名/i.test(x))
        && rowTexts.some(x => /申请领用数量|领用数量|申领数量|申请数量|实发数量|应发数量|领料数量|发放数量|数量/i.test(x));
      if (hasBottomReqBanner || hasBottomReqHdr) {
        if (lastPersonRow >= 0) break;
        continue;
      }

      for (const g of groups) {
        if (r < g.firstRow) continue;
        if (!g._ppeColSet) g._ppeColSet = new Set((g.ppeCols || []).map(x => x.idx));

        // 中段子表头动态重绑（同一 Sheet 上下两段表列序不同，如上半段 ID|姓名、下半段 姓名|ID）
        const maxScanC = Math.min(g.rightLimit, row.length - 1);
        let subIdCol = -1;
        let subNameCol = -1;
        let subHdrCnt = 0;
        for (let c = g.leftLimit; c <= maxScanC; c++) {
          const hTxt = normHdrCell(row[c]);
          if (!hTxt || hTxt.length > 28) continue;
          subHdrCnt++;
          if (subIdCol < 0 && isHeaderIdCell(hTxt)) subIdCol = c;
          else if (subNameCol < 0 && isHeaderNameCell(hTxt)) subNameCol = c;
        }
        if (subIdCol >= 0 && subNameCol >= 0 && subIdCol !== subNameCol && subHdrCnt >= 2) {
          g.iId = subIdCol;
          g.iName = subNameCol;
          let newSeq = -1, newDept = -1, newJob = -1, newLeave = -1;
          for (let c = g.leftLimit; c <= maxScanC; c++) {
            if (c === g.iId || c === g.iName) continue;
            const hTxt = normHdrCell(row[c]);
            if (!hTxt || hTxt.length > 28) continue;
            if (newSeq < 0 && /^序号|^no\.?$/i.test(hTxt)) newSeq = c;
            if (newDept < 0 && /部门|departemen|department|divisi|bagian|车间|班组/i.test(hTxt)) newDept = c;
            if (newJob < 0 && /岗位分类|岗位名称|岗位|jabatan/i.test(hTxt)) newJob = c;
            if (newLeave < 0 && /休假|状态|请假|在岗|^status$/i.test(hTxt)) newLeave = c;
          }
          if (newSeq >= 0) g.iSeq = newSeq;
          else if (g.iSeq === g.iId || g.iSeq === g.iName) g.iSeq = -1;
          if (newDept >= 0 || newJob >= 0) g.iDept = newDept >= 0 ? newDept : newJob;
          else if (g.iDept === g.iId || g.iDept === g.iName) g.iDept = -1;
          if (newLeave >= 0) g.iLeave = newLeave;
          else if (g.iLeave === g.iId || g.iLeave === g.iName) g.iLeave = -1;
          g._ppeColSet = new Set((g.ppeCols || []).map(x => x.idx).filter(idx => idx !== g.iId && idx !== g.iName && idx !== g.iSeq && idx !== g.iDept && idx !== g.iLeave));
          continue;
        }

        const { idRaw, name, swappedNote } = resolveRowIdAndName(row, g, g._ppeColSet);
        if (!idRaw && !name) continue;
        // 若既不是有效工号、也没有合法姓名（例如表尾“合计”或说明行），跳过
        if (!isEmployeeIdLike(idRaw) && !isPersonNameLike(name)) continue;
        if (NON_PERSON_TEXT_RE.test(name)) continue;
        if (g.iSeq >= 0 && /^(合计|总计|小计|汇总|注|说明)/.test(U.cleanStr(row[g.iSeq]))) continue;
        if ([row[0], row[1], name, idRaw].some(v => /^(?:合计|总计|小计|汇总|total|jumlah)(?:[:：\s]|$)/i.test(U.cleanStr(v)))) continue;
        if (r > lastPersonRow) lastPersonRow = r;

        const gPpeCols = g.ppeCols || [];
        const rowPpeSum = gPpeCols.length > 0
          ? gPpeCols.reduce((acc, col) => acc + Math.max(0, parseReqQty(row[col.idx]) || 0), 0)
          : 0;

        // 休假判定：① 状态列或劳保格出现 休/休假/请假/休息/Cuti/离职/是；② 无状态列且无数值劳保列时检查同行文本描述格（如「物品 Barang」填「休假 Cuti」）；③ 单元格红色底纹标休假
        const leaveCellTxt = g.iLeave >= 0 ? U.cleanStr(row[g.iLeave]) : '';
        const ppeLeaveHit = rowPpeSum <= 0
          ? (gPpeCols.map(col => U.cleanStr(row[col.idx])).find(txt => LEAVE_TEXT_RE.test(txt)) || '')
          : '';
        let extraLeaveHit = '';
        if (!leaveCellTxt && !ppeLeaveHit && g.iLeave < 0 && gPpeCols.length === 0) {
          const baseRight = Math.max(g.iId, g.iName >= 0 ? g.iName : g.iId, g.iDept >= 0 ? g.iDept : g.iId);
          for (let ec = baseRight + 1; ec <= Math.min(g.rightLimit, baseRight + 3); ec++) {
            const cellTxt = U.cleanStr(row[ec]);
            if (cellTxt && cellTxt.length <= 28 && LEAVE_TEXT_RE.test(cellTxt)) {
              extraLeaveHit = cellTxt;
              break;
            }
          }
        }
        const textLeave = /^(是|yes|y)$/i.test(leaveCellTxt) || LEAVE_TEXT_RE.test(leaveCellTxt) || Boolean(ppeLeaveHit) || Boolean(extraLeaveHit);
        const colorLeave = rawWs && (
          isRedFillCell(rawWs, wsRowIdx, wsRange.s.c + g.iId) ||
          (g.iName >= 0 && isRedFillCell(rawWs, wsRowIdx, wsRange.s.c + g.iName)) ||
          (g.iSeq >= 0 && isRedFillCell(rawWs, wsRowIdx, wsRange.s.c + g.iSeq)) ||
          (g.iLeave >= 0 && isRedFillCell(rawWs, wsRowIdx, wsRange.s.c + g.iLeave))
        );
        const isLeaveRow = textLeave || colorLeave;

        const seq = g.iSeq >= 0 && U.cleanStr(row[g.iSeq]) ? U.cleanStr(row[g.iSeq]) : String(activePeople + leaveSkipped + 1);
        const dept = g.iDept >= 0 && U.cleanStr(row[g.iDept]) ? U.cleanStr(row[g.iDept]) : defaultDeptName;

        if (isLeaveRow) {
          leaveSkipped++;
          const isCnLeave = detectIsChinese(name, idRaw);
          if (isCnLeave) cnLeave++;
          else idLeave++;
          // 铁律：① 纯红色底纹标休假直接整行剔除不计物资；② 文本休假且数量为 0/空 → 跳过；③ 文本休假且明确填了 >0 折算数量（如半月在岗折算）→ 计入物资总数并同步核对花名册
                    if ((colorLeave && !textLeave) || gPpeCols.length === 0 || rowPpeSum <= 0) {
            continue;
          }
          const ppeMap = {};
          gPpeCols.forEach(col => {
            const rawQty = parseReqQty(row[col.idx]);
            if (rawQty > 0) {
              const conv = convertMaskQtyByUnit(col.name, rawQty, col.unit || '', row[col.idx]);
              const qty = conv.qty;
              if (!itemMap[col.name]) {
                itemMap[col.name] = { qty: 0, people: 0, unit: conv.unit || col.unit || '', origQty: 0, origUnit: '', unitNote: '', _unitConverted: true };
              }
              itemMap[col.name].qty = roundQty(itemMap[col.name].qty + qty);
              itemMap[col.name].people += 1;
              itemMap[col.name]._unitConverted = true;
              if (conv.converted) {
                itemMap[col.name].origQty = roundQty((itemMap[col.name].origQty || 0) + conv.origQty);
                if (!itemMap[col.name].origUnit) itemMap[col.name].origUnit = conv.origUnit;
                itemMap[col.name].unitNote = `原${U.fmtNum(itemMap[col.name].origQty)}${itemMap[col.name].origUnit}→${U.fmtNum(itemMap[col.name].qty)}个`;
              }
              ppeMap[col.name] = roundQty((ppeMap[col.name] || 0) + qty);
              details.push([fileName, dept, `${name || idRaw}(${leaveCellTxt || '休假折算'})`, col.name, qty]);
            }
          });
          const personRec = { seq, dept, name, idRaw, rem: leaveCellTxt || '休假折算', swappedNote, isCn: isCnLeave, ppeMap };
          people.push(personRec);
          const issueRow = auditSinglePerson(personRec, fileName, expectedCompany);
          if (issueRow) issues.push(issueRow);
          continue;
        }

        activePeople++;
        const isCn = detectIsChinese(name, idRaw);
        if (isCn) cnActive++;
        else idActive++;

                // 规则 ①：逐人劳保列累加（仅保留 >0 的有效物资种类）
        const ppeMap = {};
        if (gPpeCols.length > 0) {
          gPpeCols.forEach(col => {
            const rawQty = parseReqQty(row[col.idx]);
            if (rawQty > 0) {
              const conv = convertMaskQtyByUnit(col.name, rawQty, col.unit || '', row[col.idx]);
              const qty = conv.qty;
              if (!itemMap[col.name]) {
                itemMap[col.name] = { qty: 0, people: 0, unit: conv.unit || col.unit || '', origQty: 0, origUnit: '', unitNote: '', _unitConverted: true };
              }
              itemMap[col.name].qty = roundQty(itemMap[col.name].qty + qty);
              itemMap[col.name].people += 1;
              itemMap[col.name]._unitConverted = true;
              if (conv.converted) {
                itemMap[col.name].origQty = roundQty((itemMap[col.name].origQty || 0) + conv.origQty);
                if (!itemMap[col.name].origUnit) itemMap[col.name].origUnit = conv.origUnit;
                itemMap[col.name].unitNote = `原${U.fmtNum(itemMap[col.name].origQty)}${itemMap[col.name].origUnit}→${U.fmtNum(itemMap[col.name].qty)}个`;
              }
              ppeMap[col.name] = roundQty((ppeMap[col.name] || 0) + qty);
              details.push([fileName, dept, name || idRaw, col.name, qty]);
            }
          });
        }

        const personRec = { seq, dept, name, idRaw, rem: '', swappedNote, isCn, ppeMap };
        people.push(personRec);
        const issueRow = auditSinglePerson(personRec, fileName, expectedCompany);
        if (issueRow) issues.push(issueRow);
      }
    }

    // 规则 ②：依次扫描人员表上方 -> 下方 -> 右侧并排的「通用物资领料申报单」，若存在有效申领明细则以申请表口径为准（并核对与人员累加的差额，绝不重复相加）
    let topSum = minFirstRow > 0 ? extractTopRequisitionItems(aoa, minFirstRow, 0, 0, stdExcludedCols) : { items: {}, excludedTissue: 0 };
    if (Object.keys(topSum.items).length === 0 && lastPersonRow >= 0 && lastPersonRow + 1 < aoa.length) {
      const bottomSum = extractTopRequisitionItems(aoa, aoa.length, lastPersonRow + 1, 0, stdExcludedCols);
      if (Object.keys(bottomSum.items).length > 0) topSum = bottomSum;
    }
    if (Object.keys(topSum.items).length === 0) {
      const rightStartCol = Math.max(
        ...groups.map(g => Math.max(g.iId, g.iName, g.iDept, g.iLeave, ...(g.ppeCols || []).map(p => p.idx)))
      ) + 1;
      const rightSum = extractTopRequisitionItems(aoa, aoa.length, 0, rightStartCol, stdExcludedCols);
      if (Object.keys(rightSum.items).length > 0) topSum = rightSum;
    }
    excludedTissueCols += topSum.excludedTissue;
    let qtySource = '人员表累加';
    let qtyDiffNote = '';
    const reqMetaMap = {};

    if (Object.keys(topSum.items).length > 0) {
      const personSumByCat = new Map();
      Object.entries(itemMap).forEach(([rawName, info]) => {
        const cat = normalizePpeCategory(rawName);
        if (!cat) return;
        personSumByCat.set(cat, roundQty((personSumByCat.get(cat) || 0) + (info.qty || 0)));
      });
      const reqSumByCat = new Map();
      const nextItemMap = {};
      Object.entries(topSum.items).forEach(([k, v]) => {
        nextItemMap[k] = {
          qty: v.qty,
          people: activePeople,
          code: v.code || '',
          unit: v.unit || '',
          spec: v.spec || '',
          person: v.person || '',
          remark: v.remark || '',
          origQty: v.origQty || 0,
          origUnit: v.origUnit || '',
          unitNote: v.unitNote || '',
          _unitConverted: Boolean(v._unitConverted)
        };
        const cat = normalizePpeCategory(k);
        if (cat) {
          reqSumByCat.set(cat, roundQty((reqSumByCat.get(cat) || 0) + (v.qty || 0)));
          if (!reqMetaMap[cat]) {
            reqMetaMap[cat] = { code: '', unit: '', spec: '', person: '', remark: '', unitNote: '' };
          }
          if (v.code && !reqMetaMap[cat].code) reqMetaMap[cat].code = v.code;
          if (v.unit && !reqMetaMap[cat].unit) reqMetaMap[cat].unit = v.unit;
          if (v.spec && !reqMetaMap[cat].spec) reqMetaMap[cat].spec = v.spec;
          if (v.person && !reqMetaMap[cat].person) reqMetaMap[cat].person = v.person;
          if (v.remark && !reqMetaMap[cat].remark) reqMetaMap[cat].remark = v.remark;
          if (v.unitNote) reqMetaMap[cat].unitNote = reqMetaMap[cat].unitNote ? `${reqMetaMap[cat].unitNote}，${v.unitNote}` : v.unitNote;
        }
      });
      Object.keys(itemMap).forEach(k => delete itemMap[k]);
      Object.entries(nextItemMap).forEach(([k, v]) => { itemMap[k] = v; });
      qtySource = '申请表';

      if (personSumByCat.size > 0) {
        const diffs = [];
        const allDiffCats = new Set([...reqSumByCat.keys(), ...personSumByCat.keys()]);
        allDiffCats.forEach(cat => {
          const rq = roundQty(reqSumByCat.get(cat) || 0);
          const pq = roundQty(personSumByCat.get(cat) || 0);
          if (Math.abs(rq - pq) > 0.001) {
            diffs.push(`${cat}: 申请${U.fmtNum(rq)} vs 人员累加${U.fmtNum(pq)}`);
          }
        });
        if (diffs.length > 0) {
          qtyDiffNote = `${diffs.join('；')}，已按申请表口径`;
        }
      }
    } else {
      Object.entries(itemMap).forEach(([rawName, info]) => {
        const cat = normalizePpeCategory(rawName);
        if (!cat || !info) return;
        if (!reqMetaMap[cat]) reqMetaMap[cat] = { code: '', unit: '', spec: '', person: '', remark: '', unitNote: '' };
        if (info.unit && !reqMetaMap[cat].unit) reqMetaMap[cat].unit = info.unit;
        if (info.unitNote) reqMetaMap[cat].unitNote = reqMetaMap[cat].unitNote ? `${reqMetaMap[cat].unitNote}，${info.unitNote}` : info.unitNote;
      });
    }

    if (activePeople === 0 && leaveSkipped === 0) return null;
    return {
      fileName,
      sheetName: sn,
      expectedCompany,
      activePeople,
      cnActive,
      idActive,
      leaveSkipped,
      cnLeave,
      idLeave,
      excludedTissueCols,
      groupCount: groups.length,
      itemMap,
      people,
      issues,
      details,
      qtySource,
      qtyDiffNote,
      reqMetaMap
    };
  }

  /** 按 w.selectedSheets 实时合并各子表(Sheet)数据，刷新页面后依然可随时勾选/取消子表重算 */
  function applySelectedSheets(w) {
    if (!w || !w.sheetsData || typeof w.sheetsData !== 'object') return w;
    migrateWorkshopMaskUnits(w);
    const order = Array.isArray(w.availableSheets) && w.availableSheets.length
      ? w.availableSheets
      : Object.keys(w.sheetsData);
    const selSet = new Set((w.selectedSheets || []).filter(sn => Boolean(w.sheetsData[sn])));
    const chosen = order.filter(sn => selSet.has(sn));
    w.selectedSheets = chosen;

    w.sheetName = chosen.length ? chosen.join(' + ') : '未选子表';
    w.activePeople = 0;
    w.cnActive = 0;
    w.idActive = 0;
    w.leaveSkipped = 0;
    w.cnLeave = 0;
    w.idLeave = 0;
    w.excludedTissueCols = 0;
    w.groupCount = 0;
    w.itemMap = {};
    w.people = [];
    w.issues = [];
    w.details = [];
    w.qtySource = '人员表累加';
    w.qtyDiffNote = '';
    w.reqMetaMap = {};

    let hasInlineReq = false;
    let sheetExternalReq = null;
    const diffNotes = [];

    chosen.forEach(sn => {
      const p = w.sheetsData[sn];
      if (!p) return;
      if (!sheetExternalReq && p.externalReq && Object.keys(p.externalReq.items || {}).length > 0) {
        sheetExternalReq = p.externalReq;
      }
      w.activePeople += p.activePeople || 0;
      w.cnActive += p.cnActive || 0;
      w.idActive += p.idActive || 0;
      w.leaveSkipped += p.leaveSkipped || 0;
      w.cnLeave += p.cnLeave || 0;
      w.idLeave += p.idLeave != null ? p.idLeave : ((p.leaveSkipped || 0) - (p.cnLeave || 0));
      w.excludedTissueCols += p.excludedTissueCols || 0;
      w.groupCount = Math.max(w.groupCount, p.groupCount || 1);
      Object.entries(p.itemMap || {}).forEach(([k, v]) => {
        if (!w.itemMap[k]) w.itemMap[k] = { qty: 0, people: 0, code: '', unit: '', spec: '', person: '', remark: '', origQty: 0, origUnit: '', unitNote: '', _unitConverted: Boolean(v._unitConverted) };
        w.itemMap[k].qty = roundQty(w.itemMap[k].qty + (v.qty || 0));
        w.itemMap[k].people += v.people || 0;
        if (v.origQty) w.itemMap[k].origQty = roundQty((w.itemMap[k].origQty || 0) + v.origQty);
        if (v.origUnit && !w.itemMap[k].origUnit) w.itemMap[k].origUnit = v.origUnit;
        if (v.unitNote) w.itemMap[k].unitNote = w.itemMap[k].unitNote ? `${w.itemMap[k].unitNote}，${v.unitNote}` : v.unitNote;
        if (v._unitConverted) w.itemMap[k]._unitConverted = true;
        if (v.code && !w.itemMap[k].code) w.itemMap[k].code = v.code;
        if (v.unit && !w.itemMap[k].unit) w.itemMap[k].unit = v.unit;
        if (v.spec && !w.itemMap[k].spec) w.itemMap[k].spec = v.spec;
        if (v.person && !w.itemMap[k].person) w.itemMap[k].person = v.person;
        if (v.remark && !w.itemMap[k].remark) w.itemMap[k].remark = v.remark;
      });
      Object.entries(p.reqMetaMap || {}).forEach(([cat, meta]) => {
        if (!w.reqMetaMap[cat]) w.reqMetaMap[cat] = { code: '', unit: '', spec: '', person: '', remark: '', unitNote: '' };
        if (meta && meta.code && !w.reqMetaMap[cat].code) w.reqMetaMap[cat].code = meta.code;
        if (meta && meta.unit && !w.reqMetaMap[cat].unit) w.reqMetaMap[cat].unit = meta.unit;
        if (meta && meta.spec && !w.reqMetaMap[cat].spec) w.reqMetaMap[cat].spec = meta.spec;
        if (meta && meta.person && !w.reqMetaMap[cat].person) w.reqMetaMap[cat].person = meta.person;
        if (meta && meta.remark && !w.reqMetaMap[cat].remark) w.reqMetaMap[cat].remark = meta.remark;
        if (meta && meta.unitNote) w.reqMetaMap[cat].unitNote = w.reqMetaMap[cat].unitNote ? `${w.reqMetaMap[cat].unitNote}，${meta.unitNote}` : meta.unitNote;
      });
      if (p.qtySource === '申请表' || p.qtySource === '独立申请子表') hasInlineReq = true;
      if (p.qtyDiffNote) diffNotes.push(chosen.length > 1 ? `[${sn}] ${p.qtyDiffNote}` : p.qtyDiffNote);
      (p.people || []).forEach(x => w.people.push(x));
      (p.issues || []).forEach(x => w.issues.push(x));
      (p.details || []).forEach(x => w.details.push(x));
    });

    let activeExternalReq = (w.externalReq && Object.keys(w.externalReq.items || {}).length > 0)
      ? w.externalReq
      : sheetExternalReq;
    if (!activeExternalReq && Array.isArray(w.pureReqSheets) && w.pureReqSheets.length > 0) {
      const pureList = w.pureReqSheets;
      let bestPure = pureList[0];
      if (pureList.length > 1) {
        const chosenText = chosen.join(' ').toLowerCase();
        bestPure = pureList.slice().sort((a, b) => {
          const sa = (chosenText.includes(String(a.sheetName || '').toLowerCase()) ? 100 : 0) + Object.keys(a.items || {}).length;
          const sb = (chosenText.includes(String(b.sheetName || '').toLowerCase()) ? 100 : 0) + Object.keys(b.items || {}).length;
          return sb - sa;
        })[0];
      }
      if (bestPure && Object.keys(bestPure.items || {}).length > 0) {
        activeExternalReq = {
          sheetName: bestPure.sheetName || '',
          items: bestPure.items,
          excludedTissue: bestPure.excludedTissue || 0
        };
      }
    }
    if (activeExternalReq) w.externalReq = activeExternalReq;

    if (hasInlineReq) {
      w.qtySource = '申请表';
      w.qtyDiffNote = diffNotes.join(' | ');
    } else if (activeExternalReq && Object.keys(activeExternalReq.items || {}).length > 0 && chosen.length > 0) {
      const personSumByCat = new Map();
      Object.entries(w.itemMap || {}).forEach(([rawName, info]) => {
        const cat = normalizePpeCategory(rawName);
        if (!cat) return;
        personSumByCat.set(cat, roundQty((personSumByCat.get(cat) || 0) + (info.qty || 0)));
      });
      const reqSumByCat = new Map();
      const nextItemMap = {};
      w.reqMetaMap = {};
      Object.entries(activeExternalReq.items || {}).forEach(([k, v]) => {
        nextItemMap[k] = {
          qty: v.qty,
          people: w.activePeople,
          code: v.code || '',
          unit: v.unit || '',
          spec: v.spec || '',
          person: v.person || '',
          remark: v.remark || '',
          origQty: v.origQty || 0,
          origUnit: v.origUnit || '',
          unitNote: v.unitNote || '',
          _unitConverted: Boolean(v._unitConverted)
        };
        const cat = normalizePpeCategory(k);
        if (cat) {
          reqSumByCat.set(cat, roundQty((reqSumByCat.get(cat) || 0) + (v.qty || 0)));
          if (!w.reqMetaMap[cat]) w.reqMetaMap[cat] = { code: '', unit: '', spec: '', person: '', remark: '', unitNote: '' };
          if (v.code && !w.reqMetaMap[cat].code) w.reqMetaMap[cat].code = v.code;
          if (v.unit && !w.reqMetaMap[cat].unit) w.reqMetaMap[cat].unit = v.unit;
          if (v.spec && !w.reqMetaMap[cat].spec) w.reqMetaMap[cat].spec = v.spec;
          if (v.person && !w.reqMetaMap[cat].person) w.reqMetaMap[cat].person = v.person;
          if (v.remark && !w.reqMetaMap[cat].remark) w.reqMetaMap[cat].remark = v.remark;
          if (v.unitNote && !w.reqMetaMap[cat].unitNote) w.reqMetaMap[cat].unitNote = v.unitNote;
        }
      });
      if (activeExternalReq.reqMetaMap) {
        Object.entries(activeExternalReq.reqMetaMap).forEach(([cat, meta]) => {
          if (!w.reqMetaMap[cat]) w.reqMetaMap[cat] = { code: '', unit: '', spec: '', person: '', remark: '', unitNote: '' };
          if (meta && meta.code && !w.reqMetaMap[cat].code) w.reqMetaMap[cat].code = meta.code;
          if (meta && meta.unit && !w.reqMetaMap[cat].unit) w.reqMetaMap[cat].unit = meta.unit;
          if (meta && meta.spec && !w.reqMetaMap[cat].spec) w.reqMetaMap[cat].spec = meta.spec;
          if (meta && meta.person && !w.reqMetaMap[cat].person) w.reqMetaMap[cat].person = meta.person;
          if (meta && meta.remark && !w.reqMetaMap[cat].remark) w.reqMetaMap[cat].remark = meta.remark;
          if (meta && meta.unitNote && !w.reqMetaMap[cat].unitNote) w.reqMetaMap[cat].unitNote = meta.unitNote;
        });
      }
      w.itemMap = nextItemMap;
      w.excludedTissueCols += activeExternalReq.excludedTissue || 0;
      w.qtySource = '独立申请子表';
      if (personSumByCat.size > 0) {
        const diffs = [];
        const allDiffCats = new Set([...reqSumByCat.keys(), ...personSumByCat.keys()]);
        allDiffCats.forEach(cat => {
          const rq = roundQty(reqSumByCat.get(cat) || 0);
          const pq = roundQty(personSumByCat.get(cat) || 0);
          if (Math.abs(rq - pq) > 0.001) {
            diffs.push(`${cat}: 申请${U.fmtNum(rq)} vs 人员累加${U.fmtNum(pq)}`);
          }
        });
        if (diffs.length > 0) {
          w.qtyDiffNote = `${diffs.join('；')}，已按申请表口径`;
        }
      }
    }
    return w;
  }

  /** 解析工作簿全部子表(Sheet)并缓存至 sheetsData，默认勾选可见且非汇总/纸巾子表（自动去重同源双子表），支持独立纯申请表子表 */
  function buildWorkshopFromParsed(parsed, forcedSheetName = '', forcedCompany = '') {
    const fileName = parsed.fileName;
    const wbMetaSheets = (parsed.wb && parsed.wb.Workbook && parsed.wb.Workbook.Sheets) || [];
    const hiddenSheetSet = new Set();
    parsed.sheetNames.forEach((sn, idx) => {
      const h = wbMetaSheets[idx] && wbMetaSheets[idx].Hidden;
      if (h === 1 || h === 2) hiddenSheetSet.add(sn);
    });
    const availableSheets = parsed.sheetNames.filter(sn => (parsed.sheets[sn] || []).length >= 2);
    const firstSheetTop = (parsed.sheets[availableSheets[0] || parsed.sheetNames[0]] || []).slice(0, 8).flat().map(v => U.cleanStr(v)).filter(Boolean).join(' ');     const targetCompany = forcedCompany || detectCompanyFromText(fileName, detectCompanyFromText(firstSheetTop, state.activeCompany || 'HJF'));

    const sheetsData = {};
    const candSelected = [];
    const pureReqSheets = [];
    const visibleSheets = availableSheets.filter(sn => !hiddenSheetSet.has(sn));
    const visibleSet = new Set(visibleSheets.length > 0 ? visibleSheets : availableSheets);

    for (const sn of availableSheets) {
      const aoa = parsed.sheets[sn] || [];
      const rawWs = parsed.wb && parsed.wb.Sheets ? parsed.wb.Sheets[sn] : null;
      const part = parseWorkshopSheet(aoa, rawWs, sn, fileName, targetCompany);
      if (part && (part.activePeople + part.leaveSkipped) > 0) {
        sheetsData[sn] = {
          sheetName: sn,
          activePeople: part.activePeople,
          cnActive: part.cnActive,
          idActive: part.idActive,
          leaveSkipped: part.leaveSkipped,
          cnLeave: part.cnLeave || 0,
          idLeave: part.idLeave || 0,
          excludedTissueCols: part.excludedTissueCols,
          groupCount: part.groupCount,
          itemMap: part.itemMap,
          people: part.people,
          issues: part.issues,
          details: part.details,
          qtySource: part.qtySource || '人员表累加',
          qtyDiffNote: part.qtyDiffNote || '',
          reqMetaMap: part.reqMetaMap || {}
        };
        if (visibleSet.has(sn) && !SKIP_SHEET_RE.test(sn.trim())) {
          candSelected.push(sn);
        }
      } else if (visibleSet.has(sn)) {
        const snTrim = sn.trim();
        const isHardSkipReq = /纸巾|抽纸|卷纸|卫生纸|无ID信息|问题人员名单|车间物资明细|发放标准|领用标准|参考标准|备份|副本|草稿|^(汇总|总汇总|总数量|总计|合计|统计|copy|draft|standar)/i.test(snTrim)
          || (/模板|template/i.test(snTrim) && !/领料|申领|申请|领用|requisition/i.test(snTrim));
        if (!isHardSkipReq) {
          const reqRes = extractTopRequisitionItems(aoa, 0);
          if (Object.keys(reqRes.items || {}).length > 0) {
            pureReqSheets.push({
              sheetName: sn,
              items: reqRes.items,
              excludedTissue: reqRes.excludedTissue || 0
            });
          }
        }
      }
    }

    // 若整个工作簿只有纯申请表子表、无逐人名单，也允许兜底导入以便生成出库表
    if (Object.keys(sheetsData).length === 0 && pureReqSheets.length > 0) {
      const pr = pureReqSheets[0];
      const itemMap = {};
      const reqMetaMap = {};
      Object.entries(pr.items || {}).forEach(([k, v]) => {
        itemMap[k] = {
          qty: v.qty,
          people: 0,
          code: v.code || '',
          unit: v.unit || '',
          spec: v.spec || '',
          person: v.person || '',
          remark: v.remark || '',
          origQty: v.origQty || 0,
          origUnit: v.origUnit || '',
          unitNote: v.unitNote || '',
          _unitConverted: Boolean(v._unitConverted)
        };
        const cat = normalizePpeCategory(k);
        if (cat) {
          if (!reqMetaMap[cat]) reqMetaMap[cat] = { code: '', unit: '', spec: '', person: '', remark: '', unitNote: '' };
          if (v.code && !reqMetaMap[cat].code) reqMetaMap[cat].code = v.code;
          if (v.unit && !reqMetaMap[cat].unit) reqMetaMap[cat].unit = v.unit;
          if (v.spec && !reqMetaMap[cat].spec) reqMetaMap[cat].spec = v.spec;
          if (v.person && !reqMetaMap[cat].person) reqMetaMap[cat].person = v.person;
          if (v.remark && !reqMetaMap[cat].remark) reqMetaMap[cat].remark = v.remark;
          if (v.unitNote) reqMetaMap[cat].unitNote = reqMetaMap[cat].unitNote ? `${reqMetaMap[cat].unitNote}，${v.unitNote}` : v.unitNote;
        }
      });
      sheetsData[pr.sheetName] = {
        sheetName: pr.sheetName,
        activePeople: 0,
        cnActive: 0,
        idActive: 0,
        leaveSkipped: 0,
        cnLeave: 0,
        idLeave: 0,
        excludedTissueCols: pr.excludedTissue || 0,
        groupCount: 1,
        itemMap,
        people: [],
        issues: [],
        details: [],
        qtySource: '独立申请子表',
        qtyDiffNote: '',
        reqMetaMap
      };
      candSelected.push(pr.sheetName);
    }

    const validSheetNames = Object.keys(sheetsData);
    if (!validSheetNames.length) {
      throw new Error(`[${fileName}] 未在工作表中扫描到有效员工工号（如 F07235024 / 211203001），请检查表格`);
    }

    // 去重同源双子表（人数 + 人员 ID 集合重合度 >= 80% 时仅默认勾选信息最全的 1 张，防止 2× 重复累加）
    const defaultSelected = [];
    const getSheetIdSet = sn => {
      const p = sheetsData[sn];
      const set = new Set();
      ((p && p.people) || []).forEach(x => {
        const k = normId(x.idRaw) || U.cleanStr(x.name).toLowerCase();
        if (k) set.add(k);
      });
      return set;
    };
    const getSheetScore = sn => {
      const p = sheetsData[sn];
      if (!p) return -1;
      const ppeItemCnt = Object.keys(p.itemMap || {}).length;
      const ppePeopleCnt = (p.people || []).filter(x => Object.keys(x.ppeMap || {}).length > 0).length;
      return (p.qtySource === '申请表' ? 10000 : 0) + ppeItemCnt * 100 + ppePeopleCnt + (p.activePeople || 0) * 0.01;
    };
    const clusters = [];
    candSelected.forEach(sn => {
      const sSet = getSheetIdSet(sn);
      let matchedCluster = null;
      if (sSet.size > 0) {
        for (const cl of clusters) {
          const repSet = cl.idSet;
          if (repSet.size === 0) continue;
          let inter = 0;
          sSet.forEach(k => { if (repSet.has(k)) inter++; });
          const maxSz = Math.max(sSet.size, repSet.size);
          if (maxSz > 0 && inter / maxSz >= 0.8) {
            matchedCluster = cl;
            break;
          }
        }
      }
      if (matchedCluster) matchedCluster.sheets.push(sn);
      else clusters.push({ idSet: sSet, sheets: [sn] });
    });
    clusters.forEach(cl => {
      if (cl.sheets.length === 1) {
        defaultSelected.push(cl.sheets[0]);
      } else {
        let bestSn = cl.sheets[0];
        let bestScore = getSheetScore(bestSn);
        for (let i = 1; i < cl.sheets.length; i++) {
          const sc = getSheetScore(cl.sheets[i]);
          if (sc > bestScore) {
            bestScore = sc;
            bestSn = cl.sheets[i];
          }
        }
        defaultSelected.push(bestSn);
      }
    });

    let selectedSheets;
    if (forcedSheetName) {
      if (!sheetsData[forcedSheetName]) {
        throw new Error(`工作表 [${forcedSheetName}] 中未扫描到有效工号/人员记录`);
      }
      selectedSheets = [forcedSheetName];
    } else {
      selectedSheets = defaultSelected.length > 0 ? defaultSelected : [validSheetNames[0]];
    }

    let externalReq = null;
    if (pureReqSheets.length > 0) {
      let bestPure = pureReqSheets[0];
      if (pureReqSheets.length > 1) {
        const selText = selectedSheets.join(' ').toLowerCase();
        bestPure = pureReqSheets.slice().sort((a, b) => {
          const sa = (selText.includes(String(a.sheetName || '').toLowerCase()) ? 100 : 0) + Object.keys(a.items || {}).length;
          const sb = (selText.includes(String(b.sheetName || '').toLowerCase()) ? 100 : 0) + Object.keys(b.items || {}).length;
          return sb - sa;
        })[0];
      }
      const extMetaMap = {};
      Object.entries(bestPure.items || {}).forEach(([k, v]) => {
        const cat = normalizePpeCategory(k);
        if (!cat) return;
        if (!extMetaMap[cat]) extMetaMap[cat] = { code: '', unit: '', spec: '', person: '', remark: '', unitNote: '' };
        if (v.code && !extMetaMap[cat].code) extMetaMap[cat].code = v.code;
        if (v.unit && !extMetaMap[cat].unit) extMetaMap[cat].unit = v.unit;
        if (v.spec && !extMetaMap[cat].spec) extMetaMap[cat].spec = v.spec;
        if (v.person && !extMetaMap[cat].person) extMetaMap[cat].person = v.person;
        if (v.remark && !extMetaMap[cat].remark) extMetaMap[cat].remark = v.remark;
        if (v.unitNote) extMetaMap[cat].unitNote = extMetaMap[cat].unitNote ? `${extMetaMap[cat].unitNote}，${v.unitNote}` : v.unitNote;
      });
      externalReq = {
        sheetName: bestPure.sheetName,
        items: bestPure.items,
        reqMetaMap: extMetaMap,
        excludedTissue: bestPure.excludedTissue || 0
      };
      selectedSheets.forEach(sn => {
        if (sheetsData[sn] && sheetsData[sn].qtySource !== '申请表') {
          sheetsData[sn].externalReq = externalReq;
        }
      });
    }

    const workshop = {
      fileName,
      sheetName: '',
      availableSheets,
      selectedSheets,
      sheetsData,
      pureReqSheets,
      externalReq,
      expectedCompany: targetCompany,
      activePeople: 0,
      cnActive: 0,
      idActive: 0,
      leaveSkipped: 0,
      cnLeave: 0,
      idLeave: 0,
      excludedTissueCols: 0,
      groupCount: 0,
      itemMap: {},
      people: [],
      issues: [],
      details: [],
      qtySource: '人员表累加',
      qtyDiffNote: '',
      reqMetaMap: {}
    };
    return applySelectedSheets(workshop);
  }

  async function loadWorkshopFiles(fileList, forcedCompany = '') {
    const files = Array.from(fileList || []);
    if (!files.length) return;
    let okCnt = 0;
    let lastLoadedName = '';
    const errs = [];
    const targetCompany = forcedCompany || state.activeCompany || 'HJF';

    for (const f of files) {
      try {
        const parsed = await U.readSpreadsheet(f);
        sessionWorkbooks.set(f.name, parsed);
        const res = buildWorkshopFromParsed(parsed, '', targetCompany);
        const idx = state.workshops.findIndex(w => w.fileName === res.fileName);
        if (idx >= 0) state.workshops[idx] = res;
        else state.workshops.push(res);
        lastLoadedName = res.fileName;
        okCnt++;
      } catch (e) {
        errs.push(`${f.name}: ${e.message}`);
      }
    }

    // 单份导入时自动锁定单看该文件；批量导入时保留当前有效勾选
    if (files.length === 1 && lastLoadedName) {
      state.selectedWorkshops = [lastLoadedName];
    }
    syncWorkshopFilter();
    state.page = 1;
    persistState();
    if (errs.length) {
      U.toast(`导入完成：成功 ${okCnt} 份，失败 ${errs.length} 份（${errs[0]}）`, 'warn');
    } else if (files.length === 1 && lastLoadedName) {
      U.toast(`已导入并切换单看：${lastLoadedName}（累计 ${state.workshops.length} 份）`, 'success');
    } else {
      U.toast(`批量导入成功：本次处理 ${okCnt} 份，累计已载入 ${state.workshops.length} 个车间劳保表`, 'success');
    }
  }

  function removeWorkshopFile(fileName, root) {
    const idx = state.workshops.findIndex(w => w.fileName === fileName);
    if (idx < 0) return;
    const [removed] = state.workshops.splice(idx, 1);
    if (removed && WB.Trash) {
      WB.Trash.push({
        modId: 'mod_laobao', modLabel: '劳保发放统计', company: removed.expectedCompany || 'HJF',
        category: 'lb_workshop',
        title: `移除劳保车间表：${removed.fileName}`,
        summary: `归属：${removed.expectedCompany || 'HJF'} · 有效行 ${(removed.records || []).length} 条`,
        count: 1,
        restoreAction: 'lb_workshops',
        locateHint: { viewMode: 'workshops' },
        payload: { workshops: [removed] }
      });
    }
    sessionWorkbooks.delete(fileName);
    state.selectedWorkshops = (state.selectedWorkshops || []).filter(fn => fn !== fileName);
    syncWorkshopFilter();
    state.page = 1;
    persistState();
    renderModule(root);
    U.toast(`已移除单个车间表：${fileName}`, 'info');
  }

  function getAggregatedView() {
    syncWorkshopFilter();
    const deskGroup = (state.deskGroup === 'A' || state.deskGroup === 'B') ? state.deskGroup : 'ALL';
    const deskWorkshops = state.workshops.filter(w => {
      const c = w.expectedCompany || 'HJF';
      if (deskGroup === 'A') return !DESK_B_COS.has(c);
      if (deskGroup === 'B') return DESK_B_COS.has(c);
      return true;
    });
    const selSet = new Set(state.selectedWorkshops || []);
    const scoped = selSet.size === 0
      ? deskWorkshops
      : deskWorkshops.filter(w => selSet.has(w.fileName));

    let activePeople = 0, cnActive = 0, idActive = 0, leaveSkipped = 0;
    const itemTotals = new Map();
    const allIssues = [];
    const allDetails = [];
    const extraCatSet = new Set();
    const stdSet = new Set(STANDARD_PPE_CATEGORIES);

    // 按标准分类归一化每个车间的劳保数量，同时统计中/印请假、离职、问题人数
    const perWsNormalized = scoped.map(w => {
      activePeople += w.activePeople;
      cnActive += w.cnActive;
      idActive += w.idActive;
      leaveSkipped += w.leaveSkipped;

      const wsCatQty = new Map();
      Object.entries(w.itemMap || {}).forEach(([rawName, info]) => {
        const cat = normalizePpeCategory(rawName);
        if (!cat) return;
        if (!stdSet.has(cat) && (info.qty || 0) > 0) extraCatSet.add(cat);
        wsCatQty.set(cat, (wsCatQty.get(cat) || 0) + (info.qty || 0));

        if (!itemTotals.has(cat)) itemTotals.set(cat, { qty: 0, people: 0 });
        const acc = itemTotals.get(cat);
        acc.qty += info.qty || 0;
        acc.people += info.people || 0;
      });

      let cnResign = 0, idResign = 0, cnIssues = 0, idIssues = 0;
      (w.issues || []).forEach(r => {
        allIssues.push(r);
        const side = r[5] || '';
        const type = r[6] || '';
        if (side === '中方') {
          cnIssues++;
          if (/离职/.test(type)) cnResign++;
        } else {
          idIssues++;
          if (/离职/.test(type)) idResign++;
        }
      });
      (w.details || []).forEach(r => {
        const dCat = normalizePpeCategory(r[3]);
        if (!dCat) return;
        allDetails.push([r[0], r[1], r[2], dCat, r[4]]);
      });

      const cnLeaveVal = w.cnLeave || 0;
      const idLeaveVal = w.idLeave != null ? w.idLeave : Math.max(0, (w.leaveSkipped || 0) - cnLeaveVal);

      return {
        w,
        label: extractWorkshopLabel(w.fileName),
        cnLeaveVal,
        idLeaveVal,
        cnResign,
        idResign,
        cnIssues,
        idIssues,
        wsCatQty
      };
    });

    const extraCats = Array.from(extraCatSet).sort((a, b) => a.localeCompare(b, 'zh-CN'));
    const allCats = [...STANDARD_PPE_CATEGORIES, ...extraCats];

    const itemRows = allCats
      .filter(cat => itemTotals.has(cat) && (itemTotals.get(cat).qty || 0) > 0)
      .map(cat => [cat, U.fmtNum(itemTotals.get(cat).qty), itemTotals.get(cat).people]);

    // 确定矩阵首列表头（单一公司显示该公司名，混合显示 公司 / 车间）
    const coSet = new Set(scoped.map(w => w.expectedCompany || 'HJF'));
    const isMixedCo = coSet.size > 1;
    const firstColTitle = !isMixedCo ? Array.from(coSet)[0] : '公司 / 车间';
    const matrixHeaders = [
      firstColTitle, '总人数', '中方总人数', '印方总人数',
      '印方请假', '中方请假', '中方离职', '印方离职',
      '中方问题人数', '印方问题人数',
      ...allCats
    ];
    const matrixNumCols = [];
    for (let i = 1; i < matrixHeaders.length; i++) matrixNumCols.push(i);

    const buildMatrixRowFromRec = (rec, vecAcc) => {
      const { w, label, cnLeaveVal, idLeaveVal, cnResign, idResign, cnIssues, idIssues, wsCatQty } = rec;
      const co = w.expectedCompany || 'HJF';
      const dispLabel = isMixedCo ? `[${co}] ${label}` : label;
      const baseNums = [
        w.activePeople || 0,
        w.cnActive || 0,
        w.idActive || 0,
        idLeaveVal,
        cnLeaveVal,
        cnResign,
        idResign,
        cnIssues,
        idIssues
      ];
      const row = [dispLabel, ...baseNums];
      baseNums.forEach((v, idx) => { vecAcc[idx + 1] += v; });
      allCats.forEach((cat, cIdx) => {
        const q = wsCatQty.get(cat) || 0;
        vecAcc[10 + cIdx] = roundQty(vecAcc[10 + cIdx] + q);
        row.push(q > 0 ? U.fmtNum(q) : '');
      });
      return row;
    };
    const makeSumRow = (title, vec) => {
      const r = [title];
      for (let i = 1; i < matrixHeaders.length; i++) {
        r.push(i >= 10 ? (vec[i] > 0 ? U.fmtNum(roundQty(vec[i])) : '') : vec[i]);
      }
      return r;
    };

    const totalsVec = new Array(matrixHeaders.length).fill(0);
    const matrixRows = [];
    if (isMixedCo) {
      const hjfRecs = perWsNormalized.filter(rec => (rec.w.expectedCompany || 'HJF') !== 'OST');
      const ostRecs = perWsNormalized.filter(rec => (rec.w.expectedCompany || 'HJF') === 'OST');
      const hjfVec = new Array(matrixHeaders.length).fill(0);
      const ostVec = new Array(matrixHeaders.length).fill(0);
      hjfRecs.forEach(rec => matrixRows.push(buildMatrixRowFromRec(rec, hjfVec)));
      if (hjfRecs.length > 0) matrixRows.push(makeSumRow('HJF 小计', hjfVec));
      ostRecs.forEach(rec => matrixRows.push(buildMatrixRowFromRec(rec, ostVec)));
      if (ostRecs.length > 0) matrixRows.push(makeSumRow('OST 小计', ostVec));
      for (let i = 1; i < matrixHeaders.length; i++) totalsVec[i] = roundQty(hjfVec[i] + ostVec[i]);
      if (matrixRows.length > 0) matrixRows.push(makeSumRow('总合计', totalsVec));
    } else {
      perWsNormalized.forEach(rec => matrixRows.push(buildMatrixRowFromRec(rec, totalsVec)));
      if (matrixRows.length > 0) matrixRows.push(makeSumRow('合计', totalsVec));
    }

        // ==================== 独立扣减引擎（绝不改写原未扣减数据） ====================
    let hasOldWsWithoutPpeMap = false;
    const perWsDed = perWsNormalized.map(rec => {
      const dedWsCatQty = new Map();
      rec.wsCatQty.forEach((q, cat) => dedWsCatQty.set(cat, roundQty(q)));
      return {
        rec,
        w: rec.w,
        label: rec.label,
        dedWsCatQty,
        deductCnt: 0,
        actualPeople: rec.w.activePeople || 0,
        actualCn: rec.w.cnActive || 0,
        actualId: rec.w.idActive || 0
      };
    });

    const getFallbackPpeMap = (w, p) => {
      const map = {};
      const pName = U.cleanStr(p.name);
      const pId = normId(p.idRaw);
      (w.details || []).forEach(r => {
        const disp = U.cleanStr(r[2]);
        const match = (pName && (disp === pName || disp.startsWith(pName + '(')))
          || (!pName && pId && (disp === pId || disp.startsWith(pId + '(')));
        if (match && r[3] && Number(r[4]) > 0) {
          map[r[3]] = (map[r[3]] || 0) + Number(r[4]);
        }
      });
      return map;
    };

    const wsPeopleEntries = [];
    perWsDed.forEach(wsObj => {
      const w = wsObj.w;
      const fileLower = String(w.fileName || '').toLowerCase();
      const labelLower = String(wsObj.label || '').toLowerCase();
      (w.people || []).forEach((p, pIdx) => {
        if (p && p.ppeMap === undefined) hasOldWsWithoutPpeMap = true;
        wsPeopleEntries.push({
          wsObj,
          w,
          fileLower,
          labelLower,
          p,
          pIdx,
          pKey: `${w.fileName}#${pIdx}`,
          pId: normId(p.idRaw),
          pNameNorm: normDeductName(p.name),
          pLatinCompact: normDeductLatinCompact(p.name)
        });
      });
    });

    const deductTargets = [];
    const seenTargetKeys = new Set();
    (state.deductEntries || []).forEach(e => {
      const tFile = String(e.fileName || '').trim();
      const tId = normId(e.idRaw);
      let tName = U.cleanStr(e.name);
      if (tName === '(缺姓名)') tName = '';
      if (!tId && !tName) return;
      const tk = `${tFile.toLowerCase()}||${tId}||${normDeductName(tName)}`;
      if (seenTargetKeys.has(tk)) return;
      seenTargetKeys.add(tk);
      deductTargets.push({
        fileName: tFile,
        seq: e.seq || '',
        dept: e.dept || '',
        name: tName,
        idRaw: tId,
        side: e.side || '',
        reason: e.reason || e.source || '导入名单',
        source: e.source || '导入名单'
      });
    });
    (state.deductManualKeys || []).forEach(k => {
      const parts = String(k || '').split('||');
      const tFile = String(parts[0] || '').trim();
      const tId = normId(parts[1] || '');
      let tName = U.cleanStr(parts[2] || '');
      if (tName === '(缺姓名)') tName = '';
      if (!tId && !tName) return;
      const tk = `${tFile.toLowerCase()}||${tId}||${normDeductName(tName)}`;
      if (seenTargetKeys.has(tk)) return;
      seenTargetKeys.add(tk);
      deductTargets.push({
        fileName: tFile,
        seq: '',
        dept: '',
        name: tName,
        idRaw: tId,
        side: '',
        reason: '手动勾选不提供',
        source: '手动勾选'
      });
    });

    const deductedSet = new Set();
    const dedTotalCatQty = new Map();
    const dedDetailRows = [];
    let deductTotalMatched = 0;
    let deductTotalUnmatched = 0;

    deductTargets.forEach(d => {
      const dFileLower = d.fileName.toLowerCase();
      const dId = d.idRaw;
      const dNameNorm = normDeductName(d.name);
      const dLatinCompact = normDeductLatinCompact(d.name);
      const fileMatches = e => Boolean(dFileLower) && (e.fileLower === dFileLower || e.labelLower === dFileLower);
      const nameMatches = e => Boolean(
        (dNameNorm && e.pNameNorm === dNameNorm)
        || (dLatinCompact.length >= 5 && e.pLatinCompact === dLatinCompact)
      );

      let matched = null;
      if (dFileLower && dId) {
        matched = wsPeopleEntries.find(e => !deductedSet.has(e.pKey) && fileMatches(e) && e.pId === dId) || null;
      }
      if (!matched && dId) {
        matched = wsPeopleEntries.find(e => !deductedSet.has(e.pKey) && e.pId === dId) || null;
      }
      if (!matched) {
        if (dFileLower) {
          matched = wsPeopleEntries.find(e => !deductedSet.has(e.pKey) && fileMatches(e) && (!dId || !e.pId) && nameMatches(e)) || null;
        }
        if (!matched) {
          matched = wsPeopleEntries.find(e => !deductedSet.has(e.pKey) && (!dId || !e.pId) && nameMatches(e)) || null;
        }
      }

      if (matched) {
        deductedSet.add(matched.pKey);
        deductTotalMatched++;
        const rawPpeMap = matched.p.ppeMap !== undefined ? matched.p.ppeMap : getFallbackPpeMap(matched.w, matched.p);
        const personCatQty = new Map();
        Object.entries(rawPpeMap || {}).forEach(([rawName, qty]) => {
          const cat = normalizePpeCategory(rawName);
          const q = Number(qty) || 0;
          if (!cat || q <= 0) return;
          personCatQty.set(cat, roundQty((personCatQty.get(cat) || 0) + q));
        });

        const wsObj = matched.wsObj;
        const pIsCn = matched.p.isCn !== undefined ? matched.p.isCn : detectIsChinese(matched.p.name, matched.p.idRaw);
        wsObj.deductCnt += 1;
        wsObj.actualPeople = Math.max(0, wsObj.actualPeople - 1);
        if (pIsCn) wsObj.actualCn = Math.max(0, wsObj.actualCn - 1);
        else wsObj.actualId = Math.max(0, wsObj.actualId - 1);

        personCatQty.forEach((q, cat) => {
          const curWsQ = wsObj.dedWsCatQty.get(cat) || 0;
          wsObj.dedWsCatQty.set(cat, Math.max(0, roundQty(curWsQ - q)));
          dedTotalCatQty.set(cat, roundQty((dedTotalCatQty.get(cat) || 0) + q));
        });

        dedDetailRows.push([
          matched.w.fileName,
          matched.p.seq || '',
          matched.p.dept || '',
          matched.p.name || '',
          matched.p.idRaw || '',
          pIsCn ? '中方' : '印方',
          d.reason || d.source,
          '已扣减',
          ...allCats.map(c => {
            const q = personCatQty.get(c) || 0;
            return q > 0 ? U.fmtNum(q) : '';
          })
        ]);
      } else {
        const alreadyDeducted = wsPeopleEntries.some(e =>
          deductedSet.has(e.pKey) && (
            (dId && e.pId === dId)
            || (!dId && (!dFileLower || fileMatches(e)) && nameMatches(e))
          )
        );
        if (alreadyDeducted) return;
        deductTotalUnmatched++;
        dedDetailRows.push([
          d.fileName || '',
          d.seq || '',
          d.dept || '',
          d.name || '',
          d.idRaw || '',
          d.side || '',
          d.reason || d.source,
          '未匹配/未找到',
          ...allCats.map(() => '')
        ]);
      }
    });

    const dedDetailHeaders = ['来源车间表', '序号', '岗位/部门', '姓名', 'ID卡号', '中/印方', '扣减原因/来源', '匹配状态', ...allCats];
    if (dedDetailRows.length > 0) {
      dedDetailRows.push([
        '扣减合计', '', '',
        `已扣${deductTotalMatched}人${deductTotalUnmatched ? ` / 未匹配${deductTotalUnmatched}人` : ''}`,
        '', '', '', '',
        ...allCats.map(c => {
          const q = dedTotalCatQty.get(c) || 0;
          return q > 0 ? U.fmtNum(roundQty(q)) : '';
        })
      ]);
    }

    // 应用劳保出库表内手动/回导修改的数量，实时联动「扣减后总表(实发)」和「纯劳保物资汇总」（绝不动原未扣减总表）
    const ov = ensureOutOverrides();
    let qtyOverrideCount = 0;
    perWsDed.forEach(wsObj => {
      const co = (wsObj.w.expectedCompany || 'HJF') === 'OST' ? 'OST' : 'HJF';
      allCats.forEach(cat => {
        const rKey = `${co}||${wsObj.label}||${cat}`;
        if (Object.prototype.hasOwnProperty.call(ov.qtyByKey, rKey)) {
          const val = Math.max(0, roundQty(ov.qtyByKey[rKey]));
          wsObj.dedWsCatQty.set(cat, val);
          qtyOverrideCount++;
        }
      });
    });

    const dedMatrixHeaders = [firstColTitle, '原总人数', '扣减人数', '实发人数', '原中方', '原印方', '实发中方', '实发印方', ...allCats];
    const dedMatrixNumCols = [];
    for (let i = 1; i < dedMatrixHeaders.length; i++) dedMatrixNumCols.push(i);

    const buildDedRowFromWs = (wsObj, vecAcc) => {
      const { w, label, dedWsCatQty, deductCnt, actualPeople, actualCn, actualId } = wsObj;
      const co = w.expectedCompany || 'HJF';
      const dispLabel = isMixedCo ? `[${co}] ${label}` : label;
      const baseNums = [w.activePeople || 0, deductCnt, actualPeople, w.cnActive || 0, w.idActive || 0, actualCn, actualId];
      const row = [dispLabel, ...baseNums];
      baseNums.forEach((v, idx) => { vecAcc[idx + 1] += v; });
      allCats.forEach((cat, cIdx) => {
        const q = roundQty(dedWsCatQty.get(cat) || 0);
        vecAcc[8 + cIdx] = roundQty(vecAcc[8 + cIdx] + q);
        row.push(q > 0 ? U.fmtNum(q) : '');
      });
      return row;
    };
    const makeDedSumRow = (title, vec) => {
      const r = [title];
      for (let i = 1; i < dedMatrixHeaders.length; i++) {
        r.push(i >= 8 ? (vec[i] > 0 ? U.fmtNum(roundQty(vec[i])) : '') : vec[i]);
      }
      return r;
    };

    const dedTotalsVec = new Array(dedMatrixHeaders.length).fill(0);
    const dedMatrixRows = [];
    if (isMixedCo) {
      const hjfDed = perWsDed.filter(wsObj => (wsObj.w.expectedCompany || 'HJF') !== 'OST');
      const ostDed = perWsDed.filter(wsObj => (wsObj.w.expectedCompany || 'HJF') === 'OST');
      const hjfVec = new Array(dedMatrixHeaders.length).fill(0);
      const ostVec = new Array(dedMatrixHeaders.length).fill(0);
      hjfDed.forEach(wsObj => dedMatrixRows.push(buildDedRowFromWs(wsObj, hjfVec)));
      if (hjfDed.length > 0) dedMatrixRows.push(makeDedSumRow('HJF 小计', hjfVec));
      ostDed.forEach(wsObj => dedMatrixRows.push(buildDedRowFromWs(wsObj, ostVec)));
      if (ostDed.length > 0) dedMatrixRows.push(makeDedSumRow('OST 小计', ostVec));
      for (let i = 1; i < dedMatrixHeaders.length; i++) dedTotalsVec[i] = roundQty(hjfVec[i] + ostVec[i]);
      if (dedMatrixRows.length > 0) dedMatrixRows.push(makeDedSumRow('总合计', dedTotalsVec));
    } else {
      perWsDed.forEach(wsObj => dedMatrixRows.push(buildDedRowFromWs(wsObj, dedTotalsVec)));
      if (dedMatrixRows.length > 0) dedMatrixRows.push(makeDedSumRow('合计', dedTotalsVec));
    }

    const actualCatTotalMap = new Map();
    perWsDed.forEach(wsObj => {
      allCats.forEach(cat => {
        const q = roundQty(wsObj.dedWsCatQty.get(cat) || 0);
        if (q > 0) actualCatTotalMap.set(cat, roundQty((actualCatTotalMap.get(cat) || 0) + q));
      });
    });

    const dedItemRows = allCats
      .map(cat => {
        const origQty = roundQty((itemTotals.get(cat) && itemTotals.get(cat).qty) || 0);
        const actualQty = roundQty(actualCatTotalMap.get(cat) || 0);
        const dedQty = roundQty(origQty - actualQty);
        return { cat, origQty, dedQty, actualQty };
      })
      .filter(x => x.origQty > 0 || x.actualQty > 0 || Math.abs(x.dedQty) > 0.001)
      .map(x => [x.cat, U.fmtNum(x.origQty), U.fmtNum(x.dedQty), U.fmtNum(x.actualQty)]);

    const itemRowsLinked = allCats
      .filter(cat => (itemTotals.has(cat) && (itemTotals.get(cat).qty || 0) > 0) || (actualCatTotalMap.get(cat) || 0) > 0)
      .map(cat => [
        cat,
        U.fmtNum((itemTotals.get(cat) && itemTotals.get(cat).qty) || 0),
        (itemTotals.get(cat) && itemTotals.get(cat).people) || 0,
        U.fmtNum(actualCatTotalMap.get(cat) || 0)
      ]);

    const dedActivePeople = perWsDed.reduce((s, x) => s + x.actualPeople, 0);

    function buildOutboundTables(perWsDedList, cats) {
      const hjfOutHeaders = [
        '车间', '领料人', '仓库', '物料编码', '物资名称', '数量', '单位',
        '实际项目号', '生产线', '使用位置', '收支项目', '备注', '自取/补单', '特殊情况'
      ];
      const ostOutHeaders = [
        '日期', '领料人', '仓库类型', '物资编码', '存货名称', '规格型号',
        '计量单位', '领用数量', '备注：', '货位编码', '货位名称', '项目大类', '使用位置'
      ];
      const hjfOutRows = [];
      const hjfOutMeta = [];
      const ostOutRaw = [];
      const ostVnextOutRows = [];
      const ostVnextOutMeta = [];
      const kpsOutRows = [];
      const kpsOutMeta = [];
      const bjlOutRows = [];
      const bjlOutMeta = [];
      const ckmOutRows = [];
      const ckmOutMeta = [];
      const defaultNextMonthRemark = getNextMonthLaobaoRemark();

      // 按 HJF 标准车间顺序排序（未命中的排在末尾），保证出库表顺序与 HJF 核算面板一致
      const orderedList = perWsDedList.slice().sort((a, b) => {
        const ra = (matchHjfDeptPreset(a.label)?.rank) ?? 999;
        const rb = (matchHjfDeptPreset(b.label)?.rank) ?? 999;
        return ra - rb;
      });

      const ostLearnPairs = [];

      orderedList.forEach(wsObj => {
        const w = wsObj.w;
        const label = wsObj.label;
        const rawCo = w.expectedCompany || 'HJF';
        const isOst = rawCo === 'OST';
        const isKps = rawCo === 'KPS';
        const isBjl = rawCo === 'BJL';
        const isCkm = rawCo === 'CKM';
        const isDeskBCo = isKps || isBjl || isCkm;
        const co = isOst ? 'OST' : (isKps ? 'KPS' : (isBjl ? 'BJL' : (isCkm ? 'CKM' : 'HJF')));
        const preset = isDeskBCo ? (matchKpsDeptPreset(label) || matchHjfDeptPreset(label)) : matchHjfDeptPreset(label);
        const isLogistics = /行政|人事|财务|后勤|食堂|宿舍|IT|信息|总经办|翻译|接待|综合部|法务|审计/i.test(label);
        const isPower = /电厂|动力/i.test(label);
        const isOxygen = /氧气站|空压站/i.test(label);
        const reqMetaMap = w.reqMetaMap || {};
        const wsReqPerson = Object.values(reqMetaMap).map(m => sanitizePersonName(m && m.person)).find(Boolean) || '';
        if (isOst) {
          const pKey0 = `OST||${label}`;
          const learnedP = sanitizePersonName(ov.personByWs[pKey0]) || wsReqPerson;
          if (learnedP && learnedP !== label) {
            ostLearnPairs.push({ dept: label, person: learnedP });
          }
        }

        cats.forEach(cat => {
          if (isNonPpeMetaCol(cat)) return;
          const rowKey = `${co}||${label}||${cat}`;
          const hasQtyOv = Object.prototype.hasOwnProperty.call(ov.qtyByKey, rowKey);
          const dedQty = roundQty(wsObj.dedWsCatQty.get(cat) || 0);
          if (dedQty <= 0 && !hasQtyOv) return;
          if (dedQty <= 0 && hasQtyOv) return; // 数量被手动改为 0 时不生成出库行，但扣减后总表同步清零

          const origQty = roundQty(wsObj.rec.wsCatQty.get(cat) || 0);
          const reqMeta = reqMetaMap[cat] || {};
          const rf = ov.rowFields[rowKey] || {};

          const defaultUnit = (cat === '一次性口罩' || cat === '3M防尘口罩') ? '个' : (reqMeta.unit || (/手套/.test(cat) ? '双' : '个'));
          const unit = rf.unit !== undefined ? rf.unit : defaultUnit;

          const codeKey = `${co}||${cat}`;
          let code = '';
          if (Object.prototype.hasOwnProperty.call(ov.codeByCat, codeKey)) {
            code = ov.codeByCat[codeKey];
          } else if (isOst) {
            const liveOstMap = syncLiveOstStockIfNeeded();
            const fmtReqCode = reqMeta.code ? (U.formatCode ? U.formatCode(reqMeta.code) : U.cleanStr(reqMeta.code)) : '';
            const reqInOst = fmtReqCode && ((liveOstMap && liveOstMap.has(fmtReqCode)) || !!extCache.ostHitsByCode[fmtReqCode]);
            code = reqInOst ? fmtReqCode : (resolveCachedCode('OST', cat) || fmtReqCode || '');
          } else if (isDeskBCo) {
            code = reqMeta.code || resolveCachedCode(co, cat) || '';
          } else {
            code = reqMeta.code || resolveCachedCode('HJF', cat) || '';
          }

          const stockInfo = resolveCachedStockInfo(co, cat, code);

          const personKey = `${co}||${label}`;
          const sheetPerson = sanitizePersonName(reqMeta.person) || wsReqPerson;
          const rawPerson = sheetPerson || sanitizePersonName(resolveCachedPerson(label, co)) || '';
          if (isOst && sheetPerson && sheetPerson !== label) {
            ostLearnPairs.push({ dept: label, person: sheetPerson });
          }
          const person = Object.prototype.hasOwnProperty.call(ov.personByWs, personKey)
            ? ov.personByWs[personKey]
            : formatPersonWithWorkshopEn(label, rawPerson, co);

          const defaultRemark = isOst ? `${label} ${defaultNextMonthRemark}` : defaultNextMonthRemark;
          const remark = rf.remark !== undefined ? rf.remark : defaultRemark;
          const defaultWh = isOst ? (stockInfo.wh || '综合仓') : '通用仓';
          const wh = rf.wh !== undefined ? rf.wh : defaultWh;

          const missingCode = !U.cleanStr(code);
          const missingPerson = !U.cleanStr(person) || (/^[A-Za-z0-9\s()]+$/.test(U.cleanStr(person)) && !rawPerson && !Object.prototype.hasOwnProperty.call(ov.personByWs, personKey));
          const meta = {
            co, label, cat, rowKey, codeKey, personKey, origQty, dedQty,
            code, stockQty: stockInfo.stockQty, missingCode, missingPerson,
            totalDemand: 0, lowStock: false
          };

          if (isOst) {
            const specVal = rf.spec !== undefined ? rf.spec : (stockInfo.spec || reqMeta.spec || '');
            const locCodeVal = rf.locCode !== undefined ? rf.locCode : (stockInfo.loc || '');
            const locNameVal = rf.locName !== undefined ? rf.locName : (stockInfo.locName || '');
            const projCatVal = rf.projCat !== undefined ? rf.projCat : (stockInfo.projCat || '00');
            const usagePosVal = rf.usageCode !== undefined ? rf.usageCode : (stockInfo.usagePos || 'SC013');
            const row = [
              rf.date !== undefined ? rf.date : U.localTodayStr(),
              person,
              wh,
              code,
              cat,
              specVal,
              unit,
              U.fmtNum(dedQty),
              remark,
              locCodeVal,
              locNameVal,
              projCatVal,
              usagePosVal
            ];
            ostOutRaw.push({ row, meta, stockWhHint: stockInfo.stockWhHint || wh });

            // 同时生成 OST(新) 14列（按 HJF 模板，独立覆盖键与 OST_Ledger_DB_v1 缓存，不与旧 OST 互窜）
            const vnRowKey = `OST_VN||${label}||${cat}`;
            const vnCodeKey = `OST_VN||${cat}`;
            const vnPersonKey = `OST_VN||${label}`;
            const vnRf = ov.rowFields[vnRowKey] || {};
            const vnCode = Object.prototype.hasOwnProperty.call(ov.codeByCat, vnCodeKey)
              ? ov.codeByCat[vnCodeKey]
              : (resolveCachedCode('OST_VN', cat) || reqMeta.code || '');
            const vnStockInfo = resolveCachedStockInfo('OST_VN', cat, vnCode);
            const vnRawPerson = sheetPerson || sanitizePersonName(resolveCachedPerson(label, 'OST_VN')) || '';
            const vnPerson = Object.prototype.hasOwnProperty.call(ov.personByWs, vnPersonKey)
              ? ov.personByWs[vnPersonKey]
              : formatPersonWithWorkshopEn(label, vnRawPerson, 'OST');
            const vnWh = vnRf.wh !== undefined ? vnRf.wh : (vnStockInfo.wh || '通用仓');
            const vnUnit = vnRf.unit !== undefined ? vnRf.unit : defaultUnit;
            const vnRemark = vnRf.remark !== undefined ? vnRf.remark : defaultNextMonthRemark;
            // TODO(OST新规则确定后替换): 项目号/生产线/收支项目暂按 HJF 结构预填
            const vnDefaultProj = preset
              ? preset.project
              : (isOxygen ? 'HF999999999YQ9999' : (isPower ? 'HF999999999DC9999' : (isLogistics ? 'HF99999999999SSRS' : 'HF999999999NT9999')));
            const vnDefaultLine = preset
              ? preset.line
              : (isPower ? '电厂共用' : (isLogistics ? '无生产线' : '镍铁冶炼共用'));
            const vnDefaultSubject = preset
              ? preset.subject
              : (isLogistics ? '660224' : '510129');
            ostVnextOutRows.push([
              label,
              vnPerson,
              vnWh,
              vnCode,
              cat,
              U.fmtNum(dedQty),
              vnUnit,
              vnRf.proj !== undefined ? vnRf.proj : vnDefaultProj,
              vnRf.line !== undefined ? vnRf.line : vnDefaultLine,
              vnRf.usage !== undefined ? vnRf.usage : '劳保用品',
              vnRf.subject !== undefined ? vnRf.subject : vnDefaultSubject,
              vnRemark,
              vnRf.delivery !== undefined ? vnRf.delivery : '',
              vnRf.yellowSlip !== undefined ? vnRf.yellowSlip : ''
            ]);
            ostVnextOutMeta.push({
              co: 'OST_VN', label, cat, rowKey: vnRowKey, codeKey: vnCodeKey, personKey: vnPersonKey,
              origQty, dedQty, code: vnCode, stockQty: vnStockInfo.stockQty,
              missingCode: !U.cleanStr(vnCode),
              missingPerson: !U.cleanStr(vnPerson) || (/^[A-Za-z0-9\s()]+$/.test(U.cleanStr(vnPerson)) && !vnRawPerson && !Object.prototype.hasOwnProperty.call(ov.personByWs, vnPersonKey)),
              totalDemand: 0, lowStock: false
            });
          } else if (isDeskBCo) {
            const kpsDefaultProj = (preset && preset.project && String(preset.project).startsWith('KP'))
              ? preset.project
              : (isOxygen ? 'KP999999999YQ9999' : (isLogistics ? 'KP99220059' : 'KP999999999NT9999'));
            const kpsDefaultLine = (preset && preset.line)
              ? preset.line
              : (isLogistics ? '无' : '公用');
            const kpsDefaultSubject = (preset && preset.subject)
              ? preset.subject
              : (isLogistics ? '660224' : '510129');
            const deskBRow = [
              label,
              person,
              wh,
              code,
              cat,
              U.fmtNum(dedQty),
              unit,
              rf.proj !== undefined ? rf.proj : (isKps ? kpsDefaultProj : ''),
              rf.line !== undefined ? rf.line : (isKps ? kpsDefaultLine : ''),
              rf.usage !== undefined ? rf.usage : '劳保用品',
              rf.subject !== undefined ? rf.subject : kpsDefaultSubject,
              remark,
              rf.delivery !== undefined ? rf.delivery : '',
              rf.yellowSlip !== undefined ? rf.yellowSlip : ''
            ];
            if (isBjl) { bjlOutRows.push(deskBRow); bjlOutMeta.push(meta); }
            else if (isCkm) { ckmOutRows.push(deskBRow); ckmOutMeta.push(meta); }
            else { kpsOutRows.push(deskBRow); kpsOutMeta.push(meta); }
          } else {
            const defaultProj = preset
              ? preset.project
              : (isOxygen ? 'HF999999999YQ9999' : (isPower ? 'HF999999999DC9999' : (isLogistics ? 'HF99999999999SSRS' : 'HF999999999NT9999')));
            const defaultLine = preset
              ? preset.line
              : (isPower ? '电厂共用' : (isLogistics ? '无生产线' : '镍铁冶炼共用'));
            const defaultSubject = preset
              ? preset.subject
              : (isLogistics ? '660224' : '510129');
            const projCode = rf.proj !== undefined ? rf.proj : defaultProj;
            const prodLine = rf.line !== undefined ? rf.line : defaultLine;
            const revExpCode = rf.subject !== undefined ? rf.subject : defaultSubject;
            hjfOutRows.push([
              label,
              person,
              wh,
              code,
              cat,
              U.fmtNum(dedQty),
              unit,
              projCode,
              prodLine,
              rf.usage !== undefined ? rf.usage : '劳保用品',
              revExpCode,
              remark,
              rf.delivery !== undefined ? rf.delivery : '',
              rf.yellowSlip !== undefined ? rf.yellowSlip : ''
            ]);
            hjfOutMeta.push(meta);
          }
        });
      });

      if (ostLearnPairs.length && WB.OstDeptPersons && typeof WB.OstDeptPersons.batchLearnFromLaobao === 'function') {
        try { WB.OstDeptPersons.batchLearnFromLaobao(ostLearnPairs); } catch (_) {}
      }

      // 与 mod_ost.js 1:1 一致：综合仓置顶 (0) -> 其他仓居中 (1) -> P3/P7/P9/110105/110110/2105 沉底 (2)
      const getOstBucket = (item) => {
        const r = item.row;
        const whTxt = `${r[2] || ''} ${item.stockWhHint || ''}`;
        const locTxt = `${r[9] || ''} ${r[10] || ''} ${whTxt}`.toUpperCase();
        if (/P3|P7|P9|110105|110110|2105/.test(locTxt)) return 2;
        if (whTxt.includes('综合仓')) return 0;
        return 1;
      };
      const ostSorted = ostOutRaw
        .map((it, idx) => ({ ...it, idx, b: getOstBucket(it) }))
        .sort((a, b) => (a.b - b.b) || (a.idx - b.idx));
      const ostOutRows = ostSorted.map(x => x.row);
      const ostOutMeta = ostSorted.map(x => x.meta);

      // 按公司汇总同物料编码总需求，实时比对现存量标记库存不足
      const finalizeStats = (metaList) => {
        const demandByKey = new Map();
        metaList.forEach(m => {
          const dk = m.code || `CAT:${m.cat}`;
          demandByKey.set(dk, roundQty((demandByKey.get(dk) || 0) + (m.dedQty || 0)));
        });
        let missingCodeCnt = 0, missingPersonCnt = 0, lowStockCnt = 0;
        metaList.forEach(m => {
          const dk = m.code || `CAT:${m.cat}`;
          m.totalDemand = demandByKey.get(dk) || m.dedQty || 0;
          if (m.stockQty !== null && m.stockQty !== undefined && m.totalDemand > m.stockQty) {
            m.lowStock = true;
            lowStockCnt++;
          }
          if (m.missingCode) missingCodeCnt++;
          if (m.missingPerson) missingPersonCnt++;
        });
        return { total: metaList.length, missingCodeCnt, missingPersonCnt, lowStockCnt };
      };

      const hjfOutStats = finalizeStats(hjfOutMeta);
      const ostOutStats = finalizeStats(ostOutMeta);
      const ostVnextOutStats = finalizeStats(ostVnextOutMeta);
      const kpsOutStats = finalizeStats(kpsOutMeta);
      const bjlOutStats = finalizeStats(bjlOutMeta);
      const ckmOutStats = finalizeStats(ckmOutMeta);

      return { hjfOutHeaders, hjfOutRows, hjfOutMeta, hjfOutStats, ostOutHeaders, ostOutRows, ostOutMeta, ostOutStats, ostVnextOutRows, ostVnextOutMeta, ostVnextOutStats, kpsOutRows, kpsOutMeta, kpsOutStats, bjlOutRows, bjlOutMeta, bjlOutStats, ckmOutRows, ckmOutMeta, ckmOutStats };
    }

    const { hjfOutHeaders, hjfOutRows, hjfOutMeta, hjfOutStats, ostOutHeaders, ostOutRows, ostOutMeta, ostOutStats, ostVnextOutRows, ostVnextOutMeta, ostVnextOutStats, kpsOutRows, kpsOutMeta, kpsOutStats, bjlOutRows, bjlOutMeta, bjlOutStats, ckmOutRows, ckmOutMeta, ckmOutStats } = buildOutboundTables(perWsDed, allCats);
    const overrideCount = Object.keys(ov.codeByCat).length + Object.keys(ov.personByWs).length + Object.keys(ov.qtyByKey).length + Object.keys(ov.rowFields).length;
    const qtySourceNotes = scoped
      .filter(w => w.qtyDiffNote || (w.qtySource && w.qtySource !== '人员表累加'))
      .map(w => `${extractWorkshopLabel(w.fileName)}：${w.qtySource || '人员表累加'}${w.qtyDiffNote ? `（${w.qtyDiffNote}）` : ''}`);

    const wsRows = scoped.map(w => [
      w.fileName,
      w.sheetName + (w.groupCount > 1 ? ` (${w.groupCount}栏并排)` : ''),
      w.expectedCompany,
      w.activePeople,
      `${w.cnActive} / ${w.idActive}`,
      w.leaveSkipped,
      (w.issues || []).length,
      (w.qtySource || '人员表累加') + (w.qtyDiffNote ? `（${w.qtyDiffNote}）` : '')
    ]);

    return {
      activePeople, cnActive, idActive, leaveSkipped,
      itemRows, allIssues, allDetails, wsRows,
      matrixHeaders, matrixRows, matrixNumCols,
      dedMatrixHeaders, dedMatrixRows, dedMatrixNumCols,
      dedItemRows, dedDetailHeaders, dedDetailRows,
      deductTotalMatched, deductTotalUnmatched,
      deductUniqueCount: deductTargets.length,
      dedActivePeople,
      hasOldWsWithoutPpeMap,
      itemRowsLinked,
      qtyOverrideCount,
      overrideCount,
      hjfOutHeaders, hjfOutRows, hjfOutMeta, hjfOutStats,
      ostOutHeaders, ostOutRows, ostOutMeta, ostOutStats,
      ostVnextOutRows, ostVnextOutMeta, ostVnextOutStats,
      kpsOutRows, kpsOutMeta, kpsOutStats,
      bjlOutRows, bjlOutMeta, bjlOutStats,
      ckmOutRows, ckmOutMeta, ckmOutStats,
      deskGroup,
      qtySourceNotes,
      scopedCount: scoped.length
    };
  }

  function renderModule(root) {
    const agg = getAggregatedView();
    const activeCo = VALID_LAOBAO_COS.includes(state.activeCompany) ? state.activeCompany : 'HJF';
    const curDesk = agg.deskGroup || 'ALL';
    const showDeskATabs = curDesk !== 'B';
    const showDeskBTabs = curDesk !== 'A';
    const deskWorkshops = state.workshops.filter(w => {
      const co = String(w.expectedCompany || 'HJF').toUpperCase();
      if (curDesk === 'A') return !DESK_B_COS.has(co);
      if (curDesk === 'B') return DESK_B_COS.has(co);
      return true;
    });
    const deskFileSet = new Set(deskWorkshops.map(w => w.fileName));
    const selList = (state.selectedWorkshops || []).filter(fn => deskFileSet.has(fn));
    const selSet = new Set(selList);
    const isAllMode = selSet.size === 0;
    const activeSingleWs = selList.length === 1
      ? deskWorkshops.find(w => w.fileName === selList[0])
      : null;
    const isMultiSheetWs = (w) => Boolean(w && Array.isArray(w.availableSheets) && w.availableSheets.length > 1);
    const sheetConfigWs = (state.sheetConfigFile
      ? deskWorkshops.find(w => w.fileName === state.sheetConfigFile && isMultiSheetWs(w))
      : null) || (activeSingleWs && isMultiSheetWs(activeSingleWs) ? activeSingleWs : null);

    const CO_META = {
      HJF: { color: '#2563eb', bg: '#eff6ff', border: '#93c5fd', badgeBg: '#dbeafe', badgeColor: '#1d4ed8', cn: state.cnRosterHjfCount || 0, id: state.idRosterHjfCount || 0 },
      OST: { color: '#0f766e', bg: '#f0fdfa', border: '#5eead4', badgeBg: '#ccfbf1', badgeColor: '#0f766e', cn: state.cnRosterOstCount || 0, id: state.idRosterOstCount || 0 },
      KPS: { color: '#7c3aed', bg: '#f5f3ff', border: '#c4b5fd', badgeBg: '#ede9fe', badgeColor: '#6d28d9', cn: state.cnRosterKpsCount || 0, id: state.idRosterKpsCount || 0 },
      BJL: { color: '#0284c7', bg: '#f0f9ff', border: '#7dd3fc', badgeBg: '#e0f2fe', badgeColor: '#0369a1', cn: state.cnRosterBjlCount || 0, id: state.idRosterBjlCount || 0 },
      CKM: { color: '#db2777', bg: '#fdf2f8', border: '#f9a8d4', badgeBg: '#fce7f3', badgeColor: '#be185d', cn: state.cnRosterCkmCount || 0, id: state.idRosterCkmCount || 0 }
    };
    const deskCos = curDesk === 'A' ? ['HJF', 'OST'] : (curDesk === 'B' ? ['KPS', 'BJL', 'CKM'] : ['HJF', 'OST', 'KPS', 'BJL', 'CKM']);
    const wsCounts = {};
    VALID_LAOBAO_COS.forEach(co => {
      wsCounts[co] = deskWorkshops.filter(w => String(w.expectedCompany || 'HJF').toUpperCase() === co).length;
    });
    const missingParts = [];
    if (deskWorkshops.length > 0 && !state.cnRosterCount) missingParts.push('【中方人员名单】');
    deskCos.forEach(co => {
      if (wsCounts[co] > 0 && !CO_META[co].id) missingParts.push(`【${co} 印方名单】`);
    });

    const rosterPillParts = deskCos.map(co => `${co} ${CO_META[co].cn}/${CO_META[co].id}`);
    const hasActiveDeskRoster = deskCos.some(co => CO_META[co].cn > 0 || CO_META[co].id > 0);
    const activeCoMeta = CO_META[activeCo] || CO_META.HJF;
    const renderRosterItem = (co, side) => {
      const m = CO_META[co];
      const cnt = side === 'cn' ? m.cn : m.id;
      const sideTxt = side === 'cn' ? '中方' : '印方';
      return `<div style="display:inline-flex;align-items:center;gap:5px;">
        <button type="button" class="btn l-roster-up" data-up-${side}="${co}" style="padding:4px 9px;font-size:12px;border-color:${m.border};color:${m.badgeColor};background:#fff;" title="点击或直接拖入 ${co} ${sideTxt}花名册">${co} ${sideTxt}</button>
        <input type="file" id="l-in-${side}-${co.toLowerCase()}" accept=".xlsx,.xls,.csv" multiple class="hidden-input" />
        <span class="pill ${cnt ? 'pill-green' : 'pill-orange'}" style="display:inline-flex;align-items:center;gap:3px;font-size:11px;">
          ${cnt ? `${cnt}人 <button type="button" class="l-roster-clr" data-clr-${side}="${co}" title="清空 ${co} ${sideTxt}名单" style="border:none;background:transparent;color:inherit;cursor:pointer;font-weight:700;padding:0 2px;line-height:1;">×</button>` : '未导'}
        </span>
      </div>`;
    };

    root.innerHTML = `
      <div class="panel">
        <div class="panel-title" style="display:flex;align-items:center;flex-wrap:wrap;gap:8px;margin-bottom:10px;">
          <span>🦺 劳保发放统计</span>
          <div style="display:inline-flex;align-items:center;gap:2px;background:#f8fafc;padding:2px 3px;border-radius:8px;border:1px solid #cbd5e1;" title="按开单岗位分组同步工作：A岗(HJF+OST) ｜ B岗(KPS+BJL+CKM)">
            <button type="button" id="l-desk-all" style="border:none;border-radius:6px;padding:3px 9px;font-size:11.5px;font-weight:700;cursor:pointer;background:${curDesk === 'ALL' ? '#334155' : 'transparent'};color:${curDesk === 'ALL' ? '#fff' : '#475569'};">全部</button>
            <button type="button" id="l-desk-a" style="border:none;border-radius:6px;padding:3px 9px;font-size:11.5px;font-weight:700;cursor:pointer;background:${curDesk === 'A' ? '#2563eb' : 'transparent'};color:${curDesk === 'A' ? '#fff' : '#475569'};">A岗·HJF+OST</button>
            <button type="button" id="l-desk-b" style="border:none;border-radius:6px;padding:3px 9px;font-size:11.5px;font-weight:700;cursor:pointer;background:${curDesk === 'B' ? '#0f766e' : 'transparent'};color:${curDesk === 'B' ? '#fff' : '#475569'};">B岗·KPS+BJL+CKM</button>
          </div>
          <div style="display:inline-flex;align-items:center;gap:6px;margin-left:auto;flex-wrap:wrap;">
            ${curDesk === 'ALL' ? `
              <select id="l-co-sel" style="height:30px;border:1px solid #cbd5e1;border-radius:7px;padding:0 8px;font-size:12px;font-weight:700;color:${activeCoMeta.badgeColor};background:#fff;" title="选择导入车间劳保表的归属公司">
                ${VALID_LAOBAO_COS.map(co => `<option value="${co}" ${activeCo === co ? 'selected' : ''}>归属：${co}</option>`).join('')}
              </select>
            ` : `
              <div style="display:inline-flex;align-items:center;gap:2px;background:#f1f5f9;padding:2px 3px;border-radius:8px;border:1px solid #cbd5e1;" title="选择拖入或导入的车间劳保表归属公司">
                ${deskCos.map(co => {
                  const m = CO_META[co];
                  const on = activeCo === co;
                  return `<button type="button" class="l-co-btn" data-co="${co}" style="border:none;border-radius:6px;padding:3px 9px;font-size:11.5px;font-weight:700;cursor:pointer;background:${on ? m.color : 'transparent'};color:${on ? '#fff' : '#475569'};">${co}</button>`;
                }).join('')}
              </div>
            `}
            <button class="btn btn-primary" id="l-up-ws" style="background:${activeCoMeta.color};border-color:${activeCoMeta.color};" title="点击选择或直接把 ${activeCo} 车间劳保表拖到此处">📂 导入${activeCo}</button>
            <input type="file" id="l-in-ws" accept=".xlsx,.xls,.csv" multiple class="hidden-input" />
            <button class="btn btn-success" id="l-exp" ${!deskWorkshops.length ? 'disabled' : ''} title="${isAllMode ? '导出当前岗位全部汇总 (.xlsx)' : `导出已选 ${selList.length} 份汇总 (.xlsx)`}">${isAllMode ? '💾 导出' : `💾 导出(${selList.length})`}</button>
            <button class="btn" id="l-tools-btn" title="5家公司中/印花名册底库管理与工具箱">⚙️ 更多</button>
          </div>
        </div>
        <div class="kpi-grid">
          <div class="kpi-card blue"><div class="kpi-label">在岗人数 (中/印)</div><div class="kpi-val">${agg.activePeople} (${agg.cnActive}/${agg.idActive})</div>${agg.deductTotalMatched > 0 ? `<div style="font-size:11.5px;color:#0f766e;font-weight:700;margin-top:2px;">实发 ${agg.dedActivePeople} (已扣 ${agg.deductTotalMatched})</div>` : ''}</div>
          <div class="kpi-card"><div class="kpi-label">休假人数</div><div class="kpi-val">${agg.leaveSkipped}</div></div>
          <div class="kpi-card ${agg.allIssues.length ? 'red' : 'green'}"><div class="kpi-label">问题人员</div><div class="kpi-val">${agg.allIssues.length}</div></div>
          <div class="kpi-card green"><div class="kpi-label">劳保种类</div><div class="kpi-val">${agg.itemRows.length}</div></div>
        </div>

        <div id="l-tools-vault" style="display:none;flex-direction:column;gap:10px;width:100%;">
          <div style="width:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid #bfdbfe;background:#eff6ff;border-radius:10px;">
            <div style="font-weight:700;font-size:12.5px;color:#1e3a8a;">A岗名单（HJF / OST）· 支持直接拖入按钮</div>
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;">
              ${renderRosterItem('HJF', 'cn')}
              ${renderRosterItem('OST', 'cn')}
              <span style="width:1px;height:16px;background:#bfdbfe;"></span>
              ${renderRosterItem('HJF', 'id')}
              ${renderRosterItem('OST', 'id')}
            </div>
          </div>

          <div style="width:100%;box-sizing:border-box;display:flex;flex-direction:column;gap:8px;padding:10px 12px;border:1px solid #99f6e4;background:#f0fdfa;border-radius:10px;">
            <div style="font-weight:700;font-size:12.5px;color:#115e59;">B岗名单（KPS / BJL / CKM）· 支持直接拖入按钮</div>
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;">
              ${renderRosterItem('KPS', 'cn')}
              ${renderRosterItem('BJL', 'cn')}
              ${renderRosterItem('CKM', 'cn')}
            </div>
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:10px;">
              ${renderRosterItem('KPS', 'id')}
              ${renderRosterItem('BJL', 'id')}
              ${renderRosterItem('CKM', 'id')}
            </div>
          </div>

          <div style="width:100%;box-sizing:border-box;display:flex;flex-wrap:wrap;align-items:center;gap:8px;padding:8px 12px;border:1px solid #fecaca;background:#fff5f5;border-radius:10px;">
            <button class="btn" id="l-up-id-resign" style="border-color:#fca5a5;color:#b91c1c;background:#fff;" title="点击选择或直接拖入印方离职名单">印方离职名单 · 点击/拖入</button>
            <input type="file" id="l-in-id-resign" accept=".xlsx,.xls,.csv" class="hidden-input" />
            <span class="pill ${state.idResignCount ? 'pill-red' : ''}" style="${state.idResignCount ? '' : 'background:#f1f5f9;color:#64748b;'}display:inline-flex;align-items:center;gap:4px;">
              ${state.idResignCount ? `印方离职：${state.idResignCount} 人 <button type="button" id="l-clear-id-resign" title="清空" style="border:none;background:transparent;color:inherit;cursor:pointer;font-weight:700;padding:0 2px;line-height:1;">×</button>` : '未导入印方离职'}
            </span>
            <span style="flex:1;"></span>
            ${state.workshops.length > 0 ? `<button class="btn btn-danger" id="l-clear-ws">全部清空车间表</button>` : ''}
          </div>
        </div>

        ${(() => {
          const showChips = Boolean((state.filesExpanded || state.sheetConfigFile) && deskWorkshops.length > 0);
          const nonZeroCos = deskCos.filter(co => wsCounts[co] > 0);
          return `
          <div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:${showChips && sheetConfigWs ? '6px' : '10px'};padding:6px 10px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;font-size:12px;">
            ${deskWorkshops.length > 0 ? `
              <button type="button" id="l-files-toggle" style="display:inline-flex;align-items:center;gap:5px;padding:3px 10px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;color:#0f172a;font-weight:700;cursor:pointer;font-size:12px;" title="点击展开或收起当前岗位车间表列表与子表筛选">
                📂 ${isAllMode ? `已载入 ${deskWorkshops.length} 份` : `已选 ${selList.length}/${deskWorkshops.length} 份`} ${showChips ? '▴' : '▾'}
              </button>
              <button type="button" class="l-file-chip-all" style="padding:3px 9px;border-radius:999px;border:1px solid ${isAllMode ? '#2563eb' : '#cbd5e1'};background:${isAllMode ? '#2563eb' : '#fff'};color:${isAllMode ? '#fff' : '#334155'};font-weight:${isAllMode ? '700' : '500'};cursor:pointer;font-size:11.5px;">全部</button>
              ${nonZeroCos.length > 1 ? nonZeroCos.map(co => {
                const m = CO_META[co];
                const isOnlyCo = !isAllMode && selList.length === wsCounts[co] && selList.every(fn => {
                  const w = deskWorkshops.find(x => x.fileName === fn);
                  return w && String(w.expectedCompany || 'HJF').toUpperCase() === co;
                });
                return `<button type="button" class="l-file-chip-co" data-co="${co}" style="padding:3px 8px;border-radius:999px;border:1px solid ${isOnlyCo ? m.color : m.border};background:${isOnlyCo ? m.color : m.bg};color:${isOnlyCo ? '#fff' : m.badgeColor};font-weight:600;cursor:pointer;font-size:11.5px;">仅${co} (${wsCounts[co]})</button>`;
              }).join('') : ''}
              ${activeSingleWs ? `<button type="button" id="l-del-cur-ws" style="padding:3px 8px;border-radius:999px;border:1px solid #fca5a5;background:#fef2f2;color:#dc2626;font-weight:600;cursor:pointer;font-size:11.5px;" title="移除当前选中的车间表">✕ 移除</button>` : ''}
              ${showChips && !isAllMode && deskWorkshops.length > 1 ? `
                <button type="button" class="l-file-chip-invert" style="padding:3px 8px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;color:#475569;font-weight:600;cursor:pointer;font-size:11.5px;">反选</button>
              ` : ''}
            ` : `
              <span style="color:#64748b;font-size:12px;">当前岗位暂无车间表，点右上「📂 导入${activeCo}」导入</span>
            `}
            <span style="flex:1;"></span>
            <span class="pill ${hasActiveDeskRoster ? 'pill-green' : 'pill-orange'}" style="font-size:11px;cursor:pointer;" id="l-roster-pill-trigger" title="点击打开名单底库（格式：公司 中方/印方）">
              名单(中/印)：${rosterPillParts.join(' · ')}${state.idResignCount ? ` · 离${state.idResignCount}` : ''}
            </span>
            ${showChips ? `<div style="width:100%;display:flex;flex-wrap:wrap;align-items:center;gap:6px;padding-top:4px;border-top:1px dashed #e2e8f0;margin-top:2px;">
              ${deskWorkshops.map(w => {
                const checked = selSet.has(w.fileName);
                const coTag = VALID_LAOBAO_COS.includes(String(w.expectedCompany || '').toUpperCase()) ? String(w.expectedCompany).toUpperCase() : 'HJF';
                const cm = CO_META[coTag] || CO_META.HJF;
                const multiSheet = isMultiSheetWs(w);
                const validSheetCnt = w.sheetsData ? Object.keys(w.sheetsData).length : (w.availableSheets || []).length;
                const chosenSheetCnt = Array.isArray(w.selectedSheets) ? w.selectedSheets.length : 1;
                const isSheetOpen = sheetConfigWs && sheetConfigWs.fileName === w.fileName;
                return `<span style="display:inline-flex;align-items:center;gap:4px;padding:2px 6px 2px 7px;border-radius:999px;border:1px solid ${checked ? '#2563eb' : (isSheetOpen ? '#d97706' : '#cbd5e1')};background:${checked ? '#eff6ff' : '#fff'};color:${checked ? '#1d4ed8' : '#334155'};font-weight:${checked ? '700' : '500'};max-width:340px;">
                  <span class="l-file-chip-sel" data-fn="${U.escHtml(w.fileName)}" title="点击勾选/取消文件：${U.escHtml(w.fileName)}" style="display:inline-flex;align-items:center;gap:4px;cursor:pointer;overflow:hidden;min-width:0;">
                    <span style="font-size:12px;line-height:1;color:${checked ? '#2563eb' : '#94a3b8'};flex-shrink:0;">${checked ? '☑' : '☐'}</span>
                    <span style="font-size:10px;font-weight:700;padding:1px 5px;border-radius:999px;background:${cm.badgeBg};color:${cm.badgeColor};flex-shrink:0;">${coTag}</span>
                    <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;">${U.escHtml(w.fileName)}</span>
                  </span>
                  ${multiSheet ? `<button type="button" class="l-file-chip-sheets" data-fn="${U.escHtml(w.fileName)}" title="点击选择该文件内的单个或多个子表(Sheet)" style="border:1px solid ${isSheetOpen ? '#d97706' : '#cbd5e1'};background:${isSheetOpen ? '#fef3c7' : '#f1f5f9'};color:${isSheetOpen ? '#b45309' : '#475569'};border-radius:999px;padding:0 6px;font-size:10.5px;font-weight:700;cursor:pointer;flex-shrink:0;line-height:1.5;">📑 ${chosenSheetCnt}/${validSheetCnt}</button>` : ''}
                  <button type="button" class="l-file-chip-del" data-fn="${U.escHtml(w.fileName)}" title="仅移除：${U.escHtml(w.fileName)}" style="border:none;background:transparent;color:#94a3b8;cursor:pointer;font-weight:700;padding:0 3px;line-height:1;font-size:13px;" onmouseover="this.style.color='#dc2626'" onmouseout="this.style.color='#94a3b8'">×</button>
                </span>`;
              }).join('')}
            </div>` : ''}
          </div>
          ${showChips && sheetConfigWs ? (() => {
            const sd = sheetConfigWs.sheetsData || null;
            const selShSet = new Set(sheetConfigWs.selectedSheets || []);
            const allSheets = sheetConfigWs.availableSheets || [];
            const validSheets = sd ? allSheets.filter(sn => Boolean(sd[sn])) : [];
            return `<div style="display:flex;flex-wrap:wrap;align-items:center;gap:6px;margin-bottom:10px;padding:8px 10px;background:#fffbeb;border:1px solid #f59e0b;border-radius:8px;font-size:12px;">
              <span style="color:#92400e;font-weight:700;">📑 子表 [${U.escHtml(sheetConfigWs.fileName)}]：</span>
              ${sd ? `
                <button type="button" id="l-sh-all" style="padding:2px 8px;border-radius:999px;border:1px solid #f59e0b;background:#fef3c7;color:#92400e;font-weight:700;cursor:pointer;font-size:11.5px;">全选 (${validSheets.length})</button>
                <button type="button" id="l-sh-none" style="padding:2px 8px;border-radius:999px;border:1px solid #cbd5e1;background:#fff;color:#475569;font-weight:600;cursor:pointer;font-size:11.5px;">清空</button>
                ${allSheets.map((sn, sIdx) => {
                  const part = sd[sn];
                  if (!part) {
                    return `<span title="该子表未检测到人员工号记录" style="display:inline-flex;align-items:center;gap:3px;padding:2px 8px;border-radius:999px;border:1px dashed #cbd5e1;background:#f8fafc;color:#94a3b8;font-size:11.5px;">${U.escHtml(sn)} (无)</span>`;
                  }
                  const on = selShSet.has(sn);
                  const cnt = part.activePeople || 0;
                  const lv = part.leaveSkipped || 0;
                  return `<button type="button" class="l-sheet-chip" data-sidx="${sIdx}" style="display:inline-flex;align-items:center;gap:4px;padding:3px 9px;border-radius:999px;border:1px solid ${on ? '#2563eb' : '#cbd5e1'};background:${on ? '#2563eb' : '#fff'};color:${on ? '#fff' : '#334155'};font-weight:${on ? '700' : '500'};cursor:pointer;font-size:12px;">
                    <span>${on ? '☑' : '☐'}</span>
                    <span>${U.escHtml(sn)}</span>
                    <span style="font-size:10.5px;opacity:${on ? '0.9' : '0.7'};">(${cnt}${lv ? `/休${lv}` : ''})</span>
                  </button>`;
                }).join('')}
              ` : `
                <span style="color:#b45309;">旧缓存，重新拖入导入即可开启子表多选。</span>
              `}
              ${state.sheetConfigFile ? `<button type="button" id="l-sh-close" style="margin-left:auto;border:none;background:transparent;color:#92400e;cursor:pointer;font-weight:700;font-size:12px;">✕ 收起</button>` : ''}
            </div>`;
          })() : ''}`;
        })()}

        <div class="toolbar" style="margin-bottom:0;gap:5px;">
          <button class="btn ${state.viewMode === 'matrix' ? 'btn-primary' : ''}" id="l-v-matrix" title="原总表（未扣减）">原表 (${agg.scopedCount})</button>
          <button class="btn ${state.viewMode === 'deducted' ? 'btn-primary' : ''}" id="l-v-deducted" style="${state.viewMode === 'deducted' ? '' : 'border-color:#5eead4;color:#0f766e;background:#f0fdfa;'}" title="扣减后总表（实发）">实发 (${agg.deductTotalMatched})</button>
          <button class="btn ${state.viewMode === 'deduct_detail' ? 'btn-primary' : ''}" id="l-v-deduct-detail" title="扣减人员明细">扣减 (${agg.deductTotalMatched + agg.deductTotalUnmatched})</button>
          <button class="btn ${state.viewMode === 'items' ? 'btn-primary' : ''}" id="l-v-items" title="纯劳保物资汇总">汇总</button>
          <button class="btn ${state.viewMode === 'issues' ? 'btn-primary' : ''}" id="l-v-issues" title="问题人员核对">问题 (${agg.allIssues.length})</button>
          <button class="btn ${state.viewMode === 'workshops' ? 'btn-primary' : ''}" id="l-v-ws" title="已导入车间清单">车间 (${agg.scopedCount}${isAllMode ? '' : `/${deskWorkshops.length}`})</button>
          <button class="btn ${state.viewMode === 'detail' ? 'btn-primary' : ''}" id="l-v-detail" title="未休假发放明细">明细</button>
          ${showDeskATabs ? `
            <button class="btn ${state.viewMode === 'out_hjf' ? 'btn-primary' : ''}" id="l-v-out-hjf" style="${state.viewMode === 'out_hjf' ? '' : 'border-color:#93c5fd;color:#1d4ed8;background:#eff6ff;'}" title="A岗 · HJF 劳保出库表(14列)">HJF出库 (${agg.hjfOutRows.length})</button>
            <button class="btn ${state.viewMode === 'out_ost' ? 'btn-primary' : ''}" id="l-v-out-ost" style="${state.viewMode === 'out_ost' ? '' : 'border-color:#5eead4;color:#0f766e;background:#f0fdfa;'}" title="A岗 · OST 劳保出库表（旧版）">OST出库 (${agg.ostOutRows.length})</button>
            <button class="btn ${state.viewMode === 'out_ost_vnext' ? 'btn-primary' : ''}" id="l-v-out-ost-vn" style="${state.viewMode === 'out_ost_vnext' ? '' : 'border-color:#fcd34d;color:#92400e;background:#fffbeb;'}" title="A岗 · OST(新) 劳保出库表（按 HJF 14 列模板）">OST(新)出库 (${agg.ostVnextOutRows.length})</button>
          ` : ''}
          ${showDeskBTabs ? `
            <button class="btn ${state.viewMode === 'out_kps' ? 'btn-primary' : ''}" id="l-v-out-kps" style="${state.viewMode === 'out_kps' ? '' : 'border-color:#c4b5fd;color:#6d28d9;background:#f5f3ff;'}" title="B岗 · KPS 劳保出库表（按 HJF 14 列模板）">KPS出库 (${agg.kpsOutRows.length})</button>
            <button class="btn ${state.viewMode === 'out_bjl' ? 'btn-primary' : ''}" id="l-v-out-bjl" style="${state.viewMode === 'out_bjl' ? '' : 'border-color:#7dd3fc;color:#0369a1;background:#f0f9ff;'}" title="B岗 · BJL 劳保出库表（按 HJF 14 列模板）">BJL出库 (${agg.bjlOutRows.length})</button>
            <button class="btn ${state.viewMode === 'out_ckm' ? 'btn-primary' : ''}" id="l-v-out-ckm" style="${state.viewMode === 'out_ckm' ? '' : 'border-color:#f9a8d4;color:#be185d;background:#fdf2f8;'}" title="B岗 · CKM 劳保出库表（按 HJF 14 列模板）">CKM出库 (${agg.ckmOutRows.length})</button>
          ` : ''}
          ${state.viewMode === 'matrix' && agg.matrixRows.length > 0 ? `<span style="flex:1"></span><button class="btn" id="l-copy-matrix" style="border-color:#93c5fd;color:#1d4ed8;background:#eff6ff;" title="复制原总表到剪贴板">📋 复制</button>` : ''}
          ${state.viewMode === 'deducted' && agg.dedMatrixRows.length > 0 ? `<span style="flex:1"></span><button class="btn" id="l-copy-deducted" style="border-color:#5eead4;color:#0f766e;background:#f0fdfa;" title="复制扣减后总表到剪贴板">📋 复制</button>` : ''}
          ${state.viewMode === 'out_hjf' && agg.hjfOutRows.length > 0 ? `<span style="flex:1"></span><button class="btn" id="l-copy-out-hjf" style="border-color:#93c5fd;color:#1d4ed8;background:#eff6ff;" title="复制 HJF 出库表到剪贴板">📋 复制</button>` : ''}
          ${state.viewMode === 'out_ost' && agg.ostOutRows.length > 0 ? `<span style="flex:1"></span><button class="btn" id="l-copy-out-ost" style="border-color:#5eead4;color:#0f766e;background:#f0fdfa;" title="复制 OST 出库表到剪贴板">📋 复制</button>` : ''}
          ${state.viewMode === 'out_ost_vnext' && agg.ostVnextOutRows.length > 0 ? `<span style="flex:1"></span><button class="btn" id="l-copy-out-ost-vn" style="border-color:#fcd34d;color:#92400e;background:#fffbeb;" title="复制 OST(新) 14 列劳保出库表到剪贴板">📋 复制</button>` : ''}
          ${state.viewMode === 'out_kps' && agg.kpsOutRows.length > 0 ? `<span style="flex:1"></span><button class="btn" id="l-copy-out-kps" style="border-color:#c4b5fd;color:#6d28d9;background:#f5f3ff;" title="复制 KPS 14 列劳保出库表到剪贴板">📋 复制</button>` : ''}
          ${state.viewMode === 'out_bjl' && agg.bjlOutRows.length > 0 ? `<span style="flex:1"></span><button class="btn" id="l-copy-out-bjl" style="border-color:#7dd3fc;color:#0369a1;background:#f0f9ff;" title="复制 BJL 14 列劳保出库表到剪贴板">📋 复制</button>` : ''}
          ${state.viewMode === 'out_ckm' && agg.ckmOutRows.length > 0 ? `<span style="flex:1"></span><button class="btn" id="l-copy-out-ckm" style="border-color:#f9a8d4;color:#be185d;background:#fdf2f8;" title="复制 CKM 14 列劳保出库表到剪贴板">📋 复制</button>` : ''}
        </div>
      </div>

      <div class="panel">
        ${state.viewMode === 'deducted' && agg.qtySourceNotes && agg.qtySourceNotes.length > 0 ? `
          <div style="background:#eff6ff;border:1px solid #93c5fd;color:#1e40af;border-radius:8px;padding:9px 12px;margin-bottom:10px;font-size:12.5px;">
            ℹ️ 数量口径说明：${U.escHtml(agg.qtySourceNotes.join(' ｜ '))}
          </div>
        ` : ''}
        ${deskWorkshops.length > 0 && missingParts.length > 0 ? `
          <div style="background:#fffbeb;border:1px solid #f59e0b;color:#92400e;border-radius:8px;padding:9px 12px;margin-bottom:10px;font-size:12.5px;">
            ⚠️ 尚未导入${missingParts.join('、')}，对应侧的问题人员无法核对！请点右上「⚙️ 更多」导入名单。
          </div>
        ` : ''}
        ${(state.viewMode === 'deducted' || state.viewMode === 'deduct_detail') && agg.hasOldWsWithoutPpeMap ? `
          <div style="background:#fffbeb;border:1px solid #f59e0b;color:#92400e;border-radius:8px;padding:9px 12px;margin-bottom:10px;font-size:12.5px;">
            ⚠️ 部分已缓存车间表缺少逐人劳保数量，已尝试按明细回推；如需最精准核减请重新拖入该车间表。
          </div>
        ` : ''}
        ${(state.viewMode === 'issues' || state.viewMode === 'deducted' || state.viewMode === 'deduct_detail') ? `
          <div id="l-deduct-bar" class="toolbar" style="padding:8px 10px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;margin-bottom:10px;">
            <button class="btn" id="l-up-deduct" style="border-color:#5eead4;color:#0f766e;background:#f0fdfa;" title="点击选择或拖入扣减名单（支持直接上传导出的问题人员核对清单）">📥 导入扣减</button>
            <input type="file" id="l-in-deduct" accept=".xlsx,.xls,.csv" multiple class="hidden-input" />
            ${state.viewMode === 'issues' && agg.allIssues.length > 0 ? `
              <button class="btn" id="l-ded-check-all" title="勾选当前全部问题人员">☑️ 全选</button>
              <button class="btn" id="l-ded-check-preset" title="一键勾选离职+查无此人">⚡ 离职/查无</button>
            ` : ''}
            ${agg.deductUniqueCount > 0 ? `<button class="btn btn-danger" id="l-ded-clear" title="清空已扣减名单">🗑️ 清空扣减 (${agg.deductUniqueCount})</button>` : ''}
            <span class="pill ${agg.deductTotalMatched > 0 ? 'pill-green' : 'pill-blue'}">已扣 ${agg.deductTotalMatched}</span>
            ${agg.deductTotalUnmatched > 0 ? `<span class="pill pill-orange">未匹配 ${agg.deductTotalUnmatched}</span>` : ''}
            ${state.deductFileName ? `<span class="pill pill-blue">${U.escHtml(state.deductFileName)}</span>` : ''}
          </div>
        ` : ''}
        ${(state.viewMode === 'out_hjf' || state.viewMode === 'out_ost' || state.viewMode === 'out_ost_vnext' || state.viewMode === 'out_kps' || state.viewMode === 'out_bjl' || state.viewMode === 'out_ckm') ? (() => {
          const isOstBar = state.viewMode === 'out_ost';
          const isOstVnBar = state.viewMode === 'out_ost_vnext';
          const isKpsBar = state.viewMode === 'out_kps';
          const isBjlBar = state.viewMode === 'out_bjl';
          const isCkmBar = state.viewMode === 'out_ckm';
          const st = isOstBar ? agg.ostOutStats : (isOstVnBar ? agg.ostVnextOutStats : (isKpsBar ? agg.kpsOutStats : (isBjlBar ? agg.bjlOutStats : (isCkmBar ? agg.ckmOutStats : agg.hjfOutStats))));
          const curF = state.outFilter || 'ALL';
          const mkBtn = (key, text, warnStyle) => {
            const on = curF === key;
            return `<button type="button" class="l-out-flt" data-flt="${key}" style="padding:3px 9px;border-radius:999px;border:1px solid ${on ? '#2563eb' : (warnStyle ? '#fca5a5' : '#cbd5e1')};background:${on ? '#2563eb' : (warnStyle ? '#fef2f2' : '#fff')};color:${on ? '#fff' : (warnStyle ? '#b91c1c' : '#334155')};font-weight:${on ? '700' : '600'};cursor:pointer;font-size:11.5px;">${text}</button>`;
          };
          return `
          <div id="l-out-bar" style="display:flex;flex-direction:column;gap:8px;padding:10px 12px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:8px;margin-bottom:12px;">
            <div class="toolbar" style="margin-bottom:0;gap:8px;">
              <button class="btn" id="l-up-out-edit" style="border-color:#93c5fd;color:#1d4ed8;background:#eff6ff;" title="在 Excel 里改完编码/领料人/数量后拖回或点击导入，一键重新生成并联动扣减后总表">📥 回导修改</button>
              <input type="file" id="l-in-out-edit" accept=".xlsx,.xls,.csv" class="hidden-input" />
              <button class="btn" id="l-batch-remark" title="一键统一设置当前公司全部出库行的备注">✏️ 改备注</button>
              ${isOstBar ? `<button class="btn" id="l-batch-date" title="一键统一设置当前 OST 全部出库行的日期（如 2026-12-20）">📅 填日期</button>` : ''}
              <button class="btn" id="l-refresh-cache" title="只读刷新 HJF/KPS/OST 领料人及现存量编码缓存">🔄 刷新</button>
              <button class="btn btn-danger" id="l-reset-out-edit" ${agg.overrideCount === 0 ? 'disabled' : ''} title="清空劳保出库表的手动与回导修改，恢复默认计算结果">↺ 重置${agg.overrideCount > 0 ? ` (${agg.overrideCount})` : ''}</button>
              <span class="pill pill-blue" style="font-size:11.5px;" title="已加载外部编码与领料人缓存">HJF编码 ${extCache.hjfCodeCount} / KPS编码 ${extCache.kpsCodeCount} / OST编码 ${extCache.ostCodeCount} / OST(新)编码 ${extCache.ostVnextCodeCount}</span>
            </div>
            <div style="display:flex;flex-wrap:wrap;align-items:center;gap:8px;font-size:11.5px;">
              <span style="color:#475569;font-weight:700;">排查：</span>
              ${mkBtn('ALL', `全部 (${st.total})`, false)}
              ${mkBtn('missing_code', `缺编码 (${st.missingCodeCnt})`, st.missingCodeCnt > 0)}
              ${mkBtn('missing_person', `缺领料人 (${st.missingPersonCnt})`, st.missingPersonCnt > 0)}
              ${mkBtn('low_stock', `库存不足 (${st.lowStockCnt})`, st.lowStockCnt > 0)}
            </div>
          </div>`;
        })() : ''}
        <div id="l-table-box"></div>
      </div>
    `;

    U.wireToolsTrigger(root, '#l-tools-btn', '#l-tools-vault', '劳保发放统计 · 5家公司名单底库', 'A岗（HJF/OST）与 B岗（KPS/BJL/CKM）中/印花名册互不覆盖，支持点击或直接拖入按钮');
    const rosterPillTrigger = root.querySelector('#l-roster-pill-trigger');
    if (rosterPillTrigger) {
      rosterPillTrigger.onclick = () => {
        const tb = root.querySelector('#l-tools-btn');
        if (tb) tb.click();
      };
    }

    const switchActiveCompany = (co) => {
      if (state.activeCompany === co) return;
      state.activeCompany = co;
      try { localStorage.setItem(COMPANY_MODE_KEY, co); } catch (_) {}
      renderModule(root);
      U.toast(`已切换车间表拖入/导入归属：${co}`, 'info');
    };
    const switchDeskGroup = (nextDesk) => {
      if (state.deskGroup === nextDesk) return;
      state.deskGroup = nextDesk;
      state.page = 1;
      try { localStorage.setItem(DESK_GROUP_KEY, nextDesk); } catch (_) {}
      if (nextDesk === 'A' && DESK_B_COS.has(state.activeCompany)) {
        state.activeCompany = 'HJF';
        try { localStorage.setItem(COMPANY_MODE_KEY, 'HJF'); } catch (_) {}
        if (['out_kps', 'out_bjl', 'out_ckm'].includes(state.viewMode)) state.viewMode = 'out_hjf';
      } else if (nextDesk === 'B' && !DESK_B_COS.has(state.activeCompany)) {
        state.activeCompany = 'KPS';
        try { localStorage.setItem(COMPANY_MODE_KEY, 'KPS'); } catch (_) {}
        if (['out_hjf', 'out_ost', 'out_ost_vnext'].includes(state.viewMode)) state.viewMode = 'out_kps';
      }
      renderModule(root);
      U.toast(`已切换岗位视图：${nextDesk === 'A' ? 'A岗 · HJF+OST' : (nextDesk === 'B' ? 'B岗 · KPS+BJL+CKM' : '全部公司')}`, 'info');
    };
    const btnDeskAll = root.querySelector('#l-desk-all');
    const btnDeskA = root.querySelector('#l-desk-a');
    const btnDeskB = root.querySelector('#l-desk-b');
    if (btnDeskAll) btnDeskAll.onclick = () => switchDeskGroup('ALL');
    if (btnDeskA) btnDeskA.onclick = () => switchDeskGroup('A');
    if (btnDeskB) btnDeskB.onclick = () => switchDeskGroup('B');

    const selCo = root.querySelector('#l-co-sel');
    if (selCo) selCo.onchange = e => switchActiveCompany(e.target.value);
    root.querySelectorAll('.l-co-btn').forEach(btn => {
      btn.onclick = () => switchActiveCompany(btn.dataset.co);
    });

    const bindDropOnBtn = (btnEl, onFiles) => {
      if (!btnEl) return;
      const setHl = (on) => {
        btnEl.style.outline = on ? '2px dashed #2563eb' : '';
        btnEl.style.outlineOffset = on ? '2px' : '';
        btnEl.style.filter = on ? 'brightness(0.95)' : '';
      };
      btnEl.addEventListener('dragenter', e => { e.preventDefault(); e.stopPropagation(); setHl(true); });
      btnEl.addEventListener('dragover', e => { e.preventDefault(); e.stopPropagation(); setHl(true); });
      btnEl.addEventListener('dragleave', e => { e.preventDefault(); e.stopPropagation(); setHl(false); });
      btnEl.addEventListener('drop', async e => {
        e.preventDefault();
        e.stopPropagation();
        setHl(false);
        const files = Array.from((e.dataTransfer && e.dataTransfer.files) || []);
        if (files.length) await onFiles(files);
      });
    };

    const syncToolsModal = (wasOpen) => {
      if (!wasOpen) return;
      const tb = root.querySelector('#l-tools-btn');
      if (tb) tb.click();
    };

    const clearCnCompany = async (co) => {
      const target = String(co || '').toUpperCase();
      const wasOpen = Boolean(document.getElementById('wb-mod-tools-modal'));
      Object.keys(state.cnById).forEach(k => {
        const c = String(state.cnById[k]?.company || '').toUpperCase();
        if (c === target) delete state.cnById[k];
      });
      Object.keys(state.cnByName).forEach(k => {
        const kept = (state.cnByName[k] || []).filter(rec => String(rec?.company || '').toUpperCase() !== target);
        if (kept.length) state.cnByName[k] = kept;
        else delete state.cnByName[k];
      });
      const cnCnts = recountCnRosters(state.cnById, state.cnByName);
      state.cnRosterHjfCount = cnCnts.hjfCnt;
      state.cnRosterOstCount = cnCnts.ostCnt;
      state.cnRosterKpsCount = cnCnts.kpsCnt;
      state.cnRosterBjlCount = cnCnts.bjlCnt;
      state.cnRosterCkmCount = cnCnts.ckmCnt;
      state.cnRosterOtherCount = cnCnts.otherCnt;
      state.cnRosterCount = cnCnts.total;
      if (!cnCnts.total) state.cnRosterFileName = '';
      if (state.workshops.length) reAuditAllWorkshops();
      await saveLocalRosters();
      persistState();
      renderModule(root);
      syncToolsModal(wasOpen);
      U.toast(`已清空 ${target} 中方人员底库`, 'info');
    };

    const clearIdCompany = async (co) => {
      const target = String(co || '').toUpperCase();
      const wasOpen = Boolean(document.getElementById('wb-mod-tools-modal'));
      Object.keys(state.idByNik).forEach(k => {
        if (String(state.idByNik[k]?.company || '').toUpperCase() === target) delete state.idByNik[k];
      });
      const idCnts = recountIdRosters(state.idByNik);
      state.idRosterHjfCount = idCnts.hjfCnt;
      state.idRosterOstCount = idCnts.ostCnt;
      state.idRosterKpsCount = idCnts.kpsCnt;
      state.idRosterBjlCount = idCnts.bjlCnt;
      state.idRosterCkmCount = idCnts.ckmCnt;
      state.idRosterOtherCount = idCnts.otherCnt;
      state.idRosterCount = idCnts.total;
      if (!idCnts.total) state.idRosterFileName = '';
      if (state.workshops.length) reAuditAllWorkshops();
      await saveLocalRosters();
      persistState();
      renderModule(root);
      syncToolsModal(wasOpen);
      U.toast(`已清空 ${target} 印方人员底库`, 'info');
    };

    root.querySelectorAll('[data-up-cn]').forEach(btn => {
      const co = btn.dataset.upCn;
      const inp = root.querySelector(`#l-in-cn-${co.toLowerCase()}`);
      const handleFiles = async (files) => {
        const wasOpen = Boolean(document.getElementById('wb-mod-tools-modal'));
        for (const f of files) {
          try { await loadCnRosterFile(f, co); }
          catch (err) { U.toast(`${co} 中方名单导入失败：` + err.message, 'error'); }
        }
        renderModule(root);
        syncToolsModal(wasOpen);
      };
      btn.onclick = () => inp && inp.click();
      bindDropOnBtn(btn, handleFiles);
      if (inp) {
        inp.onchange = async e => {
          if (e.target.files && e.target.files.length) await handleFiles(Array.from(e.target.files));
          e.target.value = '';
        };
      }
    });
    root.querySelectorAll('[data-clr-cn]').forEach(btn => {
      btn.onclick = () => clearCnCompany(btn.dataset.clrCn);
    });

    root.querySelectorAll('[data-up-id]').forEach(btn => {
      const co = btn.dataset.upId;
      const inp = root.querySelector(`#l-in-id-${co.toLowerCase()}`);
      const handleFiles = async (files) => {
        const wasOpen = Boolean(document.getElementById('wb-mod-tools-modal'));
        for (const f of files) {
          try { await loadIdRosterFile(f, co); }
          catch (err) { U.toast(`${co} 印方名单导入失败：` + err.message, 'error'); }
        }
        renderModule(root);
        syncToolsModal(wasOpen);
      };
      btn.onclick = () => inp && inp.click();
      bindDropOnBtn(btn, handleFiles);
      if (inp) {
        inp.onchange = async e => {
          if (e.target.files && e.target.files.length) await handleFiles(Array.from(e.target.files));
          e.target.value = '';
        };
      }
    });
    root.querySelectorAll('[data-clr-id]').forEach(btn => {
      btn.onclick = () => clearIdCompany(btn.dataset.clrId);
    });

    const btnIdResign = root.querySelector('#l-up-id-resign');
    const inIdResign = root.querySelector('#l-in-id-resign');
    const handleIdResignFiles = async (files) => {
      const wasOpen = Boolean(document.getElementById('wb-mod-tools-modal'));
      for (const f of files) {
        try { await loadIdResignRosterFile(f); }
        catch (err) { U.toast('印方离职名单导入失败：' + err.message, 'error'); }
      }
      renderModule(root);
      syncToolsModal(wasOpen);
    };
    if (btnIdResign && inIdResign) {
      btnIdResign.onclick = () => inIdResign.click();
      bindDropOnBtn(btnIdResign, handleIdResignFiles);
      inIdResign.onchange = async e => {
        if (e.target.files && e.target.files.length) await handleIdResignFiles(Array.from(e.target.files));
        e.target.value = '';
      };
    }
    const btnClearResign = root.querySelector('#l-clear-id-resign');
    if (btnClearResign) {
      btnClearResign.onclick = () => clearIdResignRoster(root);
    }

    const btnWs = root.querySelector('#l-up-ws');
    const inWs = root.querySelector('#l-in-ws');
    btnWs.onclick = () => inWs.click();
    bindDropOnBtn(btnWs, async (files) => { await loadWorkshopFiles(files, state.activeCompany); renderModule(root); });
    inWs.onchange = async e => {
      if (e.target.files && e.target.files.length) {
        await loadWorkshopFiles(e.target.files, state.activeCompany);
        renderModule(root);
      }
      e.target.value = '';
    };

    const btnDelCur = root.querySelector('#l-del-cur-ws');
    if (btnDelCur && activeSingleWs) {
      btnDelCur.onclick = () => removeWorkshopFile(activeSingleWs.fileName, root);
    }
    const btnFilesToggle = root.querySelector('#l-files-toggle');
    if (btnFilesToggle) {
      btnFilesToggle.onclick = () => {
        if (state.filesExpanded || state.sheetConfigFile) {
          state.filesExpanded = false;
          state.sheetConfigFile = '';
        } else {
          state.filesExpanded = true;
        }
        renderModule(root);
      };
    }
    const btnChipAll = root.querySelector('.l-file-chip-all');
    if (btnChipAll) {
      btnChipAll.onclick = () => {
        state.selectedWorkshops = [];
        syncWorkshopFilter();
        state.page = 1;
        persistState();
        renderModule(root);
      };
    }
    root.querySelectorAll('.l-file-chip-co').forEach(el => {
      el.onclick = () => {
        const co = el.dataset.co;
        state.selectedWorkshops = deskWorkshops
          .filter(w => String(w.expectedCompany || 'HJF').toUpperCase() === co)
          .map(w => w.fileName);
        syncWorkshopFilter();
        state.page = 1;
        persistState();
        renderModule(root);
      };
    });
    const btnChipInvert = root.querySelector('.l-file-chip-invert');
    if (btnChipInvert) {
      btnChipInvert.onclick = () => {
        const curSet = new Set(selList);
        state.selectedWorkshops = deskWorkshops
          .filter(w => !curSet.has(w.fileName))
          .map(w => w.fileName);
        syncWorkshopFilter();
        state.page = 1;
        persistState();
        renderModule(root);
      };
    }
    root.querySelectorAll('.l-file-chip-sel').forEach(el => {
      el.onclick = () => {
        const fn = el.dataset.fn;
        if (!fn) return;
        const cur = new Set(selList);
        if (cur.has(fn)) cur.delete(fn);
        else cur.add(fn);
        state.selectedWorkshops = Array.from(cur);
        syncWorkshopFilter();
        state.page = 1;
        persistState();
        renderModule(root);
      };
    });
    root.querySelectorAll('.l-file-chip-sheets').forEach(el => {
      el.onclick = e => {
        e.stopPropagation();
        const fn = el.dataset.fn;
        if (!fn) return;
        state.sheetConfigFile = state.sheetConfigFile === fn ? '' : fn;
        renderModule(root);
      };
    });
    root.querySelectorAll('.l-file-chip-del').forEach(el => {
      el.onclick = e => {
        e.stopPropagation();
        const fn = el.dataset.fn;
        if (fn) {
          if (state.sheetConfigFile === fn) state.sheetConfigFile = '';
          removeWorkshopFile(fn, root);
        }
      };
    });

    if (sheetConfigWs && sheetConfigWs.sheetsData) {
      const updateTargetSheets = (nextList) => {
        sheetConfigWs.selectedSheets = nextList;
        applySelectedSheets(sheetConfigWs);
        state.page = 1;
        persistState();
        renderModule(root);
      };
      root.querySelectorAll('.l-sheet-chip').forEach(el => {
        el.onclick = () => {
          const sn = (sheetConfigWs.availableSheets || [])[Number(el.dataset.sidx)];
          if (!sn || !sheetConfigWs.sheetsData[sn]) return;
          const cur = new Set(sheetConfigWs.selectedSheets || []);
          if (cur.has(sn)) cur.delete(sn);
          else cur.add(sn);
          updateTargetSheets(Array.from(cur));
        };
      });
      const btnShAll = root.querySelector('#l-sh-all');
      if (btnShAll) {
        btnShAll.onclick = () => {
          const valid = (sheetConfigWs.availableSheets || []).filter(sn => Boolean(sheetConfigWs.sheetsData[sn]));
          updateTargetSheets(valid);
        };
      }
      const btnShNone = root.querySelector('#l-sh-none');
      if (btnShNone) {
        btnShNone.onclick = () => updateTargetSheets([]);
      }
    }
    const btnShClose = root.querySelector('#l-sh-close');
    if (btnShClose) {
      btnShClose.onclick = () => { state.sheetConfigFile = ''; renderModule(root); };
    }

    const btnClear = root.querySelector('#l-clear-ws');
    if (btnClear) {
      btnClear.onclick = () => {
        if (state.workshops.length && WB.Trash) {
          WB.Trash.push({
            modId: 'mod_laobao', modLabel: '劳保发放统计', company: '全公司',
            category: 'lb_workshops_clear',
            title: `清空全部劳保车间表（${state.workshops.length} 份）`,
            summary: state.workshops.slice(0, 4).map(w => w.fileName).join('、'),
            count: state.workshops.length,
            restoreAction: 'lb_workshops',
            locateHint: { viewMode: 'workshops' },
            payload: { workshops: state.workshops }
          });
        }
        state.workshops = [];
        state.selectedWorkshops = [];
        state.sheetConfigFile = '';
        state.workshopFilter = 'ALL';
        state.page = 1;
        sessionWorkbooks.clear();
        persistState();
        renderModule(root);
        U.toast('已清空全部已导入的车间劳保表（中/印人员名单保留）', 'info');
      };
    }

        root.querySelector('#l-v-matrix').onclick = () => { state.viewMode = 'matrix'; state.page = 1; persistState(); renderModule(root); };
    root.querySelector('#l-v-deducted').onclick = () => { state.viewMode = 'deducted'; state.page = 1; persistState(); renderModule(root); };
    root.querySelector('#l-v-deduct-detail').onclick = () => { state.viewMode = 'deduct_detail'; state.page = 1; persistState(); renderModule(root); };
    root.querySelector('#l-v-items').onclick = () => { state.viewMode = 'items'; state.page = 1; persistState(); renderModule(root); };
    root.querySelector('#l-v-issues').onclick = () => { state.viewMode = 'issues'; state.page = 1; persistState(); renderModule(root); };
    root.querySelector('#l-v-ws').onclick = () => { state.viewMode = 'workshops'; state.page = 1; persistState(); renderModule(root); };
    root.querySelector('#l-v-detail').onclick = () => { state.viewMode = 'detail'; state.page = 1; persistState(); renderModule(root); };
    const btnOutHjf = root.querySelector('#l-v-out-hjf');
    if (btnOutHjf) btnOutHjf.onclick = () => { state.viewMode = 'out_hjf'; state.page = 1; persistState(); renderModule(root); };
    const btnOutOst = root.querySelector('#l-v-out-ost');
    if (btnOutOst) btnOutOst.onclick = () => { state.viewMode = 'out_ost'; state.page = 1; persistState(); renderModule(root); };
    const btnOutOstVn = root.querySelector('#l-v-out-ost-vn');
    if (btnOutOstVn) btnOutOstVn.onclick = () => { state.viewMode = 'out_ost_vnext'; state.page = 1; persistState(); renderModule(root); };
    const btnOutKps = root.querySelector('#l-v-out-kps');
    if (btnOutKps) btnOutKps.onclick = () => { state.viewMode = 'out_kps'; state.page = 1; persistState(); renderModule(root); };
    const btnOutBjl = root.querySelector('#l-v-out-bjl');
    if (btnOutBjl) btnOutBjl.onclick = () => { state.viewMode = 'out_bjl'; state.page = 1; persistState(); renderModule(root); };
    const btnOutCkm = root.querySelector('#l-v-out-ckm');
    if (btnOutCkm) btnOutCkm.onclick = () => { state.viewMode = 'out_ckm'; state.page = 1; persistState(); renderModule(root); };

    const copyMatrixRows = async (headers, rows, toastMsg) => {
      const lines = [
        headers.join('\t'),
        ...rows.map(r => r.map(v => (v === null || v === undefined ? '' : String(v))).join('\t'))
      ];
      const tsv = lines.join('\n');
      try {
        if (typeof U.copyText === 'function') await U.copyText(tsv);
        else await navigator.clipboard.writeText(tsv);
        U.toast(toastMsg, 'success');
      } catch (err) {
        U.toast('复制失败：' + (err && err.message ? err.message : '请检查剪贴板权限'), 'error');
      }
    };
    const btnCopyMatrix = root.querySelector('#l-copy-matrix');
    if (btnCopyMatrix) {
      btnCopyMatrix.onclick = () => copyMatrixRows(
        agg.matrixHeaders,
        agg.matrixRows,
        `已复制各车间劳保总表（${agg.scopedCount} 个车间），可直接粘贴至 Excel`
      );
    }
    const btnCopyDeducted = root.querySelector('#l-copy-deducted');
    if (btnCopyDeducted) {
      btnCopyDeducted.onclick = () => copyMatrixRows(
        agg.dedMatrixHeaders,
        agg.dedMatrixRows,
        `已复制扣减后劳保总表（已扣 ${agg.deductTotalMatched} 人），可直接粘贴至 Excel`
      );
    }
    const btnCopyOutHjf = root.querySelector('#l-copy-out-hjf');
    if (btnCopyOutHjf) {
      btnCopyOutHjf.onclick = () => copyMatrixRows(
        agg.hjfOutHeaders,
        agg.hjfOutRows,
        `已复制 HJF 劳保出库表（${agg.hjfOutRows.length} 行），可直接粘贴至 Excel`
      );
    }
    const btnCopyOutOst = root.querySelector('#l-copy-out-ost');
    if (btnCopyOutOst) {
      btnCopyOutOst.onclick = () => copyMatrixRows(
        agg.ostOutHeaders,
        agg.ostOutRows,
        `已复制 OST 劳保出库表（${agg.ostOutRows.length} 行），可直接粘贴至 Excel`
      );
    }
    const btnCopyOutOstVn = root.querySelector('#l-copy-out-ost-vn');
    if (btnCopyOutOstVn) {
      btnCopyOutOstVn.onclick = () => copyMatrixRows(
        agg.hjfOutHeaders,
        agg.ostVnextOutRows,
        `已复制 OST(新) 14 列劳保出库表（${agg.ostVnextOutRows.length} 行），可直接粘贴至 Excel`
      );
    }
    const btnCopyOutKps = root.querySelector('#l-copy-out-kps');
    if (btnCopyOutKps) {
      btnCopyOutKps.onclick = () => copyMatrixRows(
        agg.hjfOutHeaders,
        agg.kpsOutRows,
        `已复制 KPS 14 列劳保出库表（${agg.kpsOutRows.length} 行），可直接粘贴至 Excel`
      );
    }
    const btnCopyOutBjl = root.querySelector('#l-copy-out-bjl');
    if (btnCopyOutBjl) {
      btnCopyOutBjl.onclick = () => copyMatrixRows(
        agg.hjfOutHeaders,
        agg.bjlOutRows,
        `已复制 BJL 14 列劳保出库表（${agg.bjlOutRows.length} 行），可直接粘贴至 Excel`
      );
    }
    const btnCopyOutCkm = root.querySelector('#l-copy-out-ckm');
    if (btnCopyOutCkm) {
      btnCopyOutCkm.onclick = () => copyMatrixRows(
        agg.hjfOutHeaders,
        agg.ckmOutRows,
        `已复制 CKM 14 列劳保出库表（${agg.ckmOutRows.length} 行），可直接粘贴至 Excel`
      );
    }

    const btnUpDeduct = root.querySelector('#l-up-deduct');
    const inDeduct = root.querySelector('#l-in-deduct');
    const handleDeductFiles = async (files) => {
      for (const f of files) {
        try { await loadDeductFile(f); }
        catch (err) { U.toast('扣减名单导入失败：' + err.message, 'error'); }
      }
      state.page = 1;
      renderModule(root);
    };
    if (btnUpDeduct && inDeduct) {
      btnUpDeduct.onclick = () => inDeduct.click();
      bindDropOnBtn(btnUpDeduct, handleDeductFiles);
      const deductBar = root.querySelector('#l-deduct-bar');
      if (deductBar) bindDropOnBtn(deductBar, handleDeductFiles);
      inDeduct.onchange = async e => {
        if (e.target.files && e.target.files.length) await handleDeductFiles(Array.from(e.target.files));
        e.target.value = '';
      };
    }
    const btnDedAll = root.querySelector('#l-ded-check-all');
    if (btnDedAll) {
      btnDedAll.onclick = () => {
        const next = new Set(state.deductManualKeys || []);
        agg.allIssues.forEach(r => {
          next.add(makePersonDeductKey(r[0], r[4], r[3] === '(缺姓名)' ? '' : r[3]));
        });
        state.deductManualKeys = Array.from(next);
        persistState();
        renderModule(root);
        U.toast(`已勾选全部问题人员（共 ${agg.allIssues.length} 人）`, 'info');
      };
    }
    const btnDedPreset = root.querySelector('#l-ded-check-preset');
    if (btnDedPreset) {
      btnDedPreset.onclick = () => {
        const next = new Set(state.deductManualKeys || []);
        let cnt = 0;
        agg.allIssues.forEach(r => {
          if (/离职|查无此/.test(r[6] || '')) {
            next.add(makePersonDeductKey(r[0], r[4], r[3] === '(缺姓名)' ? '' : r[3]));
            cnt++;
          }
        });
        state.deductManualKeys = Array.from(next);
        persistState();
        renderModule(root);
        U.toast(`已自动勾选「离职 / 查无此人」共 ${cnt} 人`, 'info');
      };
    }
    const btnDedClear = root.querySelector('#l-ded-clear');
    if (btnDedClear) {
      btnDedClear.onclick = () => clearAllDeductions(root);
    }

    async function importEditedOutboundFile(file, targetCo) {
      const parsed = await U.readSpreadsheet(file);
      const ov = ensureOutOverrides();
      const wsLabels = state.workshops.map(w => extractWorkshopLabel(w.fileName));
      const wsLabelMap = new Map();
      wsLabels.forEach(lb => {
        wsLabelMap.set(lb, lb);
        wsLabelMap.set(normDeptKey(lb), lb);
      });

      let chosenSheet = '';
      let hdrIdx = -1;
      let colMap = null;

      // 优先选择与当前公司匹配的出库表工作表
      const sheetOrder = parsed.sheetNames.slice().sort((a, b) => {
        const scoreOf = (nm) => {
          if (targetCo === 'OST_VN') return /OST\(新\).*出库|OST新.*出库/i.test(nm) ? 12 : (/OST.*出库/i.test(nm) ? 8 : 0);
          if (targetCo === 'OST') return (!/OST\(新\)/i.test(nm) && /OST.*出库/i.test(nm)) ? 10 : 0;
          if (targetCo === 'KPS') return /KPS.*出库/i.test(nm) ? 12 : 0;
          if (targetCo === 'BJL') return /BJL.*出库/i.test(nm) ? 12 : 0;
          if (targetCo === 'CKM') return /CKM.*出库/i.test(nm) ? 12 : 0;
          return /HJF.*出库/i.test(nm) ? 10 : 0;
        };
        const sa = scoreOf(a) + (/出库/i.test(a) ? 5 : 0);
        const sb = scoreOf(b) + (/出库/i.test(b) ? 5 : 0);
        return sb - sa;
      });

      for (const sn of sheetOrder) {
        const aoa = parsed.sheets[sn] || [];
        for (let r = 0; r < Math.min(10, aoa.length); r++) {
          const h = (aoa[r] || []).map(v => U.cleanStr(v));
          const iName = h.findIndex(x => /^(?:物资名称|存货名称|物料名称|劳保名称|品名)$/.test(x));
          const iQty = h.findIndex(x => /^(?:数量|实发数量|申领数量|出库数量)$/.test(x));
          const iDept = h.findIndex(x => /^(?:车间|领用部门|领料部门|部门)$/.test(x));
          if (iName >= 0 && iQty >= 0 && iDept >= 0) {
            chosenSheet = sn;
            hdrIdx = r;
            colMap = {
              dept: iDept,
              person: h.findIndex(x => /^(?:领料人|领用人)$/.test(x)),
              wh: h.findIndex(x => /^仓库/.test(x)),
              code: h.findIndex(x => /^(?:物料编码|存货编码|物资编码|编码)$/.test(x)),
              name: iName,
              spec: h.findIndex(x => /^(?:规格型号|规格)$/.test(x)),
              qty: iQty,
              unit: h.findIndex(x => /^(?:计量单位|单位)$/.test(x)),
              proj: h.findIndex(x => /^实际项目号$/.test(x)),
              line: h.findIndex(x => /^生产线$/.test(x)),
              usage: h.findIndex(x => /^(?:用途\/类别|用途)$/.test(x)),
              subject: h.findIndex(x => /^收支项目$/.test(x)),
              remark: h.findIndex(x => /^备注[:：]?$/.test(x)),
              delivery: h.findIndex(x => /^(?:是否配送|自取\/补单|自取)$/.test(x)),
              yellowSlip: h.findIndex(x => /^(?:黄单是否回收|特殊情况)$/.test(x)),
              date: h.findIndex(x => /^日期$/.test(x)),
              subItem: h.findIndex(x => /^子项号$/.test(x)),
              usageCode: h.findIndex(x => /^(?:用途编码|使用位置)$/.test(x)),
              locCode: h.findIndex(x => /^货位编码$/.test(x)),
              locName: h.findIndex(x => /^货位名称$/.test(x)),
              projCat: h.findIndex(x => /^项目大类$/.test(x))
            };
            break;
          }
        }
        if (chosenSheet) break;
      }

      if (!chosenSheet || hdrIdx < 0 || !colMap) {
        throw new Error('未识别到出库表表头（需包含：车间/领用部门、物资名称、数量）');
      }

      const aoa = parsed.sheets[chosenSheet] || [];
      let rowsApplied = 0;
      let codesUpdated = 0;
      let personsUpdated = 0;
      let qtysUpdated = 0;

      for (let r = hdrIdx + 1; r < aoa.length; r++) {
        const row = aoa[r] || [];
        const rawDept = colMap.dept >= 0 ? U.cleanStr(row[colMap.dept]) : (colMap.person >= 0 ? U.cleanStr(row[colMap.person]) : '');
        const rawName = U.cleanStr(row[colMap.name]);
        if (!rawDept || !rawName) continue;
        if (/^(?:合计|总计|小计)$/.test(rawDept) || /^(?:合计|总计|小计)$/.test(rawName)) continue;

        const cleanDept = rawDept.replace(/的+$/g, '').trim();
        const label = wsLabelMap.get(cleanDept) || wsLabelMap.get(normDeptKey(cleanDept)) || cleanDept;
        const cat = normalizePpeCategory(rawName) || rawName;
        const rowKey = `${targetCo}||${label}||${cat}`;

        if (colMap.code >= 0) {
          const cVal = typeof U.formatCode === 'function' ? U.formatCode(row[colMap.code]) : U.cleanStr(row[colMap.code]);
          if (cVal) {
            ov.codeByCat[`${targetCo}||${cat}`] = cVal;
            codesUpdated++;
          }
        }
        if (colMap.person >= 0) {
          const pVal = U.cleanStr(row[colMap.person]);
          if (pVal) {
            ov.personByWs[`${targetCo}||${label}`] = pVal;
            if (targetCo === 'OST' && pVal !== label && WB.OstDeptPersons && typeof WB.OstDeptPersons.upsert === 'function') {
              try { WB.OstDeptPersons.upsert(pVal, label, undefined, 'laobao'); } catch (_) {}
            }
            personsUpdated++;
          }
        }
        if (colMap.qty >= 0) {
          const qRaw = U.cleanStr(row[colMap.qty]);
          if (qRaw !== '') {
            const qVal = Math.max(0, parseReqQty(qRaw));
            ov.qtyByKey[rowKey] = qVal;
            qtysUpdated++;
          }
        }

        const rf = ov.rowFields[rowKey] || {};
        const setField = (prop, cIdx) => {
          if (cIdx >= 0) {
            const v = U.cleanStr(row[cIdx]);
            if (v !== '' || rf[prop] !== undefined) rf[prop] = v;
          }
        };
        setField('wh', colMap.wh);
        setField('spec', colMap.spec);
        setField('unit', colMap.unit);
        setField('proj', colMap.proj);
        setField('line', colMap.line);
        setField('usage', colMap.usage);
        setField('subject', colMap.subject);
        setField('remark', colMap.remark);
        setField('delivery', colMap.delivery);
        setField('yellowSlip', colMap.yellowSlip);
        setField('date', colMap.date);
        setField('subItem', colMap.subItem);
        setField('usageCode', colMap.usageCode);
        setField('locCode', colMap.locCode);
        setField('locName', colMap.locName);
        setField('projCat', colMap.projCat);
        if (Object.keys(rf).length > 0) ov.rowFields[rowKey] = rf;
        rowsApplied++;
      }

      if (rowsApplied === 0) {
        throw new Error(`工作表 [${chosenSheet}] 中未读到有效出库明细行`);
      }
      persistState();
      U.toast(`已回导 ${rowsApplied} 行（编码 ${codesUpdated} / 领料人 ${personsUpdated} / 数量 ${qtysUpdated}），已联动更新扣减后总表与汇总`, 'success');
    }

    const btnUpOutEdit = root.querySelector('#l-up-out-edit');
    const inOutEdit = root.querySelector('#l-in-out-edit');
    const handleOutEditFiles = async (files) => {
      const targetCo = state.viewMode === 'out_ost' ? 'OST' : (state.viewMode === 'out_ost_vnext' ? 'OST_VN' : (state.viewMode === 'out_kps' ? 'KPS' : (state.viewMode === 'out_bjl' ? 'BJL' : (state.viewMode === 'out_ckm' ? 'CKM' : 'HJF'))));
      for (const f of files) {
        try { await importEditedOutboundFile(f, targetCo); }
        catch (err) { U.toast('回导已修改出库表失败：' + err.message, 'error'); }
      }
      renderModule(root);
    };
    if (btnUpOutEdit && inOutEdit) {
      btnUpOutEdit.onclick = () => inOutEdit.click();
      bindDropOnBtn(btnUpOutEdit, handleOutEditFiles);
      const outBar = root.querySelector('#l-out-bar');
      if (outBar) bindDropOnBtn(outBar, handleOutEditFiles);
      inOutEdit.onchange = async e => {
        if (e.target.files && e.target.files.length) await handleOutEditFiles(Array.from(e.target.files));
        e.target.value = '';
      };
    }

    const btnRefreshCache = root.querySelector('#l-refresh-cache');
    if (btnRefreshCache) {
      btnRefreshCache.onclick = async () => {
        await refreshExternalCaches(false);
        renderModule(root);
      };
    }

    const btnResetOutEdit = root.querySelector('#l-reset-out-edit');
    if (btnResetOutEdit) {
      btnResetOutEdit.onclick = () => {
        state.outOverrides = { codeByCat: {}, personByWs: {}, qtyByKey: {}, rowFields: {} };
        persistState();
        renderModule(root);
        U.toast('已重置劳保出库表的全部手动与回导修改', 'info');
      };
    }

            function exportLaobaoStyledWorkbook(sheetConfigs, fileName) {
      const ExcelJS = window.ExcelJS;
      if (!ExcelJS) {
        U.exportWorkbook(sheetConfigs, fileName);
        return;
      }
      (async () => {
        try {
          const ejWb = new ExcelJS.Workbook();
          ejWb.creator = 'HJF/OST Workbench';
          ejWb.created = new Date();
          const FONT_NAME = 'Microsoft YaHei';
          const thinBorder = {
            top: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
          };
          const totalBorder = {
            top: { style: 'medium', color: { argb: 'FF64748B' } },
            bottom: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            left: { style: 'thin', color: { argb: 'FFCBD5E1' } },
            right: { style: 'thin', color: { argb: 'FFCBD5E1' } }
          };
          const visLen = s => {
            let w = 0;
            const str = String(s ?? '');
            for (let i = 0; i < str.length; i++) w += str.charCodeAt(i) > 127 ? 2.1 : 1.1;
            return w;
          };
          const getTheme = name => {
            if (/OST劳保出库|扣减后/.test(name)) return { hdrBg: 'FF0F5257', tabColor: 'FF0F5257', totalBg: 'FFCCFBF1' };
            if (/HJF劳保出库/.test(name)) return { hdrBg: 'FF1E3A5F', tabColor: 'FF1E3A5F', totalBg: 'FFDBEAFE' };
            if (/扣减人员及数量明细|扣减明细/.test(name)) return { hdrBg: 'FF92400E', tabColor: 'FFB45309', totalBg: 'FFFEF3C7' };
            if (/问题人员/.test(name)) return { hdrBg: 'FF7F1D1D', tabColor: 'FF991B1B', totalBg: 'FFFEE2E2' };
            return { hdrBg: 'FF1E3A5F', tabColor: 'FF1E3A5F', totalBg: 'FFDBEAFE' };
          };

          sheetConfigs.forEach(cfg => {
            const sheetName = String(cfg.name || 'Sheet1').slice(0, 31);
            const theme = getTheme(sheetName);
            const isMatrix = sheetName === '各车间劳保总表(原未扣减)' || sheetName === '扣减后劳保总表(实发)';
            const ws = ejWb.addWorksheet(sheetName, {
              properties: { tabColor: { argb: theme.tabColor } },
              views: [isMatrix ? { state: 'frozen', xSplit: 1, ySplit: 1 } : { state: 'frozen', ySplit: 1 }],
              pageSetup: {
                orientation: 'landscape',
                fitToPage: true,
                fitToWidth: 1,
                fitToHeight: 0,
                printTitlesRow: '1:1',
                margins: { left: 0.35, right: 0.35, top: 0.45, bottom: 0.45, header: 0.2, footer: 0.2 }
              }
            });

            const headers = Array.isArray(cfg.headers) ? cfg.headers : [];
            const rows = Array.isArray(cfg.rows) ? cfg.rows : [];
            const textCols = new Set(cfg.textCols || []);
            const numCols = new Set(cfg.numCols || []);
            const centerCols = new Set(cfg.centerCols || []);
            const colCount = headers.length;

            const colWidths = headers.map((h, c) => {
              const hdr = String(h ?? '');
              let maxW = visLen(hdr);
              const scanN = Math.min(rows.length, 300);
              for (let r = 0; r < scanN; r++) {
                const v = (rows[r] || [])[c];
                if (v !== undefined && v !== null && v !== '') {
                  const l = visLen(v);
                  if (l > maxW) maxW = l;
                }
              }
              let w = maxW + 5;
              if (cfg.colWidths && cfg.colWidths[c]) w = cfg.colWidths[c];
              if (numCols.has(c)) return Math.max(11, Math.min(w, 32));
              if (c === 0) return Math.max(16, Math.min(w, 38));
              if (/核对说明/.test(hdr)) return Math.max(14, Math.min(w, 48));
              return Math.max(10, Math.min(w, 32));
            });
            ws.columns = colWidths.map(w => ({ width: w }));

            const hdrRow = ws.addRow(headers.map(h => String(h ?? '')));
            hdrRow.height = 30;
            for (let c = 0; c < colCount; c++) {
              const cell = hdrRow.getCell(c + 1);
              cell.font = { name: FONT_NAME, size: 10.5, bold: true, color: { argb: 'FFFFFFFF' } };
              cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
              cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: theme.hdrBg } };
              cell.border = thinBorder;
            }

            if (colCount > 0) {
              ws.autoFilter = { from: { row: 1, column: 1 }, to: { row: 1, column: colCount } };
            }

            for (let r = 0; r < rows.length; r++) {
              const rawRow = rows[r] || [];
              const firstCell = String(rawRow[0] ?? '').trim();
              const isTotalRow = firstCell === '合计' || firstCell === '总合计' || firstCell === '扣减合计' || /小计$/.test(firstCell);
              const isOstRow = /^\[OST\]/.test(firstCell);
              const isOstSub = firstCell === 'OST 小计';
              const isHjfSub = firstCell === 'HJF 小计';
              const vals = [];
              for (let c = 0; c < colCount; c++) {
                const v = rawRow[c] ?? '';
                const s = String(v).trim();
                const numCand = s.replace(/,/g, '');
                if (textCols.has(c) || /^0\d+$/.test(s)) {
                  vals.push(String(v));
                } else if (numCols.has(c) && numCand !== '' && /^-?\d+(?:\.\d+)?$/.test(numCand)) {
                  vals.push(Number(numCand));
                } else {
                  vals.push(v);
                }
              }
              const exRow = ws.addRow(vals);
              let rowH = isTotalRow ? 26 : 23;
              const zebraBg = isOstRow ? 'FFF0FDFA' : (r % 2 === 0 ? 'FFFFFFFF' : 'FFF8FAFC');

              for (let c = 0; c < colCount; c++) {
                const hdr = String(headers[c] ?? '').trim();
                const cell = exRow.getCell(c + 1);
                const sVal = String(rawRow[c] ?? '').trim();
                const isTextLocked = textCols.has(c) || /^0\d+$/.test(sVal);
                const isNum = numCols.has(c) && !isTextLocked;
                const isCenter = centerCols.has(c) || /^(序号|中\/印|中\/印方|识别公司|归属公司|问题类型|匹配状态|ID卡号)$/.test(hdr);
                const isWrapCol = /核对说明/.test(hdr);
                const isStatusCol = /^(?:问题类型|匹配状态)$/.test(hdr);

                if (isWrapCol && sVal) {
                  const lines = Math.max(1, Math.ceil(visLen(sVal) / Math.max(colWidths[c] - 3, 12)));
                  if (!isTotalRow && lines > 1) rowH = Math.max(rowH, Math.min(46, lines * 15 + 8));
                }

                let fontObj = isTotalRow
                  ? { name: FONT_NAME, size: 10.5, bold: true, color: { argb: isOstSub ? 'FF0F5257' : 'FF0F172A' } }
                  : { name: FONT_NAME, size: 10, color: { argb: 'FF1E293B' } };
                let fillColor = isTotalRow
                  ? (isOstSub ? 'FFCCFBF1' : (isHjfSub ? 'FFDBEAFE' : theme.totalBg))
                  : zebraBg;

                if (!isTotalRow && isStatusCol && sVal) {
                  if (/离职|串公司|ID与姓名不符/.test(sVal)) {
                    fillColor = 'FFFEE2E2';
                    fontObj = { name: FONT_NAME, size: 10, bold: true, color: { argb: 'FF991B1B' } };
                  } else if (/未匹配\/未找到|近似|缺失/.test(sVal)) {
                    fillColor = 'FFFEF3C7';
                    fontObj = { name: FONT_NAME, size: 10, bold: true, color: { argb: 'FF92400E' } };
                  } else if (/^已扣减$/.test(sVal)) {
                    fillColor = 'FFDCFCE7';
                    fontObj = { name: FONT_NAME, size: 10, bold: true, color: { argb: 'FF166534' } };
                  }
                }

                cell.font = fontObj;
                cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fillColor } };
                cell.border = isTotalRow ? totalBorder : thinBorder;

                if (isNum) {
                  cell.alignment = { horizontal: 'center', vertical: 'middle' };
                  const numCand = sVal.replace(/,/g, '');
                  if (numCand !== '' && /^-?\d+(?:\.\d+)?$/.test(numCand)) {
                    cell.numFmt = Number.isInteger(Number(numCand)) ? '#,##0' : '#,##0.##';
                  }
                } else if (isCenter) {
                  cell.alignment = { horizontal: 'center', vertical: 'middle' };
                } else {
                  cell.alignment = { horizontal: 'left', vertical: 'middle', indent: 1, wrapText: isWrapCol };
                }

                if (isTextLocked) {
                  cell.numFmt = '@';
                }
              }
              exRow.height = rowH;
            }
          });

          const outBuf = await ejWb.xlsx.writeBuffer();
          const blob = new Blob([outBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
          const url = URL.createObjectURL(blob);
          const a = document.createElement('a');
          a.href = url;
          a.download = fileName;
          document.body.appendChild(a);
          a.click();
          setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
        } catch (err) {
          console.warn('[Laobao ExcelJS export fallback]', err);
          U.exportWorkbook(sheetConfigs, fileName);
        }
      })();
    }

    root.querySelector('#l-exp').onclick = () => {
      const sheets = [
        { name: '各车间劳保总表(原未扣减)', headers: agg.matrixHeaders, rows: agg.matrixRows, numCols: agg.matrixNumCols },
        { name: '扣减后劳保总表(实发)', headers: agg.dedMatrixHeaders, rows: agg.dedMatrixRows, numCols: agg.dedMatrixNumCols }
      ];
      if (agg.dedDetailRows.length) {
        const dedNumCols = agg.dedDetailHeaders.map((_, idx) => idx).filter(idx => idx >= 8);
        sheets.push({ name: '扣减人员及数量明细', headers: agg.dedDetailHeaders, rows: agg.dedDetailRows, textCols: [4], numCols: dedNumCols });
      }
      sheets.push({ name: '纯劳保物资汇总(原未扣减)', headers: ['标准劳保分类（已归并停用与别名）', '未休假申领总数', '申领人数'], rows: agg.itemRows, numCols: [1, 2] });
      if (agg.deductTotalMatched > 0 || agg.qtyOverrideCount > 0) {
        sheets.push({ name: '纯劳保物资汇总(扣减后)', headers: ['标准劳保分类', '原未扣减总数', '扣减/调整差额', '扣减后实发总数'], rows: agg.dedItemRows, numCols: [1, 2, 3] });
      }
      if (agg.hjfOutRows.length) {
        sheets.push({ name: 'HJF劳保出库表(14列)', headers: agg.hjfOutHeaders, rows: agg.hjfOutRows, textCols: [3], numCols: [5] });
      }
      if (agg.ostOutRows.length) {
        sheets.push({ name: 'OST劳保出库表', headers: agg.ostOutHeaders, rows: agg.ostOutRows, textCols: [3, 12], numCols: [5] });
      }
      if (agg.ostVnextOutRows.length) {
        sheets.push({ name: 'OST(新)劳保出库表(14列)', headers: agg.hjfOutHeaders, rows: agg.ostVnextOutRows, textCols: [3], numCols: [5] });
      }
      if (agg.kpsOutRows.length) {
        sheets.push({ name: 'KPS劳保出库表(14列)', headers: agg.hjfOutHeaders, rows: agg.kpsOutRows, textCols: [3], numCols: [5] });
      }
      if (agg.bjlOutRows.length) {
        sheets.push({ name: 'BJL劳保出库表(14列)', headers: agg.hjfOutHeaders, rows: agg.bjlOutRows, textCols: [3], numCols: [5] });
      }
      if (agg.ckmOutRows.length) {
        sheets.push({ name: 'CKM劳保出库表(14列)', headers: agg.hjfOutHeaders, rows: agg.ckmOutRows, textCols: [3], numCols: [5] });
      }
      sheets.push({ name: '各车间汇总对比', headers: ['来源文件', '工作表', '识别公司', '未休假人数', '中方/印方', '跳过休假人数', '问题人数', '数量来源与差额说明'], rows: agg.wsRows, numCols: [3, 5, 6] });
      if (agg.allIssues.length) {
        sheets.push({ name: '问题人员核对清单', headers: ['来源车间表', '序号', '岗位/部门', '姓名', 'ID卡号', '中/印方', '问题类型', '核对说明'], rows: agg.allIssues, textCols: [4] });
      }
      const deskPrefix = curDesk === 'A' ? 'HJF+OST_' : (curDesk === 'B' ? 'KPS+BJL+CKM_' : '');
      const expName = isAllMode
        ? `${deskPrefix}纯劳保批量核对与汇总.xlsx`
        : `${deskPrefix}纯劳保筛选汇总(已选${selList.length}份).xlsx`;
      exportLaobaoStyledWorkbook(sheets, expName);
      U.toast(`已导出：${expName}`, 'success');
    };

        const box = root.querySelector('#l-table-box');
    if (state.viewMode === 'matrix') {
      U.renderPagedTable(box, {
        headers: agg.matrixHeaders,
        rows: agg.matrixRows,
        page: state.page,
        pageSize: 100,
        rowClassFn: r => r[0] === '合计' ? 'row-ok' : '',
        onPageChange: pg => { state.page = pg; renderModule(root); }
      });
    } else if (state.viewMode === 'deducted') {
      U.renderPagedTable(box, {
        headers: agg.dedMatrixHeaders,
        rows: agg.dedMatrixRows,
        page: state.page,
        pageSize: 100,
        rowClassFn: r => r[0] === '合计' ? 'row-ok' : '',
        onPageChange: pg => { state.page = pg; renderModule(root); }
      });
    } else if (state.viewMode === 'deduct_detail') {
      U.renderPagedTable(box, {
        headers: agg.dedDetailHeaders,
        rows: agg.dedDetailRows,
        page: state.page,
        pageSize: 100,
        rowClassFn: r => r[0] === '扣减合计' ? 'row-ok' : (r[7] === '未匹配/未找到' ? 'row-warn' : ''),
        onPageChange: pg => { state.page = pg; renderModule(root); }
      });
    } else if (state.viewMode === 'issues') {
      const pageSize = 100;
      const total = agg.allIssues.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const curPage = Math.min(Math.max(1, state.page || 1), totalPages);
      const start = (curPage - 1) * pageSize;
      const slice = agg.allIssues.slice(start, start + pageSize);
      const manualSet = new Set(state.deductManualKeys || []);
      const importedKeySet = new Set(
        (state.deductEntries || []).map(e => `${String(e.fileName || '').toLowerCase()}||${normId(e.idRaw)}||${normDeductName(e.name === '(缺姓名)' ? '' : e.name)}`)
      );
      const importedIdSet = new Set(
        (state.deductEntries || []).map(e => normId(e.idRaw)).filter(Boolean)
      );
      const tbodyHtml = slice.length === 0
        ? `<tr><td colspan="10" class="empty-cell">暂无问题人员记录</td></tr>`
        : slice.map((r, idx) => {
            const pName = r[3] === '(缺姓名)' ? '' : r[3];
            const dKey = makePersonDeductKey(r[0], r[4], pName);
            const isManual = manualSet.has(dKey);
            const impKey = `${String(r[0] || '').toLowerCase()}||${normId(r[4])}||${normDeductName(pName)}`;
            const isImported = importedKeySet.has(impKey) || (normId(r[4]) && importedIdSet.has(normId(r[4])));
            const rowCls = (r[6].includes('离职') || r[6].includes('串公司') || r[6].includes('ID与姓名不符')) ? 'row-err' : 'row-warn';
            return `<tr class="${rowCls}">
              <td style="text-align:center;">
                <label style="display:inline-flex;align-items:center;justify-content:center;gap:3px;cursor:pointer;">
                  <input type="checkbox" class="l-ded-chk" data-dkey="${U.escHtml(dKey)}" ${isManual ? 'checked' : ''} style="cursor:pointer;width:15px;height:15px;" />
                  ${isImported ? '<span style="font-size:10px;color:#0f766e;font-weight:700;">已导</span>' : ''}
                </label>
              </td>
              <td class="col-idx">${start + idx + 1}</td>
              <td>${U.escHtml(r[0])}</td>
              <td>${U.escHtml(r[1])}</td>
              <td>${U.escHtml(r[2])}</td>
              <td>${U.escHtml(r[3])}</td>
              <td>${U.escHtml(r[4])}</td>
              <td>${U.escHtml(r[5])}</td>
              <td>${U.escHtml(r[6])}</td>
              <td>${U.escHtml(r[7])}</td>
            </tr>`;
          }).join('');
      box.innerHTML = `
        <div class="table-wrap">
          <table class="data-table">
            <thead>
              <tr>
                <th style="width:68px;text-align:center;">不提供</th>
                <th class="col-idx">#</th>
                <th>来源车间表</th>
                <th>序号</th>
                <th>岗位/部门</th>
                <th>姓名</th>
                <th>ID卡号</th>
                <th>中/印方</th>
                <th>问题类型</th>
                <th>核对说明</th>
              </tr>
            </thead>
            <tbody>${tbodyHtml}</tbody>
          </table>
        </div>
        ${total > pageSize ? `
          <div class="pager-bar">
            <span>共 ${total} 条，第 ${curPage} / ${totalPages} 页</span>
            <div class="pager-btns">
              <button type="button" class="btn-sm" id="l-iss-prev" ${curPage <= 1 ? 'disabled' : ''}>上一页</button>
              <button type="button" class="btn-sm" id="l-iss-next" ${curPage >= totalPages ? 'disabled' : ''}>下一页</button>
            </div>
          </div>
        ` : `<div class="pager-bar"><span>共 ${total} 条</span></div>`}
      `;
      box.querySelectorAll('.l-ded-chk').forEach(chk => {
        chk.onchange = () => {
          const dk = chk.dataset.dkey || '';
          const next = new Set(state.deductManualKeys || []);
          if (chk.checked) next.add(dk);
          else next.delete(dk);
          state.deductManualKeys = Array.from(next);
          persistState();
          renderModule(root);
        };
      });
      const btnPrev = box.querySelector('#l-iss-prev');
      const btnNext = box.querySelector('#l-iss-next');
      if (btnPrev) btnPrev.onclick = () => { state.page = Math.max(1, curPage - 1); renderModule(root); };
      if (btnNext) btnNext.onclick = () => { state.page = Math.min(totalPages, curPage + 1); renderModule(root); };
    } else if (state.viewMode === 'out_hjf' || state.viewMode === 'out_ost' || state.viewMode === 'out_ost_vnext' || state.viewMode === 'out_kps' || state.viewMode === 'out_bjl' || state.viewMode === 'out_ckm') {
      ensureOutGridStyles();
      const isOstView = state.viewMode === 'out_ost';
      const isOstVnView = state.viewMode === 'out_ost_vnext';
      const isKpsView = state.viewMode === 'out_kps';
      const isBjlView = state.viewMode === 'out_bjl';
      const isCkmView = state.viewMode === 'out_ckm';
      if (typeof WB.setActiveFmtSub === 'function') {
        WB.setActiveFmtSub(
          state.viewMode,
          isOstView ? 'OST劳保出库' : (isOstVnView ? 'OST(新)劳保出库' : (isKpsView ? 'KPS劳保出库' : (isBjlView ? 'BJL劳保出库' : (isCkmView ? 'CKM劳保出库' : 'HJF劳保出库'))))
        );
      }
      const headers = isOstView ? agg.ostOutHeaders : agg.hjfOutHeaders;
      const rows = isOstView ? agg.ostOutRows : (isOstVnView ? agg.ostVnextOutRows : (isKpsView ? agg.kpsOutRows : (isBjlView ? agg.bjlOutRows : (isCkmView ? agg.ckmOutRows : agg.hjfOutRows))));
      const metas = isOstView ? agg.ostOutMeta : (isOstVnView ? agg.ostVnextOutMeta : (isKpsView ? agg.kpsOutMeta : (isBjlView ? agg.bjlOutMeta : (isCkmView ? agg.ckmOutMeta : agg.hjfOutMeta))));

      root.querySelectorAll('.l-out-flt').forEach(btn => {
        btn.onclick = () => {
          state.outFilter = btn.dataset.flt || 'ALL';
          state.page = 1;
          outGridState.active = false;
          renderModule(root);
        };
      });
      const btnBatchRemark = root.querySelector('#l-batch-remark');
      if (btnBatchRemark) {
        btnBatchRemark.onclick = () => {
          const curDefault = getNextMonthLaobaoRemark();
          const val = window.prompt(`批量修改当前 ${isOstView ? 'OST' : (isOstVnView ? 'OST(新)' : (isKpsView ? 'KPS' : (isBjlView ? 'BJL' : (isCkmView ? 'CKM' : 'HJF'))))} 全部 ${metas.length} 行备注为：`, curDefault);
          if (val === null) return;
          pushOutUndo();
          const cleanVal = U.cleanStr(val);
          const ov = ensureOutOverrides();
          metas.forEach(m => {
            if (!ov.rowFields[m.rowKey]) ov.rowFields[m.rowKey] = {};
            ov.rowFields[m.rowKey].remark = cleanVal;
          });
          persistState();
          renderModule(root);
          U.toast(`已批量更新 ${metas.length} 行备注为：${cleanVal || '(空)'}`, 'success');
        };
      }
      const btnBatchDate = root.querySelector('#l-batch-date');
      if (btnBatchDate && isOstView) {
        btnBatchDate.onclick = () => {
          const val = window.prompt(`批量填入当前 OST 全部 ${metas.length} 行出库日期（如 2026-12-20）：`, '');
          if (val === null) return;
          pushOutUndo();
          const cleanVal = U.cleanStr(val);
          const ov = ensureOutOverrides();
          metas.forEach(m => {
            if (!ov.rowFields[m.rowKey]) ov.rowFields[m.rowKey] = {};
            ov.rowFields[m.rowKey].date = cleanVal;
          });
          persistState();
          renderModule(root);
          U.toast(`已批量更新 ${metas.length} 行 OST 日期为：${cleanVal || '(空)'}`, 'success');
        };
      }

      const flt = state.outFilter || 'ALL';
      const indexedRows = [];
      for (let i = 0; i < rows.length; i++) {
        const m = metas[i] || {};
        if (flt === 'missing_code' && !m.missingCode) continue;
        if (flt === 'missing_person' && !m.missingPerson) continue;
        if (flt === 'low_stock' && !m.lowStock) continue;
        indexedRows.push({ absIdx: i, row: rows[i], meta: m });
      }

      // 与 HJF 出库面板一致：不同车间之间插入分组空行（方便肉眼核对与整表复制粘贴进 ERP）
      const gridItems = [];
      let prevLabel = '';
      indexedRows.forEach(item => {
        const curLabel = item.meta.label || '';
        if (prevLabel && curLabel && curLabel !== prevLabel) {
          gridItems.push({ isBlank: true, row: new Array(headers.length).fill(''), meta: null, dataSeq: '' });
        }
        gridItems.push({ isBlank: false, absIdx: item.absIdx, row: item.row, meta: item.meta, dataSeq: item.absIdx + 1 });
        prevLabel = curLabel;
      });

      const colDefs = isOstView
        ? [
            { field: 'date', editable: true },
            { field: 'person', editable: true },
            { field: 'wh', editable: true },
            { field: 'code', editable: true },
            { field: 'name', editable: false },
            { field: 'spec', editable: true },
            { field: 'unit', editable: true, align: 'center' },
            { field: 'qty', editable: true, align: 'center' },
            { field: 'remark', editable: true },
            { field: 'locCode', editable: true },
            { field: 'locName', editable: true },
            { field: 'projCat', editable: true, align: 'center' },
            { field: 'usageCode', editable: true, align: 'center' }
          ]
        : [
            { field: 'dept', editable: false },
            { field: 'person', editable: true },
            { field: 'wh', editable: true },
            { field: 'code', editable: true },
            { field: 'name', editable: false },
            { field: 'qty', editable: true, align: 'center' },
            { field: 'unit', editable: true, align: 'center' },
            { field: 'proj', editable: true },
            { field: 'line', editable: true },
            { field: 'usage', editable: true },
            { field: 'subject', editable: true, align: 'center' },
            { field: 'remark', editable: true },
            { field: 'delivery', editable: true, align: 'center' },
            { field: 'yellowSlip', editable: true, align: 'center' }
          ];

      const viewKey = `${state.viewMode}|${flt}`;
      if (outGridState.viewKey !== viewKey) {
        outGridState.viewKey = viewKey;
        outGridState.active = false;
        outGridState.r0 = -1; outGridState.c0 = -1; outGridState.r1 = -1; outGridState.c1 = -1;
      }

      const outBrand = isOstView ? 'OST' : (isOstVnView ? 'OST(新)' : (isKpsView ? 'KPS' : (isBjlView ? 'BJL' : (isCkmView ? 'CKM' : 'HJF'))));
      const tbodyHtml = gridItems.length === 0
        ? `<tr><td colspan="${headers.length + 1}" class="empty-cell">${flt === 'ALL' ? `暂无 ${outBrand} 劳保出库数据` : '当前筛选条件下无异常行 🎉'}</td></tr>`
        : gridItems.map((it, rIdx) => {
            if (it.isBlank) {
              return `<tr class="blank-sep-row" data-gr="${rIdx}"><td class="row-idx-cell" data-ridx="${rIdx}"></td>${headers.map((_, cIdx) => `<td data-r="${rIdx}" data-c="${cIdx}"></td>`).join('')}</tr>`;
            }
            const r = it.row;
            const m = it.meta || {};
            const cellsHtml = colDefs.map((cd, cIdx) => {
              const val = r[cIdx] ?? '';
              const classes = [];
              let titleAttr = '';
              if (cd.field === 'code' && m.missingCode) {
                classes.push('lb-cell-warn-code');
                titleAttr = ' title="缺少物料编码，双击填入后同类劳保将自动同步"';
              } else if (cd.field === 'person' && m.missingPerson) {
                classes.push('lb-cell-warn-person');
                titleAttr = ' title="仅含英文前缀或为空，双击补齐领料人姓名（同车间自动同步）"';
              } else if (cd.field === 'qty' && m.lowStock) {
                classes.push('lb-cell-warn-stock');
                titleAttr = ` title="库存不足：缓存现存量 ${U.fmtNum(m.stockQty)}，本批同编码合计需求 ${U.fmtNum(m.totalDemand)}"`;
              } else if (cd.field === 'qty' && m.stockQty !== null && m.stockQty !== undefined) {
                titleAttr = ` title="缓存现存量 ${U.fmtNum(m.stockQty)}，本批同编码合计需求 ${U.fmtNum(m.totalDemand)}"`;
              }
              const styleParts = [];
              if (!cd.editable) styleParts.push('font-weight:600');
              if (cd.align) styleParts.push(`text-align:${cd.align}`);
              const clsAttr = classes.length ? ` class="${classes.join(' ')}"` : '';
              const stAttr = styleParts.length ? ` style="${styleParts.join(';')}"` : '';
              return `<td data-r="${rIdx}" data-c="${cIdx}"${clsAttr}${stAttr}${titleAttr}>${U.escHtml(val)}</td>`;
            }).join('');
            return `<tr data-gr="${rIdx}"><td class="row-idx-cell" data-ridx="${rIdx}" title="点击选中整行">${it.dataSeq}</td>${cellsHtml}</tr>`;
          }).join('');

      box.innerHTML = `
        <div id="lb-out-selbar" class="lb-excel-selbar">
          <span id="lb-out-selinfo" style="font-weight:700;"></span>
          <input type="text" id="lb-out-bulk-inp" placeholder="输入值批量填入选中格..." style="padding:3px 8px;border:1px solid #93c5fd;border-radius:6px;font-size:12px;width:190px;background:#fff;" />
          <button type="button" class="btn-sm" id="lb-out-bulk-btn" style="background:#2563eb;color:#fff;border-color:#2563eb;">✏️ 批量填入</button>
          <button type="button" class="btn-sm" id="lb-out-copy-sel">📋 复制选区 (Ctrl+C)</button>
          <button type="button" class="btn-sm" id="lb-out-del-sel">🗑️ 清空 (Del)</button>
          <button type="button" class="btn-sm" id="lb-out-sel-all">全选 (Ctrl+A)</button>
          <button type="button" class="btn-sm" id="lb-out-undo" ${outUndoStack.length === 0 ? 'disabled' : ''}>↩ 撤回 (${outUndoStack.length})</button>
          <button type="button" class="btn-sm" id="lb-out-clear-sel">取消</button>
        </div>
        <div class="lb-excel-wrap">
          <table class="lb-excel-grid" id="lb-out-grid">
            <thead>
              <tr>
                <th id="lb-out-corner" title="点击全选表格">#</th>
                ${headers.map((h, cIdx) => `<th data-col="${cIdx}" title="点击选中整列">${U.escHtml(h)}</th>`).join('')}
              </tr>
            </thead>
            <tbody id="lb-out-tbody">${tbodyHtml}</tbody>
          </table>
        </div>
        <div class="pager-bar">
          <span>${outBrand} 劳保出库：共 ${indexedRows.length} 条${flt !== 'ALL' ? `（总计 ${rows.length} 条）` : ''}</span>
        </div>
      `;

      const tbody = box.querySelector('#lb-out-tbody');
      const bar = box.querySelector('#lb-out-selbar');
      const info = box.querySelector('#lb-out-selinfo');
      const bulkInput = box.querySelector('#lb-out-bulk-inp');
      const gridCtx = { root, tbody, bar, info, bulkInput, headers, colDefs, gridItems, isOstView };
      outGridState.ctx = gridCtx;

      const getBounds = () => {
        if (!outGridState.active || outGridState.r0 < 0 || outGridState.c0 < 0) return null;
        const maxR = gridItems.length - 1;
        const maxC = colDefs.length - 1;
        if (maxR < 0 || maxC < 0) return null;
        return {
          rMin: Math.max(0, Math.min(maxR, Math.min(outGridState.r0, outGridState.r1))),
          rMax: Math.max(0, Math.min(maxR, Math.max(outGridState.r0, outGridState.r1))),
          cMin: Math.max(0, Math.min(maxC, Math.min(outGridState.c0, outGridState.c1))),
          cMax: Math.max(0, Math.min(maxC, Math.max(outGridState.c0, outGridState.c1)))
        };
      };

      const applySelStyles = () => {
        if (!tbody) return;
        tbody.querySelectorAll('td.excel-cell-selected, td.excel-cell-active, td.sel-top, td.sel-bottom, td.sel-left, td.sel-right, td.fill-preview').forEach(td => {
          td.classList.remove('excel-cell-selected', 'excel-cell-active', 'sel-top', 'sel-bottom', 'sel-left', 'sel-right', 'fill-preview');
        });
        tbody.querySelectorAll('.excel-fill-handle').forEach(el => el.remove());

        const b = getBounds();
        if (!b) {
          if (bar) bar.classList.remove('show');
          return;
        }
        let cnt = 0;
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
            if (r === outGridState.r0 && c === outGridState.c0) td.classList.add('excel-cell-active');
            if (r === b.rMax && c === b.cMax) {
              const handle = document.createElement('div');
              handle.className = 'excel-fill-handle';
              handle.title = '拖动填充选中内容';
              td.appendChild(handle);
            }
            cnt++;
          }
        }
        if (bar && info) {
          bar.classList.add('show');
          info.textContent = `已选中 ${b.rMax - b.rMin + 1} 行 × ${b.cMax - b.cMin + 1} 列（共 ${cnt} 格）`;
        }
      };

      const mutateOutCell = (meta, field, rawVal) => {
        if (!meta) return false;
        const val = U.cleanStr(rawVal);
        const ov = ensureOutOverrides();
        if (field === 'code') {
          ov.codeByCat[meta.codeKey] = val;
        } else if (field === 'person') {
          ov.personByWs[meta.personKey] = val;
          if (meta.co === 'OST' && val && val !== meta.label && WB.OstDeptPersons && typeof WB.OstDeptPersons.upsert === 'function') {
            try { WB.OstDeptPersons.upsert(val, meta.label, undefined, 'laobao'); } catch (_) {}
          }
        } else if (field === 'qty') {
          ov.qtyByKey[meta.rowKey] = Math.max(0, parseReqQty(val));
        } else {
          if (!ov.rowFields[meta.rowKey]) ov.rowFields[meta.rowKey] = {};
          ov.rowFields[meta.rowKey][field] = val;
        }
        return true;
      };

      const startInlineEdit = (r, c, initialChar = '') => {
        if (outGridState.editing) return;
        const it = gridItems[r];
        const cd = colDefs[c];
        if (!it || it.isBlank || !cd || !cd.editable) {
          if (it && !it.isBlank && cd && !cd.editable) {
            U.toast(`「${headers[c]}」为自动关联列，不可直接修改`, 'info');
          }
          return;
        }
        const tr = tbody && tbody.children[r];
        const td = tr && tr.children[c + 1];
        if (!td) return;
        outGridState.editing = true;
        const origVal = it.row[c] ?? '';
        const inp = document.createElement('input');
        inp.type = 'text';
        inp.className = 'lb-excel-inline-inp';
        inp.value = initialChar !== '' ? initialChar : origVal;
        td.textContent = '';
        td.appendChild(inp);
        inp.focus();
        if (initialChar === '') inp.select();

        let done = false;
        const finish = (commit, moveDir = '') => {
          if (done) return;
          done = true;
          outGridState.editing = false;
          const nextVal = U.cleanStr(inp.value);
          if (commit && nextVal !== U.cleanStr(origVal)) {
            pushOutUndo();
            mutateOutCell(it.meta, cd.field, nextVal);
            persistState();
            if (moveDir === 'down') {
              let nr = r + 1;
              while (nr < gridItems.length && gridItems[nr].isBlank) nr++;
              if (nr < gridItems.length) { outGridState.r0 = nr; outGridState.r1 = nr; }
            } else if (moveDir === 'right' && c + 1 < colDefs.length) {
              outGridState.c0 = c + 1; outGridState.c1 = c + 1;
            }
            renderModule(root);
            if (cd.field === 'code') U.toast(`已同步所有「${it.meta.cat}」物料编码为：${nextVal || '(空)'}`, 'success');
            else if (cd.field === 'person') U.toast(`已同步「${it.meta.label}」领料人为：${nextVal || '(空)'}`, 'success');
            else if (cd.field === 'qty') U.toast(`已修改「${it.meta.label} · ${it.meta.cat}」数量为 ${U.fmtNum(Math.max(0, parseReqQty(nextVal)))}，并联动更新总表`, 'success');
            return;
          }
          td.textContent = origVal;
          if (moveDir === 'down') {
            let nr = r + 1;
            while (nr < gridItems.length && gridItems[nr].isBlank) nr++;
            if (nr < gridItems.length) { outGridState.r0 = nr; outGridState.r1 = nr; }
          } else if (moveDir === 'right' && c + 1 < colDefs.length) {
            outGridState.c0 = c + 1; outGridState.c1 = c + 1;
          }
          applySelStyles();
        };

        inp.addEventListener('keydown', e => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); finish(true, 'down'); }
          else if (e.key === 'Tab') { e.preventDefault(); finish(true, 'right'); }
          else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
        });
        inp.addEventListener('blur', () => finish(true));
      };

      const copySelectedRange = async () => {
        const b = getBounds();
        if (!b) return;
        const subHeaders = headers.slice(b.cMin, b.cMax + 1);
        const matrix = [];
        for (let r = b.rMin; r <= b.rMax; r++) {
          const it = gridItems[r];
          if (!it) continue;
          const line = [];
          for (let c = b.cMin; c <= b.cMax; c++) {
            line.push(it.isBlank ? '' : (it.row[c] ?? ''));
          }
          matrix.push(line);
        }
        await U.copyAsTSV(subHeaders, matrix, false, b.cMin);
        U.toast(`已复制 ${b.rMax - b.rMin + 1} 行 × ${b.cMax - b.cMin + 1} 列（保前导 0 + 格式刷生效）`, 'success');
      };

      const applyBulkFillValue = (newVal, silentMsg = '') => {
        const b = getBounds();
        if (!b) return;
        let touched = 0;
        pushOutUndo();
        for (let r = b.rMin; r <= b.rMax; r++) {
          const it = gridItems[r];
          if (!it || it.isBlank) continue;
          for (let c = b.cMin; c <= b.cMax; c++) {
            const cd = colDefs[c];
            if (!cd || !cd.editable) continue;
            if (mutateOutCell(it.meta, cd.field, newVal)) touched++;
          }
        }
        if (touched > 0) {
          persistState();
          renderModule(root);
          U.toast(silentMsg || `已批量修改 ${touched} 个单元格`, 'success');
        } else {
          outUndoStack.pop();
          U.toast('选区中没有可编辑的单元格', 'info');
        }
      };

      const pasteTextToGrid = (rawText) => {
        const b = getBounds();
        if (!b || !rawText) return;
        const cleanLines = rawText.replace(/\r\n/g, '\n').replace(/\r/g, '\n').replace(/\n$/, '').split('\n');
        const matrix = cleanLines.map(ln => ln.split('\t'));
        let touched = 0;
        pushOutUndo();
        if (matrix.length === 1 && matrix[0].length === 1) {
          const singleVal = matrix[0][0];
          for (let r = b.rMin; r <= b.rMax; r++) {
            const it = gridItems[r];
            if (!it || it.isBlank) continue;
            for (let c = b.cMin; c <= b.cMax; c++) {
              const cd = colDefs[c];
              if (!cd || !cd.editable) continue;
              if (mutateOutCell(it.meta, cd.field, singleVal)) touched++;
            }
          }
        } else {
          for (let dr = 0; dr < matrix.length; dr++) {
            const r = b.rMin + dr;
            const it = gridItems[r];
            if (!it || it.isBlank) continue;
            for (let dc = 0; dc < matrix[dr].length; dc++) {
              const c = b.cMin + dc;
              const cd = colDefs[c];
              if (!cd || !cd.editable) continue;
              if (mutateOutCell(it.meta, cd.field, matrix[dr][dc])) touched++;
            }
          }
        }
        if (touched > 0) {
          persistState();
          renderModule(root);
          U.toast(`已粘贴写入 ${touched} 个单元格并自动同步联动`, 'success');
        } else {
          outUndoStack.pop();
        }
      };

      // 挂到当前上下文供全局单次绑定的键盘/粘贴/mouseup 监听调用
      gridCtx.getBounds = getBounds;
      gridCtx.applySelStyles = applySelStyles;
      gridCtx.startInlineEdit = startInlineEdit;
      gridCtx.copySelectedRange = copySelectedRange;
      gridCtx.applyBulkFillValue = applyBulkFillValue;
      gridCtx.pasteTextToGrid = pasteTextToGrid;
      gridCtx.mutateOutCell = mutateOutCell;

      // 选区操作栏按钮
      const btnBulk = box.querySelector('#lb-out-bulk-btn');
      if (btnBulk) btnBulk.onclick = () => applyBulkFillValue(bulkInput ? bulkInput.value : '');
      if (bulkInput) {
        bulkInput.addEventListener('keydown', e => {
          e.stopPropagation();
          if (e.key === 'Enter') { e.preventDefault(); applyBulkFillValue(bulkInput.value); }
        });
      }
      const btnCopySel = box.querySelector('#lb-out-copy-sel');
      if (btnCopySel) btnCopySel.onclick = () => copySelectedRange();
      const btnDelSel = box.querySelector('#lb-out-del-sel');
      if (btnDelSel) btnDelSel.onclick = () => applyBulkFillValue('', '已清空选中单元格');
      const btnSelAll = box.querySelector('#lb-out-sel-all');
      if (btnSelAll) {
        btnSelAll.onclick = () => {
          if (!gridItems.length) return;
          outGridState.active = true;
          outGridState.r0 = 0; outGridState.c0 = 0;
          outGridState.r1 = gridItems.length - 1; outGridState.c1 = colDefs.length - 1;
          applySelStyles();
        };
      }
      const btnUndo = box.querySelector('#lb-out-undo');
      if (btnUndo) btnUndo.onclick = () => popOutUndo(root);
      const btnClearSel = box.querySelector('#lb-out-clear-sel');
      if (btnClearSel) {
        btnClearSel.onclick = () => { outGridState.active = false; applySelStyles(); };
      }

      // 表头点击选整列 / 左上角 # 全选
      const cornerTh = box.querySelector('#lb-out-corner');
      if (cornerTh) {
        cornerTh.onclick = () => {
          if (!gridItems.length) return;
          outGridState.active = true;
          outGridState.r0 = 0; outGridState.c0 = 0;
          outGridState.r1 = gridItems.length - 1; outGridState.c1 = colDefs.length - 1;
          applySelStyles();
        };
      }
      box.querySelectorAll('#lb-out-grid thead th[data-col]').forEach(th => {
        th.onclick = () => {
          if (!gridItems.length) return;
          const c = Number(th.dataset.col);
          outGridState.active = true;
          outGridState.r0 = 0; outGridState.r1 = gridItems.length - 1;
          outGridState.c0 = c; outGridState.c1 = c;
          applySelStyles();
        };
      });

      // 单元格鼠标选区、行号选整行、蓝点拖拽填充、双击编辑
      if (tbody) {
        tbody.addEventListener('mousedown', e => {
          if (outGridState.editing) return;
          if (e.target.classList && e.target.classList.contains('excel-fill-handle')) {
            e.preventDefault();
            e.stopPropagation();
            outGridState.filling = true;
            const b = getBounds();
            if (b) { outGridState.fillR = b.rMax; outGridState.fillC = b.cMax; }
            return;
          }
          const rowIdxTd = e.target.closest('td.row-idx-cell');
          if (rowIdxTd) {
            const r = Number(rowIdxTd.dataset.ridx);
            outGridState.active = true;
            outGridState.r0 = r; outGridState.r1 = r;
            outGridState.c0 = 0; outGridState.c1 = colDefs.length - 1;
            applySelStyles();
            return;
          }
          const td = e.target.closest('td[data-r]');
          if (!td) return;
          const r = Number(td.dataset.r);
          const c = Number(td.dataset.c);
          if (e.shiftKey && outGridState.active && outGridState.r0 >= 0) {
            outGridState.r1 = r; outGridState.c1 = c;
          } else {
            outGridState.active = true;
            outGridState.r0 = r; outGridState.c0 = c;
            outGridState.r1 = r; outGridState.c1 = c;
            outGridState.dragging = true;
          }
          applySelStyles();
        });

        tbody.addEventListener('mouseover', e => {
          const td = e.target.closest('td[data-r]');
          if (!td) return;
          const r = Number(td.dataset.r);
          const c = Number(td.dataset.c);
          if (outGridState.filling) {
            outGridState.fillR = r;
            outGridState.fillC = c;
            const b = getBounds();
            if (!b) return;
            tbody.querySelectorAll('td.fill-preview').forEach(el => el.classList.remove('fill-preview'));
            const rStart = Math.min(b.rMin, r);
            const rEnd = Math.max(b.rMax, r);
            const cStart = Math.min(b.cMin, c);
            const cEnd = Math.max(b.cMax, c);
            for (let rr = rStart; rr <= rEnd; rr++) {
              const tr = tbody.children[rr];
              if (!tr) continue;
              for (let cc = cStart; cc <= cEnd; cc++) {
                if (rr >= b.rMin && rr <= b.rMax && cc >= b.cMin && cc <= b.cMax) continue;
                const cell = tr.children[cc + 1];
                if (cell) cell.classList.add('fill-preview');
              }
            }
          } else if (outGridState.dragging) {
            outGridState.r1 = r;
            outGridState.c1 = c;
            applySelStyles();
          }
        });

        tbody.addEventListener('dblclick', e => {
          const td = e.target.closest('td[data-r]');
          if (!td) return;
          const r = Number(td.dataset.r);
          const c = Number(td.dataset.c);
          outGridState.active = true;
          outGridState.r0 = r; outGridState.c0 = c; outGridState.r1 = r; outGridState.c1 = c;
          applySelStyles();
          startInlineEdit(r, c);
        });
      }

      // 全局单次绑定 mouseup / keydown / paste（仅在当前模块处于 out_hjf/out_ost 且有选区时响应）
      if (!outGridState.globalBound && typeof document !== 'undefined') {
        outGridState.globalBound = true;
        document.addEventListener('mouseup', () => {
          const ctx = outGridState.ctx;
          if (outGridState.dragging) outGridState.dragging = false;
          if (outGridState.filling && ctx) {
            outGridState.filling = false;
            const b = ctx.getBounds();
            if (b) {
              const rStart = Math.min(b.rMin, outGridState.fillR);
              const rEnd = Math.max(b.rMax, outGridState.fillR);
              const cStart = Math.min(b.cMin, outGridState.fillC);
              const cEnd = Math.max(b.cMax, outGridState.fillC);
              const srcH = b.rMax - b.rMin + 1;
              const srcW = b.cMax - b.cMin + 1;
              let touched = 0;
              pushOutUndo();
              for (let rr = rStart; rr <= rEnd; rr++) {
                const it = ctx.gridItems[rr];
                if (!it || it.isBlank) continue;
                for (let cc = cStart; cc <= cEnd; cc++) {
                  if (rr >= b.rMin && rr <= b.rMax && cc >= b.cMin && cc <= b.cMax) continue;
                  const cd = ctx.colDefs[cc];
                  if (!cd || !cd.editable) continue;
                  const srcR = b.rMin + (((rr - b.rMin) % srcH) + srcH) % srcH;
                  const srcC = b.cMin + (((cc - b.cMin) % srcW) + srcW) % srcW;
                  const srcIt = ctx.gridItems[srcR];
                  if (!srcIt || srcIt.isBlank) continue;
                  if (ctx.mutateOutCell(it.meta, cd.field, srcIt.row[srcC] ?? '')) touched++;
                }
              }
              outGridState.r0 = rStart; outGridState.r1 = rEnd;
              outGridState.c0 = cStart; outGridState.c1 = cEnd;
              if (touched > 0) {
                persistState();
                renderModule(ctx.root);
                U.toast(`已拖拽填充 ${touched} 个单元格`, 'success');
              } else {
                outUndoStack.pop();
                ctx.applySelStyles();
              }
            }
          }
        });

        document.addEventListener('keydown', e => {
          if (WB.activeModId !== 'mod_laobao') return;
          if (!['out_hjf', 'out_ost', 'out_ost_vnext', 'out_kps', 'out_bjl', 'out_ckm'].includes(state.viewMode)) return;
          const ctx = outGridState.ctx;
          if (!ctx || outGridState.editing) return;
          const ae = document.activeElement;
          if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable)) return;

          const mod = e.ctrlKey || e.metaKey;
          if (mod && e.key.toLowerCase() === 'z') {
            e.preventDefault();
            popOutUndo(ctx.root);
            return;
          }
          if (mod && e.key.toLowerCase() === 'a') {
            if (!ctx.gridItems.length) return;
            e.preventDefault();
            outGridState.active = true;
            outGridState.r0 = 0; outGridState.c0 = 0;
            outGridState.r1 = ctx.gridItems.length - 1; outGridState.c1 = ctx.colDefs.length - 1;
            ctx.applySelStyles();
            return;
          }
          if (!outGridState.active) return;

          if (mod && e.key.toLowerCase() === 'c') {
            e.preventDefault();
            ctx.copySelectedRange();
            return;
          }
          if (e.key === 'Escape') {
            outGridState.active = false;
            ctx.applySelStyles();
            return;
          }
          if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            ctx.applyBulkFillValue('', '已清空选中单元格');
            return;
          }
          if (e.key === 'F2' || e.key === 'Enter') {
            e.preventDefault();
            ctx.startInlineEdit(outGridState.r0, outGridState.c0);
            return;
          }
          const navMap = { ArrowUp: [-1, 0], ArrowDown: [1, 0], ArrowLeft: [0, -1], ArrowRight: [0, 1] };
          if (navMap[e.key]) {
            e.preventDefault();
            const [dr, dc] = navMap[e.key];
            const maxR = ctx.gridItems.length - 1;
            const maxC = ctx.colDefs.length - 1;
            if (e.shiftKey) {
              outGridState.r1 = Math.max(0, Math.min(maxR, outGridState.r1 + dr));
              outGridState.c1 = Math.max(0, Math.min(maxC, outGridState.c1 + dc));
            } else {
              const nr = Math.max(0, Math.min(maxR, outGridState.r0 + dr));
              const nc = Math.max(0, Math.min(maxC, outGridState.c0 + dc));
              outGridState.r0 = nr; outGridState.r1 = nr;
              outGridState.c0 = nc; outGridState.c1 = nc;
            }
            ctx.applySelStyles();
          }
        });

        document.addEventListener('paste', e => {
          if (WB.activeModId !== 'mod_laobao') return;
          if (!['out_hjf', 'out_ost', 'out_ost_vnext', 'out_kps', 'out_bjl', 'out_ckm'].includes(state.viewMode)) return;
          const ctx = outGridState.ctx;
          if (!ctx || outGridState.editing || !outGridState.active) return;
          const ae = document.activeElement;
          if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT' || ae.isContentEditable)) return;
          const txt = (e.clipboardData || window.clipboardData)?.getData('text/plain');
          if (!txt) return;
          e.preventDefault();
          ctx.pasteTextToGrid(txt);
        });
      }

      // 若之前已有选区则恢复高亮
      if (outGridState.active) applySelStyles();
    } else if (state.viewMode === 'workshops') {
      U.renderPagedTable(box, {
        headers: ['来源车间表', '读取工作表', '归属公司', '未休假人数', '中方 / 印方', '跳过休假人数', '问题人数', '数量来源与差额说明'],
        rows: agg.wsRows,
        page: state.page,
        pageSize: 100,
        onPageChange: pg => { state.page = pg; renderModule(root); }
      });
    } else if (state.viewMode === 'detail') {
      U.renderPagedTable(box, {
        headers: ['来源车间表', '岗位/部门', '姓名', '标准劳保分类', '申领数量'],
        rows: agg.allDetails,
        page: state.page,
        pageSize: 100,
        onPageChange: pg => { state.page = pg; renderModule(root); }
      });
    } else {
      const showLinked = agg.deductTotalMatched > 0 || agg.qtyOverrideCount > 0;
      U.renderPagedTable(box, {
        headers: showLinked
          ? ['标准劳保分类（已归并停用与别名）', '未休假申领总数(原)', '申领人数', '扣减/改后实发总数']
          : ['标准劳保分类（已归并停用与别名）', '未休假申领总数', '申领人数'],
        rows: showLinked ? agg.itemRowsLinked : agg.itemRows,
        page: state.page,
        pageSize: 100,
        onPageChange: pg => { state.page = pg; renderModule(root); }
      });
    }
  }

  if (WB.Trash) {
    WB.Trash.registerRestorer('mod_laobao', async (item, opts = {}) => {
      await hydrateState();
      const act = item.restoreAction;
      const p = item.payload || {};
      const hint = item.locateHint || {};
      if (act === 'lb_workshops' && Array.isArray(p.workshops)) {
        const existNames = new Set((state.workshops || []).map(w => w && w.fileName));
        const toAdd = p.workshops.filter(w => w && (!w.fileName || !existNames.has(w.fileName)));
        state.workshops = [...(state.workshops || []), ...toAdd];
        syncWorkshopFilter();
      } else if (act === 'lb_deductions') {
        state.deductEntries = [...(state.deductEntries || []), ...(Array.isArray(p.deductEntries) ? p.deductEntries : [])];
        state.deductManualKeys = Array.from(new Set([...(state.deductManualKeys || []), ...(Array.isArray(p.deductManualKeys) ? p.deductManualKeys : [])]));
        if (!state.deductFileName && p.deductFileName) state.deductFileName = p.deductFileName;
      } else {
        return { ok: false, msg: '未知劳保恢复类型' };
      }
      if (opts.jump && hint.viewMode) state.viewMode = hint.viewMode;
      persistState();
      if (WB.modules.mod_laobao && WB.modules.mod_laobao._root) {
        renderModule(WB.modules.mod_laobao._root);
      }
      return { ok: true, msg: item.title };
    });
  }

  WB.register({
    id: 'mod_laobao',
    icon: '🦺',
    title: '劳保发放统计',
    async mount(container) {
      this._root = container;
      renderModule(container);
      await hydrateState();
      await refreshExternalCaches(true);
      renderModule(container);
    },
    async handleIncomingFiles(files) {
      const wsFiles = [];
      for (const f of files) {
        if (/ID卡信息|中方人员|中方名单|火法人员|中方花名册/i.test(f.name) && !/劳保/.test(f.name)) {
          await loadCnRosterFile(f);
        } else if (/离职|resign|keluar/i.test(f.name) && !/劳保/.test(f.name)) {
          await loadIdResignRosterFile(f);
        } else if (/印方|花名册|manpower/i.test(f.name) && !/劳保/.test(f.name)) {
          await loadIdRosterFile(f);
        } else {
          wsFiles.push(f);
        }
      }
      if (wsFiles.length) await loadWorkshopFiles(wsFiles);
      if (this._root) renderModule(this._root);
    }
  });
})();
