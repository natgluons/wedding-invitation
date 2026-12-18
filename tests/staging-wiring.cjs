// Staging has its own Worker, database and bucket, and config.js routes the
// staging hosts there. If that wiring drifts, a preview would quietly read or
// write the real guests, photos and wishes, so pin every piece of it.
const assert = require('node:assert/strict');
const fs = require('node:fs');

const site = fs.readFileSync('wrangler.jsonc', 'utf8');
const api = fs.readFileSync('validation-worker/wrangler.jsonc', 'utf8');
const config = fs.readFileSync('config.js', 'utf8');

// The site: its own Worker name and the staging- hostname.
assert.match(site, /"env"\s*:\s*\{/, 'the site config declares environments');
assert.match(site, /"name"\s*:\s*"wedding-invitation-staging"/, 'staging has its own site Worker');
assert.match(site, /"pattern"\s*:\s*"staging-wedding-natasha\.richardputra\.com"/, 'staging is served from the staging- host');
assert.match(site, /"custom_domain"\s*:\s*true/, 'the staging host is a custom domain');

// The API: its own Worker, its own database, its own bucket.
assert.match(api, /"name"\s*:\s*"wedding-invitation-validation-staging"/, 'staging has its own API Worker');
// Everything below the staging key belongs to that environment, so the ids and
// names inside it must never be the production ones.
const staging = api.slice(api.indexOf('"staging"'));
assert.match(staging, /"database_name"\s*:\s*"wedding-invitation-validation-staging"/, 'staging has its own database');
assert.match(staging, /"database_id"\s*:\s*"f437f891-e129-4d0b-a852-f75ca308ad62"/, 'staging binds the staging database');
assert.match(staging, /"bucket_name"\s*:\s*"wedding-invitation-photos-staging"/, 'staging has its own bucket');
assert.doesNotMatch(staging, /"database_id"\s*:\s*"fd2e2f4a-/, 'staging never points at the production database');
assert.doesNotMatch(staging, /"bucket_name"\s*:\s*"wedding-invitation-photos"/, 'staging never points at the production bucket');
assert.doesNotMatch(staging, /SYNC_SECRET/, 'staging has no sheet-sync secret');

// The page side: staging hosts get the staging API, a read-only RSVP proxy,
// and a visible reminder that the forms do not save.
assert.match(config, /host\.startsWith\('staging-'\)/, 'the staging- host is detected');
assert.match(config, /wedding-invitation-staging\./, 'the staging workers.dev host is detected too');
assert.match(config, /const api = 'https:\/\/wedding-invitation-validation-staging\.richardputra2910\.workers\.dev'/, 'staging points at the staging API');
assert.match(config, /config\.rsvpEndpoint = api \+ '\/rsvp'/, 'staging points at the staging API for RSVPs');
assert.match(config, /if \(!staging\) return;/, 'production hosts keep the production settings');
assert.match(config, /noindex/, 'staging keeps itself out of search results');
assert.match(config, /changes stay in staging and never reach your guests/, 'the staging banner says where data goes');

console.log('staging-wiring: ok');
