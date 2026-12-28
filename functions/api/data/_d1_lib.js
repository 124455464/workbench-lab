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
    return allowed.includes('mod_hjf_embed') || allowed.includes('mod_laobao') || allowed.includes('mod_gas_borrow') || allowed.includes('mod_16col_yellow') || allowed.includes('mod_photo_check');
  }
  if (
    modKey === 'kps_14col_dedup_v1' ||
    modKey === 'bjl_16col_dedup_v1' ||
    modKey === 'ckm_16col_dedup_v1' ||
    modKey === 'ost_17col_dedup_v1' ||
    modKey === 'offbook_12col_v1'
  ) {
    return allowed.includes('mod_16col_yellow') || allowed.includes('mod_kps_embed');
  }
  if (modKey === 'kps_yellow_slip_db' || modKey === 'bjl_yellow_slip_db' || modKey === 'ckm_yellow_slip_db') {
    return allowed.includes('mod_yellow_slip') || allowed.includes('mod_kps_embed');
  }
  if (modKey === 'kps_photo_check_db' || modKey === 'bjl_photo_check_db' || modKey === 'ckm_photo_check_db') {
    return allowed.includes('mod_photo_check') || allowed.includes('mod_kps_embed');
  }
  if (modKey === 'kps_stagnant_db' || modKey === 'bjl_stagnant_db' || modKey === 'ckm_stagnant_db') {
    return allowed.includes('mod_stagnant') || allowed.includes('mod_kps_embed');
  }
  if (
    modKey === 'kps_ledger_db' ||
    modKey === 'kps_today_summary' ||
    modKey === 'kps_pr_pending' ||
    modKey.startsWith('kps_') ||
    modKey.startsWith('bjl_') ||
    modKey.startsWith('ckm_')
  ) {
    return allowed.includes('mod_kps_embed') || allowed.includes('mod_laobao') || allowed.includes('mod_gas_borrow') || allowed.includes('mod_16col_yellow') || allowed.includes('mod_photo_check') || allowed.includes('mod_stagnant');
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
  if (modKey === 'ost_vnext_stagnant_db') {
    return allowed.includes('mod_stagnant') || allowed.includes('mod_ost_embed') || allowed.includes('mod_ost');
  }
  if (
    modKey === 'ost_vnext_ledger_db' ||
    modKey === 'ost_vnext_today_summary' ||
    modKey === 'ost_vnext_pr_pending' ||
    modKey.startsWith('ost_vnext_')
  ) {
    return allowed.includes('mod_ost_embed') || allowed.includes('mod_ost') || allowed.includes('mod_laobao') || allowed.includes('mod_gas_borrow') || allowed.includes('mod_16col_yellow') || allowed.includes('mod_photo_check');
  }
  if (modKey === 'ost_dept_persons_v1') {
    return allowed.includes('mod_ost') || allowed.includes('mod_ost_embed') || allowed.includes('mod_laobao') || allowed.includes('mod_gas_borrow') || allowed.includes('mod_hjf_embed');
  }
  if (modKey === 'mod_ost_ledger' || modKey === 'ost_ledger_v41') {
    return allowed.includes('mod_ost') || allowed.includes(modKey);
  }
  if (modKey === 'mod_gas_borrow') {
    return allowed.includes('mod_gas_borrow') || allowed.includes('mod_hjf_embed') || allowed.includes('mod_kps_embed') || allowed.includes('mod_ost_embed') || allowed.includes('mod_16col_yellow');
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

const GZIP_PREFIX = '__GZIP_B64__:';

async function compressTextToB64(str) {
  if (typeof CompressionStream === 'undefined' || str.length < 16384) return null;
  try {
    const cs = new CompressionStream('gzip');
    const writer = cs.writable.getWriter();
    writer.write(new TextEncoder().encode(str));
    writer.close();
    const buf = await new Response(cs.readable).arrayBuffer();
    const bytes = new Uint8Array(buf);
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000));
    }
    return GZIP_PREFIX + btoa(bin);
  } catch {
    return null;
  }
}

async function decompressB64ToText(raw) {
  if (!raw || !raw.startsWith(GZIP_PREFIX)) return raw;
  if (typeof DecompressionStream === 'undefined') return raw;
  const bin = atob(raw.slice(GZIP_PREFIX.length));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  const ds = new DecompressionStream('gzip');
  const writer = ds.writable.getWriter();
  writer.write(bytes);
  writer.close();
  return await new Response(ds.readable).text();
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
  const joined = parts.join('');
  let raw = joined;
  if (joined.startsWith(GZIP_PREFIX)) {
    try {
      raw = await decompressB64ToText(joined);
    } catch {
      raw = '';
    }
  }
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
    byteSize: Number(meta.byte_size) || raw.length,
    compressed: joined.startsWith(GZIP_PREFIX)
  };
}

export async function writeModData(db, modKey, dataObj, updatedBy = '', opts = {}) {
  await ensureDataSchema(db);
  const baseUpdatedAt = Number(opts && opts.baseUpdatedAt) || 0;
  if (baseUpdatedAt > 0) {
    const cur = await db.prepare(
      'SELECT updated_at, updated_by FROM wb_store WHERE mod_key = ?'
    ).bind(modKey).first();
    const curTs = cur ? (Number(cur.updated_at) || 0) : 0;
    if (curTs > baseUpdatedAt) {
      const latest = await readModData(db, modKey);
      return {
        ok: false,
        conflict: true,
        key: modKey,
        serverUpdatedAt: curTs,
        serverUpdatedBy: (cur && cur.updated_by) || '',
        latest
      };
    }
  }

  const jsonStr = typeof dataObj === 'string' ? dataObj : JSON.stringify(dataObj);
  const gzStr = await compressTextToB64(jsonStr);
  const storedStr = (gzStr && gzStr.length < jsonStr.length * 0.9) ? gzStr : jsonStr;
  const now = Date.now();
  const chunks = [];
  for (let i = 0; i < storedStr.length; i += CHUNK_SIZE) {
    chunks.push(storedStr.slice(i, i + CHUNK_SIZE));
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
    `).bind(modKey, chunks.length, storedStr.length, now, String(updatedBy || ''))
  );

  await db.batch(stmts);
  return {
    ok: true,
    key: modKey,
    updatedAt: now,
    updatedBy: String(updatedBy || ''),
    byteSize: storedStr.length,
    rawSize: jsonStr.length,
    compressed: storedStr !== jsonStr,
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
