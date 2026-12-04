import { savePlatformConfig, jsonResp } from '../../_auth_lib.js';

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ ok: false, error: '请求格式错误' }, 400);
  }
  try {
    const next = await savePlatformConfig(env, {
      enabled: body.enabled !== false,
      notice: body.notice
    });
    return jsonResp({ ok: true, platform: next });
  } catch (err) {
    return jsonResp({ ok: false, error: err.message }, 500);
  }
}
