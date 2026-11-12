/**
 * Richard & Natasha: RSVP and wishes backend (Google Apps Script)
 *
 * Setup, from the README:
 *   1. Create a Google Sheet. Copy its ID from the URL.
 *   2. Go to https://script.google.com and create a new project, then paste this file.
 *   3. Set SHEET_ID below.
 *   4. Run setup() once and accept the permission prompt.
 *   5. Deploy > New deployment > Web app.
 *        Execute as: Me
 *        Who has access: Anyone
 *   6. Copy the /exec URL into rsvpEndpoint in config.js.
 *
 * Transport: Apps Script cannot answer a CORS preflight, so the browser never
 * fetches this script cross-origin.
 *   Writes arrive as a plain form post (main.js builds a hidden <form> into a
 *   pop-up window). Each request must reply by closing that window.
 *   Reads for the guestbook use JSONP: ?action=wishes&callback=name.
 *
 * Tabs:
 *   RSVP   - one row per guest (re-submitting updates the row)
 *   Wishes - one row per guestbook message; delete a row to hide a wish
 */

const SHEET_ID = 'PASTE_YOUR_GOOGLE_SHEET_ID_HERE';
const RSVP_SHEET = 'RSVP';
const WISHES_SHEET = 'Wishes';
const RSVP_HEADERS = ['Submitted at', 'Name', 'Attendance', 'Guests', 'Message', 'Invited as', 'Page'];
const WISHES_HEADERS = ['Submitted at', 'Name', 'Message'];

function setup() {
  const rsvpSheet = getSheet_(RSVP_SHEET, RSVP_HEADERS);
  const wishesSheet = getSheet_(WISHES_SHEET, WISHES_HEADERS);

  rsvpSheet.setColumnWidth(1, 165);
  rsvpSheet.setColumnWidth(2, 170);
  rsvpSheet.setColumnWidth(5, 320);
  rsvpSheet.setColumnWidth(6, 150);
  rsvpSheet.setColumnWidth(7, 260);

  wishesSheet.setColumnWidth(1, 165);
  wishesSheet.setColumnWidth(2, 170);
  wishesSheet.setColumnWidth(3, 420);

  return 'Ready. RSVP and Wishes tabs are in place.';
}

function doGet(e) {
  const parameter = (e && e.parameter) || {};

  // A guestbook read from the invitation.
  const callback = String(parameter.callback || '');
  if (callback) {
    return jsonp_(callback, {ok: true, wishes: readWishes_()});
  }

  return json_({ok: true, message: 'RSVP endpoint is live.', wishes: readWishes_()});
}

function doPost(e) {
  const lock = LockService.getScriptLock();
  try {
    lock.tryLock(10000);
    const data = parseBody_(e);
    const isWish = String(data.type || 'rsvp') === 'wish';
    const result = isWish ? saveWish_(data) : saveRsvp_(data);

    // The post replaced the invitation in the browser, so hand the guest back
    // with ?sent=1: main.js repaints their answers and confirms on arrival.
    const back = clean_(data.page, 300);
    if (result.ok && /^https?:\/\//i.test(back)) {
      return redirect_(appendTicket_(back, isWish ? 'wish' : 'rsvp'));
    }
    return closePage_(result.ok ? 'Your response is recorded.' : 'Please try again.');
  } catch (error) {
    return closePage_('Please try again.');
  } finally {
    lock.releaseLock();
  }
}

// Adds the return marker without losing an existing query or fragment.
function appendTicket_(url, type) {
  const hash = url.indexOf('#');
  const base = hash === -1 ? url : url.slice(0, hash);
  const fragment = hash === -1 ? '' : url.slice(hash);
  const separator = base.indexOf('?') === -1 ? '?' : '&';
  return `${base}${separator}sent=1&type=${encodeURIComponent(type)}${fragment}`;
}

function saveRsvp_(data) {
  const name = clean_(data.name, 100);
  if (!name) return {ok: false, error: 'Missing name'};

  const sheet = getSheet_(RSVP_SHEET, RSVP_HEADERS);
  const row = [
    Utilities.formatDate(new Date(), 'Asia/Jakarta', 'yyyy-MM-dd HH:mm:ss'),
    name,
    clean_(data.attendance, 20),
    Number(data.guests) || 0,
    clean_(data.message, 500),
    clean_(data.invitedAs, 60),
    clean_(data.page, 300)
  ];

  // A guest submitting twice updates their existing row instead of duplicating it.
  const existingRow = findRowByName_(sheet, name, 2, 2);
  if (existingRow) {
    sheet.getRange(existingRow, 1, 1, row.length).setValues([row]);
  } else {
    sheet.appendRow(row);
  }

  return {ok: true, updated: Boolean(existingRow)};
}

function saveWish_(data) {
  const name = clean_(data.name, 60);
  const message = clean_(data.message, 300);
  if (!name || !message) return {ok: false, error: 'Missing name or message'};

  const sheet = getSheet_(WISHES_SHEET, WISHES_HEADERS);
  sheet.appendRow([new Date(), name, message]);
  return {ok: true};
}

function readWishes_() {
  const sheet = getSheet_(WISHES_SHEET, WISHES_HEADERS);
  const lastRow = sheet.getLastRow();
  if (lastRow < 2) return [];

  const values = sheet.getRange(2, 1, lastRow - 1, WISHES_HEADERS.length).getValues();
  return values
    .filter((row) => String(row[1]).trim() && String(row[2]).trim())
    .map((row) => ({
      submittedAt: row[0] instanceof Date ? row[0].toISOString() : String(row[0]),
      name: String(row[1]).trim(),
      message: String(row[2]).trim()
    }))
    .reverse()
    .slice(0, 60);
}

function parseBody_(e) {
  if (!e) return {};

  // A normal form post sends every field in `parameter`, including `payload`.
  const parameter = e.parameter || {};
  if (parameter.payload) {
    try {
      return JSON.parse(parameter.payload);
    } catch {}
  }
  if (parameter.name || parameter.message) return parameter;

  // JSON clients post a JSON body instead; keep that working for curl tests.
  if (e.postData && e.postData.contents) {
    try {
      return JSON.parse(e.postData.contents);
    } catch {}
  }
  return parameter;
}

function findRowByName_(sheet, name, nameColumn, startRow) {
  const lastRow = sheet.getLastRow();
  if (lastRow < startRow) return 0;
  const values = sheet.getRange(startRow, nameColumn, lastRow - startRow + 1, 1).getValues();
  const wanted = name.toLowerCase();
  for (let index = values.length - 1; index >= 0; index--) {
    if (String(values[index][0]).trim().toLowerCase() === wanted) return index + startRow;
  }
  return 0;
}

function getSheet_(name, headers) {
  const spreadsheet = SpreadsheetApp.openById(SHEET_ID);
  let sheet = spreadsheet.getSheetByName(name);
  if (!sheet) sheet = spreadsheet.insertSheet(name);
  if (sheet.getLastRow() === 0) {
    sheet.appendRow(headers);
    sheet.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    sheet.setFrozenRows(1);
  }
  return sheet;
}

// Prevent spreadsheet formula injection and keep cells tidy.
function clean_(value, maxLength) {
  let text = String(value === undefined || value === null ? '' : value)
    .replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F]/g, '')
    .trim()
    .slice(0, maxLength);
  if (/^[=+\-@]/.test(text)) text = `'${text}`;
  return text;
}

function json_(payload) {
  return ContentService
    .createTextOutput(JSON.stringify(payload))
    .setMimeType(ContentService.MimeType.JSON);
}

// The browser is sitting on a form post, so answer with a page that sends it
// back to the invitation. Apps Script has no HTTP redirect response.
function redirect_(location) {
  return HtmlService
    .createHtmlOutput(
      '<!doctype html><meta charset="utf-8"><title>Thank you</title>' +
      '<script>location.replace(' + JSON.stringify(location) + ');</script>' +
      '<p style="font-family:Georgia,serif;color:#3C2B2A;padding:24px">Returning to the invitation…</p>'
    )
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}

// Wrapped response for the invitation's <script> tag. The name is validated so
// a crafted callback cannot inject script into the page.
function jsonp_(callback, payload) {
  const safe = /^[A-Za-z_$][A-Za-z0-9_$]*(\.[A-Za-z_$][A-Za-z0-9_$]*)*$/.test(callback)
    ? callback
    : 'callback';
  return ContentService
    .createTextOutput(`${safe}(${JSON.stringify(payload)})`)
    .setMimeType(ContentService.MimeType.JAVASCRIPT);
}

// The form post opens a window; this page closes it, and shows a line only when
// the browser refuses to close a window it did not script-open.
function closePage_(message) {
  return HtmlService
    .createHtmlOutput(
      '<!doctype html><meta charset="utf-8"><title>Thank you</title>' +
      '<p style="font-family:Georgia,serif;color:#3C2B2A;padding:24px">' + message + '</p>' +
      '<script>setTimeout(function(){try{window.close();}catch(e){}},200);</script>'
    )
    .setXFrameOptionsMode(HtmlService.XFrameOptionsMode.ALLOWALL);
}
