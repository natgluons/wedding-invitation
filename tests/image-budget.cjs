// Guards the image budget: every photo the page ships must be scaled for its
// largest on-screen use, and every referenced asset must exist. Run after
// changing artwork; `node tools/downscale-photos.cjs` regenerates the sized
// copies of the three photos it owns.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');

const sources = ['index.html', 'styles.css', 'desktop.css', 'main.js', 'camera.js', 'asset-manifest.json'];
const referenced = new Set();
for (const file of sources) {
  const text = fs.readFileSync(file, 'utf8');
  for (const match of text.matchAll(/assets\/[^"'`)\s]+\.(?:webp|jpe?g|png|svg|ttf|mp3)/g)) referenced.add(match[0]);
}
const missing = [...referenced].filter(asset => !fs.existsSync(asset));
assert.deepEqual(missing, [], 'every referenced asset must exist');

const longEdge = asset => {
  const [width, height] = execFileSync('magick', ['identify', '-format', '%w %h', asset]).toString().split(' ').map(Number);
  return Math.max(width, height);
};

for (const photo of ['assets/before-prewed/20261120_214446078.webp', 'assets/before-prewed/IMG_20261120_212214.webp']) {
  assert.ok(longEdge(photo) <= 1600, photo + ' is a full-screen cover and needs no more than 1600px');
}
// Archive tiles are at most ~310px wide, so 1440px covers a 3x display.
assert.ok(longEdge('assets/before-prewed/1795070522637.webp') <= 1440, 'archive tiles stay within 1440px');
for (const photo of ['assets/before-prewed/20261120_214446078.webp', 'assets/before-prewed/IMG_20261120_212214.webp', 'assets/before-prewed/1795070522637.webp']) {
  assert.ok(fs.statSync(photo).size <= 340 * 1024, photo + ' stays under the 340 KB budget');
}

// Camera-original files must not ship once a sized copy replaced them.
for (const original of ['assets/before-prewed/20261120_214446078.jpg', 'assets/before-prewed/IMG_20261120_212214.jpg', 'assets/before-prewed/1795070522637.jpg']) {
  assert.equal(referenced.has(original), false, original + ' is replaced by its sized copy');
  assert.equal(fs.existsSync(original), false, original + ' must not ship');
}

console.log('Image budget passed: every referenced asset exists, covers stay within 1600px, tiles within 1440px, photos under 340 KB, and camera originals are gone.');
