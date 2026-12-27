import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { fail, readBody, type AppEnv, type Ctx } from '../env'
import { matchingTotpCounter, newId, newToken, sha256, verifyPassword } from '../lib/crypto'
import { effectivePlan } from '../../shared/plans'
import { storagePlanLimit } from '../lib/storage-quota'
import { confirmPlatformOrder, isPlatformAdmin, listPlatformOrders, rejectPlatformOrder } from './billing'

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

const fingerprint = (user: Credentials) => sha256(JSON.stringify([user.password_hash, user.totp_enabled, user.totp_secret]))

export function portalToken(c: Ctx) {
  return getCookie(c, COOKIE)
}

export async function portalUser(c: Ctx, token = portalToken(c)) {
  if (!token) throw fail(401, 'Masuk ke portal super admin terlebih dahulu')
  const user = await c.env.DB.prepare(
    `SELECT u.id,u.name,u.email,u.password_hash,u.totp_secret,u.totp_enabled,s.credential_digest
     FROM platform_sessions s JOIN users u ON u.id=s.user_id WHERE s.id=? AND s.expires_at>?`,
  ).bind(await sha256(token), Date.now()).first<Credentials & { credential_digest: string }>()
  if (!user || !isPlatformAdmin(c.env, user.email) || !user.password_hash ||
      user.credential_digest !== await fingerprint(user))
    throw fail(401, 'Masuk ke portal super admin terlebih dahulu')
  return { id: user.id, name: user.name, email: user.email }
}

app.use(async (c, next) => {
  c.header('Cache-Control', 'private, no-store')
  if (['POST', 'PUT'].includes(c.req.method) && c.req.header('Origin') !== new URL(c.req.url).origin)
    throw fail(403, 'Origin tidak valid')
  await next()
})

app.post('/login', async (c) => {
  const { email, password, code } = await readBody(c, z.object({
    email: z.string().trim().toLowerCase().email().max(200),
    password: z.string().min(1).max(200),
    code: z.string().trim().regex(/^\d{6}$/).optional(),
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
  const existing = getCookie(c, COOKIE)
  const token = newToken()
  const [sessionId, digest] = await Promise.all([sha256(token), fingerprint(user)])
  const statements: D1PreparedStatement[] = []
  const session = `INSERT INTO platform_sessions (id,user_id,credential_digest,expires_at) SELECT ?,?,?,?`
  if (user.totp_enabled === 1) {
    if (!user.totp_secret || !code) throw fail(401, 'Masukkan kode dari aplikasi autentikator')
    const counter = await matchingTotpCounter(user.totp_secret, code, now)
    if (counter === null) throw fail(401, INVALID)
    statements.push(db.prepare(`INSERT INTO platform_totp_counters (user_id,secret_digest,counter)
      SELECT id,?,? FROM users WHERE id=? AND email=? AND password_hash=? AND totp_enabled=1 AND totp_secret=?
      ON CONFLICT(user_id) DO UPDATE SET secret_digest=excluded.secret_digest,counter=excluded.counter
      WHERE platform_totp_counters.secret_digest!=excluded.secret_digest
         OR platform_totp_counters.counter<excluded.counter`)
      .bind(await sha256(user.totp_secret), counter, user.id, user.email, user.password_hash, user.totp_secret))
    statements.push(db.prepare(session + ' WHERE changes()=1').bind(sessionId, user.id, digest, now + SESSION_MS))
  } else {
    statements.push(db.prepare(session + ` FROM users
      WHERE id=? AND email=? AND password_hash=? AND totp_enabled=0 AND totp_secret IS ?`)
      .bind(sessionId, user.id, digest, now + SESSION_MS, user.id, user.email, user.password_hash, user.totp_secret))
  }

  const results = await db.batch([
    ...statements,
    db.prepare('DELETE FROM platform_sessions WHERE expires_at <= ? OR (id=? AND user_id=? AND EXISTS (SELECT 1 FROM platform_sessions WHERE id=?))')
      .bind(now, existing ? await sha256(existing) : '', user.id, sessionId),
  ])
  if (!results[statements.length - 1].meta.changes) throw fail(401, INVALID)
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

const TENANT_COLUMNS = `
  t.id,t.name,t.plan,(SELECT u.email FROM memberships m JOIN users u ON u.id=m.user_id
    JOIN roles r ON r.id=m.role_id WHERE m.tenant_id=t.id AND r.is_owner=1 ORDER BY u.email LIMIT 1) AS ownerEmail,(SELECT account FROM tenant_managed_drive WHERE tenant=t.id) AS managedDrive,t.plan_expires_at AS planExpiresAt,l.limit_bytes AS overrideBytes,
  ${storagePlanLimit} AS planBytes,
  (SELECT COUNT(*) FROM devices WHERE tenant_id=t.id) AS screens,
  (SELECT COALESCE(SUM(size),0) FROM media WHERE tenant_id=t.id) AS usedBytes`

type TenantRow = {
  id: string; name: string; plan: string; planExpiresAt: number | null
  ownerEmail: string | null; managedDrive: string | null; overrideBytes: number | null; planBytes: number; screens: number; usedBytes: number
}

app.get('/tenants', async (c) => {
  await portalUser(c)
  const filters = z.object({
    search: z.string().trim().max(80).default(''),
    page: z.coerce.number().int().min(0).max(100000).default(0),
  }).safeParse({ search: c.req.query('search'), page: c.req.query('page') })
  if (!filters.success) throw fail(400, 'Filter tenant tidak valid')
  const { search, page } = filters.data
  const now = Date.now()
  const size = 30
  const { results } = await c.env.DB.prepare(
    `SELECT ${TENANT_COLUMNS} FROM tenants t LEFT JOIN tenant_storage_limits l ON l.tenant_id=t.id
     WHERE ?='' OR instr(lower(t.name),lower(?))>0 OR EXISTS (
       SELECT 1 FROM memberships m JOIN users u ON u.id=m.user_id JOIN roles r ON r.id=m.role_id
       WHERE m.tenant_id=t.id AND r.is_owner=1 AND instr(lower(u.email),lower(?))>0
     )
     ORDER BY t.name COLLATE NOCASE,t.id LIMIT ? OFFSET ?`,
  ).bind(now, search, search, search, size + 1, page * size).all<TenantRow>()
  return c.json({ items: results.slice(0, size).map(t => ({ ...t, plan: effectivePlan(t.plan, t.planExpiresAt, now) })),
    hasMore: results.length > size })
})

app.get('/tenants/:id', async (c) => {
  await portalUser(c)
  const db = c.env.DB
  const id = c.req.param('id')
  const now = Date.now()
  const tenant = await db.prepare(
    `SELECT ${TENANT_COLUMNS} FROM tenants t LEFT JOIN tenant_storage_limits l ON l.tenant_id=t.id WHERE t.id=?`,
  ).bind(now, id).first<TenantRow>()
  if (!tenant) throw fail(404, 'Tenant tidak ditemukan')
  const [screens, payments, audit, storage] = await Promise.all([
    db.prepare(`SELECT d.id,d.name,b.name AS branchName FROM devices d
      LEFT JOIN branches b ON b.id=d.branch_id AND b.tenant_id=d.tenant_id
      WHERE d.tenant_id=? ORDER BY d.name,d.id`).bind(id).all(),
    db.prepare(`SELECT id,plan,months,amount,status,claimed_at AS claimedAt,created_at AS createdAt FROM orders
      WHERE tenant_id=? ORDER BY created_at DESC LIMIT 10`).bind(id).all(),
    db.prepare(`SELECT id,user_name AS actor,action,detail,created_at AS createdAt FROM audit_logs
      WHERE tenant_id=? AND action IN ('storage.quota_updated','storage.assignment_updated','billing.paid','billing.rejected')
      ORDER BY created_at DESC,id LIMIT 20`).bind(id).all(),
    db.prepare(`SELECT
      COALESCE(SUM(CASE WHEN r2_key IS NOT NULL THEN size ELSE 0 END),0) AS r2Bytes,
      COALESCE(SUM(CASE WHEN drive_file IS NOT NULL THEN size ELSE 0 END),0) AS driveBytes
      FROM media WHERE tenant_id=? AND kind='file' AND status='ready'`).bind(id).first(),
  ])
  return c.json({ tenant: { ...tenant, plan: effectivePlan(tenant.plan, tenant.planExpiresAt, now) },
    screens: screens.results, payments: payments.results, audit: audit.results, storage })
})

app.put('/tenants/:id/quota', async (c) => {
  const actor = await portalUser(c)
  const { limitMiB } = await readBody(c, z.object({ limitMiB: z.number().int().min(0).max(50 * 1024 ** 2).nullable() }))
  const db = c.env.DB
  const tenant = c.req.param('id')
  if (!await db.prepare('SELECT 1 FROM tenants WHERE id=?').bind(tenant).first()) throw fail(404, 'Tenant tidak ditemukan')
  const bytes = limitMiB === null ? null : limitMiB * 1024 ** 2
  const previous = '(SELECT limit_bytes FROM tenant_storage_limits WHERE tenant_id=t.id)'
  await db.batch([
    db.prepare(`INSERT INTO audit_logs (id,tenant_id,user_id,user_name,action,detail,created_at)
      SELECT ?,t.id,?,?,'storage.quota_updated',
        json_object('before',${previous},'after',?),? FROM tenants t
      WHERE t.id=? AND ${previous} IS NOT ?`)
      .bind(newId(), actor.id, actor.name, bytes, Date.now(), tenant, bytes),
    bytes === null
      ? db.prepare('DELETE FROM tenant_storage_limits WHERE tenant_id=?').bind(tenant)
      : db.prepare(`INSERT INTO tenant_storage_limits (tenant_id,limit_bytes) VALUES (?,?)
        ON CONFLICT(tenant_id) DO UPDATE SET limit_bytes=excluded.limit_bytes`).bind(tenant, bytes),
  ])
  return c.json({ ok: true })
})

app.get('/tenants/:id/media-storage', async (c) => {
  await portalUser(c)
  const page = z.coerce.number().int().min(0).max(100000).safeParse(c.req.query('page') ?? 0)
  if (!page.success) throw fail(400, 'Halaman media tidak valid')
  const size = 20
  const { results } = await c.env.DB.prepare(`
    SELECT id,title,size,CASE WHEN drive_account IS NOT NULL THEN 'drive' WHEN r2_key IS NOT NULL THEN 'r2' END AS source,
      drive_file IS NOT NULL AS hasDrive,r2_key IS NOT NULL AS hasR2
    FROM media WHERE tenant_id=? AND kind='file' AND status='ready'
    ORDER BY created_at DESC,id LIMIT ? OFFSET ?`).bind(c.req.param('id'), size + 1, page.data * size).all()
  return c.json({ items: results.slice(0, size), hasMore: results.length > size })
})

app.get('/storage/quota-summary', async (c) => {
  await portalUser(c)
  const totals = await c.env.DB.prepare(`SELECT COUNT(*) AS tenants,
    COALESCE(SUM((COALESCE(l.limit_bytes,0)+(${storagePlanLimit}))),0) AS allocatedBytes,
    (SELECT COALESCE(SUM(size),0) FROM media) AS usedBytes
    FROM tenants t LEFT JOIN tenant_storage_limits l ON l.tenant_id=t.id`).bind(Date.now()).first()
  return c.json(totals)
})

app.get('/storage/accounts', async (c) => {
  await portalUser(c)
  const { results } = await c.env.DB.prepare(`
    SELECT a.id,a.label,a.status,a.priority,a.resume_paused AS resumePaused,a.quota_limit_bytes AS quotaBytes,a.quota_used_bytes AS usedBytes,
      a.quota_checked_at AS checkedAt,
      (SELECT COUNT(*) FROM tenant_managed_drive WHERE account=a.id) AS assignedTenants,
      (SELECT COALESCE(SUM(size),0) FROM media WHERE drive_account=a.id AND kind='file'
        AND status='ready' AND drive_file IS NOT NULL) AS mediaBytes
    FROM storage_accounts a WHERE a.platform_managed=1 AND a.provider='gdrive'
    ORDER BY a.priority,a.label,a.id`).all()
  return c.json(results)
})

app.put('/tenants/:id/managed-drive', async (c) => {
  const actor = await portalUser(c)
  const { account } = await readBody(c, z.object({ account: z.string().length(16).nullable() }))
  const tenant = c.req.param('id')
  const db = c.env.DB
  if (!await db.prepare('SELECT 1 FROM tenants WHERE id=?').bind(tenant).first())
    throw fail(404, 'Tenant tidak ditemukan')
  const previous = '(SELECT account FROM tenant_managed_drive WHERE tenant=t.id)'
  const eligible = "SELECT id FROM storage_accounts WHERE id=? AND platform_managed=1 AND provider='gdrive' AND status='active'"
  const [, saved] = await db.batch([
    db.prepare(`INSERT INTO audit_logs (id,tenant_id,user_id,user_name,action,detail,created_at)
      SELECT ?,t.id,?,?,'storage.assignment_updated',json_object('before',${previous},'after',?),?
      FROM tenants t WHERE t.id=? AND ${previous} IS NOT ? AND (? IS NULL OR EXISTS (${eligible}))`)
      .bind(newId(), actor.id, actor.name, account, Date.now(), tenant, account, account, account),
    account === null
      ? db.prepare('DELETE FROM tenant_managed_drive WHERE tenant=?').bind(tenant)
      : db.prepare(`INSERT INTO tenant_managed_drive (tenant,account)
        SELECT ?,id FROM (${eligible}) WHERE EXISTS (SELECT 1 FROM tenants WHERE id=?)
        ON CONFLICT(tenant) DO UPDATE SET account=excluded.account`).bind(tenant, account, tenant),
  ])
  if (account !== null && !saved.meta.changes) throw fail(409, 'Pilih akun Drive terkelola yang aktif')
  return c.json({ ok: true })
})

app.get('/attention', async (c) => {
  await portalUser(c)
  const page = z.coerce.number().int().min(0).max(100000).safeParse(c.req.query('page') ?? 0)
  if (!page.success) throw fail(400, 'Halaman tenant tidak valid')
  const size = 20
  const db = c.env.DB
  const [tenants, drives, payments] = await Promise.all([
    db.prepare(`WITH usage AS (
      SELECT t.id,t.name,(COALESCE(l.limit_bytes,0)+(${storagePlanLimit})) AS limitBytes,
        (SELECT COALESCE(SUM(size),0) FROM media WHERE tenant_id=t.id) AS usedBytes
      FROM tenants t LEFT JOIN tenant_storage_limits l ON l.tenant_id=t.id
    )
    SELECT * FROM usage WHERE usedBytes>limitBytes OR (limitBytes>0 AND usedBytes=limitBytes)
    ORDER BY usedBytes-limitBytes DESC,name COLLATE NOCASE,id LIMIT ? OFFSET ?`)
      .bind(Date.now(), size + 1, page.data * size).all(),
    db.prepare(`SELECT COUNT(*) AS total FROM storage_accounts
      WHERE provider='gdrive' AND platform_managed=1 AND status='reauth_required'`).first<{ total: number }>(),
    db.prepare(`SELECT COUNT(*) AS total FROM orders
      WHERE status='pending' AND claimed_at IS NOT NULL`).first<{ total: number }>(),
  ])
  return c.json({ tenants: tenants.results.slice(0, size), hasMore: tenants.results.length > size,
    drives: drives?.total ?? 0, payments: payments?.total ?? 0 })
})

app.get('/activity', async (c) => {
  await portalUser(c)
  const page = z.coerce.number().int().min(0).max(100000).safeParse(c.req.query('page') ?? 0)
  if (!page.success) throw fail(400, 'Halaman aktivitas tidak valid')
  const size = 30
  const { results } = await c.env.DB.prepare(`
    SELECT a.id,a.tenant_id AS tenantId,t.name AS tenant,a.user_name AS actor,a.action,a.created_at AS createdAt
    FROM audit_logs a JOIN tenants t ON t.id=a.tenant_id
    WHERE a.action IN ('storage.quota_updated','storage.assignment_updated','billing.paid','billing.rejected')
    UNION ALL
    SELECT id,NULL AS tenantId,'Platform' AS tenant,user_name AS actor,action,created_at AS createdAt
    FROM platform_audit_logs
    ORDER BY createdAt DESC,id LIMIT ? OFFSET ?`).bind(size + 1, page.data * size).all()
  return c.json({ items: results.slice(0, size), hasMore: results.length > size })
})

app.get('/orders', async (c) => {
  await portalUser(c)
  return listPlatformOrders(c, c.req.query('tenant') ?? null)
})

app.get('/plans', async c => {
  await portalUser(c)
  const {results} = await c.env.DB.prepare('SELECT id,label,price,rules_json AS rulesJson,active,updated_at AS updatedAt FROM plan_catalog ORDER BY price').all()
  return c.json(results)
})
app.put('/plans/:id', async c => {
  const actor = await portalUser(c)
  const id = c.req.param('id')
  if (!['pro','business'].includes(id)) throw fail(404,'Paket tidak ditemukan')
  const body = await readBody(c,z.object({
    label:z.string().trim().min(2).max(40),price:z.number().int().min(1000).max(100_000_000),active:z.boolean(),
    rules:z.object({maxDevices:z.number().int().min(1).max(100000),maxBranches:z.number().int().min(1).max(100000),maxUsers:z.number().int().min(1).max(100000),maxMedia:z.number().int().min(1).max(1000000),maxPlaylists:z.number().int().min(1).max(1000000000),maxSchedules:z.number().int().min(1).max(1000000000),maxStorage:z.number().int().min(0).max(100*1024**4),branding:z.boolean(),statsDays:z.number().int().min(1).max(3650)})
  }))
  const now=Date.now()
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE plan_catalog SET label=?,price=?,active=?,rules_json=?,updated_at=?,updated_by=? WHERE id=?')
      .bind(body.label,body.price,body.active?1:0,JSON.stringify(body.rules),now,actor.id,id),
    c.env.DB.prepare('INSERT INTO platform_audit_logs(id,user_id,user_name,action,detail,created_at) VALUES(?,?,?,\'catalog.plan_updated\',?,?)')
      .bind(newId(),actor.id,actor.name,JSON.stringify({plan:id,label:body.label,price:body.price,active:body.active}),now),
  ])
  return c.json({ok:true})
})
app.get('/promos', async c => {
  await portalUser(c)
  const {results} = await c.env.DB.prepare('SELECT code,label,discount_type AS discountType,discount_value AS discountValue,starts_at AS startsAt,ends_at AS endsAt,max_uses AS maxUses,uses_count AS usesCount,eligible_plan AS eligiblePlan,active FROM promo_codes ORDER BY created_at DESC LIMIT 200').all()
  return c.json(results)
})
app.post('/promos', async c => {
  const actor=await portalUser(c)
  const body=await readBody(c,z.object({code:z.string().trim().regex(/^[A-Za-z0-9_-]{3,24}$/),label:z.string().trim().min(2).max(80),discountType:z.enum(['percent','fixed']),discountValue:z.number().int().min(1).max(100_000_000),startsAt:z.number().int().nullable(),endsAt:z.number().int().nullable(),maxUses:z.number().int().min(1).nullable(),eligiblePlan:z.enum(['pro','business']).nullable()}))
  if(body.discountType==='percent' && body.discountValue>99) throw fail(400,'Diskon persentase maksimal 99%')
  if(body.startsAt && body.endsAt && body.endsAt<body.startsAt) throw fail(400,'Tanggal akhir promo harus setelah tanggal mulai')
  const now=Date.now();const code=body.code.toUpperCase()
  const [result]=await c.env.DB.batch([
    c.env.DB.prepare('INSERT OR IGNORE INTO promo_codes(code,label,discount_type,discount_value,starts_at,ends_at,max_uses,eligible_plan,active,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,1,?,?)')
      .bind(code,body.label,body.discountType,body.discountValue,body.startsAt,body.endsAt,body.maxUses,body.eligiblePlan,now,now),
    c.env.DB.prepare('INSERT INTO platform_audit_logs(id,user_id,user_name,action,detail,created_at) SELECT ?,?,?,\'catalog.promo_created\',?,? WHERE changes()=1')
      .bind(newId(),actor.id,actor.name,JSON.stringify({code,label:body.label,discountType:body.discountType,discountValue:body.discountValue}),now),
  ])
  if(!result.meta.changes) throw fail(409,'Kode promo sudah digunakan')
  return c.json({ok:true})
})
app.put('/promos/:code', async c => {
  const actor=await portalUser(c)
  const active=(await readBody(c,z.object({active:z.boolean()}))).active
  const now=Date.now()
  await c.env.DB.batch([
    c.env.DB.prepare('UPDATE promo_codes SET active=?,updated_at=? WHERE code=?').bind(active?1:0,now,c.req.param('code').toUpperCase()),
    c.env.DB.prepare('INSERT INTO platform_audit_logs(id,user_id,user_name,action,detail,created_at) SELECT ?,?,?,\'catalog.promo_status\',?,? WHERE changes()=1')
      .bind(newId(),actor.id,actor.name,JSON.stringify({code:c.req.param('code').toUpperCase(),active}),now),
  ])
  return c.json({ok:true})
})
app.get('/invoices', async c => {
  await portalUser(c)
  const {results}=await c.env.DB.prepare(`SELECT o.id,o.invoice_number AS invoiceNumber,o.plan,o.months,o.price,o.discount_amount AS discountAmount,o.amount,o.promo_code AS promoCode,o.decided_at AS paidAt,t.name AS tenantName,u.email AS ownerEmail
    FROM orders o JOIN tenants t ON t.id=o.tenant_id LEFT JOIN memberships m ON m.tenant_id=t.id LEFT JOIN roles r ON r.id=m.role_id AND r.is_owner=1 LEFT JOIN users u ON u.id=m.user_id
    WHERE o.status='paid' GROUP BY o.id ORDER BY o.decided_at DESC LIMIT 200`).all()
  return c.json(results)
})
app.post('/orders/:id/confirm', async (c) => confirmPlatformOrder(c, c.req.param('id'), await portalUser(c)))
app.post('/orders/:id/reject', async (c) => rejectPlatformOrder(c, c.req.param('id'), await portalUser(c)))

export default app
