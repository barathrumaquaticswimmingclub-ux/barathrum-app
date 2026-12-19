/** @OnlyCurrentDoc */
// Install from Extensions > Apps Script in the BRTM recruitment spreadsheet.
const SOURCE_ID = '15Kqs9-kBnFtAgR8IThxnbtCReGCtRMX0xagbuIkRLLs';
const TAB_ID = 2126488811;
const ENDPOINT = 'https://barathrum-app-production.up.railway.app/integrations/coach-recruitment';

function sourceBook_() {
  const book = SpreadsheetApp.getActiveSpreadsheet();
  if (!book || book.getId() !== SOURCE_ID || book.getSpreadsheetTimeZone() !== 'Asia/Jakarta') {
    throw Error('Gunakan project yang terikat ke spreadsheet rekrutmen BRTM.');
  }
  return book;
}

function uploadLinks_(rich, text) {
  const links = new Set(text.match(/https:\/\/[^\s,;]+/g) || []);
  if (rich) {
    const whole = rich.getLinkUrl();
    if (whole) links.add(whole);
    for (const run of rich.getRuns()) {
      const link = run.getLinkUrl();
      if (link) links.add(link);
    }
  }
  return Array.from(links);
}

function snapshot_() {
  const book = sourceBook_();
  const sheet = book.getSheets().find(item => item.getSheetId() === TAB_ID);
  if (!sheet) throw Error('Tab jawaban rekrutmen tidak ditemukan.');
  const range = sheet.getDataRange();
  const displayed = range.getDisplayValues();
  const headers = displayed[0];
  const timeCol = headers.indexOf('Cap waktu');
  const birthCol = headers.findIndex(h => h.startsWith('Tanggal lahir'));
  const nameCol = headers.indexOf('Nama lengkap');
  if ([timeCol, birthCol, nameCol].includes(-1)) throw Error('Struktur sumber berubah.');
  const typed = range.getValues();
  const rich = range.getRichTextValues();
  const uploadsAt = headers.reduce((cols, label, i) => /^unggah /i.test(label) ? cols.concat(i) : cols, []);
  const rows = [];
  for (let i = 1; i < displayed.length; i++) {
    const values = displayed[i];
    const name = values[nameCol].trim();
    if (values.every(v => v === '') || name.toUpperCase() === 'UJI SISTEM BRTM — BUKAN PELAMAR') continue;
    const time = typed[i][timeCol];
    const birth = typed[i][birthCol];
    if (!name || !(time instanceof Date) || !Number.isFinite(time.getTime())) throw Error('Baris jawaban belum lengkap.');
    const uploads = {};
    for (const col of uploadsAt) uploads[col] = uploadLinks_(rich[i][col], values[col]);
    rows.push({row: i + 1, values, uploads, time: time.toISOString(),
      birth: birth instanceof Date ? Utilities.formatDate(birth, 'Asia/Jakarta', 'yyyy-MM-dd') : ''});
  }
  return {headers, rows};
}

function post_(action, data) {
  const key = PropertiesService.getScriptProperties().getProperty('serverKey');
  if (!key) throw Error('Jalankan periksaKonfigurasi terlebih dahulu.');
  const response = UrlFetchApp.fetch(ENDPOINT, {
    method: 'post', contentType: 'application/json', headers: {Authorization: 'Bearer ' + key},
    followRedirects: false, muteHttpExceptions: true, payload: JSON.stringify(Object.assign({action}, data))
  });
  if (response.getResponseCode() !== 200) throw Error('Sinkronisasi BRTM gagal (HTTP ' + response.getResponseCode() + ').');
  return JSON.parse(response.getContentText());
}

function periksaKonfigurasi() {
  const data = snapshot_();
  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    const props = PropertiesService.getScriptProperties();
    if (!props.getProperty('serverKey')) props.setProperty('serverKey', (Utilities.getUuid() + Utilities.getUuid()).replace(/-/g, ''));
    const digest = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, props.getProperty('serverKey'))
      .map(b => ('0' + ((b + 256) % 256).toString(16)).slice(-2)).join('');
    console.log('Kolom: ' + data.headers.length + '. Pelamar: ' + data.rows.length + '. Verifikasi Railway: ' + digest);
  } finally {
    lock.releaseLock();
  }
}

function kirim_(force) {
  const lock = LockService.getScriptLock();
  if (!lock.tryLock(10000)) throw Error('Sinkronisasi sebelumnya masih berjalan.');
  try {
    if (!force && !post_('check', {}).required) return;
    const started = Date.now();
    post_('snapshot', {started, modified: new Date(started).toISOString(), data: snapshot_()});
  } catch (err) {
    try { post_('failure', {}); } catch (_) {}
    throw err;
  } finally {
    lock.releaseLock();
  }
}

function saatMendaftar() { kirim_(true); }
function cekBerkala() { kirim_(false); }

function aktifkanSinkronisasi() {
  const book = sourceBook_();
  kirim_(true);
  const jobs = ScriptApp.getProjectTriggers();
  if (!jobs.some(t => t.getHandlerFunction() === 'saatMendaftar'))
    ScriptApp.newTrigger('saatMendaftar').forSpreadsheet(book).onFormSubmit().create();
  if (!jobs.some(t => t.getHandlerFunction() === 'cekBerkala'))
    ScriptApp.newTrigger('cekBerkala').timeBased().everyMinutes(1).create();
}
