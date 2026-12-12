import { Hono } from 'hono'
import { z } from 'zod'
import { audit, fail, readBody, type AppEnv } from '../env'
import { newId, newToken, sha256 } from '../lib/crypto'
import { about, canManageDrive, driveKey, exchange, Reconnect, scope, seal, unseal } from '../lib/drive'
import { requireAuth } from '../session'
import { requirePlatformAdmin } from './billing'

const app = new Hono<AppEnv>()
const callback = '/api/storage/callback'
app.use(async (c, next) => {
  c.header('Cache-Control', 'no-store')
  c.header('Referrer-Policy', 'no-referrer')
  await next()
})
app.use(requireAuth)
app.use(requirePlatformAdmin)
app.use(async (c, next) => {
  const origin = new URL(c.req.url).origin
  if (!canManageDrive(c.env, c.get('auth'), origin)) throw fail(404, 'Tidak ditemukan')
  if (c.req.method !== 'GET' && c.req.header('Origin') !== origin) throw fail(403, 'Origin tidak valid')
  if (!c.env.DRIVE_CLIENT_ID || !c.env.DRIVE_CLIENT_SECRET || !c.env.DRIVE_KEY)
    throw fail(409, 'Konfigurasi Google Drive belum lengkap.')
  await next()
})

app.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(
    'SELECT id, label, provider, status, priority, quota_limit_bytes, quota_used_bytes, quota_checked_at FROM storage_accounts ORDER BY priority, label',
  ).all()
  return c.json(results)
})

app.post('/connect', async (c) => {
  const { userId, sessionId } = c.get('auth')
  const { accountId } = await readBody(c, z.object({ accountId: z.string().length(16).optional() }))
  const state = newToken()
  const hash = await sha256(state)
  const verifier = newToken()
  const key = await driveKey(c.env.DRIVE_KEY!)
  const now = Date.now()
  const db = c.env.DB
  await db.prepare('DELETE FROM storage_oauth_states WHERE expires_at <= ?').bind(now).run()
  const inserted = await db.prepare(
    'INSERT INTO storage_oauth_states SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM storage_oauth_states WHERE operator_id=?) < 8',
  ).bind(hash, userId, sessionId, await seal(key, 'state:' + hash, JSON.stringify({ verifier, accountId })), now + 600000, userId).run()
  if (!inserted.meta.changes) throw fail(429, 'Terlalu banyak permintaan. Coba lagi dalam 10 menit.')
  const params = new URLSearchParams({
    client_id: c.env.DRIVE_CLIENT_ID!, redirect_uri: c.env.DRIVE_ORIGIN + callback, scope, state,
    response_type: 'code', access_type: 'offline', prompt: 'select_account consent',
    code_challenge_method: 'S256', code_challenge: await sha256(verifier),
  })
  return c.json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params })
})

app.get('/callback', async (c) => {
  const { sessionId, userId } = c.get('auth')
  const hash = await sha256(c.req.query('state') || '')
  const db = c.env.DB
  const row = await db.prepare(
    'DELETE FROM storage_oauth_states WHERE state_hash=? AND operator_id=? AND session_hash=? AND expires_at>? RETURNING encrypted_verifier',
  ).bind(hash, userId, sessionId, Date.now()).first<{ encrypted_verifier: string }>()
  const code = c.req.query('code')
  if (!row || !code || c.req.query('error')) return c.redirect('/storage?drive=failed')
  try {
    const key = await driveKey(c.env.DRIVE_KEY!)
    const { verifier, accountId } = JSON.parse(await unseal(key, 'state:' + hash, row.encrypted_verifier))
    const tokens = await exchange(c.env, {
      grant_type: 'authorization_code', code, redirect_uri: c.env.DRIVE_ORIGIN + callback,
      code_verifier: verifier,
    })
    if (!tokens.refresh) return c.redirect('/storage?drive=failed')
    const q = await about(tokens.access)
    if (accountId) {
      const match = await db.prepare("SELECT id FROM storage_accounts WHERE id=? AND provider='gdrive' AND provider_subject=?")
        .bind(accountId, q.subject).first()
      if (!match) return c.redirect('/storage?drive=mismatch')
    }
    const encrypted = await seal(key, 'drive:' + q.subject, tokens.refresh)
    const now = Date.now()
    await db.prepare(`INSERT INTO storage_accounts
      (id, provider, provider_subject, label, encrypted_refresh_token, quota_limit_bytes, quota_used_bytes, quota_checked_at, created_at, updated_at)
      VALUES (?, 'gdrive', ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(provider, provider_subject) DO UPDATE SET
        encrypted_refresh_token=excluded.encrypted_refresh_token,
        quota_limit_bytes=excluded.quota_limit_bytes, quota_used_bytes=excluded.quota_used_bytes,
        quota_checked_at=excluded.quota_checked_at, updated_at=excluded.updated_at, sync_started_at=NULL,
        status=CASE WHEN status='paused' OR resume_paused=1 THEN 'paused' ELSE 'active' END, resume_paused=0`)
      .bind(newId(), q.subject, q.label, encrypted, q.limit, q.used, now, now, now).run()
    audit(c, 'storage.connected')
    return c.redirect('/storage?drive=ok')
  } catch {
    return c.redirect('/storage?drive=failed')
  }
})

app.post('/:id/settings', async (c) => {
  const { label, priority, paused } = await readBody(c, z.object({
    label: z.string().trim().min(1).max(100), priority: z.number().int().min(1).max(999), paused: z.boolean(),
  }))
  const result = await c.env.DB.prepare(`UPDATE storage_accounts SET label=?, priority=?,
    status=CASE WHEN status='reauth_required' THEN status ELSE ? END, updated_at=? WHERE id=?`)
    .bind(label, priority, paused ? 'paused' : 'active', Date.now(), c.req.param('id')).run()
  if (!result.meta.changes) throw fail(404, 'Akun tidak ditemukan')
  audit(c, 'storage.settings')
  return c.json({ ok: true })
})

app.post('/:id/sync', async (c) => {
  const id = c.req.param('id')
  const db = c.env.DB
  const start = Date.now()
  const row = await db.prepare(`UPDATE storage_accounts SET sync_started_at=?
    WHERE id=? AND (sync_started_at IS NULL OR sync_started_at<?) AND status!='reauth_required'
    RETURNING encrypted_refresh_token, provider_subject`)
    .bind(start, id, start - 30000).first<{ encrypted_refresh_token: string; provider_subject: string }>()
  if (!row) throw fail(409, 'Periksa akun atau tunggu 30 detik sebelum sinkronisasi berikutnya.')
  const context = 'drive:' + row.provider_subject
  try {
    const key = await driveKey(c.env.DRIVE_KEY!)
    const tokens = await exchange(c.env, {
      grant_type: 'refresh_token', refresh_token: await unseal(key, context, row.encrypted_refresh_token),
    })
    const q = await about(tokens.access)
    if (q.subject !== row.provider_subject) throw new Reconnect()
    const encrypted = tokens.refresh ? await seal(key, context, tokens.refresh) : row.encrypted_refresh_token
    const now = Date.now()
    const updated = await db.prepare(`UPDATE storage_accounts SET encrypted_refresh_token=?, quota_limit_bytes=?,
      quota_used_bytes=?, quota_checked_at=?, updated_at=? WHERE id=? AND sync_started_at=?`)
      .bind(encrypted, q.limit, q.used, now, now, id, start).run()
    if (!updated.meta.changes) throw new Error('Stale sync')
    audit(c, 'storage.synced')
    return c.json({ ok: true })
  } catch (err) {
    if (err instanceof Reconnect) {
      await db.prepare("UPDATE storage_accounts SET resume_paused=(status='paused'), status='reauth_required', updated_at=? WHERE id=? AND sync_started_at=?")
        .bind(Date.now(), id, start).run()
      audit(c, 'storage.reauth_required')
      return c.json({ ok: false })
    }
    throw fail(409, 'Sinkronisasi gagal. Kuota terakhir tetap tersimpan.')
  }
})

export default app
