import { Hono } from 'hono'
import { z } from 'zod'
import { directVideoLink, isYoutubeLink } from '../../shared/links'
import { IMAGE_SECONDS, MAX_DRIVE_MOVE_BYTES, UPLOAD_PART_SIZE } from '../../shared/types'
import { audit, fail, readBody, type AppEnv, type Bindings, type Ctx } from '../env'
import { driveEnabledForTenant } from '../lib/drive'
import { newId } from '../lib/crypto'
import { assertRoom } from '../lib/plan'
import { copyR2VideoToDrive, driveAuthorization, driveFetch, finishDriveUpload, putDrivePart, startDriveUpload, trashDriveMedia, withDriveLease, type DriveMedia } from '../lib/drive-media'
import { storageUsage, tenantStorageLimit } from '../lib/storage-quota'
import { requireAuth, requirePerm } from '../session'
import { isPlatformAdmin, requirePlatformAdmin } from './billing'

const app = new Hono<AppEnv>()
app.use(requireAuth)

const title = z.string().trim().min(1).max(200)
const key = (tenantId: string, mediaId: string) => `t/${tenantId}/m/${mediaId}`
export const thumbKey = (tenantId: string, mediaId: string) => `t/${tenantId}/thumb/${mediaId}`

const COLUMNS = `id, kind, title, status, source, youtube_id AS youtubeId, url, mime, size, duration, width, height,
  has_thumb AS hasThumb, CASE
    WHEN ? = 0 AND (
      EXISTS (SELECT 1 FROM tenant_managed_drive WHERE tenant=media.tenant_id)
      OR EXISTS (SELECT 1 FROM storage_accounts WHERE id=media.drive_account AND platform_managed=1)
    ) THEN NULL
    WHEN drive_account IS NOT NULL THEN 'drive' WHEN r2_key IS NOT NULL THEN 'r2' ELSE NULL END AS storage, CASE WHEN ? = 1 AND drive_account IS NOT NULL AND r2_key IS NOT NULL THEN 1 ELSE 0 END AS hasR2Backup, error, start_date AS startDate, end_date AS endDate, created_at AS createdAt`

app.get('/', async (c) => {
  const { tenantId, userId } = c.get('auth')
  const [user, usage] = await Promise.all([
    c.env.ADMIN_EMAILS
      ? c.env.DB.prepare('SELECT email FROM users WHERE id=?').bind(userId).first<{ email: string }>()
      : null,
    storageUsed(c.env, tenantId),
  ])
  const platformAdmin = user ? isPlatformAdmin(c.env, user.email) : false
  const list = await c.env.DB.prepare(`SELECT ${COLUMNS} FROM media WHERE tenant_id = ? ORDER BY created_at DESC`)
    .bind(Number(platformAdmin), Number(platformAdmin), tenantId)
    .all()
  c.header('Cache-Control', 'private, no-store')
  return c.json({ items: list.results, used: usage })
})

async function storageUsed(env: Bindings, tenantId: string) {
  const row = await env.DB.prepare('SELECT COALESCE(SUM(size), 0) AS used FROM media WHERE tenant_id = ?')
    .bind(tenantId)
    .first<{ used: number }>()
  return row?.used ?? 0
}

async function assertQuota(c: Ctx, size: number) {
  const { rules } = await assertRoom(c, 'maxMedia')
  if (!rules.maxStorage) {
    throw fail(403, `Paket ${rules.label} hanya menerima video dari tautan. Upgrade paket untuk upload video.`)
  }
  if ((await storageUsed(c.env, c.get('auth').tenantId)) + size > rules.maxStorage) {
    throw fail(413, 'Kuota penyimpanan paket Anda tidak cukup untuk video ini')
  }
}

const ALLOWED_MIME = ['video/mp4', 'video/webm']

app.post('/uploads', requirePerm('media'), async (c) => {
  const body = await readBody(
    c,
    z.object({
      title,
      size: z.number().int().positive(),
      mime: z.enum(ALLOWED_MIME),
      duration: z.number().positive().nullable(),
      width: z.number().int().positive().nullable(),
      height: z.number().int().positive().nullable(),
      source: z.enum(['upload', 'gdrive', 'dropbox', 'onedrive']).default('upload'),
      storage: z.enum(['drive','r2','auto']).default('r2'),
    }),
  )
  await assertQuota(c, body.size)
  const a = c.get('auth')
  const id = newId()
  const enabled = await driveEnabledForTenant(c.env, a.tenantId) && c.env.DRIVE_CLIENT_ID && c.env.DRIVE_CLIENT_SECRET && c.env.DRIVE_KEY
  const managed = await c.env.DB.prepare('SELECT account FROM tenant_managed_drive WHERE tenant=?')
    .bind(a.tenantId).first<{account: string}>()
  const preference = managed ? 'auto' : body.storage
  if (preference==='drive' && !enabled) throw fail(409,'Upload Drive belum tersedia')
  if (enabled && preference!=='r2') {
    try {
      if (await startDriveUpload(c, id, body, managed?.account ?? null)) return c.json({id,partSize:UPLOAD_PART_SIZE, ...(managed ? {} : { storage: 'drive' })})
    } catch (error) {
      if (preference==='drive' || await c.env.DB.prepare('SELECT 1 FROM media WHERE id=?').bind(id).first()) throw error
    }
    if (preference==='drive') throw fail(409,'Akun Drive tenant tidak aktif atau kuotanya tidak cukup')
  }
  const upload = await c.env.MEDIA.createMultipartUpload(key(a.tenantId, id), {
    httpMetadata: { contentType: body.mime },
  })
  let reserved
  try {
    reserved = await c.env.DB.prepare(
      `INSERT INTO media (id, tenant_id, kind, title, status, source, r2_key, upload_id, mime, size, duration, width, height, created_by, created_at)
       SELECT ?, ?, 'file', ?, 'uploading', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?
       WHERE ${storageUsage}+? <= ${tenantStorageLimit}`,
    ).bind(id, a.tenantId, body.title, body.source, upload.key, upload.uploadId, body.mime,
      body.size, body.duration, body.width, body.height, a.userId, Date.now(),
      a.tenantId, body.size, Date.now(), a.tenantId).run()
  } catch (error) {
    await upload.abort().catch(() => {})
    throw error
  }
  if (!reserved.meta.changes) {
    await upload.abort().catch(() => {})
    throw fail(413, 'Kuota penyimpanan tenant tidak cukup untuk video ini')
  }
  return c.json({ id, partSize: UPLOAD_PART_SIZE })
})

type UploadRow = Omit<DriveMedia,'drive_account'> & {
  drive_account: string | null; r2_key: string; upload_id: string; status: string; platform_managed: number
}
function driveBacked(row: UploadRow): row is UploadRow & DriveMedia {
  return row.drive_account !== null
}

async function pendingUpload(c: Ctx): Promise<UploadRow> {
  const row = await c.env.DB.prepare(
    `SELECT id,tenant_id,r2_key,upload_id,mime,size,title,status,drive_account,drive_file,drive_session,
      EXISTS (SELECT 1 FROM storage_accounts WHERE id=media.drive_account AND platform_managed=1) AS platform_managed
      FROM media WHERE id=? AND tenant_id=? AND status='uploading'`,
  )
    .bind(c.req.param('id'), c.get('auth').tenantId)
    .first<UploadRow>()
  if (!row) throw fail(404, 'Unggahan tidak ditemukan')
  return row
}

app.put('/uploads/:id/parts/:n', requirePerm('media'), async (c) => {
  const n = Number(c.req.param('n'))
  if (!Number.isInteger(n) || n < 1 || n > 10_000) throw fail(400, 'Bagian tidak valid')
  const row = await pendingUpload(c)
  const length = Number(c.req.header('Content-Length'))
  if (length>UPLOAD_PART_SIZE) throw fail(413,'Ukuran bagian tidak valid')
  const data = await c.req.arrayBuffer()
  if (driveBacked(row)) {
    await withDriveLease(c.env,row,async()=>putDrivePart(c.env,row,n,data))
    return c.json({ partNumber: n, etag: row.platform_managed ? `${row.id}-${n}` : 'drive' })
  }
  if (!data.byteLength || data.byteLength > UPLOAD_PART_SIZE) throw fail(413, 'Ukuran bagian tidak valid')
  const upload = c.env.MEDIA.resumeMultipartUpload(row.r2_key, row.upload_id)
  const part = await upload.uploadPart(n, data)
  return c.json({ partNumber: part.partNumber, etag: part.etag })
})

function looksLikeVideo(head: Uint8Array): boolean {
  const ascii = (from: number, to: number) => String.fromCharCode(...head.slice(from, to))
  const isMp4 = ascii(4, 8) === 'ftyp'
  const isWebm = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3
  return isMp4 || isWebm
}

app.post('/uploads/:id/complete', requirePerm('media'), async (c) => {
  const body = await readBody(
    c,
    z.object({ parts: z.array(z.object({ partNumber: z.number().int(), etag: z.string() })).min(1) }),
  )
  const row = await pendingUpload(c)
  const id = c.req.param('id')
  if (driveBacked(row)) {
    await withDriveLease(c.env,row,async lease=>finishDriveUpload(c.env,row,lease,looksLikeVideo))
    audit(c,'media.uploaded',{title:row.title})
    return c.json({ ok:true })
  }
  const upload = c.env.MEDIA.resumeMultipartUpload(row.r2_key, row.upload_id)

  const reject = async (reason: string) => {
    await c.env.MEDIA.delete(row.r2_key)
    await c.env.DB.prepare("UPDATE media SET status = 'failed', size = 0, error = ?, upload_id = NULL WHERE id = ?")
      .bind(reason, id)
      .run()
    throw fail(400, reason)
  }

  let object: R2Object
  try {
    object = await upload.complete(body.parts)
  } catch {
    await upload.abort().catch(() => {})
    return reject('Unggahan tidak lengkap, silakan ulangi')
  }
  if (object.size !== row.size) return reject('Ukuran file tidak sesuai, unggahan kemungkinan terpotong')

  const head = await c.env.MEDIA.get(row.r2_key, { range: { offset: 0, length: 16 } })
  if (!head || !looksLikeVideo(new Uint8Array(await head.arrayBuffer()))) {
    return reject('File bukan video MP4/WebM yang valid')
  }

  await c.env.DB.prepare("UPDATE media SET status = 'ready', upload_id = NULL WHERE id = ?").bind(id).run()
  audit(c, 'media.uploaded', { title: row.title })
  return c.json({ ok: true })
})

app.delete('/uploads/:id', requirePerm('media'), async (c) => {
  const row = await pendingUpload(c)
  if (driveBacked(row)) {
    await withDriveLease(c.env,row,async lease=>{
      await trashDriveMedia(c.env,row)
      await c.env.DB.prepare("DELETE FROM media WHERE id=? AND tenant_id=? AND status='uploading' AND drive_lease=?")
        .bind(row.id,row.tenant_id,lease).run()
    })
    return c.json({ok:true})
  }
  await c.env.MEDIA.resumeMultipartUpload(row.r2_key, row.upload_id)
    .abort()
    .catch(() => {})
  await c.env.DB.prepare('DELETE FROM media WHERE id = ?').bind(c.req.param('id')).run()
  return c.json({ ok: true })
})

function imageMime(head: Uint8Array): 'image/jpeg' | 'image/png' | 'image/webp' | null {
  const ascii = (from: number, to: number) => String.fromCharCode(...head.slice(from, to))
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'image/jpeg'
  if (head[0] === 0x89 && ascii(1, 4) === 'PNG') return 'image/png'
  if (ascii(0, 4) === 'RIFF' && ascii(8, 12) === 'WEBP') return 'image/webp'
  return null
}

const MAX_IMAGE = 8 * 1024 * 1024

// Photos are small enough to arrive in one request; the dashboard scales them to TV size first.
app.put('/images', requirePerm('media'), async (c) => {
  const meta = z
    .object({ title, width: z.coerce.number().int().positive(), height: z.coerce.number().int().positive() })
    .safeParse(c.req.query())
  if (!meta.success) throw fail(400, 'Data foto tidak lengkap')
  const data = await c.req.arrayBuffer()
  if (!data.byteLength || data.byteLength > MAX_IMAGE) throw fail(413, 'Ukuran foto maksimal 8 MB')
  const mime = imageMime(new Uint8Array(data.slice(0, 16)))
  if (!mime) throw fail(400, 'File bukan foto JPG, PNG, atau WebP yang valid')
  await assertQuota(c, data.byteLength)

  const a = c.get('auth')
  const id = newId()
  const storageKey = key(a.tenantId, id)
  const reserved = await c.env.DB.prepare(
    `INSERT INTO media (id, tenant_id, kind, title, status, source, r2_key, mime, size, duration, width, height, created_by, created_at)
     SELECT ?, ?, 'file', ?, 'uploading', 'upload', ?, ?, ?, ?, ?, ?, ?, ?
     WHERE ${storageUsage}+? <= ${tenantStorageLimit}`,
  ).bind(id, a.tenantId, meta.data.title, storageKey, mime, data.byteLength, IMAGE_SECONDS,
    meta.data.width, meta.data.height, a.userId, Date.now(), a.tenantId, data.byteLength, Date.now(), a.tenantId).run()
  if (!reserved.meta.changes) throw fail(413, 'Kuota penyimpanan tenant tidak cukup untuk foto ini')
  try {
    await c.env.MEDIA.put(storageKey, data, { httpMetadata: { contentType: mime } })
    const ready = await c.env.DB.prepare("UPDATE media SET status='ready' WHERE id=? AND tenant_id=? AND status='uploading'")
      .bind(id,a.tenantId).run()
    if (!ready.meta.changes) throw fail(409, 'Unggahan foto dibatalkan')
  } catch (error) {
    await c.env.MEDIA.delete(storageKey).catch(() => {})
    await c.env.DB.prepare("DELETE FROM media WHERE id=? AND tenant_id=? AND status='uploading'").bind(id,a.tenantId).run()
    throw error
  }
  audit(c, 'media.uploaded', { title: meta.data.title })
  return c.json({ id })
})

app.put('/:id/thumb', requirePerm('media'), async (c) => {
  const { tenantId } = c.get('auth')
  const id = c.req.param('id')
  const exists = await c.env.DB.prepare('SELECT 1 FROM media WHERE id = ? AND tenant_id = ?').bind(id, tenantId).first()
  if (!exists) throw fail(404, 'Video tidak ditemukan')
  const data = await c.req.arrayBuffer()
  if (!data.byteLength || data.byteLength > 512 * 1024) throw fail(413, 'Thumbnail terlalu besar')
  await c.env.MEDIA.put(thumbKey(tenantId, id), data, { httpMetadata: { contentType: 'image/jpeg' } })
  await c.env.DB.prepare('UPDATE media SET has_thumb = 1 WHERE id = ?').bind(id).run()
  return c.json({ ok: true })
})

function youtubeId(input: string): string | null {
  if (/^[\w-]{11}$/.test(input)) return input
  let url: URL
  try {
    url = new URL(input)
  } catch {
    return null
  }
  const host = url.hostname.replace(/^(www|m|music)\./, '')
  let id: string | null = null
  if (host === 'youtu.be') id = url.pathname.slice(1)
  else if (host === 'youtube.com' || host === 'youtube-nocookie.com') {
    id = url.searchParams.get('v') ?? url.pathname.match(/^\/(?:embed|shorts|live)\/([\w-]{11})/)?.[1] ?? null
  }
  return id && /^[\w-]{11}$/.test(id) ? id : null
}

app.post('/youtube', requirePerm('media'), async (c) => {
  const body = await readBody(c, z.object({ url: z.string().trim().max(500), title: title.optional() }))
  const id = youtubeId(body.url)
  if (!id) throw fail(400, 'Tautan YouTube tidak dikenali')
  await assertRoom(c, 'maxMedia')

  // oEmbed fails for private, removed, or embed-disabled videos, which could never play on a TV anyway.
  const res = await fetch(
    `https://www.youtube.com/oembed?format=json&url=${encodeURIComponent(`https://www.youtube.com/watch?v=${id}`)}`,
  )
  if (!res.ok) throw fail(400, 'Video YouTube tidak ditemukan atau tidak mengizinkan pemutaran di luar YouTube')
  const meta = await res.json<{ title?: string }>()

  const a = c.get('auth')
  const mediaId = newId()
  const finalTitle = body.title ?? meta.title ?? 'Video YouTube'
  await c.env.DB.prepare(
    `INSERT INTO media (id, tenant_id, kind, title, status, source, youtube_id, created_by, created_at)
     VALUES (?, ?, 'youtube', ?, 'ready', 'youtube', ?, ?, ?)`,
  )
    .bind(mediaId, a.tenantId, finalTitle.slice(0, 200), id, a.userId, Date.now())
    .run()
  audit(c, 'media.youtube_added', { title: finalTitle })
  return c.json({ id: mediaId })
})

async function firstBytes(url: string): Promise<Uint8Array | null> {
  try {
    const res = await fetch(url, { headers: { range: 'bytes=0-63' }, signal: AbortSignal.timeout(10_000) })
    if (!res.ok || !res.body) return null
    const reader = res.body.getReader()
    const { value } = await reader.read()
    // Hosts that ignore Range would otherwise stream the whole file.
    await reader.cancel().catch(() => {})
    return value ?? null
  } catch {
    return null
  }
}

app.post('/link', requirePerm('media'), async (c) => {
  const body = await readBody(
    c,
    z.object({
      url: z.string().trim().max(1000),
      title,
      image: z.boolean().default(false),
      duration: z.number().positive().max(86_400).optional(),
      width: z.number().int().positive().nullable(),
      height: z.number().int().positive().nullable(),
    }),
  )
  if (!body.image && !body.duration) throw fail(400, 'Durasi video tidak terbaca')
  if (isYoutubeLink(body.url)) throw fail(400, 'Tautan YouTube ditambahkan lewat pemutar YouTube')
  const url = directVideoLink(body.url)
  if (!url) throw fail(400, 'Tautan harus berupa alamat https ke file video atau foto')
  await assertRoom(c, 'maxMedia')

  const head = await firstBytes(url)
  if (!head) throw fail(400, 'Tautan tidak bisa dibuka. Pastikan file dibagikan untuk siapa saja yang punya tautan.')
  const mime = body.image ? imageMime(head) : null
  if (body.image && !mime) throw fail(400, 'Tautan ini tidak mengarah langsung ke foto JPG, PNG, atau WebP')
  if (!body.image && (head.length < 12 || !looksLikeVideo(head))) {
    throw fail(400, 'Tautan ini tidak mengarah langsung ke file video MP4 atau WebM')
  }

  const a = c.get('auth')
  const id = newId()
  await c.env.DB.prepare(
    `INSERT INTO media (id, tenant_id, kind, title, status, source, url, mime, duration, width, height, created_by, created_at)
     VALUES (?, ?, 'link', ?, 'ready', 'link', ?, ?, ?, ?, ?, ?, ?)`,
  )
    .bind(id, a.tenantId, body.title, url, mime, body.duration ?? IMAGE_SECONDS, body.width, body.height, a.userId, Date.now())
    .run()
  audit(c, 'media.link_added', { title: body.title })
  return c.json({ id })
})

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Tanggal harus berformat TTTT-BB-HH')

app.patch('/:id', requirePerm('media'), async (c) => {
  const body = await readBody(
    c,
    z.object({
      title,
      duration: z.number().int().min(3).max(3600).optional(),
      startDate: day.nullable().optional(),
      endDate: day.nullable().optional(),
    }),
  )
  if (body.startDate && body.endDate && body.startDate > body.endDate) {
    throw fail(400, 'Tanggal mulai harus sebelum tanggal selesai')
  }
  // Only a photo's time on screen is ours to set; a video's length is a fact about the file.
  await c.env.DB.prepare(
    `UPDATE media SET title = ?, duration = CASE WHEN ? IS NOT NULL AND mime LIKE 'image/%' THEN ? ELSE duration END,
       start_date = ?, end_date = ?
     WHERE id = ? AND tenant_id = ?`,
  )
    .bind(
      body.title,
      body.duration ?? null,
      body.duration ?? null,
      body.startDate ?? null,
      body.endDate ?? null,
      c.req.param('id'),
      c.get('auth').tenantId,
    )
    .run()
  return c.json({ ok: true })
})

app.post('/:id/move-to-r2', requirePlatformAdmin, async (c) => {
  if (c.req.header('Origin') !== new URL(c.req.url).origin) throw fail(403, 'Origin tidak valid')
  const { tenantId } = c.get('auth')
  const id = c.req.param('id')
  const { DB, MEDIA } = c.env
  const row = await DB.prepare(
    "SELECT id,tenant_id,title,mime,size,status,r2_key,drive_account,drive_file,drive_session FROM media WHERE id=? AND tenant_id=? AND kind='file'",
  ).bind(id, tenantId).first<UploadRow>()
  if (!row) throw fail(404, 'Video tidak ditemukan')
  if (!driveBacked(row) || !row.drive_file || row.status !== 'ready' || !ALLOWED_MIME.includes(row.mime))
    throw fail(409, 'Hanya video siap tayang dari Google Drive yang bisa dipindahkan')
  if (row.size <= 0 || row.size > MAX_DRIVE_MOVE_BYTES)
    throw fail(413, 'Pemindahan mendukung video hingga 64 MiB')

  await withDriveLease(c.env, row, async (lease) => {
    const backup = row.r2_key && (await MEDIA.head(row.r2_key))?.size === row.size ? row.r2_key : null
    const target = backup ?? key(tenantId, id) + '/' + newId()
    try {
      if (!backup) await copyDriveVideoToR2(c, row, target)
      const changed = await DB.prepare(
        `UPDATE media SET r2_key=?,drive_account=NULL,drive_file=NULL,drive_written_at=NULL
         WHERE id=? AND tenant_id=? AND status='ready' AND drive_account=? AND drive_file=?
           AND drive_lease=? AND drive_lease>?`,
      ).bind(target, id, tenantId, row.drive_account, row.drive_file, lease, Date.now()).run()
      if (!changed.meta.changes) throw fail(409, 'Video berubah saat dipindahkan. Coba lagi.')
    } catch (error) {
      // D1 may have committed even if the response failed. Keep a target that might be in use.
      const reference = await DB.prepare('SELECT 1 AS used FROM media WHERE id=? AND tenant_id=? AND r2_key=?')
        .bind(id, tenantId, target).first().catch(() => ({ used: 1 }))
      if (!reference && !backup) await MEDIA.delete(target).catch(() => {})
      throw error
    }
  })
  audit(c, 'media.moved_to_r2', { title: row.title, id })
  return c.json({ ok: true })
})

async function copyDriveVideoToR2(c: Ctx, row: DriveMedia, target: string) {
  const { MEDIA } = c.env
  const authorization = await driveAuthorization(c.env, row.drive_account, row.tenant_id)
  const signal = AbortSignal.timeout(75_000)
  const upload = await MEDIA.createMultipartUpload(target, { httpMetadata: { contentType: row.mime } })
  const parts: R2UploadedPart[] = []
  const hashes: Uint8Array[] = []
  const hash = async (bytes: ArrayBuffer) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  try {
    for (let offset = 0; offset < row.size; offset += UPLOAD_PART_SIZE) {
      signal.throwIfAborted()
      const length = Math.min(UPLOAD_PART_SIZE, row.size - offset)
      const end = offset + length - 1
      const source = await driveFetch(row, authorization, `bytes=${offset}-${end}`, signal)
      if (source.headers.get('Content-Range') !== `bytes ${offset}-${end}/${row.size}` ||
          Number(source.headers.get('Content-Length')) !== length) {
        await source.body?.cancel()
        throw fail(409, 'Ukuran bagian dari Google Drive tidak cocok')
      }
      const bytes = await source.arrayBuffer()
      if (bytes.byteLength !== length) throw fail(409, 'Bagian video dari Google Drive terpotong')
      hashes.push(await hash(bytes))
      parts.push(await upload.uploadPart(parts.length + 1, bytes))
    }
    signal.throwIfAborted()
    const completed = await upload.complete(parts)
    if (completed.size !== row.size) throw fail(409, 'Ukuran salinan R2 tidak cocok')
    for (let part = 0; part < hashes.length; part++) {
      signal.throwIfAborted()
      const offset = part * UPLOAD_PART_SIZE
      const length = Math.min(UPLOAD_PART_SIZE, row.size - offset)
      const copy = await MEDIA.get(target, { range: { offset, length } })
      if (!copy) throw fail(409, 'Salinan R2 tidak ditemukan')
      const bytes = await copy.arrayBuffer()
      const digest = await hash(bytes)
      if (bytes.byteLength !== length || !digest.every((byte, i) => byte === hashes[part][i]))
        throw fail(409, 'Isi salinan R2 tidak cocok')
    }
  } catch (error) {
    await upload.abort().catch(() => {})
    throw error
  }
}

app.post('/:id/move-to-drive', requirePlatformAdmin, async (c) => {
  if (c.req.header('Origin') !== new URL(c.req.url).origin) throw fail(403, 'Origin tidak valid')
  const { tenantId } = c.get('auth')
  if (!(await driveEnabledForTenant(c.env, tenantId))) throw fail(409, 'Google Drive belum tersedia untuk tenant ini')
  const id = c.req.param('id')
  const { DB } = c.env
  const row = await DB.prepare(
    "SELECT id,tenant_id,title,mime,size,status,r2_key,drive_account,drive_file,drive_session FROM media WHERE id=? AND tenant_id=? AND kind='file'",
  ).bind(id, tenantId).first<UploadRow>()
  if (!row) throw fail(404, 'Video tidak ditemukan')
  const source = row.r2_key
  if (row.drive_account || !source || row.status !== 'ready' || !ALLOWED_MIME.includes(row.mime))
    throw fail(409, 'Hanya video siap tayang dari R2 yang bisa dipindahkan')
  if (row.size <= 0 || row.size > MAX_DRIVE_MOVE_BYTES)
    throw fail(413, 'Pemindahan mendukung video hingga 64 MiB')
  const drive = await DB.prepare(
    `SELECT a.id FROM tenant_managed_drive d JOIN storage_accounts a ON a.id=d.account
     WHERE d.tenant=? AND a.platform_managed=1 AND a.provider='gdrive' AND a.status='active'
       AND a.quota_limit_bytes-a.quota_used_bytes >= ? + (
         SELECT COALESCE(SUM(size),0) FROM media WHERE drive_account=a.id
           AND (status='uploading' OR drive_written_at>=a.quota_checked_at)
       )`,
  ).bind(tenantId, row.size).first<{ id: string }>()
  if (!drive) throw fail(409, 'Drive kelolaan tenant belum aktif atau kuotanya tidak cukup')

  await withDriveLease(c.env, row, (lease) => copyR2VideoToDrive(c.env, { ...row, r2_key: source }, drive.id, async (destination) => {
    const changed = await DB.prepare(
      `UPDATE media SET drive_account=?,drive_file=?,drive_written_at=?
       WHERE id=? AND tenant_id=? AND r2_key=? AND drive_account IS NULL AND status='ready'
         AND drive_lease=? AND drive_lease>?
         AND EXISTS (SELECT 1 FROM tenant_managed_drive d JOIN storage_accounts a ON a.id=d.account
                     WHERE d.tenant=? AND d.account=? AND a.status='active')`,
    ).bind(drive.id, destination.drive_file, Date.now(), id, tenantId, source, lease, Date.now(), tenantId, drive.id).run()
    if (!changed.meta.changes) throw fail(409, 'Video atau pengaturan Drive berubah saat dipindahkan')
  }))
  audit(c, 'media.moved_to_drive', { title: row.title, id })
  return c.json({ ok: true })
})

app.delete('/:id', requirePerm('media'), async (c) => {
  const { tenantId } = c.get('auth')
  const id = c.req.param('id')
  const row = await c.env.DB.prepare('SELECT id,tenant_id,title,r2_key,upload_id,mime,size,status,drive_account,drive_file,drive_session FROM media WHERE id=? AND tenant_id=?')
    .bind(id, tenantId)
    .first<UploadRow>()
  if (!row) throw fail(404, 'Video tidak ditemukan')
  const inSchedule = await c.env.DB.prepare(
    "SELECT name FROM schedules WHERE tenant_id = ? AND content_type = 'media' AND content_id = ? LIMIT 1",
  )
    .bind(tenantId, id)
    .first<{ name: string }>()
  if (inSchedule) throw fail(409, `Video masih dipakai jadwal "${inSchedule.name}"`)

  await withDriveLease(c.env, row, async (lease) => {
    if (driveBacked(row)) await trashDriveMedia(c.env, row)
    if (row.r2_key && row.upload_id) {
      await c.env.MEDIA.resumeMultipartUpload(row.r2_key, row.upload_id).abort().catch(() => {})
    }
    await c.env.MEDIA.delete([...(row.r2_key ? [row.r2_key] : []), thumbKey(tenantId, id)])
    await c.env.DB.prepare('DELETE FROM media WHERE id=? AND tenant_id=? AND drive_lease=?')
      .bind(id, tenantId, lease).run()
  })
  audit(c, 'media.deleted', { title: row.title })
  return c.json({ ok: true })
})

export default app
