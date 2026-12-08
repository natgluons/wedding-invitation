const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const source = fs.readFileSync('camera.js', 'utf8');

function makeElement(tag = 'div') {
  return {
    tag, hidden:true, dataset:{}, files:[], listeners:{}, children:[], open:false, srcObject:null,
    addEventListener(type, listener) { this.listeners[type] = listener; },
    dispatch(type, event = {}) { return this.listeners[type]?.(event); },
    click() { this.dispatch('click', {preventDefault(){}}); },
    replaceChildren() { this.children = []; },
    append(child) { this.children.push(child); },
    setAttribute() {},
    showModal() { this.open = true; },
    close() { this.open = false; }
  };
}

async function camera(data, records = [], uploadStatus = 200, options = {}) {
  const elements = new Map();
  const element = id => {
    if (!elements.has(id)) elements.set(id, makeElement());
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
  const tracks = [{stopped:false, stop(){this.stopped = true;}, getSettings:() => ({width:640,height:480})}];
  const navigator = {onLine:true};
  if (options.media) navigator.mediaDevices = {getUserMedia:async () => ({getTracks:() => tracks, getVideoTracks:() => tracks})};
  vm.runInNewContext(source, {
    window:{WEDDING_CONFIG:{cameraEndpoint:options.endpoint === false ? '' : 'https://camera.invalid'}, isSecureContext:options.secure !== false},
    location:{search:options.code === undefined ? '?code=TESTCODE123' : `?code=${options.code}`}, URLSearchParams, URL, Intl, Date, Blob, File,
    navigator, addEventListener(){},
    document:{
      getElementById:element,
      querySelectorAll(selector) {
        if (selector === '.camera-actions input, .camera-actions button') return [element('cameraTakePhoto'),element('cameraChoosePhoto')];
        if (selector === '#cameraInput,#cameraFileInput') return [element('cameraInput'),element('cameraFileInput')];
        return [];
      },
      hidden:false, addEventListener(){},
      createElement(tag) {
        if (tag === 'canvas') return {width:0,height:0,getContext:() => ({drawImage(){}}),toBlob(resolve){resolve(new Blob(['frame'],{type:'image/jpeg'}));}};
        return makeElement(tag);
      }
    },
    indexedDB:{open(){const request={result:database};queueMicrotask(() => request.onsuccess());return request;}},
    fetch:async (url, request) => {
      if (url.endsWith('/upload')) { uploads.push(request); return {ok:uploadStatus===200,status:uploadStatus,json:async () => ({used:1,error:'Camera closed'})}; }
      return {ok:true,json:async () => ({ok:true,exposures:12,used:0,confirmed:true,unlocked:false,revealed:false,unlockAt:'2027-01-17T11:30:00Z',revealAt:'2027-01-17T14:00:00Z',photos:[],...data})};
    }
  });
  for (let i=0;i<12;i++) await new Promise(setImmediate);
  return {element, uploads, records, tracks};
}

(async () => {
  let result = await camera({confirmed:false,exposures:0});
  assert.match(result.element('cameraStatus').textContent, /RSVP/);
  assert.equal(result.element('cameraActions').hidden,false,'the shutter stays on screen before RSVP, disabled with an explanation');
  assert.equal(result.element('cameraLockCard').hidden,false,'pre-RSVP shows the lock card with its unlock time');
  assert.equal(result.element('cameraRsvpLink').hidden,true,'pre-RSVP uses the in-card RSVP note instead of a separate link');
  assert.match(result.element('cameraActionTitle').textContent,/RSVP to Unlock/,'a guest who has not RSVPed is told how to unlock the camera');
  assert.equal(result.element('cameraTakePhoto').disabled,true,'the visible shutter stays disabled before RSVP');
  result = await camera({});
  assert.equal(result.element('cameraRsvpLink').hidden,true,'the RSVP link stays hidden for an attending invitation');
  result = await camera({},[],200,{code:''});
  assert.equal(result.element('cameraRsvpLink').hidden,true,'a missing personal code does not show the RSVP access link');
  assert.equal(result.element('cameraLockCard').hidden,false,'a missing personal code explains how to open the invitation');
  result = await camera({},[],200,{endpoint:false});
  assert.equal(result.element('cameraLockCard').hidden,true,'a missing camera endpoint does not pretend the invite code is invalid');
  assert.match(result.element('cameraStatus').textContent,/camera service/);
  result = await camera({});
  assert.equal(result.element('cameraActions').hidden,false,'the locked camera controls remain visible');
  assert.match(result.element('cameraStatus').textContent,/film roll is ready/);
  assert.equal(result.element('cameraStatus').hidden,true,'normal locked state has one notice, not duplicate copy');
  assert.equal(result.element('cameraLockTitle').textContent,'Camera opens\nJan 17, 2027 at 6:30 PM');
  assert.equal(result.element('cameraTakePhoto').disabled,true,'camera controls stay disabled before the open time');
  assert.match(result.element('cameraActionDescription').textContent,/cannot be used until Jan 17, 2027 at 6:30 PM WIB/,'the disabled controls explain when they unlock');
  assert.equal(result.element('cameraRollCard').hidden,false,'the film roll remains visible while locked');
  assert.equal(result.element('cameraExposureCount').textContent,'','the locked roll does not duplicate its camera-open date');
  assert.equal(result.element('cameraUploadCount').textContent,'0 uploaded','the locked roll only shows its upload count');
  assert.match(result.element('cameraGalleryStatus').textContent,/^Album opens Jan 17, 2027 at 9:00 PM$/,'the album shows its own configured time');
  assert.equal(result.element('cameraLockNote').textContent,'','the lock card has no extra photo-privacy copy');
  assert.equal(result.element('cameraLockNote').hidden,true,'the unused lock note stays hidden');
  result = await camera({photos:[{id:'p1'}]});
  assert.equal(result.element('cameraGallery').children.length,1,'an invitee can see their own existing photo before the camera opens');
  assert.equal(result.element('cameraAlbumGrid').children.length,1,'the full album dialog includes photos already visible to this invitee');
  assert.equal(result.element('cameraOpenAlbum').disabled,true,'the full album remains locked until reveal');
  result = await camera({revealAt:'2027-01-17T12:00:00Z'});
  assert.equal(result.element('cameraLockNote').hidden,true,'the lock card has no album note at alternate reveal times');
  result = await camera({unlocked:true});
  assert.equal(result.element('cameraActions').hidden,false);
  assert.equal(result.element('cameraTakePhoto').disabled,false,'camera controls enable at the open time');
  assert.equal(result.element('cameraActionNote').hidden,true,'the unlock note disappears once controls are available');
  // Revealing the album no longer takes the shutter away: the couple shows the
  // album mid-evening and guests keep adding photos until the close time.
  result = await camera({unlocked:true,revealed:true,closeAt:'2027-01-17T15:00:00Z'});
  assert.equal(result.element('cameraActions').hidden,false,'the camera stays usable after the album reveals');
  assert.match(result.element('cameraStatus').textContent,/Keep adding your moments/);
  result = await camera({unlocked:true,revealed:true,closed:true,closeAt:'2027-01-17T15:00:00Z'});
  assert.equal(result.element('cameraActions').hidden,true,'the camera closes at its own time');
  assert.match(result.element('cameraStatus').textContent,/camera is closed/);
  assert.equal(result.element('cameraStatus').hidden,false,'a closed camera explains itself');
  result = await camera({unlocked:true,closed:true,revealed:false,closeAt:'2027-01-17T15:00:00Z'});
  assert.match(result.element('cameraStatus').textContent,/album opens/i,'closing before the reveal still points at the album time');
  assert.equal(result.element('cameraExposureCount').textContent,'Camera closed');
  // Up to the reveal time itself the camera remains closed in the album sense
  // but the shutter is available; only the separate close time shuts it.
  result = await camera({unlocked:true,revealed:true,closeAt:'2099-01-17T15:00:00Z'});
  assert.equal(result.element('cameraActions').hidden,false,'a future close time keeps the shutter available');
  result = await camera({unlocked:true},[{id:1,code:'OTHER12345',blob:new Blob(['photo']),type:'image/jpeg'}]);
  assert.equal(result.uploads.length,0,'another invitation’s queued photos must not upload');
  result = await camera({unlocked:true},[{id:1,blob:new Blob(['legacy photo']),type:'image/jpeg'}]);
  assert.equal(result.uploads.length,0,'unattributed legacy photos must stay on device');
  assert.equal(result.records.length,1);
  result = await camera({unlocked:true},[{id:1,code:'TESTCODE123',blob:new Blob(['photo']),type:'image/jpeg'}],409);
  assert.equal(result.records.length,1,'server rejection must not discard a photo');
  assert.match(result.element('cameraStatus').textContent,/safely queued/);

  result = await camera({unlocked:true,photos:[{id:'p1'}]});
  assert.equal(result.element('cameraGallery').children.length,1,'the preview keeps showing photos this invitee can access before reveal');
  assert.equal(result.element('cameraAlbumGrid').children.length,1,'the full album shows photos this invitee can access before reveal');
  assert.equal(result.element('cameraAlbumEmpty').hidden,true,'the empty message stays hidden when an authorized photo exists');
  assert.equal(result.element('cameraOpenAlbum').disabled,true,'guests cannot open the album before reveal');
  assert.equal(result.element('cameraOpenAlbum').textContent,'Open the album · 1 photo','the disabled button still reports the visible photo count');
  result = await camera({unlocked:true,revealed:true,photos:[{id:'p1'},{id:'p2'}]});
  assert.equal(result.element('cameraGallery').children.length,2,'the preview strip shows the newest photos');
  assert.equal(result.element('cameraAlbumGrid').children.length,2,'the full album holds every approved photo');
  assert.match(result.element('cameraOpenAlbum').textContent,/Open the album · 2 photos/,'the button names how many photos the album holds');
  result = await camera({unlocked:true,revealed:true,photos:[]});
  assert.equal(result.element('cameraOpenAlbum').disabled,false,'a live album opens even when it is still empty');
  result = await camera({unlocked:true,revealed:false,photos:[]});
  assert.equal(result.element('cameraOpenAlbum').disabled,true,'before the reveal an empty album cannot be opened');

  // Without getUserMedia the button keeps the native picker/camera fallback.
  result = await camera({unlocked:true});
  let pickerOpened = false;
  result.element('cameraInput').click = () => { pickerOpened = true; };
  result.element('cameraTakePhoto').click();
  await new Promise(setImmediate);
  assert.equal(pickerOpened,true,'a browser without getUserMedia opens the file input');
  assert.equal(result.element('cameraCapture').open,false);

  // An insecure page also falls back, because the browser refuses the stream.
  result = await camera({unlocked:true},[],200,{media:true,secure:false});
  pickerOpened = false;
  result.element('cameraInput').click = () => { pickerOpened = true; };
  result.element('cameraTakePhoto').click();
  await new Promise(setImmediate);
  assert.equal(pickerOpened,true,'an insecure page opens the file input');

  // The in-page camera opens a live preview, captures a JPEG and stops the stream.
  result = await camera({unlocked:true},[],200,{media:true});
  result.element('cameraTakePhoto').click();
  await new Promise(setImmediate);
  assert.equal(result.element('cameraCapture').open,true,'the live camera dialog opens');
  assert.ok(result.element('cameraPreview').srcObject,'the preview is bound to the stream');
  result.element('cameraShutter').click();
  for (let i=0;i<8;i++) await new Promise(setImmediate);
  assert.equal(result.element('cameraCapture').open,false,'capturing closes the live view');
  assert.equal(result.tracks[0].stopped,true,'the camera is released after capture');
  assert.equal(result.uploads.length,1,'the captured frame uploads through the normal queue');
  assert.equal(result.uploads[0].headers['Content-Type'],'image/jpeg');

  // Cancel releases the camera without queueing anything.
  result = await camera({unlocked:true},[],200,{media:true});
  result.element('cameraTakePhoto').click();
  await new Promise(setImmediate);
  result.element('cameraCancel').click();
  assert.equal(result.element('cameraCapture').open,false);
  assert.equal(result.tracks[0].stopped,true,'cancel releases the camera');
  assert.equal(result.uploads.length,0);

  console.log('Camera behavior passed: RSVP, locked, live, reveal, own-photo visibility, queue ownership, rejection retention, live camera capture and file-picker fallback.');
})().catch(error => { console.error(error); process.exitCode=1; });
