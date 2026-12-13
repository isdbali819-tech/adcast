import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link } from 'react-router'
import { api } from '../lib/api'
import { formatBytes, formatDateTime } from '../lib/format'
import { Button, Failed, Loading, PageHeader, useAction } from '../ui'

type Account = {
  id: string
  label: string
  status: 'active' | 'paused' | 'reauth_required'
  quotaBytes: number | null
  usedBytes: number | null
  checkedAt: number | null
  assignedTenants: number
  mediaBytes: number
}

type Usage = { logicalBytes: number; r2Bytes: number; driveBytes: number; backupBytes: number }

const statusLabels = { active: 'Aktif', paused: 'Dijeda', reauth_required: 'Perlu disambungkan ulang' }

function useManagedAccounts() {
  return useQuery({
    queryKey: ['platform-portal', 'storage', 'accounts'],
    queryFn: () => api<Account[]>('GET', '/api/platform/portal/storage/accounts'),
  })
}

export function PlatformStorage({ storage }: { storage: Usage }) {
  const accounts = useManagedAccounts()
  return <section className="grid gap-4">
    <PageHeader title="Storage Manager" lead="Pemakaian media siap tayang di seluruh tenant." />
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {[
        ['Total media', storage.logicalBytes],
        ['Cloudflare R2', storage.r2Bytes],
        ['Google Drive', storage.driveBytes],
        ['Media di kedua penyimpanan', storage.backupBytes],
      ].map(([label, bytes]) => <div key={label} className="rounded-lg border border-line bg-surface p-4">
        <dt className="text-sm text-muted">{label}</dt>
        <dd className="font-semibold">{formatBytes(Number(bytes))}</dd>
      </div>)}
    </dl>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Google Drive terkelola</h2>
      <Link to="/admin/tenant" className="text-sm font-semibold text-brand">Atur penyimpanan per tenant</Link>
    </div>
    {accounts.isPending ? <Loading what="akun penyimpanan" />
      : accounts.error ? <Failed error={accounts.error} retry={() => accounts.refetch()} />
      : accounts.data.length === 0 ? <p className="text-sm text-muted">Belum ada Drive terkelola yang terhubung.</p>
      : <ul className="grid gap-3 sm:grid-cols-2">
        {accounts.data.map(account => <li key={account.id} className="grid gap-1 rounded-lg border border-line bg-surface p-4">
          <strong className="break-words">{account.label}</strong>
          <p className="text-sm">{statusLabels[account.status]} · {account.assignedTenants} tenant ditetapkan</p>
          <p className="text-sm">Media AdCast {formatBytes(account.mediaBytes)}</p>
          <p className="text-sm text-muted">
            {account.usedBytes === null ? 'Pemakaian Drive belum diketahui' : 'Pemakaian Drive ' + formatBytes(account.usedBytes)}
            {account.quotaBytes !== null && ' dari ' + formatBytes(account.quotaBytes)}
          </p>
          {account.checkedAt !== null && <p className="text-xs text-muted">Kuota dicatat {formatDateTime(account.checkedAt)}</p>}
        </li>)}
      </ul>}
  </section>
}

export function ManagedDriveAssignment({ current, endpoint }: { current: string | null; endpoint: string }) {
  const accounts = useManagedAccounts()
  const [selected, setSelected] = useState(current ?? '')
  const { busy, run } = useAction()
  if (accounts.isPending) return <Loading what="akun penyimpanan" />
  if (accounts.error) return <Failed error={accounts.error} retry={() => accounts.refetch()} />
  return <form className="mt-2 grid gap-2 border-t border-line pt-3" onSubmit={event => {
    event.preventDefault()
    void run(() => api('PUT', endpoint, { account: selected || null }), 'Penyimpanan tenant disimpan')
  }}>
    <label className="grid gap-1 text-sm font-semibold">
      Penyimpanan video yang dikelola AdCast
      <select value={selected} onChange={event => setSelected(event.target.value)}
        className="min-h-11 w-full rounded-md border border-line bg-surface px-3">
        <option value="">Gunakan pengaturan penyimpanan tenant</option>
        {current && !accounts.data.some(account => account.id === current) &&
          <option value={current} disabled>Akun yang ditetapkan tidak tersedia</option>}
        {accounts.data.map(account => <option key={account.id} value={account.id} disabled={account.status !== 'active'}>
          {account.label}{account.status !== 'active' && ' · ' + statusLabels[account.status]}
        </option>)}
      </select>
    </label>
    <p className="text-sm text-muted">Pengaturan berlaku untuk unggahan baru. Video yang sudah ada tetap di lokasi semula.</p>
    <Button type="submit" busy={busy} disabled={selected === (current ?? '')}>Simpan penyimpanan</Button>
  </form>
}

type MediaLocation = { id: string; title: string; size: number; source: 'drive' | 'r2' | null; hasDrive: number; hasR2: number }

export function MediaStorage({ endpoint }: { endpoint: string }) {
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
