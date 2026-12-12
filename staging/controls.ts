export const controls = `<section id=studio>
<h2>Playlist &amp; TV</h2>
<p>Susun urutan video, simpan playlist, lalu pasangkan layar TV.</p>
<select id=lists aria-label="Edit playlist"></select>
<input id=titleList maxlength=64 placeholder="Nama playlist" aria-label="Nama playlist">
<div class=line><select id=choose aria-label="Video siap"></select><button id=add>Tambah video</button></div>
<div id=queue></div><div class=line><button id=save class=primary>Simpan playlist</button><button id=remove class=danger>Hapus playlist</button></div>
<p id=result role=status></p>
<hr><h3>Pasangkan TV</h3>
<p>Buka <a href="/tv" target="_blank" rel="noopener">AdCast TV</a> di browser TV. Masukkan kode dari layar yang kamu kenal.</p>
<small id=tvlink></small>
<input id=screenName placeholder="Nama TV" maxlength=64 aria-label="Nama TV">
<input id=pairCode placeholder="Kode TV · 8 karakter" autocomplete=off maxlength=12 aria-label="Kode TV">
<div class=line><select id=target aria-label="Playlist untuk TV"></select><button id=pair class=primary>Pasangkan</button></div>
<p id=pairResult role=status></p><div id=screens></div>
</section>`
export const manage = String.raw`
const desk = '/api/studio'
let library = [],
  lists = [],
  queue = []
el('tvlink').textContent = location.origin + '/tv'
function options(node, rows, first) {
  const was = node.value
  node.replaceChildren(new Option(first, ''))
  for (const item of rows) node.add(new Option(item.name, item.id))
  if (rows.some((x) => x.id === was)) node.value = was
}
function libraryChanged(videos) {
  library = videos.filter((v) => v.status === 'ready')
  options(el('choose'), library, 'Pilih video')
  renderQueue()
}
function renderQueue() {
  el('queue').textContent = ''
  queue.forEach((id, i) => {
    const v = library.find((v) => v.id === id)
    const box = row(
      'queue',
      i + 1 + '. ' + (v ? v.name : 'Video sudah dihapus'),
      v ? v.provider : 'Keluarkan dari playlist',
    )
    if (i > 0)
      action(box, 'Naik', () => {
        queue.splice(i - 1, 0, queue.splice(i, 1)[0])
        renderQueue()
      })
    if (i + 1 < queue.length)
      action(box, 'Turun', () => {
        queue.splice(i + 1, 0, queue.splice(i, 1)[0])
        renderQueue()
      })
    action(box, 'Keluarkan', () => {
      queue.splice(i, 1)
      renderQueue()
    })
  })
  el('remove').hidden = !el('lists').value
  el('save').disabled = !queue.length
}
function edit() {
  const v = lists.find((x) => x.id === el('lists').value)
  el('titleList').value = v ? v.name : ''
  queue = v ? v.items.slice() : []
  renderQueue()
}
function handle(id, fn) {
  const b = el(id)
  const area = el(id === 'pair' ? 'pairResult' : 'result')
  b.onclick = async () => {
    if (busy) return
    area.textContent = ''
    b.disabled = true
    try {
      await fn()
    } catch (e) {
      area.textContent = e.message
    } finally {
      b.disabled = false
      renderQueue()
    }
  }
}
function addVideo(id) {
  if (!id) return
  if (queue.length >= 100) throw Error('Maksimal 100 video.')
  queue.push(id)
  renderQueue()
}
el('lists').onchange = edit
handle('add', () => addVideo(el('choose').value))
handle('save', async () => {
  const name = el('titleList').value.trim()
  if (!name) throw Error('Isi nama playlist.')
  const saved = await call(desk + '/lists', 'POST', {
    id: el('lists').value || undefined,
    name,
    items: queue,
  })
  await studio(saved.id)
  el('result').textContent = 'Playlist tersimpan. TV yang memakai playlist ini akan diperbarui.'
})
handle('remove', async () => {
  if (!confirm('Hapus playlist dan hentikan tayangan di TV terkait?')) return
  await call(desk + '/lists/' + el('lists').value, 'DELETE')
  await studio('')
})
handle('pair', async () => {
  const name = el('screenName').value.trim(),
    code = el('pairCode').value.replace(/\s/g, '').toUpperCase(),
    playlist = el('target').value
  if (!name || code.length !== 8 || !playlist)
    throw Error('Isi nama TV, 8 karakter kode, dan playlist.')
  await call(desk + '/pair', 'POST', { name, code, playlist })
  el('screenName').value = ''
  el('pairCode').value = ''
  el('pairResult').textContent = 'TV terhubung. Tayangan akan dimulai otomatis.'
  await studio()
})
async function studio(selected) {
  const data = await call(desk)
  lists = data.lists
  options(el('lists'), lists, '+ Playlist baru')
  options(el('target'), lists, 'Pilih playlist')
  if (selected !== undefined) {
    el('lists').value = selected
    el('target').value = selected
    edit()
  }
  el('screens').textContent = ''
  for (const s of data.screens) {
    const box = row(
      'screens',
      s.name,
      s.seen ? 'Terakhir aktif ' + new Date(s.seen).toLocaleString('id-ID') : 'Menunggu TV',
    )
    box.querySelector('small').id = 'seen-' + s.id
    const select = document.createElement('select')
    options(select, lists, 'Hentikan tayangan')
    select.value = s.playlist || ''
    box.append(select)
    action(box, 'Terapkan', async () => {
      await call(desk + '/screens/' + s.id, 'POST', { playlist: select.value || null })
      el('pairResult').textContent = 'Perubahan dikirim. Tunggu hingga 20 detik.'
    })
    action(
      box,
      'Putuskan',
      async () => {
        if (confirm('Putuskan akses TV ini?')) {
          await call(desk + '/screens/' + s.id, 'DELETE')
          await studio()
        }
      },
      'danger',
    )
  }
}
studio('').catch((e) => (el('result').textContent = e.message))
setInterval(async () => {
  if (document.hidden || !el('screens').children.length) return
  try {
    const { screens } = await call(desk)
    for (const s of screens) {
      const status = document.getElementById('seen-' + s.id)
      if (status && s.seen)
        status.textContent =
          (Date.now() - s.seen < 90000 ? 'Online · ' : 'Terakhir aktif ') +
          new Date(s.seen).toLocaleTimeString('id-ID')
    }
  } catch {}
}, 30000)
`
