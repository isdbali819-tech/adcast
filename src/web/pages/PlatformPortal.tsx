import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Building2, CreditCard, HardDrive, LogOut, ShieldCheck } from 'lucide-react'
import { lazy, useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate, NavLink, useNavigate } from 'react-router'
import { api, ApiError } from '../lib/api'
import { PlatformActivity, PlatformAttention } from './PlatformOperations'
import { PlatformStorage } from './PlatformStorage'
import { PlatformTenant, PlatformTenants } from './PlatformTenants'
import { formatBytes } from '../lib/format'
import { AuthLayout, CastoraLogo } from '../Brand'
import { Button, Failed, FormError, Input, Loading, PageHeader } from '../ui'

const PaymentOrders = lazy(() => import('./Payments').then((module) => ({ default: module.PaymentOrders })))
const path = '/api/platform/portal'
const prefix = ['platform-portal']
type PortalOverview = {
  user: { name: string; email: string }
  counts: { tenants: number; pendingPayments: number; drivesNeedAuth: number }
  storage: { logicalBytes: number; r2Bytes: number; driveBytes: number; backupBytes: number }
}

export function PlatformLogin() {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  const submit = async (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    setBusy(true)
    setError('')
    try {
      await api('POST', path + '/login', {
        email: fields.get('email'), password: fields.get('password'), code: fields.get('code') || undefined,
      })
      qc.removeQueries({ queryKey: prefix })
      navigate('/admin', { replace: true })
    } catch (error) {
      setError(error instanceof Error ? error.message : 'Gagal masuk')
    } finally {
      setBusy(false)
    }
  }

  return <AuthLayout admin>
    <Link to="/masuk" className="inline-flex min-h-11 items-center text-sm font-semibold text-muted hover:text-ink">
      <CastoraLogo className="w-[190px]" />
    </Link>
    <section className="grid gap-5 mt-8">
      <div className="grid gap-2">
        <ShieldCheck className="size-6 text-brand" aria-hidden />
        <h1 className="text-[1.75rem] leading-tight font-bold tracking-tight">Masuk sebagai super admin</h1>
        <p className="text-sm text-muted">Gunakan kata sandi Castora. Isi kode autentikator jika verifikasi dua langkah aktif di akun Anda.</p>
      </div>
      <form className="grid gap-4" onSubmit={submit}>
        <Input name="email" label="Email" type="email" autoComplete="username" required maxLength={200} />
        <Input name="password" label="Kata sandi" type="password" autoComplete="current-password" required maxLength={200} />
        <Input name="code" label="Kode autentikator" inputMode="numeric" autoComplete="one-time-code"
          pattern="[0-9]{6}" minLength={6} maxLength={6} />
        {error && <FormError message={error} />}
        <Button type="submit" variant="primary" busy={busy}>Masuk</Button>
      </form>
    </section>
    <Link to="/masuk" className="mt-6 inline-flex min-h-11 items-center text-sm font-semibold text-muted hover:text-ink">← Masuk ke dashboard tenant</Link>
  </AuthLayout>
}

export function PlatformDashboard({ page = 'overview' }: { page?: 'overview' | 'tenants' | 'tenant' | 'payments' | 'storage' | 'attention' | 'activity' }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  useEffect(() => { document.title = 'Super Admin · Castora' }, [])
  const overview = useQuery({
    queryKey: [...prefix, 'overview'],
    queryFn: () => api<PortalOverview>('GET', path + '/overview'),
    staleTime: 0,
    retry: false,
  })
  if (overview.error instanceof ApiError && overview.error.status === 401) return <Navigate to="/admin/masuk" replace />
  if (overview.isPending) return <main className="mx-auto max-w-5xl px-4"><Loading what="dashboard super admin" /></main>
  if (overview.error) return <main className="mx-auto max-w-5xl px-4 py-8">
    <Failed error={overview.error} retry={() => overview.refetch()} />
  </main>

  const logout = async () => {
    setBusy(true)
    setLogoutError('')
    try {
      await api('POST', path + '/logout')
      qc.removeQueries({ queryKey: prefix })
      qc.removeQueries({ queryKey: ['payment-orders', path + '/orders'] })
      navigate('/admin/masuk', { replace: true })
    } catch (error) {
      setLogoutError(error instanceof Error ? error.message : 'Tidak bisa keluar')
    } finally {
      setBusy(false)
    }
  }
  const { user, counts, storage } = overview.data
  return <div className="min-h-dvh">
    <header className="border-b border-line bg-surface">
      <div className="mx-auto flex max-w-5xl flex-wrap items-center justify-between gap-3 px-4 py-3">
        <div className="flex min-w-0 items-center gap-3">
          <img src="/icon.svg" alt="" className="size-9 rounded-md" />
          <div className="min-w-0">
            <p className="font-bold">Castora · Super admin</p>
            <p className="truncate text-xs text-muted">{user.email}</p>
          </div>
        </div>
        <Button busy={busy} onClick={logout}><LogOut className="size-4" aria-hidden /> Keluar</Button>
      </div>
    </header>
    <main className="mx-auto grid max-w-5xl gap-4 px-4 py-6">
      <nav aria-label="Portal super admin" className="flex flex-wrap gap-2">
        {[
          ['/admin', 'Dashboard'],
          ['/admin/tenant', 'Tenant'],
          ['/admin/pembayaran', 'Pembayaran'],
          ['/admin/penyimpanan', 'Storage Manager'],
          ['/admin/perlu-perhatian', 'Perlu Perhatian'],
          ['/admin/aktivitas', 'Riwayat Tindakan'],
        ].map(([to, label]) => <NavLink key={to} to={to} end={to === '/admin'}
          className={({ isActive }) => 'inline-flex min-h-11 items-center rounded-md px-4 text-sm font-semibold ' +
            (isActive ? 'bg-brand text-on-brand' : 'border border-line bg-surface')}>
          {label}
        </NavLink>)}
      </nav>
      {logoutError && <FormError message={logoutError} />}
      {page === 'tenants' && <PlatformTenants />}
      {page === 'tenant' && <PlatformTenant />}
      {page === 'storage' && <PlatformStorage storage={storage} />}
      {page === 'payments' && <PaymentOrders endpoint={path + '/orders'} email={user.email} />}
      {page === 'attention' && <PlatformAttention />}
      {page === 'activity' && <PlatformActivity />}
      {page === 'overview' && <>
      <PageHeader title="Dashboard platform" />
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { label: 'Tenant terdaftar', value: counts.tenants, Icon: Building2 },
          { label: 'Pembayaran menunggu verifikasi', value: counts.pendingPayments, Icon: CreditCard },
          { label: 'Drive perlu dihubungkan ulang', value: counts.drivesNeedAuth, Icon: HardDrive },
        ].map(({ label, value, Icon }) => <section key={label} className="rounded-lg border border-line bg-surface p-4 grid gap-2">
          <Icon className="size-5 text-brand" aria-hidden />
          <p className="text-2xl font-bold tabular-nums">{value}</p>
          <h2 className="text-sm text-muted">{label}</h2>
        </section>)}
      </div>
      <section className="rounded-lg border border-line bg-surface p-4 grid gap-3">
        <h2 className="text-lg font-semibold">Pemakaian penyimpanan</h2>
        <dl className="grid gap-3 sm:grid-cols-2">
          {[
            ['Kuota logis media', storage.logicalBytes],
            ['File di Cloudflare R2', storage.r2Bytes],
            ['File di Google Drive', storage.driveBytes],
            ['Cadangan yang tercatat di R2', storage.backupBytes],
          ].map(([label, bytes]) => <div key={label} className="rounded-md bg-sunken p-3">
            <dt className="text-sm text-muted">{label}</dt>
            <dd className="font-semibold tabular-nums">{formatBytes(Number(bytes))}</dd>
          </div>)}
        </dl>
        <p className="text-xs text-muted">Perhitungan berdasarkan file media siap tayang yang tercatat di Castora.</p>
      </section>
      </>}
    </main>
  </div>
}
