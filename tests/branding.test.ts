import { createElement, type ReactElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { MemoryRouter } from 'react-router'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { expect, it, vi } from 'vitest'
import { AuthPage } from '../src/web/pages/Auth'
import { PlatformDashboard, PlatformLogin } from '../src/web/pages/PlatformPortal'
import { Shell } from '../src/web/Shell'
import { PLANS } from '../src/shared/plans'

function render(element: ReactElement, client: QueryClient, path = '/masuk') {
  return renderToStaticMarkup(createElement(QueryClientProvider, { client },
    createElement(MemoryRouter, { initialEntries: [path] }, element)))
}

it('renders a separate accessible administration link only in the tenant login footer', () => {
  const client = new QueryClient()
  client.setQueryData(['auth-config'], { google: true, signup: true })
  const login = render(createElement(AuthPage, { mode: 'login' }), client)
  expect(login).toContain('Castora')
  expect(login.match(/role="img" aria-label="Castora — Digital Signage Platform"/g)).toHaveLength(1)
  expect(login).not.toContain('castora-hero-logo')
  expect(login.indexOf('Your screens.')).toBeLessThan(login.indexOf('castora-hero-image'))
  expect(login).toContain('Masuk dengan Google')
  expect(login).toContain('href="/daftar"')
  expect(login).toMatch(/<footer[^>]*class="castora-auth-footer"[^>]*>.*href="\/admin\/masuk"/)
  expect(login).toContain('Portal admin')
  expect(login).not.toContain('lucide-key-round')
  const signup = render(createElement(AuthPage, { mode: 'register' }), client, '/daftar')
  expect(signup).toContain('Buat akun usaha')
  expect(signup).not.toContain('href="/admin/masuk"')
  const twoFactor = render(createElement(AuthPage, { mode: 'login' }), client, '/masuk?langkah=2fa')
  expect(twoFactor).toContain('Kode 6 digit')
  expect(twoFactor).not.toContain('href="/admin/masuk"')
})

it('preserves the separate admin login, authenticator field, and tenant return link', () => {
  const html = render(createElement(PlatformLogin), new QueryClient(), '/admin/masuk')
  expect(html).toContain('Masuk sebagai super admin')
  expect(html).toContain('name="password"')
  expect(html).toContain('name="code"')
  expect(html).toContain('Tampilkan kata sandi')
  expect(html).toContain('href="/masuk"')
})

it('keeps restricted links out of the ordinary tenant shell and preserves tenant identity', () => {
  vi.stubGlobal('document', { documentElement: { dataset: { theme: 'light' } } })
  try {
    const client = new QueryClient()
    client.setQueryData(['me'], {
      user: { name: 'Operator' }, tenant: { id: 't', name: 'Demo tenant', logoUrl: null,
        brandColor: '#0f766e', plan: 'free', planExpiresAt: null, limits: PLANS.free },
      tenants: [{ id: 't', name: 'Demo tenant' }], permissions: [], role: 'Operator',
      platformAdmin: false, storageAdmin: false,
    })
    const html = render(createElement(Shell), client, '/')
    expect(html).toContain('Demo tenant')
    expect(html).toContain('castora-sidebar')
    expect(html).toContain('href="/video"')
    for (const route of ['/storage', '/pembayaran', '/pengguna', '/log']) expect(html).not.toContain('href="' + route + '"')
  } finally { vi.unstubAllGlobals() }
})

it('renders platform metrics and all independent administrative destinations', () => {
  vi.stubGlobal('document', { documentElement: { dataset: { theme: 'light' } } })
  try {
    const client = new QueryClient()
    client.setQueryData(['platform-portal', 'overview'], {
      user: { name: 'Demo', email: 'admin@example.test' },
      counts: { tenants: 3, pendingPayments: 2, drivesNeedAuth: 1 },
      storage: { logicalBytes: 100, r2Bytes: 50, driveBytes: 50, backupBytes: 0 },
    })
    const html = render(createElement(PlatformDashboard), client, '/admin')
    expect(html).toContain('Dashboard platform')
    expect(html).toContain('Tenant terdaftar')
    for (const route of ['/admin/tenant', '/admin/pembayaran', '/admin/penyimpanan', '/admin/perlu-perhatian', '/admin/aktivitas']) expect(html).toContain('href="' + route + '"')
    expect(html).toContain('Mode gelap')
  } finally { vi.unstubAllGlobals() }
})
