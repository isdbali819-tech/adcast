const SNAP = 'https://app.sandbox.midtrans.com/snap/v1/transactions'
const API = 'https://api.sandbox.midtrans.com/v2'
export type MidtransStatus = {
 order_id: string; transaction_id: string; gross_amount: string;
 currency: string; transaction_status: string; fraud_status?: string;
}
async function request(url: string, key: string, body?: object): Promise<unknown> {
 if (!key) throw new Error('Midtrans not configured')
 const response = await fetch(url, {
  method: body ? 'POST' : 'GET',
  headers: { Authorization: 'Basic ' + btoa(key + ':'), Accept: 'application/json', 'Content-Type': 'application/json' },
  body: body ? JSON.stringify(body) : undefined,
  redirect: 'error', signal: AbortSignal.timeout(10000),
 })
 if (!response.ok) throw new Error('Midtrans HTTP ' + response.status)
 return response.json()
}
export async function createSnap(key: string, id: string, amount: number) {
 if (!Number.isSafeInteger(amount) || amount <= 0) throw new Error('Invalid amount')
 const result = await request(SNAP,key,{transaction_details:{order_id:id,gross_amount:amount}}) as {redirect_url?:string}
 const url = new URL(result.redirect_url ?? '')
 if (url.origin !== 'https://app.sandbox.midtrans.com') throw new Error('Invalid checkout origin')
 return url.href
}
export async function getMidtransStatus(key: string, id: string) {
 return await request(API + '/' + encodeURIComponent(id) + '/status',key) as MidtransStatus
}
export async function verifySignature(secret: string, payload: {order_id:string;status_code:string;gross_amount:string;signature_key:string}) {
 if (!secret || !/^[a-fA-F0-9]{128}$/.test(payload.signature_key)) return false
 const digest = new Uint8Array(await crypto.subtle.digest('SHA-512',new TextEncoder().encode(payload.order_id+payload.status_code+payload.gross_amount+secret)))
 const expected = Array.from(digest,b=>b.toString(16).padStart(2,'0')).join('')
 const actual = payload.signature_key.toLowerCase()
 let diff = 0
 for(let i=0;i<128;i++) diff |= expected.charCodeAt(i)^actual.charCodeAt(i)
 return diff === 0
}
export function isVerifiedPaid(status: MidtransStatus, id: string, amount: number) {
 return status.order_id === id && typeof status.transaction_id === 'string' && status.transaction_id.length > 0 &&
 status.currency === 'IDR' && typeof status.gross_amount === 'string' && /^\d+(\.0{1,2})?$/.test(status.gross_amount) &&
 Number(status.gross_amount) === amount &&
 ((status.transaction_status === 'settlement' && (!status.fraud_status || status.fraud_status === 'accept')) || (status.transaction_status === 'capture' && status.fraud_status === 'accept'))
}
