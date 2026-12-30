(() => {
  const config = window.WEDDING_CONFIG || {};
  const LANG_KEY = 'richard-natasha-lang';
  const params = new URLSearchParams(window.location.search);
  const inviteCode = (params.get('code') || '').trim();
  const VALID_CODE = /^[a-zA-Z0-9]{8,64}$/;

  const translations = {
    en: {
      'meta.title': 'Our Wishlist · Richard & Natasha',
      'wishlist.intro': 'WITH GRATITUDE',
      'wishlist.title': 'Our Wishlist',
      'wishlist.body': 'Should you wish to give us an item from our wishlist, please mark it as claimed to let other guests know that you will be gifting us that item and to avoid duplicate gifts.',
      'wishlist.back': 'Back to invitation',
      'wishlist.toGift': 'Other ways to give',
      'wishlist.empty': 'The wishlist is being prepared.',
      'wishlist.note': 'Changed your mind? You can cancel your gift selection so another guest may choose the item.',
      'wishlist.cancel': 'Cancel',
      'wishlist.loading': 'Loading wishlist...',
      'wishlist.error': 'The wishlist could not be loaded just now.',
      'wishlist.retry': 'Try again',
      'wishlist.needsInvite': 'Open your personal invitation link to see and select gifts.',
      'wishlist.invalidInvite': 'This invitation link is not recognised.',
      'wishlist.progress': '{claimed} of {total} gifts selected',
      'wishlist.available': 'Available to Gift',
      'wishlist.claim': "I'll Gift This",
      'wishlist.claimAria': "I'll Gift This: {name}",
      'wishlist.releaseAria': 'Cancel gift selection for {name}',
      'wishlist.claimed': 'Already Chosen by Another Guest',
      'wishlist.claimedByYou': "You've Chosen to Gift This",
      'wishlist.release': 'Cancel Gift Selection',
      'wishlist.viewStore': 'View item',
      'wishlist.claimTitle': 'Choose this gift?',
      'wishlist.claimBody': "This lets other guests know you've chosen {name} as your gift. You can cancel your selection later if you change your mind.",
      'wishlist.claimConfirm': "I'll Gift This",
      'wishlist.releaseTitle': 'Cancel your gift selection?',
      'wishlist.releaseBody': 'This makes {name} available for other guests again.',
      'wishlist.releaseConfirm': 'Cancel Gift Selection',
      'wishlist.claimDone': 'Thank you. {name} is noted as your gift.',
      'wishlist.releaseDone': 'Your selection of {name} has been cancelled.',
      'wishlist.alreadyTaken': 'Another guest just chose {name} as their gift.',
      'wishlist.failed': 'That did not go through. Please try again.'
    },
    id: {
      'meta.title': 'Hadiah Impian Kami · Richard & Natasha',
      'wishlist.intro': 'DENGAN RASA SYUKUR',
      'wishlist.title': 'Hadiah Impian Kami',
      'wishlist.body': 'Jika Anda ingin memberikan salah satu barang dari daftar hadiah kami, mohon tandai barang tersebut sebagai sudah diklaim agar tamu lain mengetahui bahwa Anda akan memberikannya kepada kami dan untuk menghindari hadiah ganda.',
      'wishlist.back': 'Kembali ke undangan',
      'wishlist.toGift': 'Cara lain memberi hadiah',
      'wishlist.empty': 'Daftar hadiah sedang disiapkan.',
      'wishlist.note': 'Berubah pikiran? Anda dapat membatalkan pilihan kado agar tamu lain dapat memilihnya.',
      'wishlist.cancel': 'Batal',
      'wishlist.loading': 'Memuat daftar hadiah...',
      'wishlist.error': 'Daftar hadiah belum dapat dimuat saat ini.',
      'wishlist.retry': 'Coba lagi',
      'wishlist.needsInvite': 'Buka tautan undangan pribadi Anda untuk melihat dan memilih kado.',
      'wishlist.invalidInvite': 'Tautan undangan ini tidak dikenali.',
      'wishlist.progress': '{claimed} dari {total} kado telah dipilih',
      'wishlist.available': 'Tersedia',
      'wishlist.claim': 'Saya Akan Memberikan Kado Ini',
      'wishlist.claimAria': 'Saya akan memberikan kado ini: {name}',
      'wishlist.releaseAria': 'Batalkan pilihan kado untuk {name}',
      'wishlist.claimed': 'Sudah Dipilih oleh Tamu Lain',
      'wishlist.claimedByYou': 'Anda Telah Memilih Kado Ini untuk Kami',
      'wishlist.release': 'Batalkan Pilihan Kado',
      'wishlist.viewStore': 'Lihat barang',
      'wishlist.claimTitle': 'Pilih kado ini?',
      'wishlist.claimBody': 'Ini memberi tahu tamu lain bahwa Anda memilih {name} sebagai kado untuk kami. Anda dapat membatalkan pilihan nanti jika berubah pikiran.',
      'wishlist.claimConfirm': 'Saya Akan Memberikan Kado Ini',
      'wishlist.releaseTitle': 'Batalkan pilihan kado Anda?',
      'wishlist.releaseBody': 'Ini membuat {name} tersedia kembali untuk tamu lain.',
      'wishlist.releaseConfirm': 'Batalkan Pilihan Kado',
      'wishlist.claimDone': 'Terima kasih. {name} tercatat sebagai kado dari Anda.',
      'wishlist.releaseDone': 'Pilihan Anda untuk {name} telah dibatalkan.',
      'wishlist.alreadyTaken': 'Tamu lain baru saja memilih {name} sebagai kado mereka.',
      'wishlist.failed': 'Belum berhasil. Silakan coba lagi.'
    }
  };

  function detectLanguage() {
    const param = (params.get('lang') || params.get('language') || '').toLowerCase();
    if (param === 'en' || param === 'id') return param;
    try {
      const stored = window.localStorage.getItem(LANG_KEY);
      if (stored === 'en' || stored === 'id') return stored;
    } catch {}
    return 'en';
  }

  let currentLang = detectLanguage();
  const t = key => (translations[currentLang] && translations[currentLang][key]) || translations.en[key] || key;
  const fill = (template, vars) => String(template).replace(/\{(\w+)\}/g, (match, key) => (key in vars ? vars[key] : match));

  const grid = document.getElementById('wishlistGrid');
  const statusBox = document.getElementById('wishlistStatus');
  const emptyBox = document.getElementById('wishlistEmpty');
  const noteBox = document.getElementById('wishlistNote');
  const progressBox = document.getElementById('wishlistProgress');
  const dialog = document.getElementById('claimDialog');
  const dialogTitle = dialog.querySelector('#claimTitle');
  const dialogText = dialog.querySelector('#claimText');
  const dialogConfirm = dialog.querySelector('#claimConfirm');
  const dialogCancel = dialog.querySelector('#claimCancel');

  // The invitation carries `?code=`; keep it on every link we generate so the
  // guest never loses their identity by navigating around the site. The hash
  // (e.g. `#gift`) is preserved, because it is where the guest should land.
  function withCode(href) {
    const url = new URL(href, window.location.href);
    if (inviteCode) url.searchParams.set('code', inviteCode);
    url.searchParams.set('lang', currentLang);
    // The invitation only honours a deep link when `from` is present, so it
    // must be sent with every hash link or the guest lands on the cover again.
    if (url.hash) url.searchParams.set('from', url.hash);
    return url.pathname + url.search + url.hash;
  }

  let wishlist = null;
  let loadState = 'loading';

  const workerBase = () => String(config.validationEndpoint || '').trim();
  const backendEndpoint = () => String(config.rsvpEndpoint || '').trim();

  // Reads go through the validation Worker first: Apps Script answers with a
  // cross-origin redirect and cannot set CORS headers, which mobile browsers
  // block. The Worker forwards server-side and returns plain JSON.
  async function proxyQuery(parameters) {
    const base = workerBase();
    if (!base) throw new Error('no worker');
    const proxy = new URL('/rsvp', base);
    Object.entries(parameters).forEach(([key, value]) => proxy.searchParams.set(key, value));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 12000);
    try {
      const response = await fetch(proxy.href, {signal: controller.signal, cache: 'no-store'});
      if (!response.ok) throw new Error('HTTP ' + response.status);
      return await response.json();
    } finally { clearTimeout(timer); }
  }

  async function backendQuery(parameters) {
    const endpoint = backendEndpoint();
    if (!endpoint) throw new Error('no backend');
    try {
      return await proxyQuery(parameters);
    } catch {
      // Direct fetch only works when the endpoint is same-origin or CORS-enabled;
      // JSONP is deliberately not used here, because mobile browsers block it.
      const url = new URL(endpoint);
      Object.entries(parameters).forEach(([key, value]) => url.searchParams.set(key, value));
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 20000);
      try {
        const response = await fetch(url.href, {signal: controller.signal, cache: 'no-store'});
        if (!response.ok) throw new Error('HTTP ' + response.status);
        return await response.json();
      } finally { clearTimeout(timer); }
    }
  }

  // The edge mirror answers a guest lookup in one call, with `mine` already
  // worked out from the guest's own code. Anything unexpected returns null so
  // the caller keeps using the sheet.
  async function mirrorQuery(code) {
    const base = workerBase();
    if (!base) return null;
    const url = new URL('/invite', base);
    url.searchParams.set('code', code);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 4000);
    try {
      const response = await fetch(url.href, {signal: controller.signal, cache: 'no-store'});
      if (!response.ok) return null;
      const mirror = await response.json();
      if (!mirror || mirror.ok !== true || !mirror.guest || !Array.isArray(mirror.wishlist)) return null;
      return mirror;
    } catch { return null; }
    finally { clearTimeout(timer); }
  }

  function setStatus(message, tone) {
    statusBox.replaceChildren();
    statusBox.classList.toggle('is-error', tone === 'error');
    statusBox.classList.toggle('is-success', tone === 'success');
    statusBox.classList.toggle('is-loading', tone === 'loading');
    if (tone === 'loading') {
      const spinner = document.createElement('span');
      spinner.className = 'wishlist-spinner';
      spinner.setAttribute('aria-hidden', 'true');
      const label = document.createElement('span');
      label.className = 'wishlist-loading-label';
      label.textContent = message || t('wishlist.loading');
      statusBox.append(spinner, label);
      return;
    }
    statusBox.textContent = message || '';
    // Keep a retry affordance reachable when the body failed to load.
    if (loadState === 'error' && message) {
      const retry = document.createElement('button');
      retry.type = 'button';
      retry.className = 'text-button';
      retry.style.marginTop = '10px';
      retry.textContent = t('wishlist.retry');
      retry.addEventListener('click', loadWishlist);
      statusBox.append(document.createElement('br'), retry);
    }
  }

  function ornament() {
    const span = document.createElement('span');
    span.className = 'wishlist-ornament';
    span.setAttribute('aria-hidden', 'true');
    span.innerHTML = '<svg viewBox="0 0 24 24"><path d="M12 3.5c2.4 2.7 3.6 5 3.6 7a3.6 3.6 0 0 1-7.2 0c0-2 1.2-4.3 3.6-7Z"/><path d="M5 14c2.6.6 4.3 2 5 4M19 14c-2.6.6-4.3 2-5 4"/></svg>';
    return span;
  }

  // Reuse loaded image nodes across re-renders (claiming refreshes the whole
  // list) so a confirmed claim does not make every photo download again.
  const imageNodes = new Map();

  function figure(gift, index = 0) {
    const wrap = document.createElement('div');
    // A linked image is decorative: the name sits right below it, so the alt
    // text is left empty to avoid announcing the item twice.
    if (!gift.image) {
      imageNodes.delete(gift.id);
      wrap.className = 'wishlist-figure wishlist-figure--plain';
      wrap.append(ornament());
      return wrap;
    }
    wrap.className = 'wishlist-figure skeleton';
    let img = imageNodes.get(gift.id);
    if (!img || img.dataset.src !== gift.image) {
      img = document.createElement('img');
      img.alt = '';
      img.decoding = 'async';
      img.referrerPolicy = 'no-referrer';
      // The first cards are on screen the moment the list arrives. Start those
      // downloads at once; only the cards further down wait for a scroll.
      img.loading = index < 3 ? 'eager' : 'lazy';
      if (index < 2) img.fetchPriority = 'high';
      img.dataset.src = gift.image;
      img.addEventListener('load', () => img.parentElement?.classList.add('is-loaded'), {once: true});
      img.addEventListener('error', () => {
        // A dead image link must not leave a broken frame behind.
        imageNodes.delete(gift.id);
        img.parentElement?.replaceWith(figure({...gift, image: ''}));
      }, {once: true});
      img.src = gift.image;
      imageNodes.set(gift.id, img);
    }
    wrap.append(img);
    // A cached hit can be complete before the load listener is attached.
    if (img.complete && img.naturalWidth > 0) wrap.classList.add('is-loaded');
    return wrap;
  }

  function card(gift, busy, index) {
    const mine = gift.mine === true;
    const item = document.createElement('li');
    item.className = 'wishlist-card' + (gift.claimed ? ' wishlist-card--claimed' : '') + (busy ? ' wishlist-card--busy' : '');

    item.append(figure(gift, index));

    const body = document.createElement('div');
    body.className = 'wishlist-body';

    const name = document.createElement('h2');
    name.className = 'wishlist-name';
    name.textContent = gift.name;
    body.append(name);

    if (gift.description) {
      const description = document.createElement('p');
      description.className = 'wishlist-description';
      description.textContent = gift.description;
      body.append(description);
    }

    if (gift.price) {
      const price = document.createElement('p');
      price.className = 'wishlist-price';
      price.textContent = gift.price;
      body.append(price);
    }

    const actions = document.createElement('div');
    actions.className = 'wishlist-actions';

    if (mine) {
      // Only the guest who claimed an item sees a release control. Everyone
      // else just sees that it is taken, without learning who took it.
      const badge = document.createElement('span');
      badge.className = 'wishlist-mine';
      badge.textContent = t('wishlist.claimedByYou');
      const release = document.createElement('button');
      release.type = 'button';
      release.className = 'wishlist-release';
      release.textContent = t('wishlist.release');
      release.setAttribute('aria-label', fill(t('wishlist.releaseAria'), {name: gift.name}));
      release.disabled = Boolean(busy);
      release.addEventListener('click', () => confirmChange(gift, true));
      actions.append(badge, release);
    } else if (gift.claimed) {
      const badge = document.createElement('span');
      badge.className = 'wishlist-taken';
      badge.textContent = t('wishlist.claimed');
      actions.append(badge);
    } else {
      const available = document.createElement('span');
      available.className = 'wishlist-available';
      available.textContent = t('wishlist.available');
      actions.append(available);
      if (canClaim) {
        const claim = document.createElement('button');
        claim.type = 'button';
        claim.className = 'wishlist-claim';
        claim.textContent = t('wishlist.claim');
        claim.setAttribute('aria-label', fill(t('wishlist.claimAria'), {name: gift.name}));
        claim.disabled = Boolean(busy);
        claim.addEventListener('click', () => confirmChange(gift, false));
        actions.append(claim);
      }
    }

    if (gift.link) {
      const link = document.createElement('a');
      link.className = 'wishlist-link';
      link.href = gift.link;
      link.target = '_blank';
      link.rel = 'noopener noreferrer nofollow';
      link.textContent = t('wishlist.viewStore');
      const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
      icon.setAttribute('viewBox', '0 0 24 24');
      icon.setAttribute('width', '12'); icon.setAttribute('height', '12');
      icon.setAttribute('fill', 'none'); icon.setAttribute('stroke', 'currentColor');
      icon.setAttribute('stroke-width', '1.6'); icon.setAttribute('stroke-linecap', 'round');
      icon.setAttribute('stroke-linejoin', 'round'); icon.setAttribute('aria-hidden', 'true');
      icon.innerHTML = '<path d="M9 6h9v9m0-9-9 9"/><path d="M15 15v3H6V9h3"/>';
      link.append(icon);
      actions.append(link);
    }

    if (actions.childElementCount) body.append(actions);
    item.append(body);
    return item;
  }

  // Only a verified invitation may claim: claims are bound to the code, so an
  // open page without one is read-only.
  let canClaim = false;
  let busyClaim = '';

  function skeletonCard() {
    const item = document.createElement('li');
    item.className = 'wishlist-skeleton';
    item.setAttribute('aria-hidden', 'true');
    const figure = document.createElement('span');
    figure.className = 'wishlist-skeleton-figure';
    const body = document.createElement('span');
    body.className = 'wishlist-skeleton-body';
    const title = document.createElement('span');
    title.className = 'wishlist-skeleton-line';
    const detail = document.createElement('span');
    detail.className = 'wishlist-skeleton-line wishlist-skeleton-line--short';
    body.append(title, detail);
    item.append(figure, body);
    return item;
  }

  function render() {
    grid.textContent = '';
    const list = wishlist || [];
    emptyBox.hidden = Boolean(list.length) || loadState !== 'ready';
    noteBox.hidden = !list.some(gift => gift.mine);
    const claimed = list.filter(gift => gift.claimed).length;
    progressBox.hidden = !list.length;
    if (list.length) progressBox.textContent = fill(t('wishlist.progress'), {claimed, total: list.length});
    if (loadState === 'loading') {
      for (let i = 0; i < 4; i += 1) grid.append(skeletonCard());
    } else {
      for (const [index, gift] of list.entries()) grid.append(card(gift, busyClaim === gift.id, index));
    }
    for (const el of document.querySelectorAll('[data-i18n]')) el.textContent = t(el.dataset.i18n);
    document.title = t('meta.title');
    document.getElementById('backLink').href = withCode(getBackTarget());
    document.getElementById('giftBack').href = withCode('index.html#gift');
    for (const button of document.querySelectorAll('.lang-switch [data-lang]')) {
      button.setAttribute('aria-pressed', String(button.dataset.lang === currentLang));
    }
  }

  function getBackTarget() {
    // Returning to the invitation should land where the guest left off.
    const from = (params.get('from') || '').trim();
    if (/^#[a-z-]+$/i.test(from)) return 'index.html' + from;
    return 'index.html#gift';
  }

  // Open the connections for the first cards as soon as their addresses are
  // known, so the images can reuse a warm connection instead of paying DNS and
  // TLS on first paint.
  const warmedOrigins = new Set();
  function warmImageConnections(list) {
    for (const gift of list.slice(0, 4)) {
      if (!gift.image) continue;
      let origin;
      try { origin = new URL(gift.image).origin; } catch { continue; }
      if (origin === location.origin || warmedOrigins.has(origin)) continue;
      warmedOrigins.add(origin);
      const link = document.createElement('link');
      link.rel = 'preconnect';
      link.href = origin;
      document.head.append(link);
    }
  }

  // `notice` keeps a confirmation visible across the refresh that follows a
  // claim: the list must be re-read from the sheet, but the success message
  // should not be wiped by that reload.
  async function loadWishlist(notice) {
    if (!VALID_CODE.test(inviteCode)) {
      loadState = inviteCode ? 'invalid' : 'needsInvite';
      canClaim = false;
      wishlist = [];
      setStatus(t(inviteCode ? 'wishlist.invalidInvite' : 'wishlist.needsInvite'), inviteCode ? 'error' : '');
      render();
      return;
    }
    loadState = 'loading';
    canClaim = false;
    setStatus(t('wishlist.loading'), 'loading');
    render();
    try {
      const mirror = await mirrorQuery(inviteCode);
      const result = mirror || await backendQuery({action: 'guest', code: inviteCode});
      if (!result || result.ok !== true || !result.guest) {
        loadState = 'invalid';
        wishlist = [];
        setStatus(t('wishlist.invalidInvite'), 'error');
        render();
        return;
      }
      wishlist = Array.isArray(result.wishlist) ? result.wishlist.map(normalize) : [];
      warmImageConnections(wishlist);
      canClaim = true;
      loadState = 'ready';
      setStatus(notice ? notice.text : '', notice ? notice.tone : '');
    } catch {
      loadState = 'error';
      wishlist = null;
      // A confirmation from a write that did land is still the more useful
      // message, so it outranks the refresh failure.
      setStatus(notice ? notice.text : t('wishlist.error'), notice ? notice.tone : 'error');
    }
    render();
  }

  // Every field is coerced to the shape the renderer expects. The page trusts
  // the backend for content, but never for types.
  function normalize(gift) {
    const id = String(gift.id || '');
    // A stored copy is served by the Worker, so the guest's phone never contacts
    // the shop's CDN. `imagePath` is a same-origin path relative to the Worker
    // origin, which is where `image` used to point.
    const base = workerBase();
    const stored = typeof gift.imagePath === 'string' && (gift.imagePath.startsWith('/wishlist/image/') || gift.imagePath.startsWith('/assets/demo-gifts/'))
      ? new URL(gift.imagePath, base || window.location.href).href
      : '';
    return {
      id,
      name: String(gift.name || ''),
      description: String(gift.description || ''),
      image: stored || (/^https:\/\//i.test(String(gift.image || '')) ? String(gift.image) : ''),
      link: /^https?:\/\//i.test(String(gift.link || '')) ? String(gift.link) : '',
      price: String(gift.price || ''),
      claimed: gift.claimed === true,
      // `mine` comes from the backend, which knows the claimer but only ever
      // tells the guest about their own claim.
      mine: gift.mine === true
    };
  }

  let pending = null;

  function confirmChange(gift, release) {
    pending = {gift, release};
    dialogTitle.textContent = t(release ? 'wishlist.releaseTitle' : 'wishlist.claimTitle');
    dialogText.textContent = fill(t(release ? 'wishlist.releaseBody' : 'wishlist.claimBody'), {name: gift.name});
    dialogConfirm.textContent = t(release ? 'wishlist.releaseConfirm' : 'wishlist.claimConfirm');
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else submitChange();
  }

  async function submitChange() {
    if (!pending) return;
    const {gift, release} = pending;
    pending = null;
    if (dialog.open) dialog.close();
    busyClaim = gift.id;
    render();
    const payload = {
      type: 'claim', code: inviteCode, requestId: crypto.randomUUID(),
      id: gift.id, release
    };
    let notice;
    try {
      const result = await postClaim(payload);
      if (!result || result.ok !== true) {
        notice = {text: t('wishlist.failed'), tone: 'error'};
      } else if (release) {
        notice = {text: fill(t('wishlist.releaseDone'), {name: gift.name}), tone: 'success'};
      } else if (result.byOther) {
        notice = {text: fill(t('wishlist.alreadyTaken'), {name: gift.name}), tone: 'error'};
      } else {
        notice = {text: fill(t('wishlist.claimDone'), {name: gift.name}), tone: 'success'};
      }
    } catch {
      notice = {text: t('wishlist.failed'), tone: 'error'};
    }
    busyClaim = '';
    setStatus(notice.text, notice.tone);
    // Re-read the list so the page reflects the sheet, not the optimistic click.
    await loadWishlist(notice);
  }

  // Claims are written at the edge once the wishlist has been taken over
  // there: a single conditional update answers in milliseconds, with no
  // Apps Script round trip and no forced re-sync. While the sheet still owns
  // the list the Worker answers `sheet`, and the claim falls back to Apps
  // Script exactly as before, so this switch needs no client release of its own.
  async function postClaim(payload) {
    const base = workerBase();
    // `validationEndpoint` carries the `/validate` path, so the claim URL is
    // resolved from the origin the same way the mirror query is.
    const worker = base ? new URL('/wishlist/claim', base) : null;
    if (worker) {
      try {
        const response = await fetch(worker.href, {
          method: 'POST',
          headers: {'Content-Type': 'text/plain;charset=utf-8', 'X-Invitation-Code': payload.code},
          body: JSON.stringify({id: payload.id, release: payload.release, requestId: payload.requestId})
        });
        const result = await response.json().catch(() => null);
        if (result && result.ok === true) return result;
        if (result && result.byOther) return {ok: false, byOther: true};
        // 404 on an older Worker, 409 for "still in the sheet": fall back.
      } catch {}
    }
    const endpoint = backendEndpoint();
    if (!endpoint) return {ok: false, reason: 'unconfigured'};
    try {
      const response = await fetch(endpoint, {
        method: 'POST', headers: {'Content-Type': 'text/plain;charset=utf-8'},
        body: JSON.stringify(payload)
      });
      if (response.ok) {
        const result = await response.json();
        if (typeof result.ok === 'boolean') return result;
      }
    } catch {}
    try {
      await fetch(endpoint, {
        method: 'POST', mode: 'no-cors',
        headers: {'Content-Type': 'text/plain;charset=utf-8'}, body: JSON.stringify(payload)
      });
      for (let attempt = 0; attempt < 4; attempt++) {
        const receipt = await backendQuery({action: 'receipt', code: inviteCode, requestId: payload.requestId});
        if (receipt && receipt.ok === true && !receipt.pending) return receipt;
        await new Promise(resolve => setTimeout(resolve, 1000));
      }
    } catch {}
    return {ok: false, reason: 'network'};
  }

  function setLanguage(lang) {
    if (!translations[lang]) return;
    currentLang = lang;
    document.documentElement.lang = lang;
    try { window.localStorage.setItem(LANG_KEY, lang); } catch {}
    const url = new URL(window.location.href);
    url.searchParams.set('lang', lang);
    window.history.replaceState(null, '', url);
    render();
  }

  for (const button of document.querySelectorAll('.lang-switch [data-lang]')) {
    button.addEventListener('click', () => setLanguage(button.dataset.lang));
  }
  dialogConfirm.addEventListener('click', submitChange);
  dialogCancel.addEventListener('click', () => { pending = null; dialog.close(); });
  dialog.addEventListener('cancel', () => { pending = null; });
  // Clicking the backdrop dismisses without submitting.
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const bounds = dialog.getBoundingClientRect();
    if (event.clientX < bounds.left || event.clientX > bounds.right || event.clientY < bounds.top || event.clientY > bounds.bottom) {
      pending = null;
      dialog.close();
    }
  });

  document.documentElement.lang = currentLang;
  render();
  loadWishlist();
})();
