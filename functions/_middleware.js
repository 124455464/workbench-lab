import {
  resolveActiveSession,
  getPlatformConfig,
  makeSessionCookieHeader,
  jsonResp
} from './_auth_lib.js';

const PUBLIC_PATHS = new Set([
  '/login.html',
  '/login',
  '/api/auth/login',
  '/api/auth/logout',
  '/favicon.ico'
]);

function renderPausedHtml(notice) {
  const safe = String(notice || '系统已暂停服务，请联系管理员。')
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
  return new Response(`<!DOCTYPE html>
<html lang="zh-CN">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>系统已暂停服务</title>
  <style>
    body { margin:0; min-height:100vh; display:flex; align-items:center; justify-content:center;
      background:#0f172a; color:#f8fafc; font-family:-apple-system,BlinkMacSystemFont,"Microsoft YaHei",sans-serif; padding:20px; }
    .card { max-width:420px; width:100%; background:#1e293b; border:1px solid #334155; border-radius:16px;
      padding:30px 26px; text-align:center; box-shadow:0 20px 50px rgba(0,0,0,.4); }
    h1 { margin:0 0 12px; font-size:20px; color:#fbbf24; }
    p { margin:0 0 20px; font-size:14px; color:#cbd5e1; line-height:1.6; }
    a { display:inline-block; padding:8px 18px; border-radius:8px; background:#2563eb; color:#fff;
      text-decoration:none; font-size:13px; font-weight:600; }
  </style>
</head>
<body>
  <div class="card">
    <h1>🛑 平台已暂停服务</h1>
    <p>${safe}</p>
    <a href="/login.html">管理员登录</a>
  </div>
</body>
</html>`, {
    status: 503,
    headers: {
      'Content-Type': 'text/html; charset=utf-8',
      'Cache-Control': 'no-store'
    }
  });
}

export async function onRequest(context) {
  const { request, env, next } = context;
  const url = new URL(request.url);
  const path = url.pathname;

  // 允许公开登录页、登录接口，以及纯开源第三方静态库（/vendor/tesseract/、/vendor/pdfjs/，防止 Web Worker 拿不到 Cookie 被 302 拦截）
  if (PUBLIC_PATHS.has(path) || path.startsWith('/vendor/tesseract/') || path.startsWith('/vendor/pdfjs/')) {
    const resp = await next();
    const h = new Headers(resp.headers);
    if (path.endsWith('.html') || path === '/login') {
      h.set('Cache-Control', 'no-store');
    } else if (path.startsWith('/vendor/')) {
      h.set('Cache-Control', 'public, max-age=31536000, immutable');
      h.set('Access-Control-Allow-Origin', '*');
    }
    return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: h });
  }

  const session = await resolveActiveSession(request, env);

  // 未登录：API 返回 401，页面与静态资源直接跳转登录页（不向未登录者下发任何工作台代码）
  if (!session) {
    if (path.startsWith('/api/')) {
      return jsonResp({ ok: false, error: '未登录或会话已失效' }, 401, {
        'Set-Cookie': makeSessionCookieHeader('', request, true)
      });
    }
    return new Response(null, {
      status: 302,
      headers: {
        Location: '/login.html',
        'Cache-Control': 'no-store',
        'Set-Cookie': makeSessionCookieHeader('', request, true)
      }
    });
  }

  // 检查平台总开关（管理员始终放行，以便进入后台恢复服务）
  const platform = await getPlatformConfig(env);
  if (!platform.enabled && session.role !== 'admin') {
    if (path.startsWith('/api/')) {
      return jsonResp({ ok: false, error: platform.notice || '平台已暂停服务' }, 503);
    }
    return renderPausedHtml(platform.notice);
  }

  // 管理员后台与管理接口仅限 admin
  if ((path === '/admin.html' || path === '/admin' || path.startsWith('/api/admin/')) && session.role !== 'admin') {
    if (path.startsWith('/api/')) {
      return jsonResp({ ok: false, error: '仅管理员可访问' }, 403);
    }
    return new Response(null, { status: 302, headers: { Location: '/' } });
  }

  // 按模块级权限拦截未授权访问
  if (session.role !== 'admin' && !session.allowedMods.includes('*')) {
    if (path === '/hjf_lab_embed.html' && !session.allowedMods.includes('mod_hjf_embed')) {
      return new Response('无权访问该模块', { status: 403 });
    }
    if (path === '/kps_lab_embed.html' && !session.allowedMods.includes('mod_kps_embed')) {
      return new Response('无权访问该模块', { status: 403 });
    }
    const mMod = path.match(/^\/modules\/(mod_[a-z0-9_]+)\.js$/i);
    if (mMod && !session.allowedMods.includes(mMod[1])) {
      return new Response('/* unauthorized module */', {
        status: 200,
        headers: { 'Content-Type': 'application/javascript; charset=utf-8', 'Cache-Control': 'no-store' }
      });
    }
  }

  const resp = await next();
  const h = new Headers(resp.headers);
  // HTML 禁用长缓存，彻底避免改代码后读旧缓存
  if (path === '/' || path.endsWith('.html')) {
    h.set('Cache-Control', 'no-store');
  }
  return new Response(resp.body, { status: resp.status, statusText: resp.statusText, headers: h });
}
