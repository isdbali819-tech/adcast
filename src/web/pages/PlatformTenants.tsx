import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { PLANS, type Order, type Plan } from '../../shared/plans'
import { api } from '../lib/api'
import { formatBytes, formatDateTime, formatRupiah } from '../lib/format'
import { Button, Empty, Failed, Input, Loading, PageHeader, useAction } from '../ui'
import { ManagedDriveAssignment, MediaStorage } from './PlatformStorage'
import { orderStatus } from './Plans'

const path = '/api/platform/portal/tenants'
const MiB = 1024 ** 2
const card = 'rounded-lg border border-line bg-surface p-4'

type Tenant = {
  id: string
  name: string
  plan: Plan
  planExpiresAt: number | null
  overrideBytes: number | null
  planBytes: number
  screens: number
  managedDrive: string | null
  usedBytes: number
}
type Detail = {
  tenant: Tenant
  screens: Array<{ id: string; name: string; branchName: string | null }>
  payments: Array<Pick<Order, 'id' | 'plan' | 'amount' | 'status' | 'claimedAt' | 'createdAt'>>
  audit: Array<{ id: string; actor: string; action: string; detail: string | null; createdAt: number }>
  storage: { r2Bytes: number; driveBytes: number }
}

const allowance = (tenant: Tenant) => tenant.overrideBytes ?? tenant.planBytes

export function PlatformTenants() {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const rows = useQuery({
    queryKey: ['platform-portal', 'tenants', search, page],
    queryFn: () => api<{ items: Tenant[]; hasMore: boolean }>('GET',
      path + '?' + new URLSearchParams({ search, page: String(page) })),
  })
  return <section className="grid gap-3">
    <PageHeader title="Tenant" />
    <Input label="Cari tenant" type="search" value={search} maxLength={80}
      onChange={(event) => { setSearch(event.target.value); setPage(0) }} />
    {rows.isPending ? <Loading what="tenant" /> : rows.error ? <Failed error={rows.error} retry={() => rows.refetch()} />
      : !rows.data.items.length ? <Empty title="Tidak ada tenant yang cocok">Coba nama tenant lain.</Empty>
      : <ul className="grid gap-3 sm:grid-cols-2">
        {rows.data.items.map((tenant) => <li key={tenant.id}>
          <Link className={card + ' grid gap-1 hover:bg-sunken'} to={'/admin/tenant/' + encodeURIComponent(tenant.id)}>
            <strong>{tenant.name}</strong>
            <span className="text-sm text-muted">{PLANS[tenant.plan].label} · {tenant.screens} layar</span>
            <span className="text-sm text-muted">{formatBytes(tenant.usedBytes)} dari {formatBytes(allowance(tenant))}</span>
          </Link>
        </li>)}
      </ul>}
    {(page > 0 || rows.data?.hasMore) && <div className="flex gap-2">
      <Button disabled={page === 0 || rows.isFetching} onClick={() => setPage(page - 1)}>Sebelumnya</Button>
      <Button disabled={!rows.data?.hasMore || rows.isFetching} onClick={() => setPage(page + 1)}>Berikutnya</Button>
    </div>}
  </section>
}

function quotaChange(detail: string | null) {
  try {
    const { before, after } = JSON.parse(detail ?? '{}')
    const label = (value: unknown) => value === null ? 'Kuota paket' : typeof value === 'number' ? formatBytes(value) : null
    return label(before) && label(after) ? label(before) + ' → ' + label(after) : null
  } catch {
    return null
  }
}

export function PlatformTenant() {
  const { tenantId = '' } = useParams()
  const { run, busy } = useAction()
  const endpoint = path + '/' + encodeURIComponent(tenantId)
  const detail = useQuery({ queryKey: ['platform-portal', 'tenant', tenantId], queryFn: () => api<Detail>('GET', endpoint) })
  if (detail.isPending) return <Loading what="detail tenant" />
  if (detail.error) return <Failed error={detail.error} retry={() => detail.refetch()} />
  const { tenant, screens, payments, audit, storage } = detail.data
  const saveQuota = (limitMiB: number | null) => run(() => api('PUT', endpoint + '/quota', { limitMiB }),
    limitMiB === null ? 'Kuota paket dipulihkan' : 'Kuota tenant disimpan')
  return <div className="grid gap-4">
    <Link to="/admin/tenant" className="text-sm font-semibold text-brand">Kembali ke tenant</Link>
    <PageHeader title={tenant.name} lead={PLANS[tenant.plan].label} />
    <div className="grid gap-3 sm:grid-cols-2">
      <section className={card + ' grid gap-2'}>
        <h2 className="font-semibold">Penyimpanan</h2>
        <p className="text-sm">Kuota dipakai {formatBytes(tenant.usedBytes)} dari {formatBytes(allowance(tenant))}</p>
        <p className="text-sm text-muted">R2 {formatBytes(storage.r2Bytes)} · Drive {formatBytes(storage.driveBytes)}</p>
        <form key={JSON.stringify([tenant.id, tenant.overrideBytes, tenant.planBytes])} className="mt-2 grid gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            const value = new FormData(event.currentTarget).get('limit')
            if (typeof value === 'string' && value.trim()) void saveQuota(Number(value))
          }}>
          <Input name="limit" label="Kuota khusus (MiB)" type="number" min={0} max={52428800} step={1} required
            defaultValue={Math.floor(allowance(tenant) / MiB)} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" busy={busy}>Simpan kuota</Button>
            <Button disabled={busy || tenant.overrideBytes === null} onClick={() => saveQuota(null)}>Gunakan kuota paket</Button>
          </div>
        </form>
        <ManagedDriveAssignment key={tenant.id + ':' + tenant.managedDrive}
          current={tenant.managedDrive} endpoint={endpoint + '/managed-drive'} />
      </section>
      <section className={card + ' grid content-start gap-2'}>
        <h2 className="font-semibold">Layar</h2>
        {!screens.length ? <p className="text-sm text-muted">Belum ada layar.</p> :
          <ul className="grid gap-2">{screens.map(screen => <li key={screen.id} className="text-sm">
            {screen.name}{screen.branchName && ' · ' + screen.branchName}
          </li>)}</ul>}
      </section>
      <section className={card + ' grid content-start gap-2'}>
        <h2 className="font-semibold">Pembayaran terakhir</h2>
        {!payments.length ? <p className="text-sm text-muted">Belum ada pembayaran.</p> :
          <ul className="grid gap-2">{payments.map(payment => <li key={payment.id} className="text-sm">
            <p>{formatRupiah(payment.amount)} · {PLANS[payment.plan].label} · {orderStatus(payment)}</p>
            <p className="text-xs text-muted">{formatDateTime(payment.createdAt)}</p>
          </li>)}</ul>}
      </section>
      <section className={card + ' grid content-start gap-2'}>
        <h2 className="font-semibold">Riwayat tindakan</h2>
        {!audit.length ? <p className="text-sm text-muted">Belum ada perubahan penyimpanan atau keputusan pembayaran.</p> :
          <ul className="grid gap-2">{audit.map(event => <li key={event.id} className="text-sm">
            <p>{event.action === 'billing.paid' ? 'Pembayaran dikonfirmasi'
              : event.action === 'billing.rejected' ? 'Pembayaran ditolak' : event.action === 'storage.assignment_updated' ? 'Drive terkelola diperbarui' : 'Kuota diperbarui'}</p>
            {event.action === 'storage.quota_updated' && <p className="text-xs text-muted">{quotaChange(event.detail)}</p>}
            <p className="text-xs text-muted">{event.actor} · {formatDateTime(event.createdAt)}</p>
          </li>)}</ul>}
      </section>
    </div>
    <MediaStorage key={tenant.id} endpoint={endpoint + '/media-storage'} />
  </div>
}
