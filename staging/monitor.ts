import { Hono } from 'hono'
import { fail, type AppEnv, type Bindings } from '../src/worker/env'
import { requirePlatformAdmin } from '../src/worker/routes/billing'
import { requireAuth } from '../src/worker/session'
import { canManageDrive } from '../src/worker/lib/drive'
import { access, chunk } from './videos'

const app = new Hono<AppEnv>()
const GiB = 1024 ** 3
const maxCopy = 64 * 1024 ** 2
const driveUrl = 'https://www.googleapis.com/drive/v3/files/'
type Copy = {
  video: string
  tenant: string
  drive_account: string
  drive_file: string
  r2_key: string
  size: number
  state: 'copying' | 'r2' | 'drive'
  lease: number
  updated: number
}

app.use(requireAuth)
app.use(requirePlatformAdmin)
app.use(async (c, next) => {
  if (!canManageDrive(c.env, c.get('auth'), new URL(c.req.url).origin) || !c.env.MEDIA)
    throw fail(404, 'Tidak tersedia')
  await next()
})

app.get('/', async (c) => {
  const tenant = c.get('auth').tenantId
  const db = c.env.DB
  const [usage, backups, drives, copies] = await Promise.all([
    db
      .prepare(
        'SELECT account IS NULL AS r2, status, COUNT(*) AS files, SUM(size) AS bytes FROM stage_videos WHERE tenant=? GROUP BY r2,status',
      )
      .bind(tenant)
      .all(),
    db
      .prepare("SELECT COALESCE(SUM(size),0) AS r2 FROM stage_copies WHERE tenant=? AND state!='r2'")
      .bind(tenant)
      .first<{ r2: number }>(),
    db
      .prepare(
        'SELECT label,status,quota_limit_bytes,quota_used_bytes,quota_checked_at FROM storage_accounts WHERE EXISTS (SELECT 1 FROM stage_drive_tenants WHERE account=id AND tenant=?) ORDER BY priority',
      )
      .bind(tenant)
      .all(),
    db.prepare('SELECT video,state,size,updated FROM stage_copies WHERE tenant=?').bind(tenant).all(),
  ])
  return c.json({
    usage: usage.results,
    backupBytes: backups?.r2 ?? 0,
    drives: drives.results,
    copies: copies.results,
    r2Limit: GiB,
    maxCopy,
  })
})

function driveMedia(file: string) {
  return driveUrl + encodeURIComponent(file) + '?alt=media'
}

async function copyToR2(env: Bindings, copy: Copy, mime: string) {
  const auth = await access(env, copy.drive_account, copy.tenant)
  const upload = await env.MEDIA.createMultipartUpload(copy.r2_key, { httpMetadata: { contentType: mime } })
  try {
    const parts: R2UploadedPart[] = []
    const hashes: ArrayBuffer[] = []
    const signal = AbortSignal.timeout(75_000)
    for (let start = 0; start < copy.size; start += chunk) {
      const last = Math.min(start + chunk, copy.size) - 1
      const response = await fetch(driveMedia(copy.drive_file), {
        headers: { Authorization: auth, Range: `bytes=${start}-${last}` },
        redirect: 'error',
        signal,
      })
      if (
        response.status !== 206 ||
        response.headers.get('Content-Range') !== `bytes ${start}-${last}/${copy.size}`
      ) {
        await response.body?.cancel()
        throw fail(409, 'Drive tidak mengirim bagian video yang diminta.')
      }
      const data = await response.arrayBuffer()
      if (data.byteLength !== last - start + 1) throw fail(409, 'Ukuran bagian video tidak cocok.')
      hashes.push(await crypto.subtle.digest('SHA-256', data))
      parts.push(await upload.uploadPart(parts.length + 1, data))
    }
    await upload.complete(parts)
    for (let i = 0; i < hashes.length; i++) {
      const offset = i * chunk,
        length = Math.min(chunk, copy.size - offset)
      const result = await env.MEDIA.get(copy.r2_key, { range: { offset, length } })
      if (!result || result.size !== copy.size) throw fail(409, 'Ukuran salinan R2 tidak cocok.')
      const bytes = await result.arrayBuffer()
      const hash = await crypto.subtle.digest('SHA-256', bytes)
      const expected = new Uint8Array(hashes[i])
      if (bytes.byteLength !== length || !new Uint8Array(hash).every((v, j) => v === expected[j]))
        throw fail(409, 'Isi salinan R2 tidak cocok.')
    }
  } catch (error) {
    await upload.abort().catch(() => {})
    throw error
  }
}

app.post('/:id/copy', async (c) => {
  const tenant = c.get('auth').tenantId,
    id = c.req.param('id'),
    now = Date.now()
  const db = c.env.DB,
    lease = now + 180000
  const copy = await db
    .prepare(
      `INSERT INTO stage_copies(video,tenant,drive_account,drive_file,r2_key,size,state,lease,updated)
    SELECT id,tenant,account,remote,'copied/'||tenant||'/'||id||'/'||?,size,'copying',?,?
    FROM stage_videos WHERE id=? AND tenant=? AND status='ready' AND account IS NOT NULL AND lease<? AND size<=?
    AND size+(SELECT COALESCE(SUM(size),0) FROM stage_videos WHERE account IS NULL)
    +(SELECT COALESCE(SUM(size),0) FROM stage_copies WHERE state!='r2')<=?
    ON CONFLICT(video) DO NOTHING RETURNING *`,
    )
    .bind(crypto.randomUUID(), lease, now, id, tenant, now, maxCopy, GiB)
    .first<Copy>()
  if (!copy) throw fail(409, 'Periksa sumber Drive, batas 64 MiB, kapasitas R2, atau salinan yang sudah ada.')
  try {
    const row = await db
      .prepare('SELECT mime FROM stage_videos WHERE id=? AND tenant=?')
      .bind(id, tenant)
      .first<{ mime: string }>()
    if (!row) throw fail(404, 'Video tidak tersedia.')
    await copyToR2(c.env, copy, row.mime)
    const switched = await db.batch([
      db
        .prepare(
          "UPDATE stage_videos SET account=NULL,remote=? WHERE id=? AND tenant=? AND account=? AND status='ready' AND EXISTS(SELECT 1 FROM stage_copies WHERE video=? AND state='copying' AND lease=?)",
        )
        .bind(copy.r2_key, id, tenant, copy.drive_account, id, lease),
      db
        .prepare(
          "UPDATE stage_copies SET state='r2',lease=0,updated=? WHERE video=? AND lease=? AND changes()=1",
        )
        .bind(Date.now(), id, lease),
    ])
    if (!switched[1].meta.changes) throw fail(409, 'Video berubah saat disalin.')
    return c.json({ ok: true })
  } catch (error) {
    const current = await db
      .prepare('SELECT state,lease FROM stage_copies WHERE video=?')
      .bind(id)
      .first<Copy>()
    if (current?.state === 'copying' && current.lease === lease) {
      await c.env.MEDIA.delete(copy.r2_key)
      await db
        .prepare("DELETE FROM stage_copies WHERE video=? AND lease=? AND state='copying'")
        .bind(id, lease)
        .run()
    }
    throw error
  }
})

app.post('/:id/switch', async (c) => {
  const id = c.req.param('id'),
    tenant = c.get('auth').tenantId,
    db = c.env.DB
  const copy = await db
    .prepare("SELECT * FROM stage_copies WHERE video=? AND tenant=? AND state!='copying' AND lease=0")
    .bind(id, tenant)
    .first<Copy>()
  if (!copy) throw fail(409, 'Salinan belum siap.')
  if (copy.state === 'r2') {
    const authorization = await access(c.env, copy.drive_account, copy.tenant)
    const response = await fetch(driveUrl + encodeURIComponent(copy.drive_file) + '?fields=size,trashed', {
      headers: { Authorization: authorization },
      redirect: 'error',
      signal: AbortSignal.timeout(12000),
    })
    if (!response.ok) throw fail(409, 'Cadangan Drive tidak tersedia.')
    const file = await response.json<{ size: string; trashed: boolean }>()
    if (file.trashed || Number(file.size) !== copy.size) throw fail(409, 'Cadangan Drive berubah.')
  } else {
    const file = await c.env.MEDIA.head(copy.r2_key)
    if (file?.size !== copy.size) throw fail(409, 'Cadangan R2 tidak tersedia.')
  }
  const toR2 = copy.state === 'drive'
  const result = await db.batch([
    db
      .prepare(
        `UPDATE stage_videos SET account=?,remote=? WHERE id=? AND tenant=? AND status='ready'
      AND EXISTS(SELECT 1 FROM stage_copies WHERE video=? AND state=? AND updated=? AND lease=0)`,
      )
      .bind(
        toR2 ? null : copy.drive_account,
        toR2 ? copy.r2_key : copy.drive_file,
        id,
        tenant,
        id,
        copy.state,
        copy.updated,
      ),
    db
      .prepare(
        'UPDATE stage_copies SET state=?,updated=? WHERE video=? AND tenant=? AND state=? AND changes()=1',
      )
      .bind(toR2 ? 'r2' : 'drive', Date.now(), id, tenant, copy.state),
  ])
  if (!result[1].meta.changes) throw fail(409, 'Sumber sudah diubah. Muat ulang dashboard.')
  return c.json({ ok: true })
})
app.delete('/:id/backup', async (c) => {
  const tenant = c.get('auth').tenantId,
    id = c.req.param('id'),
    db = c.env.DB,
    now = Date.now()
  const lease = now + 180000
  const copy = await db
    .prepare('UPDATE stage_copies SET lease=? WHERE video=? AND tenant=? AND lease<? RETURNING *')
    .bind(lease, id, tenant, now)
    .first<Copy>()
  if (!copy) throw fail(409, 'Salinan sedang diproses atau tidak tersedia.')
  try {
    if (copy.state === 'r2') {
      const active = await c.env.MEDIA.head(copy.r2_key)
      if (active?.size !== copy.size) throw fail(409, 'File R2 aktif belum dapat diverifikasi.')
      const response = await fetch(driveUrl + encodeURIComponent(copy.drive_file), {
        method: 'PATCH',
        redirect: 'error',
        signal: AbortSignal.timeout(12000),
        headers: {
          Authorization: await access(c.env, copy.drive_account, copy.tenant),
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ trashed: true }),
      })
      if (!response.ok && response.status !== 404)
        throw fail(409, 'Cadangan Drive gagal dipindahkan ke Sampah.')
    } else {
      await c.env.MEDIA.delete(copy.r2_key)
    }
    await db.prepare('DELETE FROM stage_copies WHERE video=? AND lease=?').bind(id, lease).run()
    return c.json({ ok: true })
  } finally {
    await db.prepare('UPDATE stage_copies SET lease=0 WHERE video=? AND lease=?').bind(id, lease).run()
  }
})
export default app
