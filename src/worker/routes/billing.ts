import { createCheckout, checkPayment } from '../lib/midtrans'
import { Hono } from 'hono'
import { createMiddleware } from 'hono/factory'
import { z } from 'zod'
import {
  effectivePlan,
  extendedExpiry,
  ORDER_TTL,
  PAID_PLANS,
  periodOf,
  PLANS,
  type Order,
  type PaidPlan,
} from '../../shared/plans'
import { qrisMerchant, qrisWithAmount } from '../../shared/qris'
import { audit, fail, readBody, type AppEnv, type Bindings, type Ctx } from '../env'
import { newId } from '../lib/crypto'
import { tenantPlan, usage } from '../lib/plan'
import { notifyTenant } from '../lib/push'
import { requireAuth, requirePerm } from '../session'

const app = new Hono<AppEnv>()
app.use(requireAuth)

const ORDER_COLUMNS = `o.id, o.plan, o.months, o.price, o.unique_code AS uniqueCode, o.amount, o.status, o.note, o.provider,
  o.discount_amount AS discountAmount,o.promo_code AS promoCode,o.invoice_number AS invoiceNumber,
  o.created_at AS createdAt, o.expires_at AS expiresAt, o.claimed_at AS claimedAt, o.decided_at AS decidedAt`

export const isPlatformAdmin = (env: Bindings, email: string) =>
  [env.ADMIN_EMAILS, env.QA_ADDITIONAL_ADMIN_EMAIL].filter(Boolean).join(',')
    .split(',')
    .map((e) => e.trim().toLowerCase())
    .filter(Boolean)
    .includes(email.toLowerCase())

// An order the payer hasn't marked as paid frees its amount after a day. Marked ones wait for a decision.
const expireStale = (db: D1Database, now: number) =>
  db
    .prepare("UPDATE orders SET status = 'expired' WHERE status = 'pending' AND claimed_at IS NULL AND expires_at < ?")
    .bind(now)
    .run()

const rupiah = (n: number) => `Rp ${n.toLocaleString('id-ID')}`

app.get('/', async (c) => {
  const { tenantId } = c.get('auth')
  const db = c.env.DB
  const now = Date.now()
  await expireStale(db, now)
  const [plan, used, orders] = await Promise.all([
    tenantPlan(db, tenantId, now),
    usage(db, tenantId),
    db
      .prepare(`SELECT ${ORDER_COLUMNS} FROM orders o WHERE o.tenant_id = ? ORDER BY o.created_at DESC LIMIT 20`)
      .bind(tenantId)
      .all<Order>(),
  ])
  const catalog = await db.prepare('SELECT id,label,price,rules_json AS rulesJson,active FROM plan_catalog ORDER BY price').all()
  const payload = c.env.QRIS_PAYLOAD ?? ''
  const open = orders.results.find((o) => o.status === 'pending')
  return c.json({
    merchant: qrisMerchant(payload),
    plan: plan.id,
    expiresAt: plan.expiresAt,
    usage: used,
    open: open ? { ...open, qris: open.provider === 'midtrans' ? null : qrisWithAmount(payload, open.amount) } : null,
    orders: orders.results,
    catalog: catalog.results,
  })
})

app.get('/invoices', async c => {
  const { tenantId } = c.get('auth')
  const { results } = await c.env.DB.prepare(`SELECT ${ORDER_COLUMNS} FROM orders o WHERE o.tenant_id=? AND o.status='paid'
    ORDER BY o.decided_at DESC LIMIT 100`).bind(tenantId).all()
  return c.json(results)
})

app.post('/orders', requirePerm('settings'), async (c) => {
  const body = await readBody(c, z.object({ plan: z.enum(PAID_PLANS as [PaidPlan, ...PaidPlan[]]), months: z.number().int(), promoCode: z.string().trim().max(40).optional() }))
  const period = periodOf(body.months)
  if (!period) throw fail(400, 'Durasi tidak tersedia')
  const midtrans = Boolean(c.env.MIDTRANS_SANDBOX_SERVER_KEY)
  if (!midtrans && !qrisMerchant(c.env.QRIS_PAYLOAD ?? '')) throw fail(400, 'Pembayaran belum disiapkan di server ini')

  const a = c.get('auth')
  const db = c.env.DB
  const now = Date.now()
  await expireStale(db, now)
  const waiting = await db
    .prepare("SELECT 1 FROM orders WHERE tenant_id = ? AND status = 'pending' AND (provider='midtrans' OR claimed_at IS NOT NULL)")
    .bind(a.tenantId)
    .first()
  if (waiting) throw fail(409, 'Masih ada pembayaran yang menunggu konfirmasi. Tunggu hasilnya sebelum membuat pesanan baru.')
  await db
    .prepare("UPDATE orders SET status = 'cancelled', decided_at = ? WHERE tenant_id = ? AND status = 'pending' AND provider='manual' AND claimed_at IS NULL")
    .bind(now, a.tenantId)
    .run()

  const configured = await db.prepare('SELECT price,active FROM plan_catalog WHERE id=?').bind(body.plan).first<{price:number;active:number}>()
  if (configured?.active === 0) throw fail(400, 'Paket ini sedang tidak tersedia')
  const price = (configured?.price ?? PLANS[body.plan].price) * period.pay
  let promoCode: string | null = null
  let discount = 0
  if (body.promoCode) {
    promoCode = body.promoCode.toUpperCase()
    const promo = await db.prepare('SELECT * FROM promo_codes WHERE code=?').bind(promoCode).first<{active:number;starts_at:number|null;ends_at:number|null;max_uses:number|null;uses_count:number;eligible_plan:string|null;discount_type:string;discount_value:number}>()
    if (!promo || promo.active !== 1 || (promo.starts_at !== null && promo.starts_at > now) || (promo.ends_at !== null && promo.ends_at < now) || (promo.max_uses !== null && promo.uses_count >= promo.max_uses) || (promo.eligible_plan && promo.eligible_plan !== body.plan)) throw fail(400, 'Kode promo tidak berlaku untuk pesanan ini')
    discount = promo.discount_type === 'percent' ? Math.floor(price * Math.min(99,promo.discount_value) / 100) : Math.min(price - 1,promo.discount_value)
  }
  const finalPrice = Math.max(1, price - discount)
  if (midtrans) {
    const id = newId()
    const res = await db.prepare(`INSERT OR IGNORE INTO orders (id, tenant_id, plan, months, days, price, unique_code, amount, created_by, created_by_name, created_at, expires_at, provider)
      SELECT ?,?,?,?,?,?,0,?,?,?,?,?,'midtrans' WHERE NOT EXISTS
      (SELECT 1 FROM orders WHERE tenant_id=? AND status='pending')`)
      .bind(id, a.tenantId, body.plan, period.months, period.days, price, finalPrice, a.userId, a.userName, now, now + ORDER_TTL, a.tenantId).run()
    if (!res.meta.changes) throw fail(409, 'Masih ada pesanan yang belum selesai')
    await db.prepare('UPDATE orders SET discount_amount=?,promo_code=? WHERE id=?').bind(discount,promoCode,id).run()
    audit(c, 'billing.order_created', { plan: body.plan, months: period.months, amount: finalPrice, provider: 'midtrans' })
    return c.json({ id })
  }
  for (let attempt = 0; attempt < 8; attempt++) {
    const uniqueCode = 1 + (crypto.getRandomValues(new Uint16Array(1))[0] % 999)
    const id = newId()
    const res = await db
      .prepare(
        `INSERT OR IGNORE INTO orders (id, tenant_id, plan, months, days, price, unique_code, amount, created_by, created_by_name, created_at, expires_at,discount_amount,promo_code)
         VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      )
      .bind(id, a.tenantId, body.plan, period.months, period.days, price, uniqueCode, finalPrice + uniqueCode, a.userId, a.userName, now, now + ORDER_TTL,discount,promoCode)
      .run()
    if (res.meta.changes) {
      audit(c, 'billing.order_created', { plan: body.plan, months: period.months, amount: price + uniqueCode })
      return c.json({ id })
    }
  }
  throw fail(409, 'Gagal membuat kode unik, coba lagi')
})

app.post('/orders/:id/claim', requirePerm('settings'), async (c) => {
  const now = Date.now()
  await expireStale(c.env.DB, now)
  const res = await c.env.DB.prepare(
    "UPDATE orders SET claimed_at = ? WHERE id = ? AND tenant_id = ? AND status = 'pending' AND provider='manual' AND claimed_at IS NULL",
  )
    .bind(now, c.req.param('id'), c.get('auth').tenantId)
    .run()
  if (!res.meta.changes) throw fail(409, 'Pesanan sudah kedaluwarsa atau sudah diproses. Buat pesanan baru.')
  audit(c, 'billing.payment_claimed')
  return c.json({ ok: true })
})

app.post('/orders/:id/cancel', requirePerm('settings'), async (c) => {
  const res = await c.env.DB.prepare(
    "UPDATE orders SET status = 'cancelled', decided_at = ? WHERE id = ? AND tenant_id = ? AND status = 'pending' AND provider='manual' AND claimed_at IS NULL",
  )
    .bind(Date.now(), c.req.param('id'), c.get('auth').tenantId)
    .run()
  if (!res.meta.changes) throw fail(409, 'Pesanan yang sudah ditandai dibayar tidak bisa dibatalkan')
  return c.json({ ok: true })
})

export const requirePlatformAdmin = createMiddleware<AppEnv>(async (c, next) => {
  const user = await c.env.DB.prepare('SELECT email FROM users WHERE id = ?')
    .bind(c.get('auth').userId)
    .first<{ email: string }>()
  if (!user || !isPlatformAdmin(c.env, user.email)) throw fail(404, 'Tidak ditemukan')
  await next()
})

export async function listPlatformOrders(c: Ctx, tenantId: string | null = null) {
  await expireStale(c.env.DB, Date.now())
  const { results } = await c.env.DB.prepare(
    `SELECT ${ORDER_COLUMNS}, t.name AS tenantName, o.created_by_name AS createdByName
     FROM orders o JOIN tenants t ON t.id = o.tenant_id
     WHERE o.status != 'cancelled' AND (? IS NULL OR o.tenant_id=?)
     ORDER BY o.status = 'pending' DESC, o.claimed_at IS NULL, o.created_at DESC LIMIT 100`,
  ).bind(tenantId, tenantId).all()
  return c.json(results)
}

type OrderRow = { tenant_id: string; plan: PaidPlan; months: number; days: number; amount: number; status: string; provider: string; promo_code: string|null }

const openOrder = async (db: D1Database, id: string) => {
  const order = await db
    .prepare('SELECT tenant_id, plan, months, days, amount, status, provider,promo_code FROM orders WHERE id = ?')
    .bind(id)
    .first<OrderRow>()
  // A transfer can land after the order lapsed, so expired orders stay decidable.
  if (!order || !['pending', 'expired'].includes(order.status)) throw fail(409, 'Pesanan ini sudah diproses')
  return order
}

type BillingActor = { id: string | null; name: string }

const billingAudit = (db: D1Database, tenantId: string, actor: BillingActor, action: string, detail: object, now: number) =>
  db.prepare(`INSERT INTO audit_logs (id,tenant_id,user_id,user_name,action,detail,created_at)
    SELECT ?,?,?,?,?,?,? WHERE changes()=1`)
    .bind(newId(), tenantId, actor.id, actor.name, action, JSON.stringify(detail), now)

export async function confirmPlatformOrder(c: Ctx, id: string, actor: BillingActor, provider = 'manual') {
  const db = c.env.DB
  const now = Date.now()
  const order = await openOrder(db, id)
  if (order.provider !== provider) throw fail(409, 'Metode pembayaran berbeda')
  const tenant = await db
    .prepare('SELECT plan, plan_expires_at FROM tenants WHERE id = ?')
    .bind(order.tenant_id)
    .first<{ plan: string; plan_expires_at: number | null }>()
  if (!tenant) throw fail(404, 'Usaha tidak ditemukan')

  const current = { plan: effectivePlan(tenant.plan, tenant.plan_expires_at, now), expiresAt: tenant.plan_expires_at }
  const until = extendedExpiry(current, order, now)
  const invoiceNumber = `CAST-${new Date(now).toISOString().slice(0,7).replace('-','')}-${id.toUpperCase()}`
  const [marked] = await db.batch([
    db
      .prepare(`UPDATE orders SET status='paid',decided_at=?,decided_by=?,invoice_number=? WHERE id=? AND status IN ('pending','expired')
        AND (promo_code IS NULL OR EXISTS (SELECT 1 FROM promo_codes p WHERE p.code=orders.promo_code AND p.active=1 AND (p.max_uses IS NULL OR p.uses_count<p.max_uses)))
        AND EXISTS (SELECT 1 FROM tenants WHERE id=? AND plan=? AND plan_expires_at IS ?)`)
      .bind(now, actor.id, invoiceNumber, id, order.tenant_id, tenant.plan, tenant.plan_expires_at),
    // Guarded on the row above so a double click can't extend the plan twice.
    db
      .prepare(
        'UPDATE tenants SET plan=?,plan_expires_at=? WHERE id=? AND changes()=1',
      )
      .bind(order.plan, until, order.tenant_id),
    billingAudit(db, order.tenant_id, actor, 'billing.paid', {
      orderId: id, plan: order.plan, months: order.months, amount: order.amount,
      before: current, after: { plan: order.plan, expiresAt: until },
    }, now),
    db.prepare('UPDATE promo_codes SET uses_count=uses_count+1 WHERE code=? AND changes()=1').bind(order.promo_code ?? ''),
  ])
  if (!marked.meta.changes) throw fail(409, 'Pesanan ini sudah diproses')

  const date = new Intl.DateTimeFormat('id-ID', { dateStyle: 'long', timeZone: 'Asia/Jakarta' }).format(until)
  c.executionCtx.waitUntil(
    notifyTenant(
      c.env,
      order.tenant_id,
      `Paket ${PLANS[order.plan].label} aktif`,
      `Pembayaran ${rupiah(order.amount)} sudah diterima. Paket berlaku sampai ${date}.`,
    ),
  )
  return c.json({ ok: true, expiresAt: until })
}

export async function rejectPlatformOrder(c: Ctx, id: string, actor: BillingActor) {
  const { note } = await readBody(c, z.object({ note: z.string().trim().max(200).default('') }))
  const db = c.env.DB
  const now = Date.now()
  const order = await openOrder(db, id)
  if (order.provider !== 'manual') throw fail(409, 'Status pesanan ditentukan oleh Midtrans')
  const reason = note || 'Pembayaran tidak ditemukan'
  const [marked] = await db.batch([
    db
      .prepare(
        "UPDATE orders SET status = 'rejected', note = ?, decided_at = ?, decided_by = ? WHERE id = ? AND status IN ('pending', 'expired')",
      )
      .bind(reason, now, actor.id, id),
    billingAudit(db, order.tenant_id, actor, 'billing.rejected', {
      orderId: id, amount: order.amount, note: reason, before: order.status, after: 'rejected',
    }, now),
  ])
  if (!marked.meta.changes) throw fail(409, 'Pesanan ini sudah diproses')
  c.executionCtx.waitUntil(
    notifyTenant(c.env, order.tenant_id, 'Pembayaran belum bisa dikonfirmasi', `${rupiah(order.amount)}: ${reason}.`),
  )
  return c.json({ ok: true })
}

app.get('/admin/orders', requirePlatformAdmin, (c) => listPlatformOrders(c))
app.post('/admin/orders/:id/confirm', requirePlatformAdmin, (c) => {
  const { userId, userName } = c.get('auth')
  return confirmPlatformOrder(c, c.req.param('id'), { id: userId, name: userName })
})
app.post('/admin/orders/:id/reject', requirePlatformAdmin, (c) => {
  const { userId, userName } = c.get('auth')
  return rejectPlatformOrder(c, c.req.param('id'), { id: userId, name: userName })
})

 
const checkoutOrder = (c: Ctx, id: string) => c.env.DB.prepare("SELECT amount,status,expires_at,checkout_url FROM orders WHERE id=? AND tenant_id=? AND provider='midtrans'").bind(id,c.get('auth').tenantId).first<{amount:number;status:string;expires_at:number;checkout_url:string|null}>()
app.post('/orders/:id/checkout', requirePerm('settings'), async c => {
  const key = c.env.MIDTRANS_SANDBOX_SERVER_KEY
  if (!key) throw fail(404,'Midtrans Sandbox belum dikonfigurasi')
  const id = c.req.param('id'), order = await checkoutOrder(c,id), now = Date.now()
  if (!order || order.status !== 'pending' || order.expires_at <= now) throw fail(409,'Pesanan sudah tidak aktif')
  if (order.checkout_url) return c.json({url:order.checkout_url})
  const db = c.env.DB
  const reserved = await db.prepare("UPDATE orders SET checkout_started_at=? WHERE id=? AND status='pending' AND checkout_url IS NULL AND (checkout_started_at IS NULL OR checkout_started_at < ?)").bind(now,id,now-20000).run()
  if (!reserved.meta.changes) throw fail(409,'Checkout sedang disiapkan')
  try {
    const url = await createCheckout(key,id,order.amount)
    await db.prepare('UPDATE orders SET checkout_url=? WHERE id=? AND checkout_started_at=?').bind(url,id,now).run()
    return c.json({url})
  } catch (error) {
    await db.prepare('UPDATE orders SET checkout_started_at=NULL WHERE id=? AND checkout_started_at=?').bind(id,now).run()
    throw error
  }
})
async function syncMidtrans(c: Ctx,id:string) {
  const key = c.env.MIDTRANS_SANDBOX_SERVER_KEY
  if (!key) throw fail(404,'Midtrans Sandbox belum dikonfigurasi')
  const db = c.env.DB
  const order = await db.prepare("SELECT amount,status FROM orders WHERE id=? AND provider='midtrans'").bind(id).first<{amount:number;status:string}>()
  if (!order || order.status === 'paid') return c.json({ok:true,status:order?.status})
  const status = await checkPayment(key,id,order.amount)
  if (status !== 'settlement') {
    if (['expire','deny','cancel'].includes(status)) {
      await db.prepare("UPDATE orders SET status='expired',decided_at=? WHERE id=? AND status='pending'").bind(Date.now(),id).run()
      return c.json({ok:true,status:'expired'})
    }
    return c.json({ok:true,status:'pending'})
  }
  try { await confirmPlatformOrder(c,id,{id:null,name:'Midtrans Sandbox'},'midtrans') }
  catch(error) {
    const latest = await db.prepare('SELECT status FROM orders WHERE id=?').bind(id).first<{status:string}>()
    if (latest?.status !== 'paid') throw error
  }
  return c.json({ok:true,status:'paid'})
}
app.post('/orders/:id/check-payment',requirePerm('settings'),async c => {
  const id = c.req.param('id')
  if (!await checkoutOrder(c,id)) throw fail(404,'Pesanan tidak ditemukan')
  return syncMidtrans(c,id)
})
export const midtransWebhook = new Hono<AppEnv>()
midtransWebhook.post('/',async c => {
  const {order_id} = await readBody(c,z.object({order_id:z.string().regex(/^[a-z0-9]{16}$/)}))
  return syncMidtrans(c,order_id)
})

export default app
