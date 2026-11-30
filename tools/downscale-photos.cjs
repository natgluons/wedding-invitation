// Shrinks the displayed photos to their largest on-screen size. The reference
// list below is the source of truth: index.html keeps pointing at the new
// .webp files, so nothing depends on this script having run in the same step.
const fs = require('node:fs');
const {execFileSync} = require('node:child_process');

const magick = 'magick';
const QUALITY = 78;

const photos = [
  // Hero: full-bleed cover on a phone and desktop, keep a wide crop.
  {src: 'assets/before-prewed/20261120_214446078.jpg', out: 'assets/before-prewed/20261120_214446078.webp', max: 1800},
  // Portrait interlude and closing portrait: full-screen covers.
  {src: 'assets/before-prewed/IMG_20261120_212214.jpg', out: 'assets/before-prewed/IMG_20261120_212214.webp', max: 1800},
  // Archive tiles at most ~310px wide, so 1440 covers a 3x retina tile.
  {src: 'assets/before-prewed/1795070522637.jpg', out: 'assets/before-prewed/1795070522637.webp', max: 1440}
];

for (const photo of photos) {
  const before = fs.statSync(photo.src).size;
  execFileSync(magick, [photo.src, '-auto-orient', '-resize', `${photo.max}x${photo.max}>`,
    '-strip', '-quality', String(QUALITY), photo.out], {stdio: 'inherit'});
  const after = fs.statSync(photo.out).size;
  const dimensions = execFileSync(magick, ['identify', '-format', '%wx%h', photo.out]).toString();
  console.log(`${photo.src} -> ${photo.out} ${dimensions} ${Math.round(before/1024)}KB -> ${Math.round(after/1024)}KB`);
}
