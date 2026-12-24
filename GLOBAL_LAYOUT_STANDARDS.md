# Workbench Lab 全局统一布局规范与优先级标准

> **唯一优先级准则**：新增任何模块或业务模式时，必须按 **P0 阻断级 → P1 标准级 → P2 体验级** 依次对齐，并强制通过自动化校验脚本 [`tests/layout_standards.mjs`](tests/layout_standards.mjs)（已接入 `node tests/smoke.mjs` 第 `[7/7]` 项）。
>
> **同构基准**：`HJF` 为全站优先测试与对照基准；涉及 `HJF / OST / KPS` 等同构公司模式时，布局、KPI、子页签、导出与口径均优先以 **HJF** 为准。

---

## 一、全局布局核心参数总表（单一真相源：[index.html](index.html)）

### 1. 画布与字号参数（`DEF_LAYOUT`，键名 `wb_lab_layout_v1`）
| 参数 | CSS 变量 | 默认值 | 可调范围 | 控件 ID |
| --- | --- | --- | --- | --- |
| 页面缩放 | `--wb-zoom` | `100%` (`1`) | `75% ~ 125%` | `#ly-zoom` |
| 页面最大宽度 | `--wb-max-w` | `1680px` | `1000 ~ 2400px`（`≥2380` 为 `100%`） | `#ly-width` |
| 水平位置偏移 | `--wb-offset-x` | `0px` | `-240 ~ +240px`（步长 `10`） | `#ly-offset` |
| 顶部留白 | `--wb-top-pad` | `14px` | `4 ~ 100px`（步长 `2`） | `#ly-pad` |
| 全局基础字号 | `--wb-font-size` | `13px` | `11 ~ 18px`（步长 `1`） | `#ly-font` |

> **iframe 缩放补偿**：嵌入模块容器 `.hjf-iframe-shell` 自动应用 `zoom: calc(1 / var(--wb-zoom, 1))`，并通过 `postMessage({ type: 'wb-layout', fontSize, zoom })` 向内嵌页同步字号与缩放。

### 2. 设计令牌（`:root`）
| 类别 | 令牌 | 值 |
| --- | --- | --- |
| 背景与表面 | `--bg` / `--surface` / `--surface-soft` | `#eef2f6` / `#ffffff` / `#f8fafc` |
| 边框 | `--border` / `--border-strong` | `#e2e8f0` / `#cbd5e1` |
| 语义主色 | `--primary` / `--success` / `--warning` / `--danger` | `#2563eb` / `#059669` / `#d97706` / `#dc2626` |
| 文字层级 | `--text` / `--text-secondary` / `--muted` | `#0f172a` / `#334155` / `#64748b` |
| 圆角 | `--radius-sm` / `--radius-md` / `--radius-lg` | `7px` / `10px` / `12px`（`.panel` 为 `14px`） |
| 阴影 | `--shadow-xs` / `--shadow-card` / `--shadow-pop` | 轻量卡片与弹窗分层阴影 |

### 3. 全局外壳、导航与弹窗组件
| 组件 | 选择器 / ID | 规范要求 |
| --- | --- | --- |
| 左侧触发与导航栏 | `#wb-side-edge-zone` / `#wb-sidebar` | 默认悬停弹出（左上触发），支持 `📌 固定`（`wb_sidebar_pinned_v2`） |
| 导航 4 大子分组 | `BILLING_GROUPS` | `1. 日常开单` / `2. 制表整理` / `3. 单据核销` / `4. 专项台账`（未归类自动兜底至第 4 组） |
| 顶部全局弹窗（6 个） | `#wb-settings-modal` / `#gsearch-modal` / `#wp-modal` / `#fmt-modal` / `#sync-modal` / `#layout-modal` | 保留全部 ID，统一 `Esc` 关闭 |
| 调整模式横幅 | `#wb-edit-banner` | 控制 `.mod-pane.active > .panel` 拖拽排序 / `🔍-` `🔍+` / `👁️` 隐藏与表头拖拽换列 |
| 悬浮快捷指令入口 | `#wb-cmd-fab` | 支持点击或 `F2` / `Ctrl+/`（全局搜索 `Ctrl+K`） |
| 全局 Toast 容器 | `#wb-toast-box` | `WB.Utils.toast(msg, type)`，3.2s 自动消失、复制类 900ms 去重 |
| 响应式断点 | `@media (max-width: 960px)` | `.split-grid` 自动退化为单列 |
| 动效与滚动条 | `wbPaneIn` / `wbCopyPop` / `wbToastIn` / `wbToastBar` / `wbModalIn` | 切页 `180ms` 淡入、滚动条 `8px` 半透明胶囊、遵循 `prefers-reduced-motion` |

### 4. 全局持久化键名清单
- `index.html`：`wb_lab_tab_order_v1`、`wb_lab_exp_active_tab`、`wb_sidebar_pinned_v2`、`wb_group_collapsed_v1`、`wb_lab_wp_state`、`wb_lab_layout_v1`、`wb_lab_panel_order_v1`、`wb_lab_panel_style_v1`、`wb_lab_sub_order_v1`、`wb_lab_sub_style_v1`、`wb_lab_sub_labels_v1`、`wb_lab_sub_spans_v1`
- `core_utils.js`：`wb_lab_exp_idb_v1`、`wb_lab_exp_cloud_cfg`、`wb_lab_local_only_mods_v1`、`wb_lab_col_order_v1`、`wb_col_widths_v1`、`wb_table_heights_v1`、`wb_ocr_bg_keepalive_lock`

---

## 二、优先级分级与强制验证规则

### P0 — 阻断级（不通过严禁提交推送）
1. **语法与加载完整**：`modules/mod_*.js`、`core_utils.js`、`shared_ledger_engine.js` 与 3 份 HTML 内联脚本全部通过 `vm.Script` 语法校验。
2. **注册与缓存版本**：
   - `index.html` 引入的每个 `./modules/*.js` 必须带 `?v=` 版本号；
   - 每个模块必须通过 `WB.register({ id, icon, title, mount })` 注册，且 `id` 全局唯一并列入 `DEFAULT_ORDER`。
3. **日期与数字解析安全**：
   - 严禁使用 `new Date().toISOString().slice(0, 10)` 取本地业务日期，统一用 `WB.Utils.localTodayStr()`；
   - 严禁在未兼容印尼小数逗号的上下文裸写 `.replace(/,/g, '')`，统一用 `WB.Utils.parseNum()`。
4. **单次复制单反馈**：模块内严禁新增全局 `addEventListener('copy', ...)` 重复弹浮标/Toast。
5. **同构模式 HJF 基准一致**：`HJF / OST / KPS` 必须保持 4 张 KPI（`输出行数` / `需配送单数` / `自取行数` / `防重跳过`）、双子页签（`出库单` / `自取`）、`selfRows` 持久化、双工作表导出（含 `自取物资`）与负数数量标 `回冲` 且不计配送。
6. **iframe 嵌入契约**：每个 `mod_*_embed.js` 必须使用 `.hjf-iframe-shell` 包裹 iframe、保持 `src` 与全屏链接 `?v=` 一致，且目标 HTML 必须监听 `wb-layout`、`wb-edit-mode`、`wb-edit-action`。

### P1 — 标准级（所有新模块/新模式强制接入）
1. **极简界面与短文案**：严禁长篇功能说明/操作教程/冗长按钮废话，保留短标题 + 状态徽章 + 控件 + 结果表。
2. **面板骨架统一**：模块顶层卡片使用 `.panel`（自动接入调整模式），内部按 `.panel-title` → `.kpi-grid` / `.kpi-card` → `.toolbar` → 表格/结果区排列。
3. **多页签拖拽与记忆**：凡含 `data-tab=` 多页签切换栏的非嵌入模块，必须加 `class="wb-flip-tabs"` 并调用 `WB.Utils.attachFlipTabs(navEl, { storageKey, activeId, idAttr })`。
4. **低频工具收纳**：存在次级维护操作（清空、重置、开关、批量工具）的模块，统一收进 `WB.Utils.wireToolsTrigger(...)`（「⚙️ 更多」弹窗）。
5. **表格统一引擎**：标准分页数据表优先使用 `WB.Utils.renderPagedTable(...)`（自动带列宽拖拽、列序调整、底边高度拖拽 `.table-resize-bar`、点击复制与格式刷接入）。
6. **零新增原生弹窗**：新增模块/模式统一使用 `WB.Utils.toast` 与自定义弹窗，禁止新增 `alert` / `confirm` / `prompt`。
7. **显式导航分组**：新增模块建议显式写入 `index.html` 的 `BILLING_GROUPS`（未写入会自动兜底进 `4. 专项台账`，校验脚本会给出提示）。

### P2 — 体验级（推荐接入）
1. 每个独立业务表格声明专属格式刷作用域 `WB.Format.setFormatScope(scope, label)`。
2. 主操作按钮使用 `.btn-primary` / `.btn-success` / `.btn-warning` / `.btn-danger`，次级小按钮使用 `.btn-sm`，徽章使用 `.pill`。
3. 导出 Excel 统一走 `WB.Utils.exportWorkbook`，读取 Excel 统一走 `WB.Utils.readSpreadsheet`（自带 3 层 XLSX 解压兜底）。
4. 复制动作统一走 `WB.Utils.copyAsTSV` / `WB.Utils.popCopyBadge`。

---

## 三、现有模块基线盘点（自动检测结果）

| 模块 | 面板 `.panel` | KPI | `.toolbar` | `attachFlipTabs` | `wireToolsTrigger` | `renderPagedTable` | 存量待收口项（禁止新增） |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | --- |
| `mod_16col_yellow.js` | Y | Y | Y | Y | Y | Y | 无（HJF/OST/KPS 基准模板） |
| `mod_hjf_embed.js` | Y | - | - | - | - | - | iframe 独立沙箱（已接入联动） |
| `mod_kps_embed.js` | Y | - | - | - | - | - | iframe 独立沙箱（已接入联动） |
| `mod_ost.js` | Y | Y | Y | Y | Y | Y | 无 |
| `mod_gas_borrow.js` | Y | - | - | Y | - | - | 可选：低频工具收拢到 `wireToolsTrigger` |
| `mod_yellow_slip.js` | Y | - | Y | Y | Y | Y | 存量原生 `confirm/prompt`: 3 处 |
| `mod_photo_check.js` | Y | Y | Y | - | Y | - | 单视图模块（按需接入） |
| `mod_stagnant.js` | Y | Y | Y | - | Y | Y | 单视图模块（按需接入） |
| `mod_laobao.js` | Y | Y | Y | - | Y | Y | 存量裸 `.replace(/,/g, '')`: 3 处；存量 `prompt`: 2 处 |
| `ost_ledger_v41.js` | Y | Y | Y | Y | Y | Y | 存量原生 `confirm`: 3 处（3 处逗号替换已在本地化分支内） |

---

## 四、新增模块 / 模式验证命令

每次新增模块、模式或调整全局布局后，执行：
```bash
node tests/layout_standards.mjs   # 单独运行全局布局规范校验
node tests/smoke.mjs              # 一键跑完 7 大全站回归 + 布局规范校验
```
