import { quotaPanel, quotaClient } from './quota-panel'
import { monitorPanel, monitorClient } from './monitor-panel'
import { controls, manage } from './controls'
import type { Ctx } from '../src/worker/env'
import { loadSession } from '../src/worker/session'
import { newToken } from '../src/worker/lib/crypto'
import { canManageDrive } from '../src/worker/lib/drive'

const messages = new Map(
  Object.entries({
    ok: 'Google Drive berhasil terhubung.',
    failed: 'Koneksi gagal. Coba lagi.',
    denied: 'Gunakan akun Google admin AdCast.',
    cookie: 'Izinkan cookie dan gunakan satu browser.',
    expired: 'Sesi kedaluwarsa.',
    state: 'Sesi tidak cocok. Gunakan satu tab.',
    cancelled: 'Login dibatalkan.',
    invalid_client: 'Periksa kredensial Google.',
    invalid_grant: 'Kode login ditolak. Coba lagi.',
    token: 'Pertukaran kode Google gagal.',
    profile: 'Profil Google tidak tersedia.',
    operator: 'Akun operator tidak tersedia.',
    session: 'Gagal membuat sesi.',
    redirect_uri_mismatch: 'Alamat callback tidak cocok.',
    mismatch: 'Pilih akun Drive yang sesuai.',
  }),
)
export async function panel(c: Ctx) {
  const auth = await loadSession(c),
    nonce = newToken()
  const operator = auth && !auth.pending2fa && canManageDrive(c.env, auth, new URL(c.req.url).origin)
  const signed = operator || (auth?.isOwner && !auth.pending2fa)
  c.header('Referrer-Policy', 'same-origin')
  c.header(
    'Content-Security-Policy',
    `default-src 'none'; frame-ancestors 'none'; base-uri 'none'; connect-src 'self'; media-src 'self'; style-src 'nonce-${nonce}'; script-src 'nonce-${nonce}'`,
  )
  return c.html(`<!doctype html><html lang=id><meta charset=utf-8><meta name=viewport content="width=device-width,initial-scale=1"><title>AdCast · Video</title>
<style nonce="${nonce}">
*{box-sizing:border-box}body{background:#f0f5f4;color:#132e34;font:16px/1.48 system-ui;margin:0}main{max-width:900px;margin:auto;padding:5vw 18px}header,article,.line{display:flex;align-items:center;gap:12px;flex-wrap:wrap}header{justify-content:space-between}b{letter-spacing:.14em;color:#00695f;font-size:13px}section{background:white;border-radius:20px;padding:clamp(16px,4vw,32px);margin:18px 0;border:1px solid #d8e7e3}h1,h2{margin:0 0 12px;line-height:1.2}h2{font-size:21px}button,select,input{font:inherit;max-width:100%;border-radius:10px;padding:12px;border:1px solid #bed7d1;color:#005b54;background:white}button{cursor:pointer;font-weight:600}button.primary{background:#00665c;color:white;border-color:#00665c}button:disabled{opacity:.45}small,p{color:#425e62}small{display:block;margin:6px 0}article{border-top:1px solid #dfebe8;padding:14px 0}article div{flex:1;min-width:145px;overflow-wrap:anywhere}progress,video{width:100%;accent-color:#007267}video{max-height:54vh;background:#10272a;border-radius:12px}@media(max-width:520px){.line>*{width:100%}}.danger{color:#a63327}#msg{font-weight:600;overflow-wrap:anywhere}input{width:100%;padding:18px;border-style:dashed;margin-bottom:12px}
#studio input,#studio select{margin:6px 0;min-width:0}#studio hr{border:none;border-top:1px solid #dfebe8;margin:22px 0}#studio a{color:#00665c}#studio small{overflow-wrap:anywhere}#studio p[role]{color:#00665c;font-weight:600}</style><main><header><b>ADCAST &nbsp; / &nbsp; STAGING</b>${signed ? '<div class="line"><a href="/tenant-storage">Portal Drive tenant</a><button id="logout">Keluar</button></div>' : ''}</header>
<p role=status id=msg>${messages.get(c.req.query('login') || c.req.query('drive') || '') || ''}</p>
${
  signed
    ? `<section><h1>Unggah video</h1><p>MP4 atau WebM hingga 500 MiB per video. R2 staging dibatasi 1 GiB secara keseluruhan.</p>
<input id=file type=file accept="video/mp4,video/webm" aria-label="Pilih video"><div class=line><select id=mode aria-label="Penyimpanan"><option value=auto>Otomatis · Drive lalu R2</option><option value=drive>Google Drive</option><option value=r2>Cloudflare R2</option></select><button id=start class=primary>Unggah</button><button hidden id=pause>Jeda</button></div>
<progress hidden id=bar max=100></progress><small id=state role=status>Unggahan terputus bisa dilanjutkan dengan memilih file yang sama dalam 24 jam.</small></section>
<section><h2>Video uji</h2><video id=player controls playsinline hidden></video><div id=videos></div></section>
${controls}${operator ? quotaPanel + monitorPanel : ''}<section><h2>Penyimpanan</h2><div id=accounts></div><button id=connect>Hubungkan Google Drive</button></section>`
    : '<section><h1>Google Drive</h1><p>Masuk dengan akun Google admin AdCast untuk mengelola video dan penyimpanan.</p><form action="/operator" method=post><button class=primary>Masuk dengan Google</button></form><p><a href="/tenant-storage">Portal Drive admin tenant</a></p></section>'
}
</main>${signed ? '<script nonce="' + nonce + '">' + client + '\n' + manage + (operator ? '\n' + monitorClient + '\n' + quotaClient : '') + '</script>' : ''}</html>`)
}

const client = String.raw`
const el=id=>document.getElementById(id), api='/api/videos', part=8388608
const msg=el('msg'), state=el('state'), player=el('player'), bar=el('bar')
let busy=false,paused=false
async function call(url, method='GET', data,offset){
 const opts={method,headers:{}}
 if(data instanceof Blob){opts.body=data;opts.headers['X-Offset']=String(offset)}
 else if(data){opts.body=JSON.stringify(data);opts.headers['Content-Type']='application/json'}
 const r=await fetch(url,opts), j=await r.json().catch(()=>({}))
 if(!r.ok)throw Error(j.error||'Permintaan gagal. Periksa koneksi dan sesi.')
 return j
}
function action(box,label,fn,cls=''){
 const b=document.createElement('button');b.textContent=label;b.className=cls
 b.onclick=async()=>{if(busy)return;b.disabled=true;try{await fn()}catch(e){msg.textContent=e.message}finally{b.disabled=false}}
 box.append(b)
}
function row(id,title,sub){
 const box=document.createElement('article'),text=document.createElement('div'),small=document.createElement('small')
 text.textContent=title;small.textContent=sub;text.append(small);box.append(text);el(id).append(box);return box
}
function amount(b){return (b/1048576).toLocaleString('id-ID',{maximumFractionDigits:2})+' MiB'}
async function list(){
 const videos=await call(api)
 libraryChanged(videos)
 if(el('monitor'))await monitor(videos).catch(e=>el('monitorAlerts').textContent=e.message)
 el('videos').textContent=videos.length?'':'Belum ada video.'
 for(const v of videos){
 const path=api+'/'+v.id, ready=v.status==='ready'
 const box=row('videos',v.name,v.provider+' · '+amount(v.size)+' · '+(ready?'Siap':v.status==='deleting'?'Menunggu penghapusan':Math.floor(100*v.offset/v.size)+'%'))
 if(ready)action(box,'Putar',()=>{player.hidden=false;player.src=path+'/play';player.scrollIntoView({block:'center'});return player.play()},'primary')
 else if(v.status==='pending')action(box,'Lanjutkan',()=>upload(v))
 if(ready)action(box,'+ Playlist',()=>{addVideo(v.id);el('studio').scrollIntoView()})
 action(box,'Hapus',async()=>{if(!confirm('Hapus video uji ini dari '+v.provider+'?'))return
 if(player.src.endsWith(path+'/play')){player.pause();player.removeAttribute('src');player.load();player.hidden=true}
 await call(path,'DELETE');await list()},'danger')
 }
}
async function accounts(){
 const rows=await call('/api/storage')
 el('accounts').textContent=rows.length?'':'Belum ada akun terhubung.'
 for(const a of rows){
 const box=row('accounts',a.label,a.status+(a.quota_limit_bytes!=null?' · '+((a.quota_limit_bytes-a.quota_used_bytes)/1073741824).toFixed(2)+' GiB tersisa saat sinkronisasi terakhir':''))
 action(box,'Sinkronkan',async()=>{const r=await call('/api/storage/'+a.id+'/sync','POST',{});await accounts();await list();if(!r.ok)msg.textContent='Hubungkan ulang akun Drive.'})
 }
}
async function fingerprint(file){
 const hashes=[]
 for(let i=0;i<file.size;i+=part){
 const hash=await crypto.subtle.digest('SHA-256',await file.slice(i,i+part).arrayBuffer())
 hashes.push(...new Uint8Array(hash))
 }
 return Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new Uint8Array(hashes))),x=>x.toString(16).padStart(2,'0')).join('')
}
async function upload(prior){
 if(busy)return
 const file=el('file').files[0]
 if(!file||file.size>524288000||!['video/mp4','video/webm'].includes(file.type)){state.textContent='Pilih MP4 atau WebM hingga 500 MiB.';return}
 busy=true;paused=false;el('start').disabled=true;el('pause').hidden=false;bar.hidden=false;bar.value=0
 try{
 state.textContent='Memeriksa file…'
 const key=await fingerprint(file)
 if(prior&&prior.fingerprint!==key)throw Error('Pilih kembali file yang sama untuk melanjutkan.')
 const v=prior||await call(api,'POST',{name:file.name,mime:file.type,size:file.size,fingerprint:key,mode:el('mode').value})
 const path=api+'/'+v.id
 let offset=prior?(await call(path+'/resume','POST',{})).offset:0
 while(offset<file.size&&!paused){
 state.textContent=v.provider+' · '+amount(offset)+' dari '+amount(file.size)
 let r
 try{
 r=await call(path,'PUT',file.slice(offset,offset+part,file.type),offset)
 }catch(err){
 if(!navigator.onLine)throw Error('Koneksi terputus. Pilih Lanjutkan setelah tersambung.')
 const saved=await call(path+'/resume','POST',{}).catch(()=>null)
 if(!saved||saved.offset<=offset)throw err
 r=saved
 }
 if(r.offset<=offset)throw Error('Transfer terhenti. Pilih Lanjutkan.')
 offset=r.offset;bar.value=100*offset/file.size
 }
 state.textContent=offset===file.size?'Tersimpan di '+v.provider+'. Pilih Putar untuk memeriksa video.':'Dijeda. Pilih Lanjutkan di daftar video.'
 }catch(e){state.textContent=e.message}
 finally{busy=false;el('start').disabled=false;el('pause').hidden=true;bar.hidden=true;await list().catch(e=>msg.textContent=e.message)}
}
el('pause').onclick=()=>{paused=true}
el('start').onclick=()=>upload(null)
el('logout').onclick=async()=>{if(busy)return;try{await call('/api/auth/logout','POST',{});location.replace('/')}catch(e){msg.textContent=e.message}}
el('connect').onclick=async()=>{if(busy)return;try{const r=await call('/api/storage/connect','POST',{});if(new URL(r.url).origin==='https://accounts.google.com')location.assign(r.url)}catch(e){msg.textContent=e.message}}
Promise.all([list(),accounts()]).catch(e=>msg.textContent=e.message)
call(api+'/cleanup','POST',{}).then(list).catch(()=>{})
`
