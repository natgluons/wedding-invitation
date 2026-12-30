CREATE TABLE IF NOT EXISTS guests (
  code_hash TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  max_guests INTEGER NOT NULL CHECK(max_guests BETWEEN 1 AND 100),
  camera_exposures INTEGER NOT NULL DEFAULT 0 CHECK(camera_exposures BETWEEN 0 AND 1200),
  revoked INTEGER NOT NULL CHECK(revoked IN (0,1))
);
CREATE TABLE IF NOT EXISTS sync_state (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  synced_at INTEGER NOT NULL,
  source_version INTEGER NOT NULL
);
-- Digest of the last snapshot the sync actually applied, one hash per part.
-- The sheet pushes the whole guest list every couple of minutes; comparing a
-- hash here lets an unchanged push skip the guest table entirely instead of
-- reading and writing all of it. A missing row means "nothing applied yet".
CREATE TABLE IF NOT EXISTS sync_digest (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  guests TEXT NOT NULL DEFAULT '',
  content TEXT NOT NULL DEFAULT '',
  camera TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT ''
);
-- Gift methods and the wishlist, mirrored so the invitation renders without a
-- round trip to Apps Script. Both are public to a verified guest; the sheet
-- stays the source of truth.
CREATE TABLE IF NOT EXISTS content (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  gifts TEXT NOT NULL,
  wishlist TEXT NOT NULL
);
-- The wishlist starts life as a mirror of the sheet's Wishlist tab, then moves
-- here for good. `wishlist_config.source` decides which side is authoritative:
-- 'sheet' keeps mirroring every sync and sends claims to Apps Script, 'edge'
-- makes these tables the database and ignores the sheet's wishlist from then
-- on. A missing row is the same as 'sheet', so an older database keeps working.
CREATE TABLE IF NOT EXISTS wishlist_config (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  source TEXT NOT NULL CHECK(source IN ('sheet','edge'))
);
CREATE TABLE IF NOT EXISTS wishlist_items (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  image TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  price TEXT NOT NULL DEFAULT '',
  hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1)),
  sort INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  claimed_by_hash TEXT NOT NULL DEFAULT '',
  claim_id TEXT NOT NULL DEFAULT '',
  claimed_at INTEGER
);
CREATE INDEX IF NOT EXISTS wishlist_items_order ON wishlist_items(hidden, sort, name);
-- Gifts used to point at whatever CDN the couple copied the picture from, so a
-- guest's phone fetched Google and Tokopedia thumbnails directly (and saw a
-- broken frame whenever one moved). The Worker now stores its own copy and the
-- guest page is served from here. `display_key` is the resized WebP the
-- dashboard produces; `original_key` is the untouched download, kept so a
-- resize can be redone without going back to the internet.
CREATE TABLE IF NOT EXISTS wishlist_images (
  item_id TEXT PRIMARY KEY,
  source_url TEXT NOT NULL DEFAULT '',
  original_key TEXT NOT NULL DEFAULT '',
  display_key TEXT NOT NULL DEFAULT '',
  content_type TEXT NOT NULL DEFAULT '',
  byte_size INTEGER NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  updated_at INTEGER NOT NULL
);
-- Words of Love. One wish per invitation, so the code hash is the key: editing
-- a wish updates the row instead of appending a second one. `hidden` is the
-- moderation flag the sheet calls Hide, and it survives an edit.
CREATE TABLE IF NOT EXISTS wishes (
  code_hash TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  message TEXT NOT NULL,
  submitted_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0 CHECK(hidden IN (0,1))
);
CREATE INDEX IF NOT EXISTS wishes_feed ON wishes(hidden, submitted_at DESC);
-- Same ownership rule as the wishlist: 'sheet' mirrors the Wishes tab on every
-- sync and keeps saving through Apps Script, 'edge' makes this table the
-- database. A missing row means 'sheet', so an older database keeps working.
CREATE TABLE IF NOT EXISTS wishes_config (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  source TEXT NOT NULL CHECK(source IN ('sheet','edge'))
);
-- Its own digest instead of two more sync_digest columns, because
-- CREATE TABLE IF NOT EXISTS cannot add columns to a database that already has
-- the older table.
CREATE TABLE IF NOT EXISTS wishes_digest (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  wishes TEXT NOT NULL DEFAULT '',
  mode TEXT NOT NULL DEFAULT ''
);
-- Couple's private guest book for tracking invitations, phone numbers, invited
-- events, hosts and WhatsApp send status from /dashboard.
-- Separate from `guests` so sheet syncs never overwrite phone numbers or send checks.
CREATE TABLE IF NOT EXISTS guest_book (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  max_guests INTEGER NOT NULL DEFAULT 2 CHECK(max_guests BETWEEN 1 AND 100),
  events TEXT NOT NULL DEFAULT 'both' CHECK(events IN ('both','holy-matrimony','reception')),
  host TEXT NOT NULL DEFAULT '',
  language TEXT NOT NULL DEFAULT 'en' CHECK(language IN ('en','id')),
  code TEXT NOT NULL DEFAULT '',
  invited INTEGER NOT NULL DEFAULT 0 CHECK(invited IN (0,1)),
  invited_at INTEGER,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS guest_book_order ON guest_book(created_at DESC, name);
-- Append-only RSVP History mirrored from Google Sheets (`RSVP History` tab)
-- and writable from the dashboard so both sides stay in sync.
CREATE TABLE IF NOT EXISTS rsvp_history (
  request_id TEXT PRIMARY KEY,
  submitted_at TEXT NOT NULL,
  submitted_ts INTEGER NOT NULL,
  guest_code TEXT NOT NULL,
  action TEXT NOT NULL DEFAULT 'create' CHECK(action IN ('create','update')),
  name TEXT NOT NULL,
  attendance TEXT NOT NULL CHECK(attendance IN ('attending','not-attending')),
  guests INTEGER NOT NULL DEFAULT 0 CHECK(guests BETWEEN 0 AND 100),
  events TEXT NOT NULL DEFAULT '',
  private_note TEXT NOT NULL DEFAULT '',
  invited_as TEXT NOT NULL DEFAULT '',
  page TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS rsvp_history_time ON rsvp_history(submitted_ts DESC);
CREATE INDEX IF NOT EXISTS rsvp_history_code ON rsvp_history(guest_code, submitted_ts DESC);
CREATE TABLE IF NOT EXISTS camera_state (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  revealed INTEGER NOT NULL DEFAULT 0 CHECK(revealed IN (0,1)),
  updated_at INTEGER NOT NULL
);
-- Both times come from the Settings tab. The camera opens at the first; the
-- album becomes visible to guests at the second. A couple's explicit reveal
-- action overrides the schedule until it is set back to automatic.
CREATE TABLE IF NOT EXISTS camera_schedule (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  camera_open_at INTEGER NOT NULL,
  album_reveal_at INTEGER NOT NULL
);
-- Uploads stop at their own time, separate from the album reveal, so guests can
-- keep adding photos while the album is already visible during the celebration.
-- A missing row means the camera stayed open until its default end of evening.
CREATE TABLE IF NOT EXISTS camera_close (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  camera_close_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS camera_reveal_override (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  mode TEXT NOT NULL CHECK(mode IN ('open','closed')),
  updated_at INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS camera_photos (
  id TEXT PRIMARY KEY,
  code_hash TEXT NOT NULL,
  object_key TEXT NOT NULL UNIQUE,
  content_type TEXT NOT NULL,
  byte_size INTEGER NOT NULL CHECK(byte_size BETWEEN 1 AND 12582912),
  created_at INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'approved' CHECK(status IN ('pending','approved','rejected'))
);
CREATE INDEX IF NOT EXISTS camera_photos_owner ON camera_photos(code_hash, created_at);
-- Photos added from the album dashboard are not tied to a guest invitation,
-- so they use this sentinel owner and do not consume anyone's exposure quota.
-- Keep the value in sync with ALBUM_ADMIN_OWNER in src.mjs.
DROP TRIGGER IF EXISTS camera_exposure_quota;
UPDATE camera_photos SET status='approved' WHERE status='pending';
CREATE TRIGGER camera_exposure_quota BEFORE INSERT ON camera_photos
WHEN NEW.code_hash!='album-admin' AND (NEW.status!='approved' OR (SELECT count(*) FROM camera_photos WHERE code_hash=NEW.code_hash AND status!='rejected') >= COALESCE((SELECT camera_exposures FROM guests WHERE code_hash=NEW.code_hash),0))
BEGIN SELECT RAISE(ABORT,'exposure quota exhausted'); END;
-- Dashboard preferences (e.g. customizable WhatsApp invitation message template).
CREATE TABLE IF NOT EXISTS dashboard_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at INTEGER NOT NULL
);
