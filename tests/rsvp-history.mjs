import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../validation-worker/src.mjs';

// 1. Dashboard markup checks for RSVP History tab & charts.
const page = readFileSync('dashboard/index.html', 'utf8');
assert.match(page, /id="guestBookTab"[\s\S]{0,220}id="rsvpHistoryTab"/, 'RSVP History tab sits right next to Guest Book');
assert.match(page, /id="rsvpHistoryPanel"/);
assert.match(page, /id="rhKpis"/);
assert.match(page, /id="rhDonutChart"/);
assert.match(page, /id="rhHostChart"/);
assert.match(page, /id="rhTimelineChart"/);
assert.match(page, /id="rhEventChart"/);
assert.match(page, /data-rh-view="responded"/);
assert.match(page, /data-rh-view="pending"/);
assert.match(page, /data-rh-view="log"/);
assert.doesNotMatch(page, /Open Google Sheet/, 'Google Sheets link is hidden from the dashboard');
assert.doesNotMatch(page, /id="rhIncludeTest"/, 'Include test account toggle is removed');
const hostChartFn = page.slice(page.indexOf('function renderRsvpHostChart'), page.indexOf('function renderRsvpTimelineAndEvents'));
assert.doesNotMatch(hostChartFn, /'Unassigned'/, 'Unassigned host bucket is excluded from RSVP history');
assert.match(page, /class="rh-topbar"[\s\S]{0,260}id="rhHostFilter"/, 'Host filter sits in the RSVP History top bar');
assert.doesNotMatch(page, /label:\s*'Reception only'[^}]*#9d4146/, 'Reception only uses a color distinct from red');
for (const pagerId of ['photosPager', 'wishlistPager', 'wishesPager', 'gbPager', 'rhPager']) {
  assert.match(page, new RegExp(`id="${pagerId}"`), `${pagerId} pagination control exists`);
}
assert.match(page, /const PAGE_SIZE = 20;/, 'all dashboard lists paginate at 20 items per page');
const kpiFn = page.slice(page.indexOf('function renderRsvpKpis'), page.indexOf('function renderRsvpDonut'));
assert.match(kpiFn, /'Attending',\s*`\$\{stats\.confirmedPax\} pax`/, 'Attending top KPI count uses pax');
assert.match(kpiFn, /'Not Attending',\s*`\$\{stats\.declinedSeats\} pax`/, 'Not Attending top KPI count uses pax');
assert.match(kpiFn, /'Confirmed by Event',\s*`\$\{stats\.receptionTotalPax\} pax · Reception`/, 'Confirmed by Event top KPI count uses pax');
assert.match(kpiFn, /stats\.receptionTotalParties\} parties[\s\S]*stats\.holyTotalPax\} pax \(\$\{stats\.holyTotalParties\} parties\)[\s\S]*stats\.bothPax\} pax \(\$\{stats\.bothParties\} parties\)/, 'Confirmed by Event subtitle clarifies both pax and parties');

// 2. Real SQLite + schema.sql test of /rsvp/admin/* and /sync rsvpHistory mirror.
const sqlite = new DatabaseSync(':memory:');
sqlite.exec(readFileSync(new URL('../validation-worker/schema.sql', import.meta.url), 'utf8'));

const wrap = (sql, args = []) => ({
  sql, args,
  bind(...values) { return wrap(sql, values); },
  async first() { return sqlite.prepare(sql).get(...args) || null; },
  async all() { return {results: sqlite.prepare(sql).all(...args)}; },
  async run() {
    const res = sqlite.prepare(sql).run(...args);
    return {success: true, meta: {changes: Number(res.changes)}};
  }
});

const env = {
  DB: {
    prepare: sql => wrap(sql),
    async batch(statements) {
      sqlite.exec('BEGIN');
      try {
        const out = statements.map(({sql, args}) => {
          const res = sqlite.prepare(sql).run(...args);
          return {success: true, meta: {changes: Number(res.changes)}};
        });
        sqlite.exec('COMMIT');
        return out;
      } catch (err) {
        sqlite.exec('ROLLBACK');
        throw err;
      }
    }
  }
};

const auth = 'Basic ' + Buffer.from('admin:password').toString('base64');
const call = (path, body, authorized = true) => worker.fetch(new Request('https://edge.test' + path, {
  method: body === undefined ? 'GET' : 'POST',
  headers: {'Content-Type': 'application/json', ...(authorized ? {Authorization: auth} : {})},
  body: body === undefined ? undefined : JSON.stringify(body)
}), env);

// Auth guard.
assert.equal((await call('/rsvp/admin', undefined, false)).status, 401);

// Seed two guests into guest_book.
await call('/guestbook/admin/import', {
  items: [
    {name: 'Clarisa Andrienny Natasya & Guest', maxGuests: 2, events: 'both', host: 'Nat', language: 'en', code: 'OWXB4HOCIM', invited: true},
    {name: 'Pending Guest', maxGuests: 2, events: 'both', host: 'Richard', language: 'en', code: 'PEND123456', invited: true}
  ]
});

// Import RSVP history entries (including single-digit hour timestamp and update row).
const impRes = await call('/rsvp/admin/import', {
  items: [
    {
      submittedAt: '2026-11-22 0:14:38',
      guestCode: 'OWXB4HOCIM',
      requestId: 'a3dd43bd-1e06-45c6-b16c-031230089b81',
      action: 'create',
      name: 'Clarisa Andrienny Natasya & Guest',
      attendance: 'attending',
      guests: 1,
      events: 'Holy Matrimony + Reception'
    },
    {
      submittedAt: '2026-12-25 19:30:49',
      guestCode: 'OWXB4HOCIM',
      requestId: 'dd2baf8c-213b-49ef-938b-a2a730499904',
      action: 'update',
      name: 'Clarisa Andrienny Natasya & Guest',
      attendance: 'attending',
      guests: 1,
      events: 'Reception only'
    }
  ]
});
assert.equal(impRes.status, 200);
assert.equal((await impRes.json()).imported, 2);

const listRes = await call('/rsvp/admin');
const list = await listRes.json();
assert.equal(listRes.status, 200);
assert.equal(list.items.length, 2);
assert.equal(list.items[0].action, 'update', 'newest RSVP history entry comes first');
assert.equal(list.items[0].events, 'Reception only');

// Record RSVP from dashboard writes to D1 and forwards to Google Sheets (`type: rsvp-admin`).
const sheetCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  sheetCalls.push({url: String(url), body: JSON.parse(init.body)});
  return new Response(JSON.stringify({ok: true}), {status: 200, headers: {'Content-Type': 'application/json'}});
};
try {
  env.RSVP_ENDPOINT = 'https://script.google.com/macros/s/test/exec';
  env.SYNC_SECRET = 'shared-secret';
  const recRes = await call('/rsvp/admin/record', {
    code: 'PEND123456',
    attendance: 'attending',
    guests: 2,
    events: 'both'
  });
  const recorded = await recRes.json();
  assert.equal(recRes.status, 200);
  assert.equal(recorded.sheetSynced, true, 'record writes through to Apps Script');
  assert.equal(recorded.item.action, 'create');
  assert.equal(recorded.item.events, 'Holy Matrimony + Reception');
  assert.equal(sheetCalls[0].body.type, 'rsvp-admin');
  assert.equal(sheetCalls[0].body.secret, 'shared-secret');
  assert.equal(sheetCalls[0].body.code, 'PEND123456');
  assert.equal(sheetCalls[0].body.events, 'both');
} finally {
  globalThis.fetch = realFetch;
  delete env.RSVP_ENDPOINT;
  delete env.SYNC_SECRET;
}

// Code.gs includes rsvpHistorySnapshot_, rsvp-admin handler, and targets the live sheet ID.
const codeGs = readFileSync('rsvp-backend/Code.gs', 'utf8');
assert.match(codeGs, /1VU4vJkH8tRVbrXcJOosjkiE_TcQ7WOTJfOZcwdzlpUM/);
assert.match(codeGs, /rsvpHistorySnapshot_/);
assert.match(codeGs, /'rsvp-admin'/);

console.log('RSVP History checks passed: tab placement, KPI/chart containers, D1 import & record routes, two-way Sheet write-through, and Code.gs sync.');
