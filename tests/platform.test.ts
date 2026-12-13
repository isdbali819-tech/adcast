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
