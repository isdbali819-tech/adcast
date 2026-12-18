import { Plus, TriangleAlert, Tv } from 'lucide-react'
import { useState, type FormEvent } from 'react'
import type { Target } from '../../shared/types'
import { ContentSelect, splitContent, TargetPicker, targetReady } from '../components'
import { api, can, useBranches, useDevices, useGroups, useMe, useMedia, usePlaylists, useSchedules, type Device, type Schedule } from '../lib/api'
import { DAY_NAMES } from '../lib/format'
import { Button, Check, cx, Empty, Failed, FilterPill, Input, Loading, Modal, PageHeader, useAction } from '../ui'

export default function Schedules() {
  const me = useMe()
  const schedules = useSchedules()
  const media = useMedia()
  const playlists = usePlaylists()
  const branches = useBranches()
  const devices = useDevices()
  const groups = useGroups()
  const { run } = useAction()
  const [day, setDay] = useState<number | null>(null)
  const [editing, setEditing] = useState<Schedule | 'new' | null>(null)

  const mayManage = can(me.data, 'schedule')

  if (schedules.isPending) return <Loading what="jadwal" />
  if (schedules.error) return <Failed error={schedules.error} retry={() => schedules.refetch()} />

  const contentName = (s: Schedule) =>
    s.contentType === 'playlist'
      ? (playlists.data?.find((p) => p.id === s.contentId)?.name ?? 'Playlist terhapus')
      : (media.data?.items.find((m) => m.id === s.contentId)?.title ?? 'Video terhapus')

  const targetName = (t: Target) => {
    if (t.type === 'all') return 'Semua TV'
    const pool = t.type === 'branch' ? branches.data : t.type === 'group' ? groups.data : devices.data
    const names = t.ids.map((id) => pool?.find((x) => x.id === id)?.name).filter(Boolean)
    return names.length ? names.join(', ') : 'Tujuan terhapus'
  }

  const dayText = (days: number[]) =>
    days.length === 7 ? 'Setiap hari' : [1, 2, 3, 4, 5, 6, 0].filter((d) => days.includes(d)).map((d) => DAY_NAMES[d]).join(', ')

  const agenda = schedules.data.filter((schedule) => day === null || schedule.days.includes(day))
    .sort((a, b) => a.startTime.localeCompare(b.startTime))
  const hasOverlap = (schedule: Schedule) => Boolean(devices.data?.length && schedules.data.some((other) =>
    schedule.id !== other.id && schedulesOverlap(schedule, other, devices.data)))
  const toggle = (s: Schedule) =>
    run(
      () => api('PUT', `/api/schedules/${s.id}`, { ...s, enabled: !s.enabled }),
      s.enabled ? 'Jadwal dimatikan' : 'Jadwal dinyalakan',
    )

  const remove = (s: Schedule) => {
    if (!confirm(`Hapus jadwal "${s.name}"?`)) return
    run(() => api('DELETE', `/api/schedules/${s.id}`), 'Jadwal dihapus')
  }

  return (
    <>
      <PageHeader
        title="Jadwal"
        lead="Tayangan mulai otomatis pada jam yang ditentukan, mengikuti waktu setempat tiap cabang (WIB, WITA, atau WIT)."
        action={
          mayManage && (
            <Button variant="primary" className="w-full sm:w-auto" onClick={() => setEditing('new')}>
              <Plus className="size-4" aria-hidden /> Tambah jadwal
            </Button>
          )
        }
      />

      {schedules.data.length > 0 && <div className="mb-4 flex flex-wrap gap-2" aria-label="Filter hari jadwal">
        <FilterPill active={day === null} onClick={() => setDay(null)}>Semua hari</FilterPill>
        {[1, 2, 3, 4, 5, 6, 0].map((value) => <FilterPill key={value} active={day === value}
          onClick={() => setDay(value)}>{DAY_NAMES[value]}</FilterPill>)}
      </div>}

      {agenda.length === 0 ? (
        <Empty title={day === null ? "Belum ada jadwal" : `Tidak ada jadwal hari ${DAY_NAMES[day]}`}>
          Contoh pemakaian: promo makan siang yang tayang pukul 11.00 sampai 13.00 setiap hari kerja.
        </Empty>
      ) : (
        <ul className="grid gap-3">
          {agenda.map((s) => (
            <li
              key={s.id}
              className={cx(
                'app-card grid gap-3 border-l-4 border-l-brand sm:grid-cols-[8.5rem_1fr_auto] sm:items-start',
                !s.enabled && 'opacity-70',
              )}
            >
              <p className="text-lg font-bold tabular-nums">
                {s.startTime}
                {s.endTime && <span className="text-sm font-medium text-muted"> – {s.endTime}</span>}
              </p>
              <div className="min-w-0">
                <h2 className="font-bold">
                  {s.name} {!s.enabled && <span className="font-medium text-muted">(dimatikan)</span>}
                </h2>
                <p className="mt-1 text-sm text-muted">{contentName(s)}</p>
                <p className="mt-1 flex items-center gap-2 text-sm text-muted">
                  <Tv className="size-4 shrink-0" aria-hidden /> {targetName(s.target)}
                </p>
                <p className="mt-1 text-xs text-muted">{dayText(s.days)}</p>
                {hasOverlap(s) && <p className="mt-2 flex items-center gap-2 text-sm font-semibold text-warn">
                  <TriangleAlert className="size-4" aria-hidden /> Jadwal tumpang tindih
                </p>}
              </div>
              {mayManage && (
                <div className="flex flex-wrap gap-2">
                  <Button small onClick={() => toggle(s)}>
                    {s.enabled ? 'Matikan' : 'Nyalakan'}
                  </Button>
                  <Button small onClick={() => setEditing(s)}>
                    Ubah
                  </Button>
                  <Button small variant="danger" onClick={() => remove(s)}>
                    Hapus
                  </Button>
                </div>
              )}
            </li>
          ))}
        </ul>
      )}

      {editing && <ScheduleEditor schedule={editing === 'new' ? null : editing} onClose={() => setEditing(null)} />}
    </>
  )
}

type ScheduleWindow = Pick<Schedule, 'startTime' | 'endTime' | 'days' | 'enabled' | 'target'>

function schedulesOverlap(first: ScheduleWindow, second: ScheduleWindow, devices: Device[]) {
  if (!first.enabled || !second.enabled || !first.startTime || !second.startTime || !first.endTime || !second.endTime) return false
  const minutes = (time: string) => {
    const [hour, minute] = time.split(':').map(Number)
    return hour * 60 + minute
  }
  const windows = ({ days, startTime, endTime }: ScheduleWindow) => {
    const start = minutes(startTime)
    const end = minutes(endTime!)
    return days.map((day) => ({
      start: day * 1440 + start,
      end: day * 1440 + end + (end <= start ? 1440 : 0),
    }))
  }
  const canReach = ({ type, ids }: Target, device: Device) => type === 'all' ||
    ids.includes(type === 'device' ? device.id : type === 'branch' ? device.branchId : (device.groupId ?? ''))
  if (!devices.some((device) => canReach(first.target, device) && canReach(second.target, device))) return false
  const week = 7 * 1440
  return windows(first).some((a) => windows(second).some((b) =>
    [-week, 0, week].some((shift) => a.start < b.end + shift && b.start + shift < a.end)))
}

function ScheduleEditor({ schedule, onClose }: { schedule: Schedule | null; onClose: () => void }) {
  const { run, busy } = useAction()
  const [name, setName] = useState(schedule?.name ?? '')
  const [content, setContent] = useState(schedule ? `${schedule.contentType}:${schedule.contentId}` : '')
  const [target, setTarget] = useState<Target>(schedule?.target ?? { type: 'all', ids: [] })
  const [days, setDays] = useState<number[]>(schedule?.days ?? [1, 2, 3, 4, 5])
  const [startTime, setStartTime] = useState(schedule?.startTime ?? '11:00')
  const [endTime, setEndTime] = useState(schedule?.endTime ?? '')
  const existing = useSchedules()
  const devices = useDevices()
  const conflicts = existing.data?.find((other) => other.id !== schedule?.id && schedulesOverlap({
    target, days, startTime, endTime: endTime || null, enabled: schedule?.enabled ?? true,
  }, other, devices.data ?? []))

  const submit = async (e: FormEvent) => {
    e.preventDefault()
    const body = {
      name,
      ...splitContent(content),
      target,
      days,
      startTime,
      endTime: endTime || null,
      enabled: schedule?.enabled ?? true,
    }
    const ok = await run(
      () => (schedule ? api('PUT', `/api/schedules/${schedule.id}`, body) : api('POST', '/api/schedules', body)),
      'Jadwal disimpan',
    )
    if (ok) onClose()
  }

  return (
    <Modal title={schedule ? 'Ubah jadwal' : 'Buat jadwal'} onClose={onClose}>
      <form onSubmit={submit} className="grid gap-5">
        <Input
          label="Nama jadwal"
          value={name}
          onChange={(e) => setName(e.target.value)}
          required
          maxLength={120}
          placeholder="Promo makan siang"
          autoFocus
        />
        <ContentSelect value={content} onChange={setContent} />
        <div className="grid grid-cols-2 gap-3">
          <Input label="Jam mulai" type="time" value={startTime} onChange={(e) => setStartTime(e.target.value)} required />
          <Input label="Jam selesai (opsional)" type="time" value={endTime} onChange={(e) => setEndTime(e.target.value)} />
        </div>
        <p className="-mt-3 text-sm text-muted">
          Tanpa jam selesai, tayangan terus diputar sampai diganti atau dihentikan.
        </p>
        <fieldset>
          <legend className="mb-1 text-sm font-semibold">Hari tayang</legend>
          <div className="grid grid-cols-4 gap-x-1 sm:grid-cols-7">
            {[1, 2, 3, 4, 5, 6, 0].map((d) => (
              <Check
                key={d}
                label={DAY_NAMES[d]}
                checked={days.includes(d)}
                onChange={() => setDays((list) => (list.includes(d) ? list.filter((x) => x !== d) : [...list, d]))}
              />
            ))}
          </div>
        </fieldset>
        <TargetPicker value={target} onChange={setTarget} />
        {conflicts && <p role="status" className="app-card border-warn/50 text-sm text-warn">
          Waktu tayang tumpang tindih dengan “{conflicts.name}” di setidaknya satu layar.
        </p>}
        <Button
          type="submit"
          variant="primary"
          busy={busy}
          disabled={!content || !days.length || !targetReady(target) || !name.trim()}
        >
          Simpan jadwal
        </Button>
      </form>
    </Modal>
  )
}
