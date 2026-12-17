import { describe, it, expect } from 'vitest'
import { isVerifiedPaid, verifySignature } from '../src/worker/lib/midtrans'
const paid = {order_id:'order-1',transaction_id:'tx-1',gross_amount:'99000.00',currency:'IDR',transaction_status:'settlement'}
describe('Midtrans verification',()=>{
 it('accepts matching settlement',()=>expect(isVerifiedPaid(paid,'order-1',99000)).toBe(true))
 it('rejects mismatches',()=>{
  for(const patch of [{order_id:'other'},{transaction_id:''},{gross_amount:'99001.00'},{currency:'USD'},{transaction_status:'pending'},{transaction_status:'refund'}])
   expect(isVerifiedPaid({...paid,...patch},'order-1',99000)).toBe(false)
 })
 it('requires accepted capture',()=>{
  expect(isVerifiedPaid({...paid,transaction_status:'capture',fraud_status:'challenge'},'order-1',99000)).toBe(false)
  expect(isVerifiedPaid({...paid,transaction_status:'capture',fraud_status:'accept'},'order-1',99000)).toBe(true)
 })
 it('rejects malformed signatures',async()=>{
  expect(await verifySignature('test',{order_id:'order-1',status_code:'200',gross_amount:'99000.00',signature_key:'invalid'})).toBe(false)
 })
})
