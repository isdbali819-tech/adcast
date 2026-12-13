import { createRoot } from 'react-dom/client'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { MonitorPlay } from 'lucide-react'
import { StoragePanel, type Account } from '../src/web/pages/Storage'
import { ToastProvider } from '../src/web/ui'
import './demo.css'

const gb = 1024 ** 3
function fixture(label: string, priority: number, used: number, status: Account['status'] = 'active'): Account {
  return { id: String(priority), label, priority, status, quota_limit_bytes: 15 * gb,
    quota_used_bytes: Math.round(used * gb), quota_checked_at: Date.now() - 300000 }
}
const rows = [fixture('Studio Bali', 1, 5.2), fixture('Arsip video', 2, 13.8, 'paused')]

// Demo state exists only in this tab. No Google APIs or AdCast backend.
async function simulate<T>(method: string, path: string, body?: unknown): Promise<T> {
  if (method === 'GET') return structuredClone(rows).sort((a, b) => a.priority - b.priority) as T
  const data = body as { accountId?: string; priority: number; label: string; paused: boolean }
  if (path === '/api/storage/connect') {
    const n = rows.length + 1
    rows.push(fixture('Drive demo ' + n, n, 0))
    return { url: null } as T
  }
  const row = rows.find(a => a.id === path.split('/')[3])
  if (!row) throw new Error('Akun tidak ditemukan')
  if (path.endsWith('/settings')) {
    if (!data.label.trim()) throw new Error('Masukkan label akun.')
    row.label = data.label.trim()
    row.priority = data.priority
    row.status = data.paused ? 'paused' : 'active'
  } else if (path.endsWith('/sync')) {
    row.quota_checked_at = Date.now()
    row.quota_used_bytes = Math.min(15 * gb, (row.quota_used_bytes ?? 0) + gb / 4)
  }
  return { ok: true } as T
}

createRoot(document.getElementById('root')!).render(
  <QueryClientProvider client={new QueryClient()}>
    <ToastProvider>
      <div className="border-b border-line bg-surface">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-3 px-4 py-4 sm:px-8">
          <div className="flex items-center gap-2 text-xl font-bold"><MonitorPlay className="text-brand" />AdCast</div>
          <span className="rounded-md bg-brand/10 px-3 py-1 text-xs font-bold text-brand">DEMO · PHASE 1</span>
        </div>
      </div>
      <main className="mx-auto max-w-6xl px-4 py-6 sm:px-8 sm:py-9">
        <div className="mb-6 flex flex-wrap items-center justify-between gap-2 rounded-lg bg-sunken px-4 py-3 text-sm">
          <p><strong>Simulasi lokal.</strong> Semua akun dan kuota fiktif. Perubahan hilang saat halaman dimuat ulang.</p>
          <button className="font-bold text-brand underline" onClick={() => location.reload()}>Atur ulang</button>
        </div>
        <StoragePanel owner={['demo']} request={simulate} />
      </main>
    </ToastProvider>
  </QueryClientProvider>,
)
