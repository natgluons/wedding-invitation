// Checks the private dashboard page: two tabs, the wishlist controls, and the
// rule that a list still owned by the sheet cannot be edited from here.
const assert = require('node:assert/strict');
const fs = require('node:fs');

const page = fs.readFileSync('album-admin/index.html', 'utf8');
const worker = fs.readFileSync('validation-worker/src.mjs', 'utf8');

// The page is now a dashboard, not just the album.
assert.match(page, /<h1>Wedding Dashboard<\/h1>/);
assert.match(page, /role="tablist"/);
assert.match(page, /id="photosTab"/);
assert.match(page, /id="wishlistTab"/);
assert.match(page, /id="photosPanel"/);
assert.match(page, /id="wishlistPanel"/);
assert.match(page, /aria-controls="wishlistPanel"/);
// The photo tools must not have been lost in the restructure.
assert.match(page, /id="dropzone"/);
assert.match(page, /id="photoGrid"/);
assert.match(page, /data-action="remove"/);
assert.doesNotMatch(page, /data-action="approve"|Approve|awaiting approval/);

// Wishlist controls: takeover, hand-back, an edit form and per-gift actions.
assert.match(page, /id="takeOverButton"/);
assert.match(page, /id="handBackButton"/);
assert.match(page, /id="wishlistForm"/);
assert.match(page, /id="giftName"/);
assert.match(page, /id="giftPrice"/);
assert.match(page, /id="giftLink"/);
assert.match(page, /id="giftImage"/);
assert.match(page, /id="giftDescription"/);
assert.match(page, /id="giftTemplate"/);
for (const action of ['edit', 'hide', 'release', 'remove', 'up', 'down']) {
  assert.match(page, new RegExp(`data-action="${action}"`), `the dashboard offers ${action}`);
}
assert.match(page, /class="gift-handle"[^>]*draggable="true"/, 'each gift has a drag handle');
assert.match(page, /\/wishlist\/admin\/save/);
assert.match(page, /\/wishlist\/admin\/reorder/, 'the order is saved to the Worker');
assert.match(page, /\/wishlist\/admin\/remove/);
assert.match(page, /\/wishlist\/admin\/release/);
assert.match(page, /\/wishlist\/admin\/source/);
// Ordering has to work without a mouse, so the arrows and the handle's arrow
// keys are the real controls and dragging is only the extra.
assert.match(page, /addEventListener\('keydown',[\s\S]{0,200}ArrowUp/, 'the handle reorders from the keyboard');
assert.match(page, /up\.disabled = index === 0/, 'the first gift cannot move up');
assert.match(page, /down\.disabled = index === gifts\.length - 1/, 'the last gift cannot move down');
// The claiming guest's name is shown; the raw hash must not be rendered.
assert.match(page, /item\.claimedBy/, 'the claim line names the guest');
assert.doesNotMatch(page, /claimedByHash/);
// A database that has not run the schema must not lock the couple out of the
// photo tools, so the wishlist refresh swallows its own errors.
assert.match(page, /if \(error\.status === 401\) throw error;/);
// `hidden` must beat the grid display of the tabs' contents.
assert.match(page, /\[hidden\] \{ display: none !important; \}/);

// The Worker refuses dashboard edits while the sheet owns the list, so a save
// that would be erased by the next sync fails instead of pretending to work.
for (const route of ['save', 'remove', 'release', 'reorder']) {
  const block = worker.slice(worker.indexOf(`/wishlist/admin/${route}'`), worker.indexOf(`/wishlist/admin/${route}'`) + 700);
  assert.match(block, /wishlistSource\(env\)\)!=='edge'/, `${route} requires the edge wishlist`);
}
assert.match(worker, /if\(!count\?\.n\) return reply\(\{ok:false,error:'The local wishlist is empty; let one sheet sync run first'\},409\)/);
console.log('Dashboard checks passed: photo and wishlist tabs, wishlist form and actions, sheet-owner guard, and schema safety.');
