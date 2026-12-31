/**
 * 模块 OST(新)：OST 领料 14 列核算（新体系预备版，独立 iframe 沙箱隔离，暂按 HJF 模板运行）
 * 待正式规则确认后，直接修改 ost_lab_embed.html 顶部的 OST_VNEXT_QUICK_SWAP 与 HJF_GAS_AUTO_MATCH 即可。
 */
(function () {
  'use strict';

  WB.register({
    id: 'mod_ost_embed',
    icon: '⚡',
    title: 'OST 核算(新)',
    mount(container) {
      container.innerHTML = `
        <div class="panel wb-intro-bar" style="padding:6px 12px;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
            <b style="font-size:13px;">⚡ OST 物资出库核算（新体系）</b>
            <span class="pill" style="background:#fef3c7;color:#92400e;border:1px solid #fcd34d;font-size:11px;padding:1px 8px;">规则待替换</span>
          </div>
          <div style="display:flex;gap:8px;">
            <a href="./ost_lab_embed.html?v=20261231d" target="_blank" class="btn-sm" style="text-decoration:none;" title="在新标签页全屏打开 OST 新体系核算">↗ 全屏</a>
          </div>
        </div>
        <div class="hjf-iframe-shell" style="background:transparent;border:1px solid rgba(203,213,225,0.55);border-radius:10px;overflow:hidden;height:calc(100vh - 175px);min-height:680px;">
          <iframe id="wb-ost-embed-iframe" src="./ost_lab_embed.html?v=20261231d" allow="clipboard-write; clipboard-read" allowtransparency="true" style="width:100%;height:100%;border:none;display:block;background:transparent;" title="OST 物资出库核算（新体系）"></iframe>
        </div>
      `;
    },
    async handleIncomingFiles(files) {
      const imgs = Array.from(files || []).filter(f => (f.type && f.type.startsWith('image/')) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name || ''));
      const excels = Array.from(files || []).filter(f => /\.(xlsx|xls|xlsm|csv)$/i.test(f.name || ''));
      const fnName = imgs.length ? 'openHjfScreenshotTaskModal' : (excels.length ? 'handlePageDroppedExcelFiles' : '');
      if (!fnName) return;
      const deadline = Date.now() + 4500;
      let cw = null;
      while (Date.now() < deadline) {
        const ifr = document.getElementById('wb-ost-embed-iframe');
        cw = ifr && ifr.contentWindow;
        if (cw && typeof cw[fnName] === 'function') break;
        await new Promise(r => setTimeout(r, 120));
      }
      if (!cw || typeof cw[fnName] !== 'function') return;
      if (imgs.length) cw.openHjfScreenshotTaskModal(imgs);
      else if (excels.length) await cw.handlePageDroppedExcelFiles(excels);
    }
  });

  if (WB.Trash) {
    WB.Trash.registerRestorer('mod_ost_embed', async (item, opts) => {
      if (!document.getElementById('wb-ost-embed-iframe') && typeof window.wbEnsurePaneMounted === 'function') {
        await window.wbEnsurePaneMounted('mod_ost_embed');
      }
      const deadline = Date.now() + 5000;
      let cw = null;
      while (Date.now() < deadline) {
        const ifr = document.getElementById('wb-ost-embed-iframe');
        cw = ifr && ifr.contentWindow;
        if (cw && typeof cw.__wbRestoreFromTrash === 'function') break;
        await new Promise(r => setTimeout(r, 100));
      }
      if (!cw || typeof cw.__wbRestoreFromTrash !== 'function') {
        return { ok: false, msg: 'OST 核算页尚未加载完成，请稍后重试' };
      }
      return cw.__wbRestoreFromTrash(item, opts);
    });
  }
})();
