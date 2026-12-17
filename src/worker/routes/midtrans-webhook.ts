import { Hono } from 'hono'
import { z } from 'zod'
import type { AppEnv } from '../env'
import { verifySignature, getMidtransStatus, isVerifiedPaid } from '../lib/midtrans'
import { activateMidtrans } from '../lib/midtrans-activation'

const app = new Hono<AppEnv>()
const notice = z.object({order_id:z.string().min(1).max(50),transaction_id:z.string().min(1).max(100),status_code:z.string().max(10),gross_amount:z.string().max(32),signature_key:z.string().length(128)})
app.post('/',async c=>{
 const key=c.env.MIDTRANS_SERVER_KEY
 const secret=c.env.MIDTRANS_SIGNATURE_SECRET_KEY
 if(c.env.MIDTRANS_ENABLED!=='true'||!key||!secret) return c.json({error:'Unavailable'},503)
 const parsed=notice.safeParse(await c.req.json().catch(()=>null))
 if(!parsed.success) return c.json({error:'Invalid notification'},400)
 const n=parsed.data
 if(!await verifySignature(secret,n)) return c.json({error:'Invalid signature'},403)
 const order=await c.env.DB.prepare('SELECT id,amount,transaction_id FROM midtrans_orders WHERE id=?').bind(n.order_id).first<{id:string;amount:number;transaction_id:string|null}>()
 if(!order) return c.json({error:'Unknown order'},404)
 const status=await getMidtransStatus(key,n.transaction_id)
 if(status.order_id!==order.id||status.transaction_id!==n.transaction_id||status.currency!=='IDR'||Number(status.gross_amount)!==order.amount||(order.transaction_id&&order.transaction_id!==status.transaction_id)) return c.json({error:'Payment mismatch'},409)
 if(isVerifiedPaid(status,order.id,order.amount)) await activateMidtrans(c.env.DB,status)
 else if(['refund','partial_refund','chargeback','partial_chargeback'].includes(status.transaction_status)){
  await c.env.DB.prepare("UPDATE midtrans_orders SET status='review',provider_status=?,updated_at=? WHERE id=? AND (transaction_id IS NULL OR transaction_id=?)").bind(status.transaction_status,Date.now(),order.id,status.transaction_id).run()
 }
 else {
  const mapped: Record<string,string> = {pending:'pending',expire:'expired',cancel:'cancelled',deny:'denied',failure:'denied'}
  const next = mapped[status.transaction_status]
  if(next) await c.env.DB.prepare("UPDATE midtrans_orders SET status=?,provider_status=?,transaction_id=?,updated_at=? WHERE id=? AND activated_at IS NULL AND status IN ('creating','pending') AND (transaction_id IS NULL OR transaction_id=?)").bind(next,status.transaction_status,status.transaction_id,Date.now(),order.id,status.transaction_id).run()
 }
 return c.json({ok:true})
})
export default app
