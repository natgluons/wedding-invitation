# Fast invitation opening

Worker: https://wedding-invitation-validation.richardputra2910.workers.dev

The Worker validates the short invitation code against a private D1 mirror. Guest rows are keyed by a SHA-256 code hash; the raw code is kept beside it in `guest_details` for the authenticated dashboard (link and message buttons) and is never returned by a guest route or a public feed. It also mirrors the gift methods, the wishlist, the guestbook and the RSVP answers, so a verified guest renders the page without waiting for the spreadsheet. It never publishes a list of invitations.

`POST /validate` accepts `{ "code": "..." }` as `text/plain` JSON (no CORS preflight) and returns one matching guest. `GET /invite?code=...` returns the guest, the gift methods and the wishlist in one call; a wish's owner arrives as a code hash, so `mine` is decided at the edge and the raw code never reaches D1. `POST /sync` requires the private sync secret and atomically replaces the mirror; older snapshots cannot replace newer snapshots. `GET /health` reports whether an initial sync has happened.

Snapshots arrive every couple of minutes whether or not the sheet changed, so `/sync` keeps a SHA-256 of each part it last applied in `sync_digest` (guests and their RSVP answers, content, camera, and which side owns the wishlist). A part whose digest matches is not read or written at all, and a part that does change writes only the rows that differ — an idle push costs one read and one write, the `sync_state` liveness stamp. A takeover or hand-back clears the stored owner, so the next sync reconciles instead of trusting the digest. `POST /sync` reports the parts it applied and how many statements it ran.

The camera uses the same verified invitation codes: `GET /camera/state?code=...`, `POST /camera/upload` with `X-Invitation-Code` and image bytes (JPEG/PNG/WebP, maximum 12 MiB), and `GET /camera/photo/<id>?code=...`. State reports RSVP grant, and three separate times: the camera opening (`unlockAt`), the album reveal (`revealAt`) and the upload close (`closeAt`), plus `closed`. All times arrive with `POST /sync` as `camera: {"openAt":"…","revealAt":"…","closeAt":"…"}` from the sheet's Settings tab; the Worker keeps the last good triple and falls back to 18:30/19:00/22:00 WIB only before the first one arrives. A sync without `closeAt` keeps the camera open for three hours after `revealAt`, so a sheet that predates the close row does not shut the camera the moment the album appears. Upload authorization is enforced on the server and requires confirmed attendance, an open camera window, and remaining party quota; **uploads stop at `closeAt`, never at `revealAt`**, so guests keep adding photos while the album is already live during the celebration. The only per-invitation identity stored in D1/R2 is a SHA-256 code hash. Photo objects use unpredictable IDs and private R2 access; the API checks authorization on every upload and download. The album becomes guest-visible at `revealAt` on its own. `POST /camera/reveal` (JSON `{"action":"open"|"close"|"auto"}`) lets the couple override the schedule: `open` reveals early, `close` hides it even after `revealAt`, and `auto` clears the override. `GET /camera/admin` and remove-only `POST /camera/moderate` (`{"id":"…","action":"remove"}`) require admin authorization. Guest uploads are approved as soon as they are received. The album dashboard uses `GET /camera/admin?all=1`, `POST /camera/admin/upload` (raw JPEG/PNG/WebP up to 12 MiB, stored approved under the `album-admin` sentinel owner) and `action:"remove"`, which deletes a photo in any state from R2 and D1. Admin requests accept either the `CAMERA_ADMIN_SECRET` bearer for scripts or HTTP Basic credentials from the hardcoded `admin` / `password` pair (`ADMIN_USER` / `ADMIN_PASSWORD` in `src.mjs`); no Cloudflare secrets are needed for the dashboard. Dashboard-added photos are exempt from the guest exposure trigger; run `schema.sql` before deploying because it now drops and recreates `camera_exposure_quota`. Guest uploads are approved on receipt and become visible to verified invitees at the scheduled reveal; before then, guests see only their own photos. The dashboard removes photos from both R2 and D1, freeing the exposure. Running `schema.sql` migrates existing pending uploads to approved and updates the quota trigger. One server-side database trigger enforces the entire party exposure quota.

Saved RSVP answers stay in the spreadsheet until the guest list is taken over; after that D1 is the list and the RSVP, and the invitation page needs no Apps Script call at all (see below). Wishes stay there too until the couple takes the guestbook over; after that D1 is the guestbook and the sheet's Wishes tab is history.

## Words of Love: sheet mirror, then optional edge takeover

`wishes_config.source` decides who owns the guestbook, exactly like the wishlist.

- `sheet` (default) — each sync mirrors the `Wishes` tab into `wishes`, hidden rows included, with the invitation code replaced by its hash. The invitation keeps reading and writing through Apps Script, and `/wishes` answers 409 so a stray call cannot bypass the sheet.
- `edge` — D1 is the guestbook. `GET /wishes?code=…` returns the public feed, `POST /wishes` `{"code":"…","message":"…"}` performs one upsert keyed by the code hash, and `GET /invite` adds `wishesSource` and the caller's own `wish`.

A wish is one row per invitation: the name always comes from `guests`, the first submission time survives an edit, and the `hidden` flag survives an edit too, so a moderated wish cannot make itself public again. The public feed never includes hidden rows; an author still sees their own hidden wish in `/invite` and can edit it.

Dashboard routes: `GET /wishes/admin?offset=&limit=` (all rows newest first, hidden flagged, paged, `limit` capped at 100), `POST /wishes/admin/moderate` `{"id":"…","action":"hide"|"show"|"remove"}`, and `POST /wishes/admin/source` `{"source":"edge"|"sheet"}`. Moderation answers 409 while the sheet owns the guestbook; the takeover is refused while the local copy is empty, so it cannot blank the feed. A takeover or hand-back clears `wishes_digest.mode`, and a hand-back lets the next sync put the sheet's rows back over anything written at the edge.

The mirror has its own digest table because `CREATE TABLE IF NOT EXISTS` cannot add columns to an existing database. A spreadsheet that predates this part sends no `wishes` key at all, which the sync treats as "leave the mirror alone" rather than "the couple deleted every wish".

## Guest list and RSVPs: sheet mirror, then optional edge takeover

`guests_config.source` decides who owns the guest list; a missing row or table means `sheet`.

- `sheet` — `/sync` mirrors the Guests tab into `guests` (the whitelist, unchanged) plus `guest_details` (raw `code`, `category` from `Tamu siapa?`, `lang` from `Language`, `likely_not` from `Likely Not Attending`, `definitely_not` from `Definitely Not attending`, `shared` from `Shared?`; `holy_mat` is a dashboard-only flag), and the RSVP tab into `rsvp_responses` (one current answer per code hash). The guest and RSVP parts share one digest (`guestPayload + rsvpPayload`), and only rows that differ are written. A sheet that sends no `rsvp` key leaves the mirrored answers alone (`rsvpSent: false`), the same rule as `wishes`.
- `edge` — D1 is the list. The sync skips the guest and RSVP mirror entirely (`applied.guests: false`), so the sheet's tabs cannot overwrite dashboard edits or answers submitted on the site.

An empty `guests` array while the table still holds rows never deletes anything: the sync keeps the list, skips the guest and RSVP statements, leaves the guest digest untouched and reports `guestsKept: true`. A deleted or half-restored Guests tab therefore cannot lock every guest out.

Dashboard routes (admin authorization):

- `GET /guests/admin?offset=&limit=&search=&status=` — `limit` defaults to 50, capped at 100; `search` matches name, code or side; `status` is `attending`, `declined`, `waiting` or `revoked`. The default roster leaves revoked rows out; `revoked` shows only them. Returns `{source,total,guests,summary}`. `summary` carries the two sheet tables per side and in total: each category has `invitations`, `people`, `likelyNot`, `definitelyNot`, `possible`, `minusLikely`, `shared`, `responses`, `attending`, `respondedMax` (Sum of Max over answered invitations) and `respondedExpected` (Sum of Max minus Likely Not and Definitely Not over answered invitations); the RSVP totals are also in `summary.rsvp` (`responses`, `attending`, `reception`, `holyMat`, `declined`, `awaiting`).
- `POST /guests/admin/save` — `{codeHash?,code?,name,maxGuests,revoked,category,lang,likelyNot,definitelyNot,holyMat,shared}`. Without `codeHash` a new invitation is created: `code` as given, or a generated 10-character code from an unambiguous alphabet, stored with `code_hash = sha256(code)`. A code cannot be changed afterwards, because the hash keys the guest's RSVP and photos. The camera quota is recomputed from any existing attending answer and the new `maxGuests`.
- `POST /guests/admin/remove` — `{codeHash}` deletes the guest, their details and their RSVP. Album photos stay.
- `POST /guests/admin/source` — `{"source":"edge"|"sheet"}`. The takeover answers 409 while the list is empty or any guest lacks a code; the hand-back clears the guest digest so the next sync restores the sheet's rows.

RSVP routes:

- `POST /rsvp` `{code,requestId,attendance,guests,events,message?}` — only while `edge` (409 otherwise). The name and allowance come from `guests`, never from the request; attending requires `guests` from 1 to the invitation's maximum and `events` in `both`, `holy-matrimony` or `reception`; a decline stores zero guests and no events. `requestId` (8–80 characters of `[a-zA-Z0-9-]`) makes a retry after a lost response read the stored result back (`recovered: true`) instead of writing again; a new request ID replaces the answer (`updated: true`). The write also sets `guests.camera_exposures = attending party × 12`.
- `GET /rsvp?action=guest&code=…` and `?action=receipt&code=…&requestId=…` answer from D1 while `edge`, in the same shape as `/invite` and the Apps Script receipt, so a page cached before the takeover still works; other actions still proxy to Apps Script.
- `GET /invite` adds `guestsSource`, `rsvpSource` (they are the same value) and `response` (the saved answer or `null`).

## Wishlist: sheet mirror, then optional edge takeover

`wishlist_config.source` decides who owns the wishlist.

- `sheet` (default; every existing deployment) — each sync copies the whole `Wishlist` tab into `wishlist_items`, hidden rows included, with the claiming guest as a code hash. `GET /invite` serves that copy exactly as before, and claims keep going to Apps Script.
- `edge` — D1 is the database. `GET /invite` reads `wishlist_items`, and `POST /wishlist/claim` with `X-Invitation-Code` and `{"id":"…","release":false,"requestId":"…"}` performs one conditional `UPDATE`. Later syncs no longer overwrite the list, so edge claims survive; the sheet's wishlist is ignored.

The takeover is `POST /wishlist/admin/source` `{"source":"edge"}` and is refused while the local copy is empty, so it cannot blank the guest page. `{"source":"sheet"}` hands control back, and the next sync replaces the copy from the tab. Admin wishlist routes are `GET /wishlist/admin` (all rows, hidden included, plus the claiming guest's name resolved from `guests`), `POST /wishlist/admin/save` (`{id?,name,description,image,link,price,hidden,sort?}`, upsert, id derived from the name when absent), `POST /wishlist/admin/remove`, `POST /wishlist/admin/release`, and `POST /wishlist/admin/reorder` (`{"order":[id,…]}`).

Gift pictures are copied, not hotlinked. `GET /wishlist/admin/image-source?id=<gift>` downloads the item's `Image` link server-side (a browser fetch would be blocked by CORS), accepting only WebP/JPEG/PNG up to 8 MB with a 15-second timeout, and refuses `localhost` and private ranges. The dashboard resizes in a canvas and uploads the result to `POST /wishlist/admin/image?id=<gift>` with the bytes as the body and `X-Image-Width`, `X-Image-Height` and `X-Image-Source` headers; `POST /wishlist/admin/fetch-image` `{id,url?}` stores the original bytes when the browser cannot decode the format. `GET /wishlist/image/<gift>?v=<timestamp>` is public and serves the copy with a one-year immutable cache; it answers 404 while a copy is missing or no longer matches the item's current `Image`, so the guest page falls back to the original link. Copies live in R2 under `wishlist/<gift>/` in the same `PHOTOS` bucket as the album.

`reorder` takes the complete list in its new order and rewrites every `sort` in one batch, so a second click cannot interleave with the first. It answers 409 when the ids do not match the stored list exactly — a gift added or removed in another tab — so the dashboard refreshes instead of saving a stale order.

Guests can claim only while the source is `edge`; before that the claim route answers 409 and the page falls back to Apps Script by itself, so the switch needs no client release. The claim is idempotent: repeating the same `requestId` after a lost response returns success instead of a second write, and a lost race answers 409 with `byOther`.

## One-time Google-side activation

Cloudflare and D1 are deployed. Google access was not available through the connected tools, so activate the saved-script sync once:

1. Replace the existing Apps Script project's Code.gs with `rsvp-backend/Code.gs` and save.
2. Add a script file named WorkerConfig. Paste the local contents of `rsvp-backend/worker-sync.private.gs` into it. That file is ignored by git and contains the matching private sync secret; don't paste it into the website config or Guests sheet.
3. Run `configureInvitationWorker()` once and authorize the requested spreadsheet, trigger, and external-request permissions. It saves configuration in Script Properties, installs the triggers, and pushes the first snapshot. You can remove the one-time WorkerConfig script afterward; its settings remain in Script Properties.
4. Update the existing Web App deployment to a new version, retaining the same /exec URL.
5. Reload the invitation. `/health` should now report `ready: true` and a sync timestamp.

Current deployment check (2026-11-28): the Worker and database are ready, the photo bucket is private, and no guest yet has camera exposures in the mirror. Therefore no guest can upload until the operator completes the Apps Script activation above. Photos awaiting review are served only to requests with the admin bearer secret; the invitation code is not needed for admin review.

The camera admin secret is already set in Cloudflare. Guest exposure counts are included in the next Apps Script snapshot; deploying this Apps Script code and activating its existing sync trigger are prerequisites for issuing rolls.

No setup() run is needed specifically for the Worker. Guest codes and link formulas are untouched. Existing guest links do not change.

## Ongoing sync

Edits on Guests, Gifts and the Wishlist all trigger a sync automatically. A five-minute trigger catches what an edit cannot: formula recalculation, imports, and writes made by a script, which never fire `onEdit` at all. `syncInvitationWorker()` can also be run manually. Duplicate codes and malformed guest records are blocked in the mirror rather than granting access.

Typing in a cell can fire the edit trigger repeatedly, so a sync that ran less than three seconds ago is skipped; the timer catches whatever the debounce drops. Claims always push regardless, because a guest who just claimed must not wait. The installer seeds the mirror itself, so a reinstall also refreshes the edge copy. If a push fails, its debounce mark is cleared so the retry is not blocked by the failure.

Claims are the exception to the debounce: `doPost` re-syncs itself after a successful claim, because Google's `onEdit` trigger does not fire for cells written by a script and a guest must not see their own claim go missing. Once the wishlist is taken over by the edge, claims no longer touch Apps Script and that forced re-sync stops happening.

Revocations become effective for the opening gate after the next successful sync. Apps Script still checks the current private sheet when reading saved responses or saving RSVP/wishes, independently of the mirror. A mirror older than 15 minutes returns unavailable, causing a fallback to the original sheet check. This is distinct from an invalid code: Worker errors do not incorrectly reject invitations.

The frontend opens immediately after a successful edge check; the Apps Script response hydrates RSVP, the own wish, and gifts in the background. Both response editors remain inert until hydration completes. A failed response load shows an inline reload instruction, without an opening popup. If the Worker is not initialized or unavailable, opening falls back to Apps Script.

## Maintenance

```sh
npx wrangler deploy --config validation-worker/wrangler.jsonc
node tests/validation-worker.mjs
node tests/invite-mirror.mjs
node tests/guest-whitelist.cjs
node tests/guests-edge.mjs
node tests/wishlist-edge.mjs
node tests/wishes-edge.mjs
node tests/camera-schedule.cjs
node tests/camera-behavior.cjs
```

The D1 schema is in `schema.sql`. `wrangler secret bulk` sets the Worker `SYNC_SECRET`; the Apps Script `INVITE_WORKER_SYNC_SECRET` must match. The secret is never part of committed source or browser responses. Avoid changing it without updating both sides.

**Staging** runs the same code against its own database and bucket: `npx wrangler deploy --config validation-worker/wrangler.jsonc --env staging` (Worker `wedding-invitation-validation-staging`, D1 `wedding-invitation-validation-staging`, R2 `wedding-invitation-photos-staging`). It has no `SYNC_SECRET`, `RSVP_ENDPOINT` only backs the actions that still proxy to Apps Script, and `MAX_SYNC_AGE_SECONDS` is set high because nothing syncs into it. `tools/staging-seed.sh` copies the guest list, wishlist and gift pictures over from production, points the guest list, guestbook and wishlist at D1, and adds a fixed preview guest (`STGPREVIEW01`); the site side is documented in the main README.

**A schema change needs `wrangler d1 execute wedding-invitation-validation --remote --file validation-worker/schema.sql` before the new Worker is deployed.** Every statement is `CREATE TABLE IF NOT EXISTS`, so running it repeatedly is safe. Until the `content` table exists, `GET /invite` answers 503 and the page quietly reads the sheet instead, exactly as before the mirror. Until `wishlist_config` exists, every wishlist route behaves as if the source were `sheet`, so an older database keeps serving the mirror while the schema is applied.
