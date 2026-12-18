import { Hono } from 'hono'
import { z } from 'zod'
import { PLANS } from '../src/shared/plans'
import { fail, readBody, type AppEnv } from '../src/worker/env'
import { canManageDrive } from '../src/worker/lib/drive'
import { requirePlatformAdmin } from '../src/worker/routes/billing'
import { requireAuth } from '../src/worker/session'

const MiB = 1024 ** 2
const planLimits = Object.entries(PLANS).map(([plan, rules]) => `WHEN '${plan}' THEN ${rules.maxStorage}`)
export const defaultQuota = `CASE WHEN t.plan_expires_at IS NOT NULL
  AND t.plan_expires_at <= unixepoch('subsec')*1000 THEN 0
  ELSE CASE t.plan ${planLimits.join(' ')} ELSE 0 END END`

// Bind the tenant ID. Upload admission reads this expression inside the reservation INSERT.
export const effectiveQuota = `(SELECT COALESCE(q.limit_bytes,${defaultQuota})
  FROM tenants t LEFT JOIN stage_tenant_quotas q ON q.tenant=t.id WHERE t.id=?)`

const app = new Hono<AppEnv>()
app.use(requireAuth)
app.use(requirePlatformAdmin)
app.use(async (c, next) => {
  if (!canManageDrive(c.env, c.get('auth'), new URL(c.req.url).origin)) throw fail(404, 'Tidak tersedia.')
  await next()
})
app.get('/', async (c) => {
  const tenants = await c.env.DB.prepare(
    `SELECT t.id,t.name,t.plan,
    ${defaultQuota} AS plan_bytes, q.limit_bytes AS override_bytes,
    COALESCE(q.limit_bytes,${defaultQuota}) AS limit_bytes,
    COALESCE((SELECT SUM(v.size) FROM stage_videos v WHERE v.tenant=t.id),0) AS used_bytes
    FROM tenants t LEFT JOIN stage_tenant_quotas q ON q.tenant=t.id
    ORDER BY t.name,t.id`,
  ).all()
  return c.json(tenants.results)
})

app.put('/:tenant', async (c) => {
  const { limitMiB } = await readBody(
    c,
    z.object({
      limitMiB: z
        .number()
        .int()
        .min(0)
        .max(50 * 1024 ** 2)
        .nullable(),
    }),
  )
  const tenant = c.req.param('tenant')
  const db = c.env.DB
  if (!(await db.prepare('SELECT 1 FROM tenants WHERE id=?').bind(tenant).first()))
    throw fail(404, 'Tenant tidak ditemukan.')
  if (limitMiB === null) {
    await db.prepare('DELETE FROM stage_tenant_quotas WHERE tenant=?').bind(tenant).run()
  } else {
    await db
      .prepare(
        `INSERT INTO stage_tenant_quotas (tenant,limit_bytes) VALUES (?,?)
      ON CONFLICT(tenant) DO UPDATE SET limit_bytes=excluded.limit_bytes`,
      )
      .bind(tenant, limitMiB * MiB)
      .run()
  }
  return c.json({ ok: true })
})
export default app
