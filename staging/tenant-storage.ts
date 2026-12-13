import type { Ctx } from '../src/worker/env'
import { newToken } from '../src/worker/lib/crypto'
import { loadSession } from '../src/worker/session'

const result = new Map([
  ['ok', 'Google Drive berhasil terhubung.'],
  ['failed', 'Koneksi gagal. Periksa izin Google lalu coba lagi.'],
  ['mismatch', 'Akun ini tidak cocok atau sudah terhubung ke tenant lain.'],
])

export async function tenantStorage(c: Ctx) {
  const session = await loadSession(c)
  const owner = Boolean(session?.isOwner && !session.pending2fa)
  const pending = Boolean(session?.pending2fa)
  const nonce = newToken()
  c.header('Referrer-Policy', 'same-origin')
  c.header(
    'Content-Security-Policy',
    `default-src 'none'; connect-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'; base-uri 'none'; frame-ancestors 'none'`,
  )
  return c.html(`<!doctype html><html lang="id"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>AdCast · Drive tenant</title>
<style nonce="${nonce}">body{margin:0;background:#f0f5f4;color:#132e34;font:16px/1.5 system-ui}main{max-width:620px;margin:auto;padding:32px 20px}section{background:white;padding:24px;border-radius:16px}h1{margin-top:0}button,input{font:inherit;padding:10px;border:1px solid #bed7d1;border-radius:8px}button{color:#005b54;background:#fff;font-weight:600;cursor:pointer;margin:3px}label{display:block;margin:10px 0}input{display:block;max-width:90%}article{border-top:1px solid #bed7d1;padding:12px 0;overflow-wrap:anywhere}small{display:block}[role=status]{min-height:1.5em}</style>
<main><section><h1>Google Drive tenant</h1>
<p id="status" role="status">${owner ? result.get(c.req.query('drive') || '') || '' : c.req.query('login') ? 'Login Google gagal. Gunakan akun Google yang diundang.' : ''}</p>
${
  owner
    ? '<p><a href="/storage">Buka dashboard video dan TV</a></p><button id="connect">Hubungkan Google Drive</button><button id="logout">Keluar</button><div id="accounts"></div>'
    : session && !pending
      ? '<p>Portal ini tersedia untuk pemilik tenant.</p><button id="logout">Keluar</button>'
      : pending
        ? '<form id="twofa"><label>Kode autentikasi<input name="code" autocomplete="one-time-code" inputmode="numeric" required></label><button>Verifikasi</button></form><button id="logout">Keluar</button>'
        : '<form method="post" action="/tenant-google"><button>Masuk dengan Google</button></form><form id="login"><label>Email akun AdCast<input name="email" type="email" autocomplete="username" required></label><label>Kata sandi<input name="password" type="password" autocomplete="current-password" required></label><button>Masuk</button></form><p><a href="/storage">Dashboard Super Admin</a></p>'
}
</section></main><script nonce="${nonce}">${client}</script></html>`)
}

const client = String.raw`
const el=id=>document.getElementById(id), status=el('status'), base='/api/storage'
async function request(path,body){
 const response=await fetch(path,body===undefined?{}:{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})
 const data=await response.json().catch(()=>({}))
 if(!response.ok)throw Error(data.error||'Permintaan gagal.')
 return data
}
function makeAction(label,fn){
 const button=document.createElement('button')
 button.type='button';button.textContent=label
 button.onclick=()=>run(button,fn)
 return button
}
async function run(button,fn){
 button.disabled=true
 try{await fn()}catch(error){status.textContent=error.message}finally{button.disabled=false}
}
async function connect(accountId){
 const {url}=await request(base+'/connect',{accountId})
 if(new URL(url).origin!=='https://accounts.google.com')throw Error('Alamat Google tidak valid.')
 location.assign(url)
}
async function refresh(){
 const accounts=await request(base), list=el('accounts')
 list.replaceChildren()
 if(!accounts.length)list.textContent='Belum ada akun penyimpanan.'
 for(const account of accounts){
  const card=document.createElement('article'), title=document.createElement('strong'), detail=document.createElement('small')
  title.textContent=account.label
  const usage=account.quota_limit_bytes!=null?' · '+((account.quota_limit_bytes-account.quota_used_bytes)/1073741824).toFixed(2)+' GiB tersisa':''
  detail.textContent=({active:'Aktif',paused:'Dijeda',reauth_required:'Perlu otorisasi ulang'})[account.status]||account.status
  detail.textContent+=usage
  card.append(title,detail,makeAction('Hubungkan ulang',()=>connect(account.id)))
  if(account.status!=='reauth_required')card.append(makeAction('Sinkronkan',async()=>{
   const result=await request(base+'/'+account.id+'/sync',{})
   await refresh()
   status.textContent=result.ok?'Kuota diperbarui.':'Hubungkan ulang akun ini.'
  }))
  list.append(card)
 }
}
function submit(id,path){
 const form=el(id)
 if(!form)return
 form.onsubmit=event=>{
  event.preventDefault()
  run(form.querySelector('button'),async()=>{
   await request(path,Object.fromEntries(new FormData(form)))
   location.replace('/tenant-storage')
  })
 }
}
submit('login','/api/auth/login')
submit('twofa','/api/auth/2fa/verify')
if(el('logout'))el('logout').onclick=()=>run(el('logout'),async()=>{await request('/api/auth/logout',{});location.replace('/tenant-storage')})
if(el('connect')){
 el('connect').onclick=()=>run(el('connect'),()=>connect())
 refresh().catch(error=>status.textContent=error.message)
}
`
