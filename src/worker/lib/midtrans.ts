import { z } from 'zod'
import { fail } from '../env'

const origin = 'https://adcast-main-qa.isdbali819.workers.dev'
const statusSchema = z.object({
  order_id: z.string(), gross_amount: z.string(), currency: z.literal('IDR'),
  payment_type: z.enum(['qris', 'bank_transfer', 'echannel', 'shopeepay']), transaction_status: z.string(),
})
async function request(key: string, url: string, body?: object, extraHeaders: Record<string,string> = {}) {
  return fetch(url, {
    method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(10000),
    headers: { Authorization: 'Basic ' + btoa(key.trim() + ':'), 'Content-Type': 'application/json', Accept: 'application/json', ...extraHeaders },
    body: body ? JSON.stringify(body) : undefined,
  }).catch(() => { throw fail(503, 'Midtrans sedang tidak dapat dihubungi') })
}
export async function createCheckout(key: string, id: string, amount: number) {
  const response = await request(key, 'https://app.sandbox.midtrans.com/snap/v1/transactions', {
    transaction_details: { order_id: id, gross_amount: amount },
    // QA: the generic Other QRIS is routed to GoPay and fails merchant simulation.
    // ShopeePay QRIS uses Airpay Shopee and has passed end-to-end settlement.
    enabled_payments: ['shopeepay', 'bca_va', 'bni_va', 'echannel'],
    callbacks: { finish: origin + '/paket' },
  }, { 'X-Override-Notification': origin + '/api/billing/midtrans/notification' })
  const data = z.object({ redirect_url: z.string().url() }).safeParse(await response.json().catch(() => null))
  if (!response.ok || !data.success) throw fail(503, 'Checkout Midtrans belum tersedia (HTTP ' + response.status + ')')
  const url = new URL(data.data.redirect_url)
  if (url.origin !== 'https://app.sandbox.midtrans.com' || url.username || url.password) throw fail(503, 'Alamat checkout Midtrans tidak valid')
  return url.href
}
export async function checkPayment(key: string, id: string, amount: number) {
  const response = await request(key, 'https://api.sandbox.midtrans.com/v2/' + encodeURIComponent(id) + '/status')
  const body = await response.json().catch(() => null) as {status_code?: string} | null
  if ((response.ok || response.status === 404) && body?.status_code === '404') return 'pending'
  const data = statusSchema.safeParse(body)
  if (!response.ok || !data.success) throw fail(503, 'Status pembayaran Midtrans belum tersedia')
  const payment = data.data
  if (payment.order_id !== id || !/^\d+(\.00)?$/.test(payment.gross_amount) || Number(payment.gross_amount) !== amount) throw fail(409, 'Detail transaksi Midtrans tidak cocok dengan pesanan')
  return payment.transaction_status
}
