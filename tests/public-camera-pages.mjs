import assert from 'node:assert/strict';
import fs from 'node:fs';
import vm from 'node:vm';
import worker from '../validation-worker/src.mjs';

// 1. Static route structure checks.
const belovedHtml = fs.readFileSync('dear-beloved-guest/index.html', 'utf8');
assert.match(belovedHtml, /guest=beloved/, 'dear-beloved-guest redirects to open guest mode');

const uploadHtml = fs.readFileSync('upload-photograph/index.html', 'utf8');
assert.match(uploadHtml, /data-camera-mode="open"/, 'upload-photograph enables open camera & album mode');
assert.match(uploadHtml, /id="wedding-camera"/, 'upload-photograph includes the Through Your Eyes section');
assert.match(uploadHtml, /id="cameraOpenAlbum"/, 'upload-photograph includes the Open the album button');
assert.match(uploadHtml, /<footer class="closing closing-photo">/, 'upload-photograph includes the Thank You footer');
assert.doesNotMatch(uploadHtml, /id="rsvp"|id="wishes"|id="gift"|class="cover"/, 'upload-photograph omits other invitation sections');

// 2. Worker backend checks for /camera/public/* and /public-content.
function makeEnv({
  openAt, revealAt, closeAt,
  photos = [],
  publicLimit,
  globalLimit,
  gifts = [{id: 'bca', group: 'domestic', method: 'bca', accountNumber: '123456', accountName: 'Richard'}],
  wishes = [{name: 'Alice', message: 'Congrats!', submitted_at: 1700000000000, hidden: 0}]
} = {}) {
  const bucket = new Map();
  const rows = photos.map(p => ({...p}));
  for (const p of rows) bucket.set(p.object_key, {body: new Uint8Array([1, 2, 3]), contentType: p.content_type || 'image/jpeg'});

  const matchLike = (value, pattern) => {
    const prefix = pattern.endsWith('%') ? pattern.slice(0, -1) : pattern;
    return String(value || '').startsWith(prefix);
  };

  const DB = {
    prepare(sql) {
      let args = [];
      const stmt = {
        bind(...values) { args = values; return stmt; },
        async first() {
          if (sql.includes('FROM camera_schedule')) return {camera_open_at: openAt, album_reveal_at: revealAt};
          if (sql.includes('FROM camera_close')) return {camera_close_at: closeAt};
          if (sql.includes('FROM camera_reveal_override')) return null;
          if (sql.includes('FROM camera_state')) return null;
          if (sql.includes('SELECT count(*) AS n FROM camera_photos WHERE code_hash=? AND object_key LIKE ?')) {
            const [owner, pattern] = args;
            return {n: rows.filter(r => r.code_hash === owner && matchLike(r.object_key, pattern) && r.status !== 'rejected').length};
          }
          if (sql.includes('SELECT count(*) AS n FROM camera_photos')) {
            return {n: rows.filter(r => r.status !== 'rejected').length};
          }
          if (sql.includes('SELECT object_key,content_type FROM camera_photos')) {
            const id = args[0];
            return rows.find(r => r.id === id && r.status !== 'rejected') || null;
          }
          if (sql.includes('SELECT gifts FROM content')) return {gifts: JSON.stringify(gifts)};
          if (sql.includes('FROM wishes_config')) return {source: 'edge'};
          if (sql.includes('SELECT count(*) AS n FROM wishes WHERE hidden=0')) return {n: wishes.filter(w => !w.hidden).length};
          return null;
        },
        async all() {
          if (sql.includes('FROM camera_photos WHERE code_hash=? AND object_key LIKE ?')) {
            const [owner, pattern] = args;
            return {results: rows.filter(r => r.code_hash === owner && matchLike(r.object_key, pattern) && r.status !== 'rejected').map(r => ({id: r.id, createdAt: r.created_at, status: r.status}))};
          }
          if (sql.includes('FROM camera_photos')) {
            return {results: rows.filter(r => r.status !== 'rejected').map(r => ({id: r.id, createdAt: r.created_at, status: r.status}))};
          }
          if (sql.includes('FROM wishes WHERE hidden=0')) {
            const [limit, offset] = args;
            return {results: wishes.filter(w => !w.hidden).slice(offset, offset + limit)};
          }
          return {results: []};
        },
        async run() {
          if (sql.startsWith('INSERT INTO camera_photos')) {
            const [id, code_hash, object_key, content_type, byte_size, created_at] = args;
            if (code_hash !== 'album-admin') throw new Error('exposure quota exhausted');
            rows.push({id, code_hash, object_key, content_type, byte_size, created_at, status: 'approved'});
          }
          return {meta: {changes: 1}};
        }
      };
      return stmt;
    }
  };
  const PHOTOS = {
    async put(key, data, meta) { bucket.set(key, {body: new Uint8Array(data), contentType: meta?.httpMetadata?.contentType}); },
    async get(key) { return bucket.get(key) || null; },
    async delete(key) { bucket.delete(key); }
  };
  return {
    DB, PHOTOS,
    PUBLIC_CAMERA_LIMIT: publicLimit,
    PUBLIC_CAMERA_GLOBAL_LIMIT: globalLimit,
    _rows: rows, _bucket: bucket
  };
}

const future = Date.now() + 86400000;
const past = Date.now() - 3600000;
const existingId = '11111111-1111-4111-8111-111111111111';

// Before schedule open: /camera/public/state is locked (no RSVP gate) and mints a signed deviceToken,
// while ?open=1 is unlocked & album open with per-device quota enforced.
{
  const env = makeEnv({
    openAt: future, revealAt: future, closeAt: future + 3600000,
    publicLimit: '2',
    photos: [{id: existingId, code_hash: 'album-admin', object_key: 'album/' + existingId, content_type: 'image/jpeg', byte_size: 3, created_at: past, status: 'approved'}]
  });

  const scheduledRes = await worker.fetch(new Request('https://worker.test/camera/public/state'), env);
  const scheduled = await scheduledRes.json();
  assert.equal(scheduledRes.status, 200);
  assert.equal(scheduled.confirmed, true, 'public mode never requires RSVP');
  assert.equal(scheduled.unlocked, false, 'dear-beloved-guest respects camera open schedule');
  assert.equal(scheduled.revealed, false, 'dear-beloved-guest respects album reveal schedule');
  assert.equal(scheduled.exposures, 2, 'public mode reports per-device limit');
  assert.equal(scheduled.used, 0);
  assert.match(scheduled.deviceToken, /^[a-f0-9-]{36}\.[a-f0-9]{24}$/, 'mints signed device token');

  // Missing or forged device token is rejected.
  const noDevice = await worker.fetch(new Request('https://worker.test/camera/public/upload?open=1', {
    method: 'POST', headers: {'Content-Type': 'image/jpeg'}, body: new Uint8Array([9, 8, 7])
  }), env);
  assert.equal(noDevice.status, 400, 'upload without device token is refused');

  const forgedDevice = await worker.fetch(new Request('https://worker.test/camera/public/upload?open=1', {
    method: 'POST', headers: {'Content-Type': 'image/jpeg', 'X-Camera-Device': `${existingId}.000000000000000000000000`},
    body: new Uint8Array([9, 8, 7])
  }), env);
  assert.equal(forgedDevice.status, 400, 'forged device token is refused');

  const lockedUpload = await worker.fetch(new Request('https://worker.test/camera/public/upload', {
    method: 'POST', headers: {'Content-Type': 'image/jpeg', 'X-Camera-Device': scheduled.deviceToken},
    body: new Uint8Array([9, 8, 7])
  }), env);
  assert.equal(lockedUpload.status, 423, 'scheduled public upload refuses before openAt');

  const lockedPhoto = await worker.fetch(new Request(`https://worker.test/camera/public/photo/${existingId}`), env);
  assert.equal(lockedPhoto.status, 404, 'scheduled public photo stays hidden before reveal');

  // Open mode (/upload-photograph?open=1): unlocked + open album + 2-photo device quota!
  const openRes = await worker.fetch(new Request(`https://worker.test/camera/public/state?open=1&device=${encodeURIComponent(scheduled.deviceToken)}`), env);
  const openState = await openRes.json();
  assert.equal(openRes.status, 200);
  assert.equal(openState.unlocked, true);
  assert.equal(openState.revealed, true);
  assert.equal(openState.deviceToken, scheduled.deviceToken, 'valid device token is preserved');
  assert.equal(openState.photos.length, 1);

  const up1 = await worker.fetch(new Request('https://worker.test/camera/public/upload?open=1', {
    method: 'POST', headers: {'Content-Type': 'image/jpeg', 'X-Camera-Device': scheduled.deviceToken}, body: new Uint8Array([4, 5, 6])
  }), env);
  const up1Data = await up1.json();
  assert.equal(up1.status, 200);
  assert.equal(up1Data.used, 1);
  assert.equal(up1Data.remaining, 1);

  const up2 = await worker.fetch(new Request('https://worker.test/camera/public/upload?open=1', {
    method: 'POST', headers: {'Content-Type': 'image/png', 'X-Camera-Device': scheduled.deviceToken}, body: new Uint8Array([4, 5, 6])
  }), env);
  assert.equal(up2.status, 200);

  // 3rd upload from same device is blocked at the per-device limit!
  const up3 = await worker.fetch(new Request('https://worker.test/camera/public/upload?open=1', {
    method: 'POST', headers: {'Content-Type': 'image/jpeg', 'X-Camera-Device': scheduled.deviceToken}, body: new Uint8Array([4, 5, 6])
  }), env);
  assert.equal(up3.status, 409, 'per-device quota stops excess uploads');

  // A different phone gets its own separate roll.
  const otherState = await (await worker.fetch(new Request('https://worker.test/camera/public/state?open=1'), env)).json();
  assert.notEqual(otherState.deviceToken, scheduled.deviceToken);
  assert.equal(otherState.used, 0);
  const otherUp = await worker.fetch(new Request('https://worker.test/camera/public/upload?open=1', {
    method: 'POST', headers: {'Content-Type': 'image/jpeg', 'X-Camera-Device': otherState.deviceToken}, body: new Uint8Array([7, 8, 9])
  }), env);
  assert.equal(otherUp.status, 200, 'second device has its own independent quota');

  const openPhoto = await worker.fetch(new Request(`https://worker.test/camera/public/photo/${up1Data.id}?open=1`), env);
  assert.equal(openPhoto.status, 200);
  assert.equal(openPhoto.headers.get('Content-Type'), 'image/jpeg');

  // Public content endpoint returns gifts and wishes without private guest data.
  const pubRes = await worker.fetch(new Request('https://worker.test/public-content'), env);
  const pub = await pubRes.json();
  assert.equal(pubRes.status, 200);
  assert.equal(pub.ok, true);
  assert.equal(pub.gifts.length, 1);
  assert.equal(pub.wishes.length, 1);
  assert.equal(pub.guests, undefined);
}

// During active window before reveal: device sees its own upload, another device does not, and global cap works.
{
  const env = makeEnv({openAt: past, revealAt: future, closeAt: future, publicLimit: '12', globalLimit: '1'});
  const devA = await (await worker.fetch(new Request('https://worker.test/camera/public/state'), env)).json();
  const devB = await (await worker.fetch(new Request('https://worker.test/camera/public/state'), env)).json();

  const resA = await worker.fetch(new Request('https://worker.test/camera/public/upload', {
    method: 'POST', headers: {'Content-Type': 'image/png', 'X-Camera-Device': devA.deviceToken}, body: new Uint8Array([1, 2, 3, 4])
  }), env);
  const upA = await resA.json();
  assert.equal(resA.status, 200);
  assert.equal(env._rows[0].code_hash, 'album-admin', 'public upload stays compatible with existing D1 trigger');

  // Before reveal, devA can view its own photo, devB gets 404.
  const ownPhoto = await worker.fetch(new Request(`https://worker.test/camera/public/photo/${upA.id}?device=${encodeURIComponent(devA.deviceToken)}`), env);
  assert.equal(ownPhoto.status, 200, 'uploader can see own photo before reveal');
  const otherPhoto = await worker.fetch(new Request(`https://worker.test/camera/public/photo/${upA.id}?device=${encodeURIComponent(devB.deviceToken)}`), env);
  assert.equal(otherPhoto.status, 404, 'another device cannot see private photo before reveal');

  // Global cap stops further uploads even from a fresh device.
  const resB = await worker.fetch(new Request('https://worker.test/camera/public/upload', {
    method: 'POST', headers: {'Content-Type': 'image/png', 'X-Camera-Device': devB.deviceToken}, body: new Uint8Array([1, 2, 3, 4])
  }), env);
  assert.equal(resB.status, 409, 'global cap protects total bucket volume');
}

// 3. Client camera.js checks for ?guest=beloved, data-camera-mode="open", IndexedDB token persistence, and full-roll UI.
const cameraSource = fs.readFileSync('camera.js', 'utf8');
function makeElement(tag = 'div') {
  return {
    tag, hidden: true, disabled: true, dataset: {}, files: [], listeners: {}, children: [], open: false, srcObject: null,
    addEventListener(type, listener) { this.listeners[type] = listener; },
    dispatch(type, event = {}) { return this.listeners[type]?.(event); },
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); },
    setAttribute() {},
    showModal() { this.open = true; },
    close() { this.open = false; }
  };
}
async function runCameraClient({search, cameraMode, stateResponse, initialMeta = {}}) {
  const elements = new Map();
  const element = id => (elements.has(id) ? elements.get(id) : (elements.set(id, makeElement()), elements.get(id)));
  const fetched = [];
  const records = [];
  const meta = {...initialMeta};
  const database = {
    transaction(storeName) {
      const transaction = {objectStore: () => (storeName === 'meta' ? {
        get: key => ({result: meta[key]}),
        put: row => { meta[row.key] = row; }
      } : {
        getAll: () => ({result: records.slice()}),
        delete: id => { records.splice(records.findIndex(r => r.id === id), 1); },
        add: record => { records.push({...record, id: records.length + 1}); }
      })};
      queueMicrotask(() => transaction.oncomplete());
      return transaction;
    }
  };
  vm.runInNewContext(cameraSource, {
    window: {WEDDING_CONFIG: {cameraEndpoint: 'https://camera.test'}, isSecureContext: true},
    location: {search}, URLSearchParams, URL, Intl, Date, Blob, File,
    navigator: {onLine: true}, addEventListener() {},
    document: {
      body: {dataset: cameraMode ? {cameraMode} : {}},
      getElementById: element,
      querySelectorAll(selector) {
        if (selector === '.camera-actions input, .camera-actions button') return [element('cameraTakePhoto'), element('cameraChoosePhoto')];
        if (selector === '#cameraInput,#cameraFileInput') return [element('cameraInput'), element('cameraFileInput')];
        return [];
      },
      hidden: false, addEventListener() {},
      createElement(tag) { return makeElement(tag); }
    },
    indexedDB: {open() { const req = {result: database}; queueMicrotask(() => req.onsuccess()); return req; }},
    fetch: async (url, req) => {
      fetched.push({url, req});
      return {ok: true, status: 200, json: async () => stateResponse};
    }
  });
  for (let i = 0; i < 12; i++) await new Promise(setImmediate);
  return {element, fetched, meta};
}

{
  const token = `${existingId}.abcdef1234567890abcdef12`;
  const openRun = await runCameraClient({
    search: '',
    cameraMode: 'open',
    stateResponse: {
      ok: true, public: true, openAll: true, deviceToken: token, confirmed: true, exposures: 12, used: 2,
      unlocked: true, revealed: true, closed: false,
      unlockAt: '2027-01-17T06:00:00Z', revealAt: '2027-01-17T06:00:00Z', closeAt: '2027-01-17T15:00:00Z',
      photos: [{id: existingId}]
    }
  });
  assert.equal(openRun.fetched[0].url, 'https://camera.test/camera/public/state?open=1');
  assert.equal(openRun.meta.publicDeviceToken?.value, token, 'persists minted deviceToken in IndexedDB meta store');
  assert.equal(openRun.element('cameraExposureCount').textContent, '10 / 12 photos left', 'shows remaining photos on device roll');
  assert.equal(openRun.element('cameraTakePhoto').disabled, false, 'upload-photograph enables Take a Photo');
  assert.equal(openRun.element('cameraOpenAlbum').disabled, false, 'upload-photograph enables Open the album');

  // Re-opening sends the persisted deviceToken and disables shutter once roll is full.
  const fullRun = await runCameraClient({
    search: '',
    cameraMode: 'open',
    initialMeta: {publicDeviceToken: {key: 'publicDeviceToken', value: token}},
    stateResponse: {
      ok: true, public: true, openAll: true, deviceToken: token, confirmed: true, exposures: 12, used: 12,
      unlocked: true, revealed: true, closed: false,
      unlockAt: '2027-01-17T06:00:00Z', revealAt: '2027-01-17T06:00:00Z', closeAt: '2027-01-17T15:00:00Z',
      photos: [{id: existingId}]
    }
  });
  assert.equal(fullRun.fetched[0].url, `https://camera.test/camera/public/state?open=1&device=${encodeURIComponent(token)}`);
  assert.equal(fullRun.element('cameraActions').hidden, true, 'full device roll hides shutter');
  assert.match(fullRun.element('cameraStatus').textContent, /film roll is full/);
  assert.equal(fullRun.element('cameraOpenAlbum').disabled, false, 'album stays open after roll is full');
}

{
  const belovedRun = await runCameraClient({
    search: '?guest=beloved',
    cameraMode: '',
    stateResponse: {
      ok: true, public: true, openAll: false, deviceToken: `${existingId}.abcdef1234567890abcdef12`, confirmed: true, exposures: 12, used: 0,
      unlocked: false, revealed: false, closed: false,
      unlockAt: '2027-01-17T06:00:00Z', revealAt: '2027-01-17T06:00:00Z', closeAt: '2027-01-17T15:00:00Z',
      photos: []
    }
  });
  assert.equal(belovedRun.fetched[0].url, 'https://camera.test/camera/public/state');
  assert.equal(belovedRun.element('cameraActionTitle').textContent, '', 'dear-beloved-guest never shows RSVP to Unlock');
}

console.log('Public camera & per-device quota checks passed.');
