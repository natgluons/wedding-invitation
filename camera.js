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
  const allQueued = () => transact('readonly', store => store.getAll());
  const deleteQueued = id => transact('readwrite', store => store.delete(id));
  const setStatus = text => { status.textContent = text; };
  const photoUrl = photo => `${endpoint}/camera/photo/${encodeURIComponent(photo.id)}?code=${encodeURIComponent(code)}`;
  function addImage(container, src, alt) {
    const image = document.createElement('img'); image.src = src; image.alt = alt; image.loading = 'lazy'; container.append(image);
  }
  async function drawQueue() {
    queue.replaceChildren();
    for (const photo of await allQueued()) addImage(queue, URL.createObjectURL(photo.blob), 'Waiting to upload');
    document.getElementById('cameraUploadCount').textContent = (await allQueued()).length ? `${(await allQueued()).length} waiting to upload` : '';
  }
  async function state() {
    const response = await fetch(`${endpoint}/camera/state?code=${encodeURIComponent(code)}`, {cache:'no-store'});
    const data = await response.json(); if (!response.ok || !data.ok) throw new Error(data.error || 'Camera is unavailable');
    exposureLimit = data.exposures; used = data.used;
    counter.textContent = `${Math.max(0, exposureLimit-used)} of ${exposureLimit} exposures left`;
    usedLabel.textContent = `${used} uploaded`;
    document.querySelectorAll('.camera-actions input').forEach(input => { input.disabled = used >= exposureLimit; });
    gallery.replaceChildren();
    galleryStatus.textContent = data.revealed ? `${data.photos.length} photos in the wedding album` : 'The album is still developing.';
    for (const photo of data.photos) {
      const link = document.createElement('a'); link.href=photoUrl(photo);link.download=`wedding-photo-${photo.id}`;link.setAttribute('aria-label','Download photo');
      addImage(link, photoUrl(photo), 'A moment from the wedding'); gallery.append(link);
    }
  }
  async function queueFile(file) {
    if (!file) return;
    if (!['image/jpeg','image/png','image/webp'].includes(file.type) || file.size > 12*1024*1024) { setStatus('Choose a JPEG, PNG or WebP photo under 12 MB.'); return; }
    if (used + (await allQueued()).length >= exposureLimit) { setStatus('Your film roll is full.'); return; }
    await transact('readwrite', store => store.add({blob:file,type:file.type,createdAt:Date.now()}));
    await drawQueue(); setStatus('Photo saved on this device. Uploading when there is a connection…'); await flushQueue();
  }
  async function flushQueue() {
    if (!navigator.onLine || !code || !endpoint) return;
    for (const photo of await allQueued()) {
      try {
        const response=await fetch(`${endpoint}/camera/upload`,{method:'POST',headers:{'Content-Type':photo.type,'X-Invitation-Code':code},body:photo.blob});
        const result=await response.json();
        if (!response.ok) { if(response.status===409){await deleteQueued(photo.id);setStatus(result.error||'Your film roll is full.');continue;} throw Error(result.error||'Upload failed'); }
        await deleteQueued(photo.id); used=result.used;
      } catch { setStatus('Upload paused. Your photo is safely queued on this device.'); break; }
    }
    await drawQueue();
    try { await state(); if (!(await allQueued()).length) setStatus('Your photos stay private until the album opens.'); } catch {}
  }
  const adminKey = () => document.getElementById('cameraAdminSecret').value;
  async function adminRequest(path, body) {
    const response=await fetch(`${endpoint}/camera/${path}`,{method:body?'POST':'GET',headers:{Authorization:`Bearer ${adminKey()}`,...(body?{'Content-Type':'application/json'}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const data=await response.json();if(!response.ok||!data.ok)throw Error(data.error||'Camera admin request failed');return data;
  }
  async function reviewPhotos() {
    try {
      const data=await adminRequest('admin');
      const list=document.getElementById('cameraReviewList');list.replaceChildren();
      for(const photo of data.photos){
        const card=document.createElement('article');card.className='camera-review-card';
        const image=document.createElement('img');image.alt='Photo awaiting your review';image.loading='lazy';
        const imageResponse=await fetch(`${endpoint}/camera/photo/${encodeURIComponent(photo.id)}`,{headers:{Authorization:`Bearer ${adminKey()}`}});
        if(!imageResponse.ok)throw Error('Could not load photo for review');
        image.src=URL.createObjectURL(await imageResponse.blob());card.append(image);
        for(const [action,label] of [['approve','Approve photo'],['reject','Reject photo']]){
          const button=document.createElement('button');button.type='button';button.textContent=label;
          button.addEventListener('click',async()=>{try{await adminRequest('moderate',{id:photo.id,action});await reviewPhotos();}catch(error){setStatus(error.message);}});card.append(button);
        }
        list.append(card);
      }
      setStatus(`${data.photos.length} photo${data.photos.length===1?'':'s'} awaiting review.`);
    } catch(error){setStatus(error.message);}
  }
  for(const [id,action] of [['cameraReveal','open'],['cameraHide','close']])document.getElementById(id).addEventListener('click',async()=>{
    try{await adminRequest('reveal',{action});await state();setStatus(action==='open'?'The album is now open to guests.':'The album is private again.');}
    catch(error){setStatus(error.message);}
  });
  document.getElementById('cameraReview').addEventListener('click',reviewPhotos);
  document.getElementById('cameraChoosePhoto').addEventListener('click',()=>fileInputs[1].click());
  for (const input of fileInputs) input.addEventListener('change',()=>{for(const file of input.files)queueFile(file);input.value='';});
  addEventListener('online',flushQueue);
  if (!/^[a-zA-Z0-9]{8,64}$/.test(code) || !endpoint) {
    counter.textContent='Open this camera from your personal invitation link.';
    for(const input of fileInputs)input.disabled=true;
  } else {
    Promise.all([state(),drawQueue()]).then(flushQueue).catch(()=>{counter.textContent='Camera unavailable. Please try again later.';setStatus('We could not load your private film roll.');});
  }
})();
