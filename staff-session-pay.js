'use strict';
const WAHID = 'Hotel Grand Wahid';
const isWahid = place => /\bwahid\b/i.test(place || '');
const wibDate = new Intl.DateTimeFormat('en-CA',{timeZone:'Asia/Jakarta',year:'numeric',month:'2-digit',day:'2-digit'});
const reasons = ['Anak izin', 'Klub libur', 'Tidak ada murid'];

// Use the dated assignment. An unregistered pupil can only be confirmed by the Owner.
function sessionPay(record, plans, attendanceBySession, start=record.mulai, end=record.selesai) {
 const matching = plans.filter(s => s.tanggal === record.tanggal && s.mulai === record.mulai && s.selesai === record.selesai);
 const linked = matching.filter(s => (record.sourceIds || [record.sourceId]).includes(String(s.id)));
 const candidates = linked.length ? linked : matching;
 if (record.lokasi ? !isWahid(record.lokasi) : !candidates.length || !candidates.every(s => isWahid(s.lokasi))) return null;
 const sessions = plans.filter(s => isWahid(s.lokasi) && !s.regularFixedRetired && s.tanggal === record.tanggal && s.mulai < end && start < s.selesai);
 const open = sessions.filter(s => s.statusSesi !== 'Libur');
 if (sessions.length && !open.length) {
  const detail = [...new Set(sessions.map(s => s.alasanLibur).filter(Boolean))].join(', ');
  return {reason: 'Klub libur' + (detail ? ' · ' + detail : '')};
 }
 if (record.ownerManaged || record.verifiedBy || record.ownerVerified) {
  if (record.status === 'Hadir melatih') return {reason: ''};
  if (record.status === 'Hadir menunggu murid') return {reason: record.noTeachingReason || 'Tidak ada murid'};
  return null;
 }
 const entries = open.flatMap(s => attendanceBySession.get(String(s.id)) || []);
 if (entries.some(r => r.status === 'Hadir')) return {reason: ''};
 if (record.noTeachingReason) return {reason: record.noTeachingReason};
 const expected = open.flatMap(s => (s.atletIds || []).map(id => [String(s.id),String(id)]));
 const allMarked = expected.length && expected.every(([sid,id]) => (attendanceBySession.get(sid) || []).some(r => String(r.atletId) === id));
 if (allMarked) return {reason: entries.every(r => r.status === 'Izin') ? 'Anak izin' : 'Tidak ada murid hadir'};
 if (!expected.length) return {reason: 'Tidak ada murid terdaftar pada sesi'};
 return {reason: 'Belum ada absensi anak Hadir', pending: true};
}

// A single photo/GPS submission may include multiple hours. Count the arrival once.
function dailyArrivals(records, plans) {
 const byDay = new Map();
 for (const r of records) {
  if (!r.checkInId || !Number.isFinite(Date.parse(r.reportedAt))) continue;
  const arrival = new Date(r.reportedAt);
  const localDay = wibDate.format(arrival);
  if (localDay !== r.tanggal || r.originalStaffId && r.staffId !== r.originalStaffId || r.ownerManaged && !r.originalStaffId) continue;
  const current = byDay.get(localDay);
  if (!current || arrival.getTime() < current.time) byDay.set(localDay,{time:arrival.getTime(),record:r});
 }
 return [...byDay].sort(([a],[b]) => b.localeCompare(a)).map(([tanggal,{time,record}]) => {
  const starts = plans.filter(s => {
   if (s.tanggal !== tanggal || s.regularFixedRetired) return false;
   return s.statusSesi === 'Libur' ? isWahid(s.lokasi) : s.atletIds?.length;
  }).map(s => s.mulai);
  starts.push(...records.filter(r => r.tanggal === tanggal && r.checkInId).map(r => r.mulai));
  const first = starts.sort()[0];
  const seconds = Math.floor((Date.parse(tanggal+'T'+first+':00+07:00')-time)/1000);
  return {tanggal, mulai:first, reportedAt:record.reportedAt, early:seconds>=600, checkInId:record.checkInId};
 });
}
module.exports = {WAHID,isWahid,reasons,sessionPay,dailyArrivals};
