import type { Ctx } from '../src/worker/env'
import { newToken } from '../src/worker/lib/crypto'
export function tvPage(c: Ctx) {
  const n = newToken()
  c.header('Referrer-Policy', 'same-origin')
  c.header(
    'Content-Security-Policy',
    `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; connect-src 'self'; media-src 'self' blob:; style-src 'nonce-${n}'; script-src 'nonce-${n}'`,
  )
  return c.html(`<!doctype html><html lang=id><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>AdCast TV</title>
<style nonce="${n}">
body{margin:0;background:#062829;color:white;font:clamp(16px,2vw,34px)/1.4 system-ui;text-align:center}main{min-height:100vh;display:grid;place-content:center;padding:0 5vw}b{font-size:.75em;letter-spacing:.2em;color:#8ce2cb}h1{margin:.35em auto;font-size:clamp(28px,4vw,72px)}strong{font:700 10vw monospace;letter-spacing:.05em;color:#a4f9df}p{max-width:36em;margin:.6em auto}video{position:fixed;inset:0;width:100%;height:100%;background:black;object-fit:contain}button{font:inherit;padding:.5em 1em;background:#a4f9df;color:#063032;border:0;border-radius:.6em;cursor:pointer;margin:.3em}footer{position:fixed;bottom:3%;right:2%;opacity:.95}body.playing footer{opacity:0;transition:opacity .3s}body.playing footer:hover,body.playing footer:focus-within{opacity:1}small{display:block;color:white;background:#062829;border-radius:.4em}
</style><main><b>ADCAST &nbsp; / &nbsp; TV</b><h1 id=title>Menghubungkan TV…</h1><strong id=code></strong><p id=hint></p></main>
<video muted playsinline hidden></video><footer><small id=note></small><button id=sound>Aktifkan suara</button><button id=full>Layar penuh</button></footer>
<script nonce="${n}">${tv}</script></html>`)
}
const tv = String.raw`
const $ = (id) => document.getElementById(id),
  video = document.querySelector('video'),
  api = '/api/screen',
  pool = 'adcast-stage-v1',
  budget = 128 * 1024 * 1024
let items = [],
  index = 0,
  epoch = 0,
  active = '',
  retry = 0,
  lastOK = 0,
  nextTimer,
  cache,
  device = '',
  allowed = new Set(),
  lastProgress = 0,
  requested = false
const src = (id) => api + '/media/' + id
const say = (title, detail = '', code = '') => {
  $('title').textContent = title
  $('hint').textContent = detail
  $('code').textContent = code
}
function stop() {
  epoch++
  clearTimeout(nextTimer)
  video.onerror = null
  video.onended = null
  video.pause()
  video.removeAttribute('src')
  video.load()
  video.hidden = true
  if (active) URL.revokeObjectURL(active)
  active = ''
  document.body.className = ''
  $('note').textContent = ''
}
function reset() {
  stop()
  items = []
  allowed.clear()
  device = ''
  lastOK = 0
  index = 0
  retry = 0
}
async function trim() {
  if (!cache) return
  for (const req of await cache.keys())
    if (!allowed.has(new URL(req.url).pathname)) await cache.delete(req)
}
function key(v) {
  return '/cached/' + device + '/' + v.id
}
async function play() {
  stop()
  if (!items.length) return
  const current = epoch,
    v = items[index],
    path = key(v)
  say('Menyiapkan video', String(index + 1) + ' / ' + items.length)
  let url = src(v.id)
  if (cache && allowed.has(path)) {
    try {
      let response = await cache.match(path)
      if (!response) {
        const ctrl = new AbortController(),
          timer = setTimeout(() => ctrl.abort(), 30000)
        try {
          const data = await fetch(url, { signal: ctrl.signal })
          if (data.status !== 200 || Number(data.headers.get('Content-Length')) !== v.size)
            throw Error()
          const blob = await data.blob()
          if (current !== epoch) return
          if (blob.size !== v.size) throw Error()
          response = new Response(blob)
          if (allowed.has(path)) {
            await cache.put(path, response.clone()).catch(() => {})
            if (!allowed.has(path)) await cache.delete(path)
          }
        } finally {
          clearTimeout(timer)
        }
      }
      const blob = await response.blob()
      if (current !== epoch) return
      if (blob.size === v.size) url = active = URL.createObjectURL(blob)
      else await cache.delete(path)
    } catch {}
  }
  if (current !== epoch) return
  function skip() {
    if (current !== epoch) return
    if (active && cache) cache.delete(path).catch(() => {})
    stop()
    say('Video belum bisa diputar', 'Mencoba kembali secara otomatis.')
    retry++
    if (retry >= 2) index = (index + 1) % items.length
    nextTimer = setTimeout(play, Math.min(30000, 1000 * Math.pow(2, Math.min(5, retry))))
  }
  video.onerror = skip
  video.onended = () => {
    index = (index + 1) % items.length
    play()
  }
  video.onplaying = () => {
    retry = 0
    lastProgress = Date.now()
    document.body.className = 'playing'
    $('note').textContent = active ? 'Cache lokal' : 'Streaming'
  }
  video.ontimeupdate = () => {
    if (!video.paused) lastProgress = Date.now()
  }
  video.src = url
  video.hidden = false
  lastProgress = Date.now()
  try {
    await video.play()
  } catch (e) {
    if (e.name === 'NotAllowedError') {
      video.controls = true
      document.body.className = ''
    } else skip()
  }
}
async function poll() {
  let delay = 20000
  try {
    const ctrl = new AbortController(),
      timer = setTimeout(() => ctrl.abort(), 10000)
    let r
    try {
      r = await fetch(api, { signal: ctrl.signal })
    } finally {
      clearTimeout(timer)
    }
    if (r.status === 401) {
      reset()
      await trim().catch(() => {})
      if (requested) {
        say('Izinkan cookie', 'Aktifkan cookie lalu muat ulang halaman TV.')
        delay = 60000
        return
      }
      say('Meminta kode TV…')
      const start = await fetch(api + '/start', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
      })
      if (!start.ok) {
        delay = 60000
        say('Belum bisa membuat kode', 'Coba lagi satu menit lagi.')
        return
      }
      requested = true
      delay = 1000
      return
    }
    if (!r.ok) throw Error()
    requested = false
    const data = await r.json()
    if (data.code) {
      reset()
      await trim().catch(() => {})
      say(
        'Pasangkan layar',
        'Masukkan kode ini di dashboard AdCast pada menu Playlist & TV. Kode berlaku 10 menit.',
        data.code.slice(0, 4) + ' ' + data.code.slice(4),
      )
      delay = 4000
      return
    }
    if (device !== data.device || JSON.stringify(data.items) !== JSON.stringify(items)) {
      reset()
      device = data.device
      items = data.items
      let total = 0
      for (const v of items)
        if (!allowed.has(key(v)) && total + v.size <= budget) {
          allowed.add(key(v))
          total += v.size
        }
      await trim().catch(() => {})
      if (items.length) play()
      else say('TV terhubung', 'Menunggu playlist dari dashboard.')
    }
    lastOK = Date.now()
  } catch {
    if (!device) say('Koneksi terputus', 'Menunggu jaringan. Pastikan cookie diizinkan.')
    delay = 5000
  } finally {
    setTimeout(poll, delay)
  }
}
setInterval(() => {
  if (device && lastOK && Date.now() - lastOK > 900000) {
    reset()
    trim().catch(() => {})
    say('Menunggu jaringan', 'Hubungkan TV untuk memeriksa akses.')
  }
  if (!video.hidden && !video.paused && Date.now() - lastProgress > 45000) video.onerror?.()
}, 5000)
$('full').onclick = () => document.documentElement.requestFullscreen?.().catch(() => {})
$('sound').onclick = () => {
  video.muted = !video.muted
  $('sound').textContent = video.muted ? 'Aktifkan suara' : 'Bisukan'
  if (video.src) video.play().catch(() => {})
}
let idle
function show() {
  document.body.className = ''
  clearTimeout(idle)
  idle = setTimeout(() => {
    if (!video.hidden && !video.paused) document.body.className = 'playing'
  }, 3000)
}
for (const e of ['keydown', 'mousemove', 'touchstart']) document.addEventListener(e, show)
async function init() {
  try {
    cache = await caches.open(pool)
  } catch {}
  poll()
}
init()
`
