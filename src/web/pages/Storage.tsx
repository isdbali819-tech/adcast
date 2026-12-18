import { useQuery } from '@tanstack/react-query'
import { Navigate } from 'react-router'
import { api, useMe } from '../lib/api'
import { formatBytes, formatDateTime } from '../lib/format'
import { Button, Failed, Input, Loading, PageHeader, useAction } from '../ui'

export type Account = {
  id: string
  label: string
  status: 'active' | 'paused' | 'reauth_required'
  priority: number
  quota_limit_bytes: number | null
  quota_used_bytes: number | null
  quota_checked_at: number | null
}

const status = { active: 'Aktif', paused: 'Dijeda', reauth_required: 'Hubungkan ulang akun ini' }
const size = (n: number | null) => n === null ? 'Belum diketahui' : formatBytes(n)
export const managedStoragePath = '/api/storage?managed=1'
const storagePath = (managed: boolean, suffix = '') => '/api/storage' + suffix + (managed ? '?managed=1' : '')

export default function Storage() {
  const me = useMe()
  if (!me.data?.storageAdmin) return <Navigate to="/" replace />
  return <StoragePanel owner={[me.data.user.id, me.data.tenant.id]} request={api} />
}

export function StoragePanel({ owner, request, managed = false }: { owner: string[]; request: typeof api; managed?: boolean }) {
  const { run, busy } = useAction()
  const accounts = useQuery({
    queryKey: ['storage', managed, ...owner],
    gcTime: 0, retry: false,
    queryFn: () => request<Account[]>('GET', storagePath(managed)),
  })
  if (accounts.error) return <Failed error={accounts.error} retry={() => accounts.refetch()} />
  if (accounts.isPending) return <Loading what="akun Drive" />
  const result = new URLSearchParams(location.search).get('drive')
  const connect = (accountId?: string) => run(async () => {
    const { url } = await request<{ url: string }>('POST', storagePath(managed, '/connect'), { accountId })
    if (url) location.assign(url)
  })
  return (
    <>
      <PageHeader title={managed ? "Penyimpanan Castora" : "Storage Manager"}
        lead={managed ? "Hubungkan Drive yang dikelola Castora untuk penyimpanan video tenant." : "Hubungkan Drive milik tenant ini untuk menyimpan video. Kuota Drive juga mencakup Gmail dan Google Photos."}
        action={<Button variant="primary" busy={busy} onClick={() => connect()}>+ Hubungkan Google Drive</Button>} />
      {result === 'ok' && <p role="status">Akun berhasil terhubung.</p>}
      {result === 'mismatch' && <p role="alert">Akun berbeda. Pilih akun Google yang sebelumnya terhubung.</p>}
      {result === 'failed' && <p role="alert">Koneksi gagal atau dibatalkan. Coba hubungkan kembali.</p>}
      {!accounts.data.length && <p>Belum ada akun. Hubungkan akun pertama untuk melihat kuota.</p>}
      <div className="mt-5 grid gap-4 lg:grid-cols-2">
        {accounts.data.map((a) => {
          const used = a.quota_used_bytes
          const limit = a.quota_limit_bytes
          const free = limit === null || used === null ? null : Math.max(0, limit - used)
          const reconnect = a.status === 'reauth_required'
          return (
            <section key={a.id} className="grid min-w-0 content-start gap-5 rounded-xl border border-line bg-surface p-5 sm:p-6">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="text-xs font-semibold uppercase tracking-widest text-muted">Google Drive</p>
                  <h2 className="mt-1 text-lg font-bold wrap-anywhere">{a.label}</h2>
                </div>
                <span className={'rounded-full px-3 py-1 text-xs font-bold ' + (reconnect ? 'bg-bad/10 text-bad' :
                  a.status === 'paused' ? 'bg-sunken text-muted' : 'bg-ok/10 text-ok')}>{status[a.status]}</span>
              </div>
              <div className="grid gap-2 border-b border-line pb-5">
                <div className="flex flex-wrap items-baseline justify-between gap-1">
                  <p><strong className="text-2xl tabular-nums">{size(free)}</strong> tersedia</p>
                  {limit !== null && limit > 0 && used !== null &&
                    <span className="text-sm text-muted">{Math.round(used / limit * 100)}% terpakai</span>}
                </div>
                {limit !== null && limit > 0 && used !== null &&
                  <progress aria-label="Kuota terpakai" className={'h-3 w-full overflow-hidden rounded-full [&::-webkit-progress-bar]:bg-sunken ' + (used >= limit * 0.9 ? 'accent-warn [&::-webkit-progress-value]:bg-warn' : 'accent-brand [&::-webkit-progress-value]:bg-brand')} value={used} max={limit} />}
                <p className="text-sm">{size(used)} terpakai dari {size(limit)}</p>
                <p className="text-xs text-muted">Sinkronisasi terakhir {a.quota_checked_at ? formatDateTime(a.quota_checked_at) : 'belum tersedia'}</p>
              </div>
              <form key={JSON.stringify([a.label, a.priority, a.status])} className="grid gap-3" onSubmit={(event) => {
                event.preventDefault()
                const form = new FormData(event.currentTarget)
                run(() => request('POST', storagePath(managed, '/' + a.id + '/settings'), {
                  label: form.get('label'), priority: Number(form.get('priority')), paused: form.has('paused'),
                }), 'Pengaturan tersimpan')
              }}>
                <div className="grid gap-3 sm:grid-cols-[1fr_10rem]">
                  <Input label="Label akun" name="label" defaultValue={a.label} required maxLength={100} />
                  <Input label="Prioritas (1 tertinggi)" name="priority" type="number" min={1} max={999} required defaultValue={a.priority} />
                </div>
                {!reconnect && <label><input type="checkbox" name="paused" defaultChecked={a.status === 'paused'} /> Jeda akun</label>}
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" type="submit" disabled={busy}>Simpan</Button>
                  {reconnect ? <Button disabled={busy} onClick={() => connect(a.id)}>Hubungkan ulang</Button> :
                    <Button disabled={busy} onClick={() => run(
                      () => request<{ ok: boolean }>('POST', storagePath(managed, '/' + a.id + '/sync'), {}),
                      (r) => r.ok ? 'Kuota diperbarui' : 'Hubungkan ulang akun Google',
                    )}>Sinkronkan kuota</Button>}
                </div>
              </form>
            </section>
          )
        })}
      </div>
    </>
  )
}
