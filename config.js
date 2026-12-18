/* ------------------------------------------------------------------
   Wedding invitation settings
   Edit this one file, then reload the page. Nothing else needs changing.
------------------------------------------------------------------- */
window.WEDDING_CONFIG = {
  // Google Apps Script Web App URL (see README → "RSVP backend").
  // Leave blank to keep the form in preview mode: nothing is sent or saved.
  rsvpEndpoint: 'https://script.google.com/macros/s/AKfycbyqwO8aTk6kJJXZQpbFDJoFfIY3adJMOUPVsQq0yl-_Uy2cCsk0hhW-sT_vFX8uugL9/exec',

  // Fast opening check; Apps Script still authorizes saved data and submissions.
  validationEndpoint: 'https://wedding-invitation-validation.richardputra2910.workers.dev/validate',
  cameraEndpoint: 'https://wedding-invitation-validation.richardputra2910.workers.dev',

  // Event start in ISO-8601 with the event's local offset (Asia/Jakarta).
  weddingDate: '2027-01-17T19:00:00+07:00',
  // The invitation says "until finish", so these end times are a reasonable
  // estimate that keeps calendar apps from rejecting an empty event duration.
  // `end` is optional: when omitted, `calendarDefaultMinutes` is used.
  calendarEvents: [
    {id: 'ceremony', label: 'details.holy', start: '2027-01-17T13:00:00+07:00', end: '2027-01-17T15:00:00+07:00'},
    {id: 'reception', label: 'details.reception', start: '2027-01-17T19:00:00+07:00', end: '2027-01-17T22:00:00+07:00'}
  ],
  calendarDefaultMinutes: 120,
  calendarTimeZone: 'Asia/Jakarta',
  calendarLocation: 'Grand Mercure Kemayoran, Jakarta, Indonesia',
  calendarDetails: '',

  // Public address of the published invitation, used as the base for guest
  // links: the dashboard's "Copy link" and `node tools/generate-links.js`.
  siteUrl: 'https://wedding-natasha.richardputra.com/',

  // Optional WhatsApp number for the "message us instead" fallback.
  // Country code, digits only, no plus sign. Example: '6281234567890'
  contactWhatsApp: ''
};

/* ------------------------------------------------------------------
   Staging
   The staging deployment keeps its own Worker, D1 database and R2 bucket,
   so previewing never touches real guests, photos, wishes or claims. The
   guest list, guestbook and wishlist are edge-owned there, so staging RSVPs
   and wishes stay in staging D1, and a fixed preview guest carries a known
   code. Hosts: staging-wedding-natasha.richardputra.com and
   wedding-invitation-staging.<account>.workers.dev.
------------------------------------------------------------------- */
(function () {
  const host = window.location.hostname;
  const staging = host.startsWith('staging-') || host.startsWith('wedding-invitation-staging.');
  if (!staging) return;
  const api = 'https://wedding-invitation-validation-staging.richardputra2910.workers.dev';
  const config = window.WEDDING_CONFIG;
  config.validationEndpoint = api + '/validate';
  config.cameraEndpoint = api;
  config.rsvpEndpoint = api + '/rsvp';
  config.staging = true;
  // Links copied from the staging dashboard stay on staging, with the
  // staging-only guest codes the seed installed.
  config.siteUrl = 'https://staging-wedding-natasha.richardputra.com/';
  // Staging is a private preview; keep it out of search results even if the
  // link is ever pasted somewhere public.
  const robots = document.createElement('meta');
  robots.name = 'robots';
  robots.content = 'noindex,nofollow';
  document.head.appendChild(robots);
  // Say plainly why a submitted RSVP or wish does not appear afterwards.
  const banner = document.createElement('div');
  banner.textContent = 'Staging preview · changes stay in staging and never reach your guests';
  banner.style.cssText = 'position:fixed;left:0;right:0;bottom:0;z-index:2147483647;' +
    'padding:5px 10px;background:#792a32;color:#fff8ed;text-align:center;' +
    'font:12px/1.4 system-ui,sans-serif;letter-spacing:.02em;pointer-events:none';
  (document.body || document.documentElement).appendChild(banner);
})();
