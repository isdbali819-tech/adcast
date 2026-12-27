import { useQueryClient } from '@tanstack/react-query'
import {
  BadgeCheck,
  HardDrive,
  CalendarClock,
  ChartNoAxesColumn,
  Film,
  LayoutGrid,
  ListVideo,
  Package,
  ReceiptText,
  LogOut,
  Menu,
  Moon,
  ScrollText,
  Settings,
  Sun,
  Tv,
  Users,
  type LucideIcon,
} from 'lucide-react'
import { Suspense, useEffect, useState, type ReactNode } from 'react'
import { Link, Navigate, NavLink, Outlet, useLocation } from 'react-router'
import type { Permission } from '../shared/types'
import { api, ApiError, useMe, type Me } from './lib/api'
import { peekPairCode } from './lib/pairing'
import { DAY } from '../shared/plans'
import { formatDate, readableOn } from './lib/format'
import { CastoraLogo } from './Brand'
import { cx, Failed, Loading, Modal } from './ui'

type NavItem = { to: string; label: string; icon: LucideIcon; needs?: Permission; platform?: boolean; primary?: boolean }

// Five slots on mobile: the four busiest pages, everything else behind "Lainnya".
const NAV: NavItem[] = [
  { to: '/', label: 'Pantau', icon: LayoutGrid, primary: true },
  { to: '/video', label: 'Media', icon: Film, primary: true },
  { to: '/playlist', label: 'Playlist', icon: ListVideo },
  { to: '/jadwal', label: 'Jadwal', icon: CalendarClock, primary: true },
  { to: '/layar', label: 'Layar', icon: Tv, primary: true },
  { to: '/statistik', label: 'Statistik', icon: ChartNoAxesColumn },
  { to: '/pengguna', label: 'Pengguna', icon: Users, needs: 'user' },
  { to: '/log', label: 'Log aktivitas', icon: ScrollText, needs: 'audit' },
  { to: '/paket', label: 'Paket', icon: Package },
  { to: '/invoice', label: 'Invoice', icon: ReceiptText, needs: 'settings' },
  { to: '/pengaturan', label: 'Pengaturan', icon: Settings },
  { to: '/pembayaran', label: 'Pembayaran', icon: BadgeCheck, platform: true },
  { to: '/storage', label: 'Storage Manager', icon: HardDrive },
]

const MOBILE_SLOTS = 4

export function Shell() {
  const me = useMe()
  const location = useLocation()
  const [moreOpen, setMoreOpen] = useState(false)

  useEffect(() => setMoreOpen(false), [location.pathname])

  useEffect(() => {
    if (!me.data) return
    const root = document.documentElement.style
    root.setProperty('--brand', me.data.tenant.brandColor)
    root.setProperty('--on-brand', readableOn(me.data.tenant.brandColor))
    document.title = `${me.data.tenant.name} · Castora`
    return () => {
      root.removeProperty('--brand')
      root.removeProperty('--on-brand')
    }
  }, [me.data])

  if (me.isPending) {
    return (
      <div className="grid min-h-dvh place-items-center">
        <Loading what="akun Anda" />
      </div>
    )
  }
  if (me.error instanceof ApiError && me.error.status === 401) return <Navigate to="/masuk" replace />
  if (me.error) {
    return (
      <div className="mx-auto max-w-md p-6 pt-24">
        <Failed error={me.error} retry={() => me.refetch()} />
      </div>
    )
  }

  const items = NAV.filter(
    (item) => (!item.needs || me.data.permissions.includes(item.needs)) && (!item.platform || me.data.platformAdmin) && (item.to !== '/storage' || me.data.storageAdmin),
  )
  const primary = items.filter((item) => item.primary).slice(0, MOBILE_SLOTS)
  const rest = items.filter((item) => !primary.includes(item))
  const sections = [
    { label: 'Ruang kerja', items: items.filter(item => ['/', '/video', '/playlist', '/jadwal', '/layar', '/statistik'].includes(item.to)) },
    { label: 'Kelola usaha', items: items.filter(item => !['/', '/video', '/playlist', '/jadwal', '/layar', '/statistik'].includes(item.to)) },
  ]
  const onRestPage = rest.some((item) =>
    item.to === '/' ? location.pathname === '/' : location.pathname.startsWith(item.to),
  )

  if (location.pathname !== '/layar' && me.data.permissions.includes('device') && peekPairCode()) {
    return <Navigate to="/layar" replace />
  }

  const { planExpiresAt, limits } = me.data.tenant
  const daysUntilExpiry = planExpiresAt === null ? null : Math.ceil((planExpiresAt - Date.now()) / DAY)
  const showPlanReminder = daysUntilExpiry !== null && daysUntilExpiry <= 30

  return (
    <div className="castora-workspace min-h-dvh lg:grid lg:grid-cols-[16rem_minmax(0,1fr)]">
      <header className="sticky top-0 z-30 flex items-center justify-between border-b border-line bg-surface px-4 py-2 lg:hidden">
        <Brand me={me.data} />
        <img src="/icon.svg" alt="Castora" className="size-8 shrink-0" />
      </header>

      <aside className="castora-sidebar hidden border-line bg-surface lg:sticky lg:top-0 lg:flex lg:h-dvh lg:flex-col lg:overflow-y-auto lg:border-r lg:px-4 lg:py-6">
        <div className="mb-7 hidden px-2 lg:block">
          <CastoraLogo className="w-[178px] mb-5" />
          <div className="castora-tenant-card border border-line rounded-xl p-3"><Brand me={me.data} /></div>
        </div>
        <nav aria-label="Menu utama" className="grid gap-6">
          {sections.filter(section => section.items.length).map(section => (
            <div key={section.label} className="grid gap-1">
              <p className="px-3 pb-1 text-xs font-semibold text-muted">{section.label}</p>
              {section.items.map(({ to, label, icon: Icon }) => (
                <NavLink key={to} to={to} end={to === '/'}
                  className="castora-nav-link">
                  <Icon className="size-[19px] shrink-0" aria-hidden />
                  {label}
                  {to === '/paket' && showPlanReminder && <ExpiryBadge days={daysUntilExpiry!} />}
                </NavLink>
              ))}
            </div>
          ))}
        </nav>
        <Account me={me.data} />
      </aside>

      <main className="min-w-0 px-4 pt-6 pb-[calc(4.5rem_+_env(safe-area-inset-bottom))] sm:px-8 lg:py-8">
        <div className="mx-auto max-w-7xl">
          {showPlanReminder && location.pathname !== '/paket' && (
            <p role="status" className="mb-6 rounded-md border border-warn/50 bg-surface px-4 py-3">
              {daysUntilExpiry! <= 0
                ? `Masa aktif paket berakhir ${formatDate(planExpiresAt!)}. Perpanjang paket untuk mengaktifkan kembali fitur dan batas paket berbayar.`
                : `${me.data.tenant.plan === 'trial' ? 'Masa coba' : `Paket ${limits.label}`} berakhir ${daysUntilExpiry} hari lagi (${formatDate(planExpiresAt!)}). Perpanjang lebih awal agar tayangan dan fitur tetap berjalan.`}{' '}
              <Link to="/paket" className="font-semibold underline">
                {daysUntilExpiry! <= 0 ? 'Aktifkan paket' : me.data.tenant.plan === 'trial' ? 'Pilih paket' : 'Perpanjang paket'}
              </Link>
            </p>
          )}
          <Suspense fallback={<Loading what="halaman" />}>
            <Outlet />
          </Suspense>
        </div>
      </main>

      <nav
        aria-label="Menu utama"
        className="fixed inset-x-0 bottom-0 z-30 flex border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] lg:hidden"
      >
        {primary.map((item) => (
          <Tab key={item.to} item={item} />
        ))}
        {rest.length > 0 && (
          <button
            type="button"
            onClick={() => setMoreOpen(true)}
            aria-haspopup="dialog"
            className="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[0.7rem] font-semibold"
          >
            <TabIcon active={onRestPage}>
              <Menu className="size-5" aria-hidden />
            </TabIcon>
            <span className={onRestPage ? 'text-ink' : 'text-muted'}>Lainnya</span>
          </button>
        )}
      </nav>

      {moreOpen && (
        <Modal sheet title="Menu lainnya" onClose={() => setMoreOpen(false)}>
          <nav aria-label="Menu lainnya" className="grid gap-1">
            {rest.map(({ to, label, icon: Icon }) => (
              <NavLink
                key={to}
                to={to}
                end={to === '/'}
                onClick={() => setMoreOpen(false)}
                className={({ isActive }) =>
                  cx(
                    'flex min-h-12 items-center gap-3 rounded-md px-3 font-semibold',
                    isActive ? 'castora-nav-active' : 'text-muted hover:bg-sunken hover:text-ink',
                  )
                }
              >
                <Icon className="size-5 shrink-0" aria-hidden />
                {label}
                {to === '/paket' && showPlanReminder && <ExpiryBadge days={daysUntilExpiry!} />}
              </NavLink>
            ))}
          </nav>
          <Account me={me.data} />
        </Modal>
      )}
    </div>
  )
}

function ExpiryBadge({ days }: { days: number }) {
  const label = days <= 0 ? 'Lewat' : `${days} hari`
  return <span className="ml-auto rounded-full bg-warn/15 px-2 py-0.5 text-xs font-bold text-warn" aria-label={days <= 0 ? 'Paket sudah berakhir' : `Paket berakhir dalam ${days} hari`}>
    {label}
  </span>
}

function Tab({ item }: { item: NavItem }) {
  const { to, label, icon: Icon } = item
  return (
    <NavLink
      to={to}
      end={to === '/'}
      className="flex min-h-14 flex-1 flex-col items-center justify-center gap-0.5 px-1 text-[0.7rem] font-semibold"
    >
      {({ isActive }) => (
        <>
          <TabIcon active={isActive}>
            <Icon className="size-5" aria-hidden />
          </TabIcon>
          <span className={isActive ? 'text-ink' : 'text-muted'}>{label}</span>
        </>
      )}
    </NavLink>
  )
}

function TabIcon({ active, children }: { active: boolean; children: ReactNode }) {
  return (
    <span
      className={cx(
        'grid h-7 w-10 place-items-center rounded-full transition-colors',
        active ? 'castora-nav-active' : 'text-muted',
      )}
    >
      {children}
    </span>
  )
}

function Brand({ me }: { me: Me }) {
  return (
    <div className="flex min-w-0 items-center gap-3">
      {me.tenant.logoUrl ? (
        <img src={me.tenant.logoUrl} alt="" className="size-9 shrink-0 rounded-md object-contain" />
      ) : (
        <span
          aria-hidden
          className="grid size-9 shrink-0 place-items-center rounded-md bg-brand text-lg font-bold text-on-brand"
        >
          {me.tenant.name.charAt(0).toUpperCase()}
        </span>
      )}
      <span className="truncate font-bold">{me.tenant.name}</span>
    </div>
  )
}

function Account({ me }: { me: Me }) {
  const qc = useQueryClient()
  const [theme, setTheme] = useState(document.documentElement.dataset.theme ?? 'light')

  const toggleTheme = () => {
    const next = theme === 'dark' ? 'light' : 'dark'
    document.documentElement.dataset.theme = next
    localStorage.setItem('adcast_theme', next)
    setTheme(next)
  }

  const switchTenant = async (tenantId: string) => {
    await api('POST', '/api/auth/switch', { tenantId })
    await qc.invalidateQueries()
  }

  const logout = async () => {
    await api('POST', '/api/auth/logout').catch(() => {})
    qc.clear()
    location.href = '/masuk'
  }

  return (
    <div className="castora-account mt-auto grid gap-1 border-t border-line pt-4">
      {me.tenants.length > 1 && (
        <label className="mb-2 grid gap-1 px-2 text-sm font-semibold">
          Usaha aktif
          <select
            value={me.tenant.id}
            onChange={(e) => switchTenant(e.target.value)}
            className="min-h-11 rounded-md border border-line bg-surface px-2 font-normal"
          >
            {me.tenants.map((t) => (
              <option key={t.id} value={t.id}>
                {t.name}
              </option>
            ))}
          </select>
        </label>
      )}
      <div className="px-3 pb-1">
        <p className="truncate font-semibold">{me.user.name}</p>
        <p className="truncate text-sm text-muted">{me.role}</p>
      </div>
      <button
        type="button"
        onClick={toggleTheme}
        className="flex min-h-11 items-center gap-3 rounded-md px-3 font-semibold text-muted hover:bg-sunken hover:text-ink"
      >
        {theme === 'dark' ? <Sun className="size-5" aria-hidden /> : <Moon className="size-5" aria-hidden />}
        {theme === 'dark' ? 'Mode terang' : 'Mode gelap'}
      </button>
      <button
        type="button"
        onClick={logout}
        className="flex min-h-11 items-center gap-3 rounded-md px-3 font-semibold text-muted hover:bg-sunken hover:text-ink"
      >
        <LogOut className="size-5" aria-hidden />
        Keluar
      </button>
    </div>
  )
}
