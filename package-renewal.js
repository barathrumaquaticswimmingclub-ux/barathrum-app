'use strict';
const B=require('./business'),N=require('./notifications');
const fail=(status,message)=>Object.assign(Error(message),{status});
async function notify(db,p,previousEnd){
 const end=B.packageView(p).berlakuSampai;
 await N.enqueue(db,p.atletId,'package-renewal:'+p.id,'Informasi perpanjangan paket',`Ayah/Bunda, paket ${p.namaAtlet}${previousEnd?' sebelumnya berakhir '+previousEnd:''}. Perpanjangan ${p.totalPertemuan} pertemuan telah tercatat ${p.status==='Lunas'?'lunas':'belum lunas'}, berlaku ${p.tanggal} sampai ${end}. Terima kasih.`);
}
function mount(app,{owner,wrap,transaction,record,rows,validate,save,payments}){
 app.post('/api/owner/package/:id/notify',owner,wrap(async(req,res)=>{
  await transaction(async db=>{const p=await record(db,'pembayaran',req.params.id,true);if(B.canonical(p.jenisKelas)==='Prestasi Class')throw fail(400,'Khusus paket pertemuan');const previousEnd=p.renewalFrom?B.packageView(await record(db,'pembayaran',p.renewalFrom)).berlakuSampai:req.body.previousEnd||'';if(previousEnd&&(!B.validDate(previousEnd)||previousEnd>=p.tanggal))throw fail(400,'Tanggal akhir paket lama harus sebelum paket baru mulai');if(!['Lunas','Belum Lunas'].includes(p.status))throw fail(400,'Status paket tidak dapat diberitahukan');await notify(db,p,previousEnd);});
  res.json({pesan:'Pemberitahuan paket tersedia di BRTM SWIM. Notifikasi HP dikirim jika diaktifkan.'});
 }));
 app.post('/api/owner/package/:id/renew',owner,wrap(async(req,res)=>{
  const data=await transaction(async db=>{
   await db.query('SELECT id FROM brtm_install WHERE id=1 FOR UPDATE');
   const old=await record(db,'pembayaran',req.params.id,true);
   if(B.canonical(old.jenisKelas)==='Prestasi Class')throw fail(400,'Khusus paket pertemuan');
   if(!/^[-\w]{10,80}$/.test(req.body.requestId||''))throw fail(400,'Kode perpanjangan tidak valid');
   const existing=(await rows(db,'pembayaran')).find(p=>p.renewalFrom===old.id);
   if(existing){if(existing.renewalRequestId===req.body.requestId)return existing;throw fail(409,'Paket berikutnya sudah ada. Buka riwayat untuk mengeditnya.');}
   const view=(await payments(db)).find(p=>p.id===old.id),end=req.body.oldEnd;
   if(!B.validDate(end)||end<old.tanggal||end>view.berlakuSampai)throw fail(400,'Batas paket lama harus di dalam masa berlaku paket.');
   if(!B.validDate(req.body.tanggal)||req.body.tanggal!==B.addDays(end,1))throw fail(400,'Paket baru dimulai sehari setelah paket lama berakhir.');
   const attendance=await rows(db,'absensi');
   if(attendance.some(a=>a.paketId===old.id&&['Hadir','Alpa'].includes(a.status)&&a.tanggal>end))throw fail(409,'Batas paket lama tidak boleh melewati latihan yang telah dipakai.');
   const prepared=await validate(req,db,'pembayaran',{...req.body,atletId:old.atletId,jenisKelas:old.jenisKelas,rincianOwner:true,paketKhusus:true,biayaPendaftaran:0,alasanKhusus:'Perpanjangan paket oleh Owner'},null);
   if(end!==view.berlakuSampai)await save(db,req.user,'pembayaran',{...old,tanggalBerakhir:end,pengecualian:null,statusManual:'Otomatis'},old);
   const p=await save(db,req.user,'pembayaran',{...prepared,renewalFrom:old.id,renewalRequestId:req.body.requestId},null);
   await notify(db,p,end);return p;
  });res.json({data,pesan:'Paket baru tersimpan, riwayat lama tetap ada, dan pemberitahuan tersedia di BRTM SWIM.'});
 }));
}
function nextQuota(p){
 // Only explicit frequency notes override the class allocation; do not infer from prices.
 const matches=[...String(p.catatan||'').matchAll(/\b([12])\s*(?:x|×|kali)\s*(?:(?:per|dalam)\s*|\/\s*)?(?:se|satu\s*)?minggu\b/gi)];
 return matches.length?Number(matches.at(-1)[1])*4:Math.max(B.CLASSES[B.canonical(p.jenisKelas)]?.sesi||4,Number(p.totalPertemuan)||0);
}
async function syncLegacyQuota(db,{rows,payments,save}){
 const views=await payments(db);
 for(const p of await rows(db,'pembayaran')){
  const standard=B.CLASSES[B.canonical(p.jenisKelas)]?.sesi;
  if(!standard||p.quotaSyncVersion===1||p.dibatalkan||!(p.activationOnly||p.automaticRenewal)||!Number.isInteger(p.totalPertemuan)||p.totalPertemuan<1||p.totalPertemuan>=standard)continue;
  const view=views.find(v=>v.id===p.id);
  // Imported opening balances keep the exact remaining sessions; automatic packages
  // represent a full allocation; retain any usage corrected by the Owner.
  const pemakaianAwal=p.automaticRenewal?view.pemakaianAwal:view.pemakaianAwal+standard-p.totalPertemuan;
  await save(db,{id:null,username:'sistem-kuota'},'pembayaran',{...p,totalPertemuan:standard,pemakaianAwal,quotaSyncVersion:1},p);
 }
}
function canTrain(p,date){
 return !p.dibatalkan&&['Lunas','Belum Lunas'].includes(p.status)&&p.statusManual!=='Kedaluwarsa'&&p.tanggal<=date&&p.berlakuSampai>=date&&p.sisaPertemuan>0;
}
function classPacks(all,athlete){
 return all.filter(p=>String(p.atletId)===String(athlete.id)&&B.canonical(p.jenisKelas)===B.canonical(athlete.kelompok)&&!p.dibatalkan).sort(B.oldestPackageFirst);
}
async function issuePackage(db,h,athlete,old,date,reason){
 const input={tanggal:date,status:'Belum Lunas'};
 if(old)Object.assign(input,{
  paketKhusus:true,rincianOwner:true,kuotaKhusus:nextQuota(old),
  biayaKhusus:old.jumlah??B.CLASSES[B.canonical(athlete.kelompok)].tarif,
  potonganDiskon:old.potonganDiskon||0,biayaPendaftaran:0,alasanKhusus:reason
 });
 const terms=B.price(input,athlete);
 const data={...terms,atletId:athlete.id,namaAtlet:athlete.nama,automaticRenewal:true,quotaSyncVersion:1,catatan:old?.catatan||'',pemakaianAwal:0};
 if(old)Object.assign(data,{renewalFrom:old.id,renewalRequestId:'automatic:'+old.id});
 const p=await h.save(db,{id:null,username:'sistem-paket'},'pembayaran',data,null);
 const notice=(await db.query('INSERT INTO brtm_billing_notices(athlete_id,event_key,data) VALUES($1,$2,$3) ON CONFLICT DO NOTHING RETURNING id',[athlete.id,'paket-otomatis:'+p.id,JSON.stringify({...p,provisional:true})])).rows[0];
 if(notice)await N.enqueue(db,athlete.id,'invoice:'+notice.id,'Paket baru — Belum Lunas',`Ayah/Bunda, ${reason} untuk ${athlete.nama}. Paket ${p.totalPertemuan} pertemuan tersedia dengan tagihan Rp${p.totalTagihan.toLocaleString('id-ID')}, berstatus Belum Lunas. Pelunasan mempertahankan sisa kuota.`);
 return true;
}
async function continuePackage(db,h,athlete,packs,date,{first=false,historicalUsage=null}={}){
 if(packs.some(p=>canTrain(p,date)))return false;
 if(!packs.length)return first&&issuePackage(db,h,athlete,null,date,'Paket latihan pertama');
 const old=packs.filter(p=>p.tanggal<=date).at(-1);
 if(!old||!['Lunas','Belum Lunas'].includes(old.status)||!B.validDate(old.berlakuSampai))return false;
 const expired=old.berlakuSampai<date||old.statusManual==='Kedaluwarsa';
 if(!expired&&(old.sisaPertemuan>0||(historicalUsage&&Number(old.pemakaianAwal||0)+(historicalUsage.get(old.id)||0)<old.totalPertemuan)))return false;

 // Use an already purchased successor once the prior balance runs out. Keep its
 // original end and payment date, including when a late attendance is entered.
 const next=packs.find(p=>p.tanggal>date);
 if(next){
  if(!next.sisaPertemuan||next.statusManual==='Kedaluwarsa')return false;
  const prepaid=next.status==='Lunas'&&(next.dibayarPada||next.dibuatPada?.slice(0,10)||next.tanggal)<=date;
  const unpaidSuccessor=next.status==='Belum Lunas'&&(String(next.renewalFrom)===String(old.id)||next.tanggal===B.addDays(old.berlakuSampai,1));
  if(!prepaid&&!unpaidSuccessor)return false;
  const raw=await h.record(db,'pembayaran',next.id,true);
  await h.save(db,{id:null,username:'sistem-paket'},'pembayaran',{...raw,tanggal:date,periode:date.slice(0,7),...(prepaid?{dibayarPada:raw.dibayarPada||raw.tanggal}:{}),lateAttendanceStart:raw.lateAttendanceStart||raw.tanggal},raw);
  return true;
 }
 if(packs.some(p=>String(p.renewalFrom)===String(old.id)))return false;
 return issuePackage(db,h,athlete,old,date,expired?'Masa berlaku paket berakhir':'Kuota paket sebelumnya habis');
}
async function linkLegacyPackages(db,h,packs,athletes){
 const normalize=name=>String(name||'').trim().toLocaleLowerCase('id');
 for(const p of packs.filter(p=>!p.atletId&&p.namaAtlet&&B.CLASSES[B.canonical(p.jenisKelas)]?.sesi)){
  const owners=athletes.filter(a=>!a.mergedInto&&[a.nama,...(a.nameAliases||[])].some(name=>normalize(name)===normalize(p.namaAtlet)));
  if(owners.length!==1)continue;
  const raw=await h.record(db,'pembayaran',p.id,true);
  await h.save(db,{id:null,username:'sistem-paket'},'pembayaran',{...raw,atletId:owners[0].id},raw);
  p.atletId=owners[0].id;
 }
}
async function renewExhausted(db,h){
 await syncLegacyQuota(db,h);
 const packs=await h.payments(db),athletes=await h.rows(db,'atlet'),date=B.today();
 await linkLegacyPackages(db,h,packs,athletes);
 const report={active:0,usable:0,continued:0,withoutPackage:0,futureOnly:0,needsReview:0};
 for(const a of athletes){
  if(a.status!=='Aktif'||a.mergedInto||!B.CLASSES[B.canonical(a.kelompok)]?.sesi)continue;
  const own=classPacks(packs,a);
  report.active++;
  if(own.some(p=>canTrain(p,date)))report.usable++;
  else if(await continuePackage(db,h,a,own,date))report.continued++;
  else if(!own.length)report.withoutPackage++;
  else if(own.every(p=>p.tanggal>date))report.futureOnly++;
  else report.needsReview++;
 }
 return report;
}
async function ensureAttendancePackage(db,h,athlete,date,first=false){
 if(athlete.status!=='Aktif'||athlete.mergedInto||!B.CLASSES[B.canonical(athlete.kelompok)]?.sesi||!B.validDate(date)||date>B.today())return false;
 const all=await h.payments(db,true);
 if(all.some(p=>!p.atletId&&p.namaAtlet))await linkLegacyPackages(db,h,all,await h.rows(db,'atlet'));
 const packs=classPacks(all,athlete);
 let historicalUsage=null;
 if(date<B.today()&&!packs.some(p=>canTrain(p,date))){
  historicalUsage=new Map();
  for(const a of await h.rows(db,'absensi'))if(a.tanggal<=date&&['Hadir','Alpa'].includes(a.status))historicalUsage.set(a.paketId,(historicalUsage.get(a.paketId)||0)+1);
 }
 return continuePackage(db,h,athlete,packs,date,{first,historicalUsage});
}
async function recoverLatePackages(db,h){
 const packs=await h.payments(db),candidates=new Set(packs.filter(p=>p.sisaPertemuan===0||p.berlakuSampai<B.today()).map(p=>String(p.atletId)));
 const athletes=(await h.rows(db,'atlet')).filter(a=>candidates.has(String(a.id))),attendance=await h.rows(db,'absensi');
 const repaired=[];
 const cutoff=B.addDays(B.today(),-7);
 const sessions=(await h.rows(db,'jadwal')).filter(s=>s.statusSesi!=='Libur'&&s.tanggal>=cutoff&&s.tanggal<=B.today()).sort((a,b)=>a.tanggal.localeCompare(b.tanggal));
 for(const session of sessions)for(const aid of session.atletIds||[]){
  if(attendance.some(a=>String(a.jadwalId)===String(session.id)&&String(a.atletId)===String(aid)))continue;
  const athlete=athletes.find(a=>String(a.id)===String(aid));
  if(athlete&&classPacks(packs,athlete).some(p=>canTrain(p,session.tanggal)))continue;
  if(athlete&&B.canonical(session.jenisKelas)===B.canonical(athlete.kelompok)&&await ensureAttendancePackage(db,h,athlete,session.tanggal))repaired.push({athleteId:String(aid),date:session.tanggal});
 }
 if(repaired.length)console.log('Late attendance package recovery:',JSON.stringify(repaired));
 return repaired;
}
module.exports={mount,renewExhausted,nextQuota,ensureAttendancePackage,recoverLatePackages,canTrain};
