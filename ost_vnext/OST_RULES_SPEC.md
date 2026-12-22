# OST vNext（对标 HJF / KPS 14 列核算体系）预留规则手册

> **当前状态**：预存留（不影响线上正在运行的旧版 `mod_ost.js` + `ost_ledger_v41.js`）。
> **配置文件**：[`ost_rules_config.js`](./ost_rules_config.js)
> **校验脚本**：`node ost_vnext/verify_ost_rules.mjs`

---

## 一、已预置好的内容（直接复刻 HJF + 融合现行 OST）

| 模块 | 已预置规则 | 备注 |
| :--- | :--- | :--- |
| **14 列核算表头** | 车间 / 领料人 / 仓库 / 物料编码 / 物资名称 / 数量 / 单位 / 实际项目号 / 生产线 / 使用位置 / 收支项目 / 备注 / 自取/补单 / 特殊情况 | 与 HJF / KPS 1:1 完全对齐 |
| **32 个车间与前缀** | 1:1 沿用 HJF 全部 32 个车间与排序权重 | **唯独安环 = `HSE (SAFETY)`**；仓储物流部保持纯中文不加前缀 |
| **领料人体系** | 32 个车间 `persons` 均留空，**严禁混入 HJF 人名** | 直接无缝继承现行 OST & 劳保共用缓存 `wb_ost_dept_persons_v1` / D1 `ost_dept_persons_v1` |
| **物理隔离存储** | 独立 IndexedDB `OST_Ledger_DB_v1` + 独立 D1 键 `ost_vnext_*` + 独立格式刷 `scope: 'ost_vnext'` | 与 HJF / KPS / 旧版 OST 100% 隔离 |
| **仓库与 P9 保留** | 保留 HJF 仓库优先级 + 融合现 OST `综合仓置顶 / P3,P7,P9,110105,110110,2105 沉底`；**明确保留「5. P9核对」与「6. P9总账」子页签** | 无缝继承现行 `ost_ledger_v41.js` 与 D1 总账数据，现存量与新工作台实时共用 |
| **使用位置 & 词典** | 完整内置 HJF 7 大使用位置、收支项目矩阵、广义办公/劳保/医疗/生活/食堂/油脂/大型钢材/辅料词典与防串类铁律 | 同时留存旧 OST `SC013 / SC015 / SC016` 对照 |
| **五大气体规则** | 仅限 氧气/氮气/乙炔/二氧化碳/氩气；`40升/瓶` 换算；备注统一 `空瓶换满瓶X瓶` | 绝不误伤氧气回火器/阀门等配件 |
| **全站防错底座** | 印尼逗号小数防错、全格式日期向下继承、多 Sheet 杂表过滤、截图识单、拒绝单据不阻断防重、`Ctrl+K` 全局搜索 | 与 HJF / KPS 共用 `shared_ledger_engine.js` 与 `core_utils.js` |

---

## 二、未来系统切换时，你只需补充这 6 项

打开 [`ost_rules_config.js`](./ost_rules_config.js)，按新系统实际口径替换标记为 `TODO` 的字段即可：

1. **库存组织全称**（`OST_VNEXT_CORE.orgName`）：新 ERP 导出表中的 OST 库存组织名称。
2. **出库单号前缀**（`OST_VNEXT_CORE.docPrefix`）：供黄单回收与照片核对识别（参考 KPS：`CCKP`）。
3. **6 个项目号与产线名**（`OST_VNEXT_CORE.projects` & `lines`）：
   - 生产通用 / 电厂 / 氧气站 / 行政后勤食堂 / 诊所医疗 / IT（改这 6 个常量，32 个车间自动批量同步）。
4. **收支项目编码**（`OST_VNEXT_USAGE_SUBJECT_RULES.subjects`）：默认已填入 HJF 编码（`510107 / 510129 / 660224 ...`），若新 OST 一致则无需改动，有差异直接改对应项。
5. **五大气体物料编码**（`OST_VNEXT_WAREHOUSE_RULES.gasAutoMatch`）：填入新系统氧气/氮气/乙炔/二氧化碳编码。
6. **材料出库单精简导出模式**（`OST_VNEXT_OUTBOUND_EXPORT_CONFIG.mode`）：
   - `16col_with_pickup`（16 列 + 自取物资双表，同 HJF）
   - 或 `14col_single`（14 列单表，同 KPS）

---

## 三、未来正式启用时的文件改造清单（1-Pass 上线）

等你补完上方 6 项与新增特殊规则后，直接把本文件交给 Antigravity，按以下 7 处一次性落地即可：

1. **克隆生成 `ost_lab_embed.html`**（基于当下最新版 `hjf_lab_embed.html` 克隆，灌入 `ost_rules_config.js` 常量，确保继承最新全部修复与 UI）。
2. **新增 `modules/mod_ost_embed.js`**（挂载至 `1. 日常开单`，注册格式刷 `scope: 'ost_vnext'`、`Ctrl+K` 搜索分组、全局拖入分流）。
3. **修改 `functions/api/data/_d1_lib.js`**（白名单放行全部 `ost_vnext_*` D1 键）。
4. **修改 `modules/mod_16col_yellow.js`**（顶部切换升级为 `[HJF | KPS | OST]` 三模式隔离）。
5. **修改 `modules/mod_yellow_slip.js` 与 `modules/mod_photo_check.js`**（顶部切换升级为 `[HJF | KPS | OST]`，识别新 OST 单据号前缀）。
6. **修改 `modules/mod_laobao.js`**（OST 劳保出库从旧 13 列切至新 14 列，与 `ost_lab_embed.html` 现存量 & 领料人缓存 1:1 联动）。
7. **必保留 P9 核对与永久总账**：作为新 OST 工作台的 **第 5、6 子页签（`5. P9核对` / `6. P9总账`）** 直接挂接 `modules/ost_ledger_v41.js` 与现有 `mod_ost_ledger` / `ost_ledger_v41` D1 数据，并与新工作台共用同一份 OST 实时现存量（2105 货位核对 + 补单提示零损失）。
