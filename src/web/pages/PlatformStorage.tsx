import { useQuery } from '@tanstack/react-query'
import { useState } from 'react'
import { Link, useSearchParams } from 'react-router'
import { api } from '../lib/api'
import { formatBytes, formatDateTime } from '../lib/format'
import { Button, Failed, Input, Loading, PageHeader, useAction } from '../ui'

import { allowance, PlatformTenants, type Tenant } from './PlatformTenants'
import { PaymentOrders } from './Payments'

const drivePath = '/api/platform/portal/drive'
const MiB = 1024 ** 2

type Account = {
  id: string
  label: string
  priority: number
  resumePaused: number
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
  const { run, busy } = useAction()
  const [params] = useSearchParams()
  const tenant = params.get('tenant')
  const result = params.get('drive')
  const summary = useQuery({
    queryKey: ['platform-portal', 'storage', 'quota-summary'],
    queryFn: () => api<{ tenants: number; allocatedBytes: number; usedBytes: number }>('GET',
      '/api/platform/portal/storage/quota-summary'),
  })
  async function connect(accountId?: string) {
    const response = await run(() => api<{ url: string }>('POST', drivePath + '/connect', { accountId }))
    if (response) window.location.assign(response.url)
  }
  if (tenant) return <TenantStorageEditor key={tenant} tenantId={tenant} />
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
    {summary.isPending ? <Loading what="rekap kuota" />
      : summary.error ? <Failed error={summary.error} retry={() => summary.refetch()} />
      : <p className="rounded-lg border border-line bg-surface p-4">
        {formatBytes(summary.data.allocatedBytes)} dialokasikan untuk {summary.data.tenants} tenant
        <span className="text-muted"> · {formatBytes(summary.data.usedBytes)} terpakai</span>
      </p>}
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">Google Drive terkelola</h2>
      <Button variant="primary" busy={busy} onClick={() => connect()}>Hubungkan Google Drive</Button>
    </div>
    {result && <p role="status" className="text-sm">{result === 'ok' ? 'Akun berhasil terhubung.'
      : result === 'mismatch' ? 'Gunakan akun Google yang sesuai untuk penyambungan ulang.' : 'Google Drive gagal terhubung.'}</p>}
    {accounts.isPending ? <Loading what="akun penyimpanan" />
      : accounts.error ? <Failed error={accounts.error} retry={() => accounts.refetch()} />
      : accounts.data.length === 0 ? <p className="text-sm text-muted">Belum ada Drive terkelola yang terhubung.</p>
      : <ul className="grid gap-3 sm:grid-cols-2">
        {accounts.data.map(account => <li key={account.id} className="grid gap-1 rounded-lg border border-line bg-surface p-4">
          <strong className="break-words">{account.label}</strong>
          <p className="text-sm">{statusLabels[account.status]} · {account.assignedTenants} tenant ditetapkan</p>
          <p className="text-sm">Media Castora {formatBytes(account.mediaBytes)}</p>
          <p className="text-sm text-muted">
            {account.usedBytes === null ? 'Pemakaian Drive belum diketahui' : 'Pemakaian Drive ' + formatBytes(account.usedBytes)}
            {account.quotaBytes !== null && ' dari ' + formatBytes(account.quotaBytes)}
          </p>
          {account.checkedAt !== null && <p className="text-xs text-muted">Kuota dicatat {formatDateTime(account.checkedAt)}</p>}
          <DriveControls key={JSON.stringify([account.label, account.priority, account.status, account.resumePaused])}
            account={account} reconnect={() => connect(account.id)} connecting={busy} />
        </li>)}
      </ul>}
    <PlatformTenants forStorage />
  </section>
}

function DriveControls({ account, reconnect, connecting }: { account: Account; reconnect: () => void; connecting: boolean }) {
  const { run, busy } = useAction()
  const endpoint = drivePath + '/' + encodeURIComponent(account.id)
  return <form className="mt-2 grid gap-2" onSubmit={event => {
    event.preventDefault()
    const fields = new FormData(event.currentTarget)
    void run(() => api('POST', endpoint + '/settings', {
      label: fields.get('label'), priority: Number(fields.get('priority')), paused: fields.has('paused'),
    }), 'Pengaturan Drive disimpan')
  }}>
    <Input label="Label akun" name="label" defaultValue={account.label} maxLength={100} required />
    <Input label="Prioritas (1 tertinggi)" name="priority" type="number" min={1} max={999} defaultValue={account.priority} required />
    <label className="flex items-center gap-2 text-sm">
      <input type="checkbox" name="paused" defaultChecked={account.status === 'paused' || account.resumePaused === 1} /> Jeda akun
    </label>
    <div className="flex flex-wrap gap-2">
      <Button type="submit" busy={busy}>Simpan</Button>
      <Button disabled={busy || account.status === 'reauth_required'} onClick={() =>
        run(() => api<{ ok: boolean }>('POST', endpoint + '/sync'), result =>
          result.ok ? 'Kuota Drive disinkronkan' : 'Drive perlu disambungkan ulang')}>Sinkronkan kuota</Button>
      <Button busy={connecting} onClick={reconnect}>Sambungkan ulang</Button>
    </div>
  </form>
}

function TenantStorageEditor({ tenantId }: { tenantId: string }) {
  const { run, busy } = useAction()
  const endpoint = '/api/platform/portal/tenants/' + encodeURIComponent(tenantId)
  const detail = useQuery({
    queryKey: ['platform-portal', 'tenant', tenantId],
    queryFn: () => api<{ tenant: Tenant }>('GET', endpoint),
  })
  if (detail.isPending) return <Loading what="kuota tenant" />
  if (detail.error) return <Failed error={detail.error} retry={() => detail.refetch()} />
  const { tenant } = detail.data
  const saveQuota = (limitMiB: number | null) => run(() => api('PUT', endpoint + '/quota', { limitMiB }),
    limitMiB === null ? 'Kuota paket dipulihkan' : 'Kuota tenant disimpan')
  return <section className="grid gap-4">
    <Link to="/admin/penyimpanan" className="text-sm font-semibold text-brand">Kembali ke Storage Manager</Link>
    <PageHeader title={tenant.name} lead={tenant.ownerEmail ?? undefined} />
    <div className="grid gap-2 rounded-lg border border-line bg-surface p-4">
      <h2 className="font-semibold">Kuota tenant</h2>
      <dl className="grid grid-cols-2 gap-3 text-sm">{[["Kuota paket", tenant.planBytes], ["Storage tambahan", tenant.overrideBytes ?? 0], ["Total kapasitas", allowance(tenant)], ["Sisa kapasitas", Math.max(0, allowance(tenant) - tenant.usedBytes)]].map(([label, bytes]) => <div key={label}><dt className="text-muted">{label}</dt><dd className="font-semibold">{formatBytes(Number(bytes))}</dd></div>)}</dl>
      <p className="text-sm">{formatBytes(tenant.usedBytes)} terpakai dari {formatBytes(allowance(tenant))}</p>
        <form key={JSON.stringify([tenant.id, tenant.overrideBytes, tenant.planBytes])} className="mt-2 grid gap-3"
          onSubmit={(event) => {
            event.preventDefault()
            const value = new FormData(event.currentTarget).get('limit')
            if (typeof value === 'string' && value.trim()) void saveQuota(Number(value))
          }}>
          <Input name="limit" label="Storage tambahan (MiB)" type="number" min={0} max={52428800} step={1} required
            defaultValue={Math.floor((tenant.overrideBytes ?? 0) / MiB)} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="primary" busy={busy}>Simpan kuota</Button>
            <Button disabled={busy || tenant.overrideBytes === null} onClick={() => saveQuota(null)}>Gunakan kuota paket</Button>
          </div>
        </form>
        <ManagedDriveAssignment key={tenant.id + ':' + tenant.managedDrive}
          current={tenant.managedDrive} endpoint={endpoint + '/managed-drive'} />
    </div>
    <PaymentOrders key={tenant.id} endpoint="/api/platform/portal/orders" tenant={tenant.id} />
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
      Penyimpanan video yang dikelola Castora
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
