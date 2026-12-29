/**
 * 模块 KPS：KPS 领料 14 列核算（独立 iframe 沙箱物理隔离，全链路对齐 HJF 工作流）
 */
(function () {
  'use strict';

  WB.register({
    id: 'mod_kps_embed',
    icon: '🏗️',
    title: 'KPS 领料核算',
    mount(container) {
      container.innerHTML = `
        <div class="panel wb-intro-bar" style="padding:6px 12px;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <b style="font-size:13px;">🏗️ KPS 领料核算（PT. KARUNIA PERMAI SENTOSA）</b>
          </div>
          <div style="display:flex;gap:8px;">
            <a href="./kps_lab_embed.html?v=20261229b" target="_blank" class="btn-sm" style="text-decoration:none;" title="在新标签页全屏打开 KPS 领料核算">↗ 全屏</a>
          </div>
        </div>
        <div class="hjf-iframe-shell" style="background:transparent;border:1px solid rgba(203,213,225,0.55);border-radius:10px;overflow:hidden;height:calc(100vh - 175px);min-height:680px;">
          <iframe id="wb-kps-iframe" src="./kps_lab_embed.html?v=20261229b" allow="clipboard-write; clipboard-read" allowtransparency="true" style="width:100%;height:100%;border:none;display:block;background:transparent;" title="KPS 领料 14 列核算"></iframe>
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
        const ifr = document.getElementById('wb-kps-iframe');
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
    WB.Trash.registerRestorer('mod_kps_embed', async (item, opts) => {
      if (!document.getElementById('wb-kps-iframe') && typeof window.wbEnsurePaneMounted === 'function') {
        await window.wbEnsurePaneMounted('mod_kps_embed');
      }
      const deadline = Date.now() + 5000;
      let cw = null;
      while (Date.now() < deadline) {
        const ifr = document.getElementById('wb-kps-iframe');
        cw = ifr && ifr.contentWindow;
        if (cw && typeof cw.__wbRestoreFromTrash === 'function') break;
        await new Promise(r => setTimeout(r, 100));
      }
      if (!cw || typeof cw.__wbRestoreFromTrash !== 'function') {
        return { ok: false, msg: 'KPS 领料页尚未加载完成，请稍后重试' };
      }
      return cw.__wbRestoreFromTrash(item, opts);
    });
  }
})();
