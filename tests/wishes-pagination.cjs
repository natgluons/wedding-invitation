const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('main.js', 'utf8');
assert.match(source, /const WISHES_PER_PAGE = 5;/, 'each wishes page displays at most 5 wishes');

const start = source.indexOf('  async function fetchEdgeWishes');
const end = source.indexOf('\n\n  // After the takeover', start);
assert.ok(start >= 0 && end > start, 'the edge wishes fetcher exists');

const requestedOffsets = [];
const pages = [
  {wishes: Array.from({length: 10}, (_, index) => ({name: `Guest ${index + 1}`, message: `Wish ${index + 1}`})), total: 14, hasMore: true},
  {wishes: Array.from({length: 4}, (_, index) => ({name: `Guest ${index + 11}`, message: `Wish ${index + 11}`})), total: 14, hasMore: false}
];

const context = {
  config: {cameraEndpoint: 'https://edge.test'},
  inviteCode: 'GUESTCODE01',
  WISHES_PAGE: 10,
  URL,
  AbortController,
  window: {
    setTimeout,
    clearTimeout
  },
  fetch: async (url) => {
    const offset = Number(new URL(url).searchParams.get('offset'));
    requestedOffsets.push(offset);
    return {ok: true, json: async () => pages.shift()};
  }
};

vm.createContext(context);
vm.runInContext(`${source.slice(start, end)}\nthis.result = fetchEdgeWishes();`, context);

// Verify renderWishes paginates all wishes at max 5 per page and extends to new pages when new wishes arrive.
const renderStart = source.indexOf('  function shuffleWishes');
const renderEnd = source.indexOf('\n\n  // The guestbook feed:', renderStart);
assert.ok(renderStart >= 0 && renderEnd > renderStart, 'renderWishes exists');

function makeNode() {
  return {
    textContent: '', hidden: false, disabled: false, className: '',
    classList: {add() {}}, children: [],
    append(...items) { this.children.push(...items); }
  };
}
const wishList = makeNode();
const wishesEmpty = makeNode();
const wishesPagination = makeNode();
const wishPrev = makeNode();
const wishNext = makeNode();
const wishPageIndicator = makeNode();

const renderCtx = {
  WISHES_PER_PAGE: 5,
  latestWishes: [],
  wishPage: 0,
  seenWishes: new Set(),
  prefersReducedMotion: () => true,
  formatWishDate: () => '25 Dec 2026',
  format: (template, vars) => template.replace('{page}', vars.page).replace('{pages}', vars.pages),
  t: () => 'Page {page} of {pages}',
  wishList, wishesEmpty, wishesPagination, wishPrev, wishNext, wishPageIndicator,
  document: {createElement: () => makeNode()}
};
vm.createContext(renderCtx);
vm.runInContext(source.slice(renderStart, renderEnd), renderCtx);

// 14 wishes -> 3 pages (5, 5, 4).
const initial14 = Array.from({length: 14}, (_, i) => ({name: `Guest ${i + 1}`, message: `Message ${i + 1}`}));
renderCtx.renderWishes(initial14);
assert.equal(renderCtx.latestWishes.length, 14, 'all 14 wishes are loaded');
assert.equal(wishList.children.length, 5, 'page 1 shows at most 5 wishes');
assert.equal(wishesPagination.hidden, false, 'pagination is visible for > 5 wishes');
assert.equal(wishPageIndicator.textContent, 'Page 1 of 3');

// Page 3 shows remaining 4 wishes.
renderCtx.wishPage = 2;
wishList.children = [];
renderCtx.renderWishes();
assert.equal(wishList.children.length, 4, 'page 3 shows the remaining 4 wishes');
assert.equal(wishPageIndicator.textContent, 'Page 3 of 3');

// 2 new wishes arrive (16 total) -> extends to Page 4 (5, 5, 5, 1) without losing current page!
const updated16 = initial14.concat([
  {name: 'New Guest 15', message: 'Congrats 15!'},
  {name: 'New Guest 16', message: 'Congrats 16!'}
]);
wishList.children = [];
renderCtx.renderWishes(updated16, {preservePage: true});
assert.equal(renderCtx.latestWishes.length, 16, 'all 16 wishes are stored');
assert.equal(wishList.children.length, 5, 'page 3 now holds 5 wishes');
assert.equal(wishPageIndicator.textContent, 'Page 3 of 4', 'new wishes automatically extend to page 4');

renderCtx.wishPage = 3;
wishList.children = [];
renderCtx.renderWishes();
assert.equal(wishList.children.length, 1, 'page 4 holds the 16th wish');
assert.equal(wishPageIndicator.textContent, 'Page 4 of 4');

context.result.then((result) => {
  assert.equal(result.wishes.length, 14, 'every server page is included');
  assert.deepEqual(requestedOffsets, [0, 10], 'the next page starts after the prior page');
  assert.equal(result.total, 14);
  assert.equal(result.hasMore, false);
  console.log('wishes-pagination: ok');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
