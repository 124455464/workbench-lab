/**
 * 模块 0：HJF 物资出库 14 列核算（v3.2 多表连算版 - 独立 iframe 沙箱隔离）
 * 独立隔离：即使外部其他 5 个模块任意修改，本模块代码与 DOM 100% 物理隔离互不干扰。
 */
(function () {
  'use strict';

  WB.register({
    id: 'mod_hjf_embed',
    icon: '🏭',
    title: 'HJF 出库核算',
    mount(container) {
      container.innerHTML = `
        <div class="panel wb-intro-bar" style="padding:6px 12px;margin-bottom:8px;display:flex;align-items:center;justify-content:space-between;flex-wrap:wrap;gap:8px;">
          <div style="display:flex;align-items:center;gap:8px;">
            <b style="font-size:13px;">🏭 HJF 物资出库 14 列核算</b>
          </div>
          <div style="display:flex;gap:8px;">
            <a href="./hjf_lab_embed.html?v=20270101c" target="_blank" class="btn-sm" style="text-decoration:none;" title="在新标签页全屏打开 HJF 出库核算">↗ 全屏</a>
          </div>
        </div>
        <div class="hjf-iframe-shell" style="background:transparent;border:1px solid rgba(203,213,225,0.55);border-radius:10px;overflow:hidden;height:calc(100vh - 175px);min-height:680px;">
          <iframe id="wb-hjf-iframe" src="./hjf_lab_embed.html?v=20270101c" allow="clipboard-write; clipboard-read" allowtransparency="true" style="width:100%;height:100%;border:none;display:block;background:transparent;" title="HJF 物资出库 14 列核算"></iframe>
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
        const ifr = document.getElementById('wb-hjf-iframe');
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
    WB.Trash.registerRestorer('mod_hjf_embed', async (item, opts) => {
      if (!document.getElementById('wb-hjf-iframe') && typeof window.wbEnsurePaneMounted === 'function') {
        await window.wbEnsurePaneMounted('mod_hjf_embed');
      }
      const deadline = Date.now() + 5000;
      let cw = null;
      while (Date.now() < deadline) {
        const ifr = document.getElementById('wb-hjf-iframe');
        cw = ifr && ifr.contentWindow;
        if (cw && typeof cw.__wbRestoreFromTrash === 'function') break;
        await new Promise(r => setTimeout(r, 100));
      }
      if (!cw || typeof cw.__wbRestoreFromTrash !== 'function') {
        return { ok: false, msg: 'HJF 出库页尚未加载完成，请稍后重试' };
      }
      return cw.__wbRestoreFromTrash(item, opts);
    });
  }
})();
