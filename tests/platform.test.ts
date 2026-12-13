import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it } from 'vitest'
import type { Bindings } from '../src/worker/env'
import { hashPassword, sha256, totpAt } from '../src/worker/lib/crypto'
import productionAuth from '../src/worker/routes/auth'
import platform from '../src/worker/routes/platform'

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

afterEach(() => db.close())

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
