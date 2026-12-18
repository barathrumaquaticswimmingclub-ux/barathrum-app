// Private reader for the existing BRTM recruitment response sheet.
// Set these three values in this private Apps Script installation.
// KEY_HASH is SHA-256 of a random 256-bit server key, never the key itself.
const SOURCE_ID = '__SHEET_ID__';
const TAB_ID = '__TAB_ID__';
const KEY_HASH = '__KEY_HASH__';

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

function photo_(request) {
  const {sheet} = source_();
  const headers = sheet.getRange(1,1,1,sheet.getLastColumn()).getDisplayValues()[0];
  const col = headers.indexOf('Unggah foto diri terbaru');
  if (col < 0 || !Number.isInteger(request.row) || request.row < 2 || request.row > sheet.getLastRow()) throw Error('Foto tidak tersedia.');
  const fileId = String(request.fileId || '');
  if (!/^[\w-]{10,180}$/.test(fileId)) throw Error('File tidak valid.');
  const cell = sheet.getRange(request.row, col + 1);
  const listed = links_(cell.getRichTextValue(), cell.getDisplayValue());
  const matches = listed.some(url => {
    const m = /^https:\/\/(?:drive|docs)\.google\.com\/(?:file\/d\/([\w-]+)|open\?(?:[^#]*&)?id=([\w-]+))(?:[/?&#]|$)/.exec(url);
    return !!m && (m[1] || m[2]) === fileId;
  });
  if (!matches) throw Error('Foto tidak sesuai dengan baris.');
  const file = DriveApp.getFileById(fileId);
  const thumb = file.getThumbnail();
  const blob = thumb || (file.getSize() <= 10*1024*1024 && /^image\//.test(file.getMimeType()) ? file.getBlob() : null);
  if (!blob) throw Error('Pratinjau belum tersedia.');
  return {base64: Utilities.base64Encode(blob.getBytes())};
}

function json_(value) {
  return ContentService.createTextOutput(JSON.stringify(value)).setMimeType(ContentService.MimeType.JSON);
}
function doPost(e) {
  try {
    if (!e || !e.postData || e.postData.contents.length > 2048) return json_({ok:false});
    const request = JSON.parse(e.postData.contents);
    if (!/^[a-f0-9]{64}$/.test(request.key || '')) return json_({ok:false});
    const hash = Utilities.computeDigest(Utilities.DigestAlgorithm.SHA_256, request.key)
      .map(b => ('0' + ((b+256)%256).toString(16)).slice(-2)).join('');
    let mismatch = hash.length ^ KEY_HASH.length;
    for (let i=0;i<hash.length;i++) mismatch |= hash.charCodeAt(i) ^ KEY_HASH.charCodeAt(i);
    if (mismatch !== 0) return json_({ok:false});
    if (request.action === 'list') return json_({ok:true, data:snapshot_()});
    if (request.action === 'photo') return json_({ok:true, data:photo_(request)});
  } catch (_) { return json_({ok:false}); }
  return json_({ok:false});
}
function cekSumber() {
  const data = snapshot_();
  console.log('Kolom: %s. Pelamar: %s.', data.headers.length, data.rows.length);
}
