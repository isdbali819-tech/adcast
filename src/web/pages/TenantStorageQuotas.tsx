import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Navigate } from 'react-router'
import { StoragePanel, managedStoragePath, type Account } from './Storage'
import { api, useMe } from '../lib/api'
import { Button, Empty, Failed, Input, Loading, PageHeader, useAction } from '../ui'

type TenantQuota = { id: string; name: string; planBytes: number; overrideBytes: number | null; usedBytes: number; managedDrive: string | null }
const path = '/api/platform/storage-quotas'
const MiB = 1024 ** 2
const size = (bytes: number) => (bytes / MiB).toLocaleString('id-ID', { maximumFractionDigits: 2 }) + ' MiB'

export default function TenantStorageQuotas() {
  const me = useMe()
  if (me.isPending) return <Loading what="akses admin" />
  if (!me.data?.platformAdmin) return <Navigate to="/" replace />
  return <>
    <QuotaEditor managed={me.data.managedStorageAdmin} />
    {me.data.managedStorageAdmin && <div className="mt-8">
      <StoragePanel managed owner={[me.data.user.id]} request={api} />
    </div>}
  </>
}

function QuotaEditor({ managed }: { managed: boolean }) {
  const [selected, setSelected] = useState('')
  const { run, busy } = useAction()
  const quotas = useQuery({ queryKey: ['platform-storage-quotas'], queryFn: () => api<TenantQuota[]>('GET', path) })
  if (quotas.isPending) return <Loading what="kuota tenant" />
  if (quotas.error) return <Failed error={quotas.error} retry={() => quotas.refetch()} />
  const tenant = quotas.data.find((item) => item.id === selected) ?? quotas.data[0]
  const limit = tenant && (tenant.overrideBytes ?? tenant.planBytes)
  const save = (id: string, limitMiB: number | null) => run(
    () => api('PUT', path + '/' + encodeURIComponent(id), { limitMiB }),
    limitMiB === null ? 'Kuota paket dipulihkan' : 'Kuota khusus disimpan',
  )
  return <>
    <PageHeader title="Kuota penyimpanan tenant" lead="Tetapkan kuota khusus atau gunakan kuota paket. Menurunkan kuota membatasi unggahan baru." />
    {!tenant ? <Empty title="Belum ada tenant">Kuota muncul setelah tenant dibuat.</Empty> :
      <section className="grid max-w-2xl gap-4 rounded-xl border border-line bg-surface p-5">
        <label className="grid gap-2">Tenant
          <select className="rounded-lg border border-line bg-surface p-2" value={tenant.id}
            disabled={busy} onChange={(event) => setSelected(event.target.value)}>
            {quotas.data.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
          </select>
        </label>
        <div>
          <p>Terpakai {size(tenant.usedBytes)} dari {size(limit)}</p>
          <p>Sisa {size(Math.max(0, limit - tenant.usedBytes))}</p>
          <p className="text-sm text-muted">Kuota paket {size(tenant.planBytes)} · {tenant.overrideBytes === null ? 'Mengikuti paket' : 'Kuota khusus aktif'}</p>
          {tenant.usedBytes > limit && <p role="status" className="text-warn">Pemakaian di atas kuota. Unggahan baru diblokir.</p>}
        </div>
        <form key={tenant.id + ':' + tenant.overrideBytes + ':' + tenant.planBytes} className="grid gap-4" onSubmit={(event) => {
          event.preventDefault()
          const value = new FormData(event.currentTarget).get('limitMiB')
          if (typeof value === 'string' && value.trim()) void save(tenant.id, Number(value))
        }}>
          <Input label="Kuota khusus (MiB)" name="limitMiB" type="number" min={0} max={52428800} step={1} required defaultValue={limit / MiB} />
          <div className="flex flex-wrap gap-2">
            <Button variant="primary" type="submit" disabled={busy}>Simpan kuota</Button>
            <Button type="button" disabled={busy || tenant.overrideBytes === null} onClick={() => save(tenant.id, null)}>Gunakan kuota paket</Button>
          </div>
        </form>
        {managed && <ManagedDriveAssignment tenant={tenant} />}
      </section>}
  </>
}

function ManagedDriveAssignment({ tenant }: { tenant: TenantQuota }) {
  const { run, busy } = useAction()
  const accounts = useQuery({
    queryKey: ['managed-drive-options'],
    queryFn: () => api<Account[]>('GET', managedStoragePath),
    gcTime: 0,
  })
  if (accounts.isPending) return <Loading what="penyimpanan Castora" />
  if (accounts.error) return <Failed error={accounts.error} retry={() => accounts.refetch()} />
  return <form key={JSON.stringify([tenant.id, tenant.managedDrive])} className="grid gap-3 border-t border-line pt-4" onSubmit={(event) => {
    event.preventDefault()
    const value = new FormData(event.currentTarget).get('account')
    if (typeof value === 'string') void run(
      () => api('PUT', path + '/' + encodeURIComponent(tenant.id) + '/managed-drive', { account: value || null }),
      'Penyimpanan tenant diperbarui',
    )
  }}>
    <label className="grid gap-2">Penyimpanan video yang dikelola Castora
      <select name="account" defaultValue={tenant.managedDrive ?? ''} className="rounded-lg border border-line bg-surface p-2" disabled={busy}>
        <option value="">Gunakan pengaturan penyimpanan tenant</option>
        {accounts.data.map((account) => <option key={account.id} value={account.id} disabled={account.status !== 'active' && account.id !== tenant.managedDrive}>
          {account.label}{account.status !== 'active' ? ' (tidak aktif)' : ''}
        </option>)}
      </select>
    </label>
    <p className="text-sm text-muted">Unggahan baru memakai Drive yang ditetapkan jika tersedia. Video yang sudah ada tetap di lokasi semula.</p>
    <Button type="submit" disabled={busy}>Simpan penyimpanan</Button>
  </form>
}
