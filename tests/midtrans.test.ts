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
 it('rejects settlement with adverse fraud status',()=>{
  for(const fraud_status of ['deny','challenge','unknown']) expect(isVerifiedPaid({...paid,fraud_status},'order-1',99000)).toBe(false)
 })
 it('accepts valid signature and rejects tampering',async()=>{
  const payload={order_id:'order-1',status_code:'200',gross_amount:'99000.00'}
  const digest=await crypto.subtle.digest('SHA-512',new TextEncoder().encode('order-120099000.00test-secret'))
  const signature_key=Array.from(new Uint8Array(digest),b=>b.toString(16).padStart(2,'0')).join('')
  expect(await verifySignature('test-secret',{...payload,signature_key})).toBe(true)
  expect(await verifySignature('test-secret',{...payload,gross_amount:'1.00',signature_key})).toBe(false)
  expect(await verifySignature('wrong-secret',{...payload,signature_key})).toBe(false)
 })
 it('rejects malformed signatures',async()=>{
  expect(await verifySignature('test',{order_id:'order-1',status_code:'200',gross_amount:'99000.00',signature_key:'invalid'})).toBe(false)
 })
})
