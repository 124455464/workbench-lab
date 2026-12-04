import { getPlatformConfig, getUsersMap, getLoginLogs, jsonResp } from '../../_auth_lib.js';

export async function onRequestGet(context) {
  const { env } = context;
  const platform = await getPlatformConfig(env);
  const usersMap = await getUsersMap(env);
  const logs = await getLoginLogs(env);

  const users = Object.entries(usersMap).map(([username, u]) => ({
    username,
    displayName: u.displayName || username,
    disabled: !!u.disabled,
    allowedMods: Array.isArray(u.allowedMods) && u.allowedMods.length ? u.allowedMods : ['*'],
    createdAt: u.createdAt || '',
    updatedAt: u.updatedAt || ''
  })).sort((a, b) => a.username.localeCompare(b.username));

  return jsonResp({
    ok: true,
    kvBound: !!env.AUTH_KV,
    adminUser: String(env.ADMIN_USER || 'admin'),
    platform,
    users,
    logs
  });
}
