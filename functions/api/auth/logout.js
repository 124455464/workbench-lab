import { makeSessionCookieHeader, jsonResp } from '../../_auth_lib.js';

export async function onRequestPost(context) {
  return jsonResp(
    { ok: true },
    200,
    { 'Set-Cookie': makeSessionCookieHeader('', context.request, true) }
  );
}
