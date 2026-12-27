import { readFile, writeFile } from 'node:fs/promises'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const read = (path) => readFile(resolve(root, path))
const [htmlBytes, cssBytes, logoBytes, heroBytes, showcaseBytes, iconBytes] = await Promise.all([
  read('public/landing/index.html'),
  read('public/landing/landing.css'),
  read('public/brand/logo-dark.svg'),
  read('public/brand/login-hero.webp'),
  read('public/landing/business-showcase.svg'),
  read('public/icon.svg'),
])
const appOrigin = 'https://adcast-main-qa.isdbali819.workers.dev'
const html = htmlBytes.toString('utf8')
  .replaceAll('href="/masuk"', 'href="' + appOrigin + '/masuk"')
  .replaceAll('href="/landing/"', 'href="/"')
const routes = {
  '/': { type: 'text/html; charset=utf-8', body: html },
  '/landing/': { type: 'text/html; charset=utf-8', body: html },
  '/landing/index.html': { type: 'text/html; charset=utf-8', body: html },
  '/landing/landing.css': { type: 'text/css; charset=utf-8', body: cssBytes.toString('utf8') },
  '/brand/logo-dark.svg': { type: 'image/svg+xml', body: logoBytes.toString('utf8') },
  '/brand/login-hero.webp': { type: 'image/webp', base64: heroBytes.toString('base64') },
  '/landing/business-showcase.svg': { type: 'image/svg+xml', body: showcaseBytes.toString('utf8') },
  '/icon.svg': { type: 'image/svg+xml', body: iconBytes.toString('utf8') },
}
const source = 'const routes = ' + JSON.stringify(routes) + ';\n' +
  "export default { fetch(request) { const path = new URL(request.url).pathname; const entry = routes[path]; if (!entry) return new Response('Not found', { status: 404 }); const body = entry.base64 ? Uint8Array.from(atob(entry.base64), (char) => char.charCodeAt(0)) : entry.body; const cache = entry.type.startsWith('text/') ? 'no-cache' : 'public, max-age=3600'; return new Response(body, { headers: { 'content-type': entry.type, 'cache-control': cache, 'x-content-type-options': 'nosniff' } }); } };\n"
await writeFile(resolve(root, 'dist/landing-worker.js'), source)
console.log('Generated dist/landing-worker.js (' + Buffer.byteLength(source) + ' bytes)')
