import { resolveActiveSession, getPlatformConfig, jsonResp } from '../../_auth_lib.js';

export async function onRequestGet(context) {
  const session = await resolveActiveSession(context.request, context.env);
  if (!session) return jsonResp({ ok: false, error: '未登录' }, 401);
  const platform = await getPlatformConfig(context.env);
  return jsonResp({ ok: true, user: session, platform });
}
