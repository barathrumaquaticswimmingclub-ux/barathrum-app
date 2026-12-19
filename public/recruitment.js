'use strict';
(() => {
  const endpoint='/api/owner/recruitment';
  const groupNames={A:'Kompetensi renang',B:'Kepribadian dan motivasi',C:'Kemampuan teknologi',D:'Komitmen dan ketersediaan',E:'Pernyataan pelamar'};
  title.rekrutmen='REKRUTMEN PELATIH';
  descriptions.rekrutmen='Swimming Coach Recruitment';
  icons.rekrutmen='▤';
  let data=null, error='', timer=null, session=0, fetching=false, detailVersion=0;
  const active=()=>isOwner() && S.section==='rekrutmen';
  const dialog=document.createElement('dialog');
  dialog.className='recruitment-detail';
  dialog.setAttribute('aria-labelledby','recruitmentDetailTitle');
  document.body.append(dialog);
  dialog.onclose=()=>{detailVersion++;dialog.replaceChildren();};
  const timeFormat=new Intl.DateTimeFormat('id-ID',{dateStyle:'medium',timeStyle:'medium',timeZone:'Asia/Jakarta'});

  function clear() {
    session++; detailVersion++; clearTimeout(timer);timer=null;
    data=null;error='';fetching=false;
    if (dialog.open) dialog.close();
    dialog.replaceChildren();
  }
  const login=showLogin;
  showLogin=function(){clear();login();};
  const change=navigate;
  navigate=function(kind){if (S.section==='rekrutmen' && kind!=='rekrutmen') clear();change(kind);};

  function draw() {
    if (!active()) return;
    const search=$('search');
    const query=search.value.trim().toLocaleLowerCase('id');
    const applicants=data?.applicants || [], matches=applicants.filter(a=>a.name.toLocaleLowerCase('id').includes(query));
    let message=error;
    if (!message && data) {
      if (!data.ready) message='Menunggu sinkronisasi pertama dari Google.';
      else if (data.stale) message='Sinkronisasi Google tertunda. Daftar terakhir yang berhasil dimuat tetap ditampilkan.';
      else if (data.pending) message='Menunggu pemeriksaan Google berikutnya. Halaman ini akan diperbarui otomatis.';
    }
    $('sectionSummary').innerHTML='<div id="recruitmentSummary"><strong>'+(data?.ready?applicants.length+' pelamar':'Jumlah belum tersedia')+'</strong>'+
      '<span>Sinkronisasi terakhir · '+(data?.syncedAt?esc(timeFormat.format(new Date(data.syncedAt)))+' WIB':'Belum tersedia')+'</span></div>'+
      (message?'<p class="recruitment-status" role="status">'+esc(message)+'</p>':'');
    const root=$('records');
    root.className='recruitment-grid';
    if (!matches.length) {
      root.textContent=data?.ready?(query?'Tidak ada nama yang cocok.':'Belum ada pelamar.'):(data||error?'':'Memuat daftar pelamar…');
      return;
    }
    root.innerHTML=matches.map(a=>`<article class="recruitment-card"><div class="recruitment-portrait">
      ${a.photo?`<img src="${esc(a.photo)}" alt="Foto ${esc(a.name)}" loading="lazy">`:''}
      <span ${a.photo?'hidden':''}>${a.photo?'Pratinjau foto belum tersedia':'Tidak ada foto'}</span></div>
      <h2>${esc(a.name)}</h2><div class="recruitment-buttons">
      <button type="button" data-detail="profile" data-applicant="${esc(a.id)}">PROFIL LENGKAP</button>
      <button type="button" data-detail="pratest" data-applicant="${esc(a.id)}">PRATEST</button></div></article>`).join('');
    root.querySelectorAll('.recruitment-portrait img').forEach(img=>{
      const fallback=()=>{img.hidden=true;img.nextElementSibling.hidden=false;};
      img.onerror=fallback;if (img.complete && !img.naturalWidth) fallback();
    });
  }
  async function update(manual=false) {
    if (!active() || fetching) return;
    const run=session;fetching=true;clearTimeout(timer);
    try {
      const result=await request(endpoint+(manual?'/refresh':''),manual?{method:'POST',body:'{}'}:{});
      if (run!==session || !active()) return;
      data=result;error='';
    } catch(e) {
      if (run!==session || !active()) return;
      error=data?.ready?'Koneksi gagal. Daftar terakhir tetap ditampilkan.':e.message;
    } finally {
      if (run===session && active()) {
        fetching=false;draw();
        timer=setTimeout(()=>{timer=null;if (!document.hidden) update();},data?.pending && !data.stale ? 5000 : 20000);
      }
    }
  }
  document.addEventListener('visibilitychange',()=>{if (!document.hidden && active()) update();});
  const list=renderList;
  renderList=function(){
    if (!active()) return list();
    $('addButton').classList.add('hidden');
    draw();
    if (!timer && !fetching) update();
  };
  const originalPlaceholder=$('search').placeholder, filters=configureFilter;
  configureFilter=function(){
    if ($('search').placeholder==='Cari nama pelamar…') {
      $('search').placeholder=originalPlaceholder;$('search').setAttribute('aria-label','Cari data');
    }
    filters();
    if (active()) {
      $('search').placeholder='Cari nama pelamar…';$('search').setAttribute('aria-label','Cari nama pelamar');
    }
  };
  const refresh=$('refreshButton').onclick;
  $('refreshButton').onclick=function(e){return active()?update(true):refresh.call(this,e);};

  function whatsapp(value) {
    const raw=String(value).trim();
    if (!/^\+?[\d\s()-]+$/.test(raw)) return '';
    const digits=raw.replace(/\D/g,'').replace(/^00/,'').replace(/^0/,'62');
    return /^[1-9]\d{7,14}$/.test(digits)?'https://wa.me/'+digits:'';
  }
  function profile(a) {
    const facts=a.profile.map(f=>{
      const phone=f.field==='phone'?whatsapp(f.value):'';
      return '<dt>'+esc(f.label)+'</dt><dd>'+esc(f.value||'Tidak diisi')+
        (phone?' <a class="recruitment-link" target="_blank" rel="noopener noreferrer" href="'+esc(phone)+'">Buka WhatsApp</a>':'')+'</dd>'+
        (f.field==='birth'?'<dt>Usia saat ini</dt><dd>'+(a.age==null?'Belum tersedia':esc(a.age)+' tahun')+'</dd>':'');
    }).join('');
    const files=a.documents.map(g=>'<dt>'+esc(g.label)+'</dt><dd>'+
      (g.files.length?g.files.map((f,i)=>'<a class="recruitment-link" href="'+esc(f.url)+'" target="_blank" rel="noopener noreferrer" aria-label="Lihat file '+esc(g.label)+' '+(i+1)+'">LIHAT FILE'+(g.files.length>1?' '+(i+1):'')+'</a>').join(' '):'Tidak ada file')+'</dd>').join('');
    return '<dl>'+facts+'</dl><h3>Dokumen pendukung</h3><dl>'+files+'</dl>';
  }
  function pratest(a) {
    let number=0;
    return Object.entries(groupNames).map(([key,label])=>'<section><h3>'+key+'. '+label+'</h3>'+
      a.questions.filter(q=>q.group===key).map(q=>'<div class="recruitment-answer"><strong>Pertanyaan '+String(++number).padStart(2,'0')+'</strong><p>'+
        esc(q.label)+'</p><strong>Jawaban pelamar:</strong><p>'+esc(q.value||'Tidak diisi')+'</p></div>').join('')+'</section>').join('');
  }
  $('records').addEventListener('click',async e=>{
    const b=e.target.closest('[data-applicant]');
    if (!b || !active()) return;
    const run=++detailVersion, name=data?.applicants.find(a=>a.id===b.dataset.applicant)?.name;
    if (!name) return;
    const mode=b.dataset.detail==='profile'?'Profil Lengkap':'Pratest';
    dialog.innerHTML='<div class="dialog-head"><div><small>'+mode+'</small><h2 id="recruitmentDetailTitle">'+esc(name)+'</h2></div><button type="button" aria-label="Tutup">×</button></div><div class="recruitment-body" aria-live="polite">Memuat…</div>';
    dialog.querySelector('button').onclick=()=>dialog.close();
    dialog.showModal();
    try {
      const a=await request(endpoint+'/'+encodeURIComponent(b.dataset.applicant));
      if (run===detailVersion && active() && dialog.open) dialog.lastElementChild.innerHTML=mode==='Pratest'?pratest(a):profile(a);
    } catch(e) {
      if (run===detailVersion && dialog.open) dialog.lastElementChild.textContent=e.message;
    }
  });
})();
