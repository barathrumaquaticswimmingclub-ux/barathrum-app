'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync(__dirname + '/scripts/coach-recruitment.gs', 'utf8');
const manifest = require('./scripts/recruitment/appsscript.json');
const fields = require('./recruitment-fields.json');

function fixture(rootId = '15Kqs9-kBnFtAgR8IThxnbtCReGCtRMX0xagbuIkRLLs') {
  const headers = fields.map(field => field.label);
  const blank = () => headers.map(() => '');
  const candidate = blank();
  candidate[0] = '19/12/2026 00:15:00';
  candidate[1] = 'Contoh';
  const photoCol = headers.indexOf('Unggah foto diri terbaru');
  candidate[photoCol] = 'Gambar 1';
  const birthCol = headers.findIndex(label => label.startsWith('Tanggal lahir'));
  const testRow = blank();
  testRow[1] = 'UJI SISTEM BRTM — BUKAN PELAMAR';
  const typed = candidate.slice();
  typed[0] = new Date('2026-12-18T17:15:00Z');
  typed[birthCol] = new Date('2002-01-01T17:00:00Z');
  const original = 'https://drive.google.com/open?id=examplePhoto123&resourcekey=example';
  const richRow = blank().map(() => null);
  richRow[photoCol] = {getLinkUrl:() => null, getRuns:() => [{getLinkUrl:() => original}]};
  const range = {getDisplayValues:() => [headers,testRow,candidate], getValues:() => [headers,testRow,typed],
    getRichTextValues:() => [[],[],richRow]};
  const book = {getId:() => rootId, getSpreadsheetTimeZone:() => 'Asia/Jakarta',
    getSheets:() => [{getSheetId:() => 2126488811, getDataRange:() => range}]};
  const context = vm.createContext({Date, SpreadsheetApp:{getActiveSpreadsheet:() => book},
    Utilities:{formatDate(date, zone) {return new Intl.DateTimeFormat('en-CA', {timeZone: zone}).format(date);}}});
  vm.runInContext(source, context);
  return {context,original,photoCol,candidate};
}

test('script scopes only allow the bound spreadsheet, triggers and outbound sync', () => {
  assert.deepEqual(manifest.oauthScopes.map(s => s.split('/auth/')[1]).sort(),
    ['script.external_request', 'script.scriptapp', 'spreadsheets.currentonly']);
  assert.deepEqual(manifest.urlFetchWhitelist, ['https://barathrum-app-production.up.railway.app/integrations/coach-recruitment']);
  assert.doesNotMatch(source, /DriveApp|openById|Sheets\.Spreadsheets/);
});
test('source returns original answers and private links, converts WIB correctly and skips the system response', () => {
  const {context,original,photoCol,candidate} = fixture();
  const data = context.snapshot_();
  assert.equal(data.headers.length,51);
  assert.equal(data.rows.length,1);
  const [row] = data.rows;
  assert.equal(row.row,3);
  assert.deepEqual(Array.from(row.values),candidate);
  assert.deepEqual(Array.from(row.uploads[photoCol]),[original]);
  assert.equal(row.time,'2026-12-18T17:15:00.000Z');
  assert.equal(row.birth,'2002-01-02');
});
test('a different spreadsheet is rejected before reading rows', () => {
  assert.throws(() => fixture('another-sheet').context.snapshot_(), /terikat/);
});
test('a background check skips an unchanged source and a requested refresh sends one full snapshot', () => {
  const {context} = fixture();
  let released = 0;
  context.LockService = {getScriptLock:() => ({tryLock:() => true, releaseLock:() => {released++;}})};
  const sent = [];
  let required = false;
  context.post_ = (action, data) => {sent.push([action,data]); return {required};};
  context.kirim_(false);
  required = true;
  context.kirim_(false);
  context.saatMendaftar();
  assert.deepEqual(sent.map(entry => entry[0]),['check','check','snapshot','snapshot']);
  assert.equal(sent[2][1].data.rows.length,1);
  assert.equal(released,3);
});
