// =========================================================================
// Workbench Lab — HJF / KPS 共享前端引擎（单一真相源）
// 涵盖：钢材重量换算、请购审批 OCR、纯图片剪贴板防误触、全局拖拽分流、
//       AI 视觉截图识单弹窗、车间→默认领料人联动、弹窗单元格一键复制
// =========================================================================
const __LEDGER_CFG__ = Object.assign(
  { module: "hjf", label: "HJF", steelWeightsKey: "hjf_steel_weights_v1" },
  (typeof window !== "undefined" && window.__LEDGER_CFG__) || {}
);

// =========================================================================
// 14. 钢材重量 / 根数智能换算引擎（本地单重库 + 关联上方工作台 + 一键替换回填）
// =========================================================================
let hjfSteelWeights = [];          // [{ code, name, unitWeight, mainUnit, barLen }]
let hjfSteelWeightMap = new Map(); // code -> { code, name, unitWeight, mainUnit, barLen }
let steelCalcRows = [];            // [{ id, workRowId, code, name, unitWeight, barLen, mode: 'pcs'|'kg'|'ton'|'m', outUnit: 'kg'|'个'|'m', inputVal, origUnit }]

const STEEL_DETECT_RE = /(钢板|角钢|槽钢|工字钢|H型钢|圆钢|螺纹钢|扁钢|方管|矩形管|无缝管|焊管|钢管|镀锌管|钢轨|钢棒|钢筋|钢带|型钢|钢材|不锈钢管|不锈钢板|花纹板|中厚板|卷板|Steel|Plate|Angle|Channel|Beam|Pipe|Rebar)/i;

function rebuildSteelWeightMap() {
  hjfSteelWeightMap = new Map();
  (hjfSteelWeights || []).forEach(it => {
    const c = normalizeMaterialCode(it.code || "");
    const w = parseFloat(it.unitWeight);
    const bl = parseFloat(it.barLen);
    if (!c) return;
    if (!(w > 0) && !(it.mainUnit && /米|m/i.test(it.mainUnit))) return;
    hjfSteelWeightMap.set(c, {
      code: c,
      name: String(it.name || "").trim(),
      unitWeight: w > 0 ? w : 0,
      mainUnit: String(it.mainUnit || "").trim(),
      barLen: bl > 0 ? bl : 6
    });
  });
}

async function persistSteelWeights() {
  recordHjfHistorySnapshot(false);
  rebuildSteelWeightMap();
  await saveKv(__LEDGER_CFG__.steelWeightsKey, hjfSteelWeights);
  if (typeof window.__pushToCloudDb === "function") {
    window.__pushToCloudDb(buildCloudPayload());
  }
  renderSteelDictBadge();
}

function renderSteelDictBadge() {
  const b = document.getElementById("steelDictBadge");
  if (b) b.textContent = `钢材单重库：${hjfSteelWeightMap.size} 条`;
}

/** 精准识别申报单位：根/个/支/张 -> pcs；吨/t -> ton；米/m -> m；kg/千克/公斤 -> kg */
function inferSteelCalcMode(unitStr) {
  const u = String(unitStr || "").trim().toLowerCase();
  if (!u) return "kg";
  if (/^(吨|t|ton|tons|mt)$/.test(u) || u.includes("吨")) return "ton";
  if (/^(米|m|meter|meters)$/.test(u) || (u.includes("米") && !u.includes("毫") && !u.includes("厘"))) return "m";
  if (/^(根|支|张|块|条|件|pcs|pc|个|套|捆|卷|把|副)$/.test(u)) return "pcs";
  if (/(kg|千克|公斤|克)/.test(u)) return "kg";
  return "kg";
}

function inferSteelOutUnit(dictMainUnit, origUnit) {
  const mu = String(dictMainUnit || "").trim().toLowerCase();
  if (/^(米|m)$/.test(mu) || (mu.includes("米") && !mu.includes("毫"))) return "m";
  if (/^(个|件|pcs|pc)$/.test(mu)) return "个";
  // 吨、千克、公斤一律统一折算为 kg；若无单重库记录但原单位就是米且无单重，则输出 m
  const ou = String(origUnit || "").trim().toLowerCase();
  if (!mu && (/^(米|m)$/.test(ou) || (ou.includes("米") && !ou.includes("毫")))) return "m";
  return "kg";
}

/**
 * 统一换算核心：
 * - mode === 'pcs' : 申报根/个 -> pieces = inputVal
 * - mode === 'kg'  : 申报 kg   -> pieces = max(1, round(inputVal / unitWeight))
 * - mode === 'ton' : 申报 吨   -> 自动 ×1000 转 kg -> pieces = max(1, round(inputVal*1000 / unitWeight))
 * - mode === 'm'   : 申报 米   -> 按单根长度 barLen(默认6m) 折算 -> pieces = max(1, round(inputVal / barLen))
 * 输出按 row.outUnit ('kg' | '个' | 'm') 折算为最终数值。
 */
function calcSteelRowValues(row) {
  const w = parseFloat(row.unitWeight);
  const v = parseFloat(row.inputVal);
  const bl = parseFloat(row.barLen) > 0 ? parseFloat(row.barLen) : 6;
  const outUnit = row.outUnit || "kg";
  if (!(v > 0)) return { pieces: null, finalWeight: null, outVal: null, outUnit };

  let pieces = null;
  if (row.mode === "pcs") {
    pieces = v;
  } else if (row.mode === "m") {
    pieces = Math.max(1, Math.round(v / bl));
  } else if (row.mode === "ton") {
    if (!(w > 0)) return { pieces: null, finalWeight: null, outVal: null, outUnit };
    pieces = Math.max(1, Math.round((v * 1000) / w));
  } else {
    // kg / weight
    if (!(w > 0)) return { pieces: null, finalWeight: null, outVal: null, outUnit };
    pieces = Math.max(1, Math.round(v / w));
  }

  const finalWeight = (w > 0) ? Math.round(pieces * w * 1000) / 1000 : null;
  let outVal = null;
  if (outUnit === "个") outVal = Math.round(pieces * 1000) / 1000;
  else if (outUnit === "m") outVal = Math.round(pieces * bl * 1000) / 1000;
  else outVal = finalWeight; // kg

  return { pieces, finalWeight, outVal, outUnit };
}

function formatSteelNum(n) {
  if (n === null || n === undefined || Number.isNaN(n)) return "-";
  return String(Math.round(n * 1000) / 1000);
}

function toggleSteelPanelBody() {
  const body = document.getElementById("steelPanelBody");
  const btn = document.getElementById("steelToggleBtn");
  if (!body || !btn) return;
  const hidden = body.classList.toggle("hidden");
  btn.textContent = hidden ? "▸ 展开" : "▾ 收起";
}
window.toggleSteelPanelBody = toggleSteelPanelBody;

function toggleSteelPasteBox() {
  document.getElementById("steelPasteBox")?.classList.toggle("hidden");
}
window.toggleSteelPasteBox = toggleSteelPasteBox;

function upsertSteelWeightMemory(code, name, unitWeight, mainUnit = "", barLen = 6) {
  const c = normalizeMaterialCode(code || "");
  const w = parseFloat(unitWeight);
  const mu = String(mainUnit || "").trim();
  const bl = parseFloat(barLen) > 0 ? Math.round(parseFloat(barLen) * 100) / 100 : 6;
  if (!c) return false;
  if (!(w > 0) && !(mu && /米|m/i.test(mu))) return false;
  const idx = hjfSteelWeights.findIndex(x => normalizeMaterialCode(x.code) === c);
  if (idx >= 0) {
    if (w > 0) hjfSteelWeights[idx].unitWeight = w;
    if (name && !hjfSteelWeights[idx].name) hjfSteelWeights[idx].name = String(name).trim();
    if (mu) hjfSteelWeights[idx].mainUnit = mu;
    if (bl > 0) hjfSteelWeights[idx].barLen = bl;
  } else {
    hjfSteelWeights.push({ code: c, name: String(name || "").trim(), unitWeight: w > 0 ? w : 0, mainUnit: mu, barLen: bl });
  }
  return true;
}

function makeSteelCalcRowObj(workRowId, code, name, qty, unit) {
  const c = normalizeMaterialCode(code || "");
  const dict = c ? hjfSteelWeightMap.get(c) : null;
  const q = parseQtyValue(qty);
  const mode = inferSteelCalcMode(unit);
  const outUnit = inferSteelOutUnit(dict?.mainUnit, unit);
  return {
    id: "st_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    workRowId: workRowId || "",
    code: c,
    name: String(name || dict?.name || ""),
    unitWeight: dict && dict.unitWeight > 0 ? dict.unitWeight : "",
    barLen: dict?.barLen || 6,
    mode,
    outUnit,
    inputVal: q !== null ? q : "",
    origUnit: String(unit || "")
  };
}

function loadSteelRowsFromWorktable() {
  const realRows = (workRows || []).filter(r => r && !r._isBlank);
  if (!realRows.length) return showToast("上方工作台当前暂无数据，请先核算或粘贴");
  const matched = realRows.filter(r => {
    const c = normalizeMaterialCode(r.code || "");
    return (c && hjfSteelWeightMap.has(c)) || STEEL_DETECT_RE.test(String(r.name || ""));
  });
  if (!matched.length) {
    return showToast("上方工作台未自动识别到钢材行（也可框选任意行后点「📥 载入上方选中行」）");
  }
  steelCalcRows = matched.map(r => makeSteelCalcRowObj(r._id, r.code, r.name, r.qty, r.unit));
  document.getElementById("steelPanelBody")?.classList.remove("hidden");
  renderSteelCalcTable();
  showToast(`🔗 已从上方工作台自动载入 ${steelCalcRows.length} 条钢材记录（已按原单位自动识别 根/kg/吨/米）`);
}
window.loadSteelRowsFromWorktable = loadSteelRowsFromWorktable;

function loadSelectedWorkRowsToSteel() {
  const b = getSelBounds("work");
  if (!b) return showToast("请先在上方工作台点击或框选要换算的行");
  const slice = workRows.slice(b.rMin, b.rMax + 1).filter(r => r && !r._isBlank && (r.code || r.name));
  if (!slice.length) return showToast("选中范围内没有有效物资行");
  for (const r of slice) {
    steelCalcRows.push(makeSteelCalcRowObj(r._id, r.code, r.name, r.qty, r.unit));
  }
  document.getElementById("steelPanelBody")?.classList.remove("hidden");
  renderSteelCalcTable();
  showToast(`📥 已将上方选中的 ${slice.length} 行载入钢材换算表`);
}
window.loadSelectedWorkRowsToSteel = loadSelectedWorkRowsToSteel;

function addBlankSteelCalcRow() {
  steelCalcRows.push({
    id: "st_" + Date.now() + "_" + Math.random().toString(36).slice(2, 6),
    workRowId: "",
    code: "",
    name: "",
    unitWeight: "",
    barLen: 6,
    mode: "kg",
    outUnit: "kg",
    inputVal: "",
    origUnit: ""
  });
  renderSteelCalcTable();
}
window.addBlankSteelCalcRow = addBlankSteelCalcRow;

function clearSteelCalcRows() {
  steelCalcRows = [];
  renderSteelCalcTable();
}
window.clearSteelCalcRows = clearSteelCalcRows;

function setAllSteelCalcMode(mode) {
  steelCalcRows.forEach(r => { r.mode = mode; });
  renderSteelCalcTable();
}
window.setAllSteelCalcMode = setAllSteelCalcMode;

function parseSteelPasteInput() {
  const raw = document.getElementById("steelPasteTextarea")?.value || "";
  const modeSel = document.getElementById("steelPasteModeSel")?.value || "auto";
  const lines = raw.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  if (!lines.length) return showToast(`请先粘贴 ${__LEDGER_CFG__.label} 格式数据`);

  let added = 0;
  for (const line of lines) {
    const parts = line.includes("\t") ? line.split("\t").map(s => s.trim()) : line.split(/\s{2,}|[,，]/).map(s => s.trim());
    if (!parts.length) continue;
    let codeIdx = parts.findIndex(p => /^0?\d{7,13}$/.test(p.replace(/^'/, "")));
    let code = "", name = "", qty = "", unit = "";
    if (codeIdx >= 0) {
      code = normalizeMaterialCode(parts[codeIdx].replace(/^'/, ""));
      const rest = parts.slice(codeIdx + 1);
      if (rest.length >= 2) {
        const numIdx = rest.findIndex(x => parseQtyValue(x) !== null && !/^0?\d{7,13}$/.test(x));
        if (numIdx >= 0) {
          name = rest.slice(0, numIdx).join(" ").trim();
          qty = parseQtyValue(rest[numIdx]);
          // 顺带捕获紧跟在数字后面的单位（如 吨 / 米 / 千克 / 根 / 10吨 中的“吨”）
          const rawNumStr = String(rest[numIdx] || "");
          const unitInNum = rawNumStr.match(/(吨|千克|公斤|kg|米|m|根|支|张|个|卷|t)/i);
          unit = rest[numIdx + 1] || (unitInNum ? unitInNum[1] : "");
        } else {
          name = rest[0] || "";
        }
      } else if (rest.length === 1) {
        const qv = parseQtyValue(rest[0]);
        if (qv !== null) {
          qty = qv;
          const unitInNum = String(rest[0]).match(/(吨|千克|公斤|kg|米|m|根|支|张|个|卷|t)/i);
          if (unitInNum) unit = unitInNum[1];
        } else name = rest[0];
      }
    } else {
      const numIdx = parts.findIndex(x => parseQtyValue(x) !== null);
      if (numIdx >= 0) {
        name = parts.slice(0, numIdx).join(" ").trim();
        qty = parseQtyValue(parts[numIdx]);
        unit = parts[numIdx + 1] || "";
      } else {
        continue;
      }
    }

    const matchWork = code ? (workRows || []).find(w => w && !w._isBlank && normalizeMaterialCode(w.code) === code) : null;
    const obj = makeSteelCalcRowObj(matchWork?._id || "", code, name || matchWork?.name || "", qty, unit || matchWork?.unit || "");
    if (modeSel !== "auto") obj.mode = modeSel;
    steelCalcRows.push(obj);
    added++;
  }
  if (!added) return showToast("未能识别出有效行，请确认格式如：编码 [Tab] 物资名称 [Tab] 数量 [Tab] 单位");
  document.getElementById("steelPasteTextarea").value = "";
  renderSteelCalcTable();
  showToast(`✅ 已解析加入 ${added} 行至钢材换算表`);
}
window.parseSteelPasteInput = parseSteelPasteInput;

async function onSteelRowFieldChange(id, field, val) {
  const row = steelCalcRows.find(r => r.id === id);
  if (!row) return;
  if (field === "code") {
    const c = normalizeMaterialCode(val);
    row.code = c;
    const dict = hjfSteelWeightMap.get(c);
    if (dict) {
      if (dict.unitWeight > 0) row.unitWeight = dict.unitWeight;
      if (dict.barLen > 0) row.barLen = dict.barLen;
      if (!row.name && dict.name) row.name = dict.name;
      row.outUnit = inferSteelOutUnit(dict.mainUnit, row.origUnit);
    }
    const mw = (workRows || []).find(w => w && !w._isBlank && normalizeMaterialCode(w.code) === c);
    if (mw) {
      row.workRowId = mw._id || "";
      if (!row.name) row.name = mw.name || "";
    }
  } else if (field === "unitWeight") {
    row.unitWeight = val;
    if (row.code && parseFloat(val) > 0) {
      if (upsertSteelWeightMemory(row.code, row.name, val, "", row.barLen || 6)) {
        await persistSteelWeights();
      }
    }
  } else if (field === "mode") {
    row.mode = val;
  } else if (field === "outUnit") {
    row.outUnit = val;
  } else if (field === "inputVal") {
    row.inputVal = val;
  } else if (field === "name") {
    row.name = val;
  }
  renderSteelCalcTable();
}
window.onSteelRowFieldChange = onSteelRowFieldChange;

function removeSteelCalcRow(id) {
  steelCalcRows = steelCalcRows.filter(r => r.id !== id);
  renderSteelCalcTable();
}
window.removeSteelCalcRow = removeSteelCalcRow;

function getSteelRemarkUnitEn(materialName, origUnit) {
  const n = String(materialName || "");
  const u = String(origUnit || "").trim();
  // 1. 钢卷 / 卷材 / 卷板 → roll
  if (/卷/.test(n) || /^卷$/i.test(u)) return "roll";
  // 2. 钢板 / 花纹板 / 铁板 / 格栅板等板材 → PCS
  if (/(?:钢板|铁板|花纹板|不锈钢板|耐磨板|耐候板|冷轧板|热轧板|中厚板|中板|薄板|铝板|铜板|板材|钢格板|格栅板|踏步板|网板|铁皮|板)/.test(n) || /^(?:张|片|块|板|pcs)$/i.test(u)) {
    return "PCS";
  }
  // 3. 方管 / 钢管 / 角钢 / 槽钢 / 工字钢 / 圆钢 / 螺纹钢等型材管材 → batang
  return "batang";
}

function writeSteelCalcBackToRow(target, calc, syncUnit, appendPcs) {
  // 首次钢材换算前快照原始申报数量/单位/备注，防止换算改数后重导领料单漏判「已开/重复」
  if (target._origQty === undefined) target._origQty = String(target.qty ?? "");
  if (target._origUnit === undefined) target._origUnit = String(target.unit ?? "");
  if (target._origRemark === undefined) target._origRemark = String(target.remark ?? "");
  target._steelConverted = true;
  if (calc.pieces !== null && !target._origPieces) target._origPieces = formatSteelNum(calc.pieces);
  const origUnit = target.unit;
  target.qty = formatSteelNum(calc.outVal);
  if (syncUnit) target.unit = calc.outUnit; // kg / 个 / m
  if (appendPcs && calc.pieces !== null && calc.outUnit !== "个") {
    const unitEn = getSteelRemarkUnitEn(target.name, origUnit);
    const cleanRem = String(target.remark || "")
      .replace(/^\s*\d+(?:\.\d+)?\s*(?:batang|pcs|roll)\s*/i, "")
      .replace(/\s*[（(]\s*\d+(?:\.\d+)?\s*(?:根|张|片|块|板|卷)\s*[）)]/g, "")
      .trim();
    const prefix = `${formatSteelNum(calc.pieces)}${unitEn}`;
    target.remark = cleanRem ? `${prefix}${cleanRem}` : prefix;
  }
  syncMasterRowEdit(target);
}

function applySingleSteelRowToWorktable(id) {
  const row = steelCalcRows.find(r => r.id === id);
  if (!row) return;
  const calc = calcSteelRowValues(row);
  if (calc.outVal === null) return showToast("请先填写有效的「单根重(kg)」与「申报数」");
  const target = (row.workRowId ? workRows.find(w => w && w._id === row.workRowId) : null)
    || (row.code ? workRows.find(w => w && !w._isBlank && normalizeMaterialCode(w.code) === row.code) : null);
  if (!target) return showToast("上方工作台未找到匹配该编码的行（可直接点「📋 复制换算结果」）");

  const syncUnit = document.getElementById("steelSyncUnitChk")?.checked;
  const appendPcs = document.getElementById("steelAppendPcsRemarkChk")?.checked;
  writeSteelCalcBackToRow(target, calc, syncUnit, appendPcs);
  persistAllState(true);
  renderWorkTable();
  renderMasterTable();
  renderHjfStockBadge();
  showToast(`🔄 已替换上方工作台「${target.name}」为 ${target.qty} ${target.unit}（${formatSteelNum(calc.pieces)}根）`);
}
window.applySingleSteelRowToWorktable = applySingleSteelRowToWorktable;

function applySteelResultsToWorktable() {
  if (!steelCalcRows.length) return showToast("换算表为空");
  const syncUnit = document.getElementById("steelSyncUnitChk")?.checked;
  const appendPcs = document.getElementById("steelAppendPcsRemarkChk")?.checked;
  let updated = 0, skipped = 0;

  for (const row of steelCalcRows) {
    const calc = calcSteelRowValues(row);
    if (calc.outVal === null) { skipped++; continue; }
    const target = (row.workRowId ? workRows.find(w => w && w._id === row.workRowId) : null)
      || (row.code ? workRows.find(w => w && !w._isBlank && normalizeMaterialCode(w.code) === row.code) : null);
    if (!target) { skipped++; continue; }
    writeSteelCalcBackToRow(target, calc, syncUnit, appendPcs);
    updated++;
  }
  if (!updated) return showToast("没有可替换的有效换算行（请检查单根重、申报数以及上方工作台是否存在对应编码）");
  persistAllState(true);
  renderWorkTable();
  renderMasterTable();
  renderHjfStockBadge();
  showToast(`✅ 已一键替换上方工作台 ${updated} 行钢材数据${skipped > 0 ? `（另有 ${skipped} 行未填单重或未匹配工作台已跳过）` : ""}`);
}
window.applySteelResultsToWorktable = applySteelResultsToWorktable;

async function copySteelCalcResults() {
  if (!steelCalcRows.length) return showToast("换算表为空");
  const matrix = steelCalcRows.map(r => {
    const c = calcSteelRowValues(r);
    return [r.code || "", r.name || "", c.outVal !== null ? formatSteelNum(c.outVal) : "", c.outUnit || "kg", c.pieces !== null ? `${formatSteelNum(c.pieces)}根` : ""];
  });
  await copyMatrixWithHjfFormat(matrix, 0);
  showToast(`✅ 已复制 ${matrix.length} 行换算结果（编码 / 名称 / 换算值 / 单位 / 根数）`);
}
window.copySteelCalcResults = copySteelCalcResults;

function renderSteelCalcTable() {
  const tbody = document.getElementById("steelCalcTbody");
  if (!tbody) return;
  if (!steelCalcRows.length) {
    tbody.innerHTML = `<tr><td colspan="10" class="text-center py-8 text-slate-400 text-xs">暂无数据</td></tr>`;
    return;
  }

  tbody.innerHTML = steelCalcRows.map((r, idx) => {
    const calc = calcSteelRowValues(r);
    const hasLink = !!(r.workRowId || (r.code && (workRows || []).some(w => w && !w._isBlank && normalizeMaterialCode(w.code) === r.code)));
    return `
      <tr class="border-b border-slate-200 hover:bg-blue-50/40">
        <td class="px-2.5 py-2 text-center text-slate-400 font-mono">${idx + 1}</td>
        <td class="px-3 py-2">
          <input type="text" value="${escapeHtml(r.code || "")}" placeholder="物料编码"
            onchange="onSteelRowFieldChange('${r.id}','code',this.value)"
            class="h-8 w-full px-2 border border-slate-300 rounded-md font-mono font-bold text-blue-700 bg-white text-[13px]" />
        </td>
        <td class="px-3 py-2">
          <input type="text" value="${escapeHtml(r.name || "")}" placeholder="钢材名称及规格" title="${escapeHtml(r.name || "")}"
            onchange="onSteelRowFieldChange('${r.id}','name',this.value)"
            class="h-8 w-full px-2 border border-slate-200 rounded-md bg-white text-slate-900 text-[13px]" />
        </td>
        <td class="px-3 py-2">
          <input type="number" step="any" min="0" value="${escapeHtml(r.unitWeight ?? "")}" placeholder="如 9"
            onchange="onSteelRowFieldChange('${r.id}','unitWeight',this.value)"
            class="h-8 w-full px-2 border ${parseFloat(r.unitWeight) > 0 ? "border-emerald-300 bg-emerald-50/40" : "border-amber-400 bg-amber-50"} rounded-md text-right font-mono font-bold text-slate-900 text-[13px]" />
        </td>
        <td class="px-3 py-2 text-center">
          <select onchange="onSteelRowFieldChange('${r.id}','mode',this.value)" class="h-8 px-2 border border-slate-300 rounded-md bg-white text-slate-800 font-semibold w-full text-xs">
            <option value="pcs" ${r.mode === "pcs" ? "selected" : ""}>根/个</option>
            <option value="kg" ${r.mode === "kg" || r.mode === "weight" ? "selected" : ""}>kg/千克</option>
            <option value="ton" ${r.mode === "ton" ? "selected" : ""}>吨(×1000)</option>
            <option value="m" ${r.mode === "m" ? "selected" : ""}>米(按${r.barLen || 6}m/根)</option>
          </select>
        </td>
        <td class="px-3 py-2">
          <input type="number" step="any" min="0" value="${escapeHtml(r.inputVal ?? "")}" placeholder="申报数"
            onchange="onSteelRowFieldChange('${r.id}','inputVal',this.value)"
            class="h-8 w-full px-2 border border-slate-300 rounded-md text-right font-mono font-bold text-slate-900 bg-white text-[13px]" />
        </td>
        <td class="px-3 py-2 text-center font-mono font-bold text-indigo-700 whitespace-nowrap text-[13px]">
          ${calc.pieces !== null ? `${formatSteelNum(calc.pieces)} 根` : `<span class="text-slate-300">-</span>`}
        </td>
        <td class="px-3 py-2 text-center">
          <select onchange="onSteelRowFieldChange('${r.id}','outUnit',this.value)" class="h-8 px-2 border border-emerald-300 rounded-md bg-emerald-50/60 text-emerald-900 font-bold w-full text-xs">
            <option value="kg" ${(r.outUnit || "kg") === "kg" ? "selected" : ""}>kg</option>
            <option value="个" ${r.outUnit === "个" ? "selected" : ""}>个</option>
            <option value="m" ${r.outUnit === "m" ? "selected" : ""}>m</option>
          </select>
        </td>
        <td class="px-3 py-2 text-right font-mono font-extrabold text-sm ${calc.outVal !== null ? "text-emerald-700" : "text-slate-300"} whitespace-nowrap">
          ${calc.outVal !== null ? `${formatSteelNum(calc.outVal)} ${escapeHtml(calc.outUnit)}` : "-"}
        </td>
        <td class="px-3 py-2 text-center whitespace-nowrap">
          ${hasLink && calc.outVal !== null
            ? `<button type="button" onclick="applySingleSteelRowToWorktable('${r.id}')" class="px-2.5 py-1 bg-emerald-600 hover:bg-emerald-700 text-white rounded-md font-bold text-xs mr-1" title="替换上方工作台对应行">🔄 替换</button>`
            : ""}
          <button type="button" onclick="removeSteelCalcRow('${r.id}')" class="px-2 py-1 bg-slate-100 hover:bg-rose-100 text-slate-500 hover:text-rose-700 rounded-md font-bold text-xs">✕</button>
        </td>
      </tr>
    `;
  }).join("");
}

/* -------------------- 钢材单重库 Excel 导入与维护弹窗 -------------------- */
function parseSteelWeightCell(rawVal, specText = "", mainUnit = "") {
  const combined = [kText(rawVal), kText(specText)].filter(Boolean).join(" ");
  let unitWeight = null;
  let barLen = 0;

  // 1) 提取单根米数（如 6米/根、6m/根、6MTR/根）
  const lenM = combined.match(/(\d+(?:\.\d+)?)\s*(?:米|m|mtr)\s*\/\s*(?:根|支|条)/i);
  if (lenM) {
    const lv = parseFloat(lenM[1]);
    if (lv >= 1 && lv <= 24) barLen = Math.round(lv * 100) / 100;
  }

  const rawStr = kText(rawVal)
    .replace(/[，、；;]/g, " ")
    .replace(/(\d),(\d{1,3})(?=\s*(?:kg|千克|公斤|\/))/ig, "$1.$2");
  const extractPerPieceKg = (text) => {
    if (!text) return null;
    // 优先匹配带重量单位的每根/支/张重量（排除 2800kg/捆 等整捆重）
    const matches = Array.from(text.matchAll(/(\d+(?:\.\d+)?)\s*(?:kg|千克|公斤)\s*\/\s*(?:根|支|张|块|条|件|pcs?)/ig));
    if (matches.length) {
      const val = parseFloat(matches[matches.length - 1][1]);
      if (val > 0) return val;
    }
    return null;
  };

  unitWeight = extractPerPieceKg(rawStr);

  // 2) 支持 "30/根" 这种省略 kg 的写法（仅当主单位不是米时）
  const isMeterUnit = /^(米|m|mtr)/i.test(kText(mainUnit));
  if (!(unitWeight > 0) && !isMeterUnit && rawStr) {
    const bareM = rawStr.match(/(?:^|[^\d.])(\d+(?:\.\d+)?)\s*\/\s*(?:根|支|张|块|条|件|pcs?)/i);
    if (bareM) {
      const val = parseFloat(bareM[1]);
      if (val > 0) unitWeight = val;
    }
  }

  // 3) 纯数字或 "11.300千克" 单值单元格（避免误抓 "6米/根" 里的 6 或 "2800kg/捆" 里的 2800）
  if (!(unitWeight > 0) && rawStr && !/(?:米|m|mtr)\s*\/|\/\s*捆|捆/i.test(rawStr)) {
    const plain = parseQtyValue(rawStr);
    if (plain !== null && plain > 0) unitWeight = plain;
  }

  // 4) 若单位重量列未提取出单重，再从长描述/规格列兜底抓一次 xxkg/根
  if (!(unitWeight > 0) && specText) {
    unitWeight = extractPerPieceKg(kText(specText).replace(/[，、；;]/g, " ").replace(/(\d),(\d{1,3})(?=\s*(?:kg|千克|公斤|\/))/ig, "$1.$2"));
  }

  return { unitWeight: unitWeight > 0 ? unitWeight : null, barLen };
}

async function importSteelWeightExcel(evt) {
  const file = evt?.target?.files?.[0];
  if (!file) return;
  try {
    const wb = await readWorkbookSafe(file, { cellDates: false });
    let imported = 0;
    let importedSheets = 0;
    const skippedSheets = [];
    const headerlessCandidates = [];

    for (const sName of wb.SheetNames) {
      if (/(瓷砖|目录|说明|使用说明|填写说明|汇总目录)/.test(sName)) {
        skippedSheets.push(sName);
        continue;
      }
      const ws = wb.Sheets[sName];
      const mat = XLSX.utils.sheet_to_json(ws, { header: 1, defval: "", raw: false });
      if (!mat.length) continue;
      let hRow = -1, cCode = -1, cName = -1, cSpec = -1, cUnit = -1, cTheory = -1, cCaliber = -1, cWeight = -1;
      for (let r = 0; r < Math.min(mat.length, 15); r++) {
        const row = mat[r] || [];
        let tc = -1, tn = -1, ts = -1, tu = -1, tth = -1, tcal = -1, twPrio = -1, twFallback = -1;
        row.forEach((cell, ci) => {
          const s = kText(cell);
          if (!s) return;
          if (tc < 0 && /(物料编码|物资编码|存货编码|编码|代码)/.test(s)) tc = ci;
          else if (tn < 0 && /(物资名称|物料名称|存货名称|品名|名称)/.test(s)) tn = ci;
          else if (ts < 0 && /(长描述|规格|型号)/.test(s)) ts = ci;
          else if (tcal < 0 && /(计算口径|口径)/.test(s)) tcal = ci;
          else if (/(单根数量|计算重量|每根重|单根重|单重|实际重)/.test(s)) twPrio = ci;
          else if (/(理论重)/.test(s)) { tth = ci; if (twFallback < 0) twFallback = ci; }
          else if (/(单位重量|重量|berat|kg|千克)/i.test(s) && twFallback < 0) twFallback = ci;
          else if (tu < 0 && /(主单位|计量单位|单位)/.test(s)) tu = ci;
        });
        const tw = twPrio >= 0 ? twPrio : twFallback;
        if (tc >= 0 && tw >= 0) { hRow = r; cCode = tc; cName = tn; cSpec = ts; cUnit = tu; cTheory = tth; cCaliber = tcal; cWeight = tw; break; }
      }
      if (hRow < 0) {
        headerlessCandidates.push({ sName, mat });
        continue;
      }
      let sheetImported = 0;
      for (let r = hRow + 1; r < mat.length; r++) {
        const row = mat[r] || [];
        const code = cCode >= 0 ? normalizeMaterialCode(row[cCode]) : "";
        if (!code || !/^0?\d{7,13}$/.test(code)) continue;
        const specRaw = cSpec >= 0 ? kText(row[cSpec]) : "";
        let name = cName >= 0 ? kText(row[cName]) : "";
        if (specRaw) name = mergeNameAndSpec(name, specRaw);
        const mainUnit = cUnit >= 0 ? kText(row[cUnit]) : "";
        const caliber = cCaliber >= 0 ? kText(row[cCaliber]) : "";
        const theoryW = cTheory >= 0 ? parseQtyValue(row[cTheory]) : null;
        const parsedW = parseSteelWeightCell(cWeight >= 0 ? row[cWeight] : "", specRaw, mainUnit);
        let weight = parsedW.unitWeight;
        let barLen = parsedW.barLen > 0 ? parsedW.barLen : 6;
        // 若为 kg/m 口径且同时有理论重量(kg/m)与计算重量(kg/根)，反推单根米数（通常为 6m）
        if (/\/m/i.test(caliber) && weight > 0 && theoryW > 0) {
          const ratio = weight / theoryW;
          if (ratio >= 1 && ratio <= 24) barLen = Math.round(ratio * 100) / 100;
        }
        if ((weight !== null && weight > 0) || (mainUnit && /^(米|m|mtr)/i.test(mainUnit))) {
          if (upsertSteelWeightMemory(code, name, weight || 0, mainUnit, barLen)) {
            imported++;
            sheetImported++;
          }
        }
      }
      if (sheetImported > 0) importedSheets++;
    }

    // 仅当整个工作簿没有任何带标准表头的分表时，才启用无表头兜底解析（防 Sheet1/Sheet4 草稿表污染单重库）
    if (importedSheets === 0 && headerlessCandidates.length) {
      for (const { sName, mat } of headerlessCandidates) {
        let sheetImported = 0;
        for (let r = 0; r < mat.length; r++) {
          const row = mat[r] || [];
          const ci = row.findIndex(x => /^0?\d{7,13}$/.test(kText(x).replace(/^'/, "")));
          if (ci < 0) continue;
          const code = normalizeMaterialCode(kText(row[ci]).replace(/^'/, ""));
          let weight = null;
          let barLen = 6;
          for (let k = row.length - 1; k > ci; k--) {
            const pw = parseSteelWeightCell(row[k], "", "");
            if (pw.unitWeight !== null && pw.unitWeight > 0) {
              weight = pw.unitWeight;
              if (pw.barLen > 0) barLen = pw.barLen;
              break;
            }
          }
          const name = row[ci + 1] ? kText(row[ci + 1]) : "";
          if (code && weight !== null && weight > 0) {
            if (upsertSteelWeightMemory(code, name, weight, "", barLen)) {
              imported++;
              sheetImported++;
            }
          }
        }
        if (sheetImported > 0) importedSheets++;
      }
    } else if (headerlessCandidates.length) {
      headerlessCandidates.forEach(h => skippedSheets.push(h.sName));
    }

    await persistSteelWeights();
    // 顺带把当前换算表里空单重的行自动补齐单重与默认单位
    steelCalcRows.forEach(r => {
      const d = hjfSteelWeightMap.get(normalizeMaterialCode(r.code));
      if (d) {
        if (d.unitWeight > 0 && !(parseFloat(r.unitWeight) > 0)) r.unitWeight = d.unitWeight;
        if (d.barLen > 0) r.barLen = d.barLen;
        r.outUnit = inferSteelOutUnit(d.mainUnit, r.origUnit);
      }
    });
    renderSteelCalcTable();
    const skipTip = skippedSheets.length ? `（已跳过 ${skippedSheets.join("/")}）` : "";
    showToast(`✅ 已从 ${importedSheets} 个分表一次导入 ${imported} 条钢材单重${skipTip}，当前单重库共 ${hjfSteelWeightMap.size} 条`);
  } catch (err) {
    console.error(err);
    showToast("导入钢材单重表失败：" + err.message);
  } finally {
    if (evt?.target) evt.target.value = "";
  }
}
window.importSteelWeightExcel = importSteelWeightExcel;

function ensureSteelDictModalDom() {
  if (document.getElementById("steelDictModal")) return;
  const wrap = document.createElement("div");
  wrap.id = "steelDictModal";
  wrap.className = "hidden fixed inset-0 z-50 bg-slate-900/60 flex items-center justify-center p-4";
  wrap.innerHTML = `
    <div class="bg-white rounded-2xl shadow-2xl w-full max-w-4xl max-h-[88vh] flex flex-col overflow-hidden text-xs">
      <div class="px-5 py-3.5 bg-slate-800 text-white flex items-center justify-between">
        <h3 class="font-bold text-sm">⚙️ 钢材单重库</h3>
        <button onclick="closeSteelDictModal()" class="px-2.5 py-1 bg-white/20 hover:bg-white/30 rounded-lg font-bold">✕ 关闭</button>
      </div>
      <div class="p-4 border-b border-slate-200 bg-slate-50 space-y-2.5">
        <div class="grid grid-cols-1 sm:grid-cols-4 gap-2">
          <input id="steelAddCode" placeholder="物料编码" class="h-8 px-2.5 border border-slate-300 rounded bg-white font-mono" />
          <input id="steelAddName" placeholder="钢材名称及规格" class="h-8 px-2.5 border border-slate-300 rounded bg-white" />
          <input id="steelAddWeight" type="number" step="any" min="0" placeholder="每根重量(kg)" class="h-8 px-2.5 border border-slate-300 rounded bg-white font-mono" />
          <button onclick="addSingleSteelDictItem()" class="h-8 px-3 bg-blue-600 hover:bg-blue-700 text-white font-bold rounded">➕ 保存</button>
        </div>
        <div class="space-y-1">
          <div class="flex items-center justify-between">
            <span class="font-semibold text-slate-700">📋 批量粘贴：</span>
            <button onclick="batchPasteSteelDict()" class="h-7 px-3 bg-emerald-600 hover:bg-emerald-700 text-white font-bold rounded">批量导入</button>
          </div>
          <textarea id="steelDictBatchInput" rows="2" placeholder="05000106981&#9;角钢∠50×50×5mm&#9;22.62" class="w-full p-2 border border-slate-300 rounded bg-white font-mono text-xs"></textarea>
        </div>
        <div class="flex items-center justify-between gap-2">
          <input id="steelDictSearch" oninput="renderSteelDictModalTable()" placeholder="搜索编码或钢材名称..." class="h-8 px-2.5 border border-slate-300 rounded bg-white w-72" />
          <span id="steelDictModalStat" class="text-slate-500">共 0 条</span>
        </div>
      </div>
      <div class="overflow-auto flex-1">
        <table class="w-full text-xs border-collapse">
          <thead class="bg-slate-700 text-white sticky top-0">
            <tr>
              <th class="px-3 py-2 text-left w-36">物料编码</th>
              <th class="px-3 py-2 text-left">钢材名称及规格</th>
              <th class="px-3 py-2 text-right w-32">每根重量(kg/根)</th>
              <th class="px-3 py-2 text-center w-20">操作</th>
            </tr>
          </thead>
          <tbody id="steelDictModalTbody"></tbody>
        </table>
      </div>
    </div>
  `;
  document.body.appendChild(wrap);
}

function openSteelDictModal() {
  ensureSteelDictModalDom();
  document.getElementById("steelDictModal").classList.remove("hidden");
  renderSteelDictModalTable();
}
window.openSteelDictModal = openSteelDictModal;

function closeSteelDictModal() {
  document.getElementById("steelDictModal")?.classList.add("hidden");
}
window.closeSteelDictModal = closeSteelDictModal;

async function addSingleSteelDictItem() {
  const c = normalizeMaterialCode(document.getElementById("steelAddCode")?.value || "");
  const n = kText(document.getElementById("steelAddName")?.value || "");
  const w = parseFloat(document.getElementById("steelAddWeight")?.value || "");
  if (!c || !(w > 0)) return showToast("请填写正确的物料编码和大于 0 的每根重量(kg)");
  upsertSteelWeightMemory(c, n, w);
  await persistSteelWeights();
  document.getElementById("steelAddCode").value = "";
  document.getElementById("steelAddName").value = "";
  document.getElementById("steelAddWeight").value = "";
  renderSteelDictModalTable();
  renderSteelCalcTable();
  showToast(`✅ 已保存 ${c}（${w} kg/根）到单重库`);
}
window.addSingleSteelDictItem = addSingleSteelDictItem;

async function batchPasteSteelDict() {
  const txt = document.getElementById("steelDictBatchInput")?.value || "";
  const lines = txt.split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  let cnt = 0;
  for (const line of lines) {
    const parts = line.includes("\t") ? line.split("\t").map(s => s.trim()) : line.split(/\s{2,}|[,，]/).map(s => s.trim());
    const ci = parts.findIndex(p => /^0?\d{7,13}$/.test(p.replace(/^'/, "")));
    if (ci < 0) continue;
    const code = normalizeMaterialCode(parts[ci].replace(/^'/, ""));
    let weight = null, name = "";
    for (let k = parts.length - 1; k > ci; k--) {
      const pv = parseQtyValue(parts[k]);
      if (pv !== null && pv > 0) { weight = pv; name = parts.slice(ci + 1, k).join(" ").trim(); break; }
    }
    if (code && weight > 0 && upsertSteelWeightMemory(code, name, weight)) cnt++;
  }
  if (!cnt) return showToast("未识别到有效行（每行需包含物料编码和每根重量）");
  await persistSteelWeights();
  document.getElementById("steelDictBatchInput").value = "";
  renderSteelDictModalTable();
  renderSteelCalcTable();
  showToast(`✅ 批量导入 ${cnt} 条钢材单重记录`);
}
window.batchPasteSteelDict = batchPasteSteelDict;

async function deleteSteelDictItem(code) {
  hjfSteelWeights = hjfSteelWeights.filter(x => normalizeMaterialCode(x.code) !== normalizeMaterialCode(code));
  await persistSteelWeights();
  renderSteelDictModalTable();
}
window.deleteSteelDictItem = deleteSteelDictItem;

function renderSteelDictModalTable() {
  const tbody = document.getElementById("steelDictModalTbody");
  if (!tbody) return;
  const kw = kText(document.getElementById("steelDictSearch")?.value || "").toLowerCase();
  const rows = hjfSteelWeights.filter(it => !kw || `${it.code} ${it.name}`.toLowerCase().includes(kw));
  const stat = document.getElementById("steelDictModalStat");
  if (stat) stat.textContent = `显示 ${rows.length} / 共 ${hjfSteelWeights.length} 条`;
  if (!rows.length) {
    tbody.innerHTML = `<tr><td colspan="4" class="text-center py-8 text-slate-400">暂无单重记录，可直接在上方粘贴或导入 Excel</td></tr>`;
    return;
  }
  tbody.innerHTML = rows.slice(0, 300).map(it => `
    <tr class="border-b border-slate-100 hover:bg-slate-50">
      <td class="px-3 py-2 font-mono font-bold text-blue-700">${escapeHtml(it.code)}</td>
      <td class="px-3 py-2 text-slate-800">${escapeHtml(it.name || "-")}</td>
      <td class="px-3 py-2 text-right font-mono font-bold text-emerald-700">${formatSteelNum(it.unitWeight)} kg</td>
      <td class="px-3 py-2 text-center"><button onclick="deleteSteelDictItem('${escapeHtml(it.code)}')" class="px-2 py-0.5 bg-rose-50 hover:bg-rose-100 text-rose-700 rounded font-semibold">删除</button></td>
    </tr>
  `).join("");
}
window.renderSteelDictModalTable = renderSteelDictModalTable;

// =========================================================================
// 15. 请购审批页：极简手动新增 + 放截图(Ctrl+V/拖拽/选图) OCR 自动识别
// =========================================================================
let _ocrExtraMeta = { code: "", warehouse: "", unit: "", remark: "" };
let _tesseractLoadPromise = null;

function getHjfLocalTesseractBase() {
  if (typeof location !== "undefined" && location.origin && location.origin !== "null") {
    return `${location.origin}${location.pathname.replace(/[^/]*$/, "")}vendor/tesseract`;
  }
  return "./vendor/tesseract";
}

function loadScriptWithTimeout(src, timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    let settled = false;
    const s = document.createElement("script");
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      try { s.remove(); } catch {}
      reject(new Error(`脚本加载超时 (${Math.round(timeoutMs / 1000)}s): ${src}`));
    }, timeoutMs);
    s.src = src;
    s.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve();
    };
    s.onerror = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try { s.remove(); } catch {}
      reject(new Error(`脚本加载失败: ${src}`));
    };
    document.head.appendChild(s);
  });
}

function ensureTesseractLoaded() {
  if (window.Tesseract) return Promise.resolve(window.Tesseract);
  if (_tesseractLoadPromise) return _tesseractLoadPromise;
  const localBase = getHjfLocalTesseractBase();
  const sources = [
    `${localBase}/tesseract.min.js`,
    "https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js"
  ];
  _tesseractLoadPromise = (async () => {
    let lastErr = null;
    for (const src of sources) {
      try {
        await loadScriptWithTimeout(src, 10000);
        if (window.Tesseract) return window.Tesseract;
      } catch (err) {
        lastErr = err;
      }
    }
    _tesseractLoadPromise = null;
    throw new Error(lastErr ? `OCR 引擎加载失败（${lastErr.message}）` : "Tesseract 未就绪");
  })();
  return _tesseractLoadPromise;
}

async function recognizeHjfWithTimeout(Tesseract, canvas, lang = "chi_sim+eng", opts = {}) {
  const timeoutMs = Number(opts.timeoutMs) || (lang.includes("chi_sim") ? 28000 : 18000);
  const onProgress = typeof opts.onProgress === "function" ? opts.onProgress : null;
  const localBase = getHjfLocalTesseractBase();
  const logger = m => {
    if (!onProgress || !m) return;
    const pct = typeof m.progress === "number" ? Math.round(m.progress * 100) : "";
    if (m.status === "loading tesseract core") onProgress(`加载 OCR 内核 ${pct}%...`);
    else if (m.status === "loading language traineddata") onProgress(lang.includes("chi_sim") ? `下载中文识别模型 ${pct}%...` : `加载识别模型 ${pct}%...`);
    else if (m.status === "initializing api") onProgress(`初始化识别引擎 ${pct}%...`);
    else if (m.status === "recognizing text") onProgress(`正在识别文字 ${pct}%...`);
  };

  let timer = null;
  let worker = null;
  let timedOut = false;

  const task = (async () => {
    if (Tesseract && typeof Tesseract.createWorker === "function") {
      const workerOpts = {
        workerPath: `${localBase}/worker.min.js`,
        corePath: localBase,
        workerBlobURL: true,
        logger,
        cacheMethod: lang.includes("chi_sim") ? "write" : "none",
        errorHandler: err => { if (onProgress) onProgress(`OCR 异常: ${err?.message || err}`); }
      };
      if (lang === "eng") {
        workerOpts.langPath = localBase;
        workerOpts.gzip = true;
      }
      worker = await Tesseract.createWorker(lang, 1, workerOpts);
      if (timedOut) { try { await worker.terminate(); } catch {} return null; }
      const res = await worker.recognize(canvas);
      try { await worker.terminate(); } catch {}
      worker = null;
      return res;
    }
    return await Tesseract.recognize(canvas, lang, { logger });
  })();

  const timeoutP = new Promise((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      if (worker && typeof worker.terminate === "function") {
        try { worker.terminate(); } catch {}
      }
      reject(new Error(`本地 OCR 识别超时（>${Math.round(timeoutMs / 1000)}s${lang.includes("chi_sim") ? "，中文模型下载过慢或网络受限" : ""}）`));
    }, timeoutMs);
  });

  try {
    return await Promise.race([task, timeoutP]);
  } finally {
    if (timer) clearTimeout(timer);
    if (worker && typeof worker.terminate === "function") {
      try { worker.terminate(); } catch {}
    }
  }
}

/**
 * 针对用友 NC ERP 固定模板截图的图像预处理：
 * 1) 放大 2.5 倍（彻底解决 12px 小字识别乱码）
 * 2) 去除灰色输入框边框与淡色表头背景，将深色汉字与蓝色编码统一增强为纯黑字+纯白底
 */
function preprocessErpCanvas(img, crop = null, scale = 2.5) {
  const sx = crop ? Math.floor(img.width * crop.x) : 0;
  const sy = crop ? Math.floor(img.height * crop.y) : 0;
  const sw = crop ? Math.max(1, Math.floor(img.width * crop.w)) : img.width;
  const sh = crop ? Math.max(1, Math.floor(img.height * crop.h)) : img.height;

  const canvas = document.createElement("canvas");
  canvas.width = Math.round(sw * scale);
  canvas.height = Math.round(sh * scale);
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, canvas.width, canvas.height);

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;
  for (let i = 0; i < d.length; i += 4) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    // 蓝色链接（如物料编码 05000132967）的 R 通道很低、B 通道较高，优先保留为深黑
    const isBlueLink = (b - r > 45 && b > 100);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    // ERP 灰色边框/浅灰表头亮度约 190~245，直接洗白；文字像素加深为纯黑
    const v = (isBlueLink || lum < 172) ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function loadImageFromFile(file) {
  return new Promise((resolve, reject) => {
    const url = URL.createObjectURL(file);
    const img = new Image();
    img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
    img.onerror = e => { URL.revokeObjectURL(url); reject(new Error("图片读取失败")); };
    img.src = url;
  });
}

/** 通过已识别的 10/11 位物料编码，从现存量库/工作台/历史底表中反查 100% 精确无截断的物资名称与规格 */
function lookupExactMaterialByCode(code) {
  const c = normalizeMaterialCode(code || "");
  if (!c) return null;
  const st = hjfStockMap?.get(c);
  if (st && (st.name || st.spec)) {
    return {
      name: mergeNameAndSpec(st.name || "", st.spec || ""),
      warehouse: st.warehouses || "",
      unit: st.unit || ""
    };
  }
  const inWork = (workRows || []).find(r => r && !r._isBlank && normalizeMaterialCode(r.code) === c);
  if (inWork) return { name: inWork.name || "", warehouse: inWork.warehouse || "", unit: inWork.unit || "" };
  const inMaster = (masterRecords || []).find(r => r && !r._isBlank && normalizeMaterialCode(r.code) === c);
  if (inMaster) return { name: inMaster.name || "", warehouse: inMaster.warehouse || "", unit: inMaster.unit || "" };
  const inSteel = hjfSteelWeightMap?.get(c);
  if (inSteel && inSteel.name) return { name: inSteel.name, warehouse: "", unit: inSteel.mainUnit || "" };
  return null;
}

function parseProcurementOcrText(headerLeftText, headerRightText, tableText) {
  const leftLines = String(headerLeftText || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const rightLines = String(headerRightText || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const tblLines = String(tableText || "").split(/\r?\n/).map(l => l.trim()).filter(Boolean);
  const leftCompact = leftLines.join("\n");
  const allFull = [...leftLines, ...rightLines, ...tblLines].join(" ");

  // 1. 仓库（左表头固定位置：仓库 -> 综合仓 / 配件仓 / 通用仓 / 辅料仓）
  let warehouse = "";
  const whMatch = leftCompact.replace(/\s+/g, "").match(/(配件仓|综合仓|通用仓|辅料仓|五金仓|备件仓)/)
    || allFull.replace(/\s+/g, "").match(/(配件仓|综合仓|通用仓|辅料仓|五金仓|备件仓)/);
  if (whMatch) warehouse = whMatch[1];

  // 2. 领用部门（左表头固定位置：业务归属部门 / 部门 右侧文字，严格过滤表单标签噪声）
  let dept = "";
  const isFormLabelJunk = s => /(出入库|业务归属|实际领用|合同分类|单据号|单据日期|领料员|承包商|总数量)/.test(s);
  for (const l of leftLines) {
    const cp = l.replace(/\s+/g, "");
    const m = cp.match(/(?:业务归属部门|归属部门|领用部门|领料部门|部门)[:：]?([\u4e00-\u9fa5A-Za-z0-9#\-]{2,18})/);
    if (m && m[1] && !isFormLabelJunk(m[1]) && !/^(分类|仓库|部门)$/.test(m[1])) {
      dept = m[1];
      break;
    }
  }
  // 备注（右表头固定位置：备注 右侧文字）
  let remark = "";
  for (const l of rightLines) {
    const m = l.match(/备\s*注\s*[:：]?\s*(.+)$/);
    if (m && m[1].trim().length >= 2) { remark = m[1].trim(); break; }
  }
  // 若左表头行内没直接抓到，优先用 DEPT_MAPS 匹配左表头（如 机修车间公共）或备注英文前缀/领料人（如 FABRIKASI / 席国梁 / WORKSHOP / POWERPLANT）
  const leftCleaned = leftCompact.replace(/\s+/g, "").replace(/(合同分类|出入库类型|业务归属部门领料员|业务归属部门|归属部门|实际领用部门|实际领用人|总数量|承包商|综合仓|配件仓|通用仓|辅料仓|仓库)/g, " ");
  if (!dept && typeof DEPT_MAPS !== "undefined") {
    const probe = (leftCleaned + " " + remark + " " + rightLines.join(" ")).toUpperCase();
    for (const cfg of DEPT_MAPS) {
      if (cfg.std && leftCleaned.includes(cfg.std)) { dept = cfg.std; break; }
      if (cfg.keys) {
        const hit = cfg.keys.find(k => k.length >= 2 && k !== "仓库" && probe.includes(k.toUpperCase()));
        if (hit) { dept = cfg.std; break; }
      }
      if (cfg.prefix && cfg.prefix.length >= 3 && probe.includes(cfg.prefix.toUpperCase())) {
        dept = cfg.std; break;
      }
    }
    if (!dept) {
      for (const cfg of DEPT_MAPS) {
        if (cfg.persons && cfg.persons.some(p => p.length >= 2 && probe.includes(p.toUpperCase()))) {
          dept = cfg.std; break;
        }
      }
    }
  }
  if (!dept) {
    const fb = leftCleaned.match(/([\u4e00-\u9fa5]{2,10}(?:车间公共|车间|维修科公共|维修科|部|科|站|队|厂|诊所|食堂|码头))/);
    if (fb && !isFormLabelJunk(fb[1])) dept = fb[1];
  }

  // 3. 物料编码（底部明细行固定位置：9~12位数字，常见 05000.../07000.../09000...；避免把行号“1 10”粘到编码上）
  let code = "";
  const tblJoined = tblLines.join("\n");
  const codeMatch = tblJoined.match(/(?<!\d)(0\d{8,11})(?!\d)/)
    || tblJoined.match(/(?<!\d)(\d{10,12})(?!\d)/)
    || tblJoined.replace(/(?<=\d)\s+(?=\d)/g, "").match(/(0\d{9,10})/);
  if (codeMatch) code = codeMatch[1];

  // 4. 数量（优先左表头「总数量 / 数量」或底部明细行「1.0000 / 60.0000」小数格式）
  let qty = "";
  for (const l of leftLines) {
    const cp = l.replace(/\s+/g, "");
    const m = cp.match(/(?:总数量|数量)[:：]?(\d+(?:\.\d+)?)/);
    if (m) { qty = String(parseFloat(m[1])); break; }
  }
  if (!qty) {
    const decMatches = tblLines.join(" ").match(/\b(\d+\.\d{2,4})\b/g);
    if (decMatches && decMatches.length) {
      qty = String(parseFloat(decMatches[0]));
    }
  }

  // 5. 物资名称及规格（优先用物料编码反查现存量/底表 100% 精确无截断名称；查不到再取底部明细行文本）
  let name = "";
  let unit = "";
  const exactHit = lookupExactMaterialByCode(code);
  if (exactHit && exactHit.name) {
    name = exactHit.name;
    if (!warehouse && exactHit.warehouse) warehouse = exactHit.warehouse;
    if (exactHit.unit) unit = exactHit.unit;
  }

  if (!name) {
    // 严格剔除 ERP 固定表头行（行号 / 物料编码 / 物料名称 / 长描述 / 应发主数量 / 对应入库单 / 实发主数量 / 现存量）
    const dataLines = tblLines.filter(l => {
      const cp = l.replace(/\s+/g, "");
      if (!cp || cp.length < 2) return false;
      if (/(行号|物料编码|物料名称|长描述|长指述|应发主数量|对应入库|实发主数|现存量|主单位|业务实际项目)/.test(cp)) return false;
      return true;
    });
    const targetLine = (code && dataLines.find(l => l.replace(/\s+/g, "").includes(code))) || dataLines[0] || "";
    if (targetLine) {
      let s = targetLine;
      if (code) {
        const idx = s.replace(/\s+/g, "").indexOf(code);
        if (idx >= 0) {
          const rx = new RegExp(code.split("").join("\\s*"));
          const mm = s.match(rx);
          if (mm) s = s.slice(mm.index + mm[0].length);
        }
      }
      s = s
        .replace(/TRHF[A-Z0-9.\s]+.*$/i, "")
        .replace(/\b\d+\.\d{2,4}\b.*$/, "")
        .replace(/^\s*10\s+/, "")
        .replace(/\s+/g, " ")
        .trim();
      if (s.length >= 2) name = s;
    }
  }

  // 6. 主单位（底部明细行末尾常见单字单位）
  if (!unit) {
    const uMatch = tblLines.join(" ").match(/\b(个|件|根|张|套|米|千克|公斤|吨|箱|卷|把|块|条|台|支)\s*$/);
    if (uMatch) unit = uMatch[1];
  }

  return { dept, code, name, qty, warehouse, unit, remark, exactHit: !!exactHit };
}

async function handleProcScreenshotFile(file) {
  if (!file || !file.type.startsWith("image/")) return showToast("请拖入或粘贴图片截图");
  const statusEl = document.getElementById("procOcrStatus");
  const thumbEl = document.getElementById("procOcrThumb");
  const url = URL.createObjectURL(file);
  if (thumbEl) { thumbEl.src = url; thumbEl.classList.remove("hidden"); }
  if (statusEl) statusEl.textContent = "⏳ 正在按 ERP 固定模板分区高清识别...";

  try {
    const [Tesseract, img] = await Promise.all([ensureTesseractLoaded(), loadImageFromFile(file)]);

    // 按固定用友 NC ERP 出库单布局精准切分为 3 个高对比度 2.5x 区域：
    // 1) 左表头（仓库 / 业务归属部门 / 总数量）：严格限制在 x=0..0.30，绝不串入中间「出入库类型」列
    // 2) 右表头（单据日期 / 备注）：x=0.60..1.0, y=0.16..0.64
    // 3) 底部明细行（物料编码 / 名称 / 长描述 / 数量）：x=0..1.0, y=0.72..1.0
    const cLeft = preprocessErpCanvas(img, { x: 0.0, y: 0.16, w: 0.30, h: 0.48 }, 2.5);
    const cRight = preprocessErpCanvas(img, { x: 0.60, y: 0.16, w: 0.40, h: 0.48 }, 2.5);
    const cTable = preprocessErpCanvas(img, { x: 0.0, y: 0.72, w: 1.0, h: 0.28 }, 2.5);

    if (statusEl) statusEl.textContent = "⏳ 识别表头部门与数量 (1/3)...";
    const rLeft = await recognizeHjfWithTimeout(Tesseract, cLeft, "chi_sim+eng", { onProgress: p => { if (statusEl) statusEl.textContent = `⏳ (1/3) ${p}`; } });
    if (statusEl) statusEl.textContent = "⏳ 识别备注信息 (2/3)...";
    const rRight = await recognizeHjfWithTimeout(Tesseract, cRight, "chi_sim+eng", { onProgress: p => { if (statusEl) statusEl.textContent = `⏳ (2/3) ${p}`; } });
    if (statusEl) statusEl.textContent = "⏳ 识别底部物料编码与规格 (3/3)...";
    const rTable = await recognizeHjfWithTimeout(Tesseract, cTable, "chi_sim+eng", { onProgress: p => { if (statusEl) statusEl.textContent = `⏳ (3/3) ${p}`; } });

    const parsed = parseProcurementOcrText(
      rLeft?.data?.text || "",
      rRight?.data?.text || "",
      rTable?.data?.text || ""
    );

    _ocrExtraMeta = {
      code: parsed.code || "",
      warehouse: parsed.warehouse || "",
      unit: parsed.unit || "",
      remark: parsed.remark || ""
    };
    const nameInp = document.getElementById("manualProcName");
    const qtyInp = document.getElementById("manualProcQty");
    const deptInp = document.getElementById("manualProcDept");
    const askInp = document.getElementById("manualProcAskDept");

    if (nameInp && parsed.name) nameInp.value = parsed.name;
    if (qtyInp && parsed.qty) qtyInp.value = parsed.qty;
    if (deptInp && parsed.dept) deptInp.value = parsed.dept;

    if (statusEl) {
      const codeTip = parsed.code ? `（编码 ${parsed.code}${parsed.exactHit ? " · 已反查精确全称" : ""}）` : "";
      statusEl.textContent = (parsed.name || parsed.dept || parsed.qty)
        ? `✅ ERP 模板识别完成${codeTip}，填好「请购部门」点添加即可`
        : "⚠️ 截图过小或裁切范围不同，请手动补充";
    }
    showToast(`✅ ERP 截图识别完成！${parsed.exactHit ? "已按编码精准补全完整规格，" : ""}请填「请购部门」点添加`);
    setTimeout(() => askInp?.focus(), 50);
  } catch (err) {
    console.error(err);
    if (statusEl) statusEl.textContent = "❌ 识别失败，可直接手动填写";
    showToast("截图识别失败：" + err.message);
  }
}

function handleProcScreenshotInput(evt) {
  const f = evt?.target?.files?.[0];
  if (f) handleProcScreenshotFile(f);
  if (evt?.target) evt.target.value = "";
}
window.handleProcScreenshotInput = handleProcScreenshotInput;

function handleProcScreenshotDrop(evt) {
  const f = evt?.dataTransfer?.files?.[0];
  if (f) handleProcScreenshotFile(f);
}
window.handleProcScreenshotDrop = handleProcScreenshotDrop;

function isEditablePasteTarget(el) {
  if (!el) return false;
  const tag = (el.tagName || "").toLowerCase();
  if (tag === "input" || tag === "textarea" || tag === "select") return true;
  if (el.isContentEditable) return true;
  if (typeof el.closest === "function" && el.closest('input,textarea,select,[contenteditable="true"],[contenteditable=""]')) return true;
  return false;
}

function extractPureClipboardImages(e) {
  if (!e || e.defaultPrevented) return [];
  if (isEditablePasteTarget(e.target) || isEditablePasteTarget(document.activeElement)) return [];
  const cd = e.clipboardData;
  if (!cd) return [];
  if (String(cd.getData("text/plain") || "").trim()) return [];
  if (String(cd.getData("text/rtf") || "").trim()) return [];
  const html = String(cd.getData("text/html") || "").trim();
  if (html) {
    const hasTable = /<\s*(?:table|tr|td|th)\b/i.test(html);
    const textOnly = html
      .replace(/<!--[\s\S]*?-->/g, " ")
      .replace(/<style[\s\S]*?<\/style>/gi, " ")
      .replace(/<script[\s\S]*?<\/script>/gi, " ")
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;/gi, " ")
      .trim();
    if (hasTable || textOnly) return [];
  }
  const items = cd.items || [];
  const imgs = [];
  for (const it of items) {
    if (it.kind === "file" && it.type && it.type.startsWith("image/")) {
      const f = it.getAsFile();
      if (f && f.size > 0) imgs.push(f);
    }
  }
  return imgs;
}

// 在第 3 页按 Ctrl+V 直接粘贴纯图片截图自动识别（焦点在输入框或带文本/表格时绝不误拦截）
document.addEventListener("paste", e => {
  const pageProc = document.getElementById("pageProc");
  if (!pageProc || pageProc.classList.contains("hidden")) return;
  const imgs = extractPureClipboardImages(e);
  if (imgs.length) {
    e.preventDefault();
    handleProcScreenshotFile(imgs[0]);
  }
});

async function addManualProcItem() {
  const name = kText(document.getElementById("manualProcName")?.value || "");
  const qty = kText(document.getElementById("manualProcQty")?.value || "");
  const dept = kText(document.getElementById("manualProcDept")?.value || "");
  const procDept = kText(document.getElementById("manualProcAskDept")?.value || "");
  const status = document.getElementById("manualProcType")?.value === "unopened" ? "unopened" : "pending";

  if (!name) return showToast("请先填写「物资名称」（或直接粘贴截图自动识别）");

  const bizDate = document.getElementById("dateInput")?.value || getLocalTodayDateStr();
  const nowStr = new Date().toLocaleString("zh-CN", { hour12: false });
  const rowObj = {
    _id: `manual_proc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
    date: bizDate,
    dept: dept || "未填车间",
    person: "",
    warehouse: _ocrExtraMeta.warehouse || "综合仓",
    code: _ocrExtraMeta.code || "",
    name,
    qty: qty || "",
    unit: _ocrExtraMeta.unit || "",
    project: "HF999999999NT9999",
    line: "镍铁冶炼共用",
    usage: "其他综合物资",
    subject: "510107",
    remark: _ocrExtraMeta.remark || "",
    pickup: "",
    special: ""
  };

  const sig = makeProcSignature(rowObj);
  procApprovals.unshift({
    id: "proc_" + Date.now() + "_" + Math.random().toString(36).slice(2, 7),
    sig,
    procDept: procDept || (status === "unopened" ? "未开单（之后开）" : ""),
    status,
    resolvedDate: "",
    preApproved: false,
    createdAt: nowStr,
    updatedAt: nowStr,
    updatedTs: Date.now(),
    row: rowObj
  });

  // 清空本次物资名/数量与截图临时缓存，保留领用车间和请购部门方便连录
  document.getElementById("manualProcName").value = "";
  document.getElementById("manualProcQty").value = "";
  _ocrExtraMeta = { code: "", warehouse: "", unit: "", remark: "" };
  const statusEl = document.getElementById("procOcrStatus");
  if (statusEl) statusEl.textContent = "";
  const thumbEl = document.getElementById("procOcrThumb");
  if (thumbEl) thumbEl.classList.add("hidden");

  if (procFilterStatus !== "all" && procFilterStatus !== status) {
    procFilterStatus = status;
  }
  await persistProcApprovals();
  showToast(`✅ 已添加「${name}」至「${status === "unopened" ? "📌 未开单" : "⏳ 待同意"}」${procDept ? `【${procDept}】` : ""}`);
  document.getElementById("manualProcName")?.focus();
}
window.addManualProcItem = addManualProcItem;

function getProcResolvedDateDisplay(p) {
  if (!p) return "";
  const raw = String(p.resolvedDate || "").trim();
  if (/^\d{4}-\d{2}-\d{2}$/.test(raw)) return raw;
  if (p.status === "approved" || p.status === "rejected") {
    const m = String(p.updatedAt || "").trim().match(/^(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
    if (m) return `${m[1]}-${String(m[2]).padStart(2, "0")}-${String(m[3]).padStart(2, "0")}`;
  }
  return "";
}
window.getProcResolvedDateDisplay = getProcResolvedDateDisplay;

async function updateProcResolvedDate(id, rawDate) {
  const item = procApprovals.find(p => p.id === id);
  if (!item) return;
  const val = kText(rawDate || "");
  if (val && !/^\d{4}-\d{2}-\d{2}$/.test(val)) {
    return showToast("日期格式须为 YYYY-MM-DD");
  }
  item.resolvedDate = val;
  item.updatedAt = new Date().toLocaleString("zh-CN", { hour12: false });
  item.updatedTs = Date.now();
  if (item.status === "approved" && item.row && Array.isArray(masterRecords)) {
    const r = item.row;
    const hit = masterRecords.find(m => m && (m._id && r._id ? m._id === r._id : (m.date === r.date && m.dept === r.dept && String(m.code || "").trim() === String(r.code || "").trim() && String(m.qty || "").trim() === String(r.qty || "").trim())));
    if (hit) {
      hit._intakeDate = val || getLocalTodayDateStr();
      if (typeof persistAllState === "function") persistAllState(true);
    }
  }
  await persistProcApprovals();
  showToast(val ? `✅ 已更新同意日期：${val}` : "已清空同意日期");
}
window.updateProcResolvedDate = updateProcResolvedDate;

// =========================================================================
// 16. 全页任意位置拖入领料单自动识别 & 一键核算（无需回滚到顶部）
// =========================================================================
let _hjfDragDepth = 0;
let _quickPickAutoAudit = false;

function ensurePageDropOverlayDom() {
  if (document.getElementById("hjfPageDropOverlay")) return;
  const ov = document.createElement("div");
  ov.id = "hjfPageDropOverlay";
  ov.className = "hidden fixed inset-0 z-[60] bg-blue-900/45 backdrop-blur-[2px] flex items-center justify-center p-6 pointer-events-none";
  ov.innerHTML = `
    <div class="bg-white/95 border-4 border-dashed border-blue-500 rounded-2xl px-10 py-8 text-center shadow-2xl max-w-lg">
      <div class="text-4xl mb-2">📥</div>
      <div class="text-lg font-extrabold text-blue-900">松开鼠标，立即自动载入并一键核算</div>
      <div class="text-xs text-slate-600 mt-1">松开导入</div>
    </div>
  `;
  document.body.appendChild(ov);
}

function triggerQuickPickAndAudit() {
  const inp = document.getElementById("fileInput");
  if (!inp) return;
  _quickPickAutoAudit = true;
  inp.value = "";
  inp.click();
}
window.triggerQuickPickAndAudit = triggerQuickPickAndAudit;

async function handlePageDroppedExcelFiles(files) {
  const excelFiles = Array.from(files || []).filter(f => /\.(xlsx|xls|xlsm|csv)$/i.test(f.name));
  if (!excelFiles.length) return false;
  // 若拖入的是「不在帐物资总现存量」表，自动识别并直接导入不在帐总现存量底表
  const declFiles = [];
  for (const f of excelFiles) {
    let isOffStock = /不在[帐账].*(现存|库存|总表)|(现存|库存).*不在[帐账]/i.test(f.name || "");
    if (!isOffStock) {
      try {
        const wb = await readWorkbookSafe(f, { cellDates: false });
        const ws0 = wb.Sheets[wb.SheetNames[0]];
        const mat0 = ws0 ? XLSX.utils.sheet_to_json(ws0, { header: 1, defval: "", raw: false }) : [];
        if (typeof isOffStockWorkbookMatrix === "function" && isOffStockWorkbookMatrix(mat0)) isOffStock = true;
      } catch (_) {}
    }
    if (isOffStock && typeof handleOffStockUpload === "function") {
      await handleOffStockUpload(f);
    } else {
      declFiles.push(f);
    }
  }
  if (!declFiles.length) return true;
  // 同步回填至顶部 <input type="file" id="fileInput">，让文件名正常显示而非“未选择文件”
  try {
    const fi = document.getElementById("fileInput");
    if (fi && typeof DataTransfer !== "undefined") {
      const dt = new DataTransfer();
      declFiles.forEach(f => dt.items.add(f));
      fi.files = dt.files;
    }
  } catch (_) {}
  switchPage("work");
  showToast(`📥 正在自动载入并核算 ${declFiles.length} 份领料单（${declFiles.map(f => f.name).join("、")}）...`);
  await handleMainFileChange({ target: { files: declFiles } });
  // 载入完成后立即自动执行一键核算
  if (wbBatchCache && wbBatchCache.length > 0) {
    runAudit();
  }
  return true;
}

window.addEventListener("DOMContentLoaded", () => {
  ensurePageDropOverlayDom();

  function isAnyHjfModalOpen() {
    return Array.from(document.querySelectorAll('.fixed.inset-0')).some(el => {
      if (el.id === 'hjfPageDropOverlay') return false;
      return !el.classList.contains('hidden') && el.style.display !== 'none';
    });
  }
  function isNativeFileInputTarget(target) {
    return Boolean(target && target.tagName === 'INPUT' && target.type === 'file');
  }

  document.addEventListener("dragenter", e => {
    if (isAnyHjfModalOpen()) return;
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
    e.preventDefault();
    _hjfDragDepth++;
    document.getElementById("hjfPageDropOverlay")?.classList.remove("hidden");
  });

  document.addEventListener("dragover", e => {
    if (isAnyHjfModalOpen()) {
      if (isNativeFileInputTarget(e.target)) return;
      e.preventDefault();
      return;
    }
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "copy";
  });

  document.addEventListener("dragleave", e => {
    if (!e.dataTransfer || !Array.from(e.dataTransfer.types || []).includes("Files")) return;
    _hjfDragDepth = Math.max(0, _hjfDragDepth - 1);
    if (_hjfDragDepth === 0) {
      document.getElementById("hjfPageDropOverlay")?.classList.add("hidden");
    }
  });

  document.addEventListener("drop", async e => {
    _hjfDragDepth = 0;
    document.getElementById("hjfPageDropOverlay")?.classList.add("hidden");
    if (isAnyHjfModalOpen()) {
      if (isNativeFileInputTarget(e.target)) return;
      e.preventDefault();
      return;
    }
    const files = Array.from(e.dataTransfer?.files || []);
    if (!files.length) return;

    // 若拖入的是图片：第 3 页请购审批走请购 OCR，第 1/2 页出库核算打开「可填空截图任务弹窗」
    const imgFiles = files.filter(f => (f.type && f.type.startsWith("image/")) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name || ""));
    const pageProc = document.getElementById("pageProc");
    if (imgFiles.length) {
      e.preventDefault();
      if (pageProc && !pageProc.classList.contains("hidden")) {
        handleProcScreenshotFile(imgFiles[0]);
      } else {
        openHjfScreenshotTaskModal(imgFiles);
      }
      return;
    }

    // 否则凡是 Excel 领料单，在任意滚动位置松手即自动载入并一键核算
    const excelFiles = files.filter(f => /\.(xlsx|xls|xlsm|csv)$/i.test(f.name));
    if (excelFiles.length) {
      e.preventDefault();
      await handlePageDroppedExcelFiles(excelFiles);
    }
  });

  // 在第 1/2 页直接按 Ctrl+V 粘贴纯图片截图时，自动弹出可填空任务窗口并开始识别（Excel单元格/文本复制绝不误触）
  document.addEventListener("paste", e => {
    if (document.getElementById("hjfShotTaskModal")) return;
    const pageProc = document.getElementById("pageProc");
    if (pageProc && !pageProc.classList.contains("hidden")) return;
    const imgs = extractPureClipboardImages(e);
    if (imgs.length) {
      e.preventDefault();
      openHjfScreenshotTaskModal(imgs);
    }
  });
});

// =========================================================================
// 16. HJF 物资截图 / 物料管制卡识别 → 可填空任务弹窗 → 一键自动生成 14 列核算表
// =========================================================================
function bradleyPreprocessHjfCanvas(img, crop = null, targetWidth = 1500) {
  const sx = crop ? Math.floor(img.width * crop.x) : 0;
  const sy = crop ? Math.floor(img.height * crop.y) : 0;
  const sw0 = crop ? Math.max(1, Math.floor(img.width * crop.w)) : img.width;
  const sh0 = crop ? Math.max(1, Math.floor(img.height * crop.h)) : img.height;
  const scale = Math.min(3.0, Math.max(1.2, targetWidth / Math.max(sw0, 260)));
  const sw = Math.min(2200, Math.max(1, Math.round(sw0 * scale)));
  const sh = Math.min(2200, Math.max(1, Math.round(sh0 * scale)));
  const pad = 24;

  const canvas = document.createElement("canvas");
  canvas.width = sw + pad * 2;
  canvas.height = sh + pad * 2;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, sx, sy, sw0, sh0, pad, pad, sw, sh);

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;
  const w = canvas.width, h = canvas.height;
  const gray = new Uint8Array(w * h);
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    gray[p] = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0;
  }

  const integral = new Uint32Array((w + 1) * (h + 1));
  for (let y = 0; y < h; y++) {
    let rowSum = 0;
    const gOff = y * w, iOff = (y + 1) * (w + 1), prevOff = y * (w + 1);
    for (let x = 0; x < w; x++) {
      rowSum += gray[gOff + x];
      integral[iOff + x + 1] = integral[prevOff + x + 1] + rowSum;
    }
  }

  const halfWin = Math.max(12, Math.min(32, Math.floor(Math.min(w, h) / 24)));
  const factor = 0.86;
  for (let y = 0; y < h; y++) {
    const y1 = Math.max(0, y - halfWin), y2 = Math.min(h - 1, y + halfWin);
    const r1 = y1 * (w + 1), r2 = (y2 + 1) * (w + 1);
    for (let x = 0; x < w; x++) {
      const x1 = Math.max(0, x - halfWin), x2 = Math.min(w - 1, x + halfWin);
      const area = (x2 - x1 + 1) * (y2 - y1 + 1);
      const sum = integral[r2 + x2 + 1] - integral[r1 + x2 + 1] - integral[r2 + x1] + integral[r1 + x1];
      const p = y * w + x;
      const v = ((gray[p] * area) < (sum * factor) && gray[p] < 175) ? 0 : 255;
      const di = p * 4;
      d[di] = d[di + 1] = d[di + 2] = v;
      d[di + 3] = 255;
    }
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function preprocessHjfMaterialShotCanvas(img) {
  const minHScale = (img.height && img.height < 120) ? (140 / img.height) : 1;
  const scale = Math.min(4.0, Math.max(2.0, 1600 / Math.max(img.width || 400, 320), minHScale));
  const sw = Math.min(2800, Math.max(1, Math.round(img.width * scale)));
  const sh = Math.min(2800, Math.max(1, Math.round(img.height * scale)));
  const pad = 28;
  const canvas = document.createElement("canvas");
  canvas.width = sw + pad * 2;
  canvas.height = sh + pad * 2;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, 0, 0, img.width, img.height, pad, pad, sw, sh);

  const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = imgData.data;
  const w = canvas.width, h = canvas.height;
  const bin = new Uint8Array(w * h);

  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const r = d[i], g = d[i + 1], b = d[i + 2];
    const isCyanGrid = (b > 140 && g > 120 && r < 115 && (b - r > 40));
    const isGreenTri = (g - r > 32 && g - b > 32 && g > 70);
    const isDeepBlueLink = (!isCyanGrid && b - r > 55 && r < 85 && g < 130 && b > 105);
    const lum = 0.299 * r + 0.587 * g + 0.114 * b;
    bin[p] = (!isCyanGrid && !isGreenTri && (isDeepBlueLink || lum < 136)) ? 1 : 0;
  }
  for (let y = pad; y < h - pad; y++) {
    let cnt = 0, off = y * w;
    for (let x = pad; x < w - pad; x++) cnt += bin[off + x];
    if (cnt > sw * 0.72) for (let x = pad; x < w - pad; x++) bin[off + x] = 0;
  }
  for (let x = pad; x < w - pad; x++) {
    let cnt = 0;
    for (let y = pad; y < h - pad; y++) cnt += bin[y * w + x];
    if (cnt > sh * 0.72) for (let y = pad; y < h - pad; y++) bin[y * w + x] = 0;
  }
  for (let i = 0, p = 0; i < d.length; i += 4, p++) {
    const v = bin[p] ? 0 : 255;
    d[i] = d[i + 1] = d[i + 2] = v;
    d[i + 3] = 255;
  }
  ctx.putImageData(imgData, 0, 0);
  return canvas;
}

function matchHjfDeptFromText(txt) {
  const probe = String(txt || "").toUpperCase();
  if (!probe || typeof DEPT_MAPS === "undefined") return "";
  for (const cfg of DEPT_MAPS) {
    if (cfg.std && txt.includes(cfg.std)) return cfg.std;
    if (cfg.keys && cfg.keys.some(k => k.length >= 2 && k !== "仓库" && probe.includes(k.toUpperCase()))) return cfg.std;
    if (cfg.prefix && cfg.prefix.length >= 3 && probe.includes(cfg.prefix.toUpperCase())) return cfg.std;
  }
  for (const cfg of DEPT_MAPS) {
    if (cfg.persons && cfg.persons.some(p => p.length >= 2 && probe.includes(p.toUpperCase()))) return cfg.std;
  }
  return "";
}

function formatHjfStockRichHit(code, st, fuzzyTag = "") {
  const qtyVal = st.baseQty != null ? st.baseQty : (st.qty != null ? st.qty : "");
  return {
    code,
    name: st.name || "",
    spec: st.spec || (hjfSpecMap?.get(code) || ""),
    unit: st.unit || "",
    warehouse: st.warehouses || "",
    hint: `${fuzzyTag ? "✨ 纠偏命中" : "✅ HJF在账"} ${qtyVal}${st.warehouses ? ` · ${st.warehouses}` : ""}`.trim()
  };
}

function lookupHjfStockRichByCode(rawCode) {
  const c = normalizeMaterialCode(rawCode || "");
  if (!c) return null;
  const st = hjfStockMap?.get(c);
  if (st) return formatHjfStockRichHit(c, st);
  // 手写编码 1 位容错纠偏（同长度 + 同前 2 位，仅差 1 位时自动精准纠偏）
  if (c.length >= 7 && hjfStockMap && hjfStockMap.size) {
    let bestCode = "", bestSt = null, matchCnt = 0;
    for (const [k, v] of hjfStockMap.entries()) {
      if (k.length !== c.length || k.slice(0, 2) !== c.slice(0, 2)) continue;
      let diff = 0;
      for (let i = 2; i < c.length; i++) {
        if (k[i] !== c[i] && ++diff > 1) break;
      }
      if (diff === 1) {
        bestCode = k; bestSt = v;
        if (++matchCnt > 1) break;
      }
    }
    if (matchCnt === 1 && bestCode && bestSt) return formatHjfStockRichHit(bestCode, bestSt, "fuzzy");
  }
  const ex = lookupExactMaterialByCode(c);
  if (ex) {
    return {
      code: c,
      name: ex.name || "",
      spec: "",
      unit: ex.unit || "",
      warehouse: ex.warehouse || "",
      hint: `✅ 历史底表命中${ex.warehouse ? ` · ${ex.warehouse}` : ""}`
    };
  }
  return null;
}

function searchHjfStockByName(nameQuery) {
  const q = String(nameQuery || "").trim().toLowerCase();
  if (!q || q.length < 2 || !Array.isArray(hjfStockBase) || !hjfStockBase.length) return [];
  const tokens = q.split(/\s+/).filter(t => t.length >= 2);
  if (!tokens.length) return [];
  const out = [];
  for (let i = 0; i < hjfStockBase.length; i++) {
    const b = hjfStockBase[i];
    const hay = `${b.name || ""} ${b.spec || ""}`.toLowerCase();
    if (tokens.some(t => hay.includes(t))) {
      out.push(formatHjfStockRichHit(b.code, b));
      if (out.length >= 5) break;
    }
  }
  return out;
}

function extractHjfCodesFromText(text) {
  const cleaned = String(text || "").replace(/[｜│┃]/g, " ");
  const cands = [];
  const push = s => { if (s && !cands.includes(s)) cands.push(s); };
  const strict = cleaned.match(/\b(?:1001P\d{2,}|100P\d{2,}|0\d{6,11}|[1-9]\d{6,11})\b/gi) || [];
  strict.forEach(m => push(m.toUpperCase()));
  for (const line of cleaned.split(/\r?\n/)) {
    const compact = line.replace(/(?<=[0-9OoDdQqIil|SsBbZz])\s+(?=[0-9OoDdQqIil|SsBbZz])/g, "");
    const tokens = compact.match(/[0-9OoDdQqIil|SsBbZzP]{7,13}/g) || [];
    for (const tok of tokens) {
      const digitCount = (tok.match(/\d/g) || []).length;
      if (digitCount < 5) continue;
      const fixed = tok.replace(/[OoDdQq]/g, "0").replace(/[Iil|]/g, "1").replace(/[Zz]/g, "2").replace(/[Ss]/g, "5").replace(/[Bb]/g, "8").replace(/[^0-9]/g, "");
      if (fixed.length >= 7 && fixed.length <= 12 && !/^202\d{5}$/.test(fixed)) push(fixed);
    }
  }
  return cands;
}

function isHjfControlCardText(text) {
  const s = String(text || "");
  let score = 0;
  if (/Material\s*Control\s*Card/i.test(s)) score += 3;
  if (/物[资料性].{0,2}[管艾]制卡|管制卡/.test(s)) score += 3;
  if (/Nama\s*Produk/i.test(s)) score += 2;
  if (/Kode\s*Bahan/i.test(s)) score += 2;
  if (/Lokasi\s*kargo|Spesifikasi/i.test(s)) score += 2;
  if (/入库\s*Masuk|出库\s*Keluar|结存\s*Remainder/i.test(s)) score += 2;
  if (/物资名称[\s\S]{0,60}物资编码/.test(s)) score += 2;
  return score >= 2;
}

function parseHjfControlCardFields(topText, codeBandText) {
  const lines = String(topText || "").split(/\r?\n/).map(l => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const codeCands = [...extractHjfCodesFromText(codeBandText), ...extractHjfCodesFromText(topText)];
  let code = "";
  let stockHit = null;
  for (const c of codeCands) {
    const hit = lookupHjfStockRichByCode(c);
    if (hit) { code = hit.code || c; stockHit = hit; break; }
  }
  if (!code && codeCands.length) {
    code = codeCands.find(c => c.startsWith("0") && c.length >= 8) || codeCands[0];
  }

  let name = "";
  const stripLabel = s => String(s || "")
    .replace(/^(?:物资名称|物料名称|Nama\s*Produk|Nama|Produk|名称)\s*[:：;；.]*\s*/i, "")
    .replace(/(?:货位|Lokasi\s*kargo|规格|Spesifikasi|Revisi|Tanggal|referensi).*$/i, "")
    .replace(/^[:：;；.\-\s_|]+|[:：;；.\-\s_|]+$/g, "")
    .trim();
  for (let i = 0; i < lines.length; i++) {
    const l = lines[i];
    if (/(?:Nama\s*Produk|物资名称|物料名称)/i.test(l)) {
      const v = stripLabel(l);
      if (v && v.length >= 2 && !/^(?:货位|规格|物资编码|Kode|Bahan)$/i.test(v)) { name = v; break; }
      if (lines[i + 1] && !/(?:物资编码|Kode\s*Bahan|入库|Masuk|Tahun)/i.test(lines[i + 1])) {
        const nv = stripLabel(lines[i + 1]);
        if (nv && nv.length >= 2 && !/^\d{6,}$/.test(nv)) { name = nv; break; }
      }
    }
  }

  let spec = "";
  for (const l of lines) {
    const sm = l.match(/(?:Spesifikasi|规\s*格)\s*[:：]\s*([^\n]{2,30})/i);
    if (sm && sm[1].trim() && !/^(?:货位|Lokasi|Kode|Nama)$/i.test(sm[1].trim())) { spec = sm[1].trim(); break; }
  }

  let unit = "", warehouse = "", stockHint = "", candidates = [];
  if (stockHit) {
    if (stockHit.name) name = stockHit.name;
    if (stockHit.spec) spec = stockHit.spec;
    if (stockHit.unit) unit = stockHit.unit;
    if (stockHit.warehouse) warehouse = stockHit.warehouse;
    stockHint = stockHit.hint;
  } else if (name) {
    candidates = searchHjfStockByName(name);
    if (candidates.length === 1 && !code) {
      const only = candidates[0];
      code = only.code || "";
      name = only.name || name;
      spec = only.spec || spec;
      unit = only.unit || "";
      warehouse = only.warehouse || "";
      stockHint = only.hint || "✅ 按品名命中现存量";
      candidates = [];
    }
  }

  // 物料管制卡严格只输出 1 行：保留编码 + 物资，数量/部门/备注留空由用户自己填
  return {
    isControlCard: true,
    meta: { date: "", dept: "", person: "", warehouse: "" },
    rows: [{ code, name, spec, unit, qty: "", remark: "", dept: "", warehouse, stockHint, candidates }],
    rawText: `[物料管制卡模式]\n--- 表头识别 ---\n${topText || ""}\n--- 编码区精扫 ---\n${codeBandText || ""}`
  };
}

function isHjfOcrNoiseLine(line) {
  const s = String(line || "").trim();
  if (!s || s.length < 2) return true;
  const core = s.replace(/[\s\-_=~—–|｜.,，。:：;；!?()\[\]{}'"<>\/\\+*#]+/g, "");
  if (core.length < 2) return true;
  if (/[\u4e00-\u9fa5]{2,}/.test(core) || /\d+/.test(core)) return false;
  if (core.length <= 8) return true;
  return false;
}

function collectHjfKnownPersons() {
  const set = new Set();
  (typeof DEPT_MAPS !== "undefined" ? DEPT_MAPS : []).forEach(d => (d.persons || []).forEach(p => { if (p && p.length >= 2) set.add(p); }));
  (typeof customPersonMaps !== "undefined" ? customPersonMaps : []).forEach(c => { if (c && c.person && c.person.length >= 2) set.add(c.person); });
  return Array.from(set);
}

function resolveHjfDefaultPersonsForDept(rawDept) {
  const q = String(rawDept || "").trim();
  if (!q) return { std: "", persons: [] };
  const qUp = q.toUpperCase();
  const out = [];
  const push = p => {
    const s = String(p || "").trim();
    if (s && !out.includes(s)) out.push(s);
  };
  let matchedStd = "";
  const maps = typeof DEPT_MAPS !== "undefined" ? DEPT_MAPS : [];

  // 1. 优先精确命中标准部门名或关键词
  let cfg = maps.find(d => d.std && d.std.toUpperCase() === qUp)
    || maps.find(d => (d.keys || []).some(k => k.toUpperCase() === qUp))
    || maps.find(d => d.std && (qUp.includes(d.std.toUpperCase()) || d.std.toUpperCase().includes(qUp)))
    || maps.find(d => (d.keys || []).some(k => k.length >= 2 && k !== "仓库" && (qUp.includes(k.toUpperCase()) || k.toUpperCase().includes(qUp))))
    || maps.find(d => d.prefix && d.prefix.length >= 3 && qUp.includes(d.prefix.toUpperCase()));

  if (cfg) {
    matchedStd = cfg.std || "";
    (cfg.persons || []).forEach(push);
  }
  // 2. 合并用户自定义领料人映射（命中同部门的放前面或追加）
  const customs = typeof customPersonMaps !== "undefined" ? customPersonMaps : [];
  const customHits = [];
  for (const c of customs) {
    const cd = String(c?.dept || "").trim();
    const cp = String(c?.person || "").trim();
    if (!cd || !cp) continue;
    const cdUp = cd.toUpperCase();
    if (cdUp === qUp || (matchedStd && cdUp === matchedStd.toUpperCase()) || cdUp.includes(qUp) || qUp.includes(cdUp)) {
      if (!customHits.includes(cp)) customHits.push(cp);
    }
  }
  // 自定义领料人优先作为第 1 默认（若用户专门配置过），其次保留内置默认列表
  const merged = [];
  customHits.forEach(p => { if (!merged.includes(p)) merged.push(p); });
  out.forEach(p => { if (!merged.includes(p)) merged.push(p); });
  return { std: matchedStd || q, persons: merged };
}

function calibrateHjfShotParsed(parsed) {
  const res = {
    isControlCard: !!parsed?.isControlCard,
    engine: parsed?.engine || "local-ocr",
    model: parsed?.model || "",
    tier: parsed?.tier || "primary",
    fallbackUsed: !!parsed?.fallbackUsed,
    providerLabel: parsed?.providerLabel || "",
    elapsedMs: Number(parsed?.elapsedMs) || 0,
    fallbackNote: parsed?.fallbackNote || "",
    meta: {
      date: String(parsed?.meta?.date || "").trim(),
      dept: String(parsed?.meta?.dept || "").trim(),
      person: String(parsed?.meta?.person || "").trim(),
      warehouse: String(parsed?.meta?.warehouse || "").trim(),
      pickupFlag: String(parsed?.meta?.pickupFlag || "").trim()
    },
    rows: [],
    rawText: String(parsed?.rawText || "")
  };
  if (res.meta.dept) {
    const md = matchHjfDeptFromText(res.meta.dept);
    if (md) res.meta.dept = md;
  } else if (res.meta.person) {
    const md = matchHjfDeptFromText(res.meta.person);
    if (md) res.meta.dept = md;
  }

  const wbMem = (() => {
    try { return (typeof window !== "undefined" && (window.WB?.Memory || window.parent?.WB?.Memory)) || null; } catch { return null; }
  })();

  const rawRows = Array.isArray(parsed?.rows) ? parsed.rows : [];
  res.rows = rawRows.map(r => {
    let code = String(r.code || "").trim().toUpperCase();
    let name = String(r.name || "").trim();
    let spec = String(r.spec || "").trim();
    let unit = String(r.unit || "").trim();
    let qty = res.isControlCard ? "" : String(r.qty || "").trim();
    let remark = res.isControlCard ? "" : String(r.remark || "").trim();
    let dept = res.isControlCard ? "" : String(r.dept || "").trim();
    let person = res.isControlCard ? "" : String(r.person || "").trim();
    let warehouse = String(r.warehouse || "").trim();
    let pickupFlag = res.isControlCard ? "" : String(r.pickupFlag || "").trim();
    let stockHint = String(r.stockHint || "").trim();
    let candidates = Array.isArray(r.candidates) ? r.candidates : [];

    const _origCode = code;
    const _origName = name;
    const _origSpec = spec;
    const _origWh = warehouse;

    // 仅应用已满足 >=5 次重复（或手动启用）的生效记忆规则；1~4次观察项绝不自动改动
    let memAppliedTag = "";
    if (wbMem && typeof wbMem.lookup === "function") {
      if (name) {
        const fixName = wbMem.lookup("ocr_fix", name);
        if (fixName && fixName.toVal) {
          name = fixName.toVal;
          memAppliedTag = "🧠 记忆纠偏";
        }
      }
      if (!code && name) {
        const memCode = wbMem.lookup("name_to_code", name);
        if (memCode && memCode.toVal) {
          code = String(memCode.toVal).trim().toUpperCase();
          memAppliedTag = "🧠 俗称记忆命中";
        }
      }
    }

    if (dept) {
      const md = matchHjfDeptFromText(dept);
      if (md) dept = md;
    }
    let hit = null;
    if (code) {
      hit = lookupHjfStockRichByCode(code);
      if (!hit && /^[1-9]\d{8,10}$/.test(code)) hit = lookupHjfStockRichByCode("0" + code);
    }
    if (hit) {
      if (hit.code) code = hit.code;
      if (hit.name) name = hit.name;
      if (hit.spec) spec = hit.spec;
      if (hit.unit) unit = hit.unit;
      if (hit.warehouse && !warehouse) warehouse = hit.warehouse;
      stockHint = memAppliedTag ? `${memAppliedTag} · ${hit.hint || "现存量已校准"}` : (hit.hint || "✅ 现存量已校准");
      candidates = [];
    } else if (!code && name) {
      const cands = searchHjfStockByName(name);
      if (cands.length === 1) {
        const only = cands[0];
        code = only.code || code;
        name = only.name || name;
        spec = only.spec || spec;
        unit = only.unit || unit;
        warehouse = warehouse || only.warehouse || "";
        stockHint = only.hint || "✅ 按品名命中现存量";
      } else if (cands.length > 1) {
        candidates = cands;
      }
    }
    if (wbMem && typeof wbMem.lookup === "function" && (code || name)) {
      const memWh = wbMem.lookup("mat_to_wh", code || name);
      if (memWh && memWh.toVal) {
        warehouse = memWh.toVal;
        stockHint = stockHint ? `${stockHint} · 🧠 记忆仓库:${warehouse}` : `🧠 记忆仓库:${warehouse}`;
      }
    }
    return {
      code, name, spec, unit, qty, remark, dept, person, warehouse, pickupFlag, stockHint, candidates,
      _origCode, _origName, _origSpec, _origWh
    };
  });
  return res;
}

async function fileToHjfVisionPayload(file) {
  const img = await loadImageFromFile(file);
  const maxEdge = 2200;
  let scale = Math.min(1, maxEdge / Math.max(img.width || 1, img.height || 1));
  // 细长单元格截图（如 1024x32）放大 2~3 倍并加白边，显著提高 AI 视觉识字率
  if (img.height && img.height < 120 && img.width) {
    scale = Math.min(3.5, maxEdge / img.width, 160 / img.height);
    if (scale < 1) scale = 1;
  }
  const pad = img.height && img.height < 120 ? 18 : 0;
  const w = Math.max(1, Math.round(img.width * scale));
  const h = Math.max(1, Math.round(img.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = w + pad * 2;
  canvas.height = h + pad * 2;
  const ctx = canvas.getContext("2d");
  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, canvas.width, canvas.height);
  ctx.drawImage(img, pad, pad, w, h);
  let mimeType = "image/png";
  let dataUrl = canvas.toDataURL("image/png");
  if (dataUrl.length > 2.4 * 1024 * 1024) {
    mimeType = "image/jpeg";
    dataUrl = canvas.toDataURL("image/jpeg", 0.92);
  }
  const base64 = dataUrl.includes(",") ? dataUrl.split(",")[1] : dataUrl;
  return { imageBase64: base64, mimeType, img };
}

async function tryHjfCloudVisionOcr(file, mode, onStatus) {
  try {
    if (typeof onStatus === "function") onStatus("☁️ 正在调用高阶 AI 视觉引擎精准提取编码/名称/数量/备注...");
    const { imageBase64, mimeType } = await fileToHjfVisionPayload(file);
    let lastFallback = "";
    for (let attempt = 0; attempt < 2; attempt++) {
      if (attempt === 1 && typeof onStatus === "function") {
        onStatus("☁️ 云端视觉波动，正在重试 (2/2)...");
      }
      const ctrl = typeof AbortController !== "undefined" ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 38000) : null;
      let resp;
      try {
        resp = await fetch("/api/ocr-shot", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ imageBase64, mimeType, module: __LEDGER_CFG__.module, mode: mode || "auto", fileName: (file && file.name) || "剪贴板截图" }),
          signal: ctrl ? ctrl.signal : undefined
        });
      } catch (err) {
        lastFallback = err?.name === "AbortError" ? "AI 视觉超时(38s)" : `网络异常(${err?.message || "offline"})`;
        if (attempt === 0) continue;
        return { ok: false, fallbackNote: lastFallback };
      } finally {
        if (timer) clearTimeout(timer);
      }
      if (!resp || !resp.ok) {
        lastFallback = `云端视觉接口 HTTP ${resp ? resp.status : "ERR"}`;
        if (attempt === 0 && resp && [429, 500, 502, 503, 504].includes(resp.status)) continue;
        return { ok: false, fallbackNote: lastFallback };
      }
      const json = await resp.json();
      if (json && json.ok && json.data) {
        const tierTag = json.tier === "backup-free" ? (json.fallbackUsed ? " · 额度满/受限自动切免费备用" : " · 免费视觉") : "";
        const secTag = json.elapsedMs ? ` · ${(json.elapsedMs / 1000).toFixed(1)}s` : "";
        const errTrace = Array.isArray(json.primaryErrors) && json.primaryErrors.length ? `\n[前序跳过记录] ${json.primaryErrors.join(" | ")}` : "";
        const rawPreview = `[☁️ AI 视觉识别 · ${json.model || json.engine || "vision"}${tierTag}${secTag}]${errTrace}\n` + JSON.stringify(json.data, null, 2);
        return {
          ok: true,
          parsed: calibrateHjfShotParsed({
            ...json.data,
            engine: json.engine || "gemini-vision",
            model: json.model || "",
            tier: json.tier || "primary",
            fallbackUsed: !!json.fallbackUsed,
            providerLabel: json.providerLabel || "",
            elapsedMs: json.elapsedMs || 0,
            rawText: rawPreview
          })
        };
      }
      lastFallback = (json && json.configured === false)
        ? "未配置 GEMINI_API_KEY / ZHIPU_API_KEY"
        : (json && json.error ? json.error : "AI 视觉暂不可用");
      if (attempt === 0 && json && json.retryable) continue;
      return { ok: false, fallbackNote: lastFallback };
    }
    return { ok: false, fallbackNote: lastFallback || "AI 视觉暂不可用" };
  } catch (err) {
    return { ok: false, fallbackNote: err?.name === "AbortError" ? "AI 视觉超时(38s)" : `网络不可用(${err?.message || "err"})` };
  }
}

function parseHjfMaterialShotText(rawText) {
  const knownPersons = collectHjfKnownPersons();
  const text = String(rawText || "").replace(/[｜│┃丨]/g, " | ").replace(/\t/g, "  ");
  const allLines = text.split(/\r?\n/).map(l => l.replace(/\s+/g, " ").trim()).filter(Boolean);
  const joined = allLines.join(" ");

  let globalDate = "";
  const dm = joined.match(/(202\d)[-/\.年,，\s]+(\d{1,2})[-/\.月,，\s]+(\d{1,2})/);
  if (dm) globalDate = `${dm[1]}-${String(dm[2]).padStart(2, "0")}-${String(dm[3]).padStart(2, "0")}`;

  let globalWh = "";
  const whm = joined.replace(/\s+/g, "").match(/(综合仓|配件仓|通用仓|辅料仓|自制材料仓|五金仓|备件仓|劳保仓)/);
  if (whm) globalWh = whm[1];

  let globalDept = "";
  const deptLabel = joined.match(/(?:领料部门|领用部门|申请部门|归属部门|使用部门|部门|车间)\s*[:：]\s*([^\s,，;；|]{2,18})/);
  if (deptLabel && !/(数量|备注|日期|编码|名称|仓库)/.test(deptLabel[1])) globalDept = deptLabel[1].trim();
  if (!globalDept) globalDept = matchHjfDeptFromText(joined);
  if (!globalDept) {
    const dHit = joined.match(/([\u4e00-\u9fa5A-Za-z0-9#]{2,10}(?:车间公共|车间|维修科|管理部|工程部|物流部|发电部|机电部|设备部|生产部|安全部|行政部|后勤部|诊所|食堂|码头|电厂|项目部|班组)|水系统)/);
    if (dHit && !/(领料部门|领用部门|申请部门|归属部门|业务归属)/.test(dHit[1])) globalDept = dHit[1];
  }

  let globalPerson = "";
  const pm = joined.match(/(?:领料人|领用人|申请人|联系人|领料员)\s*[:：]\s*([\u4e00-\u9fa5A-Za-z]{2,12})/);
  if (pm) globalPerson = pm[1].trim();
  if (!globalPerson) {
    const hitP = knownPersons.find(p => joined.includes(p));
    if (hitP) {
      globalPerson = hitP;
      if (!globalDept) globalDept = matchHjfDeptFromText(hitP);
    }
  }

  const UNIT_TOKEN_STR = "(?:立方米|立方|平米|千克|公斤|方|根|支|个|件|套|张|块|条|卷|箱|框|包|桶|把|副|双|只|台|米|吨|瓶|盒|袋|组|付|片|颗|粒|升|㎡|m2|m3|m³|kg|pcs|set|roll|box|pair|unit|batang|buah|lembar|meter|liter|btg|bh|lbr|dus)";
  const UNIT_RE = new RegExp(`(?:^|[\\s|｜,，])(${UNIT_TOKEN_STR}(?:\\s*[a-zA-Z]{2,12})?)(?=$|[\\s|｜,，\\d])`, "i");
  const UNIT_CELL_RE = new RegExp(`^${UNIT_TOKEN_STR}(?:\\s*[a-zA-Z]{2,12})?$`, "i");
  const PURE_NUM_RE = /^\d+(?:[.,]\d+)?$/;
  const WH_CELL_RE = /^(综合仓|配件仓|通用仓|辅料仓|自制材料仓|五金仓|备件仓|劳保仓)$/;
  const SUBLOC_CELL_RE = /^(?:\d{2,4}仓库?|\d{2,4}#?仓|P\d+堆场|堆场|\d{3,4}[A-Z]{1,3}|(?!DN\d|PN\d)[A-Z]{1,3}\d{1,3}-[A-Z0-9-]+)$/i;
  const SPEC_CELL_RE = /^(?:(?:高度|规格|型号|尺寸|长度|直径)\s*[:：].+|(?:DN|PN|M|Φ|φ|Ø)\d[\s\S]*|[A-Z]{1,5}\d{2,}[A-Z0-9\-/]*|\d+(?:\.\d+)?\s*[×xX*]\s*\d+(?:\.\d+)?(?:\s*[×xX*]\s*\d+(?:\.\d+)?)?(?:\s*(?:mm|cm|m|米|kg|L))?)$/i;
  const REMARK_HINT_RE = /(使用|用途|生产|维修|检修|调节|放残铁|备用|更换|安装|施工|应急|临时|包\)|（.*包）|\(.*包\)|号炉|线|车间.*用|炉.*用|池.*用|项目|单号)/;
  const DEPT_CELL_RE = /([\u4e00-\u9fa5A-Za-z0-9#]{2,10}(?:车间公共|车间|维修科|管理部|工程部|物流部|发电部|机电部|设备部|生产部|安全部|行政部|后勤部|诊所|食堂|码头|电厂|项目部|班组)|^水系统$)/;
  const CODE_CELL_RE = /^(?:1001P\d{2,}|100P\d{2,}|0\d{6,11}|[1-9]\d{6,11})$/i;

  function parseHjfCellGridLine(line, stripPersons) {
    if (!line.includes("|")) return null;
    const rawCells = line.split("|").map(c => c.replace(/\s+/g, " ").trim()).filter(Boolean);
    if (rawCells.length < 3) return null;

    const cells = rawCells.map(raw => ({ raw, used: false }));
    let code = "", name = "", spec = "", unit = "", qty = "", remark = "", dept = "", person = "", warehouse = "", pickupFlag = "";

    // 1. 先标记固定类型单元格：日期 / 状态词 / 领料人 / 单号 / 仓库 / 货位 / 编码 / 部门 / 规格
    const ordTags = [];
    for (let i = 0; i < cells.length; i++) {
      let val = cells[i].raw
        .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
        .replace(/(\d)\s*[．。·]\s*(\d)/g, "$1.$2")
        .replace(/(\d)[,，](\d{1,2}|\d{4,})(?!\d)/g, "$1.$2");
      cells[i].norm = val;

      if (/^202\d\s*[-/\.年,，]\s*\d{1,2}\s*[-/\.月,，\s]\s*\d{1,2}日?$/.test(val)) {
        cells[i].used = true;
        continue;
      }
      if (/^(补单|补领|补开)$/.test(val)) { pickupFlag = "补单"; cells[i].used = true; continue; }
      if (/^(自取|自提)$/.test(val)) { pickupFlag = "自取"; cells[i].used = true; continue; }
      if (stripPersons.includes(val)) { if (!person) person = val; cells[i].used = true; continue; }
      if (WH_CELL_RE.test(val)) { if (!warehouse) warehouse = val; cells[i].used = true; continue; }
      if (SUBLOC_CELL_RE.test(val)) { cells[i].used = true; cells[i].isLoc = true; continue; }
      if (CODE_CELL_RE.test(val.replace(/\s+/g, ""))) {
        if (!code) code = val.replace(/\s+/g, "").toUpperCase();
        cells[i].used = true;
        continue;
      }
      if (/^(?:OST[A-Z0-9\-_]{5,}|HJF[A-Z0-9\-_]{4,}|TRHF[A-Z0-9\-_.]{4,}|CCHF[A-Z0-9\-_]{4,}|CCKP[A-Z0-9\-_]{4,}|PR[A-Z0-9\-_]{5,}|PO[A-Z0-9\-_]{5,}|[A-Z]{2,5}202\d[A-Z0-9\-_]{4,})$/i.test(val)) {
        ordTags.push(val);
        cells[i].used = true;
        continue;
      }
      const dmCell = val.match(DEPT_CELL_RE);
      if (dmCell && val.length <= 12 && !REMARK_HINT_RE.test(val) && !/(领料部门|领用部门)/.test(val)) {
        if (!dept) dept = dmCell[1];
        cells[i].used = true;
        continue;
      }
    }

    // 2. 纯数字单元格 = 数量（优先选紧邻单位单元格的纯数字；跳过行首序号）
    const pureNumIdxs = [];
    for (let i = 0; i < cells.length; i++) {
      if (cells[i].used) continue;
      if (PURE_NUM_RE.test(cells[i].norm)) pureNumIdxs.push(i);
    }
    if (!pureNumIdxs.length) return null; // 无纯数字单元格时回退常规正则解析

    let qtyIdx = -1;
    for (const idx of pureNumIdxs) {
      const left = idx > 0 && !cells[idx - 1].used ? cells[idx - 1].norm.replace(/\s+/g, "") : "";
      const right = idx + 1 < cells.length && !cells[idx + 1].used ? cells[idx + 1].norm.replace(/\s+/g, "") : "";
      if (UNIT_CELL_RE.test(left) || UNIT_CELL_RE.test(right)) { qtyIdx = idx; break; }
    }
    if (qtyIdx < 0) {
      const nonLead = pureNumIdxs.filter(idx => idx > 0);
      qtyIdx = nonLead.length ? nonLead[nonLead.length - 1] : pureNumIdxs[pureNumIdxs.length - 1];
    }
    const qtyVal = parseFloat(cells[qtyIdx].norm.replace(/,/g, "."));
    if (!Number.isFinite(qtyVal) || qtyVal <= 0 || qtyVal >= 1000000) return null;
    qty = String(qtyVal);
    cells[qtyIdx].used = true;
    if (qtyIdx > 0 && cells.length >= 4 && !cells[0].used && /^\d{1,3}$/.test(cells[0].norm)) {
      cells[0].used = true;
    }

    // 3. 数量单元格紧邻的左/右单元格 = 单位
    const adjChecks = [qtyIdx - 1, qtyIdx + 1];
    for (const ai of adjChecks) {
      if (ai < 0 || ai >= cells.length || cells[ai].used) continue;
      const candU = cells[ai].norm.replace(/\s+/g, "");
      if (UNIT_CELL_RE.test(candU)) {
        unit = candU;
        cells[ai].used = true;
        break;
      }
    }

    // 4. 识别规格型号单元格（排除出备注候选）
    for (let i = 0; i < cells.length; i++) {
      if (cells[i].used) continue;
      if (SPEC_CELL_RE.test(cells[i].norm)) {
        if (!spec) spec = cells[i].norm.trim();
        cells[i].used = true;
      }
    }

    // 5. 剩余单元格：去重后，若 >=2 种不同文本，除开型号规格最长的那格 = 备注（同长优先含用途词或靠右列）
    const remCells = [];
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i].used && cells[i].norm.trim()) remCells.push({ idx: i, text: cells[i].norm.trim() });
    }
    const uniqueTexts = [];
    remCells.forEach(c => { if (!uniqueTexts.includes(c.text)) uniqueTexts.push(c.text); });

    const remTags = [...ordTags];
    if (uniqueTexts.length >= 2) {
      let bestPos = -1;
      let bestScore = -1;
      for (const c of remCells) {
        const hintBonus = REMARK_HINT_RE.test(c.text) ? 100 : 0;
        const lenScore = c.text.length * 2;
        const rightBonus = c.idx / 100;
        const score = hintBonus + lenScore + rightBonus;
        if (score > bestScore) { bestScore = score; bestPos = c.idx; }
      }
      if (bestPos >= 0) {
        const bestText = cells[bestPos].norm.trim();
        remTags.push(bestText);
        cells[bestPos].used = true;
      }
    } else if (uniqueTexts.length === 1 && REMARK_HINT_RE.test(uniqueTexts[0]) && code) {
      remTags.push(uniqueTexts[0]);
      remCells.forEach(c => { cells[c.idx].used = true; });
    }

    const nameList = [];
    for (let i = 0; i < cells.length; i++) {
      if (!cells[i].used && cells[i].norm.trim()) {
        const t = cells[i].norm.trim();
        if (!nameList.includes(t)) nameList.push(t);
      }
    }
    name = nameList.join(" ").trim();
    remark = remTags.filter(Boolean).join(" ").trim();
    if (!code && !qty && !remark && !name) return null;

    return {
      code, name, spec, unit, qty, remark,
      dept: dept || "",
      person: person || "",
      warehouse: warehouse || "",
      pickupFlag: pickupFlag || "",
      stockHint: "",
      candidates: []
    };
  }

  const isHeaderJunk = l => {
    const cp = l.replace(/\s+/g, "");
    if (!cp || cp.length < 2) return true;
    if (/(?:物料编码|存货编码|材料编码).*(?:名称|规格|数量|单位)/.test(cp)) return true;
    if (/^(?:序号|行号|日期|编码|名称|规格|型号|单位|数量|备注|仓库|部门|领料人|用途)+$/.test(cp)) return true;
    return false;
  };

  const rows = [];
  for (const line of allLines) {
    if (isHeaderJunk(line) || isHjfOcrNoiseLine(line)) continue;
    if (/^(?:日期|单据日期|领料部门|领用部门|部门|车间|领料人|领用人|仓库)\s*[:：]/.test(line) && !/\b\d{6,12}\b/.test(line)) continue;

    const stripPersons = globalPerson && globalPerson.length >= 2 ? [globalPerson, ...knownPersons] : knownPersons;
    const gridRow = parseHjfCellGridLine(line, stripPersons);
    if (gridRow) {
      rows.push(gridRow);
      continue;
    }

    let work = line.replace(/^\s*\|?\s*\d{1,3}\s*\|?\s+/, "");
    let code = "", remark = "", unit = "", qty = "", spec = "", name = "", dept = "", person = "", warehouse = "", pickupFlag = "";

    // 剥离行内日期（含 OCR 拆裂日期如 2026, 12 14 / 2026.12.14），绝不污染物资名称
    work = work.replace(/(?:^|[\s|])202\d\s*[-/\.年,，]\s*\d{1,2}\s*[-/\.月,，\s]\s*\d{1,2}日?(?=$|[\s|])/g, " ");

    // 剥离已知领料人姓名，防止领料人混进物资名称
    for (const pName of stripPersons) {
      if (work.includes(pName)) {
        if (!person) person = pName;
        work = work.split(pName).join(" ");
      }
    }

    const remTags = [];
    const ordMatches = work.match(/\b(?:OST[A-Z0-9\-_]{5,}|HJF[A-Z0-9\-_]{4,}|TRHF[A-Z0-9\-_.]{4,}|CCHF[A-Z0-9\-_]{4,}|CCKP[A-Z0-9\-_]{4,}|PR[A-Z0-9\-_]{5,}|PO[A-Z0-9\-_]{5,}|[A-Z]{2,5}202\d[A-Z0-9\-_]{4,})\b/gi);
    if (ordMatches) {
      ordMatches.forEach(tok => { if (!remTags.includes(tok)) remTags.push(tok); work = work.replace(tok, " "); });
    }
    const expRem = work.match(/(?:备注|用途|说明)\s*[:：]\s*(.+)$/);
    if (expRem && expRem[1].trim()) {
      remTags.push(expRem[1].trim());
      work = work.slice(0, expRem.index).trim();
    }
    if (/(?:^|[\s|])(补单|补领|补开)(?=$|[\s|])/.test(work)) {
      pickupFlag = "补单";
      work = work.replace(/(?:^|[\s|])(补单|补领|补开)(?=$|[\s|])/g, " ");
    } else if (/(?:^|[\s|])(自取|自提)(?=$|[\s|])/.test(work)) {
      pickupFlag = "自取";
      work = work.replace(/(?:^|[\s|])(自取|自提)(?=$|[\s|])/g, " ");
    }

    const rowWh = work.match(/(综合仓|配件仓|通用仓|辅料仓|自制材料仓|五金仓|备件仓|劳保仓)/);
    if (rowWh) { warehouse = rowWh[1]; work = work.replace(rowWh[0], " "); }
    const rowDept = work.match(/([\u4e00-\u9fa5A-Za-z0-9#]{2,10}(?:车间公共|车间|维修科|管理部|工程部|物流部|发电部|机电部|设备部|生产部|安全部|行政部|后勤部|诊所|食堂|码头|电厂|项目部|班组)|水系统)/);
    if (rowDept && !/(领料部门|领用部门)/.test(rowDept[1])) { dept = rowDept[1]; work = work.replace(rowDept[0], " "); }

    const codeM = work.match(/(?:^|[\s|])(1001P\d{2,}|100P\d{2,}|0\d{6,11}|[1-9]\d{6,11})(?=$|[\s|])/i);
    if (codeM) { code = codeM[1].toUpperCase(); work = work.replace(codeM[0], " "); }

    work = work
      .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
      .replace(/(\d)\s*[．。·]\s*(\d)/g, "$1.$2")
      .replace(/(\d)\s*\.\s+(\d)/g, "$1.$2")
      .replace(/(\d)[,，](\d{1,2}|\d{4,})(?!\d)/g, "$1.$2");

    const expQty = work.match(/(?:申领数量|实发数量|领用数量|总数量|数量)\s*[:：]?\s*(\d+(?:\.\d+)?)/);
    if (expQty) { qty = String(parseFloat(expQty[1])); work = work.replace(expQty[0], " "); }

    const uAfterQ = work.match(/(?:^|[\s|])(\d+(?:\.\d+)?)\s*(立方米|立方|平米|千克|公斤|方|根|支|个|件|套|张|块|条|卷|箱|框|包|桶|把|副|双|只|台|米|吨|瓶|盒|袋|组|付|片|颗|粒|升|m³|m3|kg|pcs|set|roll|box|pair|batang|buah|lembar)(?:\s*[a-zA-Z]{2,10})?(?=$|[\s|])/i);
    const qAfterU = work.match(/(?:^|[\s|])((?:立方米|立方|平米|千克|公斤|方|根|支|个|件|套|张|块|条|卷|箱|框|包|桶|把|副|双|只|台|米|吨|瓶|盒|袋|组|付|片|颗|粒|升|m³|m3|kg|pcs|set|roll|box|pair|batang|buah|lembar)(?:\s*[a-zA-Z]{2,12})?)\s*\|?\s*(\d+(?:\.\d+)?)(?=$|[\s|])/i);

    if (qAfterU) {
      unit = qAfterU[1].replace(/\s+/g, "").trim();
      if (!qty) qty = String(parseFloat(qAfterU[2]));
      const tail = work.slice(qAfterU.index + qAfterU[0].length).replace(/\|/g, " ").trim();
      if (tail && tail.length >= 2 && /[\u4e00-\u9fa5]{2,}/.test(tail)) {
        remTags.push(tail);
        work = work.slice(0, qAfterU.index).trim();
      } else {
        work = work.replace(qAfterU[0], " ");
      }
    } else if (uAfterQ && !/(?:高度|长度|宽度|厚度|直径)\s*[:：]/.test(work.slice(Math.max(0, uAfterQ.index - 8), uAfterQ.index + 2))) {
      if (!qty) qty = String(parseFloat(uAfterQ[1]));
      unit = uAfterQ[2].trim();
      const tail = work.slice(uAfterQ.index + uAfterQ[0].length).replace(/\|/g, " ").trim();
      if (tail && tail.length >= 2 && /[\u4e00-\u9fa5]{2,}/.test(tail)) {
        remTags.push(tail);
        work = work.slice(0, uAfterQ.index).trim();
      } else {
        work = work.replace(uAfterQ[0], " ");
      }
    } else {
      const uMatches = [...work.matchAll(new RegExp(UNIT_RE.source, "gi"))];
      if (uMatches.length) {
        const pickU = uMatches[uMatches.length - 1];
        unit = pickU[1].replace(/\s+/g, "").trim();
        work = work.slice(0, pickU.index) + " " + work.slice(pickU.index + pickU[0].length);
      }
      if (!qty) {
        const stripped = work
          .replace(/\d+(?:\.\d+)?\s*[-~×xX*]\s*\d+(?:\.\d+)?/g, " ")
          .replace(/(?:DN|PN|M|Φ|φ|Ø)\d+[^\s]*/gi, " ")
          .replace(/202\d[-/.]\d{1,2}[-/.]\d{1,2}/g, " ");
        const numMatches = stripped.match(/(?:^|[\s|])(\d+(?:\.\d+)?)(?=$|[\s|])/g);
        if (numMatches && numMatches.length) {
          const lastNum = numMatches[numMatches.length - 1].replace(/[^\d.]/g, "");
          const val = parseFloat(lastNum);
          if (Number.isFinite(val) && val > 0 && val < 1000000) {
            qty = String(val);
            const rIdx = work.lastIndexOf(lastNum);
            if (rIdx >= 0) {
              const tail = work.slice(rIdx + lastNum.length).replace(/\|/g, " ").trim();
              if (tail && tail.length >= 2 && /[\u4e00-\u9fa5]{2,}/.test(tail)) {
                remTags.push(tail);
                work = work.slice(0, rIdx).trim();
              } else {
                work = work.slice(0, rIdx) + work.slice(rIdx + lastNum.length);
              }
            }
          }
        }
      }
    }

    remark = remTags.filter(Boolean).join(" ").trim();
    work = work.replace(/\|/g, "  ").replace(/\s+/g, " ").trim();
    const specM = work.match(/((?:高度|规格|型号|尺寸|长度|直径)\s*[:：]\s*[^,，;；]+|(?:DN|PN|M|Φ|φ|Ø)\d[^\s]*|\d+(?:\.\d+)?\s*[×xX*]\s*\d+(?:\.\d+)?(?:\s*[×xX*]\s*\d+(?:\.\d+)?)?(?:\s*(?:mm|cm|m|米))?)/i);
    if (specM) {
      spec = specM[1].trim();
      work = work.replace(specM[0], " ").replace(/\s+/g, " ").trim();
    }
    name = work.replace(/^[\s\-_.,，、|:：]+|[\s\-_.,，、|:：]+$/g, "").trim();
    if (!code && !qty && !remark && (!name || isHjfOcrNoiseLine(name))) continue;

    rows.push({
      code, name, spec, unit, qty, remark,
      dept: dept || "",
      person: person || "",
      warehouse: warehouse || "",
      pickupFlag: pickupFlag || "",
      stockHint: "",
      candidates: []
    });
  }

  if (!rows.length && joined.trim()) {
    rows.push({ code: "", name: "", spec: "", unit: "", qty: "", remark: "", dept: "", person: "", warehouse: "", pickupFlag: "", stockHint: "", candidates: [] });
  }
  return calibrateHjfShotParsed({
    isControlCard: false,
    engine: "local-ocr",
    meta: {
      date: globalDate,
      dept: globalDept,
      person: globalPerson,
      warehouse: globalWh,
      pickupFlag: rows.length && rows.every(r => r.pickupFlag && r.pickupFlag === rows[0].pickupFlag) ? rows[0].pickupFlag : ""
    },
    rows,
    rawText: rawText || ""
  });
}

function openHjfScreenshotTaskModal(initialFiles = []) {
  const old = document.getElementById("hjfShotTaskModal");
  if (old) old.remove();

  const overlay = document.createElement("div");
  overlay.id = "hjfShotTaskModal";
  overlay.className = "fixed inset-0 z-50 bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-3";

  const curDateVal = document.getElementById("dateInput")?.value || "";
  const curDeptVal = document.getElementById("deptInput")?.value || "";
  const todayStr = (() => {
    const d = new Date();
    return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  })();

  const deptListHtml = (typeof DEPT_MAPS !== "undefined" ? DEPT_MAPS : []).map(d => `<option value="${escapeHtml(d.std)}"></option>`).join("");
  const personListHtml = collectHjfKnownPersons().map(p => `<option value="${escapeHtml(p)}"></option>`).join("");

  let taskRows = [];
  let rawLogs = [];
  let thumbUrls = [];
  let ocrMode = "auto"; // 'auto' | 'card' | 'table'

  overlay.innerHTML = `
    <div class="bg-white rounded-2xl shadow-2xl border border-slate-200 w-full max-w-[1180px] max-h-[90vh] flex flex-col overflow-hidden">
      <div class="px-5 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between gap-2 flex-wrap">
        <h3 class="text-sm sm:text-base font-bold text-slate-900">📷 ${__LEDGER_CFG__.label} 截图识单</h3>
        <div class="flex items-center gap-2 flex-wrap">
          <div id="hjfShotModeBar" class="inline-flex bg-slate-200/80 p-0.5 rounded-lg border border-slate-300 text-[11.5px]">
            <button type="button" class="hs-mode px-2.5 py-1 rounded-md font-bold bg-blue-600 text-white" data-m="auto">✨ 自动识别</button>
            <button type="button" class="hs-mode px-2.5 py-1 rounded-md font-semibold text-slate-700" data-m="card">📇 物料管制卡</button>
            <button type="button" class="hs-mode px-2.5 py-1 rounded-md font-semibold text-slate-700" data-m="table">📊 表格截图</button>
          </div>
          <button type="button" id="hjfShotPickBtn" class="px-3 py-1.5 text-xs font-bold rounded-lg bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-300">📂 选择图片</button>
          <input type="file" id="hjfShotFileIn" accept="image/*" multiple class="hidden" />
          <button type="button" id="hjfShotCloseBtn" class="px-2.5 py-1 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700">✕ ESC</button>
        </div>
      </div>

      <div class="p-4 flex flex-col gap-3 overflow-y-auto flex-1">
        <div id="hjfShotDrop" class="border-2 border-dashed border-blue-400 bg-blue-50/40 hover:bg-blue-50 rounded-xl px-4 py-2.5 flex items-center justify-between gap-3 flex-wrap cursor-pointer">
          <div class="flex items-center gap-3 flex-1 min-w-[240px]">
            <div id="hjfShotThumbs" class="flex gap-1.5 flex-wrap"></div>
            <div id="hjfShotStatus" class="text-xs font-semibold text-blue-800">📋 Ctrl+V 粘贴或拖入截图</div>
          </div>
          <details class="text-[11.5px] text-slate-600">
            <summary class="cursor-pointer font-semibold">识别原文</summary>
            <pre id="hjfShotRaw" class="mt-1.5 max-w-[440px] max-h-28 overflow-auto bg-white border border-slate-200 rounded p-2 text-[11px] whitespace-pre-wrap text-slate-700">暂无</pre>
          </details>
        </div>

        <!-- 整批公共默认填空区 -->
        <div class="grid grid-cols-2 sm:grid-cols-5 gap-2.5 bg-slate-50 border border-slate-200 rounded-xl p-3 text-xs">
          <div>
            <label class="flex items-center justify-between font-bold text-slate-700 mb-1">
              <span>业务日期 <span class="text-rose-600">*</span></span>
              <button type="button" id="hjfShotTodayBtn" class="text-blue-600 hover:underline font-bold">填今日</button>
            </label>
            <input id="hjfShotDate" type="date" value="${escapeHtml(curDateVal)}" class="w-full h-8 px-2 rounded-lg border text-xs ${curDateVal ? "border-slate-300 bg-white" : "border-amber-400 bg-amber-50"}" />
          </div>
          <div>
            <label class="block font-bold text-slate-700 mb-1">领料部门/车间 <span class="text-rose-600">*</span></label>
            <input id="hjfShotDept" type="text" list="hjfShotDeptList" value="${escapeHtml(curDeptVal)}" placeholder="车间" class="w-full h-8 px-2 rounded-lg border text-xs ${curDeptVal ? "border-slate-300 bg-white" : "border-amber-400 bg-amber-50"}" />
            <datalist id="hjfShotDeptList">${deptListHtml}</datalist>
          </div>
          <div>
            <label class="block font-bold text-slate-700 mb-1">领料人</label>
            <input id="hjfShotPerson" type="text" list="hjfShotPersonList" placeholder="领料人" class="w-full h-8 px-2 rounded-lg border border-slate-300 bg-white text-xs" />
            <datalist id="hjfShotPersonList">${personListHtml}</datalist>
            <div id="hjfShotPersonChips" class="flex flex-wrap gap-1 mt-1"></div>
          </div>
          <div>
            <label class="block font-bold text-slate-700 mb-1">补充备注</label>
            <input id="hjfShotRem" type="text" placeholder="备注" class="w-full h-8 px-2 rounded-lg border border-slate-300 bg-white text-xs" />
          </div>
          <div>
            <label class="block font-bold text-slate-700 mb-1">配送方式</label>
            <select id="hjfShotPickup" class="w-full h-8 px-2 rounded-lg border border-slate-300 bg-white text-xs">
              <option value="">正常配送</option>
              <option value="自取">自取</option>
              <option value="补单">补单</option>
            </select>
          </div>
        </div>

        <!-- 可填空物资明细表格 -->
        <div class="border border-slate-300 rounded-xl overflow-auto bg-white flex-1 min-h-[190px] max-h-[42vh]">
          <table class="w-full min-w-[1040px] border-collapse text-xs">
            <thead class="bg-slate-100 sticky top-0 z-10 text-slate-700 whitespace-nowrap">
              <tr class="text-left">
                <th class="p-2 border-b border-slate-300 w-9 text-center">#</th>
                <th class="p-2 border-b border-slate-300 w-36">物料编码</th>
                <th class="p-2 border-b border-slate-300 min-w-[195px]">物资名称 <span class="text-rose-600">*</span></th>
                <th class="p-2 border-b border-slate-300 min-w-[125px]">规格型号</th>
                <th class="p-2 border-b border-slate-300 w-16">单位</th>
                <th class="p-2 border-b border-slate-300 w-20">数量 <span class="text-rose-600">*</span></th>
                <th class="p-2 border-b border-slate-300 min-w-[145px]">备注 / 单号</th>
                <th class="p-2 border-b border-slate-300 w-28">行级部门</th>
                <th class="p-2 border-b border-slate-300 w-24">仓库</th>
                <th class="p-2 border-b border-slate-300 w-10 text-center">删</th>
              </tr>
            </thead>
            <tbody id="hjfShotTbody"></tbody>
          </table>
        </div>
      </div>

      <div class="px-5 py-3 bg-slate-50 border-t border-slate-200 flex items-center justify-between gap-3 flex-wrap">
        <div class="flex items-center gap-3 flex-wrap text-xs">
          <button type="button" id="hjfShotAddRowBtn" class="px-3 py-1.5 rounded-lg border border-slate-300 bg-white hover:bg-slate-100 font-semibold text-slate-700">➕ 加一行</button>
          <label class="inline-flex items-center gap-1.5 font-semibold text-slate-700 cursor-pointer">
            <input type="checkbox" id="hjfShotAppend" checked />
            <span>追加到工作台</span>
          </label>
        </div>
        <div class="flex items-center gap-2">
          <button type="button" id="hjfShotCancelBtn" class="px-4 py-1.5 text-xs font-semibold rounded-lg border border-slate-300 bg-white hover:bg-slate-100 text-slate-700">取消</button>
          <button type="button" id="hjfShotSubmitBtn" class="px-4 py-1.5 text-xs font-bold rounded-lg bg-blue-600 hover:bg-blue-700 text-white shadow-xs">⚡ 自动核算并生成 14 列</button>
        </div>
      </div>
    </div>
  `;

  document.body.appendChild(overlay);

  const statusEl = overlay.querySelector("#hjfShotStatus");
  const thumbsEl = overlay.querySelector("#hjfShotThumbs");
  const rawEl = overlay.querySelector("#hjfShotRaw");
  const tbody = overlay.querySelector("#hjfShotTbody");
  const dateIn = overlay.querySelector("#hjfShotDate");
  const deptIn = overlay.querySelector("#hjfShotDept");
  const personIn = overlay.querySelector("#hjfShotPerson");
  const personChipsEl = overlay.querySelector("#hjfShotPersonChips");
  const remIn = overlay.querySelector("#hjfShotRem");
  const pickupIn = overlay.querySelector("#hjfShotPickup");
  const fileIn = overlay.querySelector("#hjfShotFileIn");
  const dropEl = overlay.querySelector("#hjfShotDrop");

  // 领料人来源状态：'empty' | 'auto' | 'manual' | 'ocr'（智能联动：仅当空或此前自动填入时自动带出，绝不误覆盖截图识别或手工输入）
  let personSource = "empty";

  function renderPersonChips(persons) {
    if (!personChipsEl) return;
    const list = Array.isArray(persons) ? persons.filter(Boolean) : [];
    if (!list.length) { personChipsEl.innerHTML = ""; return; }
    const cur = String(personIn.value || "").trim();
    personChipsEl.innerHTML = list.slice(0, 6).map(p => {
      const act = cur === p;
      return `<button type="button" class="hs-pchip px-2 py-0.5 rounded-full text-[10.5px] font-semibold border transition ${act ? "bg-blue-600 text-white border-blue-600" : "bg-blue-50 hover:bg-blue-100 text-blue-700 border-blue-200"}" data-p="${escapeHtml(p)}">${escapeHtml(p)}</button>`;
    }).join("");
    personChipsEl.querySelectorAll(".hs-pchip").forEach(btn => {
      btn.onclick = () => {
        personIn.value = btn.dataset.p || "";
        personSource = "manual";
        renderPersonChips(list);
      };
    });
  }

  function syncDeptToDefaultPerson(rawDept) {
    const resolved = resolveHjfDefaultPersonsForDept(rawDept);
    const persons = resolved.persons || [];
    if (persons.length) {
      const cur = String(personIn.value || "").trim();
      if (!cur || personSource === "auto") {
        personIn.value = persons[0];
        personSource = "auto";
      }
      renderPersonChips(persons);
    } else {
      renderPersonChips([]);
    }
  }

  overlay.querySelectorAll(".hs-mode").forEach(btn => {
    btn.onclick = () => {
      ocrMode = btn.dataset.m || "auto";
      overlay.querySelectorAll(".hs-mode").forEach(b => {
        const act = b === btn;
        b.className = act
          ? "hs-mode px-2.5 py-1 rounded-md font-bold bg-blue-600 text-white"
          : "hs-mode px-2.5 py-1 rounded-md font-semibold text-slate-700";
      });
    };
  });

  const markReq = (el, req) => {
    if (!el) return;
    const emp = !String(el.value || "").trim();
    el.style.borderColor = (req && emp) ? "#f59e0b" : "#cbd5e1";
    el.style.backgroundColor = (req && emp) ? "#fffbeb" : "#ffffff";
  };
  dateIn.addEventListener("input", () => markReq(dateIn, true));
  deptIn.addEventListener("input", () => { markReq(deptIn, true); syncDeptToDefaultPerson(deptIn.value); });
  deptIn.addEventListener("change", () => { markReq(deptIn, true); syncDeptToDefaultPerson(deptIn.value); });
  personIn.addEventListener("input", () => {
    personSource = String(personIn.value || "").trim() ? "manual" : "empty";
    const resolved = resolveHjfDefaultPersonsForDept(deptIn.value);
    if (resolved.persons.length) renderPersonChips(resolved.persons);
  });
  if (curDeptVal.trim()) syncDeptToDefaultPerson(curDeptVal);

  function renderRows() {
    if (!taskRows.length) {
      tbody.innerHTML = `<tr><td colspan="10" class="py-7 text-center text-slate-400">暂无识别记录 — 焦点不在输入框时按 <b>Ctrl+V</b> 粘贴纯图片截图、拖入图片或点「➕ 手动加一行」</td></tr>`;
      return;
    }
    tbody.innerHTML = taskRows.map((r, i) => `
      <tr data-idx="${i}" class="border-b border-slate-100">
        <td class="p-1.5 text-center font-bold text-slate-500">${i + 1}</td>
        <td class="p-1">
          <input data-f="code" value="${escapeHtml(r.code || "")}" placeholder="输入编码反查" class="w-full px-1.5 py-1 border border-slate-300 rounded font-mono text-xs" />
          <div class="hs-hint text-[10px] mt-0.5 leading-tight ${r.stockHint ? "text-emerald-700" : "text-slate-400"}">${escapeHtml(r.stockHint || "")}</div>
        </td>
        <td class="p-1">
          <input data-f="name" value="${escapeHtml(r.name || "")}" placeholder="必填：物资名称" class="w-full px-1.5 py-1 border rounded text-xs ${r.name ? "border-slate-300 bg-white" : "border-amber-400 bg-amber-50"}" />
          ${r.candidates && r.candidates.length ? `
            <div class="flex flex-wrap gap-1 mt-1">
              ${r.candidates.slice(0, 4).map((c, ci) => `<button type="button" class="hs-cand px-1.5 py-0.5 rounded bg-blue-50 hover:bg-blue-100 text-blue-700 border border-blue-200 text-[10.5px] font-semibold" data-ridx="${i}" data-cidx="${ci}" title="点击一键选填此现存量物资">${escapeHtml(c.code)} · ${escapeHtml((c.name || "").slice(0, 14))}</button>`).join("")}
            </div>
          ` : ""}
        </td>
        <td class="p-1"><input data-f="spec" value="${escapeHtml(r.spec || "")}" placeholder="规格型号" class="w-full px-1.5 py-1 border border-slate-300 rounded text-xs" /></td>
        <td class="p-1"><input data-f="unit" value="${escapeHtml(r.unit || "")}" placeholder="单位" class="w-full px-1.5 py-1 border border-slate-300 rounded text-xs" /></td>
        <td class="p-1"><input data-f="qty" value="${escapeHtml(r.qty || "")}" placeholder="必填" class="w-full px-1.5 py-1 border rounded text-xs font-bold ${r.qty ? "border-slate-300 bg-white" : "border-amber-400 bg-amber-50"}" /></td>
        <td class="p-1"><input data-f="remark" value="${escapeHtml(r.remark || "")}" placeholder="备注/单号" class="w-full px-1.5 py-1 border border-slate-300 rounded text-xs" /></td>
        <td class="p-1"><input data-f="dept" list="hjfShotDeptList" value="${escapeHtml(r.dept || "")}" placeholder="继承顶部" class="w-full px-1.5 py-1 border border-slate-300 rounded text-xs" /></td>
        <td class="p-1"><input data-f="warehouse" value="${escapeHtml(r.warehouse || "")}" placeholder="自动判定" class="w-full px-1.5 py-1 border border-slate-300 rounded text-xs" /></td>
        <td class="p-1 text-center"><button type="button" class="hs-del px-2 py-0.5 rounded bg-rose-100 hover:bg-rose-200 text-rose-700 font-bold" data-idx="${i}">×</button></td>
      </tr>
    `).join("");

    tbody.querySelectorAll(".hs-cand").forEach(btn => {
      btn.onclick = () => {
        const ri = Number(btn.dataset.ridx), ci = Number(btn.dataset.cidx);
        const pick = taskRows[ri]?.candidates?.[ci];
        if (!pick) return;
        const prevName = taskRows[ri]._origName || taskRows[ri].name;
        taskRows[ri].code = pick.code || taskRows[ri].code;
        taskRows[ri].name = pick.name || taskRows[ri].name;
        taskRows[ri].spec = pick.spec || taskRows[ri].spec;
        taskRows[ri].unit = pick.unit || taskRows[ri].unit;
        taskRows[ri].warehouse = pick.warehouse || taskRows[ri].warehouse;
        taskRows[ri].stockHint = pick.hint || "✅ 已选现存量";
        taskRows[ri].candidates = [];
        try {
          const mem = window.WB?.Memory || window.parent?.WB?.Memory;
          if (mem && prevName && pick.code) {
            const obs = mem.observeEdit({ field: "name_to_code", fromVal: prevName, toVal: pick.code, modId: `mod_${__LEDGER_CFG__.module}_embed` });
            if (obs && obs.promoted) showToast(`🧠 已自动记忆（重复5次）：「${prevName}」→「${pick.code}」`);
          }
        } catch {}
        renderRows();
      };
    });

    tbody.querySelectorAll("tr[data-idx]").forEach(tr => {
      const idx = Number(tr.dataset.idx);
      tr.querySelectorAll("input[data-f]").forEach(inp => {
        const f = inp.dataset.f;
        inp.addEventListener("input", () => {
          taskRows[idx][f] = inp.value;
          if (f === "name" || f === "qty") markReq(inp, true);
        });
        if (f === "name" || f === "warehouse") {
          inp.addEventListener("change", () => {
            try {
              const mem = window.WB?.Memory || window.parent?.WB?.Memory;
              if (!mem) return;
              const row = taskRows[idx];
              const newVal = String(inp.value || "").trim();
              if (!newVal) return;
              if (f === "name" && row._origName && row._origName !== newVal) {
                const obs = mem.observeEdit({ field: "ocr_fix", fromVal: row._origName, toVal: newVal, modId: `mod_${__LEDGER_CFG__.module}_embed` });
                if (obs && obs.promoted) showToast(`🧠 已自动记忆（重复5次）：「${row._origName}」→「${newVal}」`);
              } else if (f === "warehouse" && (row.code || row.name)) {
                const obs = mem.observeEdit({ field: "mat_to_wh", fromVal: row.code || row.name, toVal: newVal, modId: `mod_${__LEDGER_CFG__.module}_embed` });
                if (obs && obs.promoted) showToast(`🧠 已自动记忆常用仓（重复5次）：「${row.code || row.name}」→「${newVal}」`);
              }
            } catch {}
          });
        }
        if (f === "code") {
          inp.addEventListener("change", () => {
            const newCode = inp.value.trim();
            const hit = lookupHjfStockRichByCode(newCode);
            const hintEl = tr.querySelector(".hs-hint");
            if (hit) {
              const origName = taskRows[idx]._origName || taskRows[idx].name;
              if (hit.code) { taskRows[idx].code = hit.code; inp.value = hit.code; }
              if (hit.name) {
                taskRows[idx].name = hit.name;
                const ni = tr.querySelector('input[data-f="name"]');
                if (ni) { ni.value = hit.name; markReq(ni, true); }
              }
              if (hit.spec && !taskRows[idx].spec) {
                taskRows[idx].spec = hit.spec;
                const si = tr.querySelector('input[data-f="spec"]');
                if (si) si.value = hit.spec;
              }
              if (hit.unit && !taskRows[idx].unit) {
                taskRows[idx].unit = hit.unit;
                const ui = tr.querySelector('input[data-f="unit"]');
                if (ui) ui.value = hit.unit;
              }
              if (hit.warehouse && !taskRows[idx].warehouse) {
                taskRows[idx].warehouse = hit.warehouse;
                const wi = tr.querySelector('input[data-f="warehouse"]');
                if (wi) wi.value = hit.warehouse;
              }
              taskRows[idx].stockHint = hit.hint;
              if (hintEl) { hintEl.textContent = hit.hint; hintEl.className = "hs-hint text-[10px] mt-0.5 leading-tight text-emerald-700"; }
              try {
                const mem = window.WB?.Memory || window.parent?.WB?.Memory;
                if (mem && origName && (hit.code || newCode)) {
                  const obs = mem.observeEdit({ field: "name_to_code", fromVal: origName, toVal: hit.code || newCode, modId: `mod_${__LEDGER_CFG__.module}_embed` });
                  if (obs && obs.promoted) showToast(`🧠 已自动记忆（重复5次）：「${origName}」→「${hit.code || newCode}」`);
                }
              } catch {}
            } else if (hintEl) {
              taskRows[idx].stockHint = "";
              hintEl.textContent = newCode ? `未在 ${__LEDGER_CFG__.label} 现存量中查到` : "";
              hintEl.className = "hs-hint text-[10px] mt-0.5 leading-tight text-amber-600";
            }
          });
        }
      });
    });
    tbody.querySelectorAll(".hs-del").forEach(btn => {
      btn.onclick = () => { taskRows.splice(Number(btn.dataset.idx), 1); renderRows(); };
    });
  }

  async function ingestImages(files) {
    const imgs = Array.from(files || []).filter(f => f && ((f.type && f.type.startsWith("image/")) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name || "")));
    if (!imgs.length) return showToast("请放入 PNG / JPG / WebP 截图或管制卡照片");

    for (let k = 0; k < imgs.length; k++) {
      const f = imgs[k];
      const u = URL.createObjectURL(f);
      thumbUrls.push(u);
      const im = document.createElement("img");
      im.src = u;
      im.title = "点击查看大图";
      im.className = "h-10 max-w-24 object-cover rounded border border-blue-300 cursor-pointer";
      im.onclick = e => { e.stopPropagation(); window.open(u, "_blank"); };
      thumbsEl.appendChild(im);

      try {
        let parsed = null;
        let fallbackNote = "";

        // 优先复用顶部 AI 智能分流框已识别的结果（0ms 秒载入，绝不重复消耗 AI 额度）
        const preAi = f && f.__wbAiResult && f.__wbAiResult.ok && f.__wbAiResult.data ? f.__wbAiResult : null;
        if (preAi) {
          const tierTag = preAi.tier === "backup-free" ? (preAi.fallbackUsed ? " · 额度满/受限自动切免费备用" : " · 免费视觉") : "";
          const secTag = preAi.elapsedMs ? ` · ${(preAi.elapsedMs / 1000).toFixed(1)}s` : "";
          const errTrace = Array.isArray(preAi.primaryErrors) && preAi.primaryErrors.length ? `\n[前序跳过记录] ${preAi.primaryErrors.join(" | ")}` : "";
          const rawPreview = `[🤖 顶部 AI 分流复用 · ${preAi.model || preAi.engine || "vision"}${tierTag}${secTag}]${errTrace}\n` + JSON.stringify(preAi.data, null, 2);
          parsed = calibrateHjfShotParsed({
            ...preAi.data,
            engine: preAi.engine || "gemini-vision",
            model: preAi.model || "",
            tier: preAi.tier || "primary",
            fallbackUsed: !!preAi.fallbackUsed,
            providerLabel: preAi.providerLabel || "",
            elapsedMs: preAi.elapsedMs || 0,
            rawText: rawPreview
          });
        } else {
          // 优先走云端 AI 视觉结构化识别（/api/ocr-shot），离线或未配 Key 自动回退本地增强解析
          const cloudRes = await tryHjfCloudVisionOcr(f, ocrMode, msg => {
            statusEl.textContent = `[${k + 1}/${imgs.length}] ${msg}`;
          });
          if (cloudRes && cloudRes.ok && cloudRes.parsed) {
            parsed = cloudRes.parsed;
          } else {
            fallbackNote = cloudRes?.fallbackNote || "";
            const noteTag = fallbackNote ? `（云端跳过：${fallbackNote}）` : "";
            statusEl.textContent = `[${k + 1}/${imgs.length}] 💻 正在启动本地 OCR 引擎${noteTag}...`;
            const [Tesseract, img] = await Promise.all([ensureTesseractLoaded(), loadImageFromFile(f)]);
            const isPortraitPhoto = (img.height >= img.width * 0.92 && img.width >= 360);
            const showLocalProg = p => { statusEl.textContent = `[${k + 1}/${imgs.length}] ⏳ ${p}${noteTag}`; };

            if (ocrMode === "card" || (ocrMode === "auto" && isPortraitPhoto)) {
              statusEl.textContent = `[${k + 1}/${imgs.length}] ⏳ 正在检测是否为物料管制卡（1/2）${noteTag}...`;
              const topCanvas = bradleyPreprocessHjfCanvas(img, { x: 0, y: 0, w: 1, h: 0.52 }, 1500);
              const topRes = await recognizeHjfWithTimeout(Tesseract, topCanvas, "chi_sim+eng", { onProgress: showLocalProg });
              const topText = topRes?.data?.text || "";
              if (ocrMode === "card" || isHjfControlCardText(topText)) {
                statusEl.textContent = `[${k + 1}/${imgs.length}] 📇 识别为【物料管制卡】→ 正在精扫手写物料编码区（2/2）...`;
                let codeCrop = { x: 0.14, y: 0.24, w: 0.62, h: 0.20 };
                const ocrLines = Array.isArray(topRes?.data?.lines) ? topRes.data.lines : [];
                const hitLine = ocrLines.find(ln => /(?:Kode\s*Bahan|物资编码|物料编码)/i.test(ln.text || ""));
                if (hitLine && hitLine.bbox && topCanvas.height > 0) {
                  const padPx = 24;
                  const y0Norm = Math.max(0, ((hitLine.bbox.y0 - padPx) / (topCanvas.height - padPx * 2)) * 0.52 - 0.03);
                  const y1Norm = Math.min(0.55, ((hitLine.bbox.y1 - padPx) / (topCanvas.height - padPx * 2)) * 0.52 + 0.05);
                  if (y1Norm > y0Norm + 0.03) {
                    codeCrop = { x: 0.12, y: y0Norm, w: 0.70, h: Math.min(0.22, y1Norm - y0Norm) };
                  }
                }
                const codeCanvas = bradleyPreprocessHjfCanvas(img, codeCrop, 1500);
                const codeRes = await recognizeHjfWithTimeout(Tesseract, codeCanvas, "eng", { onProgress: showLocalProg });
                parsed = parseHjfControlCardFields(topText, codeRes?.data?.text || "");
                parsed.engine = "local-ocr";
                parsed.fallbackNote = fallbackNote;
              }
            }
            if (!parsed) {
              const canvas = preprocessHjfMaterialShotCanvas(img);
              statusEl.textContent = `[${k + 1}/${imgs.length}] ⏳ 正在本地识别表格${noteTag}...`;
              const res = await recognizeHjfWithTimeout(Tesseract, canvas, "chi_sim+eng", { onProgress: showLocalProg });
              const txt = res?.data?.text || "";
              parsed = (ocrMode === "auto" && isHjfControlCardText(txt))
                ? Object.assign(parseHjfControlCardFields(txt, txt), { engine: "local-ocr" })
                : parseHjfMaterialShotText(txt);
              parsed.fallbackNote = fallbackNote;
            }
          }
        }

        rawLogs.push((parsed.rawText || "").trim());
        rawEl.textContent = rawLogs.filter(Boolean).join("\n--- 下一张图片 ---\n") || "（未识别到文字）";

        // 物料管制卡：只填编码与物资，绝不自动乱填日期/部门/数量！
        if (!parsed.isControlCard) {
          if (parsed.meta.date && !dateIn.value) { dateIn.value = parsed.meta.date; markReq(dateIn, true); }
          if (parsed.meta.person && (!personIn.value || personSource === "auto")) {
            personIn.value = parsed.meta.person;
            personSource = "ocr";
          }
          if (parsed.meta.dept && !deptIn.value) {
            deptIn.value = parsed.meta.dept;
            markReq(deptIn, true);
            syncDeptToDefaultPerson(deptIn.value);
          } else if (deptIn.value) {
            syncDeptToDefaultPerson(deptIn.value);
          }
          if (parsed.meta.pickupFlag && !pickupIn.value) {
            pickupIn.value = parsed.meta.pickupFlag;
          }
        }

        parsed.rows.forEach(r => taskRows.push(r));
        renderRows();
        const isCloud = parsed.engine && parsed.engine !== "local-ocr";
        const isFreeBackup = parsed.tier === "backup-free";
        const modelLabel = parsed.model || parsed.engine || "AI 视觉";
        const secStr = parsed.elapsedMs ? ` · ${(parsed.elapsedMs / 1000).toFixed(1)}s` : "";
        const engBadge = isCloud
          ? (isFreeBackup
            ? `<span class="inline-block px-1.5 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[11px] font-bold mr-1.5" title="${escapeHtml(parsed.fallbackUsed ? "主模型额度受限，已自动切免费备用" : "免费视觉引擎")}">🆓 ${escapeHtml(modelLabel)}${secStr}${parsed.fallbackUsed ? "（免费备援）" : ""}</span>`
            : `<span class="inline-block px-1.5 py-0.5 rounded-full bg-blue-100 text-blue-700 text-[11px] font-bold mr-1.5">🤖 ${escapeHtml(modelLabel)}${secStr}</span>`)
          : `<span class="inline-block px-1.5 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[11px] font-bold mr-1.5" title="${escapeHtml(parsed.fallbackNote || "本地引擎")}">💻 本地引擎</span>`;
        statusEl.innerHTML = parsed.isControlCard
          ? `${engBadge}<span class="text-emerald-700">📇 已按【物料管制卡】提取编码与物资（共 ${taskRows.length} 条）— 请自行补填橙框中的「数量」与「部门」后生成</span>`
          : `${engBadge}<span class="text-emerald-700">✅ 识别完成（共 ${taskRows.length} 条任务）— 橙框空缺项自己补填，点右下角自动生成 14 列</span>`;
      } catch (err) {
        const reason = err?.message || String(err || "未知错误");
        const cloudHint = fallbackNote ? `；云端原因：${escapeHtml(fallbackNote)}` : "";
        statusEl.innerHTML = `<span class="text-rose-600">❌ 识别失败：${escapeHtml(reason)}${cloudHint}（可重新粘贴重试，或直接点「➕ 手动加一行」录入）</span>`;
      }
    }
  }

  const cleanup = () => {
    document.removeEventListener("keydown", onKey);
    document.removeEventListener("paste", onModalPaste);
    thumbUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch {} });
    overlay.remove();
  };
  const onKey = e => { if (e.key === "Escape") cleanup(); };
  const onModalPaste = e => {
    // 严格防误触：焦点在任意输入框或剪贴板带文本/Excel表格时，放行正常粘贴绝不加截图！
    const imgs = extractPureClipboardImages(e);
    if (imgs.length) {
      e.preventDefault();
      ingestImages(imgs);
    }
  };

  document.addEventListener("keydown", onKey);
  document.addEventListener("paste", onModalPaste);

  overlay.querySelector("#hjfShotCloseBtn").onclick = cleanup;
  overlay.querySelector("#hjfShotCancelBtn").onclick = cleanup;
  overlay.onclick = e => { if (e.target === overlay) cleanup(); };
  overlay.querySelector("#hjfShotPickBtn").onclick = () => fileIn.click();
  dropEl.onclick = e => { if (!e.target.closest("details")) fileIn.click(); };
  dropEl.ondragover = e => { e.preventDefault(); dropEl.classList.add("bg-blue-100"); };
  dropEl.ondragleave = () => dropEl.classList.remove("bg-blue-100");
  dropEl.ondrop = e => {
    e.preventDefault();
    dropEl.classList.remove("bg-blue-100");
    if (e.dataTransfer?.files?.length) ingestImages(e.dataTransfer.files);
  };
  fileIn.onchange = e => { if (e.target.files?.length) ingestImages(e.target.files); e.target.value = ""; };
  overlay.querySelector("#hjfShotTodayBtn").onclick = () => { dateIn.value = todayStr; markReq(dateIn, true); };
  overlay.querySelector("#hjfShotAddRowBtn").onclick = () => {
    taskRows.push({ code: "", name: "", spec: "", unit: "", qty: "", remark: "", dept: "", person: "", warehouse: "", pickupFlag: "", stockHint: "", candidates: [] });
    renderRows();
  };

  overlay.querySelector("#hjfShotSubmitBtn").onclick = () => {
    const valid = taskRows.filter(r => String(r.name || "").trim() || String(r.code || "").trim());
    if (!valid.length) return showToast("请至少识别或填写 1 条出库物资");
    const targetDate = dateIn.value.trim();
    if (!targetDate) { markReq(dateIn, true); dateIn.focus(); return showToast("请先填写业务日期（可点「填今日」）"); }
    const batchDept = deptIn.value.trim();
    const missingDeptIdx = valid.findIndex(r => !(String(r.dept || "").trim() || batchDept));
    if (missingDeptIdx >= 0) { markReq(deptIn, true); deptIn.focus(); return showToast("请填写领料部门/车间（整批或单行）"); }
    const missingQtyIdx = valid.findIndex(r => !String(r.qty || "").trim());
    if (missingQtyIdx >= 0) return showToast(`第 ${missingQtyIdx + 1} 行缺少「数量」，请补填后再生成`);

    const batchPerson = personIn.value.trim();
    const batchRem = remIn.value.trim();
    const batchPickup = pickupIn.value.trim();
    const appendMode = !!overlay.querySelector("#hjfShotAppend").checked;

    const existingWorkReal = appendMode ? (workRows || []).filter(r => r && !r._isBlank) : [];
    const baseOffset = existingWorkReal.length + 100;
    const generated = valid.map((r, idx) => {
      const rowDeptRaw = String(r.dept || "").trim() || batchDept;
      const rowPerson = String(r.person || "").trim() || batchPerson || (resolveHjfDefaultPersonsForDept(rowDeptRaw).persons[0] || "");
      const deptCfg = resolveDeptConfig(rowDeptRaw, rowPerson);
      return classifyRow({
        code: String(r.code || "").trim(),
        name: String(r.name || "").trim(),
        spec: String(r.spec || "").trim(),
        qty: String(r.qty || "").trim(),
        unit: String(r.unit || "").trim(),
        warehouse: String(r.warehouse || "").trim(),
        person: rowPerson,
        remark: String(r.remark || "").trim() || batchRem,
        usageCode: "",
        rawDept: rowDeptRaw,
        project: "",
        pickup: String(r.pickupFlag || "").trim() || batchPickup,
        special: ""
      }, deptCfg, targetDate, baseOffset + idx);
    });

    const dateInpMain = document.getElementById("dateInput");
    if (dateInpMain && !dateInpMain.value) dateInpMain.value = targetDate;

    workRows = sortAndInsertBlankRows([...existingWorkReal, ...generated]);
    masterRecords = mergeRecordsById(masterRecords, generated.map(it => ({ ...it })));
    persistAllState(true);
    refreshMasterDateOptions();
    switchPage("work");
    renderWorkTable();
    renderMasterTable();
    if (typeof renderHjfStockBadge === "function") renderHjfStockBadge();
    setStatusBox("ok", `📷 识单完成！已按 ${__LEDGER_CFG__.label} 14 列规则自动生成 <b>${generated.length}</b> 条出库物资并同步写入历史底表。`);
    showToast(`✅ 已自动生成 ${generated.length} 条 ${__LEDGER_CFG__.label} 14 列核算记录`);
    cleanup();
  };

  renderRows();
  if (initialFiles && initialFiles.length) ingestImages(initialFiles);
}

// 全局信息面板 / 弹窗统一「可点击单元格」一键复制引擎（覆盖请购审批、钢材换算、钢材底库、现存量、领料人映射等全部非主表信息面板）
document.addEventListener("click", e => {
  if (e.target.closest("button, a, input, select, textarea, label, [onclick], .hjf-sm-cp-code, .hjf-sm-cp-row, .hjf-sm-cp-cell")) return;
  if (window.getSelection && window.getSelection().toString().trim()) return;
  const td = e.target.closest("table:not(#workTable):not(#todayTable):not(#masterTable) tbody td");
  if (!td) return;
  if (td.querySelector("input, select, textarea, button")) return;
  const txt = (td.innerText || td.textContent || "").replace(/\s+/g, " ").trim();
  if (!txt || txt === "-") return;
  copyTextToClipboard(txt);
  td.classList.add("wb-cell-copied");
  clearTimeout(td._wbCopyTimer);
  td._wbCopyTimer = setTimeout(() => td.classList.remove("wb-cell-copied"), 750);
  showToast(`📋 已复制：${txt.length > 42 ? txt.slice(0, 42) + "…" : txt}`);
});


window.addEventListener("DOMContentLoaded", bootApp);

// =========================================================================
// 19. 零依赖 CJK 2-gram + 型号词元倒排索引（借鉴 FlexSearch，2万行 <3ms 检索）
// =========================================================================
(function attachWBFuzzyIndex() {
  if (typeof window === "undefined") return;
  function tokenize(text) {
    const s = String(text || "").toLowerCase().replace(/[\u3000\s]+/g, " ").trim();
    if (!s) return [];
    const tokens = new Set();
    // 1. 拉丁/数字型号词元（如 DN50, M12, 6104CD, 304, 05000123456）
    const latin = s.match(/[a-z0-9]{2,}/g) || [];
    for (const w of latin) {
      tokens.add(w);
      if (w.length >= 4) tokens.add(w.slice(0, 3));
    }
    // 2. 中文 2-gram（覆盖任意中文品名、用途、车间俗称）
    const cjkRuns = s.match(/[\u4e00-\u9fa5]+/g) || [];
    for (const run of cjkRuns) {
      if (run.length === 1) {
        tokens.add(run);
      } else {
        for (let i = 0; i < run.length - 1; i++) {
          tokens.add(run.slice(i, i + 2));
        }
      }
    }
    return Array.from(tokens);
  }

  function createIndex(items, getTextFn) {
    const postings = new Map();
    const list = Array.isArray(items) ? items : [];
    const fn = typeof getTextFn === "function"
      ? getTextFn
      : (it => `${it.code || ""} ${it.name || ""} ${it.spec || ""} ${it.loc || ""} ${it.remark || ""}`);
    for (let i = 0; i < list.length; i++) {
      const toks = tokenize(fn(list[i]));
      for (const tok of toks) {
        let bucket = postings.get(tok);
        if (!bucket) { bucket = []; postings.set(tok, bucket); }
        bucket.push(i);
      }
    }
    return {
      size: list.length,
      search(query, limit = 30) {
        const qToks = tokenize(query);
        if (!qToks.length) return [];
        const scores = new Map();
        for (const tok of qToks) {
          const ids = postings.get(tok);
          if (!ids) continue;
          const weight = tok.length >= 3 ? 3 : 2;
          for (let k = 0; k < ids.length; k++) {
            const idx = ids[k];
            scores.set(idx, (scores.get(idx) || 0) + weight);
          }
        }
        if (!scores.size) return [];
        return Array.from(scores.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, limit)
          .map(([idx, score]) => ({ item: list[idx], index: idx, score }));
      }
    };
  }

  window.WBFuzzyIndex = { tokenize, createIndex };

  // 被动观察 HJF/KPS/OST 14 列工作台手动改格热区（严格遵守 5 次重复铁律，单次纠错绝不自动激活）
  if (typeof document !== "undefined" && !window.__wbWorkGridMemBound) {
    window.__wbWorkGridMemBound = true;
    document.addEventListener("focusin", e => {
      const inp = e.target;
      if (!inp || inp.tagName !== "INPUT") return;
      const td = inp.closest && inp.closest('td[data-grid="work"][data-r][data-c]');
      if (!td) return;
      inp.dataset.wbMemOld = String(inp.value || "").trim();
      inp.dataset.wbMemR = td.dataset.r;
      inp.dataset.wbMemC = td.dataset.c;
    });
    document.addEventListener("focusout", e => {
      const inp = e.target;
      if (!inp || inp.tagName !== "INPUT" || inp.dataset.wbMemR == null) return;
      try {
        const mem = window.WB?.Memory || window.parent?.WB?.Memory;
        if (!mem || typeof mem.observeEdit !== "function") return;
        const oldVal = String(inp.dataset.wbMemOld || "").trim();
        const newVal = String(inp.value || "").trim();
        if (!newVal || newVal === oldVal) return;
        const rIdx = Number(inp.dataset.wbMemR);
        const cIdx = Number(inp.dataset.wbMemC);
        const key = (typeof COLS_14 !== "undefined" && COLS_14[cIdx]) ? COLS_14[cIdx] : `col_${cIdx}`;
        const row = (typeof workRows !== "undefined" && Array.isArray(workRows)) ? workRows[rIdx] : null;
        const modId = `mod_${(__LEDGER_CFG__ && __LEDGER_CFG__.module) || "hjf"}_embed`;
        if (key === "warehouse" && row && (row.code || row.name)) {
          const obs = mem.observeEdit({ field: "mat_to_wh", fromVal: row.code || row.name, toVal: newVal, modId });
          if (obs && obs.promoted && typeof showToast === "function") showToast(`🧠 已自动记忆常用仓（重复5次）：「${row.code || row.name}」→「${newVal}」`);
        } else if (key === "code" && row && row.name) {
          const obs = mem.observeEdit({ field: "name_to_code", fromVal: row.name, toVal: newVal, modId });
          if (obs && obs.promoted && typeof showToast === "function") showToast(`🧠 已自动记忆编码（重复5次）：「${row.name}」→「${newVal}」`);
        } else if (key === "person" && row && row.dept) {
          mem.observeEdit({ field: "dept_person", fromVal: `${(__LEDGER_CFG__?.label || "HJF")}:${row.dept}`, toVal: newVal, modId });
        } else if (key === "remark" && row && row.dept && (row.code || row.name)) {
          mem.observeEdit({ field: "mat_remark", fromVal: `${row.dept}::${row.code || row.name}`, toVal: newVal, modId });
        } else {
          mem.observeEdit({ field: `cell_${key}`, fromVal: oldVal || `${row?.name || key}`, toVal: newVal, modId });
        }
      } catch {}
    });
  }

  // =========================================================================
  // 全站垃圾桶自动拦截 & 一键静默/跳回恢复（自动覆盖 HJF / KPS / OST 三家嵌套页）
  // =========================================================================
  if (typeof window !== "undefined" && !window.__wbEmbedTrashBound) {
    window.__wbEmbedTrashBound = true;
    const cfg = window.__LEDGER_CFG__ || { module: "hjf", label: "HJF" };
    const modId = cfg.module === "ost_vnext" ? "mod_ost_embed" : (cfg.module === "kps" ? "mod_kps_embed" : "mod_hjf_embed");
    const modLabel = cfg.module === "ost_vnext" ? "OST 核算(新)" : (cfg.module === "kps" ? "KPS 领料核算" : "HJF 出库核算");
    const company = cfg.label || "HJF";

    const getTrash = () => {
      try { return (window.WB && window.WB.Trash) || (window.parent && window.parent.WB && window.parent.WB.Trash) || null; }
      catch (_) { return null; }
    };
    const clone = (x) => { try { return JSON.parse(JSON.stringify(x)); } catch (_) { return x; } };
    const summarizeRows = (rows) => {
      const real = (rows || []).filter(r => r && !r._isBlank);
      return real.slice(0, 4).map(r => {
        const core = r.row || r;
        return `${core.dept ? core.dept + ':' : ''}${core.name || core.code || '空行'}${core.qty ? '×' + core.qty : ''}`;
      }).join('、') + (real.length > 4 ? ` 等${real.length}条` : '');
    };
    const pushTrash = (entry) => {
      const T = getTrash();
      if (!T || typeof T.push !== "function") return;
      T.push({ modId, modLabel, company, ...entry });
    };

    const wrapFn = (fnName, handler) => {
      const orig = window[fnName];
      if (typeof orig !== "function" || orig.__wbTrashWrapped) return;
      const wrapped = function (...args) {
        return handler(orig, this, args);
      };
      wrapped.__wbTrashWrapped = true;
      window[fnName] = wrapped;
    };

    // 1) 工作台删行（同步删底表）
    wrapFn("deleteSelectedWorkRows", (orig, ctx, args) => {
      const beforeWork = (typeof workRows !== "undefined" && Array.isArray(workRows)) ? workRows.map(r => clone(r)) : [];
      const beforeMaster = (typeof masterRecords !== "undefined" && Array.isArray(masterRecords)) ? masterRecords.map(r => clone(r)) : [];
      const res = orig.apply(ctx, args);
      const afterWorkIds = new Set((typeof workRows !== "undefined" ? workRows : []).map(r => r && r._id).filter(Boolean));
      const removedWork = beforeWork.filter(r => r && !r._isBlank && (!r._id || !afterWorkIds.has(r._id)));
      const afterMasterIds = new Set((typeof masterRecords !== "undefined" ? masterRecords : []).map(r => r && r._id).filter(Boolean));
      const removedMaster = beforeMaster.filter(r => r && r._id && !afterMasterIds.has(r._id));
      if (removedWork.length || removedMaster.length) {
        const refRows = removedWork.length ? removedWork : removedMaster;
        pushTrash({
          category: "work_rows",
          title: `工作台删除 ${refRows.length} 行物资`,
          summary: summarizeRows(refRows),
          count: refRows.length,
          restoreAction: "ledger_work_rows",
          locateHint: { subTab: "work", rowIds: refRows.map(r => r._id).filter(Boolean), date: refRows[0]?.date || "" },
          payload: { workRows: removedWork, masterRows: removedMaster }
        });
      }
      return res;
    });

    // 2) 工作台「不开/去掉」
    wrapFn("cancelSelectedWorkRows", async (orig, ctx, args) => {
      const beforeWork = (typeof workRows !== "undefined" && Array.isArray(workRows)) ? workRows.map(r => clone(r)) : [];
      const beforeMaster = (typeof masterRecords !== "undefined" && Array.isArray(masterRecords)) ? masterRecords.map(r => clone(r)) : [];
      const beforeProc = (typeof procApprovals !== "undefined" && Array.isArray(procApprovals)) ? procApprovals.map(p => clone(p)) : [];
      const res = await orig.apply(ctx, args);
      const afterWorkIds = new Set((typeof workRows !== "undefined" ? workRows : []).map(r => r && r._id).filter(Boolean));
      const removedWork = beforeWork.filter(r => r && !r._isBlank && (!r._id || !afterWorkIds.has(r._id)));
      const afterMasterIds = new Set((typeof masterRecords !== "undefined" ? masterRecords : []).map(r => r && r._id).filter(Boolean));
      const removedMaster = beforeMaster.filter(r => r && r._id && !afterMasterIds.has(r._id));
      const afterProcIds = new Set((typeof procApprovals !== "undefined" ? procApprovals : []).map(p => p && p.id).filter(Boolean));
      const removedProc = beforeProc.filter(p => p && p.id && !afterProcIds.has(p.id));
      if (removedWork.length || removedMaster.length || removedProc.length) {
        const refRows = removedWork.length ? removedWork : removedMaster;
        pushTrash({
          category: "cancel_rows",
          title: `工作台去掉（不开单）${refRows.length || removedProc.length} 项`,
          summary: summarizeRows(refRows.length ? refRows : removedProc),
          count: refRows.length || removedProc.length,
          restoreAction: "ledger_cancel_rows",
          locateHint: { subTab: "work", rowIds: refRows.map(r => r._id).filter(Boolean) },
          payload: { workRows: removedWork, masterRows: removedMaster, procItems: removedProc }
        });
      }
      return res;
    });

    // 3) 今日汇总表删行
    wrapFn("deleteSelectedTodayRows", (orig, ctx, args) => {
      const beforeMaster = (typeof masterRecords !== "undefined" && Array.isArray(masterRecords)) ? masterRecords.map(r => clone(r)) : [];
      const res = orig.apply(ctx, args);
      const afterIds = new Set((typeof masterRecords !== "undefined" ? masterRecords : []).map(r => r && r._id).filter(Boolean));
      const removed = beforeMaster.filter(r => r && r._id && !afterIds.has(r._id));
      if (removed.length) {
        pushTrash({
          category: "today_rows",
          title: `今日汇总表删除 ${removed.length} 条记录`,
          summary: summarizeRows(removed),
          count: removed.length,
          restoreAction: "ledger_master_rows",
          locateHint: { subTab: "today", rowIds: removed.map(r => r._id).filter(Boolean), date: removed[0]?.date || "" },
          payload: { masterRows: removed }
        });
      }
      return res;
    });

    // 4) 历史底表删行
    wrapFn("deleteSelectedMasterRows", (orig, ctx, args) => {
      const beforeMaster = (typeof masterRecords !== "undefined" && Array.isArray(masterRecords)) ? masterRecords.map(r => clone(r)) : [];
      const res = orig.apply(ctx, args);
      const afterIds = new Set((typeof masterRecords !== "undefined" ? masterRecords : []).map(r => r && r._id).filter(Boolean));
      const removed = beforeMaster.filter(r => r && r._id && !afterIds.has(r._id));
      if (removed.length) {
        pushTrash({
          category: "master_rows",
          title: `历史底表删除 ${removed.length} 条记录`,
          summary: summarizeRows(removed),
          count: removed.length,
          restoreAction: "ledger_master_rows",
          locateHint: { subTab: "master", rowIds: removed.map(r => r._id).filter(Boolean), date: removed[0]?.date || "" },
          payload: { masterRows: removed }
        });
      }
      return res;
    });

    // 5) 清空当日 / 清理 7 天前旧底表
    ["clearMasterBySelectedDate", "pruneMasterKeepRecent7Days"].forEach(fn => {
      wrapFn(fn, (orig, ctx, args) => {
        const beforeMaster = (typeof masterRecords !== "undefined" && Array.isArray(masterRecords)) ? masterRecords.map(r => clone(r)) : [];
        const selDate = document.getElementById("masterDateFilter")?.value || "";
        const res = orig.apply(ctx, args);
        const afterIds = new Set((typeof masterRecords !== "undefined" ? masterRecords : []).map(r => r && r._id).filter(Boolean));
        const removed = beforeMaster.filter(r => r && (!r._id || !afterIds.has(r._id)));
        if (removed.length) {
          pushTrash({
            category: "master_clear",
            title: fn === "clearMasterBySelectedDate" ? `清空 ${selDate || "当日"} 底表 ${removed.length} 条` : `清理 7 天前旧底表 ${removed.length} 条`,
            summary: summarizeRows(removed),
            count: removed.length,
            restoreAction: "ledger_master_rows",
            locateHint: { subTab: "master", date: selDate !== "ALL" ? selDate : (removed[0]?.date || ""), rowIds: removed.slice(0, 10).map(r => r._id).filter(Boolean) },
            payload: { masterRows: removed }
          });
        }
        return res;
      });
    });

    // 6) 清空全部后台数据（第二次确认真正清空时才记录）
    wrapFn("clearAllMasterConfirm", (orig, ctx, args) => {
      const beforeWork = (typeof workRows !== "undefined" && Array.isArray(workRows)) ? workRows.filter(r => r && !r._isBlank).map(r => clone(r)) : [];
      const beforeMaster = (typeof masterRecords !== "undefined" && Array.isArray(masterRecords)) ? masterRecords.map(r => clone(r)) : [];
      const res = orig.apply(ctx, args);
      if ((beforeMaster.length > 0 || beforeWork.length > 0) && Array.isArray(masterRecords) && masterRecords.length === 0 && Array.isArray(workRows) && workRows.length === 0) {
        pushTrash({
          category: "clear_all",
          title: `清空全部后台底表（底表 ${beforeMaster.length} 条 / 工作台 ${beforeWork.length} 行）`,
          summary: summarizeRows(beforeMaster.length ? beforeMaster : beforeWork),
          count: beforeMaster.length + beforeWork.length,
          restoreAction: "ledger_clear_all",
          locateHint: { subTab: "master" },
          payload: { workRows: beforeWork, masterRows: beforeMaster }
        });
      }
      return res;
    });

    // 7) 第 3 页请购/未开单删除与清空
    ["deleteProcItem", "clearApprovedProc", "clearRejectedProc"].forEach(fn => {
      wrapFn(fn, async (orig, ctx, args) => {
        const beforeProc = (typeof procApprovals !== "undefined" && Array.isArray(procApprovals)) ? procApprovals.map(p => clone(p)) : [];
        const res = await orig.apply(ctx, args);
        const afterIds = new Set((typeof procApprovals !== "undefined" ? procApprovals : []).map(p => p && p.id).filter(Boolean));
        const removed = beforeProc.filter(p => p && p.id && !afterIds.has(p.id));
        if (removed.length) {
          pushTrash({
            category: "proc_items",
            title: fn === "deleteProcItem" ? `删除请购/未开单记录 1 条` : `清空请购追踪记录 ${removed.length} 条`,
            summary: summarizeRows(removed),
            count: removed.length,
            restoreAction: "ledger_proc_items",
            locateHint: { subTab: "proc", rowIds: removed.map(p => p.id) },
            payload: { procItems: removed }
          });
        }
        return res;
      });
    });

    // 8) 清空不在帐/在账现存量 & 钢材折算表 & 钢材字典
    wrapFn("clearOffStockItems", (orig, ctx, args) => {
      const before = (typeof offStockItems !== "undefined" && Array.isArray(offStockItems)) ? clone(offStockItems) : [];
      const res = orig.apply(ctx, args);
      if (before.length && typeof offStockItems !== "undefined" && offStockItems.length === 0) {
        pushTrash({
          category: "off_stock",
          title: `清空不在帐现存量（${before.length} 条）`,
          summary: before.slice(0, 3).map(x => x.name || x.code).filter(Boolean).join("、"),
          count: before.length,
          restoreAction: "ledger_off_stock",
          locateHint: { subTab: "work" },
          payload: { offStockItems: before }
        });
      }
      return res;
    });

    wrapFn("clearHjfStockBase", async (orig, ctx, args) => {
      const before = (typeof hjfStockBase !== "undefined" && Array.isArray(hjfStockBase)) ? clone(hjfStockBase) : [];
      const res = await orig.apply(ctx, args);
      if (before.length && typeof hjfStockBase !== "undefined" && hjfStockBase.length === 0) {
        pushTrash({
          category: "stock_base",
          title: `清空 ${company} 在账现存量（${before.length} 个编码）`,
          summary: before.slice(0, 4).map(x => `${x.code || ""} ${x.name || ""}`.trim()).join("、"),
          count: before.length,
          restoreAction: "ledger_stock_base",
          locateHint: { subTab: "work" },
          payload: { stockItems: before }
        });
      }
      return res;
    });

    wrapFn("clearSteelCalcRows", (orig, ctx, args) => {
      const before = Array.isArray(steelCalcRows) ? clone(steelCalcRows) : [];
      const res = orig.apply(ctx, args);
      if (before.length && steelCalcRows.length === 0) {
        pushTrash({
          category: "steel_calc",
          title: `清空钢材折算列表（${before.length} 条）`,
          summary: before.slice(0, 4).map(x => `${x.name || x.code}`).join("、"),
          count: before.length,
          restoreAction: "ledger_steel_calc",
          locateHint: { subTab: "work" },
          payload: { items: before }
        });
      }
      return res;
    });

    function flashHighlightRow(tr) {
      if (!tr) return;
      try {
        tr.scrollIntoView({ behavior: "smooth", block: "center" });
        const prevBg = tr.style.backgroundColor;
        const prevOutline = tr.style.outline;
        tr.style.transition = "background-color 0.3s ease, outline 0.3s ease";
        tr.style.backgroundColor = "#bbf7d0";
        tr.style.outline = "2.5px solid #059669";
        setTimeout(() => {
          tr.style.backgroundColor = prevBg || "";
          tr.style.outline = prevOutline || "";
        }, 2800);
      } catch (_) {}
    }

    // 统一恢复入口：由父页面 WB.Trash 调度（支持静默恢复 jump=false 与 恢复并跳回定位 jump=true）
    window.__wbRestoreFromTrash = async function (item, opts = {}) {
      const jump = !!(opts && opts.jump);
      const act = item && item.restoreAction;
      const p = (item && item.payload) || {};
      const hint = (item && item.locateHint) || {};

      const mergeById = (arr, incoming, idKey = "_id") => {
        const existingIds = new Set((arr || []).map(x => x && x[idKey]).filter(Boolean));
        const toAdd = (incoming || []).filter(x => x && (!x[idKey] || !existingIds.has(x[idKey])));
        return [...(arr || []), ...toAdd];
      };

      if (act === "ledger_work_rows" || act === "ledger_cancel_rows" || act === "ledger_clear_all") {
        if (Array.isArray(p.workRows) && p.workRows.length && typeof workRows !== "undefined") {
          const curReal = (workRows || []).filter(r => r && !r._isBlank);
          const mergedWork = mergeById(curReal, p.workRows, "_id");
          workRows = typeof sortAndInsertBlankRows === "function" ? sortAndInsertBlankRows(mergedWork) : mergedWork;
        }
        if (Array.isArray(p.masterRows) && p.masterRows.length && typeof masterRecords !== "undefined") {
          masterRecords = mergeById(masterRecords, p.masterRows, "_id");
        }
        if (Array.isArray(p.procItems) && p.procItems.length && typeof procApprovals !== "undefined") {
          procApprovals = mergeById(procApprovals, p.procItems, "id");
          if (typeof persistProcApprovals === "function") await persistProcApprovals();
        }
        if (typeof persistAllState === "function") persistAllState(true);
        if (typeof renderWorkTable === "function") renderWorkTable();
        if (typeof renderTodayTable === "function") renderTodayTable();
        if (typeof refreshMasterDateOptions === "function") refreshMasterDateOptions();
        if (typeof renderMasterTable === "function") renderMasterTable();
        if (typeof renderHjfStockBadge === "function") renderHjfStockBadge();
      } else if (act === "ledger_master_rows") {
        if (Array.isArray(p.masterRows) && p.masterRows.length && typeof masterRecords !== "undefined") {
          masterRecords = mergeById(masterRecords, p.masterRows, "_id");
        }
        if (typeof persistAllState === "function") persistAllState(true);
        if (typeof refreshMasterDateOptions === "function") refreshMasterDateOptions();
        if (typeof renderTodayTable === "function") renderTodayTable();
        if (typeof renderMasterTable === "function") renderMasterTable();
        if (typeof renderHjfStockBadge === "function") renderHjfStockBadge();
      } else if (act === "ledger_proc_items") {
        if (Array.isArray(p.procItems) && p.procItems.length && typeof procApprovals !== "undefined") {
          procApprovals = mergeById(procApprovals, p.procItems, "id");
          if (typeof persistProcApprovals === "function") await persistProcApprovals();
          if (typeof renderProcTable === "function") renderProcTable();
        }
      } else if (act === "ledger_off_stock") {
        if (Array.isArray(p.offStockItems) && typeof offStockItems !== "undefined") {
          offStockItems = clone(p.offStockItems);
          if (typeof saveOffStockItems === "function") saveOffStockItems();
          if (typeof renderOffStockBadge === "function") renderOffStockBadge();
        }
      } else if (act === "ledger_stock_base") {
        if (Array.isArray(p.stockItems) && typeof hjfStockBase !== "undefined") {
          hjfStockBase = clone(p.stockItems);
          if (typeof persistHjfStockBase === "function") await persistHjfStockBase();
          if (typeof renderHjfStockBadge === "function") renderHjfStockBadge();
        }
      } else if (act === "ledger_steel_calc") {
        if (Array.isArray(p.items)) {
          steelCalcRows = mergeById(steelCalcRows, p.items, "id");
          if (typeof renderSteelCalcTable === "function") renderSteelCalcTable();
        }
      } else {
        return { ok: false, msg: "未知的出库恢复类型" };
      }

      if (jump) {
        const sub = hint.subTab || "work";
        if (typeof switchPage === "function") switchPage(sub);
        if (sub === "master" && hint.date) {
          const sel = document.getElementById("masterDateFilter");
          if (sel && sel.value !== "ALL" && sel.value !== hint.date) {
            sel.value = Array.from(sel.options).some(o => o.value === hint.date) ? hint.date : "ALL";
            if (typeof renderMasterTable === "function") renderMasterTable();
          }
        }
        setTimeout(() => {
          const ids = new Set(Array.isArray(hint.rowIds) ? hint.rowIds : []);
          let targetTr = null;
          if (sub === "work" && typeof workRows !== "undefined") {
            const idx = workRows.findIndex(r => r && ids.has(r._id));
            if (idx >= 0) targetTr = document.querySelector(`#workTbody tr:nth-child(${idx + 1})`);
          } else if (sub === "today" && typeof todayViewRows !== "undefined") {
            const idx = todayViewRows.findIndex(r => r && ids.has(r._id));
            if (idx >= 0) targetTr = document.querySelector(`#todayTbody tr:nth-child(${idx + 1})`);
          } else if (sub === "master" && typeof masterViewRows !== "undefined") {
            const idx = masterViewRows.findIndex(r => r && ids.has(r._id));
            if (idx >= 0) {
              if (typeof window.__wbEnsureMasterRow === "function") window.__wbEnsureMasterRow(idx);
              targetTr = document.querySelector(`#masterTbody tr:nth-child(${idx + 1})`);
            }
          } else if (sub === "proc") {
            targetTr = document.querySelector("#procTbody tr");
          }
          if (targetTr) flashHighlightRow(targetTr);
        }, 180);
      }

      return { ok: true, msg: `${modLabel}：${item.title}` };
    };
  }

  // =========================================================================
  // 极速性能引擎（统一加速 HJF / KPS / OST 工作台与万行历史底表，消除卡顿）
  // 1. persistAllState 异步防抖写库 + 跳过未变更大型现存量/月度缓存的重复序列化
  // 2. renderMasterTable 隐藏页签跳过渲染 + 首屏分片 250 行 + 滚底自动无缝续载 + 搜索防抖
  // 3. applySelectionStyles 精准缓存已选格 O(k) 局部更新，取消全表 querySelectorAll 扫描
  // =========================================================================
  if (typeof window !== "undefined" && !window.__wbPerfEngineBound) {
    window.__wbPerfEngineBound = true;

    // 1) 非阻塞防抖持久化（避免每次改 1 个格就同步序列化 5~10MB 全量 JSON 卡死主线程）
    if (typeof window.persistAllState === "function" && typeof STORAGE_KEYS !== "undefined") {
      let _saveTimer = 0;
      let _histTimer = 0;
      let _cloudTimer = 0;
      let _pendingCloud = false;
      let _dirtyAll = false;
      let _lastOffRef = null, _lastOffLen = -1;
      let _lastP3Ref = null, _lastP3Len = -1;
      let _lastGd1Ref = null, _lastGd1Len = -1;
      let _lastSnapKeys = "";

      const flushKvNow = () => {
        if (_saveTimer) { clearTimeout(_saveTimer); _saveTimer = 0; }
        if (!_dirtyAll) return;
        _dirtyAll = false;
        try {
          if (typeof saveKv === "function") {
            if (typeof masterRecords !== "undefined") saveKv(STORAGE_KEYS.MASTER, masterRecords);
            if (typeof workRows !== "undefined") saveKv(STORAGE_KEYS.WORK, workRows);
            if (typeof customPersonMaps !== "undefined") saveKv(STORAGE_KEYS.CUSTOM_MAP, customPersonMaps);
            if (typeof offStockItems !== "undefined" && (offStockItems !== _lastOffRef || offStockItems.length !== _lastOffLen)) {
              _lastOffRef = offStockItems; _lastOffLen = offStockItems.length;
              saveKv(STORAGE_KEYS.OFF_STOCK, offStockItems);
            }
            if (typeof p3Items !== "undefined" && (p3Items !== _lastP3Ref || p3Items.length !== _lastP3Len)) {
              _lastP3Ref = p3Items; _lastP3Len = p3Items.length;
              saveKv(STORAGE_KEYS.P3, p3Items);
            }
            if (typeof gd1Items !== "undefined" && (gd1Items !== _lastGd1Ref || gd1Items.length !== _lastGd1Len)) {
              _lastGd1Ref = gd1Items; _lastGd1Len = gd1Items.length;
              saveKv(STORAGE_KEYS.GD1, gd1Items);
            }
            if (typeof deptFileSnapshots !== "undefined" && STORAGE_KEYS.DEPT_SNAPSHOTS) {
              const sk = Object.keys(deptFileSnapshots || {}).map(k => `${k}:${(deptFileSnapshots[k]?.rows || []).length}`).join("|");
              if (sk !== _lastSnapKeys) {
                _lastSnapKeys = sk;
                saveKv(STORAGE_KEYS.DEPT_SNAPSHOTS, deptFileSnapshots);
                if (typeof renderDeptSnapshotStatus === "function") renderDeptSnapshotStatus();
              }
            }
          }
        } catch (_) {}
      };

      const flushCloudNow = () => {
        if (_cloudTimer) { clearTimeout(_cloudTimer); _cloudTimer = 0; }
        if (!_pendingCloud) return;
        _pendingCloud = false;
        try {
          if (typeof window.__pushToCloudDb === "function" && typeof buildCloudPayload === "function") {
            window.__pushToCloudDb(buildCloudPayload());
          }
        } catch (_) {}
      };

      window.persistAllState = function fastPersistAllState(pushCloud = true) {
        _dirtyAll = true;
        if (typeof updateLedgerBadge === "function") updateLedgerBadge();
        clearTimeout(_saveTimer);
        _saveTimer = setTimeout(flushKvNow, 300);

        // 历史撤回快照防抖 + 限制栈深上限 15 步，减少内存占用
        clearTimeout(_histTimer);
        _histTimer = setTimeout(() => {
          _histTimer = 0;
          try {
            if (typeof recordHjfHistorySnapshot === "function") {
              recordHjfHistorySnapshot(false);
              if (typeof hjfHistoryStack !== "undefined" && Array.isArray(hjfHistoryStack) && hjfHistoryStack.length > 15) {
                const cut = hjfHistoryStack.length - 15;
                hjfHistoryStack.splice(0, cut);
                if (typeof hjfHistoryIdx !== "undefined") hjfHistoryIdx = Math.max(0, hjfHistoryIdx - cut);
              }
            }
          } catch (_) {}
        }, 420);

        if (pushCloud) {
          _pendingCloud = true;
          clearTimeout(_cloudTimer);
          _cloudTimer = setTimeout(flushCloudNow, 550);
        }
      };

      if (typeof window.addEventListener === "function") {
        window.addEventListener("beforeunload", () => { flushKvNow(); flushCloudNow(); });
      }
      if (typeof document !== "undefined" && typeof document.addEventListener === "function") {
        document.addEventListener("visibilitychange", () => {
          if (document.visibilityState === "hidden") { flushKvNow(); flushCloudNow(); }
        });
      }
    }

    // 2) 底表极速分片渲染 + 隐藏页签延迟渲染 + 滚底自动续载 + 搜索防抖
    if (typeof window.renderMasterTable === "function") {
      const MASTER_CHUNK = 250;
      let _renderedCount = 0;
      let _masterDirty = false;
      let _scrollBound = false;

      const buildMasterRowHtml = (row, rIdx, keys) => {
        const cls = row._isBlank ? "blank-sep-row" : "hover:bg-blue-50/40";
        let tds = "";
        for (let cIdx = 0; cIdx < keys.length; cIdx++) {
          const k = keys[cIdx];
          const extra = k === "date"
            ? " text-blue-700 font-medium"
            : ((k === "code" && row._pgHit) ? " pg-hit-badge" : ((k === "warehouse" && row._whCorrected) ? " wh-corrected-badge" : ""));
          tds += `<td data-grid="master" data-r="${rIdx}" data-c="${cIdx}" class="px-2.5 py-1.5${extra}">${escapeHtml(row[k])}</td>`;
        }
        return `<tr class="${cls}"><td data-rowidx="${rIdx}" class="row-idx-cell px-2 py-1.5 text-center text-slate-400 select-none">${rIdx + 1}</td>${tds}</tr>`;
      };

      const removeMoreRow = (tbody) => {
        const old = tbody && tbody.querySelector("tr[data-wb-more-row]");
        if (old) old.remove();
      };

      const renderMoreRow = (tbody, total) => {
        removeMoreRow(tbody);
        if (_renderedCount >= total) return;
        const tr = document.createElement("tr");
        tr.setAttribute("data-wb-more-row", "1");
        tr.innerHTML = `<td colspan="16" class="text-center py-2.5 bg-slate-50 border-t border-slate-200 text-xs text-slate-600">
          已加载 <b>${_renderedCount}</b> / <b>${total}</b> 行
          <button type="button" data-wb-more="chunk" class="ml-2 px-2.5 py-1 rounded bg-blue-600 hover:bg-blue-700 text-white font-semibold">+250 行</button>
          <button type="button" data-wb-more="all" class="ml-1.5 px-2.5 py-1 rounded bg-white hover:bg-slate-100 border border-slate-300 text-slate-700 font-semibold">全部展开</button>
        </td>`;
        tr.querySelector('[data-wb-more="chunk"]').onclick = () => appendMasterChunk(MASTER_CHUNK);
        tr.querySelector('[data-wb-more="all"]').onclick = () => appendMasterChunk(total - _renderedCount);
        tbody.appendChild(tr);
      };

      const appendMasterChunk = (count) => {
        const tbody = document.getElementById("masterTbody");
        if (!tbody || typeof masterViewRows === "undefined") return;
        const total = masterViewRows.length;
        if (_renderedCount >= total) return;
        const keys = typeof getGridKeys === "function" ? getGridKeys("master") : ["date", ...COLS_14];
        const end = Math.min(total, _renderedCount + Math.max(1, count));
        removeMoreRow(tbody);
        const parts = [];
        for (let i = _renderedCount; i < end; i++) {
          parts.push(buildMasterRowHtml(masterViewRows[i], i, keys));
        }
        tbody.insertAdjacentHTML("beforeend", parts.join(""));
        _renderedCount = end;
        renderMoreRow(tbody, total);
      };

      window.__wbEnsureMasterRow = (targetIdx) => {
        if (typeof masterViewRows === "undefined") return;
        if (targetIdx >= _renderedCount) {
          appendMasterChunk(targetIdx - _renderedCount + 40);
        }
      };

      const bindMasterAutoScroll = () => {
        if (_scrollBound) return;
        const tbody = document.getElementById("masterTbody");
        const scroller = tbody && tbody.closest(".overflow-auto, .overflow-x-auto, .overflow-y-auto");
        if (!scroller) return;
        _scrollBound = true;
        scroller.addEventListener("scroll", () => {
          if (typeof masterViewRows === "undefined" || _renderedCount >= masterViewRows.length) return;
          if (scroller.scrollTop + scroller.clientHeight >= scroller.scrollHeight - 260) {
            appendMasterChunk(MASTER_CHUNK);
          }
        }, { passive: true });
      };

      window.renderMasterTable = function fastRenderMasterTable(forceNow = false) {
        const pageMaster = document.getElementById("pageMaster");
        if (!forceNow && pageMaster && pageMaster.classList.contains("hidden")) {
          _masterDirty = true;
          return;
        }
        _masterDirty = false;
        if (typeof initMasterHeaderControls === "function") initMasterHeaderControls();
        const tbody = document.getElementById("masterTbody");
        if (!tbody) return;
        const keys = typeof getGridKeys === "function" ? getGridKeys("master") : ["date", ...COLS_14];
        const totalReal = masterRecords.filter(r => !r._isBlank).length;

        let filtered;
        if (typeof getMasterFilteredPool === "function") {
          filtered = getMasterFilteredPool();
          if (typeof masterTableUi !== "undefined" && masterTableUi.colFilters) {
            Object.entries(masterTableUi.colFilters).forEach(([cStr, set]) => {
              if (!set || !set.size) return;
              const key = keys[Number(cStr)];
              if (!key) return;
              filtered = filtered.filter(r => set.has(getMasterCellValStr(r, key) || "__BLANK__"));
            });
          }
          const hasCustomSort = typeof masterTableUi !== "undefined" && masterTableUi.sortCol >= 0 && masterTableUi.sortDir;
          const hasColFilter = typeof masterTableUi !== "undefined" && Object.keys(masterTableUi.colFilters || {}).length > 0;
          if (hasCustomSort) {
            const sKey = keys[masterTableUi.sortCol];
            const mul = masterTableUi.sortDir === "asc" ? 1 : -1;
            masterViewRows = [...filtered].sort((a, b) => {
              const va = getMasterCellValStr(a, sKey);
              const vb = getMasterCellValStr(b, sKey);
              if (!va && !vb) return 0;
              if (!va) return 1;
              if (!vb) return -1;
              if (sKey === "qty") return ((parseQtyValue(va) || 0) - (parseQtyValue(vb) || 0)) * mul;
              return va.localeCompare(vb, "zh-CN") * mul;
            });
          } else if ((typeof masterTableUi !== "undefined" && masterTableUi.hideBlank) || hasColFilter) {
            masterViewRows = sortAndInsertBlankRows(filtered).filter(r => !r._isBlank);
          } else {
            masterViewRows = sortAndInsertBlankRows(filtered);
          }
          if (typeof syncMasterHeaderUi === "function") syncMasterHeaderUi();
          if (typeof updateMasterStatusBar === "function") {
            updateMasterStatusBar(masterViewRows.filter(r => !r._isBlank).length, totalReal);
          }
        } else {
          // KPS 简化路径
          const dateFilter = document.getElementById("masterDateFilter")?.value || "ALL";
          const kw = kText(document.getElementById("masterSearchInput")?.value).toLowerCase();
          filtered = masterRecords.filter(r => !r._isBlank);
          if (dateFilter !== "ALL") filtered = filtered.filter(r => (r.date || "未标注日期") === dateFilter);
          if (kw) {
            filtered = filtered.filter(r =>
              `${r.date} ${r.dept} ${r.person} ${r.warehouse} ${r.code} ${r.name} ${r.usage} ${r.remark}`.toLowerCase().includes(kw)
            );
          }
          masterViewRows = sortAndInsertBlankRows(filtered);
        }

        if (masterViewRows.length === 0) {
          _renderedCount = 0;
          tbody.innerHTML = `<tr><td colspan="16" class="text-center py-8 text-slate-400">暂无数据</td></tr>`;
          return;
        }

        const firstEnd = Math.min(masterViewRows.length, MASTER_CHUNK);
        const parts = [];
        for (let i = 0; i < firstEnd; i++) {
          parts.push(buildMasterRowHtml(masterViewRows[i], i, keys));
        }
        tbody.innerHTML = parts.join("");
        _renderedCount = firstEnd;
        renderMoreRow(tbody, masterViewRows.length);
        bindMasterAutoScroll();
        if (typeof applySelectionStyles === "function") applySelectionStyles("master");
      };

      // 切到 master 页签时若存在未渲染脏数据立即刷新
      if (typeof window.switchPage === "function") {
        const origSwitchPage = window.switchPage;
        window.switchPage = function fastSwitchPage(page) {
          const ret = origSwitchPage.apply(this, arguments);
          if (page === "master" && _masterDirty) {
            window.renderMasterTable(true);
          }
          return ret;
        };
      }

      // 底表搜索框 160ms 防抖，打字丝滑不掉帧
      const searchEl = document.getElementById("masterSearchInput");
      if (searchEl && typeof searchEl.addEventListener === "function") {
        let _searchTimer = 0;
        if (typeof searchEl.removeAttribute === "function") searchEl.removeAttribute("oninput");
        searchEl.oninput = null;
        searchEl.addEventListener("input", () => {
          clearTimeout(_searchTimer);
          _searchTimer = setTimeout(() => window.renderMasterTable(true), 160);
        });
      }
    }

    // 3) O(selected) 精准局部选区刷新（彻底告别拖动选格全表扫 50,000 个 td 的卡顿）
    if (typeof window.applySelectionStyles === "function") {
      const _prevSel = { work: [], today: [], master: [] };
      const _prevHandle = { work: null, today: null, master: null };
      const SEL_CLS = ["excel-cell-selected", "excel-cell-active", "sel-top", "sel-bottom", "sel-left", "sel-right"];

      window.applySelectionStyles = function fastApplySelectionStyles(grid) {
        const { tbody, bar, info } = getGridDom(grid);
        if (!tbody) return;

        const oldTds = _prevSel[grid] || [];
        for (let i = 0; i < oldTds.length; i++) {
          oldTds[i].classList.remove(...SEL_CLS);
        }
        _prevSel[grid] = [];
        if (_prevHandle[grid]) {
          try { _prevHandle[grid].remove(); } catch (_) {}
          _prevHandle[grid] = null;
        }

        const b = getSelBounds(grid);
        if (!b) {
          if (bar) bar.classList.add("hidden");
          if (grid === "master" && typeof updateMasterStatusBar === "function") {
            updateMasterStatusBar(masterViewRows.filter(r => !r._isBlank).length, masterRecords.filter(r => !r._isBlank).length);
          }
          return;
        }
        const st = selState[grid];
        const nextTds = [];
        const domRowCap = tbody.children.length;
        const rMaxDom = Math.min(b.rMax, domRowCap - 1);

        for (let r = b.rMin; r <= rMaxDom; r++) {
          const tr = tbody.children[r];
          if (!tr || tr.hasAttribute("data-wb-more-row")) continue;
          for (let c = b.cMin; c <= b.cMax; c++) {
            const td = tr.children[c + 1];
            if (!td) continue;
            td.classList.add("excel-cell-selected");
            if (r === b.rMin) td.classList.add("sel-top");
            if (r === b.rMax) td.classList.add("sel-bottom");
            if (c === b.cMin) td.classList.add("sel-left");
            if (c === b.cMax) td.classList.add("sel-right");
            if (r === st.r0 && c === st.c0) td.classList.add("excel-cell-active");
            if (r === b.rMax && c === b.cMax) {
              const handle = document.createElement("div");
              handle.className = "excel-fill-handle";
              td.appendChild(handle);
              _prevHandle[grid] = handle;
            }
            nextTds.push(td);
          }
        }
        _prevSel[grid] = nextTds;

        const totalCells = (b.rMax - b.rMin + 1) * (b.cMax - b.cMin + 1);
        if (bar && info) {
          bar.classList.remove("hidden");
          info.textContent = `已选中 ${b.rMax - b.rMin + 1} 行 × ${b.cMax - b.cMin + 1} 列（共 ${totalCells} 格）`;
        }
        if (grid === "master" && typeof updateMasterStatusBar === "function") {
          updateMasterStatusBar(masterViewRows.filter(r => !r._isBlank).length, masterRecords.filter(r => !r._isBlank).length);
        }
      };
    }

    // 4) 工作台气体/不在帐联动防抖，避免连改格重复正则扫描
    if (typeof window.refreshGasBorrowPanelFromWorktable === "function") {
      const origGasRefresh = window.refreshGasBorrowPanelFromWorktable;
      let _gasTimer = 0;
      window.refreshGasBorrowPanelFromWorktable = function debouncedGasRefresh(silent = false) {
        if (!silent) {
          clearTimeout(_gasTimer);
          _gasTimer = 0;
          return origGasRefresh.call(this, false);
        }
        clearTimeout(_gasTimer);
        _gasTimer = setTimeout(() => {
          _gasTimer = 0;
          try { origGasRefresh.call(this, true); } catch (_) {}
        }, 160);
      };
    }
  }
})();
