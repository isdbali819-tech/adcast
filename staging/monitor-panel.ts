export const monitorPanel = `<section id="monitor"><h2>Pemantauan penyimpanan</h2>
<p id="monitorUsage"></p><p id="monitorCost"></p><div id="monitorAlerts" role="status"></div>
<h3>Pindahkan video dari Drive ke R2</h3>
<p>Maksimal 64 MiB per video. Playlist beralih setelah isi salinan diverifikasi. Kedua file tersimpan sampai cadangan dibersihkan.</p>
<p id="copyResult" role="status"></p><div id="copyList"></div></section>`

export const monitorClient = String.raw`
const monitorApi='/api/monitor'
async function monitor(videos){
 const data=await call(monitorApi)
 const status=el('monitorAlerts')
 const count=(provider)=>data.usage.filter(x=>Boolean(x.r2)===provider).reduce((n,x)=>n+x.bytes,0)
 const r2=count(true)+data.backupBytes
 el('monitorUsage').textContent='R2 '+amount(r2)+' / '+amount(data.r2Limit)+' · Drive AdCast '+amount(count(false))+' · Cadangan R2 '+amount(data.backupBytes)
 const cost=r2/1e9*0.0185
 el('monitorCost').textContent='Perkiraan penyimpanan R2 US$'+cost.toFixed(4)+'/bulan pada US$0,0185/GB-bulan. Estimasi kotor bila kapasitas ini tetap selama sebulan. Di luar kuota gratis, operasi, dan tagihan Drive.'
 const warnings=[]
 if(r2>=data.r2Limit*.8)warnings.push('R2 mencapai 80% batas staging.')
 data.drives.forEach(a=>{
  if(a.status!=='active')warnings.push(a.label+' · '+a.status)
  if(a.quota_limit_bytes&&a.quota_used_bytes/a.quota_limit_bytes>=.8)warnings.push(a.label+' · kapasitas terpakai 80% atau lebih.')
  if(!a.quota_checked_at||Date.now()-a.quota_checked_at>86400000)warnings.push(a.label+' · kuota perlu disinkronkan.')
 })
 status.textContent=warnings.join(' ')||'Tidak ada peringatan.'
 const box=el('copyList');box.textContent=''
 for(const v of videos){
  const copy=data.copies.find(x=>x.video===v.id)
  if(!copy&&(v.provider!=='Drive'||v.size>data.maxCopy||v.status!=='ready'))continue
  const rowBox=row('copyList',v.name,copy?.state==='copying'?'Menyalin atau menunggu pembersihan':v.provider+' · '+amount(v.size))
  if(!copy)action(rowBox,'Salin dan pindah ke R2',async()=>{
   if(!confirm('Salin video ini ke R2 dan simpan file Drive sebagai cadangan?'))return
   el('copyResult').textContent='Menyalin dan memeriksa video…'
   try{await call(monitorApi+'/'+v.id+'/copy','POST',{});el('copyResult').textContent='Video ditayangkan dari R2. Cadangan Drive tersedia.'}
   catch(e){el('copyResult').textContent=e.message}
   finally{await list()}
  })
  else {
   if(copy.state!=='copying')action(rowBox,copy.state==='r2'?'Kembali ke Drive':'Gunakan R2',async()=>{
    await call(monitorApi+'/'+v.id+'/switch','POST',{});await list()
   })
   action(rowBox,copy.state==='r2'?'Pindahkan cadangan Drive ke Sampah':'Bersihkan salinan R2',async()=>{
    if(!confirm('Lanjutkan pembersihan salinan? Sumber video yang aktif akan tetap tersedia.'))return
    await call(monitorApi+'/'+v.id+'/backup','DELETE');await list()
   },'danger')
  }
 }
 if(!box.children.length)box.textContent='Belum ada video Drive yang memenuhi batas pemindahan.'
}
`
