// Checks that the two camera times are read from the Settings tab, that a
// time without an offset is treated as Jakarta time, and that an unusable pair
// is refused instead of guessing.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

const plain = value => (value === null ? null : JSON.parse(JSON.stringify(value)));

// Settings values are read from the populated box only. A stray edit far down
// the tab makes getDataRange() return thousands of empty rows, which is what
// made every sync fail after the couple touched a cell in row 13.
function settingsSheet(rows) {
  return {
    getLastRow: () => rows.reduce((last, values, index) => (values.some(value => value !== '') ? index + 1 : last), 0),
    getLastColumn: () => Math.max(...rows.map(values => values.length), 1),
    getRange: (row, column, height = 1, width = 1) => ({
      getValues: () => Array.from({length: height}, (_, offset) => {
        const source = rows[row - 1 + offset] || [];
        return Array.from({length: width}, (_, columnOffset) => source[column - 1 + columnOffset] ?? '');
      }),
      getValue: () => (rows[row - 1] || [])[column - 1] ?? ''
    })
  };
}

function load(rows) {
  const sheet = settingsSheet(rows);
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

// A cell formatted as a date but entered without a time arrives at midnight in
// the script's or spreadsheet's own zone, which is what the couple saw when
// `11/30/2026` was read as New York midnight. A bare date must mean 00:00 WIB.
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', new Date('2026-11-30T05:00:00.000Z')],
  ['Album reveal at', new Date('2026-11-30T05:00:00.000Z')]
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-30T05:00:00.000Z',
  revealAt: '2026-11-30T05:00:00.000Z'
}, 'equal date cells sync unchanged, because anything before the opening is what must be refused');
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', new Date('2026-11-30T12:00:00.000Z')],
  ['Album reveal at', new Date('2026-12-01T05:00:00.000Z')]
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-30T12:00:00.000Z',
  revealAt: '2026-12-01T05:00:00.000Z'
}, 'a Date cell keeps its instant, so a real time is not shifted, while a midnight cell is read as its calendar day in Jakarta');
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2026-11-30'],
  ['Album reveal at', '2026-12-01']
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-29T17:00:00.000Z',
  revealAt: '2026-11-30T17:00:00.000Z'
}, 'a bare date string is midnight Jakarta');
// An equal pair is what the couple entered (`21:00` and `21:00:01`, or two date
// cells); it must still sync instead of silently keeping the fallback times.
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2026-11-30 21:00'],
  ['Album reveal at', '2026-11-30 21:00']
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-30T14:00:00.000Z',
  revealAt: '2026-11-30T14:00:00.000Z'
}, 'an album reveal equal to the opening is allowed');
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2026-11-30 21:00'],
  ['Album reveal at', '2026-11-30 21:00:01']
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-30T14:00:00.000Z',
  revealAt: '2026-11-30T14:00:01.000Z'
}, 'one second later is accepted, so a near-identical pair needs no second edit');
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2026-11-30 19:00'],
  ['Album reveal at', '2026-11-30 21:00']
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-30T12:00:00.000Z',
  revealAt: '2026-11-30T14:00:00.000Z'
}, 'a time on the same day is allowed, so the album can open later that evening');

for (const [label, rows] of [
  ['missing rows', [['Setting', 'Value'], ['Invitation URL', 'https://example.test/']]],
  ['empty values', [['Setting', 'Value'], ['Camera opens at', ''], ['Album reveal at', '']]],
  ['unreadable text', [['Setting', 'Value'], ['Camera opens at', 'tonight'], ['Album reveal at', 'later']]],
  ['reveal before open', [['Setting', 'Value'], ['Camera opens at', '2027-01-17 21:00'], ['Album reveal at', '2027-01-17 18:30']]],
  ['Date cells out of order', [['Setting', 'Value'], ['Camera opens at', new Date('2027-01-17T14:00:00.000Z')], ['Album reveal at', new Date('2027-01-17T11:30:00.000Z')]]]
]) {
  assert.equal(load(rows)('cameraScheduleSnapshot_()'), null, label + ' must not send a schedule');
}

// A tab someone touched in row 2000 must still be readable: only the cells that
// hold data are read, so the range cannot exceed the sheet limits.
{
  const rows = [['Setting', 'Value'], ['Camera opens at', '2027-01-17 18:30'], ['Album reveal at', '2027-01-17 21:00']];
  const sparse = settingsSheet(rows);
  sparse.getLastRow = () => 5000000;
  const context = vm.createContext({PropertiesService: {getScriptProperties: () => ({})}});
  vm.runInContext(fs.readFileSync('rsvp-backend/Code.gs', 'utf8'), context);
  vm.runInContext('getSheet_ = () => __settings;', context);
  context.__settings = sparse;
  const read = vm.runInContext('rows_(__settings)', context);
  assert.equal(read.length, 3, 'only populated rows are read, even when the sheet advertises millions');
}

console.log('Camera schedule checks passed: Settings parsing, Jakarta default for bare dates and times, explicit offsets, date cells, same-day times, populated-row reads, and refusal of unusable pairs.');
