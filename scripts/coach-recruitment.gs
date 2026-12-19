// Install as a private standalone Apps Script. No web deployment is required.
const SOURCE_ID = '__SHEET_ID__';
const TAB_ID = '__TAB_ID__';
const ENDPOINT = 'https://barathrum-app-production.up.railway.app/integrations/coach-recruitment';

// Sheets accepts the Drive read-only scope already needed to view uploaded photos.
function snapshot_() {
  const book = Sheets.Spreadsheets.getByDataFilter({
    dataFilters:[{gridRange:{sheetId:Number(TAB_ID)}}],
    includeGridData:true
  }, SOURCE_ID, {fields:'properties(timeZone),sheets(properties(sheetId),data(rowData(values(formattedValue,effectiveValue,hyperlink,textFormatRuns(format/link)))))'});
  const sheet = book.sheets && book.sheets[0];
  if (!sheet || String(sheet.properties.sheetId)!==TAB_ID || book.properties.timeZone!=='Asia/Jakarta')
    throw Error('Tab atau zona waktu sumber tidak sesuai.');
  const grid = sheet.data[0].rowData;
  const value = cell => cell && cell.formattedValue != null ? String(cell.formattedValue) : '';
  const headers = grid[0].values.map(value);
  const timeCol = headers.indexOf('Cap waktu');
  const birthCol = headers.findIndex(h => h.indexOf('Tanggal lahir')===0);
  const nameCol = headers.indexOf('Nama lengkap');
  if ([timeCol,birthCol,nameCol].includes(-1)) throw Error('Struktur sumber berubah.');
  const rows = [];
  const uploadCols = headers.map((h,i)=>/^unggah /i.test(h)?i:-1).filter(i=>i>=0);
  for (let i=1;i<grid.length;i++) {
    const cells = grid[i].values || [];
    const values = headers.map((_,c)=>value(cells[c]));
    if (values.every(v=>v==='') || values[nameCol].trim().toUpperCase()==='UJI SISTEM BRTM — BUKAN PELAMAR') continue;
    const serial = cells[timeCol]?.effectiveValue?.numberValue;
    const dob = cells[birthCol]?.effectiveValue?.numberValue;
    if (!Number.isFinite(serial) || !values[nameCol].trim()) throw Error('Baris jawaban belum lengkap.');
    const uploads = {};
    uploadCols.forEach(c=>{
      const cell=cells[c] || {}, urls=new Set();
      if (cell.hyperlink) urls.add(cell.hyperlink);
      (cell.textFormatRuns || []).forEach(run=>{if(run.format?.link?.uri) urls.add(run.format.link.uri);});
      (values[c].match(/https:\/\/[^\s,;]+/g)||[]).forEach(url=>urls.add(url));
      uploads[c]=Array.from(urls);
    });
    const epoch=Date.UTC(1899,11,30), day=86400000;
    rows.push({row:i+1,values,uploads,time:new Date(epoch+Math.round(serial*day)-7*3600000).toISOString(),
      birth:Number.isFinite(dob)?new Date(epoch+Math.floor(dob)*day).toISOString().slice(0,10):''});
  }
  return {headers,rows};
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
