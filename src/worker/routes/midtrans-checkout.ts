import { Hono } from 'hono'
import { z } from 'zod'
import { periodOf, priceOf } from '../../shared/plans'
import { readBody, fail, type AppEnv } from '../env'
import { requireAuth, requirePerm } from '../session'
import { createSnap } from '../lib/midtrans'
const app = new Hono<AppEnv>()
app.use(requireAuth)
app.post('/checkout',requirePerm('settings'),async c=>{
 const key=c.env.MIDTRANS_SERVER_KEY
 if(c.env.MIDTRANS_ENABLED!=='true'||!key||!c.env.MIDTRANS_SIGNATURE_SECRET_KEY) return c.json({error:'Pembayaran otomatis belum tersedia'},503)
 const body=await readBody(c,z.object({plan:z.enum(['pro','business']),months:z.number().int(),requestId:z.string().uuid()}))
 const period=periodOf(body.months)
 if(!period) throw fail(400,'Durasi tidak tersedia')
 const tenant=c.get('auth').tenantId, db=c.env.DB, now=Date.now(), id=crypto.randomUUID(), amount=priceOf(body.plan,period)
 const inserted=await db.prepare('INSERT OR IGNORE INTO midtrans_orders(id,tenant_id,request_id,plan,months,days,amount,created_at,updated_at) VALUES(?,?,?,?,?,?,?,?,?)').bind(id,tenant,body.requestId,body.plan,period.months,period.days,amount,now,now).run()
 if(!inserted.meta.changes){
  const old=await db.prepare('SELECT id,plan,months,status,redirect_url FROM midtrans_orders WHERE tenant_id=? AND request_id=?').bind(tenant,body.requestId).first<{id:string;plan:string;months:number;status:string;redirect_url:string|null}>()
  if(!old||old.plan!==body.plan||old.months!==body.months||old.status!=='pending'||!old.redirect_url) throw fail(409,'Pesanan perlu diperiksa')
  return c.json({id:old.id,redirectUrl:old.redirect_url})
 }
 const redirectUrl=await createSnap(key,id,amount)
 await db.prepare("UPDATE midtrans_orders SET redirect_url=?,status=CASE WHEN status='creating' THEN 'pending' ELSE status END,updated_at=? WHERE id=?").bind(redirectUrl,Date.now(),id).run()
 return c.json({id,redirectUrl})
})
app.get('/orders',async c=>{
 const {results}=await c.env.DB.prepare('SELECT id,plan,months,amount,status,created_at,activated_at FROM midtrans_orders WHERE tenant_id=? ORDER BY created_at DESC LIMIT 30').bind(c.get('auth').tenantId).all()
 return c.json({enabled:c.env.MIDTRANS_ENABLED==='true'&&!!c.env.MIDTRANS_SERVER_KEY&&!!c.env.MIDTRANS_SIGNATURE_SECRET_KEY,orders:results})
})
export default app
