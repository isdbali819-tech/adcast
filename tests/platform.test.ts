import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { Hono } from 'hono'
import { storageRoutes } from '../src/worker/routes/storage'
import type { AppEnv, Bindings } from '../src/worker/env'
import { hashPassword, sha256, totpAt } from '../src/worker/lib/crypto'
import productionAuth from '../src/worker/routes/auth'
import platform from '../src/worker/routes/platform'
import billing, { midtransWebhook } from '../src/worker/routes/billing'
import { tenantPlan } from '../src/worker/lib/plan'
import { PLANS } from '../src/shared/plans'

const origin = 'https://stage.example'
let db: DatabaseSync
let env: Bindings

beforeEach(async () => {
  db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(`INSERT INTO users(id,email,name,password_hash,created_at) VALUES ('op','op@example.org','Operator','',0);
    INSERT INTO tenants(id,name,created_at) VALUES ('t','Test',0), ('other','Other',0);
    INSERT INTO roles(id,tenant_id,name,is_owner,created_at) VALUES ('r','t','Owner',1,0);
    INSERT INTO memberships VALUES ('t','op','r',0);`)
  db.prepare('INSERT INTO sessions VALUES (?,?,?,0,0,?)')
    .run(await sha256('one'), 'op', 't', Date.now() + 600000)
  env = {
    ADMIN_EMAILS: 'op@example.org',
    DB: {
      async batch(statements: { run: () => Promise<unknown> }[]) {
        db.exec('BEGIN')
        try {
          const results = []
          for (const statement of statements) results.push(await statement.run())
          db.exec('COMMIT')
          return results
        } catch (error) {
          db.exec('ROLLBACK')
          throw error
        }
      },
      prepare(sql: string) {
        const stmt = db.prepare(sql)
        const bound = (...args: string[]) => ({
          first: async () => stmt.get(...args),
          run: async () => ({ meta: stmt.run(...args) }),
          all: async () => ({ results: stmt.all(...args) }),
        })
        return { ...bound(), bind: bound }
      },
    },
  } as unknown as Bindings
})

afterEach(() => {
  vi.unstubAllGlobals()
  db.close()
})

it('requires an independent platform session with password and a fresh authenticator code', async () => {
  const password = 'portal-test-password'
  const secret = 'JBSWY3DPEHPK3PXP'
  db.prepare('UPDATE users SET password_hash=?,totp_secret=?,totp_enabled=1 WHERE id=?')
    .run(await hashPassword(password), secret, 'op')
  const code = await totpAt(secret, Math.floor(Date.now() / 30_000))
  const request = (path: string, cookie = '', body?: object) => platform.request(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }, env)
  const login = (code: string, cookie = '') => request('/login', cookie, { email: 'op@example.org', password, code })

  expect((await request('/overview', 'adcast_session=one')).status).toBe(401)
  expect((await login(code === '000000' ? '999999' : '000000')).status).toBe(401)
  const signed = await login(code)
  expect(signed.status).toBe(200)
  const header = signed.headers.get('set-cookie')!
  expect(header).toMatch(/HttpOnly/i)
  expect(header).toMatch(/Secure/i)
  expect(header).toMatch(/SameSite=Strict/i)
  expect(header).toContain('Path=/api/platform/portal')
  const cookie = header.split(';')[0]
  expect(cookie).toMatch(/^adcast_platform_session=/)
  expect((await login(code, cookie)).status).toBe(401)
  expect((await productionAuth.request(origin + '/me', { headers: { Cookie: cookie } }, env)).status).toBe(401)
  const overview = await request('/overview', cookie)
  expect(await overview.json()).toMatchObject({ counts: { tenants: 2 }, storage: { driveBytes: 0 } })
  env.ADMIN_EMAILS = ''
  expect((await request('/overview', cookie)).status).toBe(401)
  env.ADMIN_EMAILS = 'op@example.org'
  expect((await request('/logout', cookie + '; adcast_session=one', {})).status).toBe(200)
  expect((await request('/overview', cookie)).status).toBe(401)
  expect((await productionAuth.request(origin + '/me', { headers: { Cookie: 'adcast_session=one' } }, env)).status).toBe(200)
})

it('uses platform credentials for cross-tenant quota and payment actions and records the actor', async () => {
  const password = 'portal-operations-password'
  const secret = 'JBSWY3DPEHPK3PXP'
  const now = Date.now()
  db.prepare('UPDATE users SET password_hash=?,totp_secret=?,totp_enabled=1 WHERE id=?')
    .run(await hashPassword(password), secret, 'op')
  db.prepare(`INSERT INTO orders
    (id,tenant_id,plan,months,days,price,unique_code,amount,created_at,expires_at,claimed_at)
    VALUES ('purchase','other','pro',1,30,100000,23,100023,?,?,?)`)
    .run(now, now + 600000, now)
  const tasks: Promise<unknown>[] = []
  const request = (path: string, method: string, cookie = '', body?: object) => platform.request(origin + path, {
    method,
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env, { waitUntil(p: Promise<unknown>) { tasks.push(p) } } as ExecutionContext)

  const tenantCookie = 'adcast_session=one'
  expect((await request('/tenants', 'GET', tenantCookie)).status).toBe(401)
  expect((await request('/tenants/other/quota', 'PUT', tenantCookie, { limitMiB: 50 })).status).toBe(401)
  expect((await request('/orders/purchase/confirm', 'POST', tenantCookie)).status).toBe(401)

  const code = await totpAt(secret, Math.floor(now / 30_000))
  const signed = await request('/login', 'POST', '', { email: 'op@example.org', password, code })
  expect(signed.status).toBe(200)
  const cookie = signed.headers.get('set-cookie')!.split(';')[0]
  const orders = await request('/orders?tenant=other', 'GET', cookie)
  expect(await orders.json()).toMatchObject([{ id: 'purchase' }])
  expect(await (await request('/orders?tenant=t', 'GET', cookie)).json()).toEqual([])
  const emailSearch = await request('/tenants?search=op%40example.org', 'GET', cookie)
  expect(await emailSearch.json()).toMatchObject({ items: [{ id: 't', ownerEmail: 'op@example.org' }] })
  const tenants = await request('/tenants?search=Other', 'GET', cookie)
  expect(await tenants.json()).toMatchObject({ items: [{ id: 'other', name: 'Other' }], hasMore: false })
  expect((await request('/tenants/other/quota', 'PUT', cookie, { limitMiB: 50 })).status).toBe(200)
  expect((await request('/orders/purchase/confirm', 'POST', cookie)).status).toBe(200)
  expect((await request('/orders/purchase/confirm', 'POST', cookie)).status).toBe(409)
  await Promise.all(tasks)
  const detail = await request('/tenants/other', 'GET', cookie)
  expect(await detail.json()).toMatchObject({
    tenant: { id: 'other', plan: 'pro', overrideBytes: 50 * 1024 ** 2 },
    payments: [{ id: 'purchase', status: 'paid' }],
    audit: expect.arrayContaining([
      expect.objectContaining({ actor: 'Operator', action: 'billing.paid' }),
      expect.objectContaining({ actor: 'Operator', action: 'storage.quota_updated' }),
    ]),
  })
  expect(db.prepare("SELECT COUNT(*) AS count FROM audit_logs WHERE tenant_id='other'").get()?.count).toBe(2)
  expect(db.prepare("SELECT plan FROM tenants WHERE id='t'").get()?.plan).not.toBe('pro')
})

it('lists only managed Drive accounts and audits valid assignment changes without rewriting media', async () => {
  const password = 'portal-storage-password'
  const secret = 'JBSWY3DPEHPK3PXP'
  db.prepare('UPDATE users SET password_hash=?,totp_secret=?,totp_enabled=1 WHERE id=?')
    .run(await hashPassword(password), secret, 'op')
  db.exec(`INSERT INTO storage_accounts
    (id,provider,provider_subject,label,encrypted_refresh_token,status,platform_managed,created_at,updated_at)
    VALUES ('managed000000001','gdrive','first','Managed','secret','active',1,0,0),
      ('managed000000002','gdrive','second','Reconnect','secret','reauth_required',1,0,0),
      ('private000000001','gdrive','third','Private','secret','active',0,0,0);
    INSERT INTO media (id,tenant_id,kind,title,status,size,r2_key,drive_account,drive_file,created_at)
    VALUES ('m','other','file','Naya','ready',123,'r2','managed000000001','drive',0)`)
  const request = (path: string, method: string, cookie = '', body?: object) => platform.request(origin + path, {
    method,
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: body === undefined ? undefined : JSON.stringify(body),
  }, env)
  expect((await request('/storage/accounts', 'GET', 'adcast_session=one')).status).toBe(401)
  const signed = await request('/login', 'POST', '', {
    email: 'op@example.org', password, code: await totpAt(secret, Math.floor(Date.now() / 30_000)),
  })
  const cookie = signed.headers.get('set-cookie')!.split(';')[0]
  db.exec("INSERT INTO tenant_storage_limits (tenant_id,limit_bytes) VALUES ('other',123),('t',0)")
  for (const path of ['/attention', '/activity']) {
    expect((await request(path, 'GET', 'adcast_session=one')).status).toBe(401)
  }
  const attention = await request('/attention', 'GET', cookie)
  expect(await attention.json()).toEqual({
    tenants: [{ id: 'other', name: 'Other', usedBytes: 123, limitBytes: 123 }],
    hasMore: false, drives: 1, payments: 0,
  })
  const assign = (account: string | null) => request('/tenants/other/managed-drive', 'PUT', cookie, { account })
  expect((await assign('private000000001')).status).toBe(409)
  expect((await assign('managed000000001')).status).toBe(409)
  env.DRIVE_HYBRID_ENABLED = '1'
  expect((await assign('managed000000002')).status).toBe(409)
  expect((await assign('managed000000001')).status).toBe(200)
  expect((await assign('managed000000001')).status).toBe(200)
  const accounts = await (await request('/storage/accounts', 'GET', cookie)).json()
  expect(accounts).toMatchObject([
    { id: 'managed000000001', mediaBytes: 123, assignedTenants: 1 },
    { id: 'managed000000002', status: 'reauth_required' },
  ])
  expect(JSON.stringify(accounts)).not.toContain('secret')
  expect((await assign(null)).status).toBe(200)
  const activity = await request('/activity', 'GET', cookie)
  expect(await activity.json()).toMatchObject({ hasMore: false, items: [
    { tenantId: 'other', actor: 'Operator', action: 'storage.assignment_updated' },
    { tenantId: 'other', actor: 'Operator', action: 'storage.assignment_updated' },
  ] })
  const location = await (await request('/tenants/other/media-storage', 'GET', cookie)).json()
  expect(location).toMatchObject({ items: [{ title: 'Naya', source: 'drive', hasDrive: 1, hasR2: 1 }] })
  expect(db.prepare("SELECT detail FROM audit_logs WHERE tenant_id='other' ORDER BY rowid").all()).toEqual([
    { detail: '{"before":null,"after":"managed000000001"}' },
    { detail: '{"before":"managed000000001","after":null}' },
  ])
})

it('accepts passwords for allowlisted admins without 2FA and revokes their session when 2FA is enabled', async () => {
  const password = 'portal-password-only'
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(await hashPassword(password), 'op')
  const login = () => platform.request(origin + '/login', {
    method: 'POST',
    headers: { Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: 'op@example.org', password }),
  }, env)
  env.ADMIN_EMAILS = ''
  expect((await login()).status).toBe(401)
  env.ADMIN_EMAILS = 'op@example.org'
  const signed = await login()
  expect(signed.status).toBe(200)
  const Cookie = signed.headers.get('set-cookie')!.split(';')[0]
  const me = () => platform.request(origin + '/me', { headers: { Cookie } }, env)
  expect((await me()).status).toBe(200)
  db.exec("UPDATE users SET totp_enabled=1,totp_secret='JBSWY3DPEHPK3PXP' WHERE id='op'")
  expect((await me()).status).toBe(401)
  expect((await login()).status).toBe(401)
})

it('connects a global Drive from the platform portal with the existing callback and a single-use state', async () => {
  Object.assign(env, {
    DRIVE_ORIGIN: origin, DRIVE_KEY: 'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    DRIVE_CLIENT_ID: 'qa-client', DRIVE_CLIENT_SECRET: 'qa-secret', DRIVE_HYBRID_ENABLED: '1',
  })
  const password = 'portal-drive-password'
  db.prepare('UPDATE users SET password_hash=? WHERE id=?').run(await hashPassword(password), 'op')
  const app = new Hono<AppEnv>()
  app.route('/api/storage', storageRoutes('production'))
  app.route('/api/platform/portal/drive', storageRoutes('production', true))
  app.route('/api/platform/portal', platform)
  const request = (path: string, cookie: string, body?: object) => app.request(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }, env)
  const signed = await request('/api/platform/portal/login', '', { email: 'op@example.org', password })
  const platformCookie = signed.headers.get('set-cookie')!.split(';')[0]
  const connect = '/api/platform/portal/drive/connect'
  expect((await request(connect, 'adcast_session=one', {})).status).toBe(401)
  const start = await request(connect, platformCookie, {})
  const flowHeader = start.headers.get('set-cookie')!
  expect(flowHeader).toContain('Path=/api/storage/callback')
  expect(flowHeader).toContain('SameSite=Lax')
  const url = new URL((await start.json() as { url: string }).url)
  expect(url.searchParams.get('redirect_uri')).toBe(origin + '/api/storage/callback')
  expect(url.searchParams.get('code_challenge_method')).toBe('S256')
  const callback = '/api/storage/callback?' + new URLSearchParams({ state: url.searchParams.get('state')!, code: 'mock-code' })
  expect((await request(callback, '')).status).toBe(401)
  const fetchGoogle = vi.fn()
    .mockResolvedValueOnce(Response.json({ access_token: 'access', refresh_token: 'refresh' }))
    .mockResolvedValueOnce(Response.json({
      user: { permissionId: 'subject', emailAddress: 'managed@example.org' },
      storageQuota: { limit: '1000', usage: '10' },
    }))
  vi.stubGlobal('fetch', fetchGoogle)
  const cookie = flowHeader.split(';')[0]
  expect((await request(callback, cookie)).headers.get('location')).toBe('/admin/penyimpanan?drive=ok')
  expect((await request(callback, cookie)).headers.get('location')).toBe('/admin/penyimpanan?drive=failed')
  expect(fetchGoogle).toHaveBeenCalledTimes(2)
  expect(db.prepare('SELECT label,platform_managed,quota_limit_bytes FROM storage_accounts').get())
    .toMatchObject({ label: 'managed@example.org', platform_managed: 1, quota_limit_bytes: 1000 })
  expect(db.prepare('SELECT COUNT(*) AS total FROM drive_tenants').get()).toMatchObject({ total: 0 })
})

it('gates live orders, verifies settlement from production API and activates only the paying tenant once', async () => {
  env.MIDTRANS_MODE = 'production'
  env.MIDTRANS_PRODUCTION_SERVER_KEY = 'synthetic-production-key'
  env.MIDTRANS_SANDBOX_SERVER_KEY = 'synthetic-sandbox-key'
  const tasks: Promise<unknown>[] = []
  const ctx = { waitUntil(p: Promise<unknown>) { tasks.push(p) } } as ExecutionContext
  const app = new Hono<AppEnv>()
  app.route('/billing', billing)
  app.route('/notification', midtransWebhook)
  const post = (path: string, body: object = {}) => app.request(origin + path, {
    method: 'POST', headers: { Cookie: 'adcast_session=one', 'Content-Type': 'application/json' }, body: JSON.stringify(body),
  }, env, ctx)
  expect((await post('/billing/orders', { plan: 'pro', months: 1 })).status).toBe(400)
  env.MIDTRANS_LIVE_ENABLED = '1'
  db.exec("INSERT INTO tenant_storage_limits (tenant_id,limit_bytes) VALUES ('t',123)")
  const created = await post('/billing/orders', { plan: 'pro', months: 1 })
  expect(created.status).toBe(200)
  const { id } = await created.json() as { id: string }
  expect(db.prepare('SELECT payment_environment FROM orders WHERE id=?').get(id)?.payment_environment).toBe('production')
  const amount = db.prepare('SELECT amount FROM orders WHERE id=?').get(id)?.amount
  const mock = vi.fn(async (url: string, init: RequestInit) => {
    expect(init.headers).toMatchObject({ Authorization: 'Basic ' + btoa('synthetic-production-key:') })
    if (url === 'https://app.midtrans.com/snap/v1/transactions') {
      expect(JSON.parse(String(init.body)).enabled_payments).toEqual(['other_qris','bni_va','echannel'])
      return Response.json({ redirect_url: 'https://app.midtrans.com/snap/v2/vtweb/test' })
    }
    expect(url).toBe('https://api.midtrans.com/v2/' + id + '/status')
    return Response.json({ order_id: id, gross_amount: String(amount) + '.00', currency: 'IDR', payment_type: 'qris', transaction_status: status })
  })
  let status = 'pending'
  vi.stubGlobal('fetch', mock)
  expect((await post('/billing/orders/' + id + '/checkout')).status).toBe(200)
  env.MIDTRANS_LIVE_ENABLED = '0'
  const notify = () => post('/notification', { order_id: id, transaction_status: 'settlement' })
  expect(await (await notify()).json()).toMatchObject({ status: 'pending' })
  expect((await tenantPlan(env.DB, 't')).id).not.toBe('pro')
  status = 'settlement'
  expect(await (await notify()).json()).toMatchObject({ status: 'paid' })
  const first = await tenantPlan(env.DB, 't')
  expect(first.id).toBe('pro')
  expect(first.rules).toEqual({ ...PLANS.pro, maxStorage: PLANS.pro.maxStorage + 123 })
  expect(await (await notify()).json()).toMatchObject({ status: 'paid' })
  expect((await tenantPlan(env.DB, 't')).expiresAt).toBe(first.expiresAt)
  expect((await tenantPlan(env.DB, 'other')).id).not.toBe('pro')
  await Promise.all(tasks)
  expect(db.prepare("SELECT COUNT(*) AS n FROM audit_logs WHERE action='billing.paid'").get()?.n).toBe(1)
})
