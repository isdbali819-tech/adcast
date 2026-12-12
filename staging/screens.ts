import { Hono } from 'hono'
import { getCookie, setCookie } from 'hono/cookie'
import { z } from 'zod'
import { fail, readBody, type Ctx, type AppEnv } from '../src/worker/env'
import { newId, newToken, newPairingCode, sha256 } from '../src/worker/lib/crypto'
import { requireAuth } from '../src/worker/session'
import { requirePlatformAdmin } from '../src/worker/routes/billing'
import { canManageDrive } from '../src/worker/lib/drive'
import { streamVideo } from './videos'

export const manager = new Hono<AppEnv>()
manager.use(requireAuth)
manager.use(requirePlatformAdmin)
manager.use(async (c, next) => {
  if (!canManageDrive(c.env, c.get('auth'), new URL(c.req.url).origin)) throw fail(404, 'Tidak tersedia')
  await next()
})
const id = z.string().regex(/^[a-z0-9]{16}$/)
const name = z.string().trim().min(1).max(64)
manager.get('/', async (c) => {
  const tenant = c.get('auth').tenantId
  const lists = await c.env.DB.prepare(
    'SELECT id,name,items FROM stage_lists WHERE tenant=? ORDER BY updated DESC',
  )
    .bind(tenant)
    .all<{ id: string; name: string; items: string }>()
  const screens = await c.env.DB.prepare(
    'SELECT id,name,playlist,seen FROM stage_screens WHERE tenant=? AND expires>? ORDER BY name',
  )
    .bind(tenant, Date.now())
    .all()
  return c.json({
    lists: lists.results.map((r) => ({ ...r, items: JSON.parse(r.items) })),
    screens: screens.results,
  })
})
manager.post('/lists', async (c) => {
  const body = await readBody(c, z.object({ id: id.optional(), name, items: z.array(id).min(1).max(100) }))
  const tenant = c.get('auth').tenantId,
    key = body.id || newId(),
    items = JSON.stringify(body.items)
  const out = await c.env.DB.prepare(
    `INSERT INTO stage_lists(id,tenant,name,items,updated)
 SELECT ?,?,?,?,? WHERE NOT EXISTS(SELECT 1 FROM json_each(?) i WHERE NOT EXISTS
 (SELECT 1 FROM stage_videos v WHERE v.tenant=? AND v.id=i.value AND v.status='ready'))
 AND (EXISTS (SELECT 1 FROM stage_lists WHERE id=? AND tenant=?) OR (SELECT count(*) FROM stage_lists WHERE tenant=?)<50)
 ON CONFLICT(id) DO UPDATE SET name=excluded.name,items=excluded.items,updated=excluded.updated WHERE tenant=excluded.tenant`,
  )
    .bind(key, tenant, body.name, items, Date.now(), items, tenant, key, tenant, tenant)
    .run()
  if (!out.meta.changes) throw fail(409, 'Periksa video atau batas 50 playlist.')
  return c.json({ id: key })
})
manager.delete('/lists/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM stage_lists WHERE id=? AND tenant=?')
    .bind(c.req.param('id'), c.get('auth').tenantId)
    .run()
  return c.json({ ok: true })
})
manager.post('/pair', async (c) => {
  const body = await readBody(c, z.object({ code: z.string().regex(/^[A-Z0-9]{8}$/), name, playlist: id }))
  const tenant = c.get('auth').tenantId
  const out = await c.env.DB.prepare(
    `UPDATE stage_screens SET tenant=?,name=?,playlist=?,code=NULL,expires=?
 WHERE code=? AND tenant IS NULL AND expires>? AND EXISTS(SELECT 1 FROM stage_lists WHERE tenant=? AND id=?)
 AND (SELECT COUNT(*) FROM stage_screens WHERE tenant=? AND expires>?)<20`,
  )
    .bind(
      tenant,
      body.name,
      body.playlist,
      Date.now() + 30 * 86400000,
      body.code,
      Date.now(),
      tenant,
      body.playlist,
      tenant,
      Date.now(),
    )
    .run()
  if (!out.meta.changes) throw fail(409, 'Periksa kode TV, playlist, atau batas 20 layar.')
  return c.json({ ok: true })
})
manager.post('/screens/:id', async (c) => {
  const { playlist } = await readBody(c, z.object({ playlist: id.nullable() }))
  const tenant = c.get('auth').tenantId
  const out = await c.env.DB.prepare(
    'UPDATE stage_screens SET playlist=? WHERE tenant=? AND id=? AND (? IS NULL OR EXISTS(SELECT 1 FROM stage_lists WHERE id=? AND tenant=?))',
  )
    .bind(playlist, tenant, c.req.param('id'), playlist, playlist, tenant)
    .run()
  if (!out.meta.changes) throw fail(404, 'Layar tidak ditemukan.')
  return c.json({ ok: true })
})
manager.delete('/screens/:id', async (c) => {
  await c.env.DB.prepare('DELETE FROM stage_screens WHERE tenant=? AND id=?')
    .bind(c.get('auth').tenantId, c.req.param('id'))
    .run()
  return c.json({ ok: true })
})

export const screen = new Hono<AppEnv>()
const cookie = '__Host-adcast_tv'
type Screen = {
  id: string
  code: string | null
  tenant: string | null
  playlist: string | null
  expires: number
  seen: number
}
async function current(c: Ctx) {
  const token = getCookie(c, cookie)
  if (!token) return null
  return c.env.DB.prepare(
    'SELECT id,code,tenant,playlist,expires,seen FROM stage_screens WHERE token_hash=? AND expires>?',
  )
    .bind(await sha256(token), Date.now())
    .first<Screen>()
}
screen.post('/start', async (c) => {
  if (await current(c)) return c.json({ ok: true })
  const now = Date.now(),
    token = newToken()
  await c.env.DB.prepare('DELETE FROM stage_screens WHERE expires<=?').bind(now).run()
  const result = await c.env.DB.prepare(
    `INSERT INTO stage_screens(id,token_hash,code,expires)
 SELECT ?,?,?,? WHERE (SELECT COUNT(*) FROM stage_screens WHERE tenant IS NULL)<150`,
  )
    .bind(newId(), await sha256(token), newPairingCode() + newPairingCode().slice(0, 2), now + 600000)
    .run()
  if (!result.meta.changes) throw fail(429, 'Tunggu sebelum membuat kode lagi.')
  setCookie(c, cookie, token, {
    httpOnly: true,
    secure: true,
    sameSite: 'Strict',
    path: '/',
    maxAge: 31 * 86400,
  })
  return c.json({ ok: true })
})
screen.get('/', async (c) => {
  const s = await current(c)
  if (!s) throw fail(401, 'Pasangkan TV.')
  if (!s.tenant) return c.json({ code: s.code, expires: s.expires })
  if (Date.now() - s.seen > 45000)
    await c.env.DB.prepare('UPDATE stage_screens SET seen=? WHERE id=?').bind(Date.now(), s.id).run()
  const items = await c.env.DB.prepare(
    `SELECT v.id,v.size,v.mime FROM stage_lists l,json_each(l.items) i
 JOIN stage_videos v ON v.id=i.value AND v.tenant=l.tenant AND v.status='ready'
 WHERE l.id=? AND l.tenant=? ORDER BY CAST(i.key AS INTEGER)`,
  )
    .bind(s.playlist, s.tenant)
    .all()
  return c.json({ device: s.id, items: items.results })
})
screen.get('/media/:id', async (c) => {
  const s = await current(c)
  if (!s?.tenant) throw fail(401, 'Pasangkan TV.')
  const key = c.req.param('id')
  const ok = await c.env.DB.prepare(
    'SELECT 1 FROM stage_lists l,json_each(l.items) i WHERE l.id=? AND l.tenant=? AND i.value=?',
  )
    .bind(s.playlist, s.tenant, key)
    .first()
  if (!ok) throw fail(404, 'Tidak ada di playlist.')
  return streamVideo(c, s.tenant, key)
})
