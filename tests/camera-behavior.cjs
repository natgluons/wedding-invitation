const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('camera.js', 'utf8');

async function camera(data, records = [], uploadStatus = 200) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, {hidden:true, dataset:{}, files:[], addEventListener(){}, replaceChildren(){}, append(){}, setAttribute(){}});
    return elements.get(id);
  };
  const uploads = [];
  const database = {transaction() {
    const transaction = {objectStore:() => ({
      getAll:() => ({result:records.slice()}),
      delete:id => { records.splice(records.findIndex(record => record.id === id), 1); },
      add:record => { records.push({...record, id:records.length+1}); }
    })};
    queueMicrotask(() => transaction.oncomplete());
    return transaction;
  }};
  vm.runInNewContext(source, {
    window:{WEDDING_CONFIG:{cameraEndpoint:'https://camera.invalid'}},
    location:{search:'?code=TESTCODE123'}, URLSearchParams, URL, Intl, Date,
    navigator:{onLine:true}, addEventListener(){},
    document:{getElementById:element, querySelectorAll:() => [], createElement:() => element(Symbol())},
    indexedDB:{open(){const request={result:database};queueMicrotask(() => request.onsuccess());return request;}},
    fetch:async (url, options) => {
      if (url.endsWith('/upload')) { uploads.push(options); return {ok:uploadStatus===200,status:uploadStatus,json:async () => ({used:1,error:'Camera closed'})}; }
      return {ok:true,json:async () => ({ok:true,exposures:12,used:0,confirmed:true,unlocked:false,revealed:false,unlockAt:'2027-01-17T11:30:00Z',revealAt:'2027-01-17T14:00:00Z',photos:[],...data})};
    }
  });
  for (let i=0;i<12;i++) await new Promise(setImmediate);
  return {element, uploads, records};
}

(async () => {
  let result = await camera({confirmed:false,exposures:0});
  assert.match(result.element('cameraStatus').textContent, /RSVP/);
  assert.equal(result.element('cameraActions').hidden,true);
  assert.equal(result.element('cameraLockCard').hidden,true,'pre-RSVP shows only the RSVP action');
  result = await camera({});
  assert.equal(result.element('cameraActions').hidden,true);
  assert.match(result.element('cameraStatus').textContent,/film roll is ready/);
  assert.equal(result.element('cameraStatus').hidden,true,'normal locked state has one notice, not duplicate copy');
  assert.equal(result.element('cameraLockTitle').textContent,'Camera opens\nJan 17, 2027 at 6:30 PM');
  assert.match(result.element('cameraGalleryStatus').textContent,/^Album opens Jan 17, 2027 at 9:00 PM$/,'the album shows its own configured time');
  assert.equal(result.element('cameraLockNote').hidden,true,'a non-30-minute gap drops the fixed explanation');
  result = await camera({revealAt:'2027-01-17T12:00:00Z'});
  assert.equal(result.element('cameraLockNote').textContent,'(30 minutes before the celebration)');
  assert.equal(result.element('cameraLockNote').hidden,false);
  result = await camera({unlocked:true});
  assert.equal(result.element('cameraActions').hidden,false);
  result = await camera({unlocked:true,revealed:true});
  assert.equal(result.element('cameraActions').hidden,true);
  result = await camera({unlocked:true},[{id:1,code:'OTHER12345',blob:new Blob(['photo']),type:'image/jpeg'}]);
  assert.equal(result.uploads.length,0,'another invitation’s queued photos must not upload');
  result = await camera({unlocked:true},[{id:1,blob:new Blob(['legacy photo']),type:'image/jpeg'}]);
  assert.equal(result.uploads.length,0,'unattributed legacy photos must stay on device');
  assert.equal(result.records.length,1);
  result = await camera({unlocked:true},[{id:1,code:'TESTCODE123',blob:new Blob(['photo']),type:'image/jpeg'}],409);
  assert.equal(result.records.length,1,'server rejection must not discard a photo');
  assert.match(result.element('cameraStatus').textContent,/safely queued/);
  console.log('Camera behavior passed: RSVP, locked, live, reveal, queue ownership and rejection retention.');
})().catch(error => { console.error(error); process.exitCode=1; });
