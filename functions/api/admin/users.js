import { getUsersMap, saveUsersMap, hashPassword, jsonResp } from '../../_auth_lib.js';

export async function onRequestPost(context) {
  const { request, env } = context;
  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ ok: false, error: '请求格式错误' }, 400);
  }

  const action = String(body.action || '');
  const username = String(body.username || '').trim();
  const adminUser = String(env.ADMIN_USER || 'admin').trim();

  if (!username) return jsonResp({ ok: false, error: '请填写账号名' }, 400);
  if (username === adminUser) return jsonResp({ ok: false, error: '不能修改超级管理员账号' }, 400);

  try {
    const users = await getUsersMap(env);
    const nowStr = new Date().toISOString();

    if (action === 'create') {
      if (!/^[a-zA-Z0-9_.\u4e00-\u9fa5-]{2,24}$/.test(username)) {
        return jsonResp({ ok: false, error: '账号名需为 2~24 位字母、数字、中文或下划线' }, 400);
      }
      if (users[username]) return jsonResp({ ok: false, error: '该账号已存在' }, 409);
      const password = String(body.password || '');
      if (password.length < 4) return jsonResp({ ok: false, error: '密码至少 4 位' }, 400);
      const allowedMods = Array.isArray(body.allowedMods) && body.allowedMods.length ? body.allowedMods : ['*'];
      users[username] = {
        displayName: String(body.displayName || username).trim().slice(0, 30),
        passwordHash: await hashPassword(password),
        disabled: false,
        allowedMods,
        ver: 1,
        createdAt: nowStr,
        updatedAt: nowStr
      };
      await saveUsersMap(env, users);
      return jsonResp({ ok: true });
    }

    if (!users[username]) return jsonResp({ ok: false, error: '账号不存在' }, 404);

    if (action === 'toggle') {
      users[username].disabled = !users[username].disabled;
      users[username].ver = Number(users[username].ver || 1) + 1; // 立即踢下线
      users[username].updatedAt = nowStr;
      await saveUsersMap(env, users);
      return jsonResp({ ok: true, disabled: users[username].disabled });
    }

    if (action === 'update') {
      if (body.displayName !== undefined) {
        users[username].displayName = String(body.displayName || username).trim().slice(0, 30);
      }
      if (Array.isArray(body.allowedMods) && body.allowedMods.length) {
        users[username].allowedMods = body.allowedMods;
      }
      if (body.password && String(body.password).length >= 4) {
        users[username].passwordHash = await hashPassword(String(body.password));
        users[username].ver = Number(users[username].ver || 1) + 1; // 改密后旧会话立即失效
      }
      users[username].updatedAt = nowStr;
      await saveUsersMap(env, users);
      return jsonResp({ ok: true });
    }

    if (action === 'delete') {
      delete users[username];
      await saveUsersMap(env, users);
      return jsonResp({ ok: true });
    }

    return jsonResp({ ok: false, error: '未知操作' }, 400);
  } catch (err) {
    return jsonResp({ ok: false, error: err.message }, 500);
  }
}
