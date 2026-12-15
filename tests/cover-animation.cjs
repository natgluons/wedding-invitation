// The cover's letter opening is a CSS flip plus a rising card. In WebKit the
// flipped flap keeps painting its back face — the parent's drop-shadow filter
// flattens the 3D context and the culling that hides it in Chrome does not
// happen — so the opened flap must be faded out as well as rotated. Without
// that the flap sits over the letter and the guest never sees their name.
const assert = require('node:assert/strict');
const fs = require('node:fs');

const styles = fs.readFileSync('styles.css', 'utf8');

// Every declaration block for one selector, joined: the letter's opened state
// is split across the base rules and the later refinement block.
const rules = (selector) => {
  const pattern = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const matches = [...styles.matchAll(new RegExp(`(?:^|\\n)${pattern}\\s*\\{([^}]*)\\}`, 'g'))];
  return matches.map((match) => match[1]).join('\n');
};

const closed = rules('.envelope-flap');
assert.ok(closed, '.envelope-flap rule is present');
assert.match(closed, /transform-origin:\s*50%\s*0/, 'the flap folds from its top edge');
// The opened state animates opacity, so it has to be in the transition list.
assert.match(closed, /transition:[^;]*opacity/, 'the flap transitions its opacity');

const opened = rules('.envelope.is-opening .envelope-flap');
assert.ok(opened, 'the opened flap rule is present');
assert.match(opened, /transform:\s*rotateX\(179deg\)/, 'the flap still folds back');
assert.match(opened, /opacity:\s*0/, 'the opened flap fades out instead of relying on backface culling');

// The card has to rise out of the envelope on the same click.
const card = rules('.envelope.is-opening .letter-peek');
assert.ok(card, 'the opened letter rule is present');
assert.match(card, /translateY\(-\d+%\)/, 'the letter rises');
assert.match(card, /height:\s*1[0-9]{2}%/, 'the letter grows as it rises');

console.log('cover-animation: ok');
