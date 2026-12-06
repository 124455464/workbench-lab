/**
 * 模块 1：材料出库单 74 列 → 16 列精简与自取物资转换（纯粹转换版，与黄单回收彻底独立）
 */
(function () {
  'use strict';

  const U = WB.Utils;
  const HEADERS_16 = [
    '库存组织', '单据号', '出库日期', '仓库', '出入库类型', '领料部门',
    '物料编码', '物料名称', '单位', '实发数量', '备注', '行备注',
    '是否配送', '黄单是否回收', '欠请购单', '货位编码'
  ];
  const COL_WIDTHS = [24, 22, 12, 10, 26, 18, 14, 22, 8, 12, 26, 32, 10, 14, 12, 18];
  const EXCLUDE_LOCS = new Set(['6104CD-C1', '6105-1']);
  const GAS_OIL_WORDS = [
    '氧气', '乙炔', '氮气', '氩气', '二氧化碳', '丙烷', '液化气', '丁烷',
    '柴油', '汽油', '煤油', '机油', '润滑油', '液压油', '齿轮油', '重油', '黄油'
  ];
  const KEEP_TOOL_WORDS = ['表', '管', '阀', '枪'];

  let state = {
    mainRows: [],       // 16列输出表（开启防重后二次导入仅含本次新增行）
    selfRows: [],       // 自取物资表
    activeView: 'main', // 'main' | 'self'
    page: 1,
    sourceName: '',
    dedupEnabled: true,
    seenCounts: {},     // sig -> 已输出过的最大次数（跨刷新/跨电脑存 D1）
    lastTotalCount: 0,
    lastSkippedCount: 0
  };

  function makeRowSig(r) {
    return [r[1], r[2], r[3], r[5], r[6], r[9], r[15], r[10], r[11]].map(v => String(v ?? '').trim()).join('|');
  }

  function getSeenTotalCount() {
    return Object.values(state.seenCounts || {}).reduce((s, n) => s + (Number(n) || 0), 0);
  }

  function persistState() {
    WB.Store.save('mod_16col_yellow', {
      mainRows: state.mainRows,
      selfRows: state.selfRows,
      sourceName: state.sourceName,
      dedupEnabled: state.dedupEnabled,
      seenCounts: state.seenCounts,
      lastTotalCount: state.lastTotalCount,
      lastSkippedCount: state.lastSkippedCount
    });
  }

  async function hydrateState() {
    const saved = await WB.Store.load('mod_16col_yellow');
    if (saved) {
      state.mainRows = saved.mainRows || [];
      state.selfRows = saved.selfRows || [];
      state.sourceName = saved.sourceName || '';
      if (typeof saved.dedupEnabled === 'boolean') state.dedupEnabled = saved.dedupEnabled;
      state.seenCounts = (saved.seenCounts && typeof saved.seenCounts === 'object') ? saved.seenCounts : {};
      state.lastTotalCount = Number(saved.lastTotalCount) || state.mainRows.length;
      state.lastSkippedCount = Number(saved.lastSkippedCount) || 0;
    }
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

  async function processExcelFile(file) {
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

    for (const r of dataRows) {
      const org = iOrg >= 0 ? U.cleanStr(r[iOrg]) : '';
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

      // 新增规则：领料部门为「施工管理部」，或行备注与「KP-J」「BJ-J」完全一致时，自动不配送（是否配送留空）且不计入自取
      const forceNoDelivery = (dept === '施工管理部') || (lrem === 'KP-J') || (lrem === 'BJ-J');
      const delivery = forceNoDelivery
        ? ''
        : (iDeliv >= 0 && U.cleanStr(r[iDeliv]) !== ''
          ? U.cleanStr(r[iDeliv])
          : (combined.includes('自取') || combined.includes('补单') ? '' : '是'));
      const yellow = iYellow >= 0 ? U.cleanStr(r[iYellow]) : '';
      const owe = iOwe >= 0 ? U.cleanStr(r[iOwe]) : '';

      const row16 = [org, docNo, dt, wh, ioType, dept, code, name, unit, qty, rem, lrem, delivery, yellow, owe, loc];
      const isSelf = !forceNoDelivery && (wh === '通用仓' || wh === '综合仓') && combined.includes('自取') && !combined.includes('补单')
        && !EXCLUDE_LOCS.has(loc) && !isExcludedGasOrOil(name);
      allParsedMain.push(row16);
      allParsedSelfFlags.push(isSelf);
    }

    const mainRows = [];
    const selfRows = [];
    let skipped = 0;
    const prevSeen = state.seenCounts || {};
    const hasPrevSeen = Object.keys(prevSeen).length > 0;

    if (state.dedupEnabled) {
      // 多重集精确防重：同单号同编码出现 N 次时，只跳过前次已输出的次数，精准保留本次额外增加的行
      const skipBudget = {};
      if (hasPrevSeen) {
        Object.keys(prevSeen).forEach(k => { skipBudget[k] = Number(prevSeen[k]) || 0; });
      }
      const curCounts = {};
      for (let i = 0; i < allParsedMain.length; i++) {
        const row16 = allParsedMain[i];
        const sig = makeRowSig(row16);
        curCounts[sig] = (curCounts[sig] || 0) + 1;
        if (hasPrevSeen && skipBudget[sig] > 0) {
          skipBudget[sig]--;
          skipped++;
          continue;
        }
        mainRows.push(row16);
        if (allParsedSelfFlags[i]) selfRows.push([...row16]);
      }
      // 更新已见防重库（取历史与本次最大值，支持当天第 2、3、4 次连续增量导入）
      const nextSeen = { ...prevSeen };
      Object.keys(curCounts).forEach(k => {
        nextSeen[k] = Math.max(Number(nextSeen[k]) || 0, curCounts[k]);
      });
      state.seenCounts = nextSeen;
    } else {
      for (let i = 0; i < allParsedMain.length; i++) {
        mainRows.push(allParsedMain[i]);
        if (allParsedSelfFlags[i]) selfRows.push([...allParsedMain[i]]);
      }
    }

    state.mainRows = mainRows;
    state.selfRows = selfRows;
    state.sourceName = file.name;
    state.lastTotalCount = allParsedMain.length;
    state.lastSkippedCount = skipped;
    state.page = 1;
    persistState();

    if (state.dedupEnabled && hasPrevSeen) {
      U.toast(`🛡️ 防重完成：源表 ${allParsedMain.length} 行 → 仅输出本次新增 ${mainRows.length} 行（已跳过重复 ${skipped} 行），新增自取 ${selfRows.length} 行`, 'success');
    } else {
      U.toast(`16列转换完成：共 ${mainRows.length} 行（已记入防重底库），自取物资 ${selfRows.length} 行`, 'success');
    }
  }

  function renderModule(root) {
    const mainRows = state.mainRows;
    const delivRows = mainRows.filter(r => r[12] === '是');
    const displayRows = state.activeView === 'self' ? state.selfRows : mainRows;
    const seenTotal = getSeenTotalCount();

    root.innerHTML = `
      <div class="panel">
        <div class="panel-title">
          <span>📦 16 列精简与自取</span>
          <span class="pill pill-blue">${state.sourceName ? U.escHtml(state.sourceName) : '待上传 74 列材料出库单'}</span>
        </div>
        <div class="kpi-grid">
          <div class="kpi-card blue"><div class="kpi-label">本次输出行数</div><div class="kpi-val">${mainRows.length}</div></div>
          <div class="kpi-card"><div class="kpi-label">需配送</div><div class="kpi-val">${delivRows.length}</div></div>
          <div class="kpi-card green"><div class="kpi-label">自取物资</div><div class="kpi-val">${state.selfRows.length}</div></div>
          <div class="kpi-card ${state.lastSkippedCount ? 'orange' : ''}"><div class="kpi-label">防重已跳过</div><div class="kpi-val">${state.lastSkippedCount}</div></div>
        </div>
        <div class="toolbar" style="margin-bottom:0;">
          <button class="btn btn-primary" id="btn-up-xlsx">📂 上传 74 列材料出库单</button>
          <input type="file" id="in-up-xlsx" accept=".xlsx,.xls,.csv" class="hidden-input" />
          <span class="pill ${state.dedupEnabled ? 'pill-green' : ''}" style="font-size:11.5px;">🛡️ 防重：${state.dedupEnabled ? '开' : '关'}</span>
          <span style="flex:1"></span>
          <button class="btn btn-success" id="btn-copy-tsv" ${!mainRows.length ? 'disabled' : ''}>📋 复制当前表</button>
          <button class="btn" id="btn-exp-xlsx" ${!mainRows.length ? 'disabled' : ''}>💾 导出双表 (.xlsx)</button>
          <button class="btn" id="m1-tools-btn">⚙️ 工具</button>
        </div>
        <div id="m1-tools-vault" style="display:none;">
          <button class="btn" id="btn-toggle-dedup" style="${state.dedupEnabled ? 'background:#0f766e;color:#fff;border-color:#0f766e;' : 'background:#f1f5f9;color:#475569;border-color:#cbd5e1;'}" title="开启后当天二次导入同一份材料出库单，仅输出额外新增物资">
            🛡️ 自动防重：${state.dedupEnabled ? '已开启' : '已关闭'}
          </button>
          <button class="btn" id="btn-clear-dedup" ${!seenTotal ? 'disabled' : ''} title="清空防重记录（换新的一天或需要全量重导时点此）">
            🧹 重置防重 (${seenTotal})
          </button>
          <button class="btn btn-danger" id="btn-clear-table" ${!mainRows.length ? 'disabled' : ''} title="清空当前已导入的 16 列出库表与自取表">🗑️ 清空当前表</button>
        </div>
      </div>

      <div class="panel">
        <div class="toolbar" style="justify-content:space-between;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn ${state.activeView === 'main' ? 'btn-primary' : ''}" id="tab-main">材料出库单列表 (${mainRows.length})</button>
            <button class="btn ${state.activeView === 'self' ? 'btn-primary' : ''}" id="tab-self">自取物资 (${state.selfRows.length})</button>
          </div>
        </div>
        <div id="m1-table-box"></div>
      </div>
    `;

    U.wireToolsTrigger(root, '#m1-tools-btn', '#m1-tools-vault', '16列精简 · 工具箱', '防重开关、防重库重置与清空当前表');
    const inXlsx = root.querySelector('#in-up-xlsx');
    root.querySelector('#btn-up-xlsx').onclick = () => inXlsx.click();
    inXlsx.onchange = async e => {
      if (!e.target.files[0]) return;
      try {
        await processExcelFile(e.target.files[0]);
        renderModule(root);
      } catch (err) {
        U.toast('Excel 解析失败：' + err.message, 'error');
      }
      e.target.value = '';
    };

    root.querySelector('#btn-toggle-dedup').onclick = () => {
      state.dedupEnabled = !state.dedupEnabled;
      persistState();
      renderModule(root);
      U.toast(state.dedupEnabled ? '🛡️ 已开启 16 列自动防重（再次导入仅输出新增物资）' : '已关闭 16 列自动防重（导入将全量输出）', 'info');
    };
    root.querySelector('#btn-clear-dedup').onclick = () => {
      state.seenCounts = {};
      state.lastSkippedCount = 0;
      persistState();
      renderModule(root);
      U.toast('🧹 已重置 16 列防重底库，下次导入将全量输出并重新建档', 'success');
    };
    root.querySelector('#btn-clear-table').onclick = () => {
      state.mainRows = [];
      state.selfRows = [];
      state.sourceName = '';
      state.lastTotalCount = 0;
      state.lastSkippedCount = 0;
      state.page = 1;
      persistState();
      renderModule(root);
      U.toast('🗑️ 已清空 16 列当前表数据', 'info');
    };

    root.querySelector('#btn-copy-tsv').onclick = async () => {
      const rowsToCopy = state.activeView === 'self' ? state.selfRows : state.mainRows;
      const ok = await U.copyAsTSV(HEADERS_16, rowsToCopy, false);
      U.toast(ok ? `✅ 已复制 ${rowsToCopy.length} 行完整原顺序数据！直接按 Ctrl+V 贴入总表即可` : '复制失败，请检查剪贴板权限', ok ? 'success' : 'error');
    };

    root.querySelector('#btn-exp-xlsx').onclick = () => {
      const outName = `材料出库单列表（16列精简与自取）.xlsx`;
      U.exportWorkbook([
        { name: '材料出库单列表', headers: HEADERS_16, rows: state.mainRows, textCols: [1, 2, 6, 15], numCols: [9], colWidths: COL_WIDTHS },
        { name: '自取物资', headers: HEADERS_16, rows: state.selfRows, textCols: [1, 2, 6, 15], numCols: [9], colWidths: COL_WIDTHS }
      ], outName);
      U.toast('已导出：' + outName, 'success');
    };

    root.querySelector('#tab-main').onclick = () => { state.activeView = 'main'; state.page = 1; renderModule(root); };
    root.querySelector('#tab-self').onclick = () => { state.activeView = 'self'; state.page = 1; renderModule(root); };

    U.renderPagedTable(root.querySelector('#m1-table-box'), {
      headers: HEADERS_16,
      rows: displayRows,
      page: state.page,
      pageSize: 100,
      onPageChange: pg => { state.page = pg; renderModule(root); }
    });
  }

  WB.register({
    id: 'mod_16col_yellow',
    icon: '📦',
    title: '16列精简与自取',
    async mount(container) {
      this._root = container;
      renderModule(container);
      await hydrateState();
      renderModule(container);
    },
    async handleIncomingFiles(files) {
      const excels = files.filter(f => /\.(xlsx?|csv)$/i.test(f.name));
      if (excels.length) await processExcelFile(excels[0]);
      if (this._root) renderModule(this._root);
    }
  });
})();
