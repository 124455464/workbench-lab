/**
 * Workbench Lab 四大效率中枢（独立模块化，不膨胀 index.html）
 * 1. 🧠 记忆大脑与高频使用/改格热区（严格 5 次重复铁律）
 * 2. 🛡️ 云端 D1 时光机快照与全站备份回滚
 * 3. 🚨 每日收工一键全站漏项体检雷达（5 公司扫雷 + 一键催单）
 * 4. 📱 手机拍单直传电脑收件箱（自动轮询 + 0 耗额度直入板块）
 */
(function (global) {
  'use strict';

  const esc = s => (global.WB && global.WB.Utils && global.WB.Utils.escHtml)
    ? global.WB.Utils.escHtml(s)
    : String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

  const toast = (msg, type = 'info') => {
    if (global.WB && global.WB.Utils && typeof global.WB.Utils.toast === 'function') {
      global.WB.Utils.toast(msg, type);
    }
  };

  const MOD_LABELS = {
    mod_hjf_embed: '🏭 HJF 出库核算',
    mod_kps_embed: '🏗️ KPS 领料核算',
    mod_ost_embed: '⚡ OST 核算(新)',
    mod_gas_borrow: '⛽ 气体/不在帐',
    mod_16col_yellow: '📊 16列精简与自取',
    mod_yellow_slip: '📄 黄单回收核对',
    mod_photo_check: '📸 出库照片核对',
    mod_stagnant: '🧱 呆滞品核扣',
    mod_ost: '📦 OST 每日/P9',
    mod_laobao: '🦺 劳保发放统计',
    global: '🌐 全局顶栏'
  };

  const FIELD_LABELS = {
    name_to_code: '俗称/品名 → 编码',
    mat_to_wh: '物资 → 常用仓库',
    ocr_fix: 'AI 识图错字纠偏',
    dept_person: '部门 → 领料人',
    mat_remark: '部门+物资 → 备注',
    cell_warehouse: '工作台·仓库列',
    cell_code: '工作台·编码列',
    cell_name: '工作台·品名列',
    cell_qty: '工作台·数量列',
    cell_dept: '工作台·部门列',
    cell_person: '工作台·领料人列',
    cell_remark: '工作台·备注列',
    cell_pickup: '工作台·自取/补单列',
    cell_usage: '工作台·用途列'
  };

  const D1_KEY_LABELS = {
    hjf_ledger_db: '🏭 HJF 出库核算与总库',
    kps_ledger_db: '🏗️ KPS 领料核算与总库',
    ost_vnext_ledger_db: '⚡ OST(新) 核算与总库',
    mod_gas_borrow: '⛽ 气体/不在帐总账与队列',
    mod_16col_yellow: '📊 16列精简(HJF)',
    kps_14col_dedup_v1: '📊 16列精简(KPS)',
    bjl_16col_dedup_v1: '📊 16列精简(BJL)',
    ckm_16col_dedup_v1: '📊 16列精简(CKM)',
    ost_17col_dedup_v1: '📊 16列精简(OST旧)',
    ost_vnext_16col_dedup_v1: '📊 16列精简(OST新)',
    mod_yellow_slip: '📄 黄单回收(HJF)',
    kps_yellow_slip_db: '📄 黄单回收(KPS)',
    bjl_yellow_slip_db: '📄 黄单回收(BJL)',
    ckm_yellow_slip_db: '📄 黄单回收(CKM)',
    ost_vnext_yellow_slip_db: '📄 黄单回收(OST新)',
    mod_photo_check: '📸 照片核对(HJF)',
    kps_photo_check_db: '📸 照片核对(KPS)',
    bjl_photo_check_db: '📸 照片核对(BJL)',
    ckm_photo_check_db: '📸 照片核对(CKM)',
    ost_vnext_photo_check_db: '📸 照片核对(OST新)',
    mod_stagnant: '🧱 呆滞品(HJF)',
    kps_stagnant_db: '🧱 呆滞品(KPS)',
    bjl_stagnant_db: '🧱 呆滞品(BJL)',
    ckm_stagnant_db: '🧱 呆滞品(CKM)',
    ost_vnext_stagnant_db: '🧱 呆滞品(OST新)',
    mod_ost: '📦 OST P9与每日筛选',
    mod_ost_ledger: '📦 OST P9 永久总账',
    mod_laobao: '🦺 劳保发放统计'
  };

  function fmtTime(ts) {
    if (!ts) return '-';
    const d = new Date(ts);
    const p = n => String(n).padStart(2, '0');
    return `${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`;
  }

  function fmtBytes(b) {
    const n = Number(b) || 0;
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(2)} MB`;
    if (n >= 1024) return `${(n / 1024).toFixed(1)} KB`;
    return `${n} B`;
  }

  function createModalShell(id, title, subtitle, maxWidth = 920) {
    const old = document.getElementById(id);
    if (old) old.remove();
    const overlay = document.createElement('div');
    overlay.id = id;
    overlay.className = 'modal-overlay';
    overlay.style.zIndex = '10024';
    overlay.innerHTML = `
      <div class="modal-box" style="max-width:${maxWidth}px;width:95vw;max-height:88vh;display:flex;flex-direction:column;gap:10px;">
        <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3 style="margin:0;font-size:16px;color:#0f172a;">${title}</h3>
            ${subtitle ? `<span class="pill pill-blue" style="font-size:11px;">${subtitle}</span>` : ''}
          </div>
          <div class="wbp-hdr-actions" style="display:flex;gap:6px;align-items:center;">
            <button type="button" class="btn-sm wbp-close">✕ ESC</button>
          </div>
        </div>
        <div class="wbp-body" style="flex:1;min-height:220px;overflow:auto;display:flex;flex-direction:column;gap:10px;"></div>
      </div>
    `;
    document.body.appendChild(overlay);
    const close = () => {
      document.removeEventListener('keydown', onEsc);
      overlay.remove();
    };
    const onEsc = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onEsc);
    overlay.querySelector('.wbp-close').onclick = close;
    overlay.onclick = e => { if (e.target === overlay) close(); };
    return {
      overlay,
      body: overlay.querySelector('.wbp-body'),
      hdrActions: overlay.querySelector('.wbp-hdr-actions'),
      close
    };
  }

  // =========================================================================
  // 1. 🧠 记忆大脑与高频使用/改格热区（严格 >= 5 次重复铁律）
  // =========================================================================
  async function openMemoryBrainModal() {
    const mem = global.WB && global.WB.Memory;
    if (!mem) return toast('记忆引擎尚未初始化', 'warn');
    await mem.hydrate(true);

    const { body, hdrActions } = createModalShell(
      'wb-mem-brain-modal',
      '🧠 记忆大脑与高频热区',
      `严格 ${mem.GRADUATION_THRESHOLD} 次固定重复才自动生效 · 云端 D1 共享`,
      940
    );

    const clearStatBtn = document.createElement('button');
    clearStatBtn.type = 'button';
    clearStatBtn.className = 'btn-sm';
    clearStatBtn.textContent = '🧹 重置热区计数';
    clearStatBtn.onclick = () => {
      if (!confirm('确认清空「高频使用与手改热区」计数吗？（已生效记忆与观察候选会保留）')) return;
      mem.clearUsageStats();
      render();
      toast('已重置使用热区统计', 'success');
    };
    hdrActions.insertBefore(clearStatBtn, hdrActions.firstChild);

    let subTab = 'hotspots';

    function render() {
      const st = mem.getState();
      const rulesList = Object.entries(st.rules || {}).map(([k, v]) => ({ key: k, ...v }));
      const activeCnt = rulesList.filter(r => r.enabled !== false).length;
      const candEntries = [];
      for (const [ck, c] of Object.entries(st.candidates || {})) {
        if (!c || c.ignored) continue;
        const vars = Object.entries(c.variants || {});
        for (const [toVal, info] of vars) {
          const cnt = Number(info?.count) || 0;
          if (st.rules && st.rules[ck] && st.rules[ck].toVal === toVal) continue;
          candEntries.push({ candKey: ck, field: c.field, fromRaw: c.fromRaw, toVal, count: cnt, lastAt: info?.lastAt || 0, modId: info?.modId || '' });
        }
      }
      candEntries.sort((a, b) => (b.count - a.count) || (b.lastAt - a.lastAt));

      const tabRows = Object.entries(st.usageStats?.tabs || {})
        .map(([id, v]) => ({ id, count: Number(v?.count) || 0, lastAt: v?.lastAt || 0 }))
        .sort((a, b) => b.count - a.count);
      const actRows = Object.entries(st.usageStats?.actions || {})
        .map(([, v]) => v)
        .filter(Boolean)
        .sort((a, b) => (b.count || 0) - (a.count || 0))
        .slice(0, 18);
      const editRows = Object.entries(st.usageStats?.fieldEdits || {})
        .map(([, v]) => v)
        .filter(Boolean)
        .sort((a, b) => (b.count || 0) - (a.count || 0))
        .slice(0, 18);

      const navHtml = `
        <div style="display:flex;gap:6px;flex-wrap:wrap;border-bottom:1px solid #e2e8f0;padding-bottom:8px;">
          <button type="button" class="btn-sm wbm-tab" data-t="hotspots" style="${subTab === 'hotspots' ? 'background:#2563eb;color:#fff;border-color:#2563eb;' : ''}">🔥 高频使用与改格热区</button>
          <button type="button" class="btn-sm wbm-tab" data-t="rules" style="${subTab === 'rules' ? 'background:#059669;color:#fff;border-color:#059669;' : ''}">✅ 已生效自动记忆 (${activeCnt}/${rulesList.length})</button>
          <button type="button" class="btn-sm wbm-tab" data-t="cands" style="${subTab === 'cands' ? 'background:#d97706;color:#fff;border-color:#d97706;' : ''}">👀 观察中候选 1~4次 (${candEntries.length})</button>
        </div>
      `;

      let contentHtml = '';
      if (subTab === 'hotspots') {
        const tabHtml = tabRows.length
          ? tabRows.slice(0, 10).map((r, i) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:5px 8px;border-bottom:1px solid #f1f5f9;font-size:12px;">
                <span><b>#${i + 1}</b> ${esc(MOD_LABELS[r.id] || r.id)}</span>
                <span class="pill pill-blue" style="font-size:11px;">${r.count} 次</span>
              </div>`).join('')
          : '<div style="color:#94a3b8;font-size:12px;padding:12px;">切页使用后自动统计</div>';

        const editHtml = editRows.length
          ? editRows.map((r, i) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:5px 8px;border-bottom:1px solid #f1f5f9;font-size:12px;gap:6px;">
                <span><b>#${i + 1}</b> ${esc(MOD_LABELS[r.modId] || r.modId)} · <b>${esc(FIELD_LABELS[r.field] || r.field)}</b></span>
                <span class="pill pill-orange" style="font-size:11px;">手改 ${r.count} 次</span>
              </div>`).join('')
          : '<div style="color:#94a3b8;font-size:12px;padding:12px;">日常在工作台/识图窗手改单元格后自动汇总你最常改的位置</div>';

        const actHtml = actRows.length
          ? actRows.map((r, i) => `
              <div style="display:flex;justify-content:space-between;align-items:center;padding:5px 8px;border-bottom:1px solid #f1f5f9;font-size:12px;gap:6px;">
                <span style="overflow:hidden;text-overflow:ellipsis;white-space:nowrap;"><b>#${i + 1}</b> [${esc((MOD_LABELS[r.modId] || r.modId).replace(/^[^\u4e00-\u9fa5A-Za-z]+/, ''))}] ${esc(r.label)}</span>
                <span class="pill" style="font-size:11px;background:#f1f5f9;color:#334155;">${r.count} 次</span>
              </div>`).join('')
          : '<div style="color:#94a3b8;font-size:12px;padding:12px;">日常点击各板块功能按钮后自动统计</div>';

        contentHtml = `
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(260px,1fr));gap:10px;">
            <div style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;background:#fff;">
              <div style="padding:7px 10px;background:#eff6ff;font-weight:700;font-size:12.5px;color:#1e40af;">📌 最常使用的板块</div>
              <div style="max-height:360px;overflow:auto;">${tabHtml}</div>
            </div>
            <div style="border:1px solid #fed7aa;border-radius:8px;overflow:hidden;background:#fff;">
              <div style="padding:7px 10px;background:#fff7ed;font-weight:700;font-size:12.5px;color:#9a3412;">✏️ 最常手动改动的位置</div>
              <div style="max-height:360px;overflow:auto;">${editHtml}</div>
            </div>
            <div style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;background:#fff;">
              <div style="padding:7px 10px;background:#f8fafc;font-weight:700;font-size:12.5px;color:#334155;">🖱️ 最高频按钮点击</div>
              <div style="max-height:360px;overflow:auto;">${actHtml}</div>
            </div>
          </div>
        `;
      } else if (subTab === 'rules') {
        contentHtml = rulesList.length
          ? `<div style="border:1px solid #e2e8f0;border-radius:8px;overflow:auto;background:#fff;">
              <table style="width:100%;border-collapse:collapse;font-size:12px;">
                <thead><tr style="background:#f8fafc;text-align:left;color:#475569;">
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">类型</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">原值 / 俗称</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">固定改成的目标值</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">重复/命中</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">状态与操作</th>
                </tr></thead>
                <tbody>${rulesList.sort((a, b) => (b.count || 0) - (a.count || 0)).map(r => `
                  <tr>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;">${esc(FIELD_LABELS[r.field] || r.field)}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;font-weight:600;">${esc(r.fromRaw)}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;font-weight:700;color:#047857;">→ ${esc(r.toVal)}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;font-size:11px;color:#64748b;">手改 ${r.count} 次 · 已自动命中 ${r.hitCount || 0} 次</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">
                      <button type="button" class="btn-sm wbm-toggle" data-k="${esc(r.key)}" data-en="${r.enabled === false ? '1' : '0'}" style="font-size:11px;padding:2px 7px;">${r.enabled === false ? '▶ 启用' : '⏸ 暂停'}</button>
                      <button type="button" class="btn-sm wbm-del-rule" data-k="${esc(r.key)}" style="font-size:11px;padding:2px 7px;color:#b91c1c;">删除</button>
                    </td>
                  </tr>`).join('')}
                </tbody>
              </table>
            </div>`
          : `<div style="text-align:center;color:#64748b;padding:34px 12px;font-size:13px;">暂无已生效记忆规则 — 同一项被你手动重复改成固定目标满 <b>5 次</b> 后会自动出现在这里（绝不会因偶发纠错乱改数据）</div>`;
      } else {
        contentHtml = candEntries.length
          ? `<div style="font-size:11.5px;color:#92400e;background:#fffbeb;border:1px solid #fde68a;border-radius:7px;padding:6px 10px;">
              🔒 下列记录仅在后台静默观察，<b>不会自动修改任何数据</b>；只有同一原值重复改成同一个目标达到 <b>5/5 次</b> 才会自动激活（你也可以点「提前启用」或「忽略」）。
            </div>
            <div style="border:1px solid #e2e8f0;border-radius:8px;overflow:auto;background:#fff;">
              <table style="width:100%;border-collapse:collapse;font-size:12px;">
                <thead><tr style="background:#f8fafc;text-align:left;color:#475569;">
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">类型</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">原值</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">你改成的新值</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">重复进度</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">操作</th>
                </tr></thead>
                <tbody>${candEntries.slice(0, 80).map(c => `
                  <tr>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;">${esc(FIELD_LABELS[c.field] || c.field)}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;">${esc(c.fromRaw)}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;font-weight:600;color:#1d4ed8;">→ ${esc(c.toVal)}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;"><span class="pill pill-orange" style="font-size:11px;">${c.count} / ${mem.GRADUATION_THRESHOLD} 次</span></td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">
                      <button type="button" class="btn-sm wbm-promote" data-k="${esc(c.candKey)}" data-to="${esc(c.toVal)}" style="font-size:11px;padding:2px 7px;color:#047857;border-color:#6ee7b7;background:#ecfdf5;">提前启用</button>
                      <button type="button" class="btn-sm wbm-ignore" data-k="${esc(c.candKey)}" style="font-size:11px;padding:2px 7px;color:#64748b;">永不记忆</button>
                    </td>
                  </tr>`).join('')}
                </tbody>
              </table>
            </div>`
          : `<div style="text-align:center;color:#64748b;padding:34px 12px;font-size:13px;">暂无观察中的手改候选记录</div>`;
      }

      body.innerHTML = navHtml + contentHtml;
      body.querySelectorAll('.wbm-tab').forEach(b => {
        b.onclick = () => { subTab = b.dataset.t; render(); };
      });
      body.querySelectorAll('.wbm-toggle').forEach(b => {
        b.onclick = () => { mem.toggleRule(b.dataset.k, b.dataset.en === '1'); render(); };
      });
      body.querySelectorAll('.wbm-del-rule').forEach(b => {
        b.onclick = () => { mem.deleteRule(b.dataset.k); render(); toast('已删除该记忆规则', 'info'); };
      });
      body.querySelectorAll('.wbm-promote').forEach(b => {
        b.onclick = () => { mem.promoteCandidate(b.dataset.k, b.dataset.to); render(); toast('已手动启用该记忆规则', 'success'); };
      });
      body.querySelectorAll('.wbm-ignore').forEach(b => {
        b.onclick = () => { mem.ignoreCandidate(b.dataset.k); render(); toast('已忽略，今后不再自动记忆此项', 'info'); };
      });
    }

    render();
  }

  // =========================================================================
  // 2. 🛡️ 云端 D1 自动快照与一键时光机回滚
  // =========================================================================
  async function openSnapshotTimeMachineModal() {
    const { body, hdrActions } = createModalShell(
      'wb-snap-modal',
      '🛡️ 云端 D1 时光机快照与全站备份',
      '每日自动留存 7 天 · 回滚前自动双保险',
      920
    );

    const btnSnapAll = document.createElement('button');
    btnSnapAll.type = 'button';
    btnSnapAll.className = 'btn-sm';
    btnSnapAll.style.cssText = 'background:#eff6ff;color:#1d4ed8;border-color:#93c5fd;';
    btnSnapAll.textContent = '📸 立即全站快照';
    const btnExportAll = document.createElement('button');
    btnExportAll.type = 'button';
    btnExportAll.className = 'btn-sm';
    btnExportAll.style.cssText = 'background:#ecfdf5;color:#047857;border-color:#6ee7b7;';
    btnExportAll.textContent = '📦 下载全站备份(.json)';
    hdrActions.insertBefore(btnExportAll, hdrActions.firstChild);
    hdrActions.insertBefore(btnSnapAll, hdrActions.firstChild);

    async function load() {
      body.innerHTML = '<div style="text-align:center;color:#64748b;padding:28px 0;font-size:13px;">⏳ 正在读取云端快照列表...</div>';
      try {
        const resp = await fetch('/api/snapshots');
        const j = await resp.json();
        if (!j || !j.ok) throw new Error((j && j.error) || '读取失败');
        const snaps = Array.isArray(j.snapshots) ? j.snapshots : [];
        const reasonMap = { daily: '📅 每日自动', manual: '📸 手动备份', pre_restore: '🛟 回滚前保险', pre_delete: '🗑️ 删除前保险' };
        const summaryHtml = `
          <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:8px;padding:8px 12px;border-radius:8px;background:#f8fafc;border:1px solid #cbd5e1;font-size:12px;">
            <span>共 <b>${snaps.length}</b> 份云端快照 · 总占用 <b>${fmtBytes(j.totalSnapBytes)}</b></span>
            <span style="color:#64748b;">每天首次写入任何板块前，系统自动留存当天改前快照（保留近 7 天），误清/误导入随时一键回滚。</span>
          </div>
        `;
        const tableHtml = snaps.length
          ? `<div style="border:1px solid #e2e8f0;border-radius:8px;overflow:auto;background:#fff;">
              <table style="width:100%;border-collapse:collapse;font-size:12px;">
                <thead><tr style="background:#f1f5f9;text-align:left;color:#334155;">
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">快照日期 / 时间</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">数据板块</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">来源</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">体积</th>
                  <th style="padding:6px 8px;border-bottom:1px solid #e2e8f0;">操作</th>
                </tr></thead>
                <tbody>${snaps.map(s => `
                  <tr>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;font-family:monospace;">${esc(s.snap_day)} · ${fmtTime(s.created_at)}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;font-weight:600;">${esc(D1_KEY_LABELS[s.mod_key] || s.mod_key)}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;"><span class="pill" style="font-size:11px;background:#f1f5f9;color:#334155;">${esc(reasonMap[s.reason] || s.reason)}</span></td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;color:#64748b;">${fmtBytes(s.byte_size)}</td>
                    <td style="padding:6px 8px;border-bottom:1px solid #f1f5f9;white-space:nowrap;">
                      <button type="button" class="btn-sm wbs-restore" data-id="${esc(s.snap_id)}" data-key="${esc(D1_KEY_LABELS[s.mod_key] || s.mod_key)}" data-day="${esc(s.snap_day)}" style="font-size:11px;padding:2px 8px;background:#eff6ff;color:#1d4ed8;border-color:#93c5fd;">⏪ 恢复到此版本</button>
                      <button type="button" class="btn-sm wbs-del" data-id="${esc(s.snap_id)}" style="font-size:11px;padding:2px 6px;color:#b91c1c;">✕</button>
                    </td>
                  </tr>`).join('')}
                </tbody>
              </table>
            </div>`
          : `<div style="text-align:center;color:#64748b;padding:32px 12px;font-size:13px;">当前尚无快照，点右上角「📸 立即全站快照」即可马上给全站留存一份保险！</div>`;
        body.innerHTML = summaryHtml + tableHtml;

        body.querySelectorAll('.wbs-restore').forEach(btn => {
          btn.onclick = async () => {
            if (!confirm(`确认将【${btn.dataset.key}】回滚到 ${btn.dataset.day} 的快照吗？\n（回滚前系统会自动先给当前版本留一份保险快照，随时可反悔）`)) return;
            btn.disabled = true;
            try {
              const r = await fetch('/api/snapshots', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ action: 'restore', snapId: btn.dataset.id })
              });
              const rj = await r.json();
              if (!rj || !rj.ok) throw new Error((rj && rj.error) || '回滚失败');
              toast(`✅ 已恢复【${btn.dataset.key}】到 ${btn.dataset.day}，正在刷新页面加载最新数据...`, 'success');
              setTimeout(() => global.location.reload(), 900);
            } catch (err) {
              toast('回滚失败：' + (err && err.message || err), 'error');
              btn.disabled = false;
            }
          };
        });
        body.querySelectorAll('.wbs-del').forEach(btn => {
          btn.onclick = async () => {
            await fetch(`/api/snapshots?id=${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
            await load();
          };
        });
      } catch (err) {
        body.innerHTML = `<div style="color:#b91c1c;text-align:center;padding:26px;">❌ 读取失败：${esc(err && err.message || err)}</div>`;
      }
    }

    btnSnapAll.onclick = async () => {
      btnSnapAll.disabled = true;
      btnSnapAll.textContent = '⏳ 快照中...';
      try {
        const r = await fetch('/api/snapshots', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'create', modKey: '*' })
        });
        const j = await r.json();
        if (!j || !j.ok) throw new Error((j && j.error) || '创建失败');
        toast(`✅ 已为 ${j.createdCount || 0} 个板块创建即时快照`, 'success');
        await load();
      } catch (err) {
        toast('创建快照失败：' + (err && err.message || err), 'error');
      } finally {
        btnSnapAll.disabled = false;
        btnSnapAll.textContent = '📸 立即全站快照';
      }
    };

    btnExportAll.onclick = async () => {
      btnExportAll.disabled = true;
      btnExportAll.textContent = '⏳ 打包中...';
      try {
        const r = await fetch('/api/snapshots', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'export_all' })
        });
        const j = await r.json();
        if (!j || !j.ok) throw new Error((j && j.error) || '导出失败');
        const blob = new Blob([JSON.stringify(j, null, 2)], { type: 'application/json;charset=utf-8' });
        const url = URL.createObjectURL(blob);
        const a = document.createElement('a');
        a.href = url;
        a.download = `workbench_full_backup_${new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10)}.json`;
        document.body.appendChild(a);
        a.click();
        a.remove();
        setTimeout(() => URL.revokeObjectURL(url), 4000);
        toast(`📦 已导出全站 ${j.keyCount || 0} 个板块备份包`, 'success');
      } catch (err) {
        toast('打包导出失败：' + (err && err.message || err), 'error');
      } finally {
        btnExportAll.disabled = false;
        btnExportAll.textContent = '📦 下载全站备份(.json)';
      }
    };

    await load();
  }

  // =========================================================================
  // 3. 🚨 每日收工一键「全站漏项体检雷达」（5 公司 + 全板块统一扫雷）
  // =========================================================================
  function parseIsoDay(raw) {
    const s = String(raw || '').trim();
    const m = s.match(/(20\d{2})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
    if (!m) return '';
    return `${m[1]}-${String(Number(m[2])).padStart(2, '0')}-${String(Number(m[3])).padStart(2, '0')}`;
  }

  function daysBetween(dayA, dayB) {
    if (!dayA || !dayB) return 0;
    const ta = Date.parse(dayA + 'T00:00:00Z');
    const tb = Date.parse(dayB + 'T00:00:00Z');
    if (!Number.isFinite(ta) || !Number.isFinite(tb)) return 0;
    return Math.round((tb - ta) / 86400000);
  }

  async function openDailyHealthRadarModal() {
    const { body, hdrActions, close } = createModalShell(
      'wb-radar-modal',
      '🚨 每日收工全站漏项体检雷达',
      '跨 5 公司自动扫雷 · 催单文本一键复制',
      980
    );

    const btnRescan = document.createElement('button');
    btnRescan.type = 'button';
    btnRescan.className = 'btn-sm';
    btnRescan.textContent = '🔄 重新扫描';
    hdrActions.insertBefore(btnRescan, hdrActions.firstChild);

    async function runScan() {
      body.innerHTML = '<div style="text-align:center;color:#64748b;padding:32px 0;font-size:13px;">⏳ 正在并发扫描 5 家公司黄单底表、16列台账、气体/不在帐待打队列与呆滞品...</div>';
      try {
        const load = k => (global.WB && global.WB.Store ? global.WB.Store.load(k).catch(() => null) : Promise.resolve(null));
        const todayIso = new Date(Date.now() + 8 * 3600 * 1000).toISOString().slice(0, 10);

        const [
          yHjf, yKps, yBjl, yCkm, yOstVn,
          cHjf, cKps, cBjl, cCkm, cOstVn,
          gasDb,
          sHjf, sKps, sBjl, sCkm, sOstVn
        ] = await Promise.all([
          load('mod_yellow_slip'), load('kps_yellow_slip_db'), load('bjl_yellow_slip_db'), load('ckm_yellow_slip_db'), load('ost_vnext_yellow_slip_db'),
          load('mod_16col_yellow'), load('kps_14col_dedup_v1'), load('bjl_16col_dedup_v1'), load('ckm_16col_dedup_v1'), load('ost_vnext_16col_dedup_v1'),
          load('mod_gas_borrow'),
          load('mod_stagnant'), load('kps_stagnant_db'), load('bjl_stagnant_db'), load('ckm_stagnant_db'), load('ost_vnext_stagnant_db')
        ]);

        // 1) 超 2 天未回收黄单扫描
        const overdueYellow = [];
        const yellowBuckets = [
          ['HJF', yHjf], ['KPS', yKps], ['BJL', yBjl], ['CKM', yCkm], ['OST(新)', yOstVn]
        ];
        for (const [comp, db] of yellowBuckets) {
          const rows = Array.isArray(db?.rows) ? db.rows : (Array.isArray(db?.ledgerRows) ? db.ledgerRows : []);
          const seenDoc = new Set();
          for (const r of rows) {
            if (!Array.isArray(r) || r.length < 10) continue;
            const docNo = String(r[1] || r[0] || '').trim();
            if (!docNo || seenDoc.has(`${comp}::${docNo}`)) continue;
            const dateStr = parseIsoDay(r[0] || r[2] || '');
            const qty = parseFloat(String(r[7] ?? r[6] ?? '').replace(/,/g, '')) || 0;
            if (qty < 0) continue;
            const yStat = String(r[13] ?? '').trim();
            const remarkAll = r.slice(10).join(' ');
            if (/^是$|回冲|已收/.test(yStat) || /自取|补单|回冲/.test(remarkAll)) continue;
            const age = dateStr ? daysBetween(dateStr, todayIso) : 0;
            if (age >= 2) {
              seenDoc.add(`${comp}::${docNo}`);
              overdueYellow.push({
                comp,
                docNo,
                date: dateStr,
                age,
                dept: String(r[9] || r[8] || '').trim(),
                person: String(r[10] || r[9] || '').trim(),
                name: String(r[4] || r[3] || '').trim()
              });
            }
          }
        }
        overdueYellow.sort((a, b) => b.age - a.age);

        // 2) 气体/不在帐待打队列未入总账
        const gasRecs = Array.isArray(gasDb?.records) ? gasDb.records : [];
        const pendingGas = gasRecs.filter(r => r && !r.inLedger);

        // 3) 16列红字负数未标回冲 & 数量异常突增（>=50 且 >= 同编码历史中位数 10 倍）
        const negMissingRev = [];
        const qtySpikes = [];
        const colBuckets = [
          ['HJF', cHjf], ['KPS', cKps], ['BJL', cBjl], ['CKM', cCkm], ['OST(新)', cOstVn]
        ];
        for (const [comp, db] of colBuckets) {
          const rows = Array.isArray(db?.rows) ? db.rows : (Array.isArray(db?.mainRows) ? db.mainRows : []);
          const codeHist = new Map();
          const parsedRows = [];
          for (const r of rows) {
            if (!Array.isArray(r) || r.length < 8) continue;
            const code = String(r[3] || r[2] || '').trim();
            const name = String(r[4] || r[3] || '').trim();
            const qty = parseFloat(String(r[7] ?? r[6] ?? '').replace(/,/g, ''));
            const docNo = String(r[1] || r[0] || '').trim();
            const dateStr = parseIsoDay(r[0] || r[2] || '');
            const yStat = String(r[13] ?? '').trim();
            if (!Number.isFinite(qty)) continue;
            if (qty < 0 && yStat !== '回冲') {
              negMissingRev.push({ comp, docNo, date: dateStr, code, name, qty, yStat });
            }
            if (qty > 0 && code) {
              if (!codeHist.has(code)) codeHist.set(code, []);
              codeHist.get(code).push(qty);
              parsedRows.push({ comp, docNo, date: dateStr, code, name, qty });
            }
          }
          // 检测同编码数量突增（至少有 3 笔历史样本才比对，避免误报）
          for (const [code, arr] of codeHist.entries()) {
            if (arr.length < 3) continue;
            const sorted = arr.slice().sort((a, b) => a - b);
            const med = sorted[Math.floor(sorted.length / 2)] || 1;
            const maxVal = sorted[sorted.length - 1];
            if (maxVal >= 50 && maxVal >= med * 10) {
              const hit = parsedRows.find(p => p.code === code && p.qty === maxVal);
              if (hit) qtySpikes.push({ ...hit, median: med, ratio: Math.round(maxVal / med) });
            }
          }
        }

        // 4) 呆滞品 5 公司底表状态
        const stagSummary = [
          ['HJF', sHjf], ['KPS', sKps], ['BJL', sBjl], ['CKM', sCkm], ['OST(新)', sOstVn]
        ].map(([comp, db]) => {
          const hist = Array.isArray(db?.consumeLogs) ? db.consumeLogs : (Array.isArray(db?.logs) ? db.logs : []);
          const last = hist.length ? (hist[hist.length - 1]?.date || hist[0]?.date || '已建档') : (db ? '已建档' : '未导入');
          return { comp, cnt: hist.length, last };
        });

        const totalAlerts = overdueYellow.length + pendingGas.length + negMissingRev.length + qtySpikes.length;
        const summaryHtml = `
          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(175px,1fr));gap:8px;">
            <div style="padding:10px 12px;border-radius:8px;background:${overdueYellow.length ? '#fef2f2' : '#ecfdf5'};border:1px solid ${overdueYellow.length ? '#fecaca' : '#a7f3d0'};">
              <div style="font-size:11px;color:#64748b;">📄 超2天未回黄单</div>
              <div style="font-size:20px;font-weight:800;color:${overdueYellow.length ? '#b91c1c' : '#047857'};">${overdueYellow.length} <span style="font-size:12px;">单</span></div>
            </div>
            <div style="padding:10px 12px;border-radius:8px;background:${pendingGas.length ? '#fffbeb' : '#ecfdf5'};border:1px solid ${pendingGas.length ? '#fde68a' : '#a7f3d0'};">
              <div style="font-size:11px;color:#64748b;">⛽ 气体/不在帐待打</div>
              <div style="font-size:20px;font-weight:800;color:${pendingGas.length ? '#b45309' : '#047857'};">${pendingGas.length} <span style="font-size:12px;">张未入总账</span></div>
            </div>
            <div style="padding:10px 12px;border-radius:8px;background:${negMissingRev.length ? '#fef2f2' : '#ecfdf5'};border:1px solid ${negMissingRev.length ? '#fecaca' : '#a7f3d0'};">
              <div style="font-size:11px;color:#64748b;">📊 负数漏标「回冲」</div>
              <div style="font-size:20px;font-weight:800;color:${negMissingRev.length ? '#b91c1c' : '#047857'};">${negMissingRev.length} <span style="font-size:12px;">行</span></div>
            </div>
            <div style="padding:10px 12px;border-radius:8px;background:${qtySpikes.length ? '#fff7ed' : '#ecfdf5'};border:1px solid ${qtySpikes.length ? '#fed7aa' : '#a7f3d0'};">
              <div style="font-size:11px;color:#64748b;">📈 数量异常突增(≥10倍)</div>
              <div style="font-size:20px;font-weight:800;color:${qtySpikes.length ? '#c2410c' : '#047857'};">${qtySpikes.length} <span style="font-size:12px;">条可疑</span></div>
            </div>
          </div>
        `;

        const sections = [];

        if (overdueYellow.length) {
          sections.push(`
            <div style="border:1px solid #fecaca;border-radius:8px;overflow:hidden;background:#fff;">
              <div style="padding:7px 10px;background:#fef2f2;display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
                <b style="font-size:12.5px;color:#991b1b;">📄 超 2 天未回收黄单（共 ${overdueYellow.length} 单，按逾期天数倒序）</b>
                <div style="display:flex;gap:6px;">
                  <button type="button" id="wbr-copy-chase" class="btn-sm" style="background:#fff;color:#991b1b;border-color:#fca5a5;">📋 一键复制催单文本</button>
                  <button type="button" class="btn-sm wbr-jump" data-mod="mod_yellow_slip">去处理 ↗</button>
                </div>
              </div>
              <div style="max-height:190px;overflow:auto;">
                <table style="width:100%;border-collapse:collapse;font-size:11.5px;">
                  <thead><tr style="background:#f8fafc;text-align:left;"><th style="padding:4px 7px;">公司</th><th style="padding:4px 7px;">单据号</th><th style="padding:4px 7px;">日期</th><th style="padding:4px 7px;">逾期</th><th style="padding:4px 7px;">部门/领料人</th><th style="padding:4px 7px;">首行物资</th></tr></thead>
                  <tbody>${overdueYellow.slice(0, 60).map(x => `
                    <tr style="border-top:1px solid #f1f5f9;">
                      <td style="padding:4px 7px;font-weight:700;">${esc(x.comp)}</td>
                      <td style="padding:4px 7px;font-family:monospace;">${esc(x.docNo)}</td>
                      <td style="padding:4px 7px;">${esc(x.date)}</td>
                      <td style="padding:4px 7px;color:#dc2626;font-weight:700;">${x.age} 天</td>
                      <td style="padding:4px 7px;">${esc(x.dept)} ${esc(x.person)}</td>
                      <td style="padding:4px 7px;color:#475569;">${esc(x.name)}</td>
                    </tr>`).join('')}</tbody>
                </table>
              </div>
            </div>
          `);
        }

        if (pendingGas.length) {
          sections.push(`
            <div style="border:1px solid #fde68a;border-radius:8px;overflow:hidden;background:#fff;">
              <div style="padding:7px 10px;background:#fffbeb;display:flex;justify-content:space-between;align-items:center;">
                <b style="font-size:12.5px;color:#92400e;">⛽ 气体/不在帐「待打队列」尚有 ${pendingGas.length} 张未入总账</b>
                <button type="button" class="btn-sm wbr-jump" data-mod="mod_gas_borrow">前往打印/入账 ↗</button>
              </div>
              <div style="padding:6px 10px;font-size:12px;color:#475569;">
                ${pendingGas.slice(0, 12).map(r => `<span class="pill" style="margin:2px;background:#fefce8;border:1px solid #fde68a;color:#854d0e;">${esc(r.company || 'HJF')} · ${esc(r.dept || '')} ${esc(r.person || '')} (${r.kind === 'gas' ? esc(r.gasType || '气体') : '不在帐'})</span>`).join('')}
              </div>
            </div>
          `);
        }

        if (negMissingRev.length) {
          sections.push(`
            <div style="border:1px solid #fecaca;border-radius:8px;overflow:hidden;background:#fff;">
              <div style="padding:7px 10px;background:#fef2f2;display:flex;justify-content:space-between;align-items:center;">
                <b style="font-size:12.5px;color:#991b1b;">📊 16 列红字负数未标「回冲」（${negMissingRev.length} 行）</b>
                <button type="button" class="btn-sm wbr-jump" data-mod="mod_16col_yellow">去核查 ↗</button>
              </div>
              <div style="padding:6px 10px;font-size:11.5px;color:#475569;max-height:130px;overflow:auto;">
                ${negMissingRev.slice(0, 20).map(x => `<div>• [${esc(x.comp)}] ${esc(x.docNo)} · ${esc(x.name)} · 数量 <b style="color:#dc2626;">${x.qty}</b>（当前 N 列：${esc(x.yStat || '空')}）</div>`).join('')}
              </div>
            </div>
          `);
        }

        if (qtySpikes.length) {
          sections.push(`
            <div style="border:1px solid #fed7aa;border-radius:8px;overflow:hidden;background:#fff;">
              <div style="padding:7px 10px;background:#fff7ed;display:flex;justify-content:space-between;align-items:center;">
                <b style="font-size:12.5px;color:#9a3412;">📈 数量异常突增预警（单笔 ≥ 历史中位数 10 倍，防少打小数点/多打 0）</b>
              </div>
              <div style="padding:6px 10px;font-size:11.5px;color:#475569;max-height:140px;overflow:auto;">
                ${qtySpikes.slice(0, 20).map(x => `<div>• [${esc(x.comp)}] ${esc(x.date)} ${esc(x.docNo)} · <b>${esc(x.name)}</b>（${esc(x.code)}）：本笔 <b style="color:#c2410c;">${x.qty}</b> vs 历史中位 ${x.median}（<b>${x.ratio}x</b>）</div>`).join('')}
              </div>
            </div>
          `);
        }

        const stagBar = `
          <div style="padding:8px 10px;border-radius:8px;background:#f8fafc;border:1px solid #e2e8f0;font-size:11.5px;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
            <b>🧱 呆滞品 5 公司档案：</b>
            ${stagSummary.map(s => `<span class="pill" style="background:#fff;border:1px solid #cbd5e1;color:#334155;">${esc(s.comp)}: ${s.cnt ? `${s.cnt}笔(${esc(s.last)})` : esc(s.last)}</span>`).join('')}
          </div>
        `;

        body.innerHTML = summaryHtml
          + (totalAlerts === 0
            ? '<div style="text-align:center;padding:24px;border-radius:10px;background:#ecfdf5;border:1px solid #a7f3d0;color:#065f46;font-weight:700;font-size:14px;">✅ 全部检查通过！今日 5 公司台账无明显漏项，可以安心收工！</div>'
            : sections.join(''))
          + stagBar;

        const chaseBtn = body.querySelector('#wbr-copy-chase');
        if (chaseBtn) {
          chaseBtn.onclick = () => {
            const byComp = {};
            overdueYellow.forEach(x => {
              if (!byComp[x.comp]) byComp[x.comp] = [];
              byComp[x.comp].push(x);
            });
            const lines = [`【黄单回收提醒 ${todayIso}】以下出库黄单超2天未回收，请尽快交回仓库：`];
            for (const [comp, list] of Object.entries(byComp)) {
              lines.push(`\n▶ ${comp}（${list.length}单）：`);
              list.slice(0, 30).forEach(x => {
                lines.push(`- ${x.date} | ${x.docNo} | ${x.dept} ${x.person}（逾期${x.age}天）`);
              });
            }
            if (global.WB && global.WB.Utils && global.WB.Utils.copyText) {
              global.WB.Utils.copyText(lines.join('\n')).then(() => toast('📋 已复制催单文本，可直接粘贴发群！', 'success'));
            }
          };
        }

        body.querySelectorAll('.wbr-jump').forEach(btn => {
          btn.onclick = () => {
            const mod = btn.dataset.mod;
            close();
            if (typeof global.wbSwitchTabWithFiles === 'function') global.wbSwitchTabWithFiles(mod);
            else if (typeof global.switchTab === 'function') global.switchTab(mod);
            else {
              const nav = document.querySelector(`[data-mod="${mod}"]`);
              if (nav) nav.click();
            }
          };
        });
      } catch (err) {
        body.innerHTML = `<div style="color:#b91c1c;text-align:center;padding:26px;">❌ 扫描失败：${esc(err && err.message || err)}</div>`;
      }
    }

    btnRescan.onclick = runScan;
    await runScan();
  }

  // =========================================================================
  // 4. 📱 手机拍照直传电脑收件箱（后台轻轮询 + 一键接收免重跑 AI）
  // =========================================================================
  const MOBILE_PNG_B64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  function makeMobileVirtualFile(entry) {
    const bin = atob(MOBILE_PNG_B64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    const fname = (entry.fileName && /\.(png|jpe?g|webp|bmp)$/i.test(entry.fileName)) ? entry.fileName : 'mobile_capture.jpg';
    const f = new File([bytes], fname, { type: 'image/jpeg' });
    f.__wbAiResult = entry.aiResult;
    return f;
  }

  let _lastMobileCount = 0;
  let _lastMobileTs = 0;

  async function pollMobileInbox(notifyNew = false) {
    try {
      const resp = await fetch('/api/mobile-inbox?countOnly=1');
      if (!resp || !resp.ok) return;
      const j = await resp.json();
      if (!j || !j.ok) return;
      const cnt = Number(j.count) || 0;
      const latestTs = Number(j.latestTs) || 0;
      const pill = document.getElementById('wb-bg-pill');
      if (pill) {
        if (cnt > 0) {
          pill.style.display = 'inline-flex';
          pill.textContent = `📱 手机来单 (${cnt})`;
          pill.title = '点击查看手机刚拍传过来的单据，一键送入目标板块';
          pill.onclick = () => openMobileInboxModal();
        } else if (pill.textContent && pill.textContent.includes('手机来单')) {
          pill.style.display = 'none';
          pill.textContent = '';
        }
      }
      if (notifyNew && cnt > 0 && latestTs > _lastMobileTs && _lastMobileTs > 0) {
        toast(`📱 收到手机拍传新单据（共 ${cnt} 张待收），点顶栏「📱 手机来单」一键接收`, 'success');
      }
      _lastMobileCount = cnt;
      if (latestTs > 0) _lastMobileTs = latestTs;
    } catch (_) {}
  }

  async function openMobileInboxModal() {
    const { body, hdrActions, close } = createModalShell(
      'wb-mobile-inbox-modal',
      '📱 手机拍单直传收件箱',
      '手机拍照 → 云端 AI 识图 → 电脑一键免耗额接收',
      860
    );

    const mobileUrl = `${global.location.origin}/m.html`;
    const btnRefresh = document.createElement('button');
    btnRefresh.type = 'button';
    btnRefresh.className = 'btn-sm';
    btnRefresh.textContent = '🔄 刷新';
    hdrActions.insertBefore(btnRefresh, hdrActions.firstChild);

    async function load() {
      const topBanner = `
        <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding:10px 12px;border-radius:8px;background:#eff6ff;border:1px solid #bfdbfe;font-size:12.5px;">
          <div>
            <b>📲 手机端极速拍单网址：</b>
            <code style="background:#fff;padding:2px 6px;border-radius:5px;border:1px solid #cbd5e1;color:#1d4ed8;">${esc(mobileUrl)}</code>
            <div style="font-size:11px;color:#475569;margin-top:3px;">手机浏览器打开并登录同一账号（建议添加到手机主屏幕），在仓库现场拍照自动识图直推到这里，彻底省掉微信中转！</div>
          </div>
          <div style="display:flex;gap:6px;">
            <button type="button" id="wbm-copy-url" class="btn-sm" style="background:#2563eb;color:#fff;border-color:#2563eb;">📋 复制手机网址</button>
            <a href="/m.html" target="_blank" class="btn-sm" style="text-decoration:none;">↗ 预览手机页</a>
          </div>
        </div>
      `;
      body.innerHTML = topBanner + '<div style="text-align:center;color:#64748b;padding:24px;">⏳ 正在读取手机来单...</div>';
      const copyBtn = body.querySelector('#wbm-copy-url');
      if (copyBtn) {
        copyBtn.onclick = () => {
          if (global.WB && global.WB.Utils && global.WB.Utils.copyText) {
            global.WB.Utils.copyText(mobileUrl).then(() => toast('已复制手机拍单网址，发到微信/手机浏览器打开即可！', 'success'));
          }
        };
      }
      try {
        const resp = await fetch('/api/mobile-inbox');
        const j = await resp.json();
        if (!j || !j.ok) throw new Error((j && j.error) || '读取失败');
        const items = Array.isArray(j.items) ? j.items : [];
        const listHtml = items.length
          ? items.map(it => {
              const rows = (it.aiResult && it.aiResult.data && Array.isArray(it.aiResult.data.rows)) ? it.aiResult.data.rows : [];
              const mName = (it.aiResult && it.aiResult.model) || 'AI';
              const isFree = it.aiResult && it.aiResult.tier === 'backup-free';
              return `
                <div style="display:flex;gap:10px;align-items:center;padding:10px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;margin-bottom:8px;">
                  ${it.thumbDataUrl ? `<img src="${it.thumbDataUrl}" alt="" style="width:56px;height:56px;object-fit:cover;border-radius:6px;border:1px solid #cbd5e1;flex:0 0 auto;"/>` : ''}
                  <div style="flex:1;min-width:0;">
                    <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px;">
                      <span class="pill" style="font-size:11px;background:#fefce8;color:#854d0e;border:1px solid #fde68a;">${esc(MOD_LABELS[it.targetMod] || it.targetMod)}</span>
                      <span class="pill" style="font-size:11px;background:${isFree ? '#ecfdf5;color:#047857' : '#eff6ff;color:#1d4ed8'};">${isFree ? '🆓' : '🤖'} ${esc(mName)}</span>
                      <span style="font-size:11px;color:#64748b;">${fmtTime(it.ts)} · 共 ${rows.length} 条物资</span>
                    </div>
                    <div style="font-size:12.5px;font-weight:700;color:#0f172a;">${esc(it.summary || it.fileName)}</div>
                    <div style="font-size:11px;color:#475569;margin-top:2px;">${esc(rows.slice(0, 3).map(r => `${r.name || r.code}${r.qty ? '×' + r.qty + (r.unit || '') : ''}`).join('、'))}</div>
                  </div>
                  <div style="display:flex;gap:6px;flex:0 0 auto;">
                    <button type="button" class="btn-sm wbm-accept" data-id="${esc(it.id)}" style="background:#2563eb;color:#fff;border-color:#2563eb;">✅ 接收并送入</button>
                    <button type="button" class="btn-sm wbm-drop" data-id="${esc(it.id)}" style="color:#b91c1c;">✕</button>
                  </div>
                </div>
              `;
            }).join('')
          : '<div style="text-align:center;color:#94a3b8;padding:34px 12px;font-size:13px;">当前没有待接收的手机照片 — 用手机打开上方网址拍一张，几秒内就会自动出现在这里</div>';

        body.innerHTML = topBanner + `<div style="overflow:auto;">${listHtml}</div>`;
        const copyBtn2 = body.querySelector('#wbm-copy-url');
        if (copyBtn2) {
          copyBtn2.onclick = () => {
            if (global.WB && global.WB.Utils && global.WB.Utils.copyText) {
              global.WB.Utils.copyText(mobileUrl).then(() => toast('已复制手机拍单网址！', 'success'));
            }
          };
        }
        body.querySelectorAll('.wbm-accept').forEach(btn => {
          btn.onclick = async () => {
            const it = items.find(x => x.id === btn.dataset.id);
            if (!it) return;
            close();
            const vf = makeMobileVirtualFile(it);
            const target = (it.targetMod && global.WB && global.WB.modules && global.WB.modules[it.targetMod]) ? it.targetMod : 'mod_hjf_embed';
            await fetch(`/api/mobile-inbox?id=${encodeURIComponent(it.id)}`, { method: 'DELETE' }).catch(() => {});
            pollMobileInbox(false);
            if (typeof global.wbSwitchTabWithFiles === 'function') {
              await global.wbSwitchTabWithFiles(target, [vf]);
            }
            toast(`📱 已免耗额接收手机拍单 → 【${MOD_LABELS[target] || target}】`, 'success');
          };
        });
        body.querySelectorAll('.wbm-drop').forEach(btn => {
          btn.onclick = async () => {
            const dropped = items.find(x => x.id === btn.dataset.id);
            await fetch(`/api/mobile-inbox?id=${encodeURIComponent(btn.dataset.id)}`, { method: 'DELETE' });
            if (dropped && global.WB && global.WB.Trash) {
              global.WB.Trash.push({
                modId: 'wb_mobile_inbox',
                modLabel: '手机来单',
                category: 'mobile_item',
                title: `移除手机来单：${dropped.summary || dropped.fileName || dropped.id}`,
                summary: `目标模块：${MOD_LABELS[dropped.targetMod] || dropped.targetMod || 'HJF'}`,
                count: 1,
                restoreAction: 'mobile_inbox',
                payload: { item: dropped }
              });
            }
            await load();
            pollMobileInbox(false);
          };
        });
      } catch (err) {
        body.innerHTML = topBanner + `<div style="color:#b91c1c;text-align:center;padding:24px;">读取失败：${esc(err && err.message || err)}</div>`;
      }
    }

    btnRefresh.onclick = load;
    await load();
  }

  // 注册手机来单垃圾桶恢复器
  if (global.WB && global.WB.Trash) {
    global.WB.Trash.registerRestorer('wb_mobile_inbox', async (entry, { jump }) => {
      const it = entry && entry.payload && entry.payload.item;
      if (!it) return { ok: false, msg: '手机来单数据缺失' };
      const r = await fetch('/api/mobile-inbox', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(it)
      });
      if (!r.ok) return { ok: false, msg: '云端恢复失败' };
      pollMobileInbox(false);
      if (jump) setTimeout(() => openMobileInboxModal(), 60);
      return { ok: true, msg: `已恢复手机来单：${it.summary || it.fileName || ''}` };
    });
  }

  // =========================================================================
  // 5. 🗑️ 全站垃圾桶（30天自动保留 · 一键静默恢复 & 一键恢复并跳回查看）
  // =========================================================================
  function syncTrashBadges(cnt) {
    const n = Number(cnt != null ? cnt : (global.WB && global.WB.Trash ? global.WB.Trash.count() : 0)) || 0;
    const b1 = document.getElementById('wb-trash-badge');
    if (b1) {
      b1.textContent = n > 99 ? '99+' : String(n);
      b1.style.display = n > 0 ? 'inline-flex' : 'none';
    }
    const b2 = document.getElementById('wb-trash-edge-badge');
    if (b2) {
      b2.textContent = n > 99 ? '99+' : String(n);
      b2.style.display = n > 0 ? 'inline-flex' : 'none';
    }
    const btn = document.getElementById('wb-trash-btn');
    if (btn) {
      btn.title = n > 0
        ? `全站垃圾桶：当前有 ${n} 条近 30 天内可恢复的删除记录（点击查看或一键恢复）`
        : '全站垃圾桶：负责所有删除记录（自动保留 30 天，支持静默恢复与恢复并跳回）';
    }
  }

  function buildTrashDetailPreview(item) {
    const p = item && item.payload;
    if (!p) return '<div style="color:#94a3b8;font-size:11.5px;">（无额外明细快照）</div>';
    const lines = [];
    const pushRows = (label, arr) => {
      if (!Array.isArray(arr) || !arr.length) return;
      lines.push(`<div style="font-weight:700;color:#334155;margin-top:4px;">${esc(label)}（共 ${arr.length} 条）：</div>`);
      arr.slice(0, 10).forEach((r, idx) => {
        if (Array.isArray(r)) {
          lines.push(`<div style="font-size:11px;color:#475569;padding-left:8px;">${idx + 1}. ${esc(r.filter(x => x !== '' && x != null).slice(0, 7).join(' | '))}</div>`);
        } else if (r && typeof r === 'object') {
          const core = r.row || r;
          const parts = [
            core.date || core.cnDate || core.createdAt,
            core.dept || core.deptPerson || core.procDept,
            core.person,
            core.warehouse,
            core.code,
            core.name || core.gasType || core.fileName || core.docNo || core.fromRaw,
            core.qty != null && core.qty !== '' ? `×${core.qty}${core.unit || ''}` : (core.bottles ? `×${core.bottles}瓶` : ''),
            core.toVal ? `→ ${core.toVal}` : ''
          ].filter(Boolean);
          lines.push(`<div style="font-size:11px;color:#475569;padding-left:8px;">${idx + 1}. ${esc(parts.join(' · ') || JSON.stringify(core).slice(0, 110))}</div>`);
        } else {
          lines.push(`<div style="font-size:11px;color:#475569;padding-left:8px;">${idx + 1}. ${esc(String(r))}</div>`);
        }
      });
      if (arr.length > 10) {
        lines.push(`<div style="font-size:11px;color:#64748b;padding-left:8px;">… 还有 ${arr.length - 10} 条，恢复时将完整还原</div>`);
      }
    };
    pushRows('工作台行', p.workRows);
    pushRows('底表/台账记录', p.masterRows || p.records || p.rows || p.mainRows || p.items);
    pushRows('自取行', p.selfRows);
    pushRows('追踪/请购项', p.procItems);
    pushRows('现存量/对照项', p.stockItems || p.offStockItems || p.p4RefItems);
    pushRows('车间表/文件', p.workshops || p.pdfFiles);
    if (!lines.length) {
      const text = JSON.stringify(p);
      lines.push(`<div style="font-size:11px;color:#475569;word-break:break-all;">${esc(text.slice(0, 420))}${text.length > 420 ? '…' : ''}</div>`);
    }
    return `<div style="margin-top:6px;padding:7px 9px;border-radius:7px;background:#f8fafc;border:1px solid #e2e8f0;max-height:170px;overflow:auto;">${lines.join('')}</div>`;
  }

  async function openTrashBinModal() {
    const Trash = global.WB && global.WB.Trash;
    if (!Trash) return toast('垃圾桶引擎未加载', 'error');

    const { body, close, headerRight } = makeModal(
      'wb-trash-modal',
      '🗑️ 全站垃圾桶（近 30 天删除记录）',
      '支持一键「🤫 静默恢复」或「🎯 恢复并跳回查看」· 解决 Ctrl+Z 失效与旧记录找回 · 满 30 天自动清理',
      980
    );

    const btnSync = document.createElement('button');
    btnSync.className = 'btn-sm';
    btnSync.textContent = '🔄 刷新云端';
    headerRight.prepend(btnSync);

    let filterMod = 'ALL';
    let filterKw = '';
    const checkedIds = new Set();
    const expandedIds = new Set();

    function render() {
      const allItems = Trash.list();
      const filtered = Trash.list({ modId: filterMod, q: filterKw });
      syncTrashBadges(allItems.length);

      // 清理失效勾选
      const visibleIdSet = new Set(filtered.map(x => x.id));
      Array.from(checkedIds).forEach(id => { if (!visibleIdSet.has(id)) checkedIds.delete(id); });

      // 按模块分组统计
      const modCounts = new Map();
      allItems.forEach(it => {
        const key = it.modId || 'unknown';
        const prev = modCounts.get(key) || { modId: key, label: it.modLabel || MOD_LABELS[key] || key, cnt: 0 };
        prev.cnt += 1;
        modCounts.set(key, prev);
      });

      const now = Date.now();
      const modTabsHtml = `
        <button type="button" class="btn-sm wbt-mod" data-mod="ALL" style="${filterMod === 'ALL' ? 'background:#0f172a;color:#fff;border-color:#0f172a;' : ''}">全部 (${allItems.length})</button>
        ${Array.from(modCounts.values()).map(m => `
          <button type="button" class="btn-sm wbt-mod" data-mod="${esc(m.modId)}" style="${filterMod === m.modId ? 'background:#2563eb;color:#fff;border-color:#2563eb;' : ''}">${esc(m.label)} (${m.cnt})</button>
        `).join('')}
      `;

      const listHtml = filtered.length
        ? filtered.map(it => {
            const remMs = Math.max(0, (Number(it.expiresAt) || (Number(it.deletedAt) + Trash.RETENTION_MS)) - now);
            const remDays = Math.max(1, Math.ceil(remMs / 86400000));
            const expiringSoon = remDays <= 3;
            const isChecked = checkedIds.has(it.id);
            const isExpanded = expandedIds.has(it.id);
            return `
              <div style="border:1px solid ${isChecked ? '#60a5fa' : '#e2e8f0'};border-radius:10px;padding:10px 12px;background:${isChecked ? '#eff6ff' : '#fff'};margin-bottom:8px;">
                <div style="display:flex;align-items:flex-start;gap:10px;justify-content:space-between;flex-wrap:wrap;">
                  <div style="display:flex;align-items:flex-start;gap:8px;flex:1;min-width:260px;">
                    <input type="checkbox" class="wbt-chk" data-id="${esc(it.id)}" ${isChecked ? 'checked' : ''} style="margin-top:4px;cursor:pointer;width:15px;height:15px;"/>
                    <div style="flex:1;min-width:0;">
                      <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;margin-bottom:3px;">
                        <span class="pill" style="font-size:11px;background:#eff6ff;color:#1d4ed8;border:1px solid #bfdbfe;">${esc(it.modLabel || MOD_LABELS[it.modId] || it.modId)}</span>
                        ${it.company ? `<span class="pill" style="font-size:11px;background:#f1f5f9;color:#334155;border:1px solid #cbd5e1;">${esc(it.company)}</span>` : ''}
                        <span style="font-size:11px;color:#64748b;">🕒 ${fmtTime(it.deletedAt)}</span>
                        <span class="pill" style="font-size:10.5px;background:${expiringSoon ? '#fef2f2' : '#f8fafc'};color:${expiringSoon ? '#b91c1c' : '#64748b'};border:1px solid ${expiringSoon ? '#fecaca' : '#e2e8f0'};">⏳ 剩 ${remDays} 天</span>
                      </div>
                      <div style="font-size:13px;font-weight:700;color:#0f172a;word-break:break-word;">${esc(it.title)}</div>
                      ${it.summary ? `<div style="font-size:11.5px;color:#475569;margin-top:2px;word-break:break-word;">${esc(it.summary)}</div>` : ''}
                    </div>
                  </div>
                  <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;flex:0 0 auto;">
                    <button type="button" class="btn-sm wbt-detail" data-id="${esc(it.id)}" style="background:#f8fafc;">${isExpanded ? '收起' : '👁️ 详情'}</button>
                    <button type="button" class="btn-sm wbt-restore-silent" data-id="${esc(it.id)}" style="background:#ecfdf5;color:#047857;border-color:#6ee7b7;font-weight:700;" title="不切换当前页面，悄悄写回原位置并云同步">🤫 静默恢复</button>
                    <button type="button" class="btn-sm wbt-restore-jump" data-id="${esc(it.id)}" style="background:#2563eb;color:#fff;border-color:#2563eb;font-weight:700;" title="恢复后立即跳转到原模块原位置并绿框高亮给你看">🎯 恢复并跳回</button>
                    <button type="button" class="btn-sm wbt-remove" data-id="${esc(it.id)}" style="color:#b91c1c;padding:4px 7px;" title="彻底删除，不可找回">✕</button>
                  </div>
                </div>
                ${isExpanded ? buildTrashDetailPreview(it) : ''}
              </div>
            `;
          }).join('')
        : `<div style="text-align:center;color:#94a3b8;padding:44px 16px;font-size:13px;">
            ${allItems.length ? '当前筛选条件下无匹配删除记录' : '🗑️ 垃圾桶目前为空 — 以后你在任何模块删行、清空表格或删记录，都会自动留存在这里 30 天'}
          </div>`;

      body.innerHTML = `
        <div style="display:flex;gap:8px;align-items:center;flex-wrap:wrap;justify-content:space-between;padding:8px 10px;border-radius:9px;background:#f8fafc;border:1px solid #e2e8f0;">
          <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">${modTabsHtml}</div>
          <input type="text" id="wbt-search" value="${esc(filterKw)}" placeholder="🔍 搜索物资名、单号、车间、部门…" style="height:30px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;font-size:12px;min-width:210px;background:#fff;"/>
        </div>
        <div style="display:flex;gap:8px;align-items:center;justify-content:space-between;flex-wrap:wrap;">
          <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
            <label style="display:inline-flex;align-items:center;gap:5px;font-size:12px;color:#334155;cursor:pointer;">
              <input type="checkbox" id="wbt-chk-all" ${filtered.length && checkedIds.size === filtered.length ? 'checked' : ''}/>
              <span>全选当前 (${filtered.length})</span>
            </label>
            <button type="button" id="wbt-batch-silent" class="btn-sm" ${checkedIds.size ? '' : 'disabled'} style="background:#ecfdf5;color:#047857;border-color:#6ee7b7;font-weight:700;">🤫 批量静默恢复 (${checkedIds.size})</button>
          </div>
          <div style="display:flex;gap:6px;align-items:center;">
            <span style="font-size:11px;color:#64748b;">☁️ 已云同步 · 满 ${Trash.RETENTION_DAYS} 天自动过期清理</span>
            <button type="button" id="wbt-clear-all" class="btn-sm" ${allItems.length ? '' : 'disabled'} style="color:#b91c1c;border-color:#fecaca;background:#fef2f2;">🔥 清空垃圾桶</button>
          </div>
        </div>
        <div style="flex:1;overflow:auto;padding-right:2px;">${listHtml}</div>
      `;

      body.querySelectorAll('.wbt-mod').forEach(b => {
        b.onclick = () => { filterMod = b.dataset.mod; render(); };
      });
      const qInp = body.querySelector('#wbt-search');
      if (qInp) {
        qInp.oninput = () => {
          filterKw = qInp.value;
          const pos = qInp.selectionStart || filterKw.length;
          render();
          const q2 = body.querySelector('#wbt-search');
          if (q2) { q2.focus(); try { q2.setSelectionRange(pos, pos); } catch (_) {} }
        };
      }
      const chkAll = body.querySelector('#wbt-chk-all');
      if (chkAll) {
        chkAll.onchange = () => {
          if (chkAll.checked) filtered.forEach(x => checkedIds.add(x.id));
          else filtered.forEach(x => checkedIds.delete(x.id));
          render();
        };
      }
      body.querySelectorAll('.wbt-chk').forEach(cb => {
        cb.onchange = () => {
          if (cb.checked) checkedIds.add(cb.dataset.id);
          else checkedIds.delete(cb.dataset.id);
          render();
        };
      });
      body.querySelectorAll('.wbt-detail').forEach(b => {
        b.onclick = () => {
          const id = b.dataset.id;
          if (expandedIds.has(id)) expandedIds.delete(id);
          else expandedIds.add(id);
          render();
        };
      });
      body.querySelectorAll('.wbt-restore-silent').forEach(b => {
        b.onclick = async () => {
          b.disabled = true;
          b.textContent = '恢复中…';
          const res = await Trash.restore(b.dataset.id, { jump: false });
          if (res && res.ok) {
            toast(`🤫 已静默恢复：${res.msg || ''}`, 'success');
            render();
          } else {
            toast(`❌ 恢复失败：${(res && res.msg) || '未知错误'}`, 'error');
            render();
          }
        };
      });
      body.querySelectorAll('.wbt-restore-jump').forEach(b => {
        b.onclick = async () => {
          b.disabled = true;
          b.textContent = '跳回中…';
          const id = b.dataset.id;
          close();
          const res = await Trash.restore(id, { jump: true });
          if (res && res.ok) {
            toast(`🎯 已恢复并跳回：${res.msg || ''}`, 'success');
          } else {
            toast(`❌ 恢复失败：${(res && res.msg) || '未知错误'}`, 'error');
          }
        };
      });
      body.querySelectorAll('.wbt-remove').forEach(b => {
        b.onclick = async () => {
          await Trash.remove(b.dataset.id);
          toast('已彻底删除该条垃圾桶记录', 'info');
          render();
        };
      });
      const btnBatch = body.querySelector('#wbt-batch-silent');
      if (btnBatch) {
        btnBatch.onclick = async () => {
          const ids = Array.from(checkedIds);
          if (!ids.length) return;
          btnBatch.disabled = true;
          btnBatch.textContent = '批量恢复中…';
          const { okCount, failCount } = await Trash.restoreMany(ids, { jump: false });
          checkedIds.clear();
          toast(`🤫 批量静默恢复完成：成功 ${okCount} 条${failCount ? `，失败 ${failCount} 条` : ''}`, failCount ? 'warn' : 'success');
          render();
        };
      }
      const btnClear = body.querySelector('#wbt-clear-all');
      if (btnClear) {
        btnClear.onclick = async () => {
          if (!confirm(`确认彻底清空垃圾桶里的全部 ${allItems.length} 条记录吗？清空后将无法从垃圾桶恢复。`)) return;
          await Trash.clearAll();
          checkedIds.clear();
          toast('🔥 垃圾桶已清空', 'info');
          render();
        };
      }
    }

    btnSync.onclick = async () => {
      btnSync.disabled = true;
      btnSync.textContent = '⏳ 同步中…';
      await Trash.hydrate(true);
      btnSync.disabled = false;
      btnSync.textContent = '🔄 刷新云端';
      render();
      toast('已与云端垃圾桶同步', 'success');
    };

    render();
    Trash.hydrate(true).then(() => {
      if (document.getElementById('wb-trash-modal')) render();
    });
  }

  // 被动按钮点击热区采集 + 手机收件箱轻轮询 + 垃圾桶角标同步
  if (typeof document !== 'undefined' && !global.__wbPowerSuiteBound) {
    global.__wbPowerSuiteBound = true;
    document.addEventListener('click', e => {
      try {
        const mem = global.WB && global.WB.Memory;
        if (!mem || typeof mem.recordAction !== 'function') return;
        const btn = e.target && e.target.closest && e.target.closest('#main-container button, .wb-cmd-tile');
        if (!btn) return;
        const txt = String(btn.innerText || btn.textContent || '').replace(/\s+/g, ' ').trim();
        if (!txt || txt.length < 2 || /^[×✕\d]+$/.test(txt)) return;
        const curMod = (typeof global.__wbGetActiveModId === 'function' ? global.__wbGetActiveModId() : '') || 'global';
        mem.recordAction(curMod, txt);
      } catch (_) {}
    }, true);

    if (global.WB && global.WB.Trash) {
      global.WB.Trash.onChange(cnt => syncTrashBadges(cnt));
      document.addEventListener('DOMContentLoaded', () => syncTrashBadges());
    }

    setTimeout(() => {
      if (global.WB && global.WB.Memory) global.WB.Memory.hydrate(false);
      if (global.WB && global.WB.Trash) global.WB.Trash.hydrate(false).then(() => syncTrashBadges());
      pollMobileInbox(false);
    }, 2000);
    setInterval(() => {
      if (document.visibilityState === 'visible') pollMobileInbox(true);
    }, 15000);
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'visible') pollMobileInbox(true);
    });
  }

  global.WBPower = {
    openMemoryBrainModal,
    openSnapshotTimeMachineModal,
    openDailyHealthRadarModal,
    openMobileInboxModal,
    openTrashBinModal,
    syncTrashBadges,
    pollMobileInbox
  };
})(window);
