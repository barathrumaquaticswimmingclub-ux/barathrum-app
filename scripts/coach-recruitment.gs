// Install as a private standalone Apps Script. No web deployment is required.
const SOURCE_ID = '__SHEET_ID__';
const TAB_ID = '__TAB_ID__';
const ENDPOINT = 'https://barathrum-app-production.up.railway.app/integrations/coach-recruitment';

function source_() {
  const book = SpreadsheetApp.openById(SOURCE_ID);
  const sheet = book.getSheets().find(s => String(s.getSheetId()) === TAB_ID);
  if (!sheet) throw Error('Tab jawaban tidak ditemukan.');
  return { sheet, zone: book.getSpreadsheetTimeZone() };
}

function links_(rich, value) {
  const result = new Set();
  if (rich) {
    if (rich.getLinkUrl()) result.add(rich.getLinkUrl());
    rich.getRuns().forEach(run => { if (run.getLinkUrl()) result.add(run.getLinkUrl()); });
  }
  (String(value).match(/https:\/\/[^\s,;]+/g) || []).forEach(url => result.add(url));
  return Array.from(result);
}

function snapshot_() {
  const {sheet, zone} = source_();
  const range = sheet.getDataRange();
  const displayed = range.getDisplayValues();
  const raw = range.getValues();
  const rich = range.getRichTextValues();
  const headers = displayed[0];
  const timeCol = headers.indexOf('Cap waktu');
  const birthCol = headers.findIndex(h => h.indexOf('Tanggal lahir') === 0);
  const nameCol = headers.indexOf('Nama lengkap');
  if ([timeCol, birthCol, nameCol].includes(-1)) throw Error('Struktur sumber berubah.');
  const rows = [];
  const uploadCols = headers.map((h,i) => /^unggah /i.test(h) ? i : -1).filter(i => i >= 0);
  for (let i = 1; i < displayed.length; i++) {
    const values = displayed[i];
    if (values.every(v => v === '')) continue;
    if (values[nameCol].trim().toUpperCase() === 'UJI SISTEM BRTM — BUKAN PELAMAR') continue;
    const time = raw[i][timeCol], dob = raw[i][birthCol];
    if (!(time instanceof Date) || !Number.isFinite(time.getTime()) || !values[nameCol].trim()) throw Error('Baris jawaban belum lengkap.');
    const uploads = {};
    uploadCols.forEach(c => { uploads[c] = links_(rich[i][c], values[c]); });
    rows.push({row: i + 1, values, uploads, time: time.toISOString(),
      birth: dob instanceof Date ? Utilities.formatDate(dob, zone, 'yyyy-MM-dd') : ''});
  }
  return {headers, rows};
}

function post_(action, data) {
  const key = PropertiesService.getScriptProperties().getProperty('serverKey');
  if (!key) throw Error('Jalankan periksaKonfigurasi terlebih dahulu.');
  const response = UrlFetchApp.fetch(ENDPOINT, {method:'post', contentType:'application/json',
    headers:{Authorization:'Bearer ' + key}, followRedirects:false, muteHttpExceptions:true,
    payload:JSON.stringify(Object.assign({action}, data))});
  if (response.getResponseCode() !== 200) throw Error('Sinkronisasi BRTM gagal (HTTP ' + response.getResponseCode() + ').');
  return JSON.parse(response.getContentText());
}

// Run once and copy only the verification digest to Railway. Never print the key.
function periksaKonfigurasi() {
  const props = PropertiesService.getScriptProperties();
  if (!props.getProperty('serverKey')) props.setProperty('serverKey', (Utilities.getUuid()+Utilities.getUuid()).replace(/-/g,''));
  const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, props.getProperty('serverKey'))
    .map(b => ('0'+((b+256)%256).toString(16)).slice(-2)).join('');
  const data = snapshot_();
  console.log('Kolom: '+data.headers.length+'. Pelamar: '+data.rows.length+'. Verifikasi Railway: '+digest);
}

function kirim_(force) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(1000)) return;
  try {
    const started = Date.now();
    const modified = DriveApp.getFileById(SOURCE_ID).getLastUpdated().toISOString();
    const check = post_('check', {modified});
    if (!force && !check.required) return;
    const data = snapshot_();
    const accepted = post_('snapshot',{started,modified,data});
    // Only read files returned for photo cells in this very snapshot.
    const col = data.headers.indexOf('Unggah foto diri terbaru');
    const photoIds = new Set();
    data.rows.forEach(row => (row.uploads[col]||[]).forEach(url => {
      const match = /^https:\/\/(?:drive|docs)\.google\.com\/(?:file\/d\/([\w-]+)|open\?(?:[^#]*&)?id=([\w-]+))(?:[/?&#]|$)/.exec(url);
      if (match) photoIds.add(match[1] || match[2]);
    }));
    (accepted.pending||[]).forEach(id => {
      if (!photoIds.has(id)) return;
      let blob;
      try {
        const file = DriveApp.getFileById(id);
        blob = file.getThumbnail() || (file.getSize() <= 10*1024*1024 && /^image\//.test(file.getMimeType()) ? file.getBlob() : null);
      } catch (_) { blob = null; }
      post_('photo',{id, base64:blob ? Utilities.base64Encode(blob.getBytes()) : null});
    });
  } catch (err) {
    try { post_('failure',{}); } catch (_) {}
    throw err;
  } finally { lock.releaseLock(); }
}
function saatMendaftar() { kirim_(true); }
function cekBerkala() { kirim_(false); }
function aktifkanSinkronisasi() {
  kirim_(true);
  const jobs = ScriptApp.getProjectTriggers();
  if (!jobs.some(t=>t.getHandlerFunction()==='saatMendaftar'))
    ScriptApp.newTrigger('saatMendaftar').forSpreadsheet(SOURCE_ID).onFormSubmit().create();
  if (!jobs.some(t=>t.getHandlerFunction()==='cekBerkala'))
    ScriptApp.newTrigger('cekBerkala').timeBased().everyMinutes(1).create();
}
