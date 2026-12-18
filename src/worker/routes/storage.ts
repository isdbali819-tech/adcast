import { Hono } from 'hono'
import { deleteCookie, getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { audit, fail, readBody, type AppEnv, type Ctx } from '../env'
import { newId, newToken, sha256 } from '../lib/crypto'
import { about, canManageDrive, driveEnabledForTenant, driveKey, exchange, Reconnect, scope, seal, unseal } from '../lib/drive'
import { requireAuth } from '../session'
import { requirePlatformAdmin } from './billing'
import { portalToken, portalUser } from './platform'

export function storageRoutes(mode: boolean | 'production' = false, portalOnly = false) {
  const app = new Hono<AppEnv>()
  const tenantScoped = Boolean(mode)
  const ownership = mode === 'production' ? 'drive_tenants' : 'stage_drive_tenants'
  const owned = tenantScoped
    ? ` AND EXISTS (SELECT 1 FROM ${ownership} WHERE account=storage_accounts.id AND tenant=?)`
    : ''
  const accountScope = (managed: boolean) => managed ? ' AND platform_managed=1' : owned
  const accountArgs = (tenant: string, managed: boolean) => managed ? [] : ownerArgs(tenant)
  const isManaged = (c: Ctx) => mode === 'production' && (isPortal(c) || c.req.query('managed') === '1')
  const ownerArgs = (tenant: string) => (tenantScoped ? [tenant] : [])

  const callback = '/api/storage/callback'
  app.use(async (c, next) => {
    c.header('Cache-Control', 'no-store')
    c.header('Referrer-Policy', 'no-referrer')
    await next()
  })
  const flowCookie = 'adcast_platform_drive'
  const isPortal = (c: Ctx) => portalOnly ||
    (mode === 'production' && c.req.path === callback && c.req.query('state')?.startsWith('platform.'))
  const portalFlowToken = (c: Ctx) => portalOnly ? portalToken(c) : getCookie(c, flowCookie)
  const activeTenant = (c: Ctx) => isPortal(c) ? '' : c.get('auth').tenantId
  const identity = async (c: Ctx) => {
    if (!isPortal(c)) return c.get('auth')
    const token = portalFlowToken(c)
    const user = await portalUser(c, token ?? '')
    return { userId: user.id, sessionId: await sha256(token!), tenantId: '' }
  }
  const record = (c: Ctx, action: string) => {
    if (!isPortal(c)) audit(c, action)
  }
  app.use((c, next) => isPortal(c) ? next() : requireAuth(c, next))
  app.use(async (c, next) => {
    const origin = new URL(c.req.url).origin
    if (isPortal(c)) {
      if (c.env.DRIVE_HYBRID_ENABLED !== '1') throw fail(404, 'Tidak ditemukan')
      await identity(c)
      return checkConfiguration(c, next)
    }
    const auth = c.get('auth')
    if (mode === 'production' && c.env.DRIVE_HYBRID_ENABLED !== '1') throw fail(404, 'Tidak ditemukan')
    const tenantAllowed = mode !== 'production' || await driveEnabledForTenant(c.env, auth.tenantId)
    const operator = tenantAllowed && canManageDrive(c.env, auth, origin)
    const owner =
      tenantScoped && tenantAllowed && auth.isOwner && origin.startsWith('https://') && origin === c.env.DRIVE_ORIGIN
    const platformOrigin = mode === 'production' && origin.startsWith('https://') && origin === c.env.DRIVE_ORIGIN
    if (isManaged(c) || (!owner && !operator && platformOrigin && c.req.path.endsWith(callback)))
      return requirePlatformAdmin(c, () => checkConfiguration(c, next))
    if (!operator && !owner) throw fail(404, 'Tidak ditemukan')
    if (operator) return requirePlatformAdmin(c, () => checkConfiguration(c, next))
    return checkConfiguration(c, next)
  })
  const checkConfiguration = async (c: Ctx, next: () => Promise<void>) => {
    const origin = new URL(c.req.url).origin
    if (isManaged(c) && (!origin.startsWith('https://') || origin !== c.env.DRIVE_ORIGIN))
      throw fail(404, 'Tidak ditemukan')
    if (c.req.method !== 'GET' && c.req.header('Origin') !== origin) throw fail(403, 'Origin tidak valid')
    if (!c.env.DRIVE_CLIENT_ID || !c.env.DRIVE_CLIENT_SECRET || !c.env.DRIVE_KEY)
      throw fail(409, 'Konfigurasi Google Drive belum lengkap.')
    await next()
  }

  app.get('/', async (c) => {
    const { results } = await c.env.DB.prepare(
      'SELECT id, label, provider, status, priority, quota_limit_bytes, quota_used_bytes, quota_checked_at FROM storage_accounts WHERE 1=1' +
        accountScope(isManaged(c)) +
        ' ORDER BY priority, label',
    )
      .bind(...accountArgs(activeTenant(c), isManaged(c)))
      .all()
    return c.json(results)
  })

  app.post('/connect', async (c) => {
    const managed = isManaged(c)
    const { userId, sessionId } = await identity(c)
    const { accountId } = await readBody(c, z.object({ accountId: z.string().length(16).optional() }))
    if (
      accountId &&
      tenantScoped &&
      !(await c.env.DB.prepare('SELECT 1 FROM storage_accounts WHERE id=?' + accountScope(managed))
        .bind(accountId, ...accountArgs(activeTenant(c), managed))
        .first())
    )
      throw fail(404, 'Akun tidak ditemukan')
    const state = (isPortal(c) ? 'platform.' : '') + newToken()
    const hash = await sha256(state)
    const verifier = newToken()
    const key = await driveKey(c.env.DRIVE_KEY!)
    const now = Date.now()
    const db = c.env.DB
    await db.prepare('DELETE FROM storage_oauth_states WHERE expires_at <= ?').bind(now).run()
    const inserted = await db
      .prepare(
        'INSERT INTO storage_oauth_states SELECT ?,?,?,?,? WHERE (SELECT COUNT(*) FROM storage_oauth_states WHERE operator_id=?) < 8',
      )
      .bind(
        hash,
        userId,
        sessionId,
        await seal(
          key,
          'state:' + hash,
          JSON.stringify({
            verifier,
            accountId,
            managed,
            tenantId: tenantScoped ? activeTenant(c) : undefined,
          }),
        ),
        now + 600000,
        userId,
      )
      .run()
    if (!inserted.meta.changes) throw fail(429, 'Terlalu banyak permintaan. Coba lagi dalam 10 menit.')
    if (portalOnly) setCookie(c, flowCookie, portalFlowToken(c)!, {
      path: callback, secure: true, httpOnly: true, sameSite: 'Lax', maxAge: 600,
    })
    const params = new URLSearchParams({
      client_id: c.env.DRIVE_CLIENT_ID!,
      redirect_uri: c.env.DRIVE_ORIGIN + callback,
      scope,
      state,
      response_type: 'code',
      access_type: 'offline',
      prompt: 'select_account consent',
      code_challenge_method: 'S256',
      code_challenge: await sha256(verifier),
    })
    return c.json({ url: 'https://accounts.google.com/o/oauth2/v2/auth?' + params })
  })

  app.get('/callback', async (c) => {
    if (portalOnly) throw fail(404, 'Tidak ditemukan')
    const portal = isPortal(c)
    const { sessionId, userId, tenantId } = await identity(c)
    if (portal) deleteCookie(c, flowCookie, { path: callback, secure: true })
    const auth = c.get('auth')
    let dashboard = portal ? '/admin/penyimpanan' : mode === 'production' || canManageDrive(c.env, auth, new URL(c.req.url).origin) ? '/storage' : '/tenant-storage'
    const back = (result: string) => c.redirect(dashboard + '?drive=' + result)
    const hash = await sha256(c.req.query('state') || '')
    const db = c.env.DB
    const row = await db
      .prepare(
        'DELETE FROM storage_oauth_states WHERE state_hash=? AND operator_id=? AND session_hash=? AND expires_at>? RETURNING encrypted_verifier',
      )
      .bind(hash, userId, sessionId, Date.now())
      .first<{ encrypted_verifier: string }>()
    const code = c.req.query('code')
    if (!row) return back('failed')
    try {
      const key = await driveKey(c.env.DRIVE_KEY!)
      const {
        verifier,
        accountId,
        tenantId: startedTenant,
        managed: requestedManaged,
      } = JSON.parse(await unseal(key, 'state:' + hash, row.encrypted_verifier))
      if (portal && requestedManaged !== true) return back('failed')
      if (tenantScoped && startedTenant !== tenantId) return back('failed')
      const managed = mode === 'production' && requestedManaged === true
      if (managed) {
        if (!portal) {
          await requirePlatformAdmin(c, async () => {})
          dashboard = '/kuota-tenant'
        }
      }
      if (!code || c.req.query('error')) return back('failed')
      const tokens = await exchange(c.env, {
        grant_type: 'authorization_code',
        code,
        redirect_uri: c.env.DRIVE_ORIGIN + callback,
        code_verifier: verifier,
      })
      if (!tokens.refresh) return back('failed')
      const q = await about(tokens.access)
      if (accountId) {
        const match = await db
          .prepare(
            "SELECT id FROM storage_accounts WHERE id=? AND provider='gdrive' AND provider_subject=?" + accountScope(managed),
          )
          .bind(accountId, q.subject, ...accountArgs(tenantId, managed))
          .first()
        if (!match) return back('mismatch')
      }
      const encrypted = await seal(key, 'drive:' + q.subject, tokens.refresh)
      const now = Date.now()
      const id = newId()
      const account = db
        .prepare(
          `INSERT INTO storage_accounts
      (id, provider, provider_subject, label, encrypted_refresh_token, quota_limit_bytes, quota_used_bytes, quota_checked_at, created_at, updated_at${mode === 'production' ? ', platform_managed' : ''})
      VALUES (?, 'gdrive', ?, ?, ?, ?, ?, ?, ?, ?${mode === 'production' ? (managed ? ', 1' : ', 0') : ''})
      ON CONFLICT(provider, provider_subject) DO UPDATE SET
        encrypted_refresh_token=excluded.encrypted_refresh_token,
        quota_limit_bytes=excluded.quota_limit_bytes, quota_used_bytes=excluded.quota_used_bytes,
        quota_checked_at=excluded.quota_checked_at, updated_at=excluded.updated_at, sync_started_at=NULL,
        status=CASE WHEN status='paused' OR resume_paused=1 THEN 'paused' ELSE 'active' END, resume_paused=0
      ${tenantScoped ? 'WHERE 1=1' + accountScope(managed) : ''}`,
        )
        .bind(id, q.subject, q.label, encrypted, q.limit, q.used, now, now, now, ...accountArgs(tenantId, managed))
      if (tenantScoped && !managed) {
        const [saved] = await db.batch([
          account,
          db
            .prepare(
              `INSERT INTO ${ownership}(account,tenant) SELECT id,? FROM storage_accounts WHERE id=?`,
            )
            .bind(tenantId, id),
        ])
        if (!saved.meta.changes) return back('mismatch')
      } else if (!(await account.run()).meta.changes) return back('mismatch')
      record(c, 'storage.connected')
      return back('ok')
    } catch {
      return back('failed')
    }
  })

  app.post('/:id/settings', async (c) => {
    const { label, priority, paused } = await readBody(
      c,
      z.object({
        label: z.string().trim().min(1).max(100),
        priority: z.number().int().min(1).max(999),
        paused: z.boolean(),
      }),
    )
    const result = await c.env.DB.prepare(
      `UPDATE storage_accounts SET label=?, priority=?,
    status=CASE WHEN status='reauth_required' THEN status ELSE ? END,
    resume_paused=CASE WHEN status='reauth_required' THEN ? ELSE 0 END, updated_at=? WHERE id=?` + accountScope(isManaged(c)),
    )
      .bind(
        label,
        priority,
        paused ? 'paused' : 'active',
        paused ? 1 : 0,
        Date.now(),
        c.req.param('id'),
        ...accountArgs(activeTenant(c), isManaged(c)),
      )
      .run()
    if (!result.meta.changes) throw fail(404, 'Akun tidak ditemukan')
    record(c, 'storage.settings')
    return c.json({ ok: true })
  })

  app.post('/:id/sync', async (c) => {
    const id = c.req.param('id')
    const db = c.env.DB
    const start = Date.now()
    const row = await db
      .prepare(
        `UPDATE storage_accounts SET sync_started_at=?
    WHERE id=? AND (sync_started_at IS NULL OR sync_started_at<?) AND status!='reauth_required' ${accountScope(isManaged(c))}
    RETURNING encrypted_refresh_token, provider_subject`,
      )
      .bind(start, id, start - 30000, ...accountArgs(activeTenant(c), isManaged(c)))
      .first<{ encrypted_refresh_token: string; provider_subject: string }>()
    if (!row) throw fail(409, 'Periksa akun atau tunggu 30 detik sebelum sinkronisasi berikutnya.')
    const context = 'drive:' + row.provider_subject
    try {
      const key = await driveKey(c.env.DRIVE_KEY!)
      const tokens = await exchange(c.env, {
        grant_type: 'refresh_token',
        refresh_token: await unseal(key, context, row.encrypted_refresh_token),
      })
      const q = await about(tokens.access)
      if (q.subject !== row.provider_subject) throw new Reconnect()
      const encrypted = tokens.refresh
        ? await seal(key, context, tokens.refresh)
        : row.encrypted_refresh_token
      const now = Date.now()
      const updated = await db
        .prepare(
          `UPDATE storage_accounts SET encrypted_refresh_token=?, quota_limit_bytes=?,
      quota_used_bytes=?, quota_checked_at=?, updated_at=? WHERE id=? AND sync_started_at=?`,
        )
        .bind(encrypted, q.limit, q.used, now, now, id, start)
        .run()
      if (!updated.meta.changes) throw new Error('Stale sync')
      record(c, 'storage.synced')
      return c.json({ ok: true })
    } catch (err) {
      if (err instanceof Reconnect) {
        await db
          .prepare(
            "UPDATE storage_accounts SET resume_paused=(status='paused'), status='reauth_required', updated_at=? WHERE id=? AND sync_started_at=?",
          )
          .bind(Date.now(), id, start)
          .run()
        record(c, 'storage.reauth_required')
        return c.json({ ok: false })
      }
      throw fail(409, 'Sinkronisasi gagal. Kuota terakhir tetap tersimpan.')
    }
  })

  return app
}
export default storageRoutes()
