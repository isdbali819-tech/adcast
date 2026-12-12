import { expect, it } from 'vitest'
import stage from '../staging/worker'
import type { Bindings } from '../src/worker/env'

const origin = 'https://stage.example'
const locked = { DRIVE_ORIGIN: origin } as Bindings
const configured = { ...locked, DRIVE_OPERATOR: 'test:tenant', ADMIN_EMAILS: 'test@example.org',
  DRIVE_CLIENT_ID: 'test', DRIVE_CLIENT_SECRET: 'test', DRIVE_KEY: 'test' }

it('locks login and callbacks without staging configuration', async () => {
  for (const path of ['/api/storage', '/api/storage/callback', '/api/auth/login']) {
    const res = await stage.request(origin + path, {}, locked)
    expect(res.status).toBe(503)
    expect(res.headers.get('cache-control')).toBe('no-store')
  }
  expect((await stage.request('https://other.example/health', {}, configured)).status).toBe(404)
})

it('blocks registration, media and unauthenticated Drive requests on staging', async () => {
  for (const path of ['/api/auth/register', '/api/media', '/api/auth/google', '/api/billing']) {
    expect((await stage.request(origin + path, { method: 'POST', headers: { Origin: origin } }, configured)).status).toBe(404)
  }
  expect((await stage.request(origin + '/api/storage', {}, configured)).status).toBe(401)
})
