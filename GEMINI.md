# Workbench Lab — 多端口协同与实时同步铁律（自动加载）

本仓库（`124455464/workbench-lab`，`main` 分支）是 `https://workbench-lab.pages.dev` 的唯一线上真相源，推送 `main` 后由 Cloudflare Pages 自动构建部署，全端口共享同一套 Cloudflare D1 云端数据库与 Gist 数据。当前线上已包含 `mod_hjf_embed.js` / `mod_kps_embed.js` / `mod_ost_embed.js` 三套嵌页、`wb_power_suite.js`（D1 时光机 / 5x 记忆 / 健康雷达 / 全局回收站）、手机端 `/m.html`，以及 `HJF / OST(新) / KPS / BJL / CKM` 5 公司覆盖。

## 1. 多端口防冲突同步流程（每次必做）
1. **开工前先拉最新**：修改任何文件前，必须先执行 `git pull --rebase origin main`，严禁基于旧版本直接覆盖另一端口刚提交的改动。
2. **改完必校验再推送**：
   - 修改 JS/HTML 后必须同步递增 `index.html` 与 `modules/mod_hjf_embed.js` / `modules/mod_kps_embed.js` / `modules/mod_ost_embed.js` 中对应的 `?v=` 缓存版本号；
   - 必须用 Node.js `vm.Script` 校验所有改动的 JS 与 HTML 内联 `<script>` 语法零报错；
   - 校验通过后直接 `git add -A && git commit && git push origin main`，推送即实时同步到 GitHub 与 Cloudflare Pages 线上总端口。
3. **保护线上服务器数据**：严禁删除或破坏性修改 `functions/api/*` 既有接口字段及 Cloudflare D1 表结构；任何新功能必须向后兼容现有云端数据。

## 2. 核心业务与界面铁律
- **【最高优先级】改规则前跨模块影响必查与先提醒/询问**：HJF 及各模块已高度成型且多处联动，今后**每次收到新增或变更业务规则的需求时**，动手改代码前必须先从多角度排查以下关联面；只要存在**跨模块联动、跨岗位/跨公司影响、新旧数据口径冲突或作用域不够明确**，**必须先用精简清单向用户提醒潜在连锁影响并询问确认作用域，确认后再改**：
  1. **作用域与岗位隔离**：只改当前单模块/单页签/A岗（`HJF/OST/OST(新)`），还是同步 B岗（`KPS/BJL/CKM`）或共享底座（`shared_ledger_engine.js` / `core_utils.js` / `wb_power_suite.js`）？
  2. **既有联动链路排查**：
     - `HJF/KPS/OST` 嵌页 ↔ `shared_ledger_engine.js`（钢材换算防重、五气/40L、办公/焊条/油脂 `汽修/51010606`、删除线保留、车间→领料人、隐藏底表快照 `deptFileSnapshots`）；
     - `HJF/KPS/OST` 请购审批（`pending/approved/rejected`、`resolvedDate`、`wb-pr-updated`）↔ `mod_16col_yellow.js`（配送暂存与跨日 `+1` 补送）；
     - `HJF` 现存量（`6104CD/6105`）↔ `mod_16col_yellow.js`（配送/自取分类）& `HJF_Ledger_DB_v292` ↔ `mod_photo_check.js`（出库 PDF 核对）；
     - `mod_gas_borrow.js`（气体/不在帐总账）↔ `mod_16col_yellow.js`（不在帐 12 列 / 配送 / 自取 `不在帐-HJF/OST/KPS/BJL/CKM`）；
     - `mod_16col_yellow.js` 内部：单据整理 ↔ 配送明细 ↔ 自取明细 ↔ 复制/导出（如 `6-07/6-08/6K13/9` 仅限 A岗本模块隔离）；
     - **保持独立禁止误联动**：`mod_stagnant.js`（呆滞品纯手动导入、原金额）、`mod_yellow_slip.js`（黄单回收独立台账）。
  3. **多角度边界与缓存兼容**：是否影响既有 IndexedDB/D1 历史缓存记录（是否需回溯自愈或只作用于新导入）、负数量/回冲、跨日、防重判重、部门简称误绑、货位精确匹配 vs 子串误伤。
- **日期零误差**：严禁使用 `new Date().toISOString().slice(0, 10)` 作为本地业务日期（统一用 `WB.Utils.localTodayStr()` / `getLocalTodayDateStr()`）；Excel 日期必须兼容中国/印尼时区 SheetJS LMT 偏移与中文全角逗号/顿号/句号/空格等手敲分隔符；有日期列时只认本行自身日期，严禁无日期行或未识别日期静默混入。
- **数字解析**：严禁裸 `.replace(/,/g, "")`，统一使用 `WB.Utils.parseNum` / `parseQtyValue` 兼容印尼小数逗号（`4,00 → 4`）。
- **单次复制单反馈**：一次复制只允许一个提示，严禁重复绑定全局 `copy` 弹提示；点击表格单元格必须释放旧输入框焦点并拉回焦点，确保 `Ctrl+C` 始终可用。
- **极简整洁界面**：禁止在界面加长段说明/教程文字；遵循 60-30-10 克制配色与高清晰磨砂白底卡片；多页签统一接 `WB.Utils.attachFlipTabs`；5 公司覆盖（`HJF/OST(新)/KPS/BJL/CKM`）统一采用 A/B 双桌紧凑布局；全局布局参数与新模块/模式准入标准以 [`GLOBAL_LAYOUT_STANDARDS.md`](GLOBAL_LAYOUT_STANDARDS.md) 为最高优先级（新增模块/模式必须通过 `tests/layout_standards.mjs`）。
- **Skill 严格隔离**：普通修改不主动调用任何 Skill，严格按 `124455464/gemini-core-hub` 的 `skill-router` 白名单按需触发。

## 3. Token 省流与自主额度调配铁律
- **一句话回归校验**：改完代码直接运行 `node tests/smoke.mjs` 与 CI 回归守卫（`6-suite` 业务铁律校验 + `Iron 8/8` 零冗余护栏），完成全站语法、`mod_hjf_embed / mod_kps_embed / mod_ost_embed` 三套嵌页、`wb_power_suite.js`、`/m.html`、AI 视觉及全局布局规范回归校验，禁止每次手写上百行临时内联测试脚本。
- **共享底座单一真相源**：HJF 与 KPS/OST 共用的钢材换算、请购 OCR、纯图片粘贴防误触、AI 视觉识单弹窗与车间→领料人联动均位于 `shared_ledger_engine.js`，修改公共能力只改此一处并递增 `?v=`，严禁在多份 HTML 中重复复制。
- **自主分流免费外部池**：已取消自动调用 `gemini-dual-key` MCP（见 `gemini-core-hub/rules/skill-router-global.md`，仅用户点名才用）；非涉密长文/总结/框架改走「派给Gemini：」协议，由用户粘贴至 Gemini 网页版「王烁仓储助手」技能零消耗完成。
- **上下文只留铁律不留流水账**：已完成并推送的代码改动以 Git 历史为准，严禁在规则/记忆文件中堆砌历史变更流水。
