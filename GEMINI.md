# Workbench Lab — 多端口协同与实时同步铁律（自动加载）

本仓库（`124455464/workbench-lab`，`main` 分支）是 `https://workbench-lab.pages.dev` 的唯一线上真相源，推送 `main` 后由 Cloudflare Pages 自动构建部署，全端口共享同一套 Cloudflare D1 云端数据库与 Gist 数据。

## 1. 多端口防冲突同步流程（每次必做）
1. **开工前先拉最新**：修改任何文件前，必须先执行 `git pull --rebase origin main`，严禁基于旧版本直接覆盖另一端口刚提交的改动。
2. **改完必校验再推送**：
   - 修改 JS/HTML 后必须同步递增 `index.html` 与 `modules/mod_hjf_embed.js` 中对应的 `?v=` 缓存版本号；
   - 必须用 Node.js `vm.Script` 校验所有改动的 JS 与 HTML 内联 `<script>` 语法零报错；
   - 校验通过后直接 `git add -A && git commit && git push origin main`，推送即实时同步到 GitHub 与 Cloudflare Pages 线上总端口。
3. **保护线上服务器数据**：严禁删除或破坏性修改 `functions/api/*` 既有接口字段及 Cloudflare D1 表结构；任何新功能必须向后兼容现有云端数据。

## 2. 核心业务与界面铁律
- **日期零误差**：严禁使用 `new Date().toISOString().slice(0, 10)` 作为本地业务日期（统一用 `WB.Utils.localTodayStr()` / `getLocalTodayDateStr()`）；Excel 日期必须兼容中国/印尼时区 SheetJS LMT 偏移与中文全角逗号/顿号/句号/空格等手敲分隔符；有日期列时只认本行自身日期，严禁无日期行或未识别日期静默混入。
- **数字解析**：严禁裸 `.replace(/,/g, "")`，统一使用 `WB.Utils.parseNum` / `parseQtyValue` 兼容印尼小数逗号（`4,00 → 4`）。
- **单次复制单反馈**：一次复制只允许一个提示，严禁重复绑定全局 `copy` 弹提示；点击表格单元格必须释放旧输入框焦点并拉回焦点，确保 `Ctrl+C` 始终可用。
- **极简整洁界面**：禁止在界面加长段说明/教程文字；遵循 60-30-10 克制配色与高清晰磨砂白底卡片；多页签统一接 `WB.Utils.attachFlipTabs`。
- **Skill 严格隔离**：普通修改不主动调用任何 Skill，严格按 `124455464/gemini-core-hub` 的 `skill-router` 白名单按需触发。
