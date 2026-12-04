import {
  createSessionToken,
  makeSessionCookieHeader,
  verifyPassword,
  getPlatformConfig,
  getUsersMap,
  appendLoginLog,
  jsonResp
} from '../../_auth_lib.js';

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ ok: false, error: '请求格式错误' }, 400);
  }

  const username = String(body.username || '').trim();
  const password = String(body.password || '');
  if (!username || !password) {
    return jsonResp({ ok: false, error: '请输入账号和密码' }, 400);
  }

  const adminUser = String(env.ADMIN_USER || 'admin').trim();
  const adminPass = String(env.ADMIN_PASS || '');
  if (!adminPass) {
    return jsonResp({ ok: false, error: '管理员密码尚未配置，请在 Cloudflare Pages 环境变量中设置 ADMIN_PASS' }, 500);
  }

  const ip = request.headers.get('CF-Connecting-IP') || '';
  const country = request.headers.get('CF-IPCountry') || '';
  const nowStr = new Date().toISOString();

  // 1) 管理员登录
  if (username === adminUser) {
    if (password !== adminPass) {
      return jsonResp({ ok: false, error: '账号或密码错误' }, 401);
    }
    const token = await createSessionToken({ u: adminUser, r: 'admin', v: 1 }, env);
    await appendLoginLog(env, { username: adminUser, role: 'admin', time: nowStr, ip, country });
    return jsonResp(
      { ok: true, user: { username: adminUser, displayName: '管理员', role: 'admin', allowedMods: ['*'] } },
      200,
      { 'Set-Cookie': makeSessionCookieHeader(token, request) }
    );
  }

  // 2) 检查平台总开关
  const platform = await getPlatformConfig(env);
  if (!platform.enabled) {
    return jsonResp({ ok: false, error: platform.notice || '平台已暂停服务，请联系管理员' }, 503);
  }

  // 3) 普通成员登录
  const users = await getUsersMap(env);
  const rec = users[username];
  if (!rec) {
    return jsonResp({ ok: false, error: '账号或密码错误' }, 401);
  }
  if (rec.disabled) {
    return jsonResp({ ok: false, error: '该账号已被停用，请联系管理员' }, 403);
  }
  const passOk = await verifyPassword(password, rec.passwordHash);
  if (!passOk) {
    return jsonResp({ ok: false, error: '账号或密码错误' }, 401);
  }

  const token = await createSessionToken({ u: username, r: 'user', v: Number(rec.ver || 1) }, env);
  await appendLoginLog(env, { username, role: 'user', time: nowStr, ip, country });
  return jsonResp(
    {
      ok: true,
      user: {
        username,
        displayName: rec.displayName || username,
        role: 'user',
        allowedMods: Array.isArray(rec.allowedMods) && rec.allowedMods.length ? rec.allowedMods : ['*']
      }
    },
    200,
    { 'Set-Cookie': makeSessionCookieHeader(token, request) }
  );
}
