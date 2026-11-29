// Checks that the two camera times are read from the Settings tab, that a
// time without an offset is treated as Jakarta time, and that an unusable pair
// is refused instead of guessing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const plain = value => (value === null ? null : JSON.parse(JSON.stringify(value)));

function load(rows) {
  const sheet = {getDataRange: () => ({getValues: () => rows})};
  const context = vm.createContext({
    Utilities: {computeDigest: () => [], DigestAlgorithm: {SHA_256: 'sha'}, Charset: {UTF_8: 'utf8'}},
    SpreadsheetApp: {openById: () => ({})},
    PropertiesService: {getScriptProperties: () => ({})}
  });
  vm.runInContext(fs.readFileSync('rsvp-backend/Code.gs', 'utf8'), context);
  vm.runInContext('getSheet_ = () => __settings;', context);
  context.__settings = sheet;
  return expression => vm.runInContext(expression, context);
}

const run = load([
  ['Setting', 'Value'],
  ['Invitation URL', 'https://example.test/'],
  ['Camera opens at', '2027-01-17 18:30'],
  ['Album reveal at', '2027-01-17 21:00']
]);
assert.deepEqual(plain(run('cameraScheduleSnapshot_()')), {
  openAt: '2027-01-17T11:30:00.000Z',
  revealAt: '2027-01-17T14:00:00.000Z'
}, 'sheet times without an offset are Jakarta time');

assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2027-01-17T18:30:00+07:00'],
  ['Album reveal at', '2027-01-17T21:00:00+07:00']
])('cameraScheduleSnapshot_()')), {
  openAt: '2027-01-17T11:30:00.000Z',
  revealAt: '2027-01-17T14:00:00.000Z'
}, 'an explicit offset is respected');

const dateOpen = new Date('2027-01-17T11:30:00.000Z');
const dateReveal = new Date('2027-01-17T14:00:00.000Z');
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', dateOpen],
  ['Album reveal at', dateReveal]
])('cameraScheduleSnapshot_()')), {
  openAt: '2027-01-17T11:30:00.000Z',
  revealAt: '2027-01-17T14:00:00.000Z'
}, 'real date cells are accepted');

for (const [label, rows] of [
  ['missing rows', [['Setting', 'Value'], ['Invitation URL', 'https://example.test/']]],
  ['empty values', [['Setting', 'Value'], ['Camera opens at', ''], ['Album reveal at', '']]],
  ['unreadable text', [['Setting', 'Value'], ['Camera opens at', 'tonight'], ['Album reveal at', 'later']]],
  ['reveal before open', [['Setting', 'Value'], ['Camera opens at', '2027-01-17 21:00'], ['Album reveal at', '2027-01-17 18:30']]],
  ['same time', [['Setting', 'Value'], ['Camera opens at', '2027-01-17 18:30'], ['Album reveal at', '2027-01-17 18:30']]]
]) {
  assert.equal(load(rows)('cameraScheduleSnapshot_()'), null, label + ' must not send a schedule');
}

console.log('Camera schedule checks passed: Settings parsing, Jakarta default, explicit offsets, date cells, and refusal of unusable pairs.');
