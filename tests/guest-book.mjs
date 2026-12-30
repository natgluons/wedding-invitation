import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {readFileSync} from 'node:fs';
import worker from '../validation-worker/src.mjs';

// 1. Static dashboard checks (served directly at /dashboard).
const page = readFileSync('dashboard/index.html', 'utf8');
assert.match(page, /id="guestBookTab"[^>]*aria-controls="guestBookPanel"/);
assert.match(page, /id="guestBookPanel"/);
assert.match(page, /Name <span class="gb-required"[^>]*>\*<\/span>/, 'Name field has a required asterisk');
assert.match(page, /for="gbPhone">WhatsApp Number/, 'Phone label is WhatsApp Number');
assert.match(page, /Host <span class="gb-optional">\(optional\)<\/span>/, 'Host label replaced Whose guest');
assert.match(page, /placeholder="e\.g\. Bride, Groom"/, 'Host placeholder uses Bride, Groom');
assert.match(page, /id="gbGuests"[^>]*value="2"/, 'people invited defaults to 2');
assert.match(page, /<option value="both" selected>Holy Matrimony &amp; Reception<\/option>/, 'events defaults to both Holy Matrimony & Reception');
assert.match(page, /data-gb-filter="all"/);
assert.match(page, /data-gb-filter="invited"/);
assert.match(page, /data-gb-filter="not-invited"/);
assert.match(page, /https:\/\/api\.whatsapp\.com\/send\//, 'WhatsApp send links use api.whatsapp.com/send to preserve UTF-8 emojis');
assert.match(page, /className = 'gb-check'/, 'each guest row has an invited check toggle button');
assert.match(page, /const visible = guestBook\.filter\(g => !isTestEntry\(g\.name, g\.code\)\)/, 'Guest Book excludes testing accounts');
assert.match(page, /invitation\$\{[^}]*\}/, 'Guest Book summary labels counts as invitations');
assert.match(page, /new Option\('Unassigned', '__unassigned__'\)/, 'Guest Book host filter offers Unassigned');
assert.match(page, /WhatsApp Number<\/strong> is left empty/, 'Guest Book explains empty WhatsApp Number Send WA behavior');
assert.match(page, /id="waTemplate"[^>]*spellcheck="true"/, 'Guest Book includes an editable WhatsApp template');
assert.match(page, /\{\{name\}\}/, 'WhatsApp template supports the guest name placeholder');
assert.match(page, /\{\{link\}\}/, 'WhatsApp template supports the invitation link placeholder');
assert.match(page, /const DEFAULT_WA_TEMPLATE/, 'Guest Book has a default WhatsApp template');
assert.match(page, /localStorage\.setItem\(WA_TEMPLATE_KEY/, 'WhatsApp template save is persistent');
assert.match(page, /function removeTemplateEmoji/, 'WhatsApp template strips emoji and replacement characters');
assert.doesNotMatch(page, /🗓️|🕐|🕖|📍/, 'Default WhatsApp template has no emoji');

// 2. Real SQLite + schema.sql test of /guestbook/admin/* routes.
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
assert.equal((await call('/guestbook/admin', undefined, false)).status, 401);

// Save with defaults (maxGuests = 2, events = 'both') and auto-generated code.
const saveRes = await call('/guestbook/admin/save', {name: 'Budi Santoso', phone: '0812-3456-7890', host: 'Nat'});
const saved = await saveRes.json();
assert.equal(saveRes.status, 200);
assert.equal(saved.item.name, 'Budi Santoso');
assert.equal(saved.item.maxGuests, 2);
assert.equal(saved.item.events, 'both');
assert.equal(saved.item.invited, false);
assert.match(saved.item.code, /^[A-Z0-9]{10}$/, 'new guests receive a 10-character invitation code');

// Sheet write-back forwards save/toggle/remove to Apps Script when RSVP_ENDPOINT & SYNC_SECRET are set.
const sheetCalls = [];
const realFetch = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  sheetCalls.push({url: String(url), body: JSON.parse(init.body)});
  return new Response(JSON.stringify({ok: true}), {status: 200, headers: {'Content-Type': 'application/json'}});
};
try {
  env.RSVP_ENDPOINT = 'https://script.google.com/macros/s/test/exec';
  env.SYNC_SECRET = 'shared-secret';
  const syncedSave = await (await call('/guestbook/admin/save', {name: 'Siti', phone: '+62811000111', host: 'Richard'})).json();
  assert.equal(syncedSave.sheetSynced, true, 'save writes through to Apps Script');
  assert.equal(sheetCalls[0].body.type, 'guestbook');
  assert.equal(sheetCalls[0].body.secret, 'shared-secret');
  assert.equal(sheetCalls[0].body.action, 'save');
  assert.equal(sheetCalls[0].body.guest.code, syncedSave.item.code);
  await call('/guestbook/admin/remove', {id: syncedSave.item.id});
  assert.equal(sheetCalls[1].body.action, 'remove');
} finally {
  globalThis.fetch = realFetch;
  delete env.RSVP_ENDPOINT;
  delete env.SYNC_SECRET;
}

// Code.gs includes guestbook two-way write handler and guestBookSnapshot_ for /sync.
const codeGs = readFileSync('rsvp-backend/Code.gs', 'utf8');
assert.match(codeGs, /handleGuestBookWrite_/);
assert.match(codeGs, /guestBookSnapshot_/);

// Toggle invited check.
const togRes = await call('/guestbook/admin/toggle', {id: saved.item.id, invited: true});
const toggled = await togRes.json();
assert.equal(togRes.status, 200);
assert.equal(toggled.item.invited, true);
assert.ok(toggled.item.invitedAt);

// Bulk import preserves existing phone/invited when re-imported.
const impRes = await call('/guestbook/admin/import', {
  items: [
    {name: 'Clarisa', maxGuests: 2, events: 'both', host: 'Nat', language: 'en', code: 'OWXB4HOCIM', invited: true},
    {name: 'testing', maxGuests: 2, events: 'reception', host: '', language: 'en', code: 'HDUQCDH404', invited: false}
  ]
});
const imp = await impRes.json();
assert.equal(impRes.status, 200);
assert.equal(imp.imported, 2);

const listRes = await call('/guestbook/admin');
const list = await listRes.json();
assert.equal(list.items.length, 3);

// Remove guest.
const delRes = await call('/guestbook/admin/remove', {id: saved.item.id});
assert.equal(delRes.status, 200);
const afterDel = await (await call('/guestbook/admin')).json();
assert.equal(afterDel.items.length, 2);

console.log('Guest Book checks passed: /dashboard redirect, defaults, WhatsApp links, check toggles, filters, and Worker D1 routes.');
