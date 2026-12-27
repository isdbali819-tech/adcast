import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { api } from '../lib/api'
import { formatBytes, formatDateTime } from '../lib/format'
import { Button, Failed, Loading, PageHeader } from '../ui'

const root = '/api/platform/portal'
const card = 'rounded-lg border border-line bg-surface p-4'
const tenantPath = (id: string) => '/admin/tenant/' + encodeURIComponent(id)
const actions: Record<string, string> = {
  'storage.quota_updated': 'Kuota diperbarui',
  'storage.assignment_updated': 'Drive terkelola diperbarui',
  'billing.paid': 'Pembayaran dikonfirmasi',
  'billing.rejected': 'Pembayaran ditolak',
  'catalog.plan_updated': 'Paket dan harga diperbarui',
  'catalog.promo_created': 'Promo dibuat',
  'catalog.promo_status': 'Status promo diubah',
}

function Pagination({ page, setPage, hasMore, busy }: {
  page: number; setPage: (page: number) => void; hasMore: boolean; busy: boolean
}) {
  if (!page && !hasMore) return null
  return <div className="flex flex-wrap gap-2">
    <Button disabled={page === 0 || busy} onClick={() => setPage(page - 1)}>Sebelumnya</Button>
    <Button disabled={!hasMore || busy} onClick={() => setPage(page + 1)}>Berikutnya</Button>
  </div>
}

type Attention = {
  tenants: { id: string; name: string; usedBytes: number; limitBytes: number }[]
  hasMore: boolean
  drives: number
  payments: number
}

export function PlatformAttention() {
  const [page, setPage] = useState(0)
  const query = useQuery({
    queryKey: ['platform-portal', 'attention', page],
    queryFn: () => api<Attention>('GET', root + '/attention?page=' + page),
  })
  return <section className="grid gap-4">
    <PageHeader title="Perlu Perhatian" />
    {query.isPending ? <Loading what="antrean operasional" /> : query.error
      ? <Failed error={query.error} retry={() => query.refetch()} /> : <>
        <div className="grid gap-3 sm:grid-cols-2">
          <Link className={card + ' hover:bg-sunken'} to="/admin/pembayaran">
            <p className="text-2xl font-bold">{query.data.payments}</p>
            <p className="text-sm">Pembayaran menunggu verifikasi</p>
          </Link>
          <Link className={card + ' hover:bg-sunken'} to="/admin/penyimpanan">
            <p className="text-2xl font-bold">{query.data.drives}</p>
            <p className="text-sm">Drive terkelola perlu disambungkan ulang</p>
          </Link>
        </div>
        <div className={card + ' grid gap-3'}>
          <h2 className="font-semibold">Tenant yang mencapai atau melebihi kuota</h2>
          {query.data.tenants.length === 0 ? <p className="text-sm text-muted">Tidak ada tenant dalam daftar ini.</p>
            : <ul className="divide-y divide-line">
              {query.data.tenants.map(tenant => <li key={tenant.id}>
                <Link className="grid gap-1 py-2 hover:bg-sunken" to={tenantPath(tenant.id)}>
                  <strong>{tenant.name}</strong>
                  <span className="text-sm text-muted">{formatBytes(tenant.usedBytes)} dari {formatBytes(tenant.limitBytes)}</span>
                </Link>
              </li>)}
            </ul>}
          <Pagination page={page} setPage={setPage} hasMore={query.data.hasMore} busy={query.isFetching} />
        </div>
      </>}
  </section>
}

type Activity = { id: string; tenantId: string|null; tenant: string; actor: string; action: string; createdAt: number }

export function PlatformActivity() {
  const [page, setPage] = useState(0)
  const query = useQuery({
    queryKey: ['platform-portal', 'activity', page],
    queryFn: () => api<{ items: Activity[]; hasMore: boolean }>('GET', root + '/activity?page=' + page),
  })
  return <section className="grid gap-4">
    <PageHeader title="Riwayat Tindakan" lead="Perubahan kuota, penetapan Drive, dan keputusan pembayaran lintas tenant." />
    {query.isPending ? <Loading what="riwayat tindakan" /> : query.error
      ? <Failed error={query.error} retry={() => query.refetch()} /> : <>
        {query.data.items.length === 0 ? <p className="text-sm text-muted">Belum ada tindakan di halaman ini.</p>
          : <ul className={card + ' divide-y divide-line'}>
            {query.data.items.map(event => <li key={event.id}>
              <Link className="grid gap-1 py-2 hover:bg-sunken" to={event.tenantId ? tenantPath(event.tenantId) : '/admin/aktivitas'}>
                <strong>{actions[event.action]} · {event.tenant}</strong>
                <span className="text-sm text-muted">{event.actor} · {formatDateTime(event.createdAt)}</span>
              </Link>
            </li>)}
          </ul>}
        <Pagination page={page} setPage={setPage} hasMore={query.data.hasMore} busy={query.isFetching} />
      </>}
  </section>
}
