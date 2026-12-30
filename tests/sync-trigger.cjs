// Checks the sync trigger: an edit on Guests, Gifts or the Wishlist pushes a
// snapshot, other sheets do nothing, a burst of edits collapses into one sync,
// and a claim is never held back by the debounce.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');

function build() {
  const props = new Map();
  const syncs = [];
  const triggers = [];
  const sheets = {
    Guests: {name: 'Guests'},
    Gifts: {name: 'Gifts'},
    Wishlist: {name: 'Wishlist'},
    Settings: {name: 'Settings'},
    RSVP: {name: 'RSVP'}
  };
  const context = vm.createContext({
    PropertiesService: {getScriptProperties: () => ({
      getProperty: key => (props.has(key) ? props.get(key) : null),
      setProperty: (key, value) => props.set(key, value),
      deleteProperty: key => props.delete(key)
    })},
    ScriptApp: {
      getProjectTriggers: () => triggers,
      // Apps Script removes the trigger from the project by id, so the same
      // handler must never appear twice after a reinstall.
      deleteTrigger: trigger => {
        const at = triggers.indexOf(trigger);
        if (at >= 0) triggers.splice(at, 1);
      },
      newTrigger: handler => {
        const trigger = {handler, getHandlerFunction: () => handler,
          forSpreadsheet: () => trigger, onEdit: () => trigger,
          timeBased: () => trigger, everyMinutes: () => trigger, create: () => triggers.push(trigger)};
        return trigger;
      }
    },
    UrlFetchApp: {fetch: (url, options) => {
      syncs.push(JSON.parse(options.payload));
      return {getResponseCode: () => 200};
    }},
    Utilities: {computeDigest: () => []},
    SpreadsheetApp: {openById: () => ({getSheetByName: name => sheets[name]})},
    LockService: {getScriptLock: () => ({waitLock(){}, releaseLock(){}})},
    CacheService: {getScriptCache: () => ({get: () => null, put(){}})},
    ContentService: {createTextOutput: text => ({text, setMimeType(){return this;}}), MimeType: {JSON: 'json'}}
  });
  props.set('INVITE_WORKER_URL', 'https://worker.test');
  props.set('INVITE_WORKER_SYNC_SECRET', 'test-secret');
  vm.runInContext(fs.readFileSync('rsvp-backend/Code.gs', 'utf8'), context);
  // The snapshot readers are stubbed: this test is about *when* a sync runs,
  // not what it reads. Assigned after the script loads so they replace the real
  // definitions rather than being hoisted under them.
  vm.runInContext(`
    validationSnapshot_ = () => [{codeHash: 'a'.repeat(64), name: 'Guest', maxGuests: 2, revoked: false}];
    readGifts_ = () => [{id: 'bca', method: 'bca'}];
    wishlistSnapshot_ = () => [{id: 'kettle', name: 'Kettle', claimed: false, claimedByHash: ''}];
    wishesSnapshot_ = () => [{codeHash: 'b'.repeat(64), name: 'Guest', message: 'Congratulations', submittedAt: '2026-12-01T00:00:00.000Z', hidden: false}];
    rsvpSnapshot_ = () => [{codeHash: 'c'.repeat(64), name: 'Guest', attendance: 'attending', guests: 1, events: 'both', message: '', submittedAt: '2026-12-10T00:00:00.000Z'}];
    cameraScheduleSnapshot_ = () => ({openAt: '2027-01-17T11:30:00.000Z', revealAt: '2027-01-17T12:00:00.000Z'});
  `, context);
  const run = expression => vm.runInContext(expression, context);
  return {run, syncs, props, triggers, context};
}

// Each of the four mirrored sheets triggers a sync, and both configured times
// travel with the snapshot.
for (const sheetName of ['Guests', 'Gifts', 'Wishlist', 'Settings']) {
  const {run, syncs} = build();
  run(`syncInvitationWorkerOnEdit({range:{getSheet:() => ({getName:() => '${sheetName}'})}})`);
  assert.equal(syncs.length, 1, sheetName + ' edits must sync');
  assert.equal(syncs[0].gifts.length, 1, 'gifts ride along');
  assert.equal(syncs[0].wishlist.length, 1, 'the wishlist rides along');
  assert.equal(syncs[0].rsvp.length, 1, 'the answers already collected ride along');
  assert.deepEqual(syncs[0].camera, {openAt: '2027-01-17T11:30:00.000Z', revealAt: '2027-01-17T12:00:00.000Z'}, 'camera and album times ride along separately');
}

// Without a usable pair of times the field is omitted, so the Worker keeps the
// last good schedule instead of receiving a broken one.
{
  const {run, syncs} = build();
  run('cameraScheduleSnapshot_ = () => null');
  run('syncInvitationWorker({force:true})');
  assert.equal(syncs.length, 1);
  assert.equal('camera' in syncs[0], false, 'an incomplete schedule is not sent');
}

// Other sheets do nothing; a malformed event never throws. A call with no
// event at all is a manual run from the editor, which pushes once.
for (const sheetName of ['RSVP']) {
  const {run, syncs} = build();
  run(`syncInvitationWorkerOnEdit({range:{getSheet:() => ({getName:() => '${sheetName}'})}})`);
  assert.equal(syncs.length, 0, sheetName + ' edits must not sync');
}
{
  const {run, syncs} = build();
  assert.match(run('syncInvitationWorkerOnEdit({})'), /^Synced 1 invitation records; camera opens 2027-01-17T11:30:00\.000Z, album reveals 2027-01-17T12:00:00\.000Z, camera close not set \(keeps the default\)\.$/);
  assert.equal(syncs.length, 1, 'a manual run pushes so the editor shows a result');
  // A second manual run is debounced, so re-running after a small edit is not
  // wasted; the timer and the next real edit still push.
  run('syncInvitationWorkerOnEdit({range:null})');
  assert.equal(syncs.length, 1, 'a rapid second manual run is debounced');
}

// A burst of edits collapses into a single push.
{
  const {run, syncs} = build();
  for (let i = 0; i < 5; i++) run(`syncInvitationWorkerOnEdit({range:{getSheet:() => ({getName:() => 'Gifts'})}})`);
  assert.equal(syncs.length, 1, 'five quick edits must produce one sync');
}

// A manual run from the editor has no event; it pushes so the result is visible.
{
  const {run, syncs} = build();
  assert.match(run('syncInvitationWorkerOnEdit()'), /^Synced 1 invitation records;/);
  assert.equal(syncs.length, 1, 'a manual trigger run pushes once');
}

// A claim is re-synced even when an edit sync just happened.
{
  const {run, syncs} = build();
  run(`syncInvitationWorkerOnEdit({range:{getSheet:() => ({getName:() => 'Wishlist'})}})`);
  assert.equal(syncs.length, 1);
  // Simulate doPost's claim path immediately afterwards.
  run('syncInvitationWorker({force:true})');
  assert.equal(syncs.length, 2, 'a forced sync ignores the debounce');
}

// A manual run and the installer always push, so seeding cannot be skipped.
{
  const {run, syncs} = build();
  run('syncInvitationWorker({force:true})');
  run('syncInvitationWorker({force:true})');
  assert.equal(syncs.length, 2);
}
{
  const {run, syncs, triggers} = build();
  run('installInvitationWorkerSync()');
  assert.equal(syncs.length, 1, 'installation seeds the mirror');
  assert.equal(triggers.length, 2, 'one edit trigger and one timer, never duplicates');
  run('installInvitationWorkerSync()');
  assert.equal(triggers.length, 2, 'reinstalling replaces rather than adds');
}

// A failed sync must not block the next attempt with its own debounce.
{
  const {run, syncs, props} = build();
  run(`UrlFetchApp.fetch = () => ({getResponseCode: () => 500})`);
  assert.equal(run('syncInvitationWorkerOnEdit({range:{getSheet:() => ({getName:() => "Settings"})}})'), 'Sync failed; the timer will retry.');
  assert.equal(props.get('INVITE_WORKER_SYNC_AT'), undefined, 'a failure clears the debounce mark');
}

// The simple onEdit cannot call UrlFetchApp, so it queues the change and never
// throws; the timer push picks the queue up even inside the debounce window.
{
  const {run, syncs, props} = build();
  run('syncInvitationWorker({force:true})');
  assert.equal(syncs.length, 1);
  assert.equal(run('onEdit({range:{getSheet:() => ({getName:() => "Settings"})}})'), undefined);
  assert.equal(syncs.length, 1, 'the simple trigger never calls UrlFetchApp');
  assert.ok(Number(props.get('INVITE_WORKER_EDIT_AT')) > 0, 'the simple trigger records the edit');
  // A real edit lands after the last push, which is what makes it newer.
  props.set('INVITE_WORKER_EDIT_AT', String(Number(props.get('INVITE_WORKER_SYNC_AT')) + 1));
  run('syncInvitationWorker()');
  assert.equal(syncs.length, 2, 'an edit newer than the last push is sent immediately');
  assert.equal(props.get('INVITE_WORKER_EDIT_AT'), undefined, 'the queue is cleared once used');
}
{
  const {run, syncs, props} = build();
  run('onEdit({range:{getSheet:() => ({getName:() => "RSVP"})}})');
  assert.equal(props.get('INVITE_WORKER_EDIT_AT'), undefined, 'unmirrored sheets queue nothing');
  run('onEdit()');
  assert.equal(syncs.length, 1, 'running onEdit by hand still pushes, so the editor shows a result');
}
{
  const {run, syncs} = build();
  run('onEdit({range:{getSheet:() => ({getName:() => "Settings"})}})');
  run(`UrlFetchApp.fetch = () => ({getResponseCode: () => 500})`);
  assert.equal(run('onEdit({range:{getSheet:() => ({getName:() => "Settings"})}})'), undefined);
  assert.equal(syncs.length, 0, 'a queued edit fires no request from the simple trigger');
}

console.log('Sync trigger checks passed: both triggers sync the four mirrored sheets, the simple trigger queues instead of throwing, other sheets are inert, edit bursts collapse, a manual run forces a push, and a failure clears its own debounce.');
