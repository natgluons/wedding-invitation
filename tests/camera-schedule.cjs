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
  const appended = [];
  return {
    getLastRow: () => rows.reduce((last, values, index) => (values.some(value => value !== '') ? index + 1 : last), 0),
    getLastColumn: () => Math.max(...rows.map(values => values.length), 1),
    appendRow: values => { rows.push(values); appended.push(values); },
    getRange: (row, column, height = 1, width = 1) => ({
      getValues: () => Array.from({length: height}, (_, offset) => {
        const source = rows[row - 1 + offset] || [];
        return Array.from({length: width}, (_, columnOffset) => source[column - 1 + columnOffset] ?? '');
      }),
      getValue: () => (rows[row - 1] || [])[column - 1] ?? '',
      setNumberFormat: () => {}
    }),
    appended
  };
}

function load(rows) {
  const sheet = settingsSheet(rows);
  const context = vm.createContext({
    Utilities: {
      computeDigest: () => [], DigestAlgorithm: {SHA_256: 'sha'}, Charset: {UTF_8: 'utf8'},
      // The script writes the new close row as a Jakarta wall-clock string.
      formatDate: (date, zone, pattern) => {
        const parts = new Intl.DateTimeFormat('en-CA', {timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).formatToParts(date);
        const get = type => parts.find(part => part.type === type).value;
        return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
      }
    },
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
  ['Album reveal at', '2027-01-17 21:00'],
  ['Camera closes at', '2027-01-17 22:30']
]);
assert.deepEqual(plain(run('cameraScheduleSnapshot_()')), {
  openAt: '2027-01-17T11:30:00.000Z',
  revealAt: '2027-01-17T14:00:00.000Z',
  closeAt: '2027-01-17T15:30:00.000Z'
}, 'sheet times without an offset are Jakarta time');
// The couple's case: the album appears while the evening is still going and
// the camera keeps accepting photos afterwards.
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2026-11-30 20:00'],
  ['Album reveal at', '2026-11-30 21:00'],
  ['Camera closes at', '2026-11-30 23:00']
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-30T13:00:00.000Z',
  revealAt: '2026-11-30T14:00:00.000Z',
  closeAt: '2026-11-30T16:00:00.000Z'
}, 'the album may reveal before the camera closes');
// A sheet that predates the close row gains it once, filled with three hours
// after the album appears, so the couple can see and edit the value instead of
// the camera silently shutting at the reveal.
{
  const rows = [['Setting', 'Value'], ['Camera opens at', '2026-11-30 20:00'], ['Album reveal at', '2026-11-30 21:00']];
  const sheet = settingsSheet(rows);
  const context = vm.createContext({
    Utilities: {computeDigest: () => [], DigestAlgorithm: {SHA_256: 'sha'}, Charset: {UTF_8: 'utf8'},
      formatDate: (date, zone) => {
        const parts = new Intl.DateTimeFormat('en-CA', {timeZone: zone, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23'}).formatToParts(date);
        const get = type => parts.find(part => part.type === type).value;
        return `${get('year')}-${get('month')}-${get('day')} ${get('hour')}:${get('minute')}:${get('second')}`;
      }},
    SpreadsheetApp: {openById: () => ({})},
    PropertiesService: {getScriptProperties: () => ({})}
  });
  vm.runInContext(fs.readFileSync('rsvp-backend/Code.gs', 'utf8'), context);
  vm.runInContext('getSheet_ = () => __settings;', context);
  context.__settings = sheet;
  assert.deepEqual(plain(vm.runInContext('cameraScheduleSnapshot_()', context)), {
    openAt: '2026-11-30T13:00:00.000Z',
    revealAt: '2026-11-30T14:00:00.000Z',
    closeAt: '2026-11-30T17:00:00.000Z'
  }, 'a missing close row is added three hours after the reveal');
  assert.equal(sheet.appended.length, 1, 'the row is appended exactly once');
  assert.equal(String(sheet.appended[0][0]), 'Camera closes at', 'the row is named like the other two settings');
  assert.equal(String(sheet.appended[0][1]), '2026-12-01 00:00:00', 'the default is written in Jakarta time so it reads back unchanged');
  // A second read must not append the row again.
  vm.runInContext('cameraScheduleSnapshot_()', context);
  assert.equal(sheet.appended.length, 1, 'a sheet that already has the row is untouched');
}
// The camera may also stop before the album appears; only closing before the
// camera even opens is impossible.
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2026-11-30 20:00'],
  ['Album reveal at', '2026-11-30 22:00'],
  ['Camera closes at', '2026-11-30 21:00']
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-30T13:00:00.000Z',
  revealAt: '2026-11-30T15:00:00.000Z',
  closeAt: '2026-11-30T14:00:00.000Z'
}, 'the camera may close before the album reveals');

assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2027-01-17T18:30:00+07:00'],
  ['Album reveal at', '2027-01-17T21:00:00+07:00']
])('cameraScheduleSnapshot_()')), {
  openAt: '2027-01-17T11:30:00.000Z',
  revealAt: '2027-01-17T14:00:00.000Z',
  closeAt: '2027-01-17T17:00:00.000Z'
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
  revealAt: '2026-11-30T05:00:00.000Z',
  closeAt: '2026-11-30T08:00:00.000Z'
}, 'equal date cells sync unchanged, because anything before the opening is what must be refused');
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', new Date('2026-11-30T12:00:00.000Z')],
  ['Album reveal at', new Date('2026-12-01T05:00:00.000Z')]
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-30T12:00:00.000Z',
  revealAt: '2026-12-01T05:00:00.000Z',
  closeAt: '2026-12-01T08:00:00.000Z'
}, 'a Date cell keeps its instant, so a real time is not shifted, while a midnight cell is read as its calendar day in Jakarta');
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2026-11-30'],
  ['Album reveal at', '2026-12-01']
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-29T17:00:00.000Z',
  revealAt: '2026-11-30T17:00:00.000Z',
  closeAt: '2026-11-30T20:00:00.000Z'
}, 'a bare date string is midnight Jakarta');
// An equal pair is what the couple entered (`21:00` and `21:00:01`, or two date
// cells); it must still sync instead of silently keeping the fallback times.
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2026-11-30 21:00'],
  ['Album reveal at', '2026-11-30 21:00']
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-30T14:00:00.000Z',
  revealAt: '2026-11-30T14:00:00.000Z',
  closeAt: '2026-11-30T17:00:00.000Z'
}, 'an album reveal equal to the opening is allowed');
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2026-11-30 21:00'],
  ['Album reveal at', '2026-11-30 21:00:01']
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-30T14:00:00.000Z',
  revealAt: '2026-11-30T14:00:01.000Z',
  closeAt: '2026-11-30T17:00:01.000Z'
}, 'one second later is accepted, so a near-identical pair needs no second edit');
assert.deepEqual(plain(load([
  ['Setting', 'Value'],
  ['Camera opens at', '2026-11-30 19:00'],
  ['Album reveal at', '2026-11-30 21:00']
])('cameraScheduleSnapshot_()')), {
  openAt: '2026-11-30T12:00:00.000Z',
  revealAt: '2026-11-30T14:00:00.000Z',
  closeAt: '2026-11-30T17:00:00.000Z'
}, 'a time on the same day is allowed, so the album can open later that evening');

for (const [label, rows] of [
  ['missing rows', [['Setting', 'Value'], ['Invitation URL', 'https://example.test/']]],
  ['empty values', [['Setting', 'Value'], ['Camera opens at', ''], ['Album reveal at', '']]],
  ['unreadable text', [['Setting', 'Value'], ['Camera opens at', 'tonight'], ['Album reveal at', 'later']]],
  ['reveal before open', [['Setting', 'Value'], ['Camera opens at', '2027-01-17 21:00'], ['Album reveal at', '2027-01-17 18:30']]],
  ['Date cells out of order', [['Setting', 'Value'], ['Camera opens at', new Date('2027-01-17T14:00:00.000Z')], ['Album reveal at', new Date('2027-01-17T11:30:00.000Z')]]],
  ['close before open', [['Setting', 'Value'], ['Camera opens at', '2026-11-30 20:00'], ['Album reveal at', '2026-11-30 21:00'], ['Camera closes at', '2026-11-30 19:00']]]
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

console.log('Camera schedule checks passed: Settings parsing for the open, reveal and close times, Jakarta default for bare dates and times, explicit offsets, date cells, populated-row reads, and refusal of unusable pairs.');
