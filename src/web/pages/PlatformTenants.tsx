import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useParams } from 'react-router'
import { PLANS, type Order, type Plan } from '../../shared/plans'
import { api } from '../lib/api'
import { formatBytes, formatDateTime, formatRupiah } from '../lib/format'
import { Button, Empty, Failed, Input, Loading, PageHeader, useAction } from '../ui'
import { orderStatus } from './Plans'

const path = '/api/platform/portal/tenants'
const card = 'rounded-lg border border-line bg-surface p-4'

export type Tenant = {
  id: string
  name: string
  ownerEmail: string | null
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

export const allowance = (tenant: Tenant) => tenant.planBytes + (tenant.overrideBytes ?? 0)

export function PlatformTenants({ forStorage = false }: { forStorage?: boolean }) {
  const [search, setSearch] = useState('')
  const [page, setPage] = useState(0)
  const rows = useQuery({
    queryKey: ['platform-portal', 'tenants', search, page],
    queryFn: () => api<{ items: Tenant[]; hasMore: boolean }>('GET',
      path + '?' + new URLSearchParams({ search, page: String(page) })),
  })
  return <section className="grid gap-3">
    <PageHeader title={forStorage ? "Kuota dan pembayaran tenant" : "Tenant"} />
    <Input label="Cari nama usaha atau email pemilik" type="search" value={search} maxLength={80}
      onChange={(event) => { setSearch(event.target.value); setPage(0) }} />
    {rows.isPending ? <Loading what="tenant" /> : rows.error ? <Failed error={rows.error} retry={() => rows.refetch()} />
      : !rows.data.items.length ? <Empty title="Tidak ada tenant yang cocok">Coba nama tenant lain.</Empty>
      : <ul className="grid gap-3 sm:grid-cols-2">
        {rows.data.items.map((tenant) => <li key={tenant.id}>
          <Link className={card + ' grid gap-1 hover:bg-sunken'} to={forStorage ? '/admin/penyimpanan?' + new URLSearchParams({ tenant: tenant.id }) : '/admin/tenant/' + encodeURIComponent(tenant.id)}>
            <strong>{tenant.name}</strong>
            {tenant.ownerEmail && <span className="break-all text-sm text-muted">{tenant.ownerEmail}</span>}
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
  const endpoint = path + '/' + encodeURIComponent(tenantId)
  const detail = useQuery({ queryKey: ['platform-portal', 'tenant', tenantId], queryFn: () => api<Detail>('GET', endpoint) })
  if (detail.isPending) return <Loading what="detail tenant" />
  if (detail.error) return <Failed error={detail.error} retry={() => detail.refetch()} />
  const { tenant, screens, payments, audit, storage } = detail.data
  return <div className="grid gap-4">
    <Link to="/admin/tenant" className="text-sm font-semibold text-brand">Kembali ke tenant</Link>
    <PageHeader title={tenant.name} lead={PLANS[tenant.plan].label} />
    <div className="grid gap-3 sm:grid-cols-2">
      <section className={card + ' grid gap-2'}>
        <h2 className="font-semibold">Penyimpanan</h2>
        <p className="text-sm">Kuota dipakai {formatBytes(tenant.usedBytes)} dari {formatBytes(allowance(tenant))}</p>
        <p className="text-sm text-muted">R2 {formatBytes(storage.r2Bytes)} · Drive {formatBytes(storage.driveBytes)}</p>
        <Link to={'/admin/penyimpanan?' + new URLSearchParams({ tenant: tenant.id })}
          className="text-sm font-semibold text-brand">Kelola kuota, Drive, dan pembayaran</Link>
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

type MediaLocation = { id: string; title: string; size: number; source: 'drive' | 'r2' | null; hasDrive: number; hasR2: number }

function MediaStorage({ endpoint }: { endpoint: string }) {
  const [page, setPage] = useState(0)
  const media = useQuery({
    queryKey: ['platform-portal', 'media-storage', endpoint, page],
    queryFn: () => api<{ items: MediaLocation[]; hasMore: boolean }>('GET', endpoint + '?page=' + page),
  })
  return <section className="grid gap-3 rounded-lg border border-line bg-surface p-4">
    <h2 className="font-semibold">Lokasi penyimpanan media</h2>
    {media.isPending ? <Loading what="lokasi media" />
      : media.error ? <Failed error={media.error} retry={() => media.refetch()} />
      : media.data.items.length === 0 ? <p className="text-sm text-muted">Tidak ada file siap tayang di halaman ini.</p>
      : <ul className="divide-y divide-line">
        {media.data.items.map(item => <li key={item.id} className="grid gap-1 py-2 text-sm">
          <strong className="break-words">{item.title}</strong>
          <span className="text-muted">{formatBytes(item.size)} · {
            item.source === 'drive' ? (item.hasDrive ? 'Google Drive' : 'File Drive tidak tercatat')
              : item.source === 'r2' ? 'Cloudflare R2' : 'Lokasi belum tercatat'
          }{item.source === 'drive' && !!item.hasR2 && ' · Salinan R2 tercatat'}</span>
        </li>)}
      </ul>}
    {(page > 0 || media.data?.hasMore) && <div className="flex flex-wrap gap-2">
      <Button disabled={page === 0 || media.isFetching} onClick={() => setPage(page - 1)}>Sebelumnya</Button>
      <Button disabled={!media.data?.hasMore || media.isFetching} onClick={() => setPage(page + 1)}>Berikutnya</Button>
    </div>}
  </section>
}
