// Shared Cloudflare D1 chunked key-value storage helpers for workbench-lab.
// Supports arbitrarily large JSON payloads by splitting into 400KB chunks
// (avoiding SQLite/D1 1MB per-row limits) with atomic batch writes.

const CHUNK_SIZE = 400000;
let schemaReady = false;

export async function ensureDataSchema(db) {
  if (schemaReady) return;
  await db.batch([
    db.prepare(`
      CREATE TABLE IF NOT EXISTS wb_store (
        mod_key TEXT PRIMARY KEY,
        chunk_count INTEGER NOT NULL DEFAULT 1,
        byte_size INTEGER NOT NULL DEFAULT 0,
        updated_at INTEGER NOT NULL,
        updated_by TEXT NOT NULL DEFAULT ''
      )
    `),
    db.prepare(`
      CREATE TABLE IF NOT EXISTS wb_chunks (
        mod_key TEXT NOT NULL,
        chunk_idx INTEGER NOT NULL,
        chunk_data TEXT NOT NULL,
        PRIMARY KEY (mod_key, chunk_idx)
      )
    `)
  ]);
  schemaReady = true;
}

export function isValidModKey(key) {
  return typeof key === 'string' && /^[a-z0-9_]{2,64}$/i.test(key);
}

export function canAccessModKey(session, modKey) {
  if (!session) return false;
  if (session.role === 'admin') return true;
  const allowed = Array.isArray(session.allowedMods) ? session.allowedMods : [];
  if (allowed.includes('*')) return true;
  if (modKey === 'hjf_ledger_db' || modKey.startsWith('hjf_')) {
    return allowed.includes('mod_hjf_embed');
  }
  if (modKey === 'kps_14col_dedup_v1' || modKey === 'ost_17col_dedup_v1' || modKey === 'offbook_12col_v1') {
    return allowed.includes('mod_16col_yellow') || allowed.includes('mod_kps_embed');
  }
  if (modKey === 'kps_yellow_slip_db') {
    return allowed.includes('mod_yellow_slip') || allowed.includes('mod_kps_embed');
  }
  if (modKey === 'kps_photo_check_db') {
    return allowed.includes('mod_photo_check') || allowed.includes('mod_kps_embed');
  }
  if (
    modKey === 'kps_ledger_db' ||
    modKey === 'kps_today_summary' ||
    modKey === 'kps_pr_pending' ||
    modKey.startsWith('kps_')
  ) {
    return allowed.includes('mod_kps_embed');
  }
  if (modKey === 'ost_vnext_16col_dedup_v1') {
    return allowed.includes('mod_16col_yellow') || allowed.includes('mod_ost_embed') || allowed.includes('mod_ost');
  }
  if (modKey === 'ost_vnext_yellow_slip_db') {
    return allowed.includes('mod_yellow_slip') || allowed.includes('mod_ost_embed') || allowed.includes('mod_ost');
  }
  if (modKey === 'ost_vnext_photo_check_db') {
    return allowed.includes('mod_photo_check') || allowed.includes('mod_ost_embed') || allowed.includes('mod_ost');
  }
  if (
    modKey === 'ost_vnext_ledger_db' ||
    modKey === 'ost_vnext_today_summary' ||
    modKey === 'ost_vnext_pr_pending' ||
    modKey.startsWith('ost_vnext_')
  ) {
    return allowed.includes('mod_ost_embed') || allowed.includes('mod_ost');
  }
  if (modKey === 'ost_dept_persons_v1') {
    return allowed.includes('mod_ost') || allowed.includes('mod_ost_embed') || allowed.includes('mod_laobao') || allowed.includes('mod_gas_borrow') || allowed.includes('mod_hjf_embed');
  }
  if (modKey === 'mod_ost_ledger' || modKey === 'ost_ledger_v41') {
    return allowed.includes('mod_ost') || allowed.includes(modKey);
  }
  if (modKey === 'mod_gas_borrow') {
    return allowed.includes('mod_gas_borrow') || allowed.includes('mod_hjf_embed') || allowed.includes('mod_ost_embed') || allowed.includes('mod_16col_yellow');
  }
  return allowed.includes(modKey);
}

export async function listModMeta(db, session) {
  await ensureDataSchema(db);
  const res = await db.prepare(
    'SELECT mod_key, chunk_count, byte_size, updated_at, updated_by FROM wb_store ORDER BY updated_at DESC'
  ).all();
  const rows = Array.isArray(res.results) ? res.results : [];
  return rows.filter(r => canAccessModKey(session, r.mod_key));
}

export async function readModData(db, modKey) {
  await ensureDataSchema(db);
  const meta = await db.prepare(
    'SELECT mod_key, chunk_count, byte_size, updated_at, updated_by FROM wb_store WHERE mod_key = ?'
  ).bind(modKey).first();
  if (!meta) {
    return { exists: false, data: null, updatedAt: 0, updatedBy: '', byteSize: 0 };
  }
  const chunksRes = await db.prepare(
    'SELECT chunk_data FROM wb_chunks WHERE mod_key = ? ORDER BY chunk_idx ASC'
  ).bind(modKey).all();
  const parts = (chunksRes.results || []).map(r => r.chunk_data || '');
  const raw = parts.join('');
  let parsed = null;
  try {
    parsed = raw ? JSON.parse(raw) : null;
  } catch {
    parsed = null;
  }
  return {
    exists: true,
    data: parsed,
    updatedAt: Number(meta.updated_at) || 0,
    updatedBy: meta.updated_by || '',
    byteSize: Number(meta.byte_size) || raw.length
  };
}

export async function writeModData(db, modKey, dataObj, updatedBy = '') {
  await ensureDataSchema(db);
  const jsonStr = typeof dataObj === 'string' ? dataObj : JSON.stringify(dataObj);
  const now = Date.now();
  const chunks = [];
  for (let i = 0; i < jsonStr.length; i += CHUNK_SIZE) {
    chunks.push(jsonStr.slice(i, i + CHUNK_SIZE));
  }
  if (chunks.length === 0) chunks.push('{}');

  const stmts = [
    db.prepare('DELETE FROM wb_chunks WHERE mod_key = ?').bind(modKey)
  ];
  for (let i = 0; i < chunks.length; i++) {
    stmts.push(
      db.prepare('INSERT INTO wb_chunks (mod_key, chunk_idx, chunk_data) VALUES (?, ?, ?)')
        .bind(modKey, i, chunks[i])
    );
  }
  stmts.push(
    db.prepare(`
      INSERT INTO wb_store (mod_key, chunk_count, byte_size, updated_at, updated_by)
      VALUES (?, ?, ?, ?, ?)
      ON CONFLICT(mod_key) DO UPDATE SET
        chunk_count = excluded.chunk_count,
        byte_size = excluded.byte_size,
        updated_at = excluded.updated_at,
        updated_by = excluded.updated_by
    `).bind(modKey, chunks.length, jsonStr.length, now, String(updatedBy || ''))
  );

  await db.batch(stmts);
  return {
    ok: true,
    key: modKey,
    updatedAt: now,
    updatedBy: String(updatedBy || ''),
    byteSize: jsonStr.length,
    chunkCount: chunks.length
  };
}

export async function deleteModData(db, modKey) {
  await ensureDataSchema(db);
  await db.batch([
    db.prepare('DELETE FROM wb_chunks WHERE mod_key = ?').bind(modKey),
    db.prepare('DELETE FROM wb_store WHERE mod_key = ?').bind(modKey)
  ]);
  return { ok: true, key: modKey };
}
