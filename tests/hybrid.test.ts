import productionAuth from '../src/worker/routes/auth'
import { storageRoutes } from '../src/worker/routes/storage'
import { mediaFiles, playerApi } from '../src/worker/routes/player'
import tenantAdmin from '../src/worker/routes/admin'
import { purgeDriveUploads } from '../src/worker/lib/purge'
import productionQuota from '../src/worker/routes/storage-quota'
import productionMedia from '../src/worker/routes/media'
import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import stage from '../staging/worker'
import { access, chunk, reserve, interval, sweep } from '../staging/videos'
import { hashPassword, newToken, sha256 } from '../src/worker/lib/crypto'
import { driveEnabledForTenant, driveKey, seal } from '../src/worker/lib/drive'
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
  for (const token of ['one', 'two', 'cross']) {
    db.prepare('INSERT INTO sessions VALUES (?,?,?,0,0,?)').run(
      await sha256(token),
      'op',
      token === 'cross' ? 'other' : 't',
      Date.now() + 600000,
    )
  }
  env = {
    DRIVE_OPERATOR: 'op:t',
    ADMIN_EMAILS: 'op@example.org',
    DRIVE_ORIGIN: origin,
    DRIVE_KEY: newToken(),
    DRIVE_CLIENT_ID: 'mock',
    DRIVE_CLIENT_SECRET: 'mock',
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
  vi.stubGlobal('fetch', google.mockReset())
})
afterEach(() => {
  vi.unstubAllGlobals()
  db.close()
})

const data = {
  name: 'demo.mp4',
  size: chunk + 160,
  mime: 'video/mp4',
  mode: 'auto',
  fingerprint: 'b'.repeat(64),
} as const
beforeEach(async () => {
  db.exec(readFileSync('staging/videos.sql', 'utf8'))
  db.exec(readFileSync('staging/monitor.sql', 'utf8'))
  db.exec(readFileSync('staging/quota.sql', 'utf8'))
  db.exec(readFileSync('staging/drive-tenants.sql', 'utf8'))
  db.exec("INSERT INTO stage_tenant_quotas VALUES ('t',2147483648),('other',2147483648)")
  env.MEDIA = {} as R2Bucket
  db.prepare(
    "INSERT INTO storage_accounts(id,provider,provider_subject,label,encrypted_refresh_token,status,quota_limit_bytes,quota_used_bytes,quota_checked_at,created_at,updated_at) VALUES ('drive','gdrive','sub','Test',?,'active',?,0,0,0,0)",
  ).run(await seal(await driveKey(env.DRIVE_KEY!), 'drive:sub', 'test-refresh'), data.size)
  db.exec("INSERT INTO stage_drive_tenants VALUES ('drive','t')")
})
const req = (path = '', method = 'GET', body?: BodyInit, headers: Record<string, string> = {}) =>
  stage.request(
    origin + '/api/videos' + path,
    { method, body, headers: { Cookie: 'adcast_session=one', Origin: origin, ...headers } },
    env,
  )
it('isolates tenants, unauthenticated clients and foreign origins', async () => {
  expect((await req('', 'GET', undefined, { Cookie: '' })).status).toBe(401)
  expect(await (await req('', 'GET', undefined, { Cookie: 'adcast_session=cross' })).json()).toEqual([])
  expect((await req('', 'POST', '{}', { Origin: 'https://other.example' })).status).toBe(404)
  const row = await reserve(env, 'other', data)
  expect((await req('/' + row.id, 'DELETE')).status).toBe(409)
  expect(await (await req()).json()).toEqual([])
})
it('reserves the last Drive slot once and applies the shared R2 cap', async () => {
  const rows = await Promise.all([reserve(env, 't', data), reserve(env, 't', data)])
  expect(rows.map((r) => r.account)).toEqual(['drive', null])
  await expect(reserve(env, 't', { ...data, mode: 'drive' })).rejects.toThrow()
  await reserve(env, 't', { ...data, mode: 'r2', size: 500 * 1024 ** 2 })
  await reserve(env, 'other', { ...data, mode: 'r2', size: 500 * 1024 ** 2 })
  await expect(reserve(env, 't', { ...data, mode: 'r2', size: 20 * 1024 ** 2 })).rejects.toThrow()
})
it('keeps the tenant cap when Drive has plenty of room', async () => {
  db.exec('UPDATE storage_accounts SET quota_limit_bytes=99999999999')
  for (let i = 0; i < 4; i++) await reserve(env, 't', { ...data, size: 500 * 1024 ** 2 })
  await expect(reserve(env, 't', { ...data, size: 49 * 1024 ** 2 })).rejects.toThrow()
})
it('falls back only before upload and cleans stale R2 reservations', async () => {
  google.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
  const abort = vi.fn(async () => {}),
    del = vi.fn(async () => {})
  Object.assign(env.MEDIA, {
    createMultipartUpload: async () => ({ uploadId: 'test' }),
    resumeMultipartUpload: () => ({ abort }),
    delete: del,
  })
  const start = await req('', 'POST', JSON.stringify(data), { 'Content-Type': 'application/json' })
  expect(await start.json()).toMatchObject({ provider: 'R2' })
  expect(db.prepare('SELECT status FROM storage_accounts').get()?.status).toBe('reauth_required')
  db.exec('UPDATE stage_videos SET touched=0')
  await sweep(env, 't')
  expect(abort).toHaveBeenCalledOnce()
  expect(del).toHaveBeenCalledOnce()
  expect(db.prepare('SELECT * FROM stage_videos').get()).toBeUndefined()
})
it('resumes Drive from the acknowledged offset, streams a private range and deletes', async () => {
  const url = 'https://www.googleapis.com/upload/drive/v3/files?upload_id=private'
  google.mockImplementation(async (target: string, options: RequestInit) => {
    if (target.includes('oauth2.googleapis.com')) return Response.json({ access_token: 'access' })
    if (target.includes('generateIds')) return Response.json({ ids: ['remote'] })
    if (options.method === 'POST') return new Response(null, { headers: { Location: url } })
    if (options.method === 'DELETE') return new Response(null, { status: 204 })
    if (target === url) {
      const range = new Headers(options.headers).get('Content-Range')
      if (range === 'bytes ' + chunk + '-' + (data.size - 1) + '/' + data.size)
        return Response.json({ id: 'remote', size: String(data.size), mimeType: 'video/mp4' })
      return new Response(null, { status: 308, headers: { Range: 'bytes=0-' + (chunk - 1) } })
    }
    return new Response('abc', { status: 206, headers: { 'Content-Range': 'bytes 4-6/' + data.size } })
  })
  const start = await req('', 'POST', JSON.stringify(data), { 'Content-Type': 'application/json' })
  const v = (await start.json()) as any
  expect(v.provider).toBe('Drive')
  const path = '/' + v.id
  expect(JSON.stringify(await (await req()).json())).not.toMatch(/private|refresh|remote|access_token/)
  expect((await req(path + '/play')).status).toBe(404)
  const bytes = new Uint8Array(chunk)
  const put = (n: number, b: Uint8Array) =>
    req(path, 'PUT', b, { 'Content-Length': String(b.length), 'X-Offset': String(n) })
  expect((await put(0, bytes)).status).toBe(400)
  bytes.set([102, 116, 121, 112], 4)
  expect(await (await put(0, bytes)).json()).toMatchObject({ offset: chunk, ready: false })
  expect((await put(0, bytes)).status).toBe(409)
  expect(await (await req(path + '/resume', 'POST', '{}')).json()).toMatchObject({ offset: chunk })
  expect(await (await put(chunk, new Uint8Array(160))).json()).toMatchObject({ ready: true })
  const partial = await req(path + '/play', 'GET', undefined, { Range: 'bytes=4-6' })
  expect(partial.status).toBe(206)
  expect(await partial.text()).toBe('abc')
  expect((await req(path, 'DELETE')).status).toBe(200)
  expect(await (await req()).json()).toEqual([])
})
it('handles open, suffix and unsatisfiable ranges', () => {
  expect(interval('bytes=-5', 20)).toEqual({ start: 15, end: 19 })
  expect(interval('bytes=8-', 20)).toEqual({ start: 8, end: 19 })
  expect(interval('bytes=20-', 20)).toBeNull()
  expect(interval('bytes=0-3,8-10', 20)).toBeNull()
})

const tvRequest = (path: string, cookie = '', body?: unknown, method = body ? 'POST' : 'GET') =>
  stage.request(
    origin + '/api/' + path,
    {
      method,
      headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined,
    },
    env,
  )
const admin = 'adcast_session=one'
beforeEach(() => {
  db.exec(readFileSync('staging/player.sql', 'utf8'))
})
async function startScreen() {
  const res = await tvRequest('screen/start', '', {})
  const cookie = res.headers.get('set-cookie')!.split(';')[0]
  const { code } = (await (await tvRequest('screen', cookie)).json()) as { code: string }
  expect(code).toHaveLength(8)
  return { cookie, code }
}
async function readyVideo(tenant = 't') {
  const r = await reserve(env, tenant, data)
  db.prepare("UPDATE stage_videos SET status='ready',remote='private-id' WHERE id=?").run(r.id)
  return r.id
}
it('isolates playlists and excludes pending and foreign content', async () => {
  expect((await tvRequest('studio')).status).toBe(401)
  expect(await (await tvRequest('studio', 'adcast_session=cross')).json()).toEqual({ lists: [], screens: [] })
  const foreign = await readyVideo('other'),
    pending = await reserve(env, 't', data)
  for (const v of [foreign, pending.id]) {
    expect((await tvRequest('studio/lists', admin, { name: 'Invalid', items: [v] })).status).toBe(409)
  }
  expect((await tvRequest('screen/media/' + foreign, admin)).status).toBe(401)
})
it('expires pairing codes and prevents reuse of an old challenge', async () => {
  const { cookie, code } = await startScreen()
  db.exec('UPDATE stage_screens SET expires=0')
  expect((await tvRequest('screen', cookie)).status).toBe(401)
  const v = await readyVideo()
  const { id } = (await (await tvRequest('studio/lists', admin, { name: 'Test', items: [v] })).json()) as {
    id: string
  }
  expect((await tvRequest('studio/pair', admin, { name: 'TV', playlist: id, code })).status).toBe(409)
})
it('orders hybrid media, authorizes private ranges and enforces stop and revoke', async () => {
  const a = await readyVideo(),
    b = await readyVideo()
  const { cookie, code } = await startScreen()
  const { id } = (await (
    await tvRequest('studio/lists', admin, { name: 'Lobby', items: [b, a, b] })
  ).json()) as { id: string }
  const pair = () => tvRequest('studio/pair', admin, { name: 'TV', playlist: id, code })
  expect((await pair()).status).toBe(200)
  expect((await pair()).status).toBe(409)
  const feed = (await (await tvRequest('screen', cookie)).json()) as {
    device: string
    items: { id: string }[]
  }
  expect(feed.items.map((v) => v.id)).toEqual([b, a, b])
  expect(JSON.stringify(feed)).not.toMatch(/private-id|token|account|remote/)
  google
    .mockResolvedValueOnce(Response.json({ access_token: 'mock' }))
    .mockResolvedValueOnce(
      new Response('abc', { status: 206, headers: { 'Content-Range': 'bytes 1-3/' + data.size } }),
    )
  const request = () =>
    stage.request(origin + '/api/screen/media/' + a, { headers: { Cookie: cookie, Range: 'bytes=1-3' } }, env)
  const partial = await request()
  expect(partial.status).toBe(206)
  expect(await partial.text()).toBe('abc')
  await tvRequest('studio/lists', admin, { name: 'Lobby', id, items: [b] })
  expect((await request()).status).toBe(404)
  const screen = 'studio/screens/' + feed.device
  await tvRequest(screen, admin, { playlist: null })
  expect(await (await tvRequest('screen', cookie)).json()).toMatchObject({ items: [] })
  await tvRequest(screen, admin, undefined, 'DELETE')
  expect((await tvRequest('screen', cookie)).status).toBe(401)
  expect((await request()).status).toBe(401)
})

it('verifies the R2 copy before switching the existing video and can restore Drive', async () => {
  const id = await readyVideo()
  db.prepare('UPDATE stage_videos SET size=24,lease=0 WHERE id=?').run(id)
  const bytes = new Uint8Array(24).fill(42)
  let corrupt = true
  Object.assign(env.MEDIA, {
    createMultipartUpload: async () => ({
      uploadPart: async () => ({ partNumber: 1, etag: 'part' }),
      complete: async () => {},
      abort: async () => {},
    }),
    get: async () => ({ size: 24, arrayBuffer: async () => (corrupt ? new ArrayBuffer(24) : bytes.buffer) }),
    delete: async () => {},
    head: async () => ({ size: 24 }),
  })
  google.mockImplementation(async (url: string) => {
    if (url.includes('/token')) return Response.json({ access_token: 'token' })
    if (url.includes('fields=')) return Response.json({ size: '24', trashed: false })
    return new Response(bytes, { status: 206, headers: { 'Content-Range': 'bytes 0-23/24' } })
  })
  const copy = () => tvRequest('monitor/' + id + '/copy', admin, {})
  const row = () => db.prepare('SELECT account,remote FROM stage_videos WHERE id=?').get(id)
  expect((await copy()).status).toBe(409)
  expect(row()).toEqual({ account: 'drive', remote: 'private-id' })
  expect(db.prepare('SELECT * FROM stage_copies').all()).toHaveLength(0)
  corrupt = false
  expect((await copy()).status).toBe(200)
  expect(row()).toMatchObject({ account: null, remote: expect.stringMatching(/^copied\//) })
  expect((await req('/' + id, 'DELETE')).status).toBe(409)
  expect((await tvRequest('monitor/' + id + '/switch', admin, {})).status).toBe(200)
  expect(row()).toEqual({ account: 'drive', remote: 'private-id' })
  expect((await tvRequest('monitor/' + id + '/backup', admin, undefined, 'DELETE')).status).toBe(200)
})

it('lets only the staging super admin set and reset tenant quotas', async () => {
  const update = (cookie: string, limitMiB: number | null) =>
    tvRequest('quota/t', cookie, { limitMiB }, 'PUT')
  expect((await update('', 10)).status).toBe(401)
  expect((await update('adcast_session=cross', 10)).status).toBe(404)
  expect((await update(admin, -1)).status).toBe(400)
  expect((await update(admin, 10)).status).toBe(200)
  const video = await reserve(env, 't', { ...data, size: 6 * 1024 ** 2, mode: 'drive' })
  await expect(reserve(env, 't', { ...data, size: 5 * 1024 ** 2, mode: 'r2' })).rejects.toThrow('Kuota')
  expect((await update(admin, 0)).status).toBe(200)
  await expect(reserve(env, 't', data)).rejects.toThrow('Kuota')
  expect(db.prepare('SELECT id FROM stage_videos WHERE id=?').get(video.id)).toBeTruthy()
  expect((await update(admin, null)).status).toBe(200)
  let report = (await (await tvRequest('quota', admin)).json()) as {
    id: string
    limit_bytes: number
    override_bytes: number | null
  }[]
  expect(report.find((x) => x.id === 't')).toMatchObject({ limit_bytes: 0, override_bytes: null })
  db.exec("UPDATE tenants SET plan='trial',plan_expires_at=NULL WHERE id='t'")
  expect(await reserve(env, 't', { ...data, mode: 'r2' })).toMatchObject({ account: null })
  db.exec("UPDATE tenants SET plan_expires_at=1 WHERE id='t'")
  report = (await (await tvRequest('quota', admin)).json()) as typeof report
  expect(report.find((x) => x.id === 't')?.limit_bytes).toBe(0)
  await expect(reserve(env, 't', data)).rejects.toThrow('Kuota')
})

it('routes Drive uploads only to accounts owned by the requesting tenant', async () => {
  await expect(reserve(env, 'other', { ...data, mode: 'drive' })).rejects.toThrow()
  expect(await reserve(env, 'other', data)).toMatchObject({ account: null })
  await expect(access(env, 'drive', 'other')).rejects.toThrow('Akun Drive tidak tersedia')
  expect(google).not.toHaveBeenCalled()
  db.exec(`INSERT INTO storage_accounts (id,provider,provider_subject,label,encrypted_refresh_token,quota_limit_bytes,quota_used_bytes,created_at,updated_at)
    SELECT 'other-drive',provider,'other-sub','Drive tenant kedua',encrypted_refresh_token,quota_limit_bytes,quota_used_bytes,created_at,updated_at FROM storage_accounts WHERE id='drive';
    INSERT INTO stage_drive_tenants VALUES ('other-drive','other');`)
  expect(await reserve(env, 'other', { ...data, mode: 'drive' })).toMatchObject({ account: 'other-drive' })
  expect(await reserve(env, 't', { ...data, mode: 'drive' })).toMatchObject({ account: 'drive' })
  const accounts = (await (await tvRequest('storage', admin)).json()) as { id: string }[]
  expect(accounts.map((x) => x.id)).toEqual(['drive'])
  expect((await tvRequest('storage/other-drive/sync', admin, {})).status).toBe(409)
  expect(
    (await tvRequest('storage/other-drive/settings', admin, { label: 'New', priority: 1, paused: true }))
      .status,
  ).toBe(404)
  expect(google).not.toHaveBeenCalled()
})

it('creates a tenant-bound Google connection and rejects linking a foreign Drive', async () => {
  db.exec(`INSERT INTO storage_accounts (id,provider,provider_subject,label,encrypted_refresh_token,created_at,updated_at)
    VALUES ('foreign','gdrive','foreign-sub','Foreign','ciphertext',0,0);
    INSERT INTO stage_drive_tenants VALUES ('foreign','other');`)
  expect((await tvRequest('storage/connect', admin, {})).status).toBe(200)
  const grant = async (subject: string) => {
    const start = await tvRequest('storage/connect', admin, {})
    const { url } = (await start.json()) as { url: string }
    const state = new URL(url).searchParams.get('state')
    google
      .mockResolvedValueOnce(Response.json({ refresh_token: 'refresh', access_token: 'access' }))
      .mockResolvedValueOnce(
        Response.json({ user: { permissionId: subject }, storageQuota: { limit: '1024', usage: '0' } }),
      )
    return stage.request(
      origin + '/api/storage/callback?code=test&state=' + state,
      { headers: { Cookie: admin } },
      env,
      { waitUntil() {} } as ExecutionContext,
    )
  }
  expect((await grant('foreign-sub')).headers.get('location')).toBe('/storage?drive=mismatch')
  expect(
    db.prepare("SELECT encrypted_refresh_token FROM storage_accounts WHERE id='foreign'").get(),
  ).toMatchObject({ encrypted_refresh_token: 'ciphertext' })
  expect((await grant('new-sub')).headers.get('location')).toBe('/storage?drive=ok')
  expect(
    db
      .prepare(
        "SELECT tenant FROM stage_drive_tenants WHERE account=(SELECT id FROM storage_accounts WHERE provider_subject='new-sub')",
      )
      .get(),
  ).toMatchObject({ tenant: 't' })
})

it('lets a tenant owner log in and reconnect only their own Drive while platform controls stay hidden', async () => {
  const account = '0123456789abcxyz'
  const second = 'second@example.org'
  const password = 'Synthetic staging test password'
  db.prepare(
    "INSERT INTO users(id,email,name,password_hash,created_at) VALUES ('second',?,'Second',?,0)",
  ).run(second, await hashPassword(password))
  db.exec("INSERT INTO memberships VALUES ('other','second','s',0)")
  db.prepare(
    `INSERT INTO storage_accounts (id,provider,provider_subject,label,encrypted_refresh_token,
    quota_limit_bytes,quota_used_bytes,created_at,updated_at)
    VALUES (?,'gdrive','second-sub','Second Drive',?,20000000,0,0,0)`,
  ).run(account, await seal(await driveKey(env.DRIVE_KEY!), 'drive:second-sub', 'synthetic-refresh'))
  db.prepare("INSERT INTO stage_drive_tenants VALUES (?,'other')").run(account)
  const login = await tvRequest('auth/login', '', { email: second, password })
  expect(login.status).toBe(200)
  const cookie = login.headers.get('set-cookie')!.split(';')[0]
  expect((await tvRequest('quota', cookie)).status).toBe(404)
  expect((await tvRequest('monitor', cookie)).status).toBe(404)
  const dashboard = await (
    await stage.request(origin + '/storage', { headers: { Cookie: cookie } }, env)
  ).text()
  expect(dashboard).toContain('Unggah video')
  expect(dashboard).not.toContain('Kuota penyimpanan tenant')
  expect(((await (await tvRequest('storage', cookie)).json()) as { id: string }[]).map((x) => x.id)).toEqual([
    account,
  ])
  const scheduled: Promise<unknown>[] = []
  const ownerRequest = async (path: string, body?: object) => {
    const r = await stage.request(
      origin + '/api/storage/' + path,
      {
        method: body ? 'POST' : 'GET',
        headers: { Cookie: cookie, Origin: origin, 'Content-Type': 'application/json' },
        body: body ? JSON.stringify(body) : undefined,
      },
      env,
      {
        waitUntil(p: Promise<unknown>) {
          scheduled.push(p)
        },
      } as ExecutionContext,
    )
    await Promise.all(scheduled)
    return r
  }
  google.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
  expect(await (await ownerRequest(account + '/sync', {})).json()).toEqual({ ok: false })
  expect(db.prepare('SELECT status FROM storage_accounts WHERE id=?').get(account)?.status).toBe(
    'reauth_required',
  )
  const start = (await (await ownerRequest('connect', { accountId: account })).json()) as { url: string }
  const state = new URL(start.url).searchParams.get('state')
  google
    .mockResolvedValueOnce(Response.json({ refresh_token: 'new-refresh', access_token: 'access' }))
    .mockResolvedValueOnce(
      Response.json({
        user: { permissionId: 'second-sub' },
        storageQuota: { limit: '20000000', usage: '0' },
      }),
    )
  const callback = await ownerRequest('callback?code=test&state=' + state)
  expect(callback.headers.get('location')).toBe('/tenant-storage?drive=ok')
  expect(db.prepare('SELECT status FROM storage_accounts WHERE id=?').get(account)?.status).toBe('active')
  expect((await ownerRequest('callback?code=test&state=' + state)).headers.get('location')).toBe(
    '/tenant-storage?drive=failed',
  )
  db.exec("UPDATE roles SET is_owner=0 WHERE id='s'")
  expect((await tvRequest('storage', cookie)).status).toBe(404)
  expect((await tvRequest('videos', cookie)).status).toBe(404)
  expect((await tvRequest('studio', cookie)).status).toBe(404)
})

it('accepts verified Google sign-in for a provisioned tenant owner only', async () => {
  db.exec(readFileSync('staging/google-owners.sql', 'utf8'))
  db.exec("INSERT INTO stage_google_owners VALUES ('op','other')")
  const signIn = async (email: string, verified: boolean) => {
    const start = await stage.request(
      origin + '/tenant-google',
      { method: 'POST', headers: { Origin: origin } },
      env,
    )
    expect(start.status).toBe(303)
    const state = new URL(start.headers.get('location')!).searchParams.get('state')
    const cookie = start.headers.get('set-cookie')!.split(';')[0]
    google
      .mockResolvedValueOnce(Response.json({ access_token: 'mock' }))
      .mockResolvedValueOnce(Response.json({ email, email_verified: verified, sub: 'owner-sub' }))
    return stage.request(
      origin + '/api/storage/callback?code=test&state=' + state,
      { headers: { Cookie: cookie } },
      env,
    )
  }
  expect((await signIn('uninvited@example.org', true)).headers.get('location')).toBe(
    '/tenant-storage?login=denied',
  )
  expect((await signIn('op@example.org', false)).headers.get('location')).toBe('/tenant-storage?login=denied')
  const signed = await signIn('op@example.org', true)
  expect(signed.headers.get('location')).toBe('/tenant-storage')
  expect(db.prepare("SELECT COUNT(*) AS n FROM sessions WHERE tenant_id='other'").get()?.n).toBe(2)
})

it('enforces a production quota override and atomically aborts a losing R2 reservation', async () => {
  const pending: Promise<unknown>[] = []
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      pending.push(p)
    },
  } as ExecutionContext
  const update = async (limitMiB: number | null, token = 'one') => {
    const r = await productionQuota.request(
      origin + '/t',
      {
        method: 'PUT',
        headers: { Cookie: 'adcast_session=' + token, 'Content-Type': 'application/json' },
        body: JSON.stringify({ limitMiB }),
      },
      env,
      ctx,
    )
    await Promise.all(pending)
    return r
  }
  expect((await update(10, 'invalid')).status).toBe(401)
  expect((await update(10)).status).toBe(200)
  const abort = vi.fn(async () => {})
  let arrivals = 0
  const barrier = Promise.withResolvers<void>()
  Object.assign(env.MEDIA, {
    createMultipartUpload: vi.fn(async () => {
      if (++arrivals === 2) barrier.resolve()
      await barrier.promise
      return { key: 'staged-key', uploadId: 'test', abort }
    }),
  })
  const upload = () =>
    productionMedia.request(
      origin + '/uploads',
      {
        method: 'POST',
        headers: {
          Cookie: 'adcast_session=one',
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          title: 'Pilot',
          size: 6 * 1024 ** 2,
          mime: 'video/mp4',
          duration: null,
          width: null,
          height: null,
        }),
      },
      env,
      ctx,
    )
  const responses = await Promise.all([upload(), upload()])
  expect(responses.map((r) => r.status).sort()).toEqual([200, 413])
  expect(abort).toHaveBeenCalledOnce()
  expect(db.prepare('SELECT SUM(size) AS used FROM media').get()?.used).toBe(6 * 1024 ** 2)
  expect((await update(0)).status).toBe(200)
  expect((await upload()).status).toBe(403)
  expect((await update(null)).status).toBe(200)
  expect(db.prepare("SELECT COUNT(*) AS n FROM media WHERE tenant_id='t'").get()?.n).toBe(1)
})

it.each(['tenant', 'managed'] as const)('routes uploads to %s Drive, streams TV ranges, and enforces tenant isolation', async (mode) => {
  const managed = mode === 'managed'
  env.DRIVE_HYBRID_ENABLED = '1'
  db.exec(
    "UPDATE storage_accounts SET quota_limit_bytes=100000000; INSERT INTO tenant_storage_limits VALUES ('t',52428800),('other',52428800);",
  )
  db.exec(managed
    ? "UPDATE storage_accounts SET platform_managed=1 WHERE id='drive'; INSERT INTO tenant_managed_drive VALUES ('t','drive')"
    : "INSERT INTO drive_tenants VALUES ('drive','t')",
  )
  const count = chunk + 64
  const remote = 'https://www.googleapis.com/drive/v3/files/video-remote'
  const upload = 'https://www.googleapis.com/upload/drive/v3/files?upload_id=fixture'
  const header = new Uint8Array(16)
  header.set([102, 116, 121, 112], 4)
  let acknowledged = 0
  let sentPart = 0
  let trash = 0
  const metadata = () => Response.json({ id: 'video-remote', size: String(count), mimeType: 'video/mp4' })
  google.mockImplementation(async (url: string, init: RequestInit) => {
    const range = new Headers(init.headers).get('Content-Range')
    if (url.includes('/token')) return Response.json({ access_token: 'test-token' })
    if (url.includes('generateIds')) return Response.json({ ids: ['video-remote'] })
    if (url.includes('uploadType=resumable')) return new Response(null, { headers: { Location: upload } })
    if (url === upload) {
      if (range === 'bytes */' + count)
        return acknowledged === count
          ? metadata()
          : new Response(null, {
              status: 308,
              headers: acknowledged ? { Range: 'bytes=0-' + (acknowledged - 1) } : {},
            })
      sentPart++
      if (range === `bytes 0-${chunk - 1}/${count}`) {
        acknowledged = chunk
        throw Error('connection lost after provider accepted bytes')
      }
      expect(range).toBe(`bytes ${chunk}-${count - 1}/${count}`)
      acknowledged = count
      return metadata()
    }
    if (url === remote + '?alt=media') {
      const r = new Headers(init.headers).get('Range')
      if (r === 'bytes=0-15')
        return new Response(header, {
          status: 206,
          headers: { 'Content-Length': '16', 'Content-Range': 'bytes 0-15/' + count },
        })
      expect(r).toBe('bytes=1-3')
      return new Response(new Uint8Array([1, 2, 3]), {
        status: 206,
        headers: { 'Content-Length': '3', 'Content-Range': 'bytes 1-3/' + count },
      })
    }
    if (url === remote && init.method === 'PATCH') {
      trash++
      expect(init.body).toBe('{"trashed":true}')
      return new Response(null, { status: 200 })
    }
    throw Error('unexpected provider request')
  })
  const auditTasks: Promise<unknown>[] = []
  const ctx = {
    waitUntil(p: Promise<unknown>) {
      auditTasks.push(p)
    },
  } as ExecutionContext
  const route = (path: string, method: string, body?: BodyInit, token = 'one') =>
    productionMedia.request(
      origin + path,
      {
        method,
        headers: {
          Cookie: 'adcast_session=' + token,
          'Content-Type': typeof body === 'string' ? 'application/json' : 'application/octet-stream',
        },
        body,
      },
      env,
      ctx,
    )
  const specification = JSON.stringify({
    title: 'Release Drive test',
    size: count,
    mime: 'video/mp4',
    duration: null,
    width: null,
    height: null,
    storage: 'drive',
  })
  expect((await route('/uploads', 'POST', specification, 'cross')).status).toBe(409)
  expect(google).not.toHaveBeenCalled()
  const start = await route('/uploads', 'POST', managed
    ? JSON.stringify({ ...JSON.parse(specification), storage: 'r2' })
    : specification)
  expect(start.status).toBe(200)
  const { id, storage } = (await start.json()) as { id: string; storage: string }
  expect(storage).toBe(managed ? undefined : 'drive')
  const initial = await route('/uploads/' + id + '/parts/1', 'PUT', new Uint8Array(chunk))
  expect(initial.status).toBe(500)
  const retry = await route('/uploads/' + id + '/parts/1', 'PUT', new Uint8Array(chunk))
  expect(retry.status).toBe(200)
  expect(await retry.json()).toEqual({ partNumber: 1, etag: managed ? id + '-1' : 'drive' })
  expect((await route('/uploads/' + id + '/parts/2', 'PUT', new Uint8Array(64))).status).toBe(200)
  expect(sentPart).toBe(2)
  expect(
    (
      await route(
        '/uploads/' + id + '/complete',
        'POST',
        JSON.stringify({
          parts: [
            { partNumber: 1, etag: 'drive' },
            { partNumber: 2, etag: 'drive' },
          ],
        }),
      )
    ).status,
  ).toBe(200)
  const mediaRow = db.prepare('SELECT status,r2_key,drive_session FROM media WHERE id=?').get(id)
  expect(mediaRow).toEqual({ status: 'ready', r2_key: null, drive_session: null })
  if (managed) {
    db.exec(`INSERT INTO storage_accounts
      (id,provider,provider_subject,label,encrypted_refresh_token,created_at,updated_at)
      VALUES ('own-drive','gdrive','own-sub','Tenant Drive','fixture',0,0);
      INSERT INTO drive_tenants VALUES ('own-drive','t');`)
    const me = await productionAuth.request(origin + '/me', {
      headers: { Cookie: 'adcast_session=one' },
    }, env)
    expect(await me.json()).toMatchObject({ storageAdmin: true, driveUpload: false })
    db.exec(`INSERT INTO media (id,tenant_id,title,kind,status,r2_key,created_at)
      VALUES ('r2-fixture','t','Fallback','file','ready','private-r2',0);
      UPDATE media SET r2_key='private-backup' WHERE id!='r2-fixture' AND tenant_id='t'`)
    expect(await (await route('/', 'GET')).json()).toMatchObject({
      items: [{ id, storage: 'drive', hasR2Backup: 1 }, { id: 'r2-fixture', storage: 'r2', hasR2Backup: 0 }],
    })
    expect(await (await route('/', 'GET', undefined, 'cross')).json()).toMatchObject({ items: [] })
    env.ADMIN_EMAILS = ''
    expect(await (await route('/', 'GET')).json()).toMatchObject({
      items: [{ id, storage: null, hasR2Backup: 0 }, { id: 'r2-fixture', storage: null, hasR2Backup: 0 }],
    })
    db.exec("DELETE FROM tenant_managed_drive WHERE tenant='t'")
    expect(await (await route('/', 'GET')).json()).toMatchObject({
      items: [{ id, storage: null }, { id: 'r2-fixture', storage: 'r2' }],
    })
    // Turning off new Drive uploads must leave existing Drive media readable.
    env.DRIVE_HYBRID_ENABLED = '0'
  }
  const screenHash = await sha256('test-screen-token')
  db.exec("INSERT INTO branches(id,tenant_id,name,created_at) VALUES ('test-branch','t','Bali',0)")
  db.prepare(
    "INSERT INTO devices(id,tenant_id,branch_id,name,token_hash,created_at) VALUES ('test-tv','t','test-branch','TV',?,0)",
  ).run(screenHash)
  const tv = await mediaFiles.request(
    origin + '/' + id + '?t=test-screen-token',
    { headers: { Range: 'bytes=1-3' } },
    env,
  )
  expect(tv.status).toBe(206)
  expect(Array.from(new Uint8Array(await tv.arrayBuffer()))).toEqual([1, 2, 3])
  expect(
    (
      await mediaFiles.request(
        origin + '/' + id,
        { headers: { Cookie: 'adcast_session=cross', Range: 'bytes=1-3' } },
        env,
      )
    ).status,
  ).toBe(404)
  expect((await route('/' + id, 'DELETE', undefined, 'cross')).status).toBe(404)
  expect(trash).toBe(0)
  Object.assign(env.MEDIA, { delete: async () => {} })
  expect((await route('/' + id, 'DELETE')).status).toBe(200)
  await Promise.all(auditTasks)
  expect(trash).toBe(1)
  expect(db.prepare('SELECT id FROM media WHERE id=?').get(id)).toBeUndefined()
})

it('keeps the R2 fallback and cleans stale Drive reservations without exposing keys', async () => {
  env.DRIVE_HYBRID_ENABLED = '1'
  db.exec(
    "INSERT INTO tenant_storage_limits VALUES ('t',52428800); INSERT INTO drive_tenants VALUES ('drive','t')",
  )
  Object.assign(env.MEDIA, {
    createMultipartUpload: async () => ({ key: 'r2', uploadId: 'part' }),
    delete: async () => {},
  })
  google.mockResolvedValueOnce(Response.json({ error: 'invalid_grant' }, { status: 400 }))
  const start = await productionMedia.request(
    origin + '/uploads',
    {
      method: 'POST',
      headers: { Cookie: 'adcast_session=one', 'Content-Type': 'application/json' },
      body: JSON.stringify({
        title: 'Fallback',
        size: 24,
        mime: 'video/mp4',
        duration: null,
        width: null,
        height: null,
        storage: 'auto',
      }),
    },
    env,
  )
  expect(start.status).toBe(200)
  expect(db.prepare("SELECT drive_account,r2_key FROM media WHERE title='Fallback'").get()).toEqual({
    drive_account: null,
    r2_key: 'r2',
  })
  db.exec(
    "INSERT INTO media (id,tenant_id,title,kind,status,mime,size,created_at,drive_account) VALUES ('stale','t','Abandoned','file','uploading','video/mp4',24,0,'drive')",
  )
  await purgeDriveUploads(env)
  expect(db.prepare("SELECT id FROM media WHERE id='stale'").get()).toBeUndefined()
})

it('keeps production OAuth opt-in and connects the account to the owner’s production tenant', async () => {
  const routes = storageRoutes('production')
  const tasks: Promise<unknown>[] = []
  const context = {
    waitUntil(p: Promise<unknown>) {
      tasks.push(p)
    },
  } as ExecutionContext
  const get = (path: string) =>
    routes.request(origin + path, { headers: { Cookie: 'adcast_session=cross' } }, env, context)
  expect((await get('/')).status).toBe(404)
  env.DRIVE_HYBRID_ENABLED = '1'
  const start = await routes.request(
    origin + '/connect',
    {
      method: 'POST',
      headers: {
        Cookie: 'adcast_session=cross',
        Origin: origin,
        'Content-Type': 'application/json',
      },
      body: '{}',
    },
    env,
    context,
  )
  expect(start.status).toBe(200)
  const url = new URL(((await start.json()) as { url: string }).url)
  expect(url.searchParams.get('scope')).toBe('https://www.googleapis.com/auth/drive.file')
  google
    .mockResolvedValueOnce(Response.json({ access_token: 'test', refresh_token: 'test-refresh' }))
    .mockResolvedValueOnce(
      Response.json({ user: { permissionId: 'prod-owner' }, storageQuota: { limit: '1000000', usage: '0' } }),
    )
  const callback = await get('/callback?code=test&state=' + url.searchParams.get('state'))
  await Promise.all(tasks)
  expect(callback.headers.get('location')).toBe('/storage?drive=ok')
  expect(
    db
      .prepare(
        "SELECT d.tenant FROM drive_tenants d JOIN storage_accounts a ON a.id=d.account WHERE a.provider_subject='prod-owner'",
      )
      .get(),
  ).toEqual({ tenant: 'other' })
  const result = (await (await get('/')).json()) as object[]
  expect(result).toHaveLength(1)
  expect(JSON.stringify(result)).not.toContain('test-refresh')
  const otherTenant = await routes.request(
    origin + '/',
    { headers: { Cookie: 'adcast_session=one' } },
    env,
    context,
  )
  expect(await otherTenant.json()).toEqual([])
})

it('prevents both direct and Google registration when QA signup is disabled', async () => {
  env.AUTH_SIGNUP_DISABLED = '1'
  env.GOOGLE_CLIENT_ID = 'test-web-client'
  env.GOOGLE_CLIENT_SECRET = 'synthetic-only'
  const form = { businessName: 'Unknown Tenant', name: 'Unknown', email: 'not-invited@example.org', password: 'synthetic-valid-password' }
  const register = await productionAuth.request(origin + '/register', {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(form),
  }, env)
  expect(register.status).toBe(403)
  const cfg = await (await productionAuth.request(origin + '/config', {}, env)).json()
  expect(cfg).toEqual({ google: true, signup: false })
  const claims = btoa(JSON.stringify({ aud:env.GOOGLE_CLIENT_ID, sub:'not-invited', email:form.email, email_verified:true }))
    .replaceAll('+','-').replaceAll('/','_').replace(/=+$/, '')
  google.mockResolvedValueOnce(Response.json({ id_token: 'mock.' + claims + '.mock' }))
  const callback = await productionAuth.request(origin + '/google/callback?code=mock&state=teststate', {
    headers: { Cookie: 'adcast_oauth=teststate' },
  }, env)
  expect(callback.headers.get('location')).toBe('/masuk?error=pendaftaran_ditutup')
  expect(db.prepare('SELECT id FROM users WHERE email=?').get(form.email)).toBeUndefined()
})

it('keeps the managed Drive registry and assignment restricted to platform admins', async () => {
  env.DRIVE_HYBRID_ENABLED = '1'
  env.DRIVE_PILOT_TENANT = 't'
  delete env.DRIVE_OPERATOR
  const storage = storageRoutes('production')
  const context = { waitUntil() {} } as ExecutionContext
  const request = (path: string, body?: object) => storage.request(origin + path, {
    method: body ? 'POST' : 'GET',
    headers: { Cookie: 'adcast_session=one', Origin: origin, 'Content-Type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  }, env, context)
  const start = await request('/connect?managed=1', {})
  expect(start.status).toBe(200)
  const { url } = await start.json() as { url: string }
  const state = new URL(url).searchParams.get('state')
  google.mockResolvedValueOnce(Response.json({ access_token: 'mock', refresh_token: 'test-refresh' }))
    .mockResolvedValueOnce(Response.json({ user: { permissionId: 'managed-sub' }, storageQuota: { usage: '0', limit: '100' } }))
  expect((await request('/callback?code=test&state=' + state)).headers.get('location')).toBe('/kuota-tenant?drive=ok')
  const accounts = await (await request('/?managed=1')).json() as { id: string }[]
  expect(accounts).toHaveLength(1)
  expect(await (await request('/')).json()).toEqual([])
  const assign = (tenant = 't') => productionQuota.request(origin + '/' + tenant + '/managed-drive', {
    method: 'PUT',
    headers: { Cookie: 'adcast_session=one', Origin: origin, 'Content-Type': 'application/json' },
    body: JSON.stringify({ account: accounts[0].id }),
  }, env, context)
  expect((await storage.request(origin + '/', {
    headers: { Cookie: 'adcast_session=cross' },
  }, env, context)).status).toBe(404)
  expect((await assign('other')).status).toBe(409)
  expect((await assign()).status).toBe(200)
  expect(db.prepare('SELECT account FROM tenant_managed_drive').get()).toEqual({ account: accounts[0].id })
  env.ADMIN_EMAILS = ''
  expect((await assign()).status).toBe(404)
  expect((await request('/?managed=1')).status).toBe(404)
})

it('moves a Drive video to verified R2 storage while preserving its ID and source on failure', async () => {
  db.exec(`INSERT INTO drive_tenants VALUES ('drive','t');
    INSERT INTO media (id,tenant_id,title,kind,status,mime,size,created_at,drive_account,drive_file)
    VALUES ('move-me','t','Move me','file','ready','video/mp4',4,0,'drive','source-file')`)
  const bytes = new Uint8Array([1, 2, 3, 4])
  let corrupt = true
  const remove = vi.fn(async () => {})
  Object.assign(env.MEDIA, {
    createMultipartUpload: async () => ({
      uploadPart: async (partNumber: number, data: ArrayBuffer) => {
        expect(new Uint8Array(data)).toEqual(bytes)
        return { partNumber, etag: 'part' }
      },
      complete: async () => ({ size: bytes.byteLength }),
      abort: async () => {},
    }),
    get: async () => ({
      arrayBuffer: async () => corrupt ? new Uint8Array([4, 3, 2, 1]).buffer : bytes.buffer,
    }),
    delete: remove,
  })
  google.mockImplementation(async (url: string, request: RequestInit) => {
    if (url.includes('/token')) return Response.json({ access_token: 'test-token' })
    expect(request.method ?? 'GET').toBe('GET')
    expect(new Headers(request.headers).get('Range')).toBe('bytes=0-3')
    return new Response(bytes, {
      status: 206,
      headers: { 'Content-Length': '4', 'Content-Range': 'bytes 0-3/4' },
    })
  })
  const move = (session = 'one', requestOrigin = origin) => productionMedia.request(
    origin + '/move-me/move-to-r2',
    { method: 'POST', headers: { Cookie: 'adcast_session=' + session, Origin: requestOrigin } },
    env,
    { waitUntil() {} } as ExecutionContext,
  )
  const row = () => db.prepare('SELECT drive_account,drive_file,r2_key,drive_lease FROM media WHERE id=?').get('move-me')
  env.ADMIN_EMAILS = ''
  expect((await move()).status).toBe(404)
  env.ADMIN_EMAILS = 'op@example.org'
  expect((await move('cross')).status).toBe(404)
  expect((await move('one', 'https://foreign.example')).status).toBe(403)
  expect((await move()).status).toBe(409)
  expect(row()).toEqual({ drive_account: 'drive', drive_file: 'source-file', r2_key: null, drive_lease: 0 })
  expect(remove).toHaveBeenCalledOnce()
  corrupt = false
  expect((await move()).status).toBe(200)
  expect(row()).toEqual({
    drive_account: null, drive_file: null, r2_key: expect.stringMatching(/^t\/t\/m\/move-me\//), drive_lease: 0,
  })
  expect((await move()).status).toBe(409)
  expect(remove).toHaveBeenCalledOnce()
})

it('switches a verified R2 video to the assigned Drive and returns to its R2 backup without Drive access', async () => {
  env.DRIVE_HYBRID_ENABLED = '1'
  env.DRIVE_PILOT_TENANT = 't'
  db.exec(`UPDATE storage_accounts SET platform_managed=1 WHERE id='drive';
    INSERT INTO tenant_managed_drive VALUES ('t','drive');
    INSERT INTO media (id,tenant_id,title,kind,status,mime,size,created_at,r2_key)
    VALUES ('reverse','t','Reverse','file','ready','video/mp4',4,0,'backup-key')`)
  const bytes = new Uint8Array([1, 2, 3, 4])
  let corrupt = true
  const removed = vi.fn(async () => new Response(null, { status: 200 }))
  Object.assign(env.MEDIA, {
    head: async () => ({ size: bytes.byteLength }),
    get: async () => ({ size: bytes.byteLength, arrayBuffer: async () => bytes.buffer }),
  })
  google.mockImplementation(async (url: string, request: RequestInit) => {
    if (url.includes('/token')) return Response.json({ access_token: 'access' })
    if (url.includes('generateIds')) return Response.json({ ids: ['target-file'] })
    if (url.includes('uploadType=resumable'))
      return new Response(null, { headers: { Location: 'https://www.googleapis.com/upload?fixture=1' } })
    if (request.method === 'PUT') {
      expect(new Headers(request.headers).get('Content-Range')).toBe('bytes 0-3/4')
      expect(new Uint8Array(request.body as ArrayBuffer)).toEqual(bytes)
      return Response.json({ id: 'target-file', size: '4', mimeType: 'video/mp4' })
    }
    if (request.method === 'PATCH') return removed()
    return new Response(corrupt ? new Uint8Array([4, 3, 2, 1]) : bytes, {
      status: 206, headers: { 'Content-Length': '4', 'Content-Range': 'bytes 0-3/4' },
    })
  })
  const move = (direction: string, session = 'one') => productionMedia.request(
    origin + '/reverse/move-to-' + direction,
    { method: 'POST', headers: { Cookie: 'adcast_session=' + session, Origin: origin } },
    env,
    { waitUntil() {} } as ExecutionContext,
  )
  const row = () => db.prepare('SELECT drive_account,drive_file,r2_key,drive_lease FROM media WHERE id=?').get('reverse')
  expect((await move('drive', 'cross')).status).toBe(409)
  expect((await move('drive')).status).toBe(409)
  expect(row()).toEqual({ drive_account: null, drive_file: null, r2_key: 'backup-key', drive_lease: 0 })
  expect(removed).toHaveBeenCalledOnce()
  corrupt = false
  expect((await move('drive')).status).toBe(200)
  expect(row()).toEqual({ drive_account: 'drive', drive_file: 'target-file', r2_key: 'backup-key', drive_lease: 0 })
  google.mockClear()
  google.mockRejectedValue(Error('offline'))
  expect((await move('r2')).status).toBe(200)
  expect(google).not.toHaveBeenCalled()
  expect(row()).toEqual({ drive_account: null, drive_file: null, r2_key: 'backup-key', drive_lease: 0 })
})

it('enables Drive for new tenants while preserving the pilot and blocking earlier tenants', async () => {
  const rollout = Date.parse('2026-12-13T09:00:00Z')
  db.prepare('UPDATE tenants SET created_at=? WHERE id=?').run(rollout - 1, 't')
  db.prepare('UPDATE tenants SET created_at=? WHERE id=?').run(rollout - 1, 'other')
  env.DRIVE_HYBRID_ENABLED = '1'
  env.DRIVE_PILOT_TENANT = 't'
  env.DRIVE_NEW_TENANTS_SINCE = new Date(rollout).toISOString()
  expect(await driveEnabledForTenant(env, 't')).toBe(true)
  expect(await driveEnabledForTenant(env, 'other')).toBe(false)
  const storage = storageRoutes('production')
  const connect = () => storage.request(origin + '/connect', {
    method: 'POST',
    headers: { Cookie: 'adcast_session=cross', Origin: origin, 'Content-Type': 'application/json' },
    body: '{}',
  }, env)
  expect((await connect()).status).toBe(404)
  db.prepare('UPDATE tenants SET created_at=? WHERE id=?').run(rollout, 'other')
  expect(await driveEnabledForTenant(env, 'other')).toBe(true)
  expect((await connect()).status).toBe(200)
  env.DRIVE_HYBRID_ENABLED = '0'
  expect(await driveEnabledForTenant(env, 'other')).toBe(false)
})

it('falls back to the same video range from R2 when Drive is unavailable', async () => {
  db.exec(`INSERT INTO drive_tenants VALUES ('drive','t');
    INSERT INTO media (id,tenant_id,title,kind,status,mime,size,created_at,drive_account,drive_file,r2_key)
    VALUES ('fallback','t','Fallback','file','ready','video/mp4',8,0,'drive','source','verified-backup')`)
  const bytes = new Uint8Array([2, 3, 4])
  let backupSize = 8
  let suffix = false
  const r2 = vi.fn(async () => ({
    size: backupSize,
    body: bytes,
    httpEtag: '"backup"',
    range: suffix ? { suffix: 3 } : { offset: 2, length: 3 },
    writeHttpMetadata: (headers: Headers) => headers.set('Content-Type', 'video/mp4'),
  }))
  Object.assign(env.MEDIA, { get: r2 })
  google.mockResolvedValueOnce(Response.json({ access_token: 'access' }))
    .mockResolvedValueOnce(new Response(bytes, {
      status: 206, headers: { 'Content-Length': '3', 'Content-Range': 'bytes 2-4/8' },
    }))
    .mockRejectedValue(Error('Drive offline'))
  const play = (token = 'one', range = 'bytes=2-4') => mediaFiles.request(
    origin + '/fallback', { headers: { Cookie: 'adcast_session=' + token, Range: range } }, env,
  )
  expect((await play('cross')).status).toBe(404)
  expect((await play('one', 'bytes=10-20')).status).toBe(416)
  expect((await play()).status).toBe(206)
  expect(r2).not.toHaveBeenCalled()
  const fallback = await play()
  expect(fallback.status).toBe(206)
  expect(fallback.headers.get('Content-Range')).toBe('bytes 2-4/8')
  expect(fallback.headers.get('Cache-Control')).toBe('private, no-store')
  expect(new Uint8Array(await fallback.arrayBuffer())).toEqual(bytes)
  expect(r2).toHaveBeenCalledExactlyOnceWith('verified-backup', expect.anything())
  suffix = true
  const ending = await play('one', 'bytes=-3')
  expect(ending.status).toBe(206)
  expect(ending.headers.get('Content-Range')).toBe('bytes 5-7/8')
  backupSize = 9
  expect((await play()).status).toBe(409)
  expect(db.prepare("SELECT drive_account,r2_key FROM media WHERE id='fallback'").get())
    .toEqual({ drive_account: 'drive', r2_key: 'verified-backup' })
})

it('hides the tenant name on TV only, preserves it for older settings clients, and restores it', async () => {
  db.exec("INSERT INTO branches(id,tenant_id,name,created_at) VALUES ('name-branch','t','Bali',0)")
  db.prepare("INSERT INTO devices(id,tenant_id,branch_id,name,token_hash,created_at) VALUES ('name-tv','t','name-branch','TV',?,0)")
    .run(await sha256('name-tv-token'))
  const refreshPlayers = vi.fn(async () => {})
  env.HUB = { idFromName: (name: string) => name, get: () => ({ refreshPlayers }) } as unknown as Bindings['HUB']
  const tasks: Promise<unknown>[] = []
  const patch = async (showNameOnTv?: boolean) => {
    const res = await tenantAdmin.request(origin + '/tenant', {
      method: 'PATCH',
      headers: { Cookie: 'adcast_session=one', 'Content-Type': 'application/json' },
      body: JSON.stringify({ name: 'Test', brandColor: '#0f766e', alertThreshold: 3, showNameOnTv }),
    }, env, { waitUntil(p: Promise<unknown>) { tasks.push(p) } } as ExecutionContext)
    await Promise.all(tasks.splice(0))
    return res
  }
  const tv = async () => (await playerApi.request(origin + '/me', {
    headers: { Authorization: 'Bearer name-tv-token' },
  }, env)).json()
  expect(await tv()).toMatchObject({ tenant: { name: 'Test', showNameOnTv: true } })
  expect((await patch(false)).status).toBe(200)
  expect(await tv()).toMatchObject({ tenant: { name: 'Test', showNameOnTv: false, brandColor: '#0f766e', logoUrl: null } })
  const dashboard = await productionAuth.request(origin + '/me', { headers: { Cookie: 'adcast_session=one' } }, env)
  expect(await dashboard.json()).toMatchObject({ tenant: { name: 'Test', showNameOnTv: false } })
  expect((await patch()).status).toBe(200)
  expect(await tv()).toMatchObject({ tenant: { showNameOnTv: false } })
  expect((await patch(true)).status).toBe(200)
  expect(await tv()).toMatchObject({ tenant: { showNameOnTv: true } })
  expect(refreshPlayers).toHaveBeenCalledTimes(2)
  expect(db.prepare("SELECT show_name_on_tv FROM tenants WHERE id='other'").get()?.show_name_on_tv).toBe(1)
})
