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
-- Gift methods and the wishlist, mirrored so the invitation renders without a
-- round trip to Apps Script. Both are public to a verified guest; the sheet
-- stays the source of truth.
CREATE TABLE IF NOT EXISTS content (
  id INTEGER PRIMARY KEY CHECK(id = 1),
  gifts TEXT NOT NULL,
  wishlist TEXT NOT NULL
);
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
