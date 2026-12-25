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
            <b style="font-size:13px;">⚡ OST 领料核算（新体系 · HJF 模板）</b>
            <span class="pill" style="background:#fef3c7;color:#92400e;border:1px solid #fcd34d;font-size:11px;padding:1px 8px;">规则待替换</span>
          </div>
          <div style="display:flex;gap:8px;">
            <a href="./ost_lab_embed.html?v=20261225b" target="_blank" class="btn-sm" style="text-decoration:none;" title="在新标签页全屏打开 OST 新体系核算">↗ 全屏</a>
          </div>
        </div>
        <div class="hjf-iframe-shell" style="background:transparent;border:1px solid rgba(203,213,225,0.55);border-radius:10px;overflow:hidden;height:calc(100vh - 175px);min-height:680px;">
          <iframe id="wb-ost-embed-iframe" src="./ost_lab_embed.html?v=20261225b" allow="clipboard-write; clipboard-read" allowtransparency="true" style="width:100%;height:100%;border:none;display:block;background:transparent;" title="OST 领料 14 列核算（新体系）"></iframe>
        </div>
      `;
    },
    async handleIncomingFiles(files) {
      const imgs = Array.from(files || []).filter(f => (f.type && f.type.startsWith('image/')) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name || ''));
      const excels = Array.from(files || []).filter(f => /\.(xlsx|xls|xlsm|csv)$/i.test(f.name || ''));
      const ifr = document.getElementById('wb-ost-embed-iframe');
      const cw = ifr && ifr.contentWindow;
      if (!cw) return;
      if (imgs.length && typeof cw.openHjfScreenshotTaskModal === 'function') {
        cw.openHjfScreenshotTaskModal(imgs);
      } else if (excels.length && typeof cw.handlePageDroppedExcelFiles === 'function') {
        await cw.handlePageDroppedExcelFiles(excels);
      }
    }
  });
})();
