import { effectivePlan, extendedExpiry, type PaidPlan } from '../../shared/plans'
import { newId } from './crypto'
import { isVerifiedPaid, type MidtransStatus } from './midtrans'

type Ledger = {id:string;tenant_id:string;plan:PaidPlan;months:number;days:number;amount:number;status:string;activated_at:number|null;transaction_id:string|null}
export async function activateMidtrans(db:D1Database, status:MidtransStatus) {
 for(let attempt=0;attempt<4;attempt++){
  const order=await db.prepare('SELECT * FROM midtrans_orders WHERE id=?').bind(status.order_id).first<Ledger>()
  if(!order || !isVerifiedPaid(status,order.id,order.amount)) throw new Error('Unverified payment')
  if(order.transaction_id && order.transaction_id!==status.transaction_id) throw new Error('Transaction mismatch')
  if(order.activated_at!==null) return {activated:false}
  if(order.status==='review') throw new Error('Payment requires manual review')
  const tenant=await db.prepare('SELECT plan,plan_expires_at FROM tenants WHERE id=?').bind(order.tenant_id).first<{plan:string;plan_expires_at:number|null}>()
  if(!tenant) throw new Error('Tenant missing')
  const now=Date.now()
  const until=extendedExpiry({plan:effectivePlan(tenant.plan,tenant.plan_expires_at,now),expiresAt:tenant.plan_expires_at},order,now)
  const [marked]=await db.batch([
   db.prepare("UPDATE midtrans_orders SET status='paid',transaction_id=?,provider_status=?,activated_at=?,updated_at=? WHERE id=? AND activated_at IS NULL AND status!='review' AND (transaction_id IS NULL OR transaction_id=?) AND EXISTS (SELECT 1 FROM tenants WHERE id=? AND plan=? AND plan_expires_at IS ?)").bind(status.transaction_id,status.transaction_status,now,now,order.id,status.transaction_id,order.tenant_id,tenant.plan,tenant.plan_expires_at),
   db.prepare('UPDATE tenants SET plan=?,plan_expires_at=? WHERE id=? AND changes()=1').bind(order.plan,until,order.tenant_id),
   db.prepare("INSERT INTO audit_logs (id,tenant_id,user_id,user_name,action,detail,created_at) SELECT ?,?,NULL,?,?,?,? WHERE changes()=1").bind(newId(),order.tenant_id,'Midtrans','billing.midtrans_paid',JSON.stringify({orderId:order.id,amount:order.amount,expiresAt:until}),now),
  ])
  if(marked.meta.changes) return {activated:true,expiresAt:until}
 }
 throw new Error('Concurrent activation; retry notification')
}
