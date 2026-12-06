/**
 * HJF/OST 仓储可视化工作台 - 公共核心工具库 + 跨电脑实时运输存储引擎 (v1.1 实验隔离版)
 * 职责：
 * 1. Excel解析/强保前导0导出、分页防卡死表格渲染、一键TSV复制到动态表格
 * 2. 三层防丢实时运输引擎 (WB.Store)：
 *    - IndexedDB 浏览器大容库（刷新/重开/改代码永不丢）
 *    - 本机个人电脑硬盘 /api/state/<modId> 实时落盘
 *    - 私有独立实验 Gist (e0bcb71c5149d8d7b4467022047c2367) 分模块实时云运输（工作电脑 -> 云端 -> 自动回传落盘个人电脑）
 */
(function (global) {
  'use strict';

  const DEFAULT_LAB_GIST_ID = '6b517cffc6cf16186e8f244a081a2298';
  const IDB_NAME = 'wb_lab_exp_idb_v1';
  const IDB_STORE = 'modules';
  const CFG_KEY = 'wb_lab_exp_cloud_cfg';

  // --- IndexedDB 轻量封装 ---
  function openIDB() {
    return new Promise((resolve, reject) => {
      const req = indexedDB.open(IDB_NAME, 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains(IDB_STORE)) {
          req.result.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function idbGet(key) {
    try {
      const db = await openIDB();
      return await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readonly');
        const req = tx.objectStore(IDB_STORE).get(key);
        req.onsuccess = () => resolve(req.result || null);
        req.onerror = () => reject(req.error);
      });
    } catch { return null; }
  }

  async function idbSet(key, val) {
    try {
      const db = await openIDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).put(val, key);
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error);
      });
    } catch (e) { console.warn('[IDB] save failed', e); }
  }

  // --- 沙箱安全内存兜底（公司电脑禁用 localStorage/IndexedDB 时也 0 报错运行） ---
  let memCloudCfg = { gistId: DEFAULT_LAB_GIST_ID, token: '' };

  function sanitizeCloudCfg(rawGistId, rawToken) {
    let gistId = String(rawGistId || '').trim();
    let token = String(rawToken || '').trim();
    let fixed = false;
    // 防误填：如果把 GitHub Token (ghp_/github_pat_/gho_) 填进了 Gist ID 框，自动移回 Token 框并恢复默认 Gist ID
    if (/^(ghp_|github_pat_|gho_|ghu_|ghs_)/i.test(gistId)) {
      if (!token) token = gistId;
      gistId = DEFAULT_LAB_GIST_ID;
      fixed = true;
    }
    // 支持直接粘贴完整 Gist 网址，自动提取尾部 20-40 位十六进制 ID
    if (gistId.includes('/')) {
      const m = gistId.match(/([a-f0-9]{20,40})(?:\/?$|[?#])/i);
      if (m) {
        gistId = m[1];
        fixed = true;
      }
    }
    if (!gistId || gistId === 'e0bcb71c5149d8d7b4467022047c2367' || !/^[a-f0-9]{20,40}$/i.test(gistId)) {
      if (gistId !== DEFAULT_LAB_GIST_ID) fixed = true;
      gistId = DEFAULT_LAB_GIST_ID;
    }
    return { gistId, token, fixed };
  }

  function getCloudCfg() {
    try {
      const raw = localStorage.getItem(CFG_KEY);
      const hjfTok = localStorage.getItem('hjf_gist_token_v1') || '';
      const hjfGist = localStorage.getItem('hjf_gist_id_v1') || '';
      if (raw) {
        const parsed = JSON.parse(raw);
        const savedId = parsed.gistId && parsed.gistId !== 'e0bcb71c5149d8d7b4467022047c2367'
          ? parsed.gistId
          : (hjfGist || DEFAULT_LAB_GIST_ID);
        const clean = sanitizeCloudCfg(savedId, parsed.token || hjfTok || '');
        memCloudCfg = { gistId: clean.gistId, token: clean.token };
        if (clean.fixed) {
          try { localStorage.setItem(CFG_KEY, JSON.stringify(memCloudCfg)); } catch {}
        }
      } else {
        const clean = sanitizeCloudCfg(hjfGist || DEFAULT_LAB_GIST_ID, hjfTok || '');
        memCloudCfg = { gistId: clean.gistId, token: clean.token };
      }
    } catch { /* 公司沙箱禁用 localStorage 时自动使用内存态 */ }
    return { ...memCloudCfg };
  }

  function saveCloudCfg(cfg) {
    const clean = sanitizeCloudCfg(cfg && cfg.gistId, cfg && cfg.token);
    memCloudCfg = {
      gistId: clean.gistId,
      token: clean.token
    };
    try {
      localStorage.setItem(CFG_KEY, JSON.stringify(memCloudCfg));
    } catch { /* 沙箱无痕模式：仅保留在当前会话内存，不写公司磁盘 */ }
    return { ...memCloudCfg, fixed: clean.fixed };
  }

  async function clearBrowserTraces() {
    try { localStorage.removeItem(CFG_KEY); } catch {}
    try { localStorage.removeItem('wb_lab_exp_active_tab'); } catch {}
    try {
      const db = await openIDB();
      await new Promise(resolve => {
        const tx = db.transaction(IDB_STORE, 'readwrite');
        tx.objectStore(IDB_STORE).clear();
        tx.oncomplete = () => resolve();
        tx.onerror = () => resolve();
      });
    } catch {}
    memCloudCfg = { gistId: DEFAULT_LAB_GIST_ID, token: '' };
  }

  function setSyncPill(text, tone = 'ok') {
    const el = document.getElementById('wb-sync-pill');
    if (!el) return;
    const colors = {
      ok: 'background:#166534;color:#dcfce7;',
      syncing: 'background:#b45309;color:#fef3c7;',
      local: 'background:#1e40af;color:#dbeafe;',
      err: 'background:#991b1b;color:#fee2e2;'
    };
    el.setAttribute('style', `cursor:pointer;padding:4px 10px;border-radius:999px;font-size:11.5px;font-weight:600;${colors[tone] || colors.local}`);
    el.textContent = text;
  }

  const pushTimers = {};
  const isLocalHost = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
  const LOCAL_ONLY_MODS_KEY = 'wb_lab_local_only_mods_v1';

  let d1CheckPromise = null;
  let d1Available = false;

  async function checkD1Available() {
    if (isLocalHost || location.protocol === 'file:') return false;
    if (d1CheckPromise) return d1CheckPromise;
    d1CheckPromise = (async () => {
      try {
        const r = await fetch('/api/data', { credentials: 'same-origin' });
        if (r.ok) {
          const j = await r.json();
          if (j && j.ok && j.backend === 'd1' && j.bound) {
            d1Available = true;
            setSyncPill(`🟢 D1 后端云库已直连 (${(j.items || []).length}项)`, 'ok');
            return true;
          }
        }
      } catch { /* fallback to Gist/local */ }
      d1Available = false;
      return false;
    })();
    return d1CheckPromise;
  }

  function getLocalOnlyMods() {
    try {
      const arr = JSON.parse(localStorage.getItem(LOCAL_ONLY_MODS_KEY) || '[]');
      return Array.isArray(arr) ? arr : [];
    } catch { return []; }
  }

  function isLocalOnlyMod(modId) {
    return getLocalOnlyMods().includes(modId);
  }

  // 页面加载后静默探测 D1 后端可用性
  if (typeof window !== 'undefined' && !isLocalHost && location.protocol !== 'file:') {
    window.addEventListener('DOMContentLoaded', () => { checkD1Available(); });
  }

  const Store = {
    getCloudCfg,
    saveCloudCfg,
    clearBrowserTraces,
    checkD1Available,
    isD1Active: () => d1Available,
    getLocalOnlyMods,
    isLocalOnlyMod,

    /** 保存单个模块状态：优先直连 Cloudflare D1 后端，兼顾本机 IndexedDB 缓存与旧 Gist 兜底 */
    async save(modId, payload) {
      if (Undo && !Undo.applying) Undo.record(modId, payload);
      const wrapped = { ...payload, _updatedAt: Date.now() };
      await idbSet(modId, wrapped);

      if (isLocalOnlyMod(modId)) {
        const t = new Date().toTimeString().slice(0, 8);
        setSyncPill(`🔵 仅本地保存 ${t}（该板块未入云端）`, 'local');
        return;
      }

      // 0. 优先直连 Cloudflare D1 后端（登录即自动同步，无需任何 Gist Token）
      if (await checkD1Available()) {
        setSyncPill('🟡 正在保存至 D1 后端云库...', 'syncing');
        clearTimeout(pushTimers[modId]);
        pushTimers[modId] = setTimeout(async () => {
          try {
            const res = await fetch(`/api/data/${encodeURIComponent(modId)}`, {
              method: 'PUT',
              credentials: 'same-origin',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify(wrapped)
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const t = new Date().toTimeString().slice(0, 8);
            setSyncPill(`🟢 已实时存入 D1 后端 ${t}`, 'ok');
          } catch (e) {
            setSyncPill('🔴 D1 写入失败（已存本机缓存）', 'err');
            console.warn('[D1 Push]', e);
          }
        }, 800);
        return;
      }

      setSyncPill('🟡 正在实时运输至私有云库...', 'syncing');

      // 1. 若在个人电脑本地服务运行，直接落盘 lab_data/<modId>.json
      if (isLocalHost) {
        try {
          const r = await fetch(`/api/state/${modId}`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(wrapped)
          });
          if (r.ok) {
            const t = new Date().toTimeString().slice(0, 8);
            setSyncPill(`🟢 已落盘本机并同步云端 ${t}`, 'ok');
            return;
          }
        } catch { /* fallback to direct Gist */ }
      }

      // 2. 旧版 Gist 兜底（仅在非 D1 环境如 github.io 时生效）
      const { gistId, token } = getCloudCfg();
      if (gistId && token) {
        clearTimeout(pushTimers[modId]);
        pushTimers[modId] = setTimeout(async () => {
          try {
            const payloadStr = JSON.stringify(wrapped);
            if (payloadStr.length > 1500000) {
              const t = new Date().toTimeString().slice(0, 8);
              setSyncPill(`🔵 大表已存本机缓存 ${t}（跳过云端防卡顿）`, 'local');
              return;
            }
            const res = await fetch(`https://api.github.com/gists/${gistId}`, {
              method: 'PATCH',
              headers: {
                'Authorization': `Bearer ${token}`,
                'Accept': 'application/vnd.github+json',
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                files: { [`${modId}.json`]: { content: payloadStr } }
              })
            });
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const t = new Date().toTimeString().slice(0, 8);
            setSyncPill(`🟢 已实时运输至私有云库 ${t}`, 'ok');
          } catch (e) {
            setSyncPill('🔴 云运输失败（已存本机缓存）', 'err');
            console.warn('[Gist Push]', e);
          }
        }, 1200);
      } else {
        const t = new Date().toTimeString().slice(0, 8);
        setSyncPill(`🔵 已存本机浏览器 ${t}（点此绑定云运输）`, 'local');
      }
    },

    /** 加载单个模块状态：D1 后端优先，自动与本地 IndexedDB 对比取最新 */
    async load(modId) {
      if (Undo && Undo._pendingRestore && Undo._pendingRestore.modId === modId) {
        const restored = Undo._pendingRestore.data;
        Undo._pendingRestore = null;
        return restored;
      }
      let best = await idbGet(modId);

      // 0. D1 后端直连读取
      if (!isLocalOnlyMod(modId) && await checkD1Available()) {
        try {
          const r = await fetch(`/api/data/${encodeURIComponent(modId)}`, { credentials: 'same-origin' });
          if (r.ok) {
            const j = await r.json();
            if (j && j.ok && j.exists && j.data) {
              const remoteTs = j.data._updatedAt || j.updatedAt || 0;
              if (!best || remoteTs >= (best._updatedAt || 0)) {
                best = j.data;
                await idbSet(modId, best);
              }
            }
          }
        } catch { /* ignore */ }
        if (best && Undo) Undo.seed(modId, best);
        return best;
      }

      // 1. 尝试从本机个人电脑硬盘拉取
      if (isLocalHost) {
        try {
          const r = await fetch(`/api/state/${modId}`);
          if (r.ok) {
            const j = await r.json();
            if (j.ok && j.data && (!best || (j.data._updatedAt || 0) > (best._updatedAt || 0))) {
              best = j.data;
              await idbSet(modId, best);
            }
          }
        } catch { /* ignore */ }
      }

      // 2. 旧版 Gist 兜底
      const { gistId, token } = getCloudCfg();
      if (!isLocalHost && gistId && token) {
        try {
          const r = await fetch(`https://api.github.com/gists/${gistId}`, {
            headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/vnd.github+json' }
          });
          if (r.ok) {
            const gist = await r.json();
            const f = gist.files && gist.files[`${modId}.json`];
            if (f) {
              const txt = f.truncated && f.raw_url ? await (await fetch(f.raw_url)).text() : f.content;
              const remote = JSON.parse(txt);
              if (!best || (remote._updatedAt || 0) > (best._updatedAt || 0)) {
                best = remote;
                await idbSet(modId, best);
              }
            }
          }
        } catch { /* ignore */ }
      }
      if (best && Undo) Undo.seed(modId, best);
      return best;
    },

    /** 手动一键从云端拉取全部最新模块数据（D1 后端优先） */
    async pullAllFromCloud() {
      setSyncPill('🟡 正在从云端拉取最新数据...', 'syncing');
      const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
      const timer = ctrl ? setTimeout(() => ctrl.abort(), 25000) : null;
      try {
        if (await checkD1Available()) {
          const listRes = await fetch('/api/data', {
            credentials: 'same-origin',
            signal: ctrl ? ctrl.signal : undefined
          });
          if (!listRes.ok) throw new Error(`D1 HTTP ${listRes.status}`);
          const listJson = await listRes.json();
          const items = Array.isArray(listJson.items) ? listJson.items : [];
          const updated = [];
          for (const it of items) {
            const k = it.mod_key;
            if (!/^mod_[a-z0-9_]+$/.test(k)) continue;
            const r = await fetch(`/api/data/${encodeURIComponent(k)}`, {
              credentials: 'same-origin',
              signal: ctrl ? ctrl.signal : undefined
            });
            if (!r.ok) continue;
            const j = await r.json();
            if (j && j.ok && j.exists && j.data) {
              await idbSet(k, j.data);
              updated.push(k);
            }
          }
          setSyncPill(`🟢 已从 D1 后端同步 ${updated.length} 个模块`, 'ok');
          return updated;
        }
        if (isLocalHost) {
          const r = await fetch('/api/sync/pull', { method: 'POST', signal: ctrl ? ctrl.signal : undefined });
          if (!r.ok) throw new Error(`HTTP ${r.status}`);
          const j = await r.json();
          setSyncPill(`🟢 已同步云端至本机硬盘 (${(j.updated || []).length}项更新)`, 'ok');
          return j.updated || [];
        }
        const { gistId, token } = getCloudCfg();
        if (!token) throw new Error('请先在下方填写 GitHub Token（ghp_ 开头）');
        if (!gistId) throw new Error('私有 Gist ID 为空');
        const r = await fetch(`https://api.github.com/gists/${gistId}`, {
          headers: { 'Authorization': `Bearer ${token}`, 'Accept': 'application/vnd.github+json' },
          signal: ctrl ? ctrl.signal : undefined
        });
        if (!r.ok) {
          if (r.status === 401) throw new Error('HTTP 401（GitHub Token 无效或已过期）');
          if (r.status === 404) throw new Error('HTTP 404（Gist ID 不正确或该 Token 无 gist 权限）');
          throw new Error(`HTTP ${r.status}`);
        }
        const gist = await r.json();
        const updated = [];
        for (const [fname, f] of Object.entries(gist.files || {})) {
          if (!/^mod_[a-z0-9_]+\.json$/.test(fname)) continue;
          const modId = fname.replace(/\.json$/, '');
          const txt = f.truncated && f.raw_url
            ? await (await fetch(f.raw_url, { signal: ctrl ? ctrl.signal : undefined })).text()
            : f.content;
          await idbSet(modId, JSON.parse(txt));
          updated.push(modId);
        }
        setSyncPill(`🟢 已从私有云库拉取 ${updated.length} 个模块`, 'ok');
        return updated;
      } catch (err) {
        const msg = err && err.name === 'AbortError'
          ? '连接超时（请检查网络）'
          : (err && err.message ? err.message : '网络异常');
        setSyncPill(`🔴 拉取失败: ${msg}`, 'err');
        throw new Error(msg);
      } finally {
        if (timer) clearTimeout(timer);
      }
    },

    /** 一次性工具：把旧 GitHub Gist 里的全部模块 + HJF 数据一键搬进 Cloudflare D1 后端 */
    async migrateFromGistToD1(rawGistId, rawToken) {
      if (!(await checkD1Available())) {
        throw new Error('当前未连接到 D1 后端，请在 Cloudflare Pages 正式网址执行迁移');
      }
      const clean = sanitizeCloudCfg(rawGistId, rawToken);
      if (!clean.token) throw new Error('请先填写旧的 GitHub Token（仅用于本次一次性迁移）');
      setSyncPill('🟡 正在从旧 Gist 迁移数据至 D1...', 'syncing');
      const r = await fetch(`https://api.github.com/gists/${clean.gistId}`, {
        headers: { 'Authorization': `Bearer ${clean.token}`, 'Accept': 'application/vnd.github+json' }
      });
      if (!r.ok) throw new Error(`读取旧 Gist 失败 HTTP ${r.status}`);
      const gist = await r.json();
      const migrated = [];
      for (const [fname, f] of Object.entries(gist.files || {})) {
        const isMod = /^mod_[a-z0-9_]+\.json$/.test(fname);
        const isHjf = fname === 'hjf_ledger_db.json';
        if (!isMod && !isHjf) continue;
        const key = fname.replace(/\.json$/, '');
        const txt = f.truncated && f.raw_url ? await (await fetch(f.raw_url)).text() : f.content;
        if (!txt) continue;
        const parsed = JSON.parse(txt);
        const putRes = await fetch(`/api/data/${encodeURIComponent(key)}`, {
          method: 'PUT',
          credentials: 'same-origin',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(parsed)
        });
        if (!putRes.ok) throw new Error(`写入 D1(${key}) 失败 HTTP ${putRes.status}`);
        if (isMod) await idbSet(key, parsed);
        migrated.push(key);
      }
      setSyncPill(`🟢 已迁移 ${migrated.length} 项数据至 D1 后端`, 'ok');
      return migrated;
    }
  };

  const Utils = {
    cleanStr(val) {
      if (val === null || val === undefined) return '';
      const s = String(val).replace(/\u00a0/g, ' ').trim();
      return s.toLowerCase() === 'nan' ? '' : s;
    },

    formatCode(val, force11 = false) {
      let s = Utils.cleanStr(val).replace(/[\r\n\s]+/g, '').replace(/^'+/, '').replace(/\.0$/, '');
      if (/^\d+$/.test(s)) {
        if (force11 && s.length < 11) {
          s = s.padStart(11, '0');
        } else if (s.length === 10 && '356789'.includes(s[0])) {
          s = '0' + s;
        }
      }
      return s;
    },

    formatDate(val) {
      if (val === null || val === undefined || val === '') return '';
      if (typeof val === 'number' && val > 20000 && val < 80000) {
        const d = new Date(Math.round((val - 25569) * 86400 * 1000));
        if (!isNaN(d.getTime())) return d.toISOString().slice(0, 10);
      }
      const s = Utils.cleanStr(val)
        .replace(/年|月/g, '-')
        .replace(/日/g, '')
        .replace(/[\/.]/g, '-');
      // YYYY-M-D
      const m1 = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (m1) {
        return `${m1[1]}-${m1[2].padStart(2, '0')}-${m1[3].padStart(2, '0')}`;
      }
      // SheetJS raw:false 美式短日期 M-D-YY 或 M-D-YYYY
      const m2 = s.match(/^(\d{1,2})-(\d{1,2})-(\d{2,4})(?:\s|$)/);
      if (m2) {
        const yr = m2[3].length === 2 ? `20${m2[3]}` : m2[3];
        return `${yr}-${m2[1].padStart(2, '0')}-${m2[2].padStart(2, '0')}`;
      }
      return s;
    },

    parseNum(val) {
      if (typeof val === 'number') return isNaN(val) ? 0 : val;
      const s = Utils.cleanStr(val).replace(/,/g, '');
      const n = parseFloat(s);
      return isNaN(n) ? 0 : n;
    },

    fmtNum(val) {
      const n = Math.round(Utils.parseNum(val) * 1e6) / 1e6;
      if (Math.abs(n) < 1e-9) return '0';
      return String(n);
    },

    escHtml(s) {
      return String(s ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;');
    },

    async readSpreadsheet(file) {
      const buf = await file.arrayBuffer();
      const headText = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(buf.slice(0, 2048))).toLowerCase();
      if (headText.includes('<html') || headText.includes('<table')) {
        let fullText = new TextDecoder('utf-8', { fatal: false }).decode(new Uint8Array(buf));
        // 兼容 ERP 导出的 GBK/GB18030 编码 HTML 伪装 .xls
        if ((fullText.match(/\uFFFD/g) || []).length >= 3) {
          try {
            fullText = new TextDecoder('gb18030', { fatal: false }).decode(new Uint8Array(buf));
          } catch { /* fallback to utf-8 */ }
        }
        const doc = new DOMParser().parseFromString(fullText, 'text/html');
        const tables = Array.from(doc.querySelectorAll('table'));
        const sheets = {};
        const sheetNames = [];
        tables.forEach((tbl, idx) => {
          const name = `HTML表_${idx + 1}`;
          const rows = Array.from(tbl.querySelectorAll('tr')).map(tr =>
            Array.from(tr.querySelectorAll('th,td')).map(td => Utils.cleanStr(td.textContent))
          );
          if (rows.length > 0) {
            sheetNames.push(name);
            sheets[name] = rows;
          }
        });
        return { sheetNames, sheets, fileName: file.name };
      }

      const wb = XLSX.read(buf, { type: 'array', raw: false, cellDates: false, cellStyles: true });
      const sheets = {};
      wb.SheetNames.forEach(name => {
        const ws = wb.Sheets[name];
        if (ws && ws['!ref']) {
          const orig = XLSX.utils.decode_range(ws['!ref']);
          // 防止 WPS/Excel 误带整列格式导致 !ref 虚胖为 A1:N1048576，拖垮浏览器内存与卡顿
          if ((orig.e.r - orig.s.r) > 5000 || (orig.e.c - orig.s.c) > 100) {
            let minR = Infinity, maxR = -1, minC = Infinity, maxC = -1;
            for (const k of Object.keys(ws)) {
              if (k.charCodeAt(0) === 33) continue;
              const cell = ws[k];
              if (!cell || (cell.v === undefined && cell.w === undefined && cell.f === undefined)) continue;
              const pos = XLSX.utils.decode_cell(k);
              if (pos.r < minR) minR = pos.r;
              if (pos.r > maxR) maxR = pos.r;
              if (pos.c < minC) minC = pos.c;
              if (pos.c > maxC) maxC = pos.c;
            }
            if (maxR >= minR && maxC >= minC) {
              ws['!ref'] = XLSX.utils.encode_range({ s: { r: minR, c: minC }, e: { r: maxR, c: maxC } });
            }
          }
        }
        sheets[name] = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
      });

      // 自动吸取原 .xlsx 表格的真实样式模板（字体/字号/田字格框线/底色/对齐/行高/列宽），供导出时 100% 原样复刻
      if (global.ExcelJS && /\.xlsx$/i.test(file.name || '')) {
        const activeMod = (global.WB && global.WB.activeModId) || 'default';
        (async () => {
          try {
            const ejWb = new global.ExcelJS.Workbook();
            await ejWb.xlsx.load(buf.slice(0));
            const clonePlain = obj => { try { return obj ? JSON.parse(JSON.stringify(obj)) : null; } catch { return null; } };
            const tplSheets = {};
            let defaultTpl = null;
            ejWb.worksheets.forEach(ews => {
              const colCount = Math.min(Math.max(ews.columnCount || 0, 1), 80);
              const colWidths = [];
              for (let c = 1; c <= colCount; c++) {
                const col = ews.getColumn(c);
                colWidths.push(col && col.width ? Number(col.width) : 0);
              }
              const r1 = ews.getRow(1);
              const r2 = ews.rowCount >= 2 ? ews.getRow(2) : r1;
              const sanitizeFont = (f, maxSz, forceBold) => {
                if (!f) return null;
                const copy = clonePlain(f);
                if (!copy) return null;
                if (copy.size && copy.size > maxSz) copy.size = maxSz;
                if (forceBold !== undefined) copy.bold = forceBold;
                return copy;
              };
              const r1IsBanner = r1 && r1.getCell(1) && r1.getCell(1).font && Number(r1.getCell(1).font.size) > 15;
              const hdrRowRef = r1IsBanner ? null : r1;
              const headerCells = [];
              const dataCells = [];
              for (let c = 1; c <= colCount; c++) {
                const hc = hdrRowRef ? hdrRowRef.getCell(c) : null;
                const dc = r2.getCell(c);
                headerCells.push({
                  font: hc ? sanitizeFont(hc.font, 12, true) : null,
                  fill: hc ? clonePlain(hc.fill) : null,
                  alignment: hc ? clonePlain(hc.alignment) : null,
                  border: hc ? clonePlain(hc.border) : null
                });
                dataCells.push({
                  font: sanitizeFont(dc.font, 11),
                  fill: clonePlain(dc.fill),
                  alignment: clonePlain(dc.alignment),
                  border: clonePlain(dc.border),
                  numFmt: dc.numFmt || ''
                });
              }
              const rawHdrH = hdrRowRef && hdrRowRef.height ? Number(hdrRowRef.height) : 0;
              const rawDataH = r2 && r2.height ? Number(r2.height) : 0;
              const tpl = {
                colWidths,
                headerHeight: (rawHdrH >= 14 && rawHdrH <= 36) ? rawHdrH : 0,
                dataRowHeight: (rawDataH >= 14 && rawDataH <= 32) ? rawDataH : 0,
                headerCells,
                dataCells
              };
              tplSheets[ews.name] = tpl;
              if (!defaultTpl) defaultTpl = tpl;
            });
            if (defaultTpl) {
              global._wbExcelStyleTemplates = global._wbExcelStyleTemplates || new Map();
              global._wbExcelStyleTemplates.set(activeMod, { sheets: tplSheets, defaultSheet: defaultTpl, fileName: file.name });
            }
          } catch (_) { /* 非标准 xlsx 静默跳过样式吸取 */ }
        })();
      }

      return { sheetNames: wb.SheetNames, sheets, fileName: file.name, wb };
    },

    exportWorkbook(sheetConfigs, fileName) {
      const modId = global.WB && global.WB.activeModId;
      const fmt = Format.get(modId);
      const tplPack = global._wbExcelStyleTemplates && global._wbExcelStyleTemplates.get(modId);

      // 优先使用本地化 ExcelJS 导出（完整保留原表字体/田字格框线/固定行高/列宽/底色/对齐 + 编码前导0锁定）
      if (global.ExcelJS) {
        (async () => {
          try {
            const ejWb = new global.ExcelJS.Workbook();
            const thinBorder = {
              top: { style: 'thin', color: { argb: 'FF000000' } },
              bottom: { style: 'thin', color: { argb: 'FF000000' } },
              left: { style: 'thin', color: { argb: 'FF000000' } },
              right: { style: 'thin', color: { argb: 'FF000000' } }
            };
            const visualLen = s => {
              let n = 0;
              const str = String(s ?? '');
              for (let i = 0; i < str.length; i++) n += str.charCodeAt(i) > 127 ? 2 : 1;
              return n;
            };
            const toArgb = hex => {
              if (!hex) return undefined;
              const clean = String(hex).replace('#', '').trim().toUpperCase();
              return clean.length === 6 ? 'FF' + clean : (clean.length === 8 ? clean : undefined);
            };

            sheetConfigs.forEach(cfg => {
              const sheetName = String(cfg.name || 'Sheet1').slice(0, 31);
              const ws = ejWb.addWorksheet(sheetName);
              const tpl = tplPack ? (tplPack.sheets[cfg.name] || tplPack.defaultSheet) : null;
              const headers = Array.isArray(cfg.headers) ? cfg.headers : [];
              const rows = Array.isArray(cfg.rows) ? cfg.rows : [];
              const textCols = new Set(cfg.textCols || []);
              const numCols = new Set(cfg.numCols || []);
              const colCount = headers.length;

              // 计算并设置列宽（优先：显式 colWidths > 原表列宽 > 智能自适应列宽）
              const autoWidths = new Array(colCount).fill(10);
              for (let c = 0; c < colCount; c++) {
                autoWidths[c] = Math.max(autoWidths[c], Math.min(visualLen(headers[c]) + 4, 36));
              }
              const sampleLen = Math.min(rows.length, 200);
              for (let r = 0; r < sampleLen; r++) {
                const row = rows[r] || [];
                for (let c = 0; c < colCount; c++) {
                  const len = visualLen(row[c]) + 3;
                  if (len > autoWidths[c]) autoWidths[c] = Math.min(len, 42);
                }
              }
              ws.columns = headers.map((_, c) => {
                let w = autoWidths[c];
                if (cfg.colWidths && cfg.colWidths[c]) w = cfg.colWidths[c];
                else if (tpl && tpl.colWidths && tpl.colWidths[c] > 0) w = tpl.colWidths[c];
                return { width: Math.max(8, Math.min(w, 48)) };
              });

              const hdrHeight = (fmt && fmt.enabled && Number(fmt.rowHeight) > 0)
                ? Number(fmt.rowHeight)
                : ((tpl && tpl.headerHeight > 0) ? tpl.headerHeight : 22);
              const dataHeight = (fmt && fmt.enabled && Number(fmt.rowHeight) > 0)
                ? Number(fmt.rowHeight)
                : ((tpl && tpl.dataRowHeight > 0) ? tpl.dataRowHeight : 20);

              // 写入表头行
              const hdrRow = ws.addRow(headers.map(h => String(h ?? '')));
              hdrRow.height = hdrHeight;
              for (let c = 0; c < colCount; c++) {
                const cell = hdrRow.getCell(c + 1);
                const tHdr = tpl && tpl.headerCells && tpl.headerCells[c];
                if (fmt && fmt.enabled) {
                  cell.font = {
                    name: fmt.fontName || '宋体',
                    size: Number(fmt.fontSize) || 11,
                    bold: true,
                    color: toArgb(fmt.color) ? { argb: toArgb(fmt.color) } : undefined
                  };
                  cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: false };
                  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
                  cell.border = fmt.border === false ? undefined : thinBorder;
                } else if (tHdr && (tHdr.font || tHdr.fill || tHdr.border)) {
                  cell.font = tHdr.font || { name: '宋体', size: 11, bold: true };
                  if (tHdr.fill) cell.fill = tHdr.fill;
                  else cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
                  cell.alignment = tHdr.alignment || { horizontal: 'center', vertical: 'middle', wrapText: false };
                  cell.border = tHdr.border || thinBorder;
                } else {
                  cell.font = { name: '宋体', size: 11, bold: true };
                  cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: false };
                  cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFEEF2FF' } };
                  cell.border = thinBorder;
                }
              }

              // 写入数据行
              for (let r = 0; r < rows.length; r++) {
                const rawRow = rows[r] || [];
                const vals = [];
                for (let c = 0; c < colCount; c++) {
                  const v = rawRow[c] ?? '';
                  const s = String(v);
                  if (textCols.has(c) || /^0\d+$/.test(s.trim())) {
                    vals.push(s);
                  } else if (numCols.has(c) && s.trim() !== '' && !isNaN(Number(s))) {
                    vals.push(Number(s));
                  } else {
                    vals.push(v);
                  }
                }
                const exRow = ws.addRow(vals);
                exRow.height = dataHeight;
                for (let c = 0; c < colCount; c++) {
                  const cell = exRow.getCell(c + 1);
                  const tData = tpl && tpl.dataCells && tpl.dataCells[c];
                  const cFmt = (fmt && fmt.enabled && Array.isArray(fmt.colStyles) && fmt.colStyles[c]) ? fmt.colStyles[c] : fmt;
                  if (fmt && fmt.enabled) {
                    cell.font = {
                      name: (cFmt && cFmt.fontName) || fmt.fontName || '宋体',
                      size: Number((cFmt && cFmt.fontSize) || fmt.fontSize) || 11,
                      bold: !!(cFmt && cFmt.bold),
                      color: toArgb(cFmt && cFmt.color) ? { argb: toArgb(cFmt.color) } : undefined
                    };
                    cell.alignment = {
                      horizontal: (cFmt && cFmt.align) || fmt.align || 'left',
                      vertical: 'middle',
                      wrapText: (cFmt && cFmt.wrapText === true) ? true : false
                    };
                    if (cFmt && cFmt.bgColor && toArgb(cFmt.bgColor)) {
                      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: toArgb(cFmt.bgColor) } };
                    }
                    const wantB = (cFmt && typeof cFmt.border === 'boolean') ? cFmt.border : (fmt.border !== false);
                    if (wantB) cell.border = thinBorder;
                  } else if (tData && (tData.font || tData.alignment || tData.border || tData.fill)) {
                    cell.font = tData.font || { name: '宋体', size: 11 };
                    cell.alignment = tData.alignment
                      ? { ...tData.alignment, vertical: tData.alignment.vertical || 'middle', wrapText: !!tData.alignment.wrapText }
                      : { horizontal: 'left', vertical: 'middle', wrapText: false };
                    if (tData.fill) cell.fill = tData.fill;
                    cell.border = tData.border || thinBorder;
                  } else {
                    cell.font = { name: '宋体', size: 11 };
                    cell.alignment = { horizontal: 'left', vertical: 'middle', wrapText: false };
                    cell.border = thinBorder;
                  }
                  const sVal = String(rawRow[c] ?? '').trim();
                  if (textCols.has(c) || /^0\d+$/.test(sVal)) {
                    cell.numFmt = '@';
                  }
                }
              }
            });

            const outBuf = await ejWb.xlsx.writeBuffer();
            const blob = new Blob([outBuf], { type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
            const url = URL.createObjectURL(blob);
            const a = document.createElement('a');
            a.href = url;
            a.download = fileName;
            document.body.appendChild(a);
            a.click();
            setTimeout(() => { a.remove(); URL.revokeObjectURL(url); }, 1500);
          } catch (err) {
            console.warn('[ExcelJS export fallback]', err);
            // 极端异常时回退 SheetJS 保底
            const wb = XLSX.utils.book_new();
            sheetConfigs.forEach(cfg => {
              const ws = XLSX.utils.aoa_to_sheet([cfg.headers, ...cfg.rows]);
              XLSX.utils.book_append_sheet(wb, ws, cfg.name.slice(0, 31));
            });
            XLSX.writeFile(wb, fileName);
          }
        })();
        return;
      }

      const wb = XLSX.utils.book_new();
      sheetConfigs.forEach(cfg => {
        const aoa = [cfg.headers, ...cfg.rows];
        const ws = XLSX.utils.aoa_to_sheet(aoa);
        const textCols = new Set(cfg.textCols || []);
        const numCols = new Set(cfg.numCols || []);
        for (let r = 1; r < aoa.length; r++) {
          for (let c = 0; c < cfg.headers.length; c++) {
            const addr = XLSX.utils.encode_cell({ r, c });
            const cell = ws[addr];
            if (!cell) continue;
            if (textCols.has(c)) { cell.t = 's'; cell.v = String(cell.v ?? ''); cell.z = '@'; }
            else if (numCols.has(c) && cell.v !== '' && !isNaN(Number(cell.v))) { cell.t = 'n'; cell.v = Number(cell.v); }
          }
        }
        if (cfg.colWidths) ws['!cols'] = cfg.colWidths.map(w => ({ wch: w }));
        XLSX.utils.book_append_sheet(wb, ws, cfg.name.slice(0, 31));
      });
      XLSX.writeFile(wb, fileName);
    },

    needsExcelTextFormat(s) {
      const t = String(s ?? '').trim();
      if (!t) return false;
      // 仅非前导0的纯数字（数量/金额）保持数值；前导0编码、所有日期、货位号、单号一律强制文本格式 @
      return /^0\d+$/.test(t) || !/^-?\d+(?:\.\d+)?$/.test(t);
    },

    async copyText(text) {
      const raw = String(text ?? '');
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard && navigator.clipboard.write) {
        try {
          const rows = raw.split(/\r?\n/).map(line => line.split('\t'));
          const hasTextRisk = rows.some(r => r.some(c => Utils.needsExcelTextFormat(c)));
          if (hasTextRisk) {
            const html = '<html><head><meta charset="utf-8"></head><body><table>'
              + rows.map(r => '<tr>' + r.map(c => `<td${Utils.needsExcelTextFormat(c) ? ` style="mso-number-format:'\\@'"` : ''}>${Utils.escHtml(c)}</td>`).join('') + '</tr>').join('')
              + '</table></body></html>';
            await navigator.clipboard.write([
              new ClipboardItem({
                'text/html': new Blob([html], { type: 'text/html' }),
                'text/plain': new Blob([raw], { type: 'text/plain' })
              })
            ]);
            return true;
          }
        } catch { /* fallback below */ }
      }
      try {
        await navigator.clipboard.writeText(raw);
        return true;
      } catch {
        const ta = document.createElement('textarea');
        ta.value = raw;
        ta.style.position = 'fixed';
        ta.style.left = '-9999px';
        document.body.appendChild(ta);
        ta.select();
        const ok = document.execCommand('copy');
        document.body.removeChild(ta);
        return ok;
      }
    },

    async copyAsTSV(headers, rows, includeHeader = false, colOffset = 0) {
      const lines = [];
      if (includeHeader && headers) {
        lines.push(headers.map(h => String(h ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t'));
      }
      for (const row of rows) {
        lines.push(row.map(v => String(v ?? '').replace(/[\t\r\n]+/g, ' ')).join('\t'));
      }
      const plainText = lines.join('\n');

      // 无论是否开启格式刷，只要浏览器支持 ClipboardItem，就写入带 mso-number-format:'\@' 的 HTML 表格，彻底防止 2-05 变 Feb-05 或前导 0 丢失
      const fmt = Format.get(global.WB && global.WB.activeModId);
      const useFmt = !!(fmt && fmt.enabled);
      if (typeof ClipboardItem !== 'undefined' && navigator.clipboard && navigator.clipboard.write) {
        try {
          const buildStyle = (cFmt) => [
            `font-family:'${cFmt.fontName || fmt.fontName || '宋体'}',sans-serif`,
            `font-size:${Number(cFmt.fontSize) || Number(fmt.fontSize) || 11}pt`,
            cFmt.bold ? 'font-weight:bold' : 'font-weight:normal',
            `text-align:${cFmt.align || fmt.align || 'left'}`,
            'vertical-align:middle',
            cFmt.wrapText === true ? 'white-space:normal' : (cFmt.wrapText === false ? 'white-space:nowrap' : ''),
            cFmt.color ? `color:${cFmt.color}` : '',
            cFmt.bgColor ? `background-color:${cFmt.bgColor}` : '',
            cFmt.border ? 'border:0.5pt solid #8c8c8c' : '',
            'padding:2px 4px'
          ].filter(Boolean).join(';');

          const defaultTdStyle = useFmt ? buildStyle(fmt) : '';
          const hasCols = useFmt && Array.isArray(fmt.colStyles) && fmt.colStyles.length > 0;
          const rowHtPt = useFmt && Number(fmt.rowHeight) > 0 ? Number(fmt.rowHeight) : 0;
          const trStyle = rowHtPt ? ` style="height:${rowHtPt}pt;mso-height-source:userset"` : '';
          const trAttr = rowHtPt ? `${trStyle} height="${Math.round(rowHtPt * 96 / 72)}"` : '';

          const parts = ['<html><head><meta charset="utf-8"></head><body><table style="border-collapse:collapse;">'];
          if (includeHeader && headers) {
            const thBase = useFmt ? `${defaultTdStyle};font-weight:bold;background:#f1f5f9` : 'font-weight:bold;background:#f1f5f9';
            parts.push(`<tr${trAttr}>` + headers.map(h => `<th style="${thBase}">${Utils.escHtml(h)}</th>`).join('') + '</tr>');
          }
          for (const row of rows) {
            parts.push(`<tr${trAttr}>` + row.map((v, cIdx) => {
              const s = String(v ?? '');
              const cFmt = (hasCols && fmt.colStyles[cIdx + colOffset]) ? fmt.colStyles[cIdx + colOffset] : fmt;
              const tdStyle = useFmt ? (hasCols ? buildStyle(cFmt) : defaultTdStyle) : '';
              const forceText = Utils.needsExcelTextFormat(s) ? (tdStyle ? `;mso-number-format:'\\@'` : `mso-number-format:'\\@'`) : '';
              const styleAttr = (tdStyle || forceText) ? ` style="${tdStyle}${forceText}"` : '';
              return `<td${styleAttr}>${Utils.escHtml(s)}</td>`;
            }).join('') + '</tr>');
          }
          parts.push('</table></body></html>');
          const htmlBlob = new Blob([parts.join('')], { type: 'text/html' });
          const textBlob = new Blob([plainText], { type: 'text/plain' });
          await navigator.clipboard.write([new ClipboardItem({ 'text/html': htmlBlob, 'text/plain': textBlob })]);
          return true;
        } catch (e) {
          console.warn('[RichCopy fallback to plain]', e);
        }
      }
      return Utils.copyText(plainText);
    },

    resetColOrder(modId) {
      const COL_ORDER_KEY = 'wb_lab_col_order_v1';
      try {
        if (!modId) {
          localStorage.removeItem(COL_ORDER_KEY);
          return;
        }
        const allOrders = JSON.parse(localStorage.getItem(COL_ORDER_KEY) || '{}');
        Object.keys(allOrders).forEach(k => {
          if (k.startsWith(`${modId}::`)) delete allOrders[k];
        });
        localStorage.setItem(COL_ORDER_KEY, JSON.stringify(allOrders));
      } catch (_) {}
    },

    renderPagedTable(container, { headers, rows, page = 1, pageSize = 100, rowClassFn, cellRenderFn, onPageChange }) {
      const total = rows.length;
      const totalPages = Math.max(1, Math.ceil(total / pageSize));
      const curPage = Math.min(Math.max(1, page), totalPages);
      const start = (curPage - 1) * pageSize;
      const slice = rows.slice(start, start + pageSize);

      const COL_ORDER_KEY = 'wb_lab_col_order_v1';
      const modPane = container.closest && container.closest('.mod-pane[data-mod-id]');
      const modKey = (modPane && modPane.dataset.modId) ? modPane.dataset.modId : 'global';
      const tblKey = `${modKey}::${container.id || ''}::${headers.join('|')}`;
      let colOrder = headers.map((_, i) => i);
      try {
        const allOrders = JSON.parse(localStorage.getItem(COL_ORDER_KEY) || '{}');
        const saved = allOrders[tblKey];
        if (Array.isArray(saved) && saved.length === headers.length) {
          const valid = saved.every(i => Number.isInteger(i) && i >= 0 && i < headers.length) && new Set(saved).size === headers.length;
          if (valid) colOrder = saved;
        }
      } catch (_) {}

      let html = `<div class="table-wrap"><table class="data-table"><thead><tr><th class="col-idx" title="点击全选当前页">#</th>`;
      colOrder.forEach((origCIdx, dispIdx) => {
        const h = headers[origCIdx];
        html += `<th class="col-hdr" data-c="${dispIdx}" data-orig-c="${origCIdx}" title="单击选中整列（调整模式下可左右拖动换列）">${Utils.escHtml(h)}</th>`;
      });
      html += `</tr></thead><tbody>`;

      if (slice.length === 0) {
        html += `<tr><td colspan="${headers.length + 1}" class="empty-cell">暂无数据</td></tr>`;
      } else {
        slice.forEach((row, i) => {
          const absIdx = start + i;
          const cls = rowClassFn ? rowClassFn(row, absIdx) : '';
          html += `<tr class="${cls}"><td class="col-idx" data-r="${i}" title="单击选中整行">${absIdx + 1}</td>`;
          colOrder.forEach((origCIdx, dispIdx) => {
            const val = row[origCIdx] ?? '';
            const rendered = cellRenderFn ? cellRenderFn(val, row, absIdx, origCIdx) : Utils.escHtml(val);
            html += `<td data-r="${i}" data-c="${dispIdx}">${rendered}</td>`;
          });
          html += `</tr>`;
        });
      }
      html += `</tbody></table></div>`;

      html += `<div class="pager-bar">
        <span class="pager-info">共 <b>${total}</b> 行（当前第 ${total ? start + 1 : 0}–${Math.min(start + pageSize, total)} 行 · <b>左键拖动框选 / 点表头选整列 / 点行号选整行，直接 Ctrl+C 复制</b>）</span>
        <div class="pager-btns">
          <button class="btn-sm btn-copy-sel" style="display:none;background:#059669;color:#fff;border-color:#059669;">📋 复制选中区域</button>
          <button class="btn-sm" data-pg="1" ${curPage <= 1 ? 'disabled' : ''}>首页</button>
          <button class="btn-sm" data-pg="${curPage - 1}" ${curPage <= 1 ? 'disabled' : ''}>上一页</button>
          <span class="pager-cur">第 ${curPage} / ${totalPages} 页</span>
          <button class="btn-sm" data-pg="${curPage + 1}" ${curPage >= totalPages ? 'disabled' : ''}>下一页</button>
          <button class="btn-sm" data-pg="${totalPages}" ${curPage >= totalPages ? 'disabled' : ''}>末页</button>
        </div>
      </div>`;

      container.innerHTML = html;
      container.querySelectorAll('.pager-btns button[data-pg]').forEach(btn => {
        btn.addEventListener('click', () => {
          if (onPageChange) onPageChange(Number(btn.dataset.pg));
        });
      });

      // 支持鼠标滚轮横向滑动（无纵向滚动时自动滚轮左右滑，或按住 Shift+滚轮）及中键/空格拖动平移（OST 等宽表顺滑滑动）
      const wrapEl = container.querySelector('.table-wrap');
      if (wrapEl) {
        wrapEl.addEventListener('wheel', e => {
          const canScrollX = wrapEl.scrollWidth > wrapEl.clientWidth + 2;
          if (!canScrollX) return;
          const canScrollY = wrapEl.scrollHeight > wrapEl.clientHeight + 2;
          const atTop = wrapEl.scrollTop <= 0;
          const atBottom = wrapEl.scrollTop + wrapEl.clientHeight >= wrapEl.scrollHeight - 1;
          if (e.shiftKey || !canScrollY || (e.deltaY > 0 && atBottom) || (e.deltaY < 0 && atTop)) {
            if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) {
              const prev = wrapEl.scrollLeft;
              wrapEl.scrollLeft += e.deltaY;
              if (wrapEl.scrollLeft !== prev) e.preventDefault();
            }
          }
        }, { passive: false });

        let panActive = false, panStartX = 0, panStartY = 0, panScrollL = 0, panScrollT = 0;
        wrapEl.addEventListener('mousedown', e => {
          // 鼠标中键按下 或 按住 Alt/Ctrl 左键 均可自由拖曳滑动表格视野
          if (e.button === 1 || (e.button === 0 && (e.altKey || e.ctrlKey))) {
            e.preventDefault();
            panActive = true;
            panStartX = e.clientX;
            panStartY = e.clientY;
            panScrollL = wrapEl.scrollLeft;
            panScrollT = wrapEl.scrollTop;
            wrapEl.style.cursor = 'grabbing';
          }
        });
        window.addEventListener('mousemove', e => {
          if (!panActive) return;
          wrapEl.scrollLeft = panScrollL - (e.clientX - panStartX);
          wrapEl.scrollTop = panScrollT - (e.clientY - panStartY);
        });
        window.addEventListener('mouseup', () => {
          if (panActive) {
            panActive = false;
            wrapEl.style.cursor = '';
          }
        });
      }

      // HJF 同款 Excel 框选 + 单击选整列/整行 + Ctrl+C 直接复制选中区域
      if (slice.length > 0 && typeof document !== 'undefined') {
        const tbl = container.querySelector('table.data-table');
        const copySelBtn = container.querySelector('.btn-copy-sel');
        let sel = null; // { r1, c1, r2, c2 }
        let dragging = false;

        const getBounds = () => {
          if (!sel) return null;
          return {
            rMin: Math.min(sel.r1, sel.r2),
            rMax: Math.max(sel.r1, sel.r2),
            cMin: Math.min(sel.c1, sel.c2),
            cMax: Math.max(sel.c1, sel.c2)
          };
        };

        const paintSel = () => {
          const b = getBounds();
          tbl.querySelectorAll('td.cell-sel').forEach(el => el.classList.remove('cell-sel'));
          tbl.querySelectorAll('th.col-hdr-sel').forEach(el => el.classList.remove('col-hdr-sel'));
          if (!b) {
            if (copySelBtn) copySelBtn.style.display = 'none';
            return;
          }
          const rowsCount = b.rMax - b.rMin + 1;
          const colsCount = b.cMax - b.cMin + 1;
          for (let r = b.rMin; r <= b.rMax; r++) {
            const tr = tbl.tBodies[0] && tbl.tBodies[0].rows[r];
            if (!tr) continue;
            for (let c = b.cMin; c <= b.cMax; c++) {
              const td = tr.cells[c + 1];
              if (td) td.classList.add('cell-sel');
            }
          }
          if (b.rMin === 0 && b.rMax === slice.length - 1) {
            for (let c = b.cMin; c <= b.cMax; c++) {
              const th = tbl.tHead && tbl.tHead.rows[0] && tbl.tHead.rows[0].cells[c + 1];
              if (th) th.classList.add('col-hdr-sel');
            }
          }
          if (copySelBtn) {
            copySelBtn.style.display = 'inline-block';
            copySelBtn.textContent = `📋 复制选中 (${rowsCount}行×${colsCount}列)`;
          }
        };

        const copySelection = async () => {
          const b = getBounds();
          if (!b) return false;
          const subRows = [];
          for (let r = b.rMin; r <= b.rMax; r++) {
            const row = slice[r] || [];
            const outRow = [];
            for (let c = b.cMin; c <= b.cMax; c++) {
              const origC = colOrder[c] !== undefined ? colOrder[c] : c;
              outRow.push(row[origC] ?? '');
            }
            subRows.push(outRow);
          }
          await Utils.copyAsTSV([], subRows, false, colOrder[b.cMin] ?? b.cMin);
          Utils.toast(`已复制选中的 ${b.rMax - b.rMin + 1} 行 × ${b.cMax - b.cMin + 1} 列区域（可直接 Ctrl+V 粘贴到 Excel）`, 'success');
          return true;
        };

        if (copySelBtn) copySelBtn.addEventListener('click', () => { copySelection(); });

        const registerActiveTable = () => {
          global._wbActiveTableCopy = () => (container.isConnected && sel ? copySelection() : false);
        };

        let dragFromDispIdx = null;
        tbl.addEventListener('mouseover', e => {
          const th = e.target.closest('th.col-hdr[data-c]');
          if (th) th.draggable = document.body.classList.contains('wb-edit-mode');
        });
        tbl.addEventListener('dragstart', e => {
          if (!document.body.classList.contains('wb-edit-mode')) return;
          const th = e.target.closest('th.col-hdr[data-c]');
          if (!th) return;
          dragFromDispIdx = Number(th.dataset.c);
          e.dataTransfer.effectAllowed = 'move';
          e.dataTransfer.setData('text/plain', String(dragFromDispIdx));
          th.classList.add('wb-th-dragging');
        });
        tbl.addEventListener('dragover', e => {
          if (!document.body.classList.contains('wb-edit-mode') || dragFromDispIdx === null) return;
          const th = e.target.closest('th.col-hdr[data-c]');
          if (!th) return;
          e.preventDefault();
          tbl.querySelectorAll('th.wb-th-over').forEach(el => { if (el !== th) el.classList.remove('wb-th-over'); });
          th.classList.add('wb-th-over');
        });
        tbl.addEventListener('dragleave', e => {
          const th = e.target.closest('th.col-hdr[data-c]');
          if (th) th.classList.remove('wb-th-over');
        });
        tbl.addEventListener('drop', e => {
          if (!document.body.classList.contains('wb-edit-mode') || dragFromDispIdx === null) return;
          const th = e.target.closest('th.col-hdr[data-c]');
          if (!th) return;
          e.preventDefault();
          const toDispIdx = Number(th.dataset.c);
          const fromIdx = dragFromDispIdx;
          dragFromDispIdx = null;
          tbl.querySelectorAll('th.wb-th-dragging, th.wb-th-over').forEach(el => el.classList.remove('wb-th-dragging', 'wb-th-over'));
          if (Number.isInteger(fromIdx) && Number.isInteger(toDispIdx) && fromIdx !== toDispIdx) {
            const nextOrder = [...colOrder];
            const [moved] = nextOrder.splice(fromIdx, 1);
            nextOrder.splice(toDispIdx, 0, moved);
            try {
              const allOrders = JSON.parse(localStorage.getItem(COL_ORDER_KEY) || '{}');
              allOrders[tblKey] = nextOrder;
              localStorage.setItem(COL_ORDER_KEY, JSON.stringify(allOrders));
            } catch (_) {}
            Utils.renderPagedTable(container, { headers, rows, page: curPage, pageSize, rowClassFn, cellRenderFn, onPageChange });
            Utils.toast('已调整表格列顺序', 'success');
          }
        });
        tbl.addEventListener('dragend', () => {
          dragFromDispIdx = null;
          tbl.querySelectorAll('th.wb-th-dragging, th.wb-th-over').forEach(el => el.classList.remove('wb-th-dragging', 'wb-th-over'));
        });

        tbl.addEventListener('mousedown', e => {
          if (e.button !== 0) return;
          const td = e.target.closest('td[data-r][data-c]');
          if (td) {
            const r = Number(td.dataset.r), c = Number(td.dataset.c);
            sel = e.shiftKey && sel ? { r1: sel.r1, c1: sel.c1, r2: r, c2: c } : { r1: r, c1: c, r2: r, c2: c };
            dragging = true;
            registerActiveTable();
            paintSel();
            return;
          }
          const th = e.target.closest('th.col-hdr[data-c]');
          if (th) {
            if (document.body.classList.contains('wb-edit-mode')) return;
            const c = Number(th.dataset.c);
            sel = e.shiftKey && sel
              ? { r1: 0, c1: sel.c1, r2: slice.length - 1, c2: c }
              : { r1: 0, c1: c, r2: slice.length - 1, c2: c };
            registerActiveTable();
            paintSel();
            return;
          }
          const rIdx = e.target.closest('td.col-idx[data-r]');
          if (rIdx) {
            const r = Number(rIdx.dataset.r);
            sel = e.shiftKey && sel
              ? { r1: sel.r1, c1: 0, r2: r, c2: headers.length - 1 }
              : { r1: r, c1: 0, r2: r, c2: headers.length - 1 };
            registerActiveTable();
            paintSel();
            return;
          }
          if (e.target.closest('th.col-idx')) {
            sel = { r1: 0, c1: 0, r2: slice.length - 1, c2: headers.length - 1 };
            registerActiveTable();
            paintSel();
          }
        });

        tbl.addEventListener('mouseover', e => {
          if (!dragging || !sel) return;
          const td = e.target.closest('td[data-r][data-c]');
          if (!td) return;
          sel.r2 = Number(td.dataset.r);
          sel.c2 = Number(td.dataset.c);
          paintSel();
        });

        if (!global._wbTableGlobalBound) {
          global._wbTableGlobalBound = true;
          document.addEventListener('mouseup', () => { global._wbTableMouseUp && global._wbTableMouseUp(); });
          document.addEventListener('keydown', e => {
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
              const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
              if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
              const winSel = window.getSelection ? String(window.getSelection()) : '';
              if (winSel && winSel.trim().length > 0) return;
              if (typeof global._wbActiveTableCopy === 'function') {
                const handled = global._wbActiveTableCopy();
                if (handled) e.preventDefault();
              }
            }
          });
        }
        global._wbTableMouseUp = () => { dragging = false; };
      }
    },

    toast(msg, type = 'info') {
      const box = document.getElementById('wb-toast-box');
      if (!box) return;
      const el = document.createElement('div');
      el.className = `toast toast-${type}`;
      el.textContent = msg;
      box.appendChild(el);
      setTimeout(() => {
        el.classList.add('fade-out');
        setTimeout(() => el.remove(), 300);
      }, 3200);
    }
  };

  // --- 分板块独立格式刷引擎（支持 Ctrl+V 粘贴单元格自动吸取字体/字号/对齐/框线，按模块独立生效） ---
  const memFmt = {};
  const FONT_ALIAS = {
    'simsun': '宋体',
    'nsimsun': '新宋体',
    'microsoft yahei': '微软雅黑',
    'microsoft yahei ui': '微软雅黑',
    'dengxian': '等线',
    'simhei': '黑体',
    'kaiti': '楷体',
    'fangsong': '仿宋',
    'pingfang sc': '微软雅黑'
  };

  function rgbToHex(rgb) {
    const m = String(rgb || '').match(/rgba?\(\s*(\d+)\s*,\s*(\d+)\s*,\s*(\d+)/i);
    if (!m) return '';
    const hex = [1, 2, 3].map(i => Number(m[i]).toString(16).padStart(2, '0')).join('').toUpperCase();
    return (hex === '000000' || hex === '0F172A') ? '' : `#${hex}`;
  }

  function cleanFontName(raw) {
    if (!raw) return '宋体';
    const first = String(raw).split(',')[0].replace(/['"]/g, '').trim();
    return FONT_ALIAS[first.toLowerCase()] || first || '宋体';
  }

  const Format = {
    get(modId) {
      if (!modId) return null;
      if (memFmt[modId] !== undefined) return memFmt[modId];
      try {
        const raw = localStorage.getItem(`wb_lab_fmt_${modId}`);
        if (raw) {
          memFmt[modId] = JSON.parse(raw);
          return memFmt[modId];
        }
      } catch {}
      return null;
    },
    save(modId, cfg) {
      if (!modId) return;
      memFmt[modId] = cfg;
      try {
        if (cfg) localStorage.setItem(`wb_lab_fmt_${modId}`, JSON.stringify(cfg));
        else localStorage.removeItem(`wb_lab_fmt_${modId}`);
      } catch {}
    },
    clear(modId) {
      this.save(modId, null);
    },
    /** 从 Excel/WPS/在线表格复制的 HTML 片段中自动吸取单格或整行各列独立格式 */
    parseFromHtml(html) {
      if (!html || !document.body) return null;
      const host = document.createElement('div');
      host.style.cssText = 'position:fixed;left:-99999px;top:-99999px;visibility:hidden;';
      host.innerHTML = html;
      document.body.appendChild(host);
      try {
        const readCell = (el) => {
          const cs = getComputedStyle(el);
          const fontName = cleanFontName(el.style.fontFamily || cs.fontFamily);
          let fontSize = 11;
          const rawSz = el.style.fontSize || cs.fontSize || '';
          if (/pt$/i.test(rawSz)) {
            fontSize = Math.round(parseFloat(rawSz) * 2) / 2;
          } else if (/px$/i.test(rawSz)) {
            fontSize = Math.round((parseFloat(rawSz) * 0.75) * 2) / 2;
          }
          if (!fontSize || fontSize < 6 || fontSize > 48) fontSize = 11;

          const fw = el.style.fontWeight || cs.fontWeight || '';
          const bold = fw === 'bold' || Number(fw) >= 600;
          const ta = (el.style.textAlign || cs.textAlign || 'left').toLowerCase();
          const align = ta.includes('center') ? 'center' : (ta.includes('right') ? 'right' : 'left');
          const hasBorder = ['borderTopStyle', 'borderBottomStyle', 'borderLeftStyle', 'borderRightStyle']
            .some(k => cs[k] && cs[k] !== 'none' && cs[k] !== 'hidden');
          const color = rgbToHex(cs.color);
          const bgRaw = cs.backgroundColor || '';
          const bgHex = (bgRaw && !/rgba?\(\s*0\s*,\s*0\s*,\s*0\s*,\s*0\s*\)|transparent|rgb\(255,\s*255,\s*255\)/i.test(bgRaw)) ? rgbToHex(bgRaw) : '';
          const ws = (el.style.whiteSpace || cs.whiteSpace || '').toLowerCase();
          const wrapText = ws === 'nowrap' ? false : (ws === 'normal' || ws === 'pre-wrap' ? true : undefined);
          return { fontName, fontSize, bold, align, border: hasBorder, color, bgColor: bgHex, wrapText };
        };

        const readTrHeightPt = (tr) => {
          if (!tr) return 0;
          const rawH = tr.style.height || tr.getAttribute('height') || '';
          if (/pt$/i.test(rawH)) return Math.round(parseFloat(rawH) * 2) / 2;
          if (/px$/i.test(rawH) || /^\d+(\.\d+)?$/.test(rawH)) return Math.round(parseFloat(rawH) * 0.75 * 2) / 2;
          const px = tr.getBoundingClientRect ? tr.getBoundingClientRect().height : 0;
          return px > 4 ? Math.round(px * 0.75 * 2) / 2 : 0;
        };

        const trs = Array.from(host.querySelectorAll('tr')).filter(tr => tr.querySelectorAll('td,th').length > 0);
        // 若粘贴了多行（如含表头+数据行），优先取最后一行/第2行数据行；否则取首行
        const targetTr = trs.length >= 2 ? trs[1] : trs[0];
        if (targetTr) {
          const rowHeight = readTrHeightPt(targetTr);
          const rowCells = Array.from(targetTr.querySelectorAll('td,th'));
          const colStyles = rowCells.map(readCell);
          if (colStyles.length >= 2) {
            return { enabled: true, rowHeight, ...colStyles[0], colStyles };
          }
          if (colStyles.length === 1) {
            return { enabled: true, rowHeight, ...colStyles[0], colStyles: [] };
          }
        }

        const cells = Array.from(host.querySelectorAll('td,th'));
        const target = cells.find(el => (el.textContent || '').trim() !== '') || cells[0] || host.firstElementChild;
        if (!target) return null;
        return { enabled: true, ...readCell(target), colStyles: [] };
      } finally {
        document.body.removeChild(host);
      }
    },
    /** 从用户上传的示例 .xlsx 表格真实解析 xl/styles.xml + sheet1.xml，精确吸取每一列独立字体/字号/加粗/颜色/对齐/边框 */
    async parseFromWorkbook(file) {
      const buf = await file.arrayBuffer();
      const bytes = new Uint8Array(buf);

      // 1) 轻量原生 ZIP 解压读取 xl/styles.xml 与首个工作表 XML（绕过 SheetJS CE 读丢 font/alignment/border 的限制）
      async function readZipTextMap(u8) {
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        const out = {};
        // 查找 End of Central Directory (0x06054b50)
        let eocd = -1;
        for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
          if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd < 0) return out;
        const cdSize = dv.getUint32(eocd + 12, true);
        const cdOff = dv.getUint32(eocd + 16, true);
        const dec = new TextDecoder('utf-8');
        let p = cdOff;
        while (p < cdOff + cdSize && p + 46 <= u8.length) {
          if (dv.getUint32(p, true) !== 0x02014b50) break;
          const method = dv.getUint16(p + 10, true);
          const compSize = dv.getUint32(p + 20, true);
          const nameLen = dv.getUint16(p + 28, true);
          const extraLen = dv.getUint16(p + 30, true);
          const cmtLen = dv.getUint16(p + 32, true);
          const lfhOff = dv.getUint32(p + 42, true);
          const name = dec.decode(u8.subarray(p + 46, p + 46 + nameLen));
          p += 46 + nameLen + extraLen + cmtLen;

          if (!/^xl\/(styles\.xml|worksheets\/sheet1\.xml)$/i.test(name)) continue;
          if (dv.getUint32(lfhOff, true) !== 0x04034b50) continue;
          const lfNameLen = dv.getUint16(lfhOff + 26, true);
          const lfExtraLen = dv.getUint16(lfhOff + 28, true);
          const dataStart = lfhOff + 30 + lfNameLen + lfExtraLen;
          const compData = u8.subarray(dataStart, dataStart + compSize);
          if (method === 0) {
            out[name.toLowerCase()] = dec.decode(compData);
          } else if (method === 8 && typeof DecompressionStream !== 'undefined') {
            const ds = new DecompressionStream('deflate-raw');
            const w = ds.writable.getWriter();
            w.write(compData);
            w.close();
            const rawBuf = await new Response(ds.readable).arrayBuffer();
            out[name.toLowerCase()] = dec.decode(rawBuf);
          }
        }
        return out;
      }

      const colLettersToIdx = (letters) => {
        let n = 0;
        for (let i = 0; i < letters.length; i++) n = n * 26 + (letters.charCodeAt(i) - 64);
        return n - 1;
      };

      const zipMap = await readZipTextMap(bytes).catch(() => ({}));
      const stylesXml = zipMap['xl/styles.xml'];
      const sheetXml = zipMap['xl/worksheets/sheet1.xml'];

      if (stylesXml && sheetXml && typeof DOMParser !== 'undefined') {
        const parser = new DOMParser();
        const sDoc = parser.parseFromString(stylesXml, 'application/xml');
        const wsDoc = parser.parseFromString(sheetXml, 'application/xml');

        const fonts = Array.from(sDoc.querySelectorAll('fonts > font')).map(f => {
          const nameEl = f.querySelector('name');
          const szEl = f.querySelector('sz');
          const bEl = f.querySelector('b');
          const colEl = f.querySelector('color');
          const rgbRaw = colEl ? (colEl.getAttribute('rgb') || '') : '';
          const rgb6 = rgbRaw.length >= 6 ? rgbRaw.slice(-6).toUpperCase() : '';
          const color = (rgb6 && rgb6 !== '000000' && /^[0-9A-F]{6}$/.test(rgb6)) ? `#${rgb6}` : '';
          return {
            fontName: cleanFontName(nameEl ? nameEl.getAttribute('val') : '宋体'),
            fontSize: szEl ? (parseFloat(szEl.getAttribute('val')) || 11) : 11,
            bold: !!(bEl && bEl.getAttribute('val') !== '0' && bEl.getAttribute('val') !== 'false'),
            color
          };
        });

        const borders = Array.from(sDoc.querySelectorAll('borders > border')).map(bd => {
          return ['left', 'right', 'top', 'bottom'].some(side => {
            const el = bd.querySelector(side);
            return !!(el && el.getAttribute('style') && el.getAttribute('style') !== 'none');
          });
        });

        const xfs = Array.from(sDoc.querySelectorAll('cellXfs > xf')).map(xf => {
          const fId = Number(xf.getAttribute('fontId') || 0);
          const bId = Number(xf.getAttribute('borderId') || 0);
          const alEl = xf.querySelector('alignment');
          const h = (alEl ? (alEl.getAttribute('horizontal') || '') : '').toLowerCase();
          const align = h.includes('center') ? 'center' : (h.includes('right') ? 'right' : 'left');
          const wt = alEl ? alEl.getAttribute('wrapText') : null;
          const wrapText = wt === '1' || wt === 'true';
          const font = fonts[fId] || { fontName: '宋体', fontSize: 11, bold: false, color: '' };
          return { ...font, align, border: !!borders[bId], color: font.color || '', bgColor: '', wrapText };
        });

        const fmtPr = wsDoc.querySelector('sheetFormatPr');
        const defRowHt = fmtPr ? (parseFloat(fmtPr.getAttribute('defaultRowHeight') || '0') || 0) : 0;

        // 选取首个有效数据行（优先第 2 行，若第 2 行空或只有 1 行则顺延找首个多列行）
        const rowEls = Array.from(wsDoc.querySelectorAll('sheetData > row'));
        const candidateRow = rowEls.find(r => Number(r.getAttribute('r')) >= 2 && r.querySelectorAll('c').length >= 2)
          || rowEls[1] || rowEls[0];
        if (candidateRow) {
          const rowHt = parseFloat(candidateRow.getAttribute('ht') || '0') || defRowHt || 0;
          const cellEls = Array.from(candidateRow.querySelectorAll('c'));
          const colMap = new Map();
          let maxC = -1;
          cellEls.forEach(cEl => {
            const ref = cEl.getAttribute('r') || '';
            const m = ref.match(/^([A-Z]+)\d+$/i);
            if (!m) return;
            const cIdx = colLettersToIdx(m[1].toUpperCase());
            if (cIdx > 40) return;
            const sIdx = Number(cEl.getAttribute('s') || 0);
            colMap.set(cIdx, xfs[sIdx] || { fontName: '宋体', fontSize: 11, bold: false, align: 'left', border: false, color: '', bgColor: '', wrapText: false });
            if (cIdx > maxC) maxC = cIdx;
          });
          if (maxC >= 0) {
            const defStyle = colMap.get(0) || { fontName: '宋体', fontSize: 11, bold: false, align: 'left', border: false, color: '', bgColor: '', wrapText: false };
            const colStyles = [];
            for (let c = 0; c <= maxC; c++) {
              colStyles.push({ ...(colMap.get(c) || defStyle) });
            }
            return { enabled: true, rowHeight: rowHt, ...colStyles[0], colStyles };
          }
        }
      }

      // 兜底：若为旧版 .xls 等非 ZIP 格式，则退回 SheetJS
      const wb = XLSX.read(buf, { type: 'array', cellStyles: true });
      const sn = wb.SheetNames[0];
      const ws = wb.Sheets[sn];
      if (!ws || !ws['!ref']) throw new Error('工作表为空');
      const range = XLSX.utils.decode_range(ws['!ref']);
      const maxC = Math.min(range.e.c, 40);
      const sampleR = range.e.r > range.s.r ? range.s.r + 1 : range.s.r;
      const colStyles = [];
      for (let c = range.s.c; c <= maxC; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r: sampleR, c })];
        const s = (cell && cell.s) || {};
        const font = s.font || {};
        const al = s.alignment || {};
        const bd = s.border || {};
        const hasBorder = Boolean(
          (bd.top && bd.top.style) || (bd.bottom && bd.bottom.style) ||
          (bd.left && bd.left.style) || (bd.right && bd.right.style)
        );
        const hAlign = String(al.horizontal || 'left').toLowerCase();
        const align = hAlign.includes('center') ? 'center' : (hAlign.includes('right') ? 'right' : 'left');
        colStyles.push({
          fontName: cleanFontName(font.name || '宋体'),
          fontSize: Number(font.sz) || 11,
          bold: !!font.bold,
          align,
          border: hasBorder,
          color: '',
          bgColor: ''
        });
      }
      if (!colStyles.length) throw new Error('未能从示例表格提取列格式');
      return { enabled: true, ...colStyles[0], colStyles };
    }
  };

  // 通用跨模块 Ctrl+Z 撤回 / Ctrl+Y 重做引擎（自动接管所有外层业务板块）
  const Undo = {
    stacks: new Map(),
    restorers: new Map(),
    applying: false,
    maxSteps: 30,
    register(modId, restoreFn) {
      this.restorers.set(modId, restoreFn);
    },
    seed(modId, payload) {
      if (!modId || !payload) return;
      const cur = this.stacks.get(modId);
      if (cur && cur.list.length > 0) return;
      try {
        const clean = { ...payload };
        delete clean._updatedAt;
        this.stacks.set(modId, { list: [JSON.stringify(clean)], idx: 0 });
      } catch (_) {}
    },
    record(modId, payload) {
      if (!modId || !payload || this.applying) return;
      try {
        const clean = { ...payload };
        delete clean._updatedAt;
        const snap = JSON.stringify(clean);
        if (snap.length > 8000000) return; // 超大单快照保护
        let st = this.stacks.get(modId);
        if (!st) {
          st = { list: [snap], idx: 0 };
          this.stacks.set(modId, st);
          return;
        }
        if (st.list[st.idx] === snap) return;
        if (st.idx < st.list.length - 1) st.list = st.list.slice(0, st.idx + 1);
        st.list.push(snap);
        if (st.list.length > this.maxSteps) st.list.shift();
        st.idx = st.list.length - 1;
      } catch (_) {}
    },
    async applyDelta(modId, delta) {
      const st = this.stacks.get(modId);
      const restoreFn = this.restorers.get(modId);
      if (!st || !restoreFn) return;
      const nextIdx = st.idx + delta;
      if (nextIdx < 0) {
        Utils.toast('已到达最早记录，无法继续撤回', 'info');
        return;
      }
      if (nextIdx >= st.list.length) {
        Utils.toast('已是最新状态，无可重做操作', 'info');
        return;
      }
      this.applying = true;
      try {
        const parsed = JSON.parse(st.list[nextIdx]);
        st.idx = nextIdx;
        this._pendingRestore = { modId, data: parsed };
        await restoreFn(parsed);
        this._pendingRestore = null;
        await Store.save(modId, parsed);
        if (delta < 0) {
          Utils.toast(`↩ 已撤回上一步（还可撤回 ${st.idx} 步 · Ctrl+Y 可重做）`, 'success');
        } else {
          Utils.toast(`↪ 已重做下一步（剩余可重做 ${st.list.length - 1 - st.idx} 步）`, 'success');
        }
      } catch (err) {
        this._pendingRestore = null;
        console.warn('[WB.Undo]', err);
      } finally {
        this.applying = false;
      }
    },
    undo(modId) { return this.applyDelta(modId || (global.WB && global.WB.activeModId), -1); },
    redo(modId) { return this.applyDelta(modId || (global.WB && global.WB.activeModId), 1); }
  };

  /** 通用「⚙️ 本页工具弹窗」：将隐藏工具仓 DOM 无损迁入居中弹窗，关闭时原样归位，保留全部事件与文件上传控件 */
  Utils.openToolsModal = function (title, vaultEl, subtitle = '以下为本板块次要维护、防重、底表更换与清空功能') {
    if (!vaultEl) return;
    const old = document.getElementById('wb-mod-tools-modal');
    if (old && old._restoreVault) old._restoreVault();
    if (old) old.remove();

    const parent = vaultEl.parentNode;
    const nextSib = vaultEl.nextSibling;
    const overlay = document.createElement('div');
    overlay.id = 'wb-mod-tools-modal';
    overlay.className = 'modal-overlay';
    overlay.style.zIndex = '10022';

    const box = document.createElement('div');
    box.className = 'modal-box';
    box.style.cssText = 'max-width:640px;width:94vw;max-height:82vh;display:flex;flex-direction:column;';
    box.innerHTML = `
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:6px;">
        <h3 style="margin:0;font-size:15.5px;color:#0f172a;">⚙️ ${Utils.escHtml(title || '本页工具箱')}</h3>
        <button type="button" class="btn-sm wb-tm-close">✕ ESC</button>
      </div>
      <div style="font-size:12px;color:#64748b;margin-bottom:12px;">${Utils.escHtml(subtitle)}</div>
      <div class="wb-tm-body" style="overflow-y:auto;display:flex;flex-direction:column;gap:10px;"></div>
      <div style="display:flex;justify-content:flex-end;margin-top:14px;padding-top:10px;border-top:1px solid #e2e8f0;">
        <button type="button" class="btn btn-primary wb-tm-done">完成</button>
      </div>
    `;
    overlay.appendChild(box);
    const body = box.querySelector('.wb-tm-body');
    const prevDisplay = vaultEl.style.display;
    vaultEl.style.display = 'flex';
    vaultEl.style.flexWrap = 'wrap';
    vaultEl.style.alignItems = 'center';
    vaultEl.style.gap = '8px';
    body.appendChild(vaultEl);

    const restore = () => {
      if (overlay._closed) return;
      overlay._closed = true;
      document.removeEventListener('keydown', onEsc);
      vaultEl.style.display = prevDisplay || 'none';
      if (parent && parent.isConnected) {
        if (nextSib && nextSib.parentNode === parent) parent.insertBefore(vaultEl, nextSib);
        else parent.appendChild(vaultEl);
      }
      overlay.remove();
    };
    overlay._restoreVault = restore;
    const onEsc = e => { if (e.key === 'Escape') restore(); };
    document.addEventListener('keydown', onEsc);
    box.querySelector('.wb-tm-close').onclick = restore;
    box.querySelector('.wb-tm-done').onclick = restore;
    overlay.onclick = e => { if (e.target === overlay) restore(); };
    // 点击弹窗内破坏性/重置按钮后自动收起弹窗（留给文件上传与开关切换继续操作）
    vaultEl.addEventListener('click', ev => {
      const btn = ev.target && ev.target.closest ? ev.target.closest('button') : null;
      if (btn && (btn.classList.contains('btn-danger') || btn.classList.contains('btn-warning'))) {
        setTimeout(() => { if (!overlay._closed) restore(); }, 120);
      }
    }, { once: false });

    document.body.appendChild(overlay);
  };

  Utils.wireToolsTrigger = function (root, btnSelector, vaultSelector, title, subtitle) {
    const btn = root.querySelector(btnSelector);
    const vault = root.querySelector(vaultSelector);
    if (btn && vault) {
      btn.onclick = () => Utils.openToolsModal(title, vault, subtitle);
    }
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', e => {
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (document.activeElement && document.activeElement.isContentEditable)) return;
      const modId = global.WB && global.WB.activeModId;
      if (!modId || modId === 'mod_hjf_embed') return;
      if (!Undo.restorers.has(modId)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z' && !e.shiftKey) {
        e.preventDefault();
        Undo.undo(modId);
      } else if ((e.ctrlKey || e.metaKey) && (e.key.toLowerCase() === 'y' || (e.key.toLowerCase() === 'z' && e.shiftKey))) {
        e.preventDefault();
        Undo.redo(modId);
      }
    });
  }

  global.WB = {
    Utils,
    Store,
    Format,
    Undo,
    activeModId: '',
    modules: {},
    register(mod) {
      this.modules[mod.id] = mod;
      if (mod && mod.id && mod.id !== 'mod_hjf_embed' && typeof mod.mount === 'function') {
        Undo.register(mod.id, async () => {
          if (mod._root) await mod.mount(mod._root);
        });
      }
    }
  };
})(window);
