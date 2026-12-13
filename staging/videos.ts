import { effectiveQuota } from './quota'
import { Hono } from 'hono'
import { z } from 'zod'
import { fail, readBody, type AppEnv, type Bindings, type Ctx } from '../src/worker/env'
import { requireAuth } from '../src/worker/session'
import { requireTenantOwner } from './tenant-access'
import { driveKey, unseal, seal, exchange, Reconnect } from '../src/worker/lib/drive'
import { newId } from '../src/worker/lib/crypto'

export const chunk = 8 * 1024 ** 2
const GiB = 1024 ** 3,
  ttl = 24 * 3600_000
const base = 'https://www.googleapis.com/drive/v3/files'
const app = new Hono<AppEnv>()
app.use(requireAuth)
app.use(requireTenantOwner)
app.use(async (c, next) => {
  if (!c.env.MEDIA) throw fail(404, 'Tidak tersedia')
  await next()
})
type Row = {
  id: string
  tenant: string
  name: string
  mime: string
  size: number
  account: string | null
  remote: string
  upload: string
  parts: string
  offset: number
  status: string
  lease: number
}
const objectKey = (r: Row) => (r.account === null && r.remote ? r.remote : 'stage/' + r.tenant + '/' + r.id)
export async function access(env: Bindings, id: string, tenant: string) {
  const a = await env.DB.prepare(
    'SELECT provider_subject,encrypted_refresh_token FROM storage_accounts WHERE id=? AND EXISTS (SELECT 1 FROM stage_drive_tenants WHERE account=id AND tenant=?)',
  )
    .bind(id, tenant)
    .first<{ provider_subject: string; encrypted_refresh_token: string }>()
  if (!a) throw fail(409, 'Akun Drive tidak tersedia.')
  const token = await unseal(
    await driveKey(env.DRIVE_KEY!),
    'drive:' + a.provider_subject,
    a.encrypted_refresh_token,
  )
  try {
    return 'Bearer ' + (await exchange(env, { grant_type: 'refresh_token', refresh_token: token })).access
  } catch (e) {
    if (e instanceof Reconnect)
      await env.DB.prepare(
        "UPDATE storage_accounts SET resume_paused=(status='paused'),status='reauth_required' WHERE id=? AND encrypted_refresh_token=?",
      )
        .bind(id, a.encrypted_refresh_token)
        .run()
    throw fail(409, 'Drive tidak tersedia. Periksa koneksi akun.')
  }
}

const meta = z.object({
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/),
  name: z.string().trim().min(1).max(180),
  mime: z.enum(['video/mp4', 'video/webm']),
  size: z
    .number()
    .int()
    .min(16)
    .max(500 * 1024 ** 2),
  mode: z.enum(['auto', 'drive', 'r2']).default('auto'),
})
// Reserve in the same statement as the capacity check. Pending and deleting files count too.
export async function reserve(env: Bindings, tenant: string, data: z.infer<typeof meta>) {
  const db = env.DB,
    now = Date.now(),
    id = newId()
  const common = [id, tenant, data.fingerprint, data.name, data.mime, data.size, now, now, now + 120000]
  const insert =
    'INSERT INTO stage_videos(id,tenant,fingerprint,name,mime,size,created,touched,lease,account) SELECT ?,?,?,?,?,?,?,?,?,'
  const room = `(SELECT COALESCE(SUM(size),0) FROM stage_videos WHERE tenant=?)+?<=${effectiveQuota} AND (SELECT COUNT(*) FROM stage_videos WHERE tenant=?)<100`
  const limits = [tenant, data.size, tenant, tenant]
  if (data.mode !== 'r2') {
    const drive = await db
      .prepare(
        insert +
          `a.id FROM storage_accounts a WHERE a.status='active' AND a.provider='gdrive'
 AND EXISTS (SELECT 1 FROM stage_drive_tenants WHERE account=a.id AND tenant=?)
 AND a.quota_limit_bytes-a.quota_used_bytes >= ? + (SELECT COALESCE(SUM(v.size),0) FROM stage_videos v
 WHERE v.account=a.id AND (v.status!='ready' OR v.touched>=a.quota_checked_at))
 AND ${room} ORDER BY a.priority, (a.quota_limit_bytes-a.quota_used_bytes) DESC LIMIT 1 RETURNING *`,
      )
      .bind(...common, tenant, data.size, ...limits)
      .first<Row>()
    if (drive) return drive
  }
  if (data.mode !== 'drive') {
    const r = await db
      .prepare(
        insert +
          `NULL WHERE (SELECT COALESCE(SUM(size),0) FROM stage_videos WHERE account IS NULL)+(SELECT COALESCE(SUM(size),0) FROM stage_copies WHERE state!='r2')+?<=? AND ${room} RETURNING *`,
      )
      .bind(...common, data.size, GiB, ...limits)
      .first<Row>()
    if (r) return r
  }
  const fits = await db
    .prepare(
      `SELECT (SELECT COALESCE(SUM(size),0) FROM stage_videos WHERE tenant=?)+?<=${effectiveQuota} AS fits`,
    )
    .bind(tenant, data.size, tenant)
    .first<{ fits: number }>()
  if (!fits?.fits) throw fail(409, 'Kuota penyimpanan tenant tidak cukup untuk unggahan ini.')
  throw fail(409, 'Penyimpanan tidak tersedia atau batas staging tercapai.')
}
async function begin(c: Ctx, r: Row) {
  let upload: string, remote: string
  if (r.account) {
    const Authorization = await access(c.env, r.account, r.tenant)
    const ids = await fetch(base + '/generateIds?count=1&space=drive', {
      headers: { Authorization },
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
    if (!ids.ok) throw fail(409, 'Drive gagal menyediakan ID video.')
    remote = (await ids.json<{ ids: string[] }>()).ids[0]
    if (!/^[\w-]+$/.test(remote) || !remote) throw Error()
    const init = await fetch(
      'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size,mimeType',
      {
        method: 'POST',
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
        headers: {
          Authorization,
          'Content-Type': 'application/json',
          'X-Upload-Content-Type': r.mime,
          'X-Upload-Content-Length': String(r.size),
        },
        body: JSON.stringify({
          id: remote,
          name: 'AdCast - ' + r.name,
          mimeType: r.mime,
          appProperties: { adcastStage: r.id },
        }),
      },
    )
    const url = init.headers.get('location')
    if (!init.ok || !url || new URL(url).origin !== 'https://www.googleapis.com')
      throw fail(409, 'Gagal memulai sesi Drive.')
    upload = await seal(await driveKey(c.env.DRIVE_KEY!), 'upload:' + r.id, url)
  } else {
    remote = objectKey(r)
    upload = (await c.env.MEDIA.createMultipartUpload(remote, { httpMetadata: { contentType: r.mime } }))
      .uploadId
  }
  await c.env.DB.prepare('UPDATE stage_videos SET remote=?,upload=?,lease=0 WHERE id=?')
    .bind(remote, upload, r.id)
    .run()
}
app.post('/', async (c) => {
  const data = await readBody(c, meta),
    tenant = c.get('auth').tenantId
  let r = await reserve(c.env, tenant, data)
  try {
    await begin(c, r)
  } catch (e) {
    await c.env.DB.prepare('DELETE FROM stage_videos WHERE id=? AND upload IS NULL').bind(r.id).run()
    // No bytes have been sent. Never switch providers mid-upload.
    if (!r.account || data.mode !== 'auto') throw e
    r = await reserve(c.env, tenant, { ...data, mode: 'r2' })
    try {
      await begin(c, r)
    } catch (err) {
      await c.env.DB.prepare('DELETE FROM stage_videos WHERE id=? AND upload IS NULL').bind(r.id).run()
      throw err
    }
  }
  return c.json({ id: r.id, provider: r.account ? 'Drive' : 'R2', chunk })
})
async function lock(c: Ctx, remove = false) {
  const now = Date.now()
  const r = await c.env.DB.prepare(
    `UPDATE stage_videos SET lease=?,status=${remove ? "'deleting'" : 'status'} WHERE tenant=? AND id=? AND lease<? ${remove ? 'AND NOT EXISTS(SELECT 1 FROM stage_copies WHERE video=stage_videos.id)' : "AND status='pending'"} RETURNING *`,
  )
    .bind(now + 120000, c.get('auth').tenantId, c.req.param('id'), now)
    .first<Row>()
  if (!r) throw fail(409, 'Video tidak tersedia atau sedang diproses.')
  return r
}
async function unlock(env: Bindings, r: Row) {
  await env.DB.prepare('UPDATE stage_videos SET lease=0 WHERE id=? AND lease=?').bind(r.id, r.lease).run()
}
export function validHeader(data: Uint8Array, mime: string) {
  return mime === 'video/mp4'
    ? String.fromCharCode(...data.slice(4, 8)) === 'ftyp'
    : [26, 69, 223, 163].every((v, i) => data[i] === v)
}
async function driveChunk(env: Bindings, r: Row, bytes: ArrayBuffer | null) {
  const url = await unseal(await driveKey(env.DRIVE_KEY!), 'upload:' + r.id, r.upload)
  if (new URL(url).origin !== 'https://www.googleapis.com') throw Error()
  const last = bytes ? r.offset + bytes.byteLength - 1 : 0
  const res = await fetch(url, {
    method: 'PUT',
    redirect: 'manual',
    signal: AbortSignal.timeout(60000),
    headers: {
      Authorization: await access(env, r.account!, r.tenant),
      'Content-Type': r.mime,
      'Content-Range': 'bytes ' + (bytes ? r.offset + '-' + last : '*') + '/' + r.size,
    },
    body: bytes ?? new ArrayBuffer(0),
  })
  if (res.status === 308) {
    const range = res.headers.get('Range')
    if (!range) return 0
    const n = /^bytes=0-(\d+)$/.exec(range)
    if (!n || Number(n[1]) + 1 >= r.size) throw Error()
    return Number(n[1]) + 1
  }
  if (!res.ok)
    throw fail(
      409,
      res.status === 404
        ? 'Sesi Drive berakhir. Hapus unggahan lalu mulai ulang.'
        : 'Drive belum menerima video. Coba lanjutkan.',
    )
  const file = await res.json<{ id: string; size: string; mimeType: string }>()
  if (file.id !== r.remote || Number(file.size) !== r.size || file.mimeType !== r.mime)
    throw fail(409, 'Metadata Drive tidak sesuai.')
  return r.size
}
async function save(c: Ctx, r: Row, offset: number, parts = r.parts) {
  const ready = offset === r.size
  const out = await c.env.DB.prepare(
    `UPDATE stage_videos SET offset=?,status=?,parts=?,upload=CASE WHEN ? THEN NULL ELSE upload END,touched=?,lease=0 WHERE id=? AND lease=?`,
  )
    .bind(offset, ready ? 'ready' : 'pending', ready ? '[]' : parts, ready ? 1 : 0, Date.now(), r.id, r.lease)
    .run()
  if (!out.meta.changes) throw fail(409, 'Sesi berubah.')
  return c.json({ offset, ready })
}
app.post('/:id/resume', async (c) => {
  const r = await lock(c)
  try {
    if (r.account) return await save(c, r, await driveChunk(c.env, r, null))
    const obj = await c.env.MEDIA.head(objectKey(r))
    return await save(c, r, obj?.size === r.size ? r.size : r.offset)
  } finally {
    await unlock(c.env, r)
  }
})
app.put('/:id', async (c) => {
  const r = await lock(c)
  try {
    const length = Math.min(chunk, r.size - r.offset)
    if (c.req.header('X-Offset') !== String(r.offset) || Number(c.req.header('Content-Length')) !== length)
      throw fail(409, 'Posisi unggahan berubah. Lanjutkan ulang.')
    const bytes = await c.req.arrayBuffer()
    if (bytes.byteLength !== length || (!r.offset && !validHeader(new Uint8Array(bytes), r.mime)))
      throw fail(400, 'Format video tidak cocok.')
    if (r.account) return await save(c, r, await driveChunk(c.env, r, bytes))
    const upload = c.env.MEDIA.resumeMultipartUpload(objectKey(r), r.upload)
    const parts: R2UploadedPart[] = JSON.parse(r.parts)
    const part = await upload.uploadPart(parts.length + 1, bytes)
    parts.push({ partNumber: part.partNumber, etag: part.etag })
    if (r.offset + length === r.size) {
      const obj = await upload.complete(parts)
      if (obj.size !== r.size) throw Error()
    }
    return await save(c, r, r.offset + length, JSON.stringify(parts))
  } finally {
    await unlock(c.env, r)
  }
})

async function discard(env: Bindings, r: Row) {
  try {
    if (r.remote && r.account) {
      const res = await fetch(base + '/' + r.remote, {
        method: 'DELETE',
        headers: { Authorization: await access(env, r.account, r.tenant) },
        redirect: 'error',
        signal: AbortSignal.timeout(15000),
      })
      if (!res.ok && res.status !== 404) throw fail(409, 'Drive gagal menghapus video. Coba lagi.')
    } else if (r.remote) {
      if (r.upload)
        await env.MEDIA.resumeMultipartUpload(objectKey(r), r.upload)
          .abort()
          .catch(async (err) => {
            if (
              !(await env.MEDIA.head(objectKey(r))) &&
              !/NoSuchUpload|does not exist|10024/.test(String(err))
            )
              throw err
          })
      await env.MEDIA.delete(objectKey(r))
    }
    await env.DB.prepare('DELETE FROM stage_videos WHERE id=? AND lease=?').bind(r.id, r.lease).run()
  } finally {
    await unlock(env, r)
  }
}
app.delete('/:id', async (c) => {
  await discard(c.env, await lock(c, true))
  return c.json({ ok: true })
})
export async function sweep(env: Bindings, tenant: string) {
  const now = Date.now()
  const rows = await env.DB.prepare(
    `UPDATE stage_videos SET status='deleting',lease=? WHERE id IN
 (SELECT id FROM stage_videos WHERE tenant=? AND status!='ready' AND touched<? AND lease<? ORDER BY lease LIMIT 4) RETURNING *`,
  )
    .bind(now + 120000, tenant, now - ttl, now)
    .all<Row>()
  await Promise.allSettled(rows.results.map((r) => discard(env, r)))
}
app.post('/cleanup', async (c) => {
  await sweep(c.env, c.get('auth').tenantId)
  return c.json({ ok: true })
})
app.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(
    `SELECT id,fingerprint,name,mime,size,status,offset,created,CASE WHEN account IS NULL THEN 'R2' ELSE 'Drive' END provider FROM stage_videos WHERE tenant=? ORDER BY created DESC`,
  )
    .bind(c.get('auth').tenantId)
    .all()
  return c.json(results)
})
export function interval(range: string | undefined, size: number) {
  if (!range) return { start: 0, end: size - 1 }
  const m = /^bytes=(\d*)-(\d*)$/.exec(range)
  if (!m || (!m[1] && !m[2])) return null
  const start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]))
  const end = m[1] && m[2] ? Math.min(size - 1, Number(m[2])) : size - 1
  return start > end || start >= size ? null : { start, end }
}
app.get('/:id/play', (c) => streamVideo(c, c.get('auth').tenantId, c.req.param('id')))
export async function streamVideo(c: Ctx, tenant: string, id: string) {
  const r = await c.env.DB.prepare("SELECT * FROM stage_videos WHERE tenant=? AND id=? AND status='ready'")
    .bind(tenant, id)
    .first<Row>()
  if (!r) throw fail(404, 'Video tidak tersedia.')
  const range = c.req.header('Range'),
    iv = interval(range, r.size)
  if (!iv) return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + r.size } })
  const { start, end } = iv,
    length = end - start + 1
  const headers = new Headers({
    'Content-Type': r.mime,
    'Content-Length': String(length),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'Cross-Origin-Resource-Policy': 'same-origin',
  })
  if (range) headers.set('Content-Range', `bytes ${start}-${end}/${r.size}`)
  let body: ReadableStream | null = null
  if (c.req.method !== 'HEAD') {
    if (r.account) {
      const res = await fetch(base + '/' + r.remote + '?alt=media', {
        redirect: 'error',
        headers: {
          Authorization: await access(c.env, r.account, r.tenant),
          ...(range ? { Range: 'bytes=' + start + '-' + end } : {}),
        },
      })
      if (
        res.status !== (range ? 206 : 200) ||
        (range && res.headers.get('Content-Range') !== headers.get('Content-Range'))
      )
        throw fail(409, 'Drive tidak bisa memutar video.')
      body = res.body
    } else {
      const obj = await c.env.MEDIA.get(objectKey(r), { range: { offset: start, length } })
      if (!obj) throw fail(404, 'Video tidak ditemukan.')
      body = obj.body
    }
  }
  return new Response(body, { status: range ? 206 : 200, headers })
}
export default app
