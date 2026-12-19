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
assert.match(page, /id="handBackButton"/);assert.match(page, /id="wishlistForm"/);
assert.match(page, /id="giftName"/);
assert.match(page, /id="giftPrice"/);
assert.match(page, /id="giftLink"/);
assert.match(page, /id="giftImage"/);
assert.match(page, /id="giftDescription"/);
assert.match(page, /id="giftTemplate"/);
const fieldOrder = ['giftName', 'giftImage', 'giftPrice', 'giftLink', 'giftDescription']
  .map(id => page.indexOf(`for="${id}"`));
assert.ok(fieldOrder.every((position, index) => position >= 0 && (index === 0 || position > fieldOrder[index - 1])),
  'the gift form fields follow the requested order');
assert.match(page, /Price or note \(optional\)/);
assert.match(page, /Link \(optional\)/);
assert.match(page, /Description \(optional\)/);
assert.match(page, /id="giftLink"[^>]*placeholder="Optional"/);
assert.match(page, /id="giftDescription"[^>]*placeholder="Optional"/);
for (const action of ['edit', 'hide', 'release', 'remove', 'up', 'down']) {
  assert.match(page, new RegExp(`data-action="${action}"`), `the dashboard offers ${action}`);
}
assert.doesNotMatch(page, /data-action="claim"|wishlist\/admin\/claim/);
assert.match(page, /release\.disabled = !item\.claimed/, 'release is disabled until a guest claims the gift');
assert.match(page, /Gifts can only be claimed using an invitation link with an invite code/);
assert.match(page, /giftCount\.textContent = `\$\{gifts\.length\} gift[\s\S]{0,100}\(\$\{claimed\} of \$\{gifts\.length\} claimed\)`/,
  'the gift summary includes the claimed count');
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

// Gift pictures are copied, resized and served by us instead of hotlinked from
// the shop, so a CDN change cannot leave a broken frame on the invitation.
assert.match(page, /id="copyImagesButton"/, 'the couple can fill in copies for the imported list');
assert.match(page, /\/wishlist\/admin\/image-source/, 'the Worker downloads the original, because a browser fetch is blocked by CORS');
assert.match(page, /createImageBitmap/, 'the picture is really resized, not just proxied');
assert.match(page, /image\/webp/, 'the copy is WebP');
assert.match(page, /const IMAGE_MAX_EDGE = 900/, 'the copy fits a phone-sized card');
assert.match(page, /Math\.min\(1, IMAGE_MAX_EDGE/, 'a small picture is never enlarged');
assert.match(page, /\/wishlist\/admin\/image\?id=/, 'the resized bytes are stored on the Worker');
assert.match(page, /pictureChanged/, 'a new picture is copied as part of the save, not by a separate step');
assert.match(page, /data-action="copy"/, 'a failed copy can be retried on its own');
assert.match(page, /Still loading from the shop/, 'the row says whether guests load our copy');
assert.doesNotMatch(page, /img\.src = pictureSource/, 'the thumbnail never hotlinks the shop link being replaced');
assert.doesNotMatch(page, /object-fit: contain/, 'gift thumbnails are cropped, not letterboxed');
// The guest page prefers the stored copy and keeps the original link only when
// no copy exists yet.
const guest = fs.readFileSync('wishlist.js', 'utf8');
assert.match(guest, /gift\.imagePath/, 'the guest page asks for the stored copy');
assert.match(guest, /stored \|\|/, 'an uncopied gift still shows its original link');
assert.match(guest, /new URL\(gift\.imagePath, base/, 'the path is resolved against the Worker origin');

// The Worker side: a public read of our own copy, an authenticated download,
// and an authenticated store, with the store cleaning up the old object.
assert.match(worker, /path\.startsWith\('\/wishlist\/image\/'\)/, 'the copy has its own public route');
assert.match(worker, /'Cache-Control':'public, max-age=31536000, immutable'/, 'the copy is cached hard');
assert.match(worker, /isPrivateHost/, 'a pasted link cannot probe the local network');
assert.match(worker, /fetchWishlistImage/, 'one download path enforces the size and type limits');
assert.match(worker, /storeWishlistImage/, 'one store path keeps the row and the bucket in step');

// Words of Love is its own tab: the full guestbook, moderation, paging and a
// separate takeover, because the sheet can own the wishes and not the gifts.
assert.match(page, /id="wishesTab"[^>]*aria-controls="wishesPanel"/);
assert.match(page, /id="wishesPanel"/);
assert.match(page, /id="wishFeed"/);
assert.match(page, /id="wishesSourceNote"/);
assert.match(page, /id="takeOverWishesButton"/);
assert.match(page, /id="handBackWishesButton"/);
assert.match(page, /id="wishesMore"/);
assert.match(worker, /path==='\/wishes' && request\.method==='GET'/, 'the guest feed has an edge route');
assert.match(worker, /path==='\/wishes' && request\.method==='POST'/, 'a wish is written at the edge');
assert.match(worker, /path==='\/wishes\/admin'/);
assert.match(worker, /mirrorWishesStatements/, 'the sheet guestbook is mirrored while it owns it');

// Guests: the last sheet tab to move. Everything the Guests tab did lives in
// the dashboard, and the RSVP follows because the sheet lookup cannot find a
// guest only the dashboard knows.
assert.match(page, /id="guestsTab"[^>]*aria-controls="guestsPanel"/);
assert.match(page, /id="guestsPanel"/);
assert.match(page, /id="guestForm"/);
for (const id of ['guestName', 'guestSeats', 'guestCategory', 'guestLang', 'guestLikely', 'guestDefinite', 'guestShared', 'guestSummary', 'guestCategoryTable', 'guestRsvpTable', 'guestRsvpEvents', 'guestRsvpOver', 'guestRoster', 'guestRosterWrap', 'guestSearch', 'guestStatus', 'takeOverGuestsButton', 'handBackGuestsButton']) {
  assert.match(page, new RegExp(`id="${id}"`), `the guest tab has ${id}`);
}
assert.match(page, /\/guests\/admin\/save/);
assert.match(page, /\/guests\/admin\/remove/);
assert.match(page, /\/guests\/admin\/source/);
assert.match(page, /Copy link/);
assert.match(page, /Copy message/);
// The Guests tab copies the spreadsheet's table form: the roster table beside
// the two summary tables the couple already used.
for (const label of ['Ringkasan Kategori Tamu', 'Ringkasan RSVP', 'Kategori Tamu', 'Jumlah Undangan',
  'Jumlah Orang yang Diundang', 'Mungkin Tidak Datang', 'Konfirmasi Tidak Datang',
  'Total yang Mungkin Datang', 'Minus Mungkin Tidak Datang', 'Undangan RSVP', 'Orang RSVP Hadir',
  'RSVP / Total', 'RSVP / Shared', 'Hadir / Max (RSVP)', 'Hadir / Expected (RSVP)',
  'Likely Not', 'Definitely Not', 'Holy Mat', 'Invitation link']) {
  assert.match(page, new RegExp(label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')), `the guests UI keeps the label ${label}`);
}
assert.match(page, /function guestRow\(guest, editable\)/, 'each guest is a table row');
assert.match(page, /toggleGuestShared/, 'the Share column is editable from the table');
assert.match(page, /RSVP Reception:/, 'the RSVP table keeps the event totals');
assert.match(page, /is-over/, 'a side over its expected count is highlighted');
assert.match(page, /Over expected:/, 'the table names the sides that are over expected');
assert.match(page, /<option value="revoked">Revoked<\/option>/, 'revoked rows stay reachable through their own filter');
assert.doesNotMatch(page, /Invited to Holy Matrimony|guestHolyMat/, 'the unused Holy Matrimony invite flag is gone');
assert.match(worker, /respondedExpected/, 'the summary computes the sheet\'s Expected RSVP rate');
assert.match(worker, /respondedMax/, 'the summary computes the sheet\'s Max RSVP rate');
assert.match(worker, /g\.revoked=0/, 'the default roster hides revoked rows');
assert.match(page, /config\.siteUrl/, 'links are built from the public invitation address');
assert.match(worker, /path==='\/guests\/admin'/);
assert.match(worker, /path==='\/rsvp' && request\.method==='POST'/, 'the RSVP write moves to the Worker');
assert.match(worker, /mirrorGuestStatements/, 'the sheet guest list is mirrored while it owns it');
assert.match(worker, /guestsKept/, 'an empty Guests tab never erases the whitelist');
const mainJs = fs.readFileSync('main.js', 'utf8');
assert.match(mainJs, /submitRsvp/, 'the invitation page routes the RSVP to whoever owns the guest list');
assert.match(mainJs, /mirror\.rsvpSource === 'edge'/, 'the mirror says who owns the RSVP');
console.log('Dashboard checks passed: photo, wishlist, wishes and guests tabs, guest list and RSVP controls, gift picture copies, guestbook moderation, sheet-owner guards, and schema safety.');
