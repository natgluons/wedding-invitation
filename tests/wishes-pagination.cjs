const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const source = fs.readFileSync('main.js', 'utf8');
const start = source.indexOf('  async function fetchEdgeWishes');
const end = source.indexOf('\n\n  // After the takeover', start);
assert.ok(start >= 0 && end > start, 'the edge wishes fetcher exists');

const requestedOffsets = [];
const pages = [
  {wishes: Array.from({length: 10}, (_, index) => ({message: `Wish ${index + 1}`})), total: 12, hasMore: true},
  {wishes: [{message: 'Wish 11'}, {message: 'Wish 12'}], total: 12, hasMore: false}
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

context.result.then((result) => {
  assert.equal(result.wishes.length, 12, 'every server page is included');
  assert.deepEqual(requestedOffsets, [0, 10], 'the next page starts after the prior page');
  assert.equal(result.total, 12);
  assert.equal(result.hasMore, false);
  console.log('wishes-pagination: ok');
}).catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
