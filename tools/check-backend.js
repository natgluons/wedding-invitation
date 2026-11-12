#!/usr/bin/env node
/**
 * Checks the RSVP/guestbook round trip without a real Google account.
 *
 *   node tools/check-backend.js
 *
 * Starts a static server for the invitation plus a mock that behaves like the
 * deployed Apps Script (form post in, store, return page out with ?sent=1),
 * then drives headless Chromium through both forms. Exits non-zero on failure.
 * Needs `chromium` on PATH. Does not touch config.js.
 */
const {spawn} = require('node:child_process');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const ROOT = path.resolve(__dirname, '..');
const SITE_PORT = 8771;
const MOCK_PORT = 8772;
const failures = [];
const check = (name, ok, detail = '') => {
  console.log(`${ok ? 'ok  ' : 'FAIL'}  ${name}${detail ? `  (${detail})` : ''}`);
  if (!ok) failures.push(name);
};
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// --- mock Apps Script -------------------------------------------------------
const rows = {rsvp: [], wishes: []};
const mock = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/__rows') {
    res.writeHead(200, {'Content-Type': 'application/json'});
    return res.end(JSON.stringify(rows));
  }
  if (req.method === 'GET' && url.searchParams.get('callback')) {
    res.writeHead(200, {'Content-Type': 'application/javascript'});
    return res.end(`${url.searchParams.get('callback')}(${JSON.stringify({ok: true, wishes: rows.wishes})})`);
  }
  if (req.method !== 'POST') {
    res.writeHead(200, {'Content-Type': 'text/html'});
    return res.end('live');
  }
  let body = '';
  req.on('data', (chunk) => { body += chunk; });
  req.on('end', () => {
    const data = JSON.parse(new URLSearchParams(body).get('payload') || '{}');
    const isWish = String(data.type) === 'wish';
    if (isWish) {
      rows.wishes.push({name: data.name, message: data.message, submittedAt: new Date().toISOString()});
    } else {
      rows.rsvp.push({name: data.name, attendance: data.attendance, guests: data.guests, message: data.message});
    }
    // Mirrors appendTicket_ + redirect_ in Code.gs.
    const back = new URL(data.page);
    back.searchParams.set('sent', '1');
    back.searchParams.set('type', isWish ? 'wish' : 'rsvp');
    res.writeHead(200, {'Content-Type': 'text/html'});
    res.end(`<!doctype html><meta charset="utf-8"><script>location.replace(${JSON.stringify(back.toString())});</script>`);
  });
});

// --- static server that injects a test endpoint ------------------------------
const site = http.createServer((req, res) => {
  const url = new URL(req.url, 'http://x');
  const file = url.pathname === '/' ? '/index.html' : url.pathname;
  if (file === '/config.js') {
    // The real config stays empty; the harness supplies the endpoint.
    res.writeHead(200, {'Content-Type': 'application/javascript'});
    return res.end(`window.WEDDING_CONFIG = {rsvpEndpoint: 'http://127.0.0.1:${MOCK_PORT}/exec'};`);
  }
  const full = path.join(ROOT, file);
  if (!full.startsWith(ROOT) || !fs.existsSync(full)) {
    res.writeHead(404);
    return res.end('not found');
  }
  const types = {'.html': 'text/html', '.css': 'text/css', '.js': 'application/javascript', '.svg': 'image/svg+xml', '.jpg': 'image/jpeg', '.png': 'image/png'};
  res.writeHead(200, {'Content-Type': types[path.extname(full)] || 'application/octet-stream'});
  fs.createReadStream(full).pipe(res);
});

async function cdp(port = 9310) {
  const profile = fs.mkdtempSync(path.join(os.tmpdir(), 'inv-check-'));
  const chrome = spawn('chromium', ['--headless=new', '--no-sandbox', '--disable-gpu', `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, 'about:blank'], {stdio: 'ignore'});
  let target;
  for (let i = 0; i < 80 && !target; i++) {
    try {
      target = await fetch(`http://127.0.0.1:${port}/json/new?about:blank`, {method: 'PUT'}).then((r) => r.json());
    } catch {
      await sleep(100);
    }
  }
  if (!target) throw new Error('chromium did not start');
  const ws = new WebSocket(target.webSocketDebuggerUrl);
  await new Promise((r) => ws.addEventListener('open', r, {once: true}));
  let id = 0;
  const pending = new Map();
  const errors = [];
  ws.addEventListener('message', (event) => {
    const message = JSON.parse(event.data);
    if (message.method === 'Runtime.exceptionThrown') errors.push(message.params.exceptionDetails.text);
    if (!pending.has(message.id)) return;
    const {resolve} = pending.get(message.id);
    pending.delete(message.id);
    resolve(message.result);
  });
  const send = (method, params = {}) => new Promise((resolve) => {
    const callId = ++id;
    pending.set(callId, {resolve});
    ws.send(JSON.stringify({id: callId, method, params}));
  });
  const evaluate = async (expression) => {
    const result = await send('Runtime.evaluate', {expression, returnByValue: true, awaitPromise: true});
    if (result.exceptionDetails) throw new Error(JSON.stringify(result.exceptionDetails).slice(0, 300));
    return result.result.value;
  };
  return {
    chrome, ws, send, evaluate, errors,
    close() {
      ws.close();
      chrome.kill();
      // Chromium may still be flushing the throwaway profile; a leftover temp
      // directory is harmless, a crash here would hide the real result.
      try { fs.rmSync(profile, {recursive: true, force: true, maxRetries: 5, retryDelay: 100}); } catch {}
    }
  };
}

(async () => {
  await new Promise((r) => site.listen(SITE_PORT, r));
  await new Promise((r) => mock.listen(MOCK_PORT, r));
  let browser;
  try {
    browser = await cdp();
    const {send, evaluate, errors} = browser;
    await send('Page.enable');
    await send('Runtime.enable');
    await send('Emulation.setDeviceMetricsOverride', {width: 390, height: 844, deviceScaleFactor: 1, mobile: true});
    await send('Page.navigate', {url: `http://127.0.0.1:${SITE_PORT}/?to=Check%20Guest`});
    await sleep(1500);
    check('invitation loads without errors', errors.length === 0, errors.join('; ').slice(0, 200));

    await evaluate("document.getElementById('skipOpening').click()");
    await sleep(300);
    await evaluate("document.getElementById('guestMessage').value='Check note'");
    await evaluate("document.getElementById('rsvpForm').requestSubmit()");
    await sleep(3500);
    check('RSVP returns to the invitation', (await evaluate('location.search')).includes('sent=1&type=rsvp'));
    check('RSVP row reached the sheet', rows.rsvp.length === 1, JSON.stringify(rows.rsvp[0] || null));
    check('RSVP row keeps the guest name', rows.rsvp[0] && rows.rsvp[0].name === 'Check Guest');
    check('RSVP row keeps the message', rows.rsvp[0] && rows.rsvp[0].message === 'Check note');
    check('RSVP answers are repainted', (await evaluate("document.getElementById('guestMessage').value")) === 'Check note');
    check('RSVP confirmation is shown', (await evaluate("document.getElementById('formStatus').textContent")).includes('received'));

    await evaluate("document.getElementById('wishName').value='Check Guest'; document.getElementById('wishMessage').value='Check wish'");
    await evaluate("document.getElementById('wishForm').requestSubmit()");
    await sleep(3500);
    check('wish returns to the invitation', (await evaluate('location.search')).includes('type=wish'));
    check('wish row reached the sheet', rows.wishes.length === 1, JSON.stringify(rows.wishes[0] || null));
    check('wish confirmation is shown', (await evaluate("document.getElementById('wishStatus').textContent")).includes('added'));
    check('wish appears in the feed', (await evaluate("document.querySelectorAll('.wish-item').length")) >= 1);
    check('no runtime errors during the round trip', errors.length === 0, errors.join('; ').slice(0, 200));
  } finally {
    browser?.close();
    site.close();
    mock.close();
  }

  console.log(failures.length ? `\n${failures.length} check(s) failed` : '\nall checks passed');
  process.exit(failures.length ? 1 : 0);
})().catch((error) => {
  console.error(error);
  process.exit(1);
});
