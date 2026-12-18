import { createMiddleware } from 'hono/factory'
import { fail, type AppEnv } from '../src/worker/env'
import { canManageDrive } from '../src/worker/lib/drive'
import { requirePlatformAdmin } from '../src/worker/routes/billing'

export const requireTenantOwner = createMiddleware<AppEnv>(async (c, next) => {
  const auth = c.get('auth')
  const origin = new URL(c.req.url).origin
  if (canManageDrive(c.env, auth, origin)) return requirePlatformAdmin(c, next)
  if (!auth.isOwner || !origin.startsWith('https://') || origin !== c.env.DRIVE_ORIGIN)
    throw fail(404, 'Tidak tersedia')
  return next()
})
