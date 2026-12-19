'use strict';
const assert=require('node:assert/strict');
const crypto=require('node:crypto');
const request=require('supertest');
const {PGlite}=require('@electric-sql/pglite');
const fields=require('./recruitment-fields.json');
const R=require('./recruitment');
const {initDb,createApp,passwordHash}=require('./server');

async function run() {
  const db=new PGlite();
  const pool={async query(sql,args){const r=await db.query(sql,args);return {...r,rowCount:r.affectedRows||r.rows.length};},
    async connect(){return {query:pool.query,release(){}};}};
  await initDb(pool);
  await pool.query('UPDATE brtm_install SET completed=true');
  const samplePassword=crypto.randomBytes(18).toString('hex');
  for (const role of ['owner','coach','prestasi']) {
    await pool.query('INSERT INTO brtm_users(username,nama,role,password_hash,must_change) VALUES($1,$1,$1,$2,false)',[role,await passwordHash(samplePassword)]);
  }
  const app=createApp({pool,secureCookies:false,enforceRelease:true}), api=request(app);
  const release=app.locals.release.id, path='/api/owner/recruitment';
  const call=(who,method,url)=>who[method](url).set('X-BRTM-Request','1').set('X-BRTM-Release',release);
  const users={};
  for(const role of ['owner','coach','prestasi']){
    users[role]=request.agent(app);
    await call(users[role],'post','/auth/login').send({username:role,password:samplePassword}).expect(200);
  }
  const key=crypto.randomBytes(32).toString('hex');
  process.env.BRTM_RECRUITMENT_KEY_SHA256=crypto.createHash('sha256').update(key).digest('hex');
  const post=(payload)=>api.post('/integrations/coach-recruitment').set('Authorization','Bearer '+key).send(payload);
  const headers=fields.map(f=>f.label), values=headers.map(()=>''), modified=new Date().toISOString();
  values[1]='Contoh Sama';values[3]='01/01/1998';values[6]='081234567890';
  values[20]='Contoh jawaban baris satu.\nBaris dua tetap utuh.';
  const photo='foto_123456789',cv='dokumen_12345678',cert='sertifikat_12345678',cert2='sertifikat_22222222';
  const url=id=>'https://drive.google.com/open?id='+id;
  const uploads={11:[url(photo)],18:[url(cert)],42:[url(cv)],43:[url(cert2)]};
  for(const [i,links] of Object.entries(uploads)) values[i]=links.join(', ');
  const row={row:2,time:'2026-01-01T09:00:00Z',birth:'1998-01-01',values,uploads};
  const other={...row,row:3,time:'2026-02-02T09:00:00Z',uploads:{},values:values.map((v,i)=>[11,18,42,43].includes(i)?'':i===20?'Jawaban kedua':v)};
  const internal={...row,row:4,values:values.map((v,i)=>i===1?'UJI SISTEM BRTM — BUKAN PELAMAR':v)};
  const snapshot={action:'snapshot',started:Date.now(),modified,data:{headers,rows:[row,internal]}};
  await api.post('/integrations/coach-recruitment').send(snapshot).expect(401);
  assert.equal((await call(users.owner,'get',path)).body.ready,false);
  await post(snapshot).expect(200);
  snapshot.data.rows.push(other);
  snapshot.started++;await post(snapshot).expect(200);
  const get=async()=>(await call(users.owner,'get',path).expect(200)).body;
  let list=await get();assert.equal(list.applicants.length,2);
  const [newer,older]=list.applicants;assert.notEqual(older.id,newer.id);assert.equal(newer.photo,null);
  await post(snapshot).expect(200);assert.deepEqual((await get()).applicants,list.applicants);
  const earlier={...snapshot,started:snapshot.started-1,data:{headers,rows:[]}};
  await post(earlier).expect(200);assert.equal((await get()).applicants.length,2);
  const info=(await call(users.owner,'get',path+'/'+older.id)).body;
  assert.equal(info.questions.find(q=>q.label===headers[20]).value,values[20]);
  assert.equal(info.questions.length,35);assert.deepEqual([...new Set(info.questions.map(q=>q.group))],['A','B','C','D','E']);
  assert.deepEqual(info.documents.map(d=>d.files[0].url),[photo,cert,cv,cert2].map(url));
  assert.equal((await call(users.owner,'get',path+'/'+newer.id)).body.questions.find(q=>q.label===headers[20]).value,'Jawaban kedua');
  const previewUrl='https://drive.google.com/file/d/'+photo+'/preview';
  assert.equal(older.photo,previewUrl);
  assert.equal(older.photoFile,url(photo));
  for(const entry of ['/club/','/club/index.html','/index.html','/']) {
    const doc=await api.get(entry);
    assert.match(doc.headers['content-security-policy'],/frame-src 'self' https:\/\/drive\.google\.com\/file\/d\//);
  }
  assert.doesNotMatch((await api.get('/swim/')).headers['content-security-policy'], /drive\.google\.com/);
  for(const [agent,status] of [[api,401],[users.coach,403],[users.prestasi,403]]){
    for(const target of [path,path+'/'+older.id])await call(agent,'get',target).expect(status);
    await call(agent,'post',path+'/refresh').send({}).expect(status);
  }
  await call(api,'get',path).set('Cookie','brtm_swim_session=example').expect(401);
  await call(users.owner,'post',path+'/refresh').send({}).expect(200);
  assert.equal((await post({action:'check',modified})).body.required,true);
  await post({action:'snapshot',modified,started:Date.now(),data:{headers:[],rows:[]}}).expect(422);
  await post({action:'failure'}).expect(200);list=await get();
  assert.equal(list.stale,true);assert.equal(list.applicants.length,2);
  await post({...snapshot,started:Date.now()+100}).expect(200);assert.equal((await get()).stale,false);
  assert.equal(R.age('2000-12-20','2026-12-19'),25);
  assert.equal(R.age('2000-12-20','2026-12-20'),26);
  assert.equal(R.driveFile('https://example.com/open?id='+photo),null);
  assert.equal(R.parseSnapshot({headers,rows:[row,{...row,row:5}]}).length,2);
  if(process.env.BRTM_TEST_MOBILE){
    const chromium=require('playwright').chromium;
    const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
    const browser=await chromium.launch({executablePath:process.env.BRTM_TEST_CHROMIUM || undefined,headless:true});
    try{
      const context=await browser.newContext({viewport:{width:360,height:780},isMobile:true,hasTouch:true});
      const p=await context.newPage(), origin='http://127.0.0.1:'+server.address().port;
      const login=await context.request.post(origin+'/auth/login',{headers:{'X-BRTM-Release':release,'X-BRTM-Request':'1'},data:{username:'owner',password:samplePassword}});assert.equal(login.status(),200);
      // Keep synthetic file IDs local and check that the actual browser permits the Drive preview.
      await context.route(previewUrl,route=>route.fulfill({contentType:'text/html',body:'<p>Private preview fixture</p>'}));
      await p.goto(origin+'/club/');
      await p.locator('[data-menu="rekrutmen"]').click();
      await p.getByText('2 pelamar',{exact:true}).waitFor();
      assert.equal(await p.locator('.recruitment-card').count(),2);
      const card=p.locator('.recruitment-card').last();
      await card.frameLocator('iframe').getByText('Private preview fixture').waitFor();
      assert.equal(await card.getByRole('link',{name:'Buka foto di Drive'}).getAttribute('href'),url(photo));
      await card.getByRole('button',{name:'PROFIL LENGKAP'}).click();
      const dialog=p.locator('.recruitment-detail[open]');
      await dialog.getByText('Buka WhatsApp').waitFor();
      assert.equal(await dialog.getByText('Buka WhatsApp').getAttribute('href'),'https://wa.me/6281234567890');
      assert.deepEqual(await dialog.locator('a[aria-label^="Lihat file"]').evaluateAll(nodes=>nodes.map(a=>a.href)),[photo,cert,cv,cert2].map(url));
      await dialog.getByRole('button',{name:'Tutup'}).click();
      await card.getByRole('button',{name:'PRATEST'}).click();await dialog.getByText('Pertanyaan 35').waitFor();
      assert.equal(await dialog.locator('.recruitment-answer').count(),35);
      assert.equal(await dialog.getByText('Contoh jawaban baris satu.',{exact:false}).textContent(),values[20]);
      for(const w of [320,360,412]){
        await p.setViewportSize({width:w,height:780});
        assert(await dialog.evaluate(d=>d.getBoundingClientRect().width<=innerWidth && d.scrollWidth<=d.clientWidth+1));
      }
      await dialog.getByRole('button',{name:'Tutup'}).click();
      await p.getByRole('searchbox').fill('Tidak cocok');await p.getByText('Tidak ada nama yang cocok.').waitFor();
      await p.getByRole('searchbox').fill('Contoh');assert.equal(await p.locator('.recruitment-card').count(),2);
      await p.getByRole('button',{name:'Muat ulang data'}).click(); await p.getByText('Menunggu pemeriksaan Google berikutnya.',{exact:false}).waitFor();
      await p.locator('[data-menu="dashboard"]').click();
      console.log('PASS mobile Owner UI at 320/360/412px, Drive preview frame with synthetic content, search, profiles, document links, WhatsApp, all 35 original answers and manual refresh.');
    }finally{await browser.close();await new Promise(r=>server.close(r));}
  }
  console.log('PASS recruitment sync including retries, stale snapshots, role access, original answers, independent same-name applications, private Drive URLs and document mapping.');
  await db.close();
}
run().catch(e=>{console.error(e);process.exit(1);});
