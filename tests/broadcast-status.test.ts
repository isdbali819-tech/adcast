import { expect, it } from 'vitest'
import type { DeviceLive } from '../src/shared/types'
import { broadcastScreenState } from '../src/web/lib/format'

it('confirms playback only for the TV report that matches its current command', () => {
  const live: DeviceLive = {
    online: true, lastSeen: 100, desired: { id: 'new', name: 'Newest', paused: false },
    reported: { status: 'playing', cmdId: 'old', at: 110, presented: true },
  }
  expect(broadcastScreenState(live, 'new', 100)).toBe('Menunggu konfirmasi')
  live.reported = { status: 'playing', cmdId: 'new', at: 120 }
  expect(broadcastScreenState(live, 'new', 100)).toBe('Menunggu konfirmasi')
  live.reported.presented = true
  expect(broadcastScreenState(live, 'new', 100)).toBe('Sudah tayang')
  live.reported.status = 'error'
  expect(broadcastScreenState(live, 'new', 100)).toBe('Gagal memutar')
  live.online = false
  expect(broadcastScreenState(live, 'new', 100)).toBe('Offline')
})
