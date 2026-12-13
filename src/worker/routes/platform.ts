import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { fail, readBody, type AppEnv, type Ctx } from '../env'
import { matchingTotpCounter, newToken, sha256, verifyPassword } from '../lib/crypto'
import { isPlatformAdmin } from './billing'

const app = new Hono<AppEnv>()
const COOKIE = 'adcast_platform_session'
const PATH = '/api/platform/portal'
const SESSION_MS = 8 * 60 * 60_000
const ATTEMPT_MS = 15 * 60_000
const INVALID = 'Email, kata sandi, atau kode autentikator salah'
const DUMMY_HASH = 'pbkdf2$100000$AAAAAAAAAAAAAAAAAAAAAA$AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA'

type Credentials = {
  id: string
  name: string
  email: string
  password_hash: string
  totp_secret: string | null
  totp_enabled: number
}

const fingerprint = (user: Credentials) => sha256(user.password_hash + '\n' + user.totp_secret)

async function portalUser(c: Ctx) {
  const token = getCookie(c, COOKIE)
  if (!token) throw fail(401, 'Masuk ke portal super admin terlebih dahulu')
  const user = await c.env.DB.prepare(
    `SELECT u.id,u.name,u.email,u.password_hash,u.totp_secret,u.totp_enabled,s.credential_digest
     FROM platform_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?`,
  ).bind(await sha256(token), Date.now()).first<Credentials & { credential_digest: string }>()
  if (!user || !isPlatformAdmin(c.env, user.email) || user.totp_enabled !== 1 || !user.totp_secret ||
      user.credential_digest !== await fingerprint(user))
    throw fail(401, 'Masuk ke portal super admin terlebih dahulu')
  return { id: user.id, name: user.name, email: user.email }
}

app.use(async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  if (c.req.method === 'POST' && c.req.header('Origin') !== new URL(c.req.url).origin)
    throw fail(403, 'Origin tidak valid')
  await next()
})

app.post('/login', async (c) => {
  const { email, password, code } = await readBody(c, z.object({
    email: z.string().trim().toLowerCase().email().max(200),
    password: z.string().min(1).max(200),
    code: z.string().trim().regex(/^\d{6}$/),
  }))
  const db = c.env.DB
  const now = Date.now()
  const ip = c.req.header('cf-connecting-ip') ?? 'unknown'
  const threshold = now - ATTEMPT_MS
  const [, attempt] = await db.batch([
    db.prepare('DELETE FROM platform_login_attempts WHERE at <= ?').bind(threshold),
    db.prepare(`INSERT INTO platform_login_attempts (email,ip,at)
      SELECT ?,?,? WHERE (SELECT COUNT(*) FROM platform_login_attempts WHERE email=? AND at>?)<8
      AND (SELECT COUNT(*) FROM platform_login_attempts WHERE ip=? AND at>?)<32`)
      .bind(email, ip, now, email, threshold, ip, threshold),
  ])
  if (!attempt.meta.changes) throw fail(429, 'Terlalu banyak percobaan. Coba lagi dalam 15 menit.')

  const user = await db.prepare('SELECT id,name,email,password_hash,totp_secret,totp_enabled FROM users WHERE email=?')
    .bind(email).first<Credentials>()
  const passwordOk = await verifyPassword(password, user?.password_hash || DUMMY_HASH)
  if (!user || !passwordOk || !isPlatformAdmin(c.env, user.email)) throw fail(401, INVALID)
  if (user.totp_enabled !== 1 || !user.totp_secret)
    throw fail(403, 'Aktifkan verifikasi dua langkah di pengaturan akun AdCast terlebih dahulu')
  const counter = await matchingTotpCounter(user.totp_secret, code, now)
  if (counter === null) throw fail(401, INVALID)

  const existing = getCookie(c, COOKIE)
  const token = newToken()
  const [sessionId, secretDigest, digest] = await Promise.all([
    sha256(token), sha256(user.totp_secret), fingerprint(user),
  ])
  const [, created] = await db.batch([
    db.prepare(`INSERT INTO platform_totp_counters (user_id,secret_digest,counter)
      SELECT id,?,? FROM users WHERE id=? AND email=? AND password_hash=? AND totp_enabled=1 AND totp_secret=?
      ON CONFLICT(user_id) DO UPDATE SET secret_digest=excluded.secret_digest,counter=excluded.counter
      WHERE platform_totp_counters.secret_digest!=excluded.secret_digest
         OR platform_totp_counters.counter<excluded.counter`)
      .bind(secretDigest, counter, user.id, user.email, user.password_hash, user.totp_secret),
    db.prepare(`INSERT INTO platform_sessions (id,user_id,credential_digest,expires_at)
      SELECT ?,?,?,? WHERE changes()=1`).bind(sessionId, user.id, digest, now + SESSION_MS),
    db.prepare('DELETE FROM platform_sessions WHERE expires_at <= ? OR (id=? AND user_id=? AND EXISTS (SELECT 1 FROM platform_sessions WHERE id=?))')
      .bind(now, existing ? await sha256(existing) : '', user.id, sessionId),
  ])
  if (!created.meta.changes) throw fail(401, 'Gunakan kode autentikator baru, lalu coba lagi')
  setCookie(c, COOKIE, token, {
    httpOnly: true, sameSite: 'Strict', secure: new URL(c.req.url).protocol === 'https:',
    path: PATH, maxAge: SESSION_MS / 1000,
  })
  return c.json({ ok: true })
})

app.post('/logout', async (c) => {
  const token = getCookie(c, COOKIE)
  if (token) await c.env.DB.prepare('DELETE FROM platform_sessions WHERE id=?').bind(await sha256(token)).run()
  deleteCookie(c, COOKIE, { path: PATH, secure: new URL(c.req.url).protocol === 'https:' })
  return c.json({ ok: true })
})

app.get('/me', async (c) => c.json(await portalUser(c)))

app.get('/overview', async (c) => {
  const user = await portalUser(c)
  const [counts, storage] = await Promise.all([
    c.env.DB.prepare(`SELECT
      (SELECT COUNT(*) FROM tenants) AS tenants,
      (SELECT COUNT(*) FROM orders WHERE status='pending' AND claimed_at IS NOT NULL) AS pendingPayments,
      (SELECT COUNT(*) FROM storage_accounts WHERE provider='gdrive' AND status='reauth_required') AS drivesNeedAuth`).first(),
    c.env.DB.prepare(`SELECT
      COALESCE(SUM(size),0) AS logicalBytes,
      COALESCE(SUM(CASE WHEN r2_key IS NOT NULL THEN size ELSE 0 END),0) AS r2Bytes,
      COALESCE(SUM(CASE WHEN drive_file IS NOT NULL THEN size ELSE 0 END),0) AS driveBytes,
      COALESCE(SUM(CASE WHEN r2_key IS NOT NULL AND drive_file IS NOT NULL THEN size ELSE 0 END),0) AS backupBytes
      FROM media WHERE kind='file' AND status='ready'`).first(),
  ])
  return c.json({ user, counts, storage })
})

export default app
