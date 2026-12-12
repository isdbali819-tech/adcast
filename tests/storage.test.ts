import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import storage from '../src/worker/routes/storage'
import { newToken, sha256 } from '../src/worker/lib/crypto'
import { driveKey, seal, unseal } from '../src/worker/lib/drive'
import type { Bindings } from '../src/worker/env'

const origin = 'https://stage.example'
let db: DatabaseSync
let env: Bindings
const google = vi.fn()
beforeEach(async () => {
  db = new DatabaseSync(':memory:')
  for (const file of readdirSync('migrations').sort()) db.exec(readFileSync('migrations/' + file, 'utf8'))
  db.exec(`INSERT INTO users(id,email,name,password_hash,created_at) VALUES ('op','op@example.org','Operator','',0);
    INSERT INTO tenants(id,name,created_at) VALUES ('t','Test',0), ('other','Other',0);
    INSERT INTO roles(id,tenant_id,name,is_owner,created_at) VALUES ('r','t','Owner',1,0),('s','other','Owner',1,0);
    INSERT INTO memberships VALUES ('t','op','r',0), ('other','op','s',0);`)
  for (const token of ['one','two','cross']) {
    db.prepare('INSERT INTO sessions VALUES (?,?,?,0,0,?)').run(await sha256(token), 'op', token === 'cross' ? 'other' : 't', Date.now()+600000)
  }
  env = {
    DRIVE_OPERATOR: 'op:t', ADMIN_EMAILS: 'op@example.org', DRIVE_ORIGIN: origin,
    DRIVE_KEY: newToken(), DRIVE_CLIENT_ID: 'mock', DRIVE_CLIENT_SECRET: 'mock',
    DB: { prepare(sql: string) {
      const stmt = db.prepare(sql)
      const bound = (...args: string[]) => ({
        first: async () => stmt.get(...args),
        run: async () => ({ meta: stmt.run(...args) }),
        all: async () => ({ results: stmt.all(...args) }),
      })
      return { ...bound(), bind: bound }
    } },
  } as unknown as Bindings
  vi.stubGlobal('fetch', google.mockReset())
})
afterEach(() => { vi.unstubAllGlobals(); db.close() })

function request(path: string, token = 'one', body?: object, source = origin) {
  return storage.request(origin + path, {
    method: body ? 'POST' : 'GET', body: JSON.stringify(body),
    headers: { Cookie: 'adcast_session=' + token, Origin: source, 'Content-Type': 'application/json' },
  }, env, { waitUntil() {} } as ExecutionContext)
}

let lastChallenge: string | null
async function start(accountId?: string) {
  const { url } = await (await request('/connect', 'one', { accountId })).json() as { url: string }
  const params = new URL(url).searchParams
  lastChallenge = params.get('code_challenge')
  expect(params.get('scope')).toBe('https://www.googleapis.com/auth/drive.file')
  expect(params.get('code_challenge_method')).toBe('S256')
  return '/callback?code=test&state=' + params.get('state')
}

async function link(subject: string) {
  google.mockResolvedValueOnce(Response.json({ refresh_token: 'mock-refresh', access_token: 'mock-access' }))
    .mockResolvedValueOnce(Response.json({ user: { permissionId: subject }, storageQuota: { usage: '20', limit: '100' } }))
  expect((await request(await start())).headers.get('location')).toBe('/storage?drive=ok')
}

it('rejects anonymous, other tenants, foreign origins, non-admins and disabled configuration', async () => {
  expect((await request('/', 'missing')).status).toBe(401)
  expect((await request('/', 'cross')).status).toBe(404)
  expect((await request('/connect','one',{},'https://other.example')).status).toBe(403)
  env.ADMIN_EMAILS = ''
  expect((await request('/')).status).toBe(404)
  env.ADMIN_EMAILS = 'op@example.org'
  delete env.DRIVE_OPERATOR
  expect((await request('/')).status).toBe(404)
})

it('binds one-time consent to session and expiry, including denial', async () => {
  const url = await start()
  await request(url, 'two')
  expect(google).not.toHaveBeenCalled()
  await request(url + '&error=access_denied')
  await request(url)
  const expired = await start()
  db.exec('UPDATE storage_oauth_states SET expires_at=0')
  await request(expired)
  expect(google).not.toHaveBeenCalled()
})

it('authenticates ciphertext and prevents swapping account tokens', async () => {
  const key = await driveKey(newToken())
  const encrypted = await seal(key, 'first', 'private')
  expect(await unseal(key, 'first', encrypted)).toBe('private')
  await expect(unseal(key, 'other', encrypted)).rejects.toThrow()
  await expect(unseal(key, 'first', encrypted.slice(0,-3))).rejects.toThrow()
})

it('keeps distinct accounts, deduplicates reconnects and exposes only safe fields', async () => {
  await link('first')
  await link('second')
  await link('first')
  const response = await request('/')
  expect(response.headers.get('cache-control')).toBe('no-store')
  const list = await response.text()
  expect(JSON.parse(list)).toHaveLength(2)
  expect(list).not.toMatch(/token|provider_subject|mock-/)
  expect(JSON.stringify(db.prepare('SELECT * FROM storage_accounts').all())).not.toContain('mock-refresh')
})

it('syncs quota, throttles repeats, handles revocation and preserves pause after consent', async () => {
  await link('first')
  const account = () => db.prepare('SELECT * FROM storage_accounts').get()!
  const path = '/' + account().id
  await request(path + '/settings', 'one', { label: 'Archive', paused: true, priority: 2 })
  google.mockResolvedValueOnce(Response.json({ access_token: 'temporary' }))
    .mockResolvedValueOnce(Response.json({ user: { permissionId: 'first' }, storageQuota: { usage: '44' } }))
  expect((await request(path + '/sync', 'one', {})).status).toBe(200)
  expect(account()).toMatchObject({ quota_used_bytes: 44, quota_limit_bytes: null })
  expect((await request(path + '/sync', 'one', {})).status).toBe(409)
  db.exec('UPDATE storage_accounts SET sync_started_at=NULL')
  google.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
  await request(path + '/sync', 'one', {})
  expect(account().status).toBe('reauth_required')
  await link('first')
  expect(account()).toMatchObject({ status: 'paused', priority: 2, label: 'Archive' })
})

it('verifies PKCE, rejects replay and keeps the last quota on a transient error', async () => {
  const url = await start()
  const stored = db.prepare('SELECT * FROM storage_oauth_states').get()!
  google.mockResolvedValueOnce(Response.json({ access_token: 'a', refresh_token: 'r' }))
    .mockResolvedValueOnce(Response.json({ user: { permissionId: 'p' }, storageQuota: { usage: '7' } }))
  expect((await request(url)).headers.get('location')).toBe('/storage?drive=ok')
  const verifier = google.mock.calls[0][1].body.get('code_verifier')
  expect(await sha256(verifier)).toBe(lastChallenge)
  expect(stored.encrypted_verifier).not.toBe(verifier)
  expect((await request(url)).headers.get('location')).toBe('/storage?drive=failed')
  expect(google).toHaveBeenCalledTimes(2)
  const id = db.prepare('SELECT id FROM storage_accounts').get()!.id
  google.mockResolvedValueOnce(Response.json({}, { status: 503 }))
  expect((await request('/' + id + '/sync', 'one', {})).status).toBe(409)
  expect(db.prepare('SELECT * FROM storage_accounts').get()).toMatchObject({ status: 'active', quota_used_bytes: 7 })
})

it('does not link a different Google identity during reconnect', async () => {
  await link('expected')
  const account = db.prepare('SELECT * FROM storage_accounts').get()!
  const url = await start(String(account.id))
  google.mockResolvedValueOnce(Response.json({ access_token: 'a', refresh_token: 'r' }))
    .mockResolvedValueOnce(Response.json({ user: { permissionId: 'other' }, storageQuota: { usage: '7' } }))
  expect((await request(url)).headers.get('location')).toBe('/storage?drive=mismatch')
  expect(db.prepare('SELECT * FROM storage_accounts').all()).toEqual([account])
})
