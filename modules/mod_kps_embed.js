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
            <a href="./kps_lab_embed.html?v=20261224c" target="_blank" class="btn-sm" style="text-decoration:none;" title="在新标签页全屏打开 KPS 领料核算">↗ 全屏</a>
          </div>
        </div>
        <div class="hjf-iframe-shell" style="background:transparent;border:1px solid rgba(203,213,225,0.55);border-radius:10px;overflow:hidden;height:calc(100vh - 175px);min-height:680px;">
          <iframe id="wb-kps-iframe" src="./kps_lab_embed.html?v=20261224c" allow="clipboard-write; clipboard-read" allowtransparency="true" style="width:100%;height:100%;border:none;display:block;background:transparent;" title="KPS 领料 14 列核算"></iframe>
        </div>
      `;
    },
    async handleIncomingFiles(files) {
      const imgs = Array.from(files || []).filter(f => (f.type && f.type.startsWith('image/')) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name || ''));
      const excels = Array.from(files || []).filter(f => /\.(xlsx|xls|xlsm|csv)$/i.test(f.name || ''));
      const ifr = document.getElementById('wb-kps-iframe');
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
