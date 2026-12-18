import { Hono } from 'hono'
import { z } from 'zod'
import { audit, fail, readBody, type AppEnv } from '../env'
import { driveEnabledForTenant } from '../lib/drive'
import { storagePlanLimit } from '../lib/storage-quota'
import { requireAuth } from '../session'
import { requirePlatformAdmin } from './billing'

const app = new Hono<AppEnv>()
app.use(requireAuth)
app.use(requirePlatformAdmin)

app.get('/', async (c) => {
  const { results } = await c.env.DB.prepare(`SELECT t.id,t.name,l.limit_bytes AS overrideBytes,
    (SELECT account FROM tenant_managed_drive WHERE tenant=t.id) AS managedDrive,
    ${storagePlanLimit} AS planBytes,
    COALESCE((SELECT SUM(size) FROM media WHERE tenant_id=t.id),0) AS usedBytes
    FROM tenants t LEFT JOIN tenant_storage_limits l ON l.tenant_id=t.id ORDER BY t.name,t.id`)
    .bind(Date.now()).all()
  return c.json(results)
})

app.put('/:id', async (c) => {
  const { limitMiB } = await readBody(c, z.object({ limitMiB:z.number().int().min(0).max(50 * 1024 ** 2).nullable() }))
  const tenant = c.req.param('id')
  const db = c.env.DB
  if (!await db.prepare('SELECT id FROM tenants WHERE id=?').bind(tenant).first())
    throw fail(404, 'Tenant tidak ditemukan')
  if (limitMiB === null) {
    await db.prepare('DELETE FROM tenant_storage_limits WHERE tenant_id=?').bind(tenant).run()
  } else {
    await db.prepare(`INSERT INTO tenant_storage_limits VALUES (?,?)
      ON CONFLICT(tenant_id) DO UPDATE SET limit_bytes=excluded.limit_bytes`)
      .bind(tenant,limitMiB*1024**2).run()
  }
  audit(c,'storage.quota_updated',{tenant,limitMiB})
  return c.json({ok:true})
})

app.put('/:id/managed-drive', async (c) => {
  if (c.req.header('Origin') !== new URL(c.req.url).origin) throw fail(403, 'Origin tidak valid')
  const { account } = await readBody(c, z.object({ account: z.string().length(16).nullable() }))
  const tenant = c.req.param('id')
  const db = c.env.DB
  if (!await db.prepare('SELECT 1 FROM tenants WHERE id=?').bind(tenant).first())
    throw fail(404, 'Tenant tidak ditemukan')
  if (account === null) {
    await db.prepare('DELETE FROM tenant_managed_drive WHERE tenant=?').bind(tenant).run()
  } else {
    if (!(await driveEnabledForTenant(c.env, tenant))) throw fail(409, 'Drive belum tersedia untuk tenant ini')
    const saved = await db.prepare(`INSERT INTO tenant_managed_drive (tenant, account)
      SELECT ?,id FROM storage_accounts WHERE id=? AND platform_managed=1 AND provider='gdrive'
      ON CONFLICT(tenant) DO UPDATE SET account=excluded.account`).bind(tenant, account).run()
    if (!saved.meta.changes) throw fail(404, 'Akun penyimpanan Castora tidak ditemukan')
  }
  audit(c, 'storage.assignment_updated', { tenant, account })
  return c.json({ ok: true })
})

export default app
