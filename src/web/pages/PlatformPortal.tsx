import { useQuery, useQueryClient } from '@tanstack/react-query'
import { ArrowLeft, Building2, CreditCard, HardDrive, LayoutGrid, LogOut, Moon, ScrollText, ShieldCheck, Sun, TriangleAlert, Eye, EyeOff, BadgePercent, Boxes, ReceiptText } from 'lucide-react'
import { lazy, useEffect, useState, type FormEvent } from 'react'
import { Link, Navigate, NavLink, useNavigate } from 'react-router'
import { api, ApiError } from '../lib/api'
import { PlatformActivity, PlatformAttention } from './PlatformOperations'
import { PlatformStorage } from './PlatformStorage'
import { PlatformTenant, PlatformTenants } from './PlatformTenants'
import { PlatformBilling } from './PlatformBilling'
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
  const [showPassword, setShowPassword] = useState(false)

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
      <CastoraLogo className="castora-auth-brand" />
    </Link>
    <section className="grid gap-5 mt-8">
      <div className="grid gap-2">
        <ShieldCheck className="size-6 text-brand" aria-hidden />
        <h1 className="text-[1.75rem] leading-tight font-bold tracking-tight">Masuk sebagai super admin</h1>
        <p className="text-sm text-muted">Gunakan kata sandi Castora. Isi kode autentikator jika verifikasi dua langkah aktif di akun Anda.</p>
      </div>
      <form className="grid gap-4" onSubmit={submit}>
        <Input name="email" label="Email" type="email" autoComplete="username" required maxLength={200} />
        <div className="relative">
          <Input name="password" label="Kata sandi" type={showPassword ? 'text' : 'password'} className="pr-12" autoComplete="current-password" required maxLength={200} />
          <button type="button" className="castora-password-toggle" aria-label={showPassword ? 'Sembunyikan kata sandi' : 'Tampilkan kata sandi'} aria-pressed={showPassword} onClick={() => setShowPassword(!showPassword)}>
            {showPassword ? <EyeOff className="size-5" aria-hidden /> : <Eye className="size-5" aria-hidden />}
          </button>
        </div>
        <Input name="code" label="Kode autentikator" inputMode="numeric" autoComplete="one-time-code"
          pattern="[0-9]{6}" minLength={6} maxLength={6} />
        {error && <FormError message={error} />}
        <Button type="submit" variant="primary" busy={busy}>Masuk</Button>
      </form>
    </section>
    <Link to="/masuk" className="mt-6 inline-flex min-h-11 items-center gap-2 text-sm font-semibold text-muted hover:text-ink"><ArrowLeft className="size-4" aria-hidden /> Masuk ke dashboard tenant</Link>
  </AuthLayout>
}

export function PlatformDashboard({ page = 'overview' }: { page?: 'overview' | 'tenants' | 'tenant' | 'payments' | 'storage' | 'attention' | 'activity' | 'plans' | 'promos' | 'invoices' }) {
  const navigate = useNavigate()
  const qc = useQueryClient()
  const [busy, setBusy] = useState(false)
  const [logoutError, setLogoutError] = useState('')
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'light')
  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    localStorage.setItem('adcast_theme', next)
    setTheme(next)
  }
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
  return <div className="castora-workspace castora-platform min-h-dvh lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]">
    <aside className="castora-sidebar border-b border-line bg-surface lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:overflow-y-auto lg:border-r lg:border-b-0">
      <div className="flex items-center justify-between gap-3 px-4 py-4 lg:block lg:px-5 lg:py-6">
        <CastoraLogo className="w-[155px] lg:w-[178px]" />
        <div className="flex items-center gap-2 lg:mt-6 lg:rounded-xl lg:border lg:border-line lg:bg-bg lg:p-3">
          <ShieldCheck className="size-5 shrink-0 text-brand" aria-hidden />
          <div className="min-w-0">
            <p className="text-sm font-semibold">Super Admin</p>
            <p className="hidden truncate text-xs text-muted lg:block">{user.email}</p>
          </div>
        </div>
      </div>
      <nav aria-label="Portal super admin" className="flex gap-1 overflow-x-auto px-3 pb-3 lg:grid lg:overflow-visible lg:px-4 lg:pb-0">
        {[
          { to: '/admin', label: 'Dashboard', Icon: LayoutGrid },
          { to: '/admin/tenant', label: 'Tenant', Icon: Building2 },
          { to: '/admin/pembayaran', label: 'Pembayaran', Icon: CreditCard },
          { to: '/admin/paket', label: 'Paket & harga', Icon: Boxes },
          { to: '/admin/promo', label: 'Promo', Icon: BadgePercent },
          { to: '/admin/invoice', label: 'Invoice', Icon: ReceiptText },
          { to: '/admin/penyimpanan', label: 'Storage Manager', Icon: HardDrive },
          { to: '/admin/perlu-perhatian', label: 'Perlu Perhatian', Icon: TriangleAlert },
          { to: '/admin/aktivitas', label: 'Riwayat Tindakan', Icon: ScrollText },
        ].map(({ to, label, Icon }) => <NavLink key={to} to={to} end={to === '/admin'} className="castora-nav-link shrink-0 whitespace-nowrap">
          <Icon className="size-[19px] shrink-0" aria-hidden />{label}
        </NavLink>)}
      </nav>
      <div className="flex items-center justify-end gap-2 border-t border-line px-4 py-2 lg:mt-auto lg:grid lg:p-4">
        <Button small onClick={toggleTheme}>
          {theme === 'dark' ? <Sun className="size-4" aria-hidden /> : <Moon className="size-4" aria-hidden />}
          {theme === 'dark' ? 'Mode terang' : 'Mode gelap'}
        </Button>
        <Button small busy={busy} onClick={logout}><LogOut className="size-4" aria-hidden /> Keluar</Button>
      </div>
    </aside>
    <main className="min-w-0 px-4 py-6 sm:px-8 lg:py-8">
      <div className="mx-auto grid max-w-7xl gap-4">
      {logoutError && <FormError message={logoutError} />}
      {page === 'tenants' && <PlatformTenants />}
      {page === 'tenant' && <PlatformTenant />}
      {page === 'storage' && <PlatformStorage storage={storage} />}
      {page === 'payments' && <PaymentOrders endpoint={path + '/orders'} email={user.email} />}
      {page === 'plans' && <PlatformBilling page="plans" />}
      {page === 'promos' && <PlatformBilling page="promos" />}
      {page === 'invoices' && <PlatformBilling page="invoices" />}
      {page === 'attention' && <PlatformAttention />}
      {page === 'activity' && <PlatformActivity />}
      {page === 'overview' && <>
      <PageHeader title="Dashboard platform" lead="Ringkasan tenant, pembayaran dan penyimpanan Castora." />
      <div className="grid gap-3 sm:grid-cols-3">
        {[
          { label: 'Tenant terdaftar', value: counts.tenants, Icon: Building2 },
          { label: 'Pembayaran menunggu verifikasi', value: counts.pendingPayments, Icon: CreditCard },
          { label: 'Drive perlu dihubungkan ulang', value: counts.drivesNeedAuth, Icon: HardDrive },
        ].map(({ label, value, Icon }) => <section key={label} className="rounded-lg border border-line bg-surface p-4 grid gap-2">
          <span className="castora-nav-active grid size-11 place-items-center rounded-xl"><Icon className="size-5" aria-hidden /></span>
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
      </div>
    </main>
  </div>
}
