(() => {
  const config = window.WEDDING_CONFIG || {};
  const endpoint = String(config.cameraEndpoint || '').replace(/\/$/, '');
  const params = new URLSearchParams(location.search);
  const code = params.get('code') || '';
  const bodyMode = document.body?.dataset?.cameraMode || '';
  const publicOpen = bodyMode === 'open';
  const publicMode = publicOpen || bodyMode === 'public' || (!code && params.get('guest') === 'beloved');
  const queueCode = publicOpen ? '__public_open__' : (publicMode ? '__public__' : code);
  const status = document.getElementById('cameraStatus');
  const counter = document.getElementById('cameraExposureCount');
  const usedLabel = document.getElementById('cameraUploadCount');
  const gallery = document.getElementById('cameraGallery');
  const galleryStatus = document.getElementById('cameraGalleryStatus');
  const albumDialog = document.getElementById('cameraAlbumDialog');
  // The preview keeps its own row short; the full grid lives in the dialog.
  const previewCount = () => {
    const grid = document.getElementById('cameraGallery');
    return grid ? Math.max(3, Math.min(4, Math.round(grid.clientWidth / 120) || 3)) : 3;
  };
  const queue = document.getElementById('cameraQueue');
  const fileInputs = [document.getElementById('cameraInput'), document.getElementById('cameraFileInput')];
  const captureDialog = document.getElementById('cameraCapture');
  const preview = document.getElementById('cameraPreview');
  const captureStatus = document.getElementById('cameraCaptureStatus');
  let exposureLimit = 0;
  let unlimited = false;
  let used = 0;
  let deviceToken = '';
  let confirmed = false;
  let rsvpCompleted = Boolean(document.getElementById('savedRsvp') && !document.getElementById('savedRsvp').hidden);
  let unlocked = false;
  let revealed = false;
  let closed = false;
  let flushing = false;
  let pendingUploadCount = 0;
  let stream = null;
  let revealTimer = 0;
  let facingMode = 'environment';
  let dbPromise;

  function db() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open('vowfable-camera', 2);
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames?.contains('uploads')) {
          database.createObjectStore('uploads', {keyPath:'id',autoIncrement:true});
        }
        if (!database.objectStoreNames?.contains('meta')) {
          database.createObjectStore('meta', {keyPath:'key'});
        }
      };
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }
  async function transact(mode, callback, storeName = 'uploads') {
    const database = await db();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction(storeName, mode);
      const store = transaction.objectStore(storeName);
      const request = callback(store);
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }
  async function readDeviceToken() {
    if (!publicMode || deviceToken) return deviceToken;
    try {
      const row = await transact('readonly', store => store.get?.('publicDeviceToken'), 'meta');
      if (row?.value && typeof row.value === 'string') deviceToken = row.value;
    } catch {}
    return deviceToken;
  }
  async function saveDeviceToken(token) {
    if (!token || typeof token !== 'string') return;
    deviceToken = token;
    try {
      await transact('readwrite', store => store.put?.({key:'publicDeviceToken', value:token}), 'meta');
    } catch {}
  }
  const allQueued = async () => (await transact('readonly', store => store.getAll())).filter(photo => photo.code === queueCode);
  const deleteQueued = id => transact('readwrite', store => store.delete(id));
  const setStatus = text => { status.textContent = text; status.hidden = false; };
  function updateUploadCount() {
    usedLabel.textContent = `${used} uploaded${pendingUploadCount ? ` · ${pendingUploadCount} waiting to upload` : ''}`;
  }
  const photoUrl = photo => {
    if (photo.url) return photo.url;
    if (!publicMode) return `${endpoint}/camera/photo/${encodeURIComponent(photo.id)}?code=${encodeURIComponent(code)}`;
    const query = new URLSearchParams();
    if (publicOpen) query.set('open', '1');
    else if (deviceToken) query.set('device', deviceToken);
    const suffix = query.toString() ? `?${query.toString()}` : '';
    return `${endpoint}/camera/public/photo/${encodeURIComponent(photo.id)}${suffix}`;
  };
  function addImage(container, src, alt) {
    // The thumbnail reserves its square and shows a placeholder until the photo
    // arrives, so the album fills in place instead of jumping around.
    const frame = document.createElement('span'); frame.className = 'camera-thumb skeleton';
    const image = document.createElement('img'); image.src = src; image.alt = alt; image.loading = 'lazy';
    const loaded = () => frame.classList.add('is-loaded');
    const failed = () => frame.classList.add('is-failed');
    if (image.complete) { (image.naturalWidth ? loaded : failed)(); }
    else { image.addEventListener('load', loaded, {once:true}); image.addEventListener('error', failed, {once:true}); }
    frame.append(image); container.append(frame);
  }
  async function drawQueue() {
    const pending = await allQueued();
    queue.replaceChildren();
    for (const photo of pending) addImage(queue, URL.createObjectURL(photo.blob), 'Waiting to upload');
    pendingUploadCount = pending.length;
    updateUploadCount();
  }
  async function state() {
    if (publicMode) await readDeviceToken();
    const stateUrl = (() => {
      if (!publicMode) return `${endpoint}/camera/state?code=${encodeURIComponent(code)}`;
      const query = new URLSearchParams();
      if (publicOpen) query.set('open', '1');
      if (deviceToken) query.set('device', deviceToken);
      const suffix = query.toString() ? `?${query.toString()}` : '';
      return `${endpoint}/camera/public/state${suffix}`;
    })();
    const response = await fetch(stateUrl, {cache:'no-store'});
    const data = await response.json(); if (!response.ok || !data.ok) throw new Error(data.error || 'Camera is unavailable');
    if (publicMode && data.deviceToken && data.deviceToken !== deviceToken) await saveDeviceToken(data.deviceToken);
    exposureLimit = data.exposures; unlimited = Boolean(data.public) && !(exposureLimit > 0); used = data.used; confirmed = data.confirmed ?? exposureLimit > 0; unlocked = data.unlocked;
    revealed = data.revealed;
    closed = data.closed ?? Date.now() >= new Date(data.closeAt).getTime();
    const releaseDate = new Date(data.unlockAt);
    const formatDate = value => new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'Asia/Jakarta'}).format(value);
    const formatLongDate = value => new Intl.DateTimeFormat('en-US',{month:'long',day:'numeric',year:'numeric',timeZone:'Asia/Jakarta'}).format(value);
    const formatTime = value => new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit',timeZone:'Asia/Jakarta'}).format(value);
    const releaseLabel = `${formatDate(releaseDate)} at ${formatTime(releaseDate)}`;
    const revealDate = data.revealAt ? new Date(data.revealAt) : null;
    const revealLabel = revealDate ? `${formatDate(revealDate)} at ${formatTime(revealDate)}` : '';
    const closeDate = data.closeAt ? new Date(data.closeAt) : null;
    const closeLabel = closeDate ? `${formatDate(closeDate)} at ${formatTime(closeDate)}` : '';
    const full = !unlimited && confirmed && used >= exposureLimit;
    const needsRsvp = !confirmed && !rsvpCompleted;
    document.getElementById('cameraLockCard').hidden = confirmed && unlocked;
    document.getElementById('cameraRsvpLink').hidden = true;
    document.getElementById('cameraRollCard').hidden = false;
    // The camera stays usable after the album reveals; only the close time or a
    // used-up roll takes the shutter away.
    document.getElementById('cameraActions').hidden = closed || full;
    document.getElementById('cameraLockTitle').textContent = `Camera opens\n${releaseLabel}`;
    const lockNote = document.getElementById('cameraLockNote');
    lockNote.textContent = '';
    lockNote.hidden = true;
    const actionNote = document.getElementById('cameraActionNote');
    const actionTitle = document.getElementById('cameraActionTitle');
    const actionDescription = document.getElementById('cameraActionDescription');
    const actionAvailability = document.getElementById('cameraActionAvailability');
    actionTitle.textContent = needsRsvp ? 'RSVP to Unlock' : '';
    actionDescription.textContent = needsRsvp
      ? 'An RSVP is required from every invited guest, whether you are able to attend or not. Please confirm your response to unlock our wedding camera and share your favorite moments with us.'
      : confirmed && !unlocked ? `These controls cannot be used until ${releaseLabel} WIB.` : '';
    actionAvailability.textContent = needsRsvp
      ? `Available ${formatLongDate(releaseDate)} · ${formatTime(releaseDate)} WIB`
      : '';
    actionNote.hidden = closed || rsvpCompleted || (confirmed && (unlocked || full));
    counter.textContent = !confirmed ? '' : !unlocked ? '' : closed ? 'Camera closed' : unlimited ? '' : `${Math.max(0, exposureLimit-used)} / ${exposureLimit} photos left`;
    counter.hidden = !confirmed || (unlimited && !closed);
    updateUploadCount();
    document.querySelectorAll('.camera-actions input, .camera-actions button').forEach(input => { input.disabled = !confirmed || !unlocked || closed || full; });
    fileInputs.forEach(input => { input.disabled = !confirmed || !unlocked || closed || full; });
    if (!confirmed || !unlocked || closed || full) stopStream();
    gallery.replaceChildren();
    if (!confirmed) setStatus('RSVP “attending” to receive 12 photos per confirmed guest. An RSVP is required from every invited guest, even if you are unable to attend.');
    else if (closed) setStatus(revealed ? 'The camera is closed. Enjoy the wedding album.' : `The camera is closed. The album opens ${revealLabel} WIB.`);
    else if (!unlocked) setStatus(`Your film roll is ready. It opens ${releaseLabel} WIB.`);
    else if (revealed) setStatus(`The album is live. Keep adding your moments until the camera closes ${closeLabel} WIB.`);
    else setStatus('Take candid moments during the celebration. Your photos upload privately and join the shared album when it is revealed.');
    if (confirmed && unlocked && !closed && full) setStatus('Your film roll is full. Enjoy the moments you captured.');
    // One notice at a time: a closed camera or a full roll explains why the
    // shutter is gone, while a normal locked state is already explained by the
    // lock card and an open camera speaks for itself.
    status.hidden = !(closed || (confirmed && unlocked && full));
    galleryStatus.textContent = revealed ? 'Live now · See photos as they’re added.' : revealLabel ? `Album opens ${revealLabel}` : 'Available during the celebration.';
    document.getElementById('cameraAlbum').dataset.live = String(revealed);
    const albumPhotos = data.photos;
    const emptyCopy = revealed
      ? 'No photos yet. The album fills as your guests add theirs.'
      : revealLabel
        ? `Photos will appear here when the wedding album opens ${revealLabel} WIB.`
        : 'Photos will appear here when the wedding album opens.';
    for (const id of ['cameraAlbumEmpty', 'cameraAlbumDialogEmpty']) {
      const empty = document.getElementById(id);
      if (empty) { empty.hidden = albumPhotos.length > 0; empty.textContent = emptyCopy; }
    }
    // Before reveal, the API returns only this invitee's own photos.
    const preview = albumPhotos.slice(0, previewCount());
    for (const photo of preview) {
      const link = document.createElement('a'); link.href=photoUrl(photo);link.download=`wedding-photo-${photo.id}`;link.setAttribute('aria-label','Download photo');
      addImage(link, photoUrl(photo), 'A moment from the wedding'); gallery.append(link);
    }
    const albumGrid = document.getElementById('cameraAlbumGrid');
    if (albumGrid) {
      albumGrid.replaceChildren();
      for (const photo of albumPhotos) {
        const link = document.createElement('a'); link.href=photoUrl(photo);link.download=`wedding-photo-${photo.id}`;link.setAttribute('aria-label','Download photo');
        addImage(link, photoUrl(photo), 'A moment from the wedding'); albumGrid.append(link);
      }
    }
    const openAlbum = document.getElementById('cameraOpenAlbum');
    if (openAlbum) {
      openAlbum.disabled = !confirmed || !revealed;
      openAlbum.textContent = albumPhotos.length ? `Open the album · ${albumPhotos.length} photo${albumPhotos.length === 1 ? '' : 's'}` : 'Open the album';
    }
    const albumDialogStatus = document.getElementById('cameraAlbumDialogStatus');
    if (albumDialogStatus) albumDialogStatus.textContent = galleryStatus.textContent;
    // `revealAt` is the sheet's "Album reveal at", sent to the Worker by Apps
    // Script. Re-fetch when that time (or the close time) arrives so the
    // "Open the album" button and the album grid follow the schedule even when
    // the invitation stays open across the reveal.
    if (typeof clearTimeout === 'function') clearTimeout(revealTimer);
    if (typeof setTimeout === 'function') {
      const now = Date.now();
      const next = [data.revealAt, data.closeAt]
        .map(value => value ? new Date(value).getTime() : NaN)
        .filter(time => Number.isFinite(time) && time > now)
        .sort((a, b) => a - b)[0];
      // While the album is still hidden, also re-check once a minute so a
      // changed "Album reveal at" reaches a page that is already open.
      let delay = next ? next - now + 1000 : 0;
      if (!data.revealed) delay = delay ? Math.min(delay, 60000) : 60000;
      if (delay) revealTimer = setTimeout(() => { state().catch(() => {}); }, Math.min(delay, 2147483647));
    }
  }
  const PHOTO_MAX_EDGE = 1280;
  const PHOTO_QUALITY = 0.78;
  async function resizePhotoForAlbum(file) {
    if (typeof createImageBitmap !== 'function') return file;
    try {
      const bitmap = await createImageBitmap(file);
      const longest = Math.max(bitmap.width, bitmap.height);
      const scale = Math.min(1, PHOTO_MAX_EDGE / longest);
      const width = Math.max(1, Math.round(bitmap.width * scale));
      const height = Math.max(1, Math.round(bitmap.height * scale));
      const canvas = document.createElement('canvas');
      canvas.width = width; canvas.height = height;
      canvas.getContext('2d').drawImage(bitmap, 0, 0, width, height);
      bitmap.close?.();
      let blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/webp', PHOTO_QUALITY));
      let type = 'image/webp';
      if (!blob) {
        blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
        type = 'image/jpeg';
      }
      if (blob && (scale < 1 || blob.size < file.size)) {
        return new File([blob], `wedding-${Date.now()}.${type === 'image/webp' ? 'webp' : 'jpg'}`, {type});
      }
    } catch {}
    return file;
  }
  async function queueFile(file) {
    if (!file) return;
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 12*1024*1024) { setStatus('Choose a JPEG, PNG or WebP photo under 12 MB.'); return; }
    if (!confirmed) { setStatus('Your RSVP is required. Please confirm your response to unlock your film roll.'); return; }
    if (!unlocked) { setStatus('Your film roll is ready. It opens before the celebration.'); return; }
    if (closed) { setStatus('The camera is closed.'); return; }
    if (!unlimited && used + (await allQueued()).length >= exposureLimit) { setStatus('Your film roll is full.'); return; }
    const prepared = await resizePhotoForAlbum(file);
    await transact('readwrite', store => store.add({code:queueCode,blob:prepared,type:prepared.type,createdAt:Date.now()}));
    await drawQueue(); setStatus('Photo saved on this device. Uploading when there is a connection…'); await flushQueue();
  }
  async function flushQueue() {
    if (flushing || !navigator.onLine || (!code && !publicMode) || !endpoint || !confirmed || !unlocked || closed) return;
    if (publicMode && !deviceToken) return;
    flushing = true;
    let paused = false;
    try {
    for (const photo of await allQueued()) {
      try {
        const uploadUrl = publicMode
          ? `${endpoint}/camera/public/upload${publicOpen ? '?open=1' : ''}`
          : `${endpoint}/camera/upload`;
        const uploadHeaders = publicMode
          ? {'Content-Type':photo.type,'X-Camera-Device':deviceToken}
          : {'Content-Type':photo.type,'X-Invitation-Code':code};
        const response=await fetch(uploadUrl,{method:'POST',headers:uploadHeaders,body:photo.blob});
        const result=await response.json();
        if (!response.ok) throw Error(result.error||'Upload failed');
        await deleteQueued(photo.id); used=result.used;
      } catch { paused = true; break; }
    }
    await drawQueue();
    try { await state(); } catch {}
    if (paused) setStatus('Upload paused. Your photo is safely queued on this device.');
    } finally { flushing = false; }
  }
  function stopStream() {
    if (stream) for (const track of stream.getTracks()) track.stop();
    stream = null;
    if (preview) preview.srcObject = null;
    if (captureDialog?.open) captureDialog.close();
  }
  async function startStream() {
    stopStream();
    stream = await navigator.mediaDevices.getUserMedia({video:{facingMode},audio:false});
    preview.srcObject = stream;
    try { await preview.play(); } catch {}
    captureStatus.textContent = '';
    captureDialog.showModal();
  }
  async function openCamera() {
    if (!confirmed || !unlocked || closed || (!unlimited && used >= exposureLimit)) return;
    // Desktop browsers and older phones get the file picker instead. The
    // in-page camera needs a secure page and getUserMedia.
    if (!window.isSecureContext || !navigator.mediaDevices?.getUserMedia || typeof captureDialog?.showModal !== 'function') {
      fileInputs[0].click(); return;
    }
    try { await startStream(); }
    catch {
      captureStatus.textContent = '';
      setStatus('Camera unavailable. Choose a photo instead.');
      fileInputs[0].click();
    }
  }
  async function capturePhoto() {
    if (!stream) return;
    const track = stream.getVideoTracks()[0];
    const settings = track?.getSettings?.() || {};
    const rawW = settings.width || preview.videoWidth || 1280;
    const rawH = settings.height || preview.videoHeight || 720;
    const scale = Math.min(1, PHOTO_MAX_EDGE / Math.max(rawW, rawH));
    const width = Math.max(1, Math.round(rawW * scale));
    const height = Math.max(1, Math.round(rawH * scale));
    const canvas = document.createElement('canvas');
    canvas.width = width; canvas.height = height;
    canvas.getContext('2d').drawImage(preview, 0, 0, width, height);
    const blob = await new Promise(resolve => canvas.toBlob(resolve, 'image/jpeg', 0.8));
    stopStream();
    if (!blob) { setStatus('Could not capture that frame. Try again.'); return; }
    await queueFile(new File([blob], `wedding-${Date.now()}.jpg`, {type:'image/jpeg'}));
  }
  async function switchCamera() {
    facingMode = facingMode === 'environment' ? 'user' : 'environment';
    try { await startStream(); }
    catch { stopStream(); setStatus('Could not switch camera. Choose a photo instead.'); }
  }
  document.getElementById('cameraTakePhoto')?.addEventListener('click', openCamera);
  document.addEventListener('wedding:rsvp-state', event => {
    rsvpCompleted = Boolean(event.detail?.submitted);
    if (!rsvpCompleted) return;
    document.getElementById('cameraActionTitle').textContent = '';
    document.getElementById('cameraActionDescription').textContent = '';
    document.getElementById('cameraActionAvailability').textContent = '';
    document.getElementById('cameraActionNote').hidden = true;
  });
  document.getElementById('cameraShutter')?.addEventListener('click', capturePhoto);
  document.getElementById('cameraSwitch')?.addEventListener('click', switchCamera);
  document.getElementById('cameraCancel')?.addEventListener('click', stopStream);
  captureDialog?.addEventListener('close', stopStream);
  document.addEventListener?.('visibilitychange', () => { if (document.hidden) stopStream(); else state().catch(() => {}); });
  document.getElementById('cameraChoosePhoto')?.addEventListener('click',()=>fileInputs[1].click());
  document.getElementById('cameraOpenAlbum')?.addEventListener('click', () => {
    if (!albumDialog || typeof albumDialog.showModal !== 'function') { document.getElementById('cameraGallery')?.scrollIntoView({block:'center'}); return; }
    albumDialog.showModal();
  });
  document.querySelectorAll('#cameraInput,#cameraFileInput').forEach(input=>input.addEventListener('click',event=>{if(input.disabled)event.preventDefault();}));
  for (const input of fileInputs) input.addEventListener('change',()=>{for(const file of input.files)queueFile(file);input.value='';});
  addEventListener('online',flushQueue);
  if (!publicMode && !/^[a-zA-Z0-9]{8,64}$/.test(code)) {
    counter.textContent='Open this camera from your personal invitation link.';
    document.getElementById('cameraRsvpLink').hidden = true;
    document.getElementById('cameraLockCard').hidden = false;
    document.getElementById('cameraLockTitle').textContent = 'Your invitation unlocks your film roll';
    document.getElementById('cameraLockNote').textContent = 'Open this page from your personal invite.';
    document.getElementById('wedding-album').hidden = true;
    document.getElementById('cameraAlbum').hidden = true;
    for(const input of fileInputs)input.disabled=true;
  } else if (!endpoint) {
    counter.textContent='Camera unavailable. Please try again later.';
    document.getElementById('cameraRollCard').hidden = false;
    document.getElementById('cameraGalleryStatus').textContent='The wedding album is temporarily unavailable.';
    setStatus('We could not connect to the private camera service.');
    for(const input of fileInputs)input.disabled=true;
  } else {
    Promise.all([state(),drawQueue()]).then(flushQueue).catch(()=>{counter.textContent='Camera unavailable. Please try again later.';setStatus('We could not load your private film roll.');});
  }
})();
