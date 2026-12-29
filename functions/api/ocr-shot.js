import { jsonResp, resolveActiveSession } from '../_auth_lib.js';
import { readModData, writeModData } from './data/_d1_lib.js';

// 第一梯队：Google Gemini 高能力视觉模型级联（优先高准确+高响应的 Gemini 4 Hydrogen/Neon 与 3.8 Flash / 3.1 Pro，避免慢速付费专属模型白卡首跳）
const DEFAULT_MODELS = [
  'gemini-4-hydrogen',
  'gemini-4-neon',
  'gemini-3.8-flash',
  'gemini-3.1-pro-preview'
];

// 第二梯队：免费视觉大模型默认模型列表（第一梯队额度受限/429/异常时自动接管）
// glm-4.6v-flash 关闭慢思考后 2~3 秒极速出表；glm-4v-flash 秒级兜底；glm-4.1v-thinking-flash 放最后
const DEFAULT_ZHIPU_MODELS = ['glm-4.6v-flash', 'glm-4v-flash', 'glm-4.1v-thinking-flash'];
const DEFAULT_QWEN_MODELS = ['qwen3-vl-plus', 'qwen3.8-omni-flash', 'qwen-vl-plus']; // 阿里通义千问免费额度
const DEFAULT_OPENROUTER_MODELS = ['openrouter/free']; // OpenRouter 免费视觉自动路由

const HISTORY_MOD_KEY = 'ai_ocr_history_v1';
const MAX_HISTORY_RECORDS = 120;
let MEMORY_HISTORY = { records: [], dailyStats: {} };

// Worker 内存短周期缓存：记住已 403/404/429 的模型与 AQ. Vertex Key，后续请求 0ms 直接跳过无效试错
const MODEL_COOLDOWN = new Map();
const VERTEX_KEY_CACHE = new Set();

function keyTag(k) {
  const s = String(k || '');
  return s.length <= 8 ? s : `${s.slice(0, 4)}_${s.slice(-6)}`;
}

function isModelCooledDown(cacheKey) {
  const rec = MODEL_COOLDOWN.get(cacheKey);
  if (!rec) return false;
  if (Date.now() < rec.until) return true;
  MODEL_COOLDOWN.delete(cacheKey);
  return false;
}

function markModelCooldown(cacheKey, status, label = '') {
  if (status === 401 || status === 403 || status === 404) {
    MODEL_COOLDOWN.set(cacheKey, { until: Date.now() + 30 * 60 * 1000, status, label });
  } else if (status === 429) {
    MODEL_COOLDOWN.set(cacheKey, { until: Date.now() + 3 * 60 * 1000, status, label });
  }
}

function getActiveCooldowns() {
  const now = Date.now();
  const out = [];
  for (const [k, rec] of MODEL_COOLDOWN.entries()) {
    if (!rec || now >= rec.until) {
      MODEL_COOLDOWN.delete(k);
      continue;
    }
    const parts = k.split('|');
    out.push({
      provider: parts[0] || '',
      model: rec.label || parts[2] || k,
      status: rec.status || 0,
      remainSec: Math.max(1, Math.round((rec.until - now) / 1000))
    });
  }
  return out;
}

function getLocalDayStr(ts = Date.now()) {
  // WITA / 北京时间 (UTC+8)
  return new Date(ts + 8 * 3600 * 1000).toISOString().slice(0, 10);
}

function normalizeStore(raw) {
  const s = (raw && typeof raw === 'object') ? raw : {};
  return {
    records: Array.isArray(s.records) ? s.records : [],
    dailyStats: (s.dailyStats && typeof s.dailyStats === 'object') ? s.dailyStats : {}
  };
}

async function loadHistoryStore(env) {
  if (env && env.DB) {
    try {
      const res = await readModData(env.DB, HISTORY_MOD_KEY);
      if (res && res.exists && res.data) {
        return normalizeStore(res.data);
      }
      return { records: [], dailyStats: {} };
    } catch {
      return normalizeStore(MEMORY_HISTORY);
    }
  }
  return normalizeStore(MEMORY_HISTORY);
}

async function saveHistoryStore(env, store, updatedBy = '') {
  const cleaned = normalizeStore(store);
  cleaned.records = cleaned.records.slice(0, MAX_HISTORY_RECORDS);
  // 仅保留最近 90 天的按日统计，避免体积膨胀
  const dayKeys = Object.keys(cleaned.dailyStats).sort();
  if (dayKeys.length > 90) {
    dayKeys.slice(0, dayKeys.length - 90).forEach(dk => { delete cleaned.dailyStats[dk]; });
  }
  MEMORY_HISTORY = cleaned;
  if (env && env.DB) {
    try {
      await writeModData(env.DB, HISTORY_MOD_KEY, cleaned, updatedBy || 'ai-ocr');
    } catch {
      // D1 写入失败不阻断 OCR 正常返回
    }
  }
}

async function recordOcrEvent(env, user, entry) {
  try {
    const store = await loadHistoryStore(env);
    const ts = entry.ts || Date.now();
    const day = getLocalDayStr(ts);
    const tokens = Number(entry.usage?.totalTokens) || 0;
    const isBackup = entry.tier === 'backup-free';
    const modelKey = entry.model || entry.engine || 'unknown';

    const rec = {
      id: entry.id || `ocr_${ts}_${Math.random().toString(36).slice(2, 6)}`,
      ts,
      day,
      user: String(user || ''),
      fileName: cleanStr(entry.fileName || '').slice(0, 120),
      module: String(entry.module || 'hjf'),
      mode: String(entry.mode || 'auto'),
      engine: String(entry.engine || ''),
      providerLabel: String(entry.providerLabel || ''),
      model: modelKey,
      tier: entry.tier || 'primary',
      fallbackUsed: !!entry.fallbackUsed,
      elapsedMs: Number(entry.elapsedMs) || 0,
      usage: entry.usage || { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
      primaryErrors: Array.isArray(entry.primaryErrors) ? entry.primaryErrors.slice(0, 4) : [],
      data: entry.data || { isControlCard: false, meta: {}, rows: [] }
    };

    store.records.unshift(rec);
    if (!store.dailyStats[day]) {
      store.dailyStats[day] = { total: 0, primary: 0, backupFree: 0, tokens: 0, byModel: {} };
    }
    const ds = store.dailyStats[day];
    ds.total = (ds.total || 0) + 1;
    if (isBackup) ds.backupFree = (ds.backupFree || 0) + 1;
    else ds.primary = (ds.primary || 0) + 1;
    ds.tokens = (ds.tokens || 0) + tokens;
    if (!ds.byModel || typeof ds.byModel !== 'object') ds.byModel = {};
    if (!ds.byModel[modelKey]) ds.byModel[modelKey] = { count: 0, tokens: 0, tier: rec.tier };
    ds.byModel[modelKey].count += 1;
    ds.byModel[modelKey].tokens += tokens;
    ds.byModel[modelKey].tier = rec.tier;

    await saveHistoryStore(env, store, user);
    return rec.id;
  } catch {
    return '';
  }
}

function summarizeHistoryStats(store) {
  const today = getLocalDayStr(Date.now());
  const d7Start = getLocalDayStr(Date.now() - 6 * 86400 * 1000);
  const blank = () => ({ total: 0, primary: 0, backupFree: 0, tokens: 0, byModel: {} });
  const sumToday = blank();
  const sum7d = blank();
  const sumAll = blank();
  const addInto = (dst, src) => {
    if (!src) return;
    dst.total += Number(src.total) || 0;
    dst.primary += Number(src.primary) || 0;
    dst.backupFree += Number(src.backupFree) || 0;
    dst.tokens += Number(src.tokens) || 0;
    const bm = src.byModel && typeof src.byModel === 'object' ? src.byModel : {};
    for (const [m, v] of Object.entries(bm)) {
      if (!dst.byModel[m]) dst.byModel[m] = { count: 0, tokens: 0, tier: v?.tier || 'primary' };
      dst.byModel[m].count += Number(v?.count) || 0;
      dst.byModel[m].tokens += Number(v?.tokens) || 0;
      if (v?.tier) dst.byModel[m].tier = v.tier;
    }
  };
  for (const [day, ds] of Object.entries(store.dailyStats || {})) {
    addInto(sumAll, ds);
    if (day >= d7Start) addInto(sum7d, ds);
    if (day === today) addInto(sumToday, ds);
  }
  return { todayKey: today, today: sumToday, last7d: sum7d, allTime: sumAll };
}

const MAX_BASE64_LEN = 8 * 1024 * 1024; // ~6MB image
const ALLOWED_ROUTE_MODS = new Set([
  'mod_hjf_embed',
  'mod_kps_embed',
  'mod_ost_embed',
  'mod_gas_borrow',
  'mod_yellow_slip',
  'mod_photo_check',
  'mod_ost'
]);

function splitList(v) {
  const out = [];
  String(v || '')
    .split(/[\s,;]+/)
    .map(s => s.trim())
    .filter(Boolean)
    .forEach(item => { if (!out.includes(item)) out.push(item); });
  return out;
}

function collectApiKeys(env) {
  const out = [];
  const push = v => splitList(v).forEach(k => { if (!out.includes(k)) out.push(k); });
  push(env?.GEMINI_API_KEYS);
  push(env?.GEMINI_API_KEY);
  push(env?.GEMINI_API_KEY_BACKUP);
  push(env?.GEMINI_API_KEY_2);
  return out;
}

function collectModels(env) {
  const list = [];
  const add = m => {
    const s = String(m || '').trim();
    if (s && !list.includes(s)) list.push(s);
  };
  splitList(env?.GEMINI_MODEL).forEach(add);
  DEFAULT_MODELS.forEach(add);
  return list;
}

function collectBackupProviders(env) {
  const providers = [];

  // 1. 智谱 BigModel（首选永久免费视觉备份：glm-4.6v-flash / glm-4v-flash）
  const zhipuKeys = [...splitList(env?.ZHIPU_API_KEY), ...splitList(env?.BIGMODEL_API_KEY)];
  if (zhipuKeys.length) {
    const models = [...splitList(env?.ZHIPU_MODEL), ...DEFAULT_ZHIPU_MODELS].filter((m, i, a) => a.indexOf(m) === i);
    providers.push({
      id: 'zhipu-free',
      label: '智谱 GLM 视觉(永久免费)',
      endpoint: String(env?.ZHIPU_API_BASE || 'https://open.bigmodel.cn/api/paas/v4/chat/completions').trim(),
      keys: [...new Set(zhipuKeys)],
      models,
      extraHeaders: {}
    });
  }

  // 2. 阿里百炼 / 通义千问 Qwen-VL（免费额度备份）
  const qwenKeys = [...splitList(env?.QWEN_API_KEY), ...splitList(env?.DASHSCOPE_API_KEY)];
  if (qwenKeys.length) {
    const models = [...splitList(env?.QWEN_MODEL), ...DEFAULT_QWEN_MODELS].filter((m, i, a) => a.indexOf(m) === i);
    providers.push({
      id: 'qwen-free',
      label: '通义千问 Qwen-VL',
      endpoint: String(env?.QWEN_API_BASE || 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1/chat/completions').trim(),
      keys: [...new Set(qwenKeys)],
      models,
      extraHeaders: {}
    });
  }

  // 3. OpenRouter 免费视觉路由（50次/天 0元）
  const orKeys = splitList(env?.OPENROUTER_API_KEY);
  if (orKeys.length) {
    const models = [...splitList(env?.OPENROUTER_MODEL), ...DEFAULT_OPENROUTER_MODELS].filter((m, i, a) => a.indexOf(m) === i);
    providers.push({
      id: 'openrouter-free',
      label: 'OpenRouter 免费视觉',
      endpoint: String(env?.OPENROUTER_API_BASE || 'https://openrouter.ai/api/v1/chat/completions').trim(),
      keys: [...new Set(orKeys)],
      models,
      extraHeaders: {
        'HTTP-Referer': 'https://workbench-lab.pages.dev',
        'X-Title': 'HJF Workbench Lab'
      }
    });
  }

  // 4. 通用自定义 OpenAI 兼容视觉接口
  const customKeys = splitList(env?.BACKUP_AI_KEY);
  const customBase = String(env?.BACKUP_AI_BASE_URL || '').trim();
  const customModels = splitList(env?.BACKUP_AI_MODEL);
  if (customKeys.length && customBase && customModels.length) {
    providers.push({
      id: 'custom-backup',
      label: '自定义备用视觉',
      endpoint: customBase,
      keys: [...new Set(customKeys)],
      models: customModels,
      extraHeaders: {}
    });
  }

  return providers;
}

function cleanStr(v) {
  return String(v == null ? '' : v).replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
}

function normalizeDateStr(v) {
  const s = cleanStr(v);
  if (!s) return '';
  const m = s.match(/(20\d{2})[\-\/\.年](\d{1,2})[\-\/\.月](\d{1,2})/);
  if (!m) return '';
  const y = Number(m[1]), mo = Number(m[2]), d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return '';
  return `${y}-${String(mo).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
}

function normalizeQtyStr(v) {
  let s = cleanStr(v);
  if (!s) return '';
  s = s
    .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
    .replace(/(\d)\s*[．。·]\s*(\d)/g, '$1.$2')
    .replace(/(\d)[,，](\d{1,2})(?!\d)/g, '$1.$2')
    .replace(/(\d)[,，](\d{3})(?!\d)/g, '$1$2');
  const m = s.match(/\d+(?:\.\d+)?/);
  if (!m) return '';
  const n = parseFloat(m[0]);
  if (!Number.isFinite(n) || n <= 0) return '';
  return String(n);
}

function normalizeCodeStr(v) {
  let s = cleanStr(v).replace(/\s+/g, '').toUpperCase();
  if (!s) return '';
  // Reject obvious dates accidentally placed in code
  if (/^20\d{2}[-/.]\d{1,2}[-/.]\d{1,2}$/.test(s) || /^20\d{6}$/.test(s)) return '';
  return s;
}

function stripJsonFences(text) {
  let s = String(text || '').trim();
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)\s*```/i);
  if (fenced && fenced[1]) s = fenced[1].trim();
  const firstBrace = s.indexOf('{');
  const lastBrace = s.lastIndexOf('}');
  if (firstBrace >= 0 && lastBrace > firstBrace) {
    s = s.slice(firstBrace, lastBrace + 1);
  }
  return s;
}

function buildVisionPrompt(moduleName, modeHint) {
  const modLabel = String(moduleName || 'hjf').toUpperCase();
  const modeRule = modeHint === 'card'
    ? '用户已指定本图为【物料管制卡 (Material Control Card)】，请将 isControlCard 设为 true，仅返回 1 行，只填 code、name、spec，严禁填 qty/dept/person/date/remark。'
    : modeHint === 'slip'
      ? '用户已指定本图为【仓库出库单/物资领用单扫描件】（包含两类：① ERP 打印/针式复写《材料出库单》；② 不在帐《物资领用单 / Equipment (Materials) Borrow List》），请将 isControlCard 设为 false。即使针式打印字迹偏淡、左侧有走纸孔、手写批注或略微倾斜，也必须精准识别：表头单据号（CCHF/CCKP/CK 或 CK2026xxxx-xxxx 放入 meta.docNo）、出库/领用日期（meta.date）、领料部门/车间（meta.dept，如 后勤维修 / 电炉一车间）、领料人/经办人（meta.person）、仓库（meta.warehouse），以及明细表每一行的物料编码（code：既支持 10~11 位 ERP 编码如 05000120340，也必须完整提取不在帐领用单里的 3~7 位短编码如 0415、0343、0021、E010203、P224、0B21，严格保留全部前导 0）、物资名称（name）、规格型号（spec）、单位（unit）、实发数量（qty）和行备注/存货位置（remark）。若整图严重模糊、纯噪点或不是领料/出库单，rows 返回空数组。'
      : modeHint === 'table'
        ? '用户已指定本图为【领料表格/单据截图】，请将 isControlCard 设为 false，完整逐行提取所有物资记录。'
        : modeHint === 'smart_route'
          ? [
              '用户将任意仓库业务图片/截图直接拖入了顶部【AI 全局智能分流框】，请你一次看图完成两件事：',
              '【任务一】按下方结构化规则完整提取全部 meta 与 rows（绝不遗漏编码/品名/规格/单位/数量/部门/领料人/日期/单号/备注）。',
              '【任务二】智能判断这张图片的业务类型、归属公司与最应该送入的工作台目标模块，填写到 routing 对象中：',
              '- yellow_slip（→ mod_yellow_slip）：ERP 打印/针式复写《材料出库单》黄单/纸质出库单照片，带 CCHF/CCKP/CCOS/CK 单据号、签字栏、走纸孔等。',
              '- gas_borrow（→ mod_gas_borrow）：气体领用单（氧气/二氧化碳/乙炔/氩气/氮气/液氧等瓶装气）或《物资领用单 / Equipment (Materials) Borrow List》不在帐联单。',
              '- control_card（→ mod_hjf_embed / mod_kps_embed / mod_ost_embed）：纸质/拍照的《物料管制卡 / Material Control Card》（同时将 isControlCard 设为 true，仅返回 1 行 code/name/spec）。',
              '- requisition（→ mod_hjf_embed / mod_kps_embed / mod_ost_embed / mod_ost）：Excel/WPS/微信聊天领料表格截图、车间申领截图。归属判断：含 KPS / KARUNIA PERMAI / CCKP / P10钢材 / 电炉3-5车间 / 回转窑3-5车间 / 煤气站3-5车间 / 原料3-5车间 → company="KPS", targetMod="mod_kps_embed"；含 OST / OST380 / 4*380电厂 → company="OST", targetMod="mod_ost_embed"（若是 OST P9/横版表则 targetMod="mod_ost"）；其余默认 HJF → company="HJF", targetMod="mod_hjf_embed"。',
              '- photo_proof（→ mod_photo_check）：纯实物堆放/发料现场/货架/送货装车实拍照片（非表格也非单据，rows 可留空）。'
            ].join('\n')
          : '请先判断图像类型：若是纸质/拍照的【物料管制卡 / Material Control Card】，设 isControlCard=true 且仅返回 1 行（只填 code/name/spec，qty/dept/person/date/remark 全留空）；否则（Excel表格截图、WPS截图、微信聊天表格、ERP列表截图）设 isControlCard=false，完整逐行提取全部物资行。';

  const routingSchema = modeHint === 'smart_route'
    ? [
        '  "routing": {',
        '    "docType": "requisition | control_card | yellow_slip | gas_borrow | photo_proof | unknown",',
        '    "company": "HJF | KPS | OST | BJL | CKM | 空串",',
        '    "targetMod": "mod_hjf_embed | mod_kps_embed | mod_ost_embed | mod_gas_borrow | mod_yellow_slip | mod_photo_check | mod_ost",',
        '    "confidence": "high | medium | low",',
        '    "summary": "用15~35字中文概括图片是什么、关键单号/部门/物资数及去向"',
        '  },'
      ]
    : [];

  return [
    `你是印尼工业园区仓库（${modLabel}）领料单视觉结构化提取引擎。请严格看图识别并只输出合法 JSON，不要输出任何解释或 Markdown。`,
    modeRule,
    '',
    '必须严格遵守以下字段隔离与防错铁律：',
    '1. 【绝不串列】严禁把日期（如 2026.12.14）、领料人姓名（如 卢亚辉、徐开通）、领料部门/使用区域（如 设备部、水系统）、仓库名、备注（如 水池调节水质用）或状态词（补单、自取）混进 name（物资名称）里！',
    '2. 【物料编码 code】完整保留全部前导 0（含 10~11 位 ERP 编码如 03000003169、05000119579、1001P...，以及不在帐领用单 3~7 位短编码如 0415、0343、0021、E010203、P224）；若该行确实没有编码则填空字符串 ""，绝不编造。',
    '3. 【物资名称 name 与规格 spec】name 只放纯净品名（如 非氧化性杀菌剂、缓蚀阻垢剂）；型号/规格（如 SCT991、ISCT3210、DN50）放 spec；若表中品名与规格写在同一列，name 放品名、spec 放规格（不重复堆砌）。',
    '4. 【数量 qty 与单位 unit】严格按原数字提取（绝不能把 20 识别成 2，或把 4,00 识别成 400）；印尼逗号小数如 4,5 转为 "4.5"；unit 放纯净单位（吨、个、件、套、立方、方、m³、卷、升等）。',
    '5. 【备注 remark 与补单/自取 pickupFlag】表中“用途/备注/使用位置/说明/单号”等说明文字必须合并提取到 remark（如 "水系统 水池调节水质用"）；若出现“补单/补领/补开”则 pickupFlag 填 "补单"，出现“自取/自提”则 pickupFlag 填 "自取"，否则填 ""。若 remark 里原本带有“补单/自取”字样可一并保留或放 pickupFlag。',
    '6. 【合并单元格/省略日期/领料人向下继承】Excel 截图里如果仅第 1 行写了日期（如 2026.12.14）或领料人（如 卢亚辉），下方同行该格留白，请自动填入 meta.date / meta.person 并向下继承，绝不漏掉下方行！',
    '7. 跳过纯表头行、序号列和合计行。',
    '8. 【单元格形式截图专项规则】若截图是裁切出来的 Excel 单元格行（可能有粉/灰/黄等背景色、黑框线、左上角绿三角或重复列）：① 单元格内**只有纯数字**的列固定作为 qty（数量），例如 | 4 | → qty:"4"；② 紧邻纯数字数量单元格（左邻或右邻）的短词单元格固定作为 unit（单位），例如 | 件 | 4 | → unit:"件", qty:"4"，| 立方 | 4 | → unit:"立方", qty:"4"；③ 除开规格型号外**文本最长**的单元格固定作为 remark（备注），例如 "3号炉放残铁使用"、"1.2.3.4号炉生产使用 （2包）"，绝不混入 name；④ 相邻重复品名列（如 "一级粘土砖 | 一级粘土砖"）去重只填 1 次 name；⑤ 仓库/库位列（如 "辅料仓"、"207仓库"、"P8堆场"）中主仓库填入 warehouse（如 "辅料仓"），若确实无编码则 code 留空 ""，严禁编造编码。',
    '',
    '请严格按以下 JSON 结构返回：',
    '{',
    '  "isControlCard": false,',
    ...routingSchema,
    '  "meta": {',
    '    "docNo": "出库单号（如 CCHF.../CCKP.../CK...，无则空串）",',
    '    "date": "YYYY-MM-DD 或空串",',
    '    "dept": "领料部门/车间/区域，无则空串",',
    '    "person": "领料人姓名，无则空串",',
    '    "warehouse": "公共仓库名，无则空串",',
    '    "remark": "表头备注（如 FURNACE 1 李广 / GA MTC TKI Stevaldo），无则空串",',
    '    "pickupFlag": "补单 / 自取 / 空串"',
    '  },',
    '  "rows": [',
    '    {',
    '      "code": "完整物料编码（保留前导0）",',
    '      "name": "纯净物资名称（不含日期/人名/部门/备注）",',
    '      "spec": "规格型号",',
    '      "unit": "单位",',
    '      "qty": "数量字符串",',
    '      "remark": "用途/备注/单号",',
    '      "dept": "行级部门/车间（与meta不同或明确填写时填）",',
    '      "person": "行级领料人（可选）",',
    '      "warehouse": "仓库（可选）",',
    '      "pickupFlag": "补单 / 自取 / 空串"',
    '    }',
    '  ]',
    '}'
  ].join('\n');
}

const KPS_SIGNAL_RE = /KPS|KARUNIA PERMAI|CCKP|P10钢材|电炉[三四五345]车间|回转窑[三四五345]车间|煤气站[三四五345]车间|原料[三四五345]车间|运输部KPS|汽车机械维修科|施工管理部公共|公辅车间|FURNACE\s*[345]|ROTARY\s*KILN\s*[345]|GAS\s*STATION\s*[345]|RAW\s*MATERIAL\s*[345]/i;
const OST_SIGNAL_RE = /\bOST\b|OST380|4\*380|CCOS|P9领料|安环部\s*OST/i;
const GAS_NAME_RE = /(?:氧气|二氧化碳|乙炔|氩气|氮气|液氧|液氮|液氩|二氧化碳气|丙烷|氦气|混合气|\bO2\b|\bCO2\b|\bC2H2\b|\bN2\b|\bAr\b)/i;

function normalizeRouting(rawRouting, meta, rows, isControlCard) {
  const rIn = (rawRouting && typeof rawRouting === 'object') ? rawRouting : {};
  const allText = [
    meta.docNo, meta.dept, meta.person, meta.warehouse, meta.remark,
    ...rows.map(r => `${r.code} ${r.name} ${r.spec} ${r.dept} ${r.warehouse} ${r.remark}`),
    cleanStr(rIn.summary)
  ].join(' ');

  let docType = cleanStr(rIn.docType).toLowerCase();
  if (!['requisition', 'control_card', 'yellow_slip', 'gas_borrow', 'photo_proof', 'unknown'].includes(docType)) {
    docType = 'unknown';
  }
  let company = cleanStr(rIn.company).toUpperCase();
  if (!['HJF', 'KPS', 'OST', 'BJL', 'CKM'].includes(company)) company = '';

  let targetMod = cleanStr(rIn.targetMod);
  if (!ALLOWED_ROUTE_MODS.has(targetMod)) targetMod = '';

  let confidence = cleanStr(rIn.confidence).toLowerCase();
  if (!['high', 'medium', 'low'].includes(confidence)) confidence = 'medium';

  // 公司信号纠偏（优先单号前缀 -> 文本特征 -> 模型输出）
  if (/^CCHF/i.test(meta.docNo)) company = 'HJF';
  else if (/^CCKP/i.test(meta.docNo)) company = 'KPS';
  else if (/^CCOS/i.test(meta.docNo)) company = 'OST';
  else if (!company) {
    if (KPS_SIGNAL_RE.test(allText)) company = 'KPS';
    else if (OST_SIGNAL_RE.test(allText)) company = 'OST';
    else if (/\bBJL\b/i.test(allText)) company = 'BJL';
    else if (/\bCKM\b/i.test(allText)) company = 'CKM';
    else if (/\bHJF\b|火法|电炉[一二12]|回转窑[一二12]|煤气站[一二12]|原料[一二12]|FURNACE\s*[12]/i.test(allText)) company = 'HJF';
  }

  // 单据类型与目标模块确定性防错护栏
  const hasErpYellowSlipNo = /^(?:CCHF|CCKP|CCOS|CCBJ|CCCK)\d{6,}/i.test(meta.docNo);
  const allRowsAreGas = rows.length > 0 && rows.every(r => GAS_NAME_RE.test(`${r.name} ${r.spec}`));
  const looksBorrowList = /Borrow\s*List|不在[账帐]|物资领用单/i.test(allText);

  if (hasErpYellowSlipNo) {
    docType = 'yellow_slip';
    targetMod = 'mod_yellow_slip';
    confidence = 'high';
  } else if (isControlCard || docType === 'control_card') {
    docType = 'control_card';
    targetMod = company === 'KPS' ? 'mod_kps_embed' : (company === 'OST' ? 'mod_ost_embed' : 'mod_hjf_embed');
    confidence = 'high';
  } else if (docType === 'gas_borrow' || (allRowsAreGas && rows.length <= 6) || (looksBorrowList && !hasErpYellowSlipNo)) {
    docType = 'gas_borrow';
    targetMod = 'mod_gas_borrow';
    if (allRowsAreGas || looksBorrowList) confidence = 'high';
  } else if (docType === 'yellow_slip') {
    targetMod = 'mod_yellow_slip';
  } else if (docType === 'photo_proof' || (!rows.length && !meta.docNo && !meta.dept)) {
    docType = 'photo_proof';
    targetMod = 'mod_photo_check';
    if (!rows.length && confidence === 'high') confidence = 'medium';
  } else {
    if (docType === 'unknown' && rows.length > 0) docType = 'requisition';
    if (!targetMod || targetMod === 'mod_hjf_embed' || targetMod === 'mod_kps_embed' || targetMod === 'mod_ost_embed') {
      if (company === 'KPS') targetMod = 'mod_kps_embed';
      else if (company === 'OST') targetMod = /P9|横版/i.test(allText) ? 'mod_ost' : 'mod_ost_embed';
      else targetMod = targetMod || 'mod_hjf_embed';
    }
    if (rows.length > 0 && confidence === 'low') confidence = 'medium';
  }

  let summary = cleanStr(rIn.summary);
  if (!summary) {
    const typeMap = {
      requisition: '领料表格截图',
      control_card: '物料管制卡',
      yellow_slip: 'ERP 黄单/出库单',
      gas_borrow: '气体/不在帐领用单',
      photo_proof: '发料/实物现场照片',
      unknown: '仓库图片'
    };
    const parts = [
      company ? `${company} ` : '',
      typeMap[docType] || '仓库图片',
      meta.docNo ? `(${meta.docNo})` : '',
      meta.dept ? `· ${meta.dept}` : '',
      rows.length ? `· ${rows.length}条物资` : ''
    ];
    summary = parts.filter(Boolean).join('');
  }

  return { docType, company, targetMod, confidence, summary };
}

function normalizeVisionPayload(rawObj, modeHint) {
  const obj = (rawObj && typeof rawObj === 'object') ? rawObj : {};
  const isControlCard = modeHint === 'card'
    ? true
    : ((modeHint === 'table' || modeHint === 'slip') ? false : !!obj.isControlCard);

  const metaIn = (obj.meta && typeof obj.meta === 'object') ? obj.meta : {};
  const meta = {
    docNo: isControlCard ? '' : cleanStr(metaIn.docNo).replace(/\s+/g, '').toUpperCase(),
    date: isControlCard ? '' : normalizeDateStr(metaIn.date),
    dept: isControlCard ? '' : cleanStr(metaIn.dept),
    person: isControlCard ? '' : cleanStr(metaIn.person),
    warehouse: isControlCard ? '' : cleanStr(metaIn.warehouse),
    remark: isControlCard ? '' : cleanStr(metaIn.remark),
    pickupFlag: isControlCard ? '' : cleanStr(metaIn.pickupFlag)
  };

  const rowsIn = Array.isArray(obj.rows) ? obj.rows : [];
  let rows = rowsIn.map(r => {
    const item = (r && typeof r === 'object') ? r : {};
    let code = normalizeCodeStr(item.code);
    let name = cleanStr(item.name);
    let spec = cleanStr(item.spec);
    let unit = cleanStr(item.unit);
    let qty = isControlCard ? '' : normalizeQtyStr(item.qty);
    let remark = isControlCard ? '' : cleanStr(item.remark);
    let dept = isControlCard ? '' : cleanStr(item.dept);
    let person = isControlCard ? '' : cleanStr(item.person);
    let warehouse = isControlCard ? '' : cleanStr(item.warehouse);
    let pickupFlag = isControlCard ? '' : cleanStr(item.pickupFlag);

    // Defensive cleanup: strip accidental leading date or person from name
    name = name.replace(/^(?:20\d{2}[\-\/\.年]\d{1,2}[\-\/\.月]\d{1,2}日?\s*)/, '').trim();
    if (meta.person && meta.person.length >= 2 && name.startsWith(meta.person + ' ')) {
      name = name.slice(meta.person.length).trim();
    }
    if (person && person.length >= 2 && name.startsWith(person + ' ')) {
      name = name.slice(person.length).trim();
    }
    if (pickupFlag && !/^(补单|自取)$/.test(pickupFlag)) {
      if (/补单|补领|补开/.test(pickupFlag)) pickupFlag = '补单';
      else if (/自取|自提/.test(pickupFlag)) pickupFlag = '自取';
      else pickupFlag = '';
    }
    if (!pickupFlag && /补单|补领|补开/.test(remark)) pickupFlag = '补单';
    else if (!pickupFlag && /自取|自提/.test(remark)) pickupFlag = '自取';

    return {
      code,
      name,
      spec,
      unit,
      qty,
      remark,
      dept,
      person,
      warehouse,
      pickupFlag
    };
  }).filter(r => r.code || r.name || r.qty || r.remark);

  if (isControlCard) {
    const first = rows[0] || { code: '', name: '', spec: '', unit: '', qty: '', remark: '', dept: '', person: '', warehouse: '', pickupFlag: '' };
    rows = [{
      code: first.code,
      name: first.name,
      spec: first.spec,
      unit: first.unit,
      qty: '',
      remark: '',
      dept: '',
      person: '',
      warehouse: first.warehouse,
      pickupFlag: ''
    }];
  } else {
    // Infer meta.dept / meta.person / meta.pickupFlag if missing on meta but present on rows
    if (!meta.person) {
      const pHit = rows.find(r => r.person);
      if (pHit) meta.person = pHit.person;
    }
    if (!meta.dept) {
      const dHit = rows.find(r => r.dept);
      if (dHit) meta.dept = dHit.dept;
    }
    if (!meta.pickupFlag && rows.length && rows.every(r => r.pickupFlag && r.pickupFlag === rows[0].pickupFlag)) {
      meta.pickupFlag = rows[0].pickupFlag;
    }
  }

  const result = { isControlCard, meta, rows };
  if (modeHint === 'smart_route' || (obj.routing && typeof obj.routing === 'object')) {
    result.routing = normalizeRouting(obj.routing, meta, rows, isControlCard);
  }
  return result;
}

async function callGeminiEndpoint({ endpoint, apiKey, body, timeoutMs = 24000 }) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  let resp, text;
  try {
    resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'x-goog-api-key': apiKey
      },
      body: JSON.stringify(body),
      signal: ctrl ? ctrl.signal : undefined
    });
    text = await resp.text();
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error(`upstream timeout (${Math.round(timeoutMs / 1000)}s)`);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!resp.ok) {
    const err = new Error(`HTTP ${resp.status}: ${text.slice(0, 240)}`);
    err.status = resp.status;
    throw err;
  }
  const parsed = JSON.parse(text);
  const parts = parsed?.candidates?.[0]?.content?.parts || [];
  const rawText = parts.map(p => p?.text || '').join('\n').trim();
  if (!rawText) throw new Error('模型返回空内容');
  const um = parsed?.usageMetadata || {};
  const promptTokens = Number(um.promptTokenCount) || 0;
  const completionTokens = Number(um.candidatesTokenCount) || 0;
  const totalTokens = Number(um.totalTokenCount) || (promptTokens + completionTokens);
  return { rawText, usage: { promptTokens, completionTokens, totalTokens } };
}

async function callGeminiDirect({ apiBase, apiKey, model, mimeType, imageBase64, prompt }) {
  const base = String(apiBase || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const endpoint = `${base}/models/${encodeURIComponent(model)}:generateContent`;
  const vertexEndpoint = `https://aiplatform.googleapis.com/v1/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
  const timeoutMs = /carbon|neon|\bpro\b/i.test(model) ? 22000 : 15000;
  const body = {
    contents: [
      {
        role: 'user',
        parts: [
          { text: prompt },
          {
            inline_data: {
              mime_type: mimeType,
              data: imageBase64
            }
          }
        ]
      }
    ],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json'
    }
  };

  const kTag = keyTag(apiKey);
  if (!apiBase && String(apiKey || '').startsWith('AQ.') && VERTEX_KEY_CACHE.has(kTag)) {
    return await callGeminiEndpoint({ endpoint: vertexEndpoint, apiKey, body, timeoutMs });
  }

  try {
    return await callGeminiEndpoint({ endpoint, apiKey, body, timeoutMs });
  } catch (err) {
    // 兼容 Google 新版 AQ. 前缀密钥（部分属于 AI Studio，部分属于 Vertex AI Express Mode）
    if (!apiBase && String(apiKey || '').startsWith('AQ.') && (err.status === 401 || err.status === 403)) {
      VERTEX_KEY_CACHE.add(kTag);
      return await callGeminiEndpoint({ endpoint: vertexEndpoint, apiKey, body, timeoutMs });
    }
    throw err;
  }
}

async function callOpenAiVision({ providerId, endpoint, apiKey, model, mimeType, imageBase64, prompt, extraHeaders = {} }) {
  const isThinkingModel = /thinking/i.test(model);
  const timeoutMs = isThinkingModel ? 24000 : 16000;
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
  const dataUrl = `data:${mimeType};base64,${imageBase64}`;
  const body = {
    model,
    temperature: 0.1,
    max_tokens: 4096,
    messages: [
      {
        role: 'user',
        content: [
          { type: 'text', text: prompt },
          { type: 'image_url', image_url: { url: dataUrl } }
        ]
      }
    ]
  };
  // 智谱 GLM-4.6V-Flash / GLM-4.5+ 默认开启慢速思维链，单据 OCR 关闭思考提速 3~5 倍（2~3秒直出）
  if (providerId === 'zhipu-free' && /^glm-(?:4\.[567]|5)/i.test(model) && !isThinkingModel) {
    body.thinking = { type: 'disabled' };
  }
  let resp, text;
  try {
    resp = await fetch(endpoint, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${apiKey}`,
        ...extraHeaders
      },
      body: JSON.stringify(body),
      signal: ctrl ? ctrl.signal : undefined
    });
    text = await resp.text();
  } catch (err) {
    if (err?.name === 'AbortError') throw new Error(`backup vision timeout (${Math.round(timeoutMs / 1000)}s)`);
    throw err;
  } finally {
    if (timer) clearTimeout(timer);
  }
  if (!resp.ok) {
    const err = new Error(`HTTP ${resp.status}: ${text.slice(0, 240)}`);
    err.status = resp.status;
    throw err;
  }
  const parsed = JSON.parse(text);
  const msg = parsed?.choices?.[0]?.message || {};
  const content = msg.content;
  let rawText = '';
  if (typeof content === 'string') {
    rawText = content.trim();
  } else if (Array.isArray(content)) {
    rawText = content.map(p => (typeof p === 'string' ? p : (p?.text || ''))).join('\n').trim();
  }
  if (!rawText && typeof msg.reasoning_content === 'string') {
    rawText = msg.reasoning_content.trim();
  }
  if (!rawText) throw new Error('备用视觉模型返回空内容');
  const u = parsed?.usage || {};
  const promptTokens = Number(u.prompt_tokens) || 0;
  const completionTokens = Number(u.completion_tokens) || 0;
  const totalTokens = Number(u.total_tokens) || (promptTokens + completionTokens);
  return { rawText, usage: { promptTokens, completionTokens, totalTokens } };
}

async function callVisionProxy({ proxyUrl, proxyToken, moduleName, modeHint, mimeType, imageBase64, prompt }) {
  const headers = { 'Content-Type': 'application/json' };
  if (proxyToken) headers.Authorization = `Bearer ${proxyToken}`;
  const resp = await fetch(proxyUrl, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      module: moduleName,
      mode: modeHint,
      mimeType,
      imageBase64,
      prompt
    })
  });
  const text = await resp.text();
  if (!resp.ok) {
    const err = new Error(`Proxy HTTP ${resp.status}: ${text.slice(0, 240)}`);
    err.status = resp.status;
    throw err;
  }
  const obj = JSON.parse(text);
  const emptyUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
  if (typeof obj?.text === 'string') return { rawText: obj.text, usage: emptyUsage };
  if (obj?.data && typeof obj.data === 'object') return { rawText: JSON.stringify(obj.data), usage: emptyUsage };
  if (obj?.rows) return { rawText: JSON.stringify(obj), usage: emptyUsage };
  const parts = obj?.candidates?.[0]?.content?.parts || [];
  const rawText = parts.map(p => p?.text || '').join('\n').trim();
  if (!rawText) throw new Error('代理返回空内容');
  return { rawText, usage: emptyUsage };
}

export async function onRequestGet(context) {
  const { env, request } = context;
  const keys = collectApiKeys(env);
  const proxyUrl = String(env?.GEMINI_VISION_PROXY_URL || '').trim();
  const backupProviders = collectBackupProviders(env);
  const cooldowns = getActiveCooldowns();
  let wantHistory = false;
  try {
    if (request && request.url) {
      const u = new URL(request.url);
      wantHistory = u.searchParams.get('history') === '1';
    }
  } catch {}

  const baseInfo = {
    ok: true,
    configured: keys.length > 0 || !!proxyUrl || backupProviders.length > 0,
    keyCount: keys.length,
    hasProxy: !!proxyUrl,
    models: collectModels(env),
    backupProviders: backupProviders.map(p => ({ id: p.id, label: p.label, models: p.models, keyCount: p.keys.length })),
    cooldowns
  };

  if (wantHistory) {
    const store = await loadHistoryStore(env);
    const stats = summarizeHistoryStats(store);
    return jsonResp({
      ...baseInfo,
      stats,
      records: store.records
    });
  }

  return jsonResp(baseInfo);
}

export async function onRequestDelete(context) {
  const { env, request } = context;
  let id = '';
  let resetStats = false;
  try {
    if (request && request.url) {
      const u = new URL(request.url);
      id = String(u.searchParams.get('id') || '').trim();
      resetStats = u.searchParams.get('resetStats') === '1';
    }
  } catch {}

  let user = '';
  try {
    const sess = request ? await resolveActiveSession(request, env) : null;
    user = sess?.username || '';
  } catch {}

  const store = await loadHistoryStore(env);
  if (id) {
    store.records = store.records.filter(r => r && r.id !== id);
  } else {
    store.records = [];
    if (resetStats) store.dailyStats = {};
  }
  await saveHistoryStore(env, store, user);
  return jsonResp({ ok: true, remaining: store.records.length, stats: summarizeHistoryStats(store) });
}

export async function onRequestPost(context) {
  const t0 = Date.now();
  const { request, env } = context;
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ ok: false, configured: true, error: '无效的 JSON 请求体' }, 400);
  }

  let currentUser = '';
  try {
    const sess = await resolveActiveSession(request, env);
    currentUser = sess?.username || '';
  } catch {}

  const keys = collectApiKeys(env);
  const proxyUrl = String(env?.GEMINI_VISION_PROXY_URL || '').trim();
  const proxyToken = String(env?.GEMINI_VISION_PROXY_TOKEN || '').trim();
  const backupProviders = collectBackupProviders(env);

  if (!keys.length && !proxyUrl && !backupProviders.length) {
    return jsonResp({
      ok: false,
      configured: false,
      reason: 'NO_API_KEY',
      error: '尚未在 Cloudflare Pages 环境变量配置 GEMINI_API_KEY 或 ZHIPU_API_KEY，已回退本地识别引擎'
    }, 200);
  }

  let imageBase64 = String(body?.imageBase64 || '').trim();
  let mimeType = String(body?.mimeType || 'image/jpeg').trim().toLowerCase();
  const dataUrlM = imageBase64.match(/^data:(image\/[a-z0-9.+-]+);base64,(.+)$/i);
  if (dataUrlM) {
    mimeType = dataUrlM[1].toLowerCase();
    imageBase64 = dataUrlM[2].trim();
  }
  if (!imageBase64) {
    return jsonResp({ ok: false, configured: true, error: '缺少 imageBase64 图片数据' }, 400);
  }
  if (imageBase64.length > MAX_BASE64_LEN) {
    return jsonResp({ ok: false, configured: true, error: '图片体积过大，请裁剪后重试' }, 413);
  }
  if (!/^image\/(?:png|jpeg|jpg|webp|gif|bmp)$/.test(mimeType)) {
    mimeType = 'image/jpeg';
  }
  if (mimeType === 'image/jpg') mimeType = 'image/jpeg';

  const moduleName = String(body?.module || 'hjf').toLowerCase();
  const modeHint = ['auto', 'card', 'table', 'slip', 'smart_route'].includes(body?.mode) ? body.mode : 'auto';
  const fileName = cleanStr(body?.fileName || '');
  const prompt = buildVisionPrompt(moduleName, modeHint);

  const errors = [];
  const hadPrimary = keys.length > 0 || !!proxyUrl;

  // 第一梯队 A：自定义代理（如配置）
  if (proxyUrl) {
    try {
      const { rawText, usage } = await callVisionProxy({
        proxyUrl,
        proxyToken,
        moduleName,
        modeHint,
        mimeType,
        imageBase64,
        prompt
      });
      const jsonObj = JSON.parse(stripJsonFences(rawText));
      const data = normalizeVisionPayload(jsonObj, modeHint);
      const elapsedMs = Date.now() - t0;
      const recordId = await recordOcrEvent(env, currentUser, {
        fileName, module: moduleName, mode: modeHint,
        engine: 'vision-proxy', model: 'proxy', tier: 'primary',
        fallbackUsed: false, elapsedMs, usage, data
      });
      return jsonResp({
        ok: true,
        configured: true,
        engine: 'vision-proxy',
        model: 'proxy',
        tier: 'primary',
        fallbackUsed: false,
        elapsedMs,
        usage,
        recordId,
        data,
        rawText
      });
    } catch (err) {
      errors.push(`proxy: ${err.message}`);
    }
  }

  // 第一梯队 B：Google Gemini 高能力级联（带 0ms 失败冷却跳过，绝不重复卡死在无权限/耗尽模型上）
  if (keys.length) {
    const models = collectModels(env);
    const apiBase = String(env?.GEMINI_API_BASE || '').trim();
    const deadKeys = new Set();
    for (const model of models) {
      for (let ki = 0; ki < keys.length; ki++) {
        const k = keys[ki];
        if (deadKeys.has(ki)) continue;
        const cKey = `gemini|${keyTag(k)}|${model}`;
        if (isModelCooledDown(cKey)) {
          errors.push(`${model}[k${ki + 1}]: skipped(cooldown)`);
          continue;
        }
        try {
          const { rawText, usage } = await callGeminiDirect({
            apiBase,
            apiKey: k,
            model,
            mimeType,
            imageBase64,
            prompt
          });
          const jsonObj = JSON.parse(stripJsonFences(rawText));
          const data = normalizeVisionPayload(jsonObj, modeHint);
          const elapsedMs = Date.now() - t0;
          const recordId = await recordOcrEvent(env, currentUser, {
            fileName, module: moduleName, mode: modeHint,
            engine: 'gemini-vision', model, tier: 'primary',
            fallbackUsed: false, elapsedMs, usage, data
          });
          return jsonResp({
            ok: true,
            configured: true,
            engine: 'gemini-vision',
            model,
            tier: 'primary',
            fallbackUsed: false,
            elapsedMs,
            usage,
            recordId,
            data,
            rawText
          });
        } catch (err) {
          errors.push(`${model}[k${ki + 1}]: ${err.message}`);
          markModelCooldown(cKey, err.status, model);
          // 若同一把 Key 连报 401/403（无效 Key/未开通结算），后续模型不再空耗时间，直接切备用免费 AI
          if (err.status === 401 || err.status === 403) {
            deadKeys.add(ki);
            models.forEach(m => markModelCooldown(`gemini|${keyTag(k)}|${m}`, err.status, m));
          }
          if (err.status === 400 || err.status === 404) break;
        }
      }
      if (deadKeys.size === keys.length) break;
    }
  }

  // 第二梯队：Gemini 额度耗尽 / 429 / 无权限时，0ms 接管至免费视觉大模型（智谱 GLM-4.6V-Flash 关思考极速版 -> GLM-4V-Flash -> GLM-4.1V-Thinking-Flash）
  for (const provider of backupProviders) {
    for (const model of provider.models) {
      for (let ki = 0; ki < provider.keys.length; ki++) {
        const k = provider.keys[ki];
        const cKey = `${provider.id}|${keyTag(k)}|${model}`;
        if (isModelCooledDown(cKey)) {
          errors.push(`${provider.id}/${model}[k${ki + 1}]: skipped(cooldown)`);
          continue;
        }
        try {
          const { rawText, usage } = await callOpenAiVision({
            providerId: provider.id,
            endpoint: provider.endpoint,
            apiKey: k,
            model,
            mimeType,
            imageBase64,
            prompt,
            extraHeaders: provider.extraHeaders
          });
          const jsonObj = JSON.parse(stripJsonFences(rawText));
          const data = normalizeVisionPayload(jsonObj, modeHint);
          const elapsedMs = Date.now() - t0;
          const primaryErrors = hadPrimary ? errors.slice(0, 4) : [];
          const recordId = await recordOcrEvent(env, currentUser, {
            fileName, module: moduleName, mode: modeHint,
            engine: provider.id, providerLabel: provider.label, model, tier: 'backup-free',
            fallbackUsed: hadPrimary, elapsedMs, usage, primaryErrors, data
          });
          return jsonResp({
            ok: true,
            configured: true,
            engine: provider.id,
            providerLabel: provider.label,
            model,
            tier: 'backup-free',
            fallbackUsed: hadPrimary,
            elapsedMs,
            usage,
            recordId,
            primaryErrors,
            data,
            rawText
          });
        } catch (err) {
          errors.push(`${provider.id}/${model}[k${ki + 1}]: ${err.message}`);
          markModelCooldown(cKey, err.status, model);
          if (err.status === 400 || err.status === 404) break;
        }
      }
    }
  }

  const errText = errors.slice(0, 3).join(' | ');
  const retryable = /429|500|502|503|504|408|timeout|RESOURCE_EXHAUSTED|overloaded/i.test(errText);
  return jsonResp({
    ok: false,
    configured: true,
    retryable,
    elapsedMs: Date.now() - t0,
    reason: 'VISION_FAILED',
    error: `AI 视觉服务暂不可用（${errText}）`
  }, 200);
}
