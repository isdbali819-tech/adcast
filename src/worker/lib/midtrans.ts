import { z } from 'zod'
import { fail, type Bindings } from '../env'

export type MidtransMode = 'sandbox' | 'production'
const settings = {
  sandbox: { app: 'https://app.sandbox.midtrans.com', api: 'https://api.sandbox.midtrans.com', origin: 'https://adcast-main-qa.isdbali819.workers.dev', payments: ['shopeepay', 'bca_va', 'bni_va', 'echannel'] },
  production: { app: 'https://app.midtrans.com', api: 'https://api.midtrans.com', origin: 'https://tv.yudisadi.my.id', payments: ['other_qris', 'bni_va', 'echannel'] },
}
export function midtransMode(env: Bindings, forNew = false, tenantId?: string): MidtransMode | null {
  if (env.MIDTRANS_MODE === 'sandbox' && env.MIDTRANS_SANDBOX_SERVER_KEY?.trim()) return 'sandbox'
  if (env.MIDTRANS_MODE === 'production' && env.MIDTRANS_PRODUCTION_SERVER_KEY?.trim() && (!forNew || env.MIDTRANS_LIVE_ENABLED === '1' || (env.MIDTRANS_LIVE_ENABLED === 'pilot' && !!tenantId && tenantId === env.MIDTRANS_PILOT_TENANT))) return 'production'
  return null
}
export function midtransKey(env: Bindings, mode: unknown): string {
  if (mode !== midtransMode(env)) throw fail(503, 'Lingkungan pembayaran belum tersedia')
  const key = mode === 'production' ? env.MIDTRANS_PRODUCTION_SERVER_KEY : mode === 'sandbox' ? env.MIDTRANS_SANDBOX_SERVER_KEY : null
  if (!key?.trim()) throw fail(503, 'Midtrans belum dikonfigurasi')
  return key
}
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
export async function createCheckout(key: string, id: string, amount: number, mode: MidtransMode) {
  const { app, origin, payments } = settings[mode]
  const response = await request(key, app + '/snap/v1/transactions', {
    transaction_details: { order_id: id, gross_amount: amount },
    enabled_payments: payments,
    callbacks: { finish: origin + '/paket' },
  }, { 'X-Override-Notification': origin + '/api/billing/midtrans/notification' })
  const data = z.object({ redirect_url: z.string().url() }).safeParse(await response.json().catch(() => null))
  if (!response.ok || !data.success) throw fail(503, 'Checkout Midtrans belum tersedia (HTTP ' + response.status + ')')
  const url = new URL(data.data.redirect_url)
  if (url.origin !== app || url.username || url.password) throw fail(503, 'Alamat checkout Midtrans tidak valid')
  return url.href
}
export async function checkPayment(key: string, id: string, amount: number, mode: MidtransMode) {
  const response = await request(key, settings[mode].api + '/v2/' + encodeURIComponent(id) + '/status')
  const body = await response.json().catch(() => null) as {status_code?: string} | null
  if ((response.ok || response.status === 404) && body?.status_code === '404') return 'pending'
  const data = statusSchema.safeParse(body)
  if (!response.ok || !data.success) throw fail(503, 'Status pembayaran Midtrans belum tersedia')
  const payment = data.data
  if (payment.order_id !== id || !/^\d+(\.00)?$/.test(payment.gross_amount) || Number(payment.gross_amount) !== amount) throw fail(409, 'Detail transaksi Midtrans tidak cocok dengan pesanan')
  return payment.transaction_status
}
