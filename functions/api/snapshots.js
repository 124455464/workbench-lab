import { resolveActiveSession, jsonResp } from '../_auth_lib.js';
import {
  isValidModKey,
  canAccessModKey,
  listSnapshots,
  createModSnapshot,
  createAllSnapshots,
  restoreModSnapshot,
  deleteSnapshot,
  listModMeta,
  readModData
} from './data/_d1_lib.js';

export async function onRequestGet({ request, env }) {
  const session = await resolveActiveSession(request, env);
  if (!session) return jsonResp({ ok: false, error: '未登录' }, 401);
  if (!env.DB) return jsonResp({ ok: false, error: '未绑定 D1 数据库 (DB)' }, 503);

  const u = new URL(request.url);
  const modKey = String(u.searchParams.get('modKey') || '').trim();
  try {
    const [snaps, mods] = await Promise.all([
      listSnapshots(env.DB, session, modKey || ''),
      listModMeta(env.DB, session)
    ]);
    const totalSnapBytes = snaps.reduce((s, x) => s + (Number(x.byte_size) || 0), 0);
    return jsonResp({ ok: true, snapshots: snaps, totalSnapBytes, mods });
  } catch (err) {
    return jsonResp({ ok: false, error: err && err.message ? err.message : '读取快照失败' }, 500);
  }
}

export async function onRequestPost({ request, env }) {
  const session = await resolveActiveSession(request, env);
  if (!session) return jsonResp({ ok: false, error: '未登录' }, 401);
  if (!env.DB) return jsonResp({ ok: false, error: '未绑定 D1 数据库 (DB)' }, 503);

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ ok: false, error: '无效请求体' }, 400);
  }

  const action = String(body?.action || '').trim();
  try {
    if (action === 'create') {
      const modKey = String(body?.modKey || '*').trim();
      if (modKey === '*') {
        const created = await createAllSnapshots(env.DB, session, 'manual');
        return jsonResp({ ok: true, createdCount: created.length, created });
      }
      if (!isValidModKey(modKey) || !canAccessModKey(session, modKey)) {
        return jsonResp({ ok: false, error: '无权快照该模块' }, 403);
      }
      const snap = await createModSnapshot(env.DB, modKey, session.username, 'manual');
      return jsonResp({ ok: true, snapshot: snap });
    }

    if (action === 'restore') {
      const snapId = String(body?.snapId || '').trim();
      if (!snapId) return jsonResp({ ok: false, error: '缺少 snapId' }, 400);
      const res = await restoreModSnapshot(env.DB, snapId, session);
      if (!res.ok) return jsonResp(res, res.status || 400);
      return jsonResp(res);
    }

    if (action === 'export_all') {
      const mods = await listModMeta(env.DB, session);
      const bundle = {};
      for (const m of mods) {
        if (m.mod_key === 'wb_mobile_inbox_v1') continue;
        const r = await readModData(env.DB, m.mod_key);
        if (r && r.exists) {
          bundle[m.mod_key] = { updatedAt: r.updatedAt, updatedBy: r.updatedBy, data: r.data };
        }
      }
      return jsonResp({
        ok: true,
        exportedAt: new Date().toISOString(),
        exportedBy: session.username || '',
        keyCount: Object.keys(bundle).length,
        bundle
      });
    }

    return jsonResp({ ok: false, error: '未知操作类型' }, 400);
  } catch (err) {
    return jsonResp({ ok: false, error: err && err.message ? err.message : '快照操作失败' }, 500);
  }
}

export async function onRequestDelete({ request, env }) {
  const session = await resolveActiveSession(request, env);
  if (!session) return jsonResp({ ok: false, error: '未登录' }, 401);
  if (!env.DB) return jsonResp({ ok: false, error: '未绑定 D1 数据库 (DB)' }, 503);

  const u = new URL(request.url);
  const snapId = String(u.searchParams.get('id') || '').trim();
  if (!snapId) return jsonResp({ ok: false, error: '缺少快照 ID' }, 400);
  try {
    const res = await deleteSnapshot(env.DB, snapId, session);
    return jsonResp(res);
  } catch (err) {
    return jsonResp({ ok: false, error: err && err.message ? err.message : '删除快照失败' }, 500);
  }
}
