import { trashDriveMedia, withDriveLease, type DriveMedia } from './drive-media'
import { DAY, PURGE_AFTER_DAYS } from '../../shared/plans'
import type { Bindings } from '../env'
import { notifyTenant } from './push'

export const PURGED_NOTE = `File dihapus otomatis ${PURGE_AFTER_DAYS} hari setelah paket berakhir`

/**
 * Deletes uploaded files of businesses whose trial or paid plan ended long ago, so storage
 * nobody pays for doesn't pile up. The library entry stays, marked as removed.
 */
export async function purgeLapsedUploads(env: Bindings, now = Date.now()): Promise<number> {
  const { results } = await env.DB.prepare(
    `SELECT m.id, m.tenant_id, m.r2_key FROM media m JOIN tenants t ON t.id = m.tenant_id
     WHERE m.kind = 'file' AND m.r2_key IS NOT NULL AND m.drive_account IS NULL AND m.drive_lease<=? AND m.status != 'failed'
       AND NOT EXISTS (SELECT 1 FROM tenant_storage_limits WHERE tenant_id=t.id)
       AND t.plan != 'free' AND t.plan_expires_at IS NOT NULL AND t.plan_expires_at < ?
     LIMIT 400`,
  )
    .bind(now, now - PURGE_AFTER_DAYS * DAY)
    .all<{ id: string; tenant_id: string; r2_key: string }>()
  if (!results.length) return 0

  await env.MEDIA.delete(results.flatMap((m) => [m.r2_key, `t/${m.tenant_id}/thumb/${m.id}`]))
  const mark = env.DB.prepare(
    "UPDATE media SET status = 'failed', size = 0, r2_key = NULL, upload_id = NULL, has_thumb = 0, error = ? WHERE id = ?",
  )
  await env.DB.batch(results.map((m) => mark.bind(PURGED_NOTE, m.id)))

  const perTenant = new Map<string, number>()
  for (const m of results) perTenant.set(m.tenant_id, (perTenant.get(m.tenant_id) ?? 0) + 1)
  await Promise.all(
    [...perTenant].map(([tenantId, count]) =>
      notifyTenant(env, tenantId, 'File upload dihapus', `${count} file hasil upload dihapus karena paket sudah berakhir lebih dari ${PURGE_AFTER_DAYS} hari.`),
    ),
  )
  return results.length
}


/** Bounded daily cleanup for Drive uploads. Keep the row if Google refuses the cleanup. */
export async function purgeDriveUploads(env: Bindings, now = Date.now()) {
  const {results} = await env.DB.prepare(`SELECT m.id,m.tenant_id,m.title,m.mime,m.size,m.status,
    m.drive_account,m.drive_file,m.drive_session,m.r2_key FROM media m JOIN tenants t ON t.id=m.tenant_id
    WHERE m.drive_account IS NOT NULL AND m.drive_lease<=? AND (
      (m.status='uploading' AND m.created_at<?) OR
      (m.status='ready' AND t.plan!='free' AND t.plan_expires_at<? AND NOT EXISTS(
        SELECT 1 FROM tenant_storage_limits l WHERE l.tenant_id=t.id
      ))
    ) ORDER BY m.created_at LIMIT 10`).bind(now,now-2*DAY,now-PURGE_AFTER_DAYS*DAY).all<DriveMedia & { r2_key: string | null }>()
  for (const row of results) {
    try {
      await withDriveLease(env,row,async lease=>{
        if (row.status==='ready') {
          const stillExpired=await env.DB.prepare(`SELECT 1 FROM tenants t WHERE id=? AND t.plan!='free'
            AND t.plan_expires_at<? AND NOT EXISTS(SELECT 1 FROM tenant_storage_limits WHERE tenant_id=t.id)`)
            .bind(row.tenant_id,now-PURGE_AFTER_DAYS*DAY).first()
          if (!stillExpired) return
        }
        await trashDriveMedia(env,row)
        await env.MEDIA.delete([...(row.r2_key ? [row.r2_key] : []), `t/${row.tenant_id}/thumb/${row.id}`])
        if (row.status==='uploading') {
          await env.DB.prepare('DELETE FROM media WHERE id=? AND tenant_id=? AND drive_lease=?')
            .bind(row.id,row.tenant_id,lease).run()
        } else {
          await env.DB.prepare(`UPDATE media SET status='failed',size=0,drive_account=NULL,drive_file=NULL,
            drive_session=NULL,r2_key=NULL,has_thumb=0,error=? WHERE id=? AND tenant_id=? AND drive_lease=?`)
            .bind(PURGED_NOTE,row.id,row.tenant_id,lease).run()
        }
      })
    } catch {
      // Keep the reservation and retry on a later run, including after OAuth reconnection.
    }
  }
}
