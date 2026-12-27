import assert from 'node:assert/strict'
import { pathToFileURL } from 'node:url'
import { resolve } from 'node:path'

const workerPath = resolve(new URL('../dist/landing-worker.js', import.meta.url).pathname)
const worker = (await import(pathToFileURL(workerPath))).default
const request = (path) => worker.fetch(new Request('https://castora-landing-qa.isdbali819.workers.dev' + path))

const home = await request('/')
assert.equal(home.status, 200)
assert.match(home.headers.get('content-type'), /^text\/html/)
const html = await home.text()
assert.match(html, /Semua layar bisnis\./)
assert.match(html, /Satu dashboard untuk semua layar bisnis\./)
assert.match(html, /kafe, restoran, toko, hospitality, klinik/)
assert.match(html, /Coba demo Castora/)
assert.match(html, /https:\/\/wa\.me\/628577775477\?text=/)
assert.match(html, /Jadwalkan promo/)
assert.match(html, /HOSPITALITY/)
assert.match(html, /Restoran &amp; kafe/)
assert.match(html, /Ilustrasi hotel tropis saat senja/)
assert.match(html, /Ilustrasi hidangan restoran di atas meja/)
assert.match(html, /Ilustrasi etalase retail dengan produk dan tas belanja/)
assert.match(html, /Ilustrasi klinik modern dengan tanda kesehatan/)
assert.match(html, /landing\.css\?v=20261227c/)
assert.match(html, /https:\/\/adcast-main-qa\.isdbali819\.workers\.dev\/masuk/)

const css = await request('/landing/landing.css')
assert.equal(css.status, 200)
const styles = await css.text()
assert.match(styles, /@media \(max-width: 1024px\)/)
assert.match(styles, /\.feature-cards \{ grid-template-columns: 1fr/)
assert.match(styles, /\.use-grid \{ grid-template-columns: repeat\(2/)
assert.match(styles, /\.sample-screen \.screen-art/)

const showcase = await request('/landing/business-showcase.svg')
assert.equal(showcase.status, 200)
assert.equal(showcase.headers.get('content-type'), 'image/svg+xml')
assert.match(await showcase.text(), /KAFE/)

const missing = await request('/unknown')
assert.equal(missing.status, 404)
console.log('Landing Worker smoke checks passed: inclusive desktop/mobile copy, WhatsApp demo CTA, QA login link, CSS, showcase asset, and 404.')
