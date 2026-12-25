import { jsonResp } from '../_auth_lib.js';

const DEFAULT_MODELS = ['gemini-2.5-flash', 'gemini-2.5-flash-lite', 'gemini-2.0-flash'];
const MAX_BASE64_LEN = 8 * 1024 * 1024; // ~6MB image

function collectApiKeys(env) {
  const out = [];
  const push = v => {
    String(v || '')
      .split(/[\s,;]+/)
      .map(s => s.trim())
      .filter(Boolean)
      .forEach(k => { if (!out.includes(k)) out.push(k); });
  };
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
  String(env?.GEMINI_MODEL || '').split(/[\s,;]+/).forEach(add);
  DEFAULT_MODELS.forEach(add);
  return list;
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
        : '请先判断图像类型：若是纸质/拍照的【物料管制卡 / Material Control Card】，设 isControlCard=true 且仅返回 1 行（只填 code/name/spec，qty/dept/person/date/remark 全留空）；否则（Excel表格截图、WPS截图、微信聊天表格、ERP列表截图）设 isControlCard=false，完整逐行提取全部物资行。';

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

  return { isControlCard, meta, rows };
}

async function callGeminiEndpoint({ endpoint, apiKey, body }) {
  const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), 20000) : null;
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
    if (err?.name === 'AbortError') throw new Error('upstream timeout (20s)');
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
  return rawText;
}

async function callGeminiDirect({ apiBase, apiKey, model, mimeType, imageBase64, prompt }) {
  const base = String(apiBase || 'https://generativelanguage.googleapis.com/v1beta').replace(/\/+$/, '');
  const endpoint = `${base}/models/${encodeURIComponent(model)}:generateContent`;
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

  try {
    return await callGeminiEndpoint({ endpoint, apiKey, body });
  } catch (err) {
    // 兼容 Google 新版 AQ. 前缀密钥（部分属于 AI Studio，部分属于 Vertex AI Express Mode）
    if (!apiBase && String(apiKey || '').startsWith('AQ.') && (err.status === 401 || err.status === 403)) {
      const vertexEndpoint = `https://aiplatform.googleapis.com/v1beta1/publishers/google/models/${encodeURIComponent(model)}:generateContent`;
      return await callGeminiEndpoint({ endpoint: vertexEndpoint, apiKey, body });
    }
    throw err;
  }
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
  if (typeof obj?.text === 'string') return obj.text;
  if (obj?.data && typeof obj.data === 'object') return JSON.stringify(obj.data);
  if (obj?.rows) return JSON.stringify(obj);
  const parts = obj?.candidates?.[0]?.content?.parts || [];
  const rawText = parts.map(p => p?.text || '').join('\n').trim();
  if (!rawText) throw new Error('代理返回空内容');
  return rawText;
}

export async function onRequestGet(context) {
  const { env } = context;
  const keys = collectApiKeys(env);
  const proxyUrl = String(env?.GEMINI_VISION_PROXY_URL || '').trim();
  return jsonResp({
    ok: true,
    configured: keys.length > 0 || !!proxyUrl,
    keyCount: keys.length,
    hasProxy: !!proxyUrl,
    models: collectModels(env)
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ ok: false, configured: true, error: '无效的 JSON 请求体' }, 400);
  }

  const keys = collectApiKeys(env);
  const proxyUrl = String(env?.GEMINI_VISION_PROXY_URL || '').trim();
  const proxyToken = String(env?.GEMINI_VISION_PROXY_TOKEN || '').trim();
  if (!keys.length && !proxyUrl) {
    return jsonResp({
      ok: false,
      configured: false,
      reason: 'NO_API_KEY',
      error: '尚未在 Cloudflare Pages 环境变量配置 GEMINI_API_KEY，已回退本地识别引擎'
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
  const modeHint = ['auto', 'card', 'table', 'slip'].includes(body?.mode) ? body.mode : 'auto';
  const prompt = buildVisionPrompt(moduleName, modeHint);

  const errors = [];

  if (proxyUrl) {
    try {
      const rawText = await callVisionProxy({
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
      return jsonResp({ ok: true, configured: true, engine: 'vision-proxy', model: 'proxy', data, rawText });
    } catch (err) {
      errors.push(`proxy: ${err.message}`);
    }
  }

  const models = collectModels(env);
  const apiBase = String(env?.GEMINI_API_BASE || '').trim();
  for (const model of models) {
    for (let ki = 0; ki < keys.length; ki++) {
      try {
        const rawText = await callGeminiDirect({
          apiBase,
          apiKey: keys[ki],
          model,
          mimeType,
          imageBase64,
          prompt
        });
        const jsonObj = JSON.parse(stripJsonFences(rawText));
        const data = normalizeVisionPayload(jsonObj, modeHint);
        return jsonResp({
          ok: true,
          configured: true,
          engine: 'gemini-vision',
          model,
          data,
          rawText
        });
      } catch (err) {
        errors.push(`${model}[k${ki + 1}]: ${err.message}`);
        // If 400 Bad Request (invalid image/prompt), retrying other keys won't help
        if (err.status === 400) break;
      }
    }
  }

  const errText = errors.slice(0, 2).join(' | ');
  const retryable = /429|500|502|503|504|408|timeout|RESOURCE_EXHAUSTED|overloaded/i.test(errText);
  return jsonResp({
    ok: false,
    configured: true,
    retryable,
    reason: 'VISION_FAILED',
    error: `AI 视觉服务暂不可用（${errText}）`
  }, 200);
}
