#!/usr/bin/env node
// Imports RSVP History rows from the exported Google Sheet CSV into the
// dashboard's private rsvp_history table via POST /rsvp/admin/import.
//
// Usage:
//   node tools/import-rsvp-history-csv.mjs [path/to/RSVP-History.csv] [--staging] [--dry-run]
import fs from 'node:fs';

function parseCSV(text) {
  const rows = [];
  let row = [];
  let cell = '';
  let inQuotes = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (inQuotes) {
      if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; }
      else if (ch === '"') inQuotes = false;
      else cell += ch;
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(cell); cell = '';
    } else if (ch === '\r') {
      // ignore CR
    } else if (ch === '\n') {
      row.push(cell); rows.push(row); row = []; cell = '';
    } else {
      cell += ch;
    }
  }
  if (cell.length || row.length) { row.push(cell); rows.push(row); }
  return rows;
}

const args = process.argv.slice(2);
const staging = args.includes('--staging');
const csvPath = args.find(a => !a.startsWith('--')) || 'assets/others/wedding invitation backend - RSVP History.csv';
const endpoint = staging
  ? 'https://wedding-invitation-validation-staging.richardputra2910.workers.dev'
  : 'https://wedding-invitation-validation.richardputra2910.workers.dev';

const raw = fs.readFileSync(csvPath, 'utf8');
const rows = parseCSV(raw);
const headers = (rows[0] || []).map(h => h.trim().toLowerCase());
const col = (...names) => headers.findIndex(h => names.includes(h));

const idxTime = col('submitted at');
const idxCode = col('guest code', 'code');
const idxReq = col('request id');
const idxAction = col('action');
const idxName = col('name');
const idxAttendance = col('attendance');
const idxGuests = col('guests');
const idxEvents = col('events');
const idxNote = col('private note', 'message');
const idxInvitedAs = col('invited as');
const idxPage = col('page');

if (idxCode < 0 || idxAttendance < 0) {
  console.error('Could not find required Guest code / Attendance columns in CSV.');
  process.exit(1);
}

const items = [];
for (let i = 1; i < rows.length; i++) {
  const r = rows[i];
  const guestCode = String(r[idxCode] || '').trim();
  const attendance = String(r[idxAttendance] || '').trim();
  if (!guestCode || !['attending', 'not-attending'].includes(attendance)) continue;
  items.push({
    submittedAt: String(idxTime >= 0 ? r[idxTime] : '').trim(),
    guestCode,
    requestId: String(idxReq >= 0 ? r[idxReq] : '').trim(),
    action: String(idxAction >= 0 ? r[idxAction] : '').trim() === 'update' ? 'update' : 'create',
    name: String(idxName >= 0 ? r[idxName] : '').trim(),
    attendance,
    guests: Number.parseInt(String(idxGuests >= 0 ? r[idxGuests] : '0'), 10) || 0,
    events: String(idxEvents >= 0 ? r[idxEvents] : '').trim(),
    privateNote: String(idxNote >= 0 ? r[idxNote] : '').trim(),
    invitedAs: String(idxInvitedAs >= 0 ? r[idxInvitedAs] : '').trim(),
    page: String(idxPage >= 0 ? r[idxPage] : '').trim()
  });
}

console.log(`Parsed ${items.length} RSVP history rows from ${csvPath} (${items.filter(x => x.attendance === 'attending').length} attending, ${items.filter(x => x.attendance === 'not-attending').length} not attending).`);
if (args.includes('--dry-run')) {
  console.log('Sample:', items.slice(0, 3));
  process.exit(0);
}

const auth = 'Basic ' + Buffer.from(process.env.DASHBOARD_AUTH || 'admin:password').toString('base64');
const res = await fetch(`${endpoint}/rsvp/admin/import`, {
  method: 'POST',
  headers: {'Content-Type': 'application/json', Authorization: auth},
  body: JSON.stringify({items})
});
const data = await res.json().catch(() => null);
if (!res.ok || !data?.ok) {
  console.error('Import failed:', res.status, data);
  process.exit(1);
}
console.log(`Imported ${data.imported} RSVP history entries into ${endpoint}.`);
