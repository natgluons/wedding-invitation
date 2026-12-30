# Wedding Dashboard & Google Sheets Backup Report

> **Status (as of 30 December 2026):** All Google Sheets UI controls, hand-back buttons, status suffixes, and Sheet links have been removed from `/dashboard`. **Cloudflare D1 (`wedding-invitation-validation`)** is the active database for the dashboard, while background write-through to Google Sheets remains wired in the Worker and Apps Script for future backup.

## 1. Linked Resources

| Resource | Value |
| --- | --- |
| **Dashboard (Local)** | `http://localhost:8080/dashboard` |
| **Dashboard (Prod)** | `https://wedding-natasha.richardputra.com/dashboard` |
| **Cloudflare Worker** | `https://wedding-invitation-validation.richardputra2910.workers.dev` |
| **Cloudflare D1 Database** | `wedding-invitation-validation` (`fd2e2f4a-5740-47d1-b2b9-3f6ab22e9db0`) |
| **Cloudflare R2 Bucket** | `wedding-invitation-photos` |
| **Backup Google Sheet** | https://docs.google.com/spreadsheets/d/1VU4vJkH8tRVbrXcJOosjkiE_TcQ7WOTJfOZcwdzlpUM/edit?usp=sharing |
| **Google Sheet ID** | `1VU4vJkH8tRVbrXcJOosjkiE_TcQ7WOTJfOZcwdzlpUM` |
| **Apps Script Web App (`RSVP_ENDPOINT`)** | `https://script.google.com/macros/s/AKfycbyqwO8aTk6kJJXZQpbFDJoFfIY3adJMOUPVsQq0yl-_Uy2cCsk0hhW-sT_vFX8uugL9/exec` |

## 2. How Dashboard + Background Sheet Backup Work

| Section | Primary Live Store | Background Google Sheets Backup |
| --- | --- | --- |
| **Photos** | D1 (`camera_photos`) + R2 (`wedding-invitation-photos`) | Not stored in Sheets (binary media in R2; uploads auto-resized to max 1280px WebP/JPEG). |
| **Wishes** | D1 (`wishes`), `wishes_config.source = 'edge'` | Historical copy preserved in Sheet `Wishes` tab. Sheet sync does not overwrite D1 while `source = 'edge'`. |
| **Guest Book** | D1 (`guest_book` + immediate mirror to `guests`) | Every `save`, `toggle`, and `remove` in `/dashboard` writes to D1 first and then forwards `{type: 'guestbook', secret, action, guest}` to `RSVP_ENDPOINT` (`Guests` tab). |
| **RSVP History** | D1 (`rsvp_history` + `guests.camera_exposures`) | Every RSVP recorded in `/dashboard` writes to D1 first and then forwards `{type: 'rsvp-admin', secret, ...}` to `RSVP_ENDPOINT` (`RSVP History` + `RSVP` tabs). Guest RSVPs from the invitation site continue writing to `RSVP History` + `RSVP` in Sheets and sync back to D1. |
| **Wishlist** | D1 (`wishlist_items` + `wishlist_images` + R2), `wishlist_config.source = 'edge'` | Historical copy preserved in Sheet `Wishlist` tab. Sheet sync does not overwrite D1 while `source = 'edge'`. |

### Live D1 Snapshot (30 Dec 2026)

- `wishlist_config.source`: `edge` (**17** wishlist items)
- `wishes_config.source`: `edge` (**14** wishes)
- `guest_book`: **298** rows (296 imported from `Guests.csv`, test accounts filtered from dashboard UI)
- `rsvp_history`: **56** rows (imported from `RSVP History.csv`)
- `camera_photos`: **3** photos (downscaled to 1280px WebP, 280 KB total in R2)

## 3. Enabling / Verifying Background Write-Through in Google Apps Script

The Worker (`validation-worker/src.mjs`) already has `RSVP_ENDPOINT` and `SYNC_SECRET` configured and sends backup writes on every Guest Book and RSVP action. To ensure the Google Sheet accepts and saves those background backup writes:

1. Open the backup Google Sheet: https://docs.google.com/spreadsheets/d/1VU4vJkH8tRVbrXcJOosjkiE_TcQ7WOTJfOZcwdzlpUM/edit
2. Go to **Extensions → Apps Script**.
3. Replace the script contents with the latest `rsvp-backend/Code.gs` from this repository and save.
4. Click **Deploy → Manage deployments → Edit (pencil icon) → Version: New version → Deploy**.

Once deployed:
- `handleGuestBookWrite_` writes Guest Book adds, inline edits, `Shared?` toggles, and removals to the `Guests` tab.
- The `rsvp-admin` handler in `doPost` writes dashboard-recorded RSVPs to both `RSVP History` and `RSVP`.
- `rsvpHistorySnapshot_()` and `guestBookSnapshot_()` mirror Sheet changes back to D1 on `/sync`.

## 4. Backup & Disaster Recovery Commands

### Export Full D1 Database SQL Snapshot (Backup)

```sh
wrangler d1 export wedding-invitation-validation --remote --config validation-worker/wrangler.jsonc --output backup-d1.sql
```

### Re-import Guests or RSVP History from CSV

```sh
# Import Guests.csv into D1 guest_book (idempotent; preserves saved phone numbers & sent checks)
node tools/import-guests-csv.mjs

# Import RSVP History.csv into D1 rsvp_history (idempotent by Request ID)
node tools/import-rsvp-history-csv.mjs
```

### Inspect or Switch Wishlist / Wishes Ownership (API-only, UI Hidden)

Even though the Sheet takeover/hand-back UI is hidden from `/dashboard`, the admin endpoints remain available if you ever need to switch back to Google Sheets:

```sh
# Switch Wishlist back to 'sheet' (or 'edge')
curl -u admin:password -X POST \
  -H "Content-Type: application/json" \
  -d '{"source":"sheet"}' \
  https://wedding-invitation-validation.richardputra2910.workers.dev/wishlist/admin/source

# Switch Wishes back to 'sheet' (or 'edge')
curl -u admin:password -X POST \
  -H "Content-Type: application/json" \
  -d '{"source":"sheet"}' \
  https://wedding-invitation-validation.richardputra2910.workers.dev/wishes/admin/source
```

## 5. Notes

- `report.md` is excluded from Cloudflare static site deploys by `*.md` in `.assetsignore`, so it stays private in the repository and is not publicly served on the wedding domain.
- Local CSV backups in `assets/others/` are excluded from both git (`.gitignore`) and Cloudflare static deploys (`.assetsignore`).
