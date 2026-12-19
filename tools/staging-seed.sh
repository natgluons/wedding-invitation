#!/usr/bin/env bash
# Rebuild the staging database and gift pictures from production.
#
# Staging has its own Worker, D1 database and R2 bucket. This copies the small
# reference tables a preview needs (guests, gifts, wishlist, camera times,
# wishes, RSVPs) and leaves everything that only makes sense in production (sheet
# sync state, uploaded album photos) behind. The guest list, guestbook and
# wishlist are edge-owned there, so a staging RSVP or wish stays in staging and
# never reaches a real guest, and a fixed preview guest carries a known code.
#
# Run from the repository root:
#   tools/staging-seed.sh
set -euo pipefail

PROD_DB=wedding-invitation-validation
STAGING_DB=wedding-invitation-validation-staging
PROD_API=https://wedding-invitation-validation.richardputra2910.workers.dev
STAGING_BUCKET=wedding-invitation-photos-staging
TABLES='guests|guest_details|guests_config|rsvp_responses|content|wishlist_config|wishlist_items|wishlist_images|wishes|wishes_config|camera_schedule|camera_close'

case "$STAGING_DB" in
  *-staging) ;;
  *) echo "refusing to run: $STAGING_DB is not a staging database" >&2; exit 1 ;;
esac

work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

echo "1/5 export $PROD_DB"
npx wrangler d1 export "$PROD_DB" --remote --output "$work/prod.sql" >/dev/null

echo "2/5 build the seed"
{
  echo "DELETE FROM wishlist_images;"
  echo "DELETE FROM wishlist_items;"
  echo "DELETE FROM wishlist_config;"
  echo "DELETE FROM content;"
  echo "DELETE FROM rsvp_responses;"
  echo "DELETE FROM guest_details;"
  echo "DELETE FROM guests_config;"
  echo "DELETE FROM guests;"
  echo "DELETE FROM wishes;"
  echo "DELETE FROM wishes_config;"
  echo "DELETE FROM camera_schedule;"
  echo "DELETE FROM camera_close;"
  grep -E "^INSERT INTO \"($TABLES)\"" "$work/prod.sql" || true
  now=$(date +%s)
  cat <<SQL
-- Preview only: the wishlist, guest list and guestbook live here instead of the
-- sheet, every guest has a full photo roll, and the camera is open now rather
-- than on the wedding day.
UPDATE wishlist_config SET source='edge';
INSERT INTO guests_config(id, source) VALUES(1, 'edge') ON CONFLICT(id) DO UPDATE SET source='edge';
INSERT INTO wishes_config(id, source) VALUES(1, 'edge') ON CONFLICT(id) DO UPDATE SET source='edge';
UPDATE guests SET camera_exposures=0;
UPDATE camera_schedule SET camera_open_at=$((now * 1000 - 7200000)), album_reveal_at=$((now * 1000 - 3600000));
UPDATE camera_close SET camera_close_at=$((now * 1000 + 2592000000));
-- A fixed preview guest with a known code (its code_hash is sha256 of
-- STGPREVIEW01) so an invitation link, the RSVP form and the dashboard's
-- link and message buttons can be exercised end to end on staging.
INSERT OR REPLACE INTO guests(code_hash, name, max_guests, camera_exposures, revoked)
  VALUES('77d521c0d1e74b2f226df1b4a93d04c7e9216620bf0f3d00eec36fbdb614adcf', 'Staging Preview Guest', 4, 0, 0);
-- The preview guest has no side of its own: an invented one would show up as
-- a fake category row in the summary beside the couple's real sides.
INSERT OR REPLACE INTO guest_details(code_hash, code, category, lang, likely_not, definitely_not, holy_mat, shared, created_at, updated_at)
  VALUES('77d521c0d1e74b2f226df1b4a93d04c7e9216620bf0f3d00eec36fbdb614adcf', 'STGPREVIEW01', '', 'en', 0, 0, 0, 0, 0, 0);
-- Two preview answers so the dashboard summary and filters show every state:
-- one coming, one declined, the rest waiting.
INSERT OR REPLACE INTO rsvp_responses(code_hash, name, attendance, guests, events, message, request_id, submitted_at, updated_at)
  VALUES('77d521c0d1e74b2f226df1b4a93d04c7e9216620bf0f3d00eec36fbdb614adcf', 'Staging Preview Guest', 'attending', 2, 'both', '', '', $((now * 1000)), $((now * 1000)));
INSERT OR REPLACE INTO rsvp_responses(code_hash, name, attendance, guests, events, message, request_id, submitted_at, updated_at)
  SELECT code_hash, name, 'not-attending', 0, '', '', '', $((now * 1000)), $((now * 1000))
  FROM guests WHERE code_hash <> '77d521c0d1e74b2f226df1b4a93d04c7e9216620bf0f3d00eec36fbdb614adcf'
  ORDER BY code_hash DESC LIMIT 1;
INSERT INTO sync_state(id,synced_at,source_version) VALUES(1,$((now * 1000)),1)
  ON CONFLICT(id) DO UPDATE SET synced_at=excluded.synced_at;
SQL
} > "$work/seed.sql"

echo "3/5 load $STAGING_DB"
npx wrangler d1 execute "$STAGING_DB" --remote --file "$work/seed.sql" >/dev/null

echo "4/5 copy gift pictures"
grep -E '^INSERT INTO "wishlist_images"' "$work/seed.sql" \
  | sed -E "s/.*VALUES\('([^']*)','[^']*','[^']*','([^']*)'.*/\1 \2/" \
  | sort -u > "$work/keys.txt"
copied=0
while read -r id key; do
  [ -n "$key" ] || continue
  file="$work/$id.webp"
  if ! curl -fsS "$PROD_API/wishlist/image/$id" -o "$file"; then
    echo "   no picture for gift $id, skipped" >&2
    continue
  fi
  npx wrangler r2 object put "$STAGING_BUCKET/$key" --file "$file" \
    --content-type image/webp --remote >/dev/null
  copied=$((copied + 1))
done < "$work/keys.txt"

echo "5/5 done: $(wc -l < "$work/keys.txt") gift pictures listed, $copied copied"
echo
echo "Deploy the staging Worker and site with:"
echo "  npx wrangler deploy --config validation-worker/wrangler.jsonc --env staging"
echo "  npx wrangler deploy --env staging"
