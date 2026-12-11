#!/usr/bin/env bash
# Rebuild the staging database and gift pictures from production.
#
# Staging has its own Worker, D1 database and R2 bucket. This copies the small
# reference tables a preview needs (guests, gifts, wishlist, camera times) and
# leaves everything that only makes sense in production (sheet sync state,
# uploaded album photos) behind. Writes from the staging site never reach the
# sheet, so an RSVP there is refused instead of saved.
#
# Run from the repository root:
#   tools/staging-seed.sh
set -euo pipefail

PROD_DB=wedding-invitation-validation
STAGING_DB=wedding-invitation-validation-staging
PROD_API=https://wedding-invitation-validation.richardputra2910.workers.dev
STAGING_BUCKET=wedding-invitation-photos-staging
TABLES='guests|content|wishlist_config|wishlist_items|wishlist_images|camera_schedule|camera_close'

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
  echo "DELETE FROM guests;"
  echo "DELETE FROM camera_schedule;"
  echo "DELETE FROM camera_close;"
  grep -E "^INSERT INTO \"($TABLES)\"" "$work/prod.sql" || true
  now=$(date +%s)
  cat <<SQL
-- Preview only: the wishlist lives here instead of the sheet, every guest has
-- a full photo roll, and the camera is open now rather than on the wedding day.
UPDATE wishlist_config SET source='edge';
UPDATE guests SET camera_exposures=0;
UPDATE camera_schedule SET camera_open_at=$((now * 1000 - 7200000)), album_reveal_at=$((now * 1000 - 3600000));
UPDATE camera_close SET camera_close_at=$((now * 1000 + 2592000000));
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
