import { resolveActiveSession, jsonResp } from '../../_auth_lib.js';
import {
  isValidModKey,
  canAccessModKey,
  readModData,
  writeModData,
  deleteModData
} from './_d1_lib.js';

export async function onRequestGet({ request, env, params }) {
  const session = await resolveActiveSession(request, env);
  if (!session) return jsonResp({ ok: false, error: '未登录' }, 401);
  if (!env.DB) return jsonResp({ ok: false, error: '未绑定 D1 数据库 (DB)' }, 503);

  const key = String((params && params.key) || '').trim();
  if (!isValidModKey(key)) return jsonResp({ ok: false, error: '非法模块标识' }, 400);
  if (!canAccessModKey(session, key)) return jsonResp({ ok: false, error: '无权访问该模块数据' }, 403);

  try {
    const result = await readModData(env.DB, key);
    return jsonResp({ ok: true, key, ...result });
  } catch (err) {
    return jsonResp({ ok: false, error: err && err.message ? err.message : 'D1 读取失败' }, 500);
  }
}

async function handleWrite({ request, env, params }) {
  const session = await resolveActiveSession(request, env);
  if (!session) return jsonResp({ ok: false, error: '未登录' }, 401);
  if (!env.DB) return jsonResp({ ok: false, error: '未绑定 D1 数据库 (DB)' }, 503);

  const key = String((params && params.key) || '').trim();
  if (!isValidModKey(key)) return jsonResp({ ok: false, error: '非法模块标识' }, 400);
  if (!canAccessModKey(session, key)) return jsonResp({ ok: false, error: '无权写入该模块数据' }, 403);

  let rawText = '';
  try {
    const enc = String(request.headers.get('X-WB-Encoding') || request.headers.get('Content-Encoding') || '').toLowerCase();
    if (enc.includes('gzip') && typeof DecompressionStream !== 'undefined' && request.body) {
      const decompressed = request.body.pipeThrough(new DecompressionStream('gzip'));
      rawText = await new Response(decompressed).text();
    } else {
      rawText = await request.text();
    }
    if (!rawText) return jsonResp({ ok: false, error: '请求体为空' }, 400);
    // Validate JSON format before storing
    JSON.parse(rawText);
  } catch {
    return jsonResp({ ok: false, error: '无效的 JSON 数据' }, 400);
  }

  const baseUpdatedAt = Number(request.headers.get('X-Base-Updated-At') || 0) || 0;
  try {
    const res = await writeModData(env.DB, key, rawText, session.username, { baseUpdatedAt });
    if (res && res.conflict) {
      return jsonResp(res, 409);
    }
    return jsonResp(res);
  } catch (err) {
    return jsonResp({ ok: false, error: err && err.message ? err.message : 'D1 写入失败' }, 500);
  }
}

export async function onRequestPut(ctx) {
  return handleWrite(ctx);
}

export async function onRequestPost(ctx) {
  return handleWrite(ctx);
}

export async function onRequestDelete({ request, env, params }) {
  const session = await resolveActiveSession(request, env);
  if (!session) return jsonResp({ ok: false, error: '未登录' }, 401);
  if (session.role !== 'admin') return jsonResp({ ok: false, error: '仅管理员可删除云端模块数据' }, 403);
  if (!env.DB) return jsonResp({ ok: false, error: '未绑定 D1 数据库 (DB)' }, 503);

  const key = String((params && params.key) || '').trim();
  if (!isValidModKey(key)) return jsonResp({ ok: false, error: '非法模块标识' }, 400);

  try {
    const res = await deleteModData(env.DB, key);
    return jsonResp(res);
  } catch (err) {
    return jsonResp({ ok: false, error: err && err.message ? err.message : 'D1 删除失败' }, 500);
  }
}
