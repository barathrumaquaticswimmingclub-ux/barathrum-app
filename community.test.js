'use strict';
const assert=require('node:assert/strict'),{PGlite}=require('@electric-sql/pglite'),request=require('supertest');
const {initDb,createApp,passwordHash}=require('./server'),B=require('./business'),C=require('./community'),N=require('./notifications');
async function main(){
 const db=new PGlite(),pool={async query(q,p){const r=await db.query(q,p);return {...r,rowCount:r.affectedRows||r.rows.length};},async connect(){return {query:pool.query,release(){}};}};await initDb(pool);
 for(const [name,role] of [['owner','owner'],['coach','coach'],['other','coach'],['juara','prestasi']])await pool.query('INSERT INTO brtm_users(username,nama,role,password_hash,must_change) VALUES($1,$1,$2,$3,FALSE)',[name,role,await passwordHash('test-password')]);
 const app=createApp({pool,secureCookies:false}),owner=request.agent(app),coach=request.agent(app),other=request.agent(app),parent=request.agent(app),parent2=request.agent(app);
 async function send(a,m,url,data,status=200){const r=await a[m](url).set('X-BRTM-Request','1').send(data);assert.equal(r.status,status,JSON.stringify(r.body));return r.body;}
 for(const [a,u] of [[owner,'owner'],[coach,'coach'],[other,'other']])await send(a,'post','/auth/login',{username:u,password:'test-password'});
 const create=async(n,k='Prestasi Class',status='Aktif')=>(await send(owner,'post','/api/atlet',{nama:n,kelompok:k,status},201)).data;
 const a=await create('Atlet Satu'),b=await create('Atlet Dua'),c=await create('Pemula','Private Class');await create('Cuti','Prestasi Class','Nonaktif');
 await send(owner,'post','/api/orangtua/siapkan',{});await send(parent,'post','/swim/api/login',{username:'Atlet Satu',password:'brtm'});await send(parent2,'post','/swim/api/login',{username:'Atlet Dua',password:'brtm'});
 let dash=await send(parent,'get','/swim/api/dashboard');const mid=dash.profil.memberId;assert.equal(mid,C.memberId(1,B.today()+'T12:00:00+07:00'));assert.match(mid,/^BRTM\d{13}$/);
 await send(owner,'put','/api/atlet/'+a.id,{...a,memberId:'FAKE',nama:'Atlet Satu Baru'});assert.equal((await send(parent,'get','/swim/api/dashboard')).profil.memberId,mid);
 await send(owner,'put','/api/atlet/'+a.id,{...a,status:'Nonaktif'});await send(owner,'put','/api/atlet/'+a.id,{...a,status:'Aktif'});assert.equal((await send(parent,'get','/swim/api/dashboard')).profil.memberId,mid);
 let report=await send(owner,'get','/api/community/members');assert.equal(report.total,4);assert.equal(report.active,3);assert.equal(report.newInYear,4);assert.equal(report.trainedInYear,0);
 await send(coach,'get','/api/community/members',undefined,403);await send(owner,'get','/api/community/members?year=bad',undefined,400);
 await C.initDb(pool);assert.equal((await send(owner,'get','/api/community/members')).total,4);
 const ann={requestId:'announcement-test-001',className:'Prestasi Class',trainingDate:B.today(),title:'Latihan Prestasi libur',body:'Latihan hari ini libur karena kolam ditutup.'};
 await send(coach,'post','/api/community/announcements',ann,403);const out=await send(owner,'post','/api/community/announcements',ann,201);assert.equal(out.recipient_count,2);
 assert.equal((await send(owner,'post','/api/community/announcements',ann,201)).duplicate,true);
 await send(owner,'post','/api/community/announcements',{...ann,body:'berbeda'},409);
 for(const p of [parent,parent2]){const list=await send(p,'get','/swim/api/notifications');assert.equal(list.length,1);assert.equal(list[0].title,ann.title);}
 assert.equal((await pool.query('SELECT * FROM brtm_notifications WHERE athlete_id=$1',[c.id])).rows.length,0);
 await send(parent,'post','/swim/api/push/subscribe',{subscription:{endpoint:'https://fcm.googleapis.com/fcm/send/parent',keys:{auth:'a'.repeat(22),p256dh:'a'.repeat(87)}}});
 const nextAnn={...ann,requestId:'announcement-test-002'};await send(owner,'post','/api/community/announcements',nextAnn,201);let sent=0;
 await N.deliver(pool,async(s,payload)=>{sent++;assert.match(JSON.parse(payload).body,/Latihan Prestasi libur/);});assert.equal(sent,1);
 const coaches=await send(parent,'get','/swim/api/feedback/coaches');assert.equal(coaches.length,3);assert(!JSON.stringify(coaches).includes('password'));
 const feedback={requestId:'parent-feedback-test-001',coachId:'2',body:'Mohon lebih jelas ketika memberi instruksi.',athleteId:b.id};
 await send(parent,'post','/swim/api/feedback',{...feedback,coachId:'1'},400);
 const f=await send(parent,'post','/swim/api/feedback',feedback,201);assert.equal((await send(parent,'post','/swim/api/feedback',feedback,201)).id,f.id);
 await send(parent,'post','/swim/api/feedback',{...feedback,body:'berubah'},409);
 assert.equal((await send(parent2,'get','/swim/api/feedback')).length,0);
 const ownFeedback=await send(parent,'get','/swim/api/feedback');assert.equal(ownFeedback[0].athlete_id,Number(a.id));
 assert.equal((await send(coach,'get','/api/community/feedback')).length,1);assert.equal((await send(other,'get','/api/community/feedback')).length,0);assert.equal((await send(owner,'get','/api/community/feedback')).length,1);
 const ns=await send(coach,'get','/api/community/notifications');assert.equal(ns.length,1);assert.equal((await send(owner,'get','/api/community/notifications')).length,1);assert.equal((await send(other,'get','/api/community/notifications')).length,0);
 await send(other,'post','/api/community/notifications/'+ns[0].id+'/read',{});assert.equal((await send(coach,'get','/api/community/notifications'))[0].read_at,null);
 await send(coach,'post','/api/community/notifications/'+ns[0].id+'/read',{});assert((await send(coach,'get','/api/community/notifications'))[0].read_at);
 await send(other,'post','/api/community/feedback/'+f.id+'/reply',{body:'Tidak boleh'},404);
 await send(coach,'post','/api/community/feedback/'+f.id+'/reply',{body:'Terima kasih, akan kami perbaiki.',status:'Ditanggapi'});
 assert.equal((await send(parent,'get','/swim/api/feedback'))[0].replies[0].body,'Terima kasih, akan kami perbaiki.');
 await send(owner,'post','/api/community/feedback/'+f.id+'/reply',{body:'Owner sudah meninjau tindak lanjut.',status:'Selesai'});
 assert.equal((await send(parent,'get','/swim/api/feedback'))[0].status,'Selesai');
 await send(coach,'post','/api/community/push/subscribe',{subscription:{endpoint:'https://localhost/private',keys:{auth:'a'.repeat(22),p256dh:'a'.repeat(87)}}},400);
 const sub={endpoint:'https://fcm.googleapis.com/fcm/send/staff',keys:{auth:'a'.repeat(22),p256dh:'a'.repeat(87)}};
 await send(coach,'post','/api/community/push/subscribe',{subscription:sub});await send(parent,'post','/swim/api/feedback',{...feedback,requestId:'parent-feedback-test-002'},201);
 let staffSent=0;await C.deliver(pool,async(s,payload)=>{staffSent++;assert(!payload.includes(feedback.body));assert.equal(JSON.parse(payload).url,'/club/');});await C.deliver(pool,async()=>staffSent++);assert.equal(staffSent,1);
 // Account switching on a shared device must not deliver the old user's pending jobs.
 await send(parent,'post','/swim/api/feedback',{...feedback,requestId:'parent-feedback-test-003'},201);await send(other,'post','/api/community/push/subscribe',{subscription:sub});await C.deliver(pool,async()=>staffSent++);assert.equal(staffSent,1);
 await send(coach,'delete','/api/atlet/'+a.id,{},403);
 await send(owner,'post','/api/tester/reset',{},409);
 const legacy=(await pool.query("INSERT INTO data_klub(jenis,data,dibuat_pada) VALUES('atlet',$1,'2025-06-01') RETURNING id",[JSON.stringify({nama:'Atlet Lama',status:'Nonaktif',kelompok:'Private Class'})])).rows[0];
 await C.initDb(pool);const history=await send(owner,'get','/api/community/members?year=2025');assert.equal(history.throughYear,1);assert.equal(history.newInYear,1);assert.equal(history.members.find(m=>m.athlete_id===legacy.id).member_id,C.memberId(history.members.find(m=>m.athlete_id===legacy.id).member_number,'2025-06-01T00:00:00Z'));
 await pool.query("INSERT INTO data_klub(jenis,data) VALUES('absensi',$1),('absensi',$1)",[JSON.stringify({atletId:a.id,status:'Hadir',tanggal:'2025-05-01'})]);assert.equal((await send(owner,'get','/api/community/members?year=2025')).trainedInYear,1);
 // Multiple speed-test dates are sorted/deduplicated, with weekdays derived from the dates.
 const speed={requestId:'speed-test-multiple-001',kind:'speed-test',className:'Prestasi Class',dates:[B.addDays(B.today(),4),B.today(),B.addDays(B.today(),2),B.today()],title:'Jadwal speed test',body:'Mohon mempersiapkan atlet untuk tes.'};
 const speedOut=await send(owner,'post','/api/community/announcements',speed,201);assert.equal(speedOut.dates.length,3);assert.equal(speedOut.dates[0],B.today());assert.equal(speedOut.recipient_count,2);
 await send(owner,'post','/api/community/announcements',{...speed,requestId:'speed-test-wrong-class',className:'Semua kelas'},400);
 await send(owner,'post','/api/community/announcements',{...speed,requestId:'speed-test-past-dates',dates:['2020-01-01']},400);
 await send(owner,'post','/api/community/announcements',{...speed,requestId:'speed-test-invalid-date',dates:['2027-02-30']},400);
 const png=await require('sharp')({create:{width:1200,height:800,channels:3,background:'blue'}}).png().toBuffer();
 const promo={requestId:'promotion-photo-test-001',kind:'selamat',className:'Prestasi Class',dates:['2026-01-01'],title:'Selamat kepada atlet BRTM',body:'Selamat atas Juara 1 nomor 50 m gaya bebas pada event contoh.',photo:{mime:'image/png',base64:png.toString('base64')}};
 const promoOut=await send(owner,'post','/api/community/announcements',promo,201);assert.equal((await send(owner,'post','/api/community/announcements',promo,201)).id,promoOut.id);
 await send(owner,'post','/api/community/announcements',{...promo,photo:null},409);
 const inbox=await send(parent,'get','/swim/api/notifications');const photoNotice=inbox.find(n=>n.photo_id===promoOut.id);assert(photoNotice);assert.match(inbox.find(n=>n.title===speed.title).body,new RegExp(new Intl.DateTimeFormat('id-ID',{weekday:'long',timeZone:'Asia/Jakarta'}).format(new Date(B.today()+'T12:00:00+07:00'))));
 let photoResponse=await parent.get('/swim/api/announcements/'+promoOut.id+'/photo');assert.equal(photoResponse.status,200);assert.match(photoResponse.headers['content-type'],/image\/webp/);assert.equal((await require('sharp')(photoResponse.body).metadata()).width,1000);
 assert.equal((await request(app).get('/swim/api/announcements/'+promoOut.id+'/photo')).status,401);
 const pemula=request.agent(app);await send(pemula,'post','/swim/api/login',{username:'Pemula',password:'brtm'});assert.equal((await pemula.get('/swim/api/announcements/'+promoOut.id+'/photo')).status,404);
 assert.equal((await coach.get('/api/community/announcements/'+promoOut.id+'/photo')).status,403);
 assert.equal((await owner.get('/api/community/announcements/'+promoOut.id+'/photo')).status,200);
 const pushed=[];await N.deliver(pool,async(s,payload)=>pushed.push(JSON.parse(payload)));assert(pushed.some(p=>p.image==='/swim/api/announcements/'+promoOut.id+'/photo?child='+a.id));assert(pushed.every(p=>Buffer.byteLength(JSON.stringify(p))<4000));
 const allOut=await send(owner,'post','/api/community/announcements',{...promo,requestId:'promotion-all-class-test',className:'Semua kelas'},201);assert.equal(allOut.recipient_count,3);assert((await send(pemula,'get','/swim/api/notifications')).some(n=>n.photo_id===allOut.id));
 await send(owner,'post','/api/community/announcements',{...promo,requestId:'promotion-broken-photo',photo:{mime:'image/png',base64:Buffer.from('not an image').toString('base64')}},400);
 assert((await send(owner,'get','/api/community/announcements')).find(n=>n.id===promoOut.id).has_photo);
 // Worker fetches photos using authentication; an unavailable image still delivers the text.
 const vm=require('node:vm'),fs=require('node:fs');let listener,notice;
 const worker={self:{addEventListener(name,fn){if(name==='push')listener=fn;},registration:{async showNotification(title,options){notice=options;}}},fetch:async()=>({ok:true,headers:{get:()=> 'image/webp'},arrayBuffer:async()=>png.buffer.slice(png.byteOffset,png.byteOffset+png.byteLength)}),Uint8Array,AbortSignal,btoa:s=>Buffer.from(s,'binary').toString('base64')};
 vm.createContext(worker);vm.runInContext(fs.readFileSync('public/swim/sw.js','utf8'),worker);
 let pending;listener({data:{json:()=>({body:'Selamat juara',image:'/swim/api/announcements/1/photo'})},waitUntil:p=>pending=p});await pending;assert.match(notice.image,/^data:image\/webp;base64,/);
 worker.fetch=async()=>{throw Error('offline');};listener({data:{json:()=>({body:'Pesan tetap tampil',image:'/swim/api/announcements/1/photo'})},waitUntil:p=>pending=p});await pending;assert.equal(notice.body,'Pesan tetap tampil');assert(!notice.image);
 const backup=await send(owner,'get','/api/backup');for(const t of ['brtm_members','brtm_feedback','brtm_feedback_replies','brtm_announcements','brtm_announcement_photos'])assert(backup.tables[t].length);

 // Owner-authorized public number swaps preserve internal records and registration dates.
 const beforeRecords=await pool.query('SELECT * FROM data_klub ORDER BY id');
 const beforeMembers=(await send(owner,'get','/api/community/members')).members;
 const ma=beforeMembers.find(m=>Number(m.athlete_id)===Number(a.id)),mb=beforeMembers.find(m=>Number(m.athlete_id)===Number(b.id));
 const correction={reason:'Permintaan Owner: tukar nomor anggota',changes:[{athleteId:a.id,memberNumber:Number(mb.member_number),expectedMemberId:ma.member_id},{athleteId:b.id,memberNumber:Number(ma.member_number),expectedMemberId:mb.member_id}]};
 await send(coach,'post','/api/community/members/renumber',correction,403);
 await send(parent,'post','/api/community/members/renumber',correction,401);
 await send(owner,'post','/api/community/members/renumber',{...correction,reason:''},400);
 await send(owner,'post','/api/community/members/renumber',{...correction,changes:[correction.changes[0],correction.changes[0]]},400);
 await send(owner,'post','/api/community/members/renumber',{...correction,changes:[{...correction.changes[0],memberNumber:1.5}]},400);
 await send(owner,'post','/api/community/members/renumber',{...correction,changes:[{...correction.changes[0],athleteId:'9999999999'}]},400);
 await send(owner,'post','/api/community/members/renumber',{...correction,changes:[correction.changes[0]]},409);
 await send(owner,'post','/api/community/members/renumber',{...correction,changes:[{...correction.changes[0],expectedMemberId:'stale'},correction.changes[1]]},409);
 const correctionResult=await send(owner,'post','/api/community/members/renumber',correction);
 const newA=correctionResult.members.find(m=>Number(m.athlete_id)===Number(a.id)),newB=correctionResult.members.find(m=>Number(m.athlete_id)===Number(b.id));
 assert.equal(newA.member_id,C.memberId(mb.member_number,ma.registered_at));assert.equal(newB.member_id,C.memberId(ma.member_number,mb.registered_at));
 assert.deepEqual((await pool.query('SELECT * FROM data_klub ORDER BY id')).rows,beforeRecords.rows);
 const afterMembers=(await send(owner,'get','/api/community/members')).members;
 for(const m of beforeMembers){const after=afterMembers.find(x=>x.athlete_id===m.athlete_id);assert.equal(after.registered_at,m.registered_at);assert.equal(after.legacy_member_id,m.legacy_member_id);if(![Number(a.id),Number(b.id)].includes(Number(m.athlete_id)))assert.deepEqual(after,m);}
 assert.equal((await send(parent,'get','/swim/api/dashboard')).profil.memberId,newA.member_id);
 assert.equal((await send(parent2,'get','/swim/api/dashboard')).profil.memberId,newB.member_id);
 const audits=(await pool.query("SELECT * FROM brtm_audit WHERE action='koreksi-nomor-anggota'")).rows;assert.equal(audits.length,2);assert(audits.every(x=>x.after_data.alasan===correction.reason));
 await send(owner,'post','/api/community/members/renumber',correction,409);
 await C.initDb(pool);assert.equal((await send(parent,'get','/swim/api/dashboard')).profil.memberId,newA.member_id);
 const raise={reason:'Uji urutan pendaftaran setelah koreksi',changes:[{athleteId:a.id,memberNumber:50,expectedMemberId:newA.member_id}]};
 await send(owner,'post','/api/community/members/renumber',raise);const following=await create('Nomor setelah koreksi');assert.equal(following.memberId,C.memberId(51,B.today()+'T12:00:00+07:00'));
 // A failing audit must roll back both members, including temporary assignments.
 const failureSnapshot=(await pool.query('SELECT * FROM brtm_members ORDER BY athlete_id')).rows;
 const originalQuery=pool.query;let auditFailed=false;pool.query=async(q,p)=>{if(!auditFailed&&q.startsWith('INSERT INTO brtm_audit')){auditFailed=true;throw Error('simulated audit failure');}return originalQuery(q,p);};
 await send(owner,'post','/api/community/members/renumber',{reason:'Uji pembatalan koreksi atomik',changes:[{athleteId:a.id,memberNumber:52,expectedMemberId:C.memberId(50,ma.registered_at)}]},500);pool.query=originalQuery;
 assert.deepEqual((await pool.query('SELECT * FROM brtm_members ORDER BY athlete_id')).rows,failureSnapshot);

 // The Owner form submits both changed IDs with their observed versions.
 const {JSDOM}=require('jsdom');const dom=new JSDOM('<div id="communityBody"></div><p id="communityError"></p>',{runScripts:'outside-only'}),w=dom.window;
 const uiMembers=[{athlete_id:10,nama:'Atlet Alfa',member_number:2,member_id:'BRTM0000201012025',status:'Aktif'},{athlete_id:20,nama:'Atlet Beta',member_number:1,member_id:'BRTM0000101012025',status:'Aktif'},{athlete_id:30,nama:'Arsip',member_number:3,member_id:'BRTM0000301012025',status:'Diarsipkan'}];let posted=null,closed=false,reloaded=false;
 w.$=id=>w.document.getElementById(id);w.esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));w.stat=()=>'';w.openCommunity=(_title,html)=>w.$('communityBody').innerHTML=html;
 w.communityDialog={close(){closed=true;}};w.load=async()=>{reloaded=true;};w.notice=()=>{};
 w.request=async(url,options)=>{if(options){posted=JSON.parse(options.body);return {members:[]};}return {year:2026,members:uiMembers};};
 const uiSource=fs.readFileSync('public/community-ui.js','utf8');w.eval(uiSource.slice(uiSource.indexOf('async function openMembers(year)'),uiSource.indexOf('async function openFeedback()')));
 await w.openMembers();assert(w.document.querySelector('[data-member-athlete="30"]').disabled);
 assert.equal(w.document.querySelector('[data-member-athlete="10"]').getAttribute('aria-label'),'Nomor anggota Atlet Alfa');
 await w.$('memberNumberForm').onsubmit({preventDefault(){}});assert.match(w.$('communityError').textContent,/Belum ada perubahan/);assert.equal(posted,null);
 w.document.querySelector('[data-member-athlete="10"]').value='1';w.document.querySelector('[data-member-athlete="20"]').value='2';w.$('memberNumberReason').value='Permintaan Owner untuk nomor awal';
 await w.$('memberNumberForm').onsubmit({preventDefault(){}});
 assert.deepEqual(posted.changes,[{athleteId:'20',memberNumber:2,expectedMemberId:'BRTM0000101012025'},{athleteId:'10',memberNumber:1,expectedMemberId:'BRTM0000201012025'}]);assert(closed&&reloaded);dom.window.close();
 // Owner deletion must also remove delivered and pending staff push jobs for
 // this child's feedback, while retaining every other child's records.
 const otherFeedback=(await send(parent2,'post','/swim/api/feedback',{...feedback,requestId:'other-child-delete-check'},201));
 const notices=(await pool.query('SELECT id FROM brtm_staff_notifications WHERE feedback_id=$1',[otherFeedback.id])).rows;
 await send(owner,'delete','/api/atlet/'+a.id,{});
 assert.equal((await pool.query('SELECT id FROM brtm_feedback WHERE athlete_id=$1',[a.id])).rows.length,0);
 assert.equal((await pool.query('SELECT id FROM brtm_feedback WHERE id=$1',[otherFeedback.id])).rows.length,1);
 assert.equal((await pool.query('SELECT id FROM brtm_staff_notifications WHERE feedback_id=$1',[otherFeedback.id])).rows.length,notices.length);
 await send(parent,'get','/swim/api/dashboard',undefined,401);
 await db.close();console.log('PASS community: audited atomic Owner number swaps, conflicts/stale reads, audit rollback, next sequence, parent projections and UI, permanent member IDs, registration counts, year validation, targeted announcements and push, deduplication, feedback privacy, correct child binding, owner/coach routing, replies, read isolation, device account switching, athlete deletion with push jobs and backups.');
}
main().catch(e=>{console.error(e);process.exit(1);});
