import { UPLOAD_PART_SIZE } from '../../shared/types'
import { fail, type Bindings, type Ctx } from '../env'
import { driveKey, exchange, Reconnect, seal, unseal } from './drive'
import { storageUsage, tenantStorageLimit } from './storage-quota'

const files = 'https://www.googleapis.com/drive/v3/files/'
const uploads =
  'https://www.googleapis.com/upload/drive/v3/files?uploadType=resumable&fields=id,size,mimeType'
const googleOrigin = 'https://www.googleapis.com'
const timeout = (ms = 15000) => AbortSignal.timeout(ms)

export type DriveMedia = {
  id: string
  tenant_id: string
  title: string
  mime: string
  size: number
  drive_account: string
  drive_file: string | null
  drive_session: string | null
  status: string
}

export async function driveAuthorization(env: Bindings, account: string, tenant: string) {
  if (!env.DRIVE_KEY || !env.DRIVE_CLIENT_ID || !env.DRIVE_CLIENT_SECRET)
    throw fail(409, 'Penyimpanan video belum tersedia')
  const row = await env.DB.prepare(
    `SELECT a.provider_subject,a.encrypted_refresh_token FROM storage_accounts a WHERE a.id=? AND (
      EXISTS (SELECT 1 FROM drive_tenants d WHERE d.account=a.id AND d.tenant=?) OR
      (a.platform_managed=1 AND (
        EXISTS (SELECT 1 FROM media m WHERE m.drive_account=a.id AND m.tenant_id=?)
        OR EXISTS (SELECT 1 FROM tenant_managed_drive d WHERE d.account=a.id AND d.tenant=?)
      ))
    )`,
  )
    .bind(account, tenant, tenant, tenant)
    .first<{ provider_subject: string; encrypted_refresh_token: string }>()
  if (!row) throw fail(404, 'Penyimpanan video tidak ditemukan')
  const refresh = await unseal(
    await driveKey(env.DRIVE_KEY),
    'drive:' + row.provider_subject,
    row.encrypted_refresh_token,
  )
  try {
    return 'Bearer ' + (await exchange(env, { grant_type: 'refresh_token', refresh_token: refresh })).access
  } catch (error) {
    if (error instanceof Reconnect) {
      await env.DB.prepare(
        `UPDATE storage_accounts SET status='reauth_required',resume_paused=(status='paused'),updated_at=?
        WHERE id=? AND encrypted_refresh_token=? AND status!='reauth_required'`,
      )
        .bind(Date.now(), account, row.encrypted_refresh_token)
        .run()
    }
    throw fail(409, 'Penyimpanan video sedang tidak tersedia. Coba lagi.')
  }
}

type NewVideo = {
  title: string
  size: number
  mime: string
  duration: number | null
  width: number | null
  height: number | null
  source: string
}
export async function startDriveUpload(c: Ctx, id: string, video: NewVideo, managedAccount: string | null = null) {
  const env = c.env
  const { tenantId, userId } = c.get('auth')
  const now = Date.now(),
    lease = now + 120000
  const row = await env.DB.prepare(
    `INSERT INTO media
    (id,tenant_id,kind,title,status,source,mime,size,duration,width,height,created_by,created_at,drive_account,drive_lease)
    SELECT ?,?,'file',?,'uploading',?,?,?,?,?,?,?,?,a.id,?
    FROM storage_accounts a
    WHERE a.provider='gdrive' AND a.status='active'
    AND ${managedAccount === null
      ? 'EXISTS (SELECT 1 FROM drive_tenants d WHERE d.account=a.id AND d.tenant=?)'
      : 'a.platform_managed=1 AND EXISTS (SELECT 1 FROM tenant_managed_drive d WHERE d.account=a.id AND d.tenant=? AND d.account=?)'}
    AND ${storageUsage}+? <= ${tenantStorageLimit}
    AND a.quota_limit_bytes-a.quota_used_bytes >= ? + (SELECT COALESCE(SUM(size),0) FROM media v
      WHERE v.drive_account=a.id AND (v.status='uploading' OR v.drive_written_at>=a.quota_checked_at))
    ORDER BY a.priority,a.id LIMIT 1
    RETURNING drive_account`,
  )
    .bind(
      id,
      tenantId,
      video.title,
      video.source,
      video.mime,
      video.size,
      video.duration,
      video.width,
      video.height,
      userId,
      now,
      lease,
      tenantId,
      ...(managedAccount === null ? [] : [managedAccount]),
      tenantId,
      video.size,
      now,
      tenantId,
      video.size,
    )
    .first<{ drive_account: string }>()
  if (!row) return false
  try {
    const authorization = await driveAuthorization(env, row.drive_account, tenantId)
    const { remote, encrypted } = await openDriveUpload(env, tenantId, id, video, authorization)
    const saved = await env.DB.prepare(
      'UPDATE media SET drive_file=?,drive_session=?,drive_lease=0 WHERE id=? AND tenant_id=? AND drive_lease=?',
    )
      .bind(remote, encrypted, id, tenantId, lease)
      .run()
    if (!saved.meta.changes) throw fail(409, 'Sesi upload berubah')
    return true
  } catch (error) {
    await env.DB.prepare(
      'DELETE FROM media WHERE id=? AND tenant_id=? AND drive_lease=? AND drive_session IS NULL',
    )
      .bind(id, tenantId, lease)
      .run()
    throw error
  }
}

async function openDriveUpload(
  env: Bindings, tenantId: string, id: string, video: Pick<NewVideo, 'mime' | 'size' | 'title'>, authorization: string,
) {
  const generated = await fetch(files + 'generateIds?count=1&space=drive', {
    headers: { Authorization: authorization },
    redirect: 'error',
    signal: timeout(),
  })
  if (!generated.ok) throw fail(409, 'Gagal menyediakan ID video')
  const remote = (await generated.json<{ ids: string[] }>()).ids?.[0]
  if (!remote || !/^[\w-]+$/.test(remote)) throw fail(409, 'ID video penyimpanan tidak valid')
  const res = await fetch(uploads, {
    method: 'POST',
    redirect: 'error',
    signal: timeout(),
    headers: {
      Authorization: authorization,
      'Content-Type': 'application/json',
      'X-Upload-Content-Type': video.mime,
      'X-Upload-Content-Length': String(video.size),
    },
    body: JSON.stringify({
      id: remote,
      name: video.title,
      mimeType: video.mime,
      appProperties: { adcastVideo: id },
    }),
  })
  const link = res.headers.get('Location')
  if (!res.ok || !link || new URL(link).origin !== googleOrigin)
    throw fail(409, 'Sesi unggah gagal dibuat')
  const encrypted = await seal(
    await driveKey(env.DRIVE_KEY!),
    'production-upload:' + tenantId + ':' + id,
    link,
  )
  return { remote, encrypted }
}

export async function withDriveLease<T>(env: Bindings, row: Omit<DriveMedia, 'drive_account'> & { drive_account: string | null }, run: (lease: number) => Promise<T>) {
  const now = Date.now(),
    lease = now + 120000
  const locked = await env.DB.prepare(
    'UPDATE media SET drive_lease=? WHERE id=? AND tenant_id=? AND drive_account IS ? AND status=? AND drive_session IS ? AND drive_lease<=?',
  )
    .bind(lease, row.id, row.tenant_id, row.drive_account, row.status, row.drive_session, now)
    .run()
  if (!locked.meta.changes) throw fail(409, 'Video sedang diproses. Coba lagi.')
  try {
    return await run(lease)
  } finally {
    await env.DB.prepare('UPDATE media SET drive_lease=0 WHERE id=? AND tenant_id=? AND drive_lease=?')
      .bind(row.id, row.tenant_id, lease)
      .run()
  }
}

function checkedFile(row: DriveMedia, data: { id: string; size: string; mimeType: string }) {
  if (data.id !== row.drive_file || Number(data.size) !== row.size || data.mimeType !== row.mime)
    throw fail(409, 'Metadata video tidak cocok')
}

async function sessionRequest(
  env: Bindings,
  row: DriveMedia,
  authorization: string,
  offset?: number,
  bytes?: ArrayBuffer,
  signal?: AbortSignal,
) {
  if (!row.drive_session) throw fail(409, 'Sesi unggah tidak tersedia')
  const url = await unseal(
    await driveKey(env.DRIVE_KEY!),
    'production-upload:' + row.tenant_id + ':' + row.id,
    row.drive_session,
  )
  if (new URL(url).origin !== googleOrigin) throw fail(409, 'Sesi unggah tidak valid')
  const range = bytes && offset !== undefined ? `${offset}-${offset + bytes.byteLength - 1}` : '*'
  const reply = await fetch(url, {
    method: 'PUT',
    redirect: 'manual',
    signal: signal ? AbortSignal.any([signal, timeout(45000)]) : timeout(45000),
    headers: {
      Authorization: authorization,
      'Content-Type': row.mime,
      'Content-Range': `bytes ${range}/${row.size}`,
    },
    body: bytes ?? new ArrayBuffer(0),
  })
  if (reply.status === 308) {
    const range = reply.headers.get('Range')
    if (!range) return 0
    const end = /^bytes=0-(\d+)$/.exec(range)
    const received = end ? Number(end[1]) + 1 : NaN
    if (!Number.isSafeInteger(received) || received >= row.size)
      throw fail(409, 'Posisi unggahan tidak valid')
    return received
  }
  if (reply.status === 404 || reply.status === 410) {
    await reply.body?.cancel()
    const file = await fetch(mediaURL(row) + '?fields=id,size,mimeType,trashed', {
      redirect: 'error',
      signal: timeout(),
      headers: { Authorization: authorization },
    })
    if (file.ok) {
      const metadata = await file.json<{ id: string; size: string; mimeType: string; trashed: boolean }>()
      if (!metadata.trashed) {
        checkedFile(row, metadata)
        return row.size
      }
    }
  }
  if (!reply.ok) throw fail(409, 'Sesi unggah tidak tersedia. Coba ulangi unggahan.')
  checkedFile(row, await reply.json<{ id: string; size: string; mimeType: string }>())
  return row.size
}

export async function putDrivePart(env: Bindings, row: DriveMedia, part: number, bytes: ArrayBuffer) {
  const offset = (part - 1) * UPLOAD_PART_SIZE
  if (offset >= row.size || bytes.byteLength !== Math.min(UPLOAD_PART_SIZE, row.size - offset))
    throw fail(400, 'Ukuran bagian unggahan tidak sesuai')
  const access = await driveAuthorization(env, row.drive_account, row.tenant_id)
  const received = await sessionRequest(env, row, access)
  const end = offset + bytes.byteLength
  if (received >= end) return
  if (received < offset) throw fail(409, 'Bagian unggahan sebelumnya belum tersimpan')
  const stored = await sessionRequest(env, row, access, received, bytes.slice(received - offset))
  if (stored < end) throw fail(409, 'Bagian unggahan belum lengkap. Coba lagi.')
}

export async function finishDriveUpload(
  env: Bindings,
  row: DriveMedia,
  lease: number,
  looksLikeVideo: (bytes: Uint8Array) => boolean,
) {
  const authorization = await driveAuthorization(env, row.drive_account, row.tenant_id)
  if ((await sessionRequest(env, row, authorization)) !== row.size)
    throw fail(409, 'Unggahan belum lengkap')
  const end = Math.min(15, row.size - 1)
  const head = await driveFetch(row, authorization, `bytes=0-${end}`)
  if (
    head.headers.get('Content-Range') !== `bytes 0-${end}/${row.size}` ||
    Number(head.headers.get('Content-Length')) !== end + 1
  ) {
    await head.body?.cancel()
    throw fail(409, 'Awal file video tidak dapat diverifikasi')
  }
  if (!looksLikeVideo(new Uint8Array(await head.arrayBuffer())))
    throw fail(400, 'File bukan video MP4/WebM yang valid')
  const result = await env.DB.prepare(
    `UPDATE media SET status='ready',drive_session=NULL,drive_written_at=?
    WHERE id=? AND tenant_id=? AND status='uploading' AND drive_lease=?`,
  )
    .bind(Date.now(), row.id, row.tenant_id, lease)
    .run()
  if (!result.meta.changes) throw fail(409, 'Sesi upload berubah')
}

function mediaURL(row: DriveMedia) {
  if (!row.drive_file || !/^[\w-]+$/.test(row.drive_file)) throw fail(404, 'File video tidak ditemukan')
  return files + row.drive_file
}

export async function driveFetch(row: DriveMedia, authorization: string, range?: string, signal?: AbortSignal) {
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), 15000)
  let reply: Response
  try {
    reply = await fetch(mediaURL(row) + '?alt=media', {
      redirect: 'error',
      signal: signal ? AbortSignal.any([controller.signal, signal]) : controller.signal,
      headers: {
        Authorization: authorization,
        'Accept-Encoding': 'identity',
        ...(range ? { Range: range } : {}),
      },
    })
  } finally {
    clearTimeout(timer)
  }
  if (reply.status !== (range ? 206 : 200)) {
    await reply.body?.cancel()
    throw fail(409, 'Video tidak dapat dibaca')
  }
  return reply
}

export function driveRange(value: string, size: number) {
  const match = /^bytes=(\d*)-(\d*)$/.exec(value)
  if (!match || (!match[1] && !match[2])) return null
  const start = match[1] ? Number(match[1]) : Math.max(0, size - Number(match[2]))
  const end = match[1] && match[2] ? Math.min(size - 1, Number(match[2])) : size - 1
  return Number.isSafeInteger(start) && start <= end && start < size ? { start, end } : null
}

export async function streamDriveMedia(c: Ctx, row: DriveMedia) {
  const range = c.req.header('Range')
  const interval = range ? driveRange(range, row.size) : null
  if (range && !interval)
    return new Response(null, { status: 416, headers: { 'Content-Range': 'bytes */' + row.size } })
  const contentRange = interval ? `bytes ${interval.start}-${interval.end}/${row.size}` : null
  const length = interval ? interval.end - interval.start + 1 : row.size
  const headers = new Headers({
    'Content-Type': row.mime,
    'Content-Length': String(length),
    'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, no-store',
    'X-Content-Type-Options': 'nosniff',
  })
  if (contentRange) headers.set('Content-Range', contentRange)
  if (c.req.method === 'HEAD') return new Response(null, { status: interval ? 206 : 200, headers })
  const access = await driveAuthorization(c.env, row.drive_account, row.tenant_id)
  const upstream = await driveFetch(
    row,
    access,
    interval ? `bytes=${interval.start}-${interval.end}` : undefined,
  )
  if (
    Number(upstream.headers.get('Content-Length')) !== length ||
    (contentRange && upstream.headers.get('Content-Range') !== contentRange)
  ) {
    await upstream.body?.cancel()
    throw fail(409, 'Rentang video tidak sesuai')
  }
  return new Response(upstream.body, { status: interval ? 206 : 200, headers })
}

export async function trashDriveMedia(env: Bindings, row: DriveMedia) {
  if (!row.drive_file) return
  const authorization = await driveAuthorization(env, row.drive_account, row.tenant_id)
  await trashDriveFile(row, authorization)
}

async function trashDriveFile(row: DriveMedia, authorization: string) {
  const res = await fetch(mediaURL(row), {
    method: 'PATCH',
    redirect: 'error',
    signal: timeout(),
    headers: { Authorization: authorization, 'Content-Type': 'application/json' },
    body: JSON.stringify({ trashed: true }),
  })
  if (!res.ok && res.status !== 404) throw fail(409, 'Video gagal dipindahkan ke Sampah')
  await res.body?.cancel()
}

export async function copyR2VideoToDrive(
  env: Bindings,
  source: Omit<DriveMedia, 'drive_account'> & { r2_key: string },
  account: string,
  commit: (destination: DriveMedia) => Promise<void>,
) {
  const authorization = await driveAuthorization(env, account, source.tenant_id)
  const { remote, encrypted } = await openDriveUpload(env, source.tenant_id, source.id, source, authorization)
  const destination: DriveMedia = { ...source, drive_account: account, drive_file: remote, drive_session: encrypted }
  const signal = AbortSignal.timeout(75_000)
  const hashes: Uint8Array[] = []
  const hash = async (bytes: ArrayBuffer) => new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))
  try {
    for (let offset = 0; offset < source.size; offset += UPLOAD_PART_SIZE) {
      signal.throwIfAborted()
      const length = Math.min(UPLOAD_PART_SIZE, source.size - offset)
      const part = await env.MEDIA.get(source.r2_key, { range: { offset, length } })
      if (!part || part.size !== source.size) throw fail(409, 'File sumber R2 berubah atau tidak tersedia')
      const bytes = await part.arrayBuffer()
      if (bytes.byteLength !== length) throw fail(409, 'Bagian video R2 terpotong')
      hashes.push(await hash(bytes))
      if (await sessionRequest(env, destination, authorization, offset, bytes, signal) !== offset + length)
        throw fail(409, 'Bagian video belum tersimpan di Drive')
    }
    for (let part = 0; part < hashes.length; part++) {
      signal.throwIfAborted()
      const offset = part * UPLOAD_PART_SIZE
      const length = Math.min(UPLOAD_PART_SIZE, source.size - offset)
      const end = offset + length - 1
      const copy = await driveFetch(destination, authorization, `bytes=${offset}-${end}`, signal)
      if (copy.headers.get('Content-Range') !== `bytes ${offset}-${end}/${source.size}` ||
          Number(copy.headers.get('Content-Length')) !== length) {
        await copy.body?.cancel()
        throw fail(409, 'Ukuran salinan Drive tidak cocok')
      }
      const bytes = await copy.arrayBuffer()
      const digest = await hash(bytes)
      if (bytes.byteLength !== length || !digest.every((byte, i) => byte === hashes[part][i]))
        throw fail(409, 'Isi salinan Drive tidak cocok')
    }
    await commit(destination)
  } catch (error) {
    // Keep the verified destination when D1 may have committed despite a failed response.
    const reference = await env.DB.prepare('SELECT 1 AS used FROM media WHERE id=? AND tenant_id=? AND drive_file=?')
      .bind(source.id, source.tenant_id, remote).first().catch(() => ({ used: 1 }))
    if (!reference) await trashDriveFile(destination, authorization).catch(() => {})
    throw error
  }
}
