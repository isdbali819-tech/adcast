// Run after the isolated demo build. Embed only the static UI, no runtime bindings.
import { readFileSync, writeFileSync } from 'node:fs'
import { gzipSync } from 'node:zlib'
import { join } from 'node:path'
const root = 'demo/dist'
const html = readFileSync(join(root, 'index.html'), 'utf8')
const routes = Object.fromEntries(['/', ...Array.from(html.matchAll(/"\.(\/assets\/[^"]+)"/g), m => m[1])].map(path => {
  const bytes = readFileSync(join(root, path === '/' ? 'index.html' : path))
  return [path, [path === '/' ? 'text/html' : path.endsWith('.js') ? 'text/javascript' : 'text/css', gzipSync(bytes).toString('base64')]]
}))
writeFileSync(join(root, 'worker.mjs'), `
const files = ${JSON.stringify(routes)}
export default {
  fetch(request) {
    const file = files[new URL(request.url).pathname]
    if (!file || !['GET', 'HEAD'].includes(request.method)) return new Response('Not found', {status: 404})
    const bytes = Uint8Array.from(atob(file[1]), c => c.charCodeAt(0))
    const body = new Response(bytes).body.pipeThrough(new DecompressionStream('gzip'))
    return new Response(request.method === 'HEAD' ? null : body, { headers: {
      'Content-Type': file[0] + '; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Robots-Tag': 'noindex, nofollow',
      'X-Content-Type-Options': 'nosniff',
      'Content-Security-Policy': "default-src 'none'; style-src 'self'; script-src 'self'; connect-src 'none'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'"
    }})
  }
}`)
