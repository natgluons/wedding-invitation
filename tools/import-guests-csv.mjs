#!/usr/bin/env node
// Imports guests from the exported Google Sheet CSV into the dashboard's
// private Guest Book table via POST /guestbook/admin/import.
//
// Usage:
//   node tools/import-guests-csv.mjs [path/to/Guests.csv] [--staging]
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
const csvPath = args.find(a => !a.startsWith('--')) || 'assets/others/wedding invitation backend - Guests.csv';
const endpoint = staging
  ? 'https://wedding-invitation-validation-staging.richardputra2910.workers.dev'
  : 'https://wedding-invitation-validation.richardputra2910.workers.dev';

const raw = fs.readFileSync(csvPath, 'utf8');
const rows = parseCSV(raw);
const headers = (rows[0] || []).map(h => h.trim().toLowerCase());
const col = (...names) => headers.findIndex(h => names.includes(h));

const idxName = col('name');
const idxMax = col('max guests', 'guests');
const idxHost = col('tamu siapa?', 'host', 'whose guest');
const idxLang = col('language', 'lang');
const idxShared = col('shared?', 'shared', 'invited');
const idxCode = col('code');
const idxPhone = col('phone', 'phone number', 'whatsapp');

if (idxName < 0) {
  console.error('Could not find Name column in CSV.');
  process.exit(1);
}

const now = Date.now();
const items = [];
for (let i = 1; i < rows.length; i++) {
  const r = rows[i];
  const name = String(r[idxName] || '').trim();
  if (!name || name.toUpperCase() === 'TOTAL') continue;
  const maxGuests = Number.parseInt(String(idxMax >= 0 ? r[idxMax] : ''), 10) || 2;
  const rawHost = String(idxHost >= 0 ? r[idxHost] : '').trim();
  const host = rawHost === '-' ? '' : rawHost;
  const language = String(idxLang >= 0 ? r[idxLang] : '').trim().toLowerCase() === 'id' ? 'id' : 'en';
  const sharedRaw = String(idxShared >= 0 ? r[idxShared] : '').trim().toLowerCase();
  const invited = sharedRaw === 'true' || sharedRaw === 'yes' || sharedRaw === '1';
  const code = String(idxCode >= 0 ? r[idxCode] : '').trim();
  const phone = String(idxPhone >= 0 ? r[idxPhone] : '').trim();
  items.push({
    name,
    phone,
    maxGuests,
    events: 'both',
    host,
    language,
    code,
    invited,
    createdAt: now - i * 1000
  });
}

console.log(`Parsed ${items.length} guests from ${csvPath} (${items.filter(x => x.invited).length} invited, ${items.filter(x => !x.invited).length} not invited).`);
if (args.includes('--dry-run')) {
  console.log('Sample:', items.slice(0, 3));
  process.exit(0);
}

const auth = 'Basic ' + Buffer.from(process.env.DASHBOARD_AUTH || 'admin:password').toString('base64');
const res = await fetch(`${endpoint}/guestbook/admin/import`, {
  method: 'POST',
  headers: {'Content-Type': 'application/json', Authorization: auth},
  body: JSON.stringify({items})
});
const data = await res.json().catch(() => null);
if (!res.ok || !data?.ok) {
  console.error('Import failed:', res.status, data);
  process.exit(1);
}
console.log(`Imported ${data.imported} guests into ${endpoint}.`);
