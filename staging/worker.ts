// Isolated API for the Drive trial. No registration, media, billing, cron or production bindings.
import { Hono } from 'hono'
import { csrf } from 'hono/csrf'
import { HTTPException } from 'hono/http-exception'
import type { AppEnv } from '../src/worker/env'
import storage from '../src/worker/routes/storage'
import auth from '../src/worker/routes/auth'

const app = new Hono<AppEnv>()
app.onError((error, c) => error instanceof HTTPException
  ? c.json({ error: error.message }, error.status)
  : c.json({ error: 'Layanan uji tidak tersedia' }, 500))

app.use(async (c, next) => {
  c.header('Cache-Control', 'no-store')
  c.header('Referrer-Policy', 'no-referrer')
  c.header('X-Robots-Tag', 'noindex, nofollow')
  c.header('X-Content-Type-Options', 'nosniff')
  c.header('Content-Security-Policy', "default-src 'none'; frame-ancestors 'none'; base-uri 'none'")
  const env = c.env
  if (new URL(c.req.url).origin !== env.DRIVE_ORIGIN) return c.notFound()
  if (c.req.path === '/health' && c.req.method === 'GET') {
    await env.DB.prepare('SELECT id FROM storage_accounts LIMIT 0').all()
    await env.DB.prepare('SELECT state_hash FROM storage_oauth_states LIMIT 0').all()
    return c.json({ service: 'AdCast Drive staging', database: 'ok' })
  }
  if (!env.DRIVE_OPERATOR || !env.ADMIN_EMAILS || !env.DRIVE_CLIENT_ID || !env.DRIVE_CLIENT_SECRET || !env.DRIVE_KEY)
    return c.json({ error: 'Staging terkunci. Konfigurasi operator dan Google Drive belum lengkap.' }, 503)
  if (c.req.path.startsWith('/api/auth/') && ![
    '/api/auth/login', '/api/auth/2fa/verify', '/api/auth/me', '/api/auth/logout',
  ].includes(c.req.path)) return c.notFound()
  if (c.req.method !== 'GET' && c.req.header('Origin') !== env.DRIVE_ORIGIN) return c.notFound()
  await next()
})
app.use('/api/*', csrf())
app.route('/api/auth', auth)
app.route('/api/storage', storage)
app.get('/storage', c => c.redirect('/api/storage'))
export default app
