/**
 * 模块 1：材料出库单精简转换（支持 [HJF 16列+自取 | KPS 14列单表] 双模式与防重物理隔离）
 */
(function () {
  'use strict';

  const U = WB.Utils;
  const MODE_KEY = 'wb_16col_company_mode_v1';

  const HEADERS_16 = [
    '库存组织', '单据号', '出库日期', '仓库', '出入库类型', '领料部门',
    '物料编码', '物料名称', '单位', '实发数量', '备注', '行备注',
    '是否配送', '黄单是否回收', '欠请购单', '货位编码'
  ];
  const COL_WIDTHS_16 = [24, 22, 12, 10, 26, 18, 14, 22, 8, 12, 26, 32, 10, 14, 12, 18];

  const KPS_14COL_CONFIG = {
    companyKey: 'kps',
    orgFilter: 'PT. KARUNIA PERMAI SENTOSA',
    dedupStorageKey: 'kps_14col_dedup_v1',
    enablePickupSheet: false,
    outputHeaders: [
      '出库单号', '出库日期', '仓库', '出入库类型', '领料部门',
      '物料编码', '物料名称', '单位', '实发数量', '行备注',
      '是否配送', '黄单是否回收', '备注', '货位编码'
    ],
    colWidths: [22, 12, 10, 26, 18, 14, 24, 8, 12, 30, 10, 14, 26, 18],
    deliveryDefault: '是',
    pickupDeliveryValue: '',
    yellowSlipDefault: '是'
  };

  const EXCLUDE_LOCS = new Set(['6104CD-C1', '6105-1']);
  const GAS_OIL_WORDS = [
    '氧气', '乙炔', '氮气', '氩气', '二氧化碳', '丙烷', '液化气', '丁烷',
    '柴油', '汽油', '煤油', '机油', '润滑油', '液压油', '齿轮油', '重油', '黄油'
  ];
  const KEEP_TOOL_WORDS = ['表', '管', '阀', '枪'];

  function makeEmptyBucket() {
    return {
      mainRows: [],
      selfRows: [],
      activeView: 'main',
      page: 1,
      sourceName: '',
      dedupEnabled: true,
      seenCounts: {},
      lastTotalCount: 0,
      lastSkippedCount: 0,
      _loaded: false
    };
  }

  let companyMode = (localStorage.getItem(MODE_KEY) === 'kps') ? 'kps' : 'hjf';
  const buckets = {
    hjf: makeEmptyBucket(),
    kps: makeEmptyBucket()
  };

  function getState(mode = companyMode) {
    return buckets[mode === 'kps' ? 'kps' : 'hjf'];
  }

  function getStoreKey(mode = companyMode) {
    return mode === 'kps' ? KPS_14COL_CONFIG.dedupStorageKey : 'mod_16col_yellow';
  }

  function makeRowSig(r, mode = companyMode) {
    if (mode === 'kps') {
      // KPS 14列: [出库单号, 出库日期, 仓库, 出入库类型, 领料部门, 物料编码, 物料名称, 单位, 实发数量, 行备注, 是否配送, 黄单是否回收, 备注, 货位编码]
      return [r[0], r[1], r[2], r[4], r[5], r[8], r[13], r[12], r[9]].map(v => String(v ?? '').trim()).join('|');
    }
    return [r[1], r[2], r[3], r[5], r[6], r[9], r[15], r[10], r[11]].map(v => String(v ?? '').trim()).join('|');
  }

  function getSeenTotalCount(st) {
    return Object.values((st && st.seenCounts) || {}).reduce((s, n) => s + (Number(n) || 0), 0);
  }

  function persistState(mode = companyMode) {
    const st = getState(mode);
    const payload = {
      mainRows: st.mainRows,
      selfRows: mode === 'kps' ? [] : st.selfRows,
      sourceName: st.sourceName,
      dedupEnabled: st.dedupEnabled,
      seenCounts: st.seenCounts,
      lastTotalCount: st.lastTotalCount,
      lastSkippedCount: st.lastSkippedCount
    };
    WB.Store.save(getStoreKey(mode), payload);
  }

  async function hydrateState(mode = companyMode) {
    const st = getState(mode);
    const saved = await WB.Store.load(getStoreKey(mode));
    if (saved) {
      st.mainRows = saved.mainRows || [];
      st.selfRows = mode === 'kps' ? [] : (saved.selfRows || []);
      st.sourceName = saved.sourceName || '';
      if (typeof saved.dedupEnabled === 'boolean') st.dedupEnabled = saved.dedupEnabled;
      st.seenCounts = (saved.seenCounts && typeof saved.seenCounts === 'object') ? saved.seenCounts : {};
      st.lastTotalCount = Number(saved.lastTotalCount) || st.mainRows.length;
      st.lastSkippedCount = Number(saved.lastSkippedCount) || 0;
    }
    st._loaded = true;
  }

  function isExcludedGasOrOil(name) {
    const s = String(name || '');
    if (KEEP_TOOL_WORDS.some(k => s.includes(k))) return false;
    return GAS_OIL_WORDS.some(w => s.includes(w));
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

  async function processExcelFile(file, mode = companyMode) {
    const st = getState(mode);
    if (!st._loaded) await hydrateState(mode);

    const parsed = await U.readSpreadsheet(file);
    const sheetName = parsed.sheetNames.includes('材料出库单列表') ? '材料出库单列表' : parsed.sheetNames[0];
    const aoa = parsed.sheets[sheetName] || [];
    if (aoa.length < 2) throw new Error('表格无有效数据行');

    // 自动扫描前 10 行定位真实表头行（兼容 ERP 首行为“材料出库单列表”合并标题）
    let hdrIdx = 0;
    for (let i = 0; i < Math.min(10, aoa.length); i++) {
      const rowStr = aoa[i].map(c => U.cleanStr(c)).join(' ');
      if ((rowStr.includes('单据号') || rowStr.includes('出库单号')) && (rowStr.includes('物料编码') || rowStr.includes('存货编码') || rowStr.includes('仓库'))) {
        hdrIdx = i;
        break;
      }
    }

    const rawHeaders = aoa[hdrIdx].map(h => U.cleanStr(h));
    let dataRows = aoa.slice(hdrIdx + 1);
    while (dataRows.length > 0) {
      const lastRow = dataRows[dataRows.length - 1];
      const firstCell = U.cleanStr(lastRow[0]);
      if (firstCell === '合计' || firstCell === '总计' || lastRow.every(v => !U.cleanStr(v))) {
        dataRows.pop();
      } else {
        break;
      }
    }

    const iOrg = findCol(rawHeaders, ['库存组织']);
    const iDoc = findCol(rawHeaders, ['单据号', '出库单号']);
    const iDate = findCol(rawHeaders, ['出库日期', '单据日期', '日期']);
    const iWh = findCol(rawHeaders, ['仓库', '仓库名称']);
    const iType = findCol(rawHeaders, ['出入库类型', '出库类型', '出库类别']);
    const iDept = findCol(rawHeaders, ['领料部门', '部门']);
    const iCode = findCol(rawHeaders, ['物料编码', '存货编码', '材料编码', '物资编码']);
    const iName = findCol(rawHeaders, ['物料名称', '存货名称', '材料名称', '物资名称']);
    const iUnit = findCol(rawHeaders, ['单位', '主单位']);
    const iQty = findCol(rawHeaders, ['实发数量', '出库数量']);
    const iRem = findCol(rawHeaders, ['备注']);
    const iLrem = findCol(rawHeaders, ['行备注']);
    const iDeliv = findCol(rawHeaders, ['是否配送']);
    const iYellow = findCol(rawHeaders, ['黄单是否回收']);
    const iOwe = findCol(rawHeaders, ['欠请购单']);
    const iLoc = findCol(rawHeaders, ['货位编码', '货位']);

    const allParsedMain = [];
    const allParsedSelfFlags = [];
    const isKps = mode === 'kps';
    const kpsOrgTarget = KPS_14COL_CONFIG.orgFilter.toUpperCase();

    for (const r of dataRows) {
      const firstCell = U.cleanStr(r[0]);
      if (firstCell === '合计' || firstCell === '总计' || r.every(v => !U.cleanStr(v))) continue;

      const org = iOrg >= 0 ? U.cleanStr(r[iOrg]) : '';
      if (isKps) {
        if (iOrg >= 0 && org.toUpperCase() !== kpsOrgTarget) continue;
      }

      const docNo = iDoc >= 0 ? U.cleanStr(r[iDoc]) : '';
      const dt = iDate >= 0 ? U.formatDate(r[iDate]) : '';
      const wh = iWh >= 0 ? U.cleanStr(r[iWh]) : '';
      const ioType = iType >= 0 ? U.cleanStr(r[iType]) : '';
      const dept = iDept >= 0 ? U.cleanStr(r[iDept]) : '';
      const code = iCode >= 0 ? U.formatCode(r[iCode]) : '';
      const name = iName >= 0 ? U.cleanStr(r[iName]) : '';
      const unit = iUnit >= 0 ? U.cleanStr(r[iUnit]) : '';
      const qty = iQty >= 0 ? U.parseNum(r[iQty]) : 0;
      const rem = iRem >= 0 ? U.cleanStr(r[iRem]) : '';
      const lrem = iLrem >= 0 ? U.cleanStr(r[iLrem]) : '';
      const loc = iLoc >= 0 ? U.cleanStr(r[iLoc]) : '';
      const combined = `${rem} ${lrem}`;

      const forceNoDelivery = (dept === '施工管理部') || (lrem === 'KP-J') || (lrem === 'BJ-J');
      const delivery = forceNoDelivery
        ? ''
        : (iDeliv >= 0 && U.cleanStr(r[iDeliv]) !== ''
          ? U.cleanStr(r[iDeliv])
          : (combined.includes('自取') || combined.includes('补单') ? '' : '是'));

      if (isKps) {
        const yellowRaw = iYellow >= 0 ? U.cleanStr(r[iYellow]) : '';
        const yellow = yellowRaw || KPS_14COL_CONFIG.yellowSlipDefault;
        // 严格按 KPS_14COL_CONFIG.outputHeaders 14 列顺序输出
        const row14 = [docNo, dt, wh, ioType, dept, code, name, unit, qty, lrem, delivery, yellow, rem, loc];
        allParsedMain.push(row14);
        allParsedSelfFlags.push(false);
      } else {
        const yellow = iYellow >= 0 ? U.cleanStr(r[iYellow]) : '';
        const owe = iOwe >= 0 ? U.cleanStr(r[iOwe]) : '';
        const row16 = [org, docNo, dt, wh, ioType, dept, code, name, unit, qty, rem, lrem, delivery, yellow, owe, loc];
        const isSelf = !forceNoDelivery && (wh === '通用仓' || wh === '综合仓') && combined.includes('自取') && !combined.includes('补单')
          && !EXCLUDE_LOCS.has(loc) && !isExcludedGasOrOil(name);
        allParsedMain.push(row16);
        allParsedSelfFlags.push(isSelf);
      }
    }

    const mainRows = [];
    const selfRows = [];
    let skipped = 0;
    const prevSeen = st.seenCounts || {};
    const hasPrevSeen = Object.keys(prevSeen).length > 0;

    if (st.dedupEnabled) {
      const skipBudget = {};
      if (hasPrevSeen) {
        Object.keys(prevSeen).forEach(k => { skipBudget[k] = Number(prevSeen[k]) || 0; });
      }
      const curCounts = {};
      for (let i = 0; i < allParsedMain.length; i++) {
        const row = allParsedMain[i];
        const sig = makeRowSig(row, mode);
        curCounts[sig] = (curCounts[sig] || 0) + 1;
        if (hasPrevSeen && skipBudget[sig] > 0) {
          skipBudget[sig]--;
          skipped++;
          continue;
        }
        mainRows.push(row);
        if (!isKps && allParsedSelfFlags[i]) selfRows.push([...row]);
      }
      const nextSeen = { ...prevSeen };
      Object.keys(curCounts).forEach(k => {
        nextSeen[k] = Math.max(Number(nextSeen[k]) || 0, curCounts[k]);
      });
      st.seenCounts = nextSeen;
    } else {
      for (let i = 0; i < allParsedMain.length; i++) {
        mainRows.push(allParsedMain[i]);
        if (!isKps && allParsedSelfFlags[i]) selfRows.push([...allParsedMain[i]]);
      }
    }

    st.mainRows = mainRows;
    st.selfRows = isKps ? [] : selfRows;
    st.activeView = 'main';
    st.sourceName = file.name;
    st.lastTotalCount = allParsedMain.length;
    st.lastSkippedCount = skipped;
    st.page = 1;
    persistState(mode);

    if (isKps) {
      if (st.dedupEnabled && hasPrevSeen) {
        U.toast(`🛡️ KPS 14列防重完成：命中 KPS ${allParsedMain.length} 行 → 新增 ${mainRows.length} 行（跳过重复 ${skipped} 行）`, 'success');
      } else {
        U.toast(`KPS 14列转换完成：共 ${mainRows.length} 行（已记入 KPS 独立防重库）`, 'success');
      }
    } else {
      if (st.dedupEnabled && hasPrevSeen) {
        U.toast(`🛡️ 防重完成：源表 ${allParsedMain.length} 行 → 仅输出本次新增 ${mainRows.length} 行（已跳过重复 ${skipped} 行），新增自取 ${selfRows.length} 行`, 'success');
      } else {
        U.toast(`16列转换完成：共 ${mainRows.length} 行（已记入防重底库），自取物资 ${selfRows.length} 行`, 'success');
      }
    }
  }

  function renderModule(root) {
    const isKps = companyMode === 'kps';
    const st = getState(companyMode);
    if (isKps) st.activeView = 'main';
    const headers = isKps ? KPS_14COL_CONFIG.outputHeaders : HEADERS_16;
    const delivColIdx = isKps ? 10 : 12;
    const mainRows = st.mainRows;
    const delivRows = mainRows.filter(r => r[delivColIdx] === '是');
    const displayRows = (!isKps && st.activeView === 'self') ? st.selfRows : mainRows;
    const seenTotal = getSeenTotalCount(st);

    root.innerHTML = `
      <div class="panel">
        <div class="panel-title">
          <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
            <span>📦 ${isKps ? 'KPS 14 列精简输出' : 'HJF 16 列精简与自取'}</span>
            <div class="wb-seg-toggle" style="display:inline-flex;border:1px solid #cbd5e1;border-radius:8px;overflow:hidden;background:#f8fafc;">
              <button type="button" id="m1-mode-hjf" class="btn-sm" style="border:none;border-radius:0;padding:4px 12px;${!isKps ? 'background:#1d4ed8;color:#fff;' : 'background:transparent;color:#475569;'}">HJF (16列+自取)</button>
              <button type="button" id="m1-mode-kps" class="btn-sm" style="border:none;border-radius:0;padding:4px 12px;${isKps ? 'background:#0f766e;color:#fff;' : 'background:transparent;color:#475569;'}">KPS (14列单表)</button>
            </div>
          </div>
          <span class="pill pill-blue">${st.sourceName ? U.escHtml(st.sourceName) : '待上传 74 列材料出库单'}</span>
        </div>
        <div class="kpi-grid">
          <div class="kpi-card blue"><div class="kpi-label">本次输出行数</div><div class="kpi-val">${mainRows.length}</div></div>
          <div class="kpi-card"><div class="kpi-label">需配送</div><div class="kpi-val">${delivRows.length}</div></div>
          ${isKps ? '' : `<div class="kpi-card green"><div class="kpi-label">自取物资</div><div class="kpi-val">${st.selfRows.length}</div></div>`}
          <div class="kpi-card ${st.lastSkippedCount ? 'orange' : ''}"><div class="kpi-label">防重已跳过</div><div class="kpi-val">${st.lastSkippedCount}</div></div>
        </div>
        <div class="toolbar" style="margin-bottom:0;">
          <button class="btn btn-primary" id="btn-up-xlsx" title="上传 ERP 74 列材料出库单">📂 上传出库单</button>
          <input type="file" id="in-up-xlsx" accept=".xlsx,.xls,.csv" class="hidden-input" />
          <span class="pill ${st.dedupEnabled ? 'pill-green' : ''}" style="font-size:11.5px;">🛡️ ${isKps ? 'KPS' : 'HJF'}防重：${st.dedupEnabled ? '开' : '关'}</span>
          <span style="flex:1"></span>
          <button class="btn btn-success" id="btn-copy-tsv" ${!mainRows.length ? 'disabled' : ''} title="复制当前表到剪贴板">📋 复制</button>
          <button class="btn" id="btn-exp-xlsx" ${!mainRows.length ? 'disabled' : ''} title="${isKps ? '导出 KPS 14列 (.xlsx)' : '导出双表 (.xlsx)'}">💾 导出</button>
          <button class="btn" id="m1-tools-btn" title="防重开关、重置防重与清空当前表">⚙️ 更多</button>
        </div>
        <div id="m1-tools-vault" style="display:none;">
          <button class="btn" id="btn-toggle-dedup" style="${st.dedupEnabled ? 'background:#0f766e;color:#fff;border-color:#0f766e;' : 'background:#f1f5f9;color:#475569;border-color:#cbd5e1;'}">
            🛡️ ${isKps ? 'KPS' : 'HJF'}自动防重：${st.dedupEnabled ? '已开启' : '已关闭'}
          </button>
          <button class="btn" id="btn-clear-dedup" ${!seenTotal ? 'disabled' : ''}>
            🧹 重置${isKps ? 'KPS' : 'HJF'}防重 (${seenTotal})
          </button>
          <button class="btn btn-danger" id="btn-clear-table" ${!mainRows.length ? 'disabled' : ''}>🗑️ 清空当前表</button>
        </div>
      </div>

      <div class="panel">
        <div class="toolbar" style="justify-content:space-between;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn ${st.activeView === 'main' ? 'btn-primary' : ''}" id="tab-main" title="${isKps ? 'KPS 材料出库单列表（14列）' : '材料出库单列表'}">${isKps ? 'KPS 14列' : '出库单'} (${mainRows.length})</button>
            ${isKps ? '' : `<button class="btn ${st.activeView === 'self' ? 'btn-primary' : ''}" id="tab-self" title="自取物资清单">自取 (${st.selfRows.length})</button>`}
          </div>
        </div>
        <div id="m1-table-box"></div>
      </div>
    `;

    if (WB.activeModId === 'mod_16col_yellow' && typeof WB.setFormatScope === 'function') {
      WB.setFormatScope(isKps ? 'kps' : '', isKps ? 'KPS 14列' : '');
    }

    const switchCompany = async nextMode => {
      if (companyMode === nextMode) return;
      companyMode = nextMode;
      try { localStorage.setItem(MODE_KEY, companyMode); } catch {}
      if (!getState(companyMode)._loaded) await hydrateState(companyMode);
      renderModule(root);
    };
    root.querySelector('#m1-mode-hjf').onclick = () => switchCompany('hjf');
    root.querySelector('#m1-mode-kps').onclick = () => switchCompany('kps');

    U.wireToolsTrigger(root, '#m1-tools-btn', '#m1-tools-vault', `${isKps ? 'KPS 14列' : 'HJF 16列'} · 工具箱`, '');
    const inXlsx = root.querySelector('#in-up-xlsx');
    root.querySelector('#btn-up-xlsx').onclick = () => inXlsx.click();
    inXlsx.onchange = async e => {
      if (!e.target.files[0]) return;
      try {
        await processExcelFile(e.target.files[0], companyMode);
        renderModule(root);
      } catch (err) {
        U.toast('Excel 解析失败：' + err.message, 'error');
      }
      e.target.value = '';
    };

    root.querySelector('#btn-toggle-dedup').onclick = () => {
      st.dedupEnabled = !st.dedupEnabled;
      persistState(companyMode);
      renderModule(root);
      U.toast(st.dedupEnabled ? `🛡️ 已开启 ${isKps ? 'KPS' : 'HJF'} 自动防重` : `已关闭 ${isKps ? 'KPS' : 'HJF'} 自动防重`, 'info');
    };
    root.querySelector('#btn-clear-dedup').onclick = () => {
      st.seenCounts = {};
      st.lastSkippedCount = 0;
      persistState(companyMode);
      renderModule(root);
      U.toast(`🧹 已重置 ${isKps ? 'KPS' : 'HJF'} 防重底库`, 'success');
    };
    root.querySelector('#btn-clear-table').onclick = () => {
      st.mainRows = [];
      st.selfRows = [];
      st.sourceName = '';
      st.lastTotalCount = 0;
      st.lastSkippedCount = 0;
      st.page = 1;
      persistState(companyMode);
      renderModule(root);
      U.toast(`🗑️ 已清空 ${isKps ? 'KPS 14列' : 'HJF 16列'} 当前表数据`, 'info');
    };

    root.querySelector('#btn-copy-tsv').onclick = async () => {
      const rowsToCopy = (!isKps && st.activeView === 'self') ? st.selfRows : st.mainRows;
      const ok = await U.copyAsTSV(headers, rowsToCopy, false);
      U.toast(ok ? `✅ 已复制 ${rowsToCopy.length} 行原顺序数据` : '复制失败，请检查剪贴板权限', ok ? 'success' : 'error');
    };

    root.querySelector('#btn-exp-xlsx').onclick = () => {
      if (isKps) {
        const outName = `KPS材料出库单列表（14列精简）.xlsx`;
        U.exportWorkbook([
          { name: '材料出库单列表', headers: KPS_14COL_CONFIG.outputHeaders, rows: st.mainRows, textCols: [0, 1, 5, 13], numCols: [8], colWidths: KPS_14COL_CONFIG.colWidths }
        ], outName);
        U.toast('已导出：' + outName, 'success');
      } else {
        const outName = `材料出库单列表（16列精简与自取）.xlsx`;
        U.exportWorkbook([
          { name: '材料出库单列表', headers: HEADERS_16, rows: st.mainRows, textCols: [1, 2, 6, 15], numCols: [9], colWidths: COL_WIDTHS_16 },
          { name: '自取物资', headers: HEADERS_16, rows: st.selfRows, textCols: [1, 2, 6, 15], numCols: [9], colWidths: COL_WIDTHS_16 }
        ], outName);
        U.toast('已导出：' + outName, 'success');
      }
    };

    root.querySelector('#tab-main').onclick = () => { st.activeView = 'main'; st.page = 1; renderModule(root); };
    const tabSelf = root.querySelector('#tab-self');
    if (tabSelf) tabSelf.onclick = () => { st.activeView = 'self'; st.page = 1; renderModule(root); };

    U.renderPagedTable(root.querySelector('#m1-table-box'), {
      headers,
      rows: displayRows,
      page: st.page,
      pageSize: 100,
      onPageChange: pg => { st.page = pg; renderModule(root); }
    });
  }

  WB.register({
    id: 'mod_16col_yellow',
    icon: '📦',
    title: '16列精简与自取',
    async mount(container) {
      this._root = container;
      renderModule(container);
      await hydrateState(companyMode);
      renderModule(container);
    },
    async handleIncomingFiles(files) {
      const excels = files.filter(f => /\.(xlsx?|csv)$/i.test(f.name));
      if (excels.length) await processExcelFile(excels[0], companyMode);
      if (this._root) renderModule(this._root);
    }
  });
})();
