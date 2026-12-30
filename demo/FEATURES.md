# Digital Wedding Invitation & Couple Dashboard — Feature Showcase

A complete, mobile-first digital wedding invitation experience paired with a private **Couple Dashboard** (no external SaaS subscriptions, instant edge speed, and zero-PII demo mode).

---

## 1. Invitation Experience

### Interactive Wax-Seal Letter Cover (Desktop & Mobile)
- **Screenshots:** `01-cover-envelope.png`, `02-mobile-cover.png`
- **Features:**
  - Animated 3D envelope flap, wax seal, silk tassel, and emerging letter with personalized guest greeting (`Dear Valued Guest,`).
  - **EN / ID** bilingual switcher and background music toggle (`a-heartbeats-turn.mp3`) that starts on open.
  - Accessible **Skip the opening** button, Escape shortcut, and `prefers-reduced-motion` support.
- **Ad Caption Ideas:**
  - *"Add your own couple monogram, custom wax-seal color, and background song."*
  - *"You can change the envelope theme, greeting language (English / Indonesian), and personalize every guest's name automatically."*

### Couple Hero & Family Introduction
- **Screenshots:** `03-hero.png`, `04-couple.png`
- **Features:**
  - Editorial hero portrait with couple names, wedding date, and responsive mobile/desktop typography.
  - Dedicated Groom & Bride cards with parent introductions.
- **Ad Caption Ideas:**
  - *"Add your own pre-wedding portraits and couple story."*
  - *"You can change all titles, parent names, and layout copy without touching a single line of design."*

### Wedding Details, Live Countdown & Add to Calendar
- **Screenshot:** `05-wedding-details.png`
- **Features:**
  - Live countdown timer to the ceremony/reception.
  - Ceremony & Reception schedule cards with dress code notice and venue map link.
  - **Add to Calendar** popup with one-click Google Calendar links and Apple/Outlook `.ics` downloads.
- **Ad Caption Ideas:**
  - *"Add your own ceremony & reception times, venue Google Maps link, and dress code."*
  - *"You can change event dates, timezones, and let guests save both events to Google, Apple, or Outlook Calendar in one tap."*

### Our Story Timeline & Photo Gallery
- **Screenshot:** `06-story-and-gallery.png`
- **Features:**
  - Milestone timeline (first met, first date, engagement, wedding day).
  - Reshuffled photo carousel and expandable gallery grid with smooth skeleton loading.
- **Ad Caption Ideas:**
  - *"Add your own love story milestones and unlimited pre-wedding photos."*
  - *"You can change the milestone dates, captions, and photo order."*

### Personalized RSVP & Gift Transfer Details
- **Screenshot:** `07-rsvp-and-gifts.png`
- **Features:**
  - Code-verified RSVP form with party size allowance (1–100 guests), event selection (`Holy Matrimony`, `Reception`, or `Both`), and editable saved responses.
  - Organized **Domestic** (BCA, Bank Jago) & **International** (SWIFT, SEPA, PayPal, Crypto) gift cards with one-tap copy buttons.
- **Ad Caption Ideas:**
  - *"Add your own bank accounts, QR/payment links, PayPal, or crypto addresses."*
  - *"You can change each guest's maximum party allowance, invited events, and RSVP deadline."*

### "Through Your Eyes" Live Wedding Camera & Album
- **Screenshots:** `08-through-your-eyes-camera.png`, `11-upload-photograph-standalone.png`
- **Features:**
  - No-app-install in-browser camera (`getUserMedia` with front/rear switch + native camera fallback) and offline upload queue.
  - Per-guest / per-device photo roll limits (e.g., 12 photos per confirmed guest), scheduled open/reveal/close windows, and automatic 1280px WebP compression.
  - Standalone `/upload-photograph` QR-friendly page for open guest uploads & instant album viewing, plus `/dear-beloved-guest` open invitation mode.
- **Ad Caption Ideas:**
  - *"Add your own scheduled camera open, album reveal, and close times."*
  - *"You can change the photo limit per guest and share a QR code at the venue so guests upload candid moments straight into your shared Wedding Album."*

### "Words of Love" Guestbook & Closing Portrait
- **Screenshot:** `09-words-of-love.png`
- **Features:**
  - Verified guests can submit and edit their wedding wish; public feed paginates cleanly.
- **Ad Caption Ideas:**
  - *"Add your own closing portrait and thank-you message."*
  - *"You can change or moderate any wish anytime from your private dashboard."*

### Interactive Wedding Wishlist
- **Screenshot:** `10-wishlist-page.png`
- **Features:**
  - Dedicated `/wishlist.html` page with product photos, prices, store links, and atomic **I'll Gift This** / **Cancel Gift Selection** buttons so two guests never accidentally buy the same gift.
- **Ad Caption Ideas:**
  - *"Add your own wishlist items with photos, prices, and store links."*
  - *"You can change, hide, reorder, or release any claimed gift from your dashboard."*

---

## 2. Private Couple Dashboard (`/dashboard`)

### Photos Tab
- **Screenshot:** `12-dashboard-photos.png`
- **Features:**
  - Drag-and-drop multi-photo upload (auto-resized to 1280px WebP), live album schedule status, 20-per-page pagination, and one-click photo removal.
- **Ad Caption Ideas:**
  - *"Add your own welcome or behind-the-scenes photos directly to the Wedding Album."*
  - *"You can change or remove any uploaded photo in real time."*

### Wishes Tab
- **Screenshot:** `13-dashboard-wishes.png`
- **Features:**
  - Paginated (8 per page) moderation feed with **Hide / Show** and **Remove** controls.
- **Ad Caption Ideas:**
  - *"You can change wish visibility (hide/show) or remove unwanted messages in one click."*

### Guest Book Tab
- **Screenshot:** `14-dashboard-guestbook.png`
- **Features:**
  - Add & inline-edit guests (`Name *`, `WhatsApp Number`, `Guests`, `Invited to`, `Host`, `Lang`), auto-generated unique invite codes & personalized links.
  - Editable WhatsApp invitation template with guest/link/event/RSVP placeholders, plus one-click **Send WA** (opens WhatsApp's contact picker if number is blank) and automatic **Invited** checkmark.
  - Filter by **All / Invited / Not invited**, **Host** (including `Unassigned`), search bar, and 20-per-page pagination.
- **Ad Caption Ideas:**
  - *"Add your own guest list with custom party sizes, languages (EN/ID), and hosts (Bride, Groom, Family)."*
  - *"You can change any guest's details inline and send personalized WhatsApp invitations in one click."*

### RSVP History & Live Analytics Tab
- **Screenshots:** `15-dashboard-rsvp-analytics.png`, `16-dashboard-rsvp-list.png`
- **Features:**
  - **KPI Cards:** Response Rate %, Attending (parties & pax), Not Attending (parties & pax), Confirmed by Event (`Reception` & `Holy Matrimony` pax).
  - **Visual Graphs:** RSVP Response Breakdown donut chart, Responses by Host bar chart, Cumulative RSVP Timeline, and Event Attendance breakdown.
  - **Actionable Lists (15 per page):** **RSVP'd**, **Hasn't RSVP'd** (with one-click **Remind WA** and **Record RSVP**), and chronological **History Log**, plus a **Host** filter at the top.
- **Ad Caption Ideas:**
  - *"You can track exact headcounts, response percentages, and who hasn't RSVP'd yet at a glance."*
  - *"You can record or update an RSVP manually on behalf of older relatives and send WhatsApp reminders in one tap."*

### Wishlist Management Tab
- **Screenshot:** `17-dashboard-wishlist.png`
- **Features:**
  - Add/edit gifts, auto-copy & resize product images, drag-and-drop or `↑ / ↓` reordering, **Hide / Show**, **Release** claims, and 10-per-page pagination.
- **Ad Caption Ideas:**
  - *"Add your own registry gifts with prices and links — no third-party registry fees."*
  - *"You can change the display order anytime by dragging or clicking the arrows."*
