# Hanfu Letter Invitation: Agent-Ready Asset Kit

**Purpose:** A composable, mobile-first digital wedding invitation inspired by a Chinese historical-romance drama and the act of opening a personal letter. Decorative assets are supplied independently so your coding agent can make actual UI with editable copy and interactions. **These are not screenshots cut into buttons.**

## Quick start

Open `index.html` in a browser (or serve the repo root with any static server). Tap the wax seal / **Open the letter** button. The envelope has a separately animated flap, front pocket, emerging letter, wax seal, and tassel. The invitation then shows a couple hero, event details, story, RSVP, gift details and closing. The background song starts when the letter is opened, and the note button in the bottom-right pauses or resumes it.

Local testing:
`python -m http.server 8000`
`http://localhost:8000/?code=HDUQCDH404&lang=en&name=testing`

(`http://localhost:8000/testing` now rediects to `http://localhost:8000/?code=HDUQCDH404&lang=en&name=testing`)

Prod:
`https://wedding-natasha.richardputra.com/?code=HDUQCDH404&lang=en&name=testing`.

Production Cloudflare deployments are automated from pushes to `main` by
`.github/workflows/deploy-production.yml`. The workflow can also be started
manually from the Actions tab. Configure these GitHub repository secrets
before the first automated deployment:

- `CLOUDFLARE_API_TOKEN`
- `CLOUDFLARE_ACCOUNT_ID`

(`https://wedding-natasha.richardputra.com/testing` now rediects to `https://wedding-natasha.richardputra.com/?code=HDUQCDH404&lang=en&name=testing`)

Open guest invitation (no RSVP, camera enabled without RSVP):
- Local: <http://localhost:8000/dear-beloved-guest>
- Prod: <https://wedding-natasha.richardputra.com/dear-beloved-guest>

Redirects to `/?guest=beloved` (`Dear Beloved Guest` / `Kepada Tamu Undangan`). Hides the RSVP section and wish form, loads public gift transfer details and the public Words of Love feed from the Worker (`/public-content`), and connects the **Through Your Eyes** camera to the existing Worker backend (`/camera/public/*`) without requiring an RSVP (following the configured camera open/reveal/close schedule).

Standalone open camera & album page (for anyone, album open immediately):
- Local: <http://localhost:8000/upload-photograph>
- Prod: <https://wedding-natasha.richardputra.com/upload-photograph>

Shows only the **Through Your Eyes** camera + Wedding Album section and the **Thank You** closing footer. Connects to the existing Worker backend (`/camera/public/state?open=1`, `/camera/public/upload?open=1`, `/camera/public/photo/:id?open=1`) so anyone can upload photos into the same shared R2/D1 album (visible in `/album-admin`) and open the Wedding Album immediately. Both public routes assign each browser a server-signed device token (stored in IndexedDB) enforced server-side at **12 photos per device** (configurable via `PUBLIC_CAMERA_LIMIT`) plus a **2,000-photo global cap** (`PUBLIC_CAMERA_GLOBAL_LIMIT`). After updating `validation-worker/src.mjs`, deploy the Worker with `npx wrangler deploy --config validation-worker/wrangler.jsonc` (no `schema.sql` migration is needed).

Dashboard:
`http://localhost:8000/album-admin`
`https://wedding-natasha.richardputra.com/album-admin`

Credentials: the dashboard uses the built-in `admin` / `password` pair hardcoded in `validation-worker/src.mjs`; no Cloudflare Worker secrets are needed. See the dashboard instructions below to change them.

## Current invitation

- **Couple:** Richard Putra, S.Kom. & Kristy Natasha Yohanes, S.Si., M.Sc. (shown as **Richard & Natasha**)
- **Date:** Sunday, 17 January 2027
  - **Holy Matrimony:** 13:00 WIB – finish
  - **Reception:** 18:00 WIB – finish
- **Venue:** Grand Mercure Kemayoran, Magnolia Ballroom, Jakarta, Indonesia
- **RSVP deadline:** 3 January 2027. A response is required from every invited guest, whether attending or not. The notice appears above the RSVP form and in the camera unlock prompt.
- **Dress code:** kindly avoid blue and white, which are reserved for the family, bridesmaids, and best man.
- **Through Your Eyes camera:** the invitation includes a no-account wedding camera. Each RSVP-confirmed person in the party receives 12 photos. Uploads open 30 minutes before the celebration and go to private R2 storage. Before the album is revealed, each invitee can see their own photos while photos from other guests remain private. Open `#wedding-camera` from a personal invitation link. The couple's private review/reveal API is not exposed in guest UI. Camera access is checked server-side against RSVP status, time, and party quota.

Sync on edit (2026-11-30): the Settings tab now syncs like the other mirrored tabs. Account-level installable triggers do not fire on this spreadsheet's bound script, so there are two paths. `syncInvitationWorkerOnEdit` (installable, can call the Worker) pushes immediately; `onEdit` (simple trigger, active without any install) cannot call external URLs, so it records the edit in `INVITE_WORKER_EDIT_AT` and the 2-minute timer pushes it even inside the 3-second debounce. Both ignore the RSVP and other tabs. A manual run from the editor forces a push so its log shows a result, and the log now ends with the camera schedule that was sent. A failed push is logged instead of thrown, so Google does not email a failure for every network blip. Run `diagnoseInvitationSync()` to print the Settings rows as the script reads them, the schedule it would send, and the Worker's answer.

Settings reads (2026-11-30): Settings is read from the populated box only, not with `getDataRange()`. A stray cell or form control far down the tab (the couple's sheet had one in C13) makes `getLastRow()` report a huge or out-of-range sheet, and every sync then fails before it reaches the Worker with `range exceeds grid limits`; that is why edits did nothing while other data looked fine. A real time typed into a date-formatted cell arrives as a `Date`, so its instant is used unchanged; only a `Date` at exactly 00:00 is read as that calendar day in Jakarta, so a date-only cell is not shifted twice. The album may reveal at the same moment the camera opens, or later; a reveal *before* the opening is refused and the Worker keeps the last good schedule. `diagnoseInvitationSync()` prints the Settings rows, the schedule it would send, and the Worker's answer, and every sync result now ends with the schedule that was sent.

Camera schedule (2026-11-29, date handling 2026-11-30, separate close 2026-11-30): three times are set in the sheet's **Settings** tab, as separate rows named `Camera opens at`, `Album reveal at` and `Camera closes at`. A specific time such as `2027-01-17 19:00` or `2027-01-17T19:00:00+07:00` is Jakarta time (WIB) unless it carries an offset. A cell containing only a date, such as `11/30/2026`, means the start of that day, 00:00 WIB—it does not mean midnight in the script's or spreadsheet's timezone, which is why a date-only pair earlier showed the fallback 7:00 PM. A reveal or close before the opening is refused, and so is unreadable text, so the last good schedule stays active instead of the camera opening in the wrong window. `setup()` adds the rows with defaults `2027-01-17 18:30`, `2027-01-17 19:00` and `2027-01-17 22:00` and never overwrites values the couple edited. Editing Settings syncs immediately, like the other mirrored tabs. The Worker stores all three times separately: it refuses uploads before the camera time, the album becomes visible at the reveal time without any admin call, and uploads stop only at the close time. **The album reveal no longer closes the camera.** A sheet without the close row sends no `closeAt`; the Worker then keeps the camera open for three hours after the reveal, so an older sheet cannot shut the camera the moment the album appears. The camera may also close before the album is revealed. Guest uploads are approved immediately; each uploader can see their own photos before the scheduled reveal, while other guests' photos remain private until then. At reveal, all approved photos appear without a manual approval step. The couple's admin actions still work: `open` reveals early, `close` hides the album even after the scheduled time, and `auto` clears the override so the sheet wins again. A missing, unreadable or backwards pair is not sent, so the last good schedule stays active; until the first schedule arrives the Worker falls back to 18:30 and 19:00 WIB. Deploying this needs the `camera_schedule`, `camera_close` and `camera_reveal_override` tables from `schema.sql`, and the updated `rsvp-backend/Code.gs` pasted into Apps Script.

Camera review fixes (2026-11-28): downloads reject unknown, revoked and stale invitations; upload preflight allows the invitation header. Capture closes at reveal and is keyboard-accessible. Icons are a local Lucide 0.468.0 subset. Device queues are scoped to their invitation and retain rejected uploads. Legacy queue entries without an invitation remain untouched in IndexedDB and are not automatically assigned or uploaded. Run `node tests/camera-behavior.cjs` for client state and queue checks. Exact mockup copy/visual matching remains unverified because the current image reader cannot render the reference.

Album visibility (2026-11-29, live during the event and preview strip 2026-11-30): before the album opens, a guest's Wedding Album shows only their own uploads; nobody sees another guest's photo until the reveal time or an explicit `open`. After reveal, every photo that was not rejected is visible and downloadable, including ones uploaded later while the camera is still open. The camera card shows a short preview strip of the newest album photos plus a full-width **Open the album** button that names the count (`Open the album · 11 photos`); the button opens the whole album in its own dialog with every photo and its download link. The album also has an `Album` item in the header menu (`#wedding-album`) and a line explaining an empty album. The button is disabled before the reveal only when the guest has no photo of their own, so nothing opens onto an empty album that they cannot fill. Photos are approved when uploaded and become visible to guests at the scheduled reveal. The dashboard is remove-only, so the couple can take down anything inappropriate during or after the event.

Photo scaling (2026-11-30): hosting is the repo itself—images are served from the same GitHub Pages site as the page, and guest uploads live in the private R2 bucket reached through the Worker. The three oversized photos are replaced by sized WebP copies: hero `assets/before-prewed/20261120_214446078.webp` (1600px, 244 KB, was 389 KB), portrait and closing `IMG_20261120_212214.webp` (1198px, 133 KB, was 616 KB), and RSVP card and archive tile `1795070522637.webp` (1440px, 121 KB, was 1.1 MB at 5184×3888). `tools/downscale-photos.cjs` regenerates those files and `tests/image-budget.cjs` fails if a referenced asset is missing, a cover exceeds 1600px, a tile exceeds 1440px, a photo exceeds 340 KB, or a replaced original returns. The remaining archive photos are 1440px WebP shown at about 173px on a phone and at most 310px in the carousel.

Image loading (2026-11-30): archive tiles, the carousel, the portrait interlude, the closing photo and camera album thumbnails show a warm placeholder and fade in when the photo arrives, instead of alt text or a broken-image icon. `main.js` adds the `skeleton` class and switches it to `is-loaded`, so a page whose script fails still shows its images. The enlarged photo viewer keeps its placeholder until the full-size image loads.

In-page camera (2026-11-29): **Take a Photo** opens a live `getUserMedia` preview on phones and desktops instead of handing off to the native camera app. The preview fills the frame, **Capture** turns it into a JPEG and queues it like a chosen file, **Switch camera** flips between the rear and front camera, and **Cancel** or Escape stops the stream. The camera is released after capture, on close, and when the roll closes. Browsers without `getUserMedia`, an insecure page, or a refused/absent camera fall back to the original file input, which still uses the native camera on phones.
- **Story:** first met April 2021; first date 1 June 2023 at Mall Kelapa Gading (MKG); engaged 2 June 2025; long-distance while Natasha studies abroad at Imperial College London; wedding day 17 January 2027.

The event start used by the countdown and late RSVP notice is configured as `weddingDate` in `config.js` (`2027-01-17T18:00:00+07:00`, Asia/Jakarta).

**Add to calendar**, beside View location, opens a popup with Google Calendar links for each event and Apple / Outlook `.ics` downloads for Holy Matrimony, Reception, or both as two separate events. Google links open a prefilled event in a new tab for the guest to save. Event starts and venue are configured in `calendarEvents` and `calendarLocation` in `config.js`. Times are encoded in UTC so calendar apps display the correct local time. No end time is assumed, and the download contains no guest name or invitation code. Run `node tests/calendar.cjs` for calendar checks.

### Personalised invitation links

The live RSVP flow uses a private invitation code in the `Guests` sheet. Its generated link includes both a code and an encoded display name. Use `?code=YOURCODE&name=Richard%20%26%20Kristy`; `name` is provisional while the page verifies the code; the server's current name is authoritative, and URL names or seat parameters never grant access or allowances. The greeting uses the sheet Name exactly, without adding “& Guests” or a reserved-places line.

Name-only links below are supported for preview or legacy use when the backend is not configured. They do not authenticate a live RSVP:

- `/alice` → cover shows **Dear alice,** and the envelope says **For alice**.
- `/alice?plus=0` → preview seat allowance of 1; the name is unchanged
- `/alice?guests=3` → preview seat allowance of 3; the name is unchanged
- `?name=John` or `?to=John` also work, with the same `plus` / `guests` options.
- `?lang=id` or `?lang=en` switches the whole invitation language (also `/id` and `/en`). Domestic and International transfer tabs are independent of the language, with Domestic selected by default.

Path links (`/alice`) keep the URL clean, but they need a host that serves `index.html` for unknown paths. `404.html` makes GitHub Pages forward `/alice` to `index.html?name=alice` (the address changes after the forward). Cloudflare Workers does not rewrite unknown paths by default, so use the query-string links above there.

The `/testing` route is an explicit exception: it redirects to the testing invitation URL with its code and English language settings.

Names are rendered with `textContent`, so names from a URL cannot inject HTML. When the backend is connected, only a verified code can reveal a saved response or submit changes.

### Generating one link per guest

Put your guest list in `guests.csv` (copy `guests.example.csv`):

```csv
name,seats
John Tan,2
Alice Wijaya,1
The Wong Family,4
```

Then run:

```powershell
node tools/generate-links.js --base https://yourname.github.io/wedding-invitation/
```

The base URL defaults to `siteUrl` in `config.js`. Add `--lang id` or `--lang en` to put the language in every generated link. The script writes:

- `guest-links.csv`: guest name, seats, and full link (opens cleanly in Excel/Sheets)
- `guest-links.html`: a preview table with a copy button per guest, handy for WhatsApp

This legacy helper does not create authenticated invitation codes and should be treated as a preview utility. Live links should be generated by the `Guests` sheet formula below. Duplicate names are skipped, names with commas/quotes/`&` are encoded correctly, and seat counts are clamped to 1–4.

## RSVP backend (Google Sheets)

The form in `index.html` posts to a Google Apps Script Web App, which keeps one current response per invitation and appends accepted snapshots to history. Nothing is sent until you complete this setup.

1. Create a new Google Sheet and copy the long ID from its URL:
   `https://docs.google.com/spreadsheets/d/`**`THIS_PART`**`/edit`
2. Open <https://script.google.com> → **New project**, replace the default code with `rsvp-backend/Code.gs`.
3. Paste the sheet ID into `const SHEET_ID = '...'` at the top of `Code.gs`.
4. Run the `setup` function once (choose the function in the toolbar → **Run**) and approve the permission prompt. This creates or migrates the `Guests`, `Settings`, `RSVP`, `RSVP History`, and `Wishes` tabs. Existing data and header columns are preserved; missing schema columns are appended.
5. **Deploy → New deployment → Web app**:
   - Description: `RSVP`
   - Execute as: **Me**
   - Who has access: **Anyone**
6. Copy the deployment URL that ends in `/exec` and paste it into `rsvpEndpoint` in `config.js`:

```js
window.WEDDING_CONFIG = {
  rsvpEndpoint: 'https://script.google.com/macros/s/AKfy.../exec',
  siteUrl: 'https://yourname.github.io/wedding-invitation/',
  contactWhatsApp: '6281234567890'
};
```

`RSVP` is the current response per invitation code. `RSVP History` is append-only and records every accepted create/update snapshot, server timestamp (Asia/Jakarta), invitation code, request ID, action, attendance, event, guest count, private note, invited name, and page. The server writes history first, then updates the current response projection. A retry with the same request ID is durably idempotent; if a write stopped after the history append, retrying repairs the current row. `Wishes` remains the separate public Words of Love feed. Guest lookup returns only the response for the verified, non-revoked invitation code.

On verification, a returning guest sees a compact saved response and can choose **Edit response**. The form is prefilled; **Cancel** restores the saved values. Successful saves return to the summary. Drafts remain in the form after a failed save. RSVP responses are not restored from browser storage. The RSVP form collects only attendance, selected events and party size; wishes have their own editor alongside the public feed.

If the request fails, the form offers a WhatsApp fallback when `contactWhatsApp` is set. If `rsvpEndpoint` is blank the form stays in preview mode and tells you so.

RSVP submission reads the backend result. If CORS prevents reading the POST response, it checks a JSONP receipt using the same request ID; an opaque response alone never means success.

## Guestbook (Words of Love)

The **Words of Love** section above the closing screen lets guests leave a wish. Each verified invitation can create one wish and edit it later. Wishes are stored in the `Wishes` tab. The feed shuffles on every page load so each wish has an equal chance of appearing first, then shows five wishes at a time with Previous and Next controls and a page indicator. The randomized order stays fixed while a guest moves between pages, and the controls are hidden when there are five wishes or fewer.

- A wish is sent with the same `rsvpEndpoint`; no extra configuration is needed.
- Apps Script cannot return CORS headers reliably, so the page reads wishes with JSONP (`?action=wishes&callback=...`). The backend supports this automatically.
- To remove an inappropriate wish, delete its row in the `Wishes` tab.
- Wishes require a verified invitation code. The displayed name comes from Guests and cannot be changed in the wish form.
- Returning guests see their saved wish, with Edit and Cancel controls. Failed saves retain the draft.
- A successful save includes the moderated feed, avoiding a second API request.
- No wish is saved when the backend is unconfigured.
- If you change `Code.gs`, update the deployment: **Manage deployments → edit the existing deployment → Version: New version → Deploy**.

## Folder layout

- `index.html`, `styles.css`, `main.js`: the working invitation
- `404.html`: forwards pretty links such as `/alice` on GitHub Pages
- `testing/index.html`: explicit `/testing` invitation redirect
- `config.js`: RSVP endpoint, published site URL, WhatsApp fallback
- `album-admin/index.html`: private dashboard for album photos and the wishlist (add, edit, hide, release claims, take the list over from the sheet)
- `rsvp-backend/Code.gs`: Google Apps Script backend for the RSVP sheet
- `tools/generate-links.js`: builds personalised links from a guest CSV
- `guests.example.csv`: guest list template (`name,seats`)
- `assets/svg/`: all vector assets, including the Vowfable icon and outro ornaments
- `assets/images/`: decorative WebP artwork (blossoms, ink-wash, paintings; provenance in its README)
- `assets/before-prewed/`: older prewedding photos, featured alongside the new set in the "Together, Always" gallery
- `assets/prewed-pics/`: the current prewedding photo originals, plus `web/` copies resized to 1400 px on the long edge; the updated interlude, story, gallery and closing images use WebP
- `assets/bgsong/a-heartbeats-turn.mp3`: background music, starts when the letter is opened
- `references/design-reference.png`: earlier generated visual design reference; **not intended as a directly usable interface**
- `design-tokens.json`: colors, spacing, motion and typography values
- `asset-manifest.json`: semantic purpose and size of each asset

## Asset roles

| Asset | Role |
| --- | --- |
| `bg-cover.svg` | Decorative parchment, blossoms, mountains for opening/ending |
| `bg-letter.svg` | Readable parchment for letter and event details |
| `bg-rsvp.svg` | Clean texture for RSVP screen |
| `paper-texture.svg` | Universal soft parchment background |
| `envelope-back.svg` | Stationary envelope base (behind paper) |
| `envelope-front.svg` | Pocket/side folds (in front of paper) |
| `envelope-flap.svg` | Animate `rotateX(179deg)` from top hinge |
| `letter-paper.svg` | Revealed sheet, leaving all letter text in HTML |
| `wax-seal.svg` | Individual seal with a vector 囍; fade / shrink on open |
| `double-happiness.svg` | Vector 囍 mark used by the header and closing seal |
| `red-tassel.svg` | Optional hanging tassel on cover |
| `blossom-branch-left/right.svg` | Optional transparent foreground layers |
| `pavilion-landscape.svg` | Transparent mountain landscape footer |
| `corner-ornament.svg` | Scalable corner motif |
| `cloud-divider.svg` | Divider graphic for headings |
| `portrait-frame.svg` | Transparent overlay for user-supplied photos |
| `petal-01..04.svg` | Four alpha-transparent petal assets for animation |

## Desktop and motion

The invitation is one page at every width:

- **Below 700px:** the original single-column mobile layout.
- **700–959px:** a wider single column (up to 720px) with paper frames.
- **960px and above:** a wide editorial layout (up to 1240px): the opening cover splits into wording and envelope, the hero becomes photograph plus copy, details and gift cards sit in two columns, story becomes photograph plus timeline, and RSVP and the guestbook become copy plus form.
- **1300px and above:** the floating music button aligns with the invitation edge.

Opening sequence: seal fades → flap folds → letter rises → the cover crossfades into the invitation while the hero settles. It finishes in about 2 seconds. **Skip the opening**, Escape, and `prefers-reduced-motion` all reveal the invitation immediately.

While reading, headings, detail rows, story milestones and cards fade up once as they enter view. Content is visible without JavaScript; only `.motion-ready` hides items while waiting. Motion never moves text after it has been read, and forms never animate while focused.

The header links to the existing sections. No additional pages or sections were added.

## Replace with the real photos

The hero and Our Story originals have 1200px WebP derivatives encoded at quality 78.

The page uses the new prewedding photos in `assets/prewed-pics/web/`: the hero uses `DSC_7512.webp`, the top-cropped interlude uses `DSC_7492-interlude.jpg` (the uncropped `DSC_7492.webp` remains in the gallery), Our Story uses `DSC_7533.webp`, the closing portrait `DSC_7581.webp`, and the desktop RSVP accent `DSC_7528.webp`. The 30-photo gallery includes `DSC_7272.jpg`, `DSC_7287.jpg`, `DSC_7300.jpg`, `DSC_7308.jpg`, `DSC_7321.jpg`, `DSC_7331.jpg`, `DSC_7405.jpg`, `DSC_7412.jpg`, `DSC_7458.jpg`, `DSC_7470.webp`, `DSC_7472.jpg`, `DSC_7475.jpg`, `DSC_7492.webp`, `DSC_7510.jpg`, `DSC_7518.jpg`, `DSC_7528.webp`, `DSC_7533.webp`, `DSC_7541.jpg`, `DSC_7559.jpg`, `DSC_7566.jpg`, `DSC_7572.jpg` and `DSC_7581.webp`, interleaved with earlier photos from `assets/before-prewed/`. Gallery JPEGs are resized to at most 1200 px on the long edge and compressed at quality 60; existing WebP assets are unchanged. `main.js` reshuffles the carousel and the show-more grid separately on every page load, so each visit gets a different arrangement. A guard also keeps the first three photos from matching between the two lists. The untouched camera originals stay in `assets/prewed-pics/`. Swap paths in `index.html` and `desktop.css` to change photos. Keep names, date, address, and RSVP text as HTML, not rasterized images.

## Core interaction sequence

1. **Sealed:** Envelope is composed from back, paper, front, flap, string, wax seal, tassel.
2. **Unseal:** Seal and string fade, flap rotates over the top edge.
3. **Unfold:** Paper lifts out from behind envelope pocket.
4. **Reveal:** Enter the full invitation with an unobstructed photo, then details and RSVP.

The opening crossfades into the invitation instead of unmounting the cover abruptly, and the whole sequence can be skipped. Section reveals are one-time and use `IntersectionObserver`; there is no animation library and no scroll hijacking.

## Production checklist

- Replace all placeholder copy and date, venue address, map URL, and real photos.
- Fill and enable your receiving details in the Gifts sheet (see Sheet-controlled gift options).
- Confirm the Apps Script endpoint is deployed and the private RSVP/Guests sheets have the expected headers.
- **Replace the background song** if needed: keep the path `assets/bgsong/a-heartbeats-turn.mp3` or update the `<audio>` source in `index.html`. Confirm you have permission to use the track, and compress it for mobile (the current file is about 2.6 MB).
- Prefer SVG layers over giant exported layouts to keep text crisp and language-neutral.
- Consider image compression and lazy loading for mobile users.
- Check the invitation at 320px, 390px, 768px, 1024px and 1440px, and confirm the two-column layouts do not clip long guest names.
- Check keyboard opening, Skip, Escape, and `prefers-reduced-motion` before publishing.
- The theme needs no external fonts or network calls.

## Licensing / usage note

The newly generated decorative SVG/PNG assets and prototype source are supplied for your wedding invitation implementation. A sample AI image is included only to show placement and should be replaced before publication. No font files are bundled.


## Manual invitation whitelist

Paste the latest `rsvp-backend/Code.gs` into the existing Apps Script project, save, run `setup()` once, then open **Deploy → Manage deployments → Edit**, select **New version**, and deploy. Setup migrates legacy Active flags to Revoke. Guest codes and invitation-link formulas are managed entirely in the sheet; setup never generates or rewrites them. Existing columns, custom columns, and valid codes are preserved.

Guests columns: **Name | Max guests | Revoke | Code | Invitation link**.

- Enter one party per row. Max guests includes the named guest (integer 1–100).
- Revoke blank or FALSE allows RSVP; TRUE blocks it.
- Generate a code in D2 with `=BASE(RANDBETWEEN(0,60466175),36,5)&BASE(RANDBETWEEN(0,60466175),36,5)`. Fill down, then immediately copy the codes and **Paste special → Values only** in the same cells before sharing links, so recalculation cannot change them. Codes must be unique; duplicate codes are rejected. Codes may use 8–64 alphanumeric characters; this formula produces ten base-36 characters. Existing hexadecimal codes still work.
- E2: `=IF(OR(D2="",Settings!$B$2=""),"",REGEXREPLACE(Settings!$B$2,"[?#].*$","")&"?code="&ENCODEURL(D2)&"&name="&ENCODEURL(A2))`. Fill down.
- Set the domain in **Settings!B2**; full links update immediately.

The site looks up the code in this private sheet, fills the authoritative name, restores only that code's current response, and limits the count dropdown. The server independently verifies the code, revocation, party size, attendance, and event. Resubmissions update by invitation code; different parties with identical names remain separate. Keep the sheet private. A link lets its holder respond for that party. Legacy RSVP event labels are mapped to current event keys when a response is restored.

If you maintain the link formula manually, use this in the **Invitation link** cell on row 2 and fill down:

```gs
=IF(OR(D2="",Settings!$B$2=""),"",REGEXREPLACE(Settings!$B$2,"[?#].*$","")&"?code="&ENCODEURL(D2)&"&name="&ENCODEURL(A2))
```

The Wishes tab has **Submitted at | Name | Message | Hide | Guest code | Request ID**. Setup appends missing columns without deleting existing messages. Guest code associates a wish with an invitation; never publish this column. Existing unlinked wishes remain visible, but are not assigned to a guest by name. To make an old wish editable, manually enter the appropriate invitation code on its row (one row per code).

The RSVP form no longer asks for a private note. Historical Message values remain stored privately and are not published as wishes.

The Wishes tab has **Hide** in column D. Blank or FALSE displays the wish; TRUE excludes it from the public feed. Editing a wish preserves its Hide flag. Reload the page after changing moderation flags. With a backend configured, the browser displays only the server's moderated wish list, not older browser-local copies.

Run `node tests/guest-whitelist.cjs` to check whitelist validation, private response lookup, history audit/idempotency/recovery, and wish visibility.

Guest lookup uses header names, so you may insert custom columns or reorder Guests columns. Keep the required header names unchanged: Name, Max guests, Revoke, Code, Invitation link. Setup appends missing schema columns without removing your custom columns or codes, and does not modify invitation-link cells.

## Sheet-controlled gift options

After pasting the updated `rsvp-backend/Code.gs`, run `setup()` once and redeploy the **existing** web app to a new version. Setup creates the `Gifts` tab with clearly labelled BCA, Jago, international bank transfer, SEPA, PayPal, Ethereum, Base, Solana, Tron, and Bitcoin example rows. Copy/paste-ready examples are in `rsvp-backend/gifts.example.tsv`. These use `YOUR_...` placeholders for preview. Copy buttons work for placeholder values too; replace Account with real receiving details before sharing. It preserves existing Gifts rows and all guest codes and invitation-link formulas. No real receiving details are prefilled. Rerunning setup fills only blank Account cells on recognized starter rows, preserving existing details and Hide flags. Previously hidden crypto rows stay hidden until you set Hide to FALSE.

The Gifts headers are:

**ID | Group | Method | Label | Network | Account | Account name | Details | Link | Memo | Hide | SWIFT / BIC | Bank address | Currency**

| Column | Enter |
| --- | --- |
| ID | Unique stable ID, e.g. `bca`, `paypal`, `crypto-base`. Letters, digits, `_`, and `-` only. |
| Group | `domestic` for BCA/Jago; `international` for Bank transfer/SEPA/PayPal/Crypto. |
| Method | `bca`, `jago`, `bank` (international bank transfer by SWIFT), `sepa` (international transfer by IBAN), `paypal`, or `crypto`. |
| Label | Display title, e.g. Bank Jago. For multiple bank accounts, use distinct labels. |
| Network | Crypto network, e.g. Base or Solana. Leave blank for banks/PayPal. |
| Account | Bank account number, PayPal email, or receiving wallet address. Format this column as **Plain text** to preserve leading zeros and long numbers. |
| Account name | Recipient's name; optional. |
| Details | Optional additional transfer instructions; displayed and copyable. |
| Link | Optional full `https://` payment link, e.g. your PayPal.me URL. Displayed with Copy and Open controls. |
| Memo | Optional required memo/tag; leave blank when not needed. |
| Hide | `TRUE` hides this row; blank or `FALSE` allows it. |
| SWIFT / BIC | International bank routing code; displayed with Copy. |
| Bank address | International bank address; displayed with Copy. |
| Currency | Currencies the account accepts, e.g. `USD` or `USD, EUR`. Shown as `Accepts USD · EUR` under the bank name, without a copy button. Only three-letter codes are kept, comma or newline separated, so other words in the cell are ignored. Leave blank to hide the line. |

Fill the account details, then set Hide to FALSE for the rows you want to offer. Bank methods require an account number. PayPal requires an email/account or HTTPS link. Crypto requires a network and receiving address; no token restriction is displayed. Enter each network's receiving address independently. A method with no visible, complete rows disappears; if a group has no methods its tab disappears, and if all options are hidden the section displays a details-coming-soon message.

Methods are ordered BCA/Jago and Bank transfer/SEPA/PayPal/Crypto, with Domestic selected by default when available. Accounts within each method follow sheet order. Multiple Crypto rows become a network selector. Every displayed transfer value has a copy button. Gifts arrive with the authenticated invitation lookup, without a separate fetch. The frontend never receives hidden/incomplete rows or unrelated custom columns. Changes take effect on reload without another deployment. Schema/code changes still require redeployment.

The former static BCA/SWIFT details are now the international `bank` method. Setup appends missing default example rows, including international-bank. Keep payment details in Gifts rather than editing HTML. The sheet remains private, but enabled gift details are shown to verified invitees, so only enter information intended for those guests.

Invitation lookup uses one JSONP request for Apps Script. It fetches the verified guest, saved RSVP, own wish, and gift configuration together. Ordinary RSVP reads skip the write lock; history recovery rechecks data under a lock only when needed. The spreadsheet handle is reused within each backend execution. Copy controls are icon-only, with accessible labels and a checkmark after successful copying.

## Wishlist and claims

The gift section links to a separate page, `wishlist.html`, that lists the gifts from the `Wishlist` tab — or, after the takeover described below, from the dashboard. It opens from the gift section with the guest's invitation code attached; a link without a code can be viewed but not claimed from.

The wishlist has two owners, chosen by `wishlist_config.source` in D1:

- `sheet` (the default, and the state every existing deployment is in) — the `Wishlist` tab is the database. Every sync copies the whole tab into D1 `wishlist_items`, including hidden rows and who claimed them, and claims `POST` to Apps Script exactly as before. Nothing changes for guests.
- `edge` — D1 is the database. The guest page reads `wishlist_items`, claims and releases are one conditional `UPDATE` at the edge, and the sheet's wishlist is ignored on later syncs. This is the fast path.

Switching is one click in the dashboard's **Wishlist** tab (**Take over the wishlist**), and **Hand it back to the sheet** reverses it — the next sync then replaces the local copy with the tab again. No import step: the mirror is already there because syncs always copy it. The takeover is refused while the local copy is empty, so it cannot blank the guest page.

What is safe about the switch: a claim made at the edge is kept when the sheet syncs afterwards, because the sheet copy is only read while it owns the list. A claim is one atomic conditional update, so two guests racing for the same gift cannot both win, a repeat of the same request is a no-op, and a lost response is retried without risk of a double claim.

One narrow window remains, and it is worth knowing about: a guest page that was already open *before* the takeover still has the old script, so a claim from that tab goes to Apps Script and lands only in the sheet. Their next page load reads D1, sees the gift free, and they claim it again there. Take the list over before the invitations go out and this never happens.

In the dashboard's **Wishlist** tab the couple can add, edit, hide (temporarily delist), remove, and release any claim. A claimed gift shows the claiming guest's name, resolved from `guests` by code hash; the raw invitation code is never sent to the browser.

Before the takeover, the Wishlist headers are:

**ID | Name | Description | Image | Link | Price | Hide | Claimed by | Claimed at | Claim ID**

| Column | Enter |
| --- | --- |
| ID | Unique stable ID. Letters, digits, `_`, and `-` only. A row's ID must never change once a guest has claimed it. The dashboard derives the ID from the name for new gifts. |
| Name | Display title. Required; rows with a blank Name are not listed. |
| Description | Optional short line of context. |
| Image | Optional full `https://` URL to a photo. Plain `http` links and any other scheme are dropped, and a broken link falls back to an ornament, so the page never shows a broken frame. Once D1 owns the list the dashboard copies the picture, so guests load our own resized WebP; see [Gift pictures](#gift-pictures). |
| Link | Optional `https://` or `http://` URL to the item in a store, shown as "View item". |
| Price | Optional free text, e.g. `Rp 1.500.000`. Not used for calculations. |
| Hide | `TRUE` hides this row; blank or `FALSE` lists it. |
| Claimed by | **Do not edit.** Written automatically with the claiming guest's invitation code. |
| Claimed at | **Do not edit.** Written automatically when a gift is claimed. |
| Claim ID | **Do not edit.** Written automatically; it makes a retried request a no-op instead of a duplicate. |

Claiming is locked to the guest who claimed: other guests see only "Claimed", never who claimed it. Only the claimer sees the **Release** control, and both backends refuse a release from any other invitation.

Run `node tests/wishlist-edge.mjs` for the mirror, takeover, edge claims, races, dashboard editing and hand-back, and `node tests/guest-whitelist.cjs` for sheet-side visibility, claim locking, revocation and setup.


## Words of Love

The guestbook follows the same ownership rule as the wishlist. While the Wishes tab of the spreadsheet owns it, every sync mirrors the tab into D1 `wishes` (hidden rows and guest code hashes included) and the invitation keeps reading and saving through Apps Script, so deploying changes nothing for guests. **Wishes → Take over the guestbook** in the dashboard makes D1 the guestbook; **Hand it back to the sheet** reverses it, and the next sync puts the sheet's rows back over anything added at the edge (a wish written on the site is not copied into the sheet).

Once the edge owns it, a wish is one upsert keyed by the guest's code hash: one wish per invitation, editing keeps the first submission time and keeps a hidden wish hidden, and the public feed never shows a hidden row. The name always comes from the invitation record, not from the request. The dashboard lists every wish — hidden ones marked — paged fifty at a time, with **Hide**, **Show** and **Remove**. The public feed still renders the whole list in one page; only the dashboard pages.

Deploy order:

```sh
# 1. New tables and the wishes digest.
npx wrangler d1 execute wedding-invitation-validation --remote --file validation-worker/schema.sql

# 2. The Worker routes: GET/POST /wishes, GET /wishes/admin, POST /wishes/admin/moderate and /wishes/admin/source.
npx wrangler deploy --config validation-worker/wrangler.jsonc

# 3. Paste rsvp-backend/Code.gs, run setup() once if you have not, and redeploy the existing web app to a new version.
```

After the Apps Script deploy, open the dashboard's Wishes tab: it fills from the next sync (the Wishes tab of the sheet), and **Take over** is refused until that copy exists, so there is no way to cut over to an empty guestbook by mistake.

## Guests and RSVPs

The guest list is the last part of the spreadsheet to move, and the RSVP travels with it: an answer needs a guest the database knows, and the sheet's lookup cannot find a guest that only the dashboard has ever seen.

The owner is `guests_config.source` in D1, with the same two values as the wishlist:

- `sheet` (the default) — the `Guests` tab is the list and the `RSVP` tab holds the answers. Every sync mirrors both into D1 (`guests`, `guest_details`, `rsvp_responses`), the invitation keeps validating and RSVPing through the sheet, and the dashboard's **Guests** tab shows the copy, its codes and the answers already collected. Codes and ready-to-send messages can be copied from there even before the takeover.
- `edge` — D1 is the list. The dashboard adds, edits, revokes and removes guests, the invitation page posts its RSVP to `POST /rsvp` on the Worker, and the sheet's Guests and RSVP tabs are ignored on later syncs.

Switching is one click in **Guests**: **Take over the guest list**, and **Hand it back to the sheet** reverses it. The takeover is refused until a sync has brought the raw invitation codes — one sync after the updated Apps Script is deployed — so the couple can never cut over to a list they cannot send links for. Nobody re-types anything.

What the mirror reads from the Guests tab beyond the whitelist columns (`Name`, `Max guests`, `Revoke`, `Code`, `Invitation link`) is optional: `Tamu siapa?` (the side or family, shown as the planning table's rows), `Language` (`en` or `id`), `Likely Not Attending`, `Definitely Not attending` and `Shared?` (already sent). A sheet without those headers still syncs; the dashboard fills neutral defaults. `Copyable Message`, `Message formula` and `All unique` are the couple's own formulas and are not read; the dashboard writes the message itself, in the guest's language, from `siteUrl` in `config.js`. `Reception RSVP`, `Holy Matrimony RSVP` and `RSVP` are formulas over the RSVP tab; the mirror reads the RSVP answers themselves.

The **Guests** tab copies the spreadsheet's table form:

- **Ringkasan Kategori Tamu**: per side and total, invitations, people invited, likely not coming, definitely not coming, total possible (people minus definite refusals) and minus likely not coming;
- **Ringkasan RSVP**: per side and total, RSVP invitations, attending guests, RSVP / Total, RSVP / Shared, Hadir / Max (RSVP) and Hadir / Expected (RSVP; expected seats are the invitation's Max minus its Likely Not and Definitely Not estimates, over the invitations that answered), followed by the RSVP Reception and Holy Matrimony event totals and the 250-person venue note. A side whose confirmed guests exceed that estimate is highlighted in red and named under the table;
- a roster table with the sheet's columns — Name (with a Waiting / Coming / Not coming / Revoked badge), Max, Tamu, Likely Not, Definitely Not, Lang, Share, Rec, Holy Mat, Code and Invitation link — paged fifty at a time, searchable by name, code or side, and filterable by coming / not coming / waiting. Revoked rows are hidden by default and reachable through the **Revoked** filter; blank sheet rows that carry only a generated code arrive as `Invalid invitation` and no longer clutter the list;
- a **Share** checkbox in each row (saved when D1 owns the list), and per guest **Copy link**, **Copy message** (English or Indonesian, matching the guest's language), **Edit**, **Revoke / Restore** and **Remove**;
- **Add a guest** (the Worker generates a 10-character code unless the couple types one).

A code is permanent once created: the link, the guest's photos and the RSVP all hang off its hash, so the edit form does not offer to change it. Removing a guest deletes their invitation, details and RSVP; photos they already added to the album stay, because the album is the couple's memory, not the invitation's.

Once D1 owns the list:

- `POST /rsvp` stores one answer per invitation: the name and maximum party come from `guests`, never from the request; the party size is checked against the invitation; `requestId` makes a retry after a lost response idempotent; and the guest's camera allowance becomes attending party size × 12 (or 0 on a decline), the same rule the sheet's calculated column used.
- `GET /invite` carries `guestsSource`, `rsvpSource` and the saved `response`, so the invitation page needs no Apps Script call at all: it reads its saved answer from the mirror and posts a new one to the Worker. `GET /rsvp?action=guest` and `?action=receipt` answer from D1 too, so a page cached before the takeover still works.
- A guest added in the dashboard has a working link immediately: `/validate`, `/invite` and `/rsvp` read the same D1 rows.

Handing the list back to the sheet costs anything added at the edge: the next sync replaces the rows with the `Guests` tab again and drops answers that are not in the `RSVP` tab, because the Worker cannot write to the spreadsheet. The sheet's tabs are kept as the rollback copy, not deleted.

An empty `Guests` payload never erases the whitelist: if the tab is deleted or restored blank, the sync keeps the current rows and reports `guestsKept: true`, so a half-restored spreadsheet cannot lock every guest out.

Deploy order for the guest list:

```sh
# 1. New tables: guests_config, guest_details, rsvp_responses.
npx wrangler d1 execute wedding-invitation-validation --remote --file validation-worker/schema.sql

# 2. The guest admin and RSVP routes.
npx wrangler deploy --config validation-worker/wrangler.jsonc

# 3. Paste rsvp-backend/Code.gs into Apps Script and redeploy the web app to a new version.
```

After the Apps Script deploy, let one sync run (or run `syncInvitationWorker()`), then open **Guests** in the dashboard and press **Take over the guest list**. Until that click the sheet is still in charge.

Run `node tests/guests-edge.mjs` for the mirror, takeover, dashboard edits, RSVP write/edit/idempotency, quota, summary, hand-back and empty-tab guard.

## Fast Cloudflare invitation validation

The opening now uses a deployed Cloudflare Worker and D1 mirror, preserving the existing short links. Apps Script remains responsible for saved responses and writes. Follow `validation-worker/README.md` for the one-time Google-side sync activation. The private configuration file is `rsvp-backend/worker-sync.private.gs` (git-ignored); it is for the Apps Script project, never the website. Before initial sync the site falls back to its existing Apps Script check. Guest edits then sync automatically, with a five-minute backup trigger.

## Wedding dashboard

Open the dashboard locally at <http://localhost:8000/album-admin> or in production at **<https://wedding-natasha.richardputra.com/album-admin>**. Start `python -m http.server 8000` from the repository root for local preview. The page uses the Worker endpoint in `config.js` and has four tabs: **Photos**, **Wishlist**, **Wishes** and **Guests**.

The dashboard signs in with a fixed `admin` user and `password` password hardcoded as `ADMIN_USER` and `ADMIN_PASSWORD` in `validation-worker/src.mjs`. No `CAMERA_ADMIN_USER` / `CAMERA_ADMIN_PASSWORD` Worker secrets or `.dev.vars` entries are needed — edit those two constants to rotate the pair. The long-lived `CAMERA_ADMIN_SECRET` bearer still works for scripts, and the browser keeps a successful login only in `sessionStorage` for the current tab.

The Wishlist tab has ordering controls: **↑ / ↓** move a gift one place, and the dotted handle at the left of each card drags it anywhere in the list. Both save the whole order in one `POST /wishlist/admin/reorder`, so two quick moves cannot interleave. The arrows are disabled at the ends of the list. The handle also takes the keyboard: focus it and press the up or down arrow. Reordering is offered only while D1 owns the list, because a sheet-owned list would be reordered back by the next sync.

Album additions are stored already approved and use the `album-admin` sentinel owner, so they do not consume a guest's photo allowance. They appear to guests when the album is revealed at the sheet's **Album reveal at** time, which the invitation now re-checks automatically while the page stays open. The Wishlist tab takes the list over from the sheet; see [Wishlist and claims](#wishlist-and-claims).

### Gift pictures

A gift's `Image` is a link to whatever shop published the photo. Hotlinking it means a guest's phone talks to Google, Tokopedia or Amazon, and the invitation shows a broken frame the day one of those removes the file or blocks the request. So the dashboard keeps its own copy:

1. The Worker downloads the original (`GET /wishlist/admin/image-source?id=<gift>`), because a browser `fetch` of a shop image is stopped by CORS. It accepts only `image/webp`, `image/jpeg` and `image/png`, up to 8 MB, with a 15-second timeout, and refuses `localhost` and private ranges so a pasted link cannot probe the local network.
2. The dashboard draws the bytes into a canvas and re-encodes a WebP at most 900 px on the long edge (quality 0.82). A small picture is never enlarged. A Shop CDN that cannot be decoded falls back to storing the original bytes with `POST /wishlist/admin/fetch-image`.
3. The resized bytes go to `POST /wishlist/admin/image?id=<gift>`, which stores them in R2 under `wishlist/<gift>/<timestamp>.webp` and records the row in `wishlist_images`.
4. Guests load `GET /wishlist/image/<gift>?v=<timestamp>`, served from R2 with `Cache-Control: public, max-age=31536000, immutable`. The version moves with the copy, so a replaced picture arrives as a different URL instead of a year-old cache hit.

The copy is made automatically when a new or edited gift is saved, so there is no second button to forget. The list shows `Our copy · 12 KB` or `Still loading from the shop` per row, a `Copy picture` button retries one that failed, and `Copy N gift pictures` fills in the 14 gifts that were imported from the sheet. A text-only edit keeps the existing copy; saving a different image URL (or clearing it) deletes the old copy, so the guest page never shows the previous gift's photo. Removing a gift deletes its copy, and a sheet sync sweeps out copies whose row the sheet dropped — only when that sync actually deleted a gift row, so an idle sync does not scan the table.

`GET /wishlist/image/<gift>` is public: these are catalogue photos the shop already publishes, an `<img>` tag cannot send the guest's code, and a URL without the code lets every guest share one cache entry. Album photos stay private and still need the invitation.

Gift pictures need the R2 bucket already bound as `PHOTOS`, which the album uses.


Deploy the dashboard and Worker in this order:

```sh
# 1. The schema adds the wishlist tables and exempts dashboard uploads from the quota.
npx wrangler d1 execute wedding-invitation-validation --remote --file validation-worker/schema.sql

# 2. Deploy the Worker with the new admin and wishlist endpoints.
npx wrangler deploy --config validation-worker/wrangler.jsonc
```

Those two steps are the whole migration. The next scheduled sync (or a manual `syncInvitationWorker()`) fills the local wishlist copy, and **Take over the wishlist** in the dashboard finishes the cutover. Nothing has to be typed by hand, and until that click the sheet is still in charge.

The site deploy after that publishes the dashboard at `/album-admin`.

## Staging

**<https://staging-wedding-natasha.richardputra.com>** is the preview copy. It serves the same files, but keeps its own Worker, D1 database (`wedding-invitation-validation-staging`) and R2 bucket (`wedding-invitation-photos-staging`), so photos, claims and wishlist edits made there never reach the real album or guest list. `config.js` picks the staging endpoints from the hostname, so nothing has to be edited to switch; the dashboard is at `/album-admin` on the same host with the same sign-in.

The one shared piece is the Apps Script lookup for a sheet that has not handed its list over. On staging the guest list, guestbook and wishlist are edge-owned, so a staging RSVP or wish is saved in the staging D1 and never reaches a real guest (or the sheet). A bar across the bottom of every staging page says so, and the pages carry `noindex`.

Use the preview guest `STGPREVIEW01` (seeded by `tools/staging-seed.sh`, with a preview answer), the test code `HDUQCDH404` (guest `testing`), or a real guest link with the `staging-` host swapped in.

Deploy both halves after a change:

```sh
npx wrangler deploy --config validation-worker/wrangler.jsonc --env staging
npx wrangler deploy --env staging
```

Refresh staging's copy of the guest list, wishlist and gift pictures from production:

```sh
tools/staging-seed.sh
```

The script empties the copied tables on staging first (it refuses to run against a database name without `-staging`), resets every guest's photo allowance, points the wishlist, guest list and guestbook at D1, adds a fixed preview guest with code `STGPREVIEW01` and two preview answers, and moves the camera window to "open now, closes in thirty days" so uploads can be tried. Photos uploaded on staging are left alone. A schema change still needs `npx wrangler d1 execute wedding-invitation-validation-staging --remote --file validation-worker/schema.sql`.

The staging Worker has no `SYNC_SECRET`, so Apps Script cannot push to it, and its `MAX_SYNC_AGE_SECONDS` is large so the seeded mirror never looks stale.
