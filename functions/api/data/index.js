import { resolveActiveSession, jsonResp } from '../../_auth_lib.js';
import { listModMeta } from './_d1_lib.js';

export async function onRequestGet({ request, env }) {
  const session = await resolveActiveSession(request, env);
  if (!session) return jsonResp({ ok: false, error: '未登录' }, 401);
  if (!env.DB) {
    return jsonResp({ ok: false, backend: 'd1', bound: false, error: '未绑定 D1 数据库 (DB)' }, 503);
  }
  try {
    const items = await listModMeta(env.DB, session);
    return jsonResp({
      ok: true,
      backend: 'd1',
      bound: true,
      user: session.username,
      items
    });
  } catch (err) {
    return jsonResp({ ok: false, backend: 'd1', bound: true, error: err && err.message ? err.message : 'D1 读取失败' }, 500);
  }
}
