import { afterEach, describe, expect, it, vi } from 'vitest'
import { checkPayment, createCheckout, midtransMode, midtransKey } from '../src/worker/lib/midtrans'
import type { Bindings } from '../src/worker/env'
const id = 'qapaymenttest001'
const key = 'test-key'
const amount = 100000
afterEach(() => vi.unstubAllGlobals())
describe('Midtrans sandbox verification', () => {
  const paid = { order_id: id, gross_amount: '100000.00', currency: 'IDR', payment_type: 'bank_transfer', transaction_status: 'settlement' }
  it.each(['bank_transfer', 'echannel', 'qris', 'shopeepay'])('verifies settled %s', async (payment_type) => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...paid, payment_type })))
    expect(await checkPayment(key, id, amount, 'sandbox')).toBe('settlement')
  })
  it.each([{ order_id: 'other' }, { gross_amount: '1.00' }, { currency: 'USD' }, { payment_type: 'unknown' }])('rejects transaction mismatch %j', async diff => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ ...paid, ...diff })))
    await expect(checkPayment(key, id, amount, 'sandbox')).rejects.toThrow()
  })
  it('keeps virtual accounts and offers the alternate QRIS-capable wallet', async () => {
    const fetcher = vi.fn(async (_url: string, _init: RequestInit) => Response.json({ redirect_url: 'https://app.sandbox.midtrans.com/snap/v2/vtweb/test' }))
    vi.stubGlobal('fetch', fetcher)
    await createCheckout(key, id, amount, 'sandbox')
    expect(JSON.parse(String(fetcher.mock.calls[0][1].body)).enabled_payments).toEqual(['shopeepay', 'bca_va', 'bni_va', 'echannel'])
  })
  it('rejects checkout URLs outside Midtrans', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ redirect_url: 'https://example.test' })))
    await expect(createCheckout(key, id, amount, 'sandbox')).rejects.toThrow()
  })
})

describe('Midtrans live isolation', () => {
  it('requires the live key and explicit new-payment approval, never falls back to sandbox', () => {
    const env = { MIDTRANS_MODE: 'production', MIDTRANS_SANDBOX_SERVER_KEY: 'sandbox' } as Bindings
    expect(midtransMode(env, true)).toBeNull()
    expect(midtransMode(env)).toBeNull()
    expect(() => midtransKey(env, 'sandbox')).toThrow()
    env.MIDTRANS_PRODUCTION_SERVER_KEY = 'live'
    expect(midtransMode(env, true)).toBeNull()
    expect(midtransMode(env)).toBe('production')
    expect(midtransKey(env, 'production')).toBe('live')
    env.MIDTRANS_LIVE_ENABLED = '1'
    expect(midtransMode(env, true)).toBe('production')
    expect(() => midtransKey(env, 'sandbox')).toThrow()
  })
  it('allows new live orders only for the designated pilot tenant until general enablement', () => {
    const env = { MIDTRANS_MODE: 'production', MIDTRANS_PRODUCTION_SERVER_KEY: 'live', MIDTRANS_LIVE_ENABLED: 'pilot', MIDTRANS_PILOT_TENANT: 'pilot-id' } as Bindings
    expect(midtransMode(env, true, 'pilot-id')).toBe('production')
    expect(midtransMode(env, true, 'another-tenant')).toBeNull()
    expect(midtransMode(env, true)).toBeNull()
    expect(midtransMode(env)).toBe('production')
    env.MIDTRANS_LIVE_ENABLED = '0'
    expect(midtransMode(env, true, 'pilot-id')).toBeNull()
  })
  it('rejects sandbox redirects for production checkout', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ redirect_url: 'https://app.sandbox.midtrans.com/snap/v2/vtweb/test' })))
    await expect(createCheckout(key, id, amount, 'production')).rejects.toThrow()
  })
})
