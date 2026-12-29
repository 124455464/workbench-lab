import { resolveActiveSession, jsonResp } from '../_auth_lib.js';
import { readModData, writeModData } from './data/_d1_lib.js';

const INBOX_KEY = 'wb_mobile_inbox_v1';
const MAX_ITEMS = 50;
let MEMORY_INBOX = [];

async function loadInbox(env) {
  if (env && env.DB) {
    try {
      const res = await readModData(env.DB, INBOX_KEY);
      if (res && res.exists && Array.isArray(res.data?.items)) {
        return res.data.items;
      }
      return [];
    } catch {
      return MEMORY_INBOX.slice();
    }
  }
  return MEMORY_INBOX.slice();
}

async function saveInbox(env, items, user = '') {
  const trimmed = (Array.isArray(items) ? items : []).slice(0, MAX_ITEMS);
  MEMORY_INBOX = trimmed;
  if (env && env.DB) {
    await writeModData(env.DB, INBOX_KEY, { items: trimmed }, user || 'mobile', { skipSnapshot: true });
  }
}

export async function onRequestGet({ request, env }) {
  const session = await resolveActiveSession(request, env);
  if (!session) return jsonResp({ ok: false, error: '未登录' }, 401);

  const u = new URL(request.url);
  const countOnly = u.searchParams.get('countOnly') === '1';
  const items = await loadInbox(env);
  if (countOnly) {
    const latestTs = items.length ? (Number(items[0].ts) || 0) : 0;
    return jsonResp({ ok: true, count: items.length, latestTs });
  }
  return jsonResp({ ok: true, count: items.length, items });
}

export async function onRequestPost({ request, env }) {
  const session = await resolveActiveSession(request, env);
  if (!session) return jsonResp({ ok: false, error: '未登录' }, 401);

  let body;
  try {
    body = await request.json();
  } catch {
    return jsonResp({ ok: false, error: '无效请求体' }, 400);
  }

  const aiResult = body?.aiResult;
  if (!aiResult || typeof aiResult !== 'object' || !aiResult.data) {
    return jsonResp({ ok: false, error: '缺少 AI 识别结果数据' }, 400);
  }

  const thumb = String(body?.thumbDataUrl || '');
  const safeThumb = (thumb.startsWith('data:image/') && thumb.length <= 65000) ? thumb : '';
  const ts = Date.now();
  const entry = {
    id: `mob_${ts}_${Math.random().toString(36).slice(2, 6)}`,
    ts,
    user: session.username || '',
    fileName: String(body?.fileName || '手机拍照.jpg').slice(0, 100),
    targetMod: String(body?.targetMod || aiResult?.data?.routing?.targetMod || 'mod_hjf_embed'),
    company: String(body?.company || aiResult?.data?.routing?.company || ''),
    summary: String(body?.summary || aiResult?.data?.routing?.summary || '').slice(0, 200),
    thumbDataUrl: safeThumb,
    aiResult: {
      ok: true,
      engine: aiResult.engine || 'gemini-vision',
      providerLabel: aiResult.providerLabel || '',
      model: aiResult.model || '',
      tier: aiResult.tier || 'primary',
      fallbackUsed: !!aiResult.fallbackUsed,
      elapsedMs: Number(aiResult.elapsedMs) || 0,
      primaryErrors: Array.isArray(aiResult.primaryErrors) ? aiResult.primaryErrors.slice(0, 3) : [],
      data: aiResult.data
    }
  };

  const items = await loadInbox(env);
  items.unshift(entry);
  await saveInbox(env, items, session.username);
  return jsonResp({ ok: true, id: entry.id, count: Math.min(items.length, MAX_ITEMS), entry });
}

export async function onRequestDelete({ request, env }) {
  const session = await resolveActiveSession(request, env);
  if (!session) return jsonResp({ ok: false, error: '未登录' }, 401);

  const u = new URL(request.url);
  const id = String(u.searchParams.get('id') || '').trim();
  const items = await loadInbox(env);
  const next = id ? items.filter(it => it && it.id !== id) : [];
  await saveInbox(env, next, session.username);
  return jsonResp({ ok: true, count: next.length });
}
