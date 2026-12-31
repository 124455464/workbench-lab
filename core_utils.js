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
  const remoteSyncLastCheck = {};
  const remoteSyncInFlight = {};
  const REMOTE_SYNC_TTL_MS = 30000;
  const isLocalHost = location.hostname === '127.0.0.1' || location.hostname === 'localhost';
  const LOCAL_ONLY_MODS_KEY = 'wb_lab_local_only_mods_v1';

  let d1CheckPromise = null;
  let d1Available = false;

  async function fetchWithTimeout(url, opts = {}, timeoutMs = 7000) {
    const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
    const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs) : null;
    try {
      return await fetch(url, { ...opts, signal: ctrl ? ctrl.signal : undefined });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  async function checkD1Available() {
    if (isLocalHost || location.protocol === 'file:') return false;
    if (d1CheckPromise) return d1CheckPromise;
    d1CheckPromise = (async () => {
      try {
        const r = await fetchWithTimeout('/api/data', { credentials: 'same-origin' }, 6000);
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

  const lastServerUpdatedAt = {};
  const customMergers = {};
  let lastVisibilityCheckAt = 0;

  async function buildGzipBodyIfBeneficial(jsonStr) {
    if (typeof CompressionStream === 'undefined' || !jsonStr || jsonStr.length < 16384) {
      return { body: jsonStr, headers: { 'Content-Type': 'application/json' } };
    }
    try {
      const cs = new CompressionStream('gzip');
      const writer = cs.writable.getWriter();
      writer.write(new TextEncoder().encode(jsonStr));
      writer.close();
      const buf = await new Response(cs.readable).arrayBuffer();
      if (buf.byteLength > 0 && buf.byteLength < jsonStr.length * 0.88) {
        return {
          body: new Uint8Array(buf),
          headers: { 'Content-Type': 'application/octet-stream', 'X-WB-Encoding': 'gzip' }
        };
      }
    } catch (_) {}
    return { body: jsonStr, headers: { 'Content-Type': 'application/json' } };
  }

  function mergeConflictPayload(modId, localData, remoteData) {
    if (!remoteData || typeof remoteData !== 'object') return localData;
    if (!localData || typeof localData !== 'object') return remoteData;
    if (typeof customMergers[modId] === 'function') {
      try { return customMergers[modId](localData, remoteData); } catch (_) {}
    }
    const merged = { ...remoteData, ...localData };
    // 1. 气体 / 不在帐总账：按 record.id 合并，保留双方新增，同 ID 取更新记录
    if (modId === 'mod_gas_borrow') {
      const byId = new Map();
      (Array.isArray(remoteData.records) ? remoteData.records : []).forEach(r => r && r.id && byId.set(r.id, r));
      (Array.isArray(localData.records) ? localData.records : []).forEach(r => {
        if (!r || !r.id) return;
        const prev = byId.get(r.id);
        if (!prev || (Number(r.ledgerSeq || r.createdAt || 0) >= Number(prev.ledgerSeq || prev.createdAt || 0))) {
          byId.set(r.id, r);
        }
      });
      merged.records = Array.from(byId.values());
      merged.deptPersonOverrides = { ...(remoteData.deptPersonOverrides || {}), ...(localData.deptPersonOverrides || {}) };
    }
    // 2. 黄单回收台账：并集合并已回收单号、不在帐扫出记录与未回收说明，绝不丢已标「是」
    if (modId.includes('yellow_slip')) {
      const recSet = new Set([...(remoteData.recoveredList || []), ...(localData.recoveredList || [])]);
      merged.recoveredList = Array.from(recSet);
      merged.unrecReasons = { ...(remoteData.unrecReasons || {}), ...(localData.unrecReasons || {}) };
      const mergeYesCol = (remRows, locRows) => {
        if (!Array.isArray(locRows) || !locRows.length) return remRows || [];
        if (!Array.isArray(remRows) || !remRows.length) return locRows;
        const yesDocs = new Set();
        remRows.forEach(r => { if (r && r[1] && String(r[13] || '').trim() === '是') yesDocs.add(String(r[1]).trim().toUpperCase()); });
        return locRows.map(r => {
          if (r && r[1] && !String(r[13] || '').trim() && yesDocs.has(String(r[1]).trim().toUpperCase())) {
            const cp = r.slice(); cp[13] = '是'; return cp;
          }
          return r;
        });
      };
      merged.rows = mergeYesCol(remoteData.rows, localData.rows);
      merged.ostRows = mergeYesCol(remoteData.ostRows, localData.ostRows);
    }
    // 3. 呆滞品：按 sig 并集合并每日流水池
    if (modId === 'mod_stagnant') {
      const seen = new Set();
      const pool = [];
      [...(Array.isArray(remoteData.dailyFlowPool) ? remoteData.dailyFlowPool : []), ...(Array.isArray(localData.dailyFlowPool) ? localData.dailyFlowPool : [])].forEach(it => {
        if (!it || !it.sig || seen.has(it.sig)) return;
        seen.add(it.sig);
        pool.push(it);
      });
      merged.dailyFlowPool = pool.slice(-20000);
    }
    merged._updatedAt = Date.now();
    return merged;
  }

  async function syncChangedMetaOnFocus() {
    if (!d1Available || document.hidden) return;
    const now = Date.now();
    if (now - lastVisibilityCheckAt < 45000) return;
    lastVisibilityCheckAt = now;
    try {
      const r = await fetchWithTimeout('/api/data', { credentials: 'same-origin' }, 6000);
      if (!r.ok) return;
      const j = await r.json();
      const items = (j && j.ok && Array.isArray(j.items)) ? j.items : [];
      for (const it of items) {
        const k = it.mod_key;
        const srvTs = Number(it.updated_at) || 0;
        const knownTs = Number(lastServerUpdatedAt[k]) || 0;
        if (knownTs > 0 && srvTs > knownTs && !isLocalOnlyMod(k) && !pushTimers[k]) {
          Store.load(k, { forceRemote: true }).catch(() => {});
        }
      }
    } catch (_) {}
  }

  // 页面加载后静默探测 D1 后端可用性，并监听切回页面自动无感同步
  if (typeof window !== 'undefined' && !isLocalHost && location.protocol !== 'file:') {
    window.addEventListener('DOMContentLoaded', () => { checkD1Available(); });
    if (typeof document !== 'undefined') {
      document.addEventListener('visibilitychange', () => {
        if (!document.hidden) syncChangedMetaOnFocus();
      });
    }
  }

  const Store = {
    getCloudCfg,
    saveCloudCfg,
    clearBrowserTraces,
    checkD1Available,
    isD1Active: () => d1Available,
    getLocalOnlyMods,
    isLocalOnlyMod,
    registerMerger(modId, fn) { if (modId && typeof fn === 'function') customMergers[modId] = fn; },
    mergeConflictPayload,

    /** 保存单个模块状态：优先直连 Cloudflare D1 后端（带 Gzip 压缩与乐观锁防覆盖），兼顾本机 IndexedDB 缓存 */
    async save(modId, payload) {
      if (Undo && !Undo.applying) Undo.record(modId, payload);
      const wrapped = { ...payload, _updatedAt: Date.now() };
      remoteSyncLastCheck[modId] = Date.now();
      await idbSet(modId, wrapped);

      if (isLocalOnlyMod(modId)) {
        const t = new Date().toTimeString().slice(0, 8);
        setSyncPill(`🔵 仅本地保存 ${t}（该板块未入云端）`, 'local');
        return;
      }

      // 0. 优先直连 Cloudflare D1 后端（登录即自动同步，带 Gzip 压缩 + 乐观锁自动合并）
      if (await checkD1Available()) {
        setSyncPill('🟡 正在保存至 D1 后端云库...', 'syncing');
        clearTimeout(pushTimers[modId]);
        pushTimers[modId] = setTimeout(async () => {
          delete pushTimers[modId];
          const doPut = async (obj, baseTs) => {
            const reqPayload = await buildGzipBodyIfBeneficial(JSON.stringify(obj));
            const headers = { ...reqPayload.headers };
            if (baseTs > 0) headers['X-Base-Updated-At'] = String(baseTs);
            return await fetchWithTimeout(`/api/data/${encodeURIComponent(modId)}`, {
              method: 'PUT',
              credentials: 'same-origin',
              headers,
              body: reqPayload.body
            }, 20000);
          };
          try {
            let res = await doPut(wrapped, lastServerUpdatedAt[modId] || 0);
            if (res.status === 409) {
              const conflictJson = await res.json().catch(() => null);
              const remoteObj = conflictJson && conflictJson.latest && conflictJson.latest.data;
              const serverTs = Number((conflictJson && (conflictJson.serverUpdatedAt || (conflictJson.latest && conflictJson.latest.updatedAt))) || 0);
              const mergedObj = mergeConflictPayload(modId, wrapped, remoteObj);
              await idbSet(modId, mergedObj);
              res = await doPut(mergedObj, serverTs);
              if (res.ok) {
                const okJ = await res.json().catch(() => null);
                if (okJ && okJ.updatedAt) lastServerUpdatedAt[modId] = Number(okJ.updatedAt);
                const t = new Date().toTimeString().slice(0, 8);
                setSyncPill(`🟢 已自动合并多人修改并同步 ${t}`, 'ok');
                if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                  try { window.dispatchEvent(new CustomEvent('wb-store-updated', { detail: { modId, data: mergedObj } })); } catch (_) {}
                }
                return;
              }
            }
            if (!res.ok) throw new Error(`HTTP ${res.status}`);
            const okJson = await res.json().catch(() => null);
            if (okJson && okJson.updatedAt) lastServerUpdatedAt[modId] = Number(okJson.updatedAt);
            const t = new Date().toTimeString().slice(0, 8);
            const gzTag = okJson && okJson.compressed ? ' · Gzip' : '';
            setSyncPill(`🟢 已实时存入 D1 后端 ${t}${gzTag}`, 'ok');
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

    /** 加载单个模块状态：本地 IndexedDB 秒开，后台静默按 30s 节流向 D1 校验更新，彻底消除切换板块网络延迟 */
    async load(modId, opts = {}) {
      if (Undo && Undo._pendingRestore && Undo._pendingRestore.modId === modId) {
        const restored = Undo._pendingRestore.data;
        Undo._pendingRestore = null;
        return restored;
      }
      let best = await idbGet(modId);

      // 0. D1 后端直连读取（本地已有缓存时立即返回不阻塞 UI，后台静默核对最新时间戳）
      if (!isLocalOnlyMod(modId)) {
        const syncRemote = async () => {
          if (remoteSyncInFlight[modId]) return remoteSyncInFlight[modId];
          remoteSyncInFlight[modId] = (async () => {
            try {
              if (!(await checkD1Available())) return null;
              remoteSyncLastCheck[modId] = Date.now();
              const r = await fetchWithTimeout(`/api/data/${encodeURIComponent(modId)}`, { credentials: 'same-origin' }, 8000);
              if (!r.ok) return null;
              const j = await r.json();
              if (j && j.ok && j.exists && j.data) {
                if (j.updatedAt) lastServerUpdatedAt[modId] = Number(j.updatedAt);
                const remoteTs = j.data._updatedAt || j.updatedAt || 0;
                const latestLocal = await idbGet(modId);
                const localTs = (latestLocal && latestLocal._updatedAt) || 0;
                if (!latestLocal || remoteTs > localTs) {
                  await idbSet(modId, j.data);
                  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
                    try { window.dispatchEvent(new CustomEvent('wb-store-updated', { detail: { modId, data: j.data } })); } catch (_) {}
                  }
                  return j.data;
                }
              }
            } catch { /* ignore */ }
            return null;
          })();
          try { return await remoteSyncInFlight[modId]; } finally { delete remoteSyncInFlight[modId]; }
        };

        if (best && !opts.forceRemote) {
          if (Undo) Undo.seed(modId, best);
          const lastChk = remoteSyncLastCheck[modId] || 0;
          if (Date.now() - lastChk >= REMOTE_SYNC_TTL_MS) {
            syncRemote().catch(() => {});
          }
          return best;
        }
        if (await checkD1Available()) {
          const remoteData = await syncRemote();
          if (remoteData) best = remoteData;
          if (best && Undo) Undo.seed(modId, best);
          return best;
        }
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

    localTodayStr() {
      const d = new Date();
      return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
    },

    formatDate(val) {
      if (val === null || val === undefined || val === '') return '';
      if (val instanceof Date && !isNaN(val.getTime())) {
        const adj = (val.getHours() === 23 && val.getMinutes() >= 55)
          ? new Date(val.getTime() + 10 * 60 * 1000)
          : val;
        return `${adj.getFullYear()}-${String(adj.getMonth() + 1).padStart(2, '0')}-${String(adj.getDate()).padStart(2, '0')}`;
      }
      const serialNum = (typeof val === 'number')
        ? val
        : ((typeof val === 'string' && /^\d{5}(?:\.\d+)?$/.test(val.trim())) ? Number(val.trim()) : NaN);
      if (Number.isFinite(serialNum) && serialNum > 20000 && serialNum < 80000) {
        const d = new Date(Date.UTC(1899, 11, 30) + Math.floor(serialNum) * 86400000);
        if (!isNaN(d.getTime())) {
          return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}-${String(d.getUTCDate()).padStart(2, '0')}`;
        }
      }
      const s = Utils.cleanStr(val)
        .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
        .replace(/年|月/g, '-')
        .replace(/[日号]/g, '')
        .replace(/[\/.\,，、。．·—–－／\\_]+/g, '-');
      // YYYY-M-D
      const m1 = s.match(/(\d{4})-(\d{1,2})-(\d{1,2})/);
      if (m1 && Number(m1[2]) >= 1 && Number(m1[2]) <= 12 && Number(m1[3]) >= 1 && Number(m1[3]) <= 31) {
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
      let s = Utils.cleanStr(val)
        .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
        .replace(/[．。·]/g, '.')
        .replace(/[，、]/g, ',')
        .replace(/\s+/g, '');
      if (!s) return 0;
      // 先剥离尾部单位文字（如 "1,5双" / "4,00卷" / "30个"），防止尾字破坏印尼逗号小数判定
      const leadTok = s.match(/^[+-]?\d[\d.,]*/);
      if (leadTok) s = leadTok[0];
      if (s.includes('.') && s.includes(',')) {
        s = s.lastIndexOf('.') > s.lastIndexOf(',') ? s.replace(/,/g, '') : s.replace(/\./g, '').replace(/,/g, '.');
      } else if (s.includes(',')) {
        if (/^[+-]?[1-9]\d{0,2}(,\d{3}){2,}$/.test(s)) {
          s = s.replace(/,/g, '');
        } else {
          const m = s.match(/^([+-]?\d+),(\d+)$/);
          if (m) {
            const ip = m[1].replace(/^[+-]/, '');
            s = (m[2].length !== 3 || ip === '0' || ip.length >= 4) ? `${m[1]}.${m[2]}` : `${m[1]}${m[2]}`;
          } else {
            s = s.replace(/,/g, '');
          }
        }
      } else if (/^[+-]?\d{1,3}(\.\d{3}){2,}$/.test(s)) {
        s = s.replace(/\./g, '');
      }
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
        const parseHtmlTableWithSpans = (tbl) => {
          const grid = [];
          const trs = Array.from(tbl.querySelectorAll('tr'));
          for (let r = 0; r < trs.length; r++) {
            if (!grid[r]) grid[r] = [];
            let c = 0;
            const cells = Array.from(trs[r].querySelectorAll('th,td'));
            for (const td of cells) {
              while (grid[r][c] !== undefined) c++;
              const rs = Math.max(1, Math.min(200, parseInt(td.getAttribute('rowspan') || '1', 10) || 1));
              const cs = Math.max(1, Math.min(30, parseInt(td.getAttribute('colspan') || '1', 10) || 1));
              const txt = Utils.cleanStr(td.textContent);
              for (let dr = 0; dr < rs; dr++) {
                const rr = r + dr;
                if (!grid[rr]) grid[rr] = [];
                for (let dc = 0; dc < cs; dc++) {
                  if (grid[rr][c + dc] === undefined) grid[rr][c + dc] = txt;
                }
              }
              c += cs;
            }
          }
          return grid.map(row => Array.from({ length: row.length }, (_, idx) => (row[idx] === undefined ? '' : row[idx])));
        };
        tables.forEach((tbl, idx) => {
          const name = `HTML表_${idx + 1}`;
          const rows = parseHtmlTableWithSpans(tbl);
          if (rows.length > 0) {
            sheetNames.push(name);
            sheets[name] = rows;
          }
        });
        return { sheetNames, sheets, fileName: file.name };
      }

      const unwrapEjVal = (val) => {
        if (val === null || val === undefined) return '';
        if (val instanceof Date) {
          return `${val.getUTCFullYear()}-${String(val.getUTCMonth() + 1).padStart(2, '0')}-${String(val.getUTCDate()).padStart(2, '0')}`;
        }
        if (typeof val === 'object') {
          if (Array.isArray(val.richText)) return val.richText.map(t => t.text || '').join('');
          if (val.result !== undefined) return unwrapEjVal(val.result);
          if (val.text !== undefined) return String(val.text);
          if (val.hyperlink && val.text === undefined) return String(val.hyperlink);
          return '';
        }
        return String(val);
      };

      const readViaExcelJs = async (arrayBuf) => {
        if (!global.ExcelJS) return null;
        const ejWb = new global.ExcelJS.Workbook();
        await ejWb.xlsx.load(arrayBuf.slice(0));
        const ejSheets = {};
        const ejNames = [];
        ejWb.worksheets.forEach(ws => {
          const rows = [];
          const maxR = Math.min(ws.actualRowCount ? Math.max(ws.rowCount, ws.actualRowCount) : ws.rowCount, 50000);
          let maxC = 0;
          ws.eachRow({ includeEmpty: false }, (row, rowNumber) => {
            if (rowNumber > maxR) return;
            const arr = [];
            row.eachCell({ includeEmpty: false }, (cell, colNumber) => {
              if (colNumber > 120) return;
              arr[colNumber - 1] = unwrapEjVal(cell.value);
              if (colNumber > maxC) maxC = colNumber;
            });
            rows[rowNumber - 1] = arr;
          });
          for (let r = 0; r < rows.length; r++) {
            if (!rows[r]) rows[r] = [];
            for (let c = 0; c < maxC; c++) {
              if (rows[r][c] === undefined) rows[r][c] = '';
            }
          }
          // 填充合并单元格
          const merges = (ws.model && Array.isArray(ws.model.merges)) ? ws.model.merges : [];
          merges.forEach(ref => {
            const m = String(ref).match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/i);
            if (!m) return;
            const colToIdx = s => s.toUpperCase().split('').reduce((a, ch) => a * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
            const c0 = colToIdx(m[1]), r0 = Number(m[2]) - 1, c1 = colToIdx(m[3]), r1 = Number(m[4]) - 1;
            if (r0 < 0 || c0 < 0 || r1 - r0 > 200 || c1 - c0 > 30) return;
            const v = (rows[r0] && rows[r0][c0] !== undefined) ? rows[r0][c0] : '';
            if (v === '') return;
            for (let r = r0; r <= r1; r++) {
              if (!rows[r]) rows[r] = [];
              for (let c = c0; c <= c1; c++) {
                if (rows[r][c] === undefined || rows[r][c] === '') rows[r][c] = v;
              }
            }
          });
          ejNames.push(ws.name);
          ejSheets[ws.name] = rows;
        });
        return ejNames.length ? { sheetNames: ejNames, sheets: ejSheets, fileName: file.name, wb: null } : null;
      };

      // 纯浏览器 ZIP Central Directory 容错读取器（专治 WPS/openpyxl/钉钉 等压缩头错位引发的 Bad compressed size）
      const readViaCentralDirXlsx = async (arrayBuf) => {
        if (typeof DecompressionStream === 'undefined' || typeof DOMParser === 'undefined') return null;
        const u8 = new Uint8Array(arrayBuf);
        const dv = new DataView(u8.buffer, u8.byteOffset, u8.byteLength);
        let eocd = -1;
        for (let i = u8.length - 22; i >= Math.max(0, u8.length - 65557); i--) {
          if (dv.getUint32(i, true) === 0x06054b50) { eocd = i; break; }
        }
        if (eocd < 0) return null;
        const cdSize = dv.getUint32(eocd + 12, true);
        const cdOffset = dv.getUint32(eocd + 16, true);
        const entries = new Map();
        const td = new TextDecoder('utf-8');
        let p = cdOffset;
        while (p + 46 <= cdOffset + cdSize && p + 46 <= u8.length) {
          if (dv.getUint32(p, true) !== 0x02014b50) break;
          const method = dv.getUint16(p + 10, true);
          const compSize = dv.getUint32(p + 20, true);
          const nameLen = dv.getUint16(p + 28, true);
          const extraLen = dv.getUint16(p + 30, true);
          const commentLen = dv.getUint16(p + 32, true);
          const localOff = dv.getUint32(p + 42, true);
          const entryName = td.decode(u8.subarray(p + 46, p + 46 + nameLen));
          entries.set(entryName.replace(/^\/+/, ''), { method, compSize, localOff });
          p += 46 + nameLen + extraLen + commentLen;
        }
        const readEntryText = async (path) => {
          const info = entries.get(path.replace(/^\/+/, ''));
          if (!info || info.localOff + 30 > u8.length) return '';
          const lh = info.localOff;
          const lhNameLen = dv.getUint16(lh + 26, true);
          const lhExtraLen = dv.getUint16(lh + 28, true);
          const dataStart = lh + 30 + lhNameLen + lhExtraLen;
          const comp = u8.subarray(dataStart, Math.min(u8.length, dataStart + info.compSize));
          if (info.method === 0) return td.decode(comp);
          if (info.method === 8) {
            const ds = new DecompressionStream('deflate-raw');
            const stream = new Blob([comp]).stream().pipeThrough(ds);
            return await new Response(stream).text();
          }
          return '';
        };
        const dp = new DOMParser();
        const parseXml = (txt) => txt ? dp.parseFromString(txt, 'application/xml') : null;
        const sharedStrings = [];
        const ssXml = parseXml(await readEntryText('xl/sharedStrings.xml'));
        if (ssXml) {
          ssXml.querySelectorAll('si').forEach(si => {
            const parts = Array.from(si.querySelectorAll('t')).map(t => t.textContent || '');
            sharedStrings.push(parts.join(''));
          });
        }
        const wbXml = parseXml(await readEntryText('xl/workbook.xml'));
        const relsXml = parseXml(await readEntryText('xl/_rels/workbook.xml.rels'));
        if (!wbXml) return null;
        const ridToTarget = {};
        if (relsXml) {
          relsXml.querySelectorAll('Relationship').forEach(rel => {
            const id = rel.getAttribute('Id') || '';
            let tgt = (rel.getAttribute('Target') || '').replace(/^\/+/, '');
            if (tgt && !tgt.startsWith('xl/')) tgt = 'xl/' + tgt;
            if (id && tgt) ridToTarget[id] = tgt;
          });
        }
        const colIdxFromRef = ref => {
          const m = String(ref || '').match(/^([A-Z]+)/i);
          if (!m) return -1;
          return m[1].toUpperCase().split('').reduce((a, ch) => a * 26 + (ch.charCodeAt(0) - 64), 0) - 1;
        };
        const outSheets = {};
        const outNames = [];
        const sheetEls = Array.from(wbXml.querySelectorAll('sheet'));
        for (let idx = 0; idx < sheetEls.length; idx++) {
          const el = sheetEls[idx];
          const sName = el.getAttribute('name') || `Sheet${idx + 1}`;
          const rid = el.getAttribute('r:id') || el.getAttributeNS('http://schemas.openxmlformats.org/officeDocument/2006/relationships', 'id') || '';
          const target = ridToTarget[rid] || `xl/worksheets/sheet${idx + 1}.xml`;
          const wsXml = parseXml(await readEntryText(target));
          if (!wsXml) continue;
          const rows = [];
          let maxC = 0;
          wsXml.querySelectorAll('sheetData > row').forEach(rEl => {
            const rNum = parseInt(rEl.getAttribute('r') || '0', 10);
            const rIdx = rNum > 0 ? rNum - 1 : rows.length;
            const arr = [];
            rEl.querySelectorAll('c').forEach(cEl => {
              const ref = cEl.getAttribute('r') || '';
              const cIdx = ref ? colIdxFromRef(ref) : arr.length;
              if (cIdx < 0 || cIdx > 120) return;
              const t = cEl.getAttribute('t') || '';
              let val = '';
              if (t === 's') {
                const vEl = cEl.querySelector('v');
                const si = vEl ? parseInt(vEl.textContent || '-1', 10) : -1;
                val = (si >= 0 && si < sharedStrings.length) ? sharedStrings[si] : '';
              } else if (t === 'inlineStr') {
                val = Array.from(cEl.querySelectorAll('t')).map(x => x.textContent || '').join('');
              } else if (t === 'b') {
                const vEl = cEl.querySelector('v');
                val = vEl && vEl.textContent === '1' ? 'TRUE' : 'FALSE';
              } else {
                const vEl = cEl.querySelector('v');
                val = vEl ? (vEl.textContent || '') : '';
              }
              arr[cIdx] = val;
              if (cIdx + 1 > maxC) maxC = cIdx + 1;
            });
            rows[rIdx] = arr;
          });
          for (let r = 0; r < rows.length; r++) {
            if (!rows[r]) rows[r] = [];
            for (let c = 0; c < maxC; c++) {
              if (rows[r][c] === undefined) rows[r][c] = '';
            }
          }
          outNames.push(sName);
          outSheets[sName] = rows;
        }
        return outNames.length ? { sheetNames: outNames, sheets: outSheets, fileName: file.name, wb: null } : null;
      };

      let wb = null;
      try {
        wb = XLSX.read(buf, { type: 'array', raw: false, cellDates: false, cellStyles: true });
      } catch (xlsxErr) {
        // SheetJS 遇到 WPS/openpyxl 非标准压缩头（如 Bad compressed size）时，依次降级到 ExcelJS 与 Central Directory 容错读取器
        try {
          const ejRes = await readViaExcelJs(buf);
          if (ejRes) return ejRes;
        } catch (_) { /* 继续尝试纯 JS Central Directory 读取 */ }
        try {
          const cdRes = await readViaCentralDirXlsx(buf);
          if (cdRes) return cdRes;
        } catch (_) { /* 全部失败则抛原错误 */ }
        throw xlsxErr;
      }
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
        const rows = XLSX.utils.sheet_to_json(ws, { header: 1, defval: '', raw: false });
        if (ws && ws['!ref'] && Array.isArray(ws['!merges']) && ws['!merges'].length) {
          const refRange = XLSX.utils.decode_range(ws['!ref']);
          for (const mg of ws['!merges']) {
            if (!mg || !mg.s || !mg.e) continue;
            const r0 = mg.s.r - refRange.s.r;
            const c0 = mg.s.c - refRange.s.c;
            const r1 = mg.e.r - refRange.s.r;
            const c1 = mg.e.c - refRange.s.c;
            if (r0 < 0 || c0 < 0 || r1 - r0 > 200 || c1 - c0 > 30) continue;
            const val = (rows[r0] && rows[r0][c0] !== undefined) ? rows[r0][c0] : '';
            if (val === '' || val === null || val === undefined) continue;
            for (let r = r0; r <= r1 && r < rows.length; r++) {
              if (!rows[r]) rows[r] = [];
              for (let c = c0; c <= c1; c++) {
                if (rows[r][c] === undefined || rows[r][c] === '') rows[r][c] = val;
              }
            }
          }
        }
        if (ws && ws['!ref']) {
          const refRange = XLSX.utils.decode_range(ws['!ref']);
          const sMap = [];
          let anyStrike = false;
          for (const k of Object.keys(ws)) {
            if (k.charCodeAt(0) === 33) continue;
            const cell = ws[k];
            const isStruck = !!(cell && cell.s && cell.s.font && (cell.s.font.strike === true || cell.s.font.strike === 1));
            if (!isStruck) continue;
            const pos = XLSX.utils.decode_cell(k);
            const rr = pos.r - refRange.s.r;
            const cc = pos.c - refRange.s.c;
            if (rr < 0 || cc < 0 || rr >= rows.length) continue;
            if (!sMap[rr]) sMap[rr] = [];
            sMap[rr][cc] = true;
            anyStrike = true;
          }
          if (anyStrike) {
            try { Object.defineProperty(rows, '_strikeMap', { value: sMap, enumerable: false, configurable: true }); } catch (_) { rows._strikeMap = sMap; }
          }
        }
        sheets[name] = rows;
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
      const defaultFmtKey = Format.getActiveKey();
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
              const fmt = Format.get(cfg.fmtKey || defaultFmtKey);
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

              const makeBorder = hexOrArgb => {
                const argb = toArgb(hexOrArgb) || 'FF000000';
                return {
                  top: { style: 'thin', color: { argb } },
                  bottom: { style: 'thin', color: { argb } },
                  left: { style: 'thin', color: { argb } },
                  right: { style: 'thin', color: { argb } }
                };
              };
              const explicit = !!cfg.preferExplicitStyle;
              const wrapCols = new Set(cfg.wrapCols || []);
              const colAligns = Array.isArray(cfg.colAligns) ? cfg.colAligns : null;
              const colFills = (cfg.colFills && typeof cfg.colFills === 'object') ? cfg.colFills : null;
              const colBorders = (cfg.colBorders && typeof cfg.colBorders === 'object') ? cfg.colBorders : null;
              const baseDataBorder = cfg.borderColor ? makeBorder(cfg.borderColor) : thinBorder;

              const hdrHeight = (explicit && Number(cfg.headerHeight) > 0)
                ? Number(cfg.headerHeight)
                : ((fmt && fmt.enabled && Number(fmt.rowHeight) > 0)
                  ? Number(fmt.rowHeight)
                  : ((tpl && tpl.headerHeight > 0) ? tpl.headerHeight : 22));
              const dataHeight = (explicit && Number(cfg.dataRowHeight) > 0)
                ? Number(cfg.dataRowHeight)
                : ((fmt && fmt.enabled && Number(fmt.rowHeight) > 0)
                  ? Number(fmt.rowHeight)
                  : ((tpl && tpl.dataRowHeight > 0) ? tpl.dataRowHeight : 20));

              // 写入表头行
              const hdrRow = ws.addRow(headers.map(h => String(h ?? '')));
              hdrRow.height = hdrHeight;
              for (let c = 0; c < colCount; c++) {
                const cell = hdrRow.getCell(c + 1);
                const tHdr = tpl && tpl.headerCells && tpl.headerCells[c];
                if (explicit && cfg.headerStyle) {
                  const hs = cfg.headerStyle;
                  cell.font = hs.font ? { ...hs.font } : { name: '宋体', size: 10, bold: true };
                  cell.alignment = hs.alignment ? { ...hs.alignment } : { horizontal: 'center', vertical: 'middle', wrapText: true };
                  if (hs.fill) cell.fill = hs.fill;
                  cell.border = hs.border ? hs.border : (cfg.headerBorderColor ? makeBorder(cfg.headerBorderColor) : thinBorder);
                } else if (fmt && fmt.enabled) {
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
                if (cfg.forceBlackFont) {
                  cell.font = { ...(cell.font && typeof cell.font === 'object' ? cell.font : { name: '宋体', size: 11, bold: true }), color: { argb: 'FF000000' } };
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
                  if (explicit && cfg.dataStyle) {
                    const ds = cfg.dataStyle;
                    cell.font = ds.font ? { ...ds.font } : { name: '等线', size: 9, color: { argb: 'FF000000' } };
                    cell.alignment = {
                      horizontal: (colAligns && colAligns[c]) || (ds.alignment && ds.alignment.horizontal) || 'left',
                      vertical: (ds.alignment && ds.alignment.vertical) || 'middle',
                      wrapText: wrapCols.has(c)
                    };
                    if (colFills && colFills[c]) {
                      const fArgb = toArgb(colFills[c]);
                      if (fArgb) cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: fArgb } };
                    }
                    cell.border = (colBorders && colBorders[c]) ? makeBorder(colBorders[c]) : baseDataBorder;
                  } else if (fmt && fmt.enabled) {
                    cell.font = {
                      name: (cFmt && cFmt.fontName) || fmt.fontName || '宋体',
                      size: Number((cFmt && cFmt.fontSize) || fmt.fontSize) || 11,
                      bold: !!(cFmt && cFmt.bold),
                      strike: !!(tData && tData.font && tData.font.strike),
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
                    cell.font = { ...(tData.font || { name: '宋体', size: 11 }) };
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
                  if (cfg.forceBlackFont) {
                    cell.font = { ...(cell.font && typeof cell.font === 'object' ? cell.font : { name: '宋体', size: 11 }), color: { argb: 'FF000000' } };
                  }
                  const sVal = String(rawRow[c] ?? '').trim();
                  if (textCols.has(c) || /^0\d+$/.test(sVal)) {
                    cell.numFmt = '@';
                  }
                }
              }

              if (cfg.autoFilter && colCount > 0) {
                ws.autoFilter = {
                  from: { row: 1, column: 1 },
                  to: { row: Math.max(1, rows.length + 1), column: colCount }
                };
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
          const isTableLike = rows.length > 1 || (rows[0] && rows[0].length > 1);
          if (hasTextRisk || isTableLike) {
            const html = '<html><head><meta charset="utf-8"></head><body><table style="border-collapse:collapse;">'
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

    async copyAsTSV(headers, rows, includeHeader = false, colOffset = 0, fmtKeyOverride = '', strikeMatrix = null) {
      const cleanCell = v => String(v ?? '').replace(/[\t\r\n]+/g, ' ');
      const lines = [];
      if (includeHeader && headers) {
        lines.push(headers.map(cleanCell).join('\t'));
      }
      for (const row of rows) {
        lines.push(row.map(cleanCell).join('\t'));
      }
      const plainText = lines.join('\n');

      // 写入带 mso-number-format:'\@' 的 HTML 表格，防止前导 0 丢失；若传入 strikeMatrix，则原样输出 <s> + text-decoration:line-through 保留删除线
      const fmt = Format.get(fmtKeyOverride || Format.getActiveKey());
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
            parts.push(`<tr${trAttr}>` + headers.map(h => `<th style="${thBase}">${Utils.escHtml(String(h ?? ''))}</th>`).join('') + '</tr>');
          }
          for (let rIdx = 0; rIdx < rows.length; rIdx++) {
            const row = rows[rIdx];
            const sRow = Array.isArray(strikeMatrix) ? strikeMatrix[rIdx] : null;
            parts.push(`<tr${trAttr}>` + row.map((v, cIdx) => {
              const s = String(v ?? '');
              const cFmt = (hasCols && fmt.colStyles[cIdx + colOffset]) ? fmt.colStyles[cIdx + colOffset] : fmt;
              const baseStyle = useFmt ? (hasCols ? buildStyle(cFmt) : defaultTdStyle) : '';
              const isStruck = !!(sRow === true || (Array.isArray(sRow) && sRow[cIdx]));
              const styleParts = [baseStyle];
              if (isStruck) styleParts.push('text-decoration:line-through;text-decoration-line:line-through');
              if (Utils.needsExcelTextFormat(s)) styleParts.push(`mso-number-format:'\\@'`);
              const styleStr = styleParts.filter(Boolean).join(';');
              const styleAttr = styleStr ? ` style="${styleStr}"` : '';
              const inner = isStruck ? `<s>${Utils.escHtml(s)}</s>` : Utils.escHtml(s);
              return `<td${styleAttr}>${inner}</td>`;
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

    renderPagedTable(container, { headers, rows, page = 1, pageSize = 100, rowClassFn, cellRenderFn, onPageChange, onCellEdit, canEditCell }) {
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

      const COL_WIDTH_KEY = 'wb_col_widths_v1';
      const TBL_HEIGHT_KEY = 'wb_table_heights_v1';
      let savedWidths = {};
      let savedHeight = 0;
      try {
        const allW = JSON.parse(localStorage.getItem(COL_WIDTH_KEY) || '{}');
        if (allW[tblKey] && typeof allW[tblKey] === 'object') savedWidths = allW[tblKey];
      } catch (_) {}
      try {
        const allH = JSON.parse(localStorage.getItem(TBL_HEIGHT_KEY) || '{}');
        if (Number(allH[tblKey]) >= 160) savedHeight = Number(allH[tblKey]);
      } catch (_) {}

      let html = `<div class="table-wrap"${savedHeight ? ` style="max-height:${savedHeight}px;height:${savedHeight}px;"` : ''}><table class="data-table"><thead><tr><th class="col-idx" title="点击全选当前页">#</th>`;
      colOrder.forEach((origCIdx, dispIdx) => {
        const h = headers[origCIdx];
        const w = Number(savedWidths[origCIdx]);
        const st = w > 30 ? ` style="width:${w}px;min-width:${w}px;max-width:${w}px;"` : '';
        html += `<th class="col-hdr" data-c="${dispIdx}" data-orig-c="${origCIdx}"${st} title="拖动可连续选多列，拖动右边界可调列宽（双击自适应）">${Utils.escHtml(h)}<span class="col-resizer" data-c="${dispIdx}" data-orig-c="${origCIdx}" title="拖动调整列宽（双击自适应）"></span></th>`;
      });
      html += `</tr></thead><tbody>`;

      if (slice.length === 0) {
        html += `<tr><td colspan="${headers.length + 1}" class="empty-cell">暂无数据</td></tr>`;
      } else {
        slice.forEach((row, i) => {
          const absIdx = start + i;
          const cls = rowClassFn ? rowClassFn(row, absIdx) : '';
          html += `<tr class="${cls}"><td class="col-idx" data-r="${i}" title="单击/拖动选中整行">${absIdx + 1}</td>`;
          colOrder.forEach((origCIdx, dispIdx) => {
            const val = row[origCIdx] ?? '';
            const rendered = cellRenderFn ? cellRenderFn(val, row, absIdx, origCIdx) : Utils.escHtml(val);
            const w = Number(savedWidths[origCIdx]);
            const st = w > 30 ? ` class="wb-col-custom" style="width:${w}px;min-width:${w}px;max-width:${w}px;"` : '';
            html += `<td data-r="${i}" data-c="${dispIdx}"${st}>${rendered}</td>`;
          });
          html += `</tr>`;
        });
      }
      html += `</tbody></table></div><div class="table-resize-bar" title="上下拖动调整表格面板高度（双击恢复默认）"></div>`;

      html += `<div class="pager-bar">
        <span class="pager-info">共 <b>${total}</b> 行（${total ? start + 1 : 0}–${Math.min(start + pageSize, total)}）</span>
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

        // 拖动平移（✋ 拖动开关 / Space / Ctrl / Alt / 中键）由全局单委托引擎 Utils.installGlobalPanEngine() 统一处理，避免重渲染泄漏监听器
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
            Utils.renderPagedTable(container, { headers, rows, page: curPage, pageSize, rowClassFn, cellRenderFn, onPageChange, onCellEdit, canEditCell });
            Utils.toast('已调整表格列顺序', 'success');
          }
        });
        tbl.addEventListener('dragend', () => {
          dragFromDispIdx = null;
          tbl.querySelectorAll('th.wb-th-dragging, th.wb-th-over').forEach(el => el.classList.remove('wb-th-dragging', 'wb-th-over'));
        });

        // 1) 拖动表头右边界调列宽（双击自适应展开完整内容）
        const applyColWidth = (dispIdx, origCIdx, px) => {
          const w = Math.max(54, Math.min(900, Math.round(px)));
          const th = tbl.tHead && tbl.tHead.rows[0] && tbl.tHead.rows[0].cells[dispIdx + 1];
          if (th) { th.style.width = `${w}px`; th.style.minWidth = `${w}px`; th.style.maxWidth = `${w}px`; }
          const rowsEl = tbl.tBodies[0] ? tbl.tBodies[0].rows : [];
          for (let i = 0; i < rowsEl.length; i++) {
            const td = rowsEl[i].cells[dispIdx + 1];
            if (td) { td.classList.add('wb-col-custom'); td.style.width = `${w}px`; td.style.minWidth = `${w}px`; td.style.maxWidth = `${w}px`; }
          }
          savedWidths[origCIdx] = w;
          try {
            const allW = JSON.parse(localStorage.getItem(COL_WIDTH_KEY) || '{}');
            allW[tblKey] = savedWidths;
            localStorage.setItem(COL_WIDTH_KEY, JSON.stringify(allW));
          } catch (_) {}
        };

        tbl.querySelectorAll('.col-resizer').forEach(resizer => {
          resizer.addEventListener('mousedown', e => {
            e.preventDefault();
            e.stopPropagation();
            const dispIdx = Number(resizer.dataset.c);
            const origCIdx = Number(resizer.dataset.origC);
            const th = resizer.parentElement;
            const startX = e.clientX;
            const startW = th ? th.getBoundingClientRect().width : 120;
            resizer.classList.add('resizing');
            const onMove = ev => { applyColWidth(dispIdx, origCIdx, startW + (ev.clientX - startX)); };
            const onUp = () => {
              resizer.classList.remove('resizing');
              window.removeEventListener('mousemove', onMove);
              window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
          });
          resizer.addEventListener('dblclick', e => {
            e.preventDefault();
            e.stopPropagation();
            const dispIdx = Number(resizer.dataset.c);
            const origCIdx = Number(resizer.dataset.origC);
            const rowsEl = tbl.tBodies[0] ? tbl.tBodies[0].rows : [];
            let maxW = 90;
            const th = resizer.parentElement;
            if (th) maxW = Math.max(maxW, th.scrollWidth + 14);
            for (let i = 0; i < rowsEl.length; i++) {
              const td = rowsEl[i].cells[dispIdx + 1];
              if (td) {
                const prevMax = td.style.maxWidth;
                td.style.maxWidth = 'none';
                maxW = Math.max(maxW, td.scrollWidth + 16);
                td.style.maxWidth = prevMax;
              }
            }
            applyColWidth(dispIdx, origCIdx, Math.min(720, maxW));
          });
        });

        // 2) 拖动表格下边界调整面板高度（双击恢复默认高度）
        const resizeBar = container.querySelector('.table-resize-bar');
        if (resizeBar && wrapEl) {
          resizeBar.addEventListener('mousedown', e => {
            e.preventDefault();
            const startY = e.clientY;
            const startH = wrapEl.getBoundingClientRect().height;
            resizeBar.classList.add('resizing');
            const onMove = ev => {
              const nh = Math.max(160, Math.min(window.innerHeight - 120, Math.round(startH + (ev.clientY - startY))));
              wrapEl.style.maxHeight = `${nh}px`;
              wrapEl.style.height = `${nh}px`;
              try {
                const allH = JSON.parse(localStorage.getItem(TBL_HEIGHT_KEY) || '{}');
                allH[tblKey] = nh;
                localStorage.setItem(TBL_HEIGHT_KEY, JSON.stringify(allH));
              } catch (_) {}
            };
            const onUp = () => {
              resizeBar.classList.remove('resizing');
              window.removeEventListener('mousemove', onMove);
              window.removeEventListener('mouseup', onUp);
            };
            window.addEventListener('mousemove', onMove);
            window.addEventListener('mouseup', onUp);
          });
          resizeBar.addEventListener('dblclick', () => {
            wrapEl.style.maxHeight = '';
            wrapEl.style.height = '';
            try {
              const allH = JSON.parse(localStorage.getItem(TBL_HEIGHT_KEY) || '{}');
              delete allH[tblKey];
              localStorage.setItem(TBL_HEIGHT_KEY, JSON.stringify(allH));
            } catch (_) {}
          });
        }

        // 3) HJF/Excel 同款三模式拖拽框选（单元格/整列/整行）+ 拖到四边边界 60fps 自动平滑滚屏
        let dragMode = null; // 'cell' | 'col' | 'row'
        let lastClientX = 0, lastClientY = 0;
        let autoScrollRaf = null;

        const stopAutoScroll = () => {
          if (autoScrollRaf) {
            cancelAnimationFrame(autoScrollRaf);
            autoScrollRaf = null;
          }
        };

        const updateSelectionByPoint = (clientX, clientY) => {
          if (!dragMode || !sel || !wrapEl) return;
          const rect = dragRect || wrapEl.getBoundingClientRect();
          const px = Math.max(rect.left + 8, Math.min(rect.right - 8, clientX));
          const py = Math.max(rect.top + 8, Math.min(rect.bottom - 8, clientY));
          const el = document.elementFromPoint(px, py);
          if (!el || !tbl.contains(el)) return;
          if (dragMode === 'cell') {
            const td = el.closest('td[data-r][data-c]');
            if (td) {
              const nr = Number(td.dataset.r), nc = Number(td.dataset.c);
              if (sel.r2 !== nr || sel.c2 !== nc) { sel.r2 = nr; sel.c2 = nc; paintSel(); }
            }
          } else if (dragMode === 'col') {
            const th = el.closest('th.col-hdr[data-c]');
            const td = el.closest('td[data-r][data-c]');
            const nc = th ? Number(th.dataset.c) : (td ? Number(td.dataset.c) : -1);
            if (nc >= 0 && sel.c2 !== nc) { sel.c2 = nc; sel.r2 = slice.length - 1; paintSel(); }
          } else if (dragMode === 'row') {
            const rIdx = el.closest('td.col-idx[data-r]');
            const td = el.closest('td[data-r][data-c]');
            const nr = rIdx ? Number(rIdx.dataset.r) : (td ? Number(td.dataset.r) : -1);
            if (nr >= 0 && sel.r2 !== nr) { sel.r2 = nr; sel.c2 = headers.length - 1; paintSel(); }
          }
        };

        let dragRect = null;
        let moveRaf = 0;

        const runAutoScroll = () => {
          if (!dragMode || !wrapEl) { stopAutoScroll(); return; }
          const rect = dragRect || wrapEl.getBoundingClientRect();
          const edge = 42;
          let dx = 0, dy = 0;
          if (lastClientX > rect.right - edge) dx = Math.min(28, Math.max(4, (lastClientX - (rect.right - edge)) * 0.6));
          else if (lastClientX < rect.left + edge + 36) dx = -Math.min(28, Math.max(4, ((rect.left + edge + 36) - lastClientX) * 0.6));
          if (lastClientY > rect.bottom - edge) dy = Math.min(24, Math.max(4, (lastClientY - (rect.bottom - edge)) * 0.55));
          else if (lastClientY < rect.top + edge + 28) dy = -Math.min(24, Math.max(4, ((rect.top + edge + 28) - lastClientY) * 0.55));
          if (dx !== 0 || dy !== 0) {
            wrapEl.scrollLeft += dx;
            wrapEl.scrollTop += dy;
            updateSelectionByPoint(lastClientX, lastClientY);
          }
          autoScrollRaf = requestAnimationFrame(runAutoScroll);
        };

        const startDrag = (mode, ev) => {
          dragMode = mode;
          dragging = true;
          lastClientX = ev.clientX;
          lastClientY = ev.clientY;
          dragRect = wrapEl ? wrapEl.getBoundingClientRect() : null;
          global._wbTableMouseMove = mv => {
            if (!dragMode) return;
            lastClientX = mv.clientX;
            lastClientY = mv.clientY;
            if (!moveRaf) {
              moveRaf = requestAnimationFrame(() => {
                moveRaf = 0;
                if (dragMode) updateSelectionByPoint(lastClientX, lastClientY);
              });
            }
          };
          global._wbTableMouseUp = () => {
            dragMode = null;
            dragging = false;
            dragRect = null;
            global._wbTableMouseMove = null;
            if (moveRaf) { cancelAnimationFrame(moveRaf); moveRaf = 0; }
            stopAutoScroll();
          };
          stopAutoScroll();
          autoScrollRaf = requestAnimationFrame(runAutoScroll);
        };

        const openInlineEditor = (td) => {
          if (!td || typeof onCellEdit !== 'function') return false;
          const r = Number(td.dataset.r), c = Number(td.dataset.c);
          const origC = colOrder[c] !== undefined ? colOrder[c] : c;
          const absIdx = start + r;
          if (typeof canEditCell === 'function' && !canEditCell(absIdx, origC)) return false;
          if (td.querySelector('input.wb-inline-edit')) return true;
          const origHtml = td.innerHTML;
          const rawVal = slice[r] ? String(slice[r][origC] ?? '') : '';
          const inp = document.createElement('input');
          inp.type = 'text';
          inp.className = 'wb-inline-edit';
          inp.value = rawVal;
          inp.style.cssText = 'width:100%;min-width:68px;box-sizing:border-box;padding:2px 6px;font:inherit;border:2px solid #2563eb;border-radius:4px;background:#fff;color:#0f172a;outline:none;';
          td.innerHTML = '';
          td.appendChild(inp);
          inp.focus();
          inp.select();
          let settled = false;
          const finish = (commit) => {
            if (settled) return;
            settled = true;
            const nextVal = inp.value;
            if (commit && nextVal !== rawVal) {
              onCellEdit(absIdx, origC, nextVal, td);
            } else {
              td.innerHTML = origHtml;
            }
          };
          inp.addEventListener('keydown', ke => {
            if (ke.key === 'Enter') { ke.preventDefault(); ke.stopPropagation(); finish(true); }
            else if (ke.key === 'Escape') { ke.preventDefault(); ke.stopPropagation(); finish(false); }
          });
          inp.addEventListener('blur', () => finish(true));
          return true;
        };

        const registerActiveEdit = () => {
          global._wbActiveTableEdit = () => {
            if (!container.isConnected || !sel || typeof onCellEdit !== 'function') return false;
            const b = getBounds();
            if (!b) return false;
            const tr = tbl.tBodies[0] && tbl.tBodies[0].rows[b.rMin];
            const td = tr && tr.cells[b.cMin + 1];
            return td ? openInlineEditor(td) : false;
          };
        };

        tbl.addEventListener('mousedown', e => {
          if (e.button !== 0 || e.ctrlKey || e.altKey) return;
          if (e.target.closest('.col-resizer, button, a, input, select, textarea')) return;
          if (document.activeElement && /^(INPUT|TEXTAREA|SELECT)$/.test(document.activeElement.tagName)) {
            try { document.activeElement.blur(); } catch {}
          }
          const td = e.target.closest('td[data-r][data-c]');
          if (td) {
            const r = Number(td.dataset.r), c = Number(td.dataset.c);
            sel = e.shiftKey && sel ? { r1: sel.r1, c1: sel.c1, r2: r, c2: c } : { r1: r, c1: c, r2: r, c2: c };
            registerActiveTable();
            registerActiveEdit();
            paintSel();
            startDrag('cell', e);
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
            startDrag('col', e);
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
            startDrag('row', e);
            return;
          }
          if (e.target.closest('th.col-idx')) {
            sel = { r1: 0, c1: 0, r2: slice.length - 1, c2: headers.length - 1 };
            registerActiveTable();
            paintSel();
          }
        });

        tbl.addEventListener('dblclick', e => {
          const td = e.target.closest('td[data-r][data-c]');
          if (!td || e.target.closest('button, a, input, select, textarea')) return;
          if (typeof onCellEdit === 'function') openInlineEditor(td);
        });

        if (!global._wbTableGlobalBound) {
          global._wbTableGlobalBound = true;
          window.addEventListener('mousemove', ev => { global._wbTableMouseMove && global._wbTableMouseMove(ev); });
          document.addEventListener('mouseup', () => { global._wbTableMouseUp && global._wbTableMouseUp(); });
          document.addEventListener('keydown', e => {
            const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
            if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
            const openModal = Array.from(document.querySelectorAll('.modal-overlay')).some(el => {
              const st = getComputedStyle(el);
              return st.display !== 'none' && st.visibility !== 'hidden' && el.offsetParent !== null;
            });
            if (openModal) return;
            if (e.key === 'Enter' && !e.ctrlKey && !e.metaKey && !e.altKey) {
              if (typeof global._wbActiveTableEdit === 'function' && global._wbActiveTableEdit()) {
                e.preventDefault();
                return;
              }
            }
            if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'c') {
              const winSel = window.getSelection ? String(window.getSelection()) : '';
              if (winSel && winSel.trim().length > 0) return;
              if (typeof global._wbActiveTableCopy === 'function') {
                const handled = global._wbActiveTableCopy();
                if (handled) e.preventDefault();
              }
            }
          });
        }
        global._wbTableMouseUp = () => { dragMode = null; dragging = false; stopAutoScroll(); };
      }
    },

    // 全站统一拖动平移引擎（单委托零泄漏，兼容所有 .table-wrap / 辅料仓 / 劳保 / 气体 / 分页表 / 弹窗表格）
    isPanModeEnabled() {
      return Boolean(global.__wbPanModeEnabled);
    },

    syncPanModeButtons() {
      if (typeof document === 'undefined') return;
      const on = Boolean(global.__wbPanModeEnabled);
      document.querySelectorAll('.wb-pan-btn').forEach(btn => {
        btn.classList.toggle('is-pan', on);
        btn.textContent = on ? '✋ 拖动' : '🖱️ 选格';
      });
    },

    togglePanMode(forceVal, opts = {}) {
      const next = typeof forceVal === 'boolean' ? forceVal : !global.__wbPanModeEnabled;
      global.__wbPanModeEnabled = next;
      if (typeof document !== 'undefined') {
        document.body.classList.toggle('wb-pan-mode-active', next || Boolean(global.__wbSpacePanHeld));
        this.syncPanModeButtons();
        // 同步 3 个嵌入出库表 iframe（HJF / KPS / OST新）
        ['wb-hjf-iframe', 'wb-kps-iframe', 'wb-ost-embed-iframe'].forEach(fid => {
          const ifr = document.getElementById(fid);
          if (ifr && ifr.contentWindow) {
            try { ifr.contentWindow.postMessage({ type: 'wb-set-pan-mode', enabled: next }, '*'); } catch {}
          }
        });
      }
      if (!opts.silent) {
        this.toast(next ? '已切换拖动平移模式' : '已切换框选复制模式', 'info');
      }
      return next;
    },

    installGlobalPanEngine() {
      if (typeof document === 'undefined' || global.__wbGlobalPanInstalled) return;
      global.__wbGlobalPanInstalled = true;
      global.__wbPanModeEnabled = Boolean(global.__wbPanModeEnabled);
      global.__wbSpacePanHeld = false;

      const PAN_WRAP_SEL = '.table-wrap, .aux-grid-wrap, .lb-excel-wrap, .gb-xl-wrap, .gb-stage, .m1-off-wrap, #gb-ledger-scroll, #gb-queue-scroll, #ost-sm-wrap, #aux-quota-wrap, [data-wb-pan-wrap]';
      if (!document.getElementById('wb-pan-global-style')) {
        const st = document.createElement('style');
        st.id = 'wb-pan-global-style';
        st.textContent = `
          body.wb-pan-mode-active .table-wrap, body.wb-pan-mode-active .table-wrap td, body.wb-pan-mode-active .table-wrap th,
          body.wb-pan-mode-active .aux-grid-wrap, body.wb-pan-mode-active .aux-grid-wrap td, body.wb-pan-mode-active .aux-grid-wrap th,
          body.wb-pan-mode-active .lb-excel-wrap, body.wb-pan-mode-active .lb-excel-wrap td, body.wb-pan-mode-active .lb-excel-wrap th,
          body.wb-pan-mode-active .gb-xl-wrap, body.wb-pan-mode-active .gb-xl-wrap td, body.wb-pan-mode-active .gb-xl-wrap th,
          body.wb-pan-mode-active .gb-stage, body.wb-pan-mode-active .m1-off-wrap,
          body.wb-pan-mode-active #gb-ledger-scroll, body.wb-pan-mode-active #gb-queue-scroll,
          body.wb-pan-mode-active #ost-sm-wrap, body.wb-pan-mode-active #aux-quota-wrap,
          body.wb-pan-mode-active [data-wb-pan-wrap] { cursor: grab !important; }
          body.wb-pan-grabbing, body.wb-pan-grabbing * { cursor: grabbing !important; user-select: none !important; -webkit-user-select: none !important; }
          .wb-pan-btn.is-pan { background: #fef3c7 !important; border-color: #f59e0b !important; color: #92400e !important; font-weight: 700 !important; }
        `;
        document.head.appendChild(st);
      }

      const findScrollableWrap = (startEl) => {
        let cur = startEl && startEl.closest ? startEl.closest(PAN_WRAP_SEL) : null;
        let first = cur;
        while (cur) {
          if (cur.scrollWidth > cur.clientWidth + 2 || cur.scrollHeight > cur.clientHeight + 2) return cur;
          cur = cur.parentElement && cur.parentElement.closest ? cur.parentElement.closest(PAN_WRAP_SEL) : null;
        }
        return first;
      };

      let panWrap = null, panStartX = 0, panStartY = 0, scrollStartL = 0, scrollStartT = 0;
      let shiftWheelBound = false;

      const onShiftWheel = e => {
        if (!e.shiftKey || Math.abs(e.deltaY) <= 0) return;
        const wrap = findScrollableWrap(e.target);
        if (!wrap || wrap.scrollWidth <= wrap.clientWidth + 2) return;
        const prev = wrap.scrollLeft;
        wrap.scrollLeft += e.deltaY;
        if (wrap.scrollLeft !== prev) e.preventDefault();
      };

      const setShiftWheelActive = on => {
        if (on && !shiftWheelBound) {
          shiftWheelBound = true;
          document.addEventListener('wheel', onShiftWheel, { passive: false });
        } else if (!on && shiftWheelBound) {
          shiftWheelBound = false;
          document.removeEventListener('wheel', onShiftWheel, { passive: false });
        }
      };

      const onPanMove = e => {
        if (!panWrap) return;
        panWrap.scrollLeft = scrollStartL - (e.clientX - panStartX);
        panWrap.scrollTop = scrollStartT - (e.clientY - panStartY);
      };

      const stopPan = () => {
        if (!panWrap) return;
        panWrap = null;
        document.body.classList.remove('wb-pan-grabbing');
        global.removeEventListener('mousemove', onPanMove);
        global.removeEventListener('mouseup', stopPan);
      };

      const isTypingTarget = (el) => {
        if (!el) return false;
        const tag = (el.tagName || '').toLowerCase();
        return tag === 'input' || tag === 'textarea' || tag === 'select' || el.isContentEditable;
      };

      document.addEventListener('keydown', e => {
        if (e.key === 'Shift') setShiftWheelActive(true);
        if (e.code === 'Space' && !isTypingTarget(document.activeElement) && !document.querySelector('.modal-overlay[style*="flex"]')) {
          if (!global.__wbSpacePanHeld) {
            global.__wbSpacePanHeld = true;
            document.body.classList.add('wb-pan-mode-active');
          }
          if (e.target && e.target.closest && e.target.closest(PAN_WRAP_SEL)) e.preventDefault();
        }
      });
      document.addEventListener('keyup', e => {
        if (e.key === 'Shift') setShiftWheelActive(false);
        if (e.code === 'Space' && global.__wbSpacePanHeld) {
          global.__wbSpacePanHeld = false;
          if (!global.__wbPanModeEnabled) document.body.classList.remove('wb-pan-mode-active');
        }
      });
      global.addEventListener('blur', () => {
        setShiftWheelActive(false);
        global.__wbSpacePanHeld = false;
        if (!global.__wbPanModeEnabled) document.body.classList.remove('wb-pan-mode-active');
        stopPan();
      });

      document.addEventListener('mousedown', e => {
        if (e.button !== 0 && e.button !== 1) return;
        const wrap = findScrollableWrap(e.target);
        if (!wrap) return;
        // 原生滚动条滑块点击放行
        const rect = wrap.getBoundingClientRect();
        if (e.clientX >= rect.left + wrap.clientWidth || e.clientY >= rect.top + wrap.clientHeight) return;
        const wantPan = Boolean(global.__wbPanModeEnabled) || Boolean(global.__wbSpacePanHeld) || e.button === 1 || (e.button === 0 && (e.ctrlKey || e.metaKey || e.altKey));
        if (!wantPan) return;
        if (e.button === 0 && !e.ctrlKey && !e.metaKey && !e.altKey && e.target.closest && e.target.closest('button, input, textarea, select, option, a, label, [contenteditable="true"]')) {
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        panWrap = wrap;
        panStartX = e.clientX;
        panStartY = e.clientY;
        scrollStartL = wrap.scrollLeft;
        scrollStartT = wrap.scrollTop;
        document.body.classList.add('wb-pan-grabbing');
        global.addEventListener('mousemove', onPanMove);
        global.addEventListener('mouseup', stopPan);
      }, true);

      if (!global._wbGlobalCopyBound) {
        global._wbGlobalCopyBound = true;
        document.addEventListener('copy', e => {
          const ae = document.activeElement;
          const tag = (ae && ae.tagName || '').toLowerCase();
          if (tag === 'input' || tag === 'textarea' || tag === 'select' || (ae && ae.isContentEditable)) return;
          const activeMod = global.WB && global.WB.activeModId;
          const fn = global._wbCopyProviders && activeMod && global._wbCopyProviders.get(activeMod);
          if (typeof fn !== 'function') return;
          const payload = fn(e);
          if (!payload || (!payload.plainText && !payload.htmlText)) return;
          if (e.clipboardData) {
            e.preventDefault();
            e.clipboardData.setData('text/plain', payload.plainText || '');
            if (payload.htmlText) e.clipboardData.setData('text/html', payload.htmlText);
            this.toast(payload.label || '已复制', 'success');
          }
        });
      }
    },

    registerCopyProvider(modId, fn) {
      if (!global._wbCopyProviders) global._wbCopyProviders = new Map();
      if (typeof fn === 'function') global._wbCopyProviders.set(modId, fn);
      else global._wbCopyProviders.delete(modId);
    },

    popCopyBadge(text = '✓ 已复制', x, y) {
      try {
        const now = Date.now();
        if (window._wbCopyTs && now - window._wbCopyTs < 900) return;
        window._wbCopyTs = now;
        const px = typeof x === 'number' ? x : (window._wbLastPointerX || window.innerWidth / 2);
        const py = typeof y === 'number' ? y : (window._wbLastPointerY || 120);
        const pop = document.createElement('div');
        pop.className = 'wb-copy-pop';
        pop.textContent = text;
        pop.style.left = `${Math.min(window.innerWidth - 60, Math.max(60, px))}px`;
        pop.style.top = `${Math.max(24, py - 8)}px`;
        document.body.appendChild(pop);
        setTimeout(() => pop.remove(), 700);
      } catch {}
    },

    toast(msg, type = 'info') {
      const box = document.getElementById('wb-toast-box');
      if (!box) return;
      if (/已复制|复制成功/.test(String(msg || ''))) {
        const now = Date.now();
        if (window._wbCopyToastTs && now - window._wbCopyToastTs < 900) return;
        window._wbCopyToastTs = now;
      }
      const el = document.createElement('div');
      el.className = `toast toast-${type}`;
      el.textContent = msg;
      el.title = '点击立即关闭';
      box.appendChild(el);
      if (/已复制|复制成功/.test(String(msg || ''))) {
        Utils.popCopyBadge('✓ 已复制');
      }
      let closed = false;
      const dismiss = () => {
        if (closed) return;
        closed = true;
        el.classList.add('fade-out');
        setTimeout(() => el.remove(), 260);
      };
      el.onclick = dismiss;
      let timer = setTimeout(dismiss, 3200);
      el.onmouseenter = () => clearTimeout(timer);
      el.onmouseleave = () => { timer = setTimeout(dismiss, 1400); };
    },

    // 🔀 全站通用 Chrome / SortableJS FLIP 拖拽换位 + Framer Motion 滑动激活指示条
    attachFlipTabs(navEl, opts = {}) {
      if (!navEl) return;
      const storageKey = opts.storageKey || '';
      const idAttr = opts.idAttr || 'data-tab';
      const activeId = opts.activeId || '';
      navEl.classList.add('wb-flip-tabs');
      if (!navEl.title) navEl.title = '按住左右拖动可丝滑调换页签顺序（自动记住）';

      const getTabs = () => Array.from(navEl.children).filter(el => el.nodeType === 1 && el.hasAttribute(idAttr));
      getTabs().forEach(t => t.classList.add('wb-flip-tab'));

      // 恢复已保存顺序
      if (storageKey) {
        try {
          const saved = JSON.parse(localStorage.getItem(storageKey) || 'null');
          if (Array.isArray(saved) && saved.length) {
            const tabs = getTabs();
            const map = new Map(tabs.map(t => [t.getAttribute(idAttr), t]));
            const ordered = saved.filter(id => map.has(id));
            tabs.forEach(t => { const id = t.getAttribute(idAttr); if (!ordered.includes(id)) ordered.push(id); });
            ordered.forEach(id => navEl.appendChild(map.get(id)));
          }
        } catch {}
      }

      // 滑动激活指示条（跨重渲染记住上次位置，实现丝滑滑移！）
      const syncIndicator = (instant = false) => {
        let ind = navEl.querySelector(':scope > .wb-flip-indicator');
        if (!ind) {
          ind = document.createElement('span');
          ind.className = 'wb-flip-indicator';
          navEl.appendChild(ind);
        }
        const activeBtn = (activeId && navEl.querySelector(`[${idAttr}="${CSS.escape(activeId)}"]`)) || getTabs().find(t => t.classList.contains('btn-primary')) || getTabs()[0];
        if (!activeBtn) return;
        const navRect = navEl.getBoundingClientRect();
        const btnRect = activeBtn.getBoundingClientRect();
        if (btnRect.width <= 0) return;
        const left = btnRect.left - navRect.left + 6;
        const width = Math.max(16, btnRect.width - 12);
        const cacheKey = storageKey || navEl.id || 'default';
        const prev = window._wbFlipIndCache && window._wbFlipIndCache[cacheKey];
        if (!window._wbFlipIndCache) window._wbFlipIndCache = {};
        if (!instant && prev && (Math.abs(prev.left - left) > 1 || Math.abs(prev.width - width) > 1)) {
          ind.style.transition = 'none';
          ind.style.width = `${prev.width}px`;
          ind.style.transform = `translate3d(${prev.left}px, 0, 0)`;
          ind.style.opacity = '1';
          void ind.offsetWidth;
          ind.style.transition = '';
        }
        ind.style.width = `${width}px`;
        ind.style.transform = `translate3d(${left}px, 0, 0)`;
        ind.style.opacity = '1';
        window._wbFlipIndCache[cacheKey] = { left, width };
      };
      requestAnimationFrame(() => syncIndicator(false));

      if (navEl.dataset.wbFlipBound === '1') return;
      navEl.dataset.wbFlipBound = '1';

      let suppressClickUntil = 0;
      navEl.addEventListener('click', ev => {
        if (Date.now() < suppressClickUntil) {
          ev.preventDefault();
          ev.stopPropagation();
        }
      }, true);

      let dragBtn = null, pointerId = null, startX = 0, lastClientX = 0, moved = false, orderChanged = false;

      const flipSwap = (movingEl, refEl, insertAfter) => {
        const tabs = getTabs();
        const beforeRects = new Map();
        tabs.forEach(t => beforeRects.set(t, t.getBoundingClientRect()));
        const oldMovingLeft = beforeRects.get(movingEl).left;

        if (insertAfter) navEl.insertBefore(movingEl, refEl.nextSibling);
        else navEl.insertBefore(movingEl, refEl);

        const oldTransform = movingEl.style.transform;
        movingEl.style.transition = 'none';
        movingEl.style.transform = '';
        const newBaseLeft = movingEl.getBoundingClientRect().left;
        const baseShift = newBaseLeft - (oldMovingLeft - (lastClientX - startX));
        startX += baseShift;
        movingEl.style.transform = oldTransform;

        tabs.forEach(t => {
          if (t === movingEl) return;
          const prev = beforeRects.get(t);
          const next = t.getBoundingClientRect();
          const dx = prev.left - next.left;
          const dy = prev.top - next.top;
          if (Math.abs(dx) < 0.5 && Math.abs(dy) < 0.5) return;
          t.style.transition = 'none';
          t.style.transform = `translate3d(${dx}px, ${dy}px, 0)`;
          void t.offsetWidth;
          t.style.transition = 'transform 220ms cubic-bezier(0.22, 1, 0.36, 1)';
          t.style.transform = 'translate3d(0, 0, 0)';
        });
        orderChanged = true;
      };

      const finishDrag = () => {
        if (!dragBtn) return;
        const el = dragBtn;
        dragBtn = null;
        if (pointerId !== null) {
          try { el.releasePointerCapture(pointerId); } catch {}
          pointerId = null;
        }
        if (moved) {
          suppressClickUntil = Date.now() + 200;
          el.style.transition = 'transform 180ms cubic-bezier(0.22, 1, 0.36, 1)';
          el.style.transform = 'translate3d(0, 0, 0)';
          setTimeout(() => {
            el.classList.remove('wb-flip-tab-dragging');
            el.style.transition = '';
            el.style.transform = '';
            syncIndicator(false);
          }, 190);
          if (orderChanged && storageKey) {
            const ids = getTabs().map(t => t.getAttribute(idAttr));
            try { localStorage.setItem(storageKey, JSON.stringify(ids)); } catch {}
            Utils.toast('已调整页签顺序（自动记住）', 'info');
          }
        }
        moved = false;
        orderChanged = false;
      };

      navEl.addEventListener('pointerdown', ev => {
        if (ev.button !== 0) return;
        const btn = ev.target && ev.target.closest ? ev.target.closest('.wb-flip-tab') : null;
        if (!btn || btn.parentElement !== navEl) return;
        dragBtn = btn;
        pointerId = ev.pointerId;
        startX = ev.clientX;
        lastClientX = ev.clientX;
        moved = false;
        orderChanged = false;
      });

      const onMove = ev => {
        if (!dragBtn || ev.pointerId !== pointerId) return;
        lastClientX = ev.clientX;
        if (!moved) {
          if (Math.abs(ev.clientX - startX) < 6) return;
          moved = true;
          dragBtn.classList.add('wb-flip-tab-dragging');
          try { dragBtn.setPointerCapture(pointerId); } catch {}
        }
        ev.preventDefault();
        const dx = ev.clientX - startX;
        dragBtn.style.transition = 'none';
        dragBtn.style.transform = `translate3d(${dx}px, -2px, 0) scale(1.03)`;

        const dragRect = dragBtn.getBoundingClientRect();
        const dragCenter = dragRect.left + dragRect.width / 2;
        const tabs = getTabs();
        const myIdx = tabs.indexOf(dragBtn);

        if (myIdx < tabs.length - 1) {
          const rightSib = tabs[myIdx + 1];
          const rRect = rightSib.getBoundingClientRect();
          if (dragCenter > rRect.left + rRect.width * 0.45) {
            flipSwap(dragBtn, rightSib, true);
            const adjDx = ev.clientX - startX;
            dragBtn.style.transition = 'none';
            dragBtn.style.transform = `translate3d(${adjDx}px, -2px, 0) scale(1.03)`;
            return;
          }
        }
        if (myIdx > 0) {
          const leftSib = tabs[myIdx - 1];
          const lRect = leftSib.getBoundingClientRect();
          if (dragCenter < lRect.left + lRect.width * 0.55) {
            flipSwap(dragBtn, leftSib, false);
            const adjDx = ev.clientX - startX;
            dragBtn.style.transition = 'none';
            dragBtn.style.transform = `translate3d(${adjDx}px, -2px, 0) scale(1.03)`;
          }
        }
      };
      const onUp = ev => { if (ev.pointerId === pointerId) finishDrag(); };
      window.addEventListener('pointermove', onMove, { passive: false });
      window.addEventListener('pointerup', onUp);
      window.addEventListener('pointercancel', onUp);
    }
  };

  if (typeof document !== 'undefined' && !window._wbPointerTrackBound) {
    window._wbPointerTrackBound = true;
    document.addEventListener('pointerdown', e => {
      window._wbLastPointerX = e.clientX;
      window._wbLastPointerY = e.clientY;
    }, true);
  }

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
    getActiveKey() {
      const base = (global.WB && global.WB.activeModId) || '';
      const sub = (global.WB && global.WB.activeFmtSubKey) || '';
      return (base && sub) ? `${base}::${sub}` : base;
    },
    get(modId) {
      if (!modId) return null;
      if (memFmt[modId] !== undefined) {
        return memFmt[modId] && memFmt[modId].enabled === false ? null : memFmt[modId];
      }
      try {
        const raw = localStorage.getItem(`wb_lab_fmt_${modId}`);
        if (raw) {
          const parsed = JSON.parse(raw);
          memFmt[modId] = parsed;
          return parsed && parsed.enabled === false ? null : parsed;
        }
      } catch {}
      // 子面板尚未单独设置过时，温和回退继承所属大模块旧配置（一旦单独保存或清除即完全独立）
      if (modId.includes('::')) {
        return this.get(modId.split('::')[0]);
      }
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
      if (!modId) return;
      if (modId.includes('::')) {
        this.save(modId, { enabled: false });
      } else {
        this.save(modId, null);
      }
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
      let wb;
      try {
        wb = XLSX.read(buf, { type: 'array', cellStyles: true });
      } catch (err) {
        throw new Error('该 Excel 压缩头异常，请改用「直接从 Excel 复制整行后 Ctrl+V 粘贴」提取样式');
      }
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
      <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:10px;">
        <h3 style="margin:0;font-size:15.5px;color:#0f172a;">⚙️ ${Utils.escHtml(title || '工具箱')}</h3>
        <button type="button" class="btn-sm wb-tm-close">✕ ESC</button>
      </div>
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

  /**
   * 后台防休眠保活引擎（解决 Windows Chrome/Edge 最小化窗口时 OCR/PDF 扫描被节流或暂停）
   * 组合四重标准浏览器机制：
   * 1. 静音 Web Audio 流（Chromium 明确豁免活跃音频页签的后台 CPU 节流与最小化窗口冻结）
   * 2. Web Locks API 独占锁（阻止 Chrome 内存节省程序冻结/休眠页签）
   * 3. 独立 Web Worker 计时器与心跳（最小化时不受主线程 timer clamping 影响）
   * 4. Screen Wake Lock（可选防锁屏，不支持时静默跳过）
   * 扫描结束调用返回的 release() 后自动全部释放，零后台残留耗电。
   */
  const _bgKeepAlive = {
    activeCount: 0,
    audioCtx: null,
    audioSrc: null,
    worker: null,
    workerUrl: '',
    lockResolve: null,
    wakeLock: null,
    sleepReqId: 0,
    sleepPending: new Map()
  };

  function _startBgKeepAliveInfra() {
    // 1. 静音 Web Audio（-140dB 极微弱非零采样，人耳完全不可闻，同时防止 Chromium 静音检测自动挂起）
    try {
      const AC = window.AudioContext || window.webkitAudioContext;
      if (AC && !_bgKeepAlive.audioCtx) {
        const ctx = new AC();
        const buf = ctx.createBuffer(1, Math.max(1, ctx.sampleRate || 44100), ctx.sampleRate || 44100);
        const ch = buf.getChannelData(0);
        for (let i = 0; i < ch.length; i++) ch[i] = (i & 1) ? 1e-7 : -1e-7;
        const src = ctx.createBufferSource();
        src.buffer = buf;
        src.loop = true;
        const gain = ctx.createGain();
        gain.gain.value = 0.0001;
        src.connect(gain);
        gain.connect(ctx.destination);
        src.start(0);
        if (ctx.state === 'suspended' && typeof ctx.resume === 'function') {
          ctx.resume().catch(() => {});
        }
        _bgKeepAlive.audioCtx = ctx;
        _bgKeepAlive.audioSrc = src;
      }
    } catch (_) {}

    // 2. Web Locks API 防页签冻结/内存回收
    try {
      if (navigator.locks && typeof navigator.locks.request === 'function' && !_bgKeepAlive.lockResolve) {
        navigator.locks.request('wb_ocr_bg_keepalive_lock', () => new Promise(res => {
          _bgKeepAlive.lockResolve = res;
        })).catch(() => {});
      }
    } catch (_) {}

    // 3. 独立 Web Worker 后台心跳 + 不受最小化节流的 sleep 计时器
    try {
      if (typeof Worker !== 'undefined' && !_bgKeepAlive.worker) {
        const code = `
          let hb = setInterval(() => { try { postMessage({ type: 'hb' }); } catch (e) {} }, 1000);
          onmessage = (e) => {
            const d = e.data || {};
            if (d.type === 'sleep') {
              setTimeout(() => postMessage({ type: 'wake', id: d.id }), Math.max(0, Number(d.ms) || 0));
            }
          };
        `;
        const blobUrl = URL.createObjectURL(new Blob([code], { type: 'application/javascript' }));
        const w = new Worker(blobUrl);
        w.onmessage = (e) => {
          const d = e.data || {};
          if (d.type === 'wake') {
            const fn = _bgKeepAlive.sleepPending.get(d.id);
            if (fn) {
              _bgKeepAlive.sleepPending.delete(d.id);
              fn();
            }
          }
        };
        _bgKeepAlive.worker = w;
        _bgKeepAlive.workerUrl = blobUrl;
      }
    } catch (_) {}

    // 4. Screen Wake Lock（可选）
    try {
      if (navigator.wakeLock && typeof navigator.wakeLock.request === 'function' && !_bgKeepAlive.wakeLock) {
        navigator.wakeLock.request('screen').then(wl => {
          if (_bgKeepAlive.activeCount > 0) _bgKeepAlive.wakeLock = wl;
          else { try { wl.release(); } catch (_) {} }
        }).catch(() => {});
      }
    } catch (_) {}
  }

  function _stopBgKeepAliveInfra() {
    if (_bgKeepAlive.audioSrc) {
      try { _bgKeepAlive.audioSrc.stop(); } catch (_) {}
      _bgKeepAlive.audioSrc = null;
    }
    if (_bgKeepAlive.audioCtx) {
      try { _bgKeepAlive.audioCtx.close(); } catch (_) {}
      _bgKeepAlive.audioCtx = null;
    }
    if (_bgKeepAlive.lockResolve) {
      try { _bgKeepAlive.lockResolve(); } catch (_) {}
      _bgKeepAlive.lockResolve = null;
    }
    if (_bgKeepAlive.worker) {
      try { _bgKeepAlive.worker.terminate(); } catch (_) {}
      _bgKeepAlive.worker = null;
    }
    if (_bgKeepAlive.workerUrl) {
      try { URL.revokeObjectURL(_bgKeepAlive.workerUrl); } catch (_) {}
      _bgKeepAlive.workerUrl = '';
    }
    if (_bgKeepAlive.sleepPending.size) {
      _bgKeepAlive.sleepPending.forEach(fn => { try { fn(); } catch (_) {} });
      _bgKeepAlive.sleepPending.clear();
    }
    if (_bgKeepAlive.wakeLock) {
      try { _bgKeepAlive.wakeLock.release(); } catch (_) {}
      _bgKeepAlive.wakeLock = null;
    }
  }

  Utils.acquireBgKeepAlive = function (taskName = 'bg_task') {
    _bgKeepAlive.activeCount++;
    if (_bgKeepAlive.activeCount === 1) {
      _startBgKeepAliveInfra();
    } else if (_bgKeepAlive.audioCtx && _bgKeepAlive.audioCtx.state === 'suspended') {
      try { _bgKeepAlive.audioCtx.resume().catch(() => {}); } catch (_) {}
    }
    let released = false;
    return function releaseBgKeepAlive() {
      if (released) return;
      released = true;
      _bgKeepAlive.activeCount = Math.max(0, _bgKeepAlive.activeCount - 1);
      if (_bgKeepAlive.activeCount === 0) {
        _stopBgKeepAliveInfra();
      }
    };
  };

  Utils.bgSleep = function (ms) {
    const delay = Math.max(0, Number(ms) || 0);
    if (_bgKeepAlive.worker) {
      return new Promise(resolve => {
        const id = ++_bgKeepAlive.sleepReqId;
        _bgKeepAlive.sleepPending.set(id, resolve);
        try {
          _bgKeepAlive.worker.postMessage({ type: 'sleep', id, ms: delay });
        } catch (_) {
          _bgKeepAlive.sleepPending.delete(id);
          setTimeout(resolve, delay);
        }
      });
    }
    return new Promise(resolve => setTimeout(resolve, delay));
  };

  if (typeof document !== 'undefined') {
    document.addEventListener('keydown', e => {
      const tag = (document.activeElement && document.activeElement.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select' || (document.activeElement && document.activeElement.isContentEditable)) return;
      const modId = global.WB && global.WB.activeModId;
      if (!modId || modId === 'mod_hjf_embed' || modId === 'mod_kps_embed') return;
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

  // ==================== 通用物资截图识别引擎 + 可填空任务弹窗（供 OST / HJF 共用） ====================
  const ScreenshotOcr = (() => {
    let tesseractPromise = null;

    function getLocalTesseractBase() {
      if (typeof location !== 'undefined' && location.origin && location.origin !== 'null') {
        return `${location.origin}${location.pathname.replace(/[^/]*$/, '')}vendor/tesseract`;
      }
      return './vendor/tesseract';
    }

    function loadScriptWithTimeout(src, timeoutMs = 10000) {
      return new Promise((resolve, reject) => {
        let settled = false;
        const s = document.createElement('script');
        const timer = setTimeout(() => {
          if (settled) return;
          settled = true;
          try { s.remove(); } catch {}
          reject(new Error(`脚本加载超时 (${Math.round(timeoutMs / 1000)}s): ${src}`));
        }, timeoutMs);
        s.src = src;
        s.onload = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          resolve();
        };
        s.onerror = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          try { s.remove(); } catch {}
          reject(new Error(`脚本加载失败: ${src}`));
        };
        document.head.appendChild(s);
      });
    }

    function ensureTesseract() {
      if (global.Tesseract) return Promise.resolve(global.Tesseract);
      if (tesseractPromise) return tesseractPromise;
      const localBase = getLocalTesseractBase();
      const sources = [
        `${localBase}/tesseract.min.js`,
        'https://cdn.jsdelivr.net/npm/tesseract.js@5/dist/tesseract.min.js'
      ];
      tesseractPromise = (async () => {
        let lastErr = null;
        for (const src of sources) {
          try {
            await loadScriptWithTimeout(src, 10000);
            if (global.Tesseract) return global.Tesseract;
          } catch (err) {
            lastErr = err;
          }
        }
        tesseractPromise = null;
        throw new Error(lastErr ? `OCR 引擎加载失败（${lastErr.message}）` : 'Tesseract OCR 加载失败');
      })();
      return tesseractPromise;
    }

    async function recognizeWithTimeout(Tesseract, canvas, lang = 'chi_sim+eng', opts = {}) {
      const timeoutMs = Number(opts.timeoutMs) || (lang.includes('chi_sim') ? 28000 : 18000);
      const onProgress = typeof opts.onProgress === 'function' ? opts.onProgress : null;
      const localBase = getLocalTesseractBase();
      const logger = m => {
        if (!onProgress || !m) return;
        const pct = typeof m.progress === 'number' ? Math.round(m.progress * 100) : '';
        if (m.status === 'loading tesseract core') onProgress(`加载 OCR 内核 ${pct}%...`);
        else if (m.status === 'loading language traineddata') onProgress(lang.includes('chi_sim') ? `下载中文识别模型 ${pct}%...` : `加载识别模型 ${pct}%...`);
        else if (m.status === 'initializing api') onProgress(`初始化识别引擎 ${pct}%...`);
        else if (m.status === 'recognizing text') onProgress(`正在识别文字 ${pct}%...`);
      };

      let timer = null;
      let worker = null;
      let timedOut = false;

      const task = (async () => {
        if (Tesseract && typeof Tesseract.createWorker === 'function') {
          const workerOpts = {
            workerPath: `${localBase}/worker.min.js`,
            corePath: localBase,
            workerBlobURL: true,
            logger,
            cacheMethod: lang.includes('chi_sim') ? 'write' : 'none',
            errorHandler: err => { if (onProgress) onProgress(`OCR 异常: ${err?.message || err}`); }
          };
          if (lang === 'eng') {
            workerOpts.langPath = localBase;
            workerOpts.gzip = true;
          }
          worker = await Tesseract.createWorker(lang, 1, workerOpts);
          if (timedOut) { try { await worker.terminate(); } catch {} return null; }
          const res = await worker.recognize(canvas);
          try { await worker.terminate(); } catch {}
          worker = null;
          return res;
        }
        return await Tesseract.recognize(canvas, lang, { logger });
      })();

      const timeoutP = new Promise((_, reject) => {
        timer = setTimeout(() => {
          timedOut = true;
          if (worker && typeof worker.terminate === 'function') {
            try { worker.terminate(); } catch {}
          }
          reject(new Error(`本地 OCR 识别超时（>${Math.round(timeoutMs / 1000)}s${lang.includes('chi_sim') ? '，中文模型下载过慢或网络受限' : ''}）`));
        }, timeoutMs);
      });

      try {
        return await Promise.race([task, timeoutP]);
      } finally {
        if (timer) clearTimeout(timer);
        if (worker && typeof worker.terminate === 'function') {
          try { worker.terminate(); } catch {}
        }
      }
    }

    function loadImage(file) {
      return new Promise((resolve, reject) => {
        const url = URL.createObjectURL(file);
        const img = new Image();
        img.onload = () => { URL.revokeObjectURL(url); resolve(img); };
        img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('无法读取该图片文件')); };
        img.src = url;
      });
    }

    /**
     * Bradley 自适应局部均值二值化（专攻手机实拍「物料管制卡」光影不均、纸面阴影与手写字迹）
     */
    function bradleyPreprocessCanvas(img, crop = null, targetWidth = 1400) {
      const sx = crop ? Math.floor(img.width * crop.x) : 0;
      const sy = crop ? Math.floor(img.height * crop.y) : 0;
      const sw0 = crop ? Math.max(1, Math.floor(img.width * crop.w)) : img.width;
      const sh0 = crop ? Math.max(1, Math.floor(img.height * crop.h)) : img.height;
      const scale = Math.min(3.0, Math.max(1.2, targetWidth / Math.max(sw0, 260)));
      const sw = Math.min(2200, Math.max(1, Math.round(sw0 * scale)));
      const sh = Math.min(2200, Math.max(1, Math.round(sh0 * scale)));
      const pad = 24;

      const canvas = document.createElement('canvas');
      canvas.width = sw + pad * 2;
      canvas.height = sh + pad * 2;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, sx, sy, sw0, sh0, pad, pad, sw, sh);

      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imgData.data;
      const w = canvas.width;
      const h = canvas.height;
      const gray = new Uint8Array(w * h);
      for (let i = 0, p = 0; i < d.length; i += 4, p++) {
        gray[p] = (0.299 * d[i] + 0.587 * d[i + 1] + 0.114 * d[i + 2]) | 0;
      }

      // 积分图 O(W*H) 局部均值自适应阈值
      const integral = new Uint32Array((w + 1) * (h + 1));
      for (let y = 0; y < h; y++) {
        let rowSum = 0;
        const gOff = y * w;
        const iOff = (y + 1) * (w + 1);
        const prevOff = y * (w + 1);
        for (let x = 0; x < w; x++) {
          rowSum += gray[gOff + x];
          integral[iOff + x + 1] = integral[prevOff + x + 1] + rowSum;
        }
      }

      const halfWin = Math.max(12, Math.min(32, Math.floor(Math.min(w, h) / 24)));
      const factor = 0.86; // 比局部均值暗 14% 即判为墨迹
      for (let y = 0; y < h; y++) {
        const y1 = Math.max(0, y - halfWin);
        const y2 = Math.min(h - 1, y + halfWin);
        const r1 = y1 * (w + 1);
        const r2 = (y2 + 1) * (w + 1);
        for (let x = 0; x < w; x++) {
          const x1 = Math.max(0, x - halfWin);
          const x2 = Math.min(w - 1, x + halfWin);
          const area = (x2 - x1 + 1) * (y2 - y1 + 1);
          const sum = integral[r2 + x2 + 1] - integral[r1 + x2 + 1] - integral[r2 + x1] + integral[r1 + x1];
          const p = y * w + x;
          const isInk = (gray[p] * area) < (sum * factor) && gray[p] < 175;
          const v = isInk ? 0 : 255;
          const di = p * 4;
          d[di] = d[di + 1] = d[di + 2] = v;
          d[di + 3] = 255;
        }
      }
      ctx.putImageData(imgData, 0, 0);
      return canvas;
    }

    /**
     * 针对 Excel 灰底青线表格 / 微信截图 / ERP 表单的高精度预处理：
     * - 智能放大 2~3.5 倍并四周加 28px 白边（大幅提升窄长单行截屏识别率）
     * - 精准洗白青蓝色 Excel 选中网格线 & 绿色左上角三角标（杜绝误读为 | / I / 1）
     * - 洗白浅/中灰单元格背景，保留纯黑字与深蓝编码链接
     * - 自动剔除贯穿整行/整列的 1~2px 黑色表格框线
     */
    function preprocessCanvas(img) {
      const minHScale = (img.height && img.height < 120) ? (140 / img.height) : 1;
      const scale = Math.min(4.0, Math.max(2.0, 1600 / Math.max(img.width || 400, 320), minHScale));
      const sw = Math.min(2800, Math.max(1, Math.round(img.width * scale)));
      const sh = Math.min(2800, Math.max(1, Math.round(img.height * scale)));
      const pad = 28;

      const canvas = document.createElement('canvas');
      canvas.width = sw + pad * 2;
      canvas.height = sh + pad * 2;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, 0, 0, img.width, img.height, pad, pad, sw, sh);

      const imgData = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const d = imgData.data;
      const w = canvas.width;
      const h = canvas.height;
      const bin = new Uint8Array(w * h);

      for (let i = 0, p = 0; i < d.length; i += 4, p++) {
        const r = d[i], g = d[i + 1], b = d[i + 2];
        const isCyanGrid = (b > 140 && g > 120 && r < 115 && (b - r > 40));
        const isGreenTri = (g - r > 32 && g - b > 32 && g > 70);
        const isDeepBlueLink = (!isCyanGrid && b - r > 55 && r < 85 && g < 130 && b > 105);
        const lum = 0.299 * r + 0.587 * g + 0.114 * b;
        const isInk = !isCyanGrid && !isGreenTri && (isDeepBlueLink || lum < 136);
        bin[p] = isInk ? 1 : 0;
      }

      // 抹除贯穿 >72% 宽度或高度的细黑表格边框线
      for (let y = pad; y < h - pad; y++) {
        let cnt = 0;
        const rowOff = y * w;
        for (let x = pad; x < w - pad; x++) cnt += bin[rowOff + x];
        if (cnt > sw * 0.72) {
          for (let x = pad; x < w - pad; x++) bin[rowOff + x] = 0;
        }
      }
      for (let x = pad; x < w - pad; x++) {
        let cnt = 0;
        for (let y = pad; y < h - pad; y++) cnt += bin[y * w + x];
        if (cnt > sh * 0.72) {
          for (let y = pad; y < h - pad; y++) bin[y * w + x] = 0;
        }
      }

      for (let i = 0, p = 0; i < d.length; i += 4, p++) {
        const v = bin[p] ? 0 : 255;
        d[i] = d[i + 1] = d[i + 2] = v;
        d[i + 3] = 255;
      }
      ctx.putImageData(imgData, 0, 0);
      return canvas;
    }

    /** 修复手写数字编码中的常见 OCR 误识（O/D/Q→0、I/l/|→1、Z→2、S→5、B→8） */
    function extractMaterialCodesFromText(text) {
      const cleaned = String(text || '').replace(/[｜│┃]/g, ' ');
      const cands = [];
      const push = s => { if (s && !cands.includes(s)) cands.push(s); };

      // 1) 优先匹配标准数字编码或 1001P/100P 编码
      const strict = cleaned.match(/\b(?:1001P\d{2,}|100P\d{2,}|0\d{6,11}|[1-9]\d{6,11})\b/gi) || [];
      strict.forEach(m => push(m.toUpperCase()));

      // 2) 兼容手写数字中间夹杂空格或 O/I/l/S/B 误读（如 "070000 1979" 或 "O70000I979"）
      const lines = cleaned.split(/\r?\n/);
      for (const line of lines) {
        const compact = line.replace(/(?<=[0-9OoDdQqIil|SsBbZz])\s+(?=[0-9OoDdQqIil|SsBbZz])/g, '');
        const tokens = compact.match(/[0-9OoDdQqIil|SsBbZzP]{7,13}/g) || [];
        for (const tok of tokens) {
          if (/^1001?P/i.test(tok)) {
            const fixed = tok.slice(0, tok.toUpperCase().indexOf('P') + 1).toUpperCase()
              + tok.slice(tok.toUpperCase().indexOf('P') + 1).replace(/[OoDdQq]/g, '0').replace(/[Iil|]/g, '1').replace(/[Zz]/g, '2').replace(/[Ss]/g, '5').replace(/[Bb]/g, '8');
            if (/^1001?P\d{3,}$/.test(fixed)) push(fixed);
            continue;
          }
          const digitCount = (tok.match(/\d/g) || []).length;
          if (digitCount < 5) continue;
          const fixed = tok.replace(/[OoDdQq]/g, '0').replace(/[Iil|]/g, '1').replace(/[Zz]/g, '2').replace(/[Ss]/g, '5').replace(/[Bb]/g, '8').replace(/[^0-9]/g, '');
          if (fixed.length >= 7 && fixed.length <= 12 && !/^202\d{5}$/.test(fixed)) push(fixed);
        }
      }
      return cands;
    }

    function isControlCardText(text) {
      const s = String(text || '');
      let score = 0;
      if (/Material\s*Control\s*Card/i.test(s)) score += 3;
      if (/物[资料性].{0,2}[管艾]制卡|管制卡/.test(s)) score += 3;
      if (/Nama\s*Produk/i.test(s)) score += 2;
      if (/Kode\s*Bahan/i.test(s)) score += 2;
      if (/Lokasi\s*kargo|Spesifikasi/i.test(s)) score += 2;
      if (/入库\s*Masuk|出库\s*Keluar|结存\s*Remainder/i.test(s)) score += 2;
      if (/物资名称[\s\S]{0,60}物资编码/.test(s)) score += 2;
      return score >= 2;
    }

    function parseControlCardFields(topText, codeBandText, opts = {}) {
      const lookupByCode = typeof opts.lookupByCode === 'function' ? opts.lookupByCode : null;
      const searchByName = typeof opts.searchStockByName === 'function' ? opts.searchStockByName : null;

      const lines = String(topText || '').split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);

      // 1. 提取手写/打印物资编码（优先专用编码条带，再看上半区全文）
      const codeCands = [
        ...extractMaterialCodesFromText(codeBandText),
        ...extractMaterialCodesFromText(topText)
      ];
      let code = '';
      let stockHit = null;

      // 优先选择能直接命中现存量库的编码
      if (lookupByCode) {
        for (const c of codeCands) {
          const hit = lookupByCode(c);
          if (hit) {
            code = hit.code || c;
            stockHit = hit;
            break;
          }
        }
      }
      if (!code && codeCands.length) {
        code = codeCands.find(c => c.startsWith('0') && c.length >= 8) || codeCands[0];
      }

      // 2. 提取「物资名称 / Nama Produk」右侧的手写物资名称（如 TOWEL / 毛巾）
      let name = '';
      const stripLabelJunk = s => String(s || '')
        .replace(/^(?:物资名称|物料名称|Nama\s*Produk|Nama|Produk|名称)\s*[:：;；.]*\s*/i, '')
        .replace(/(?:货位|Lokasi\s*kargo|规格|Spesifikasi|Revisi|Tanggal|referensi).*$/i, '')
        .replace(/^[:：;；.\-\s_|]+|[:：;；.\-\s_|]+$/g, '')
        .trim();

      for (let i = 0; i < lines.length; i++) {
        const l = lines[i];
        if (/(?:Nama\s*Produk|物资名称|物料名称)/i.test(l)) {
          const v = stripLabelJunk(l);
          if (v && v.length >= 2 && !/^(?:货位|规格|物资编码|Kode|Bahan)$/i.test(v)) {
            name = v;
            break;
          }
          // 若手写内容落在紧邻下一行
          if (lines[i + 1] && !/(?:物资编码|Kode\s*Bahan|入库|Masuk|Tahun)/i.test(lines[i + 1])) {
            const nv = stripLabelJunk(lines[i + 1]);
            if (nv && nv.length >= 2 && !/^\d{6,}$/.test(nv)) { name = nv; break; }
          }
        }
      }

      // 3. 提取「规格 / Spesifikasi」
      let spec = '';
      for (const l of lines) {
        const sm = l.match(/(?:Spesifikasi|规\s*格)\s*[:：]\s*([^\n]{2,30})/i);
        if (sm && sm[1].trim() && !/^(?:货位|Lokasi|Kode|Nama)$/i.test(sm[1].trim())) {
          spec = sm[1].trim();
          break;
        }
      }

      // 4. 若编码命中现存量库，直接补全 100% 标准名称 / 规格 / 单位 / 仓库
      let unit = '';
      let warehouse = '';
      let stockHint = '';
      let candidates = [];

      if (stockHit) {
        if (stockHit.name) name = stockHit.name;
        if (stockHit.spec) spec = stockHit.spec;
        if (stockHit.unit) unit = stockHit.unit;
        if (stockHit.warehouse) warehouse = stockHit.warehouse;
        stockHint = stockHit.hint || '✅ 管制卡编码已命中现存量';
      } else if (searchByName && name) {
        candidates = searchByName(name) || [];
        if (candidates.length === 1 && !code) {
          const only = candidates[0];
          code = only.code || '';
          name = only.name || name;
          spec = only.spec || spec;
          unit = only.unit || '';
          warehouse = only.warehouse || '';
          stockHint = only.hint || '✅ 按品名命中现存量';
          candidates = [];
        }
      }

      // 管制卡模式严格只返回 1 行（数量、部门、备注全部留空由用户手填！）
      return {
        isControlCard: true,
        meta: { date: '', dept: '', person: '', warehouse: '' },
        rows: [{
          code,
          name,
          spec,
          unit,
          qty: '',
          remark: '',
          dept: '',
          warehouse,
          stockHint,
          candidates
        }],
        rawText: `[物料管制卡模式]\n--- 表头识别 ---\n${topText || ''}\n--- 编码区精扫 ---\n${codeBandText || ''}`
      };
    }

    const UNIT_TOKEN_STR = '(?:立方米|立方|平米|千克|公斤|方|根|支|个|件|套|张|块|条|卷|箱|框|包|桶|把|副|双|只|台|米|吨|瓶|盒|袋|组|付|片|颗|粒|升|㎡|m2|m3|m³|kg|pcs|set|roll|box|pair|unit|batang|buah|lembar|meter|liter|btg|bh|lbr|dus)';
    const UNIT_RE = new RegExp(`(?:^|[\\s|｜,，])(${UNIT_TOKEN_STR}(?:\\s*[a-zA-Z]{2,12})?)(?=$|[\\s|｜,，\\d])`, 'i');

    function isOcrNoiseLine(line) {
      const s = String(line || '').trim();
      if (!s || s.length < 2) return true;
      const core = s.replace(/[\s\-_=~—–|｜.,，。:：;；!?()\[\]{}'"<>\/\\+*#]+/g, '');
      if (core.length < 2) return true;
      // 若包含 >=2 个汉字，或包含有效数字（数量/编码），绝不过滤
      if (/[\u4e00-\u9fa5]{2,}/.test(core) || /\d+/.test(core)) return false;
      // 纯无数字、无双汉字的短字母乱码（如 "EPE---", "EEC SEE", "ER --到"）才过滤
      if (core.length <= 8) return true;
      return false;
    }

    function isEditablePasteTarget(el) {
      if (!el) return false;
      const tag = (el.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return true;
      if (el.isContentEditable) return true;
      if (typeof el.closest === 'function' && el.closest('input,textarea,select,[contenteditable="true"],[contenteditable=""]')) return true;
      return false;
    }

    function extractPureClipboardImages(e) {
      if (!e || e.defaultPrevented) return [];
      if (isEditablePasteTarget(e.target) || isEditablePasteTarget(document.activeElement)) return [];
      const cd = e.clipboardData;
      if (!cd) return [];
      const plain = String(cd.getData('text/plain') || '').trim();
      if (plain) return [];
      const rtf = String(cd.getData('text/rtf') || '').trim();
      if (rtf) return [];
      const html = String(cd.getData('text/html') || '').trim();
      if (html) {
        // 复制 Excel/WPS/网页文字时会附带 <table> 或可见文本；只有纯浏览器「复制图片」才是裸 <img>
        const hasTable = /<\s*(?:table|tr|td|th)\b/i.test(html);
        const textOnly = html
          .replace(/<!--[\s\S]*?-->/g, ' ')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/gi, ' ')
          .trim();
        if (hasTable || textOnly) return [];
      }
      const items = cd.items || [];
      const imgs = [];
      for (const it of items) {
        if (it.kind === 'file' && it.type && it.type.startsWith('image/')) {
          const f = it.getAsFile();
          if (f && f.size > 0) imgs.push(f);
        }
      }
      return imgs;
    }

    async function fileToVisionPayload(file) {
      const img = await loadImage(file);
      const maxEdge = 2200;
      let scale = Math.min(1, maxEdge / Math.max(img.width || 1, img.height || 1));
      if (img.height && img.height < 120 && img.width) {
        scale = Math.min(3.5, maxEdge / img.width, 160 / img.height);
        if (scale < 1) scale = 1;
      }
      const pad = img.height && img.height < 120 ? 18 : 0;
      const w = Math.max(1, Math.round(img.width * scale));
      const h = Math.max(1, Math.round(img.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = w + pad * 2;
      canvas.height = h + pad * 2;
      const ctx = canvas.getContext('2d');
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, canvas.width, canvas.height);
      ctx.drawImage(img, pad, pad, w, h);
      // 表格截图优先 PNG 保持细小汉字/数字锐利；若体积偏大则回退高质量 JPEG
      let mimeType = 'image/png';
      let dataUrl = canvas.toDataURL('image/png');
      if (dataUrl.length > 2.4 * 1024 * 1024) {
        mimeType = 'image/jpeg';
        dataUrl = canvas.toDataURL('image/jpeg', 0.92);
      }
      const base64 = dataUrl.includes(',') ? dataUrl.split(',')[1] : dataUrl;
      return { imageBase64: base64, mimeType, img };
    }

    function calibrateParsedWithStock(parsed, opts = {}) {
      const lookupByCode = typeof opts.lookupByCode === 'function' ? opts.lookupByCode : null;
      const searchStockByName = typeof opts.searchStockByName === 'function' ? opts.searchStockByName : null;
      const matchDeptFn = typeof opts.matchDept === 'function' ? opts.matchDept : null;
      const res = {
        isControlCard: !!parsed.isControlCard,
        engine: parsed.engine || 'local',
        model: parsed.model || '',
        fallbackNote: parsed.fallbackNote || '',
        meta: {
          date: String(parsed?.meta?.date || '').trim(),
          dept: String(parsed?.meta?.dept || '').trim(),
          person: String(parsed?.meta?.person || '').trim(),
          warehouse: String(parsed?.meta?.warehouse || '').trim(),
          pickupFlag: String(parsed?.meta?.pickupFlag || '').trim()
        },
        rows: [],
        rawText: String(parsed?.rawText || '')
      };
      if (res.meta.dept && matchDeptFn) {
        const mapped = matchDeptFn(res.meta.dept);
        if (mapped) res.meta.dept = mapped;
      } else if (!res.meta.dept && res.meta.person && matchDeptFn) {
        const mapped = matchDeptFn(res.meta.person);
        if (mapped) res.meta.dept = mapped;
      }

      const rawRows = Array.isArray(parsed.rows) ? parsed.rows : [];
      res.rows = rawRows.map(r => {
        let code = String(r.code || '').trim().toUpperCase();
        let name = String(r.name || '').trim();
        let spec = String(r.spec || '').trim();
        let unit = String(r.unit || '').trim();
        let qty = res.isControlCard ? '' : String(r.qty || '').trim();
        let remark = res.isControlCard ? '' : String(r.remark || '').trim();
        let dept = res.isControlCard ? '' : String(r.dept || '').trim();
        let person = res.isControlCard ? '' : String(r.person || '').trim();
        let warehouse = String(r.warehouse || '').trim();
        let pickupFlag = res.isControlCard ? '' : String(r.pickupFlag || '').trim();
        let stockHint = String(r.stockHint || '').trim();
        let candidates = Array.isArray(r.candidates) ? r.candidates : [];

        if (dept && matchDeptFn) {
          const md = matchDeptFn(dept);
          if (md) dept = md;
        }
        let stockHit = null;
        if (code && lookupByCode) {
          stockHit = lookupByCode(code);
          if (!stockHit && /^[1-9]\d{8,10}$/.test(code)) {
            stockHit = lookupByCode('0' + code);
          }
          if (stockHit) {
            if (stockHit.code) code = stockHit.code;
            if (stockHit.name) name = stockHit.name;
            if (stockHit.spec) spec = stockHit.spec;
            if (stockHit.unit) unit = stockHit.unit;
            if (stockHit.warehouse && !warehouse) warehouse = stockHit.warehouse;
            stockHint = stockHit.hint || '✅ 现存量已校准';
            candidates = [];
          }
        } else if (!code && name && searchStockByName) {
          const hits = searchStockByName(name) || [];
          if (hits.length === 1) {
            const only = hits[0];
            code = only.code || code;
            name = only.name || name;
            spec = only.spec || spec;
            unit = only.unit || unit;
            warehouse = warehouse || only.warehouse || '';
            stockHint = only.hint || '✅ 按品名命中现存量';
          } else if (hits.length > 1) {
            candidates = hits;
          }
        }
        return { code, name, spec, unit, qty, remark, dept, person, warehouse, pickupFlag, stockHint, candidates };
      });
      return res;
    }

    async function tryCloudVisionOcr(file, opts = {}) {
      const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};
      try {
        onStatus('☁️ 正在调用 AI 视觉引擎精准提取编码/名称/数量/备注...');
        const { imageBase64, mimeType } = await fileToVisionPayload(file);
        let lastFallback = '';
        for (let attempt = 0; attempt < 2; attempt++) {
          if (attempt === 1) onStatus('☁️ 云端视觉波动，正在重试 (2/2)...');
          const ctrl = typeof AbortController !== 'undefined' ? new AbortController() : null;
          const timer = ctrl ? setTimeout(() => ctrl.abort(), 24000) : null;
          let resp;
          try {
            resp = await fetch('/api/ocr-shot', {
              method: 'POST',
              headers: { 'Content-Type': 'application/json' },
              body: JSON.stringify({
                imageBase64,
                mimeType,
                module: opts.module || 'ost',
                mode: opts.mode || 'auto'
              }),
              signal: ctrl ? ctrl.signal : undefined
            });
          } catch (err) {
            lastFallback = err && err.name === 'AbortError' ? 'AI 视觉超时(24s)' : `网络异常(${err?.message || 'offline'})`;
            if (attempt === 0) continue;
            return { ok: false, fallbackNote: lastFallback };
          } finally {
            if (timer) clearTimeout(timer);
          }
          if (!resp || !resp.ok) {
            lastFallback = `云端视觉接口 HTTP ${resp ? resp.status : 'ERR'}`;
            if (attempt === 0 && resp && [429, 500, 502, 503, 504].includes(resp.status)) continue;
            return { ok: false, fallbackNote: lastFallback };
          }
          const json = await resp.json();
          if (json && json.ok && json.data) {
            const rawPreview = `[☁️ AI 视觉识别 · ${json.model || json.engine || 'vision'}]\n` + JSON.stringify(json.data, null, 2);
            return {
              ok: true,
              parsed: calibrateParsedWithStock({
                ...json.data,
                engine: json.engine || 'gemini-vision',
                model: json.model || '',
                rawText: rawPreview
              }, opts)
            };
          }
          lastFallback = (json && json.configured === false)
            ? '未配置 GEMINI_API_KEY'
            : (json && json.error ? json.error : 'AI 视觉暂不可用');
          if (attempt === 0 && json && json.retryable) continue;
          return { ok: false, fallbackNote: lastFallback };
        }
        return { ok: false, fallbackNote: lastFallback || 'AI 视觉暂不可用' };
      } catch (err) {
        return { ok: false, fallbackNote: err && err.name === 'AbortError' ? 'AI 视觉超时(24s)' : `网络不可用(${err?.message || 'err'})` };
      }
    }

    function parseOcrText(rawText, opts = {}) {
      const lookupByCode = typeof opts.lookupByCode === 'function' ? opts.lookupByCode : null;
      const matchDeptFn = typeof opts.matchDept === 'function' ? opts.matchDept : null;
      const knownPersons = Array.isArray(opts.knownPersons) ? opts.knownPersons.filter(p => p && p.length >= 2) : [];
      const text = String(rawText || '').replace(/[｜│┃丨]/g, ' | ').replace(/\t/g, '  ');
      const allLines = text.split(/\r?\n/).map(l => l.replace(/\s+/g, ' ').trim()).filter(Boolean);
      const joined = allLines.join(' ');

      // 1. 提取整图公共元数据（日期 / 部门 / 领料人 / 仓库 / 补单自取）
      let globalDate = '';
      const dm = joined.match(/(202\d)[-/\.年,，\s]+(\d{1,2})[-/\.月,，\s]+(\d{1,2})/);
      if (dm) globalDate = `${dm[1]}-${String(dm[2]).padStart(2, '0')}-${String(dm[3]).padStart(2, '0')}`;

      let globalWh = '';
      const whm = joined.replace(/\s+/g, '').match(/(综合仓|配件仓|通用仓|辅料仓|自制材料仓|五金仓|备件仓|劳保仓)/);
      if (whm) globalWh = whm[1];

      let globalDept = '';
      const deptLabel = joined.match(/(?:领料部门|领用部门|申请部门|归属部门|使用部门|部门|车间)\s*[:：]\s*([^\s,，;；|]{2,18})/);
      if (deptLabel && !/(数量|备注|日期|编码|名称|仓库)/.test(deptLabel[1])) {
        globalDept = deptLabel[1].trim();
      }
      if (!globalDept && matchDeptFn) {
        globalDept = matchDeptFn(joined) || '';
      }
      if (!globalDept) {
        const dHit = joined.match(/([\u4e00-\u9fa5A-Za-z0-9#]{2,10}(?:车间公共|车间|维修科|管理部|工程部|物流部|发电部|机电部|设备部|生产部|安全部|行政部|后勤部|诊所|食堂|码头|电厂|项目部|班组|水系统))/);
        if (dHit && !/(领料部门|领用部门|申请部门|归属部门|业务归属)/.test(dHit[1])) globalDept = dHit[1];
      }

      let globalPerson = '';
      const pm = joined.match(/(?:领料人|领用人|申请人|联系人|领料员)\s*[:：]\s*([\u4e00-\u9fa5A-Za-z]{2,12})/);
      if (pm) globalPerson = pm[1].trim();
      if (!globalPerson && knownPersons.length) {
        const hitP = knownPersons.find(p => joined.includes(p));
        if (hitP) globalPerson = hitP;
      }

      // 2. 逐行解析物资明细（严格剥离日期、领料人、部门、仓库与备注，绝不污染物资名称）
      const isHeaderJunk = l => {
        const cp = l.replace(/\s+/g, '');
        if (!cp || cp.length < 2) return true;
        if (/(?:物料编码|存货编码|材料编码).*(?:名称|规格|数量|单位)/.test(cp)) return true;
        if (/^(?:序号|行号|日期|编码|名称|规格|型号|单位|数量|备注|仓库|部门|领料人|用途)+$/.test(cp)) return true;
        return false;
      };

      const UNIT_CELL_RE = new RegExp(`^${UNIT_TOKEN_STR}(?:\\s*[a-zA-Z]{2,12})?$`, 'i');
      const PURE_NUM_RE = /^\d+(?:[.,]\d+)?$/;
      const WH_CELL_RE = /^(综合仓|配件仓|通用仓|辅料仓|自制材料仓|五金仓|备件仓|劳保仓)$/;
      const SUBLOC_CELL_RE = /^(?:\d{2,4}仓库?|\d{2,4}#?仓|P\d+堆场|堆场|\d{3,4}[A-Z]{1,3}|(?!DN\d|PN\d)[A-Z]{1,3}\d{1,3}-[A-Z0-9-]+)$/i;
      const SPEC_CELL_RE = /^(?:(?:高度|规格|型号|尺寸|长度|直径)\s*[:：].+|(?:DN|PN|M|Φ|φ|Ø)\d[\s\S]*|[A-Z]{1,5}\d{2,}[A-Z0-9\-/]*|\d+(?:\.\d+)?\s*[×xX*]\s*\d+(?:\.\d+)?(?:\s*[×xX*]\s*\d+(?:\.\d+)?)?(?:\s*(?:mm|cm|m|米|kg|L))?)$/i;
      const REMARK_HINT_RE = /(使用|用途|生产|维修|检修|调节|放残铁|备用|更换|安装|施工|应急|临时|包\)|（.*包）|\(.*包\)|号炉|线|车间.*用|炉.*用|池.*用|项目|单号)/;
      const DEPT_CELL_RE = /([\u4e00-\u9fa5A-Za-z0-9#]{2,10}(?:车间公共|车间|维修科|管理部|工程部|物流部|发电部|机电部|设备部|生产部|安全部|行政部|后勤部|诊所|食堂|码头|电厂|项目部|班组)|^水系统$)/;
      const CODE_CELL_RE = /^(?:1001P\d{2,}|100P\d{2,}|0\d{6,11}|[1-9]\d{6,11})$/i;

      function parseCellGridLine(line, personsToStrip) {
        if (!line.includes('|')) return null;
        const rawCells = line.split('|').map(c => c.replace(/\s+/g, ' ').trim()).filter(Boolean);
        if (rawCells.length < 3) return null;

        const cells = rawCells.map(raw => ({ raw, used: false }));
        let code = '', name = '', spec = '', unit = '', qty = '', remark = '', dept = '', person = '', warehouse = '', pickupFlag = '';

        const ordTags = [];
        for (let i = 0; i < cells.length; i++) {
          const val = cells[i].raw
            .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
            .replace(/(\d)\s*[．。·]\s*(\d)/g, '$1.$2')
            .replace(/(\d)[,，](\d{1,2}|\d{4,})(?!\d)/g, '$1.$2');
          cells[i].norm = val;

          if (/^202\d\s*[-/\.年,，]\s*\d{1,2}\s*[-/\.月,，\s]\s*\d{1,2}日?$/.test(val)) { cells[i].used = true; continue; }
          if (/^(补单|补领|补开)$/.test(val)) { pickupFlag = '补单'; cells[i].used = true; continue; }
          if (/^(自取|自提)$/.test(val)) { pickupFlag = '自取'; cells[i].used = true; continue; }
          if (personsToStrip.includes(val)) { if (!person) person = val; cells[i].used = true; continue; }
          if (WH_CELL_RE.test(val)) { if (!warehouse) warehouse = val; cells[i].used = true; continue; }
          if (SUBLOC_CELL_RE.test(val)) { cells[i].used = true; cells[i].isLoc = true; continue; }
          if (CODE_CELL_RE.test(val.replace(/\s+/g, ''))) {
            if (!code) code = val.replace(/\s+/g, '').toUpperCase();
            cells[i].used = true;
            continue;
          }
          if (/^(?:OST[A-Z0-9\-_]{5,}|HJF[A-Z0-9\-_]{4,}|TRHF[A-Z0-9\-_.]{4,}|CCHF[A-Z0-9\-_]{4,}|CCKP[A-Z0-9\-_]{4,}|PR[A-Z0-9\-_]{5,}|PO[A-Z0-9\-_]{5,}|[A-Z]{2,5}202\d[A-Z0-9\-_]{4,})$/i.test(val)) {
            ordTags.push(val);
            cells[i].used = true;
            continue;
          }
          const dmCell = val.match(DEPT_CELL_RE);
          if (dmCell && val.length <= 12 && !REMARK_HINT_RE.test(val) && !/(领料部门|领用部门)/.test(val)) {
            if (!dept) dept = dmCell[1];
            cells[i].used = true;
            continue;
          }
        }

        const pureNumIdxs = [];
        for (let i = 0; i < cells.length; i++) {
          if (!cells[i].used && PURE_NUM_RE.test(cells[i].norm)) pureNumIdxs.push(i);
        }
        if (!pureNumIdxs.length) return null;

        let qtyIdx = -1;
        for (const idx of pureNumIdxs) {
          const left = idx > 0 && !cells[idx - 1].used ? cells[idx - 1].norm.replace(/\s+/g, '') : '';
          const right = idx + 1 < cells.length && !cells[idx + 1].used ? cells[idx + 1].norm.replace(/\s+/g, '') : '';
          if (UNIT_CELL_RE.test(left) || UNIT_CELL_RE.test(right)) { qtyIdx = idx; break; }
        }
        if (qtyIdx < 0) {
          const nonLead = pureNumIdxs.filter(idx => idx > 0);
          qtyIdx = nonLead.length ? nonLead[nonLead.length - 1] : pureNumIdxs[pureNumIdxs.length - 1];
        }
        const qtyVal = parseFloat(cells[qtyIdx].norm.replace(/,/g, '.'));
        if (!Number.isFinite(qtyVal) || qtyVal <= 0 || qtyVal >= 1000000) return null;
        qty = String(qtyVal);
        cells[qtyIdx].used = true;
        if (qtyIdx > 0 && cells.length >= 4 && !cells[0].used && /^\d{1,3}$/.test(cells[0].norm)) {
          cells[0].used = true;
        }

        for (const ai of [qtyIdx - 1, qtyIdx + 1]) {
          if (ai < 0 || ai >= cells.length || cells[ai].used) continue;
          const candU = cells[ai].norm.replace(/\s+/g, '');
          if (UNIT_CELL_RE.test(candU)) {
            unit = candU;
            cells[ai].used = true;
            break;
          }
        }

        for (let i = 0; i < cells.length; i++) {
          if (!cells[i].used && SPEC_CELL_RE.test(cells[i].norm)) {
            if (!spec) spec = cells[i].norm.trim();
            cells[i].used = true;
          }
        }

        const remCells = [];
        for (let i = 0; i < cells.length; i++) {
          if (!cells[i].used && cells[i].norm.trim()) remCells.push({ idx: i, text: cells[i].norm.trim() });
        }
        const uniqueTexts = [];
        remCells.forEach(c => { if (!uniqueTexts.includes(c.text)) uniqueTexts.push(c.text); });

        const remTags = [...ordTags];
        if (uniqueTexts.length >= 2) {
          let bestPos = -1;
          let bestScore = -1;
          for (const c of remCells) {
            const score = (REMARK_HINT_RE.test(c.text) ? 100 : 0) + (c.text.length * 2) + (c.idx / 100);
            if (score > bestScore) { bestScore = score; bestPos = c.idx; }
          }
          if (bestPos >= 0) {
            remTags.push(cells[bestPos].norm.trim());
            cells[bestPos].used = true;
          }
        } else if (uniqueTexts.length === 1 && REMARK_HINT_RE.test(uniqueTexts[0]) && code) {
          remTags.push(uniqueTexts[0]);
          remCells.forEach(c => { cells[c.idx].used = true; });
        }

        const nameList = [];
        for (let i = 0; i < cells.length; i++) {
          if (!cells[i].used && cells[i].norm.trim()) {
            const t = cells[i].norm.trim();
            if (!nameList.includes(t)) nameList.push(t);
          }
        }
        name = nameList.join(' ').trim();
        remark = remTags.filter(Boolean).join(' ').trim();
        if (!code && !qty && !remark && !name) return null;

        return {
          code, name, spec, unit, qty, remark,
          dept: dept || '', person: person || '', warehouse: warehouse || '', pickupFlag: pickupFlag || '',
          stockHint: '', candidates: []
        };
      }

      const rows = [];
      for (const line of allLines) {
        if (isHeaderJunk(line) || isOcrNoiseLine(line)) continue;
        if (/^(?:日期|单据日期|领料部门|领用部门|部门|车间|领料人|领用人|仓库)\s*[:：]/.test(line) && !/\b\d{6,12}\b/.test(line)) {
          continue;
        }

        const personsToStrip = [];
        if (globalPerson && globalPerson.length >= 2) personsToStrip.push(globalPerson);
        knownPersons.forEach(p => { if (!personsToStrip.includes(p)) personsToStrip.push(p); });
        const gridRow = parseCellGridLine(line, personsToStrip);
        if (gridRow) {
          rows.push(gridRow);
          continue;
        }

        let work = line.replace(/^\s*\|?\s*\d{1,3}\s*\|?\s+/, '');
        let code = '';
        let remark = '';
        let unit = '';
        let qty = '';
        let spec = '';
        let name = '';
        let dept = '';
        let person = '';
        let warehouse = '';
        let pickupFlag = '';

        // 剥离行内日期（含 OCR 误加空格/逗号的日期如 2026, 12 14 / 2026.12.14）
        work = work.replace(/(?:^|[\s|])202\d\s*[-/\.年,，]\s*\d{1,2}\s*[-/\.月,，\s]\s*\d{1,2}日?(?=$|[\s|])/g, ' ');

        // 剥离行内已知领料人姓名，防止混入物资名称
        for (const pName of personsToStrip) {
          if (work.includes(pName)) {
            if (!person) person = pName;
            work = work.split(pName).join(' ');
          }
        }

        const remTags = [];
        const ordMatches = work.match(/\b(?:OST[A-Z0-9\-_]{5,}|HJF[A-Z0-9\-_]{4,}|TRHF[A-Z0-9\-_.]{4,}|CCHF[A-Z0-9\-_]{4,}|CCKP[A-Z0-9\-_]{4,}|PR[A-Z0-9\-_]{5,}|PO[A-Z0-9\-_]{5,}|[A-Z]{2,5}202\d[A-Z0-9\-_]{4,})\b/gi);
        if (ordMatches) {
          ordMatches.forEach(tok => {
            if (!remTags.includes(tok)) remTags.push(tok);
            work = work.replace(tok, ' ');
          });
        }
        const expRem = work.match(/(?:备注|用途|说明)\s*[:：]\s*(.+)$/);
        if (expRem && expRem[1].trim()) {
          remTags.push(expRem[1].trim());
          work = work.slice(0, expRem.index).trim();
        }
        // 提取行尾「补单 / 补领 / 自取 / 已领取」状态词，避免污染物资名称
        if (/(?:^|[\s|])(补单|补领|补开)(?=$|[\s|])/.test(work)) {
          pickupFlag = '补单';
          work = work.replace(/(?:^|[\s|])(补单|补领|补开)(?=$|[\s|])/g, ' ');
        } else if (/(?:^|[\s|])(自取|自提)(?=$|[\s|])/.test(work)) {
          pickupFlag = '自取';
          work = work.replace(/(?:^|[\s|])(自取|自提)(?=$|[\s|])/g, ' ');
        }

        const rowWh = work.match(/(综合仓|配件仓|通用仓|辅料仓|自制材料仓|五金仓|备件仓|劳保仓)/);
        if (rowWh) {
          warehouse = rowWh[1];
          work = work.replace(rowWh[0], ' ');
        }
        const rowDept = work.match(/([\u4e00-\u9fa5A-Za-z0-9#]{2,10}(?:车间公共|车间|维修科|管理部|工程部|物流部|发电部|机电部|设备部|生产部|安全部|行政部|后勤部|诊所|食堂|码头|电厂|项目部|班组)|水系统)/);
        if (rowDept && !/(领料部门|领用部门)/.test(rowDept[1])) {
          dept = rowDept[1];
          work = work.replace(rowDept[0], ' ');
        }

        const codeM = work.match(/(?:^|[\s|])(1001P\d{2,}|100P\d{2,}|0\d{6,11}|[1-9]\d{6,11})(?=$|[\s|])/i);
        if (codeM) {
          code = codeM[1].toUpperCase();
          work = work.replace(codeM[0], ' ');
        }

        work = work
          .replace(/[０-９]/g, ch => String.fromCharCode(ch.charCodeAt(0) - 0xFEE0))
          .replace(/(\d)\s*[．。·]\s*(\d)/g, '$1.$2')
          .replace(/(\d)\s*\.\s+(\d)/g, '$1.$2')
          .replace(/(\d)[,，](\d{1,2}|\d{4,})(?!\d)/g, '$1.$2');

        const expQty = work.match(/(?:申领数量|实发数量|领用数量|总数量|数量)\s*[:：]?\s*(\d+(?:\.\d+)?)/);
        if (expQty) {
          qty = String(parseFloat(expQty[1]));
          work = work.replace(expQty[0], ' ');
        }

        const uAfterQ = work.match(/(?:^|[\s|])(\d+(?:\.\d+)?)\s*(立方米|立方|平米|千克|公斤|方|根|支|个|件|套|张|块|条|卷|箱|框|包|桶|把|副|双|只|台|米|吨|瓶|盒|袋|组|付|片|颗|粒|升|m³|m3|kg|pcs|set|roll|box|pair|batang|buah|lembar)(?:\s*[a-zA-Z]{2,10})?(?=$|[\s|])/i);
        const qAfterU = work.match(/(?:^|[\s|])((?:立方米|立方|平米|千克|公斤|方|根|支|个|件|套|张|块|条|卷|箱|框|包|桶|把|副|双|只|台|米|吨|瓶|盒|袋|组|付|片|颗|粒|升|m³|m3|kg|pcs|set|roll|box|pair|batang|buah|lembar)(?:\s*[a-zA-Z]{2,12})?)\s*\|?\s*(\d+(?:\.\d+)?)(?=$|[\s|])/i);

        let qtyEndIdx = -1;
        if (qAfterU) {
          unit = qAfterU[1].replace(/\s+/g, '').trim();
          if (!qty) qty = String(parseFloat(qAfterU[2]));
          qtyEndIdx = qAfterU.index + qAfterU[0].length;
          const tail = work.slice(qtyEndIdx).replace(/\|/g, ' ').trim();
          if (tail && tail.length >= 2 && /[\u4e00-\u9fa5]{2,}/.test(tail)) {
            remTags.push(tail);
            work = work.slice(0, qAfterU.index).trim();
          } else {
            work = work.replace(qAfterU[0], ' ');
          }
        } else if (uAfterQ && !/(?:高度|长度|宽度|厚度|直径)\s*[:：]/.test(work.slice(Math.max(0, uAfterQ.index - 8), uAfterQ.index + 2))) {
          if (!qty) qty = String(parseFloat(uAfterQ[1]));
          unit = uAfterQ[2].trim();
          qtyEndIdx = uAfterQ.index + uAfterQ[0].length;
          const tail = work.slice(qtyEndIdx).replace(/\|/g, ' ').trim();
          if (tail && tail.length >= 2 && /[\u4e00-\u9fa5]{2,}/.test(tail)) {
            remTags.push(tail);
            work = work.slice(0, uAfterQ.index).trim();
          } else {
            work = work.replace(uAfterQ[0], ' ');
          }
        } else {
          const uMatches = [...work.matchAll(new RegExp(UNIT_RE.source, 'gi'))];
          if (uMatches.length) {
            const pickU = uMatches[uMatches.length - 1];
            unit = pickU[1].replace(/\s+/g, '').trim();
            work = work.slice(0, pickU.index) + ' ' + work.slice(pickU.index + pickU[0].length);
          }
          if (!qty) {
            const stripped = work
              .replace(/\d+(?:\.\d+)?\s*[-~×xX*]\s*\d+(?:\.\d+)?/g, ' ')
              .replace(/(?:DN|PN|M|Φ|φ|Ø)\d+[^\s]*/gi, ' ')
              .replace(/202\d[-/.]\d{1,2}[-/.]\d{1,2}/g, ' ');
            const numMatches = stripped.match(/(?:^|[\s|])(\d+(?:\.\d+)?)(?=$|[\s|])/g);
            if (numMatches && numMatches.length) {
              const lastNum = numMatches[numMatches.length - 1].replace(/[^\d.]/g, '');
              const val = parseFloat(lastNum);
              if (Number.isFinite(val) && val > 0 && val < 1000000) {
                qty = String(val);
                const rIdx = work.lastIndexOf(lastNum);
                if (rIdx >= 0) {
                  const tail = work.slice(rIdx + lastNum.length).replace(/\|/g, ' ').trim();
                  if (tail && tail.length >= 2 && /[\u4e00-\u9fa5]{2,}/.test(tail)) {
                    remTags.push(tail);
                    work = work.slice(0, rIdx).trim();
                  } else {
                    work = work.slice(0, rIdx) + work.slice(rIdx + lastNum.length);
                  }
                }
              }
            }
          }
        }

        remark = remTags.filter(Boolean).join(' ').trim();
        work = work.replace(/\|/g, '  ').replace(/\s+/g, ' ').trim();
        const specM = work.match(/((?:高度|规格|型号|尺寸|长度|直径)\s*[:：]\s*[^,，;；]+|(?:DN|PN|M|Φ|φ|Ø)\d[^\s]*|\d+(?:\.\d+)?\s*[×xX*]\s*\d+(?:\.\d+)?(?:\s*[×xX*]\s*\d+(?:\.\d+)?)?(?:\s*(?:mm|cm|m|米))?)/i);
        if (specM) {
          spec = specM[1].trim();
          work = work.replace(specM[0], ' ').replace(/\s+/g, ' ').trim();
        }
        name = work.replace(/^[\s\-_.,，、|:：]+|[\s\-_.,，、|:：]+$/g, '').trim();

        if (!code && !qty && !remark && (!name || isOcrNoiseLine(name))) continue;

        rows.push({
          code,
          name,
          spec,
          unit,
          qty,
          remark,
          dept: dept || '',
          person: person || '',
          warehouse: warehouse || '',
          pickupFlag: pickupFlag || '',
          stockHint: '',
          candidates: []
        });
      }

      if (!rows.length && joined.trim()) {
        rows.push({
          code: '', name: '', spec: '', unit: '', qty: '',
          remark: '', dept: '', person: '', warehouse: '', pickupFlag: '', stockHint: '', candidates: []
        });
      }

      return calibrateParsedWithStock({
        isControlCard: false,
        engine: 'local-ocr',
        meta: {
          date: globalDate,
          dept: globalDept,
          person: globalPerson,
          warehouse: globalWh,
          pickupFlag: rows.length && rows.every(r => r.pickupFlag && r.pickupFlag === rows[0].pickupFlag) ? rows[0].pickupFlag : ''
        },
        rows,
        rawText: rawText || ''
      }, opts);
    }

    async function recognizeFile(file, opts = {}) {
      const onStatus = typeof opts.onStatus === 'function' ? opts.onStatus : () => {};
      const mode = opts.mode || 'auto'; // 'auto' | 'card' | 'table'

      // 优先走云端 AI 视觉结构化识别（/api/ocr-shot），断网或未配 Key 时自动无缝回退本地引擎
      let fallbackNote = '';
      if (!opts.forceLocal) {
        const cloudRes = await tryCloudVisionOcr(file, opts);
        if (cloudRes && cloudRes.ok && cloudRes.parsed) {
          return cloudRes.parsed;
        }
        fallbackNote = (cloudRes && cloudRes.fallbackNote) || '';
      }

      const noteTag = fallbackNote ? `（云端跳过：${fallbackNote}）` : '';
      onStatus(`💻 正在启动本地 OCR 引擎${noteTag}...`);
      const [Tesseract, img] = await Promise.all([ensureTesseract(), loadImage(file)]);
      const showLocalProg = p => onStatus(`⏳ ${p}${noteTag}`);

      const isPortraitPhoto = (img.height >= img.width * 0.92 && img.width >= 360);

      try {
        // 情况 A：用户指定「物料管制卡」或自动检测到竖拍纸质卡片 → 优先走 Bradley 自适应表头 + 编码区双通道精扫
        if (mode === 'card' || (mode === 'auto' && isPortraitPhoto)) {
          onStatus(`⏳ 正在按实拍纸质单据自适应去阴影扫描表头（1/2）${noteTag}...`);
          const topCanvas = bradleyPreprocessCanvas(img, { x: 0, y: 0, w: 1, h: 0.52 }, 1500);
          const topRes = await recognizeWithTimeout(Tesseract, topCanvas, 'chi_sim+eng', { onProgress: showLocalProg });
          const topText = (topRes && topRes.data && topRes.data.text) ? topRes.data.text : '';

          if (mode === 'card' || isControlCardText(topText)) {
            onStatus('📇 识别为【物料管制卡】→ 正在精扫手写物料编码区（2/2）...');
            let codeCrop = { x: 0.14, y: 0.24, w: 0.62, h: 0.20 };
            const ocrLines = (topRes && topRes.data && Array.isArray(topRes.data.lines)) ? topRes.data.lines : [];
            const hitLine = ocrLines.find(ln => /(?:Kode\s*Bahan|物资编码|物料编码)/i.test(ln.text || ''));
            if (hitLine && hitLine.bbox && topCanvas.height > 0) {
              const padPx = 24;
              const y0Norm = Math.max(0, ((hitLine.bbox.y0 - padPx) / (topCanvas.height - padPx * 2)) * 0.52 - 0.03);
              const y1Norm = Math.min(0.55, ((hitLine.bbox.y1 - padPx) / (topCanvas.height - padPx * 2)) * 0.52 + 0.05);
              if (y1Norm > y0Norm + 0.03) {
                codeCrop = { x: 0.12, y: y0Norm, w: 0.70, h: Math.min(0.22, y1Norm - y0Norm) };
              }
            }
            const codeCanvas = bradleyPreprocessCanvas(img, codeCrop, 1500);
            const codeRes = await recognizeWithTimeout(Tesseract, codeCanvas, 'eng', { onProgress: showLocalProg });
            const codeText = (codeRes && codeRes.data && codeRes.data.text) ? codeRes.data.text : '';
            const cardRes = parseControlCardFields(topText, codeText, opts);
            cardRes.engine = 'local-ocr';
            cardRes.fallbackNote = fallbackNote;
            return cardRes;
          }
          onStatus(`⏳ 非管制卡，正在切换全图表格模式识别${noteTag}...`);
        }

        // 情况 B：所有非管制卡表格截图（Excel / 微信 / ERP 截图，含竖版长表）
        const canvas = preprocessCanvas(img);
        onStatus(`⏳ 正在本地识别表格${noteTag}...`);
        const res = await recognizeWithTimeout(Tesseract, canvas, 'chi_sim+eng', { onProgress: showLocalProg });
        const rawText = (res && res.data && res.data.text) ? res.data.text : '';
        if (mode === 'auto' && isControlCardText(rawText)) {
          const cardRes = parseControlCardFields(rawText, rawText, opts);
          cardRes.engine = 'local-ocr';
          cardRes.fallbackNote = fallbackNote;
          return cardRes;
        }
        const tblRes = parseOcrText(rawText, opts);
        tblRes.fallbackNote = fallbackNote;
        return tblRes;
      } catch (err) {
        const msg = err && err.message ? err.message : String(err || '未知错误');
        throw new Error(fallbackNote ? `${msg}；云端原因：${fallbackNote}` : msg);
      }
    }

    /**
     * 通用「截图 / 物料管制卡识别 → 可填空任务弹窗 → 一键自动生成」UI（OST 等外层模块共用）
     */
    function openTaskModal(cfg) {
      const old = document.getElementById('wb-shot-task-modal');
      if (old) old.remove();

      const overlay = document.createElement('div');
      overlay.id = 'wb-shot-task-modal';
      overlay.className = 'modal-overlay';
      overlay.style.zIndex = '10035';

      const todayStr = (() => {
        const d = new Date();
        return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
      })();

      let taskRows = Array.isArray(cfg.initialRows) && cfg.initialRows.length ? cfg.initialRows.map(r => ({ ...r })) : [];
      let rawOcrLogs = [];
      let thumbUrls = [];
      let ocrMode = 'auto'; // 'auto' | 'card' | 'table'

      const dlDeptId = 'wb-shot-dept-list';
      const dlPersonId = 'wb-shot-person-list';
      const deptOptions = (cfg.deptSuggestions || []).map(d => `<option value="${Utils.escHtml(d)}"></option>`).join('');
      const personOptions = (cfg.personSuggestions || []).map(p => `<option value="${Utils.escHtml(p)}"></option>`).join('');
      const hasDeptSplit = typeof cfg.resolveDeptPersons === 'function';

      overlay.innerHTML = `
        <div class="modal-box" style="max-width:1160px;width:96vw;max-height:90vh;display:flex;flex-direction:column;gap:10px;padding:16px 18px;">
          <div style="display:flex;justify-content:space-between;align-items:center;gap:8px;flex-wrap:wrap;">
            <h3 style="margin:0;font-size:15.5px;color:#0f172a;">📷 ${Utils.escHtml(cfg.title || '截图识别')}</h3>
            <div style="display:flex;gap:6px;align-items:center;flex-wrap:wrap;">
              <div id="wbs-mode-bar" style="display:inline-flex;background:#f1f5f9;padding:2px;border-radius:8px;gap:2px;border:1px solid #cbd5e1;">
                <button type="button" class="btn-sm wbs-mode" data-m="auto" style="border:none;background:#2563eb;color:#fff;font-size:11.5px;padding:3px 9px;">✨ 自动识别</button>
                <button type="button" class="btn-sm wbs-mode" data-m="card" style="border:none;background:transparent;color:#475569;font-size:11.5px;padding:3px 9px;">📇 物料管制卡</button>
                <button type="button" class="btn-sm wbs-mode" data-m="table" style="border:none;background:transparent;color:#475569;font-size:11.5px;padding:3px 9px;">📊 表格截图</button>
              </div>
              <button type="button" id="wbs-pick-btn" class="btn-sm" style="background:#eff6ff;color:#1d4ed8;border-color:#93c5fd;">📂 选择图片</button>
              <input type="file" id="wbs-file-in" accept="image/*" multiple class="hidden-input" />
              <button type="button" id="wbs-close" class="btn-sm">✕ ESC</button>
            </div>
          </div>

          <div id="wbs-drop" style="border:1.5px dashed #60a5fa;background:#f8fafc;border-radius:10px;padding:10px 14px;display:flex;align-items:center;justify-content:space-between;gap:12px;flex-wrap:wrap;cursor:pointer;">
            <div style="display:flex;align-items:center;gap:10px;flex:1;min-width:240px;">
              <div id="wbs-thumbs" style="display:flex;gap:6px;flex-wrap:wrap;"></div>
              <div id="wbs-status" style="font-size:12.5px;font-weight:600;color:#1e40af;">📋 Ctrl+V 粘贴或拖入截图</div>
            </div>
            <details style="font-size:11.5px;color:#64748b;">
              <summary style="cursor:pointer;font-weight:600;">识别原文</summary>
              <pre id="wbs-raw" style="margin:6px 0 0;max-width:440px;max-height:110px;overflow:auto;background:#fff;border:1px solid #e2e8f0;border-radius:6px;padding:6px;font-size:11px;white-space:pre-wrap;color:#334155;">暂无</pre>
            </details>
          </div>

          <div style="display:grid;grid-template-columns:repeat(auto-fit,minmax(165px,1fr));gap:8px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:10px;padding:10px 12px;">
            <div>
              <label style="display:flex;justify-content:space-between;font-size:11.5px;font-weight:700;color:#334155;margin-bottom:3px;">
                <span>业务日期 <span style="color:#dc2626;">*</span></span>
                <button type="button" id="wbs-today-btn" style="border:none;background:none;color:#2563eb;font-size:11px;font-weight:700;cursor:pointer;padding:0;">填今日</button>
              </label>
              <input id="wbs-date" type="date" value="${Utils.escHtml(cfg.defaultDate || '')}" style="width:100%;height:32px;padding:0 8px;border:1px solid ${cfg.defaultDate ? '#cbd5e1' : '#f59e0b'};background:${cfg.defaultDate ? '#fff' : '#fffbeb'};border-radius:7px;font-size:12.5px;" />
            </div>
            ${hasDeptSplit ? `
            <div>
              <label style="display:block;font-size:11.5px;font-weight:700;color:#334155;margin-bottom:3px;">${Utils.escHtml(cfg.deptLabel || '领料部门 / 车间')}</label>
              <input id="wbs-dept" type="text" list="${dlDeptId}" value="${Utils.escHtml(cfg.defaultDept || '')}" placeholder="车间" style="width:100%;height:32px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;font-size:12.5px;" />
              <datalist id="${dlDeptId}">${deptOptions}</datalist>
            </div>
            ` : ''}
            <div>
              <label style="display:block;font-size:11.5px;font-weight:700;color:#334155;margin-bottom:3px;">${Utils.escHtml(cfg.personLabel || '领料人 / 部门')}</label>
              <input id="wbs-person" type="text" list="${hasDeptSplit ? dlPersonId : dlDeptId}" value="${Utils.escHtml(cfg.defaultPerson || '')}" placeholder="领料人" style="width:100%;height:32px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;font-size:12.5px;" />
              ${hasDeptSplit ? `<datalist id="${dlPersonId}">${personOptions}</datalist>` : `<datalist id="${dlDeptId}">${deptOptions}</datalist>`}
              <div id="wbs-person-chips" style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;"></div>
            </div>
            <div>
              <label style="display:block;font-size:11.5px;font-weight:700;color:#334155;margin-bottom:3px;">默认仓库</label>
              <input id="wbs-wh" type="text" value="${Utils.escHtml(cfg.defaultWh || '')}" placeholder="综合仓 / 配件仓" style="width:100%;height:32px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;font-size:12.5px;" />
            </div>
            <div>
              <label style="display:block;font-size:11.5px;font-weight:700;color:#334155;margin-bottom:3px;">补充备注</label>
              <input id="wbs-rem" type="text" value="" placeholder="单号 / 用途" style="width:100%;height:32px;padding:0 8px;border:1px solid #cbd5e1;border-radius:7px;font-size:12.5px;" />
            </div>
          </div>

          <div style="flex:1;min-height:190px;max-height:44vh;overflow:auto;border:1px solid #cbd5e1;border-radius:10px;background:#fff;">
            <table style="width:100%;min-width:960px;border-collapse:collapse;font-size:12px;">
              <thead>
                <tr style="background:#f1f5f9;position:sticky;top:0;z-index:2;text-align:left;color:#334155;white-space:nowrap;">
                  <th style="padding:7px 6px;border-bottom:1px solid #cbd5e1;width:34px;text-align:center;">#</th>
                  <th style="padding:7px 6px;border-bottom:1px solid #cbd5e1;width:142px;">物料编码</th>
                  <th style="padding:7px 6px;border-bottom:1px solid #cbd5e1;min-width:190px;">物资名称 <span style="color:#dc2626;">*</span></th>
                  <th style="padding:7px 6px;border-bottom:1px solid #cbd5e1;min-width:125px;">规格型号</th>
                  <th style="padding:7px 6px;border-bottom:1px solid #cbd5e1;width:72px;">单位</th>
                  <th style="padding:7px 6px;border-bottom:1px solid #cbd5e1;width:82px;">数量 <span style="color:#dc2626;">*</span></th>
                  <th style="padding:7px 6px;border-bottom:1px solid #cbd5e1;min-width:145px;">备注 / 单号</th>
                  <th style="padding:7px 6px;border-bottom:1px solid #cbd5e1;width:100px;">仓库</th>
                  <th style="padding:7px 6px;border-bottom:1px solid #cbd5e1;width:44px;text-align:center;">删</th>
                </tr>
              </thead>
              <tbody id="wbs-tbody"></tbody>
            </table>
          </div>

          <div style="display:flex;justify-content:space-between;align-items:center;gap:10px;flex-wrap:wrap;padding-top:4px;">
            <div style="display:flex;align-items:center;gap:10px;flex-wrap:wrap;">
              <button type="button" id="wbs-add-row" class="btn-sm">➕ 加一行</button>
              <label style="font-size:12px;color:#334155;display:inline-flex;align-items:center;gap:5px;cursor:pointer;font-weight:600;">
                <input type="checkbox" id="wbs-append" checked />
                <span>追加到列表</span>
              </label>
            </div>
            <div style="display:flex;gap:8px;">
              <button type="button" id="wbs-cancel" class="btn">取消</button>
              <button type="button" id="wbs-submit" class="btn btn-primary">⚡ ${Utils.escHtml(cfg.submitLabel || '自动生成出库物资')}</button>
            </div>
          </div>
        </div>
      `;

      document.body.appendChild(overlay);

      const statusEl = overlay.querySelector('#wbs-status');
      const thumbsEl = overlay.querySelector('#wbs-thumbs');
      const rawEl = overlay.querySelector('#wbs-raw');
      const tbody = overlay.querySelector('#wbs-tbody');
      const dateIn = overlay.querySelector('#wbs-date');
      const deptIn = overlay.querySelector('#wbs-dept');
      const personIn = overlay.querySelector('#wbs-person');
      const personChipsEl = overlay.querySelector('#wbs-person-chips');
      const whIn = overlay.querySelector('#wbs-wh');
      const remIn = overlay.querySelector('#wbs-rem');
      const fileIn = overlay.querySelector('#wbs-file-in');
      const dropEl = overlay.querySelector('#wbs-drop');

      // 领料人来源状态：'empty' | 'auto' | 'manual' | 'ocr'
      let personSource = String(personIn.value || '').trim() ? 'manual' : 'empty';

      function renderPersonChips(candidates) {
        if (!personChipsEl) return;
        const list = Array.isArray(candidates) ? candidates.filter(Boolean) : [];
        if (!list.length) {
          personChipsEl.innerHTML = '';
          return;
        }
        const cur = String(personIn.value || '').trim();
        personChipsEl.innerHTML = list.slice(0, 6).map(p => {
          const active = cur === p;
          return `<button type="button" class="wbs-pchip" data-p="${Utils.escHtml(p)}" style="border:1px solid ${active ? '#2563eb' : '#bfdbfe'};background:${active ? '#2563eb' : '#eff6ff'};color:${active ? '#fff' : '#1d4ed8'};border-radius:999px;padding:1px 7px;font-size:10.5px;font-weight:600;cursor:pointer;">${Utils.escHtml(p)}</button>`;
        }).join('');
        personChipsEl.querySelectorAll('.wbs-pchip').forEach(btn => {
          btn.onclick = () => {
            personIn.value = btn.dataset.p || '';
            personSource = 'manual';
            renderPersonChips(list);
          };
        });
      }

      function syncDeptToDefaultPerson(rawDept) {
        if (typeof cfg.resolveDeptPersons !== 'function') return;
        const resolved = cfg.resolveDeptPersons(String(rawDept || '').trim());
        const persons = Array.isArray(resolved) ? resolved : (resolved && Array.isArray(resolved.persons) ? resolved.persons : []);
        if (persons.length) {
          const cur = String(personIn.value || '').trim();
          if (!cur || personSource === 'auto') {
            personIn.value = persons[0];
            personSource = 'auto';
          }
          renderPersonChips(persons);
        } else {
          renderPersonChips([]);
        }
      }

      personIn.addEventListener('input', () => {
        personSource = String(personIn.value || '').trim() ? 'manual' : 'empty';
        if (deptIn) {
          const resolved = typeof cfg.resolveDeptPersons === 'function' ? cfg.resolveDeptPersons(deptIn.value.trim()) : null;
          const persons = Array.isArray(resolved) ? resolved : (resolved && Array.isArray(resolved.persons) ? resolved.persons : []);
          if (persons.length) renderPersonChips(persons);
        }
      });
      if (deptIn) {
        deptIn.addEventListener('input', () => syncDeptToDefaultPerson(deptIn.value));
        deptIn.addEventListener('change', () => syncDeptToDefaultPerson(deptIn.value));
        if (deptIn.value.trim()) syncDeptToDefaultPerson(deptIn.value);
      }

      overlay.querySelectorAll('.wbs-mode').forEach(btn => {
        btn.onclick = () => {
          ocrMode = btn.dataset.m || 'auto';
          overlay.querySelectorAll('.wbs-mode').forEach(b => {
            const act = b === btn;
            b.style.background = act ? '#2563eb' : 'transparent';
            b.style.color = act ? '#fff' : '#475569';
          });
        };
      });

      function updateHighlight(inp, required) {
        if (!inp) return;
        const empty = !String(inp.value || '').trim();
        inp.style.borderColor = (required && empty) ? '#f59e0b' : '#cbd5e1';
        inp.style.background = (required && empty) ? '#fffbeb' : '#fff';
      }
      dateIn.addEventListener('input', () => updateHighlight(dateIn, true));

      function renderRows() {
        if (!taskRows.length) {
          tbody.innerHTML = `<tr><td colspan="9" style="padding:26px;text-align:center;color:#94a3b8;">暂无识别记录 — 焦点不在输入框时按 <b>Ctrl+V</b> 粘贴纯截图、拖入图片或点「➕ 手动加一行」</td></tr>`;
          return;
        }
        tbody.innerHTML = taskRows.map((r, i) => `
          <tr data-idx="${i}" style="border-bottom:1px solid #f1f5f9;">
            <td style="padding:5px 6px;color:#64748b;font-weight:700;text-align:center;">${i + 1}</td>
            <td style="padding:4px;">
              <input data-f="code" value="${Utils.escHtml(r.code || '')}" placeholder="输入编码反查" style="width:100%;padding:4px 6px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;font-family:monospace;" />
              <div class="wbs-hint" style="font-size:10px;color:${r.stockHint ? '#047857' : '#64748b'};margin-top:2px;line-height:1.2;">${Utils.escHtml(r.stockHint || '')}</div>
            </td>
            <td style="padding:4px;">
              <input data-f="name" value="${Utils.escHtml(r.name || '')}" placeholder="必填：物资名称" style="width:100%;padding:4px 6px;border:1px solid ${r.name ? '#cbd5e1' : '#f59e0b'};background:${r.name ? '#fff' : '#fffbeb'};border-radius:6px;font-size:12px;" />
              ${r.candidates && r.candidates.length ? `
                <div style="display:flex;flex-wrap:wrap;gap:4px;margin-top:4px;">
                  ${r.candidates.slice(0, 4).map((c, ci) => `<button type="button" class="wbs-cand" data-ridx="${i}" data-cidx="${ci}" style="border:1px solid #93c5fd;background:#eff6ff;color:#1d4ed8;border-radius:5px;padding:1px 6px;font-size:10.5px;cursor:pointer;font-weight:600;" title="点击自动填入此现存量物资">${Utils.escHtml(c.code)} · ${Utils.escHtml((c.name || '').slice(0, 14))}</button>`).join('')}
                </div>
              ` : ''}
            </td>
            <td style="padding:4px;">
              <input data-f="spec" value="${Utils.escHtml(r.spec || '')}" placeholder="规格型号" style="width:100%;padding:4px 6px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;" />
            </td>
            <td style="padding:4px;">
              <input data-f="unit" value="${Utils.escHtml(r.unit || '')}" placeholder="单位" style="width:100%;padding:4px 6px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;" />
            </td>
            <td style="padding:4px;">
              <input data-f="qty" value="${Utils.escHtml(r.qty || '')}" placeholder="必填" style="width:100%;padding:4px 6px;border:1px solid ${r.qty ? '#cbd5e1' : '#f59e0b'};background:${r.qty ? '#fff' : '#fffbeb'};border-radius:6px;font-size:12px;font-weight:700;" />
            </td>
            <td style="padding:4px;">
              <input data-f="remark" value="${Utils.escHtml(r.remark || '')}" placeholder="备注/单号" style="width:100%;padding:4px 6px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;" />
            </td>
            <td style="padding:4px;">
              <input data-f="warehouse" value="${Utils.escHtml(r.warehouse || '')}" placeholder="自动带出" style="width:100%;padding:4px 6px;border:1px solid #cbd5e1;border-radius:6px;font-size:12px;" />
            </td>
            <td style="padding:4px;text-align:center;">
              <button type="button" class="wbs-del" data-idx="${i}" style="border:none;background:#fee2e2;color:#b91c1c;border-radius:6px;padding:3px 7px;cursor:pointer;font-weight:700;">×</button>
            </td>
          </tr>
        `).join('');

        tbody.querySelectorAll('.wbs-cand').forEach(btn => {
          btn.onclick = () => {
            const ri = Number(btn.dataset.ridx);
            const ci = Number(btn.dataset.cidx);
            const pick = taskRows[ri] && taskRows[ri].candidates && taskRows[ri].candidates[ci];
            if (!pick) return;
            taskRows[ri].code = pick.code || taskRows[ri].code;
            taskRows[ri].name = pick.name || taskRows[ri].name;
            taskRows[ri].spec = pick.spec || taskRows[ri].spec;
            taskRows[ri].unit = pick.unit || taskRows[ri].unit;
            taskRows[ri].warehouse = pick.warehouse || taskRows[ri].warehouse;
            taskRows[ri].stockHint = pick.hint || '✅ 已选现存量';
            taskRows[ri].candidates = [];
            renderRows();
          };
        });

        tbody.querySelectorAll('tr[data-idx]').forEach(tr => {
          const idx = Number(tr.dataset.idx);
          tr.querySelectorAll('input[data-f]').forEach(inp => {
            const f = inp.dataset.f;
            inp.addEventListener('input', () => {
              taskRows[idx][f] = inp.value;
              if (f === 'name' || f === 'qty') updateHighlight(inp, true);
            });
            if (f === 'code' && typeof cfg.lookupByCode === 'function') {
              inp.addEventListener('change', () => {
                const hit = cfg.lookupByCode(inp.value.trim());
                const hintEl = tr.querySelector('.wbs-hint');
                if (hit) {
                  if (hit.code) { taskRows[idx].code = hit.code; inp.value = hit.code; }
                  if (hit.name) {
                    taskRows[idx].name = hit.name;
                    const ni = tr.querySelector('input[data-f="name"]');
                    if (ni) { ni.value = hit.name; updateHighlight(ni, true); }
                  }
                  if (hit.spec && !taskRows[idx].spec) {
                    taskRows[idx].spec = hit.spec;
                    const si = tr.querySelector('input[data-f="spec"]');
                    if (si) si.value = hit.spec;
                  }
                  if (hit.unit && !taskRows[idx].unit) {
                    taskRows[idx].unit = hit.unit;
                    const ui = tr.querySelector('input[data-f="unit"]');
                    if (ui) ui.value = hit.unit;
                  }
                  if (hit.warehouse && !taskRows[idx].warehouse) {
                    taskRows[idx].warehouse = hit.warehouse;
                    const wi = tr.querySelector('input[data-f="warehouse"]');
                    if (wi) wi.value = hit.warehouse;
                  }
                  taskRows[idx].stockHint = hit.hint || '✅ 已命中现存量';
                  if (hintEl) { hintEl.textContent = taskRows[idx].stockHint; hintEl.style.color = '#047857'; }
                } else if (hintEl) {
                  taskRows[idx].stockHint = '';
                  hintEl.textContent = inp.value.trim() ? '未在现存量中查到' : '';
                  hintEl.style.color = '#d97706';
                }
              });
            }
          });
        });
        tbody.querySelectorAll('.wbs-del').forEach(btn => {
          btn.onclick = () => {
            taskRows.splice(Number(btn.dataset.idx), 1);
            renderRows();
          };
        });
      }

      async function ingestImageFiles(files) {
        const imgFiles = Array.from(files || []).filter(f => f && ((f.type && f.type.startsWith('image/')) || /\.(png|jpe?g|webp|bmp)$/i.test(f.name || '')));
        if (!imgFiles.length) return Utils.toast('请放入 PNG / JPG / WebP 截图或管制卡照片', 'info');

        for (let k = 0; k < imgFiles.length; k++) {
          const f = imgFiles[k];
          const tUrl = URL.createObjectURL(f);
          thumbUrls.push(tUrl);
          const imgEl = document.createElement('img');
          imgEl.src = tUrl;
          imgEl.title = '点击新标签查看大图';
          imgEl.style.cssText = 'height:38px;max-width:96px;object-fit:cover;border-radius:6px;border:1px solid #93c5fd;cursor:pointer;';
          imgEl.onclick = e => { e.stopPropagation(); window.open(tUrl, '_blank'); };
          thumbsEl.appendChild(imgEl);

          try {
            const parsed = await recognizeFile(f, {
              module: cfg.module || 'ost',
              mode: ocrMode,
              lookupByCode: cfg.lookupByCode,
              searchStockByName: cfg.searchStockByName,
              matchDept: cfg.matchDept,
              knownPersons: cfg.personSuggestions || [],
              onStatus: msg => { statusEl.textContent = `[${k + 1}/${imgFiles.length}] ${msg}`; }
            });
            rawOcrLogs.push(parsed.rawText.trim());
            rawEl.textContent = rawOcrLogs.filter(Boolean).join('\n--- 下一张图片 ---\n') || '（未识别到文字）';

            // 物料管制卡模式：不自动乱填日期/部门/数量，只填入编码与物资！
            if (!parsed.isControlCard) {
              if (parsed.meta.date && !dateIn.value) { dateIn.value = parsed.meta.date; updateHighlight(dateIn, true); }
              if (parsed.meta.person && (!personIn.value || personSource === 'auto')) {
                personIn.value = parsed.meta.person;
                personSource = 'ocr';
              }
              if (deptIn && parsed.meta.dept && !deptIn.value) {
                deptIn.value = parsed.meta.dept;
                syncDeptToDefaultPerson(deptIn.value);
              } else if (!deptIn && parsed.meta.dept && !personIn.value) {
                personIn.value = parsed.meta.dept;
                personSource = 'ocr';
              }
              if (parsed.meta.warehouse && !whIn.value) whIn.value = parsed.meta.warehouse;
            }

            parsed.rows.forEach(r => taskRows.push(r));
            renderRows();
            const engBadge = parsed.engine && parsed.engine !== 'local-ocr'
              ? `<span style="display:inline-block;padding:1px 6px;border-radius:999px;background:#dbeafe;color:#1d4ed8;font-size:11px;margin-right:5px;">☁️ AI 视觉</span>`
              : `<span style="display:inline-block;padding:1px 6px;border-radius:999px;background:#fef3c7;color:#92400e;font-size:11px;margin-right:5px;" title="${Utils.escHtml(parsed.fallbackNote || '本地识别')}">💻 本地引擎</span>`;
            statusEl.innerHTML = parsed.isControlCard
              ? `${engBadge}<span style="color:#047857;">📇 已按【物料管制卡】提取编码与物资（共 ${taskRows.length} 条）— 请补填橙框中的「数量」和「部门/领料人」后生成</span>`
              : `${engBadge}<span style="color:#047857;">✅ 已识别完成（当前共 ${taskRows.length} 条任务）— 橙框空缺项可补填，确认后点右下角生成</span>`;
          } catch (err) {
            statusEl.innerHTML = `<span style="color:#dc2626;">❌ 识别失败：${Utils.escHtml(err.message)}（也可直接点「➕ 手动加一行」录入）</span>`;
          }
        }
      }

      const cleanup = () => {
        document.removeEventListener('keydown', onKey);
        document.removeEventListener('paste', onPaste);
        thumbUrls.forEach(u => { try { URL.revokeObjectURL(u); } catch {} });
        overlay.remove();
      };
      const onKey = e => { if (e.key === 'Escape') cleanup(); };
      const onPaste = e => {
        // 严格分流：焦点在任意输入框或剪贴板带文本/表格时，绝不拦截粘贴，也不追加截图！
        const imgs = extractPureClipboardImages(e);
        if (imgs.length) {
          e.preventDefault();
          ingestImageFiles(imgs);
        }
      };

      document.addEventListener('keydown', onKey);
      document.addEventListener('paste', onPaste);

      overlay.querySelector('#wbs-close').onclick = cleanup;
      overlay.querySelector('#wbs-cancel').onclick = cleanup;
      overlay.onclick = e => { if (e.target === overlay) cleanup(); };
      overlay.querySelector('#wbs-pick-btn').onclick = () => fileIn.click();
      dropEl.onclick = e => {
        if (e.target.closest('details')) return;
        fileIn.click();
      };
      dropEl.ondragover = e => { e.preventDefault(); dropEl.style.background = '#eff6ff'; };
      dropEl.ondragleave = () => { dropEl.style.background = '#f8fafc'; };
      dropEl.ondrop = e => {
        e.preventDefault();
        dropEl.style.background = '#f8fafc';
        if (e.dataTransfer && e.dataTransfer.files && e.dataTransfer.files.length) {
          ingestImageFiles(e.dataTransfer.files);
        }
      };
      fileIn.onchange = e => {
        if (e.target.files && e.target.files.length) ingestImageFiles(e.target.files);
        e.target.value = '';
      };
      overlay.querySelector('#wbs-today-btn').onclick = () => {
        dateIn.value = todayStr;
        updateHighlight(dateIn, true);
      };
      overlay.querySelector('#wbs-add-row').onclick = () => {
        taskRows.push({ code: '', name: '', spec: '', unit: '', qty: '', remark: '', dept: '', person: '', warehouse: '', pickupFlag: '', stockHint: '', candidates: [] });
        renderRows();
      };
      overlay.querySelector('#wbs-submit').onclick = () => {
        const validRows = taskRows.filter(r => String(r.name || '').trim() || String(r.code || '').trim());
        if (!validRows.length) return Utils.toast('请至少识别或填写 1 条出库物资', 'error');
        const dateVal = dateIn.value.trim();
        if (cfg.requireDate && !dateVal) {
          updateHighlight(dateIn, true);
          dateIn.focus();
          return Utils.toast('请先填写业务日期（可点右上「填今日」）', 'error');
        }
        const missingQtyIdx = validRows.findIndex(r => !String(r.qty || '').trim());
        if (missingQtyIdx >= 0) {
          return Utils.toast(`第 ${missingQtyIdx + 1} 行缺少「数量」，请补填后再生成`, 'error');
        }
        const payload = {
          date: dateVal,
          dept: deptIn ? deptIn.value.trim() : '',
          person: personIn.value.trim(),
          warehouse: whIn.value.trim(),
          defaultRemark: remIn.value.trim(),
          append: !!overlay.querySelector('#wbs-append').checked,
          rows: validRows.map(r => ({
            code: String(r.code || '').trim(),
            name: String(r.name || '').trim(),
            spec: String(r.spec || '').trim(),
            unit: String(r.unit || '').trim(),
            qty: String(r.qty || '').trim(),
            remark: String(r.remark || '').trim() || remIn.value.trim(),
            dept: String(r.dept || '').trim() || (deptIn ? deptIn.value.trim() : ''),
            person: String(r.person || '').trim() || personIn.value.trim(),
            warehouse: String(r.warehouse || '').trim() || whIn.value.trim(),
            pickupFlag: String(r.pickupFlag || '').trim()
          }))
        };
        if (typeof cfg.onConfirm === 'function') cfg.onConfirm(payload);
        cleanup();
      };

      renderRows();
      if (cfg.initialFiles && cfg.initialFiles.length) {
        ingestImageFiles(cfg.initialFiles);
      }
    }

    return {
      ensureTesseract,
      preprocessCanvas,
      bradleyPreprocessCanvas,
      isEditablePasteTarget,
      extractPureClipboardImages,
      tryCloudVisionOcr,
      calibrateParsedWithStock,
      parseOcrText,
      parseControlCardFields,
      recognizeFile,
      openTaskModal
    };
  })();

  global.WB = {
    Utils,
    Store,
    Format,
    Undo,
    ScreenshotOcr,
    activeModId: '',
    activeFmtSubKey: '',
    activeFmtSubLabel: '',
    setFormatScope(subKey = '', subLabel = '') {
      this.activeFmtSubKey = String(subKey || '');
      this.activeFmtSubLabel = String(subLabel || '');
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
        try { window.dispatchEvent(new CustomEvent('wb-fmt-scope-change', { detail: { subKey: this.activeFmtSubKey, subLabel: this.activeFmtSubLabel } })); } catch (_) {}
      }
    },
    modules: {},
    Bus: (() => {
      const listeners = {};
      return {
        on(evt, fn) {
          if (!evt || typeof fn !== 'function') return () => {};
          if (!listeners[evt]) listeners[evt] = new Set();
          listeners[evt].add(fn);
          return () => listeners[evt] && listeners[evt].delete(fn);
        },
        async emit(evt, payload) {
          const set = listeners[evt];
          if (!set || !set.size) return [];
          const out = [];
          for (const fn of Array.from(set)) {
            try { out.push(await fn(payload)); } catch (e) { console.warn('[WB.Bus]', evt, e); }
          }
          return out;
        }
      };
    })(),
    register(mod) {
      this.modules[mod.id] = mod;
      if (mod && mod.id && mod.id !== 'mod_hjf_embed' && mod.id !== 'mod_kps_embed' && typeof mod.mount === 'function') {
        Undo.register(mod.id, async () => {
          if (mod._root) await mod.mount(mod._root);
        });
      }
    }
  };
  if (typeof document !== 'undefined' && !global._wbUniversalCellCopyBound) {
    global._wbUniversalCellCopyBound = true;
    document.addEventListener('click', e => {
      if (e.target.closest('button, a, input, select, textarea, label, [onclick], .ost-sm-copy, .gsearch-cell')) return;
      if (window.getSelection && window.getSelection().toString().trim()) return;
      const cell = e.target.closest('.wb-copy-cell');
      if (!cell || cell.querySelector('input, select, textarea, button')) return;
      const txt = (cell.dataset.copyVal || cell.innerText || cell.textContent || '').replace(/\s+/g, ' ').trim();
      if (!txt || txt === '-') return;
      Utils.copyText(txt).then(() => {
        cell.classList.add('wb-cell-copied');
        clearTimeout(cell._wbCopyTimer);
        cell._wbCopyTimer = setTimeout(() => cell.classList.remove('wb-cell-copied'), 750);
        Utils.toast(`📋 已复制：${txt.length > 42 ? txt.slice(0, 42) + '…' : txt}`, 'success');
      }).catch(() => {});
    });
  }

  /**
   * 🧠 工作台记忆大脑 & 高频使用/改格热区追踪引擎（严格 5 次重复铁律）
   * 铁律：单次/偶发手改绝不自动生效；只有同一「字段 + 原值」被手动重复改成「同一个固定目标值」达到 >= 5 次，才自动升级为生效记忆规则。
   */
  const MEMORY_D1_KEY = 'wb_memory_brain_v1';
  const MEMORY_LS_KEY = 'wb_memory_brain_v1_ls';
  const MEMORY_GRADUATION_THRESHOLD = 5;

  function makeEmptyMemoryState() {
    return {
      version: 1,
      updatedAt: 0,
      usageStats: {
        tabs: {},       // modId -> { count, lastAt }
        actions: {},    // label -> { count, modId, lastAt }
        fieldEdits: {}  // `${modId}::${field}` -> { count, modId, field, lastAt }
      },
      candidates: {},   // `${field}::${normFrom}` -> { field, fromRaw, normFrom, variants: { [toVal]: { count, lastAt, modId } }, ignored }
      rules: {}         // `${field}::${normFrom}` -> { field, fromRaw, normFrom, toVal, count, enabled, source: 'auto_5x'|'manual', createdAt, lastHitAt, hitCount }
    };
  }

  function normMemKey(val) {
    return String(val == null ? '' : val).replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim().toUpperCase();
  }

  function cleanMemVal(val) {
    return String(val == null ? '' : val).replace(/\u00A0/g, ' ').replace(/\s+/g, ' ').trim();
  }

  let _memState = makeEmptyMemoryState();
  let _memHydrated = false;
  let _memSaveTimer = null;

  function loadMemFromLs() {
    try {
      const raw = global.localStorage && global.localStorage.getItem(MEMORY_LS_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          _memState = {
            ...makeEmptyMemoryState(),
            ...parsed,
            usageStats: { ...makeEmptyMemoryState().usageStats, ...(parsed.usageStats || {}) },
            candidates: (parsed.candidates && typeof parsed.candidates === 'object') ? parsed.candidates : {},
            rules: (parsed.rules && typeof parsed.rules === 'object') ? parsed.rules : {}
          };
        }
      }
    } catch (_) {}
  }
  loadMemFromLs();

  function scheduleMemPersist() {
    _memState.updatedAt = Date.now();
    try {
      if (global.localStorage) global.localStorage.setItem(MEMORY_LS_KEY, JSON.stringify(_memState));
    } catch (_) {}
    if (_memSaveTimer) clearTimeout(_memSaveTimer);
    _memSaveTimer = setTimeout(() => {
      _memSaveTimer = null;
      try {
        if (global.WB && global.WB.Store && typeof global.WB.Store.save === 'function') {
          global.WB.Store.save(MEMORY_D1_KEY, _memState);
        }
      } catch (_) {}
    }, 2200);
  }

  function mergeMemState(remote) {
    if (!remote || typeof remote !== 'object') return;
    if ((Number(remote.updatedAt) || 0) >= (Number(_memState.updatedAt) || 0)) {
      _memState = {
        ...makeEmptyMemoryState(),
        ...remote,
        usageStats: { ...makeEmptyMemoryState().usageStats, ...(remote.usageStats || {}) },
        candidates: (remote.candidates && typeof remote.candidates === 'object') ? remote.candidates : {},
        rules: (remote.rules && typeof remote.rules === 'object') ? remote.rules : {}
      };
      try {
        if (global.localStorage) global.localStorage.setItem(MEMORY_LS_KEY, JSON.stringify(_memState));
      } catch (_) {}
    }
  }

  global.WB.Memory = {
    GRADUATION_THRESHOLD: MEMORY_GRADUATION_THRESHOLD,
    D1_KEY: MEMORY_D1_KEY,

    async hydrate(force = false) {
      if (_memHydrated && !force) return _memState;
      _memHydrated = true;
      try {
        if (global.WB && global.WB.Store && typeof global.WB.Store.load === 'function') {
          const remote = await global.WB.Store.load(MEMORY_D1_KEY);
          if (remote) mergeMemState(remote);
        }
      } catch (_) {}
      return _memState;
    },

    getState() {
      return _memState;
    },

    recordTabOpen(modId) {
      const id = cleanMemVal(modId);
      if (!id) return;
      const t = _memState.usageStats.tabs;
      if (!t[id]) t[id] = { count: 0, lastAt: 0 };
      t[id].count += 1;
      t[id].lastAt = Date.now();
      scheduleMemPersist();
    },

    recordAction(modId, label) {
      const m = cleanMemVal(modId || 'global');
      const l = cleanMemVal(label).slice(0, 32);
      if (!l || l.length < 2) return;
      const key = `${m}::${l}`;
      const a = _memState.usageStats.actions;
      if (!a[key]) a[key] = { modId: m, label: l, count: 0, lastAt: 0 };
      a[key].count += 1;
      a[key].lastAt = Date.now();
      // 限制最多保留 200 条高频动作，防止膨胀
      const keys = Object.keys(a);
      if (keys.length > 220) {
        keys.sort((x, y) => (a[x].count - a[y].count) || (a[x].lastAt - a[y].lastAt))
          .slice(0, keys.length - 200)
          .forEach(k => delete a[k]);
      }
      scheduleMemPersist();
    },

    /**
     * 记录一次人工修改（严格遵守 5 次重复才自动生效铁律）
     * @returns {{ count: number, promoted: boolean, threshold: number }}
     */
    observeEdit({ field, fromVal, toVal, modId = 'global' }) {
      const f = cleanMemVal(field);
      const fromRaw = cleanMemVal(fromVal);
      const toRaw = cleanMemVal(toVal);
      if (!f || !fromRaw || !toRaw) return { count: 0, promoted: false, threshold: MEMORY_GRADUATION_THRESHOLD };
      const normFrom = normMemKey(fromRaw);
      const normTo = normMemKey(toRaw);
      if (!normFrom || !normTo || normFrom === normTo) {
        return { count: 0, promoted: false, threshold: MEMORY_GRADUATION_THRESHOLD };
      }

      // 1. 记录高频改格热区
      const feKey = `${cleanMemVal(modId)}::${f}`;
      const fe = _memState.usageStats.fieldEdits;
      if (!fe[feKey]) fe[feKey] = { modId: cleanMemVal(modId), field: f, count: 0, lastAt: 0 };
      fe[feKey].count += 1;
      fe[feKey].lastAt = Date.now();

      // 2. 更新候选观察计数（按固定目标值独立计数，防止 A 改 B 又改 C 误触发）
      const candKey = `${f}::${normFrom}`;
      const cands = _memState.candidates;
      if (!cands[candKey]) {
        cands[candKey] = { field: f, fromRaw, normFrom, variants: {}, ignored: false };
      }
      const c = cands[candKey];
      c.fromRaw = fromRaw;
      if (!c.variants || typeof c.variants !== 'object') c.variants = {};
      if (!c.variants[toRaw]) c.variants[toRaw] = { count: 0, lastAt: 0, modId: cleanMemVal(modId) };
      c.variants[toRaw].count += 1;
      c.variants[toRaw].lastAt = Date.now();
      c.variants[toRaw].modId = cleanMemVal(modId);

      const newCount = c.variants[toRaw].count;
      let promoted = false;

      // 3. 严格 5 次铁律：只有同一原值 -> 同一个固定新值重复 >= 5 次且未被手动忽略，才自动升级生效！
      if (!c.ignored && newCount >= MEMORY_GRADUATION_THRESHOLD) {
        const prev = _memState.rules[candKey];
        if (!prev || prev.toVal !== toRaw) {
          promoted = true;
          _memState.rules[candKey] = {
            field: f,
            fromRaw,
            normFrom,
            toVal: toRaw,
            count: newCount,
            enabled: true,
            source: 'auto_5x',
            createdAt: Date.now(),
            lastHitAt: 0,
            hitCount: 0
          };
        } else {
          prev.count = Math.max(Number(prev.count) || 0, newCount);
        }
      }

      // 候选池上限 400 条，淘汰最冷门 1 次旧条目
      const cKeys = Object.keys(cands);
      if (cKeys.length > 420) {
        const score = k => {
          const vs = Object.values(cands[k].variants || {});
          const maxC = vs.reduce((m, v) => Math.max(m, Number(v.count) || 0), 0);
          const maxT = vs.reduce((m, v) => Math.max(m, Number(v.lastAt) || 0), 0);
          return maxC * 1e12 + maxT;
        };
        cKeys.sort((a, b) => score(a) - score(b)).slice(0, cKeys.length - 400).forEach(k => delete cands[k]);
      }

      scheduleMemPersist();
      return { count: newCount, promoted, threshold: MEMORY_GRADUATION_THRESHOLD };
    },

    /** 仅查询已激活且满足 >= 5 次（或用户手动确认启用）的记忆规则；1~4 次候选绝不命中！ */
    lookup(field, fromVal) {
      const f = cleanMemVal(field);
      const normFrom = normMemKey(fromVal);
      if (!f || !normFrom) return null;
      const key = `${f}::${normFrom}`;
      const rule = _memState.rules && _memState.rules[key];
      if (!rule || rule.enabled === false) return null;
      if (rule.source !== 'manual' && (Number(rule.count) || 0) < MEMORY_GRADUATION_THRESHOLD) return null;
      rule.hitCount = (Number(rule.hitCount) || 0) + 1;
      rule.lastHitAt = Date.now();
      scheduleMemPersist();
      return { toVal: rule.toVal, count: rule.count, source: rule.source, key };
    },

    toggleRule(ruleKey, enabled) {
      const r = _memState.rules && _memState.rules[ruleKey];
      if (!r) return false;
      r.enabled = !!enabled;
      scheduleMemPersist();
      return true;
    },

    deleteRule(ruleKey) {
      if (_memState.rules && _memState.rules[ruleKey]) {
        const snapshot = deepCloneSafe(_memState.rules[ruleKey]);
        delete _memState.rules[ruleKey];
        if (_memState.candidates && _memState.candidates[ruleKey]) {
          _memState.candidates[ruleKey].ignored = true;
        }
        scheduleMemPersist();
        if (WB.Trash && snapshot) {
          WB.Trash.push({
            modId: 'wb_memory',
            modLabel: '记忆大脑',
            category: 'memory_rule',
            title: `删除自动记忆规则：${snapshot.fromRaw || ruleKey}`,
            summary: `${snapshot.fromRaw || ''} → ${snapshot.toVal || ''}（原累计 ${snapshot.count || 0} 次）`,
            count: 1,
            restoreAction: 'memory_rule',
            payload: { ruleKey, rule: snapshot }
          });
        }
        return true;
      }
      return false;
    },

    promoteCandidate(candKey, toVal) {
      const c = _memState.candidates && _memState.candidates[candKey];
      if (!c) return false;
      const target = cleanMemVal(toVal);
      if (!target) return false;
      const v = (c.variants && c.variants[target]) || { count: 1 };
      c.ignored = false;
      _memState.rules[candKey] = {
        field: c.field,
        fromRaw: c.fromRaw,
        normFrom: c.normFrom,
        toVal: target,
        count: Number(v.count) || 1,
        enabled: true,
        source: 'manual',
        createdAt: Date.now(),
        lastHitAt: 0,
        hitCount: 0
      };
      scheduleMemPersist();
      return true;
    },

    ignoreCandidate(candKey) {
      const c = _memState.candidates && _memState.candidates[candKey];
      if (!c) return false;
      c.ignored = true;
      if (_memState.rules && _memState.rules[candKey]) delete _memState.rules[candKey];
      scheduleMemPersist();
      return true;
    },

    deleteCandidate(candKey) {
      if (_memState.candidates && _memState.candidates[candKey]) {
        delete _memState.candidates[candKey];
        scheduleMemPersist();
        return true;
      }
      return false;
    },

    clearUsageStats() {
      _memState.usageStats = makeEmptyMemoryState().usageStats;
      scheduleMemPersist();
    }
  };

  function deepCloneSafe(obj) {
    try { return JSON.parse(JSON.stringify(obj)); } catch (_) { return obj; }
  }

  // =========================================================================
  // 8. 全站垃圾桶引擎 WB.Trash（云端 D1 + 本地镜像 · 自动保留 30 天 · 双模式恢复）
  //    解决 Ctrl+Z 跨刷新/跨页签/较旧记录无法恢复的痛点：
  //    - 🤫 静默恢复：原位写回并同步云端，不打断当前工作
  //    - 🎯 恢复并跳回：写回原位 + 自动切回原模块/子页签 + 滚动绿框高亮定位
  // =========================================================================
  const TRASH_D1_KEY = 'wb_trash_bin_v1';
  const TRASH_LS_KEY = 'wb_trash_bin_v1_cache';
  const TRASH_RETENTION_DAYS = 30;
  const TRASH_RETENTION_MS = TRASH_RETENTION_DAYS * 24 * 60 * 60 * 1000;
  const TRASH_MAX_ITEMS = 300;
  const TRASH_LS_MAX_CHARS = 2800000;

  let _trashItems = [];
  let _trashHydrated = false;
  let _trashHydrating = null;
  let _trashSaveTimer = null;
  const _trashRestorers = new Map();
  const _trashListeners = new Set();

  function loadTrashLocal() {
    try {
      const raw = localStorage.getItem(TRASH_LS_KEY);
      if (!raw) return [];
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed && parsed.items) ? parsed.items : (Array.isArray(parsed) ? parsed : []);
    } catch (_) { return []; }
  }

  function saveTrashLocal() {
    try {
      let toSave = _trashItems;
      let serialized = JSON.stringify({ version: 1, updatedAt: Date.now(), items: toSave });
      if (serialized.length > TRASH_LS_MAX_CHARS) {
        // 本地缓存空间有限时，仅裁剪本地最旧大条目的 payload（完整数据仍全量保存在 D1）
        const slim = toSave.map((it, idx) => {
          if (idx < 30) return it;
          const sz = JSON.stringify(it.payload || '').length;
          if (sz > 60000) return { ...it, _payloadInCloudOnly: true, payload: null };
          return it;
        });
        serialized = JSON.stringify({ version: 1, updatedAt: Date.now(), items: slim });
      }
      localStorage.setItem(TRASH_LS_KEY, serialized);
    } catch (_) {}
  }

  function purgeTrashExpired(nowMs = Date.now()) {
    const cutoff = nowMs - TRASH_RETENTION_MS;
    const before = _trashItems.length;
    _trashItems = _trashItems.filter(it => {
      if (!it || !it.id) return false;
      const delAt = Number(it.deletedAt) || 0;
      const expAt = Number(it.expiresAt) || (delAt + TRASH_RETENTION_MS);
      return delAt >= cutoff && expAt > nowMs;
    });
    if (_trashItems.length > TRASH_MAX_ITEMS) {
      _trashItems = _trashItems.slice(0, TRASH_MAX_ITEMS);
    }
    return before - _trashItems.length;
  }

  function notifyTrashChanged() {
    const cnt = _trashItems.length;
    _trashListeners.forEach(fn => {
      try { fn(cnt, _trashItems); } catch (_) {}
    });
    try {
      if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function' && typeof CustomEvent === 'function') {
        window.dispatchEvent(new CustomEvent('wb:trash-changed', { detail: { count: cnt } }));
      }
    } catch (_) {}
  }

  async function flushTrashToCloud() {
    clearTimeout(_trashSaveTimer);
    _trashSaveTimer = null;
    purgeTrashExpired();
    saveTrashLocal();
    try {
      await WB.Store.save(TRASH_D1_KEY, { version: 1, updatedAt: Date.now(), items: _trashItems });
    } catch (_) {}
  }

  function scheduleTrashPersist() {
    saveTrashLocal();
    clearTimeout(_trashSaveTimer);
    _trashSaveTimer = setTimeout(() => { flushTrashToCloud(); }, 1000);
  }

  _trashItems = loadTrashLocal();
  purgeTrashExpired();

  WB.Trash = {
    RETENTION_DAYS: TRASH_RETENTION_DAYS,
    RETENTION_MS: TRASH_RETENTION_MS,
    D1_KEY: TRASH_D1_KEY,

    async hydrate(force = false) {
      if (_trashHydrated && !force) return _trashItems;
      if (_trashHydrating && !force) return _trashHydrating;
      _trashHydrating = (async () => {
        try {
          const remote = await WB.Store.load(TRASH_D1_KEY);
          const remoteItems = Array.isArray(remote && remote.items) ? remote.items : [];
          const byId = new Map();
          for (const it of remoteItems) {
            if (it && it.id) byId.set(it.id, it);
          }
          for (const it of _trashItems) {
            if (!it || !it.id) continue;
            const exist = byId.get(it.id);
            if (!exist || (exist._payloadInCloudOnly && !it._payloadInCloudOnly)) {
              byId.set(it.id, it);
            }
          }
          _trashItems = Array.from(byId.values()).sort((a, b) => (Number(b.deletedAt) || 0) - (Number(a.deletedAt) || 0));
          const pruned = purgeTrashExpired();
          saveTrashLocal();
          if (pruned > 0) scheduleTrashPersist();
          _trashHydrated = true;
          notifyTrashChanged();
        } catch (_) {}
        _trashHydrating = null;
        return _trashItems;
      })();
      return _trashHydrating;
    },

    push(entry) {
      if (!entry || typeof entry !== 'object') return null;
      const now = Number(entry.deletedAt) || Date.now();
      purgeTrashExpired();
      const item = {
        id: entry.id || `tr_${now}_${Math.random().toString(36).slice(2, 7)}`,
        modId: String(entry.modId || 'unknown').trim(),
        modLabel: String(entry.modLabel || entry.modId || '工作台').trim(),
        company: String(entry.company || '').trim(),
        category: String(entry.category || 'record').trim(),
        title: String(entry.title || '删除记录').trim().slice(0, 140),
        summary: String(entry.summary || '').trim().slice(0, 260),
        count: Math.max(1, Number(entry.count) || 1),
        deletedAt: now,
        expiresAt: now + TRASH_RETENTION_MS,
        restoreAction: String(entry.restoreAction || 'default').trim(),
        locateHint: entry.locateHint ? deepCloneSafe(entry.locateHint) : null,
        payload: deepCloneSafe(entry.payload)
      };
      _trashItems.unshift(item);
      if (_trashItems.length > TRASH_MAX_ITEMS) {
        _trashItems = _trashItems.slice(0, TRASH_MAX_ITEMS);
      }
      scheduleTrashPersist();
      notifyTrashChanged();
      return item;
    },

    list(opts = {}) {
      const pruned = purgeTrashExpired();
      if (pruned > 0) {
        scheduleTrashPersist();
        notifyTrashChanged();
      }
      let out = _trashItems.slice();
      if (opts.modId && opts.modId !== 'ALL') {
        out = out.filter(it => it.modId === opts.modId);
      }
      if (opts.q) {
        const kw = String(opts.q).trim().toLowerCase();
        if (kw) {
          out = out.filter(it => {
            const hay = `${it.modLabel} ${it.company} ${it.title} ${it.summary} ${it.category}`.toLowerCase();
            return hay.includes(kw);
          });
        }
      }
      return out;
    },

    getById(id) {
      purgeTrashExpired();
      return _trashItems.find(it => it.id === id) || null;
    },

    count() {
      const pruned = purgeTrashExpired();
      if (pruned > 0) notifyTrashChanged();
      return _trashItems.length;
    },

    purgeExpired(nowMs = Date.now()) {
      const n = purgeTrashExpired(nowMs);
      if (n > 0) {
        scheduleTrashPersist();
        notifyTrashChanged();
      }
      return n;
    },

    onChange(fn) {
      if (typeof fn === 'function') _trashListeners.add(fn);
      return () => _trashListeners.delete(fn);
    },

    registerRestorer(modId, fn) {
      if (modId && typeof fn === 'function') _trashRestorers.set(modId, fn);
    },

    hasRestorer(modId) {
      return _trashRestorers.has(modId);
    },

    async restore(id, opts = {}) {
      const jump = !!(opts && opts.jump);
      let item = _trashItems.find(it => it.id === id);
      if (!item || item._payloadInCloudOnly) {
        await WB.Trash.hydrate(true);
        item = _trashItems.find(it => it.id === id);
      }
      if (!item) return { ok: false, msg: '该记录不存在或已超过 30 天被自动清理' };

      if (jump && item.modId && item.modId !== 'wb_memory' && item.modId !== 'wb_mobile_inbox') {
        if (typeof window.wbSwitchTabWithFiles === 'function') {
          window.wbSwitchTabWithFiles(item.modId);
        } else if (typeof document !== 'undefined') {
          const nav = document.querySelector(`[data-mod="${item.modId}"]`);
          if (nav) nav.click();
        }
      }

      let restorer = _trashRestorers.get(item.modId);
      if (!restorer && jump) {
        const deadline = Date.now() + 4500;
        while (!restorer && Date.now() < deadline) {
          await new Promise(r => setTimeout(r, 80));
          restorer = _trashRestorers.get(item.modId);
        }
      }
      if (!restorer) {
        return { ok: false, msg: `模块 ${item.modLabel} 暂未注册恢复器` };
      }

      const res = await restorer(deepCloneSafe(item), { jump });
      if (!res || res.ok === false) {
        return { ok: false, msg: (res && res.msg) || '恢复失败' };
      }
      _trashItems = _trashItems.filter(it => it.id !== id);
      await flushTrashToCloud();
      notifyTrashChanged();
      return { ok: true, msg: res.msg || `已恢复：${item.title}`, item };
    },

    async restoreMany(ids, opts = {}) {
      const list = Array.isArray(ids) ? ids.slice() : [];
      let okCount = 0;
      let failCount = 0;
      for (const id of list) {
        const r = await WB.Trash.restore(id, { jump: false, ...(opts || {}) });
        if (r && r.ok) okCount++;
        else failCount++;
      }
      return { okCount, failCount };
    },

    async remove(id) {
      const before = _trashItems.length;
      _trashItems = _trashItems.filter(it => it.id !== id);
      if (_trashItems.length !== before) {
        await flushTrashToCloud();
        notifyTrashChanged();
        return true;
      }
      return false;
    },

    async clearAll() {
      _trashItems = [];
      await flushTrashToCloud();
      notifyTrashChanged();
    },

    flush: flushTrashToCloud
  };

  // 内置记忆规则恢复器（支持静默恢复与恢复并跳回记忆大脑面板）
  WB.Trash.registerRestorer('wb_memory', async (item, { jump }) => {
    const p = item && item.payload;
    if (!p || !p.ruleKey || !p.rule) return { ok: false, msg: '记忆规则数据不完整' };
    _memState.rules[p.ruleKey] = { ...p.rule, enabled: true };
    if (_memState.candidates && _memState.candidates[p.ruleKey]) {
      _memState.candidates[p.ruleKey].ignored = false;
    }
    scheduleMemPersist();
    if (jump && window.WBPower && typeof window.WBPower.openMemoryBrainModal === 'function') {
      setTimeout(() => window.WBPower.openMemoryBrainModal(), 60);
    }
    return { ok: true, msg: `已恢复记忆规则：${p.rule.fromRaw} → ${p.rule.toVal}` };
  });
  try {
    if (typeof document !== 'undefined' && typeof Utils !== 'undefined' && typeof Utils.installGlobalPanEngine === 'function') {
      Utils.installGlobalPanEngine();
    }
  } catch {}
})(window);
