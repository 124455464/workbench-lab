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
    mask.style.cssText = 'position:fixed;inset:0;z-index:9999;background:rgba(15,23,42,.60);display:flex;align-items:center;justify-content:center;padding:16px;';

    const presetOpts = OST_DEPT_PRESETS.map(d =>
      `<option value="${U.escHtml(d.std)}">${U.escHtml(d.std)}${d.prefix ? ` (${U.escHtml(d.prefix)})` : ' (无前缀)'}</option>`
    ).join('') + `<option value="__CUSTOM__">+ 自定义新车间...</option>`;

    mask.innerHTML = `
      <div style="background:#fff;border-radius:14px;width:min(760px,96vw);max-height:88vh;display:flex;flex-direction:column;overflow:hidden;box-shadow:0 24px 60px rgba(15,23,42,.35);border:1px solid #cbd5e1;font-size:13px;">
        <div style="background:#1e293b;color:#fff;padding:12px 16px;display:flex;align-items:center;justify-content:space-between;gap:12px;">
          <div>
            <div style="font-size:15px;font-weight:800;">👥 OST 维护车间与领料人对应关系</div>
            
          </div>
          <button type="button" id="ost-dm-close" style="border:none;background:rgba(255,255,255,.14);color:#fff;border-radius:8px;padding:4px 10px;cursor:pointer;font-weight:700;">✕</button>
        </div>
        <div style="padding:14px 16px;overflow-y:auto;display:flex;flex-direction:column;gap:12px;">
          <div style="background:#eff6ff;border:1px solid #bfdbfe;border-radius:10px;padding:12px;display:flex;flex-direction:column;gap:10px;">
            <div style="font-weight:800;color:#1e3a8a;">➕ 新增 / 覆盖 OST 领料人映射</div>
            <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:8px;">
              <div>
                <label style="display:block;color:#475569;font-size:12px;margin-bottom:4px;">领料人姓名</label>
                <input type="text" id="ost-dm-person" value="${U.escHtml(prefillPerson)}" placeholder="如：张素根 / 吕志超（Andy Wijaya）" style="width:100%;height:34px;padding:0 10px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;box-sizing:border-box;" />
              </div>
              <div>
                <label style="display:block;color:#475569;font-size:12px;margin-bottom:4px;">归属车间</label>
                <select id="ost-dm-dept" style="width:100%;height:34px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;background:#fff;box-sizing:border-box;">${presetOpts}</select>
              </div>
              <div>
                <label style="display:block;color:#475569;font-size:12px;margin-bottom:4px;">英文前缀</label>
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
              <span style="font-weight:800;color:#334155;">📌 OST 领料人映射</span>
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
        tbody.innerHTML = `<tr><td colspan="5" style="text-align:center;padding:18px;color:#94a3b8;">暂无记录</td></tr>`;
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
    // OST P9 核对态（可编辑暂存草稿台 + 箱件分组 + 原表回填 + 10列现存量核对 + 在账物资2105）
    p9ViewMode: 'stage', // 'stage' | 'backfill' | 'audit' | 'instock'
    p9FileName: '',
    p9SheetName: '',
    p9BackfillHeaders: [],
    p9BackfillRows: [],
    p9InAccCol: -1,
    p9Stats: { total: 0, hasAcc: 0, manual: 0, partialManual: 0, accessory: 0, skipped: 0 },
    auditRows: [],
    p9InStockRows: [],
    p9CellPatches: [],
    p9DocMeta: null,
    p9LedgerItems: [],
    p9DraftRows: [],
    p9BoxHeaders: [],
    p9Dirty: false,
    p9Filter: 'ALL',
    p9Search: '',
    p9Selected: [],
    p9CollapsedBoxes: {},
    p9ShowBoxHeaders: true,
    p9Alerts: [],
    p9LedgerStatus: null,
    p9RestockSummary: null,
    p9Page: 1,
    p9RawXlsxB64: ''
  };
  let lastP9File = null;
  let lastMountedRoot = null;

  const P9_STATUS_META = {
    sys:            { label: '系统单',               bg: '#dcfce7', fg: '#166534', bd: '#86efac' },
    pending_ck:     { label: '待填CK',               bg: '#e0f2fe', fg: '#0369a1', bd: '#7dd3fc' },
    partial_manual: { label: '入库部分出库开手工单', bg: '#ffedd5', fg: '#9a3412', bd: '#fdba74' },
    manual:         { label: '未入库开手工单',       bg: '#fee2e2', fg: '#991b1b', bd: '#fca5a5' },
    accessory:      { label: '配件',                 bg: '#f3e8ff', fg: '#6b21a8', bd: '#d8b4fe' },
    ignore:         { label: '忽略',                 bg: '#f1f5f9', fg: '#475569', bd: '#cbd5e1' }
  };
  const P9_STATUS_ORDER = ['sys', 'pending_ck', 'partial_manual', 'manual', 'accessory', 'ignore'];

  function makeDraftUid() {
    return 'p9_' + Date.now().toString(36) + '_' + Math.random().toString(36).slice(2, 7);
  }

  function inferDraftStatusFromSheet(rawInAcc, codeRaw, hasStock) {
    const raw = U.cleanStr(rawInAcc || '');
    const up = raw.toUpperCase();
    if (/^CK\d+/i.test(up)) {
      const ck = up.split(/[,，、;\s/]+/).filter(Boolean)[0] || up;
      return { status: 'sys', ckNo: ck };
    }
    if (/配件/.test(raw)) return { status: 'accessory', ckNo: '' };
    if (/部分出库/.test(raw)) return { status: 'partial_manual', ckNo: '' };
    if (/未入库|手工单/.test(raw)) return { status: 'manual', ckNo: '' };
    if (raw === '有' || /^已入库/.test(raw)) return { status: 'pending_ck', ckNo: '' };
    if (codeRaw && hasStock) return { status: 'pending_ck', ckNo: '' };
    return { status: 'manual', ckNo: '' };
  }

  function draftStatusToExcelLabel(row) {
    if (!row) return '';
    if (row.status === 'sys') {
      const ck = U.cleanStr(row.ckNo || '').toUpperCase();
      return ck || '有';
    }
    if (row.status === 'pending_ck') return '有';
    if (row.status === 'partial_manual') return '入库部分出库开手工单';
    if (row.status === 'manual') return '未入库开手工单';
    if (row.status === 'accessory') return '配件';
    return '';
  }

  function computeRolledBoxStatus(boxRows) {
    const active = (boxRows || []).filter(r => r && r.status !== 'ignore');
    if (!active.length) return { status: 'ignore', label: '' };
    const nonAcc = active.filter(r => r.status !== 'accessory');
    if (!nonAcc.length) return { status: 'accessory', label: '配件' };
    const hasSys = nonAcc.some(r => r.status === 'sys' || r.status === 'pending_ck');
    const hasManual = nonAcc.some(r => r.status === 'manual');
    const hasPartial = nonAcc.some(r => r.status === 'partial_manual');
    if (hasPartial || (hasSys && hasManual)) {
      return { status: 'partial_manual', label: '入库部分出库开手工单' };
    }
    if (hasSys) {
      const cks = Array.from(new Set(nonAcc.map(r => U.cleanStr(r.ckNo || '').toUpperCase()).filter(Boolean)));
      if (cks.length === 1 && nonAcc.every(r => r.status === 'sys' && U.cleanStr(r.ckNo || '').toUpperCase() === cks[0])) {
        return { status: 'sys', label: cks[0] };
      }
      return { status: cks.length ? 'sys' : 'pending_ck', label: cks.length ? cks.join('、') : '有' };
    }
    return { status: 'manual', label: '未入库开手工单' };
  }

  function computeDraftStats(rows) {
    const st = { total: 0, sys: 0, pending_ck: 0, partial_manual: 0, manual: 0, accessory: 0, ignore: 0, noCode: 0, hasAcc: 0, partialBox: 0, skipped: 0 };
    const list = Array.isArray(rows) ? rows : [];
    st.total = list.length;
    for (const r of list) {
      if (!r) continue;
      if (st[r.status] !== undefined) st[r.status]++;
      if (!U.cleanStr(r.code) && r.status !== 'accessory' && r.status !== 'ignore') st.noCode++;
    }
    st.hasAcc = st.sys + st.pending_ck;
    st.skipped = st.noCode;
    return st;
  }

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
      p9DraftRows: state.p9DraftRows,
      p9BoxHeaders: state.p9BoxHeaders,
      p9Dirty: Boolean(state.p9Dirty),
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

  function ensureP9DraftFromLegacy() {
    if (Array.isArray(state.p9DraftRows) && state.p9DraftRows.length) return;
    if (Array.isArray(state.p9LedgerItems) && state.p9LedgerItems.length) {
      state.p9DraftRows = state.p9LedgerItems.map((it, idx) => {
        const code = U.formatCode(it.materialCode || '');
        const hasStock = Boolean(it.hasStockOnScreen || (code && state.stockMap.size > 0 && (state.stockMap.get(code) || []).length > 0));
        const inferred = it.itemKind === 'accessory' || it.statusTag === '配件'
          ? { status: 'accessory', ckNo: '' }
          : (it.statusTag === '入库部分出库开手工单'
            ? { status: 'partial_manual', ckNo: '' }
            : (Array.isArray(it.ckNos) && it.ckNos.length
              ? { status: 'sys', ckNo: it.ckNos[0] }
              : { status: hasStock && code ? 'pending_ck' : 'manual', ckNo: '' }));
        return {
          id: makeDraftUid(),
          seq: String(it.seq || idx + 1),
          code,
          name: U.cleanStr(it.materialName || ''),
          spec: U.cleanStr(it.spec || ''),
          unit: U.cleanStr(it.unit || ''),
          qty: Number(it.qty) || 0,
          purpose: U.cleanStr(it.purpose || ''),
          status: inferred.status,
          ckNo: inferred.ckNo,
          boxMark: U.cleanStr(it.boxMark || ''),
          boxKey: normBoxKey(it.boxMark || ''),
          totalStock: Number(it.totalStock) || 0,
          stockShortage: Number(it.stockShortage) || 0,
          hasStockOnScreen: hasStock,
          p9Locs: '',
          allLocs: '',
          origRowIdx: -1,
          origBackfillIdx: -1,
          origExcelRow: -1,
          edited: false
        };
      });
      rebuildP9DerivedViews();
    }
  }

  function rebuildP9DerivedViews() {
    const draft = Array.isArray(state.p9DraftRows) ? state.p9DraftRows : [];
    if (!draft.length) return;
    const hdrs = state.p9BackfillHeaders || [];
    const iCode = hdrs.findIndex(x => /编码|kode/i.test(x) && !/货位|用途/.test(x));
    const iName = hdrs.findIndex(x => /名称|material/i.test(x));
    const iSpec = hdrs.findIndex(x => /规格|spesifikasi/i.test(x));
    const iUnit = hdrs.findIndex(x => /单位|unit/i.test(x));
    const iQty = hdrs.findIndex(x => /数量|qty/i.test(x));
    const iPurpose = hdrs.findIndex(x => /用途|menggunakan/i.test(x));
    const iRem = hdrs.findIndex(x => /备注|komentar/i.test(x));
    const iInAcc = state.p9InAccCol;

    const byBox = new Map();
    const inStockRows = [];
    const ledgerItems = [];
    const auditOut = [];

    for (const d of draft) {
      if (d.boxKey) {
        if (!byBox.has(d.boxKey)) byBox.set(d.boxKey, []);
        byBox.get(d.boxKey).push(d);
      }
      const exLabel = draftStatusToExcelLabel(d);
      if (d.origBackfillIdx >= 0 && Array.isArray(state.p9BackfillRows[d.origBackfillIdx])) {
        const rr = state.p9BackfillRows[d.origBackfillIdx];
        if (iCode >= 0) rr[iCode] = d.code || '';
        if (iName >= 0) rr[iName] = d.name || '';
        if (iSpec >= 0) rr[iSpec] = d.spec || '';
        if (iUnit >= 0) rr[iUnit] = d.unit || '';
        if (iQty >= 0) rr[iQty] = d.qty;
        if (iPurpose >= 0) rr[iPurpose] = d.purpose || '';
        if (iInAcc >= 0) rr[iInAcc] = exLabel;
        if (iRem >= 0) rr[iRem] = d.boxMark || '';
      }
      if (d.status !== 'ignore') {
        const isAcc = d.status === 'accessory';
        const isSys = d.status === 'sys' || d.status === 'pending_ck';
        const cks = (d.status === 'sys' && U.cleanStr(d.ckNo))
          ? U.cleanStr(d.ckNo).toUpperCase().split(/[,，、;\s/]+/).filter(Boolean)
          : [];
        ledgerItems.push({
          seq: d.seq,
          materialCode: d.code || '',
          materialName: d.name || '',
          spec: d.spec || '',
          unit: d.unit || '',
          qty: Number(d.qty) || 0,
          purpose: d.purpose || '',
          boxMark: d.boxMark || '',
          itemKind: isAcc ? 'accessory' : '',
          statusTag: isAcc ? '配件' : (d.status === 'partial_manual' ? '入库部分出库开手工单' : ''),
          hasStockOnScreen: isSys,
          allocated: isAcc ? 0 : (isSys ? (Number(d.qty) || 0) : 0),
          ckNos: isAcc ? [] : cks,
          totalStock: Number(d.totalStock) || 0,
          stockShortage: isAcc ? 0 : (Number(d.stockShortage) || 0),
          customRemark: d.status === 'partial_manual' ? '入库部分出库开手工单' : '',
          manualOverride: Boolean(d.edited || isAcc || d.status === 'partial_manual' || cks.length > 0)
        });
      }
      if ((d.status === 'sys' || d.status === 'pending_ck') && hdrs.length) {
        const rowArr = (d.origBackfillIdx >= 0 && Array.isArray(state.p9BackfillRows[d.origBackfillIdx]))
          ? state.p9BackfillRows[d.origBackfillIdx].slice(0, hdrs.length)
          : new Array(hdrs.length).fill('');
        while (rowArr.length < hdrs.length) rowArr.push('');
        if (iCode >= 0) rowArr[iCode] = d.code || '';
        if (iName >= 0) rowArr[iName] = d.name || '';
        if (iSpec >= 0) rowArr[iSpec] = d.spec || '';
        if (iUnit >= 0) rowArr[iUnit] = d.unit || '';
        if (iQty >= 0) rowArr[iQty] = d.qty;
        if (iPurpose >= 0) rowArr[iPurpose] = d.purpose || '';
        if (iInAcc >= 0) rowArr[iInAcc] = exLabel || '有';
        if (iRem >= 0) rowArr[iRem] = d.boxMark || '';
        inStockRows.push([...rowArr, '2105']);
      }
      const stAudit = d.status === 'sys'
        ? `✅ ${d.ckNo || '系统单'}`
        : (d.status === 'pending_ck'
          ? (d.stockShortage > 1e-9 ? `⚠️ 有（库存不足，缺${U.fmtNum(d.stockShortage)}）` : '✅ 有（待填CK）')
          : (d.status === 'partial_manual'
            ? '🟠 入库部分出库开手工单'
            : (d.status === 'accessory'
              ? '🟣 配件'
              : (d.status === 'ignore' ? '⏭️ 忽略' : '❌ 未入库开手工单'))));
      auditOut.push([
        d.origExcelRow > 0 ? d.origExcelRow : d.seq,
        d.code || '',
        d.name || '',
        d.spec || '',
        d.unit || '',
        d.qty,
        d.totalStock ? U.fmtNum(d.totalStock) : '',
        d.p9Locs || '',
        d.allLocs || (d.boxMark ? `箱件号: ${d.boxMark}` : ''),
        stAudit
      ]);
    }

    for (const bh of (state.p9BoxHeaders || [])) {
      const rolled = computeRolledBoxStatus(byBox.get(bh.boxKey) || []);
      bh.rolledStatus = rolled.status;
      bh.rolledLabel = rolled.label;
      if (bh.backfillIdx >= 0 && iInAcc >= 0 && Array.isArray(state.p9BackfillRows[bh.backfillIdx])) {
        state.p9BackfillRows[bh.backfillIdx][iInAcc] = rolled.label;
      }
    }

    state.p9LedgerItems = ledgerItems;
    state.p9InStockRows = inStockRows;
    state.auditRows = auditOut;
    const ds = computeDraftStats(draft);
    state.p9Stats = {
      total: ds.total,
      hasAcc: ds.hasAcc,
      manual: ds.manual,
      partialManual: ds.partial_manual,
      accessory: ds.accessory,
      partialBox: (state.p9BoxHeaders || []).filter(b => b.rolledStatus === 'partial_manual').length,
      skipped: ds.noCode
    };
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
      state.p9ViewMode = saved.p9ViewMode || 'stage';
      state.p9FileName = saved.p9FileName || '';
      state.p9SheetName = saved.p9SheetName || '';
      state.p9BackfillHeaders = saved.p9BackfillHeaders || [];
      state.p9BackfillRows = saved.p9BackfillRows || [];
      state.p9InAccCol = typeof saved.p9InAccCol === 'number' ? saved.p9InAccCol : -1;
      state.p9Stats = saved.p9Stats || { total: 0, hasAcc: 0, manual: 0, partialManual: 0, accessory: 0, skipped: 0 };
      state.auditRows = saved.auditRows || [];
      state.p9InStockRows = saved.p9InStockRows || [];
      state.p9CellPatches = saved.p9CellPatches || [];
      state.p9DocMeta = saved.p9DocMeta || null;
      state.p9LedgerItems = saved.p9LedgerItems || [];
      state.p9DraftRows = Array.isArray(saved.p9DraftRows) ? saved.p9DraftRows : [];
      state.p9BoxHeaders = Array.isArray(saved.p9BoxHeaders) ? saved.p9BoxHeaders : [];
      state.p9Dirty = Boolean(saved.p9Dirty);
      state.p9Alerts = Array.isArray(saved.p9Alerts)
        ? saved.p9Alerts.filter(a => a && a.code !== 'CROSS_DUP' && a.code !== 'DUPLICATE')
        : [];
      p9CellPatches = state.p9CellPatches;
      state.p9RawXlsxB64 = saved.p9RawXlsxB64 || '';
      if (state.dailyRawRows.length) rebuildDailyOutput();
      reconcileCachedP9State();
      ensureP9DraftFromLegacy();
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
    const hasStockIndex = state.stockMap.size > 0;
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

    const rawH = (aoa[hdrIdx] || []).map(v => U.cleanStr(v));
    let lastCol = rawH.length - 1;
    while (lastCol >= 0 && !rawH[lastCol]) lastCol--;
    const baseHeaders = rawH.slice(0, lastCol + 1);

    const iCode = baseHeaders.findIndex(x => /编码|kode/i.test(x) && !/货位|用途/.test(x));
    const iName = baseHeaders.findIndex(x => /名称|material/i.test(x));
    const iSpec = baseHeaders.findIndex(x => /规格|spesifikasi/i.test(x));
    const iUnit = baseHeaders.findIndex(x => /单位|unit/i.test(x));
    const iQty = baseHeaders.findIndex(x => /数量|qty/i.test(x));
    const iPurpose = baseHeaders.findIndex(x => /用途|menggunakan/i.test(x));
    const iRem = baseHeaders.findIndex(x => /备注|komentar/i.test(x));
    let iInAcc = baseHeaders.findIndex(x => /是否在账|在账|akun\s*apakah/i.test(x));
    const origInAccIdx = iInAcc;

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
    const p9DraftRows = [];
    const p9BoxHeaders = [];

    let dataSlice = aoa.slice(hdrIdx + 1);
    while (dataSlice.length > 0 && dataSlice[dataSlice.length - 1].every(v => !U.cleanStr(v))) {
      dataSlice.pop();
    }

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

    const outCodeCol = insertedInAcc && iCode >= iInAcc ? iCode + 1 : iCode;
    for (let idx = 0; idx < dataSlice.length; idx++) {
      const r = dataSlice[idx];
      const rowCopy = baseHeaders.map((_, c) => (c < r.length ? U.cleanStr(r[c]) : ''));
      if (insertedInAcc) rowCopy.splice(iInAcc, 0, '');

      const codeRaw = iCode >= 0 ? U.formatCode(r[iCode]) : '';
      const name = iName >= 0 ? U.cleanStr(r[iName]) : '';
      const specVal = iSpec >= 0 ? U.cleanStr(r[iSpec]) : '';
      const unitVal = iUnit >= 0 ? U.cleanStr(r[iUnit]) : '';
      const reqQty = iQty >= 0 ? (U.parseNum(r[iQty]) || 0) : 0;
      const purposeVal = iPurpose >= 0 ? U.cleanStr(r[iPurpose]) : '';
      const remRaw = iRem >= 0 ? U.cleanStr(r[iRem]) : '';
      const rawInAcc = origInAccIdx >= 0 ? U.cleanStr(r[origInAccIdx]) : '';
      const boxKey = normBoxKey(remRaw);
      const isDetailZone = detailStartIdx >= 0 && idx >= detailStartIdx;
      const firstCell = U.cleanStr(r[0]);
      const lineJoined = r.map(v => U.cleanStr(v)).join(' ');
      const isRepeatedHeader = (lineJoined.includes('编码') && lineJoined.includes('名称')) || /^序号/i.test(firstCell);
      const isBannerOrSign = /^(箱件清单|附箱件清单|附清单|开单员|领料人|领料单位|仓管员|仓库主管|仓储主管|编号)/.test(firstCell) ||
        /^(箱件清单|附箱件清单|附清单|开单员|领料人|领料单位|仓管员|仓库主管|仓储主管)/.test(name);
      const isTrailingBlank = !codeRaw && (
        !name ||
        /^(以下空白|空白|合计|总计|小计|制单|审核|审批|主管|领料人)/.test(name) ||
        /^(以下空白|空白|合计|总计|小计|制单|审核|审批|主管|领料人)/.test(firstCell)
      );

      if (!isRepeatedHeader && !isBannerOrSign && !isTrailingBlank && outCodeCol >= 0 && codeRaw) {
        rowCopy[outCodeCol] = codeRaw;
      }

      const bfIdx = backfillRows.length;
      backfillRows.push(rowCopy);
      if (isRepeatedHeader || isBannerOrSign || isTrailingBlank) continue;

      const excelRowNo = origStartRow + hdrIdx + 2 + idx;
      // 上半区整箱汇总行：作为可折叠分组头，不混入总账重复明细行
      if (detailStartIdx >= 0 && !isDetailZone) {
        p9BoxHeaders.push({
          boxKey: boxKey || `__BOX_${idx}`,
          rawBoxMark: remRaw,
          seq: firstCell,
          name,
          spec: specVal,
          pkg: unitVal,
          qty: reqQty,
          purpose: purposeVal,
          rawInAcc,
          rolledStatus: '',
          rolledLabel: rawInAcc,
          backfillIdx: bfIdx,
          origExcelRow: excelRowNo
        });
        continue;
      }

      const matches = (codeRaw && hasStockIndex) ? (state.stockMap.get(codeRaw) || []) : [];
      const totalStock = matches.reduce((s, m) => s + m.qty, 0);
      const p9Locs = matches.filter(m => m.wh.includes('P9') || m.loc.includes('2105')).map(m => `${m.loc}(${U.fmtNum(m.qty)})`).join('; ');
      const allLocs = matches.map(m => `${m.wh}:${m.loc || '无货位'}(${U.fmtNum(m.qty)})`).join(' | ');
      const stockShortage = (matches.length > 0 && totalStock < reqQty) ? Math.max(0, reqQty - totalStock) : 0;
      const inferred = inferDraftStatusFromSheet(rawInAcc, codeRaw, matches.length > 0);
      const exLabel = draftStatusToExcelLabel({ status: inferred.status, ckNo: inferred.ckNo });
      rowCopy[iInAcc] = exLabel;
      if (!insertedInAcc) {
        p9CellPatches.push({ r: excelRowNo, c: origStartCol + iInAcc + 1, val: exLabel });
      }
      p9DraftRows.push({
        id: makeDraftUid(),
        seq: firstCell || String(p9DraftRows.length + 1),
        code: codeRaw,
        name,
        spec: specVal,
        unit: unitVal,
        qty: reqQty,
        purpose: purposeVal,
        status: inferred.status,
        ckNo: inferred.ckNo,
        boxMark: remRaw,
        boxKey: boxKey || '',
        totalStock,
        stockShortage,
        hasStockOnScreen: matches.length > 0,
        p9Locs,
        allLocs,
        origRowIdx: idx,
        origBackfillIdx: bfIdx,
        origExcelRow: excelRowNo,
        edited: false
      });
    }

    // 提取表头单据元信息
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

    state.p9FileName = file.name;
    state.p9SheetName = sn;
    state.p9BackfillHeaders = outHeaders;
    state.p9BackfillRows = backfillRows;
    state.p9CellPatches = p9CellPatches;
    state.p9DocMeta = {
      sourceFile: file.name,
      sheetName: sn,
      docType,
      reqNo: docReqNo || file.name.replace(/\.[^.]+$/, ''),
      reqDate: docDate,
      department: docDept,
      requester: docRequester || '未填',
      ignoredNotes: detailStartIdx >= 0 ? '来自 P9 暂存工作台（附箱件清单）' : '来自 P9 暂存工作台'
    };
    state.p9InAccCol = iInAcc;
    state.p9DraftRows = p9DraftRows;
    state.p9BoxHeaders = p9BoxHeaders;
    state.p9Dirty = true;
    state.p9Filter = 'ALL';
    state.p9Search = '';
    state.p9Selected = [];
    state.p9CollapsedBoxes = {};
    state.p9ShowBoxHeaders = true;
    state.p9ViewMode = 'stage';
    state.p9Page = 1;
    state.p9LedgerStatus = null;
    state.p9Alerts = [];

    rebuildP9DerivedViews();
    const ds = computeDraftStats(p9DraftRows);
    persistState();
    const stockNote = hasStockIndex ? '' : '（未导入现存量，按原表标注载入）';
    U.toast(`已载入暂存草稿 ${ds.total} 项${stockNote}：系统 ${ds.sys} / 待填CK ${ds.pending_ck} / 部分 ${ds.partial_manual} / 手工 ${ds.manual} / 配件 ${ds.accessory} — 核对后点「确认入总账」`, 'success');
  }

  async function recheckCachedP9WithStock() {
    if (!state.stockMap.size) return;
    ensureP9DraftFromLegacy();
    if (!state.p9DraftRows.length) return;
    let hasAcc = 0, manual = 0, promoted = 0;
    for (const d of state.p9DraftRows) {
      if (d.status === 'accessory' || d.status === 'ignore') continue;
      const code = U.formatCode(d.code);
      if (!code) continue;
      const matches = state.stockMap.get(code) || [];
      const totalStock = matches.reduce((s, m) => s + m.qty, 0);
      const qty = Number(d.qty) || 0;
      d.hasStockOnScreen = matches.length > 0;
      d.totalStock = totalStock;
      d.p9Locs = matches.filter(m => m.wh.includes('P9') || m.loc.includes('2105')).map(m => `${m.loc}(${U.fmtNum(m.qty)})`).join('; ');
      d.allLocs = matches.map(m => `${m.wh}:${m.loc || '无货位'}(${U.fmtNum(m.qty)})`).join(' | ');
      d.stockShortage = (matches.length > 0 && totalStock < qty) ? Math.max(0, qty - totalStock) : 0;
      if (d.status === 'manual' && !d.edited && matches.length > 0) {
        d.status = 'pending_ck';
        promoted++;
      }
      if (d.hasStockOnScreen) hasAcc++;
      else manual++;
    }
    rebuildP9DerivedViews();
    if (promoted > 0) state.p9Dirty = true;
    persistState();
    U.toast(`🔄 已按最新现存量重核草稿（在账 ${hasAcc} / 无库存 ${manual}${promoted ? ` · 转待填CK +${promoted}` : ''}）`, 'info');
  }

  async function commitP9DraftToLedger(root) {
    if (!window.OstLedgerV41 || typeof window.OstLedgerV41.syncP9PayloadAuto !== 'function') {
      return U.toast('总账模块尚未加载完成', 'warn');
    }
    ensureP9DraftFromLegacy();
    rebuildP9DerivedViews();
    const payload = buildP9LedgerPayload();
    if (!payload || !payload.items.length) {
      return U.toast('当前草稿没有可入总账的有效明细（已忽略行不入账）', 'warn');
    }
    const syncRes = await window.OstLedgerV41.syncP9PayloadAuto(payload);
    if (syncRes && syncRes.status) {
      state.p9LedgerStatus = syncRes.status;
      state.p9Dirty = false;
      persistState();
      if (root && root.isConnected) renderModule(root);
      const st = syncRes.status;
      U.toast(`✅ 已入总账 ${st.totalItems} 项：系统 ${st.sysCnt}（已填CK ${st.filledCkCnt}/待填 ${st.pendingCkCnt}）· 手工 ${st.manualCnt}${st.accCnt ? ` · 配件 ${st.accCnt}` : ''}`, 'success');
    }
  }

  function buildP9LedgerPayload() {
    if (Array.isArray(state.p9DraftRows) && state.p9DraftRows.length) {
      rebuildP9DerivedViews();
    }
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
                <th style="padding:8px 10px;text-align:left;white-space:nowrap;">存货编码</th>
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

  function openP9DraftAutoCodeModal(root) {
    if (!window.OstLedgerV41 || typeof window.OstLedgerV41.buildStockSearchIndex !== 'function') {
      return U.toast('请先加载现存量匹配组件', 'warn');
    }
    const stockIndex = window.OstLedgerV41.buildStockSearchIndex(state.stockMap);
    if (!stockIndex.length) {
      return U.toast('请先导入 OST 现存量表', 'warn');
    }
    const old = document.getElementById('o-p9-autocode-modal');
    if (old) old.remove();

    const rowsData = (state.p9DraftRows || [])
      .filter(d => d && !U.cleanStr(d.code) && d.status !== 'accessory' && d.status !== 'ignore')
      .map(d => {
        const cands = window.OstLedgerV41.matchStockCandidates({ materialName: d.name, spec: d.spec }, stockIndex);
        const top = cands[0] || null;
        const isUniqueHigh = Boolean(top && (top.score === 100 || (top.score === 85 && (cands.length === 1 || cands[1].score < 85))));
        return {
          draft: d,
          cands,
          chosenCode: top ? top.entry.code : '',
          score: top ? top.score : 0,
          stockQty: top ? top.entry.totalQty : 0,
          checked: isUniqueHigh,
          setPendingCk: Boolean(top && top.entry.totalQty > 0)
        };
      });
    if (!rowsData.length) {
      return U.toast('当前草稿没有缺编码项（配件与已忽略行已跳过）', 'info');
    }

    const byCode = new Map(stockIndex.map(e => [e.code, e]));
    const ov = document.createElement('div');
    ov.id = 'o-p9-autocode-modal';
    ov.className = 'modal-overlay';
    ov.style.zIndex = '10050';
    ov.innerHTML = `
      <div class="modal-box" style="max-width:980px;width:96vw;padding:0;overflow:hidden;display:flex;flex-direction:column;max-height:86vh;">
        <div style="padding:11px 16px;background:linear-gradient(135deg,#0f172a,#1e3a8a);color:#fff;display:flex;justify-content:space-between;align-items:center;">
          <h3 style="margin:0;font-size:14.5px;color:#fff;">🔎 草稿补编码 (${rowsData.length} 项)</h3>
          <button type="button" id="opac-close" class="btn-sm" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3);">✕</button>
        </div>
        <div style="padding:8px 14px;background:#f8fafc;border-bottom:1px solid #e2e8f0;display:flex;gap:8px;align-items:center;flex-wrap:wrap;font-size:12px;">
          <button type="button" id="opac-chk-high" class="btn-sm">勾选精确/推荐</button>
          <button type="button" id="opac-chk-none" class="btn-sm">全不选</button>
        </div>
        <div id="opac-body" style="flex:1;overflow:auto;"></div>
        <div style="padding:10px 14px;background:#f8fafc;border-top:1px solid #e2e8f0;display:flex;justify-content:flex-end;gap:8px;">
          <button type="button" id="opac-cancel" class="btn">取消</button>
          <button type="button" id="opac-apply" class="btn btn-primary" style="font-weight:700;">✅ 回填选中编码</button>
        </div>
      </div>
    `;
    document.body.appendChild(ov);
    const close = () => ov.remove();
    ov.querySelector('#opac-close').onclick = close;
    ov.querySelector('#opac-cancel').onclick = close;
    ov.onclick = e => { if (e.target === ov) close(); };

    const body = ov.querySelector('#opac-body');
    const renderRows = () => {
      body.innerHTML = `<table style="width:100%;border-collapse:collapse;font-size:12px;">
        <thead><tr style="background:#f8fafc;position:sticky;top:0;border-bottom:1px solid #e2e8f0;text-align:left;">
          <th style="width:36px;padding:7px 8px;text-align:center;">选</th>
          <th style="padding:7px 8px;">物资名称 / 规格</th>
          <th style="width:68px;padding:7px 8px;text-align:right;">数量</th>
          <th style="width:290px;padding:7px 8px;">候选编码</th>
          <th style="width:76px;padding:7px 8px;text-align:right;">现存量</th>
          <th style="width:72px;padding:7px 8px;text-align:center;">转在账</th>
        </tr></thead>
        <tbody>${rowsData.map((r, i) => `
          <tr style="border-bottom:1px solid #f1f5f9;">
            <td style="text-align:center;padding:6px 8px;"><input type="checkbox" class="opac-chk" data-i="${i}" ${r.checked ? 'checked' : ''} ${r.chosenCode ? '' : 'disabled'} /></td>
            <td style="padding:6px 8px;"><b>${U.escHtml(r.draft.name)}</b><div style="font-size:11px;color:#64748b;">${U.escHtml(r.draft.spec || '-')}</div></td>
            <td style="padding:6px 8px;text-align:right;font-family:monospace;">${U.fmtNum(r.draft.qty)}${U.escHtml(r.draft.unit || '')}</td>
            <td style="padding:6px 8px;">
              <div style="display:flex;gap:4px;align-items:center;">
                ${r.cands.length
                  ? `<select class="opac-sel" data-i="${i}" style="flex:1;height:28px;font-size:11.5px;">
                      <option value="">-- 不填 --</option>
                      ${r.cands.map(c => `<option value="${U.escHtml(c.entry.code)}" ${c.entry.code === r.chosenCode ? 'selected' : ''}>${U.escHtml(c.entry.code)} · ${U.escHtml(c.entry.name)} (${c.score}分)</option>`).join('')}
                    </select>`
                  : `<span style="color:#94a3b8;font-size:11.5px;">${r.chosenCode ? U.escHtml(r.chosenCode) : '无匹配'}</span>`}
                <button type="button" class="btn-sm opac-pick" data-i="${i}" style="height:28px;padding:0 6px;">🔎</button>
              </div>
            </td>
            <td style="padding:6px 8px;text-align:right;font-family:monospace;color:${r.stockQty > 0 ? '#166534' : '#94a3b8'};">${r.chosenCode ? U.fmtNum(r.stockQty) : '-'}</td>
            <td style="text-align:center;padding:6px 8px;"><input type="checkbox" class="opac-sys" data-i="${i}" ${r.setPendingCk ? 'checked' : ''} ${r.chosenCode ? '' : 'disabled'} /></td>
          </tr>
        `).join('')}</tbody>
      </table>`;
      body.querySelectorAll('.opac-chk').forEach(el => { el.onchange = () => { rowsData[Number(el.dataset.i)].checked = el.checked; }; });
      body.querySelectorAll('.opac-sys').forEach(el => { el.onchange = () => { rowsData[Number(el.dataset.i)].setPendingCk = el.checked; }; });
      body.querySelectorAll('.opac-sel').forEach(el => {
        el.onchange = () => {
          const r = rowsData[Number(el.dataset.i)];
          r.chosenCode = el.value;
          const entry = byCode.get(el.value);
          r.stockQty = entry ? entry.totalQty : 0;
          r.checked = Boolean(el.value);
          r.setPendingCk = Boolean(entry && entry.totalQty > 0);
          renderRows();
        };
      });
      body.querySelectorAll('.opac-pick').forEach(btn => {
        btn.onclick = () => {
          const r = rowsData[Number(btn.dataset.i)];
          window.OstLedgerV41.openStockCodePicker(stockIndex, r.draft.name || r.draft.spec, entry => {
            r.chosenCode = entry.code;
            r.stockQty = entry.totalQty;
            r.checked = true;
            r.setPendingCk = entry.totalQty > 0;
            renderRows();
          });
        };
      });
    };
    ov.querySelector('#opac-chk-high').onclick = () => {
      rowsData.forEach(r => { r.checked = Boolean(r.chosenCode && r.score >= 85); });
      renderRows();
    };
    ov.querySelector('#opac-chk-none').onclick = () => {
      rowsData.forEach(r => { r.checked = false; });
      renderRows();
    };
    ov.querySelector('#opac-apply').onclick = () => {
      let applied = 0;
      for (const r of rowsData) {
        if (!r.checked || !r.chosenCode) continue;
        const entry = byCode.get(r.chosenCode);
        r.draft.code = r.chosenCode;
        if (entry) {
          r.draft.totalStock = entry.totalQty;
          r.draft.hasStockOnScreen = entry.totalQty > 0;
          r.draft.stockShortage = (entry.totalQty > 0 && entry.totalQty < r.draft.qty) ? Math.max(0, r.draft.qty - entry.totalQty) : 0;
        }
        if (r.setPendingCk && r.draft.status !== 'sys') r.draft.status = 'pending_ck';
        r.draft.edited = true;
        applied++;
      }
      if (!applied) return U.toast('未勾选任何行', 'warn');
      state.p9Dirty = true;
      rebuildP9DerivedViews();
      persistState();
      close();
      renderModule(root);
      U.toast(`✅ 已回填 ${applied} 条编码到草稿`, 'success');
    };
    renderRows();
  }

  function openP9BatchCkModal(root, targetIds = null) {
    const draft = state.p9DraftRows || [];
    const pool = (Array.isArray(targetIds) && targetIds.length)
      ? draft.filter(d => targetIds.includes(d.id))
      : draft.filter(d => d.status === 'pending_ck' || d.status === 'sys');
    if (!pool.length) {
      return U.toast('没有可填 CK 的在账/已选行', 'warn');
    }
    const old = document.getElementById('o-p9-batch-ck-modal');
    if (old) old.remove();
    const ov = document.createElement('div');
    ov.id = 'o-p9-batch-ck-modal';
    ov.className = 'modal-overlay';
    ov.style.zIndex = '10055';
    ov.innerHTML = `
      <div class="modal-box" style="max-width:440px;width:92vw;padding:0;overflow:hidden;">
        <div style="padding:11px 16px;background:#0f172a;color:#fff;display:flex;justify-content:space-between;align-items:center;">
          <h3 style="margin:0;font-size:14px;color:#fff;">批量填 CK (${pool.length} 项)</h3>
          <button type="button" id="opbc-close" class="btn-sm" style="background:rgba(255,255,255,.15);color:#fff;border-color:rgba(255,255,255,.3);">✕</button>
        </div>
        <div style="padding:14px 16px;display:flex;flex-direction:column;gap:10px;font-size:12.5px;">
          <input id="opbc-ck" type="text" placeholder="CK202612310200336" style="height:36px;padding:0 10px;border:1.5px solid #2563eb;border-radius:8px;font-family:monospace;font-size:13.5px;" />
          <label style="display:flex;align-items:center;gap:6px;cursor:pointer;">
            <input type="checkbox" id="opbc-to-sys" checked />
            <span>状态同步改为「系统单」</span>
          </label>
          <div style="display:flex;justify-content:flex-end;gap:8px;">
            <button type="button" id="opbc-cancel" class="btn">取消</button>
            <button type="button" id="opbc-save" class="btn btn-primary" style="font-weight:700;">✅ 应用</button>
          </div>
        </div>
      </div>
    `;
    document.body.appendChild(ov);
    const close = () => ov.remove();
    ov.querySelector('#opbc-close').onclick = close;
    ov.querySelector('#opbc-cancel').onclick = close;
    ov.onclick = e => { if (e.target === ov) close(); };
    const ckIn = ov.querySelector('#opbc-ck');
    const apply = () => {
      const ck = U.cleanStr(ckIn.value).toUpperCase();
      if (ck && /[\u4e00-\u9fa5]/.test(ck)) return U.toast('CK 单号不能含中文', 'error');
      const toSys = ov.querySelector('#opbc-to-sys').checked;
      for (const d of pool) {
        d.ckNo = ck;
        if (ck && toSys) d.status = 'sys';
        else if (!ck && d.status === 'sys') d.status = 'pending_ck';
        d.edited = true;
      }
      state.p9Dirty = true;
      rebuildP9DerivedViews();
      persistState();
      close();
      renderModule(root);
      U.toast(ck ? `✅ 已填入 ${ck} 至 ${pool.length} 项` : `已清空 ${pool.length} 项 CK`, 'success');
    };
    ov.querySelector('#opbc-save').onclick = apply;
    ckIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); apply(); } });
    setTimeout(() => ckIn.focus(), 40);
  }

  function renderModule(root) {
    const st = state.p9Stats || { total: 0, hasAcc: 0, manual: 0, skipped: 0 };
    const restock = (state.stockMap && state.stockMap.size > 0 && state.p9RestockSummary && state.p9RestockSummary.count > 0)
      ? state.p9RestockSummary
      : null;

    root.innerHTML = `
      <div class="panel" style="padding:10px 14px;">
        <div class="panel-title" style="margin-bottom:8px;">
          <span style="font-size:15px;">⚡ OST 物资工作台</span>
          <div id="ost-subtab-bar" class="wb-flip-tabs" style="display:flex;gap:6px;flex-wrap:wrap;">
            <button class="btn-sm ${state.subTab === 'daily' ? 'btn-primary' : ''}" id="ost-sub-daily" data-tab="daily" title="OST 每日物资筛选">📅 每日筛选</button>
            <button class="btn-sm ${state.subTab === 'p9' ? 'btn-primary' : ''}" id="ost-sub-p9" data-tab="p9" title="OST P9 领料核对">🔍 P9核对</button>
            <button class="btn-sm ${state.subTab === 'ledger' ? 'btn-primary' : ''}" id="ost-sub-ledger" data-tab="ledger" title="OST 永久领料总账">📒 总账</button>
          </div>
        </div>
        <div class="toolbar" style="margin-bottom:0;gap:6px;">
          <button class="btn-sm" id="o-up-stock" title="导入 OST 现存量表 (.xls/.xlsx)">📚 导入库存</button>
          <input type="file" id="o-in-stock" accept=".xls,.xlsx,.csv" class="hidden-input" />
          <button class="btn-sm" id="o-search-stock" ${!state.stockMap.size ? 'disabled' : ''} style="background:#eff6ff;color:#1d4ed8;border-color:#93c5fd;font-weight:700;" title="查询 OST 现存量">🔍 查询库存</button>
          <button class="btn-sm" id="o-dept-persons" style="background:#f8fafc;color:#334155;border-color:#cbd5e1;font-weight:600;" title="维护 OST 车间与领料人">👥 领料人维护${ostDeptPersonStore.list().length ? ` (${ostDeptPersonStore.list().length})` : ''}</button>
          <span id="o-stock-pill" class="pill ${state.stockMap.size ? 'pill-green' : 'pill-orange'}" style="display:inline-flex;align-items:center;gap:5px;font-size:11.5px;${state.stockMap.size ? 'cursor:pointer;' : ''}">
            ${state.stockMap.size ? `现存量 ${state.stockCount} 条 / ${state.stockMap.size} 码 <button id="o-clr-stock" type="button" title="清空现存量" style="border:none;background:none;color:inherit;cursor:pointer;font-weight:700;padding:0 2px;font-size:13px;">×</button>` : '未导入现存量'}
          </span>
          ${restock && state.subTab !== 'ledger' ? `
            <button type="button" class="btn-sm" id="o-restock-pill" style="background:#eff6ff;color:#1d4ed8;border:1px solid #93c5fd;font-weight:700;">
              💡 可补单 <b>${restock.count}</b> 项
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
        <div class="panel" id="o-p9-panel" style="padding:10px 12px;">
          <style>
            .p9-head-row { display:flex; align-items:center; justify-content:space-between; gap:8px; flex-wrap:wrap; padding-bottom:8px; border-bottom:1px solid #e2e8f0; }
            .p9-meta-in { height:28px; padding:0 7px; border:1px solid #cbd5e1; border-radius:6px; font-size:12px; background:#f8fafc; color:#0f172a; }
            .p9-meta-in:focus { outline:none; border-color:#2563eb; background:#fff; }
            .p9-strip { display:flex; align-items:center; gap:5px; flex-wrap:wrap; margin:7px 0; padding:5px 6px; background:#f8fafc; border:1px solid #e2e8f0; border-radius:8px; }
            .p9-chip { display:inline-flex; align-items:center; gap:4px; height:25px; padding:0 9px; border-radius:6px; border:1px solid #e2e8f0; font-size:12px; cursor:pointer; white-space:nowrap; background:#fff; color:#334155; }
            .p9-chip:hover { border-color:#94a3b8; }
            .p9-chip.act { background:#1e293b; color:#fff; border-color:#1e293b; font-weight:700; }
            .p9-bulk-bar { display:flex; align-items:center; gap:5px; flex-wrap:wrap; margin:0 0 7px; padding:6px 9px; border-radius:8px; background:#eff6ff; border:1px solid #bfdbfe; font-size:12px; }
            .p9-bulk-bar.has-sel { background:#dbeafe; border-color:#60a5fa; }
            .p9-bulk-in { height:26px; padding:0 7px; border:1px solid #93c5fd; border-radius:5px; background:#fff; font-size:12px; color:#0f172a; }
            .p9-grid-wrap { overflow:auto; border:1px solid #94a3b8; border-radius:8px; max-height:68vh; background:#fff; position:relative; }
            .p9-grid-wrap.no-select { user-select:none; }
            .p9-excel-grid { width:100%; border-collapse:separate; border-spacing:0; font-size:12px; user-select:none; font-variant-numeric:tabular-nums; background:#fff; }
            .p9-excel-grid th, .p9-excel-grid td { border-right:1px solid #cbd5e1; border-bottom:1px solid #cbd5e1; white-space:nowrap; }
            .p9-excel-grid thead th { position:sticky; top:0; z-index:20; background:#1e293b; color:#fff; padding:7px 8px; border-right:1px solid #334155; border-bottom:1px solid #334155; font-weight:700; text-align:left; cursor:pointer; }
            .p9-excel-grid thead th:hover { background:#334155; }
            .p9-excel-grid th:first-child, .p9-excel-grid td.p9-rowidx { position:sticky; left:0; z-index:15; border-right:1px solid #94a3b8; }
            .p9-excel-grid thead th:first-child { z-index:30; background:#1e293b; text-align:center; width:40px; min-width:40px; }
            .p9-excel-grid td.p9-rowidx { background:#f8fafc; color:#475569; text-align:center; font-family:ui-monospace,monospace; cursor:pointer; font-size:11.5px; padding:5px 6px; }
            .p9-excel-grid td.p9-rowidx:hover { background:#e2e8f0; color:#0f172a; }
            .p9-excel-grid td[data-r] { padding:5px 8px; vertical-align:middle; background:#fff; color:#0f172a; cursor:cell; position:relative; height:28px; box-sizing:border-box; }
            .p9-excel-grid td[data-r].mono { font-family:ui-monospace,monospace; }
            .p9-excel-grid td[data-r].warn-empty { background:#fffbeb; color:#b45309; box-shadow:inset 0 0 0 1px #f59e0b; }
            .p9-excel-grid tbody tr:hover td[data-r] { filter:brightness(0.98); }
            .p9-excel-grid tbody tr.p9-box-hdr td { position:sticky; left:0; background:#e2e8f0 !important; color:#0f172a; border-bottom:1px solid #94a3b8; padding:5px 8px !important; font-size:12px; cursor:default; }
            .p9-excel-grid td.excel-cell-selected { background-color:#dbeafe !important; }
            .p9-excel-grid td.excel-cell-active { background-color:#eff6ff !important; box-shadow:inset 0 0 0 2px #1d4ed8; z-index:8; }
            .p9-excel-grid td.sel-top { border-top:2px solid #2563eb !important; }
            .p9-excel-grid td.sel-bottom { border-bottom:2px solid #2563eb !important; }
            .p9-excel-grid td.sel-left { border-left:2px solid #2563eb !important; }
            .p9-excel-grid td.sel-right { border-right:2px solid #2563eb !important; }
            .p9-excel-grid td.fill-preview { box-shadow:inset 0 0 0 1.5px #059669 !important; background-color:#ecfdf5 !important; }
            .p9-fill-handle { position:absolute; right:-4px; bottom:-4px; width:8px; height:8px; background:#1d4ed8; border:1px solid #fff; cursor:crosshair; z-index:12; }
            .p9-ed-wrap { position:absolute; inset:0; display:flex; align-items:stretch; z-index:25; background:#fff; }
            .p9-ed-wrap input, .p9-ed-wrap select { flex:1; min-width:0; width:100%; height:100%; border:2px solid #1d4ed8; background:#fff; padding:0 6px; font-size:12px; outline:none; box-sizing:border-box; color:#0f172a; }
            .p9-ed-pick { width:26px; flex:0 0 26px; border:2px solid #1d4ed8; border-left:none; background:#eff6ff; cursor:pointer; font-size:11px; padding:0; }
            .p9-ed-pick:hover { background:#dbeafe; }
          </style>
          ${(() => {
            ensureP9DraftFromLegacy();
            const draft = Array.isArray(state.p9DraftRows) ? state.p9DraftRows : [];
            const hasDraft = draft.length > 0 || state.p9BackfillRows.length > 0;
            const meta = state.p9DocMeta || {};
            const ds = computeDraftStats(draft);
            const ls = state.p9LedgerStatus;
            const isSynced = Boolean(ls && ls.synced && !state.p9Dirty);
            const fMode = state.p9Filter || 'ALL';
            const chip = (key, label, cnt, dot = '') => {
              const act = fMode === key ? ' act' : '';
              const dotHtml = dot ? `<i style="display:inline-block;width:7px;height:7px;border-radius:999px;background:${fMode === key ? '#fff' : dot};"></i>` : '';
              return `<button type="button" class="p9-chip${act}" data-p9f="${key}">${dotHtml}<span>${label}</span> <b style="font-variant-numeric:tabular-nums;">${cnt}</b></button>`;
            };
            return `
              <div class="p9-head-row">
                <div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;min-width:0;">
                  <span style="font-weight:800;font-size:14.5px;color:#0f172a;">🔍 P9</span>
                  ${hasDraft ? `
                    <input type="text" id="o-p9-meta-no" class="p9-meta-in" value="${U.escHtml(meta.reqNo || '')}" placeholder="单号" style="width:146px;font-family:monospace;" title="单据号" />
                    <input type="text" id="o-p9-meta-dept" class="p9-meta-in" value="${U.escHtml(meta.department || '')}" placeholder="领用单位" style="width:148px;" title="领用单位" />
                    <input type="date" id="o-p9-meta-date" class="p9-meta-in" value="${U.escHtml(meta.reqDate || '')}" style="width:126px;font-family:monospace;" title="日期" />
                    <input type="text" id="o-p9-meta-req" class="p9-meta-in" value="${U.escHtml((meta.requester && meta.requester !== '未填') ? meta.requester : '')}" placeholder="领料人" style="width:80px;" title="领料人" />
                    <span class="pill ${isSynced ? 'pill-green' : 'pill-orange'}" style="font-size:11px;">${isSynced ? '已入总账' : '待入总账'}</span>
                  ` : `<span class="pill pill-blue" style="font-size:11.5px;">待导入清单</span>`}
                </div>
                <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
                  <button type="button" class="btn-sm btn-primary" id="o-up-req">📋 导入P9</button>
                  <input type="file" id="o-in-req" accept=".xls,.xlsx" class="hidden-input" />
                  <button type="button" class="btn-sm" id="o-p9-auto-code" ${!draft.length ? 'disabled' : ''} style="${ds.noCode ? 'background:#fffbeb;color:#92400e;border-color:#f59e0b;font-weight:700;' : ''}">🔎 补编码${ds.noCode ? ` (${ds.noCode})` : ''}</button>
                  <button type="button" class="btn-sm" id="o-p9-commit-ledger" ${!draft.length ? 'disabled' : ''} style="background:${isSynced ? '#059669' : '#2563eb'};color:#fff;border-color:${isSynced ? '#059669' : '#2563eb'};font-weight:700;">✅ 确认入总账</button>
                  <button type="button" class="btn-sm btn-success" id="o-exp" ${!hasDraft ? 'disabled' : ''}>💾 导出横版</button>
                  <button type="button" class="btn-sm" id="o-p9-tools-btn">⚙️ 更多</button>
                </div>
              </div>

              <div id="o-p9-tools-vault" style="display:none;flex-direction:column;gap:8px;width:100%;">
                <div style="display:flex;gap:6px;flex-wrap:wrap;align-items:center;">
                  <button type="button" class="btn-sm" id="o-p9-batch-ck" ${!draft.length ? 'disabled' : ''}>批量填CK</button>
                  <button type="button" class="btn-sm" id="o-p9-recheck" ${!draft.length || !state.stockMap.size ? 'disabled' : ''}>🔄 按库存重核</button>
                  <button type="button" class="btn-sm ${state.p9ViewMode === 'stage' ? 'btn-primary' : ''}" id="o-p9-v-stage">✏️ 编辑台</button>
                  <button type="button" class="btn-sm ${state.p9ViewMode === 'backfill' ? 'btn-primary' : ''}" id="o-p9-v-backfill">📄 原表</button>
                  <button type="button" class="btn-sm ${state.p9ViewMode === 'instock' ? 'btn-primary' : ''}" id="o-p9-v-instock">✅ 在账 (${(state.p9InStockRows || []).length})</button>
                  <button type="button" class="btn-sm ${state.p9ViewMode === 'audit' ? 'btn-primary' : ''}" id="o-p9-v-audit">🔍 10列详单</button>
                  <button type="button" class="btn-sm" id="o-p9-copy-instock" ${!(state.p9InStockRows || []).length ? 'disabled' : ''}>📋 复制在账</button>
                  <button type="button" class="btn-sm" id="o-p9-copy-col" ${!state.p9BackfillRows.length ? 'disabled' : ''}>📋 复制状态</button>
                  <button type="button" class="btn-sm" id="o-p9-to-ledger" ${!hasDraft ? 'disabled' : ''}>🔄 同步弹窗</button>
                  <button type="button" class="btn-sm" id="o-p9-jump-ledger">📒 去总账</button>
                  ${state.p9FileName ? `<button type="button" class="btn-sm btn-danger" id="o-clr-p9" style="margin-left:auto;">🗑️ 清空</button>` : ''}
                </div>
                ${restock ? `<div style="display:flex;align-items:center;gap:6px;flex-wrap:wrap;padding:6px 8px;border-radius:7px;background:#f0fdfa;border:1px solid #5eead4;font-size:12px;">
                  <b style="color:#0f766e;">可补 ${restock.count} 项</b>
                  <button type="button" class="btn-sm" id="o-p9-restock-open">明细</button>
                  <button type="button" class="btn-sm" id="o-p9-restock-copy">复制</button>
                  <button type="button" class="btn-sm" id="o-p9-restock-ledger">去总账</button>
                </div>` : ''}
              </div>

              ${hasDraft ? `
                <div class="p9-strip">
                  ${chip('ALL', '全部', ds.total)}
                  ${chip('sys', '系统/CK', ds.sys, '#16a34a')}
                  ${chip('pending_ck', '待填CK', ds.pending_ck, '#0284c7')}
                  ${chip('partial_manual', '部分出库', ds.partial_manual, '#ea580c')}
                  ${chip('manual', '手工单', ds.manual, '#dc2626')}
                  ${chip('accessory', '配件', ds.accessory, '#9333ea')}
                  ${chip('NO_CODE', '无编码', ds.noCode, '#d97706')}
                  ${state.p9BoxHeaders.length ? `<button type="button" class="p9-chip${state.p9ShowBoxHeaders ? ' act' : ''}" id="o-p9-toggle-boxes">📦 主单 ${state.p9BoxHeaders.length}</button>` : ''}
                  <input type="text" id="o-p9-search" value="${U.escHtml(state.p9Search || '')}" placeholder="搜编码/名称/规格/箱号/CK" style="height:25px;padding:0 8px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;flex:1;min-width:160px;max-width:240px;margin-left:auto;background:#fff;" />
                </div>
                ${state.p9ViewMode === 'stage' ? `
                  <div id="o-p9-bulkbar" class="p9-bulk-bar">
                    <span id="o-p9-selinfo" style="font-weight:700;color:#1e3a8a;min-width:74px;">未选格</span>
                    <button type="button" class="btn-sm" id="o-p9-sel-all">全选</button>
                    <button type="button" class="btn-sm btn-primary" id="o-p9-add-row">+ 新增</button>
                    <button type="button" class="btn-sm btn-danger" id="o-p9-del-selrow">- 删行</button>
                    <span style="color:#93c5fd;">|</span>
                    <input type="text" id="o-p9-bulk-val" class="p9-bulk-in" placeholder="批量填充内容" style="width:136px;" />
                    <button type="button" class="btn-sm btn-primary" id="o-p9-bulk-fill">填充</button>
                    <select id="o-p9-bulk-st" class="p9-bulk-in" style="width:132px;cursor:pointer;">
                      ${P9_STATUS_ORDER.map(k => `<option value="${k}">${P9_STATUS_META[k].label}</option>`).join('')}
                    </select>
                    <button type="button" class="btn-sm" id="o-p9-bulk-apply-st" style="font-weight:700;">改状态</button>
                    <input type="text" id="o-p9-bulk-ck" class="p9-bulk-in" placeholder="CK单号" style="width:128px;font-family:monospace;" />
                    <button type="button" class="btn-sm" id="o-p9-bulk-apply-ck" style="font-weight:700;">填CK</button>
                    <span style="margin-left:auto;display:inline-flex;gap:4px;">
                      <button type="button" class="btn-sm" id="o-p9-clrsel">清空格</button>
                      <button type="button" class="btn-sm" id="o-p9-undo">↩ 撤回</button>
                      <button type="button" class="btn-sm" id="o-p9-cancelsel">取消</button>
                    </span>
                  </div>
                ` : ''}
              ` : ''}

              ${state.p9ViewMode === 'stage' ? `<div id="o-p9-stage"></div>` : `<div id="o-p9-table"></div>`}
            `;
          })()}
        </div>
      `)}
    `;

    lastMountedRoot = root;
    U.wireToolsTrigger(root, '#o-tools-btn', '#o-tools-vault', 'OST 每日筛选 · 工具箱', '');
    if (root.querySelector('#o-p9-tools-btn')) {
      U.wireToolsTrigger(root, '#o-p9-tools-btn', '#o-p9-tools-vault', 'P9 · 更多', '');
    }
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
      if ((state.p9DraftRows.length || state.auditRows.length || state.p9FileName) && WB.Trash) {
        WB.Trash.push({
          modId: 'mod_ost', modLabel: 'OST 每日/P9', company: 'OST',
          category: 'ost_p9',
          title: `清空 OST P9 清单：${state.p9FileName || 'P9 核对表'}`,
          summary: `共 ${state.p9DraftRows.length || state.auditRows.length} 行`,
          count: Math.max(1, state.p9DraftRows.length || state.auditRows.length),
          restoreAction: 'ost_p9',
          locateHint: { subTab: 'p9' },
          payload: {
            p9FileName: state.p9FileName, p9SheetName: state.p9SheetName,
            p9BackfillHeaders: state.p9BackfillHeaders, p9BackfillRows: state.p9BackfillRows,
            p9InAccCol: state.p9InAccCol, p9Stats: state.p9Stats,
            auditRows: state.auditRows, p9InStockRows: state.p9InStockRows,
            p9CellPatches: state.p9CellPatches, p9DocMeta: state.p9DocMeta,
            p9LedgerItems: state.p9LedgerItems, p9DraftRows: state.p9DraftRows,
            p9BoxHeaders: state.p9BoxHeaders, p9Dirty: state.p9Dirty,
            p9Alerts: state.p9Alerts, p9LedgerStatus: state.p9LedgerStatus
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
      state.p9Stats = { total: 0, hasAcc: 0, manual: 0, partialManual: 0, accessory: 0, skipped: 0 };
      state.auditRows = [];
      state.p9InStockRows = [];
      state.p9CellPatches = [];
      state.p9DocMeta = null;
      state.p9LedgerItems = [];
      state.p9DraftRows = [];
      state.p9BoxHeaders = [];
      state.p9Dirty = false;
      state.p9Filter = 'ALL';
      state.p9Search = '';
      state.p9Selected = [];
      state.p9CollapsedBoxes = {};
      state.p9ViewMode = 'stage';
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
        root.querySelector('#o-daily-table').innerHTML = `<div class="empty-cell">暂无数据</div>`;
      }
    } else if (state.subTab === 'ledger') {
      const ledgerRoot = root.querySelector('#o-ledger-root');
      if (ledgerRoot && window.OstLedgerV41) {
        window.OstLedgerV41.mount(ledgerRoot);
      }
    } else {
      ensureP9DraftFromLegacy();
      const inReq = root.querySelector('#o-in-req');
      const btnUpReq = root.querySelector('#o-up-req');
      if (btnUpReq && inReq) btnUpReq.onclick = () => inReq.click();
      if (inReq) {
        inReq.onchange = async e => {
          if (e.target.files[0]) {
            try { await auditRequisitionFile(e.target.files[0]); renderModule(root); }
            catch (err) { U.toast('P9 领料单载入失败：' + err.message, 'error'); }
          }
          e.target.value = '';
        };
      }

      const bindMeta = (sel, field, trimUpper = false) => {
        const el = root.querySelector(sel);
        if (!el) return;
        el.onchange = () => {
          if (!state.p9DocMeta) state.p9DocMeta = { sourceFile: state.p9FileName || 'P9.xlsx', sheetName: state.p9SheetName || '横版', docType: 'OST380领用单' };
          const v = U.cleanStr(el.value);
          state.p9DocMeta[field] = trimUpper ? v.toUpperCase() : v;
          state.p9Dirty = true;
          persistState();
        };
      };
      bindMeta('#o-p9-meta-no', 'reqNo');
      bindMeta('#o-p9-meta-dept', 'department');
      bindMeta('#o-p9-meta-date', 'reqDate');
      bindMeta('#o-p9-meta-req', 'requester');

      const btnAutoCode = root.querySelector('#o-p9-auto-code');
      if (btnAutoCode) btnAutoCode.onclick = () => openP9DraftAutoCodeModal(root);
      const btnBatchCk = root.querySelector('#o-p9-batch-ck');
      if (btnBatchCk) btnBatchCk.onclick = () => {
        const b = getP9SelBounds();
        const selIds = [];
        if (b) {
          for (let r = b.rMin; r <= b.rMax; r++) {
            if (p9VisRows[r]) selIds.push(p9VisRows[r].id);
          }
        }
        openP9BatchCkModal(root, selIds.length ? selIds : null);
      };
      const btnCommit = root.querySelector('#o-p9-commit-ledger');
      if (btnCommit) btnCommit.onclick = () => commitP9DraftToLedger(root);
      const btnAddRow = root.querySelector('#o-p9-add-row');
      if (btnAddRow) btnAddRow.onclick = () => {
        pushP9Undo();
        const lastBox = state.p9DraftRows.length ? state.p9DraftRows[state.p9DraftRows.length - 1] : null;
        state.p9DraftRows.push({
          id: makeDraftUid(),
          seq: String(state.p9DraftRows.length + 1),
          code: '',
          name: '',
          spec: '',
          unit: '个',
          qty: 1,
          purpose: lastBox ? lastBox.purpose : '',
          status: 'manual',
          ckNo: '',
          boxMark: lastBox ? lastBox.boxMark : '',
          boxKey: lastBox ? lastBox.boxKey : '',
          totalStock: 0,
          stockShortage: 0,
          hasStockOnScreen: false,
          p9Locs: '',
          allLocs: '',
          origRowIdx: -1,
          origBackfillIdx: -1,
          origExcelRow: -1,
          edited: true
        });
        state.p9Dirty = true;
        state.p9ViewMode = 'stage';
        rebuildP9DerivedViews();
        persistState();
        renderModule(root);
      };
      const btnRecheck = root.querySelector('#o-p9-recheck');
      if (btnRecheck) btnRecheck.onclick = async () => { await recheckCachedP9WithStock(); renderModule(root); };

      const bindView = (sel, mode) => {
        const b = root.querySelector(sel);
        if (b) b.onclick = () => { state.p9ViewMode = mode; state.p9Page = 1; persistState(); renderModule(root); };
      };
      bindView('#o-p9-v-stage', 'stage');
      bindView('#o-p9-v-backfill', 'backfill');
      bindView('#o-p9-v-instock', 'instock');
      bindView('#o-p9-v-audit', 'audit');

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
      const btnToLedger = root.querySelector('#o-p9-to-ledger');
      if (btnToLedger) {
        btnToLedger.onclick = () => {
          if (!window.OstLedgerV41) return U.toast('总账模块尚未加载完成', 'warn');
          const payload = buildP9LedgerPayload();
          if (!payload || !payload.items.length) return U.toast('当前草稿无可记入明细', 'warn');
          window.OstLedgerV41.openP9SaveModal(payload, () => {
            state.p9Dirty = false;
            persistState();
            renderModule(root);
          });
        };
      }
      const btnCopyIn = root.querySelector('#o-p9-copy-instock');
      if (btnCopyIn) btnCopyIn.onclick = async () => {
        rebuildP9DerivedViews();
        const rows = state.p9InStockRows || [];
        if (!rows.length) return;
        const tsv = rows.map(r => r.map(v => String(v ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t')).join('\n');
        await U.copyText(tsv);
        U.toast(`✅ 已复制 ${rows.length} 条在账物资明细（末尾列 2105）`, 'success');
      };
      const btnCopyCol = root.querySelector('#o-p9-copy-col');
      if (btnCopyCol) btnCopyCol.onclick = async () => {
        rebuildP9DerivedViews();
        const colIdx = state.p9InAccCol;
        if (colIdx < 0 || !state.p9BackfillRows.length) return;
        const lines = state.p9BackfillRows.map(r => String(r[colIdx] ?? '').replace(/[\t\r\n]+/g, ' '));
        await U.copyText(lines.join('\n'));
        U.toast(`已复制「是否在账」列（${lines.length} 行）`, 'success');
      };

      root.querySelectorAll('[data-p9f]').forEach(btn => {
        btn.onclick = () => { state.p9Filter = btn.dataset.p9f; renderModule(root); };
      });
      const btnToggleBoxes = root.querySelector('#o-p9-toggle-boxes');
      if (btnToggleBoxes) btnToggleBoxes.onclick = () => {
        state.p9ShowBoxHeaders = !state.p9ShowBoxHeaders;
        renderModule(root);
      };
      const searchEl = root.querySelector('#o-p9-search');
      if (searchEl) {
        searchEl.oninput = () => {
          state.p9Search = searchEl.value;
          if (state.p9ViewMode === 'stage') renderP9StageTable(root);
        };
      }
      const btnSelAll = root.querySelector('#o-p9-sel-all');
      if (btnSelAll) btnSelAll.onclick = () => selectAllP9Grid(root);
      const btnDelSelRow = root.querySelector('#o-p9-del-selrow');
      if (btnDelSelRow) btnDelSelRow.onclick = () => deleteSelectedP9Rows(root);
      const btnBulkFill = root.querySelector('#o-p9-bulk-fill');
      if (btnBulkFill) btnBulkFill.onclick = () => applyP9BulkFill(root);
      const bulkValIn = root.querySelector('#o-p9-bulk-val');
      if (bulkValIn) bulkValIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); applyP9BulkFill(root); } });
      const btnBulkSt = root.querySelector('#o-p9-bulk-apply-st');
      if (btnBulkSt) btnBulkSt.onclick = () => applyP9BulkStatus(root);
      const btnBulkCk = root.querySelector('#o-p9-bulk-apply-ck');
      if (btnBulkCk) btnBulkCk.onclick = () => applyP9BulkCk(root);
      const bulkCkIn = root.querySelector('#o-p9-bulk-ck');
      if (bulkCkIn) bulkCkIn.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); applyP9BulkCk(root); } });
      const btnClrSel = root.querySelector('#o-p9-clrsel');
      if (btnClrSel) btnClrSel.onclick = () => clearSelectedP9Cells(root);
      const btnUndo = root.querySelector('#o-p9-undo');
      if (btnUndo) btnUndo.onclick = () => undoP9Draft(root);
      const btnCancelSel = root.querySelector('#o-p9-cancelsel');
      if (btnCancelSel) btnCancelSel.onclick = () => clearP9Selection(root);

      const btnExp = root.querySelector('#o-exp');
      if (btnExp) btnExp.onclick = async () => {
        rebuildP9DerivedViews();
        const rawBuf = p9RawXlsxBuffer || (state.p9RawXlsxB64 ? base64ToArrayBuffer(state.p9RawXlsxB64) : null);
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
              let codeCol = -1, nameCol = -1, specCol = -1, unitCol = -1, qtyCol = -1, purpCol = -1, inAccCol = -1, remCol = -1;
              for (let r = 1; r <= Math.min(35, ws.rowCount); r++) {
                const row = ws.getRow(r);
                let cCode = -1, cName = -1;
                for (let c = 1; c <= Math.min(20, ws.columnCount || 15); c++) {
                  const t = cellStr(row.getCell(c));
                  if (/编码|kode/i.test(t) && !/货位|用途/.test(t)) cCode = c;
                  if (/名称|material/i.test(t)) cName = c;
                  if (/规格|spesifikasi/i.test(t)) specCol = c;
                  if (/单位|unit/i.test(t)) unitCol = c;
                  if (/数量|qty/i.test(t)) qtyCol = c;
                  if (/用途|menggunakan/i.test(t)) purpCol = c;
                  if (/是否在账|在账|akun\s*apakah/i.test(t)) inAccCol = c;
                  if (/备注|komentar/i.test(t)) remCol = c;
                }
                if (cCode > 0 && cName > 0) { codeCol = cCode; nameCol = cName; break; }
              }
              const tintCell = (cell, st) => {
                if (st === 'partial_manual') cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEDD5' } };
                else if (st === 'accessory') cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3E8FF' } };
              };
              if (inAccCol > 0 && state.p9DraftRows.length > 0) {
                for (const d of state.p9DraftRows) {
                  if (!(d.origExcelRow > 0)) continue;
                  const row = ws.getRow(d.origExcelRow);
                  if (codeCol > 0) {
                    const cc = row.getCell(codeCol);
                    cc.value = d.code || '';
                    cc.numFmt = '@';
                  }
                  if (nameCol > 0) row.getCell(nameCol).value = d.name || '';
                  if (specCol > 0) row.getCell(specCol).value = d.spec || '';
                  if (unitCol > 0) row.getCell(unitCol).value = d.unit || '';
                  if (qtyCol > 0) row.getCell(qtyCol).value = Number(d.qty) || 0;
                  if (purpCol > 0) row.getCell(purpCol).value = d.purpose || '';
                  if (remCol > 0) row.getCell(remCol).value = d.boxMark || '';
                  const ic = row.getCell(inAccCol);
                  ic.value = draftStatusToExcelLabel(d);
                  tintCell(ic, d.status);
                }
                for (const bh of (state.p9BoxHeaders || [])) {
                  if (!(bh.origExcelRow > 0)) continue;
                  const mc = ws.getCell(bh.origExcelRow, inAccCol);
                  mc.value = bh.rolledLabel || '';
                  tintCell(mc, bh.rolledStatus);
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
                const isAccRow = String(r[9] || '').includes('配件');
                er.eachCell((c, colNo) => {
                  c.font = { name: '宋体', size: 11, bold: (isPartialRow || isAccRow) && colNo === 10 };
                  c.alignment = { horizontal: colNo === 1 || colNo === 5 ? 'center' : 'left', vertical: 'middle', wrapText: false };
                  c.border = thinB;
                  if (colNo === 2) c.numFmt = '@';
                  if (isPartialRow && colNo === 10) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFFEDD5' } };
                  if (isAccRow && colNo === 10) c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF3E8FF' } };
                });
              });
            }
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
            U.toast(`✅ 已导出横版三表（在账 ${inStockList.length} 条，末尾列2105）`, 'success');
            return;
          } catch (err) {
            console.warn('[P9 in-place export fallback]', err);
          }
        }
        const sheets = [];
        const iCode = state.p9BackfillHeaders.findIndex(x => /编码|kode/i.test(x) && !/货位|用途/.test(x));
        if (state.p9BackfillHeaders.length && state.p9BackfillRows.length) {
          sheets.push({ name: state.p9SheetName || '横版', headers: state.p9BackfillHeaders, rows: state.p9BackfillRows, textCols: iCode >= 0 ? [iCode] : [] });
        }
        sheets.push({ name: '现存量核对', headers: AUDIT_HEADERS, rows: state.auditRows, textCols: [1], numCols: [5, 6] });
        if (inStockList.length) {
          sheets.push({ name: '在账物资', headers: [...state.p9BackfillHeaders, '货位'], rows: inStockList, textCols: [iCode >= 0 ? iCode : 1, inStockList[0].length - 1] });
        }
        U.exportWorkbook(sheets, 'OST_P9_箱件清单核对结果.xlsx');
        U.toast(`已导出 OST_P9_箱件清单核对结果.xlsx`, 'success');
      };

      if (state.p9ViewMode === 'stage') {
        renderP9StageTable(root);
      } else if (state.p9ViewMode === 'backfill' && state.p9BackfillHeaders.length) {
        const colIdx = state.p9InAccCol;
        U.renderPagedTable(root.querySelector('#o-p9-table'), {
          headers: state.p9BackfillHeaders,
          rows: state.p9BackfillRows,
          page: state.p9Page,
          pageSize: 100,
          rowClassFn: r => {
            const v = colIdx >= 0 ? (r[colIdx] || '') : '';
            if (v === '有' || /^CK\d+/i.test(v)) return 'row-ok';
            if (v.includes('部分出库')) return 'row-warn';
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

  const P9_GRID_COLS = [
    { key: 'code',    label: '物资编码', w: 148, mono: true },
    { key: 'name',    label: '物资名称', w: 175 },
    { key: 'spec',    label: '规格型号', w: 165 },
    { key: 'unit',    label: '单位',     w: 58,  align: 'center' },
    { key: 'qty',     label: '数量',     w: 74,  align: 'right', mono: true },
    { key: 'purpose', label: '用途',     w: 155 },
    { key: 'status',  label: '状态标注', w: 148, align: 'center' },
    { key: 'ckNo',    label: 'CK单号',   w: 150, mono: true },
    { key: 'boxMark', label: '备注/箱号', w: 190, mono: true }
  ];
  let p9VisRows = [];
  let p9Sel = { active: false, r0: -1, c0: -1, r1: -1, c1: -1 };
  let p9UndoStack = [];
  let _p9Editing = null;
  let _p9DragState = null;
  let _p9KeysBound = false;

  function pushP9Undo() {
    p9UndoStack.push(JSON.stringify(state.p9DraftRows || []));
    if (p9UndoStack.length > 30) p9UndoStack.shift();
  }

  function undoP9Draft(root) {
    if (!p9UndoStack.length) return U.toast('没有可撤回的修改', 'info');
    try {
      state.p9DraftRows = JSON.parse(p9UndoStack.pop());
      state.p9Dirty = true;
      rebuildP9DerivedViews();
      persistState();
      if (root && root.isConnected) renderModule(root);
      U.toast('↩ 已撤回上一步修改', 'info');
    } catch (_) {}
  }

  function getP9SelBounds() {
    if (!p9Sel.active || p9Sel.r0 < 0 || !p9VisRows.length) return null;
    const maxR = p9VisRows.length - 1;
    const maxC = P9_GRID_COLS.length - 1;
    const r0 = Math.max(0, Math.min(maxR, p9Sel.r0));
    const r1 = Math.max(0, Math.min(maxR, p9Sel.r1));
    const c0 = Math.max(0, Math.min(maxC, p9Sel.c0));
    const c1 = Math.max(0, Math.min(maxC, p9Sel.c1));
    return {
      rMin: Math.min(r0, r1),
      rMax: Math.max(r0, r1),
      cMin: Math.min(c0, c1),
      cMax: Math.max(c0, c1),
      rAct: r0,
      cAct: c0
    };
  }

  function setP9CellValue(d, key, rawVal) {
    if (!d) return false;
    if (key === 'qty') {
      d.qty = U.parseNum(rawVal) || 0;
    } else if (key === 'code') {
      d.code = U.formatCode(rawVal);
      const matches = (d.code && state.stockMap.size) ? (state.stockMap.get(d.code) || []) : [];
      d.hasStockOnScreen = matches.length > 0;
      d.totalStock = matches.reduce((s, m) => s + m.qty, 0);
      d.p9Locs = matches.filter(m => m.wh.includes('P9') || m.loc.includes('2105')).map(m => `${m.loc}(${U.fmtNum(m.qty)})`).join('; ');
      d.allLocs = matches.map(m => `${m.wh}:${m.loc || '无货位'}(${U.fmtNum(m.qty)})`).join(' | ');
      d.stockShortage = (matches.length > 0 && d.totalStock < d.qty) ? Math.max(0, d.qty - d.totalStock) : 0;
    } else if (key === 'ckNo') {
      d.ckNo = U.cleanStr(rawVal).toUpperCase();
      if (d.ckNo && d.status !== 'sys') d.status = 'sys';
    } else if (key === 'boxMark') {
      d.boxMark = U.cleanStr(rawVal);
      d.boxKey = normBoxKey(d.boxMark);
    } else if (key === 'status') {
      const s = U.cleanStr(rawVal);
      let next = P9_STATUS_ORDER.includes(s) ? s : '';
      if (!next) {
        if (/系统|CK/i.test(s)) next = 'sys';
        else if (/待填/.test(s)) next = 'pending_ck';
        else if (/部分/.test(s)) next = 'partial_manual';
        else if (/配件/.test(s)) next = 'accessory';
        else if (/忽略/.test(s)) next = 'ignore';
        else if (/手工|未入库/.test(s)) next = 'manual';
      }
      if (!next) return false;
      d.status = next;
      if (next !== 'sys') d.ckNo = '';
    } else {
      d[key] = U.cleanStr(rawVal);
    }
    d.edited = true;
    return true;
  }

  function formatP9CellDisplay(d, col) {
    if (col.key === 'status') return (P9_STATUS_META[d.status] || P9_STATUS_META.manual).label;
    if (col.key === 'qty') return d.qty === '' || d.qty === null || d.qty === undefined ? '' : U.fmtNum(d.qty);
    return String(d[col.key] ?? '');
  }

  function paintP9Cell(td, d, col) {
    if (!td || !d || !col) return;
    td.classList.remove('warn-empty');
    td.style.backgroundColor = '';
    td.style.color = '';
    td.style.fontWeight = '';
    const txt = formatP9CellDisplay(d, col);
    if (col.key === 'status') {
      const m = P9_STATUS_META[d.status] || P9_STATUS_META.manual;
      td.style.backgroundColor = m.bg;
      td.style.color = m.fg;
      td.style.fontWeight = '700';
      td.textContent = txt;
    } else if (col.key === 'code') {
      const needCode = !U.cleanStr(d.code) && d.status !== 'accessory' && d.status !== 'ignore';
      if (needCode) {
        td.classList.add('warn-empty');
        td.textContent = '待补';
      } else {
        td.textContent = txt;
      }
      td.title = d.hasStockOnScreen ? `现存 ${U.fmtNum(d.totalStock)}${d.p9Locs ? ` · P9:${d.p9Locs}` : ''}` : '';
    } else {
      td.textContent = txt;
    }
  }

  function applyP9SelectionStyles(root) {
    const scope = root || lastMountedRoot;
    if (!scope) return;
    const tbody = scope.querySelector('#o-p9-tbody');
    const bar = scope.querySelector('#o-p9-bulkbar');
    const info = scope.querySelector('#o-p9-selinfo');
    if (!tbody) return;
    tbody.querySelectorAll('td.excel-cell-selected, td.excel-cell-active, td.sel-top, td.sel-bottom, td.sel-left, td.sel-right').forEach(td => {
      td.classList.remove('excel-cell-selected', 'excel-cell-active', 'sel-top', 'sel-bottom', 'sel-left', 'sel-right');
    });
    tbody.querySelectorAll('.p9-fill-handle').forEach(el => el.remove());

    const b = getP9SelBounds();
    if (!b) {
      if (bar) bar.classList.remove('has-sel');
      if (info) info.textContent = '未选格';
      return;
    }
    let count = 0;
    const rowMap = new Map();
    tbody.querySelectorAll('tr[data-r]').forEach(tr => rowMap.set(Number(tr.dataset.r), tr));
    for (let r = b.rMin; r <= b.rMax; r++) {
      const tr = rowMap.get(r);
      if (!tr) continue;
      for (let c = b.cMin; c <= b.cMax; c++) {
        const td = tr.querySelector(`td[data-c="${c}"]`);
        if (!td) continue;
        td.classList.add('excel-cell-selected');
        if (r === b.rMin) td.classList.add('sel-top');
        if (r === b.rMax) td.classList.add('sel-bottom');
        if (c === b.cMin) td.classList.add('sel-left');
        if (c === b.cMax) td.classList.add('sel-right');
        if (r === b.rAct && c === b.cAct) td.classList.add('excel-cell-active');
        if (r === b.rMax && c === b.cMax) {
          const h = document.createElement('div');
          h.className = 'p9-fill-handle';
          h.title = '拖动填充';
          td.appendChild(h);
        }
        count++;
      }
    }
    if (bar) bar.classList.add('has-sel');
    if (info) info.textContent = `已选 ${b.rMax - b.rMin + 1}×${b.cMax - b.cMin + 1} (${count}格)`;
  }

  function clearP9Selection(root) {
    p9Sel = { active: false, r0: -1, c0: -1, r1: -1, c1: -1 };
    applyP9SelectionStyles(root);
  }

  function selectAllP9Grid(root) {
    if (!p9VisRows.length) return U.toast('当前表格暂无数据', 'warn');
    p9Sel = { active: true, r0: 0, c0: 0, r1: p9VisRows.length - 1, c1: P9_GRID_COLS.length - 1 };
    applyP9SelectionStyles(root);
  }

  function syncP9UiAfterEdit(root) {
    state.p9Dirty = true;
    rebuildP9DerivedViews();
    persistState();
    if (root && root.isConnected) renderModule(root);
  }

  function applyP9BulkFill(root) {
    const b = getP9SelBounds();
    if (!b) return U.toast('请先点击或框选单元格', 'warn');
    const inp = root.querySelector('#o-p9-bulk-val');
    const val = inp ? inp.value : '';
    pushP9Undo();
    let changed = 0;
    for (let r = b.rMin; r <= b.rMax; r++) {
      const d = p9VisRows[r];
      if (!d) continue;
      for (let c = b.cMin; c <= b.cMax; c++) {
        if (setP9CellValue(d, P9_GRID_COLS[c].key, val)) changed++;
      }
    }
    syncP9UiAfterEdit(root);
    U.toast(`已填充 ${changed} 格`, 'success');
  }

  function applyP9BulkStatus(root) {
    const b = getP9SelBounds();
    if (!b) return U.toast('请先点击或框选要改状态的行/列', 'warn');
    const sel = root.querySelector('#o-p9-bulk-st');
    const nextSt = sel ? sel.value : 'manual';
    pushP9Undo();
    let cnt = 0;
    for (let r = b.rMin; r <= b.rMax; r++) {
      const d = p9VisRows[r];
      if (!d) continue;
      d.status = nextSt;
      if (nextSt !== 'sys') d.ckNo = '';
      d.edited = true;
      cnt++;
    }
    syncP9UiAfterEdit(root);
    U.toast(`已改 ${cnt} 行为「${P9_STATUS_META[nextSt].label}」`, 'success');
  }

  function applyP9BulkCk(root) {
    const b = getP9SelBounds();
    const inp = root.querySelector('#o-p9-bulk-ck');
    const ck = U.cleanStr(inp ? inp.value : '').toUpperCase();
    if (!b) return openP9BatchCkModal(root, null);
    if (ck && /[\u4e00-\u9fa5]/.test(ck)) return U.toast('CK 单号不能含中文', 'error');
    pushP9Undo();
    let cnt = 0;
    for (let r = b.rMin; r <= b.rMax; r++) {
      const d = p9VisRows[r];
      if (!d) continue;
      d.ckNo = ck;
      if (ck) d.status = 'sys';
      else if (d.status === 'sys') d.status = 'pending_ck';
      d.edited = true;
      cnt++;
    }
    syncP9UiAfterEdit(root);
    U.toast(ck ? `已填 ${ck} 至 ${cnt} 行` : `已清空 ${cnt} 行 CK`, 'success');
  }

  function clearSelectedP9Cells(root) {
    const b = getP9SelBounds();
    if (!b) return U.toast('请先点击或框选单元格', 'warn');
    pushP9Undo();
    for (let r = b.rMin; r <= b.rMax; r++) {
      const d = p9VisRows[r];
      if (!d) continue;
      for (let c = b.cMin; c <= b.cMax; c++) {
        const key = P9_GRID_COLS[c].key;
        if (key === 'status') { d.status = 'manual'; d.ckNo = ''; }
        else setP9CellValue(d, key, '');
      }
    }
    syncP9UiAfterEdit(root);
  }

  function deleteSelectedP9Rows(root) {
    const b = getP9SelBounds();
    if (!b) return U.toast('请先选中要删除的行', 'warn');
    const ids = new Set();
    for (let r = b.rMin; r <= b.rMax; r++) {
      if (p9VisRows[r]) ids.add(p9VisRows[r].id);
    }
    if (!ids.size) return;
    pushP9Undo();
    state.p9DraftRows = (state.p9DraftRows || []).filter(d => !ids.has(d.id));
    p9Sel = { active: false, r0: -1, c0: -1, r1: -1, c1: -1 };
    syncP9UiAfterEdit(root);
    U.toast(`已删除 ${ids.size} 行（Ctrl+Z 可撤回）`, 'info');
  }

  async function copyP9Selection(ev = null) {
    const b = getP9SelBounds();
    if (!b) return;
    const lines = [];
    for (let r = b.rMin; r <= b.rMax; r++) {
      const d = p9VisRows[r];
      if (!d) continue;
      const cells = [];
      for (let c = b.cMin; c <= b.cMax; c++) {
        cells.push(formatP9CellDisplay(d, P9_GRID_COLS[c]).replace(/[\t\r\n]+/g, ' '));
      }
      lines.push(cells.join('\t'));
    }
    const tsv = lines.join('\n');
    if (ev && ev.clipboardData) {
      ev.clipboardData.setData('text/plain', tsv);
      ev.preventDefault();
    } else {
      await U.copyText(tsv);
    }
    if (U.popCopyBadge) U.popCopyBadge(`已复制 ${b.rMax - b.rMin + 1}×${b.cMax - b.cMin + 1}`);
    else U.toast(`已复制 ${b.rMax - b.rMin + 1}×${b.cMax - b.cMin + 1}`, 'success');
  }

  function pasteP9Range(tsvText, root) {
    const b = getP9SelBounds();
    if (!b || !tsvText) return;
    const lines = String(tsvText).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
    if (lines.length && lines[lines.length - 1] === '') lines.pop();
    if (!lines.length) return;
    const matrix = lines.map(l => l.split('\t'));
    pushP9Undo();
    let touched = 0;
    if (matrix.length === 1 && matrix[0].length === 1) {
      const v = matrix[0][0];
      for (let r = b.rMin; r <= b.rMax; r++) {
        for (let c = b.cMin; c <= b.cMax; c++) {
          if (setP9CellValue(p9VisRows[r], P9_GRID_COLS[c].key, v)) touched++;
        }
      }
    } else {
      for (let dr = 0; dr < matrix.length; dr++) {
        const d = p9VisRows[b.rAct + dr];
        if (!d) break;
        for (let dc = 0; dc < matrix[dr].length; dc++) {
          const col = P9_GRID_COLS[b.cAct + dc];
          if (!col) break;
          if (setP9CellValue(d, col.key, matrix[dr][dc])) touched++;
        }
      }
    }
    if (touched > 0) syncP9UiAfterEdit(root);
  }

  function startP9CellEdit(root, rIdx, cIdx) {
    const d = p9VisRows[rIdx];
    const col = P9_GRID_COLS[cIdx];
    const tbody = root && root.querySelector('#o-p9-tbody');
    if (!d || !col || !tbody) return;
    const tr = tbody.querySelector(`tr[data-r="${rIdx}"]`);
    const td = tr && tr.querySelector(`td[data-c="${cIdx}"]`);
    if (!td || td.querySelector('.p9-ed-wrap')) return;
    if (_p9Editing && typeof _p9Editing.finish === 'function') _p9Editing.finish(true);

    const oldVal = col.key === 'status' ? d.status : String(d[col.key] ?? '');
    const wrap = document.createElement('div');
    wrap.className = 'p9-ed-wrap';
    let editor;
    if (col.key === 'status') {
      editor = document.createElement('select');
      editor.innerHTML = P9_STATUS_ORDER.map(k => `<option value="${k}" ${k === d.status ? 'selected' : ''}>${P9_STATUS_META[k].label}</option>`).join('');
      wrap.appendChild(editor);
    } else {
      editor = document.createElement('input');
      editor.type = col.key === 'qty' ? 'number' : 'text';
      if (col.key === 'qty') editor.step = 'any';
      editor.value = oldVal;
      if (col.mono) editor.style.fontFamily = 'ui-monospace,monospace';
      if (col.align === 'right') editor.style.textAlign = 'right';
      else if (col.align === 'center') editor.style.textAlign = 'center';
      wrap.appendChild(editor);
      if (col.key === 'code') {
        const pickBtn = document.createElement('button');
        pickBtn.type = 'button';
        pickBtn.className = 'p9-ed-pick';
        pickBtn.textContent = '🔎';
        pickBtn.title = '查库选码';
        pickBtn.onmousedown = e => e.preventDefault();
        pickBtn.onclick = e => {
          e.stopPropagation();
          if (!window.OstLedgerV41 || typeof window.OstLedgerV41.openStockCodePicker !== 'function') {
            return U.toast('请先加载现存量匹配组件', 'warn');
          }
          const idx = window.OstLedgerV41.buildStockSearchIndex(state.stockMap);
          if (!idx.length) return U.toast('请先导入 OST 现存量表', 'warn');
          finish(false);
          window.OstLedgerV41.openStockCodePicker(idx, d.name || d.spec, entry => {
            pushP9Undo();
            setP9CellValue(d, 'code', entry.code);
            if (!d.name && entry.name) d.name = entry.name;
            if (!d.spec && entry.spec) d.spec = entry.spec;
            if (entry.totalQty > 0 && d.status !== 'sys') d.status = 'pending_ck';
            syncP9UiAfterEdit(root);
          });
        };
        wrap.appendChild(pickBtn);
      }
    }

    td.innerHTML = '';
    td.appendChild(wrap);
    let done = false;
    const finish = (commit, move = '') => {
      if (done) return;
      done = true;
      _p9Editing = null;
      const newVal = commit ? editor.value : oldVal;
      const changed = commit && String(newVal) !== String(oldVal);
      if (changed) {
        pushP9Undo();
        setP9CellValue(d, col.key, newVal);
      }
      wrap.remove();
      paintP9Cell(td, d, col);
      if (move === 'down' && rIdx < p9VisRows.length - 1) p9Sel = { active: true, r0: rIdx + 1, c0: cIdx, r1: rIdx + 1, c1: cIdx };
      else if (move === 'right' && cIdx < P9_GRID_COLS.length - 1) p9Sel = { active: true, r0: rIdx, c0: cIdx + 1, r1: rIdx, c1: cIdx + 1 };
      else p9Sel = { active: true, r0: rIdx, c0: cIdx, r1: rIdx, c1: cIdx };
      if (changed && (col.key === 'status' || col.key === 'ckNo' || col.key === 'code' || col.key === 'boxMark')) {
        syncP9UiAfterEdit(root);
      } else if (changed) {
        state.p9Dirty = true;
        rebuildP9DerivedViews();
        persistState();
        applyP9SelectionStyles(root);
      } else {
        applyP9SelectionStyles(root);
      }
    };
    _p9Editing = { finish };
    editor.focus();
    if (editor.select) editor.select();
    if (col.key === 'status') {
      editor.onchange = () => finish(true);
    }
    editor.onkeydown = e => {
      if (e.key === 'Enter') { e.preventDefault(); finish(true, 'down'); }
      else if (e.key === 'Tab') { e.preventDefault(); finish(true, 'right'); }
      else if (e.key === 'Escape') { e.preventDefault(); finish(false); }
    };
    editor.onblur = () => finish(true);
  }

  function renderP9StageTable(root) {
    const host = root.querySelector('#o-p9-stage');
    if (!host) return;
    const allRows = Array.isArray(state.p9DraftRows) ? state.p9DraftRows : [];
    if (!allRows.length) {
      p9VisRows = [];
      host.innerHTML = `<div class="empty-cell" style="padding:36px;">暂无数据</div>`;
      applyP9SelectionStyles(root);
      return;
    }
    const fMode = state.p9Filter || 'ALL';
    const q = U.cleanStr(state.p9Search || '').toLowerCase();
    const collapsed = state.p9CollapsedBoxes || {};
    const filtered = allRows.filter(d => {
      if (fMode === 'NO_CODE') {
        if (U.cleanStr(d.code) || d.status === 'accessory' || d.status === 'ignore') return false;
      } else if (fMode !== 'ALL' && d.status !== fMode) {
        return false;
      }
      if (q) {
        const hay = `${d.seq} ${d.code} ${d.name} ${d.spec} ${d.unit} ${d.purpose} ${d.ckNo} ${d.boxMark}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
    if (!filtered.length) {
      p9VisRows = [];
      host.innerHTML = `<div class="empty-cell" style="padding:28px;">无匹配项</div>`;
      applyP9SelectionStyles(root);
      return;
    }

    const boxMetaByKey = new Map((state.p9BoxHeaders || []).map(b => [b.boxKey, b]));
    const groups = [];
    const grpByKey = new Map();
    if (state.p9ShowBoxHeaders) {
      for (const d of filtered) {
        const gk = d.boxKey || '__UNBOXED__';
        if (!grpByKey.has(gk)) {
          const g = { key: gk, meta: boxMetaByKey.get(gk) || null, rawLabel: d.boxMark || '未分箱', rows: [] };
          grpByKey.set(gk, g);
          groups.push(g);
        }
        grpByKey.get(gk).rows.push(d);
      }
    } else {
      groups.push({ key: '__FLAT__', meta: null, rawLabel: '', rows: filtered });
    }

    p9VisRows = [];
    let bodyHtml = '';
    for (const g of groups) {
      const isCollapsed = Boolean(state.p9ShowBoxHeaders && collapsed[g.key]);
      const startVisIdx = p9VisRows.length;
      if (state.p9ShowBoxHeaders) {
        const allInBox = g.key === '__UNBOXED__' ? allRows.filter(x => !x.boxKey) : allRows.filter(x => x.boxKey === g.key);
        const rolled = computeRolledBoxStatus(allInBox);
        const rm = P9_STATUS_META[rolled.status] || P9_STATUS_META.ignore;
        const mInfo = g.meta ? `${g.meta.name || ''}${g.meta.pkg ? ` · ${g.meta.pkg}` : ''} · ` : '';
        bodyHtml += `<tr class="p9-box-hdr">
          <td colspan="${P9_GRID_COLS.length + 1}">
            <div style="display:flex;align-items:center;gap:8px;flex-wrap:wrap;">
              <button type="button" class="p9-box-tog" data-bk="${U.escHtml(g.key)}" style="border:none;background:transparent;cursor:pointer;font-weight:800;color:#0f172a;padding:0 2px;">${isCollapsed ? '▸' : '▾'} 📦 ${U.escHtml(mInfo)}${U.escHtml((g.meta && g.meta.rawBoxMark) || g.rawLabel)}</button>
              <span style="color:#475569;font-size:11px;">${g.rows.length} 项</span>
              ${rolled.label ? `<span style="padding:1px 7px;border-radius:999px;font-size:11px;font-weight:700;background:${rm.bg};color:${rm.fg};border:1px solid ${rm.bd};">${U.escHtml(rolled.label)}</span>` : ''}
              ${!isCollapsed ? `<button type="button" class="btn-sm p9-box-sel" data-r0="${startVisIdx}" data-r1="${startVisIdx + g.rows.length - 1}" style="height:20px;padding:0 7px;font-size:11px;margin-left:auto;">选整箱</button>` : ''}
            </div>
          </td>
        </tr>`;
      }
      if (!isCollapsed) {
        for (const d of g.rows) {
          const vIdx = p9VisRows.length;
          p9VisRows.push(d);
          const cellsHtml = P9_GRID_COLS.map((col, cIdx) => {
            const cls = [col.mono ? 'mono' : ''];
            let style = `min-width:${col.w}px;`;
            if (col.align) style += `text-align:${col.align};`;
            let txt = formatP9CellDisplay(d, col);
            let tip = '';
            if (col.key === 'status') {
              const m = P9_STATUS_META[d.status] || P9_STATUS_META.manual;
              style += `background-color:${m.bg};color:${m.fg};font-weight:700;`;
            } else if (col.key === 'code') {
              if (!U.cleanStr(d.code) && d.status !== 'accessory' && d.status !== 'ignore') {
                cls.push('warn-empty');
                txt = '待补';
              }
              if (d.hasStockOnScreen) tip = `现存 ${U.fmtNum(d.totalStock)}${d.p9Locs ? ` · P9:${d.p9Locs}` : ''}`;
            }
            return `<td data-r="${vIdx}" data-c="${cIdx}" class="${cls.filter(Boolean).join(' ')}" style="${style}"${tip ? ` title="${U.escHtml(tip)}"` : ''}>${U.escHtml(txt)}</td>`;
          }).join('');
          bodyHtml += `<tr data-r="${vIdx}"><td class="p9-rowidx" data-rowidx="${vIdx}">${U.escHtml(d.seq || String(vIdx + 1))}</td>${cellsHtml}</tr>`;
        }
      }
    }

    host.innerHTML = `<div class="p9-grid-wrap" data-wb-pan-wrap="1"><table class="p9-excel-grid" id="o-p9-grid-tbl">
      <thead><tr>
        <th data-corner="1">#</th>
        ${P9_GRID_COLS.map((col, cIdx) => `<th data-col="${cIdx}" style="min-width:${col.w}px;${col.align ? `text-align:${col.align};` : ''}">${U.escHtml(col.label)}</th>`).join('')}
      </tr></thead>
      <tbody id="o-p9-tbody">${bodyHtml}</tbody>
    </table></div>`;

    const tbl = host.querySelector('#o-p9-grid-tbl');
    const tbody = host.querySelector('#o-p9-tbody');
    const wrap = host.querySelector('.p9-grid-wrap');
    const blurActiveInput = () => {
      const ae = document.activeElement;
      if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) ae.blur();
    };
    const clearFillPreview = () => {
      tbody.querySelectorAll('td.fill-preview').forEach(el => el.classList.remove('fill-preview'));
    };
    const getFillBounds = (src, target) => {
      if (!src || !target) return null;
      let { rMin, rMax, cMin, cMax } = src;
      const dr = Math.max(0, target.r - rMax, rMin - target.r);
      const dc = Math.max(0, target.c - cMax, cMin - target.c);
      if (dr >= dc) {
        if (target.r > rMax) rMax = target.r; else if (target.r < rMin) rMin = target.r;
      } else {
        if (target.c > cMax) cMax = target.c; else if (target.c < cMin) cMin = target.c;
      }
      return { rMin, rMax, cMin, cMax };
    };
    const onMove = e => {
      if (!_p9DragState) return;
      const hit = document.elementFromPoint(e.clientX, e.clientY);
      const td = hit && hit.closest ? hit.closest('td[data-r][data-c]') : null;
      const th = hit && hit.closest ? hit.closest('th[data-col]') : null;
      const ri = hit && hit.closest ? hit.closest('td[data-rowidx]') : null;
      if (_p9DragState.mode === 'cell' && td) {
        p9Sel.r1 = Number(td.dataset.r);
        p9Sel.c1 = Number(td.dataset.c);
        applyP9SelectionStyles(root);
      } else if (_p9DragState.mode === 'row' && (ri || td)) {
        p9Sel.r1 = Number((ri || td).dataset.rowidx !== undefined ? (ri || td).dataset.rowidx : (ri || td).dataset.r);
        p9Sel.c1 = P9_GRID_COLS.length - 1;
        applyP9SelectionStyles(root);
      } else if (_p9DragState.mode === 'col' && (th || td)) {
        p9Sel.c1 = Number((th || td).dataset.col !== undefined ? (th || td).dataset.col : (th || td).dataset.c);
        p9Sel.r1 = p9VisRows.length - 1;
        applyP9SelectionStyles(root);
      } else if (_p9DragState.mode === 'fill' && td) {
        _p9DragState.fillTarget = { r: Number(td.dataset.r), c: Number(td.dataset.c) };
        clearFillPreview();
        const fb = getFillBounds(_p9DragState.fillSrc, _p9DragState.fillTarget);
        if (fb) {
          for (let r = fb.rMin; r <= fb.rMax; r++) {
            const trEl = tbody.querySelector(`tr[data-r="${r}"]`);
            if (!trEl) continue;
            for (let c = fb.cMin; c <= fb.cMax; c++) {
              const tdEl = trEl.querySelector(`td[data-c="${c}"]`);
              if (tdEl) tdEl.classList.add('fill-preview');
            }
          }
        }
      }
    };
    const onUp = () => {
      if (!_p9DragState) return;
      const st = _p9DragState;
      _p9DragState = null;
      window.removeEventListener('mousemove', onMove);
      window.removeEventListener('mouseup', onUp);
      if (wrap) wrap.classList.remove('no-select');
      clearFillPreview();
      if (st.mode === 'fill' && st.fillSrc && st.fillTarget) {
        const fb = getFillBounds(st.fillSrc, st.fillTarget);
        if (fb && (fb.rMin !== st.fillSrc.rMin || fb.rMax !== st.fillSrc.rMax || fb.cMin !== st.fillSrc.cMin || fb.cMax !== st.fillSrc.cMax)) {
          pushP9Undo();
          const srcH = st.fillSrc.rMax - st.fillSrc.rMin + 1;
          const srcW = st.fillSrc.cMax - st.fillSrc.cMin + 1;
          for (let r = fb.rMin; r <= fb.rMax; r++) {
            for (let c = fb.cMin; c <= fb.cMax; c++) {
              if (r >= st.fillSrc.rMin && r <= st.fillSrc.rMax && c >= st.fillSrc.cMin && c <= st.fillSrc.cMax) continue;
              const sr = st.fillSrc.rMin + ((r - st.fillSrc.rMin + srcH * 100) % srcH);
              const sc = st.fillSrc.cMin + ((c - st.fillSrc.cMin + srcW * 100) % srcW);
              const srcRow = p9VisRows[sr];
              const dstRow = p9VisRows[r];
              if (!srcRow || !dstRow) continue;
              setP9CellValue(dstRow, P9_GRID_COLS[c].key, srcRow[P9_GRID_COLS[sc].key]);
            }
          }
          p9Sel = { active: true, r0: fb.rMin, c0: fb.cMin, r1: fb.rMax, c1: fb.cMax };
          syncP9UiAfterEdit(root);
        }
      }
    };
    const startDrag = (mode, extra = {}) => {
      _p9DragState = { mode, ...extra };
      if (wrap) wrap.classList.add('no-select');
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    };

    const corner = tbl.querySelector('thead th[data-corner]');
    if (corner) corner.onclick = () => { blurActiveInput(); selectAllP9Grid(root); };
    tbl.querySelectorAll('thead th[data-col]').forEach(th => {
      th.addEventListener('mousedown', e => {
        if (e.button !== 0 || !p9VisRows.length || (U.isPanModeEnabled && U.isPanModeEnabled())) return;
        e.preventDefault();
        blurActiveInput();
        const c = Number(th.dataset.col);
        p9Sel = (e.shiftKey && p9Sel.active)
          ? { active: true, r0: 0, c0: p9Sel.c0, r1: p9VisRows.length - 1, c1: c }
          : { active: true, r0: 0, c0: c, r1: p9VisRows.length - 1, c1: c };
        applyP9SelectionStyles(root);
        startDrag('col');
      });
    });
    tbody.addEventListener('mousedown', e => {
      if (e.button !== 0 || _p9Editing || (U.isPanModeEnabled && U.isPanModeEnabled())) return;
      if (e.target.closest('.p9-fill-handle')) {
        const src = getP9SelBounds();
        if (!src) return;
        e.preventDefault();
        e.stopPropagation();
        startDrag('fill', { fillSrc: src, fillTarget: null });
        return;
      }
      const ri = e.target.closest('td[data-rowidx]');
      if (ri) {
        e.preventDefault();
        blurActiveInput();
        const r = Number(ri.dataset.rowidx);
        p9Sel = (e.shiftKey && p9Sel.active)
          ? { active: true, r0: p9Sel.r0, c0: 0, r1: r, c1: P9_GRID_COLS.length - 1 }
          : { active: true, r0: r, c0: 0, r1: r, c1: P9_GRID_COLS.length - 1 };
        applyP9SelectionStyles(root);
        startDrag('row');
        return;
      }
      const td = e.target.closest('td[data-r][data-c]');
      if (!td) return;
      e.preventDefault();
      blurActiveInput();
      const r = Number(td.dataset.r);
      const c = Number(td.dataset.c);
      p9Sel = (e.shiftKey && p9Sel.active)
        ? { active: true, r0: p9Sel.r0, c0: p9Sel.c0, r1: r, c1: c }
        : { active: true, r0: r, c0: c, r1: r, c1: c };
      applyP9SelectionStyles(root);
      startDrag('cell');
    });
    tbody.addEventListener('dblclick', e => {
      const td = e.target.closest('td[data-r][data-c]');
      if (!td) return;
      startP9CellEdit(root, Number(td.dataset.r), Number(td.dataset.c));
    });
    host.querySelectorAll('.p9-box-tog').forEach(btn => {
      btn.onclick = () => {
        const k = btn.dataset.bk;
        if (!state.p9CollapsedBoxes) state.p9CollapsedBoxes = {};
        state.p9CollapsedBoxes[k] = !state.p9CollapsedBoxes[k];
        renderP9StageTable(root);
      };
    });
    host.querySelectorAll('.p9-box-sel').forEach(btn => {
      btn.onclick = e => {
        e.stopPropagation();
        blurActiveInput();
        p9Sel = { active: true, r0: Number(btn.dataset.r0), c0: 0, r1: Number(btn.dataset.r1), c1: P9_GRID_COLS.length - 1 };
        applyP9SelectionStyles(root);
      };
    });
    applyP9SelectionStyles(root);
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
      if (!_p9KeysBound) {
        _p9KeysBound = true;
        const isP9ModalOpen = () => Array.from(document.querySelectorAll('.modal-overlay, #wb-mod-tools-modal')).some(el => {
          if (!el) return false;
          const st = getComputedStyle(el);
          return st.display !== 'none' && st.visibility !== 'hidden' && el.getClientRects().length > 0;
        });
        document.addEventListener('keydown', e => {
          if (WB.activeModId !== 'mod_ost' || state.subTab !== 'p9' || state.p9ViewMode !== 'stage' || _p9Editing) return;
          if (isP9ModalOpen()) return;
          const ae = document.activeElement;
          const inInput = ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT');
          if (inInput) return;
          const b = getP9SelBounds();
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
            e.preventDefault();
            undoP9Draft(this._root);
            return;
          }
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c' && b) {
            copyP9Selection();
            e.preventDefault();
            return;
          }
          if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'a') {
            e.preventDefault();
            selectAllP9Grid(this._root);
            return;
          }
          if (!b) return;
          if (e.key === 'Delete' || e.key === 'Backspace') {
            e.preventDefault();
            clearSelectedP9Cells(this._root);
          } else if (e.key === 'Enter' || e.key === 'F2') {
            e.preventDefault();
            startP9CellEdit(this._root, b.rAct, b.cAct);
          } else if (e.key === 'Escape') {
            clearP9Selection(this._root);
          } else if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].includes(e.key)) {
            e.preventDefault();
            const dr = e.key === 'ArrowDown' ? 1 : (e.key === 'ArrowUp' ? -1 : 0);
            const dc = e.key === 'ArrowRight' ? 1 : (e.key === 'ArrowLeft' ? -1 : 0);
            const nr = Math.max(0, Math.min(p9VisRows.length - 1, (e.shiftKey ? p9Sel.r1 : b.rAct) + dr));
            const nc = Math.max(0, Math.min(P9_GRID_COLS.length - 1, (e.shiftKey ? p9Sel.c1 : b.cAct) + dc));
            p9Sel = e.shiftKey
              ? { active: true, r0: b.rAct, c0: b.cAct, r1: nr, c1: nc }
              : { active: true, r0: nr, c0: nc, r1: nr, c1: nc };
            applyP9SelectionStyles(this._root);
          }
        });
        document.addEventListener('paste', e => {
          if (WB.activeModId !== 'mod_ost' || state.subTab !== 'p9' || state.p9ViewMode !== 'stage' || _p9Editing) return;
          if (isP9ModalOpen()) return;
          const ae = document.activeElement;
          if (ae && (ae.tagName === 'INPUT' || ae.tagName === 'TEXTAREA' || ae.tagName === 'SELECT')) return;
          const txt = e.clipboardData && e.clipboardData.getData('text/plain');
          if (txt && getP9SelBounds()) {
            e.preventDefault();
            pasteP9Range(txt, this._root);
          }
        });
      }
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
          p9DraftRows: Array.isArray(p.p9DraftRows) ? p.p9DraftRows : [],
          p9BoxHeaders: Array.isArray(p.p9BoxHeaders) ? p.p9BoxHeaders : [],
          p9Dirty: Boolean(p.p9Dirty),
          p9ViewMode: 'stage',
          p9Alerts: Array.isArray(p.p9Alerts) ? p.p9Alerts : [],
          p9LedgerStatus: p.p9LedgerStatus || null,
          p9Page: 1
        });
        ensureP9DraftFromLegacy();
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
