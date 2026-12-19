'use strict';
const crypto = require('node:crypto');
const express = require('express');
const fields = require('./recruitment-fields.json');
const {today} = require('./business');

const base = '/api/owner/recruitment';
const fileLabels = {photo:'Foto diri', cv:'CV atau daftar riwayat hidup', certificate:'Sertifikat (Bagian B)', certificate2:'Sertifikat (Bagian F)'};
const invalid = message => Object.assign(new Error(message), {status:422});
const sha = value => crypto.createHash('sha256').update(value).digest('hex');

async function initDb(db) {
  await db.query(`CREATE TABLE IF NOT EXISTS brtm_recruitment (
    id integer PRIMARY KEY CHECK (id=1), applicants jsonb NOT NULL DEFAULT '[]',
    version bigint NOT NULL DEFAULT 0, modified text, synced_at timestamptz,
    checked_at timestamptz, requested_at timestamptz, failed boolean NOT NULL DEFAULT false)`);
  await db.query('INSERT INTO brtm_recruitment(id) VALUES (1) ON CONFLICT DO NOTHING');
}

function driveFile(value) {
  let url;
  try { url = new URL(value); } catch { return null; }
  if (url.protocol !== 'https:' || !['drive.google.com','docs.google.com'].includes(url.hostname) || url.port || url.username || url.password) return null;
  const id = url.pathname.match(/^\/(?:file|document|spreadsheets|presentation)\/d\/([\w-]+)(?:\/|$)/)?.[1]
    || (url.pathname === '/open' && url.searchParams.get('id'));
  if (!id || !/^[\w-]{10,180}$/.test(id)) return null;
  const target = new URL('https://drive.google.com/open');
  target.searchParams.set('id',id);
  const resource = url.searchParams.get('resourcekey');
  if (resource && /^[\w-]+$/.test(resource)) target.searchParams.set('resourcekey',resource);
  return {id, url:target.href};
}

function parseSnapshot(data) {
  if (!Array.isArray(data?.headers) || !Array.isArray(data.rows)) throw invalid('Sumber jawaban tidak lengkap.');
  const {headers} = data;
  if (headers.some(h=>typeof h !== 'string')) throw invalid('Judul kolom tidak valid.');
  const columns = fields.map(f => {
    const i = headers.indexOf(f.label);
    if (i < 0 || headers.lastIndexOf(f.label) !== i) throw invalid('Kolom respons berubah. Periksa pemetaan.');
    return i;
  });
  const extra = headers.map((label,i)=>({label,i})).filter(f=>f.label.trim() && !columns.includes(f.i));
  const duplicates = new Map(), result = [];
  for (const row of data.rows) {
    if (!Array.isArray(row?.values) || row.values.some(v=>typeof v !== 'string') || !Number.isInteger(row.row) || row.row<2) throw invalid('Baris respons tidak valid.');
    const answers = columns.map(c=>row.values[c]??'');
    const name = answers[1];
    if (name.trim().toUpperCase()==='UJI SISTEM BRTM — BUKAN PELAMAR') continue;
    if (!name.trim() || !Number.isFinite(Date.parse(row.time))) throw invalid('Identitas atau waktu respons belum lengkap.');
    const profile=[], questions=[], documents=[];
    for (const [i,f] of fields.entries()) {
      const value=answers[i], label=headers[columns[i]];
      if (f.profile) profile.push({label,value,field:f.field||null});
      if (f.group) questions.push({group:f.group,label,value});
      if (fileLabels[f.field]) {
        const originals = row.uploads?.[columns[i]] || [];
        if (!Array.isArray(originals)) throw invalid('Kolom unggahan tidak valid.');
        const byId = new Map();
        for (const link of originals) {
          const file=driveFile(link);
          if (!file) throw invalid('Tautan unggahan tidak dapat dikenali.');
          byId.set(file.id,file);
        }
        if (value && !byId.size) throw invalid('Tautan asli unggahan belum dapat dibaca.');
        documents.push({kind:f.field,label:fileLabels[f.field],files:[...byId.values()]});
      }
    }
    for (const f of extra) profile.push({label:f.label,value:row.values[f.i]||''});
    const digest=sha(JSON.stringify([row.time,answers,documents,profile]));
    const ordinal=(duplicates.get(digest)||0)+1;
    duplicates.set(digest,ordinal);
    result.push({id:digest+'-'+ordinal,name,time:row.time,birth:row.birth||'',profile,questions,documents});
  }
  return result.sort((a,b)=>Date.parse(b.time)-Date.parse(a.time));
}

function age(birth, day=today()) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(birth) || birth>day) return null;
  return Number(day.slice(0,4))-Number(birth.slice(0,4))-(day.slice(5)<birth.slice(5)?1:0);
}
function listApplicant(applicant) {
  const file = applicant.documents.find(item => item.kind === 'photo')?.files[0];
  let preview = null;
  if (file) {
    const url = new URL(file.url);
    url.pathname = '/file/d/' + file.id + '/preview';
    url.searchParams.delete('id');
    preview = url.href;
  }
  return {id:applicant.id, name:applicant.name, photo:preview, photoFile:file?.url || null};
}
function listView(state) {
  const offline = !state.checked_at || Date.now()-new Date(state.checked_at).getTime() > 180000;
  return {syncedAt:state.checked_at && state.synced_at ? state.checked_at : state.synced_at,
    pending:!!state.requested_at, stale:state.failed || offline, ready:!!state.synced_at,
    applicants:state.applicants.map(listApplicant)};
}

function mountSource(app,{pool,wrap,transaction}) {
  const endpoint='/integrations/coach-recruitment';
  app.post(endpoint,(req,res,next)=>{
    const expected=process.env.BRTM_RECRUITMENT_KEY_SHA256 || '';
    const match=/^Bearer ([a-f0-9]{64})$/.exec(req.get('authorization')||'');
    if (!match || !/^[a-f0-9]{64}$/.test(expected) || !crypto.timingSafeEqual(Buffer.from(expected,'hex'),Buffer.from(sha(match[1]),'hex')))
      return res.status(401).json({ok:false});
    next();
  },express.json({limit:'20mb'}),wrap(async(req,res)=>{
    const {action,modified,started}=req.body || {};
    if (action==='failure') {
      await pool.query('UPDATE brtm_recruitment SET failed=true WHERE id=1');
      return res.json({ok:true});
    }
    if (action==='check') {
      const state=(await pool.query('SELECT modified,requested_at,synced_at,failed FROM brtm_recruitment WHERE id=1')).rows[0];
      const required = state.failed || !!state.requested_at || !state.synced_at ||
        Date.now() - new Date(state.synced_at).getTime() >= 300000;
      if (!required) await pool.query('UPDATE brtm_recruitment SET checked_at=NOW() WHERE id=1');
      return res.json({required});
    }
    if (action==='snapshot') {
      if (!Number.isSafeInteger(started) || Math.abs(Date.now()-started)>600000 || !Number.isFinite(Date.parse(modified))) throw invalid('Waktu sinkronisasi tidak valid.');
      const applicants=parseSnapshot(req.body.data);
      await transaction(async db=>{
        const old=(await db.query('SELECT version FROM brtm_recruitment WHERE id=1 FOR UPDATE')).rows[0];
        if (Number(old.version)>started) return;
        await db.query(`UPDATE brtm_recruitment SET version=$1,modified=$2,applicants=$3,
          synced_at=NOW(),checked_at=NOW(),failed=false,requested_at=CASE WHEN requested_at>$4 THEN requested_at END WHERE id=1`,
          [started,modified,JSON.stringify(applicants),new Date(started)]);
      });
      return res.json({ok:true});
    }
    throw invalid('Aksi sinkronisasi tidak dikenal.');
  }));
}

function mountOwner(app,{pool,owner,wrap}) {
  app.use(base,(req,res,next)=>{ res.set('Cache-Control','private, no-store'); next(); },owner);
  async function state() { return (await pool.query('SELECT * FROM brtm_recruitment WHERE id=1')).rows[0]; }
  app.get(base,wrap(async(req,res)=>res.json(listView(await state()))));
  app.post(base+'/refresh',wrap(async(req,res)=>{
    const result=await pool.query('UPDATE brtm_recruitment SET requested_at=COALESCE(requested_at,NOW()) WHERE id=1 RETURNING *');
    res.json(listView(result.rows[0]));
  }));
  app.get(base+'/:id',wrap(async(req,res)=>{
    const a=(await state()).applicants.find(x=>x.id===req.params.id);
    if (!a) return res.status(404).json({pesan:'Pendaftaran tidak ditemukan. Muat ulang daftar.'});
    res.json({...a,age:age(a.birth)});
  }));
}
module.exports={initDb,mountSource,mountOwner,parseSnapshot,age,driveFile};
