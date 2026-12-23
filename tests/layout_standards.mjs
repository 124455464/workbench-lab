import fs from 'fs';
import path from 'path';
import vm from 'vm';
import assert from 'assert';
import { pathToFileURL } from 'url';

/**
 * 存量豁免基线（只允许减少，严禁新增；每次清理存量后请同步调小或移除）
 */
const LEGACY_ALLOWLIST = {
  bareReplaceComma: {
    'modules/mod_laobao.js': 3, // L2321 parseReqQty + L4969/L5023 Excel 数值解析
  },
  nativeDialog: {
    'modules/mod_laobao.js': 2,
    'modules/mod_yellow_slip.js': 3,
    'modules/ost_ledger_v41.js': 3,
  },
  unwiredCopyListener: {},
};

function stripComments(src) {
  return src
    .replace(/\/\*[\s\S]*?\*\//g, m => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:])\/\/.*$/gm, '$1');
}

function countBareReplaceComma(src) {
  const lines = src.split(/\r?\n/);
  let count = 0;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (!/\.replace\(\s*\/,\/g\s*,\s*['"]{2}\s*\)/.test(line)) continue;
    // 豁免已包裹在印尼/千分位双语判定分支内的受控解析（前后 12 行含 lastIndexOf(',') 或 (,\d{3}){2,}）
    const ctx = lines.slice(Math.max(0, i - 10), Math.min(lines.length, i + 4)).join('\n');
    const isLocaleAwareBranch = ctx.includes("lastIndexOf(',')") || ctx.includes('(,\\d{3}){2,}') || ctx.includes("s.includes(',')");
    if (!isLocaleAwareBranch) count++;
  }
  return count;
}

export function runLayoutStandardsCheck({ silent = false } = {}) {
  const warnings = [];
  const errors = [];
  const fail = msg => errors.push(msg);
  const warn = msg => warnings.push(msg);

  const indexHtml = fs.readFileSync('index.html', 'utf8');
  const coreUtils = fs.readFileSync('core_utils.js', 'utf8');

  // === P0-1: index.html 全局布局参数、CSS 变量与核心外壳完整性 ===
  const requiredCssVars = ['--wb-zoom', '--wb-max-w', '--wb-offset-x', '--wb-top-pad', '--wb-font-size'];
  for (const v of requiredCssVars) {
    if (!indexHtml.includes(v)) fail(`[P0] index.html 缺少全局布局 CSS 变量 ${v}`);
  }
  const requiredGlobalIds = [
    'layout-modal', 'wp-modal', 'fmt-modal', 'sync-modal', 'wb-settings-modal', 'gsearch-modal',
    'wb-side-edge-zone', 'wb-sidebar', 'wb-edit-banner', 'wb-cmd-fab', 'wb-toast-box', 'main-container'
  ];
  for (const id of requiredGlobalIds) {
    if (!indexHtml.includes(`id="${id}"`)) fail(`[P0] index.html 缺少全局容器 #${id}`);
  }
  const requiredLayoutClasses = ['.panel', '.panel-title', '.kpi-grid', '.kpi-card', '.toolbar', '.btn', '.btn-sm', '.pill', '.wb-flip-tabs', '.table-resize-bar'];
  for (const cls of requiredLayoutClasses) {
    if (!indexHtml.includes(cls)) fail(`[P0] index.html 缺少全局布局样式类 ${cls}`);
  }
  if (!/const DEF_LAYOUT\s*=\s*\{\s*zoom:\s*100,\s*width:\s*1680,\s*offsetX:\s*0,\s*topPad:\s*14,\s*fontSize:\s*13\s*\}/.test(indexHtml)) {
    warn('[P1] index.html DEF_LAYOUT 默认值已变更，请同步更新 GLOBAL_LAYOUT_STANDARDS.md');
  }

  // === P0-2: 模块自动发现、语法校验、?v= 缓存版本与注册一致性 ===
  const modDirFiles = fs.readdirSync('modules').filter(f => f.endsWith('.js')).sort().map(f => `modules/${f}`);
  const scriptSrcs = [...indexHtml.matchAll(/<script[^>]*src="\.\/(modules\/[^"?]+)(\?[^"]*)?"[^>]*>/g)];
  const loadedModFiles = new Set();

  for (const m of scriptSrcs) {
    const file = m[1];
    const query = m[2] || '';
    loadedModFiles.add(file);
    if (!/\?v=[A-Za-z0-9._-]+/.test(query)) {
      fail(`[P0] index.html 引入 ./${file} 缺少 ?v= 缓存版本号`);
    }
    if (!fs.existsSync(file)) {
      fail(`[P0] index.html 引入了不存在的模块文件: ${file}`);
    }
  }

  for (const file of modDirFiles) {
    const src = fs.readFileSync(file, 'utf8');
    try {
      new vm.Script(src, { filename: file });
    } catch (err) {
      fail(`[P0] 语法校验失败 ${file}: ${err.message}`);
    }
    if (path.basename(file).startsWith('mod_') && !loadedModFiles.has(file)) {
      warn(`[P1] ${file} 位于 modules/ 但未在 index.html 中引入`);
    }
  }

  // 提取 DEFAULT_ORDER 与 BILLING_GROUPS
  const defOrderMatch = indexHtml.match(/const DEFAULT_ORDER\s*=\s*\[([\s\S]*?)\];/);
  if (!defOrderMatch) {
    fail('[P0] index.html 缺少 DEFAULT_ORDER 数组');
  }
  const defaultOrder = defOrderMatch ? [...defOrderMatch[1].matchAll(/['"]([^'"]+)['"]/g)].map(m => m[1]) : [];
  const billingMatch = indexHtml.match(/const BILLING_GROUPS\s*=\s*\[([\s\S]*?)\];/);
  const explicitGroupIds = new Set(billingMatch ? [...billingMatch[1].matchAll(/'(mod_[^']+)'/g)].map(m => m[1]) : []);

  const seenModIds = new Map();
  for (const file of modDirFiles) {
    const raw = fs.readFileSync(file, 'utf8');
    const code = stripComments(raw);
    const isEmbed = /_embed\.js$/.test(file);

    // 解析 WB.register({ id, icon, title, mount })
    const regIdx = code.indexOf('WB.register(');
    if (path.basename(file).startsWith('mod_')) {
      if (regIdx < 0) {
        fail(`[P0] ${file} 未调用 WB.register(...)`);
      } else {
        const snippet = code.slice(regIdx, regIdx + 320);
        const idMatch = snippet.match(/\bid\s*:\s*(?:['"]([^'"]+)['"]|([A-Za-z_$][\w$]*))/);
        let modId = idMatch ? idMatch[1] : '';
        if (!modId && idMatch && idMatch[2]) {
          const constRe = new RegExp(`const\\s+${idMatch[2]}\\s*=\\s*['"]([^'"]+)['"]`);
          const cm = code.match(constRe);
          if (cm) modId = cm[1];
        }
        if (!modId) {
          fail(`[P0] ${file} 的 WB.register 缺少静态可解析的 id`);
        } else {
          if (seenModIds.has(modId)) {
            fail(`[P0] 重复模块 id「${modId}」: ${seenModIds.get(modId)} 与 ${file}`);
          }
          seenModIds.set(modId, file);
          if (!defaultOrder.includes(modId)) {
            fail(`[P0] 模块 id「${modId}」(${file}) 未加入 index.html 的 DEFAULT_ORDER`);
          }
          if (!explicitGroupIds.has(modId)) {
            warn(`[P1] 模块 id「${modId}」(${file}) 未显式归类到 BILLING_GROUPS（当前自动兜底进 4. 专项台账）`);
          }
        }
        if (!/\bicon\s*:/.test(snippet)) fail(`[P0] ${file} 的 WB.register 缺少 icon`);
        if (!/\btitle\s*:/.test(snippet)) fail(`[P0] ${file} 的 WB.register 缺少 title`);
        if (!/\bmount\s*\(/.test(snippet)) fail(`[P0] ${file} 的 WB.register 缺少 mount()`);
      }
    }

    // === P0-3: 日期、数字、单次复制规则 ===
    if (/toISOString\(\)\.slice\(0,\s*10\)/.test(code)) {
      fail(`[P0] ${file} 严禁使用 toISOString().slice(0, 10) 取本地业务日期，请改用 WB.Utils.localTodayStr()`);
    }

    const bareCommaCount = countBareReplaceComma(code);
    const bareCommaCap = LEGACY_ALLOWLIST.bareReplaceComma[file] || 0;
    if (bareCommaCount > bareCommaCap) {
      fail(`[P0] ${file} 检测到裸 .replace(/,/g, '')共 ${bareCommaCount} 处（存量上限 ${bareCommaCap}），请改用 WB.Utils.parseNum()`);
    }

    const copyListeners = (code.match(/addEventListener\s*\(\s*['"]copy['"]/g) || []).length;
    const copyCap = LEGACY_ALLOWLIST.unwiredCopyListener[file] || 0;
    if (copyListeners > copyCap) {
      fail(`[P0] ${file} 严禁新增全局 copy 事件监听（${copyListeners} > ${copyCap}），统一由 core_utils.js 去重提示`);
    }

    // === P0-4: iframe 嵌入模块契约 ===
    if (isEmbed) {
      if (!raw.includes('hjf-iframe-shell')) {
        fail(`[P0] 嵌入模块 ${file} 必须使用 .hjf-iframe-shell 包裹 iframe 以支持全局缩放补偿`);
      }
      const ifrSrc = (raw.match(/<iframe[^>]*src="\.\/([^"]+)"/) || [])[1];
      const fullHref = (raw.match(/<a[^>]*href="\.\/([^"]+)"[^>]*>[^<]*全屏/) || [])[1];
      if (!ifrSrc || !/\?v=[A-Za-z0-9._-]+/.test(ifrSrc)) {
        fail(`[P0] 嵌入模块 ${file} 的 iframe src 缺少 ?v= 版本号`);
      }
      if (ifrSrc && fullHref && ifrSrc !== fullHref) {
        fail(`[P0] 嵌入模块 ${file} 的 iframe src (${ifrSrc}) 与全屏链接 (${fullHref}) 版本号不一致`);
      }
      if (ifrSrc) {
        const htmlFile = ifrSrc.split('?')[0];
        if (!fs.existsSync(htmlFile)) {
          fail(`[P0] 嵌入模块 ${file} 指向的 ${htmlFile} 不存在`);
        } else {
          const embedHtml = fs.readFileSync(htmlFile, 'utf8');
          for (const msgType of ['wb-layout', 'wb-edit-mode', 'wb-edit-action']) {
            if (!embedHtml.includes(msgType)) {
              fail(`[P0] 嵌入页 ${htmlFile} 未监听父页面消息 '${msgType}'`);
            }
          }
        }
      }
      continue;
    }

    // === P1: 非嵌入模块标准布局与全局组件接入 ===
    if (!/class="[^"]*\bpanel\b/.test(raw)) {
      fail(`[P1] 模块 ${file} 缺少顶层 .panel 卡片结构（无法接入全局调整模式）`);
    }
    if (!/\b(?:U|WB\.Utils)\.toast\s*\(/.test(code)) {
      warn(`[P1] 模块 ${file} 未使用 WB.Utils.toast 统一提示`);
    }
    if (/data-tab=/.test(raw) && !/attachFlipTabs/.test(code)) {
      fail(`[P1] 模块 ${file} 包含多页签 data-tab= 但未接入 WB.Utils.attachFlipTabs(...)`);
    }
    if (/wb-flip-tabs/.test(raw) && !/attachFlipTabs/.test(code)) {
      fail(`[P1] 模块 ${file} 使用了 .wb-flip-tabs 但未调用 WB.Utils.attachFlipTabs(...)`);
    }
    if (/\b(?:U|WB\.Utils)\.attachFlipTabs\s*\(/.test(code) && !/storageKey\s*:/.test(code)) {
      fail(`[P1] 模块 ${file} 调用 attachFlipTabs 时必须传入 storageKey 持久化页签顺序`);
    }

    // 原生弹窗基线守卫（禁止新增）
    const nativeDlgCount = (code.match(/\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/g) || []).length;
    const nativeDlgCap = LEGACY_ALLOWLIST.nativeDialog[file] || 0;
    if (nativeDlgCount > nativeDlgCap) {
      fail(`[P1] 模块 ${file} 新增了原生 alert/confirm/prompt 弹窗（当前 ${nativeDlgCount} 处，存量上限 ${nativeDlgCap}），请改用 WB.Utils.toast 或自定义弹窗`);
    }
  }

  // === P0-5: HJF / OST / KPS 同构模式一致性基准校验（以 HJF 为优先对照基准） ===
  {
    const m16 = fs.readFileSync('modules/mod_16col_yellow.js', 'utf8');
    for (const kpi of ['输出行数', '需配送单数', '自取行数', '防重跳过']) {
      if (!m16.includes(`<div class="kpi-label">${kpi}</div>`)) {
        fail(`[P0] mod_16col_yellow.js 缺少统一 KPI 卡片「${kpi}」`);
      }
    }
    if (!m16.includes('出库单 (${mainRows.length})') || !m16.includes('自取 (${selfRows.length})')) {
      fail('[P0] mod_16col_yellow.js 必须为 HJF/OST/KPS 统一渲染 出库单 / 自取 双子页签');
    }
    if (!m16.includes('function isSelfPickupRowByMode(')) {
      fail('[P0] mod_16col_yellow.js 缺少统一的 isSelfPickupRowByMode 自取判定函数');
    }
    const selfSheetMatches = (m16.match(/name:\s*'自取物资'/g) || []).length;
    if (selfSheetMatches < 3) {
      fail(`[P0] mod_16col_yellow.js 的 HJF/OST/KPS 均需导出「自取物资」工作表（当前仅命中 ${selfSheetMatches} 处）`);
    }
    if (!m16.includes("selfRows: st.selfRows,")) {
      fail('[P0] mod_16col_yellow.js 的 persistState 必须统一持久化 HJF/OST/KPS 的 selfRows');
    }
    if (!m16.includes("isNegative ? '回冲'")) {
      fail('[P0] mod_16col_yellow.js 必须保持负数数量不计配送并自动标「回冲」');
    }
  }

  // === P0-6: core_utils.js 关键全局底座 API 存在性 ===
  for (const api of ['localTodayStr', 'parseNum', 'popCopyBadge', 'toast', 'attachFlipTabs', 'wireToolsTrigger', 'renderPagedTable', 'exportWorkbook', 'readSpreadsheet']) {
    if (!coreUtils.includes(api)) {
      fail(`[P0] core_utils.js 缺少全局标准 API: ${api}`);
    }
  }

  if (errors.length > 0) {
    console.error('\n❌ 全局布局统一规范校验失败：');
    errors.forEach(e => console.error('  - ' + e));
    if (warnings.length) {
      console.warn('\n⚠️ 提示：');
      warnings.forEach(w => console.warn('  - ' + w));
    }
    assert.fail(`Layout standards failed with ${errors.length} error(s)`);
  }

  if (!silent) {
    console.log(`✅ 全局布局统一规范校验通过（已检查 ${modDirFiles.length} 个模块，${seenModIds.size} 个注册模块，0 阻断错误）`);
    if (warnings.length) {
      warnings.forEach(w => console.log('  ⚠️ ' + w));
    }
  }
  return { checkedModules: modDirFiles.length, registeredModules: seenModIds.size, warnings };
}

// 支持独立运行：node tests/layout_standards.mjs
if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  runLayoutStandardsCheck({ silent: false });
}
