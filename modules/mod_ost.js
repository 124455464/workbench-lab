/**
 * 模块 4：OST 电厂双核工具（📅 OST 每日物资筛选输出 + ⚡ OST P9 领料现存量核对）
 * 规则：
 * 1. OST 每日物资筛选：自然日切片 + 追加「子项号 / 用途编码 / 货位编码」+ 综合仓置顶 & P3/P7/P9 沉底排序
 * 2. OST P9 核对：兼容 ERP 导出的 HTML 伪装 .xls，自动清洗 &nbsp; 与强保前导 0，输出 10 列现存量核对表
 */
(function () {
  'use strict';
  const U = WB.Utils;

  const AUDIT_HEADERS = ['行号', '编码', '名称', '规格', '单位', '申领数量', '现存量总计', 'P9(2105)货位', '全部仓库货位', '核对状态'];

  // OST 标准车间表：与 HJF 32 个车间 1:1 一致，唯独安环为 HSE (SAFETY)；领料人完全独立（不混用 HJF 默认人名）
  const OST_DEPT_PRESETS = [
    { keys: ['电炉一车间', '电炉一', '1#电炉', '2#电炉', '3#电炉', '4#电炉', 'FURNACE 1'], std: '电炉一车间', prefix: 'FURNACE 1', rank: 10 },
    { keys: ['电炉二车间', '电炉二', '5#电炉', '6#电炉', '7#电炉', '8#电炉', '电路二车间', 'FURNACE 2'], std: '电炉二车间', prefix: 'FURNACE 2', rank: 20 },
    { keys: ['回转窑一车间', '回转窑一', '窑一', 'ROTARY KILN 1', 'KILN 1'], std: '回转窑一车间', prefix: 'ROTARY KILN 1', rank: 30 },
    { keys: ['回转窑二车间', '回转窑二', '窑二', 'ROTARY KILN 2', 'KILN 2'], std: '回转窑二车间', prefix: 'ROTARY KILN 2', rank: 40 },
    { keys: ['机修车间', '机修', '检修车间', 'FABRIKASI'], std: '机修车间', prefix: 'FABRIKASI', rank: 50 },
    { keys: ['维修车间', '综合维修', '维修部', 'MAINTENANCE'], std: '维修车间', prefix: 'MAINTENANCE', rank: 60 },
    { keys: ['煤气站一车间', '煤气站一', '煤气一', 'GAS STATION 1'], std: '煤气站一车间', prefix: 'GAS STATION 1', rank: 70 },
    { keys: ['煤气站二车间', '煤气站二', '煤气二', 'GAS STATION 2'], std: '煤气站二车间', prefix: 'GAS STATION 2', rank: 80 },
    { keys: ['原料一车间', '原料一', 'RAW MATRIAL 1', 'RAW MATERIAL 1'], std: '原料一车间', prefix: 'RAW MATRIAL 1', rank: 90 },
    { keys: ['原料二车间', '原料二', 'RAW MATEIAL 2', 'RAW MATERIAL 2'], std: '原料二车间', prefix: 'RAW MATEIAL 2', rank: 100 },
    { keys: ['施工管理部', '土建', 'CIVIL ENGINEERING'], std: '施工管理部', prefix: 'CIVIL ENGINEERING', rank: 110 },
    { keys: ['质检部', '化验室', '质检中心', '检化验', '实验室', 'LABOLATORIUM', 'LABORATORIUM'], std: '质检部', prefix: 'LABOLATORIUM', rank: 120 },
    { keys: ['火法码头', '码头运营中心', '码头', 'JETTY HJF', 'JETTY'], std: '火法码头', prefix: 'JETTY HJF', rank: 130 },
    { keys: ['设备部', '设备科', 'EQUIPMENT'], std: '设备部', prefix: 'EQUIPMENT', rank: 140 },
    { keys: ['氧气站', '空压站', '制氧站', '制氧车间', '制氧', 'OXYGEN STATION', 'OXYGEN'], std: '氧气站', prefix: 'OXYGEN STATION', rank: 150 },
    { keys: ['电仪部', '电力服务中心', '变电站', '供电车间', '电气车间', '电仪', 'ELEKTRIK', 'ELECTRICAL'], std: '电仪部', prefix: 'ELEKTRIK', rank: 160 },
    { keys: ['调度中心', '技术调度室', '调度室', '调度', 'DISPATCH'], std: '调度中心', prefix: 'DISPATCH', rank: 170 },
    { keys: ['汽修厂', 'P2汽修', '运输汽修部', '汽修车间', '汽修班', '汽修', 'WORKSHOP'], std: '汽修厂', prefix: 'WORKSHOP', rank: 180 },
    { keys: ['电厂', '发电厂', '动力', 'POWERPLANT', 'POWER PLANT'], std: '电厂', prefix: 'POWERPLANT', rank: 190 },
    { keys: ['水系统', '水泵房', '水处理车间', '水处理', '循环水', '净水站', 'POMPA AIR'], std: '水系统', prefix: 'POMPA AIR', rank: 200 },
    { keys: ['安环部', '安全部', '安全科', '安环', 'HSE (SAFETY)', 'HSE(SAFETY)', 'HSE', 'SAFETY'], std: '安环部', prefix: 'HSE (SAFETY)', rank: 210 },
    { keys: ['环境部', '环保部', 'ENVIRONMENT'], std: '环境部', prefix: 'ENVIRONMENT', rank: 220 },
    { keys: ['仓储物流部', '仓储物流', '仓储部', '物流部', '物流', '仓储'], std: '仓储物流部', prefix: '', noPrefix: true, rank: 230 },
    { keys: ['诊所', '医务室', '卫生所', '医疗', 'KLINIK'], std: '诊所', prefix: 'KLINIK', rank: 240 },
    { keys: ['中方食堂', '食堂', 'HJF KITCHEN', 'KITCHEN'], std: '中方食堂', prefix: 'HJF KITCHEN', rank: 250 },
    { keys: ['生产部', '生产部公共', 'PRODUKSI'], std: '生产部', prefix: 'PRODUKSI', rank: 260 },
    { keys: ['中方行政', '现场人事行政', '行政部', 'ADM TKA'], std: '中方行政', prefix: 'ADM TKA', rank: 270 },
    { keys: ['印方后勤服务', '后勤服务部', '后勤服务', 'GA SERVICE TKI'], std: '印方后勤服务', prefix: 'GA SERVICE TKI', rank: 280 },
    { keys: ['印方后勤维修', '后勤维修部', '后勤维修', 'GA MTC TKI'], std: '印方后勤维修', prefix: 'GA MTC TKI', rank: 290 },
    { keys: ['后勤运输', '后勤运输部', '运输部', 'GA Transport'], std: '后勤运输', prefix: 'GA Transport', rank: 300 },
    { keys: ['印方人事', 'HR TKI', '人事部', '人事'], std: '印方人事', prefix: 'HR TKI', rank: 310 },
    { keys: ['IT部门', '信息部', '信息管理', 'IT'], std: 'IT', prefix: 'IT', rank: 320 }
  ];

  const OST_PERSON_LS_KEY = 'wb_ost_dept_persons_v1';
  const OST_PERSON_D1_KEY = 'ost_dept_persons_v1';

  function normOstDeptKey(s) {
    return U.cleanStr(s)
      .replace(/[（(][^）)]*[）)]/g, '')
      .replace(/(?:公共|车间|部门|中心|科|部)$/g, '')
      .replace(/[\s\-_]+/g, '')
      .toUpperCase();
  }

  function matchOstDeptPreset(label) {
    const s = U.cleanStr(label);
    if (!s) return null;
    const up = s.toUpperCase();
    let best = null;
    let bestLen = 0;
    for (const d of OST_DEPT_PRESETS) {
      for (const k of d.keys) {
        const ku = k.toUpperCase();
        if (up.includes(ku) && ku.length > bestLen) {
          best = d;
          bestLen = ku.length;
        }
      }
    }
    return best;
  }

  function stripOstPrefix(rawPerson, explicitPrefix = '') {
    let s = U.cleanStr(rawPerson);
    if (!s) return '';
    const prefixes = [];
    if (explicitPrefix) prefixes.push(U.cleanStr(explicitPrefix));
    OST_DEPT_PRESETS.forEach(d => { if (d.prefix) prefixes.push(d.prefix); });
    prefixes.push('SAFETY', 'HSE(SAFETY)', 'HSE');
    // 按长度降序剥离前缀，避免短前缀误截
    const uniq = Array.from(new Set(prefixes.filter(Boolean))).sort((a, b) => b.length - a.length);
    for (const pf of uniq) {
      if (s.toUpperCase().startsWith(pf.toUpperCase() + ' ')) {
        s = s.slice(pf.length).trim();
        break;
      }
    }
    return s;
  }

  function formatOstPersonWithPrefix(rawPerson, deptHint = '') {
    const raw = U.cleanStr(rawPerson);
    const hint = U.cleanStr(deptHint);
    if (!raw && !hint) return '';
    // 已有有效前缀（如 HSE (SAFETY) xxx 或 FURNACE 1 xxx）直接标准化保留
    const stripped = stripOstPrefix(raw);
    const cached = stripped ? ostDeptPersonStore.resolveByPerson(stripped) : null;
    let std = cached ? cached.std : '';
    let prefix = cached ? (cached.prefix || '') : '';
    let noPrefix = std === '仓储物流部';
    if (!cached && hint) {
      const preset = matchOstDeptPreset(hint);
      if (preset) {
        std = preset.std;
        prefix = preset.prefix || '';
        noPrefix = !!preset.noPrefix;
      }
    }
    if (noPrefix || /仓储|物流/.test(std || hint) || /^(?:郑发友|周磊|苏效军|亓文星|韩延伟)$/.test(stripped)) {
      return stripped || raw;
    }
    if (!prefix) return raw;
    if (raw.toUpperCase().startsWith(prefix.toUpperCase())) return raw;
    return stripped ? `${prefix} ${stripped}` : `${prefix} `;
  }

  // 全局共享 OST 车间↔领料人缓存服务（OST 面板与劳保面板双向实时同步 + 本地/云端 D1 持久化）
  const ostDeptPersonStore = (() => {
    let items = [];
    let loaded = false;

    const readLocal = () => {
      try {
        const raw = localStorage.getItem(OST_PERSON_LS_KEY);
        const parsed = raw ? JSON.parse(raw) : [];
        return Array.isArray(parsed) ? parsed : [];
      } catch (_) { return []; }
    };

    const normalizeEntry = (e) => {
      if (!e || typeof e !== 'object') return null;
      const person = U.cleanStr(e.person);
      const rawStd = U.cleanStr(e.std || e.dept || e.workshop);
      if (!person || !rawStd) return null;
      const preset = matchOstDeptPreset(rawStd);
      const std = preset ? preset.std : rawStd;
      const prefix = e.prefix !== undefined ? U.cleanStr(e.prefix) : (preset ? (preset.prefix || '') : '');
      return {
        person,
        std,
        prefix,
        source: e.source === 'laobao' || e.source === 'ost' ? e.source : 'manual',
        updatedAt: Number(e.updatedAt) || Date.now()
      };
    };

    const mergeLists = (a, b) => {
      const map = new Map();
      const feed = (arr) => {
        (arr || []).forEach(raw => {
          const item = normalizeEntry(raw);
          if (!item) return;
          const key = `${item.person.toUpperCase()}||${item.std.toUpperCase()}`;
          const prev = map.get(key);
          if (!prev) {
            map.set(key, item);
          } else if (item.source === 'manual' && prev.source !== 'manual') {
            map.set(key, item);
          } else if (prev.source === item.source && item.updatedAt > prev.updatedAt) {
            map.set(key, item);
          }
        });
      };
      feed(a);
      feed(b);
      return Array.from(map.values());
    };

    const persist = (silentEvent = false) => {
      try { localStorage.setItem(OST_PERSON_LS_KEY, JSON.stringify(items)); } catch (_) {}
      try {
        if (WB.Store && typeof WB.Store.save === 'function') {
          WB.Store.save(OST_PERSON_D1_KEY, { items, updatedAt: Date.now() });
        }
      } catch (_) {}
      if (!silentEvent && typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        try { window.dispatchEvent(new CustomEvent('wb-ost-persons-updated', { detail: { count: items.length, items: items.slice() } })); } catch (_) {}
      }
    };

    items = mergeLists(readLocal(), []);

    return {
      presets: OST_DEPT_PRESETS,
      matchDeptPreset: matchOstDeptPreset,
      list() { return items.slice(); },
      async load(force = false) {
        if (loaded && !force) return items.slice();
        const localArr = readLocal();
        let remoteArr = [];
        try {
          if (WB.Store && typeof WB.Store.load === 'function') {
            const saved = await WB.Store.load(OST_PERSON_D1_KEY);
            if (saved && Array.isArray(saved.items)) remoteArr = saved.items;
            else if (Array.isArray(saved)) remoteArr = saved;
          }
        } catch (_) {}
        items = mergeLists(localArr, remoteArr);
        loaded = true;
        try { localStorage.setItem(OST_PERSON_LS_KEY, JSON.stringify(items)); } catch (_) {}
        return items.slice();
      },
      upsert(person, deptLabel, prefixOverride, source = 'manual') {
        const rawP = U.cleanStr(person);
        const rawDept = U.cleanStr(deptLabel);
        if (!rawP || !rawDept) return false;
        const preset = matchOstDeptPreset(rawDept);
        const std = preset ? preset.std : rawDept;
        const prefix = prefixOverride !== undefined ? U.cleanStr(prefixOverride) : (preset ? (preset.prefix || '') : '');
        const p = stripOstPrefix(rawP, prefix);
        if (!p) return false;
        const entry = { person: p, std, prefix, source, updatedAt: Date.now() };
        const idx = items.findIndex(m => m.person.toUpperCase() === p.toUpperCase());
        if (idx >= 0) {
          if (items[idx].source === 'manual' && source !== 'manual' && items[idx].std === std) return false;
          items[idx] = entry;
        } else {
          items.unshift(entry);
        }
        persist(false);
        return true;
      },
      batchLearnFromLaobao(pairs) {
        if (!Array.isArray(pairs) || !pairs.length) return 0;
        let changed = 0;
        pairs.forEach(pair => {
          if (!pair) return;
          const rawP = U.cleanStr(pair.person);
          const rawDept = U.cleanStr(pair.dept);
          if (!rawP || !rawDept) return;
          const preset = matchOstDeptPreset(rawDept);
          const std = preset ? preset.std : rawDept;
          const prefix = preset ? (preset.prefix || '') : '';
          const p = stripOstPrefix(rawP, prefix);
          if (!p || /^(?:领料人|姓名|工号|序号|未知|暂无|-|—)$/.test(p)) return;
          // 如果该领料人已是手动维护的记录，不覆盖其车间；否则新增或刷新
          const exist = items.find(m => m.person.toUpperCase() === p.toUpperCase());
          if (exist) {
            if (exist.source === 'manual') return;
            if (exist.std === std && exist.prefix === prefix) return;
            exist.std = std;
            exist.prefix = prefix;
            exist.updatedAt = Date.now();
            changed++;
          } else {
            items.push({ person: p, std, prefix, source: 'laobao', updatedAt: Date.now() });
            changed++;
          }
        });
        if (changed > 0) persist(false);
        return changed;
      },
      remove(idx) {
        if (idx < 0 || idx >= items.length) return false;
        items.splice(idx, 1);
        persist(false);
        return true;
      },
      resolveByDept(deptLabel) {
        const raw = U.cleanStr(deptLabel);
        if (!raw) return [];
        const preset = matchOstDeptPreset(raw);
        const targetStd = preset ? preset.std : raw;
        const targetNk = normOstDeptKey(targetStd);
        const rawUp = raw.toUpperCase();
        const scored = [];
        items.forEach(m => {
          const mStdUp = m.std.toUpperCase();
          const mPrefixUp = (m.prefix || '').toUpperCase();
          const mNk = normOstDeptKey(m.std);
          let score = 0;
          if (mStdUp === targetStd.toUpperCase() || mStdUp === rawUp) score = 100;
          else if (mPrefixUp && (mPrefixUp === rawUp || rawUp.includes(mPrefixUp))) score = 90;
          else if (targetNk && mNk && mNk === targetNk) score = 85;
          else if (targetNk.length >= 2 && mNk.length >= 2 && (mNk.includes(targetNk) || targetNk.includes(mNk))) score = 60;
          if (score > 0) {
            scored.push({
              person: m.person,
              score: score + (m.source === 'manual' ? 10 : 0),
              updatedAt: m.updatedAt || 0
            });
          }
        });
        scored.sort((a, b) => (b.score - a.score) || (b.updatedAt - a.updatedAt));
        return Array.from(new Set(scored.map(s => s.person)));
      },
      resolveByPerson(personName) {
        const p = U.cleanStr(personName).toUpperCase();
        if (!p) return null;
        return items.find(m => m.person.toUpperCase() === p) || null;
      }
    };
  })();
  WB.OstDeptPersons = ostDeptPersonStore;

  function openOstDeptPersonModal(root, prefillPerson = '', prefillDept = '') {
    const old = document.getElementById('wb-ost-dept-modal');
    if (old) old.remove();

    const mask = document.createElement('div');
    mask.id = 'wb-ost-dept-modal';
    mask.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.52);backdrop-filter:blur(2px);display:flex;align-items:center;justify-content:center;padding:16px;';

    const presetOpts = OST_DEPT_PRESETS.map(d =>
      `<option value="${U.escHtml(d.std)}">${U.escHtml(d.std)}${d.prefix ? ` (${U.escHtml(d.prefix)})` : ' (无前缀)'}</option>`
    ).join('') + `<option value="__CUSTOM__">+ 自定义新车间...</option>`;

    mask.innerHTML = `
      <div style="background:#fff;border-radius:14px;width:min(760px,96vw);max-height:88vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(15,23,42,.35);border:1px solid #cbd5e1;font-size:13px;">
        <div style="background:#1e293b;color:#fff;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div>
            <div style="font-size:15px;font-weight:800;">👥 OST 维护车间与领料人对应关系</div>
            <div style="font-size:11.5px;color:#cbd5e1;margin-top:2px;">OST 车间与 HJF 一致（安环为 HSE (SAFETY)），领料人完全独立；劳保表格里的 OST 领料人也会自动记录到此缓存</div>
          </div>
          <button type="button" id="ost-dm-close" style="border:none;background:rgba(255,255,255,.14);color:#fff;border-radius:8px;padding:4px 10px;cursor:pointer;font-weight:700;">✕</button>
        </div>
        <div style="padding:14px 16px;overflow-y:auto;display:flex;flex-direction:column;gap:12px;">
          <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:10px;">
            <div style="font-weight:800;color:#1e3a8a;">➕ 新增 / 覆盖 OST 领料人映射</div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px;">
              <div>
                <label style="display:block;color:#475569;font-size:12px;margin-bottom:4px;">领料人姓名（支持中文或英文名）</label>
                <input type="text" id="ost-dm-person" value="${U.escHtml(prefillPerson)}" placeholder="如：张素根 / 吕志超（Andy Wijaya）" style="width:100%;height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;box-sizing:border-box;" />
              </div>
              <div>
                <label style="display:block;color:#475569;font-size:12px;margin-bottom:4px;">归属车间（选标准车间或自定义）</label>
                <select id="ost-dm-dept" style="width:100%;height:34px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;box-sizing:border-box;">${presetOpts}</select>
              </div>
              <div>
                <label style="display:block;color:#475569;font-size:12px;margin-bottom:4px;">英文前缀（安环默认 HSE (SAFETY)）</label>
                <input type="text" id="ost-dm-prefix" placeholder="如：HSE (SAFETY)" style="width:100%;height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;box-sizing:border-box;" />
              </div>
            </div>
            <div style="display:flex;gap:8px;align-items:flex-end;flex-wrap:wrap;">
              <div id="ost-dm-custom-wrap" style="display:none;flex:1;min-width:180px;">
                <label style="display:block;color:#475569;font-size:12px;margin-bottom:4px;">自定义新车间名称</label>
                <input type="text" id="ost-dm-custom-dept" placeholder="输入新车间名" style="width:100%;height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;box-sizing:border-box;" />
              </div>
              <button type="button" id="ost-dm-save" class="btn btn-primary" style="height:34px;padding:0 16px;">💾 保存并立即生效</button>
            </div>
          </div>

          <div>
            <div style="display:flex;align-items:center;justify-content:space-between;margin-bottom:6px;">
              <span style="font-weight:800;color:#334155;">📌 已缓存的 OST 领料人映射（OST 与劳保共用）</span>
              <span id="ost-dm-count" style="color:#64748b;font-size:12px;">0 条</span>
            </div>
            <div style="border:1px solid #e2e8f0;border-radius:8px;overflow:hidden;max-height:320px;overflow-y:auto;">
              <table style="width:100%;border-collapse:collapse;font-size:12.5px;">
                <thead style="background:#f8fafc;position:sticky;top:0;">
                  <tr>
                    <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #e2e8f0;">领料人</th>
                    <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #e2e8f0;">归属车间</th>
                    <th style="padding:7px 10px;text-align:left;border-bottom:1px solid #e2e8f0;">英文前缀</th>
                    <th style="padding:7px 10px;text-align:center;border-bottom:1px solid #e2e8f0;width:72px;">来源</th>
                    <th style="padding:7px 10px;text-align:center;border-bottom:1px solid #e2e8f0;width:110px;">操作</th>
                  </tr>
                </thead>
                <tbody id="ost-dm-tbody"></tbody>
              </table>
            </div>
          </div>
        </div>
      </div>
    `;

    document.body.appendChild(mask);

    const sel = mask.querySelector('#ost-dm-dept');
    const customWrap = mask.querySelector('#ost-dm-custom-wrap');
    const customInp = mask.querySelector('#ost-dm-custom-dept');
    const prefixInp = mask.querySelector('#ost-dm-prefix');
    const personInp = mask.querySelector('#ost-dm-person');
    const tbody = mask.querySelector('#ost-dm-tbody');
    const cntEl = mask.querySelector('#ost-dm-count');

    const syncPrefix = () => {
      if (sel.value === '__CUSTOM__') {
        customWrap.style.display = '';
        prefixInp.value = '';
      } else {
        customWrap.style.display = 'none';
        const found = OST_DEPT_PRESETS.find(d => d.std === sel.value);
        prefixInp.value = found ? (found.prefix || '') : '';
      }
    };

    if (prefillDept) {
      const p = matchOstDeptPreset(prefillDept);
      if (p) sel.value = p.std;
    }
    syncPrefix();
    sel.onchange = syncPrefix;

    const renderList = () => {
      const list = ostDeptPersonStore.list();
      cntEl.textContent = `${list.length} 条`;
      if (!list.length) {
        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:18px;color:#94a3b8;">暂无 OST 领料人缓存（可上方手动新增，或导入劳保表自动学习记录）</td></tr>`;
        return;
      }
      tbody.innerHTML = list.map((m, idx) => `
        <tr style="border-bottom:1px solid #f1f5f9;">
          <td style="padding:7px 10px;font-weight:700;color:#0f172a;">${U.escHtml(m.person)}</td>
          <td style="padding:7px 10px;color:#1d4ed8;font-weight:600;">${U.escHtml(m.std)}</td>
          <td style="padding:7px 10px;color:#475569;font-family:ui-monospace,monospace;">${U.escHtml(m.prefix || '(无)')}</td>
          <td style="padding:7px 10px;text-align:center;">
            <span style="display:inline-block;padding:1px 6px;border-radius:999px;font-size:11px;font-weight:700;${m.source === 'laobao' ? 'background:#fef3c7;color:#92400e;' : 'background:#dbeafe;color:#1d4ed8;'}">${m.source === 'laobao' ? '劳保自动' : '手动'}</span>
          </td>
          <td style="padding:7px 10px;text-align:center;">
            <button type="button" data-edit="${idx}" style="border:none;background:#e0f2fe;color:#0369a1;border-radius:5px;padding:2px 7px;cursor:pointer;font-weight:700;margin-right:4px;">编辑</button>
            <button type="button" data-del="${idx}" style="border:none;background:#ffe4e6;color:#be123c;border-radius:5px;padding:2px 7px;cursor:pointer;font-weight:700;">删除</button>
          </td>
        </tr>
      `).join('');

      tbody.querySelectorAll('[data-edit]').forEach(btn => {
        btn.onclick = () => {
          const rec = ostDeptPersonStore.list()[Number(btn.dataset.edit)];
          if (!rec) return;
          personInp.value = rec.person;
          if (OST_DEPT_PRESETS.some(d => d.std === rec.std)) {
            sel.value = rec.std;
            customWrap.style.display = 'none';
          } else {
            sel.value = '__CUSTOM__';
            customWrap.style.display = '';
            customInp.value = rec.std;
          }
          prefixInp.value = rec.prefix || '';
          personInp.focus();
        };
      });
      tbody.querySelectorAll('[data-del]').forEach(btn => {
        btn.onclick = () => {
          ostDeptPersonStore.remove(Number(btn.dataset.del));
          if (state.dailyRawRows && state.dailyRawRows.length) rebuildDailyOutput();
          renderList();
          U.toast('已删除该条 OST 领料人映射', 'info');
        };
      });
    };

    mask.querySelector('#ost-dm-save').onclick = () => {
      const p = U.cleanStr(personInp.value);
      const std = sel.value === '__CUSTOM__' ? U.cleanStr(customInp.value) : sel.value;
      const prefix = U.cleanStr(prefixInp.value);
      if (!p) return U.toast('请输入领料人姓名', 'warn');
      if (!std) return U.toast('请选择或输入归属车间', 'warn');
      ostDeptPersonStore.upsert(p, std, prefix, 'manual');
      if (state.dailyRawRows && state.dailyRawRows.length) rebuildDailyOutput();
      personInp.value = '';
      renderList();
      U.toast(`✅ 已保存 OST 领料人：${p} → ${std}${prefix ? ` (${prefix})` : ''}`, 'success');
    };

    const closeModal = () => {
      mask.remove();
      if (root && root.isConnected) renderModule(root);
    };
    mask.querySelector('#ost-dm-close').onclick = closeModal;
    mask.onclick = e => { if (e.target === mask) closeModal(); };

    renderList();
  }

  let state = {
    subTab: 'daily',     // 'daily' | 'p9'
    stockMap: new Map(), // code -> [{ name, spec, wh, loc, qty }]
    stockCount: 0,
    // OST 每日物资筛选态
    dailySheets: {},     // { sheetName: { headers, rows, availDates } }
    dailySheetNames: [],
    dailyActiveSheet: '',
    dailyRawHeaders: [],
    dailyRawRows: [],
    dailyFilteredHeaders: [],
    dailyFilteredRows: [],
    dailyTargetDate: '',
    dailyAvailDates: [],
    dailyFileName: '',
    dailyPage: 1,
    dailyDedupEnabled: true,
    dailySeenCounts: {},
    dailySkippedCount: 0,
    // OST P9 核对态（含箱件清单原表回填 + 10列现存量核对 + 在账物资2105 三视图）
    p9ViewMode: 'backfill', // 'backfill' | 'audit' | 'instock'
    p9FileName: '',
    p9SheetName: '',
    p9BackfillHeaders: [],
    p9BackfillRows: [],
    p9InAccCol: -1,
    p9Stats: { total: 0, hasAcc: 0, manual: 0, skipped: 0 },
    auditRows: [],
    p9InStockRows: [],
    p9CellPatches: [],
    p9DocMeta: null,
    p9LedgerItems: [],
    p9Alerts: [],
    p9LedgerStatus: null,
    p9RestockSummary: null,
    p9Page: 1,
    p9RawXlsxB64: ''
  };
  let lastP9File = null;
  let lastMountedRoot = null;

  function arrayBufferToBase64(buf) {
    const bytes = new Uint8Array(buf);
    let bin = '';
    const step = 0x8000;
    for (let i = 0; i < bytes.length; i += step) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + step));
    }
    return btoa(bin);
  }

  function base64ToArrayBuffer(b64) {
    const bin = atob(b64);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return bytes.buffer;
  }

  function makeOstRowSig(r) {
    return [r[0], r[1], r[2], r[3], r[4], r[7], r[8]].map(v => String(v ?? '').trim()).join('|');
  }

  function commitOstDailySeen(rows) {
    if (!state.dailyDedupEnabled || !rows || !rows.length) return;
    const cur = {};
    rows.forEach(r => {
      const k = makeOstRowSig(r);
      cur[k] = (cur[k] || 0) + 1;
    });
    const next = { ...(state.dailySeenCounts || {}) };
    Object.keys(cur).forEach(k => {
      next[k] = (Number(next[k]) || 0) + cur[k];
    });
    state.dailySeenCounts = next;
    persistState();
  }

  function persistState() {
    WB.Store.save('mod_ost', {
      subTab: state.subTab,
      stockEntries: Array.from(state.stockMap.entries()),
      stockCount: state.stockCount,
      dailySheets: state.dailySheets,
      dailySheetNames: state.dailySheetNames,
      dailyActiveSheet: state.dailyActiveSheet,
      dailyRawHeaders: state.dailyRawHeaders,
      dailyRawRows: state.dailyRawRows,
      dailyTargetDate: state.dailyTargetDate,
      dailyAvailDates: state.dailyAvailDates,
      dailyFileName: state.dailyFileName,
      dailyDedupEnabled: state.dailyDedupEnabled,
      dailySeenCounts: state.dailySeenCounts,
      dailySkippedCount: state.dailySkippedCount,
      p9ViewMode: state.p9ViewMode,
      p9FileName: state.p9FileName,
      p9SheetName: state.p9SheetName,
      p9BackfillHeaders: state.p9BackfillHeaders,
      p9BackfillRows: state.p9BackfillRows,
      p9InAccCol: state.p9InAccCol,
      p9Stats: state.p9Stats,
      auditRows: state.auditRows,
      p9InStockRows: state.p9InStockRows,
      p9CellPatches: state.p9CellPatches,
      p9DocMeta: state.p9DocMeta,
      p9LedgerItems: state.p9LedgerItems,
      p9Alerts: state.p9Alerts,
      p9RawXlsxB64: state.p9RawXlsxB64 || ''
    });
  }

  function normBoxKey(raw) {
    const s = U.cleanStr(raw || '')
      .toUpperCase()
      .replace(/[—–－]/g, '-')
      .replace(/\s+/g, '');
    if (!s) return '';
    return s.replace(/^0ST-/, 'OST-');
  }

  function reconcileCachedP9State() {
    if (!state.p9BackfillHeaders.length || !state.p9BackfillRows.length || state.p9InAccCol < 0) return;
    const hdrs = state.p9BackfillHeaders;
    const rows = state.p9BackfillRows;
    const iCode = hdrs.findIndex(x => /编码|kode/i.test(x) && !/货位|用途/.test(x));
    const iName = hdrs.findIndex(x => /名称|material/i.test(x));
    const iRem = hdrs.findIndex(x => /备注|komentar/i.test(x));
    const iInAcc = state.p9InAccCol;
    let detailStartIdx = -1;
    let sawBoxBanner = false;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || [];
      const firstCell = U.cleanStr(r[0]);
      const nameCell = iName >= 0 ? U.cleanStr(r[iName]) : '';
      const lineJoined = r.map(v => U.cleanStr(v)).join(' ');
      if (/^箱件清单/.test(firstCell) || /^箱件清单/.test(nameCell) || /(?:^|\s)箱件清单(?:\s|$)/.test(lineJoined)) {
        sawBoxBanner = true;
      }
      const isRepHdr = (lineJoined.includes('编码') && lineJoined.includes('名称')) || /^序号/i.test(firstCell);
      if (isRepHdr && (sawBoxBanner || i >= 2)) { detailStartIdx = i + 1; break; }
    }
    if (detailStartIdx < 0) {
      for (let i = 0; i < rows.length; i++) {
        const lineJoined = (rows[i] || []).map(v => U.cleanStr(v)).join(' ').trim();
        if (/^箱件清单/.test(lineJoined)) { detailStartIdx = i + 1; break; }
      }
    }
    const boxStats = new Map();
    const pendingTop = [];
    const inStockRows = [];
    for (let idx = 0; idx < rows.length; idx++) {
      const r = rows[idx] || [];
      const firstCell = U.cleanStr(r[0]);
      const codeRaw = iCode >= 0 ? U.formatCode(r[iCode]) : '';
      const name = iName >= 0 ? U.cleanStr(r[iName]) : '';
      const remRaw = iRem >= 0 ? U.cleanStr(r[iRem]) : '';
      const boxKey = normBoxKey(remRaw);
      const isDetailZone = detailStartIdx >= 0 && idx >= detailStartIdx;
      const lineJoined = r.map(v => U.cleanStr(v)).join(' ');
      const isRepHdr = (lineJoined.includes('编码') && lineJoined.includes('名称')) || /^序号/i.test(firstCell);
      const isBanner = /^(箱件清单|附箱件清单|附清单|开单员|领料人|领料单位|仓管员|仓库主管|仓储主管|编号)/.test(firstCell) ||
        /^(箱件清单|附箱件清单|附清单|开单员|领料人|领料单位|仓管员|仓库主管|仓储主管)/.test(name);
      if (isRepHdr || isBanner || (!codeRaw && (!name || /^(空白|合计|总计|小计|制单|审核|审批|主管|领料人)/.test(name) || /^(空白|合计|总计|小计|制单|审核|审批|主管|领料人)/.test(firstCell)))) {
        continue;
      }
      if (!codeRaw) {
        if (isDetailZone && boxKey) {
          if (!boxStats.has(boxKey)) boxStats.set(boxKey, { hasAcc: 0, manual: 0, noCode: 0 });
          boxStats.get(boxKey).noCode++;
        } else if (!isDetailZone && detailStartIdx >= 0 && boxKey) {
          pendingTop.push({ idx, boxKey });
        }
        continue;
      }
      const inAccVal = U.cleanStr(r[iInAcc]);
      const isIn = inAccVal === '有' || (state.stockMap.size > 0 && (state.stockMap.get(codeRaw) || []).length > 0);
      if (isDetailZone && boxKey) {
        if (!boxStats.has(boxKey)) boxStats.set(boxKey, { hasAcc: 0, manual: 0, noCode: 0 });
        if (isIn) boxStats.get(boxKey).hasAcc++;
        else boxStats.get(boxKey).manual++;
      }
      if (isIn && (detailStartIdx < 0 || isDetailZone)) {
        const copy = r.slice(0, hdrs.length);
        while (copy.length < hdrs.length) copy.push('');
        copy[iInAcc] = '有';
        inStockRows.push([...copy, '2105']);
      }
    }
    for (const item of pendingTop) {
      const st = boxStats.get(item.boxKey);
      if (!st || (st.hasAcc === 0 && st.manual === 0)) continue;
      if (st.hasAcc > 0 && st.manual === 0 && st.noCode === 0) {
        rows[item.idx][iInAcc] = '有';
      } else if (st.manual > 0 && st.hasAcc === 0 && st.noCode === 0) {
        rows[item.idx][iInAcc] = '未入库开手工单';
      } else {
        rows[item.idx][iInAcc] = '部分出库';
      }
    }
    if (Array.isArray(state.auditRows)) {
      state.auditRows.forEach(r => {
        if (Array.isArray(r) && typeof r[9] === 'string' && r[9].includes('混合箱') && !r[9].includes('部分出库')) {
          r[9] = r[9].replace(/^⚠️\s*混合箱（/, '🟠 部分出库（混合箱：').replace(/，未自动回填）$/, '）');
        }
      });
    }
    if (!state.p9InStockRows || !state.p9InStockRows.length) {
      state.p9InStockRows = inStockRows;
    }
  }

  async function hydrateState() {
    const saved = await WB.Store.load('mod_ost');
    if (saved) {
      state.subTab = saved.subTab || 'daily';
      state.stockMap = new Map(saved.stockEntries || []);
      window.__wbOstStockMap = state.stockMap;
      state.stockCount = saved.stockCount || 0;
      state.dailySheets = saved.dailySheets || {};
      state.dailySheetNames = saved.dailySheetNames || [];
      state.dailyActiveSheet = saved.dailyActiveSheet || state.dailySheetNames[state.dailySheetNames.length - 1] || '';
      state.dailyRawHeaders = saved.dailyRawHeaders || [];
      state.dailyRawRows = saved.dailyRawRows || [];
      state.dailyTargetDate = saved.dailyTargetDate || '';
      state.dailyAvailDates = saved.dailyAvailDates || [];
      state.dailyFileName = saved.dailyFileName || '';
      if (typeof saved.dailyDedupEnabled === 'boolean') state.dailyDedupEnabled = saved.dailyDedupEnabled;
      state.dailySeenCounts = (saved.dailySeenCounts && typeof saved.dailySeenCounts === 'object') ? saved.dailySeenCounts : {};
      state.dailySkippedCount = Number(saved.dailySkippedCount) || 0;
      state.p9ViewMode = saved.p9ViewMode || 'backfill';
      state.p9FileName = saved.p9FileName || '';
      state.p9SheetName = saved.p9SheetName || '';
      state.p9BackfillHeaders = saved.p9BackfillHeaders || [];
      state.p9BackfillRows = saved.p9BackfillRows || [];
      state.p9InAccCol = typeof saved.p9InAccCol === 'number' ? saved.p9InAccCol : -1;
      state.p9Stats = saved.p9Stats || { total: 0, hasAcc: 0, manual: 0, skipped: 0 };
      state.auditRows = saved.auditRows || [];
      state.p9InStockRows = saved.p9InStockRows || [];
      state.p9CellPatches = saved.p9CellPatches || [];
      state.p9DocMeta = saved.p9DocMeta || null;
      state.p9LedgerItems = saved.p9LedgerItems || [];
      state.p9Alerts = Array.isArray(saved.p9Alerts)
        ? saved.p9Alerts.filter(a => a && a.code !== 'CROSS_DUP' && a.code !== 'DUPLICATE')
        : [];
      p9CellPatches = state.p9CellPatches;
      state.p9RawXlsxB64 = saved.p9RawXlsxB64 || '';
      if (state.dailyRawRows.length) rebuildDailyOutput();
      reconcileCachedP9State();
    }
  }

  function findExactOrMatch(headers, exactList, includeList, excludeRe) {
    for (const ex of exactList) {
      const idx = headers.findIndex(h => h === ex);
      if (idx >= 0) return idx;
    }
    for (const inc of includeList) {
      const idx = headers.findIndex(h => h.includes(inc) && (!excludeRe || !excludeRe.test(h)));
      if (idx >= 0) return idx;
    }
    return -1;
  }

  async function loadStockFile(file) {
    const parsed = await U.readSpreadsheet(file);
    const map = new Map();
    let count = 0;

    parsed.sheetNames.forEach(sn => {
      const aoa = parsed.sheets[sn] || [];
      if (aoa.length < 2) return;
      let hdrIdx = 0;
      for (let i = 0; i < Math.min(8, aoa.length); i++) {
        const line = aoa[i].map(v => U.cleanStr(v)).join(' ');
        if (/存货编码|物资编码|物料编码/.test(line)) { hdrIdx = i; break; }
      }
      const h = aoa[hdrIdx].map(v => U.cleanStr(v));
      const iCode = findExactOrMatch(h, ['存货编码', '物料编码', '物资编码'], ['存货编码', '物料编码', '物资编码']);
      if (iCode < 0) return;
      const iName = findExactOrMatch(h, ['存货名称', '物料名称', '物资名称'], ['存货名', '物料名', '物资名', '名称'], /仓库|分类|货位|库位|组织|部门/);
      const iSpec = findExactOrMatch(h, ['规格型号', '规格'], ['规格']);
      const iWh = findExactOrMatch(h, ['仓库名称', '仓库'], ['仓库'], /编码|代码/);
      const iLoc = findExactOrMatch(h, ['货位编码', '库位编码', '货位代码'], ['货位编码', '库位编码', '货位'], /名称/);
      const iLocName = findExactOrMatch(h, ['货位名称', '库位名称'], ['货位名', '库位名'], /编码|代码/);
      const iCatCode = findExactOrMatch(h, ['存货分类编码', '物料分类编码', '分类编码'], ['分类编码', '大类编码']);
      const iCatName = findExactOrMatch(h, ['存货分类名称', '物料分类名称', '分类名称'], ['分类名', '大类名']);
      const iQty = findExactOrMatch(h, ['现存数量', '现存量', '可用数量', '结存主数量', '结存数量'], ['现存', '可用', '结存']);

      for (let i = hdrIdx + 1; i < aoa.length; i++) {
        const r = aoa[i];
        const code = U.formatCode(r[iCode]);
        if (!code || /合计|总计|编码/.test(code)) continue;
        count++;
        const rec = {
          code,
          name: iName >= 0 ? U.cleanStr(r[iName]) : '',
          spec: iSpec >= 0 ? U.cleanStr(r[iSpec]) : '',
          wh: iWh >= 0 ? U.cleanStr(r[iWh]) : sn,
          loc: iLoc >= 0 ? U.cleanStr(r[iLoc]) : '',
          locName: iLocName >= 0 ? U.cleanStr(r[iLocName]) : '',
          catCode: iCatCode >= 0 ? U.cleanStr(r[iCatCode]) : '',
          catName: iCatName >= 0 ? U.cleanStr(r[iCatName]) : '',
          qty: iQty >= 0 ? U.parseNum(r[iQty]) : 0
        };
        if (!map.has(code)) map.set(code, []);
        map.get(code).push(rec);
      }
    });

    state.stockMap = map;
    window.__wbOstStockMap = map;
    state.stockCount = count;
    if (state.dailyRawRows.length) rebuildDailyOutput();
    persistState();
    U.toast(`现存量索引构建完成：${count} 条记录（${map.size} 个唯一编码）`, 'success');

    // 若当前已有正在核对的 P9 清单，用最新现存量实时重核并同步永久总账
    if (lastP9File) {
      try {
        await auditRequisitionFile(lastP9File);
      } catch (e) { console.warn('[P9 live re-audit]', e); }
    } else if (state.p9LedgerItems && state.p9LedgerItems.length) {
      await recheckCachedP9WithStock();
    }

    // 同步触发永久总账体检与可补单汇总，及时提醒哪些历史「手工单 / 部分出库」已入账到货可补开系统单
    if (window.OstLedgerV41 && typeof window.OstLedgerV41.refreshHealthWithStock === 'function') {
      try {
        await window.OstLedgerV41.refreshHealthWithStock();
        const summary = await refreshP9RestockSummary();
        if (summary && summary.count > 0) {
          U.toast(`💡 P9 现存量补单提示：检测到 ${summary.count} 项历史未出库物资已有库存（${summary.docCount} 份单据 · 全额可补 ${summary.fullCount} / 部分 ${summary.partialCount}），可一键复制补单！`, 'warn');
        }
      } catch (_) {}
    }
  }

  async function refreshP9RestockSummary() {
    if (!state.stockMap || state.stockMap.size === 0 || !window.OstLedgerV41 || typeof window.OstLedgerV41.getRestockSummary !== 'function') {
      state.p9RestockSummary = null;
      return null;
    }
    try {
      const summary = await window.OstLedgerV41.getRestockSummary();
      state.p9RestockSummary = summary && summary.count > 0 ? summary : null;
      return state.p9RestockSummary;
    } catch (_) {
      return state.p9RestockSummary;
    }
  }

  function activateDailySheet(sn) {
    const sh = state.dailySheets[sn];
    if (!sh) return;
    state.dailyActiveSheet = sn;
    state.dailyRawHeaders = sh.headers;
    state.dailyRawRows = sh.rows;
    state.dailyAvailDates = sh.availDates;
    // 默认自动定位表内最新自然日（无需每次手动下拉挑选，仍可随时切换为其他日期或全部）
    state.dailyTargetDate = sh.availDates && sh.availDates.length ? sh.availDates[0] : '';
    state.dailyPage = 1;
    rebuildDailyOutput();
  }

  function isMaterialCodeLike(s) {
    const c = U.formatCode(s);
    if (!c) return false;
    if (state.stockMap.has(c)) return true;
    return /^(?:1001P\d+|100P\d+|0[1-9]\d{5,10}|[A-Z]\d{5,}|9\d{5,})$/i.test(c);
  }

  function isWarehouseLike(s) {
    const t = U.cleanStr(s);
    if (!t || isMaterialCodeLike(t)) return false;
    return /^(?:综合仓?|工程物资仓?|通用仓?|配件仓?|辅料仓?|五金仓?|电厂仓?|设备仓?|化工仓?|劳保仓?|气瓶间?|物资仓|OST|P\d.*)$/i.test(t) || /仓$/.test(t);
  }

  async function loadDailyFile(file) {
    const parsed = await U.readSpreadsheet(file);
    const sheets = {};
    const validNames = [];

    parsed.sheetNames.forEach(sn => {
      const aoa = parsed.sheets[sn] || [];
      if (aoa.length < 2) return;
      let hdrIdx = -1;
      for (let i = 0; i < Math.min(8, aoa.length); i++) {
        const txt = aoa[i].map(v => U.cleanStr(v)).join(' ');
        if (/编码|物料|物资|存货名称/.test(txt) && /名称|数量|日期/.test(txt)) { hdrIdx = i; break; }
      }
      if (hdrIdx < 0) return;

      // 裁掉尾部全空列，避免出现多余空表头
      const rawH = aoa[hdrIdx].map(v => U.cleanStr(v));
      let lastNonEmptyCol = rawH.length - 1;
      while (lastNonEmptyCol >= 0 && !rawH[lastNonEmptyCol]) lastNonEmptyCol--;
      const headers = rawH.slice(0, lastNonEmptyCol + 1);

      const iDate = headers.findIndex(h => h.includes('日期'));
      const iPerson = headers.findIndex(h => /领料人|领用人|申请人|姓名/.test(h));
      const dates = new Set();
      const rows = [];

      // 逐行扫描并自动向下继承同一批次省略的「申报日期」与「领料人」（遇完全空行即断开）
      // 同时自动屏蔽历史行中误填的 =TODAY() / =NOW() 动态公式日期（防止旧记录每天跟着变当天日期混入筛选）
      const rawWs = parsed.wb && parsed.wb.Sheets ? parsed.wb.Sheets[sn] : null;
      const wsRange = rawWs && rawWs['!ref'] ? XLSX.utils.decode_range(rawWs['!ref']) : { s: { r: 0, c: 0 } };
      let volatileSkipped = 0;
      let lastDate = '';
      let lastPerson = '';
      for (let i = hdrIdx + 1; i < aoa.length; i++) {
        const sliced = aoa[i].slice(0, headers.length).map(v => U.cleanStr(v));
        if (sliced.every(v => v === '')) {
          lastDate = '';
          lastPerson = '';
          continue;
        }
        // 过滤明显非物料的纯备注/汇总行（如整行只有尾部1个非业务单元格）
        const nonEmptyCount = sliced.filter(v => v !== '').length;
        if (nonEmptyCount <= 1 && iDate >= 0 && !sliced[iDate]) continue;

        if (iDate >= 0) {
          let isVolatileDate = false;
          if (rawWs && typeof XLSX !== 'undefined' && XLSX.utils && XLSX.utils.encode_cell) {
            const cellAddr = XLSX.utils.encode_cell({ r: wsRange.s.r + i, c: wsRange.s.c + iDate });
            const rawCell = rawWs[cellAddr];
            if (rawCell && rawCell.f && /\b(?:TODAY|NOW)\s*\(/i.test(String(rawCell.f))) {
              isVolatileDate = true;
              volatileSkipped++;
            }
          }

          if (isVolatileDate) {
            // 误写 =TODAY() 的历史行改归入其上一行真实日期（若无则清空日期），不再污染当天筛选
            sliced[iDate] = lastDate || '';
          } else {
            const d = U.formatDate(sliced[iDate]);
            if (/^\d{4}-\d{2}-\d{2}$/.test(d)) {
              sliced[iDate] = d;
              lastDate = d;
              lastPerson = iPerson >= 0 ? sliced[iPerson] : '';
              dates.add(d);
            } else if (!sliced[iDate] && lastDate) {
              sliced[iDate] = lastDate;
              if (iPerson >= 0 && !sliced[iPerson] && lastPerson) {
                sliced[iPerson] = lastPerson;
              }
            }
          }
        }
        rows.push(sliced);
      }

      if (!rows.length) return;
      validNames.push(sn);
      sheets[sn] = { headers, rows, availDates: Array.from(dates).sort().reverse(), volatileSkipped };
    });

    if (!validNames.length) throw new Error('OST 申报表无有效数据工作表');

    // 多月份分表（如 26.01 ~ 26.11）：默认优先定位到最后一个有效表（最新月份）
    let defaultSn = validNames[validNames.length - 1];
    const mFile = file.name.match(/(\d{2,4})[.\-_](\d{1,2})[.\-_](\d{1,2})/);
    if (mFile) {
      const yy = mFile[1].slice(-2);
      const mm = mFile[2].padStart(2, '0');
      const matched = validNames.find(n => n.includes(`${yy}.${mm}`) || n.includes(`${yy}-${mm}`));
      if (matched) defaultSn = matched;
    }

    state.dailySheets = sheets;
    state.dailySheetNames = validNames;
    state.dailyFileName = file.name;
    activateDailySheet(defaultSn);
    persistState();
    const dateTip = state.dailyTargetDate ? `，已自动筛选最新日期 ${state.dailyTargetDate}（${state.dailyFilteredRows.length} 行）` : `（${state.dailyRawRows.length} 行）`;
    const volCnt = (sheets[defaultSn] && sheets[defaultSn].volatileSkipped) || 0;
    const volTip = volCnt > 0 ? `；已自动排除 ${volCnt} 行含 =TODAY() 公式的历史旧行` : '';
    U.toast(`OST 申报表载入成功：表 [${defaultSn}]${dateTip}${volTip}`, 'success');
  }

  const DAILY_STD_HEADERS = [
    '日期', '领料人', '仓库类型', '物资编码', '存货名称', '规格型号',
    '计量单位', '领用数量', '备注：', '货位编码', '货位名称', '项目大类', '使用位置'
  ];

  /** 自动判定使用位置编码：办公用品 -> SC015 | 劳保用品 -> SC013 | 其他物资 -> SC016 */
  function classifyUsagePos(code, name, stockHits) {
    const c = U.formatCode(code);
    const n = U.cleanStr(name);
    const catCodes = (stockHits || []).map(h => U.cleanStr(h.catCode)).filter(Boolean);
    const catNames = (stockHits || []).map(h => U.cleanStr(h.catName)).filter(Boolean).join(' ');

    // 1. 优先按 ERP 现存量存货分类与编码前缀精准判定（0803 劳保用品 / 0804 办公用具）
    if (c.startsWith('0803') || catCodes.some(k => k.startsWith('0803')) || /劳保|防护用品|worker\s*protective/i.test(catNames)) {
      return 'SC013';
    }
    if (c.startsWith('0804') || catCodes.some(k => k.startsWith('0804')) || /办公|office\s*appliances/i.test(catNames)) {
      return 'SC015';
    }
    // 2. 若已在现存量命中明确其他大类（如 1001P204 / 0806 / 0501），直接归为其他物资 SC016（如油漆记号笔 1001P20401437 -> SC016）
    if (catCodes.length > 0 || /^(?:1001P|100P|05|06|07|0806)/i.test(c)) {
      // 仅对明确劳保品名（如跨大类劳保手套/安全帽/防尘面具）做兜底
      if (/劳保|防尘面具|防毒面具|安全帽|劳保鞋|安全鞋|焊工手套|电工手套|防尘口罩|过滤棉/.test(n)) return 'SC013';
      return 'SC016';
    }
    // 3. 未入库编码按品名关键词兜底
    if (/劳保|防尘面具|防毒面具|口罩|手套|安全帽|安全鞋|护目镜|耳塞|耳罩|安全带|防护服|过滤棉/.test(n)) return 'SC013';
    if (/打印纸|A4|中性笔|圆珠笔|白板笔|订书|笔记本|文件夹|档案盒|计算器|回形针|墨水|硒鼓|碳粉|便利贴|纸巾|抽纸/.test(n)) return 'SC015';
    return 'SC016';
  }

  function rebuildDailyOutput() {
    const rawH = [...state.dailyRawHeaders];
    const iDate = rawH.findIndex(h => h.includes('日期'));
    const iPerson = rawH.findIndex(h => /领料人|领用人|申请人|姓名/.test(h));
    const iCode = rawH.findIndex(h => h.includes('编码') && !h.includes('货位') && !h.includes('用途'));
    const iName = rawH.findIndex(h => /存货名|物料名|物资名|名称/.test(h) && !/仓库|货位/.test(h));
    const iSpec = rawH.findIndex(h => /规格|型号/.test(h));
    const iUnit = rawH.findIndex(h => /单位/.test(h));
    const iQty = rawH.findIndex(h => /数量/.test(h));
    const iWh = rawH.findIndex(h => h.includes('仓库'));
    const iRem = rawH.findIndex(h => /备注|用途|说明/.test(h));
    const iRawLoc = rawH.findIndex(h => h.includes('货位') && !h.includes('名称'));

    const target = state.dailyTargetDate.trim();
    const out = [];

    let runDate = '';
    let runPerson = '';
    for (const rawRow of state.dailyRawRows) {
      const row = rawH.map((_, idx) => (idx < rawRow.length ? U.cleanStr(rawRow[idx]) : ''));
      if (iDate >= 0) {
        const normD = U.formatDate(row[iDate]);
        if (/^\d{4}-\d{2}-\d{2}$/.test(normD)) {
          row[iDate] = normD;
          runDate = normD;
          runPerson = iPerson >= 0 ? row[iPerson] : '';
        } else if (!row[iDate] && runDate) {
          row[iDate] = runDate;
          if (iPerson >= 0 && !row[iPerson] && runPerson) row[iPerson] = runPerson;
        }
        if (target && !(row[iDate] || '').includes(target)) continue;
      }

      // 自动回正「仓库插队进编码列导致编码/名称/规格/单位/数量整体右移 1 列」的错列行
      if (iCode >= 0 && iCode + 5 < rawRow.length) {
        const cellAtCode = row[iCode];
        const cellNext = row[iCode + 1];
        if (isWarehouseLike(cellAtCode) && isMaterialCodeLike(cellNext)) {
          const whVal = cellAtCode;
          const codeVal = U.formatCode(cellNext);
          const nameVal = row[iCode + 2] || '';
          const specVal = row[iCode + 3] || '';
          const unitVal = row[iCode + 4] || '';
          const qtyVal = row[iCode + 5] || '';
          row[iCode] = codeVal;
          if (iName >= 0) row[iName] = nameVal;
          if (iSpec >= 0) row[iSpec] = specVal;
          if (iUnit >= 0) row[iUnit] = unitVal;
          if (iQty >= 0) row[iQty] = qtyVal;
          if (iWh >= 0) row[iWh] = whVal;
        }
      }

      // 提取存货编码（含兜底横向扫描）
      let lookupCode = '';
      if (iCode >= 0) {
        const c0 = U.formatCode(row[iCode]);
        if (c0 && state.stockMap.has(c0)) {
          row[iCode] = c0;
          lookupCode = c0;
        } else {
          for (let k = 0; k < rawRow.length; k++) {
            const cand = U.formatCode(rawRow[k]);
            if (cand && /^(?:1001P\d+|100P\d+|0[1-9]\d{5,10})$/i.test(cand) && state.stockMap.has(cand)) {
              lookupCode = cand;
              break;
            }
          }
          if (!lookupCode && c0) row[iCode] = c0;
        }
      }

      // 从现存量补全全部有效货位（优先取正库存货位，严格分离「货位编码」与「货位名称」）
      let stockWhHint = '';
      let locCodeStr = iRawLoc >= 0 ? (row[iRawLoc] || '') : '';
      let locNameStr = '';
      let stockHits = [];
      if (lookupCode && state.stockMap.has(lookupCode)) {
        const allHits = state.stockMap.get(lookupCode) || [];
        const posHits = allHits.filter(h => h.qty > 0);
        stockHits = posHits.length ? posHits : allHits;
        stockWhHint = stockHits.map(h => U.cleanStr(h.wh)).filter(Boolean).join(' ');

        const seenPairs = new Set();
        const locCodes = [];
        const locNames = [];
        stockHits.forEach(h => {
          const lc = U.cleanStr(h.loc);
          const ln = U.cleanStr(h.locName);
          if (!lc && !ln) return;
          const pk = `${lc}||${ln}`;
          if (seenPairs.has(pk)) return;
          seenPairs.add(pk);
          if (lc) locCodes.push(lc);
          if (ln) locNames.push(ln);
        });
        if (locCodes.length) locCodeStr = locCodes.join(' / ');
        if (locNames.length) locNameStr = locNames.join(' / ');
      }

      const dateVal = iDate >= 0 ? (row[iDate] || '') : '';
      const rawPersonVal = iPerson >= 0 ? (row[iPerson] || '') : '';
      let whVal = iWh >= 0 ? (row[iWh] || '') : '';
      if (!whVal && stockHits.length && stockHits[0].wh) whVal = stockHits[0].wh;
      const codeVal = lookupCode || (iCode >= 0 ? U.formatCode(row[iCode]) : '');
      const nameVal = iName >= 0 ? (row[iName] || '') : '';
      const specVal = iSpec >= 0 ? (row[iSpec] || '') : '';
      const unitVal = iUnit >= 0 ? (row[iUnit] || '') : '';
      const qtyVal = iQty >= 0 ? (row[iQty] || '') : '';
      const remVal = iRem >= 0 ? (row[iRem] || '') : '';
      const iDeptCol = rawH.findIndex(h => /领料部门|部门|车间|班组|单位名称/.test(h));
      const deptHint = (iDeptCol >= 0 ? (row[iDeptCol] || '') : '') || remVal || state.dailyFileName || '';
      const personVal = formatOstPersonWithPrefix(rawPersonVal, deptHint);
      const projCat = '00';
      const usagePos = classifyUsagePos(codeVal, nameVal, stockHits);

      const stdRow = [
        dateVal, personVal, whVal, codeVal, nameVal, specVal,
        unitVal, qtyVal, remVal, locCodeStr, locNameStr, projCat, usagePos
      ];
      out.push({ row: stdRow, stockWhHint });
    }

    // 综合仓置顶 (0) -> 其他仓居中 (1) -> P3/P7/P9/110105/110110/2105 沉底 (2)
    function getBucket(item) {
      const row = item.row;
      const whTxt = `${row[2] || ''} ${item.stockWhHint || ''}`;
      const locTxt = `${row[9] || ''} ${row[10] || ''} ${whTxt}`.toUpperCase();
      if (/P3|P7|P9|110105|110110|2105/.test(locTxt)) return 2;
      if (whTxt.includes('综合仓')) return 0;
      return 1;
    }

    const indexed = out.map((item, idx) => ({ r: item.row, idx, b: getBucket(item) }));
    indexed.sort((a, b) => (a.b - b.b) || (a.idx - b.idx));
    const allSorted = indexed.map(x => x.r);

    state.dailyFilteredHeaders = DAILY_STD_HEADERS;
    const prevSeen = state.dailySeenCounts || {};
    if (state.dailyDedupEnabled && Object.keys(prevSeen).length > 0) {
      const budget = {};
      Object.keys(prevSeen).forEach(k => { budget[k] = Number(prevSeen[k]) || 0; });
      const fresh = [];
      let skipped = 0;
      for (const r of allSorted) {
        const sig = makeOstRowSig(r);
        if (budget[sig] > 0) {
          budget[sig]--;
          skipped++;
          continue;
        }
        fresh.push(r);
      }
      state.dailyFilteredRows = fresh;
      state.dailySkippedCount = skipped;
    } else {
      state.dailyFilteredRows = allSorted;
      state.dailySkippedCount = 0;
    }
  }

  let p9RawXlsxBuffer = null;
  let p9CellPatches = [];
  let p9InsertedInAccFlag = false;

  async function auditRequisitionFile(file) {
    if (state.stockMap.size === 0) {
      U.toast('⚠️ 请先导入【OST 现存量表】，否则无法判定是否在账！', 'error');
      return;
    }
    lastP9File = file;
    p9RawXlsxBuffer = /\.xlsx$/i.test(file.name || '') ? (await file.arrayBuffer()).slice(0) : null;
    state.p9RawXlsxB64 = (p9RawXlsxBuffer && p9RawXlsxBuffer.byteLength <= 2000000)
      ? arrayBufferToBase64(p9RawXlsxBuffer)
      : '';
    p9CellPatches = [];
    const parsed = await U.readSpreadsheet(file);
    const sn = parsed.sheetNames.includes('横版')
      ? '横版'
      : (parsed.sheetNames.find(n => /箱件|清单|P9/i.test(n)) || parsed.sheetNames[0]);
    const aoa = parsed.sheets[sn] || [];
    let origStartRow = 0;
    let origStartCol = 0;
    try {
      const wsRef = parsed.wb && parsed.wb.Sheets && parsed.wb.Sheets[sn] && parsed.wb.Sheets[sn]['!ref'];
      if (wsRef && window.XLSX) {
        const dec = window.XLSX.utils.decode_range(wsRef);
        origStartRow = dec.s.r || 0;
        origStartCol = dec.s.c || 0;
      }
    } catch (_) {}

    let hdrIdx = 0;
    for (let i = 0; i < Math.min(35, aoa.length); i++) {
      const txt = aoa[i].map(v => U.cleanStr(v)).join(' ');
      if (txt.includes('编码') && txt.includes('名称')) { hdrIdx = i; break; }
    }

    // 保留原表完整表头（裁去尾部纯空列）
    const rawH = (aoa[hdrIdx] || []).map(v => U.cleanStr(v));
    let lastCol = rawH.length - 1;
    while (lastCol >= 0 && !rawH[lastCol]) lastCol--;
    const baseHeaders = rawH.slice(0, lastCol + 1);

    const iCode = baseHeaders.findIndex(x => /编码|kode/i.test(x) && !/货位|用途/.test(x));
    const iName = baseHeaders.findIndex(x => /名称|material/i.test(x));
    const iSpec = baseHeaders.findIndex(x => /规格|spesifikasi/i.test(x));
    const iUnit = baseHeaders.findIndex(x => /单位|unit/i.test(x));
    const iQty = baseHeaders.findIndex(x => /数量|qty/i.test(x));
    const iRem = baseHeaders.findIndex(x => /备注|komentar/i.test(x));
    let iInAcc = baseHeaders.findIndex(x => /是否在账|在账|akun\s*apakah/i.test(x));

    // 若原表暂无「是否在账」列，则在「备注」列前插入（严禁改动备注列）
    const outHeaders = [...baseHeaders];
    let insertedInAcc = false;
    if (iInAcc < 0) {
      insertedInAcc = true;
      if (iRem >= 0) {
        iInAcc = iRem;
        outHeaders.splice(iInAcc, 0, '是否在账');
      } else {
        iInAcc = outHeaders.length;
        outHeaders.push('是否在账');
      }
    }
    p9InsertedInAccFlag = insertedInAcc;

    const backfillRows = [];
    const auditOut = [];
    let hasAccCnt = 0;
    let manualCnt = 0;
    let skippedCnt = 0;

    // 保留表头后的全部有效行（原行序 100% 锁定，备注列 100% 不改）
    let dataSlice = aoa.slice(hdrIdx + 1);
    while (dataSlice.length > 0 && dataSlice[dataSlice.length - 1].every(v => !U.cleanStr(v))) {
      dataSlice.pop();
    }

    // 规范化箱件号（去空格、统一大写、统一短横线、兼容手工误敲 0ST- 与 OST-）
    const normBoxKey = raw => {
      const s = U.cleanStr(raw || '')
        .toUpperCase()
        .replace(/[—–－]/g, '-')
        .replace(/\s+/g, '');
      if (!s) return '';
      return s.replace(/^0ST-/, 'OST-');
    };

    // 识别「上半区整箱汇总表」与「下半区箱件清单明细」分界线（优先定位第二个编码+名称表头，其次定位「箱件清单」横幅）
    let detailStartIdx = -1;
    let sawBoxBanner = false;
    for (let i = 0; i < dataSlice.length; i++) {
      const r = dataSlice[i];
      const firstCell = U.cleanStr(r[0]);
      const nameCell = iName >= 0 ? U.cleanStr(r[iName]) : '';
      const lineJoined = r.map(v => U.cleanStr(v)).join(' ');
      if (/^箱件清单/.test(firstCell) || /^箱件清单/.test(nameCell) || /(?:^|\s)箱件清单(?:\s|$)/.test(lineJoined)) {
        sawBoxBanner = true;
      }
      const isRepHdr = (lineJoined.includes('编码') && lineJoined.includes('名称')) || /^序号/i.test(firstCell);
      if (isRepHdr && (sawBoxBanner || i >= 2)) {
        detailStartIdx = i + 1;
        break;
      }
    }
    if (detailStartIdx < 0) {
      for (let i = 0; i < dataSlice.length; i++) {
        const lineJoined = dataSlice[i].map(v => U.cleanStr(v)).join(' ').trim();
        if (/^箱件清单/.test(lineJoined)) {
          detailStartIdx = i + 1;
          break;
        }
      }
    }

    const boxStats = new Map(); // normBoxKey -> { hasAcc, manual, noCode }
    const pendingBoxTopRows = []; // 上半区无编码但有箱件号的整箱行，待下半区清单核对完毕后联动回填
    const inStockRows = []; // 新建「在账物资」工作表明细：仅取在账编码明细行，末尾固定追加一列 '2105'
    const p9LedgerItems = []; // 同步给「永久领料总账」的完整箱件清单明细（有现存量=系统单，无现存量=手工单）
    const iPurpose = baseHeaders.findIndex(x => /用途|menggunakan/i.test(x));

    for (let idx = 0; idx < dataSlice.length; idx++) {
      const r = dataSlice[idx];
      const rowCopy = baseHeaders.map((_, c) => (c < r.length ? U.cleanStr(r[c]) : ''));
      if (insertedInAcc) rowCopy.splice(iInAcc, 0, '');

      const codeRaw = iCode >= 0 ? U.formatCode(r[iCode]) : '';
      const name = iName >= 0 ? U.cleanStr(r[iName]) : '';
      const remRaw = iRem >= 0 ? U.cleanStr(r[iRem]) : '';
      const boxKey = normBoxKey(remRaw);
      const isDetailZone = detailStartIdx >= 0 && idx >= detailStartIdx;
      const firstCell = U.cleanStr(r[0]);
      const lineJoined = r.map(v => U.cleanStr(v)).join(' ');
      const isRepeatedHeader = (lineJoined.includes('编码') && lineJoined.includes('名称')) || /^序号/i.test(firstCell);
      const isBannerOrSign = /^(箱件清单|附箱件清单|附清单|开单员|领料人|领料单位|仓管员|仓库主管|仓储主管|编号)/.test(firstCell) ||
        /^(箱件清单|附箱件清单|附清单|开单员|领料人|领料单位|仓管员|仓库主管|仓储主管)/.test(name);
      const isNonDataRow = isRepeatedHeader || isBannerOrSign || (!codeRaw && (
        !name ||
        /^(空白|合计|总计|小计|制单|审核|审批|主管|领料人)/.test(name) ||
        /^(空白|合计|总计|小计|制单|审核|审批|主管|领料人)/.test(firstCell)
      ));

      // 保持编码列文本格式与前导 0（排除表头文字行）
      const outCodeCol = insertedInAcc && iCode >= iInAcc ? iCode + 1 : iCode;
      if (!isNonDataRow && outCodeCol >= 0 && codeRaw) rowCopy[outCodeCol] = codeRaw;

      if (isNonDataRow) {
        // 空白/表尾行原样保留，不修改是否在账与备注
        backfillRows.push(rowCopy);
        continue;
      }

      const reqQty = iQty >= 0 ? U.parseNum(r[iQty]) : 0;
      const specVal = iSpec >= 0 ? U.cleanStr(r[iSpec]) : '';
      const unitVal = iUnit >= 0 ? U.cleanStr(r[iUnit]) : '';
      const purposeVal = iPurpose >= 0 ? U.cleanStr(r[iPurpose]) : '';

      if (!codeRaw) {
        // 下半区箱件清单内若存在无编码行，也计入该箱件号 noCode（避免误判为全在账/全不在账）
        if (isDetailZone && boxKey) {
          if (!boxStats.has(boxKey)) boxStats.set(boxKey, { hasAcc: 0, manual: 0, noCode: 0 });
          boxStats.get(boxKey).noCode++;
        }
        if (detailStartIdx < 0 || isDetailZone) {
          p9LedgerItems.push({
            seq: firstCell, materialCode: '', materialName: name, spec: specVal,
            unit: unitVal, qty: reqQty, purpose: purposeVal, boxMark: remRaw,
            hasStockOnScreen: false
          });
        }
        const backfillIdx = backfillRows.length;
        const auditIdx = auditOut.length;
        backfillRows.push(rowCopy);
        auditOut.push([
          hdrIdx + 2 + idx, '', name,
          specVal, unitVal,
          reqQty, '', '', '', '⏭️ 无编码跳过'
        ]);
        // 上半区整箱行（无编码但备注有箱件号）先登记，等下半区清单统计完成后按箱件号联动判定
        if (!isDetailZone && detailStartIdx >= 0 && boxKey) {
          pendingBoxTopRows.push({ idx, backfillIdx, auditIdx, boxKey, remRaw });
        } else {
          skippedCnt++;
        }
        continue;
      }

      const matches = state.stockMap.get(codeRaw) || [];
      const totalStock = matches.reduce((s, m) => s + m.qty, 0);
      const p9Locs = matches.filter(m => m.wh.includes('P9') || m.loc.includes('2105')).map(m => `${m.loc}(${U.fmtNum(m.qty)})`).join('; ');
      const allLocs = matches.map(m => `${m.wh}:${m.loc || '无货位'}(${U.fmtNum(m.qty)})`).join(' | ');

      // 铁律：有对应编码就写「有」，无就写「未入库开手工单」，备注严禁改动
      const inAccText = matches.length > 0 ? '有' : '未入库开手工单';
      if (matches.length > 0) hasAccCnt++;
      else manualCnt++;
      if (isDetailZone && boxKey) {
        if (!boxStats.has(boxKey)) boxStats.set(boxKey, { hasAcc: 0, manual: 0, noCode: 0 });
        if (matches.length > 0) boxStats.get(boxKey).hasAcc++;
        else boxStats.get(boxKey).manual++;
      }

      rowCopy[iInAcc] = inAccText;
      const stockShortage = (matches.length > 0 && totalStock < reqQty) ? Math.max(0, reqQty - totalStock) : 0;
      if (detailStartIdx < 0 || isDetailZone) {
        p9LedgerItems.push({
          seq: firstCell, materialCode: codeRaw, materialName: name, spec: specVal,
          unit: unitVal, qty: reqQty, purpose: purposeVal, boxMark: remRaw,
          hasStockOnScreen: matches.length > 0,
          totalStock,
          stockShortage
        });
      }
      // 收入「在账物资(2105)」新建工作表：有箱件清单时取下半区明细（不与上半区整箱行重复），单表时取全部在账行，末尾固定追加 '2105'
      if (matches.length > 0 && (detailStartIdx < 0 || isDetailZone)) {
        inStockRows.push([...rowCopy, '2105']);
      }
      if (!insertedInAcc) {
        p9CellPatches.push({
          r: origStartRow + hdrIdx + 2 + idx,
          c: origStartCol + iInAcc + 1,
          val: inAccText
        });
      }
      backfillRows.push(rowCopy);

      let status = '✅ 有（库存充足）';
      if (matches.length === 0) status = '❌ 未入库开手工单';
      else if (totalStock < reqQty) status = `⚠️ 有（库存不足，缺${U.fmtNum(reqQty - totalStock)}）`;

      auditOut.push([
        hdrIdx + 2 + idx, codeRaw, name,
        specVal, unitVal,
        reqQty, U.fmtNum(totalStock), p9Locs, allLocs, status
      ]);
    }

    // 第二遍：按备注「箱件号」联动回填上半区整箱汇总行（全在账→「有」，全不在账→「未入库开手工单」，混合箱标提醒留空）
    let boxRolledAcc = 0;
    let boxRolledManual = 0;
    let boxMixedCnt = 0;
    const mixedBoxLabels = [];
    for (const item of pendingBoxTopRows) {
      const st = boxStats.get(item.boxKey);
      if (!st || (st.hasAcc === 0 && st.manual === 0)) {
        skippedCnt++;
        continue;
      }
      if (st.hasAcc > 0 && st.manual === 0 && st.noCode === 0) {
        const val = '有';
        backfillRows[item.backfillIdx][iInAcc] = val;
        if (!insertedInAcc) {
          p9CellPatches.push({
            r: origStartRow + hdrIdx + 2 + item.idx,
            c: origStartCol + iInAcc + 1,
            val
          });
        }
        hasAccCnt++;
        boxRolledAcc++;
        auditOut[item.auditIdx][8] = `箱件号: ${item.remRaw}`;
        auditOut[item.auditIdx][9] = `✅ 有（箱内 ${st.hasAcc}/${st.hasAcc} 项全在账）`;
      } else if (st.manual > 0 && st.hasAcc === 0 && st.noCode === 0) {
        const val = '未入库开手工单';
        backfillRows[item.backfillIdx][iInAcc] = val;
        if (!insertedInAcc) {
          p9CellPatches.push({
            r: origStartRow + hdrIdx + 2 + item.idx,
            c: origStartCol + iInAcc + 1,
            val
          });
        }
        manualCnt++;
        boxRolledManual++;
        auditOut[item.auditIdx][8] = `箱件号: ${item.remRaw}`;
        auditOut[item.auditIdx][9] = `❌ 未入库开手工单（箱内 ${st.manual}/${st.manual} 项全未入库）`;
      } else {
        const val = '部分出库';
        backfillRows[item.backfillIdx][iInAcc] = val;
        if (!insertedInAcc) {
          p9CellPatches.push({
            r: origStartRow + hdrIdx + 2 + item.idx,
            c: origStartCol + iInAcc + 1,
            val
          });
        }
        boxMixedCnt++;
        mixedBoxLabels.push(`${item.remRaw}(${st.hasAcc}在账/${st.manual}未入库${st.noCode ? `/${st.noCode}无码` : ''} → 部分出库)`);
        auditOut[item.auditIdx][8] = `箱件号: ${item.remRaw}`;
        auditOut[item.auditIdx][9] = `🟠 部分出库（混合箱：箱内 ${st.hasAcc} 在账 / ${st.manual} 未入库${st.noCode ? ` / ${st.noCode} 无编码` : ''}）`;
      }
    }

    // 提取表头单据元信息（单据编号 / 日期 / 领用单位 / 领料人），供一键记入永久总账使用
    let docReqNo = '', docDate = '', docDept = '', docRequester = '';
    for (let r = 0; r < Math.min(hdrIdx + 1, aoa.length); r++) {
      const row = aoa[r] || [];
      for (let c = 0; c < row.length; c++) {
        const cell = U.cleanStr(row[c]);
        if (!cell) continue;
        if (!docReqNo) {
          const mNo = cell.match(/(?:编号\s*\/?\s*NO|NO)\s*[:：]\s*([A-Za-z0-9\-_]+)/i);
          if (mNo) docReqNo = mNo[1].trim();
        }
        if (!docDept && /领用单位|borrowing\s*unit/i.test(cell)) {
          const mD = cell.match(/(?:领用单位|Borrowing\s*unit)\s*[:：]\s*(.+)$/i);
          if (mD && U.cleanStr(mD[1])) docDept = U.cleanStr(mD[1]);
          else {
            for (let k = c + 1; k < row.length; k++) {
              const nt = U.cleanStr(row[k]);
              if (nt && !/日期|date/i.test(nt)) { docDept = nt; break; }
            }
          }
        }
        if (!docDate && /日期|date/i.test(cell)) {
          const mDt = cell.match(/(20\d{2})\D{1,24}(\d{1,2})\D{1,24}(\d{1,2})/);
          if (mDt) docDate = `${mDt[1]}-${String(Number(mDt[2])).padStart(2, '0')}-${String(Number(mDt[3])).padStart(2, '0')}`;
        }
      }
    }
    if (!docDate) {
      const mFn = String(file.name || '').match(/(?:20)?(\d{2})(\d{2})(\d{2})/);
      if (mFn) docDate = `20${mFn[1]}-${mFn[2]}-${mFn[3]}`;
    }
    const titleUpper = aoa.slice(0, 3).flat().map(v => U.cleanStr(v)).join('').toUpperCase();
    const docType = titleUpper.includes('OST150') ? 'OST150设备领用单' : 'OST380领用单';
    if (!docDept) docDept = titleUpper.includes('OST150') ? 'OST电厂1X150' : 'OST4×380电厂';

    // 构建 P9 核对错误与异常及时提醒列表
    const p9Alerts = [];
    const shortageItems = p9LedgerItems.filter(it => Number(it.stockShortage) > 1e-9);
    const badQtyItems = p9LedgerItems.filter(it => !(Number(it.qty) > 0));
    const badCodeItems = p9LedgerItems.filter(it => it.materialCode && /[\u4e00-\u9fa5]/.test(it.materialCode));
    const noCodeItems = p9LedgerItems.filter(it => !it.materialCode);
    if (shortageItems.length) {
      p9Alerts.push({
        level: 'error', code: 'SHORTAGE',
        title: `现存量不足共 ${shortageItems.length} 项（申领数 > 现存量）`,
        detail: shortageItems.slice(0, 5).map(x => `${x.materialCode} ${x.materialName}(领${U.fmtNum(x.qty)}/存${U.fmtNum(x.totalStock)}/缺${U.fmtNum(x.stockShortage)})`).join('；') + (shortageItems.length > 5 ? ' 等' : ''),
        view: 'audit'
      });
    }
    if (badQtyItems.length) {
      p9Alerts.push({
        level: 'error', code: 'BAD_QTY',
        title: `领用数量异常（为空或 ≤0）共 ${badQtyItems.length} 项`,
        detail: badQtyItems.slice(0, 5).map(x => `${x.materialCode || '无编码'} ${x.materialName}`).join('、') + (badQtyItems.length > 5 ? ' 等' : ''),
        view: 'audit'
      });
    }
    if (badCodeItems.length) {
      p9Alerts.push({
        level: 'error', code: 'BAD_CODE',
        title: `物料编码含中文疑似与名称填反共 ${badCodeItems.length} 项`,
        detail: badCodeItems.slice(0, 4).map(x => x.materialCode).join('、'),
        view: 'audit'
      });
    }
    if (mixedBoxLabels.length) {
      p9Alerts.push({
        level: 'warn', code: 'MIXED_BOX',
        title: `存在 ${mixedBoxLabels.length} 个混合箱·部分出库（同箱内既有在账又有未入库，已在原表/导出表/总账标注「部分出库」）`,
        detail: mixedBoxLabels.slice(0, 4).join('；') + (mixedBoxLabels.length > 4 ? ' 等' : ''),
        view: 'audit'
      });
    }
    if (noCodeItems.length) {
      p9Alerts.push({
        level: 'warn', code: 'NO_CODE',
        title: `箱件清单中有 ${noCodeItems.length} 项缺少物料编码（无法自动匹配现存量与出库单）`,
        detail: noCodeItems.slice(0, 5).map(x => x.materialName || `序号${x.seq}`).join('、') + (noCodeItems.length > 5 ? ' 等' : ''),
        view: 'audit'
      });
    }
    if (!docDate) {
      p9Alerts.push({
        level: 'warn', code: 'NO_DATE',
        title: '未能从表头或文件名识别领用日期',
        detail: '请在下方填单号栏手动补填日期，以便总账按日期准确排序。'
      });
    }

    state.p9FileName = file.name;
    state.p9SheetName = sn;
    state.p9BackfillHeaders = outHeaders;
    state.p9BackfillRows = backfillRows;
    state.p9InStockRows = inStockRows;
    state.p9CellPatches = p9CellPatches;
    state.p9DocMeta = {
      sourceFile: file.name,
      sheetName: sn,
      docType,
      reqNo: docReqNo || file.name.replace(/\.[^.]+$/, ''),
      reqDate: docDate,
      department: docDept,
      requester: docRequester || '未填',
      ignoredNotes: detailStartIdx >= 0 ? '来自 P9 现存量核对（附箱件清单）' : '来自 P9 现存量核对'
    };
    state.p9LedgerItems = p9LedgerItems;
    state.p9Alerts = p9Alerts;
    state.p9InAccCol = iInAcc;
    state.p9Stats = { total: auditOut.length, hasAcc: hasAccCnt, manual: manualCnt, partialBox: boxMixedCnt, skipped: skippedCnt };
    state.auditRows = auditOut;
    state.p9Page = 1;

    // 实时自动同步至「永久领料总账」（无需再手工点记入，开单后直接填 CK 单号即可实时跟随更新）
    let syncNote = '';
    if (window.OstLedgerV41 && typeof window.OstLedgerV41.syncP9PayloadAuto === 'function' && p9LedgerItems.length) {
      try {
        const syncRes = await window.OstLedgerV41.syncP9PayloadAuto(buildP9LedgerPayload());
        if (syncRes && syncRes.status) {
          state.p9LedgerStatus = syncRes.status;
          syncNote = `；⚡ 已实时同步永久总账（待填单号 ${syncRes.status.pendingCkCnt} 项）`;
        }
      } catch (e) { console.warn('[P9 auto sync ledger]', e); }
    }

    persistState();
    const errCnt = state.p9Alerts.filter(a => a.level === 'error').length;
    const warnCnt = state.p9Alerts.filter(a => a.level === 'warn').length;
    const boxTip = (boxRolledAcc || boxRolledManual || boxMixedCnt)
      ? `；整箱联动：全在账 ${boxRolledAcc} / 全未入库 ${boxRolledManual}${boxMixedCnt ? ` / 部分出库 ${boxMixedCnt}` : ''}`
      : '';
    if (errCnt > 0) {
      U.toast(`⚠️ P9 核对发现 ${errCnt} 项错误${warnCnt ? ` + ${warnCnt} 项预警` : ''}，请先核查上方红色提醒！${syncNote}`, 'error');
    } else if (state.p9LedgerStatus && state.p9LedgerStatus.pendingCkCnt > 0) {
      U.toast(`✅ P9 核对完成：有 ${hasAccCnt} 条 | 手工单 ${manualCnt} 条${boxTip}${syncNote}，开完单请直接在上方填写 CK 单号！`, 'success');
    } else {
      U.toast(`P9 核对完成：有 ${hasAccCnt} 条 | 未入库开手工单 ${manualCnt} 条 | 跳过 ${skippedCnt} 条${boxTip}${syncNote}`, 'success');
    }
  }

  async function recheckCachedP9WithStock() {
    if (!state.p9LedgerItems || !state.p9LedgerItems.length || !state.stockMap.size) return;
    let hasAcc = 0, manual = 0;
    const shortageItems = [];
    for (const it of state.p9LedgerItems) {
      const code = U.formatCode(it.materialCode);
      if (!code) continue;
      const matches = state.stockMap.get(code) || [];
      const totalStock = matches.reduce((s, m) => s + m.qty, 0);
      const qty = Number(it.qty) || 0;
      it.hasStockOnScreen = matches.length > 0;
      it.totalStock = totalStock;
      it.stockShortage = (matches.length > 0 && totalStock < qty) ? Math.max(0, qty - totalStock) : 0;
      if (it.hasStockOnScreen) hasAcc++;
      else manual++;
      if (it.stockShortage > 1e-9) shortageItems.push(it);
    }
    state.p9Alerts = (state.p9Alerts || []).filter(a => a.code !== 'SHORTAGE');
    if (shortageItems.length) {
      state.p9Alerts.unshift({
        level: 'error', code: 'SHORTAGE',
        title: `最新现存量不足共 ${shortageItems.length} 项（申领数 > 现存量）`,
        detail: shortageItems.slice(0, 5).map(x => `${x.materialCode} ${x.materialName}(缺${U.fmtNum(x.stockShortage)})`).join('；'),
        view: 'audit'
      });
    }
    if (window.OstLedgerV41 && typeof window.OstLedgerV41.syncP9PayloadAuto === 'function') {
      const syncRes = await window.OstLedgerV41.syncP9PayloadAuto(buildP9LedgerPayload());
      if (syncRes && syncRes.status) state.p9LedgerStatus = syncRes.status;
    }
    persistState();
    U.toast(`🔄 已按最新现存量实时重核当前 P9（在账 ${hasAcc} / 手工 ${manual}）并同步永久总账`, 'info');
  }

  function buildP9LedgerPayload() {
    if (state.p9DocMeta && Array.isArray(state.p9LedgerItems) && state.p9LedgerItems.length) {
      return { ...state.p9DocMeta, items: state.p9LedgerItems };
    }
    // 兼容旧缓存：直接从 p9BackfillHeaders + p9BackfillRows 实时提取箱件清单明细
    const hdrs = state.p9BackfillHeaders || [];
    const rows = state.p9BackfillRows || [];
    if (!hdrs.length || !rows.length) return null;
    const iCode = hdrs.findIndex(x => /编码|kode/i.test(x) && !/货位|用途/.test(x));
    const iName = hdrs.findIndex(x => /名称|material/i.test(x));
    const iSpec = hdrs.findIndex(x => /规格|spesifikasi/i.test(x));
    const iUnit = hdrs.findIndex(x => /单位|unit/i.test(x));
    const iQty = hdrs.findIndex(x => /数量|qty/i.test(x));
    const iPurpose = hdrs.findIndex(x => /用途|menggunakan/i.test(x));
    const iRem = hdrs.findIndex(x => /备注|komentar/i.test(x));
    const iInAcc = state.p9InAccCol;
    let detailStartIdx = -1, sawBanner = false;
    for (let i = 0; i < rows.length; i++) {
      const r = rows[i] || [];
      const joined = r.map(v => U.cleanStr(v)).join(' ');
      if (/箱件清单/.test(joined)) sawBanner = true;
      if (((joined.includes('编码') && joined.includes('名称')) || /^序号/i.test(U.cleanStr(r[0]))) && (sawBanner || i >= 2)) {
        detailStartIdx = i + 1; break;
      }
    }
    const items = [];
    const start = detailStartIdx >= 0 ? detailStartIdx : 0;
    for (let i = start; i < rows.length; i++) {
      const r = rows[i] || [];
      const code = iCode >= 0 ? U.formatCode(r[iCode]) : '';
      const name = iName >= 0 ? U.cleanStr(r[iName]) : '';
      const first = U.cleanStr(r[0]);
      if (!code && !name) continue;
      if (/^(序号|箱件清单|附箱件清单|开单员|领料人|合计|总计)/.test(first) || /^(序号|箱件清单|附箱件清单|开单员|领料人|合计|总计)/.test(name)) continue;
      const inAcc = iInAcc >= 0 ? U.cleanStr(r[iInAcc]) : '';
      items.push({
        seq: first, materialCode: code, materialName: name,
        spec: iSpec >= 0 ? U.cleanStr(r[iSpec]) : '',
        unit: iUnit >= 0 ? U.cleanStr(r[iUnit]) : '',
        qty: iQty >= 0 ? U.parseNum(r[iQty]) : 0,
        purpose: iPurpose >= 0 ? U.cleanStr(r[iPurpose]) : '',
        boxMark: iRem >= 0 ? U.cleanStr(r[iRem]) : '',
        hasStockOnScreen: Boolean(code && inAcc === '有')
      });
    }
    const fn = state.p9FileName || 'OST_P9领料单.xlsx';
    const mFn = fn.match(/(?:20)?(\d{2})(\d{2})(\d{2})/);
    const reqDate = mFn ? `20${mFn[1]}-${mFn[2]}-${mFn[3]}` : '';
    return {
      sourceFile: fn,
      sheetName: state.p9SheetName || '横版',
      docType: /OST150/i.test(fn) ? 'OST150设备领用单' : 'OST380领用单',
      reqNo: fn.replace(/\.[^.]+$/, ''),
      reqDate,
      department: /OST150/i.test(fn) ? 'OST电厂1X150' : 'OST4×380电厂',
      requester: '未填',
      ignoredNotes: '来自 P9 现存量核对',
      items
    };
  }

  function formatOstStockHit(code, allHits, fuzzyTag = '') {
    const posHits = allHits.filter(h => h.qty > 0);
    const hits = posHits.length ? posHits : allHits;
    const first = hits[0] || {};
    const totalQty = hits.reduce((s, h) => s + (Number(h.qty) || 0), 0);
    const locs = [...new Set(hits.map(h => U.cleanStr(h.loc)).filter(Boolean))].slice(0, 3).join('/');
    return {
      code,
      name: U.cleanStr(first.name || ''),
      spec: U.cleanStr(first.spec || ''),
      unit: U.cleanStr(first.unit || ''),
      warehouse: U.cleanStr(first.wh || ''),
      hint: `${fuzzyTag ? '✨ 纠偏命中' : '✅ 在账'} ${totalQty}${locs ? ` · ${locs}` : ''}`
    };
  }

  function lookupOstStockByCode(rawCode) {
    const c = U.formatCode(rawCode || '');
    if (!c) return null;
    if (state.stockMap.has(c)) return formatOstStockHit(c, state.stockMap.get(c) || []);
    // 手写编码 1 位容错纠偏（同长度 + 同前 2 位，仅差 1 位时自动精准纠偏）
    if (c.length >= 7) {
      let bestCode = '';
      let bestHits = null;
      let matchCnt = 0;
      for (const [k, hits] of state.stockMap.entries()) {
        if (k.length !== c.length || k.slice(0, 2) !== c.slice(0, 2)) continue;
        let diff = 0;
        for (let i = 2; i < c.length; i++) {
          if (k[i] !== c[i] && ++diff > 1) break;
        }
        if (diff === 1) {
          bestCode = k;
          bestHits = hits;
          if (++matchCnt > 1) break;
        }
      }
      if (matchCnt === 1 && bestCode) return formatOstStockHit(bestCode, bestHits, 'fuzzy');
    }
    return null;
  }

  function searchOstStockByName(nameQuery) {
    const q = U.cleanStr(nameQuery || '').toLowerCase();
    if (!q || q.length < 2 || !state.stockMap.size) return [];
    const tokens = q.split(/\s+/).filter(t => t.length >= 2);
    if (!tokens.length) return [];
    const out = [];
    for (const [code, hits] of state.stockMap.entries()) {
      const first = (hits && hits[0]) || {};
      const hay = `${first.name || ''} ${first.spec || ''}`.toLowerCase();
      if (tokens.some(t => hay.includes(t))) {
        out.push(formatOstStockHit(code, hits));
        if (out.length >= 5) break;
      }
    }
    return out;
  }

  function openOstShotModal(initialFiles, root) {
    if (!WB.ScreenshotOcr) {
      U.toast('截图识别引擎未就绪，请 Ctrl+Shift+R 刷新页面', 'error');
      return;
    }
    // 合并 OST 领料人缓存 + OST 标准车间 + 已导入 OST 申报单，自动提取「车间/部门 → 默认领料人」映射
    const deptPersonMap = new Map();
    const allPersonSet = new Set();
    const deptSet = new Set(OST_DEPT_PRESETS.map(d => d.std));
    ostDeptPersonStore.list().forEach(m => {
      if (m.std) deptSet.add(m.std);
      if (m.person) allPersonSet.add(m.person);
      if (m.std && m.person) {
        if (!deptPersonMap.has(m.std)) deptPersonMap.set(m.std, []);
        const arr = deptPersonMap.get(m.std);
        if (!arr.includes(m.person)) arr.push(m.person);
      }
    });
    const rawH0 = state.dailyRawHeaders || [];
    const idxP0 = rawH0.findIndex(h => /领料人|领用人|申请人|姓名/.test(h));
    const idxD0 = rawH0.findIndex(h => /领料部门|部门|车间|班组|单位名称/.test(h));
    (state.dailyRawRows || []).forEach(r => {
      const p = idxP0 >= 0 ? U.cleanStr(r[idxP0]) : '';
      const d = idxD0 >= 0 ? U.cleanStr(r[idxD0]) : '';
      if (p) allPersonSet.add(p);
      if (d) deptSet.add(d);
      if (d && p) {
        if (!deptPersonMap.has(d)) deptPersonMap.set(d, []);
        const arr = deptPersonMap.get(d);
        if (!arr.includes(p)) arr.push(p);
      }
    });
    (state.dailyFilteredRows || []).forEach(r => {
      const p = U.cleanStr(r[1]);
      if (p) allPersonSet.add(p);
    });
    const existingDepts = Array.from(deptSet).slice(0, 60);
    const existingPersons = Array.from(allPersonSet).slice(0, 60);

    WB.ScreenshotOcr.openTaskModal({
      module: 'ost',
      title: 'OST 截图 / 物料管制卡识单 · 可填空任务窗',
      deptLabel: '领料部门 / 车间（可选）',
      personLabel: '领料人（填车间自动带默认）',
      submitLabel: '自动生成 OST 筛选出库单',
      defaultDate: state.dailyTargetDate || (state.dailyAvailDates && state.dailyAvailDates[0]) || '',
      defaultDept: '',
      defaultPerson: '',
      defaultWh: '',
      requireDate: false,
      deptSuggestions: existingDepts,
      personSuggestions: existingPersons,
      resolveDeptPersons(rawDept) {
        const q = U.cleanStr(rawDept);
        if (!q) return [];
        const cached = ostDeptPersonStore.resolveByDept(q);
        const out = [...cached];
        const qu = q.toUpperCase();
        for (const [k, ps] of deptPersonMap.entries()) {
          if (k.toUpperCase() === qu || k.toUpperCase().includes(qu) || qu.includes(k.toUpperCase())) {
            ps.forEach(p => { if (!out.includes(p)) out.push(p); });
          }
        }
        return out;
      },
      initialFiles: initialFiles || [],
      lookupByCode: lookupOstStockByCode,
      searchStockByName: searchOstStockByName,
      onConfirm(payload) {
        if (WB.Undo) WB.Undo.push('mod_ost');
        const useAppend = payload.append && state.dailyRawRows.length > 0 && state.dailyRawHeaders.length > 0;
        if (!useAppend) {
          state.dailyRawHeaders = [...DAILY_STD_HEADERS];
          state.dailyRawRows = [];
          state.dailySheets = {};
          state.dailySheetNames = [];
          state.dailyActiveSheet = '';
          state.dailyFileName = '📷 截图识别录单';
        } else if (!state.dailyFileName) {
          state.dailyFileName = '📷 截图识别录单';
        }

        const rawH = state.dailyRawHeaders;
        const iDate = rawH.findIndex(h => h.includes('日期'));
        const iPerson = rawH.findIndex(h => /领料人|领用人|申请人|姓名/.test(h));
        const iDept = rawH.findIndex(h => /领料部门|部门|车间/.test(h));
        const iCode = rawH.findIndex(h => h.includes('编码') && !h.includes('货位') && !h.includes('用途'));
        const iName = rawH.findIndex(h => /存货名|物料名|物资名|名称/.test(h) && !/仓库|货位/.test(h));
        const iSpec = rawH.findIndex(h => /规格|型号/.test(h));
        const iUnit = rawH.findIndex(h => /单位/.test(h));
        const iQty = rawH.findIndex(h => /数量/.test(h));
        const iWh = rawH.findIndex(h => h.includes('仓库'));
        const iRem = rawH.findIndex(h => /备注|用途|说明/.test(h));

        payload.rows.forEach(item => {
          const row = new Array(rawH.length).fill('');
          if (iDate >= 0) row[iDate] = payload.date || '';
          const itemDept = U.cleanStr(item.dept || payload.dept || '');
          const itemPerson = U.cleanStr(item.person || payload.person || '');
          if (itemDept && itemPerson) {
            try { ostDeptPersonStore.upsert(itemPerson, itemDept, undefined, 'ost'); } catch (_) {}
          }
          if (iDept >= 0 && iDept !== iPerson) row[iDept] = itemDept;
          if (iPerson >= 0) row[iPerson] = formatOstPersonWithPrefix(itemPerson, itemDept) || itemDept;
          if (iWh >= 0) row[iWh] = item.warehouse || payload.warehouse || '';
          if (iCode >= 0) row[iCode] = U.formatCode(item.code || '');
          if (iName >= 0) row[iName] = item.name || '';
          if (iSpec >= 0) row[iSpec] = item.spec || '';
          if (iUnit >= 0) row[iUnit] = item.unit || '';
          if (iQty >= 0) row[iQty] = item.qty || '';
          if (iRem >= 0) row[iRem] = item.remark || '';
          state.dailyRawRows.push(row);
        });

        if (payload.date) {
          if (!state.dailyAvailDates.includes(payload.date)) {
            state.dailyAvailDates = [payload.date, ...state.dailyAvailDates].sort().reverse();
          }
          if (!useAppend || (state.dailyTargetDate && state.dailyTargetDate !== payload.date)) {
            state.dailyTargetDate = payload.date;
          }
        } else if (!useAppend) {
          state.dailyTargetDate = '';
        }

        state.subTab = 'daily';
        state.dailyPage = 1;
        rebuildDailyOutput();
        persistState();
        if (root) renderModule(root);
        U.toast(`✅ 已通过截图自动生成 ${payload.rows.length} 条 OST 出库物资（已自动补全货位与排序）`, 'success');
      }
    });
  }

  function openOstStockModal() {
    const old = document.getElementById('ost-stock-modal');
    if (old) old.remove();
    if (!state.stockMap || state.stockMap.size === 0) {
      U.toast('当前未导入 OST 现存量表，请先点击「📚 导入现存量表」', 'info');
      return;
    }

    const allRows = [];
    const whSet = new Set();
    state.stockMap.forEach((arr, code) => {
      (arr || []).forEach(rec => {
        const wh = U.cleanStr(rec.wh || '');
        if (wh) whSet.add(wh);
        allRows.push({
          code: U.cleanStr(rec.code || code),
          name: U.cleanStr(rec.name || ''),
          spec: U.cleanStr(rec.spec || ''),
          wh,
          loc: U.cleanStr(rec.loc || ''),
          locName: U.cleanStr(rec.locName || ''),
          catCode: U.cleanStr(rec.catCode || ''),
          catName: U.cleanStr(rec.catName || ''),
          qty: Number(rec.qty) || 0,
          _hay: `${rec.code || code} ${rec.name || ''} ${rec.spec || ''} ${wh} ${rec.loc || ''} ${rec.locName || ''} ${rec.catCode || ''} ${rec.catName || ''}`.toLowerCase()
        });
      });
    });
    const whList = Array.from(whSet).sort((a, b) => a.localeCompare(b, 'zh-CN'));

    const overlay = document.createElement('div');
    overlay.id = 'ost-stock-modal';
    overlay.className = 'modal-overlay';
    overlay.style.zIndex = '10032';
    overlay.innerHTML = `
      <div class="modal-box" style="max-width:1180px;width:96vw;height:86vh;display:flex;flex-direction:column;padding:0;overflow:hidden;">
        <div style="padding:12px 16px;background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#fff;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
          <div>
            <h3 style="margin:0;font-size:15px;color:#fff;">📦 OST 现存量底表实时查询</h3>
            <div style="font-size:11.5px;color:#cbd5e1;margin-top:2px;">共 ${allRows.length} 条记录 / ${state.stockMap.size} 个唯一编码 · 支持空格多词组合搜编码/名称/规格/仓库/货位，点击编码或货位可一键复制</div>
          </div>
          <button type="button" id="ost-sm-close" class="btn-sm" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3);">✕ ESC</button>
        </div>

        <div style="padding:10px 14px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
          <input id="ost-sm-q" type="text" placeholder="🔍 输入存货编码 / 名称 / 规格 / 仓库 / 货位编码 / 货位名称（空格多词组合）..." style="flex:1;min-width:240px;height:34px;padding:0 11px;border:1px solid #93c5fd;border-radius:8px;font-size:13px;outline:none;background:#fff;" />
          <select id="ost-sm-wh" style="height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:8px;font-size:12.5px;background:#fff;">
            <option value="">全部仓库 (${whList.length})</option>
            ${whList.map(w => `<option value="${U.escHtml(w)}">${U.escHtml(w)}</option>`).join('')}
          </select>
          <label style="display:inline-flex;align-items:center;gap:5px;font-size:12.5px;font-weight:600;color:#334155;cursor:pointer;white-space:nowrap;">
            <input type="checkbox" id="ost-sm-pos" />
            <span>仅看正库存 (&gt;0)</span>
          </label>
          <button type="button" id="ost-sm-copy-all" class="btn-sm" style="height:34px;background:#059669;color:#fff;border-color:#059669;font-weight:700;">📋 复制全部匹配</button>
          <button type="button" id="ost-sm-exp" class="btn-sm" style="height:34px;background:#ecfdf5;color:#047857;border-color:#6ee7b7;font-weight:700;">💾 导出当前筛选</button>
          <span id="ost-sm-stat" style="font-size:12px;color:#475569;font-weight:700;margin-left:auto;white-space:nowrap;"></span>
        </div>

        <div id="ost-sm-wrap" style="flex:1;min-height:0;overflow:auto;background:#fff;">
          <table style="width:100%;border-collapse:collapse;font-size:12px;">
            <thead style="position:sticky;top:0;z-index:2;background:#1e293b;color:#fff;">
              <tr>
                <th style="padding:8px 10px;text-align:left;white-space:nowrap;">存货编码（点选复制）</th>
                <th style="padding:8px 10px;text-align:left;white-space:nowrap;">存货名称</th>
                <th style="padding:8px 10px;text-align:left;white-space:nowrap;">规格型号</th>
                <th style="padding:8px 10px;text-align:center;white-space:nowrap;">仓库</th>
                <th style="padding:8px 10px;text-align:center;white-space:nowrap;">货位编码</th>
                <th style="padding:8px 10px;text-align:left;white-space:nowrap;">货位名称</th>
                <th style="padding:8px 10px;text-align:left;white-space:nowrap;">存货分类</th>
                <th style="padding:8px 10px;text-align:right;white-space:nowrap;">现存数量</th>
              </tr>
            </thead>
            <tbody id="ost-sm-tbody"></tbody>
          </table>
          <div id="ost-sm-more-box" style="padding:10px;text-align:center;display:none;">
            <button type="button" id="ost-sm-more-btn" class="btn-sm" style="background:#eff6ff;color:#1d4ed8;border-color:#93c5fd;font-weight:700;"></button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const qIn = overlay.querySelector('#ost-sm-q');
    const whSel = overlay.querySelector('#ost-sm-wh');
    const posChk = overlay.querySelector('#ost-sm-pos');
    const statEl = overlay.querySelector('#ost-sm-stat');
    const tbody = overlay.querySelector('#ost-sm-tbody');
    const moreBox = overlay.querySelector('#ost-sm-more-box');
    const moreBtn = overlay.querySelector('#ost-sm-more-btn');

    let curMatched = [];
    let renderLimit = 300;

    function filterAndRender(resetLimit = true) {
      if (resetLimit) renderLimit = 300;
      const kw = (qIn.value || '').trim().toLowerCase();
      const terms = kw ? kw.split(/\s+/).filter(Boolean) : [];
      const whFilter = whSel.value;
      const onlyPos = !!posChk.checked;

      curMatched = [];
      const uniqCodes = new Set();
      for (let i = 0; i < allRows.length; i++) {
        const r = allRows[i];
        if (onlyPos && r.qty <= 0) continue;
        if (whFilter && r.wh !== whFilter) continue;
        if (terms.length && !terms.every(t => r._hay.includes(t))) continue;
        curMatched.push(r);
        uniqCodes.add(r.code);
      }

      const shown = Math.min(curMatched.length, renderLimit);
      statEl.textContent = `匹配 ${curMatched.length} 条 (${uniqCodes.size} 编码) / 共 ${allRows.length} 条 · 显示 ${shown} 条`;

      if (!curMatched.length) {
        tbody.innerHTML = '<tr><td colspan="8" style="padding:36px;text-align:center;color:#94a3b8;">暂无匹配的 OST 现存量记录</td></tr>';
        moreBox.style.display = 'none';
        return;
      }

      tbody.innerHTML = curMatched.slice(0, renderLimit).map((r, idx) => `
        <tr style="border-bottom:1px solid #f1f5f9;">
          <td style="padding:7px 10px;white-space:nowrap;">
            <div style="display:inline-flex;align-items:center;gap:4px;">
              <button type="button" class="ost-sm-cp-code" data-copy="${U.escHtml(r.code)}" title="点击一键复制编码" style="border:none;background:#f1f5f9;color:#1e293b;font-family:monospace;font-weight:700;padding:2px 6px;border-radius:4px;cursor:pointer;">${U.escHtml(r.code)}</button>
              <button type="button" class="ost-sm-cp-row" data-idx="${idx}" title="点击复制整行（粘贴到 Excel）" style="border:1px solid #cbd5e1;background:#fff;color:#475569;font-size:11px;padding:1px 5px;border-radius:4px;cursor:pointer;">📋</button>
            </div>
          </td>
          <td style="padding:7px 10px;color:#0f172a;" title="点击复制名称">${U.escHtml(r.name)}</td>
          <td style="padding:7px 10px;color:#475569;min-width:120px;" title="点击复制规格">${r.spec ? U.escHtml(r.spec) : '<span style="color:#cbd5e1;">-</span>'}</td>
          <td style="padding:7px 10px;text-align:center;color:#1d4ed8;font-weight:600;white-space:nowrap;" title="点击复制仓库">${U.escHtml(r.wh || '-')}</td>
          <td style="padding:7px 10px;text-align:center;font-family:monospace;color:#0f766e;font-weight:600;white-space:nowrap;" title="点击复制货位编码">${U.escHtml(r.loc || '-')}</td>
          <td style="padding:7px 10px;color:#475569;" title="点击复制货位名称">${U.escHtml(r.locName || '-')}</td>
          <td style="padding:7px 10px;color:#64748b;white-space:nowrap;" title="点击复制存货分类">${U.escHtml([r.catCode, r.catName].filter(Boolean).join(' ') || '-')}</td>
          <td style="padding:7px 10px;text-align:right;font-family:monospace;font-weight:700;white-space:nowrap;color:${r.qty > 0 ? '#047857' : (r.qty < 0 ? '#dc2626' : '#94a3b8')};" title="点击复制数量">${r.qty}</td>
        </tr>
      `).join('');

      if (curMatched.length > renderLimit) {
        moreBox.style.display = 'block';
        moreBtn.textContent = `展开更多 (+300 条，剩余 ${curMatched.length - renderLimit} 条)`;
      } else {
        moreBox.style.display = 'none';
      }
    }

    tbody.onclick = e => {
      const btnCode = e.target.closest('.ost-sm-cp-code');
      if (btnCode) {
        const val = btnCode.dataset.copy || '';
        if (!val) return;
        U.copyText(val).then(() => {
          btnCode.classList.add('wb-cell-copied');
          setTimeout(() => btnCode.classList.remove('wb-cell-copied'), 750);
          U.toast(`📋 已复制编码：${val}`, 'success');
        }).catch(() => {});
        return;
      }
      const btnRow = e.target.closest('.ost-sm-cp-row');
      if (btnRow) {
        const r = curMatched[Number(btnRow.dataset.idx)];
        if (!r) return;
        const line = [r.code, r.name, r.spec, r.wh, r.loc, r.locName, [r.catCode, r.catName].filter(Boolean).join(' '), r.qty]
          .map(v => String(v ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t');
        U.copyText(line).then(() => {
          btnRow.classList.add('wb-cell-copied');
          setTimeout(() => btnRow.classList.remove('wb-cell-copied'), 750);
          U.toast(`📋 已复制整行：${r.code} ${r.name}`, 'success');
        }).catch(() => {});
      }
    };

    moreBtn.onclick = () => {
      renderLimit += 300;
      filterAndRender(false);
    };

    overlay.querySelector('#ost-sm-copy-all').onclick = () => {
      if (!curMatched.length) return U.toast('当前无匹配记录可复制', 'info');
      const tsv = curMatched.map(r => [r.code, r.name, r.spec, r.wh, r.loc, r.locName, [r.catCode, r.catName].filter(Boolean).join(' '), r.qty]
        .map(v => String(v ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
      U.copyText(tsv).then(() => U.toast(`✅ 已复制全部匹配的 ${curMatched.length} 条 OST 现存量明细`, 'success')).catch(() => {});
    };

    overlay.querySelector('#ost-sm-exp').onclick = () => {
      if (!curMatched.length) return U.toast('当前无匹配记录可导出', 'info');
      const headers = ['存货编码', '存货名称', '规格型号', '仓库', '货位编码', '货位名称', '分类编码', '分类名称', '现存数量'];
      const rows = curMatched.map(r => [r.code, r.name, r.spec, r.wh, r.loc, r.locName, r.catCode, r.catName, r.qty]);
      U.exportWorkbook([{ name: 'OST现存量筛选结果', headers, rows, textCols: [0, 4, 6], numCols: [8] }], 'OST_现存量查询结果.xlsx');
      U.toast(`✅ 已导出 ${curMatched.length} 条 OST 现存量查询结果`, 'success');
    };

    let tmr = null;
    qIn.addEventListener('input', () => { clearTimeout(tmr); tmr = setTimeout(() => filterAndRender(true), 120); });
    whSel.onchange = () => filterAndRender(true);
    posChk.onchange = () => filterAndRender(true);

    const close = () => { document.removeEventListener('keydown', onEsc); overlay.remove(); };
    const onEsc = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onEsc);
    overlay.querySelector('#ost-sm-close').onclick = close;
    overlay.onclick = e => { if (e.target === overlay) close(); };

    filterAndRender(true);
    setTimeout(() => qIn.focus(), 40);
  }

  function openP9RestockModal(root) {
    const old = document.getElementById('ost-restock-modal');
    if (old) old.remove();
    const summary = state.p9RestockSummary;
    const allItems = (summary && Array.isArray(summary.items)) ? summary.items : [];
    if (!allItems.length) {
      U.toast('当前没有可补单的 P9 现存量物资（需先导入现存量且总账含未出库手工单/部分出库）', 'info');
      return;
    }

    const overlay = document.createElement('div');
    overlay.id = 'ost-restock-modal';
    overlay.style.cssText = 'position:fixed;inset:0;z-index:10060;background:rgba(15,23,42,.55);display:flex;align-items:center;justify-content:center;padding:16px;';
    overlay.innerHTML = `
      <div style="background:#fff;border-radius:14px;width:min(1200px,96vw);max-height:90vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(15,23,42,.35);">
        <div style="padding:13px 18px;background:linear-gradient(135deg,#0f766e,#1d4ed8);color:#fff;display:flex;justify-content:space-between;align-items:center;gap:10px;">
          <div>
            <h3 style="margin:0;font-size:15px;color:#fff;">💡 P9 现存量补单提示清单（可补系统出库单）</h3>
            <div style="font-size:11.5px;color:#dbeafe;margin-top:2px;">共 <b>${summary.count}</b> 项可补单（涉及 <b>${summary.docCount}</b> 份单据 · 全额可补 <b>${summary.fullCount}</b> / 部分可补 <b>${summary.partialCount}</b>），点击物料编码或货位可直接复制</div>
          </div>
          <button type="button" id="ost-rm-close" style="background:rgba(255,255,255,.16);border:1px solid rgba(255,255,255,.28);color:#fff;border-radius:7px;padding:4px 12px;cursor:pointer;font-size:12px;">关闭 (Esc)</button>
        </div>
        <div style="padding:10px 16px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
          <input type="text" id="ost-rm-q" placeholder="🔍 搜编码 / 名称 / 规格 / 领料人 / 来源文件 / 货位（空格多词）..." style="flex:1;min-width:240px;height:33px;padding:0 11px;border:1.5px solid #0d9488;border-radius:7px;font-size:13px;background:#fff;" />
          <select id="ost-rm-filter" style="height:33px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;font-size:12px;background:#fff;">
            <option value="all">全部可补 (${summary.count})</option>
            <option value="full">✅ 全额可补 (${summary.fullCount})</option>
            <option value="partial">🟠 部分可补 (${summary.partialCount})</option>
          </select>
          <button type="button" class="btn-sm" id="ost-rm-copy" style="background:#0f766e;color:#fff;border-color:#0f766e;font-weight:700;">📋 复制可补清单(含2105)</button>
          <button type="button" class="btn-sm" id="ost-rm-exp" style="background:#2563eb;color:#fff;border-color:#2563eb;font-weight:700;">💾 导出 Excel</button>
          <button type="button" class="btn-sm" id="ost-rm-ledger" style="background:#fff;color:#1e40af;border-color:#93c5fd;font-weight:700;">📒 去总账筛选</button>
        </div>
        <div id="ost-rm-meta" style="padding:5px 16px;background:#fff;border-bottom:1px solid #f1f5f9;font-size:12px;color:#475569;"></div>
        <div style="flex:1;overflow:auto;">
          <table style="width:100%;border-collapse:collapse;font-size:12px;">
            <thead style="position:sticky;top:0;background:#f1f5f9;z-index:1;">
              <tr>
                <th style="padding:7px 8px;text-align:left;border-bottom:1px solid #cbd5e1;white-space:nowrap;">原领用日期</th>
                <th style="padding:7px 8px;text-align:left;border-bottom:1px solid #cbd5e1;white-space:nowrap;">类型</th>
                <th style="padding:7px 8px;text-align:left;border-bottom:1px solid #cbd5e1;white-space:nowrap;">物料编码</th>
                <th style="padding:7px 8px;text-align:left;border-bottom:1px solid #cbd5e1;">物资名称 / 规格</th>
                <th style="padding:7px 8px;text-align:right;border-bottom:1px solid #cbd5e1;white-space:nowrap;">待补数</th>
                <th style="padding:7px 8px;text-align:right;border-bottom:1px solid #cbd5e1;white-space:nowrap;">现存量(P9/总)</th>
                <th style="padding:7px 8px;text-align:left;border-bottom:1px solid #cbd5e1;">货位</th>
                <th style="padding:7px 8px;text-align:left;border-bottom:1px solid #cbd5e1;">补单建议</th>
                <th style="padding:7px 8px;text-align:left;border-bottom:1px solid #cbd5e1;">来源文件 / 领料人</th>
              </tr>
            </thead>
            <tbody id="ost-rm-tbody"></tbody>
          </table>
        </div>
      </div>
    `;
    document.body.appendChild(overlay);

    const qIn = overlay.querySelector('#ost-rm-q');
    const fSel = overlay.querySelector('#ost-rm-filter');
    const tbody = overlay.querySelector('#ost-rm-tbody');
    const metaEl = overlay.querySelector('#ost-rm-meta');
    let curList = [];

    const renderList = () => {
      const tokens = String(qIn.value || '').trim().toLowerCase().split(/\s+/).filter(Boolean);
      const mode = fSel.value;
      curList = allItems.filter(x => {
        if (mode === 'full' && !x.canFullBackfill) return false;
        if (mode === 'partial' && x.canFullBackfill) return false;
        if (!tokens.length) return true;
        const hay = `${x.reqDate} ${x.kind} ${x.code} ${x.name} ${x.spec} ${x.requester} ${x.department} ${x.sourceFile} ${x.p9Locs} ${x.allWhLocs} ${x.boxMark}`.toLowerCase();
        return tokens.every(t => hay.includes(t));
      });
      metaEl.innerHTML = `当前显示 <b>${curList.length}</b> / ${allItems.length} 项`;
      if (!curList.length) {
        tbody.innerHTML = '<tr><td colspan="9" style="padding:32px;text-align:center;color:#94a3b8;">无匹配的可补单明细</td></tr>';
        return;
      }
      tbody.innerHTML = curList.map(x => `
        <tr style="border-bottom:1px solid #f1f5f9;">
          <td style="padding:6px 8px;white-space:nowrap;font-family:monospace;">${U.escHtml(x.reqDate || '—')}</td>
          <td style="padding:6px 8px;white-space:nowrap;"><span style="display:inline-block;padding:1px 6px;border-radius:4px;font-size:11px;font-weight:700;${x.kind === '手工单' ? 'background:#fee2e2;color:#991b1b;' : 'background:#ffedd5;color:#9a3412;'}">${U.escHtml(x.kind)}</span></td>
          <td style="padding:6px 8px;white-space:nowrap;"><span class="ost-rm-cp" data-cp="${U.escHtml(x.code)}" title="点击复制编码" style="font-family:monospace;font-weight:700;color:#1d4ed8;cursor:pointer;text-decoration:underline dotted;">${U.escHtml(x.code)}</span></td>
          <td style="padding:6px 8px;"><div style="font-weight:600;color:#0f172a;">${U.escHtml(x.name || '')}</div>${x.spec ? `<div style="font-size:11px;color:#64748b;">${U.escHtml(x.spec)}</div>` : ''}</td>
          <td style="padding:6px 8px;text-align:right;white-space:nowrap;font-weight:700;color:#b91c1c;">${U.fmtNum(x.unissued)} ${U.escHtml(x.unit || '')}</td>
          <td style="padding:6px 8px;text-align:right;white-space:nowrap;font-weight:700;color:#047857;">${x.p9StockQty > 0 ? `${U.fmtNum(x.p9StockQty)} / ` : ''}${U.fmtNum(x.liveStockQty)}</td>
          <td style="padding:6px 8px;font-size:11.5px;color:#334155;">${x.p9Locs ? `<span class="ost-rm-cp" data-cp="${U.escHtml(x.p9Locs)}" title="点击复制P9货位" style="color:#0f766e;font-weight:700;cursor:pointer;">P9:${U.escHtml(x.p9Locs)}</span>` : ''}${x.allWhLocs ? `<div style="font-size:11px;color:#64748b;">${U.escHtml(x.allWhLocs)}</div>` : ''}</td>
          <td style="padding:6px 8px;white-space:nowrap;"><span style="display:inline-block;padding:2px 7px;border-radius:999px;font-size:11px;font-weight:700;${x.canFullBackfill ? 'background:#dcfce7;color:#166534;' : 'background:#fef3c7;color:#92400e;'}">${x.canFullBackfill ? '✅ 全额可补' : `🟠 可先补${U.fmtNum(x.liveStockQty)}`}</span></td>
          <td style="padding:6px 8px;font-size:11.5px;color:#475569;"><div>${U.escHtml(x.sourceFile || '')}</div><div style="font-size:11px;color:#64748b;">${U.escHtml(x.requester || '')}${x.department ? ` · ${U.escHtml(x.department)}` : ''}</div></td>
        </tr>
      `).join('');
    };

    tbody.onclick = e => {
      const cp = e.target.closest('.ost-rm-cp');
      if (!cp) return;
      const val = cp.dataset.cp || '';
      if (val) U.copyText(val).then(() => U.toast(`✅ 已复制：${val}`, 'success')).catch(() => {});
    };

    overlay.querySelector('#ost-rm-copy').onclick = () => {
      if (window.OstLedgerV41 && typeof window.OstLedgerV41.copyRestockedTsv === 'function') {
        window.OstLedgerV41.copyRestockedTsv(curList);
      }
    };
    overlay.querySelector('#ost-rm-exp').onclick = () => {
      if (!curList.length) return U.toast('当前无匹配记录可导出', 'info');
      const headers = ['原领用日期', '类型', '来源文件', '部门', '领料人', '物料编码', '物资名称', '规格型号', '单位', '待补数量', '现存量总计', 'P9现存量', 'P9货位', '全部仓库货位', '补单建议', '2105'];
      const rows = curList.map(x => [
        x.reqDate || '', x.kind || '', x.sourceFile || '', x.department || '', x.requester || '',
        x.code || '', x.name || '', x.spec || '', x.unit || '',
        x.unissued, x.liveStockQty, x.p9StockQty, x.p9Locs || '', x.allWhLocs || '',
        x.canFullBackfill ? '全额可补' : `部分可补(可先补${U.fmtNum(x.liveStockQty)})`, '2105'
      ]);
      U.exportWorkbook([{ name: 'P9现存量可补单清单', headers, rows, textCols: [0, 5, 12, 15], numCols: [9, 10, 11] }], 'P9_现存量可补单清单.xlsx');
      U.toast(`✅ 已导出 ${rows.length} 条 P9 现存量可补单清单`, 'success');
    };
    overlay.querySelector('#ost-rm-ledger').onclick = () => {
      close();
      state.subTab = 'ledger';
      persistState();
      if (root) renderModule(root);
      if (window.OstLedgerV41 && typeof window.OstLedgerV41.focusRestocked === 'function') {
        setTimeout(() => window.OstLedgerV41.focusRestocked(root && root.querySelector('#o-ledger-root')), 60);
      }
    };

    const close = () => { document.removeEventListener('keydown', onEsc); overlay.remove(); };
    const onEsc = e => { if (e.key === 'Escape') close(); };
    document.addEventListener('keydown', onEsc);
    overlay.querySelector('#ost-rm-close').onclick = close;
    overlay.onclick = e => { if (e.target === overlay) close(); };
    qIn.addEventListener('input', renderList);
    fSel.onchange = renderList;

    renderList();
    setTimeout(() => qIn.focus(), 40);
  }

  function renderModule(root) {
    const st = state.p9Stats || { total: 0, hasAcc: 0, manual: 0, skipped: 0 };
    const restock = (state.stockMap && state.stockMap.size > 0 && state.p9RestockSummary && state.p9RestockSummary.count > 0)
      ? state.p9RestockSummary
      : null;

    root.innerHTML = `
      <div class="panel">
        <div class="panel-title">
          <span>⚡ OST 物资工作台</span>
          <div id="ost-subtab-bar" class="wb-flip-tabs" style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn ${state.subTab === 'daily' ? 'btn-primary' : ''}" id="ost-sub-daily" data-tab="daily" title="OST 每日物资筛选">📅 每日筛选</button>
            <button class="btn ${state.subTab === 'p9' ? 'btn-primary' : ''}" id="ost-sub-p9" data-tab="p9" title="OST P9 领料核对">🔍 P9核对</button>
            <button class="btn ${state.subTab === 'ledger' ? 'btn-primary' : ''}" id="ost-sub-ledger" data-tab="ledger" title="OST 永久领料总账">📒 总账</button>
          </div>
        </div>
        <div class="toolbar" style="margin-bottom:0;">
          <button class="btn" id="o-up-stock" title="导入 OST 现存量表 (.xls/.xlsx)">📚 导入库存</button>
          <input type="file" id="o-in-stock" accept=".xls,.xlsx,.csv" class="hidden-input" />
          <button class="btn" id="o-search-stock" ${!state.stockMap.size ? 'disabled' : ''} style="background:#eff6ff;color:#1d4ed8;border-color:#93c5fd;font-weight:700;" title="打开 OST 现存量实时搜索窗口（搜编码/名称/规格/仓库/货位）">🔍 查询库存</button>
          <button class="btn" id="o-dept-persons" style="background:#f8fafc;color:#334155;border-color:#cbd5e1;font-weight:700;" title="维护 OST 车间与领料人对应关系（安环为 HSE (SAFETY)，与劳保面板共用缓存）">👥 领料人维护${ostDeptPersonStore.list().length ? ` (${ostDeptPersonStore.list().length})` : ''}</button>
          <span id="o-stock-pill" class="pill ${state.stockMap.size ? 'pill-green' : 'pill-orange'}" style="display:inline-flex;align-items:center;gap:5px;${state.stockMap.size ? 'cursor:pointer;' : ''}" title="${state.stockMap.size ? '点击直接打开 OST 现存量查询窗口' : ''}">
            ${state.stockMap.size ? `现存量：${state.stockCount} 条 / ${state.stockMap.size} 编码 <button id="o-clr-stock" type="button" title="清空现存量" style="border:none;background:none;color:inherit;cursor:pointer;font-weight:700;padding:0 2px;font-size:13px;">×</button>` : '未导入现存量'}
          </span>
          ${restock ? `
            <button type="button" class="btn" id="o-restock-pill" style="background:linear-gradient(135deg,#fef3c7,#dbeafe);color:#1e3a8a;border:1.5px solid #2563eb;font-weight:800;" title="点击打开 P9 现存量补单提示清单（可一键复制/导出）">
              💡 P9补单提示 <b>${restock.count}</b> 项
            </button>
          ` : ''}
        </div>
      </div>

      ${state.subTab === 'daily' ? `
        <div class="panel">
          <div class="panel-title">
            <span>📅 每日筛选</span>
            <span class="pill pill-blue" style="display:inline-flex;align-items:center;gap:5px;">
              ${state.dailyFileName ? `${U.escHtml(state.dailyFileName)} <button id="o-clr-daily" type="button" title="清空已导入申报单" style="border:none;background:none;color:#1d4ed8;cursor:pointer;font-weight:700;padding:0 2px;font-size:13px;">×</button>` : '待导入申报单'}
            </span>
          </div>
          <div class="toolbar">
            <button class="btn btn-primary" id="o-up-daily" title="导入 OST 领料申报单">📂 导入申报单</button>
            <input type="file" id="o-in-daily" accept=".xls,.xlsx,.csv" class="hidden-input" />
            <button class="btn" id="o-shot-daily" style="background:#eff6ff;color:#1d4ed8;border-color:#93c5fd;" title="粘贴/拖入物资截图自动识别编码、数量、备注、部门，弹窗补填缺失项并自动生成">📷 截图识单</button>
            ${state.dailySheetNames.length > 1 ? `
              <select id="o-daily-sheet" title="切换工作表">
                ${state.dailySheetNames.map(sn => `<option value="${U.escHtml(sn)}" ${sn === state.dailyActiveSheet ? 'selected' : ''}>${U.escHtml(sn)}</option>`).join('')}
              </select>
            ` : ''}
            <select id="o-daily-date">
              <option value="">全部日期 (${state.dailyRawRows.length})</option>
              ${state.dailyAvailDates.map(d => `<option value="${d}" ${d === state.dailyTargetDate ? 'selected' : ''}>${d}</option>`).join('')}
            </select>
            <span style="flex:1"></span>
            <button class="btn btn-success" id="o-daily-copy" ${!state.dailyFilteredRows.length ? 'disabled' : ''} title="复制筛选结果到剪贴板">📋 复制</button>
            <button class="btn" id="o-daily-exp" ${!state.dailyFilteredRows.length ? 'disabled' : ''} title="导出筛选结果 (.xlsx)">💾 导出</button>
            <button class="btn" id="o-tools-btn" title="防重开关与防重底库管理">⚙️ 更多</button>
          </div>
          <div id="o-tools-vault" style="display:none;">
            <button class="btn" id="o-daily-dedup-toggle" style="${state.dailyDedupEnabled ? 'background:#0f766e;color:#fff;border-color:#0f766e;' : 'background:#f1f5f9;color:#475569;border-color:#cbd5e1;'}" title="开启后复制/导出过的数据会自动记入防重库，当天二次导入仅输出新增行">
              🛡️ 防重：${state.dailyDedupEnabled ? '已开启' : '已关闭'}${state.dailySkippedCount ? ` (已滤${state.dailySkippedCount})` : ''}
            </button>
            <button class="btn" id="o-daily-dedup-clear" ${!Object.keys(state.dailySeenCounts || {}).length ? 'disabled' : ''} title="重置 OST 防重记录">🧹 重置防重</button>
          </div>
          <div id="o-daily-table"></div>
        </div>
      ` : (state.subTab === 'ledger' ? `
        <div id="o-ledger-root"></div>
      ` : `
        <div class="panel">
          <div class="panel-title">
            <span>🔍 OST P9 核对</span>
            <span class="pill pill-blue" style="display:inline-flex;align-items:center;gap:5px;">
              ${state.p9FileName ? `${U.escHtml(state.p9FileName)} <button id="o-clr-p9" type="button" title="清空 P9 清单" style="border:none;background:none;color:#1d4ed8;cursor:pointer;font-weight:700;padding:0 2px;font-size:13px;">×</button>` : '待导入清单'}
            </span>
          </div>
          <div class="kpi-grid">
            <div class="kpi-card blue"><div class="kpi-label">现存量</div><div class="kpi-val">${state.stockCount}</div></div>
            <div class="kpi-card green"><div class="kpi-label">在账</div><div class="kpi-val">${st.hasAcc}</div></div>
            <div class="kpi-card ${st.manual ? 'red' : 'green'}"><div class="kpi-label">未入库开手工单</div><div class="kpi-val">${st.manual}</div></div>
            ${st.partialBox ? `<div class="kpi-card orange"><div class="kpi-label">部分出库(混合箱)</div><div class="kpi-val">${st.partialBox}</div></div>` : ''}
            <div class="kpi-card orange"><div class="kpi-label">无编码</div><div class="kpi-val">${st.skipped}</div></div>
          </div>

          ${restock ? `
            <div id="o-p9-restock-banner" style="margin-bottom:12px;padding:10px 14px;border-radius:10px;border:1px solid #5eead4;background:#f0fdfa;font-size:12.5px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
              <div style="font-weight:700;color:#0f766e;">
                💡 可补系统单 <b>${restock.count}</b> 项（${restock.docCount} 单 · 全额 ${restock.fullCount} / 部分 ${restock.partialCount}）
              </div>
              <div style="display:flex;gap:8px;flex-wrap:wrap;">
                <button type="button" class="btn-sm" id="o-p9-restock-open" style="background:#0f766e;color:#fff;border-color:#0f766e;font-weight:700;">查看明细</button>
                <button type="button" class="btn-sm" id="o-p9-restock-copy" style="background:#fff;color:#0f766e;border-color:#5eead4;font-weight:700;">复制清单</button>
                <button type="button" class="btn-sm" id="o-p9-restock-ledger" style="background:#fff;color:#1e40af;border-color:#93c5fd;font-weight:700;">去总账</button>
              </div>
            </div>
          ` : ''}

          ${(() => {
            if (!state.p9BackfillRows.length) return '';
            const ls = state.p9LedgerStatus;
            const meta = state.p9DocMeta || {};
            const sysCnt = ls ? ls.sysCnt : (state.p9InStockRows || []).length;
            const manualCnt = ls ? ls.manualCnt : Math.max(0, (state.p9LedgerItems || []).length - sysCnt);
            const pendingCnt = ls ? ls.pendingCkCnt : sysCnt;
            const filledCnt = ls ? ls.filledCkCnt : 0;
            const curCks = (ls && ls.ckNos && ls.ckNos.length) ? ls.ckNos.join('、') : '';
            const curDate = (ls && ls.reqDate) || meta.reqDate || U.localTodayStr();
            const curReq = (meta.requester && meta.requester !== '未填') ? meta.requester : '';
            const needsCk = sysCnt > 0 && pendingCnt > 0;
            const cardBorder = needsCk ? '#3b82f6' : (sysCnt > 0 ? '#22c55e' : '#f59e0b');
            const cardBg = needsCk ? '#eff6ff' : (sysCnt > 0 ? '#f0fdf4' : '#fffbeb');
            return `<div id="o-p9-ck-bar" style="margin-bottom:12px;padding:12px 14px;border-radius:10px;border:1px solid ${cardBorder};background:${cardBg};font-size:12.5px;">
              <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;margin-bottom:${sysCnt > 0 ? '10px' : '0'};">
                <div style="font-weight:700;color:${needsCk ? '#1e3a8a' : (sysCnt > 0 ? '#166534' : '#92400e')};">
                  ${needsCk
                    ? `📝 待填 CK 单号：<b>${pendingCnt}</b> / ${sysCnt} 项${curCks ? `（已填 ${U.escHtml(curCks)}）` : ''}`
                    : (sysCnt > 0
                      ? `🟢 已同步总账：系统单 <b>${filledCnt}</b> 项（<span style="font-family:monospace;">${U.escHtml(curCks)}</span>）· 手工单 <b>${manualCnt}</b> 项`
                      : `🟠 全部 <b>${manualCnt}</b> 项无库存，已记入总账为手工单`)}
                </div>
                <button type="button" class="btn-sm" id="o-p9-jump-ledger" style="background:#fff;color:#1e40af;border-color:#93c5fd;font-weight:700;">📒 查看总账</button>
              </div>
              ${sysCnt > 0 ? `
                <div style="display:flex;gap:8px;flex-wrap:wrap;align-items:center;">
                  <input type="text" id="o-p9-live-ck" value="${U.escHtml(curCks)}" placeholder="填写 CK 单号（多单逗号隔开，回车保存）" style="flex:2;min-width:220px;height:34px;padding:0 10px;border:1.5px solid #2563eb;border-radius:8px;font-family:monospace;font-size:13px;background:#fff;" />
                  <input type="text" id="o-p9-live-date" value="${U.escHtml(curDate)}" placeholder="日期" style="width:120px;height:34px;padding:0 8px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;font-size:12px;" title="出库/领用日期" />
                  <input type="text" id="o-p9-live-req" value="${U.escHtml(curReq)}" placeholder="领料人(选填)" style="width:110px;height:34px;padding:0 8px;border:1px solid #cbd5e1;border-radius:8px;background:#fff;font-size:12px;" title="领料人" />
                  <button type="button" class="btn btn-primary" id="o-p9-live-ck-save" style="height:34px;font-weight:700;">✅ 保存单号</button>
                </div>
              ` : ''}
            </div>`;
          })()}

          ${(() => {
            const alerts = state.p9Alerts || [];
            if (!alerts.length) return '';
            const hasErr = alerts.some(a => a.level === 'error');
            return `<div id="o-p9-alerts-banner" style="margin-bottom:12px;padding:9px 14px;border-radius:10px;border:1px solid ${hasErr ? '#f87171' : '#fbbf24'};background:${hasErr ? '#fef2f2' : '#fffbeb'};font-size:12px;display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;">
              <b style="color:${hasErr ? '#991b1b' : '#92400e'};">⚠️ 核对提醒（${alerts.length} 项）：${U.escHtml(alerts.map(a => a.title).join('；'))}</b>
              <button type="button" class="btn-sm o-p9-alert-view" style="background:#fff;color:#991b1b;border-color:#fca5a5;">查看10列详单</button>
            </div>`;
          })()}

          <div class="toolbar">
            <button class="btn btn-primary" id="o-up-req" title="导入 P9 领料清单">📋 导入P9</button>
            <input type="file" id="o-in-req" accept=".xls,.xlsx" class="hidden-input" />
            <button class="btn ${state.p9ViewMode === 'backfill' ? 'btn-primary' : ''}" id="o-p9-v-backfill" title="原表回填视图">📄 原表</button>
            <button class="btn ${state.p9ViewMode === 'instock' ? 'btn-primary' : ''}" id="o-p9-v-instock" title="在账物资(2105)视图">✅ 在账 (${(state.p9InStockRows || []).length})</button>
            <button class="btn ${state.p9ViewMode === 'audit' ? 'btn-primary' : ''}" id="o-p9-v-audit" title="10列核对详单">🔍 10列详单</button>
            <span style="flex:1"></span>
            <button class="btn" id="o-p9-to-ledger" ${!state.p9BackfillRows.length ? 'disabled' : ''} style="background:#1e40af;color:#fff;border-color:#1e40af;font-weight:700;" title="打开弹窗核对或重新同步到永久总账">🔄 同步总账</button>
            <button class="btn" id="o-p9-copy-instock" ${!(state.p9InStockRows || []).length ? 'disabled' : ''} title="复制全部在账物资明细（末尾已固定追加 2105 列，无表头可直接贴进新表）">📋 复制在账</button>
            <button class="btn" id="o-p9-copy-col" ${!state.p9BackfillRows.length ? 'disabled' : ''} title="复制「是否在账」列">📋 复制状态</button>
            <button class="btn btn-success" id="o-exp" ${!state.p9BackfillRows.length && !state.auditRows.length ? 'disabled' : ''} title="导出 P9 核对三表 (.xlsx)">💾 导出</button>
          </div>
          <div id="o-p9-table"></div>
        </div>
      `)}
    `;

    lastMountedRoot = root;
    U.wireToolsTrigger(root, '#o-tools-btn', '#o-tools-vault', 'OST 每日筛选 · 工具箱', '防重开关与防重底库重置');
    root.querySelector('#ost-sub-daily').onclick = () => { state.subTab = 'daily'; persistState(); renderModule(root); };
    root.querySelector('#ost-sub-p9').onclick = () => { state.subTab = 'p9'; persistState(); renderModule(root); };
    root.querySelector('#ost-sub-ledger').onclick = () => { state.subTab = 'ledger'; persistState(); renderModule(root); };
    if (U.attachFlipTabs) {
      U.attachFlipTabs(root.querySelector('#ost-subtab-bar'), { storageKey: 'wb_ost_subtab_order_v1', activeId: state.subTab });
    }

    const updateLedgerBadgeText = (ls) => {
      const b = root.querySelector('#ost-sub-ledger');
      if (!b || !ls) return;
      b.textContent = ls.docCount > 0 ? `📒 总账 (${ls.docCount})` : '📒 总账';
    };
    if (window.OstLedgerV41 && typeof window.OstLedgerV41.getStats === 'function') {
      window.OstLedgerV41.getStats().then(updateLedgerBadgeText).catch(() => {});
    }
    // 异步拉取当前 P9 在永久总账中的最新状态（例如在总账里刚改了单号或补了单，切回 P9 即时同步显示）
    if (state.subTab === 'p9' && state.p9FileName && window.OstLedgerV41 && typeof window.OstLedgerV41.getDocStatus === 'function') {
      const meta = state.p9DocMeta || {};
      window.OstLedgerV41.getDocStatus(meta.sourceFile || state.p9FileName, meta.sheetName || state.p9SheetName, meta.reqNo || '').then(stDoc => {
        if (!stDoc) return;
        const prevKey = JSON.stringify(state.p9LedgerStatus || null);
        const nextKey = JSON.stringify(stDoc.synced ? stDoc : null);
        if (prevKey !== nextKey) {
          state.p9LedgerStatus = stDoc.synced ? stDoc : null;
          if (root.isConnected && state.subTab === 'p9') renderModule(root);
        }
      }).catch(() => {});
    }

    const btnSearchStock = root.querySelector('#o-search-stock');
    if (btnSearchStock) btnSearchStock.onclick = () => openOstStockModal();
    const btnDeptPersons = root.querySelector('#o-dept-persons');
    if (btnDeptPersons) btnDeptPersons.onclick = () => openOstDeptPersonModal(root);
    const btnRestockPill = root.querySelector('#o-restock-pill');
    if (btnRestockPill) btnRestockPill.onclick = () => openP9RestockModal(root);
    const btnP9RestockOpen = root.querySelector('#o-p9-restock-open');
    if (btnP9RestockOpen) btnP9RestockOpen.onclick = () => openP9RestockModal(root);
    const btnP9RestockCopy = root.querySelector('#o-p9-restock-copy');
    if (btnP9RestockCopy) btnP9RestockCopy.onclick = () => {
      if (window.OstLedgerV41 && typeof window.OstLedgerV41.copyRestockedTsv === 'function') {
        window.OstLedgerV41.copyRestockedTsv(state.p9RestockSummary && state.p9RestockSummary.items);
      }
    };
    const btnP9RestockLedger = root.querySelector('#o-p9-restock-ledger');
    if (btnP9RestockLedger) btnP9RestockLedger.onclick = () => {
      state.subTab = 'ledger';
      persistState();
      renderModule(root);
      if (window.OstLedgerV41 && typeof window.OstLedgerV41.focusRestocked === 'function') {
        setTimeout(() => window.OstLedgerV41.focusRestocked(root.querySelector('#o-ledger-root')), 60);
      }
    };
    const stockPill = root.querySelector('#o-stock-pill');
    if (stockPill && state.stockMap.size) {
      stockPill.onclick = e => {
        if (e.target && e.target.id === 'o-clr-stock') return;
        openOstStockModal();
      };
    }
    const btnClrStock = root.querySelector('#o-clr-stock');
    if (btnClrStock) btnClrStock.onclick = e => {
      e.stopPropagation();
      if (state.stockMap.size && WB.Trash) {
        WB.Trash.push({
          modId: 'mod_ost', modLabel: 'OST 每日/P9', company: 'OST',
          category: 'ost_stock',
          title: `清空 OST 现存量底表（${state.stockCount} 条 / ${state.stockMap.size} 编码）`,
          summary: `${state.stockMap.size} 个存货编码`,
          count: state.stockCount || state.stockMap.size,
          restoreAction: 'ost_stock',
          locateHint: { subTab: state.subTab },
          payload: { stockEntries: Array.from(state.stockMap.entries()), stockCount: state.stockCount }
        });
      }
      state.stockMap = new Map();
      window.__wbOstStockMap = state.stockMap;
      state.stockCount = 0;
      state.p9RestockSummary = null;
      persistState();
      if (window.OstLedgerV41 && typeof window.OstLedgerV41.refreshHealthWithStock === 'function') {
        window.OstLedgerV41.refreshHealthWithStock().catch(() => {});
      }
      renderModule(root);
      U.toast('🗑️ 已清空 OST 现存量底表', 'info');
    };
    const btnClrDaily = root.querySelector('#o-clr-daily');
    if (btnClrDaily) btnClrDaily.onclick = () => {
      if ((state.dailyRawRows.length || state.dailyFileName) && WB.Trash) {
        WB.Trash.push({
          modId: 'mod_ost', modLabel: 'OST 每日/P9', company: 'OST',
          category: 'ost_daily',
          title: `清空 OST 每日申报单：${state.dailyFileName || '申报单'}`,
          summary: `共 ${state.dailyRawRows.length} 行（日期：${state.dailyTargetDate || '全部'}）`,
          count: Math.max(1, state.dailyRawRows.length),
          restoreAction: 'ost_daily',
          locateHint: { subTab: 'daily' },
          payload: {
            dailySheets: state.dailySheets, dailySheetNames: state.dailySheetNames, dailyActiveSheet: state.dailyActiveSheet,
            dailyRawHeaders: state.dailyRawHeaders, dailyRawRows: state.dailyRawRows,
            dailyFilteredHeaders: state.dailyFilteredHeaders, dailyFilteredRows: state.dailyFilteredRows,
            dailyTargetDate: state.dailyTargetDate, dailyAvailDates: state.dailyAvailDates, dailyFileName: state.dailyFileName
          }
        });
      }
      state.dailySheets = {};
      state.dailySheetNames = [];
      state.dailyActiveSheet = '';
      state.dailyRawHeaders = [];
      state.dailyRawRows = [];
      state.dailyFilteredHeaders = [];
      state.dailyFilteredRows = [];
      state.dailyTargetDate = '';
      state.dailyAvailDates = [];
      state.dailyFileName = '';
      state.dailyPage = 1;
      persistState();
      renderModule(root);
      U.toast('🗑️ 已清空 OST 每日申报单', 'info');
    };
    const btnClrP9 = root.querySelector('#o-clr-p9');
    if (btnClrP9) btnClrP9.onclick = () => {
      if ((state.auditRows.length || state.p9FileName) && WB.Trash) {
        WB.Trash.push({
          modId: 'mod_ost', modLabel: 'OST 每日/P9', company: 'OST',
          category: 'ost_p9',
          title: `清空 OST P9 清单：${state.p9FileName || 'P9 核对表'}`,
          summary: `共 ${state.auditRows.length} 行核对结果`,
          count: Math.max(1, state.auditRows.length),
          restoreAction: 'ost_p9',
          locateHint: { subTab: 'p9' },
          payload: {
            p9FileName: state.p9FileName, p9SheetName: state.p9SheetName,
            p9BackfillHeaders: state.p9BackfillHeaders, p9BackfillRows: state.p9BackfillRows,
            p9InAccCol: state.p9InAccCol, p9Stats: state.p9Stats,
            auditRows: state.auditRows, p9InStockRows: state.p9InStockRows,
            p9CellPatches: state.p9CellPatches, p9DocMeta: state.p9DocMeta,
            p9LedgerItems: state.p9LedgerItems, p9Alerts: state.p9Alerts, p9LedgerStatus: state.p9LedgerStatus
          }
        });
      }
      lastP9File = null;
      p9RawXlsxBuffer = null;
      p9CellPatches = [];
      state.p9FileName = '';
      state.p9SheetName = '';
      state.p9BackfillHeaders = [];
      state.p9BackfillRows = [];
      state.p9InAccCol = -1;
      state.p9Stats = { total: 0, hasAcc: 0, manual: 0, skipped: 0 };
      state.auditRows = [];
      state.p9InStockRows = [];
      state.p9CellPatches = [];
      state.p9DocMeta = null;
      state.p9LedgerItems = [];
      state.p9Alerts = [];
      state.p9LedgerStatus = null;
      state.p9RawXlsxB64 = '';
      state.p9Page = 1;
      persistState();
      renderModule(root);
      U.toast('🗑️ 已清空 OST P9 清单', 'info');
    };

    const inStock = root.querySelector('#o-in-stock');
    root.querySelector('#o-up-stock').onclick = () => inStock.click();
    inStock.onchange = async e => {
      if (e.target.files[0]) {
        try { await loadStockFile(e.target.files[0]); renderModule(root); }
        catch (err) { U.toast('现存量导入失败：' + err.message, 'error'); }
      }
      e.target.value = '';
    };

    if (state.subTab === 'daily') {
      const btnShot = root.querySelector('#o-shot-daily');
      if (btnShot) btnShot.onclick = () => openOstShotModal([], root);
      const inDaily = root.querySelector('#o-in-daily');
      root.querySelector('#o-up-daily').onclick = () => inDaily.click();
      inDaily.onchange = async e => {
        if (e.target.files[0]) {
          try { await loadDailyFile(e.target.files[0]); renderModule(root); }
          catch (err) { U.toast('申报单导入失败：' + err.message, 'error'); }
        }
        e.target.value = '';
      };
      const selSheet = root.querySelector('#o-daily-sheet');
      if (selSheet) {
        selSheet.onchange = e => {
          activateDailySheet(e.target.value);
          persistState();
          renderModule(root);
        };
      }
      root.querySelector('#o-daily-date').onchange = e => {
        state.dailyTargetDate = e.target.value;
        state.dailyPage = 1;
        rebuildDailyOutput();
        renderModule(root);
      };
      const btnDedupToggle = root.querySelector('#o-daily-dedup-toggle');
      if (btnDedupToggle) {
        btnDedupToggle.onclick = () => {
          state.dailyDedupEnabled = !state.dailyDedupEnabled;
          rebuildDailyOutput();
          persistState();
          renderModule(root);
          U.toast(state.dailyDedupEnabled ? '🛡️ 已开启 OST 自动防重（复制/导出后二次导入仅出新增）' : '已关闭 OST 自动防重', 'info');
        };
      }
      const btnDedupClr = root.querySelector('#o-daily-dedup-clear');
      if (btnDedupClr) {
        btnDedupClr.onclick = () => {
          state.dailySeenCounts = {};
          state.dailySkippedCount = 0;
          rebuildDailyOutput();
          persistState();
          renderModule(root);
          U.toast('🧹 已重置 OST 防重记录，已恢复全量显示', 'success');
        };
      }
      root.querySelector('#o-daily-copy').onclick = async () => {
        const ok = await U.copyAsTSV(state.dailyFilteredHeaders, state.dailyFilteredRows, false);
        if (ok && state.dailyDedupEnabled) commitOstDailySeen(state.dailyFilteredRows);
        U.toast(`已复制 ${state.dailyFilteredRows.length} 行 OST 每日筛选数据${state.dailyDedupEnabled ? '（已自动记入防重库）' : ''}`, 'success');
      };
      root.querySelector('#o-daily-exp').onclick = () => {
        const iCode = state.dailyFilteredHeaders.indexOf('物资编码');
        const iLoc = state.dailyFilteredHeaders.indexOf('货位编码');
        const iProjCat = state.dailyFilteredHeaders.indexOf('项目大类');
        const tag = state.dailyTargetDate || '全量';
        U.exportWorkbook([{
          name: 'OST每日物资输出',
          headers: state.dailyFilteredHeaders,
          rows: state.dailyFilteredRows,
          textCols: [iCode, iLoc, iProjCat].filter(i => i >= 0)
        }], `OST每日物资输出_${tag}.xlsx`);
        if (state.dailyDedupEnabled) commitOstDailySeen(state.dailyFilteredRows);
        U.toast(`已导出 OST每日物资输出_${tag}.xlsx${state.dailyDedupEnabled ? '（已自动记入防重库）' : ''}`, 'success');
      };
      if (state.dailyFilteredHeaders.length) {
        const iLoc = state.dailyFilteredHeaders.indexOf('货位编码');
        const iLocName = state.dailyFilteredHeaders.indexOf('货位名称');
        U.renderPagedTable(root.querySelector('#o-daily-table'), {
          headers: state.dailyFilteredHeaders,
          rows: state.dailyFilteredRows,
          page: state.dailyPage,
          pageSize: 100,
          rowClassFn: r => (/P3|P7|P9|110105|110110|2105/i.test(`${r[iLoc] || ''} ${r[iLocName] || ''}`) ? 'row-warn' : ''),
          onPageChange: pg => { state.dailyPage = pg; renderModule(root); }
        });
      } else {
        root.querySelector('#o-daily-table').innerHTML = `<div class="empty-cell">请导入 OST 申报单（自动追加子项号/用途编码/货位编码，综合仓置顶、P3/P7/P9 沉底）</div>`;
      }
    } else if (state.subTab === 'ledger') {
      const ledgerRoot = root.querySelector('#o-ledger-root');
      if (ledgerRoot && window.OstLedgerV41) {
        window.OstLedgerV41.mount(ledgerRoot);
      }
    } else {
      const inReq = root.querySelector('#o-in-req');
      root.querySelector('#o-up-req').onclick = () => inReq.click();
      inReq.onchange = async e => {
        if (e.target.files[0]) {
          try { await auditRequisitionFile(e.target.files[0]); renderModule(root); }
          catch (err) { U.toast('P9 领料单核对失败：' + err.message, 'error'); }
        }
        e.target.value = '';
      };
      root.querySelector('#o-p9-v-backfill').onclick = () => { state.p9ViewMode = 'backfill'; state.p9Page = 1; renderModule(root); };
      root.querySelector('#o-p9-v-instock').onclick = () => { state.p9ViewMode = 'instock'; state.p9Page = 1; renderModule(root); };
      root.querySelector('#o-p9-v-audit').onclick = () => { state.p9ViewMode = 'audit'; state.p9Page = 1; renderModule(root); };

      const btnJumpLedger = root.querySelector('#o-p9-jump-ledger');
      if (btnJumpLedger) {
        btnJumpLedger.onclick = () => {
          state.subTab = 'ledger';
          persistState();
          if (window.OstLedgerV41 && typeof window.OstLedgerV41.focusDoc === 'function') {
            window.OstLedgerV41.focusDoc(state.p9FileName || '');
          }
          renderModule(root);
        };
      }
      root.querySelectorAll('.o-p9-alert-view').forEach(btn => {
        btn.onclick = () => { state.p9ViewMode = 'audit'; state.p9Page = 1; renderModule(root); };
      });
      const ckInLive = root.querySelector('#o-p9-live-ck');
      const btnCkSaveLive = root.querySelector('#o-p9-live-ck-save');
      const commitLiveCk = async () => {
        if (!window.OstLedgerV41 || typeof window.OstLedgerV41.updateDocCkRealtime !== 'function') {
          return U.toast('总账模块尚未加载完成', 'warn');
        }
        const payload = buildP9LedgerPayload();
        if (!payload || !payload.items.length) return U.toast('当前 P9 清单无有效明细', 'warn');
        const ckVal = ckInLive ? ckInLive.value : '';
        const dtVal = (root.querySelector('#o-p9-live-date') && root.querySelector('#o-p9-live-date').value) || '';
        const reqVal = (root.querySelector('#o-p9-live-req') && root.querySelector('#o-p9-live-req').value) || '';
        if (state.p9DocMeta) {
          if (dtVal.trim()) state.p9DocMeta.reqDate = dtVal.trim();
          if (reqVal.trim()) state.p9DocMeta.requester = reqVal.trim();
        }
        const res = await window.OstLedgerV41.updateDocCkRealtime(payload, ckVal, dtVal, reqVal);
        if (!res || !res.ok) {
          return U.toast(`⚠️ ${(res && res.error) || '保存单号失败'}`, 'error');
        }
        state.p9LedgerStatus = res.status;
        if (dtVal.trim()) {
          state.p9Alerts = (state.p9Alerts || []).filter(a => a.code !== 'NO_DATE');
        }
        persistState();
        renderModule(root);
        if (res.ckList && res.ckList.length) {
          const dtHint = res.effectiveDate ? `（按出库单日期归入【${res.effectiveDate}】）` : '';
          U.toast(`✅ 已填入单号 ${res.ckList.join('、')}${dtHint}，永久总账已实时更新（${res.updatedRows} 行系统出库单）`, 'success');
        } else {
          U.toast(`ℹ️ 已清空本单 CK 单号，永久总账已同步恢复为「待填单号」`, 'info');
        }
      };
      if (btnCkSaveLive) btnCkSaveLive.onclick = commitLiveCk;
      if (ckInLive) {
        ckInLive.addEventListener('keydown', e => {
          if (e.key === 'Enter') { e.preventDefault(); commitLiveCk(); }
        });
        ckInLive.addEventListener('change', () => {
          if (ckInLive.value.trim()) commitLiveCk();
        });
      }

      const btnToLedger = root.querySelector('#o-p9-to-ledger');
      if (btnToLedger) {
        btnToLedger.onclick = () => {
          if (!window.OstLedgerV41) return U.toast('总账模块尚未加载完成', 'warn');
          const payload = buildP9LedgerPayload();
          if (!payload || !payload.items.length) return U.toast('当前 P9 清单无可记入的箱件清单明细', 'warn');
          window.OstLedgerV41.openP9SaveModal(payload, () => {
            renderModule(root);
          });
        };
      }
      root.querySelector('#o-p9-copy-instock').onclick = async () => {
        const rows = state.p9InStockRows || [];
        if (!rows.length) return;
        const tsv = rows.map(r => r.map(v => String(v ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
        await U.copyText(tsv);
        U.toast(`✅ 已复制 ${rows.length} 条在账物资明细（末尾固定列 2105，直接粘贴到新表即可）`, 'success');
      };
      root.querySelector('#o-p9-copy-col').onclick = async () => {
        const colIdx = state.p9InAccCol;
        if (colIdx < 0 || !state.p9BackfillRows.length) return;
        const lines = state.p9BackfillRows.map(r => String(r[colIdx] ?? '').replace(/[\t\r\n]+/g, ' '));
        await U.copyText(lines.join('\n'));
        U.toast(`已复制「是否在账」列（共 ${lines.length} 行，1:1 对齐原表行序，可直接粘贴回原表格）`, 'success');
      };
      root.querySelector('#o-exp').onclick = async () => {
        // 100% 原文件无损回写：直接在上传的原 .xlsx 上按 ExcelJS 精确坐标执行两遍回填（编码行 + 上半区整箱按箱件号联动），并追加「现存量核对」与「在账物资(末尾列2105)」工作表！
        const rawBuf = p9RawXlsxBuffer || (state.p9RawXlsxB64 ? base64ToArrayBuffer(state.p9RawXlsxB64) : null);
        const patches = (p9CellPatches && p9CellPatches.length) ? p9CellPatches : (state.p9CellPatches || []);
        let inStockList = (state.p9InStockRows && state.p9InStockRows.length) ? state.p9InStockRows : [];
        if (rawBuf && window.ExcelJS) {
          try {
            const ejWb = new window.ExcelJS.Workbook();
            await ejWb.xlsx.load(rawBuf.slice(0));
            const ws = ejWb.getWorksheet(state.p9SheetName) || ejWb.getWorksheet('横版') || ejWb.worksheets[0];
            if (ws) {
              const cellStr = c => {
                if (!c) return '';
                const v = c.value;
                if (v === null || v === undefined) return '';
                if (typeof v === 'object') {
                  if (Array.isArray(v.richText)) return v.richText.map(x => x.text || '').join('').trim();
                  if (v.result !== undefined) return String(v.result).trim();
                  if (v.text !== undefined) return String(v.text).trim();
                  return '';
                }
                return String(v).trim();
              };
              let codeCol = -1, nameCol = -1, inAccCol = -1, remCol = -1, hdrRowNo = -1, maxCol = 0;
              for (let r = 1; r <= Math.min(35, ws.rowCount); r++) {
                const row = ws.getRow(r);
                let cCode = -1, cName = -1, cInAcc = -1, cRem = -1, cLast = 0;
                for (let c = 1; c <= Math.min(20, ws.columnCount || 15); c++) {
                  const t = cellStr(row.getCell(c));
                  if (t) cLast = c;
                  if (/编码|kode/i.test(t) && !/货位|用途/.test(t)) cCode = c;
                  if (/名称|material/i.test(t)) cName = c;
                  if (/是否在账|在账|akun\s*apakah/i.test(t)) cInAcc = c;
                  if (/备注|komentar/i.test(t)) cRem = c;
                }
                if (cCode > 0 && cName > 0) {
                  codeCol = cCode; nameCol = cName; inAccCol = cInAcc; remCol = cRem; hdrRowNo = r; maxCol = cLast || Math.max(cRem, cInAcc, cCode, cName);
                  break;
                }
              }
              if (codeCol > 0 && inAccCol > 0 && state.stockMap.size > 0) {
                // 直接在 ExcelJS 原表上执行完整两遍核对（天然免疫 SheetJS/缓存行偏移，且无需重新上传旧缓存表）
                let detailStartRow = -1;
                let sawBoxBanner = false;
                for (let r = hdrRowNo + 1; r <= ws.rowCount; r++) {
                  const row = ws.getRow(r);
                  const firstCell = cellStr(row.getCell(1));
                  const nameCell = nameCol > 0 ? cellStr(row.getCell(nameCol)) : '';
                  let lineJoined = '';
                  for (let c = 1; c <= maxCol; c++) lineJoined += ' ' + cellStr(row.getCell(c));
                  lineJoined = lineJoined.trim();
                  if (/^箱件清单/.test(firstCell) || /^箱件清单/.test(nameCell) || /(?:^|\s)箱件清单(?:\s|$)/.test(lineJoined)) {
                    sawBoxBanner = true;
                  }
                  const isRepHdr = (lineJoined.includes('编码') && lineJoined.includes('名称')) || /^序号/i.test(firstCell);
                  if (isRepHdr && (sawBoxBanner || r >= hdrRowNo + 3)) {
                    detailStartRow = r + 1;
                    break;
                  }
                }
                if (detailStartRow < 0) {
                  for (let r = hdrRowNo + 1; r <= ws.rowCount; r++) {
                    const row = ws.getRow(r);
                    let lineJoined = '';
                    for (let c = 1; c <= maxCol; c++) lineJoined += ' ' + cellStr(row.getCell(c));
                    if (/^箱件清单/.test(lineJoined.trim())) { detailStartRow = r + 1; break; }
                  }
                }
                const boxStats = new Map();
                const pendingTopBoxes = [];
                const wsInStockRows = [];
                for (let r = hdrRowNo + 1; r <= ws.rowCount; r++) {
                  const row = ws.getRow(r);
                  const firstCell = cellStr(row.getCell(1));
                  const rawCodeTxt = cellStr(row.getCell(codeCol));
                  const codeNorm = rawCodeTxt && !/编码|kode/i.test(rawCodeTxt) ? U.formatCode(rawCodeTxt) : '';
                  const nameTxt = nameCol > 0 ? cellStr(row.getCell(nameCol)) : '';
                  const remTxt = remCol > 0 ? cellStr(row.getCell(remCol)) : '';
                  const boxKey = normBoxKey(remTxt);
                  const isDetailZone = detailStartRow > 0 && r >= detailStartRow;
                  let lineJoined = '';
                  for (let c = 1; c <= maxCol; c++) lineJoined += ' ' + cellStr(row.getCell(c));
                  lineJoined = lineJoined.trim();
                  const isRepHdr = (lineJoined.includes('编码') && lineJoined.includes('名称')) || /^序号/i.test(firstCell);
                  const isBanner = /^(箱件清单|附箱件清单|附清单|开单员|领料人|领料单位|仓管员|仓库主管|仓储主管|编号)/.test(firstCell) ||
                    /^(箱件清单|附箱件清单|附清单|开单员|领料人|领料单位|仓管员|仓库主管|仓储主管)/.test(nameTxt);
                  const isNonData = isRepHdr || isBanner || (!codeNorm && (
                    !nameTxt ||
                    /^(空白|合计|总计|小计|制单|审核|审批|主管|领料人)/.test(nameTxt) ||
                    /^(空白|合计|总计|小计|制单|审核|审批|主管|领料人)/.test(firstCell)
                  ));
                  if (isNonData) continue;
                  if (!codeNorm) {
                    if (isDetailZone && boxKey) {
                      if (!boxStats.has(boxKey)) boxStats.set(boxKey, { hasAcc: 0, manual: 0, noCode: 0 });
                      boxStats.get(boxKey).noCode++;
                    } else if (!isDetailZone && detailStartRow > 0 && boxKey) {
                      pendingTopBoxes.push({ r, boxKey });
                    }
                    continue;
                  }
                  const matches = state.stockMap.get(codeNorm) || [];
                  const val = matches.length > 0 ? '有' : '未入库开手工单';
                  row.getCell(inAccCol).value = val;
                  if (isDetailZone && boxKey) {
                    if (!boxStats.has(boxKey)) boxStats.set(boxKey, { hasAcc: 0, manual: 0, noCode: 0 });
                    if (matches.length > 0) boxStats.get(boxKey).hasAcc++;
                    else boxStats.get(boxKey).manual++;
                  }
                  if (matches.length > 0 && (detailStartRow < 0 || isDetailZone)) {
                    const rowArr = [];
                    for (let c = 1; c <= maxCol; c++) {
                      if (c === codeCol) rowArr.push(codeNorm);
                      else if (c === inAccCol) rowArr.push('有');
                      else rowArr.push(cellStr(row.getCell(c)));
                    }
                    rowArr.push('2105');
                    wsInStockRows.push(rowArr);
                  }
                }
                for (const item of pendingTopBoxes) {
                  const st = boxStats.get(item.boxKey);
                  if (!st || (st.hasAcc === 0 && st.manual === 0)) continue;
                  if (st.hasAcc > 0 && st.manual === 0 && st.noCode === 0) {
                    ws.getCell(item.r, inAccCol).value = '有';
                  } else if (st.manual > 0 && st.hasAcc === 0 && st.noCode === 0) {
                    ws.getCell(item.r, inAccCol).value = '未入库开手工单';
                  } else {
                    const mc = ws.getCell(item.r, inAccCol);
                    mc.value = '部分出库';
                    mc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEDD5' } };
                  }
                }
                if (!inStockList.length && wsInStockRows.length) {
                  inStockList = wsInStockRows;
                  state.p9InStockRows = wsInStockRows;
                }
              } else if (patches.length) {
                for (const pt of patches) {
                  const pc = ws.getCell(pt.r, pt.c);
                  pc.value = pt.val;
                  if (pt.val === '部分出库') {
                    pc.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEDD5' } };
                  }
                }
              }
            }
            const thinB = {
              top: { style: 'thin', color: { argb: 'FF000000' } },
              bottom: { style: 'thin', color: { argb: 'FF000000' } },
              left: { style: 'thin', color: { argb: 'FF000000' } },
              right: { style: 'thin', color: { argb: 'FF000000' } }
            };
            if (state.auditRows.length) {
              const oldAudit = ejWb.getWorksheet('现存量核对');
              if (oldAudit) ejWb.removeWorksheet(oldAudit.id);
              const aws = ejWb.addWorksheet('现存量核对');
              aws.columns = [8, 16, 22, 24, 8, 10, 12, 18, 32, 28].map(w => ({ width: w }));
              const hr = aws.addRow(AUDIT_HEADERS);
              hr.height = 22;
              hr.eachCell(c => {
                c.font = { name: '宋体', size: 11, bold: true };
                c.alignment = { horizontal: 'center', vertical: 'middle' };
                c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFE0E7FF' } };
                c.border = thinB;
              });
              state.auditRows.forEach(r => {
                const er = aws.addRow(r);
                er.height = 20;
                const isPartialRow = String(r[9] || '').includes('部分出库');
                er.eachCell((c, colNo) => {
                  c.font = { name: '宋体', size: 11, bold: isPartialRow && colNo === 10 };
                  c.alignment = { horizontal: colNo === 1 || colNo === 5 ? 'center' : 'left', vertical: 'middle', wrapText: false };
                  c.border = thinB;
                  if (colNo === 2) c.numFmt = '@';
                  if (isPartialRow && colNo === 10) {
                    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEDD5' } };
                  }
                });
              });
            }
            // 新建第 3 个工作表「在账物资」：直接放全部在账编码明细行，末尾固定追加一列 '2105'（1:1 匹配实操样表，无多余表头行）
            if (inStockList.length) {
              const oldIn = ejWb.getWorksheet('在账物资');
              if (oldIn) ejWb.removeWorksheet(oldIn.id);
              const iws = ejWb.addWorksheet('在账物资');
              const colCount = inStockList[0].length;
              const defaultWidths = [7, 16, 20, 48, 8, 8, 12, 8, 22, 10];
              iws.columns = Array.from({ length: colCount }, (_, ci) => ({ width: defaultWidths[ci] || 14 }));
              const codeColNo = state.p9BackfillHeaders.findIndex(x => /编码|kode/i.test(x) && !/货位|用途/.test(x)) + 1;
              inStockList.forEach(r => {
                const er = iws.addRow(r);
                er.height = 20;
                er.eachCell({ includeEmpty: true }, (c, colNo) => {
                  c.font = { name: '宋体', size: 10 };
                  c.alignment = { horizontal: 'left', vertical: 'middle', wrapText: false };
                  c.border = thinB;
                  if (colNo === codeColNo || colNo === colCount) c.numFmt = '@';
                });
              });
            }
            const outBuf = await ejWb.xlsx.writeBuffer();
            const blob = new Blob([outBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            const outName = state.p9FileName ? state.p9FileName.replace(/\.xlsx?$/i, '') + '_核对结果.xlsx' : 'OST_P9_箱件清单核对结果.xlsx';
            a.download = outName;
            document.body.appendChild(a);
            a.click();
            setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
            U.toast(`✅ 已原样导出三表：原表回填 + 现存量核对 + 在账物资(${inStockList.length}条，末尾列2105)`, 'success');
            return;
          } catch (err) {
            console.warn('[P9 in-place export fallback]', err);
          }
        }
        const sheets = [];
        const iCode = state.p9BackfillHeaders.findIndex(x => /编码|kode/i.test(x) && !/货位|用途/.test(x));
        if (state.p9BackfillHeaders.length && state.p9BackfillRows.length) {
          sheets.push({
            name: state.p9SheetName || '箱件清单',
            headers: state.p9BackfillHeaders,
            rows: state.p9BackfillRows,
            textCols: iCode >= 0 ? [iCode] : []
          });
        }
        sheets.push({
          name: '现存量核对',
          headers: AUDIT_HEADERS,
          rows: state.auditRows,
          textCols: [1],
          numCols: [5, 6]
        });
        if (inStockList.length) {
          sheets.push({
            name: '在账物资',
            headers: [...state.p9BackfillHeaders, '货位'],
            rows: inStockList,
            textCols: [iCode >= 0 ? iCode : 1, inStockList[0].length - 1]
          });
        }
        U.exportWorkbook(sheets, 'OST_P9_箱件清单核对结果.xlsx');
        U.toast(`已导出 OST_P9_箱件清单核对结果.xlsx（含原表回填 + 现存量核对 + 在账物资 ${inStockList.length} 条/列2105）`, 'success');
      };

      if (state.p9ViewMode === 'backfill' && state.p9BackfillHeaders.length) {
        const colIdx = state.p9InAccCol;
        U.renderPagedTable(root.querySelector('#o-p9-table'), {
          headers: state.p9BackfillHeaders,
          rows: state.p9BackfillRows,
          page: state.p9Page,
          pageSize: 100,
          rowClassFn: r => {
            const v = colIdx >= 0 ? (r[colIdx] || '') : '';
            if (v === '有') return 'row-ok';
            if (v === '部分出库') return 'row-warn';
            if (v === '未入库开手工单') return 'row-err';
            return '';
          },
          onPageChange: pg => { state.p9Page = pg; renderModule(root); }
        });
      } else if (state.p9ViewMode === 'instock') {
        const hdrs = state.p9BackfillHeaders.length ? [...state.p9BackfillHeaders, '货位(2105)'] : ['序号', '物资编码', '物资名称', '规格型号', '单位', '数量', '用途', '是否在账', '备注', '货位(2105)'];
        U.renderPagedTable(root.querySelector('#o-p9-table'), {
          headers: hdrs,
          rows: state.p9InStockRows || [],
          page: state.p9Page,
          pageSize: 100,
          rowClassFn: () => 'row-ok',
          onPageChange: pg => { state.p9Page = pg; renderModule(root); }
        });
      } else {
        U.renderPagedTable(root.querySelector('#o-p9-table'), {
          headers: AUDIT_HEADERS,
          rows: state.auditRows,
          page: state.p9Page,
          pageSize: 100,
          rowClassFn: r => r[9].startsWith('❌') ? 'row-err' : ((r[9].startsWith('🟠') || r[9].startsWith('⚠️') || String(r[9] || '').includes('部分出库')) ? 'row-warn' : (r[9].startsWith('✅') ? 'row-ok' : '')),
          onPageChange: pg => { state.p9Page = pg; renderModule(root); }
        });
      }
    }
  }

  WB.register({
    id: 'mod_ost',
    icon: '⚡',
    title: 'OST 每日筛选与P9',
    async mount(container) {
      this._root = container;
      renderModule(container);
      await hydrateState();
      await ostDeptPersonStore.load();
      await refreshP9RestockSummary();
      renderModule(container);
      if (!this._pasteBound) {
        this._pasteBound = true;
        document.addEventListener('paste', e => {
          if (WB.activeModId !== 'mod_ost' || state.subTab !== 'daily') return;
          if (document.getElementById('wb-shot-task-modal')) return;
          const imgs = WB.ScreenshotOcr && typeof WB.ScreenshotOcr.extractPureClipboardImages === 'function'
            ? WB.ScreenshotOcr.extractPureClipboardImages(e)
            : [];
          if (imgs.length) {
            e.preventDefault();
            openOstShotModal(imgs, this._root);
          }
        });
      }
    },
    async handleIncomingFiles(files) {
      const imgFiles = [];
      const docFiles = [];
      for (const f of files) {
        if ((f.type && f.type.startsWith('image/')) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name || '')) {
          imgFiles.push(f);
        } else {
          docFiles.push(f);
        }
      }
      if (imgFiles.length) {
        state.subTab = 'daily';
        if (this._root) renderModule(this._root);
        openOstShotModal(imgFiles, this._root);
      }
      if (state.subTab === 'ledger' && docFiles.length && window.OstLedgerV41) {
        const stockDocs = docFiles.filter(f => /现存量/i.test(f.name || ''));
        const ledgerDocs = docFiles.filter(f => !/现存量/i.test(f.name || ''));
        for (const sf of stockDocs) await loadStockFile(sf);
        if (ledgerDocs.length) {
          window.OstLedgerV41.addDroppedFiles(ledgerDocs, this._root && this._root.querySelector('#o-ledger-root'));
        }
        if (stockDocs.length && this._root) renderModule(this._root);
        return;
      }
      for (const f of docFiles) {
        let kind = '';
        if (/现存量/i.test(f.name)) kind = 'stock';
        else if (/P9|横版|箱件/i.test(f.name)) kind = 'p9';
        if (!kind) {
          try {
            const p = await U.readSpreadsheet(f);
            const names = p.sheetNames || [];
            const hdr = (p.sheets[names[0]] || []).slice(0, 10).flat().map(v => U.cleanStr(v)).join(' ');
            const isExplicitP9 = names.some(n => /横版|P9|箱件/i.test(n))
              || /是否在账|akun\s*apakah|Borrow\s*List|箱件清单/i.test(hdr);
            if (hdr.includes('现存量') || hdr.includes('可用量') || (hdr.includes('结存') && hdr.includes('仓库'))) {
              kind = 'stock';
            } else if (isExplicitP9) {
              kind = 'p9';
            } else {
              // 尊重用户当前所在子页签：在「OST 每日物资筛选」页拖入普通申报单/物资清单绝不误跳 P9；在 P9 页则默认按 P9 核对
              kind = state.subTab === 'p9' ? 'p9' : 'daily';
            }
          } catch (_) {
            kind = state.subTab === 'p9' ? 'p9' : 'daily';
          }
        }
        if (kind === 'stock') await loadStockFile(f);
        else if (kind === 'p9') { state.subTab = 'p9'; await auditRequisitionFile(f); }
        else { state.subTab = 'daily'; await loadDailyFile(f); }
      }
      if (docFiles.length && this._root) renderModule(this._root);
    }
  });

  if (typeof window !== 'undefined' && typeof window.addEventListener === 'function' && !window.__wbOstLedgerBadgeBound) {
    window.__wbOstLedgerBadgeBound = true;
    window.addEventListener('wb-ost-ledger-updated', e => {
      const ls = e && e.detail;
      if (!ls || !lastMountedRoot || !lastMountedRoot.isConnected) return;
      const b = lastMountedRoot.querySelector('#ost-sub-ledger');
      if (b) {
        b.textContent = ls.docCount > 0 ? `📒 总账 (${ls.docCount})` : '📒 总账';
      }
      const prevCnt = (state.p9RestockSummary && state.p9RestockSummary.count) || 0;
      const nextCnt = Number(ls.restockedRows) || 0;
      if (prevCnt !== nextCnt) {
        refreshP9RestockSummary().then(() => {
          if (lastMountedRoot && lastMountedRoot.isConnected && state.subTab !== 'ledger') {
            renderModule(lastMountedRoot);
          }
        }).catch(() => {});
      }
    });
    window.addEventListener('wb-ost-persons-updated', e => {
      if (!lastMountedRoot || !lastMountedRoot.isConnected) return;
      const btn = lastMountedRoot.querySelector('#o-dept-persons');
      if (btn) {
        const cnt = (e && e.detail && Number(e.detail.count)) || ostDeptPersonStore.list().length;
        btn.textContent = cnt ? `👥 领料人维护 (${cnt})` : '👥 领料人维护';
      }
    });
  }
  if (WB.Trash) {
    WB.Trash.registerRestorer('mod_ost', async (item, opts = {}) => {
      await hydrateState();
      const act = item.restoreAction;
      const p = item.payload || {};
      const hint = item.locateHint || {};
      if (act === 'ost_stock' && Array.isArray(p.stockEntries)) {
        state.stockMap = new Map(p.stockEntries);
        window.__wbOstStockMap = state.stockMap;
        state.stockCount = Number(p.stockCount) || state.stockMap.size;
      } else if (act === 'ost_daily') {
        Object.assign(state, {
          dailySheets: p.dailySheets || {},
          dailySheetNames: Array.isArray(p.dailySheetNames) ? p.dailySheetNames : [],
          dailyActiveSheet: p.dailyActiveSheet || '',
          dailyRawHeaders: Array.isArray(p.dailyRawHeaders) ? p.dailyRawHeaders : [],
          dailyRawRows: Array.isArray(p.dailyRawRows) ? p.dailyRawRows : [],
          dailyFilteredHeaders: Array.isArray(p.dailyFilteredHeaders) ? p.dailyFilteredHeaders : [],
          dailyFilteredRows: Array.isArray(p.dailyFilteredRows) ? p.dailyFilteredRows : [],
          dailyTargetDate: p.dailyTargetDate || '',
          dailyAvailDates: Array.isArray(p.dailyAvailDates) ? p.dailyAvailDates : [],
          dailyFileName: p.dailyFileName || '',
          dailyPage: 1
        });
      } else if (act === 'ost_p9') {
        Object.assign(state, {
          p9FileName: p.p9FileName || '',
          p9SheetName: p.p9SheetName || '',
          p9BackfillHeaders: Array.isArray(p.p9BackfillHeaders) ? p.p9BackfillHeaders : [],
          p9BackfillRows: Array.isArray(p.p9BackfillRows) ? p.p9BackfillRows : [],
          p9InAccCol: Number.isFinite(p.p9InAccCol) ? p.p9InAccCol : -1,
          p9Stats: p.p9Stats || { total: 0, hasAcc: 0, manual: 0, skipped: 0 },
          auditRows: Array.isArray(p.auditRows) ? p.auditRows : [],
          p9InStockRows: Array.isArray(p.p9InStockRows) ? p.p9InStockRows : [],
          p9CellPatches: Array.isArray(p.p9CellPatches) ? p.p9CellPatches : [],
          p9DocMeta: p.p9DocMeta || null,
          p9LedgerItems: Array.isArray(p.p9LedgerItems) ? p.p9LedgerItems : [],
          p9Alerts: Array.isArray(p.p9Alerts) ? p.p9Alerts : [],
          p9LedgerStatus: p.p9LedgerStatus || null,
          p9Page: 1
        });
      } else {
        return { ok: false, msg: '未知 OST 恢复类型' };
      }
      if (opts.jump && hint.subTab) state.subTab = hint.subTab;
      persistState();
      if (lastMountedRoot && lastMountedRoot.isConnected) renderModule(lastMountedRoot);
      return { ok: true, msg: item.title };
    });
  }
})();
