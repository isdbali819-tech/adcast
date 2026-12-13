export const quotaPanel = `<section id="quota"><h2>Kuota penyimpanan tenant</h2>
<p>Kuota mencakup video Drive dan R2, termasuk ruang unggahan yang dipesan.</p>
<label for="quotaTenant">Tenant</label>
<select id="quotaTenant"></select><p id="quotaUsage"></p>
<form id="quotaForm">
<label for="quotaLimit">Kuota khusus (MiB)</label>
<input id="quotaLimit" type="number" min="0" max="52428800" step="1" required>
<div class="line"><button class="primary" type="submit">Simpan kuota</button>
<button id="quotaReset" type="button">Gunakan kuota paket</button></div>
</form><p id="quotaStatus" role="status"></p></section>`

export const quotaClient = String.raw`
const quotaSelect=el('quotaTenant'), quotaForm=el('quotaForm'), quotaLimit=el('quotaLimit')
const quotaStatus=el('quotaStatus'), quotaReset=el('quotaReset')
let quotaTenants=[]
function renderQuota(){
 const tenant=quotaTenants.find(item=>item.id===quotaSelect.value)
 quotaForm.hidden=!tenant
 if(!tenant){el('quotaUsage').textContent='Belum ada tenant.';return}
 quotaLimit.value=(tenant.override_bytes??tenant.plan_bytes)/1048576
 quotaReset.disabled=tenant.override_bytes===null
 el('quotaUsage').textContent='Terpakai '+amount(tenant.used_bytes)+' dari '+amount(tenant.limit_bytes)+
 ' · Sisa '+amount(Math.max(0,tenant.limit_bytes-tenant.used_bytes))+
 ' · '+(tenant.override_bytes===null?'Kuota paket':'Kuota khusus')+
 ' · Paket '+amount(tenant.plan_bytes)+(tenant.used_bytes>tenant.limit_bytes?' · Di atas kuota. Unggahan baru diblokir.':'')
}
async function loadQuota(){
 const selected=quotaSelect.value
 quotaTenants=await call('/api/quota')
 quotaSelect.replaceChildren(...quotaTenants.map(item=>new Option(item.name,item.id)))
 if(quotaTenants.some(item=>item.id===selected))quotaSelect.value=selected
 renderQuota()
}
async function changeQuota(limitMiB){
 const tenant=quotaSelect.value
 if(!tenant)return
 const submit=quotaForm.querySelector('[type=submit]')
 submit.disabled=true;quotaReset.disabled=true
 try{
  await call('/api/quota/'+encodeURIComponent(tenant),'PUT',{limitMiB})
  await loadQuota()
  quotaStatus.textContent=limitMiB===null?'Kuota paket dipulihkan.':'Kuota khusus disimpan.'
 }catch(error){quotaStatus.textContent=error.message}
 finally{submit.disabled=false;renderQuota()}
}
quotaSelect.onchange=()=>{quotaStatus.textContent='';renderQuota()}
quotaForm.onsubmit=event=>{event.preventDefault();if(quotaForm.reportValidity())changeQuota(quotaLimit.valueAsNumber)}
quotaReset.onclick=()=>changeQuota(null)
loadQuota().catch(error=>{quotaStatus.textContent=error.message;quotaForm.hidden=true})
`
