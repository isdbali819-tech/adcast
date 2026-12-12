import { useQuery } from '@tanstack/react-query'
import { Navigate } from 'react-router'
import { api, useMe } from '../lib/api'
import { formatBytes, formatDateTime } from '../lib/format'
import { Button, Failed, Input, Loading, PageHeader, useAction } from '../ui'

type Account = {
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
const path = '/api/storage'

export default function Storage() {
  const me = useMe()
  const { run, busy } = useAction()
  const accounts = useQuery({
    queryKey: ['storage', me.data?.user.id, me.data?.tenant.id],
    enabled: !!me.data?.storageAdmin, gcTime: 0, retry: false,
    queryFn: () => api<Account[]>('GET', path),
  })
  if (!me.data?.storageAdmin) return <Navigate to="/" replace />
  if (accounts.error) return <Failed error={accounts.error} retry={() => accounts.refetch()} />
  if (accounts.isPending) return <Loading what="akun Drive" />
  const result = new URLSearchParams(location.search).get('drive')
  const connect = () => run(async () => {
    const { url } = await api<{ url: string }>('POST', path + '/connect', {})
    location.assign(url)
  })
  return (
    <>
      <PageHeader title="Storage Manager" lead="Kelola akun Google Drive. Upload masih menggunakan R2. Kuota Google mencakup Gmail dan Photos." />
      {result === 'ok' && <p role="status">Akun berhasil terhubung.</p>}
      {result === 'failed' && <p role="alert">Koneksi gagal atau dibatalkan. Coba hubungkan kembali.</p>}
      <Button variant="primary" busy={busy} onClick={connect}>Hubungkan Google Drive</Button>
      <div className="mt-5 grid gap-4 lg:grid-cols-2">
        {accounts.data.map((a) => {
          const used = a.quota_used_bytes
          const limit = a.quota_limit_bytes
          const free = limit === null || used === null ? null : Math.max(0, limit - used)
          const reconnect = a.status === 'reauth_required'
          return (
            <section key={a.id} className="grid gap-4 rounded-xl border border-line bg-surface p-5">
              <h2 className="font-bold">Google Drive · {status[a.status]}</h2>
              <div>
                <p>{size(used)} terpakai dari {size(limit)} · {size(free)} tersedia</p>
                {limit !== null && limit > 0 && used !== null &&
                  <progress aria-label="Kuota terpakai" className="w-full accent-brand" value={used} max={limit} />}
                <p className="text-sm text-muted">Sinkronisasi terakhir {a.quota_checked_at ? formatDateTime(a.quota_checked_at) : 'belum tersedia'}</p>
              </div>
              <form key={JSON.stringify([a.label, a.priority, a.status])} className="grid gap-3" onSubmit={(event) => {
                event.preventDefault()
                const form = new FormData(event.currentTarget)
                run(() => api('POST', path + '/' + a.id + '/settings', {
                  label: form.get('label'), priority: Number(form.get('priority')), paused: form.has('paused'),
                }), 'Pengaturan tersimpan')
              }}>
                <Input label="Label akun" name="label" defaultValue={a.label} required maxLength={100} />
                <Input label="Prioritas (1 tertinggi)" name="priority" type="number" min={1} max={999} required defaultValue={a.priority} />
                {!reconnect && <label><input type="checkbox" name="paused" defaultChecked={a.status === 'paused'} /> Jeda akun</label>}
                <div className="flex flex-wrap gap-2">
                  <Button type="submit" disabled={busy}>Simpan</Button>
                  {reconnect ? <Button disabled={busy} onClick={connect}>Hubungkan ulang</Button> :
                    <Button disabled={busy} onClick={() => run(
                      () => api<{ ok: boolean }>('POST', path + '/' + a.id + '/sync', {}),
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
