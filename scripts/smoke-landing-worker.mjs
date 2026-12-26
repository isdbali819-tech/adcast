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
assert.match(html, /Your screens\./)
assert.match(html, /Kelola tayangan TV bisnis dari HP\./)
assert.match(html, /Jadwalkan promo/)
assert.match(html, /INFORMASI TAMU/)
assert.match(html, /landing\.css\?v=20261226b/)
assert.match(html, /https:\/\/adcast-main-qa\.isdbali819\.workers\.dev\/masuk/)

const css = await request('/landing/landing.css')
assert.equal(css.status, 200)
const styles = await css.text()
assert.match(styles, /@media \(max-width: 1024px\)/)
assert.match(styles, /\.feature-cards \{ grid-template-columns: 1fr/)
assert.match(styles, /\.use-grid \{ grid-template-columns: repeat\(2/)

const hero = await request('/brand/login-hero.webp')
assert.equal(hero.status, 200)
assert.equal(hero.headers.get('content-type'), 'image/webp')
assert.ok((await hero.arrayBuffer()).byteLength > 100_000)

const missing = await request('/unknown')
assert.equal(missing.status, 404)
console.log('Landing Worker smoke checks passed: desktop/mobile copy, QA login link, CSS, hero asset, and 404.')
