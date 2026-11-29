(() => {
  const config = window.WEDDING_CONFIG || {};
  const endpoint = String(config.cameraEndpoint || '').replace(/\/$/, '');
  const code = new URLSearchParams(location.search).get('code') || '';
  const status = document.getElementById('cameraStatus');
  const counter = document.getElementById('cameraExposureCount');
  const usedLabel = document.getElementById('cameraUploadCount');
  const gallery = document.getElementById('cameraGallery');
  const galleryStatus = document.getElementById('cameraGalleryStatus');
  const queue = document.getElementById('cameraQueue');
  const fileInputs = [document.getElementById('cameraInput'), document.getElementById('cameraFileInput')];
  let exposureLimit = 0;
  let used = 0;
  let confirmed = false;
  let unlocked = false;
  let revealed = false;
  let flushing = false;
  let dbPromise;

  function db() {
    if (!dbPromise) dbPromise = new Promise((resolve, reject) => {
      const request = indexedDB.open('vowfable-camera', 1);
      request.onupgradeneeded = () => request.result.createObjectStore('uploads', {keyPath:'id',autoIncrement:true});
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
    return dbPromise;
  }
  async function transact(mode, callback) {
    const database = await db();
    return new Promise((resolve, reject) => {
      const transaction = database.transaction('uploads', mode);
      const store = transaction.objectStore('uploads');
      const request = callback(store);
      transaction.oncomplete = () => resolve(request?.result);
      transaction.onerror = () => reject(transaction.error);
      transaction.onabort = () => reject(transaction.error);
    });
  }
  const allQueued = async () => (await transact('readonly', store => store.getAll())).filter(photo => photo.code === code);
  const deleteQueued = id => transact('readwrite', store => store.delete(id));
  const setStatus = text => { status.textContent = text; status.hidden = false; };
  const photoUrl = photo => `${endpoint}/camera/photo/${encodeURIComponent(photo.id)}?code=${encodeURIComponent(code)}`;
  function addImage(container, src, alt) {
    const image = document.createElement('img'); image.src = src; image.alt = alt; image.loading = 'lazy'; container.append(image);
  }
  async function drawQueue() {
    queue.replaceChildren();
    for (const photo of await allQueued()) addImage(queue, URL.createObjectURL(photo.blob), 'Waiting to upload');
    const pending = await allQueued();
    usedLabel.textContent = pending.length ? `${pending.length} waiting to upload` : '';
  }
  async function state() {
    const response = await fetch(`${endpoint}/camera/state?code=${encodeURIComponent(code)}`, {cache:'no-store'});
    const data = await response.json(); if (!response.ok || !data.ok) throw new Error(data.error || 'Camera is unavailable');
    exposureLimit = data.exposures; used = data.used; confirmed = data.confirmed ?? exposureLimit > 0; unlocked = data.unlocked;
    revealed = data.revealed;
    const releaseDate = new Date(data.unlockAt);
    const formatDate = value => new Intl.DateTimeFormat('en-US',{month:'short',day:'numeric',year:'numeric',timeZone:'Asia/Jakarta'}).format(value);
    const formatTime = value => new Intl.DateTimeFormat('en-US',{hour:'numeric',minute:'2-digit',timeZone:'Asia/Jakarta'}).format(value);
    const releaseLabel = `${formatDate(releaseDate)} at ${formatTime(releaseDate)}`;
    const revealDate = data.revealAt ? new Date(data.revealAt) : null;
    const revealLabel = revealDate ? `${formatDate(revealDate)} at ${formatTime(revealDate)}` : '';
    document.getElementById('cameraLockCard').hidden = !confirmed || unlocked;
    document.getElementById('cameraRsvpLink').hidden = confirmed;
    document.getElementById('cameraRollCard').hidden = !unlocked;
    document.getElementById('cameraActions').hidden = !confirmed || !unlocked || revealed || used >= exposureLimit;
    document.getElementById('cameraLockTitle').textContent = `Camera opens\n${releaseLabel}`;
    const gapMinutes = revealDate ? Math.round((revealDate - releaseDate) / 60000) : null;
    const lockNote = document.getElementById('cameraLockNote');
    lockNote.textContent = gapMinutes === 30 ? '(30 minutes before the celebration)' : '';
    lockNote.hidden = gapMinutes !== 30;
    counter.textContent = !confirmed ? 'RSVP to Access' : !unlocked ? `Camera opens\n${releaseLabel}` : `${Math.max(0, exposureLimit-used)} / ${exposureLimit} photos left`;
    usedLabel.textContent = `${used} uploaded`;
    document.querySelectorAll('.camera-actions input, .camera-actions button').forEach(input => { input.disabled = !confirmed || !unlocked || revealed || used >= exposureLimit; });
    fileInputs.forEach(input => { input.disabled = !confirmed || !unlocked || revealed || used >= exposureLimit; });
    gallery.replaceChildren();
    if (!confirmed) setStatus('RSVP “attending” to receive 12 photos per confirmed guest.');
    else if (revealed) setStatus('The camera is closed. Enjoy the wedding album.');
    else if (!unlocked) setStatus(`Your film roll is ready. It opens ${releaseLabel} WIB.`);
    else setStatus('Take candid moments during the celebration. Your photos upload privately and join the shared album when it is revealed.');
    if (confirmed && unlocked && !revealed && used >= exposureLimit) setStatus('Your film roll is full. Enjoy the moments you captured.');
    status.hidden = !revealed && (!unlocked || used < exposureLimit);
    galleryStatus.textContent = revealed ? 'Live now · See photos as they’re added.' : revealLabel ? `Album opens ${revealLabel}` : 'Available during the celebration.';
    document.getElementById('cameraAlbum').dataset.live = String(revealed);
    for (const photo of data.photos) {
      const link = document.createElement('a'); link.href=photoUrl(photo);link.download=`wedding-photo-${photo.id}`;link.setAttribute('aria-label','Download photo');
      addImage(link, photoUrl(photo), 'A moment from the wedding'); gallery.append(link);
    }
  }
  async function queueFile(file) {
    if (!file) return;
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 12*1024*1024) { setStatus('Choose a JPEG, PNG or WebP photo under 12 MB.'); return; }
    if (!confirmed) { setStatus('RSVP “attending” to unlock your film roll.'); return; }
    if (!unlocked) { setStatus('Your film roll is ready. It opens 30 minutes before the celebration.'); return; }
    if (revealed) { setStatus('The camera is closed.'); return; }
    if (used + (await allQueued()).length >= exposureLimit) { setStatus('Your film roll is full.'); return; }
    await transact('readwrite', store => store.add({code,blob:file,type:file.type,createdAt:Date.now()}));
    await drawQueue(); setStatus('Photo saved on this device. Uploading when there is a connection…'); await flushQueue();
  }
  async function flushQueue() {
    if (flushing || !navigator.onLine || !code || !endpoint || !confirmed || !unlocked || revealed) return;
    flushing = true;
    let paused = false;
    try {
    for (const photo of await allQueued()) {
      try {
        const response=await fetch(`${endpoint}/camera/upload`,{method:'POST',headers:{'Content-Type':photo.type,'X-Invitation-Code':code},body:photo.blob});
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
  document.getElementById('cameraTakePhoto')?.addEventListener('click',()=>fileInputs[0].click());
  document.getElementById('cameraChoosePhoto')?.addEventListener('click',()=>fileInputs[1].click());
  document.querySelectorAll('#cameraInput,#cameraFileInput').forEach(input=>input.addEventListener('click',event=>{if(input.disabled)event.preventDefault();}));
  for (const input of fileInputs) input.addEventListener('change',()=>{for(const file of input.files)queueFile(file);input.value='';});
  addEventListener('online',flushQueue);
  if (!/^[a-zA-Z0-9]{8,64}$/.test(code) || !endpoint) {
    counter.textContent='Open this camera from your personal invitation link.';
    document.getElementById('cameraLockCard').hidden = false;
    document.getElementById('cameraLockTitle').textContent = 'Your invitation unlocks your film roll';
    document.getElementById('cameraLockNote').textContent = 'Open this page from your personal invite.';
    document.getElementById('cameraAlbum').hidden = true;
    for(const input of fileInputs)input.disabled=true;
  } else {
    Promise.all([state(),drawQueue()]).then(flushQueue).catch(()=>{counter.textContent='Camera unavailable. Please try again later.';setStatus('We could not load your private film roll.');});
  }
})();
