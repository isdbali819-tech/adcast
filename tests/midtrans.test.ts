import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkPayment, createCheckout } from '../src/worker/lib/midtrans'
const id = 'qapaymenttest001'
const key = 'test-key'
const amount = 100000
afterEach(() => vi.unstubAllGlobals())
describe('Midtrans sandbox verification', () => {
  const paid = { order_id: id, gross_amount: '100000.00', currency: 'IDR', payment_type: 'bank_transfer', transaction_status: 'settlement' }
  it.each(['bank_transfer', 'echannel', 'qris'])('verifies settled %s', async (payment_type) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...paid, payment_type })))
    expect(await checkPayment(key, id, amount)).toBe('settlement')
  })
  it.each([{ order_id: 'other' }, { gross_amount: '1.00' }, { currency: 'USD' }, { payment_type: 'unknown' }])('rejects transaction mismatch %j', async diff => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...paid, ...diff })))
    await expect(checkPayment(key, id, amount)).rejects.toThrow()
  })
  it('rejects checkout URLs outside Midtrans', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ redirect_url: 'https://example.test' })))
    await expect(createCheckout(key, id, amount)).rejects.toThrow()
  })
})
