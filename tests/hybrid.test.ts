import { readFileSync, readdirSync } from 'node:fs'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import stage from '../staging/worker'
import { chunk, reserve, interval, sweep } from '../staging/videos'
import { newToken, sha256 } from '../src/worker/lib/crypto'
import { driveKey, seal } from '../src/worker/lib/drive'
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
  env.MEDIA = {} as R2Bucket
  db.prepare(
    "INSERT INTO storage_accounts(id,provider,provider_subject,label,encrypted_refresh_token,status,quota_limit_bytes,quota_used_bytes,quota_checked_at,created_at,updated_at) VALUES ('drive','gdrive','sub','Test',?,'active',?,0,0,0,0)",
  ).run(await seal(await driveKey(env.DRIVE_KEY!), 'drive:sub', 'test-refresh'), data.size)
})
const req = (path = '', method = 'GET', body?: BodyInit, headers: Record<string, string> = {}) =>
  stage.request(
    origin + '/api/videos' + path,
    { method, body, headers: { Cookie: 'adcast_session=one', Origin: origin, ...headers } },
    env,
  )
it('isolates tenants, unauthenticated clients and foreign origins', async () => {
  expect((await req('', 'GET', undefined, { Cookie: '' })).status).toBe(401)
  expect((await req('', 'GET', undefined, { Cookie: 'adcast_session=cross' })).status).toBe(404)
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
  await sweep(env)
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
it('rejects non-operators and excludes pending and foreign content', async () => {
  expect((await tvRequest('studio')).status).toBe(401)
  expect((await tvRequest('studio', 'adcast_session=cross')).status).toBe(404)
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
