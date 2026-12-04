// Shared server-side auth, crypto, and KV helpers for Cloudflare Pages Functions.
// Uses Web Crypto API only (zero npm dependencies).

export const SESSION_COOKIE = 'wb_sess';
export const SESSION_TTL_SEC = 60 * 60 * 24 * 7; // 7 days

const enc = new TextEncoder();

function toBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(str) {
  const pad = '='.repeat((4 - (str.length % 4)) % 4);
  const b64 = (str + pad).replace(/-/g, '+').replace(/_/g, '/');
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export function getSessionSecret(env) {
  return String(env.SESSION_SECRET || env.ADMIN_PASS || 'wb-change-me-secret-2026');
}

export async function sha256Hex(text) {
  const buf = await crypto.subtle.digest('SHA-256', enc.encode(String(text)));
  return Array.from(new Uint8Array(buf)).map(b => b.toString(16).padStart(2, '0')).join('');
}

export async function hashPassword(password, salt) {
  const s = salt || crypto.randomUUID().replace(/-/g, '').slice(0, 16);
  const hash = await sha256Hex(`wb_pwd_v1::${s}::${password}`);
  return `${s}$${hash}`;
}

export async function verifyPassword(password, stored) {
  if (!stored || !stored.includes('$')) return false;
  const [salt, expected] = stored.split('$');
  const actual = await sha256Hex(`wb_pwd_v1::${salt}::${password}`);
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}

async function signHmac(dataStr, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    enc.encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await crypto.subtle.sign('HMAC', key, enc.encode(dataStr));
  return toBase64Url(new Uint8Array(sig));
}

export async function createSessionToken(payload, env) {
  const body = {
    ...payload,
    exp: Math.floor(Date.now() / 1000) + SESSION_TTL_SEC
  };
  const b64 = toBase64Url(enc.encode(JSON.stringify(body)));
  const sig = await signHmac(b64, getSessionSecret(env));
  return `${b64}.${sig}`;
}

export async function verifySessionToken(token, env) {
  if (!token || !token.includes('.')) return null;
  const [b64, sig] = token.split('.');
  if (!b64 || !sig) return null;
  const expected = await signHmac(b64, getSessionSecret(env));
  if (sig.length !== expected.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ expected.charCodeAt(i);
  if (diff !== 0) return null;
  try {
    const obj = JSON.parse(new TextDecoder().decode(fromBase64Url(b64)));
    if (!obj || !obj.u || !obj.exp || obj.exp < Math.floor(Date.now() / 1000)) return null;
    return obj;
  } catch {
    return null;
  }
}

export function parseCookies(request) {
  const raw = request.headers.get('Cookie') || '';
  const map = {};
  raw.split(';').forEach(part => {
    const idx = part.indexOf('=');
    if (idx < 0) return;
    const k = part.slice(0, idx).trim();
    const v = part.slice(idx + 1).trim();
    if (k) map[k] = decodeURIComponent(v);
  });
  return map;
}

export function makeSessionCookieHeader(token, request, clear = false) {
  const isHttps = new URL(request.url).protocol === 'https:';
  const parts = [
    `${SESSION_COOKIE}=${clear ? '' : encodeURIComponent(token)}`,
    'Path=/',
    'HttpOnly',
    'SameSite=Lax',
    clear ? 'Max-Age=0' : `Max-Age=${SESSION_TTL_SEC}`
  ];
  if (isHttps) parts.push('Secure');
  return parts.join('; ');
}

export function jsonResp(data, status = 200, extraHeaders = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      ...extraHeaders
    }
  });
}

// KV helpers (gracefully fall back if AUTH_KV is not yet bound)
export async function getPlatformConfig(env) {
  if (!env.AUTH_KV) return { enabled: true, notice: '系统维护中，暂不开放，请联系管理员。', updatedAt: '' };
  try {
    const raw = await env.AUTH_KV.get('platform_cfg', 'json');
    if (raw && typeof raw === 'object') {
      return {
        enabled: raw.enabled !== false,
        notice: String(raw.notice || '系统已暂停服务，请联系管理员。'),
        updatedAt: String(raw.updatedAt || '')
      };
    }
  } catch {}
  return { enabled: true, notice: '系统维护中，暂不开放，请联系管理员。', updatedAt: '' };
}

export async function savePlatformConfig(env, cfg) {
  if (!env.AUTH_KV) throw new Error('尚未在 Cloudflare Pages 绑定 AUTH_KV 命名空间');
  const next = {
    enabled: cfg.enabled !== false,
    notice: String(cfg.notice || '系统已暂停服务，请联系管理员。').slice(0, 200),
    updatedAt: new Date().toISOString()
  };
  await env.AUTH_KV.put('platform_cfg', JSON.stringify(next));
  return next;
}

export async function getUsersMap(env) {
  if (!env.AUTH_KV) return {};
  try {
    const raw = await env.AUTH_KV.get('users_map', 'json');
    if (raw && typeof raw === 'object') return raw;
  } catch {}
  return {};
}

export async function saveUsersMap(env, users) {
  if (!env.AUTH_KV) throw new Error('尚未在 Cloudflare Pages 绑定 AUTH_KV 命名空间');
  await env.AUTH_KV.put('users_map', JSON.stringify(users));
}

export async function appendLoginLog(env, entry) {
  if (!env.AUTH_KV) return;
  try {
    const prev = (await env.AUTH_KV.get('login_logs', 'json')) || [];
    const list = Array.isArray(prev) ? prev : [];
    list.unshift(entry);
    await env.AUTH_KV.put('login_logs', JSON.stringify(list.slice(0, 80)));
  } catch {}
}

export async function getLoginLogs(env) {
  if (!env.AUTH_KV) return [];
  try {
    const raw = await env.AUTH_KV.get('login_logs', 'json');
    return Array.isArray(raw) ? raw : [];
  } catch {
    return [];
  }
}

export async function resolveActiveSession(request, env) {
  const cookies = parseCookies(request);
  const token = cookies[SESSION_COOKIE];
  const payload = await verifySessionToken(token, env);
  if (!payload) return null;

  const adminUser = String(env.ADMIN_USER || 'admin').trim();
  if (payload.r === 'admin' && payload.u === adminUser) {
    return {
      username: adminUser,
      displayName: '管理员',
      role: 'admin',
      allowedMods: ['*']
    };
  }

  const users = await getUsersMap(env);
  const rec = users[payload.u];
  if (!rec || rec.disabled) return null;
  if (Number(rec.ver || 1) !== Number(payload.v || 1)) return null;

  return {
    username: payload.u,
    displayName: rec.displayName || payload.u,
    role: 'user',
    allowedMods: Array.isArray(rec.allowedMods) && rec.allowedMods.length ? rec.allowedMods : ['*']
  };
}
